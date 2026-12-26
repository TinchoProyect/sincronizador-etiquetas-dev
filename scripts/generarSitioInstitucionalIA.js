#!/usr/bin/env node
/**
 * Generador Único Multipágina de lamdaser.com (Estética Editorial Suiza LAMDA)
 *
 * Produce en pagina-publica-web/dist/:
 *   - / (index.html + institucional.html con canonical -> /)  — Mayorista B2B (ES / 中文)
 *   - /comprar/index.html                                     — Consumo personal / Tiendas activas
 *   - /emprender/index.html                                   — Tu propia tienda online + simulador
 *   - /productores/index.html                                 — Productores de origen y Pool Mayorista
 *   - /web-assets/*                                           — CSS, JS core y WebP optimizadas
 *   - /sitemap.xml, /robots.txt, /llms.txt, /llms-full.txt, /catalogo-publico.json, favicons, _headers
 */

require('dotenv').config();
const fs = require('fs');
const path = require('path');
const { Pool } = require('pg');

const {
    SITE_URL,
    PORTAL_B2B_URL,
    TIENDA_PUBLICA_BASE_URL,
    WHATSAPP_DISPLAY,
    WHATSAPP_WA,
    EMAIL_CONTACTO,
    DOMICILIO_DEPOSITO,
    SAMPLE_EMPRENDER_SKUS
} = require('./sitio-web/configWeb');
const { generarCssWeb, generarJsCoreWeb } = require('./sitio-web/assetsWeb');
const { generarPaginaMayorista } = require('./sitio-web/pageMayorista');
const { generarPaginaComprar } = require('./sitio-web/pageComprar');
const { generarPaginaEmprender } = require('./sitio-web/pageEmprender');
const { generarPaginaProductores } = require('./sitio-web/pageProductores');
const { HTML_PRIVACIDAD, HTML_ELIMINACION } = require('../src/shared/lamdaLegalPages');

const pool = new Pool({
    user: process.env.DB_USER,
    host: process.env.DB_HOST,
    database: process.env.DB_NAME,
    password: process.env.DB_PASSWORD,
    port: parseInt(process.env.DB_PORT || '5432', 10)
});

const PUBLIC_DIR = path.join(__dirname, '../b2b-portal/public');
const ETIQUETAS_DIR = path.join(__dirname, '../src/app-etiquetas');
const LOGISTICA_DIR = path.join(__dirname, '../src/logistica');
const WEB_ASSETS_SRC = path.join(__dirname, '../pagina-publica-web/assets');
const PAGINA_PUBLICA_DIST = path.join(__dirname, '../pagina-publica-web/dist');

const DICT_ZH = {
    'Almendras': '杏仁 (Almendras)', 'Nueces': '核桃 (Nueces)', 'Castañas': '腰果/栗子 (Castañas)',
    'Maní': '花生 (Maní)', 'Avellanas': '榛子 (Avellanas)', 'Pistachos': '开心果 (Pistachos)',
    'Pasas de Uva': '葡萄干 (Pasas de Uva)', 'Ciruelas': '李子干 (Ciruelas)', 'Dátiles': '椰枣 (Dátiles)',
    'Arándanos': '蔓越莓干 (Arándanos)', 'Banana Chips': '香蕉片 (Banana Chips)', 'Coco': '椰丝/椰片 (Coco)',
    'Avena': '燕麦 (Avena)', 'Granola': '格兰诺拉麦片 (Granola)', 'Barritas': '能量谷物棒 (Barritas)',
    'Mix': '混合坚果 (Mix)', 'Semillas': '种子类 (Semillas)', 'Chía': '奇亚籽 (Chía)',
    'Lino': '亚麻籽 (Lino)', 'Girasol': '葵花籽 (Girasol)', 'Sésamo': '芝麻 (Sésamo)',
    'Zapallo': '南瓜籽 (Zapallo)', 'Quinoa': '藜麦 (Quinoa)', 'Amaranto': '苋菜籽 (Amaranto)',
    'Mijo': '小米 (Mijo)', 'Arroz': '大米/糙米 (Arroz)', 'Legumbres': '豆类 (Legumbres)',
    'Lentejas': '扁豆 (Lentejas)', 'Garbanzos': '鹰嘴豆 (Garbanzos)', 'Porotos': '菜豆/芸豆 (Porotos)',
    'Arvejas': '豌豆 (Arvejas)', 'Harinas': '面粉/谷物粉 (Harinas)', 'Especias': '香料与调味品 (Especias)',
    'Condimentos': '调味料 (Condimentos)', 'Pimienta': '胡椒 (Pimienta)', 'Orégano': '牛至 (Orégano)',
    'Pimentón': '甜椒粉 (Pimentón)', 'Comino': '孜然 (Comino)', 'Cúrcuma': '姜黄粉 (Cúrcuma)',
    'Canela': '肉桂 (Canela)', 'Azúcar': '糖类 (Azúcar)', 'Miel': '蜂蜜 (Miel)',
    'Aceite': '食用油/橄榄油 (Aceite)', 'Cacao': '可可粉 (Cacao)', 'Chocolate': '巧克力 (Chocolate)',
    'Tutucas': '膨化玉米豆 (Tutucas)', 'Copos': '玉米片 (Copos)', 'Almohaditas': '夹心谷物枕 (Almohaditas)',
    'Soja': '大豆 (Soja)', 'Sal': '盐 (Sal)', 'Maíz': '玉米 (Maíz)', 'Trigo': '小麦 (Trigo)',
    'Fécula': '淀粉 (Fécula)', 'Té': '茶叶 (Té)', 'Yerba': '马黛茶 (Yerba)'
};

const FAMILIA_ZH = {
    'Alimentos': '食品与天然食材 (Alimentos)', 'Frutos Secos': '坚果类 (Frutos Secos)',
    'Semillas': '种子类 (Semillas)', 'Cereales': '谷物与麦片 (Cereales)',
    'Legumbres': '豆类 (Legumbres)', 'Especias': '香料与调味品 (Especias)',
    'Frutas Desecadas': '果干与蜜饯 (Frutas Desecadas)', 'Harinas': '面粉与烘焙粉 (Harinas)',
    'Reposteria': '烘焙与甜品原料 (Repostería)', 'General': '综合商品 (General)'
};

function traducirRubroZh(texto) {
    if (!texto) return '综合食品 (General)';
    for (const [es, zh] of Object.entries(DICT_ZH)) {
        if (texto.toLowerCase().includes(es.toLowerCase())) return zh;
    }
    return texto;
}

function traducirNombreArticuloZh(nombre) {
    if (!nombre) return '';
    const zhHints = [];
    for (const [es, zh] of Object.entries(DICT_ZH)) {
        if (nombre.toLowerCase().includes(es.toLowerCase())) {
            const cleanZh = zh.split(' (')[0];
            if (!zhHints.includes(cleanZh)) zhHints.push(cleanZh);
        }
    }
    return zhHints.length > 0 ? `${nombre} · [${zhHints.slice(0, 2).join(' / ')}]` : nombre;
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
            console.log(`ℹ️ [NODOS-WEB] Cargados ${lista.length} tienda(s) desde snapshot externo: ${filePath}`);
            return lista.filter((n) => n && n.slug && n.nombre_marca);
        }
        throw new Error(`No existe el archivo indicado en --prod-nodos-json: ${filePath}`);
    }

    const isLab = esModoLaboratorioGenerador();
    if (isLab) {
        console.warn('⚠️ [MODO LABORATORIO] Snapshot con BD "etiquetas_pruebas". Se excluyen registros de prueba/demo.');
    }

    const { rows } = await pool.query(`
        SELECT id, slug, nombre_marca, subtitulo_marca, bajada_marca, barrio_zona,
               permitir_retiro_nodo, permitir_reparto_propio, permitir_encomienda,
               color_primario, tema_visual
        FROM public.nodos_maestro
        WHERE activo = true
          AND COALESCE(modo_prueba, false) = false
          AND COALESCE(mostrar_en_web_lamda, true) = true
        ORDER BY id ASC;
    `);
    const regexFicticio = /\b(test|demo|simulacion|simulación|ficticio|prueba)\b/i;
    return rows
        .filter((r) => {
            if (!r.slug || !r.nombre_marca) return false;
            if (isLab && (regexFicticio.test(String(r.slug)) || regexFicticio.test(String(r.nombre_marca)))) {
                console.warn(`   ↳ Excluido registro ficticio de laboratorio: ${r.slug}`);
                return false;
            }
            return true;
        })
        .map(formatearNodoPublicoWeb);
}

async function obtenerMuestraPreciosEmprender() {
    const skus = SAMPLE_EMPRENDER_SKUS.map((s) => s.sku);
    const mapBySku = new Map();
    try {
        const { rows } = await pool.query(`
            SELECT sku_nodo, precio_base_nodo_final
            FROM public.nodos_articulos_catalogo
            WHERE sku_nodo = ANY($1)
              AND activo = true
        `, [skus]);
        for (const r of rows) {
            const val = Number(r.precio_base_nodo_final || 0);
            if (val > 0) mapBySku.set(String(r.sku_nodo), Math.round(val));
        }
    } catch (err) {
        console.warn('⚠️ [EMPRENDER-PRECIOS] No se pudo consultar nodos_articulos_catalogo, usando valores de respaldo:', err.message);
    }
    return SAMPLE_EMPRENDER_SKUS.map((s) => ({
        nombre: s.nombre,
        presentacion: s.presentacion,
        base: mapBySku.get(s.sku) || s.fallbackBase
    }));
}

async function obtenerCatalogoPublico() {
    const { rows } = await pool.query(`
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
    `);
    return rows.map((r) => {
        let props = {};
        if (r.propiedades_dinamicas && typeof r.propiedades_dinamicas === 'object') {
            props = r.propiedades_dinamicas;
        } else if (typeof r.propiedades_dinamicas === 'string') {
            try { props = JSON.parse(r.propiedades_dinamicas); } catch (_) { props = {}; }
        }
        let rawPrinc = props.articulo_principal || props['Artículo Principal'] || r.sub_rubro || 'General';
        if (rawPrinc && typeof rawPrinc === 'object' && rawPrinc.valor) rawPrinc = rawPrinc.valor;
        const artPrincipal = String(rawPrinc || 'General').trim();
        let rawPres = props.presentacion || props['Presentación'] || (r.peso_unitario_kg ? `${Number(r.peso_unitario_kg)} kg` : 'Unidad');
        if (rawPres && typeof rawPres === 'object' && rawPres.valor) rawPres = rawPres.valor;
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
            ejemplos: items.slice(0, 6).map((i) => i.nombre),
            items
        }))
        .sort((a, b) => b.cantidad - a.cantidad);
}

function generarLlmsTxt(articulos, rubros, nodosActivos = []) {
    const topRubros = rubros.slice(0, 20).map((r) => `- **${r.rubro}** (${r.cantidad} presentaciones): ${r.ejemplos.slice(0, 4).join(', ')}`).join('\n');
    const tiendasTxt = nodosActivos.length > 0
        ? nodosActivos.map((n) => `- **${n.nombre_marca}** (${n.barrio_zona || 'Argentina'} — ${(n.modalidades_labels || []).join(', ') || 'Compra online'}): ${n.url_tienda}`).join('\n')
        : '- Consultas minoristas en ' + SITE_URL + '/comprar';

    return `# LAMDA — Distribución Mayorista, Tiendas Online con Marca Propia y Pool Mayorista (La Plata, Argentina)

> **Arquitectura pública de ${SITE_URL}:** 4 pantallas dedicadas según la intención de cada visitante.

## URLs Oficiales del Sitio
- **Abastecimiento Mayorista B2B (ES / 中文):** ${SITE_URL}/ (alias 301: ${SITE_URL}/mayorista)
  - Para dietéticas, supermercados, autoservicios, heladerías, panaderías y gastronomía en La Plata y región.
  - Conviven el catálogo habitual con entrega inmediata (${articulos.length} presentaciones) y el Pool Mayorista de lotes directos de origen con precio único consolidado puesto en La Plata (actualmente por cupos e invitación prioritaria para comercios registrados). Acceso Portal B2B: ${PORTAL_B2B_URL}.
- **Comprar Online (Consumo personal y pequeños elaboradores):** ${SITE_URL}/comprar
  - Directorio en vivo de tiendas online activas para compras fraccionadas con entrega a domicilio o retiro.
- **Tu Propia Tienda Online (Emprendedores y marcas propias):** ${SITE_URL}/emprender
  - Plataforma llave en mano con $0 alta, $0 abono mensual y $0 stock inicial: el emprendedor define su marca, márgenes y horarios; LAMDA fracciona, rotula, arma los pedidos semanales y liquida la ganancia limpia.
- **Productores de Origen y Pool Mayorista:** ${SITE_URL}/productores
  - Canal B2B para plantas peladoras de pecán del Litoral, partideros de Cuyo, aceiteras, apicultores, manisleras de Córdoba, legumbreros y elaboradores en origen: lotes piloto acotados (ej. 10–15 cajas) y abastecimiento regular al nodo La Plata, con vidriera institucional propia (planta, RNE/RNPA, Sin TACC), señas bancarias pre-auditadas antes de despachar, compulsa logística multi-tramo (incluyendo empalme desde cabeceras en CABA) y liberación controlada contra saldo 100% conciliado.

## Datos Oficiales de Contacto
- **Titular / Razón Comercial:** SERRANO MARTIN IGNACIO — **LAMDA**
- **Depósito Central:** ${DOMICILIO_DEPOSITO}
- **WhatsApp Comercial:** +54 9 ${WHATSAPP_DISPLAY} (https://wa.me/${WHATSAPP_WA})
- **Correo Electrónico:** ${EMAIL_CONTACTO}

## Tiendas Activas para Compra Online
${tiendasTxt}

## Principales Rubros Mayoristas
${topRubros}
`;
}

function generarLlmsFullTxt(articulos, rubros, nodosActivos = []) {
    const header = generarLlmsTxt(articulos, rubros, nodosActivos);
    const lines = articulos.map((a) => `- [${a.codigo}] ${a.nombre} (${a.rubro} · ${a.presentacion})`);
    return `${header}\n## Listado Completo de Referencia (${articulos.length} presentaciones)\n${lines.join('\n')}\n`;
}

async function generarFaviconsEnDir(dir) {
    const assetsToCopy = ['logo_LAMDA.png', 'isotipo_L_LAMDA.png'];
    for (const assetName of assetsToCopy) {
        const srcAsset = path.join(PUBLIC_DIR, assetName);
        const dstAsset = path.join(dir, assetName);
        if (fs.existsSync(srcAsset) && srcAsset !== dstAsset) {
            fs.copyFileSync(srcAsset, dstAsset);
        }
    }
    const oldSvg = path.join(dir, 'favicon.svg');
    if (fs.existsSync(oldSvg)) {
        try { fs.unlinkSync(oldSvg); } catch (_) {}
    }
    const srcIsotipo = path.join(PUBLIC_DIR, 'isotipo_L_LAMDA.png');
    if (!fs.existsSync(srcIsotipo)) return;
    const dstMini = path.join(dir, 'logo_mini.png');
    if (srcIsotipo !== dstMini) fs.copyFileSync(srcIsotipo, dstMini);

    try {
        const { createCanvas, loadImage } = require('canvas');
        const imgIso = await loadImage(srcIsotipo);
        const renderSquarePng = (size, pad) => {
            const c = createCanvas(size, size);
            const ctx = c.getContext('2d');
            ctx.fillStyle = '#FFFFFF';
            ctx.fillRect(0, 0, size, size);
            const maxDim = size - pad * 2;
            const scale = Math.min(maxDim / imgIso.width, maxDim / imgIso.height);
            const dw = imgIso.width * scale;
            const dh = imgIso.height * scale;
            ctx.drawImage(imgIso, (size - dw) / 2, (size - dh) / 2, dw, dh);
            return c.toBuffer('image/png');
        };
        const p48 = renderSquarePng(48, 4);
        const p96 = renderSquarePng(96, 8);
        const p192 = renderSquarePng(192, 16);
        fs.writeFileSync(path.join(dir, 'favicon-48x48.png'), p48);
        fs.writeFileSync(path.join(dir, 'favicon-96x96.png'), p96);
        fs.writeFileSync(path.join(dir, 'favicon.png'), p192);
        fs.writeFileSync(path.join(dir, 'icon-192.png'), p192);

        // ICO nativo PNG embebido 48x48
        const header = Buffer.alloc(6);
        header.writeUInt16LE(0, 0);
        header.writeUInt16LE(1, 2);
        header.writeUInt16LE(1, 4);
        const entry = Buffer.alloc(16);
        entry.writeUInt8(48, 0);
        entry.writeUInt8(48, 1);
        entry.writeUInt8(0, 2);
        entry.writeUInt8(0, 3);
        entry.writeUInt16LE(1, 4);
        entry.writeUInt16LE(32, 6);
        entry.writeUInt32LE(p48.length, 8);
        entry.writeUInt32LE(22, 12);
        fs.writeFileSync(path.join(dir, 'favicon.ico'), Buffer.concat([header, entry, p48]));
    } catch (err) {
        console.warn(`⚠️ [FAVICONS] No se pudo regenerar PNG/ICO en ${dir}:`, err.message);
    }
}

async function main() {
    console.log('═══════════════════════════════════════════════════════════════════');
    console.log('🌐 [LAMDA] GENERADOR MULTIPÁGINA (/, /comprar, /emprender, /productores)');
    console.log('═══════════════════════════════════════════════════════════════════');

    const [articulos, nodosActivos, muestraEmprender] = await Promise.all([
        obtenerCatalogoPublico(),
        obtenerNodosActivosWeb(),
        obtenerMuestraPreciosEmprender()
    ]);
    const rubros = agruparCatalogo(articulos);

    console.log(`📦 Catálogo mayorista: ${articulos.length} presentaciones (${rubros.length} rubros)`);
    console.log(`🏪 Tiendas activas públicas: ${nodosActivos.map((n) => n.slug).join(', ') || '(ninguna)'}`);
    console.log(`💰 Muestra /emprender: ${muestraEmprender.map((p) => `${p.nombre}=$${p.base}`).join(' | ')}`);

    const htmlMayorista = generarPaginaMayorista(articulos, rubros);
    const htmlComprar = generarPaginaComprar(nodosActivos);
    const htmlEmprender = generarPaginaEmprender(muestraEmprender);
    const htmlProductores = generarPaginaProductores();
    const cssWeb = generarCssWeb();
    const jsCoreWeb = generarJsCoreWeb();

    const llmsTxt = generarLlmsTxt(articulos, rubros, nodosActivos);
    const llmsFullTxt = generarLlmsFullTxt(articulos, rubros, nodosActivos);
    const jsonCatalog = JSON.stringify({
        empresa: 'LAMDA — Distribución Mayorista y Producción de Alimentos Saludables e Insumos',
        url_sitio: `${SITE_URL}/`,
        rutas: {
            mayorista: `${SITE_URL}/`,
            comprar: `${SITE_URL}/comprar`,
            emprender: `${SITE_URL}/emprender`,
            productores: `${SITE_URL}/productores`
        },
        portal_b2b: PORTAL_B2B_URL,
        whatsapp: `+54 9 ${WHATSAPP_DISPLAY}`,
        tiendas_activas: nodosActivos.map((n) => ({
            slug: n.slug,
            nombre_marca: n.nombre_marca,
            barrio_zona: n.barrio_zona,
            modalidades: n.modalidades_labels,
            url_tienda: n.url_tienda
        })),
        total_presentaciones_activas: articulos.length,
        rubros: rubros.map((r) => ({ rubro: r.rubro, rubro_zh: r.rubro_zh, cantidad: r.cantidad })),
        articulos
    }, null, 2);

    const fechaSitemap = new Date().toISOString().split('T')[0];
    const robotsTxt = `User-agent: *
Allow: /
Allow: /comprar
Allow: /emprender
Allow: /productores
Allow: /web-assets/
Allow: /llms.txt
Allow: /llms-full.txt
Allow: /catalogo-publico.json
Allow: /sitemap.xml

User-agent: Googlebot
Allow: /

User-agent: GPTBot
Allow: /

User-agent: OAI-SearchBot
Allow: /

User-agent: ClaudeBot
Allow: /

User-agent: PerplexityBot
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
    <loc>${SITE_URL}/comprar</loc>
    <lastmod>${fechaSitemap}</lastmod>
    <changefreq>weekly</changefreq>
    <priority>0.9</priority>
  </url>
  <url>
    <loc>${SITE_URL}/emprender</loc>
    <lastmod>${fechaSitemap}</lastmod>
    <changefreq>weekly</changefreq>
    <priority>0.9</priority>
  </url>
  <url>
    <loc>${SITE_URL}/productores</loc>
    <lastmod>${fechaSitemap}</lastmod>
    <changefreq>weekly</changefreq>
    <priority>0.9</priority>
  </url>
  <url>
    <loc>${SITE_URL}/llms.txt</loc>
    <lastmod>${fechaSitemap}</lastmod>
    <changefreq>weekly</changefreq>
    <priority>0.8</priority>
  </url>
  <url>
    <loc>${SITE_URL}/llms-full.txt</loc>
    <lastmod>${fechaSitemap}</lastmod>
    <changefreq>weekly</changefreq>
    <priority>0.7</priority>
  </url>
  <url>
    <loc>${SITE_URL}/catalogo-publico.json</loc>
    <lastmod>${fechaSitemap}</lastmod>
    <changefreq>weekly</changefreq>
    <priority>0.7</priority>
  </url>
</urlset>`;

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

/web-assets/emprender-explicativo.mp4
  Content-Type: video/mp4

/web-assets/*
  Cache-Control: public, max-age=86400
`;

    // 1. Escribir dist multipágina completo
    fs.mkdirSync(path.join(PAGINA_PUBLICA_DIST, 'comprar'), { recursive: true });
    fs.mkdirSync(path.join(PAGINA_PUBLICA_DIST, 'emprender'), { recursive: true });
    fs.mkdirSync(path.join(PAGINA_PUBLICA_DIST, 'productores'), { recursive: true });
    fs.mkdirSync(path.join(PAGINA_PUBLICA_DIST, 'privacidad'), { recursive: true });
    fs.mkdirSync(path.join(PAGINA_PUBLICA_DIST, 'eliminacion-datos'), { recursive: true });
    fs.mkdirSync(path.join(PAGINA_PUBLICA_DIST, 'web-assets'), { recursive: true });

    fs.writeFileSync(path.join(PAGINA_PUBLICA_DIST, 'index.html'), htmlMayorista, 'utf8');
    fs.writeFileSync(path.join(PAGINA_PUBLICA_DIST, 'institucional.html'), htmlMayorista, 'utf8');
    fs.writeFileSync(path.join(PAGINA_PUBLICA_DIST, 'comprar', 'index.html'), htmlComprar, 'utf8');
    fs.writeFileSync(path.join(PAGINA_PUBLICA_DIST, 'emprender', 'index.html'), htmlEmprender, 'utf8');
    fs.writeFileSync(path.join(PAGINA_PUBLICA_DIST, 'productores', 'index.html'), htmlProductores, 'utf8');
    fs.writeFileSync(path.join(PAGINA_PUBLICA_DIST, 'privacidad', 'index.html'), HTML_PRIVACIDAD, 'utf8');
    fs.writeFileSync(path.join(PAGINA_PUBLICA_DIST, 'eliminacion-datos', 'index.html'), HTML_ELIMINACION, 'utf8');
    fs.writeFileSync(path.join(PAGINA_PUBLICA_DIST, 'web-assets', 'lamda-web.css'), cssWeb, 'utf8');
    fs.writeFileSync(path.join(PAGINA_PUBLICA_DIST, 'web-assets', 'lamda-web-core.js'), jsCoreWeb, 'utf8');
    fs.writeFileSync(path.join(PAGINA_PUBLICA_DIST, '_headers'), cfHeaders, 'utf8');

    // Copiar assets WebP versionados hacia dist/web-assets/
    if (fs.existsSync(WEB_ASSETS_SRC)) {
        for (const f of fs.readdirSync(WEB_ASSETS_SRC)) {
            const src = path.join(WEB_ASSETS_SRC, f);
            const dst = path.join(PAGINA_PUBLICA_DIST, 'web-assets', f);
            if (fs.statSync(src).isFile()) fs.copyFileSync(src, dst);
        }
    }

    // 2. Espejar archivos compartidos en dist, etiquetas y logística
    const targetDirs = [PAGINA_PUBLICA_DIST, ETIQUETAS_DIR, LOGISTICA_DIR];
    for (const dir of targetDirs) {
        if (!fs.existsSync(dir)) continue;
        fs.writeFileSync(path.join(dir, 'institucional.html'), htmlMayorista, 'utf8');
        fs.writeFileSync(path.join(dir, 'llms.txt'), llmsTxt, 'utf8');
        fs.writeFileSync(path.join(dir, 'llms-full.txt'), llmsFullTxt, 'utf8');
        fs.writeFileSync(path.join(dir, 'catalogo-publico.json'), jsonCatalog, 'utf8');
        fs.writeFileSync(path.join(dir, 'robots.txt'), robotsTxt, 'utf8');
        fs.writeFileSync(path.join(dir, 'sitemap.xml'), sitemapXml, 'utf8');
        await generarFaviconsEnDir(dir);
    }

    console.log('✅ Sitio multipágina generado correctamente en pagina-publica-web/dist/');
    console.log('   • / (index.html + institucional.html)');
    console.log('   • /comprar/index.html');
    console.log('   • /emprender/index.html');
    console.log('   • /productores/index.html');
    console.log('   • /web-assets/* + /sitemap.xml + /llms.txt + /robots.txt');
}

main()
    .then(() => pool.end())
    .catch(async (err) => {
        console.error('❌ Error generando sitio multipágina:', err);
        try { await pool.end(); } catch (_) {}
        process.exit(1);
    });
