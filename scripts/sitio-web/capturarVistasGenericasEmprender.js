#!/usr/bin/env node
/**
 * Captura 4 vistas reales (WebP livianas) de la tienda y el panel de gestión
 * usando una identidad 100% GENÉRICA ("Tu Marca · Alimentos saludables")
 * y calles genéricas del Casco Urbano de La Plata.
 * - Cero nombres de clientes, prospectos o tiendas reales.
 * - Cero escrituras en PostgreSQL.
 *
 * Uso: node scripts/sitio-web/capturarVistasGenericasEmprender.js
 */

require('dotenv').config();
const http = require('http');
const fs = require('fs');
const path = require('path');
const puppeteer = require('puppeteer');

const REPO_ROOT = path.join(__dirname, '..', '..');
const OUT_DIR = path.join(REPO_ROOT, 'pagina-publica-web', 'assets');
const TIENDA_HTML_PATH = path.join(REPO_ROOT, 'src', 'produccion', 'pages', 'nodo-tienda-vecino.html');
const GESTOR_HTML_PATH = path.join(REPO_ROOT, 'src', 'produccion', 'pages', 'nodo-panel-gestor.html');

const { calcularPrecioYGananciaNetaOfertaNodo } = require(path.join(REPO_ROOT, 'src/produccion/services/nodosBarrialesService.js'));

const MIME_MAP = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.json': 'application/json; charset=utf-8',
  '.woff2': 'font/woff2'
};

const GENERIC_ISOTIPO_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120" width="120" height="120">
  <circle cx="60" cy="60" r="56" fill="#FAF7F2" stroke="#4A6B53" stroke-width="4"/>
  <circle cx="60" cy="60" r="48" fill="none" stroke="#8FA876" stroke-width="1.5" stroke-dasharray="3 3"/>
  <path d="M60 28c14 14 16 34 0 58-16-24-14-44 0-58z" fill="#4A6B53" opacity="0.16"/>
  <text x="60" y="72" text-anchor="middle" font-family="Nunito, Segoe UI, Arial, sans-serif" font-size="38" font-weight="900" fill="#35503D" letter-spacing="-1">TM</text>
  <circle cx="84" cy="36" r="5.5" fill="#C86A4B"/>
</svg>`;

function buildMockPayload() {
  const rawItems = [
    {
      id: 201,
      oferta_id: 201,
      articulo_catalogo_id: 201,
      clave: 'caju',
      familia_id: 1,
      familia_nombre: 'Frutos Secos',
      nombre_oficial: 'Castañas de Cajú Tostadas y Saladas',
      presentacion_corta: '150 g',
      presentacion_etiqueta: 'Bolsa 150 g',
      kilos_unidad: 0.15,
      base: 3320,
      foto: '/media/nodos/biblioteca-lamda/frutos_secos/ia-mww14s1d34c41fff.webp',
      ingredientes: ['Castañas de cajú', 'Sal marina'],
      destacado: true
    },
    {
      id: 202,
      oferta_id: 202,
      articulo_catalogo_id: 202,
      clave: 'mix_pasas',
      familia_id: 1,
      familia_nombre: 'Frutos Secos',
      nombre_oficial: 'Mix Frutos Secos con Pasas',
      presentacion_corta: '300 g',
      presentacion_etiqueta: 'Bolsa 300 g',
      kilos_unidad: 0.3,
      base: 3376,
      foto: '/media/nodos/biblioteca-lamda/frutos_secos/ia-mwxxle3me9bc5e26.webp',
      ingredientes: ['Maní', 'Pasas de uva', 'Almendras', 'Nueces'],
      destacado: true
    },
    {
      id: 203,
      oferta_id: 203,
      articulo_catalogo_id: 203,
      clave: 'mix_tropical',
      familia_id: 1,
      familia_nombre: 'Frutos Secos',
      nombre_oficial: 'Mix Frutos Secos Tropical',
      presentacion_corta: '300 g',
      presentacion_etiqueta: 'Bolsa 300 g',
      kilos_unidad: 0.3,
      base: 4470,
      foto: '/media/nodos/biblioteca-lamda/frutos_secos/ia-mwwcje5y90ee2224.webp',
      ingredientes: ['Chips de banana', 'Castañas', 'Almendras', 'Kiwi', 'Ananá'],
      destacado: true
    },
    {
      id: 204,
      oferta_id: 204,
      articulo_catalogo_id: 204,
      clave: 'almendras',
      familia_id: 1,
      familia_nombre: 'Frutos Secos',
      nombre_oficial: 'Almendras Peladas',
      presentacion_corta: '150 g',
      presentacion_etiqueta: 'Bolsa 150 g',
      kilos_unidad: 0.15,
      base: 5485,
      foto: '/media/nodos/biblioteca-lamda/frutos_secos/ia-mwvfaz41e80b3a21.webp',
      ingredientes: ['Almendras peladas'],
      destacado: false
    },
    {
      id: 205,
      oferta_id: 205,
      articulo_catalogo_id: 205,
      clave: 'avena',
      familia_id: 2,
      familia_nombre: 'Cereales',
      nombre_oficial: 'Avena Arrollada Instantánea',
      presentacion_corta: '1 kg',
      presentacion_etiqueta: 'Bolsa 1 kg',
      kilos_unidad: 1.0,
      base: 2804,
      foto: '/media/nodos/biblioteca-lamda/cereales/ia-mx7cmtojceb88a99.webp',
      ingredientes: ['Avena arrollada'],
      destacado: false
    }
  ];

  const ofertasBase = rawItems.map((it) => {
    const calc = calcularPrecioYGananciaNetaOfertaNodo({
      costoBaseLamda: it.base,
      margenPct: 30,
      ivaPct: 21,
      iibbPct: 4
    });
    const mediaObj = {
      id: `foto-${it.id}`,
      tipo: 'foto',
      url: it.foto,
      poster_url: it.foto,
      width: 800,
      height: 800,
      duration_sec: null,
      tiene_audio: false,
      origen_lamda_base: true,
      orden: 1
    };
    return {
      id: it.id,
      oferta_id: it.oferta_id,
      articulo_catalogo_id: it.articulo_catalogo_id,
      sku_nodo: '',
      clave_producto_base: it.clave,
      jerarquia_b2b: {
        familia_id: it.familia_id,
        familia_nombre: it.familia_nombre,
        articulo_principal: it.familia_nombre,
        sub_categoria: null,
        ruta_jerarquica: [it.familia_nombre],
        ruta_compacta: [it.familia_nombre]
      },
      nombre_base_oficial: it.nombre_oficial,
      nombre_oficial_lamda: it.nombre_oficial,
      nombre_base_vidriera: it.nombre_oficial,
      nombre_vidriera_grupo: '',
      nombre_vidriera_personalizado: '',
      categoria_vidriera_grupo: '',
      categoria_oficial_lamda: it.familia_nombre,
      categoria_familiar: it.familia_nombre,
      presentacion_corta: it.presentacion_corta,
      presentacion_etiqueta: it.presentacion_etiqueta,
      nombre_publico: `${it.nombre_oficial} x ${it.presentacion_corta}`,
      kilos_unidad: it.kilos_unidad,
      flujo_lamda: 2,
      linea_negocio: 2,
      es_combo: false,
      stock_armable: null,
      stock_disponible: 40,
      disponibilidad_stock_modo: 'AUTO',
      requiere_consultar: false,
      requiere_consultar_real: false,
      estado_disponibilidad: 'DISPONIBLE',
      unidades_disponibles: 40,
      publicado_tienda: true,
      precio_base_nodo_final: it.base,
      margen_gestor_pct: 30,
      ganancia_unitaria_gestor: calc.ganancia_neta_nodo,
      precio_venta_vecino: calc.precio_tienda,
      destacado_tienda: it.destacado,
      mostrar_ingredientes: true,
      tiene_desglose_ingredientes: true,
      ingredientes_comerciales: it.ingredientes,
      imagen_origen_modo: 'LAMDA_BASE',
      imagen_origen_modo_grupo: 'LAMDA_BASE',
      imagen_origen_modo_efectivo: 'LAMDA_BASE',
      mostrar_imagen: true,
      imagen_base_lamda: { url: it.foto, width: 800, height: 800 },
      foto_propia_grupo: null,
      portada_modo: 'AUTO',
      portada_activa: mediaObj,
      galeria_multimedia: [mediaObj],
      videos_vidriera: [],
      fotos_vidriera: [{ id: `foto-${it.id}`, url: it.foto, width: 800, height: 800, orden: 1 }]
    };
  });

  const nodo = {
    id: 199,
    codigo_nodo: 'TM-01',
    slug: 'tu-marca-demo',
    nombre_marca: 'Tu Marca',
    bajada_marca: 'Alimentos saludables',
    subtitulo_marca: 'Alimentos saludables',
    modo_vidriera_tienda: 'CUADRICULA',
    modo_prueba: false,
    otp_requerido_alta: false,
    gestor_nombre: 'Tu Marca',
    nombre_contacto_efectivo: 'Tu Marca',
    gestor_telefono: '5492210000000',
    whatsapp_tienda_efectivo: '5492210000000',
    barrio_zona: 'Tu zona · La Plata',
    direccion_retiro: 'Tu punto de retiro',
    latitud_nodo: -34.9205,
    longitud_nodo: -57.9536,
    solo_transferencia_bancaria: false,
    cobro_efectivo_entrega: true,
    perfil_operativo: 'VECINOS',
    alicuota_iva_margen_pct: 21,
    alicuota_iibb_margen_pct: 4,
    permite_productos_locales_retiro: false,
    politica_empaque: { costo_empaque_lamda: 0, modo: 'INCLUIDO' },
    modulos_activos: {
      retiro_punto: true,
      reparto_zonal: true,
      hoja_de_ruta: true,
      envio_paqueteria: false,
      venta_continua_24_7: false,
      despacho_desde_lamda: false,
      canasto_consolidado: true,
      cobro_efectivo_entrega: true,
      mostrador_entrega_rapida: false,
      checkout_omitir_paso_entrega_si_unico: false,
      mostrar_horarios_comerciales: true,
      ocultar_franja_info_superior: false,
      abastecimiento_modo: 'entrega_lamda',
      etiqueta_zpl_formato: 'vecinal',
      productos_locales_retiro: false
    },
    tema_visual: {
      logos: { isotipo: '/img/tu-marca-isotipo.svg' },
      paleta: {
        primario: '#4A6B53',
        primario_oscuro: '#35503D',
        terracota: '#C86A4B',
        terracota_oscuro: '#A65238',
        fondo: '#FAF7F2',
        superficie_calida: '#F3ECE2',
        borde: '#E5DACB',
        texto: '#2C3A30',
        texto_secundario: '#627065',
        tarjeta: '#FFFFFF',
        pistacho: '#8FA876',
        pistacho_suave: '#ECF3E5',
        pistacho_texto: '#35503D',
        ocre: '#D89B4C',
        amarillo_sol: '#F8CA76'
      },
      tipografia: {
        familia: "'Nunito', sans-serif",
        google_font: 'Nunito:wght@500;600;700;800;900'
      },
      logo_incluye_texto: false,
      apariencia: {
        schema_version: 1,
        preset_base: 'EDITORIAL_MINIMALISTA',
        catalogo_layout: 'GRILLA',
        catalogo_agrupacion: 'PLANO_POR_FAMILIA',
        tarjeta_proporcion: '1_1',
        tarjeta_densidad: 'ESTANDAR',
        iconografia: 'MINIMALISTA_SVG',
        franja_superior: 'VISIBLE',
        fallback_sin_foto: 'SVG_CATEGORIA',
        mostrar_video_bienvenida: false,
        bloquear_edicion_gestor: false,
        overrides_avanzados: {}
      }
    }
  };

  const pedidos = [
    {
      id: 601,
      codigo_pedido: 'TM-104',
      vecino_nombre: 'Camila Torres',
      vecino_telefono: '5492214001101',
      modalidad_entrega: 'ENVIO_BARRIAL',
      estado_operativo: 'LISTO_ENTREGA',
      hito_tracking_actual: 4,
      en_hoja_ruta: true,
      orden_reparto: 1,
      pago_confirmado: true,
      total_vecino: 14516,
      direccion_entrega: 'Calle 48 N° 842',
      entrecalles_referencia: 'e/ 11 y 12 · La Plata',
      latitud: -34.9189,
      longitud: -57.9517,
      gps_origen: 'GESTOR_MAPA',
      es_simulacion: false,
      items: []
    },
    {
      id: 602,
      codigo_pedido: 'TM-105',
      vecino_nombre: 'Lucas Herrera',
      vecino_telefono: '5492214001102',
      modalidad_entrega: 'ENVIO_BARRIAL',
      estado_operativo: 'LISTO_ENTREGA',
      hito_tracking_actual: 4,
      en_hoja_ruta: true,
      orden_reparto: 2,
      pago_confirmado: true,
      total_vecino: 10760,
      direccion_entrega: 'Diagonal 74 N° 1630',
      entrecalles_referencia: 'e/ 15 y 16 · Portón gris',
      latitud: -34.9212,
      longitud: -57.9554,
      gps_origen: 'GESTOR_MAPA',
      es_simulacion: false,
      items: []
    },
    {
      id: 603,
      codigo_pedido: 'TM-106',
      vecino_nombre: 'Valeria Gómez',
      vecino_telefono: '5492214001103',
      modalidad_entrega: 'ENVIO_BARRIAL',
      estado_operativo: 'LISTO_ENTREGA',
      hito_tracking_actual: 4,
      en_hoja_ruta: true,
      orden_reparto: 3,
      pago_confirmado: false,
      total_vecino: 8705,
      direccion_entrega: 'Calle 12 N° 1420',
      entrecalles_referencia: 'e/ 61 y 62 · Timbre PB',
      latitud: -34.9241,
      longitud: -57.9498,
      gps_origen: 'GESTOR_MAPA',
      es_simulacion: false,
      items: []
    },
    {
      id: 604,
      codigo_pedido: 'TM-107',
      vecino_nombre: 'Tomás Ruiz',
      vecino_telefono: '5492214001104',
      modalidad_entrega: 'ENVIO_BARRIAL',
      estado_operativo: 'LISTO_ENTREGA',
      hito_tracking_actual: 4,
      en_hoja_ruta: true,
      orden_reparto: 4,
      pago_confirmado: true,
      total_vecino: 11476,
      direccion_entrega: 'Calle 54 N° 715',
      entrecalles_referencia: 'e/ 9 y 10 · La Plata',
      latitud: -34.9168,
      longitud: -57.9472,
      gps_origen: 'GESTOR_MAPA',
      es_simulacion: false,
      items: []
    }
  ];

  const portal = {
    ok: true,
    nodo,
    sesion_gestor: { es_superadmin: false, usuario: 'tumarca' },
    modo_laboratorio: false,
    proxima_entrega: {
      fecha_entrega_iso: '2026-12-24',
      fecha_entrega_label: 'Jueves · Tu zona',
      texto_corto: 'Próxima entrega: Jueves en tu zona',
      cierre_pedidos_label: 'Martes 20:00 hs'
    },
    ofertas_publicadas: ofertasBase,
    todas_ofertas_gestor: ofertasBase,
    productos_locales: [],
    reservas_locales_puras: [],
    catalogo_base_disponible: [],
    propuestas_nodo: [],
    propuestas_combos_nodo: [],
    articulos_elegibles_combo: [],
    combos_cotizados_catalogo: [],
    pedidos_nodo: pedidos,
    movimientos_cta_cte: [],
    liquidaciones_nodo: [],
    ingredientes_sugeribles: [],
    familias_bunker_oficiales: [
      { id: 1, nombre: 'Frutos Secos' },
      { id: 2, nombre: 'Cereales' }
    ]
  };

  const liquidacion = {
    ok: true,
    lotes: [
      {
        id: 701,
        nodo_id: 199,
        codigo_canasto: 'SEMANA-12',
        fecha_entrega_label: 'Jueves · Tu zona',
        liquidacion_cerrada: true,
        cuadro_liquidacion: {
          total_venta_vecinos: 148500,
          total_base_lamda: 114231,
          total_retencion_fiscal_margen: 7318,
          total_costo_empaque_lamda: 0,
          ganancia_neta_gestor: 26951,
          transferencias_conciliadas_lamda: 148500,
          transferencias_esperadas: 148500,
          efectivo_cobrado_mano_gestor: 0,
          efectivo_esperado: 0,
          pedidos_pagos_confirmados: 14,
          total_pedidos: 14,
          todos_pagos_confirmados: true,
          titulo_resultado: 'Liquidación semanal cerrada',
          explicacion_compensacion: 'LAMDA te transfiere $26.951 limpios a tu cuenta'
        }
      }
    ]
  };

  return { portal, liquidacion };
}

function startMockServer(mockData) {
  const mediaCache = new Map();
  return new Promise((resolve) => {
    const server = http.createServer(async (req, res) => {
      try {
        const parsed = new URL(req.url, 'http://127.0.0.1');
        const pathname = parsed.pathname;

        if (pathname === '/tienda/tu-marca-demo') {
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          return res.end(fs.readFileSync(TIENDA_HTML_PATH, 'utf8'));
        }
        if (pathname === '/gestor/tu-marca-demo') {
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          return res.end(fs.readFileSync(GESTOR_HTML_PATH, 'utf8'));
        }
        if (pathname === '/img/tu-marca-isotipo.svg') {
          res.writeHead(200, { 'Content-Type': 'image/svg+xml' });
          return res.end(GENERIC_ISOTIPO_SVG);
        }
        if (pathname.startsWith('/shared/')) {
          const filePath = path.join(REPO_ROOT, 'src', pathname);
          if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
            const ext = path.extname(filePath).toLowerCase();
            res.writeHead(200, { 'Content-Type': MIME_MAP[ext] || 'application/octet-stream' });
            return res.end(fs.readFileSync(filePath));
          }
          res.writeHead(404);
          return res.end('Not found');
        }
        if (pathname.startsWith('/media/nodos/')) {
          if (mediaCache.has(pathname)) {
            const cached = mediaCache.get(pathname);
            res.writeHead(200, { 'Content-Type': cached.type, 'Cache-Control': 'public, max-age=3600' });
            return res.end(cached.buf);
          }
          const remoteUrl = `https://tienda.lamdaser.com${pathname}`;
          const resp = await fetch(remoteUrl);
          if (!resp.ok) {
            res.writeHead(resp.status);
            return res.end('Media error');
          }
          const buf = Buffer.from(await resp.arrayBuffer());
          const type = resp.headers.get('content-type') || 'image/webp';
          mediaCache.set(pathname, { buf, type });
          res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'public, max-age=3600' });
          return res.end(buf);
        }

        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        if (pathname === '/api/produccion/nodos/portal/tu-marca-demo') {
          res.writeHead(200);
          return res.end(JSON.stringify(mockData.portal));
        }
        if (pathname === '/api/produccion/nodos/liquidacion/tablero') {
          res.writeHead(200);
          return res.end(JSON.stringify(mockData.liquidacion));
        }
        if (pathname.includes('/compradores')) {
          res.writeHead(200);
          return res.end(JSON.stringify({ ok: true, compradores: [], resumen: { total_compradores: 14, con_pedido_activo: 4, recurrentes: 9, verificados: 12, con_ensayos_prueba: 0 } }));
        }
        if (pathname.includes('/actividad-diaria')) {
          res.writeHead(200);
          return res.end(JSON.stringify({ ok: true, dias: [] }));
        }
        if (pathname.includes('/kit-compartir')) {
          res.writeHead(200);
          return res.end(JSON.stringify({ ok: true, url_publica: 'https://lamdaser.com/emprender' }));
        }
        if (pathname.includes('/telemetria') || pathname.includes('/resenas')) {
          res.writeHead(200);
          return res.end(JSON.stringify({ ok: true, resenas: [], promedio: 0, total: 0 }));
        }
        if (pathname.includes('/postventa')) {
          res.writeHead(200);
          return res.end(JSON.stringify({ ok: true, items: [], resumen: { abiertos: 0, reclamos: 0 } }));
        }
        if (pathname.endsWith('/manifest.webmanifest') || pathname.includes('manifest')) {
          res.writeHead(200);
          return res.end(JSON.stringify({ name: 'Tu Marca' }));
        }
        if (pathname.startsWith('/api/')) {
          res.writeHead(200);
          return res.end(JSON.stringify({ ok: true }));
        }
        res.writeHead(404);
        return res.end('Not found');
      } catch (err) {
        console.error('MOCK SERVER ERROR:', err.message);
        res.writeHead(500);
        res.end('Internal error');
      }
    });

    server.listen(0, '127.0.0.1', () => {
      resolve({ server, baseUrl: `http://127.0.0.1:${server.address().port}` });
    });
  });
}

async function waitForImages(page) {
  await page.evaluate(async () => {
    const imgs = Array.from(document.querySelectorAll('img'));
    await Promise.all(imgs.map((img) => {
      if (img.complete) return Promise.resolve();
      return new Promise((res) => {
        img.addEventListener('load', res, { once: true });
        img.addEventListener('error', res, { once: true });
        setTimeout(res, 7000);
      });
    }));
  });
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const mockData = buildMockPayload();
  const { server, baseUrl } = await startMockServer(mockData);
  const browser = await puppeteer.launch({
    headless: 'new',
    args: ['--no-sandbox', '--disable-setuid-sandbox']
  });

  try {
    // 1. Tienda pública genérica ("Tu Marca · Alimentos saludables")
    const page1 = await browser.newPage();
    await page1.setViewport({ width: 390, height: 700, deviceScaleFactor: 2 });
    await page1.goto(`${baseUrl}/tienda/tu-marca-demo`, { waitUntil: 'networkidle2', timeout: 30000 });
    await new Promise((r) => setTimeout(r, 1200));
    await page1.evaluate(() => {
      Array.from(document.querySelectorAll('div, section, aside')).forEach((el) => {
        const txt = (el.textContent || '').trim();
        if (el.children.length <= 3 && /Vista previa en vivo/i.test(txt) && txt.length < 120) el.remove();
        if (/Guardar acceso directo en mi escritorio/i.test(txt) && el.offsetHeight > 60 && el.offsetHeight < 400) el.remove();
      });
      document.querySelectorAll('#pwa-install-banner, #banner-dispositivo-admin, .pwa-banner, .pwa-install-card, [data-testid="banner-admin-dispositivo"]').forEach((el) => el.remove());
      const pillFs = Array.from(document.querySelectorAll('button')).find((b) => b.textContent.trim() === 'Frutos Secos');
      if (pillFs) pillFs.click();
    });
    await new Promise((r) => setTimeout(r, 500));
    await page1.evaluate(() => {
      document.querySelectorAll('img').forEach((img) => {
        if ((img.getAttribute('src') || '').includes('icon-tienda-180')) {
          const card = img.closest('div[style*="border"], section, aside, .card');
          if (card && /acceso directo/i.test(card.textContent || '')) card.remove();
        }
      });
      window.scrollTo(0, 0);
    });
    await waitForImages(page1);
    await new Promise((r) => setTimeout(r, 400));
    await page1.screenshot({ path: path.join(OUT_DIR, 'emprender-tienda.webp'), type: 'webp', quality: 86, fullPage: false });
    await page1.close();

    // 2. Panel Márgenes y Precios
    const page2 = await browser.newPage();
    await page2.setViewport({ width: 400, height: 900, deviceScaleFactor: 2 });
    await page2.evaluateOnNewDocument(() => {
      localStorage.setItem('lamda_nodo_gestor_token_tu-marca-demo', 'mock-token-tumarca');
    });
    await page2.goto(`${baseUrl}/gestor/tu-marca-demo#ofertas`, { waitUntil: 'networkidle2', timeout: 30000 });
    await new Promise((r) => setTimeout(r, 1200));
    await page2.evaluate(() => {
      const famHead = document.querySelector('[data-fam-key*="frutos_secos"] .gestor-fam-head');
      if (famHead && famHead.getAttribute('aria-expanded') !== 'true') famHead.click();
    });
    await new Promise((r) => setTimeout(r, 400));
    await page2.evaluate(() => {
      ['caju', 'mix_pasas'].forEach((k) => {
        const g = document.querySelector(`[data-clave-grupo="${k}"]`);
        if (g && g.getAttribute('data-open') !== 'true') {
          const head = g.querySelector('.gestor-grp-head');
          if (head) head.click();
        }
      });
    });
    await new Promise((r) => setTimeout(r, 500));
    await page2.evaluate(() => {
      document.querySelectorAll('.gestor-grp-acc').forEach((el) => {
        const k = el.getAttribute('data-clave-grupo');
        if (k !== 'caju' && k !== 'mix_pasas') el.style.display = 'none';
      });
      ['caju', 'mix_pasas'].forEach((k, idx) => {
        const body = document.querySelector(`[data-testid="grp-body-${k}"]`);
        if (!body) return;
        Array.from(body.children).forEach((ch, ci) => {
          if (ci === 0 || ci === 1) ch.style.display = 'none';
          if (ci === 3 && idx === 0) ch.style.display = 'none';
        });
      });
      const famBody = document.querySelector('[data-fam-key*="frutos_secos"] .gestor-fam-body');
      if (famBody) {
        famBody.style.background = '#f8fafc';
        famBody.style.padding = '8px';
        famBody.style.borderRadius = '12px';
        famBody.id = 'capture-margenes-box';
      }
    });
    await waitForImages(page2);
    await new Promise((r) => setTimeout(r, 300));
    const elMarg = await page2.$('#capture-margenes-box');
    await (elMarg || page2).screenshot({ path: path.join(OUT_DIR, 'emprender-margenes.webp'), type: 'webp', quality: 86 });
    await page2.close();

    // 3. Panel Hoja de Ruta (calles genéricas de La Plata)
    const page3 = await browser.newPage();
    await page3.setViewport({ width: 400, height: 950, deviceScaleFactor: 2 });
    await page3.evaluateOnNewDocument(() => {
      localStorage.setItem('lamda_nodo_gestor_token_tu-marca-demo', 'mock-token-tumarca');
    });
    await page3.goto(`${baseUrl}/gestor/tu-marca-demo#reparto`, { waitUntil: 'networkidle2', timeout: 30000 });
    await new Promise((r) => setTimeout(r, 1200));
    const repInfo = await page3.evaluate(() => {
      const hero = document.querySelector('.reparto-next-hero');
      const stops = Array.from(document.querySelectorAll('.reparto-stop-card'));
      if (stops.length > 1 && hero) stops[0].style.display = 'none';
      const visibleStop = stops.find((s) => s.style.display !== 'none') || null;
      const darkHeader = hero ? hero.previousElementSibling : null;
      return {
        hasSimBanner: Boolean(document.querySelector('[data-testid="banner-hoja-ruta-simulacion"]')),
        hasPinWarn: Boolean(document.querySelector('[data-testid^="badge-pin-sospechoso"]')),
        darkRect: darkHeader ? darkHeader.getBoundingClientRect().toJSON() : null,
        heroRect: hero ? hero.getBoundingClientRect().toJSON() : null,
        stopRect: visibleStop ? visibleStop.getBoundingClientRect().toJSON() : null
      };
    });
    const outRuta = path.join(OUT_DIR, 'emprender-ruta.webp');
    if (repInfo.darkRect && repInfo.heroRect) {
      const pad = 8;
      const bottomY = repInfo.stopRect ? repInfo.stopRect.bottom : repInfo.heroRect.bottom;
      const clipX = Math.max(0, Math.floor(Math.min(repInfo.darkRect.x, repInfo.heroRect.x) - pad));
      const clipY = Math.max(0, Math.floor(repInfo.darkRect.y - pad));
      const clipW = Math.min(400 - clipX, Math.ceil(Math.max(repInfo.darkRect.width, repInfo.heroRect.width) + pad * 2));
      const clipH = Math.ceil((bottomY - repInfo.darkRect.y) + pad * 2);
      await page3.screenshot({ path: outRuta, type: 'webp', quality: 86, clip: { x: clipX, y: clipY, width: clipW, height: clipH } });
    } else {
      await page3.screenshot({ path: outRuta, type: 'webp', quality: 86 });
    }
    console.log('RUTA_INFO:', JSON.stringify({ hasSimBanner: repInfo.hasSimBanner, hasPinWarn: repInfo.hasPinWarn }));
    await page3.close();

    // 4. Panel Liquidaciones claras
    const page4 = await browser.newPage();
    await page4.setViewport({ width: 400, height: 900, deviceScaleFactor: 2 });
    await page4.evaluateOnNewDocument(() => {
      localStorage.setItem('lamda_nodo_gestor_token_tu-marca-demo', 'mock-token-tumarca');
    });
    await page4.goto(`${baseUrl}/gestor/tu-marca-demo#liquidacion`, { waitUntil: 'networkidle2', timeout: 30000 });
    await new Promise((r) => setTimeout(r, 1200));
    const liqRect = await page4.evaluate(() => {
      const target = Array.from(document.querySelectorAll('.card')).find((c) => /SEMANA-12/i.test(c.textContent || ''));
      if (!target) return null;
      const kpiGrid = target.querySelector('div[style*="grid-template-columns"]');
      if (kpiGrid && kpiGrid.children.length === 3) {
        kpiGrid.style.gridTemplateColumns = '1fr 1fr';
        kpiGrid.children[2].style.gridColumn = '1 / -1';
        kpiGrid.children[2].style.display = 'flex';
        kpiGrid.children[2].style.justifyContent = 'space-between';
        kpiGrid.children[2].style.alignItems = 'center';
        const valEl = kpiGrid.children[2].children[1];
        if (valEl) {
          valEl.style.fontSize = '1.38rem';
          valEl.style.marginTop = '0';
        }
      }
      target.scrollIntoView({ block: 'center' });
      return target.getBoundingClientRect().toJSON();
    });
    const outLiq = path.join(OUT_DIR, 'emprender-liquidacion.webp');
    if (liqRect) {
      await new Promise((r) => setTimeout(r, 200));
      const pad = 8;
      const clipX = Math.max(0, Math.floor(liqRect.x - pad));
      const clipY = Math.max(0, Math.floor(liqRect.y - pad));
      const clipW = Math.min(400 - clipX, Math.ceil(liqRect.width + pad * 2));
      const clipH = Math.ceil(liqRect.height + pad * 2);
      await page4.screenshot({ path: outLiq, type: 'webp', quality: 86, clip: { x: clipX, y: clipY, width: clipW, height: clipH } });
    } else {
      await page4.screenshot({ path: outLiq, type: 'webp', quality: 86 });
    }
    await page4.close();

    const files = ['emprender-tienda.webp', 'emprender-margenes.webp', 'emprender-ruta.webp', 'emprender-liquidacion.webp'];
    for (const f of files) {
      const st = fs.statSync(path.join(OUT_DIR, f));
      console.log(`✅ ${f}: ${(st.size / 1024).toFixed(1)} KB`);
    }
  } finally {
    await browser.close();
    server.close();
  }
  process.exit(0);
}

main().catch((err) => {
  console.error('❌ Error capturando vistas genéricas:', err);
  process.exit(1);
});
