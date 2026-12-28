#!/usr/bin/env node
'use strict';

/**
 * Generador Parametrizable de Kit Comercial para Comercios de Cercanía — Punto de Retiro (`LOCALES`)
 * ---------------------------------------------------------------------------------------------------
 * Pensado para comercios PROSPECTO en etapa previa / standby (kioscos, autoservicios, almacenes):
 *   - JAMÁS crea filas prematuras en `nodos_maestro`, `bunker_clientes` ni `nodos_ofertas_gestor`.
 *   - Lee precios reales de `public.nodos_articulos_catalogo` en modo solo lectura (con fallback al JSON).
 *   - Toma capturas reales HD usando un servidor HTTP mock efímero que sirve los HTML reales de
 *     `nodo-tienda-vecino.html` y `nodo-panel-gestor.html` con `perfil_operativo: 'LOCALES'`.
 *   - Genera 2 piezas complementarias listas para WhatsApp en `reports/`:
 *       1. Video vertical 9:16 (720×1280, 24 fps, H.264 Main + AAC 48kHz, voz Gemini TTS rioplatense).
 *       2. PDF de 1 sola carilla A4 (limpio, cálido, legible desde el celular sin zoom).
 *   - Registra/actualiza idempotentemente el estadio previo en:
 *       `scripts/kit-comercios/registro-prospectos-locales.json`
 *     (y opcionalmente en `public.bunker_prospectos` únicamente si se pasa `--registrar-prospecto`).
 *
 * Uso:
 *   node scripts/generarKitComercioRetiro.js --config scripts/kit-comercios/comercios/autoservicio-a60.json
 *   Flags opcionales:
 *     --solo-video          Genera solo MP4 + poster
 *     --solo-pdf            Genera solo PDF de 1 carilla
 *     --reuse-audio         Reutiliza WAVs de TTS existentes en tmp/kit-comercios/<slug>/audio
 *     --reuse-scenes=a,b    Reutiliza audio de todas excepto las escenas indicadas (ej: --reuse-scenes=apertura)
 *     --reuse-captures      Reutiliza capturas PNG existentes en tmp/kit-comercios/<slug>/captures
 *     --registrar-prospecto Upsert idempotente SOLO en public.bunker_prospectos (convertido_cliente_id = NULL)
 *     --estado-previa=X     Actualiza seguimiento_previa.estado en JSON y registro maestro
 */

require('dotenv').config();
const http = require('http');
const fs = require('fs');
const path = require('path');
const { spawn, execFileSync } = require('child_process');
const puppeteer = require('puppeteer');
const sharp = require('sharp');
const QRCode = require('qrcode');
const ffmpegPath = require('ffmpeg-static');

const db = require('../src/produccion/config/database');
const { calcularEscaleraTiendaNodo } = require('../src/produccion/services/nodosCostosCanonicoService');
const {
    leerCredencialesGeminiEnCaliente,
    registrarEventoIaSistema
} = require('../src/services/iaCreditoMonitorService');

const ROOT_DIR = path.resolve(__dirname, '..');
const LOGO_LAMDA_PATH = path.join(ROOT_DIR, 'src', 'app-etiquetas', 'img', 'logo_LAMDA.png');
const TIENDA_HTML_PATH = path.join(ROOT_DIR, 'src', 'produccion', 'pages', 'nodo-tienda-vecino.html');
const GESTOR_HTML_PATH = path.join(ROOT_DIR, 'src', 'produccion', 'pages', 'nodo-panel-gestor.html');
const REGISTRO_PATH = path.join(ROOT_DIR, 'scripts', 'kit-comercios', 'registro-prospectos-locales.json');

const VIDEO_W = 720;
const VIDEO_H = 1280;
const FPS = 24;

const ESTADOS_PREVIA_VALIDOS = new Set([
    'PREVIA_PROPUESTA_LISTA',
    'PROPUESTA_ENVIADA',
    'STANDBY_LO_PIENSA',
    'REUNION_COORDINADA',
    'LISTO_ALTA_MODO_PRUEBA',
    'DESCARTADO'
]);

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

function parseArgs(argv) {
    const args = {
        config: '',
        soloVideo: false,
        soloPdf: false,
        reuseAudio: false,
        regenScenes: new Set(),
        reuseCaptures: false,
        registrarProspecto: false,
        estadoPrevia: ''
    };
    for (let i = 2; i < argv.length; i++) {
        const a = argv[i];
        if (a === '--config' && argv[i + 1]) args.config = argv[++i];
        else if (a.startsWith('--config=')) args.config = a.slice('--config='.length);
        else if (a === '--solo-video') args.soloVideo = true;
        else if (a === '--solo-pdf') args.soloPdf = true;
        else if (a === '--reuse-audio') args.reuseAudio = true;
        else if (a === '--reuse-captures') args.reuseCaptures = true;
        else if (a === '--registrar-prospecto') args.registrarProspecto = true;
        else if (a.startsWith('--regen-scenes=')) {
            args.reuseAudio = true;
            a.slice('--regen-scenes='.length).split(',').map(s => s.trim()).filter(Boolean).forEach(s => args.regenScenes.add(s));
        } else if (a.startsWith('--estado-previa=')) {
            args.estadoPrevia = a.slice('--estado-previa='.length).trim().toUpperCase();
        }
    }
    return args;
}

function validarEntornoLaboratorio() {
    const dbName = String(process.env.DB_NAME || '').trim().toLowerCase();
    const flagLab = String(process.env.LAMDA_MODO_LABORATORIO || process.env.MODO_LABORATORIO || '').trim().toLowerCase();
    if (dbName !== 'etiquetas_pruebas' && flagLab !== 'true' && flagLab !== '1') {
        throw new Error('BLOQUEADO: Este script solo puede ejecutarse en Modo Laboratorio (etiquetas_pruebas).');
    }
}

function escHtml(raw) {
    return String(raw ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function fmtArs(n) {
    return '$' + Math.round(Number(n || 0)).toLocaleString('es-AR');
}

function fileToDataUrl(filePath, mime = 'image/png') {
    return `data:${mime};base64,${fs.readFileSync(filePath).toString('base64')}`;
}

function wrapPcmToWav(pcmBuf, sampleRate = 24000, channels = 1, bitsPerSample = 16) {
    const byteRate = sampleRate * channels * (bitsPerSample / 8);
    const blockAlign = channels * (bitsPerSample / 8);
    const header = Buffer.alloc(44);
    header.write('RIFF', 0);
    header.writeUInt32LE(36 + pcmBuf.length, 4);
    header.write('WAVE', 8);
    header.write('fmt ', 12);
    header.writeUInt32LE(16, 16);
    header.writeUInt16LE(1, 20);
    header.writeUInt16LE(channels, 22);
    header.writeUInt32LE(sampleRate, 24);
    header.writeUInt32LE(byteRate, 28);
    header.writeUInt16LE(blockAlign, 32);
    header.writeUInt16LE(bitsPerSample, 34);
    header.write('data', 36);
    header.writeUInt32LE(pcmBuf.length, 40);
    return Buffer.concat([header, pcmBuf]);
}

function leerDuracionWavSeg(wavPath) {
    const buf = fs.readFileSync(wavPath);
    let offset = 12;
    let byteRate = 0;
    let dataSize = 0;
    while (offset + 8 <= buf.length) {
        const chunkId = buf.toString('ascii', offset, offset + 4);
        const chunkSize = buf.readUInt32LE(offset + 4);
        if (chunkId === 'fmt ' && offset + 20 <= buf.length) {
            byteRate = buf.readUInt32LE(offset + 16);
        } else if (chunkId === 'data') {
            dataSize = chunkSize;
            break;
        }
        offset += 8 + chunkSize + (chunkSize % 2);
    }
    if (!byteRate || !dataSize) return 0;
    return dataSize / byteRate;
}

function runFfmpegSync(args) {
    return execFileSync(ffmpegPath, ['-y', '-hide_banner', '-loglevel', 'error', ...args], {
        stdio: ['ignore', 'pipe', 'pipe']
    });
}

// ============================================================================
// 1. LECTURA SOLO-LECTURA DEL CATÁLOGO REAL Y CÁLCULO DE GANANCIA LIMPIA
// ============================================================================
async function resolverProductosConPreciosReales(cfg) {
    const margenPct = Number(cfg.margen_referencia_pct ?? 28);
    const ejemplosCfg = Array.isArray(cfg.productos_ejemplo_skus) ? cfg.productos_ejemplo_skus : [];
    const extraCfg = Array.isArray(cfg.productos_vista_extra) ? cfg.productos_vista_extra : [];
    const todos = [...ejemplosCfg, ...extraCfg];
    const skus = [...new Set(todos.map(p => String(p.sku || '').trim()).filter(Boolean))];

    const mapDb = new Map();
    if (skus.length > 0) {
        const res = await db.query(
            `SELECT sku_nodo, nombre_publico, presentacion_etiqueta, categoria_familiar,
                    kilos_unidad, precio_base_nodo_final, COALESCE(iva_pct, 21) AS iva_pct,
                    COALESCE(iibb_pct, 4) AS iibb_pct
             FROM public.nodos_articulos_catalogo
             WHERE activo = true
               AND COALESCE(precio_base_nodo_final, 0) > 0
               AND UPPER(TRIM(sku_nodo)) = ANY($1::text[])`,
            [skus.map(s => s.toUpperCase())]
        );
        for (const r of res.rows) {
            mapDb.set(String(r.sku_nodo || '').trim().toUpperCase(), r);
        }
    }

    const totalActivosRes = await db.query(
        `SELECT COUNT(*)::int AS total
         FROM public.nodos_articulos_catalogo
         WHERE activo = true AND COALESCE(precio_base_nodo_final, 0) > 0`
    );
    const totalCatalogoActivo = Number(totalActivosRes.rows[0]?.total || 120);

    const enriquecer = (item, idx) => {
        const key = String(item.sku || '').trim().toUpperCase();
        const row = mapDb.get(key);
        const base = row ? Number(row.precio_base_nodo_final) : Number(item.fallback_base || 0);
        const ivaPct = row ? Number(row.iva_pct || 21) : Number(item.iva_pct || 21);
        const iibbPct = row ? Number(row.iibb_pct || 4) : 4;
        const calc = calcularEscaleraTiendaNodo({
            costoBaseLamda: base,
            margenPct,
            ivaPct,
            iibbPct
        });
        return {
            id: 500 + idx,
            sku: item.sku,
            nombre: item.nombre || (row ? row.nombre_publico : item.sku),
            presentacion: item.presentacion || (row ? row.presentacion_etiqueta : ''),
            familia: item.familia || (row ? row.categoria_familiar : 'Frutos Secos'),
            kilos_unidad: row ? Number(row.kilos_unidad || 0.3) : 0.3,
            base: calc.costo_base_lamda,
            margen_pct: calc.margen_pct,
            precio_tienda: calc.precio_tienda,
            ganancia_limpia: calc.ganancia_neta_nodo,
            retencion_fiscal: calc.retencion_fiscal_unitaria,
            iva_pct: ivaPct,
            iibb_pct: iibbPct,
            foto: item.foto || '',
            origen_precio: row ? 'DB_LAB_VIVO' : 'FALLBACK_JSON'
        };
    };

    const ejemplos = ejemplosCfg.map((p, i) => enriquecer(p, i));
    const extras = extraCfg.map((p, i) => enriquecer(p, i + 20));
    return { ejemplos, extras, totalCatalogoActivo, margenPct };
}

// ============================================================================
// 2. GESTIÓN DE ESTADIO PREVIO / STANDBY (CERO ALTA EN NODOS_MAESTRO)
// ============================================================================
async function upsertRegistroProspectoLocal(cfg, cfgPath, { registrarEnDb = false, estadoOverride = '' } = {}) {
    const prev = (cfg.seguimiento_previa && typeof cfg.seguimiento_previa === 'object') ? cfg.seguimiento_previa : {};
    const estado = (estadoOverride && ESTADOS_PREVIA_VALIDOS.has(estadoOverride))
        ? estadoOverride
        : (ESTADOS_PREVIA_VALIDOS.has(prev.estado) ? prev.estado : 'PREVIA_PROPUESTA_LISTA');

    let bunkerProspectoId = prev.bunker_prospecto_id || null;

    if (registrarEnDb) {
        const chk = await db.query(
            `SELECT id, codigo_prospecto, estado
             FROM public.bunker_prospectos
             WHERE ($1::int IS NOT NULL AND id = $1::int)
                OR (LOWER(TRIM(nombre_fantasia)) = LOWER(TRIM($2)) AND LOWER(TRIM(COALESCE(direccion, ''))) = LOWER(TRIM($3)))
             ORDER BY id ASC
             LIMIT 1`,
            [bunkerProspectoId ? Number(bunkerProspectoId) : null, cfg.comercio_nombre, cfg.direccion_corta]
        );
        const notaEstructurada = `[PREVIA_PUNTO_RETIRO_LOCALES] ${prev.contexto_contacto || ''} | Eslogan: ${cfg.comercio_eslogan || ''} | Estado previa: ${estado} | Margen ref.: ${cfg.margen_referencia_pct}% | Kit: ${cfg.output_video_rel} + ${cfg.output_pdf_rel}`.trim();

        if (chk.rows.length > 0) {
            bunkerProspectoId = Number(chk.rows[0].id);
            await db.query(
                `UPDATE public.bunker_prospectos
                 SET contacto_nombre = COALESCE(NULLIF($2, ''), contacto_nombre),
                     direccion = $3,
                     localidad = $4,
                     zona = $4,
                     notas = $5,
                     updated_at = NOW()
                 WHERE id = $1`,
                [bunkerProspectoId, cfg.destinatarios_referencia || cfg.destinatario_saludo, cfg.direccion_corta, cfg.barrio_localidad, notaEstructurada]
            );
            console.log(`📋 Prospecto existente actualizado en bunker_prospectos (id=${bunkerProspectoId}, sin alta en nodos_maestro).`);
        } else {
            const maxRes = await db.query(
                `SELECT COALESCE(MAX(CAST(SUBSTRING(codigo_prospecto FROM 7) AS INTEGER)), 0) AS max_num
                 FROM public.bunker_prospectos
                 WHERE codigo_prospecto ~ '^PROSP-[0-9]+$'`
            );
            const nextNum = Number(maxRes.rows[0]?.max_num || 0) + 1;
            const codProsp = `PROSP-${String(nextNum).padStart(3, '0')}`;
            const ins = await db.query(
                `INSERT INTO public.bunker_prospectos (
                    codigo_prospecto, origen_contacto, nombre_fantasia, rubro, direccion, localidad, zona,
                    contacto_nombre, contacto_rol, telefono_whatsapp, email, estado, notas, creado_por, activo, created_at, updated_at
                 ) VALUES ($1, $2, $3, 'Kiosco / Autoservicio (Punto de Retiro)', $4, $5, $5, $6, 'TITULAR', $7, $8, 'CONTACTO_INICIAL', $9, 'kit_comercios_locales', true, NOW(), NOW())
                 RETURNING id`,
                [
                    codProsp,
                    prev.origen_contacto || 'CALLE',
                    cfg.comercio_nombre,
                    cfg.direccion_corta,
                    cfg.barrio_localidad,
                    cfg.destinatarios_referencia || cfg.destinatario_saludo,
                    prev.telefono_whatsapp || null,
                    prev.email || null,
                    notaEstructurada
                ]
            );
            bunkerProspectoId = Number(ins.rows[0].id);
            console.log(`📋 Prospecto registrado en bunker_prospectos (${codProsp}, id=${bunkerProspectoId}, convertido_cliente_id=NULL).`);
        }
    }

    // Actualizar índice maestro scripts/kit-comercios/registro-prospectos-locales.json
    let registro = { updated_at: '', prospectos: [] };
    if (fs.existsSync(REGISTRO_PATH)) {
        try {
            registro = JSON.parse(fs.readFileSync(REGISTRO_PATH, 'utf8'));
            if (!Array.isArray(registro.prospectos)) registro.prospectos = [];
        } catch (_) {
            registro = { updated_at: '', prospectos: [] };
        }
    }

    const ahoraIso = new Date().toISOString();
    const entry = {
        slug: cfg.slug,
        comercio_nombre: cfg.comercio_nombre,
        comercio_eslogan: cfg.comercio_eslogan || '',
        destinatarios: cfg.destinatarios_referencia || cfg.destinatario_saludo,
        direccion: `${cfg.direccion_corta}, ${cfg.barrio_localidad}`,
        perfil_objetivo: 'LOCALES',
        estado_previa: estado,
        etapa_crm_sugerida: prev.etapa_crm_sugerida || 'PROPUESTA_ENVIADA',
        origen_contacto: prev.origen_contacto || 'CALLE',
        fecha_contacto_inicial: prev.fecha_contacto_inicial || null,
        contexto_contacto: prev.contexto_contacto || '',
        margen_referencia_pct: Number(cfg.margen_referencia_pct ?? 28),
        bunker_prospecto_id: bunkerProspectoId,
        nodo_id_convertido: prev.nodo_id_convertido || null,
        config_rel: path.relative(ROOT_DIR, cfgPath).replace(/\\/g, '/'),
        video_rel: cfg.output_video_rel,
        poster_rel: cfg.output_poster_rel,
        pdf_rel: cfg.output_pdf_rel,
        ultima_generacion_at: ahoraIso
    };

    const idxExist = registro.prospectos.findIndex(p => p.slug === cfg.slug);
    if (idxExist >= 0) registro.prospectos[idxExist] = entry;
    else registro.prospectos.push(entry);
    registro.updated_at = ahoraIso;

    fs.mkdirSync(path.dirname(REGISTRO_PATH), { recursive: true });
    fs.writeFileSync(REGISTRO_PATH, JSON.stringify(registro, null, 2) + '\n', 'utf8');
    return entry;
}

// ============================================================================
// 3. SERVIDOR MOCK EFÍMERO + CAPTURAS HD EN PERFIL `LOCALES` (CERO DB WRITES)
// ============================================================================
function buildComercioIsotipoSvg(cfg) {
    const sigla = String(cfg.comercio_sigla || cfg.comercio_nombre.slice(0, 3)).toUpperCase().slice(0, 4);
    const pal = cfg.paleta_ilustrativa || {};
    const p = pal.primario || '#2F5233';
    const acc = pal.acento || '#C26D3A';
    const fondo = pal.fondo || '#FAF7F2';
    const fontSize = sigla.length >= 4 ? 30 : (sigla.length === 3 ? 34 : 40);
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120" width="120" height="120">
      <rect x="4" y="4" width="112" height="112" rx="28" fill="${p}"/>
      <rect x="12" y="12" width="96" height="96" rx="21" fill="none" stroke="${fondo}" stroke-opacity="0.28" stroke-width="2"/>
      <text x="60" y="72" text-anchor="middle" font-family="Segoe UI, Arial, sans-serif" font-size="${fontSize}" font-weight="900" fill="${fondo}" letter-spacing="-1">${escHtml(sigla)}</text>
      <rect x="34" y="84" width="52" height="6" rx="3" fill="${acc}"/>
    </svg>`;
}

function buildFallbackProductoSvg(nombre = 'Producto', pal = {}) {
    const p = pal.primario || '#2F5233';
    const sup = pal.superficie || '#F3ECE2';
    const acc = pal.acento || '#C26D3A';
    const inicial = String(nombre || 'P').trim().slice(0, 1).toUpperCase();
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 400" width="400" height="400">
      <rect width="400" height="400" fill="${sup}"/>
      <circle cx="200" cy="180" r="95" fill="${p}" fill-opacity="0.12"/>
      <circle cx="200" cy="180" r="72" fill="${p}"/>
      <text x="200" y="206" text-anchor="middle" font-family="Segoe UI, Arial, sans-serif" font-size="78" font-weight="900" fill="#FAF7F2">${escHtml(inicial)}</text>
      <rect x="148" y="300" width="104" height="8" rx="4" fill="${acc}"/>
    </svg>`;
}

function buildMockPayloadLocal(cfg, productosInfo) {
    const pal = cfg.paleta_ilustrativa || {};
    const slugDemo = `${cfg.slug}-preview`;
    const listaProductos = [...productosInfo.extras, ...productosInfo.ejemplos].slice(0, 6);

    const ofertasBase = listaProductos.map((it, idx) => {
        const mediaObj = {
            id: `foto-${it.id}`,
            tipo: 'foto',
            url: it.foto || `/img/fallback-${idx}.svg`,
            poster_url: it.foto || `/img/fallback-${idx}.svg`,
            width: 800,
            height: 800,
            duration_sec: null,
            tiene_audio: false,
            origen_lamda_base: true,
            orden: 1
        };
        const pausadoDemo = idx === 1; // En panel de gobernanza mostramos 1 producto apagado para evidenciar el control
        return {
            id: it.id,
            oferta_id: it.id,
            articulo_catalogo_id: it.id,
            sku_nodo: '',
            clave_producto_base: it.sku.toLowerCase(),
            jerarquia_b2b: {
                familia_id: it.familia === 'Cereales' ? 2 : 1,
                familia_nombre: it.familia,
                articulo_principal: it.familia,
                sub_categoria: null,
                ruta_jerarquica: [it.familia],
                ruta_compacta: [it.familia]
            },
            nombre_base_oficial: it.nombre,
            nombre_oficial_lamda: it.nombre,
            nombre_base_vidriera: it.nombre,
            nombre_vidriera_grupo: '',
            nombre_vidriera_personalizado: '',
            categoria_vidriera_grupo: '',
            categoria_oficial_lamda: it.familia,
            categoria_familiar: it.familia,
            presentacion_corta: it.presentacion.replace(/^Bolsa\s+/i, ''),
            presentacion_etiqueta: it.presentacion,
            nombre_publico: `${it.nombre} (${it.presentacion})`,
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
            publicado_tienda: !pausadoDemo,
            precio_base_nodo_final: it.base,
            margen_gestor_pct: it.margen_pct,
            ganancia_unitaria_gestor: it.ganancia_limpia,
            precio_venta_vecino: it.precio_tienda,
            destacado_tienda: idx < 3,
            mostrar_ingredientes: false,
            tiene_desglose_ingredientes: false,
            ingredientes_comerciales: [],
            imagen_origen_modo: 'LAMDA_BASE',
            imagen_origen_modo_grupo: 'LAMDA_BASE',
            imagen_origen_modo_efectivo: 'LAMDA_BASE',
            mostrar_imagen: true,
            imagen_base_lamda: { url: mediaObj.url, width: 800, height: 800 },
            foto_propia_grupo: null,
            portada_modo: 'AUTO',
            portada_activa: mediaObj,
            galeria_multimedia: [mediaObj],
            videos_vidriera: [],
            fotos_vidriera: [{ id: `foto-${it.id}`, url: mediaObj.url, width: 800, height: 800, orden: 1 }]
        };
    });

    const ofertasTienda = ofertasBase.map(o => ({ ...o, publicado_tienda: true }));

    const nodo = {
        id: 299,
        codigo_nodo: 'PREVIA',
        slug: slugDemo,
        nombre_marca: cfg.comercio_nombre,
        bajada_marca: cfg.comercio_eslogan || 'Punto de retiro saludable',
        subtitulo_marca: `Retiro sin cargo · ${cfg.direccion_corta}`,
        modo_vidriera_tienda: 'CUADRICULA',
        modo_prueba: false,
        otp_requerido_alta: false,
        gestor_nombre: cfg.destinatario_saludo,
        nombre_contacto_efectivo: cfg.comercio_nombre,
        gestor_telefono: '5492210000000',
        whatsapp_tienda_efectivo: '5492210000000',
        barrio_zona: cfg.barrio_localidad,
        direccion_retiro: `${cfg.direccion_corta}, ${cfg.barrio_localidad}`,
        latitud_nodo: -34.9488,
        longitud_nodo: -57.9776,
        solo_transferencia_bancaria: true,
        permitir_retiro_nodo: true,
        permitir_reparto_propio: false,
        permitir_envio_barrial: false,
        permitir_encomienda: false,
        permitir_transferencia: true,
        cobro_efectivo_entrega: false,
        perfil_operativo: 'LOCALES',
        alicuota_iva_margen_pct: 21,
        alicuota_iibb_margen_pct: 4,
        permite_productos_locales_retiro: false,
        politica_empaque: { costo_empaque_lamda: 0, modo: 'INCLUIDO' },
        config_retiro_local: {
            nombre_punto: cfg.comercio_nombre,
            direccion_corta: cfg.direccion_corta,
            direccion_completa: `${cfg.direccion_corta}, ${cfg.barrio_localidad}`,
            dias_atencion: 'Todos los días',
            horario_atencion: 'Horario extendido',
            horarios_franjas: [
                { dias: 'Todos los días', horario: 'Horario extendido del local' }
            ],
            referencias_mostrador: `Retirá por el mostrador de ${cfg.comercio_nombre} mostrando el código o QR de tu pedido.`,
            mostrar_mapa_link: false,
            abastecimiento_dias_label: 'Día fijo semanal'
        },
        modulos_activos: {
            retiro_punto: true,
            reparto_zonal: false,
            hoja_de_ruta: false,
            envio_paqueteria: false,
            venta_continua_24_7: false,
            despacho_desde_lamda: false,
            canasto_consolidado: true,
            cobro_efectivo_entrega: false,
            bloquear_efectivo_gestor: true,
            mostrador_entrega_rapida: true,
            checkout_omitir_paso_entrega_si_unico: true,
            mostrar_horarios_comerciales: true,
            ocultar_franja_info_superior: true,
            abastecimiento_modo: 'camioneta_lamda',
            etiqueta_zpl_formato: 'mostrador_local',
            productos_locales_retiro: false
        },
        diccionario_textos: {
            chip_entrega_label: 'Retiro en local',
            subtitulo_catalogo: 'ALIMENTOS SALUDABLES',
            comprador_singular: 'cliente',
            comprador_plural: 'clientes',
            hito_6_titulo_retiro: '¡Retirado en mostrador!'
        },
        tema_visual: {
            logos: { isotipo: '/img/comercio-isotipo.svg' },
            paleta: {
                primario: pal.primario || '#2F5233',
                primario_oscuro: pal.primario_oscuro || '#1F3B24',
                terracota: pal.acento || '#C26D3A',
                terracota_oscuro: pal.acento_oscuro || '#8F491F',
                fondo: pal.fondo || '#FAF7F2',
                superficie_calida: pal.superficie || '#F3ECE2',
                borde: pal.borde || '#E5DACB',
                texto: pal.texto || '#262421',
                texto_secundario: pal.texto_secundario || '#5C564E',
                tarjeta: '#FFFFFF',
                pistacho: '#8FA876',
                pistacho_suave: '#EAF2EB',
                pistacho_texto: '#2F5233',
                ocre: '#D89B4C',
                amarillo_sol: '#F8CA76'
            },
            tipografia: {
                familia: "'Nunito', 'Segoe UI', sans-serif",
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
            id: 801,
            codigo_pedido: 'A60-104',
            vecino_nombre: 'Lucía Gómez',
            vecino_telefono: '5492214002101',
            modalidad_entrega: 'RETIRO_NODO',
            estado_operativo: 'LISTO_ENTREGA',
            estado_pago: 'CONCILIADO_BANCO_LAMDA',
            medio_pago: 'TRANSFERENCIA',
            hito_tracking_actual: 4,
            pago_confirmado: true,
            total_vecino: 14916,
            ganancia_total_gestor: 2566,
            fecha_entrega_label: 'Listo en mostrador',
            direccion_entrega: cfg.direccion_corta,
            es_simulacion: false,
            items: [
                { cantidad: 1, nombre_publico: 'Mix Frutos Secos con Pasas (300 g)', sku_nodo: '' },
                { cantidad: 1, nombre_publico: 'Mix Frutos Secos Premium (300 g)', sku_nodo: '' }
            ]
        },
        {
            id: 802,
            codigo_pedido: 'A60-105',
            vecino_nombre: 'Martina Pereyra',
            vecino_telefono: '5492214002102',
            modalidad_entrega: 'RETIRO_NODO',
            estado_operativo: 'LISTO_ENTREGA',
            estado_pago: 'CONCILIADO_BANCO_LAMDA',
            medio_pago: 'TRANSFERENCIA',
            hito_tracking_actual: 4,
            pago_confirmado: true,
            total_vecino: 9311,
            ganancia_total_gestor: 1602,
            fecha_entrega_label: 'Listo en mostrador',
            direccion_entrega: cfg.direccion_corta,
            es_simulacion: false,
            items: [
                { cantidad: 1, nombre_publico: 'Avena Arrollada Instantánea (1 kg)', sku_nodo: '' },
                { cantidad: 1, nombre_publico: 'Mix Frutos Secos Tropical (300 g)', sku_nodo: '' }
            ]
        }
    ];

    const portalBase = {
        ok: true,
        nodo,
        sesion_gestor: { es_superadmin: false, usuario: 'preview' },
        modo_laboratorio: false,
        proxima_entrega: {
            fecha_entrega_iso: '2026-12-30',
            fecha_entrega_label: 'Día fijo semanal',
            texto_corto: 'Retiro sin cargo en el local',
            cierre_pedidos_label: 'Según corte semanal'
        },
        ofertas_publicadas: ofertasTienda,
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

    return { slugDemo, portalBase };
}

function startMockServer(cfg, mockData) {
    const mediaCache = new Map();
    const isotipoSvg = buildComercioIsotipoSvg(cfg);
    const fallbackSvg = buildFallbackProductoSvg(cfg.comercio_sigla || 'P', cfg.paleta_ilustrativa || {});

    return new Promise((resolve) => {
        const server = http.createServer(async (req, res) => {
            try {
                const parsed = new URL(req.url, 'http://127.0.0.1');
                const pathname = parsed.pathname;

                if (pathname === `/tienda/${mockData.slugDemo}`) {
                    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
                    return res.end(fs.readFileSync(TIENDA_HTML_PATH, 'utf8'));
                }
                if (pathname === `/gestor/${mockData.slugDemo}`) {
                    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
                    return res.end(fs.readFileSync(GESTOR_HTML_PATH, 'utf8'));
                }
                if (pathname === '/img/comercio-isotipo.svg') {
                    res.writeHead(200, { 'Content-Type': 'image/svg+xml' });
                    return res.end(isotipoSvg);
                }
                if (pathname.startsWith('/img/fallback-')) {
                    res.writeHead(200, { 'Content-Type': 'image/svg+xml' });
                    return res.end(fallbackSvg);
                }
                if (pathname.startsWith('/shared/')) {
                    const filePath = path.join(ROOT_DIR, 'src', pathname);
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
                    try {
                        const remoteUrl = `https://tienda.lamdaser.com${pathname}`;
                        const ctrl = new AbortController();
                        const tm = setTimeout(() => ctrl.abort(), 7000);
                        const resp = await fetch(remoteUrl, { signal: ctrl.signal });
                        clearTimeout(tm);
                        if (resp.ok) {
                            const buf = Buffer.from(await resp.arrayBuffer());
                            const type = resp.headers.get('content-type') || 'image/webp';
                            mediaCache.set(pathname, { buf, type });
                            res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'public, max-age=3600' });
                            return res.end(buf);
                        }
                    } catch (_) {}
                    // Fallback SVG limpio si no hay acceso a la foto externa
                    res.writeHead(200, { 'Content-Type': 'image/svg+xml' });
                    return res.end(fallbackSvg);
                }

                res.setHeader('Content-Type', 'application/json; charset=utf-8');
                if (pathname === `/api/produccion/nodos/portal/${mockData.slugDemo}`) {
                    res.writeHead(200);
                    return res.end(JSON.stringify(mockData.portalBase));
                }
                if (pathname === '/api/produccion/nodos/liquidacion/tablero') {
                    res.writeHead(200);
                    return res.end(JSON.stringify({ ok: true, lotes: [] }));
                }
                if (pathname.includes('/compradores')) {
                    res.writeHead(200);
                    return res.end(JSON.stringify({ ok: true, compradores: [], resumen: { total_compradores: 0, con_pedido_activo: 0, recurrentes: 0, verificados: 0, con_ensayos_prueba: 0 } }));
                }
                if (pathname.includes('/actividad-diaria')) {
                    res.writeHead(200);
                    return res.end(JSON.stringify({ ok: true, dias: [] }));
                }
                if (pathname.includes('/kit-compartir')) {
                    res.writeHead(200);
                    return res.end(JSON.stringify({ ok: true, url_publica: cfg.web_referencia_url || 'https://lamdaser.com/emprender' }));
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
                    return res.end(JSON.stringify({ name: cfg.comercio_nombre }));
                }
                if (pathname.startsWith('/api/')) {
                    res.writeHead(200);
                    return res.end(JSON.stringify({ ok: true }));
                }
                res.writeHead(404);
                return res.end('Not found');
            } catch (err) {
                res.writeHead(500);
                res.end('Internal error');
            }
        });
        server.listen(0, '127.0.0.1', () => {
            resolve({ server, baseUrl: `http://127.0.0.1:${server.address().port}` });
        });
    });
}

async function esperarImagenes(page) {
    await page.evaluate(async () => {
        const imgs = Array.from(document.querySelectorAll('img'));
        await Promise.all(imgs.map((img) => {
            if (img.complete && img.naturalWidth > 0) return Promise.resolve();
            return new Promise((res) => {
                img.addEventListener('load', res, { once: true });
                img.addEventListener('error', res, { once: true });
                setTimeout(res, 6500);
            });
        }));
    });
}

async function capturarVistasIlustrativasLocal(cfg, productosInfo, capturesDir) {
    fs.mkdirSync(capturesDir, { recursive: true });
    const mockData = buildMockPayloadLocal(cfg, productosInfo);
    const { server, baseUrl } = await startMockServer(cfg, mockData);
    const browser = await puppeteer.launch({
        headless: 'new',
        args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage']
    });

    try {
        // 1. Vidriera pública del comercio (solo retiro en local, con productos visibles)
        const p1 = await browser.newPage();
        await p1.setViewport({ width: 390, height: 760, deviceScaleFactor: 2 });
        await p1.goto(`${baseUrl}/tienda/${mockData.slugDemo}`, { waitUntil: 'networkidle2', timeout: 30000 });
        await new Promise(r => setTimeout(r, 1100));
        await p1.evaluate(() => {
            document.querySelectorAll('#pwa-install-banner, #banner-dispositivo-admin, .pwa-banner, .pwa-install-card, [data-testid="banner-admin-dispositivo"]').forEach(el => el.remove());
            Array.from(document.querySelectorAll('div, section, aside')).forEach((el) => {
                const txt = (el.textContent || '').trim();
                if (el.children.length <= 3 && /Vista previa en vivo/i.test(txt) && txt.length < 120) el.remove();
                if (/Guardar acceso directo en mi escritorio/i.test(txt) && el.offsetHeight > 60 && el.offsetHeight < 420) el.remove();
            });
            // Filtrar por Frutos Secos para desplegar la grilla con fotos y precios reales
            const pillFs = Array.from(document.querySelectorAll('button')).find(b => /Frutos Secos/i.test((b.textContent || '').trim()));
            if (pillFs) pillFs.click();
            // O abrir los acordeones si siguen cerrados
            Array.from(document.querySelectorAll('button, summary, div[role="button"]')).forEach(el => {
                const t = (el.textContent || '').trim();
                if (/^(Frutos Secos|Cereales)\s*\d+$/i.test(t)) el.click();
            });
            window.scrollTo(0, 0);
        });
        await new Promise(r => setTimeout(r, 700));
        await esperarImagenes(p1);
        await new Promise(r => setTimeout(r, 400));
        await p1.screenshot({ path: path.join(capturesDir, 'cap_tienda_local.png') });
        console.log('📸 Captura 1: cap_tienda_local.png');
        await p1.close();

        // 2. Panel de Gobernanza (#ofertas: switch activo/pausado + margen % + ganancia limpia)
        const p2 = await browser.newPage();
        await p2.setViewport({ width: 390, height: 780, deviceScaleFactor: 2 });
        await p2.evaluateOnNewDocument((slug) => {
            localStorage.setItem(`lamda_nodo_gestor_token_${slug}`, 'mock-preview-token');
        }, mockData.slugDemo);
        await p2.goto(`${baseUrl}/gestor/${mockData.slugDemo}#ofertas`, { waitUntil: 'networkidle2', timeout: 30000 });
        await new Promise(r => setTimeout(r, 1200));
        await p2.evaluate(() => {
            const famHeads = Array.from(document.querySelectorAll('.gestor-fam-head'));
            for (const h of famHeads) {
                if (h.getAttribute('aria-expanded') !== 'true') h.click();
            }
        });
        await new Promise(r => setTimeout(r, 500));
        await p2.evaluate(() => {
            const grpHeads = Array.from(document.querySelectorAll('.gestor-grp-head'));
            grpHeads.slice(0, 2).forEach(h => {
                const wrap = h.closest('.gestor-grp-acc');
                if (wrap && wrap.getAttribute('data-open') !== 'true') h.click();
            });
        });
        await new Promise(r => setTimeout(r, 500));
        await p2.evaluate(() => {
            const nav = document.querySelector('.section-nav');
            if (nav) nav.style.display = 'none';
            // Ocultar únicamente el recuadro interno de estética (sin tocar .card padre)
            document.querySelectorAll('[id*="estetica"], [data-testid*="estetica"]').forEach(el => {
                if (el.offsetHeight < 220 && !el.querySelector('.gestor-fam-acc')) el.style.display = 'none';
            });
            document.querySelectorAll('div').forEach(el => {
                const txt = (el.textContent || '').trim();
                if (/^🎨?\s*Estética actual de tu tienda/i.test(txt) && el.offsetHeight > 40 && el.offsetHeight < 240 && !el.querySelector('.gestor-fam-acc') && !el.querySelector('.oferta-fin-box')) {
                    el.style.display = 'none';
                }
            });
            document.querySelectorAll('div').forEach(d => {
                const style = d.getAttribute('style') || '';
                if (style.includes('dashed') && /Nombre en mi tienda/i.test(d.textContent || '') && !d.querySelector('.oferta-fin-box')) {
                    d.style.display = 'none';
                }
            });
            document.querySelectorAll('input[placeholder*="SKU"]').forEach(inp => {
                inp.placeholder = 'Buscar por nombre, presentación o categoría';
            });
            const grp1 = document.querySelector('.gestor-grp-acc');
            if (grp1) {
                const finBox = grp1.querySelector('.oferta-fin-box');
                if (finBox) {
                    const prev = finBox.previousElementSibling;
                    if (prev && /Imagen en tu tienda/i.test(prev.textContent || '')) prev.style.display = 'none';
                    const prev2 = prev ? prev.previousElementSibling : null;
                    if (prev2 && /Nombre en mi tienda/i.test(prev2.textContent || '')) prev2.style.display = 'none';
                }
                const famAcc = grp1.closest('.gestor-fam-acc') || grp1;
                famAcc.scrollIntoView({ behavior: 'instant', block: 'start' });
                window.scrollBy(0, -14);
            }
        });
        await esperarImagenes(p2);
        await new Promise(r => setTimeout(r, 400));
        await p2.screenshot({ path: path.join(capturesDir, 'cap_panel_gobernanza.png') });
        console.log('📸 Captura 2: cap_panel_gobernanza.png');
        await p2.close();

        // 3. Panel de Mostrador (#pedidos: buscador + escanear QR + Entregado en mostrador)
        const p3 = await browser.newPage();
        await p3.setViewport({ width: 390, height: 780, deviceScaleFactor: 2 });
        await p3.evaluateOnNewDocument((slug) => {
            localStorage.setItem(`lamda_nodo_gestor_token_${slug}`, 'mock-preview-token');
        }, mockData.slugDemo);
        await p3.goto(`${baseUrl}/gestor/${mockData.slugDemo}#pedidos`, { waitUntil: 'networkidle2', timeout: 30000 });
        await new Promise(r => setTimeout(r, 1100));
        await p3.evaluate(() => {
            const nav = document.querySelector('.section-nav');
            if (nav) nav.style.display = 'none';
            const inp = document.getElementById('input-busqueda-mostrador');
            if (inp) inp.placeholder = 'Buscar cliente por apellido o #pedido';
            window.scrollTo(0, 0);
        });
        await esperarImagenes(p3);
        await new Promise(r => setTimeout(r, 300));
        await p3.screenshot({ path: path.join(capturesDir, 'cap_panel_mostrador.png') });
        console.log('📸 Captura 3: cap_panel_mostrador.png');
        await p3.close();
    } finally {
        await browser.close().catch(() => {});
        server.close();
    }
}

// ============================================================================
// 4. GEMINI TTS RIOPLATENSE + CORTINA CÁLIDA MUY SUAVE
// ============================================================================
async function sintetizarEscenaTts(cfg, escena, audioDir) {
    const rawWav = path.join(audioDir, `${escena.id}_raw.wav`);
    const cleanWav = path.join(audioDir, `${escena.id}.wav`);
    const { apiKey } = leerCredencialesGeminiEnCaliente();
    if (!apiKey) throw new Error('GEMINI_API_KEY no configurada en .env');

    const modelos = cfg.voz?.modelos || ['gemini-2.5-flash-preview-tts', 'gemini-2.5-pro-preview-tts'];
    const voiceName = cfg.voz?.voice_name || 'Orus';
    const stylePrompt = cfg.voz?.style_prompt || 'Leé en español argentino rioplatense natural, pausado, cálido y sobrio.';
    const texto = `${stylePrompt}\n\n${escena.tts_text}`;

    let lastErr = null;
    for (const model of modelos) {
        try {
            const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
            const resp = await fetch(url, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    contents: [{ parts: [{ text: texto }] }],
                    generationConfig: {
                        responseModalities: ['AUDIO'],
                        speechConfig: {
                            voiceConfig: {
                                prebuiltVoiceConfig: { voiceName }
                            }
                        }
                    }
                })
            });
            const data = await resp.json().catch(() => ({}));
            if (!resp.ok) {
                lastErr = new Error(`${model} HTTP ${resp.status}: ${data?.error?.message || 'Error TTS'}`);
                console.warn(`⚠️ ${lastErr.message}`);
                continue;
            }
            const part = data?.candidates?.[0]?.content?.parts?.find(p => p?.inlineData?.data);
            if (!part) {
                lastErr = new Error(`${model} no devolvió audio inlineData`);
                continue;
            }
            const mime = String(part.inlineData.mimeType || 'audio/L16;codec=pcm;rate=24000');
            const mRate = mime.match(/rate=(\d+)/i);
            const sampleRate = mRate ? Number(mRate[1]) : 24000;
            const pcmBuf = Buffer.from(part.inlineData.data, 'base64');
            fs.writeFileSync(rawWav, wrapPcmToWav(pcmBuf, sampleRate, 1, 16));

            registrarEventoIaSistema({
                modulo: 'PRODUCCION_LOTES',
                detalle: `TTS Kit Comercio (${cfg.slug}:${escena.id})`,
                rawResponseData: data,
                modelo: model
            });

            const tempo = Number(cfg.voz?.atempo || 1.14);
            runFfmpegSync([
                '-i', rawWav,
                '-af', `silenceremove=start_periods=1:start_silence=0.08:start_threshold=-45dB,areverse,silenceremove=start_periods=1:start_silence=0.14:start_threshold=-45dB,areverse,atempo=${tempo.toFixed(2)},loudnorm=I=-16:TP=-1.5:LRA=11`,
                '-ar', '48000',
                '-ac', '2',
                '-c:a', 'pcm_s16le',
                cleanWav
            ]);

            const dur = leerDuracionWavSeg(cleanWav);
            console.log(`🎙️  TTS [${escena.id}] (${model}/${voiceName}): ${dur.toFixed(2)}s`);
            return { wavPath: cleanWav, durationSec: dur, model };
        } catch (err) {
            lastErr = err;
            console.warn(`⚠️ TTS [${escena.id}] fallo en ${model}: ${err.message}`);
        }
    }
    throw lastErr || new Error(`No se pudo sintetizar audio TTS para escena ${escena.id}`);
}

function generarCortinaSuaveWav(outWavPath, totalDurSec) {
    const sampleRate = 48000;
    const totalSamples = Math.ceil(totalDurSec * sampleRate);
    const pcm = Buffer.alloc(totalSamples * 4);
    const chords = [
        [130.81, 196.00, 246.94, 329.63], // Cmaj7
        [110.00, 164.81, 196.00, 261.63], // Am7
        [87.31,  130.81, 174.61, 220.00], // Fmaj7
        [98.00,  146.83, 164.81, 246.94]  // G6
    ];
    const chordDur = 4.8;
    for (let i = 0; i < totalSamples; i++) {
        const t = i / sampleRate;
        const cIdx = Math.floor(t / chordDur) % chords.length;
        const localT = t % chordDur;
        const chord = chords[cIdx];
        const atk = Math.min(1, localT / 0.40);
        const rel = Math.exp(-localT * 0.40);
        const env = atk * (0.45 + 0.55 * rel);
        const fadeIn = Math.min(1, t / 1.5);
        const fadeOut = Math.min(1, Math.max(0, (totalDurSec - t) / 2.6));
        const master = fadeIn * fadeOut * 0.048; // muy sutil para priorizar la voz sobria
        let sigL = 0;
        let sigR = 0;
        for (let k = 0; k < chord.length; k++) {
            const f = chord[k];
            const pan = (k / (chord.length - 1)) * 0.5 + 0.25;
            const tone = Math.sin(2 * Math.PI * f * t) + 0.18 * Math.sin(2 * Math.PI * f * 2 * t) * Math.exp(-localT * 1.4);
            sigL += tone * (1 - pan * 0.5);
            sigR += tone * (0.5 + pan * 0.5);
        }
        pcm.writeInt16LE(Math.round(Math.max(-1, Math.min(1, sigL * env * master)) * 32767), i * 4);
        pcm.writeInt16LE(Math.round(Math.max(-1, Math.min(1, sigR * env * master)) * 32767), i * 4 + 2);
    }
    const rawMusic = outWavPath.replace(/\.wav$/i, '_raw.wav');
    fs.writeFileSync(rawMusic, wrapPcmToWav(pcm, sampleRate, 2, 16));
    runFfmpegSync([
        '-i', rawMusic,
        '-af', 'lowpass=f=1250,aecho=0.8:0.75:120:0.16',
        '-ar', '48000',
        '-ac', '2',
        '-c:a', 'pcm_s16le',
        outWavPath
    ]);
    try { fs.unlinkSync(rawMusic); } catch (_) {}
}

function construirPistaAudioMaestra(timeline, workDir) {
    const totalDur = timeline[timeline.length - 1].end;
    const voiceTrack = path.join(workDir, 'voice_master.wav');
    const musicTrack = path.join(workDir, 'music_bed.wav');
    const finalMix = path.join(workDir, 'audio_master.wav');

    const inputs = [];
    const filterParts = [];
    timeline.forEach((sc, idx) => {
        inputs.push('-i', sc.wavPath);
        const delayMs = Math.round((sc.start + sc.audioLeadSec) * 1000);
        filterParts.push(`[${idx}:a]adelay=${delayMs}|${delayMs},apad=whole_dur=${totalDur.toFixed(3)}[v${idx}]`);
    });
    const mixInputs = timeline.map((_, i) => `[v${i}]`).join('');
    filterParts.push(`${mixInputs}amix=inputs=${timeline.length}:normalize=0:duration=longest[vout]`);

    runFfmpegSync([
        ...inputs,
        '-filter_complex', filterParts.join(';'),
        '-map', '[vout]',
        '-t', totalDur.toFixed(3),
        '-ar', '48000',
        '-ac', '2',
        '-c:a', 'pcm_s16le',
        voiceTrack
    ]);

    generarCortinaSuaveWav(musicTrack, totalDur);

    runFfmpegSync([
        '-i', voiceTrack,
        '-i', musicTrack,
        '-filter_complex', '[0:a]volume=1.0[voice];[1:a]volume=0.82[bed];[voice][bed]amix=inputs=2:duration=first:normalize=0,alimiter=limit=0.95[out]',
        '-map', '[out]',
        '-t', totalDur.toFixed(3),
        '-ar', '48000',
        '-ac', '2',
        '-c:a', 'pcm_s16le',
        finalMix
    ]);

    return finalMix;
}

function calcularSubtitulosSincronizados(escena, durSec) {
    const subs = Array.isArray(escena.subtitulos) ? escena.subtitulos : [];
    if (subs.length === 0) return [];
    const usable = Math.max(1, durSec - 0.55);
    const weights = subs.map(s => Math.max(12, String(s).length));
    const totalW = weights.reduce((a, b) => a + b, 0);
    let cursor = 0.15;
    return subs.map((texto, i) => {
        const wDur = (weights[i] / totalW) * usable;
        const start = cursor;
        const end = i === subs.length - 1 ? durSec : cursor + wDur;
        cursor += wDur;
        return { texto, start, end };
    });
}

// ============================================================================
// 5. ESCENARIO HTML/CSS/SVG DEL VIDEO 720×1280
// ============================================================================
function construirHtmlVideo(cfg, productosInfo, timeline, assets) {
    const pal = cfg.paleta_ilustrativa || {};
    const p = pal.primario || '#2F5233';
    const pDark = pal.primario_oscuro || '#1F3B24';
    const acc = pal.acento || '#C26D3A';
    const bg = pal.fondo || '#FAF7F2';
    const borde = pal.borde || '#E5DACB';
    const txt = pal.texto || '#262421';
    const muted = pal.texto_secundario || '#5C564E';

    const filasTabla = productosInfo.ejemplos.map(item => `
      <tr>
        <td class="t-prod">
          <strong>${escHtml(item.nombre)}</strong>
          <span>${escHtml(item.presentacion)} · Base ${fmtArs(item.base)}</span>
        </td>
        <td class="t-num">${fmtArs(item.precio_tienda)}</td>
        <td class="t-gain">${fmtArs(item.ganancia_limpia)}</td>
      </tr>
    `).join('');

    const safeData = JSON.stringify({ timeline }).replace(/</g, '\\u003c');

    return `<!DOCTYPE html>
<html lang="es">
<head>
<meta charset="UTF-8">
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body {
    width: ${VIDEO_W}px; height: ${VIDEO_H}px; overflow: hidden;
    font-family: 'Segoe UI', -apple-system, BlinkMacSystemFont, 'Inter', Roboto, Arial, sans-serif;
    background: ${bg}; color: ${txt};
    -webkit-font-smoothing: antialiased;
  }
  .stage {
    position: relative; width: ${VIDEO_W}px; height: ${VIDEO_H}px; overflow: hidden;
    background:
      radial-gradient(circle at 12% 10%, rgba(47,82,51,0.10), transparent 44%),
      radial-gradient(circle at 88% 82%, rgba(194,109,58,0.09), transparent 44%),
      ${bg};
  }
  .stage.dark {
    background:
      radial-gradient(circle at 20% 18%, rgba(47,82,51,0.55), transparent 48%),
      radial-gradient(circle at 85% 84%, rgba(194,109,58,0.22), transparent 46%),
      #162418;
    color: #F8F6F2;
  }

  .stories-bar {
    position: absolute; top: 22px; left: 26px; right: 26px;
    display: flex; gap: 7px; z-index: 40;
  }
  .story-seg {
    flex: 1; height: 5px; border-radius: 99px;
    background: rgba(38,36,33,0.14); overflow: hidden;
  }
  .stage.dark .story-seg { background: rgba(255,255,255,0.20); }
  .story-fill { height: 100%; width: 0%; background: ${p}; border-radius: 99px; }
  .stage.dark .story-fill { background: #E9B949; }

  .header {
    position: absolute; top: 40px; left: 28px; right: 28px;
    display: flex; align-items: center; justify-content: space-between;
    z-index: 30;
  }
  .brand-pill {
    background: #FFFFFF; border: 1.5px solid ${borde}; border-radius: 14px;
    padding: 7px 13px; display: inline-flex; align-items: center; gap: 8px;
    box-shadow: 0 4px 12px rgba(38,36,33,0.06);
  }
  .brand-pill img { height: 24px; display: block; }
  .brand-sep { color: ${borde}; font-weight: 800; font-size: 16px; }
  .brand-shop { font-size: 14.5px; font-weight: 900; color: ${p}; letter-spacing: -0.01em; }
  .chapter-pill {
    background: #EAF2EB; color: ${pDark}; border: 1px solid #B7D1BA;
    border-radius: 999px; padding: 6px 13px;
    font-size: 12px; font-weight: 800; letter-spacing: 0.05em; text-transform: uppercase;
  }
  .stage.dark .chapter-pill {
    background: rgba(233,185,73,0.16); color: #F9E3A6; border-color: rgba(233,185,73,0.38);
  }

  .top-badge {
    position: absolute; top: 96px; left: 50%; transform: translateX(-50%);
    background: #FEF3C7; border: 1.5px solid #F3C969; color: #7A4B00;
    border-radius: 999px; padding: 5px 14px;
    font-size: 12.5px; font-weight: 800; white-space: nowrap;
    z-index: 30; opacity: 0;
  }

  .scene {
    position: absolute; top: 102px; left: 28px; right: 28px; bottom: 168px;
    display: flex; flex-direction: column; align-items: center; justify-content: center;
    opacity: 0; pointer-events: none;
  }
  .scene.has-badge { top: 132px; }
  .scene.active { opacity: 1; }

  .eyebrow {
    font-size: 13.5px; font-weight: 800; letter-spacing: 0.07em; text-transform: uppercase;
    color: ${acc}; margin-bottom: 10px; text-align: center;
  }
  .stage.dark .eyebrow { color: #E9B949; }
  .h1 {
    font-size: 40px; font-weight: 900; line-height: 1.09; letter-spacing: -0.025em;
    text-align: center; color: ${pDark}; margin-bottom: 14px;
  }
  .h2 {
    font-size: 32px; font-weight: 900; line-height: 1.13; letter-spacing: -0.02em;
    text-align: center; color: ${pDark}; margin-bottom: 12px;
  }
  .stage.dark .h1, .stage.dark .h2 { color: #FAF7F2; }
  .lead {
    font-size: 20px; line-height: 1.38; text-align: center; color: ${muted};
    max-width: 620px; margin-bottom: 22px; font-weight: 500;
  }
  .stage.dark .lead { color: #D7E2D8; }

  .shop-card {
    width: 100%; background: #FFFFFF; border: 1.5px solid ${borde}; border-radius: 22px;
    padding: 20px 22px; box-shadow: 0 10px 28px rgba(38,36,33,0.06);
    margin-bottom: 18px;
  }
  .shop-card-row {
    display: flex; align-items: center; gap: 16px;
  }
  .shop-mono {
    width: 64px; height: 64px; border-radius: 16px; background: ${p};
    color: ${bg}; font-size: 22px; font-weight: 900;
    display: flex; align-items: center; justify-content: center; flex-shrink: 0;
    border-bottom: 5px solid ${acc};
  }
  .shop-name { font-size: 24px; font-weight: 900; color: ${txt}; line-height: 1.15; }
  .shop-slogan { font-size: 16px; font-style: italic; color: ${acc}; font-weight: 700; margin-top: 2px; }
  .shop-addr { font-size: 15px; color: ${muted}; font-weight: 600; margin-top: 4px; }

  .three-pills {
    display: grid; grid-template-columns: repeat(3, 1fr); gap: 10px; width: 100%;
    margin-top: 4px;
  }
  .zero-card {
    background: #FFFFFF; border: 1.5px solid #B7D1BA; border-top: 5px solid ${p};
    border-radius: 16px; padding: 14px 10px; text-align: center;
  }
  .zero-card .zv { font-size: 22px; font-weight: 900; color: ${p}; line-height: 1.1; }
  .zero-card .zl { font-size: 13px; font-weight: 700; color: ${muted}; margin-top: 6px; line-height: 1.25; }

  .from-note {
    margin-top: 18px; background: #F6EAD8; border: 1px solid #EBD4B3; border-left: 5px solid ${acc};
    border-radius: 14px; padding: 13px 16px; width: 100%;
    font-size: 16px; line-height: 1.38; color: #3D2E20;
  }

  /* Escena 2: Producto + 4 pasos + micro visuales */
  .chips-rubros {
    display: flex; flex-wrap: wrap; justify-content: center; gap: 7px; margin-bottom: 14px;
  }
  .chip-r {
    background: #FFFFFF; border: 1px solid ${borde}; color: ${p};
    font-size: 13px; font-weight: 800; padding: 5px 11px; border-radius: 999px;
  }
  .steps-4 {
    display: grid; grid-template-columns: 1fr 1fr; gap: 10px; width: 100%; margin-bottom: 14px;
  }
  .st-card {
    background: #FFFFFF; border: 1.5px solid ${borde}; border-radius: 16px;
    padding: 13px 14px; display: flex; flex-direction: column; gap: 6px;
  }
  .st-card.lit {
    border-color: ${p}; background: #F2F7F2;
    box-shadow: 0 8px 20px rgba(47,82,51,0.12);
  }
  .st-head { display: flex; align-items: center; gap: 8px; }
  .st-num {
    width: 28px; height: 28px; border-radius: 50%; background: ${p}; color: #FFFFFF;
    font-size: 14px; font-weight: 900; display: flex; align-items: center; justify-content: center;
    flex-shrink: 0;
  }
  .st-title { font-size: 15.5px; font-weight: 900; color: ${txt}; line-height: 1.15; }
  .st-desc { font-size: 13.5px; color: ${muted}; line-height: 1.3; }

  .visual-pair-v {
    display: grid; grid-template-columns: 1fr 1fr; gap: 10px; width: 100%;
  }
  .vp-box {
    background: #FFFFFF; border: 1.5px solid ${borde}; border-radius: 14px;
    padding: 10px; display: flex; flex-direction: column; gap: 6px;
  }
  .vp-cap {
    font-size: 11px; font-weight: 800; text-transform: uppercase; letter-spacing: 0.04em; color: ${acc};
  }
  .mini-qr-card {
    background: ${bg}; border: 1.5px solid ${borde}; border-radius: 10px; padding: 9px;
    display: flex; align-items: center; gap: 9px; flex: 1;
  }
  .mini-qr-card img { width: 62px; height: 62px; border-radius: 6px; border: 1.5px solid ${p}; background: #fff; padding: 3px; flex-shrink: 0; }
  .mini-thermal {
    background: #FFFFFF; border: 1.5px dashed #6F6A62; border-radius: 9px; overflow: hidden;
    display: flex; flex-direction: column; flex: 1;
  }
  .mt-top {
    background: #1A1A1A; color: #FFFFFF; padding: 4px 8px;
    display: flex; justify-content: space-between; font-size: 10.5px; font-weight: 900; letter-spacing: 0.02em;
  }
  .mt-mid { padding: 7px 8px 6px; flex: 1; }
  .mt-name { font-size: 17px; font-weight: 900; color: #111; line-height: 1.1; }
  .mt-sub { font-size: 11px; color: #4A4640; font-weight: 700; margin-top: 3px; }
  .mt-bot {
    background: #1A1A1A; color: #FFFFFF; text-align: center;
    font-size: 11.5px; font-weight: 900; letter-spacing: 0.06em; padding: 4px;
  }

  /* Escenas con Marco de Celular */
  .callout-row {
    display: flex; gap: 8px; justify-content: center; flex-wrap: wrap; margin-bottom: 10px;
  }
  .c-chip {
    background: #FFFFFF; border: 1.5px solid ${borde}; border-radius: 999px;
    padding: 5px 12px; font-size: 13px; font-weight: 800; color: ${pDark};
  }
  .c-chip.on { background: #EAF2EB; border-color: ${p}; }
  .c-chip.warm { background: #F6EAD8; border-color: ${acc}; color: #7C3D19; }

  .phone-wrap {
    position: relative; width: 326px; height: 650px;
    border-radius: 38px; padding: 10px;
    background: linear-gradient(145deg, #27302A, #121814);
    box-shadow: 0 18px 40px rgba(22,36,24,0.26);
    flex-shrink: 0;
  }
  .phone-notch {
    display: none;
  }
  .phone-screen {
    position: relative; width: 100%; height: 100%;
    border-radius: 30px; overflow: hidden; background: #FAF7F2;
  }
  .phone-screen img {
    position: absolute; inset: 0; width: 100%; height: 100%;
    object-fit: cover; object-position: top center;
  }
  .phone-side-note {
    margin-top: 10px; background: #FFFFFF; border: 1.5px solid ${borde}; border-radius: 14px;
    padding: 9px 14px; width: 100%; text-align: center;
    font-size: 14.5px; font-weight: 700; color: ${txt};
  }
  .phone-side-note strong { color: ${p}; }

  /* Escena 4: splits phone + governance list */
  .gov-layout {
    display: grid; grid-template-columns: 270px 1fr; gap: 14px; width: 100%; align-items: center;
  }
  .gov-layout .phone-wrap {
    width: 270px; height: 540px; border-radius: 32px; padding: 8px;
  }
  .gov-layout .phone-screen { border-radius: 25px; }
  .gov-layout .phone-notch { width: 68px; height: 13px; top: 13px; }
  .gov-list {
    display: flex; flex-direction: column; gap: 12px;
  }
  .gov-card {
    background: #FFFFFF; border: 1.5px solid ${borde}; border-left: 5px solid ${p};
    border-radius: 15px; padding: 14px 15px;
  }
  .gov-card.warm { border-left-color: ${acc}; }
  .gov-card h4 { font-size: 16.5px; font-weight: 900; color: ${txt}; margin-bottom: 4px; }
  .gov-card p { font-size: 14px; color: ${muted}; line-height: 1.32; }

  /* Escena 5: Tabla real por unidad */
  .tbl-wrap {
    width: 100%; background: #FFFFFF; border: 1.5px solid ${borde}; border-radius: 18px;
    overflow: hidden; box-shadow: 0 10px 26px rgba(38,36,33,0.06);
    margin-bottom: 14px;
  }
  table.gain-tbl { width: 100%; border-collapse: collapse; }
  table.gain-tbl th {
    background: ${p}; color: #FFFFFF; padding: 13px 14px;
    font-size: 13.5px; font-weight: 800; text-transform: uppercase; letter-spacing: 0.03em;
    text-align: left;
  }
  table.gain-tbl th.num, table.gain-tbl td.t-num, table.gain-tbl td.t-gain { text-align: right; }
  table.gain-tbl td {
    padding: 15px 14px; border-bottom: 1px solid ${borde}; font-size: 17px;
  }
  table.gain-tbl tr:last-child td { border-bottom: none; }
  td.t-prod strong { display: block; font-size: 17.5px; color: ${txt}; }
  td.t-prod span { display: block; font-size: 13px; color: ${muted}; margin-top: 2px; font-weight: 600; }
  td.t-num { font-weight: 800; color: ${txt}; font-size: 18px; }
  td.t-gain { font-weight: 900; color: #166534; font-size: 20px; background: #F0F9F2; }

  .tax-note-v {
    width: 100%; background: #F6EAD8; border: 1px solid #EBD4B3; border-radius: 14px;
    padding: 12px 15px; font-size: 14.5px; line-height: 1.38; color: #3D2E20;
    margin-bottom: 12px;
  }
  .earn-duo {
    display: grid; grid-template-columns: 1fr 1fr; gap: 10px; width: 100%;
  }
  .earn-box {
    background: #FFFFFF; border: 1.5px solid #B7D1BA; border-radius: 14px; padding: 13px 14px;
  }
  .earn-box strong { display: block; font-size: 15.5px; color: ${pDark}; margin-bottom: 4px; }
  .earn-box span { font-size: 13.5px; color: ${muted}; line-height: 1.3; }

  /* Escena 6: Cierre oscuro */
  .close-logo {
    background: #FFFFFF; border-radius: 18px; padding: 12px 24px;
    display: inline-flex; align-items: center; gap: 12px; margin-bottom: 20px;
    box-shadow: 0 14px 34px rgba(0,0,0,0.28);
  }
  .close-logo img { height: 34px; }
  .close-steps {
    width: 100%; background: rgba(255,255,255,0.08);
    border: 1.5px solid rgba(233,185,73,0.34); border-radius: 20px;
    padding: 18px 20px; display: flex; flex-direction: column; gap: 14px;
    margin-bottom: 18px;
  }
  .cs-row { display: flex; align-items: flex-start; gap: 14px; }
  .cs-num {
    width: 34px; height: 34px; border-radius: 50%; background: #E9B949; color: #1A2419;
    font-size: 17px; font-weight: 900; display: flex; align-items: center; justify-content: center;
    flex-shrink: 0; margin-top: 2px;
  }
  .cs-txt strong { display: block; font-size: 18.5px; color: #FFFFFF; margin-bottom: 2px; }
  .cs-txt span { font-size: 14.5px; color: #D7E2D8; line-height: 1.32; }

  .web-pill {
    display: inline-flex; align-items: center; gap: 10px;
    background: rgba(255,255,255,0.12); border: 1.5px solid rgba(255,255,255,0.28);
    border-radius: 999px; padding: 10px 22px; color: #FAF7F2;
    font-size: 17px; font-weight: 800; margin-bottom: 16px;
  }
  .sign-off {
    font-size: 20px; font-weight: 800; color: #E9B949; text-align: center;
  }

  /* Subtítulo inferior */
  .subtitle-zone {
    position: absolute; bottom: 26px; left: 26px; right: 26px;
    display: flex; justify-content: center; align-items: flex-end; min-height: 122px;
    z-index: 50;
  }
  .subtitle-pill {
    background: rgba(22,36,24,0.93); color: #FAF7F2;
    padding: 15px 22px; border-radius: 18px;
    font-size: 22.5px; font-weight: 700; line-height: 1.32;
    text-align: center; max-width: 660px;
    box-shadow: 0 10px 26px rgba(22,36,24,0.28);
    border: 1px solid rgba(255,255,255,0.14);
  }
  .stage.dark .subtitle-pill {
    background: rgba(10,18,12,0.94); border-color: rgba(233,185,73,0.38);
  }
</style>
</head>
<body>
<div class="stage" id="stage">
  <div class="stories-bar">
    ${timeline.map((_, i) => `<div class="story-seg"><div class="story-fill" id="sfill-${i}"></div></div>`).join('')}
  </div>

  <div class="header">
    <div class="brand-pill">
      <img src="${assets.logoLamda}" alt="LAMDA">
      <span class="brand-sep">×</span>
      <span class="brand-shop">${escHtml(cfg.comercio_nombre)}</span>
    </div>
    <div class="chapter-pill" id="chapter-pill">${escHtml(cfg.comercio_sigla || 'LOCAL')}</div>
  </div>

  <div class="top-badge" id="top-badge"></div>

  <!-- ESCENA 1: APERTURA PERSONAL -->
  <section class="scene" id="scene-apertura">
    <div class="eyebrow">Hola ${escHtml(cfg.destinatario_saludo)} · Soy ${escHtml(cfg.remitente_nombre)} de LAMDA</div>
    <div class="h1">Una propuesta clara,<br>de dueño a dueños</div>
    <div class="shop-card" id="ap-shop">
      <div class="shop-card-row">
        <div class="shop-mono">${escHtml(cfg.comercio_sigla)}</div>
        <div>
          <div class="shop-name">${escHtml(cfg.comercio_nombre)}</div>
          <div class="shop-slogan">"${escHtml(cfg.comercio_eslogan)}"</div>
          <div class="shop-addr">${escHtml(cfg.direccion_corta)} · ${escHtml(cfg.barrio_localidad)}</div>
        </div>
      </div>
    </div>
    <div class="three-pills" id="ap-zeros">
      <div class="zero-card">
        <div class="zv">$0</div>
        <div class="zl">Stock e inversión inicial</div>
      </div>
      <div class="zero-card">
        <div class="zv">$0</div>
        <div class="zl">Alta y abono mensual</div>
      </div>
      <div class="zero-card">
        <div class="zv">0% QR</div>
        <div class="zl">En la caja del local</div>
      </div>
    </div>
    <div class="from-note" id="ap-note">
      <strong>Para ver tranquilos entre los dos:</strong> ${escHtml(cfg.nota_saludo_previo)}
    </div>
  </section>

  <!-- ESCENA 2: PRODUCTO Y SECUENCIA -->
  <section class="scene" id="scene-producto_y_secuencia">
    <div class="eyebrow">Planta propia en La Plata · +${productosInfo.totalCatalogoActivo} productos</div>
    <div class="h2" style="font-size:30px; margin-bottom:10px;">Cómo funciona día a día<br>sin frenar el mostrador</div>
    <div class="chips-rubros">
      <span class="chip-r">Frutos secos</span>
      <span class="chip-r">Mixes</span>
      <span class="chip-r">Granolas</span>
      <span class="chip-r">Semillas</span>
      <span class="chip-r">Harinas</span>
      <span class="chip-r">Legumbres</span>
    </div>
    <div class="steps-4">
      <div class="st-card" id="st-1">
        <div class="st-head"><span class="st-num">1</span><span class="st-title">QR en mostrador</span></div>
        <div class="st-desc">Cartelito impreso + link para pasar por WhatsApp.</div>
      </div>
      <div class="st-card" id="st-2">
        <div class="st-head"><span class="st-num">2</span><span class="st-title">Pagan a LAMDA</span></div>
        <div class="st-desc">El vecino elige y transfiere desde su celular.</div>
      </div>
      <div class="st-card" id="st-3">
        <div class="st-head"><span class="st-num">3</span><span class="st-title">Bajamos todo listo</span></div>
        <div class="st-desc">Camioneta en día fijo, bolsas cerradas y etiquetadas.</div>
      </div>
      <div class="st-card" id="st-4">
        <div class="st-head"><span class="st-num">4</span><span class="st-title">Entrega en 10 seg</span></div>
        <div class="st-desc">Buscan el nombre grande y entregan la bolsa paga.</div>
      </div>
    </div>
    <div class="visual-pair-v" id="st-visuals">
      <div class="vp-box">
        <div class="vp-cap">Ejemplo · Cartelito mostrador</div>
        <div class="mini-qr-card">
          <img src="${assets.qrDemo}" alt="QR">
          <div>
            <div style="font-size:13px; font-weight:900; color:${txt}; line-height:1.15;">${escHtml(cfg.comercio_nombre)}</div>
            <div style="font-size:11px; color:${p}; font-weight:800; margin-top:3px;">Alimentos saludables</div>
            <div style="font-size:10.5px; color:${muted}; margin-top:2px;">Retirá acá sin cargo</div>
          </div>
        </div>
      </div>
      <div class="vp-box">
        <div class="vp-cap">Ejemplo · Etiqueta real</div>
        <div class="mini-thermal">
          <div class="mt-top"><span>RETIRA EN MOSTRADOR</span><span>#${escHtml(cfg.comercio_sigla)}-104</span></div>
          <div class="mt-mid">
            <div class="mt-name">LUCÍA GÓMEZ</div>
            <div class="mt-sub">TEL: 221-400-2101 · BOLSA 1/1</div>
          </div>
          <div class="mt-bot">PAGADO · TRANSFERENCIA</div>
        </div>
      </div>
    </div>
  </section>

  <!-- ESCENA 3: VISTA TIENDA + CERO COMISIONES QR -->
  <section class="scene has-badge" id="scene-vista_tienda_qr">
    <div class="h2" style="font-size:29px; margin-bottom:8px;">Tu caja y tu posnet quedan libres</div>
    <div class="callout-row">
      <span class="c-chip on">🏦 Transf. directa a LAMDA</span>
      <span class="c-chip warm">0% arancel QR en tu local</span>
    </div>
    <div class="phone-wrap">
      <div class="phone-notch"></div>
      <div class="phone-screen">
        <img id="img-tienda" src="${assets.capTienda}" alt="Tienda ilustrativa">
      </div>
    </div>
    <div class="phone-side-note">
      Por la caja de <strong>${escHtml(cfg.comercio_nombre)}</strong> no pasa un peso de estos pedidos ni demora en hora pico.
    </div>
  </section>

  <!-- ESCENA 4: GOBERNANZA Y CONTROL TOTAL -->
  <section class="scene has-badge" id="scene-gobernanza_control">
    <div class="h2" style="font-size:29px; margin-bottom:14px;">El control lo tienen siempre ustedes</div>
    <div class="gov-layout">
      <div class="phone-wrap">
        <div class="phone-notch"></div>
        <div class="phone-screen">
          <img id="img-gov-1" src="${assets.capGobernanza}" alt="Panel de márgenes y productos" style="opacity:1;">
          <img id="img-gov-2" src="${assets.capMostrador}" alt="Mostrador entrega rápida" style="opacity:0;">
        </div>
      </div>
      <div class="gov-list">
        <div class="gov-card" id="gv-1">
          <h4>Márgenes automáticos</h4>
          <p>Fijan su %. Si cambia un costo base, el precio se ajusta solo respetando su margen.</p>
        </div>
        <div class="gov-card warm" id="gv-2">
          <h4>Apagar en 1 toque</h4>
          <p>Si ya lo venden en mostrador, lo ocultan de la tienda online al instante.</p>
        </div>
        <div class="gov-card" id="gv-3">
          <h4>Pasarlo a su góndola</h4>
          <p>Si un producto gira mucho online, lo apagan y lo venden directo ustedes en estantería.</p>
        </div>
        <div class="gov-card warm" id="gv-4">
          <h4>Gestión propia o delegable</h4>
          <p>Siguen cada movimiento y liquidación ustedes dos o alguien de confianza.</p>
        </div>
      </div>
    </div>
  </section>

  <!-- ESCENA 5: NÚMEROS REALES POR UNIDAD -->
  <section class="scene has-badge" id="scene-ejemplo_ganancia_real">
    <div class="h2" style="font-size:29px; margin-bottom:12px;">Ganancia real por unidad<br><span style="color:${p}; font-size:23px;">(ejemplo ${cfg.margen_referencia_pct}% · configurable)</span></div>
    <div class="tbl-wrap">
      <table class="gain-tbl">
        <thead>
          <tr>
            <th>Producto real</th>
            <th class="num">En tienda</th>
            <th class="num">Limpio</th>
          </tr>
        </thead>
        <tbody>
          ${filasTabla}
        </tbody>
      </table>
    </div>
    <div class="tax-note-v">
      <strong>Sin letra chica ni proyecciones inventadas:</strong> no prometemos volúmenes mensuales. La columna <em>Limpio</em> ya descuenta impuestos sobre su margen (IVA 21% e IIBB 4% sobre la diferencia).
    </div>
    <div class="earn-duo">
      <div class="earn-box">
        <strong>🏦 Cobro directo</strong>
        <span>Resumen pedido por pedido y transferencia directa de LAMDA a su cuenta.</span>
      </div>
      <div class="earn-box">
        <strong>🚶 Movimiento en puerta</strong>
        <span>Vecinos del barrio que entran al local a retirar y suman compras del día.</span>
      </div>
    </div>
  </section>

  <!-- ESCENA 6: CÓMO EMPEZAMOS + CIERRE -->
  <section class="scene" id="scene-como_empezamos">
    <div class="close-logo">
      <img src="${assets.logoLamda}" alt="LAMDA">
      <span class="brand-sep">×</span>
      <span style="font-size:19px; font-weight:900; color:${p};">${escHtml(cfg.comercio_nombre)}</span>
    </div>
    <div class="eyebrow">Sin alta hoy · Sin compromiso</div>
    <div class="h1" style="font-size:36px; margin-bottom:16px;">Cómo empezamos si les sirve</div>
    <div class="close-steps">
      <div class="cs-row">
        <div class="cs-num">1</div>
        <div class="cs-txt">
          <strong>Nos cuentan si quieren avanzar</strong>
          <span>Hoy no damos de alta nada. Si les sirve, nos pasan su logo e imagen.</span>
        </div>
      </div>
      <div class="cs-row">
        <div class="cs-num">2</div>
        <div class="cs-txt">
          <strong>Modo Prueba privado hasta su OK</strong>
          <span>Armamos la tienda y hacemos un ida y vuelta de diseño hasta que queden cómodos.</span>
        </div>
      </div>
      <div class="cs-row">
        <div class="cs-num">3</div>
        <div class="cs-txt">
          <strong>Salida al público lista para usar</strong>
          <span>Les llevamos los cartelitos QR impresos que necesiten + su link para WhatsApp y redes.</span>
        </div>
      </div>
    </div>
    <div class="web-pill">🌐 ${escHtml(cfg.web_referencia_display)} · 📱 ${escHtml(cfg.whatsapp_display)}</div>
    <div class="sign-off">Un saludo grande para los dos — ${escHtml(cfg.remitente_nombre)}</div>
  </section>

  <div class="subtitle-zone">
    <div class="subtitle-pill" id="subtitle-pill"></div>
  </div>
</div>

<script>
  const TIMELINE = ${safeData}.timeline;
  const TOTAL_DUR = TIMELINE[TIMELINE.length - 1].end;

  function clamp01(v) { return Math.max(0, Math.min(1, v)); }
  function easeOut(t) { const x = clamp01(t); return 1 - Math.pow(1 - x, 3); }
  function setFade(el, p, dy = 14) {
    if (!el) return;
    const e = easeOut(p);
    el.style.opacity = String(e);
    el.style.transform = 'translateY(' + ((1 - e) * dy).toFixed(1) + 'px)';
  }

  window.renderAt = function(tSec) {
    const t = Math.max(0, Math.min(TOTAL_DUR, tSec));
    let activeIdx = 0;
    for (let i = 0; i < TIMELINE.length; i++) {
      if (t >= TIMELINE[i].start) activeIdx = i;
      const fill = document.getElementById('sfill-' + i);
      if (fill) {
        const sp = clamp01((t - TIMELINE[i].start) / (TIMELINE[i].end - TIMELINE[i].start));
        fill.style.width = (sp * 100).toFixed(2) + '%';
      }
    }
    const sc = TIMELINE[activeIdx];
    const localT = t - sc.start;
    const prog = clamp01(localT / (sc.end - sc.start));

    document.getElementById('stage').classList.toggle('dark', sc.id === 'como_empezamos');
    document.getElementById('chapter-pill').textContent = sc.etiqueta || 'LAMDA';

    const badge = document.getElementById('top-badge');
    if (sc.mostrar_badge_ilustrativo) {
      badge.textContent = 'Vista ilustrativa · El diseño final lo armamos juntos';
      badge.style.opacity = '1';
    } else if (sc.mostrar_badge_ejemplo) {
      badge.textContent = 'Ejemplo real por unidad · Margen configurable';
      badge.style.opacity = '1';
    } else {
      badge.style.opacity = '0';
    }

    for (const s of TIMELINE) {
      const el = document.getElementById('scene-' + s.id);
      if (el) el.classList.toggle('active', s.id === sc.id);
    }

    if (sc.id === 'apertura') {
      setFade(document.getElementById('ap-shop'), (localT - 0.1) / 0.6);
      setFade(document.getElementById('ap-zeros'), (localT - 0.9) / 0.7);
      setFade(document.getElementById('ap-note'), (localT - 1.8) / 0.7);
    }

    if (sc.id === 'producto_y_secuencia') {
      document.getElementById('st-1').classList.toggle('lit', prog >= 0.24 && prog < 0.44);
      document.getElementById('st-2').classList.toggle('lit', prog >= 0.44 && prog < 0.62);
      document.getElementById('st-3').classList.toggle('lit', prog >= 0.62 && prog < 0.80);
      document.getElementById('st-4').classList.toggle('lit', prog >= 0.80);
    }

    if (sc.id === 'vista_tienda_qr') {
      const imgT = document.getElementById('img-tienda');
      if (imgT) imgT.style.transform = 'scale(' + (1 + prog * 0.03).toFixed(3) + ')';
    }

    if (sc.id === 'gobernanza_control') {
      const sw = clamp01((prog - 0.62) / 0.08);
      document.getElementById('img-gov-1').style.opacity = String(1 - sw);
      document.getElementById('img-gov-2').style.opacity = String(sw);
      ['gv-1', 'gv-2', 'gv-3', 'gv-4'].forEach((id, idx) => {
        const el = document.getElementById(id);
        if (!el) return;
        const active = prog >= idx * 0.23 && prog < (idx + 1) * 0.25 + (idx === 3 ? 0.5 : 0);
        el.style.boxShadow = active ? '0 8px 20px rgba(47,82,51,0.14)' : 'none';
        el.style.background = active ? '#F2F7F2' : '#FFFFFF';
      });
    }

    const subs = sc.subs || [];
    let subText = subs[0]?.texto || '';
    for (const s of subs) { if (localT >= s.start) subText = s.texto; }
    document.getElementById('subtitle-pill').textContent = subText;
  };
  window.renderAt(0);
</script>
</body>
</html>`;
}

async function renderizarMp4({ htmlPath, audioMasterPath, outMp4Path, posterPath, qaFramesDir, timeline, totalDurSec }) {
    fs.mkdirSync(path.dirname(outMp4Path), { recursive: true });
    fs.mkdirSync(qaFramesDir, { recursive: true });
    const totalFrames = Math.ceil(totalDurSec * FPS);
    console.log(`🎬 Renderizando ${totalFrames} frames (${totalDurSec.toFixed(2)}s @ ${FPS}fps) -> ${outMp4Path}`);

    const ff = spawn(ffmpegPath, [
        '-y', '-hide_banner', '-loglevel', 'error',
        '-f', 'image2pipe',
        '-vcodec', 'mjpeg',
        '-r', String(FPS),
        '-i', 'pipe:0',
        '-i', audioMasterPath,
        '-c:v', 'libx264',
        '-profile:v', 'main',
        '-level', '3.1',
        '-pix_fmt', 'yuv420p',
        '-crf', '23',
        '-preset', 'medium',
        '-movflags', '+faststart',
        '-c:a', 'aac',
        '-b:a', '112k',
        '-ar', '48000',
        '-ac', '2',
        '-shortest',
        outMp4Path
    ], { stdio: ['pipe', 'ignore', 'pipe'] });

    let ffErr = '';
    ff.stderr.on('data', (d) => { ffErr += d.toString(); });
    const ffClosePromise = new Promise((resolve, reject) => {
        ff.once('close', (code) => {
            if (code === 0) resolve();
            else reject(new Error(`ffmpeg salió con código ${code}: ${ffErr}`));
        });
        ff.once('error', reject);
    });

    const browser = await puppeteer.launch({
        headless: 'new',
        args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage']
    });

    try {
        const page = await browser.newPage();
        await page.setViewport({ width: VIDEO_W, height: VIDEO_H, deviceScaleFactor: 1 });
        await page.goto(`file://${htmlPath.replace(/\\/g, '/')}`, { waitUntil: 'load' });
        await new Promise(r => setTimeout(r, 350));

        const client = await page.target().createCDPSession();
        const captureJpg = async () => {
            const { data } = await client.send('Page.captureScreenshot', { format: 'jpeg', quality: 90 });
            return Buffer.from(data, 'base64');
        };

        // Poster en apertura limpia (~2.8s)
        await page.evaluate(() => window.renderAt(2.8));
        await sharp(await captureJpg()).webp({ quality: 86 }).toFile(posterPath);

        // 6 keyframes PNG en el momento representativo de cada escena para QA visual
        for (let idx = 0; idx < timeline.length; idx++) {
            const sc = timeline[idx];
            const midSec = sc.start + (sc.end - sc.start) * (sc.id === 'gobernanza_control' ? 0.35 : 0.60);
            await page.evaluate((t) => window.renderAt(t), midSec);
            const buf = await captureJpg();
            const outKf = path.join(qaFramesDir, `kf_0${idx + 1}_${sc.id}.png`);
            await sharp(buf).png().toFile(outKf);
        }

        let lastKey = '';
        let lastJpg = null;
        let realCaptures = 0;

        for (let i = 0; i < totalFrames; i++) {
            const t = i / FPS;
            const stateKey = await page.evaluate((sec) => {
                window.renderAt(sec);
                const sub = document.getElementById('subtitle-pill')?.textContent || '';
                const sc = Array.from(document.querySelectorAll('.scene')).find(el => el.classList.contains('active'));
                const scId = sc ? sc.id : '';
                const sts = ['st-1','st-2','st-3','st-4'].map(id => document.getElementById(id)?.className || '').join('|');
                const gOp = (document.getElementById('img-gov-2')?.style.opacity || '0');
                const apOp = ['ap-shop','ap-zeros','ap-note'].map(id => (document.getElementById(id)?.style.opacity || '')).join(',');
                const sbar = Math.floor(sec / 1.5);
                return [scId, sbar, sub, sts, Number(gOp).toFixed(1), apOp].join('::');
            }, t);

            if (!lastJpg || stateKey !== lastKey) {
                lastJpg = await captureJpg();
                lastKey = stateKey;
                realCaptures++;
            }
            if (!ff.stdin.write(lastJpg)) {
                await new Promise(resolve => ff.stdin.once('drain', resolve));
            }
            if ((i + 1) % (FPS * 20) === 0 || i === totalFrames - 1) {
                console.log(`   ⏳ Frame ${i + 1}/${totalFrames} (${Math.round(((i + 1) / totalFrames) * 100)}%) · capturas reales: ${realCaptures}`);
            }
        }
        ff.stdin.end();
    } finally {
        await browser.close().catch(() => {});
    }

    await ffClosePromise;
}

// ============================================================================
// 6. PDF DE 1 SOLA CARILLA A4 (MOBILE-FIRST, LEGIBLE SIN ZOOM)
// ============================================================================
function construirHtmlPdf1Pagina(cfg, productosInfo, assets) {
    const pal = cfg.paleta_ilustrativa || {};
    const p = pal.primario || '#2F5233';
    const pDark = pal.primario_oscuro || '#1F3B24';
    const acc = pal.acento || '#C26D3A';
    const bg = pal.fondo || '#FAF7F2';
    const borde = pal.borde || '#E5DACB';
    const txt = pal.texto || '#262421';
    const muted = pal.texto_secundario || '#5C564E';

    const filasHtml = productosInfo.ejemplos.map(item => `
      <tr>
        <td><strong>${escHtml(item.nombre)}</strong></td>
        <td class="pres">${escHtml(item.presentacion)}</td>
        <td class="num">${fmtArs(item.base)}</td>
        <td class="num">${fmtArs(item.precio_tienda)}</td>
        <td class="num gain">${fmtArs(item.ganancia_limpia)}</td>
      </tr>
    `).join('');

    return `<!DOCTYPE html>
<html lang="es">
<head>
<meta charset="UTF-8" />
<title>Propuesta Punto de Retiro - ${escHtml(cfg.comercio_nombre)}</title>
<style>
  @page { size: A4 portrait; margin: 0; }
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body {
    width: 210mm; height: 296.8mm; overflow: hidden;
    background: ${bg}; color: ${txt};
    font-family: 'Segoe UI', system-ui, -apple-system, Arial, sans-serif;
    -webkit-print-color-adjust: exact; print-color-adjust: exact;
  }
  .page {
    width: 210mm; height: 296.8mm;
    padding: 6.5mm 10mm 6mm 10mm;
    display: flex; flex-direction: column; justify-content: space-between; gap: 5px;
    overflow: hidden;
  }

  /* 1. Cabecera */
  .topbar {
    background: #FFFFFF; border: 1px solid ${borde}; border-radius: 10px;
    padding: 5.5px 11px; display: flex; align-items: center; justify-content: space-between;
  }
  .topbar img.logo { height: 22px; display: block; }
  .pill-tag {
    background: #EAF2EB; color: ${p}; font-size: 10.2px; font-weight: 800;
    padding: 3.5px 9px; border-radius: 999px;
  }

  .hero-block { padding: 0; }
  .hero-eyebrow {
    color: ${acc}; font-size: 11px; font-weight: 800; margin-bottom: 2px;
  }
  .hero-title {
    color: ${pDark}; font-size: 20px; font-weight: 900; line-height: 1.1;
    letter-spacing: -0.3px; margin-bottom: 3px;
  }
  .hero-title span { color: ${acc}; font-weight: 700; font-size: 14px; font-style: italic; }
  .hero-sub {
    color: ${muted}; font-size: 10.6px; line-height: 1.3;
  }
  .hero-sub strong { color: ${txt}; }

  .zero-strip {
    display: grid; grid-template-columns: repeat(3, 1fr); gap: 7px;
  }
  .z-box {
    background: #FFFFFF; border: 1px solid #B7D1BA; border-top: 3px solid ${p};
    border-radius: 8px; padding: 5px 8px; text-align: center;
  }
  .z-box .zv { font-size: 13.8px; font-weight: 900; color: ${p}; line-height: 1.08; }
  .z-box .zl { font-size: 9.2px; font-weight: 700; color: ${muted}; margin-top: 1.5px; }

  /* Secciones */
  .sec-title {
    display: flex; align-items: center; gap: 6px;
    color: ${pDark}; font-size: 12.6px; font-weight: 900; margin-bottom: 4px;
  }
  .sec-dot { width: 7.5px; height: 7.5px; border-radius: 50%; background: ${acc}; flex-shrink: 0; }

  /* 2. Secuencia 4 pasos + micro visuales */
  .chips-row {
    display: flex; flex-wrap: wrap; gap: 4px; margin-bottom: 5px;
  }
  .chip {
    background: #FFFFFF; border: 1px solid ${borde}; color: ${p};
    font-size: 9px; font-weight: 800; padding: 2px 7px; border-radius: 999px;
  }
  .steps-grid {
    display: grid; grid-template-columns: 1fr 1fr; gap: 5.5px; margin-bottom: 5.5px;
  }
  .step-c {
    background: #FFFFFF; border: 1px solid ${borde}; border-radius: 8px;
    padding: 5.5px 8px; display: flex; align-items: flex-start; gap: 7px;
  }
  .step-n {
    width: 19px; height: 19px; border-radius: 50%; background: ${p}; color: #FFFFFF;
    font-size: 10px; font-weight: 900; display: flex; align-items: center; justify-content: center;
    flex-shrink: 0; margin-top: 1px;
  }
  .step-c h4 { font-size: 10.4px; font-weight: 800; color: ${txt}; margin-bottom: 1px; }
  .step-c p { font-size: 9.2px; line-height: 1.26; color: ${muted}; }

  .visual-pair {
    display: grid; grid-template-columns: 1fr 1fr; gap: 7px;
  }
  .vp {
    background: #FFFFFF; border: 1px solid ${borde}; border-radius: 9px;
    padding: 5.5px 8px; display: flex; flex-direction: column; gap: 3px;
  }
  .vp-cap {
    font-size: 8.3px; font-weight: 800; text-transform: uppercase; letter-spacing: 0.3px; color: ${acc};
  }
  .qr-mock {
    background: ${bg}; border: 1px solid ${borde}; border-radius: 7px;
    padding: 5px 7px; display: flex; align-items: center; gap: 8px; flex: 1;
  }
  .qr-mock img {
    width: 44px; height: 44px; border: 1.5px solid ${p}; border-radius: 5px; padding: 2px; background: #fff; flex-shrink: 0;
  }
  .qr-mock .qt { font-size: 10.4px; font-weight: 900; color: ${txt}; line-height: 1.12; }
  .qr-mock .qc {
    display: inline-block; background: ${p}; color: #fff; font-size: 8.2px; font-weight: 800;
    padding: 2px 6px; border-radius: 4px; margin-top: 2px;
  }
  .qr-mock .qf { font-size: 8.3px; color: ${muted}; font-weight: 700; margin-top: 2px; }

  .therm-mock {
    background: #FFFFFF; border: 1.2px dashed #7D766B; border-radius: 6px; overflow: hidden;
    display: flex; flex-direction: column; flex: 1;
  }
  .th-top {
    background: #1B1B1B; color: #FFFFFF; padding: 2.5px 7px;
    font-size: 8.2px; font-weight: 800; display: flex; justify-content: space-between;
  }
  .th-mid { padding: 4px 7px; flex: 1; }
  .th-cli { font-size: 12.8px; font-weight: 900; color: #111; line-height: 1.08; }
  .th-sub { font-size: 8.5px; color: #4D4840; font-weight: 700; margin-top: 2px; }
  .th-bot {
    background: #1B1B1B; color: #FFFFFF; text-align: center;
    font-size: 8.3px; font-weight: 900; letter-spacing: 0.4px; padding: 2.5px;
  }

  /* 3. Dos columnas: Gobernanza vs LAMDA */
  .cols-2 {
    display: grid; grid-template-columns: 1fr 1fr; gap: 7px;
  }
  .role-box {
    background: #FFFFFF; border: 1px solid ${borde}; border-radius: 9px; padding: 7px 9px;
  }
  .role-box.owner { border-top: 3px solid ${p}; }
  .role-box.lamda { border-top: 3px solid ${acc}; background: #FFFCF8; }
  .role-tag {
    font-size: 8.4px; font-weight: 900; text-transform: uppercase; letter-spacing: 0.35px;
    color: ${p}; margin-bottom: 2px;
  }
  .role-box.lamda .role-tag { color: ${acc}; }
  .role-box h3 { font-size: 11.4px; font-weight: 900; color: ${txt}; margin-bottom: 4px; }
  .role-box ul { list-style: none; display: flex; flex-direction: column; gap: 3.5px; }
  .role-box li {
    font-size: 9.2px; line-height: 1.27; color: #3B3732;
    padding-left: 11px; position: relative;
  }
  .role-box li::before {
    content: '✓'; position: absolute; left: 0; top: 0;
    color: ${p}; font-weight: 900; font-size: 9.2px;
  }
  .role-box.lamda li::before { color: ${acc}; }

  /* 4. Tabla real por unidad */
  .tbl-card {
    background: #FFFFFF; border: 1px solid ${borde}; border-radius: 9px; overflow: hidden;
  }
  table.earn { width: 100%; border-collapse: collapse; }
  table.earn th {
    background: ${p}; color: #FFFFFF; font-size: 9px; font-weight: 800;
    padding: 5px 8px; text-align: left; text-transform: uppercase; letter-spacing: 0.2px;
  }
  table.earn th.num, table.earn td.num { text-align: right; }
  table.earn td {
    padding: 4.5px 8px; font-size: 9.8px; border-bottom: 1px solid #EFE7DB;
  }
  table.earn tr:last-child td { border-bottom: none; }
  table.earn td.pres { color: ${muted}; font-weight: 600; }
  table.earn td.gain { font-weight: 900; color: #166534; background: #F0F9F2; }

  .tax-note {
    background: #F6EAD8; border: 1px solid #EBD4B3; border-left: 3.5px solid ${acc};
    border-radius: 7px; padding: 4.5px 8px; font-size: 8.9px; line-height: 1.28; color: #3D2E20;
    margin-top: 4px;
  }

  /* 5. Cómo empezamos + Pie */
  .start-box {
    background: ${pDark}; color: #FFFFFF; border-radius: 10px; padding: 7.5px 10px;
  }
  .start-head {
    display: flex; justify-content: space-between; align-items: baseline; margin-bottom: 4.5px;
  }
  .start-head h3 { font-size: 12px; font-weight: 900; color: #FAF7F2; }
  .start-head span { font-size: 8.8px; font-weight: 700; color: #E9B949; }
  .start-steps {
    display: grid; grid-template-columns: repeat(3, 1fr); gap: 7px;
  }
  .ss-item {
    background: rgba(255,255,255,0.08); border: 1px solid rgba(255,255,255,0.16);
    border-radius: 7px; padding: 5.5px 7px;
  }
  .ss-item .sn {
    display: inline-block; background: #E9B949; color: #1A2419; font-size: 8.4px; font-weight: 900;
    padding: 1px 5.5px; border-radius: 999px; margin-bottom: 2px;
  }
  .ss-item strong { display: block; font-size: 9.6px; color: #FFFFFF; margin-bottom: 1.5px; }
  .ss-item p { font-size: 8.6px; color: #D7E2D8; line-height: 1.24; }

  .sig-bar {
    background: #FFFFFF; border: 1px solid ${borde}; border-radius: 9px;
    padding: 5.5px 10px; display: flex; align-items: center; justify-content: space-between; gap: 10px;
  }
  .sig-left { display: flex; align-items: center; gap: 8px; }
  .sig-left img.logo-sm { height: 19px; display: block; }
  .sig-left .sig-txt { font-size: 9.4px; color: ${muted}; line-height: 1.26; }
  .sig-left .sig-txt strong { color: ${txt}; }
  .sig-right { display: flex; align-items: center; gap: 7px; }
  .sig-right .sig-links { text-align: right; font-size: 9.4px; font-weight: 800; color: ${pDark}; line-height: 1.3; }
  .sig-right .sig-links span { color: ${acc}; font-weight: 700; display: block; font-size: 8.8px; }
  .sig-right img.qr-web { width: 34px; height: 34px; border: 1px solid ${borde}; border-radius: 5px; padding: 2px; background: #fff; }
</style>
</head>
<body>
<div class="page" id="pdf-page">

  <!-- 1. Cabecera + Hero personal -->
  <div>
    <header class="topbar" style="margin-bottom:7px;">
      <img class="logo" src="${assets.logoLamda}" alt="LAMDA" />
      <span class="pill-tag">Punto de Retiro · ${escHtml(cfg.barrio_localidad)}</span>
    </header>

    <div class="hero-block" style="margin-bottom:6px;">
      <div class="hero-eyebrow">Hola ${escHtml(cfg.destinatario_saludo)}, soy ${escHtml(cfg.remitente_nombre)} de LAMDA — propuesta para ${escHtml(cfg.destinatarios_referencia)}</div>
      <h1 class="hero-title">${escHtml(cfg.comercio_nombre)} <span>"${escHtml(cfg.comercio_eslogan)}"</span></h1>
      <p class="hero-sub">
        ${escHtml(cfg.nota_saludo_previo)} Les resumo con total claridad cómo funciona sumar un <strong>punto de retiro saludable online</strong> en <strong>${escHtml(cfg.direccion_corta)}</strong>, sin inflar promesas ni complicar el mostrador.
      </p>
    </div>

    <div class="zero-strip">
      <div class="z-box">
        <div class="zv">$0 Stock</div>
        <div class="zl">Sin inmovilizar mercadería ni espacio</div>
      </div>
      <div class="z-box">
        <div class="zv">$0 Alta / $0 Abono</div>
        <div class="zl">Sin costo de ingreso ni cuota fija</div>
      </div>
      <div class="z-box">
        <div class="zv">0% QR en tu caja</div>
        <div class="zl">El vecino transfiere directo a LAMDA</div>
      </div>
    </div>
  </div>

  <!-- 2. Qué suman + Secuencia día a día -->
  <div>
    <div class="sec-title"><span class="sec-dot"></span><span>Qué suman (+${productosInfo.totalCatalogoActivo} productos de planta en La Plata) y secuencia real día a día</span></div>
    <div class="chips-row">
      <span class="chip">Frutos secos</span>
      <span class="chip">Mixes dulces y salados</span>
      <span class="chip">Granolas artesanales</span>
      <span class="chip">Semillas</span>
      <span class="chip">Harinas saludables</span>
      <span class="chip">Legumbres y frutas disecadas</span>
      <span class="chip">Packs listos</span>
    </div>

    <div class="steps-grid">
      <div class="step-c">
        <span class="step-n">1</span>
        <div>
          <h4>Cartelito QR en mostrador + link</h4>
          <p>Les llevamos los cartelitos QR impresos que necesiten y el link propio para pasar por WhatsApp o redes.</p>
        </div>
      </div>
      <div class="step-c">
        <span class="step-n">2</span>
        <div>
          <h4>El vecino compra y paga directo a LAMDA</h4>
          <p>Entra sin contraseñas, elige y transfiere desde Mercado Pago, Cuenta DNI o banco. No toca su caja ni su posnet.</p>
        </div>
      </div>
      <div class="step-c">
        <span class="step-n">3</span>
        <div>
          <h4>Entrega programada en ${escHtml(cfg.direccion_corta)}</h4>
          <p>${escHtml(cfg.frecuencia_entrega_label)}: bolsas cerradas y etiquetadas con el nombre del cliente.</p>
        </div>
      </div>
      <div class="step-c">
        <span class="step-n">4</span>
        <div>
          <h4>Retiro ágil en mostrador (10 segundos)</h4>
          <p>Sin pesar ni cobrar nada: buscan el nombre en la bolsa y la entregan ya paga. Más vecinos entrando al local.</p>
        </div>
      </div>
    </div>

    <div class="visual-pair">
      <div class="vp">
        <div class="vp-cap">Ejemplo · Cartelito QR que les llevamos impreso</div>
        <div class="qr-mock">
          <img src="${assets.qrDemo}" alt="QR" />
          <div>
            <div class="qt">${escHtml(cfg.comercio_nombre)} · Saludables Online</div>
            <span class="qc">Escaneá y hacé tu pedido</span>
            <div class="qf">Retirás acá en mostrador sin cargo</div>
          </div>
        </div>
      </div>
      <div class="vp">
        <div class="vp-cap">Ejemplo · Así llega cada bolsa desde nuestra planta</div>
        <div class="therm-mock">
          <div class="th-top"><span>RETIRA EN MOSTRADOR</span><span>#${escHtml(cfg.comercio_sigla)}-104</span></div>
          <div class="th-mid">
            <div class="th-cli">LUCÍA GÓMEZ</div>
            <div class="th-sub">TEL: 221-400-2101 · ${escHtml(cfg.direccion_corta)} · BOLSA 1/1</div>
          </div>
          <div class="th-bot">PAGADO · TRANSFERENCIA</div>
        </div>
      </div>
    </div>
  </div>

  <!-- 3. Gobernanza del comercio vs Respaldo LAMDA -->
  <div>
    <div class="sec-title"><span class="sec-dot"></span><span>Roles claros: control total del comercio y respaldo operativo de LAMDA</span></div>
    <div class="cols-2">
      <div class="role-box owner">
        <div class="role-tag">Gobernanza de ${escHtml(cfg.comercio_nombre)}</div>
        <h3>Dónde tienen el control total</h3>
        <ul>
          <li><strong>Sus márgenes:</strong> eligen su % de ganancia. Si cambia un costo base, el precio de la tienda se actualiza solo respetando ese margen.</li>
          <li><strong>Qué publican (en 1 toque):</strong> si ya venden un producto en mostrador, lo apagan al instante para no superponer su stock.</li>
          <li><strong>Libertad a futuro:</strong> si ven que algo se vende muchísimo online y prefieren comprarlo para tenerlo en su propia góndola, lo apagan de la tienda y lo venden directo ustedes.</li>
          <li><strong>Transparencia y gestión:</strong> ven cada movimiento y liquidación en tiempo real; lo manejan ustedes dos o alguien de confianza.</li>
        </ul>
      </div>
      <div class="role-box lamda">
        <div class="role-tag">Respaldo desde atrás</div>
        <h3>De qué me ocupo desde LAMDA</h3>
        <ul>
          <li><strong>Plataforma y catálogo vivo:</strong> su página online lista con costos actualizados y más de ${productosInfo.totalCatalogoActivo} productos saludables.</li>
          <li><strong>Cobros sin costo QR para el kiosco:</strong> el cliente transfiere directo a LAMDA; no pasa dinero ni aranceles de QR por su caja diaria.</li>
          <li><strong>Envasado y armado nominal:</strong> cada pedido viene fraccionado, cerrado de planta y rotulado con nombre gigante y sello PAGADO.</li>
          <li><strong>Logística y liquidación clara:</strong> camioneta propia al local en día fijo semanal y resumen pedido por pedido con transferencia directa.</li>
        </ul>
      </div>
    </div>
  </div>

  <!-- 4. Ejemplos reales por unidad (sin proyecciones mensuales) -->
  <div>
    <div class="sec-title"><span class="sec-dot"></span><span>Cómo ganan plata · Ejemplos reales por unidad (margen de referencia ${cfg.margen_referencia_pct}%, configurable)</span></div>
    <div class="tbl-card">
      <table class="earn">
        <thead>
          <tr>
            <th style="width:41%;">Producto (fraccionado en planta)</th>
            <th class="pres" style="width:15%;">Presentación</th>
            <th class="num" style="width:14%;">Costo base</th>
            <th class="num" style="width:15%;">En tu tienda (+${cfg.margen_referencia_pct}%)</th>
            <th class="num" style="width:15%;">Limpio en mano</th>
          </tr>
        </thead>
        <tbody>
          ${filasHtml}
        </tbody>
      </table>
    </div>
    <div class="tax-note">
      <strong>Sin proyecciones inventadas ni letra chica:</strong> no estimamos volúmenes mensuales porque cada barrio tiene su ritmo. Todos los valores son precios finales reales de hoy. La última columna ya descuenta la carga fiscal sobre su margen (IVA 21% e Ingresos Brutos 4% sobre la diferencia): es la <strong>plata limpia</strong> que se transfiere directo a su cuenta (o se compensa si prefieren), sumada a los vecinos que entran al local.
    </div>
  </div>

  <!-- 5. Cómo empezamos si les sirve + Firma -->
  <div style="display:flex; flex-direction:column; gap:6px;">
    <div class="start-box">
      <div class="start-head">
        <h3>¿Cómo empezamos si les sirve?</h3>
        <span>Hoy no damos de alta nada · Sin compromiso</span>
      </div>
      <div class="start-steps">
        <div class="ss-item">
          <span class="sn">Paso 1</span>
          <strong>Ida y vuelta de diseño</strong>
          <p>Si deciden avanzar, recién ahí los damos de alta y nos dicen qué logo e imagen quieren mostrar.</p>
        </div>
        <div class="ss-item">
          <span class="sn">Paso 2</span>
          <strong>Modo Prueba privado</strong>
          <p>Armamos su tienda para que la miren tranquilos y ajustemos todo hasta que ambos den el OK.</p>
        </div>
        <div class="ss-item">
          <span class="sn">Paso 3</span>
          <strong>Salida al público</strong>
          <p>Recién ahí se abre, con los cartelitos QR impresos que les llevamos + link para WhatsApp y redes.</p>
        </div>
      </div>
    </div>

    <footer class="sig-bar">
      <div class="sig-left">
        <img class="logo-sm" src="${assets.logoLamda}" alt="LAMDA" />
        <div class="sig-txt">
          <strong>${escHtml(cfg.remitente_firma)}</strong> · Planta en ${escHtml(cfg.deposito_lamda_dir)}<br />
          Propuesta en etapa previa para <strong>${escHtml(cfg.destinatarios_referencia)}</strong> (${escHtml(cfg.comercio_nombre)})
        </div>
      </div>
      <div class="sig-right">
        <div class="sig-links">
          WhatsApp: ${escHtml(cfg.whatsapp_display)}
          <span>Web para chusmear: ${escHtml(cfg.web_referencia_display)}</span>
        </div>
        <img class="qr-web" src="${assets.qrWeb}" alt="QR Web LAMDA" />
      </div>
    </footer>
  </div>

</div>
</body>
</html>`;
}

async function generarPdf1Pagina(cfg, productosInfo, assets, workDir, outPdfPath) {
    fs.mkdirSync(path.dirname(outPdfPath), { recursive: true });
    const htmlPath = path.join(workDir, 'propuesta_1pagina.html');
    fs.writeFileSync(htmlPath, construirHtmlPdf1Pagina(cfg, productosInfo, assets), 'utf8');

    const browser = await puppeteer.launch({
        headless: 'new',
        args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage']
    });
    try {
        const page = await browser.newPage();
        await page.setViewport({ width: 794, height: 1123, deviceScaleFactor: 2 });
        await page.goto(`file://${htmlPath.replace(/\\/g, '/')}`, { waitUntil: 'load' });
        await new Promise(r => setTimeout(r, 250));

        const medidas = await page.evaluate(() => {
            const p = document.getElementById('pdf-page');
            const prevOv = p ? p.style.overflow : '';
            if (p) p.style.overflow = 'visible';
            const scrollH = p ? p.scrollHeight : document.documentElement.scrollHeight;
            const clientH = p ? p.clientHeight : document.documentElement.clientHeight;
            if (p) p.style.overflow = prevOv;
            return {
                scrollH,
                clientH,
                overflowY: scrollH > clientH + 2
            };
        });
        console.log(`📏 Medidas PDF A4: scrollHeight=${medidas.scrollH}px / clientHeight=${medidas.clientH}px (overflow=${medidas.overflowY})`);

        const pdfBuf = await page.pdf({
            format: 'A4',
            printBackground: true,
            preferCSSPageSize: true,
            margin: { top: 0, right: 0, bottom: 0, left: 0 }
        });
        fs.writeFileSync(outPdfPath, pdfBuf);

        const pdfText = pdfBuf.toString('latin1');
        const countMatch = pdfText.match(/\/Count\s+(\d+)/);
        const totalPages = countMatch ? Number(countMatch[1]) : (pdfText.match(/\/Type\s*\/Page\b/g) || []).length;
        console.log(`📄 PDF generado: ${outPdfPath} (${(pdfBuf.length / 1024).toFixed(1)} KB · páginas detectadas=${totalPages})`);
        if (totalPages !== 1 || medidas.overflowY) {
            console.warn(`⚠️ ATENCIÓN PDF: páginas=${totalPages}, overflowY=${medidas.overflowY} (${medidas.scrollH}/${medidas.clientH}px).`);
        }
        return { pages: totalPages, bytes: pdfBuf.length, overflowY: medidas.overflowY };
    } finally {
        await browser.close().catch(() => {});
    }
}

// ============================================================================
// MAIN
// ============================================================================
async function main() {
    validarEntornoLaboratorio();
    const args = parseArgs(process.argv);
    if (!args.config) {
        console.error('Uso: node scripts/generarKitComercioRetiro.js --config scripts/kit-comercios/comercios/<comercio>.json');
        process.exit(1);
    }

    const cfgPath = path.resolve(ROOT_DIR, args.config);
    const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
    const workDir = path.join(ROOT_DIR, 'tmp', 'kit-comercios', cfg.slug);
    const capturesDir = path.join(workDir, 'captures');
    const audioDir = path.join(workDir, 'audio');
    const qaFramesDir = path.join(workDir, 'qa_frames');
    fs.mkdirSync(capturesDir, { recursive: true });
    fs.mkdirSync(audioDir, { recursive: true });
    fs.mkdirSync(qaFramesDir, { recursive: true });

    const hacerVideo = !args.soloPdf;
    const hacerPdf = !args.soloVideo;

    // 1. Precios reales (solo lectura)
    const productosInfo = await resolverProductosConPreciosReales(cfg);
    console.log(`📊 Catálogo activo: ${productosInfo.totalCatalogoActivo} productos · Margen ref.: ${productosInfo.margenPct}%`);
    productosInfo.ejemplos.forEach(e => {
        console.log(`   • ${e.nombre} (${e.presentacion}) [${e.origen_precio}]: Base ${fmtArs(e.base)} -> Tienda ${fmtArs(e.precio_tienda)} -> Limpio ${fmtArs(e.ganancia_limpia)}`);
    });

    // 2. Generar QRs y logo en memoria
    const qrWebDataUrl = await QRCode.toDataURL(cfg.web_referencia_url || 'https://lamdaser.com/emprender', {
        margin: 1, width: 220, color: { dark: '#1F3B24', light: '#FFFFFF' }
    });
    const qrDemoDataUrl = await QRCode.toDataURL(`${cfg.web_referencia_url || 'https://lamdaser.com/emprender'}?ref=${encodeURIComponent(cfg.slug)}`, {
        margin: 1, width: 220, color: { dark: '#262421', light: '#FFFFFF' }
    });
    const logoLamdaDataUrl = fileToDataUrl(LOGO_LAMDA_PATH, 'image/png');

    // 3. Capturas HD ilustrativas (solo si se genera video y faltan o no se pide reutilizar)
    const capFiles = ['cap_tienda_local.png', 'cap_panel_gobernanza.png', 'cap_panel_mostrador.png'];
    if (hacerVideo) {
        const yaEstan = args.reuseCaptures && capFiles.every(f => fs.existsSync(path.join(capturesDir, f)));
        if (!yaEstan) {
            await capturarVistasIlustrativasLocal(cfg, productosInfo, capturesDir);
        } else {
            console.log('♻️ Reutilizando capturas ilustrativas existentes.');
        }
    }

    const resizeCapDataUrl = async (fileName) => {
        const full = path.join(capturesDir, fileName);
        if (!fs.existsSync(full)) return '';
        const buf = await sharp(full).resize({ width: 680, withoutEnlargement: true }).jpeg({ quality: 92 }).toBuffer();
        return `data:image/jpeg;base64,${buf.toString('base64')}`;
    };

    // 4. Generar PDF de 1 carilla
    const outPdfPath = path.resolve(ROOT_DIR, cfg.output_pdf_rel);
    if (hacerPdf) {
        await generarPdf1Pagina(cfg, productosInfo, {
            logoLamda: logoLamdaDataUrl,
            qrDemo: qrDemoDataUrl,
            qrWeb: qrWebDataUrl
        }, workDir, outPdfPath);
    }

    // 5. Generar Video Vertical 9:16 con TTS Gemini
    if (hacerVideo) {
        const timeline = [];
        let cursor = 0;
        for (const escena of cfg.escenas) {
            const cleanWav = path.join(audioDir, `${escena.id}.wav`);
            const puedeReusar = args.reuseAudio && !args.regenScenes.has(escena.id) && fs.existsSync(cleanWav);
            let wavPath = cleanWav;
            let audioDur = 0;
            if (puedeReusar) {
                audioDur = leerDuracionWavSeg(cleanWav);
                console.log(`♻️ TTS reutilizado [${escena.id}]: ${audioDur.toFixed(2)}s`);
            } else {
                const tts = await sintetizarEscenaTts(cfg, escena, audioDir);
                wavPath = tts.wavPath;
                audioDur = tts.durationSec;
            }
            const leadSec = 0.28;
            const tailSec = escena.id === 'como_empezamos' ? 1.15 : 0.52;
            const dur = audioDur + leadSec + tailSec;
            timeline.push({
                id: escena.id,
                etiqueta: escena.etiqueta,
                mostrar_badge_ilustrativo: Boolean(escena.mostrar_badge_ilustrativo),
                mostrar_badge_ejemplo: Boolean(escena.mostrar_badge_ejemplo),
                start: cursor,
                end: cursor + dur,
                audioLeadSec: leadSec,
                audioDurSec: audioDur,
                wavPath,
                subs: calcularSubtitulosSincronizados(escena, dur)
            });
            cursor += dur;
        }
        const totalDurSec = cursor;
        console.log(`🕒 Duración total del video: ${totalDurSec.toFixed(2)}s (${timeline.length} escenas)`);

        const audioMasterPath = construirPistaAudioMaestra(timeline, workDir);
        const videoAssets = {
            logoLamda: logoLamdaDataUrl,
            qrDemo: qrDemoDataUrl,
            capTienda: await resizeCapDataUrl('cap_tienda_local.png'),
            capGobernanza: await resizeCapDataUrl('cap_panel_gobernanza.png'),
            capMostrador: await resizeCapDataUrl('cap_panel_mostrador.png')
        };

        const htmlPath = path.join(workDir, 'escenario_video.html');
        fs.writeFileSync(htmlPath, construirHtmlVideo(cfg, productosInfo, timeline, videoAssets), 'utf8');

        const outMp4Path = path.resolve(ROOT_DIR, cfg.output_video_rel);
        const posterPath = path.resolve(ROOT_DIR, cfg.output_poster_rel || cfg.output_video_rel.replace(/\.mp4$/i, '_poster.webp'));

        await renderizarMp4({
            htmlPath,
            audioMasterPath,
            outMp4Path,
            posterPath,
            qaFramesDir,
            timeline,
            totalDurSec
        });

        const sizeMb = (fs.statSync(outMp4Path).size / (1024 * 1024)).toFixed(2);
        console.log(`\n🎉 VIDEO LISTO: ${outMp4Path} (${sizeMb} MB · ${totalDurSec.toFixed(1)}s · ${VIDEO_W}×${VIDEO_H} @ ${FPS}fps)`);
        console.log(`🖼️  POSTER:      ${posterPath}`);
    }

    // 6. Registrar estadio previo (jamás toca nodos_maestro ni bunker_clientes)
    const entry = await upsertRegistroProspectoLocal(cfg, cfgPath, {
        registrarEnDb: args.registrarProspecto,
        estadoOverride: args.estadoPrevia
    });
    console.log(`🗂️  Registro previo actualizado: ${REGISTRO_PATH} (estado=${entry.estado_previa})`);
}

main()
    .catch((err) => {
        console.error('❌ Error generando kit comercio retiro:', err);
        process.exit(1);
    })
    .finally(async () => {
        await db.end().catch(() => {});
    });
