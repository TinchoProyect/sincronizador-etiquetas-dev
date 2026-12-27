#!/usr/bin/env node
'use strict';

/**
 * Generador Parametrizable de Video de Bienvenida para Productores del Pool Mayorista
 * -----------------------------------------------------------------------------------
 * Produce un video vertical 9:16 (720×1280, 24 fps, H.264 Main yuv420p + AAC 48kHz stereo)
 * listo para enviar por WhatsApp, combinando:
 *   1. Capturas REALES HD (390×844 @2x) del Portal del Productor en :3005 (con rollback
 *      automático a Estado Cero limpio via seedPoolMayoristaDemo.js --reset en finally).
 *   2. Locución neural Gemini TTS en español rioplatense natural + subtítulos sincronizados.
 *   3. Cortina instrumental cálida muy suave generada localmente + mezcla normalizada.
 *   4. Escenario HTML/CSS/SVG animado con identidad oficial LAMDA (logo_LAMDA.png).
 *
 * Uso:
 *   node scripts/generarVideoBienvenidaProductorPool.js --config scripts/video-pool/productores/helnuts.json
 *   Flags opcionales:
 *     --reuse-audio     Reutiliza WAVs de TTS ya generados en tmp/video-pool/<slug>/audio
 *     --reuse-captures  Reutiliza capturas PNG ya tomadas en tmp/video-pool/<slug>/captures
 *     --no-reset        No ejecuta seedPoolMayoristaDemo.js --reset al finalizar (solo debug)
 */

require('dotenv').config();
const fs = require('fs');
const path = require('path');
const { spawn, execFileSync } = require('child_process');
const puppeteer = require('puppeteer');
const sharp = require('sharp');
const ffmpegPath = require('ffmpeg-static');

const { pool } = require('../src/logistica/config/database');
const {
    leerCredencialesGeminiEnCaliente,
    registrarEventoIaSistema
} = require('../src/services/iaCreditoMonitorService');
const { guardarPngOWeBpBufferEnPool } = require('../src/logistica/services/poolMediaStorageService');
const PoolSvc = require('../src/logistica/services/poolMayoristaService');
const PoolV2 = require('../src/logistica/services/poolMayoristaV2Service');
const PoolOla1 = require('../src/logistica/services/poolOla1Service');
const PoolFactProd = require('../src/logistica/services/poolFacturacionProductorService');
const PoolProdOp = require('../src/logistica/services/poolProductorOperacionService');

const ROOT_DIR = path.resolve(__dirname, '..');
const LOGO_LAMDA_PATH = path.join(ROOT_DIR, 'src', 'app-etiquetas', 'img', 'logo_LAMDA.png');
const BASE_URL = process.env.POOL_VIDEO_BASE_URL || 'http://127.0.0.1:3005';
const VIDEO_W = 720;
const VIDEO_H = 1280;
const FPS = 24;

function parseArgs(argv) {
    const args = { config: '', serie: '', only: '', capturesDir: '', reuseAudio: false, reuseCaptures: false, noReset: false };
    for (let i = 2; i < argv.length; i++) {
        if (argv[i] === '--config' && argv[i + 1]) args.config = argv[++i];
        else if (argv[i] === '--serie' && argv[i + 1]) args.serie = argv[++i];
        else if (argv[i] === '--only' && argv[i + 1]) args.only = argv[++i];
        else if (argv[i] === '--captures-dir' && argv[i + 1]) args.capturesDir = argv[++i];
        else if (argv[i] === '--reuse-audio') args.reuseAudio = true;
        else if (argv[i] === '--reuse-captures') args.reuseCaptures = true;
        else if (argv[i] === '--no-reset') args.noReset = true;
    }
    return args;
}

function fmtArs(n) {
    return '$' + Math.round(Number(n || 0)).toLocaleString('es-AR');
}

function fileToDataUrl(filePath, mime = 'image/png') {
    const b64 = fs.readFileSync(filePath).toString('base64');
    return `data:${mime};base64,${b64}`;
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

function validarEntornoLaboratorio() {
    const dbName = String(process.env.DB_NAME || '').trim().toLowerCase();
    const flagLab = String(process.env.LAMDA_MODO_LABORATORIO || process.env.MODO_LABORATORIO || '').trim().toLowerCase();
    if (dbName !== 'etiquetas_pruebas' && flagLab !== 'true' && flagLab !== '1') {
        throw new Error('BLOQUEADO: Este script solo puede ejecutarse en Modo Laboratorio (etiquetas_pruebas).');
    }
}

async function esperarServidorOk() {
    const resp = await fetch(`${BASE_URL}/health`);
    if (!resp.ok) throw new Error(`Servidor ${BASE_URL} no respondió HTTP 200 (status ${resp.status})`);
}

async function generarImagenDemoNuezBuffer() {
    const svg = `
    <svg xmlns="http://www.w3.org/2000/svg" width="960" height="480" viewBox="0 0 960 480">
      <defs>
        <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stop-color="#4a2511"/>
          <stop offset="55%" stop-color="#78350f"/>
          <stop offset="100%" stop-color="#1c1917"/>
        </linearGradient>
      </defs>
      <rect width="960" height="480" fill="url(#bg)"/>
      <g transform="translate(480 240)">
        <ellipse cx="-26" cy="0" rx="44" ry="74" transform="rotate(-14 -26 0)" fill="#92400e" stroke="#fcd34d" stroke-width="2.5"/>
        <ellipse cx="26" cy="0" rx="44" ry="74" transform="rotate(14 26 0)" fill="#b45309" stroke="#fcd34d" stroke-width="2.5"/>
        <path d="M-26,-52 C-14,-20 -14,20 -26,52 M26,-52 C14,-20 14,20 26,52" stroke="#fde68a" stroke-width="3" fill="none" stroke-linecap="round"/>
      </g>
    </svg>`;
    return sharp(Buffer.from(svg)).webp({ quality: 88 }).toBuffer();
}

function resetearDemoLaboratorio() {
    console.log('🧹 Devolviendo Laboratorio a Estado Cero limpio (seedPoolMayoristaDemo.js --reset)...');
    execFileSync(process.execPath, [path.join(ROOT_DIR, 'scripts', 'seedPoolMayoristaDemo.js'), '--reset'], {
        cwd: ROOT_DIR,
        env: { ...process.env, LAMDA_MODO_LABORATORIO: 'true', DB_NAME: 'etiquetas_pruebas' },
        stdio: 'pipe'
    });
}

// ============================================================================
// 1. CAPTURAS REALES DEL PORTAL DEL PRODUCTOR EN :3005 (390×844 @2x)
// ============================================================================
async function capturarPantallasRealesPortal(cfg, capturesDir, { noReset = false } = {}) {
    fs.mkdirSync(capturesDir, { recursive: true });
    await esperarServidorOk();

    const pRes = await pool.query(
        `SELECT * FROM public.pool_productores WHERE codigo = $1 LIMIT 1`,
        [cfg.productor_codigo]
    );
    if (pRes.rowCount === 0) {
        throw new Error(`Productor ${cfg.productor_codigo} no encontrado en etiquetas_pruebas.`);
    }
    const prod = pRes.rows[0];
    const ej = cfg.ejemplo;
    const portalUrl = `${BASE_URL}/pool/productor/${cfg.portal_token}`;

    let browser = null;
    try {
        // Primero dejar limpio antes de crear el lote temporal de captura
        resetearDemoLaboratorio();

        // A. Crear borrador de ejemplo (10 cajas × 10 kg, $165.000 neto, 50% seña, compulsa)
        const campDraft = await PoolV2.crearBorradorViajeProductor(pool, prod.id, {
            titulo_comercial: `${ej.producto_corto} — ${cfg.marca}`,
            producto_nombre: ej.producto_nombre,
            calibre_categoria: ej.calibre_categoria,
            tipo_envase: ej.envase,
            peso_neto_caja_kg: ej.peso_caja_kg,
            cupo_minimo_cajas: ej.cajas,
            cupo_maximo_cajas: ej.cajas,
            fecha_salida_comprometida: new Date(Date.now() + 5 * 86400000),
            fecha_llegada_estimada: new Date(Date.now() + 7 * 86400000),
            fecha_limite_pago_anticipado: new Date(Date.now() + 4 * 86400000),
            precio_productor_neto_caja: ej.precio_neto_caja,
            alicuota_iva_producto: ej.alicuota_iva,
            porcentaje_sena: ej.sena_pct,
            regla_activacion_sena: 'AL_COMPLETAR_CUPO',
            modo_contratacion_logistica: 'CONTRATA_PRODUCTOR_CON_COMPULSA',
            visibilidad_campana: 'ENSAYO_PRIVADO'
        });

        const fotoBuf = await generarImagenDemoNuezBuffer();
        await guardarPngOWeBpBufferEnPool({
            db: pool,
            buffer: fotoBuf,
            nombreOriginal: 'muestra-pecan-video.webp',
            categoria: 'FOTO_LOTE',
            campanaId: campDraft.id,
            actorTipo: 'PRODUCTOR',
            actorLabel: cfg.marca
        });

        browser = await puppeteer.launch({
            headless: 'new',
            args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage']
        });
        const page = await browser.newPage();
        await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true });

        // Captura 1: Header + Propuesta en Etapa 1 (precio neto limpio + lote)
        await page.goto(portalUrl, { waitUntil: 'networkidle2', timeout: 30000 });
        await page.waitForSelector('.pmprod-card', { timeout: 15000 });
        await new Promise(r => setTimeout(r, 900));
        await page.evaluate(() => {
            window.scrollTo({ top: 0, behavior: 'instant' });
            document.documentElement.scrollTop = 0;
            document.body.scrollTop = 0;
        });
        await page.screenshot({ path: path.join(capturesDir, 'cap_propuesta_precio.png') });
        console.log('📸 Captura 1: cap_propuesta_precio.png');

        // Captura 2: Mapa de retiro Gualeguaychú → La Plata + 4 expresos reales precargados
        const scrollInfo2 = await page.evaluate(() => {
            // Buscar el elemento que contiene "Expresos de tu zona" o el mapa Leaflet
            const all = Array.from(document.querySelectorAll('span, div, p, h3, h4, strong'));
            const lbl = all.find(el => el.children.length === 0 && /Expresos de tu zona/i.test(el.textContent || ''));
            const mapEl = document.querySelector('.leaflet-container');
            const target = mapEl || lbl;
            if (target) {
                target.scrollIntoView({ behavior: 'instant', block: 'start' });
                window.scrollBy({ top: -18, behavior: 'instant' });
                return { found: mapEl ? 'leaflet' : 'label', scrollY: window.scrollY, docH: document.documentElement.scrollHeight };
            }
            window.scrollTo({ top: 820, behavior: 'instant' });
            return { found: 'fallback', scrollY: window.scrollY, docH: document.documentElement.scrollHeight };
        });
        console.log('   ↳ Scroll Captura 2:', JSON.stringify(scrollInfo2));
        await new Promise(r => setTimeout(r, 3200)); // Esperar tiles Leaflet + marcadores
        await page.screenshot({ path: path.join(capturesDir, 'cap_etapa1_expresos.png') });
        console.log('📸 Captura 2: cap_etapa1_expresos.png');

        // B. Publicar lote temporal + crear 2 reservas reales (4 + 3 = 7/10 cajas) + preauditar 1 seña
        const trRow = await pool.query(
            `SELECT id, nombre_comercial FROM public.pool_transportistas
             WHERE COALESCE(es_prueba_automatizada, FALSE) = FALSE AND nombre_normalizado = 'mostto'
             LIMIT 1`
        );
        const mostto = trRow.rows[0] || { id: null, nombre_comercial: 'MOSTTO Logística y Transporte' };

        await PoolOla1.guardarTramosFleteCampana(pool, campDraft.id, [
            {
                orden_tramo: 1,
                nombre_tramo: `${cfg.ubicacion} → ${cfg.deposito_lamda_dir}`,
                modalidad_operativa: 'EXPRESO_TERCERO',
                transportista_id: mostto.id,
                nombre_transporte: mostto.nombre_comercial,
                origen_texto: cfg.ubicacion,
                destino_texto: cfg.deposito_lamda_dir,
                contratante_pagador: 'PRODUCTOR',
                monto_neto: ej.flete_referencia_total_neto || 85000,
                alicuota_iva: 21,
                seguro_valor_declarado_neto: 0
            }
        ], { id: 1, usuario: 'Video Demo Builder' });

        await PoolOla1.guardarConfiguracionEconomicaOla1(pool, campDraft.id, {
            visibilidad_campana: 'SOLO_PILOTO',
            modo_facturacion_pool: 'MODO_A_FACTURA_UNICA_PRODUCTOR',
            regla_activacion_sena: 'AL_COMPLETAR_CUPO',
            porcentaje_sena: ej.sena_pct,
            plazo_horas_subir_comprobante: 48,
            precio_prod_anticipado_neto: ej.precio_neto_caja,
            alicuota_iva_producto: ej.alicuota_iva,
            comision_porcentaje: ej.comision_lamda_pct_referencia || 8,
            comision_minima_por_caja: 5000,
            cupo_minimo_cajas: ej.cajas,
            cupo_maximo_cajas: ej.cajas
        }, { id: 1, usuario: 'Video Demo Builder' });

        await PoolSvc.publicarYCongelarCampana(pool, campDraft.id, { id: 1, usuario: 'Video Demo Builder' });
        await PoolOla1.darConformidadLoteProductor(pool, { campanaId: campDraft.id, productorId: prod.id }, cfg.marca);

        // Buscar 3 clientes B2B reales distintos de etiquetas_pruebas con CUIT
        const cliRes = await pool.query(
            `SELECT bc.id, bc.cliente_nombre, bc.razon_social, bc.cuit_cuil, bc.condicion_iva,
                    d.id AS dom_id, d.direccion, d.localidad
             FROM public.bunker_clientes bc
             LEFT JOIN LATERAL (
                 SELECT id, direccion, localidad FROM public.clientes_domicilios
                 WHERE bunker_cliente_id = bc.id AND COALESCE(activo, TRUE) = TRUE
                 ORDER BY es_predeterminado DESC, id ASC LIMIT 1
             ) d ON TRUE
             WHERE UPPER(COALESCE(bc.codigo_bunker_cliente,'')) NOT LIKE 'CB-NODO-%'
               AND regexp_replace(COALESCE(bc.cuit_cuil,''), '[^0-9]', '', 'g') ~ '^[0-9]{11}$'
             ORDER BY bc.id ASC LIMIT 3`
        );
        const c1 = cliRes.rows[0];
        const c2 = cliRes.rows[1];
        const c3 = cliRes.rows[2];

        // 2 órdenes de ejemplo: 4 + 3 = 7/10 cajas reservadas
        if (c1) {
            await PoolSvc.crearReservaOrden(pool, {
                campanaSlugOrId: campDraft.id,
                tipoComprador: 'CLIENTE_B2B',
                bunkerClienteId: c1.id,
                domicilioId: c1.dom_id || null,
                compradorRazonSocial: c1.razon_social || c1.cliente_nombre,
                compradorNombreFantasia: c1.cliente_nombre,
                compradorCuit: c1.cuit_cuil,
                compradorCondicionIva: c1.condicion_iva || 'Responsable Inscripto',
                contactoNombre: c1.cliente_nombre,
                contactoWhatsapp: '2216615746',
                entregaDireccion: c1.direccion || 'La Plata',
                entregaLocalidad: c1.localidad || 'La Plata',
                cantidadCajas: 4,
                modalidadPago: 'RESERVA_CON_SENA'
            });
        }
        if (c2) {
            await PoolSvc.crearReservaOrden(pool, {
                campanaSlugOrId: campDraft.id,
                tipoComprador: 'CLIENTE_B2B',
                bunkerClienteId: c2.id,
                domicilioId: c2.dom_id || null,
                compradorRazonSocial: c2.razon_social || c2.cliente_nombre,
                compradorNombreFantasia: c2.cliente_nombre,
                compradorCuit: c2.cuit_cuil,
                compradorCondicionIva: c2.condicion_iva || 'Responsable Inscripto',
                contactoNombre: c2.cliente_nombre,
                contactoWhatsapp: '2216615746',
                entregaDireccion: c2.direccion || 'La Plata',
                entregaLocalidad: c2.localidad || 'La Plata',
                cantidadCajas: 3,
                modalidadPago: 'RESERVA_CON_SENA'
            });
        }

        // Captura 3: Mapa 2D del Pallet de 10 cajas (7 reservadas / 3 libres) + comercios con CUIT
        await page.goto(portalUrl, { waitUntil: 'networkidle2', timeout: 30000 });
        await page.waitForSelector('.pmprod-card', { timeout: 15000 });
        await new Promise(r => setTimeout(r, 900));
        await page.evaluate(() => {
            const el = Array.from(document.querySelectorAll('div, section')).find(n => /Sumando reservas firmes|Mapa de cajas|pallet/i.test(n.textContent || '') && n.getBoundingClientRect().height > 120 && n.getBoundingClientRect().height < 520);
            if (el) window.scrollTo(0, Math.max(0, el.getBoundingClientRect().top + window.scrollY - 60));
            else window.scrollTo(0, 120);
        });
        await new Promise(r => setTimeout(r, 500));
        await page.screenshot({ path: path.join(capturesDir, 'cap_pallet_vivo.png') });
        console.log('📸 Captura 3: cap_pallet_vivo.png');

        // C. Completar el cupo con un 3er cliente real (3 cajas -> 10/10), activar ventana de señas y preauditar para la Planilla en 1 clic
        if (c3 && Number(c3.id) !== Number(c1?.id) && Number(c3.id) !== Number(c2?.id)) {
            await PoolSvc.crearReservaOrden(pool, {
                campanaSlugOrId: campDraft.id,
                tipoComprador: 'CLIENTE_B2B',
                bunkerClienteId: c3.id,
                domicilioId: c3.dom_id || null,
                compradorRazonSocial: c3.razon_social || c3.cliente_nombre,
                compradorNombreFantasia: c3.cliente_nombre,
                compradorCuit: c3.cuit_cuil,
                compradorCondicionIva: c3.condicion_iva || 'Responsable Inscripto',
                contactoNombre: c3.cliente_nombre,
                contactoWhatsapp: '2216615746',
                entregaDireccion: c3.direccion || 'La Plata',
                entregaLocalidad: c3.localidad || 'La Plata',
                cantidadCajas: Math.max(1, ej.cajas - 7),
                modalidadPago: 'RESERVA_CON_SENA'
            });
        }

        await PoolOla1.activarVentanaSenasConAbsorcionLamda(pool, campDraft.id, {
            absorberCajasFaltantes: true,
            nota: 'Muestra visual para video explicativo'
        }, { id: 1, usuario: 'Video Demo Builder' });

        const hitosRes = await pool.query(
            `SELECT id FROM public.pool_orden_pagos WHERE campana_id = $1 AND tipo_hito = 'SENA' ORDER BY id ASC`,
            [campDraft.id]
        );
        for (const hr of hitosRes.rows) {
            await PoolOla1.preauditarHitoPagoLamda(pool, {
                hitoId: hr.id,
                nota: 'Comprobante verificado (ejemplo ilustrativo)'
            }, { id: 1, usuario: 'Video Demo Builder' }).catch(async () => {
                await pool.query(
                    `UPDATE public.pool_orden_pagos SET estado = 'PREAUDITADO_LAMDA', preauditado_lamda_at = NOW(), updated_at = NOW() WHERE id = $1`,
                    [hr.id]
                );
            });
        }

        // Captura 4: Planilla de Cobros y Facturas (Etapa 3: Planilla controlada por LAMDA)
        await page.goto(portalUrl, { waitUntil: 'networkidle2', timeout: 30000 });
        await page.waitForSelector('.pmprod-card', { timeout: 15000 });
        await new Promise(r => setTimeout(r, 900));
        const scrollInfo4 = await page.evaluate(() => {
            const stepper = Array.from(document.querySelectorAll('div')).find(n => /Señas y\s*Despacho/i.test(n.textContent || '') && n.getBoundingClientRect().height < 120 && n.getBoundingClientRect().height > 40);
            if (stepper) {
                stepper.scrollIntoView({ behavior: 'instant', block: 'start' });
                window.scrollBy({ top: -16, behavior: 'instant' });
                return { found: 'stepper', scrollY: window.scrollY };
            }
            const target = Array.from(document.querySelectorAll('div, button')).find(n => /Planilla controlada por LAMDA|Confirmar planilla en 1 clic/i.test(n.textContent || '') && n.getBoundingClientRect().height < 180);
            if (target) {
                target.scrollIntoView({ behavior: 'instant', block: 'start' });
                window.scrollBy({ top: -24, behavior: 'instant' });
                return { found: 'planilla', scrollY: window.scrollY };
            }
            window.scrollTo({ top: 140, behavior: 'instant' });
            return { found: 'fallback', scrollY: window.scrollY };
        });
        console.log('   ↳ Scroll Captura 4:', JSON.stringify(scrollInfo4));
        await new Promise(r => setTimeout(r, 500));
        await page.screenshot({ path: path.join(capturesDir, 'cap_planilla_cobros.png') });
        console.log('📸 Captura 4: cap_planilla_cobros.png');

        // Helper para abrir/cerrar chips del encabezado por texto
        const clickChipByText = async (regexStr) => {
            return page.evaluate((reS) => {
                const re = new RegExp(reS, 'i');
                const btn = Array.from(document.querySelectorAll('button')).find(b => re.test(b.textContent || ''));
                if (btn) { btn.scrollIntoView({ behavior: 'instant', block: 'center' }); btn.click(); return true; }
                return false;
            }, regexStr);
        };

        // Captura 5: Mi Planta y Certificaciones
        await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
        await clickChipByText('Mi Planta');
        await new Promise(r => setTimeout(r, 700));
        await page.screenshot({ path: path.join(capturesDir, 'cap_vidriera_planta.png') });
        console.log('📸 Captura 5: cap_vidriera_planta.png');
        await clickChipByText('Mi Planta');
        await new Promise(r => setTimeout(r, 300));

        // Captura 6: Cuenta Bancaria (CBU) y Delegación ARCA wsfe
        await clickChipByText('Cuenta y ARCA');
        await new Promise(r => setTimeout(r, 700));
        await page.screenshot({ path: path.join(capturesDir, 'cap_cuenta_cbu_arca.png') });
        console.log('📸 Captura 6: cap_cuenta_cbu_arca.png');
        await clickChipByText('Cuenta y ARCA');
        await new Promise(r => setTimeout(r, 300));

        // Captura 7: Mis Transportes e Historial
        await clickChipByText('Transportes');
        await new Promise(r => setTimeout(r, 700));
        await page.screenshot({ path: path.join(capturesDir, 'cap_historial_transportes.png') });
        console.log('📸 Captura 7: cap_historial_transportes.png');
        await clickChipByText('Transportes');
        await new Promise(r => setTimeout(r, 300));

        // Captura 8: Vista Comprador ("del otro lado del mostrador")
        await clickChipByText('Vista Comprador');
        await new Promise(r => setTimeout(r, 800));
        await page.screenshot({ path: path.join(capturesDir, 'cap_vista_comprador.png') });
        console.log('📸 Captura 8: cap_vista_comprador.png');
        await page.evaluate(() => {
            const closeBtn = Array.from(document.querySelectorAll('button')).find(b => /Cerrar|^×$|✕/i.test((b.textContent || '').trim()));
            if (closeBtn) closeBtn.click();
        });
        await new Promise(r => setTimeout(r, 300));

        // D. Emitir facturas ARCA simuladas en Laboratorio (cero impacto real) + ZIP contable para Captura 9
        await PoolFactProd.configurarArcaDelegadoProductor(pool, prod.id, { pto_vta_ws: 4, condicion_iibb: 'CM 908-123456-7' }, { tipo: 'SISTEMA', nombre: 'Video Builder' }).catch(() => {});
        await PoolFactProd.probarConexionArcaDelegado(pool, prod.id, { tipo: 'SISTEMA', nombre: 'Video Builder' }).catch(() => {});
        await PoolFactProd.emitirFacturasMasivasArcaLote(pool, {
            productorId: prod.id, campanaId: campDraft.id, confirmacionExpresa: true
        }, { tipo: 'SISTEMA', nombre: 'Video Builder' }).catch((e) => console.warn('   ⚠️ emitArca cap:', e.message));

        await page.goto(portalUrl, { waitUntil: 'networkidle2', timeout: 30000 });
        await page.waitForSelector('.pmprod-card', { timeout: 15000 });
        await new Promise(r => setTimeout(r, 900));
        await page.evaluate(() => {
            const target = Array.from(document.querySelectorAll('div, button')).find(n => /Facturación|Emitir ARCA|Paquete Contable|ZIP Facturas/i.test(n.textContent || '') && n.getBoundingClientRect().height < 220);
            if (target) {
                target.scrollIntoView({ behavior: 'instant', block: 'start' });
                window.scrollBy({ top: -40, behavior: 'instant' });
            } else {
                window.scrollTo(0, 260);
            }
        });
        await new Promise(r => setTimeout(r, 600));
        await page.screenshot({ path: path.join(capturesDir, 'cap_arca_emitidas.png') });
        console.log('📸 Captura 9: cap_arca_emitidas.png');

        // E. Acreditar señas, emitir Luz Verde, simular tránsito/recepción en Depósito LAMDA para Captura 10 (Etapa 4)
        for (const hr of hitosRes.rows) {
            await pool.query(
                `UPDATE public.pool_orden_pagos SET estado = 'ACREDITADO', validado_at = NOW(), updated_at = NOW() WHERE id = $1`,
                [hr.id]
            );
        }
        await pool.query(
            `UPDATE public.pool_ordenes
             SET estado = 'EN_DEPOSITO_LAMDA',
                 estado_calidad_deposito = 'APROBADA_TOTAL',
                 cajas_aprobadas_qc = cantidad_cajas,
                 updated_at = NOW()
             WHERE campana_id = $1`,
            [campDraft.id]
        );
        await pool.query(
            `UPDATE public.pool_ordenes
             SET estado_pago = 'ACREDITADO',
                 liberado_para_despacho = TRUE,
                 estado = 'ENTREGADA',
                 estado_logistico_lamda = 'ENTREGADO',
                 cajas_entregadas = cantidad_cajas,
                 updated_at = NOW()
             WHERE id = (SELECT id FROM public.pool_ordenes WHERE campana_id = $1 ORDER BY id ASC LIMIT 1)`,
            [campDraft.id]
        );
        await pool.query(
            `UPDATE public.pool_campanas
             SET estado = 'EN_DEPOSITO_LAMDA',
                 fecha_retiro_confirmada = NOW() - INTERVAL '2 days',
                 franja_retiro_confirmada = '08:00 a 14:00 hs',
                 updated_at = NOW()
             WHERE id = $1`,
            [campDraft.id]
        );
        await pool.query(
            `INSERT INTO public.pool_envios_troncales (
                campana_id, transportista_id, estado, numero_guia_remito, patente_vehiculo,
                chofer_troncal_nombre, cajas_declaradas_origen, cajas_recibidas_deposito, cajas_ok,
                fecha_salida_transporte, fecha_arribo_deposito
             ) VALUES ($1, $2, 'CONTROLADO_OK', 'GUIA-004821', 'AG-412-KM', 'Marcos Pérez', $3, $3, $3, NOW() - INTERVAL '1 day', NOW())`,
            [campDraft.id, mostto.id, ej.cajas]
        ).catch((e) => console.warn('   ⚠️ envio_troncal cap:', e.message));

        await page.goto(portalUrl, { waitUntil: 'networkidle2', timeout: 30000 });
        await page.waitForSelector('.pmprod-card', { timeout: 15000 });
        await new Promise(r => setTimeout(r, 900));
        await page.evaluate(() => {
            const target = Array.from(document.querySelectorAll('div')).find(n => /Recibido en Depósito LAMDA/i.test(n.textContent || '') && n.getBoundingClientRect().height > 80 && n.getBoundingClientRect().height < 420);
            if (target) {
                target.scrollIntoView({ behavior: 'instant', block: 'start' });
                window.scrollBy({ top: -18, behavior: 'instant' });
            } else {
                window.scrollTo(0, 120);
            }
        });
        await new Promise(r => setTimeout(r, 500));
        await page.screenshot({ path: path.join(capturesDir, 'cap_etapa4_transito.png') });
        console.log('📸 Captura 10: cap_etapa4_transito.png');

        // F. Simular Etapa 5 (Lote cerrado y liquidado) para Captura 11
        await pool.query(
            `UPDATE public.pool_ordenes
             SET estado = 'ENTREGADA',
                 estado_pago = 'ACREDITADO',
                 estado_calidad_deposito = 'APROBADA_TOTAL',
                 cajas_aprobadas_qc = cantidad_cajas,
                 liberado_para_despacho = TRUE,
                 estado_logistico_lamda = 'ENTREGADO',
                 cajas_entregadas = cantidad_cajas,
                 updated_at = NOW()
             WHERE campana_id = $1`,
            [campDraft.id]
        );
        await pool.query(`UPDATE public.pool_campanas SET estado = 'CERRADA_LIQUIDADA', updated_at = NOW() WHERE id = $1`, [campDraft.id]);
        await page.goto(portalUrl, { waitUntil: 'networkidle2', timeout: 30000 });
        await page.waitForSelector('.pmprod-card', { timeout: 15000 });
        await new Promise(r => setTimeout(r, 900));
        await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
        await new Promise(r => setTimeout(r, 400));
        await page.screenshot({ path: path.join(capturesDir, 'cap_etapa5_liquidado.png') });
        console.log('📸 Captura 11: cap_etapa5_liquidado.png');
    } finally {
        if (browser) await browser.close().catch(() => {});
        if (!noReset) {
            await pool.query(
                `UPDATE public.pool_productores
                 SET arca_delegacion_estado='NO_CONFIGURADA', arca_pto_vta_ws=NULL,
                     arca_ultimo_test_at=NULL, arca_ultimo_test_ok=NULL, arca_ultimo_test_msg=NULL
                 WHERE id=$1`,
                [prod.id]
            ).catch(() => {});
            resetearDemoLaboratorio();
        }
    }
}

// ============================================================================
// 2. LOCUCIÓN NEURAL GEMINI TTS POR ESCENA + NORMALIZACIÓN + DURACIONES
// ============================================================================
async function sintetizarEscenaTts(cfg, escena, audioDir) {
    const rawWav = path.join(audioDir, `${escena.id}_raw.wav`);
    const cleanWav = path.join(audioDir, `${escena.id}.wav`);
    const { apiKey } = leerCredencialesGeminiEnCaliente();
    if (!apiKey) throw new Error('GEMINI_API_KEY no configurada en .env');

    const modelos = cfg.voz?.modelos || ['gemini-2.5-flash-preview-tts', 'gemini-2.5-pro-preview-tts', 'gemini-3.8-flash-tts'];
    const voiceName = cfg.voz?.voice_name || 'Orus';
    const stylePrompt = cfg.voz?.style_prompt || 'Leé en español argentino rioplatense natural, pausado, cálido y profesional.';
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
                detalle: `TTS Video Pool (${cfg.slug}:${escena.id})`,
                rawResponseData: data,
                modelo: model
            });

            // Recorte de silencios extremos + ritmo ágil natural (atempo 1.20 sin alterar pitch) + 48kHz stereo (-16 LUFS)
            const tempo = Number(cfg.voz?.atempo || 1.20);
            runFfmpegSync([
                '-i', rawWav,
                '-af', `silenceremove=start_periods=1:start_silence=0.08:start_threshold=-45dB,areverse,silenceremove=start_periods=1:start_silence=0.12:start_threshold=-45dB,areverse,atempo=${tempo.toFixed(2)},loudnorm=I=-16:TP=-1.5:LRA=11`,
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

// ============================================================================
// 3. CORTINA INSTRUMENTAL CÁLIDA Y MEZCLA DE PISTA MAESTRA
// ============================================================================
function generarCortinaSuaveWav(outWavPath, totalDurSec) {
    const sampleRate = 48000;
    const totalSamples = Math.ceil(totalDurSec * sampleRate);
    const pcm = Buffer.alloc(totalSamples * 4); // stereo 16-bit LE

    // Progresión cálida minimalista: Cmaj7 → Am7 → Fmaj7 → G6 (4s por acorde)
    const chords = [
        [130.81, 196.00, 246.94, 329.63], // Cmaj7
        [110.00, 164.81, 196.00, 261.63], // Am7
        [87.31,  130.81, 174.61, 220.00], // Fmaj7
        [98.00,  146.83, 164.81, 246.94]  // G6
    ];
    const chordDur = 4.5;

    for (let i = 0; i < totalSamples; i++) {
        const t = i / sampleRate;
        const cIdx = Math.floor(t / chordDur) % chords.length;
        const localT = t % chordDur;
        const chord = chords[cIdx];

        // Envolvente suave tipo Rhodes / pad
        const atk = Math.min(1, localT / 0.35);
        const rel = Math.exp(-localT * 0.42);
        const env = atk * (0.45 + 0.55 * rel);

        // Fade global de entrada y salida
        const fadeIn = Math.min(1, t / 1.5);
        const fadeOut = Math.min(1, Math.max(0, (totalDurSec - t) / 2.6));
        const master = fadeIn * fadeOut * 0.065; // muy sutil

        let sigL = 0;
        let sigR = 0;
        for (let k = 0; k < chord.length; k++) {
            const f = chord[k];
            const pan = (k / (chord.length - 1)) * 0.5 + 0.25;
            const tone = Math.sin(2 * Math.PI * f * t) + 0.22 * Math.sin(2 * Math.PI * f * 2 * t) * Math.exp(-localT * 1.4);
            sigL += tone * (1 - pan * 0.5);
            sigR += tone * (0.5 + pan * 0.5);
        }
        const valL = Math.max(-1, Math.min(1, sigL * env * master));
        const valR = Math.max(-1, Math.min(1, sigR * env * master));
        pcm.writeInt16LE(Math.round(valL * 32767), i * 4);
        pcm.writeInt16LE(Math.round(valR * 32767), i * 4 + 2);
    }

    const rawMusic = outWavPath.replace(/\.wav$/i, '_raw.wav');
    fs.writeFileSync(rawMusic, wrapPcmToWav(pcm, sampleRate, 2, 16));
    runFfmpegSync([
        '-i', rawMusic,
        '-af', 'lowpass=f=1350,aecho=0.8:0.75:120:0.18',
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

    // Construir pista de voz posicionada con precisión milimétrica según timeline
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
        '-filter_complex', '[0:a]volume=1.0[voice];[1:a]volume=0.85[bed];[voice][bed]amix=inputs=2:duration=first:normalize=0,alimiter=limit=0.95[out]',
        '-map', '[out]',
        '-t', totalDur.toFixed(3),
        '-ar', '48000',
        '-ac', '2',
        '-c:a', 'pcm_s16le',
        finalMix
    ]);

    return finalMix;
}

// ============================================================================
// 4. ESCENARIO HTML/CSS/SVG 720×1280 (ESTÉTICA OFICIAL LAMDA)
// ============================================================================
function calcularSubtitulosSincronizados(escena, durSec) {
    const subs = Array.isArray(escena.subtitulos) ? escena.subtitulos : [];
    if (subs.length === 0) return [];
    const usable = Math.max(1, durSec - 0.5);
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

function construirHtmlEscenario(cfg, timeline, assets) {
    const ej = cfg.ejemplo;
    const totalLoteNeto = ej.cajas * ej.precio_neto_caja;
    const senaEstEjemplo = totalLoteNeto * (ej.sena_pct / 100);
    const safeJson = JSON.stringify({ cfg, timeline }).replace(/</g, '\\u003c');

    return `<!DOCTYPE html>
<html lang="es">
<head>
<meta charset="UTF-8">
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body {
    width: 720px; height: 1280px; overflow: hidden;
    font-family: 'Segoe UI', -apple-system, BlinkMacSystemFont, 'Inter', Roboto, Arial, sans-serif;
    background: #fafaf7; color: #0f172a;
    -webkit-font-smoothing: antialiased;
  }
  .stage {
    position: relative; width: 720px; height: 1280px; overflow: hidden;
    background:
      radial-gradient(circle at 14% 10%, rgba(4,120,87,0.10), transparent 42%),
      radial-gradient(circle at 88% 82%, rgba(180,83,9,0.08), transparent 45%),
      #fafaf7;
    transition: background 0.35s ease;
  }
  .stage.dark {
    background:
      radial-gradient(circle at 20% 18%, rgba(16,185,129,0.22), transparent 46%),
      radial-gradient(circle at 85% 84%, rgba(217,119,6,0.16), transparent 48%),
      #0f172a;
    color: #f8fafc;
  }

  /* Barra de capítulos tipo stories */
  .stories-bar {
    position: absolute; top: 24px; left: 28px; right: 28px;
    display: flex; gap: 8px; z-index: 40;
  }
  .story-seg {
    flex: 1; height: 5px; border-radius: 99px;
    background: rgba(15,23,42,0.12); overflow: hidden;
  }
  .stage.dark .story-seg { background: rgba(255,255,255,0.22); }
  .story-fill {
    height: 100%; width: 0%; background: #047857; border-radius: 99px;
  }
  .stage.dark .story-fill { background: #34d399; }

  /* Cabecera fija */
  .header {
    position: absolute; top: 46px; left: 32px; right: 32px;
    display: flex; align-items: center; justify-content: space-between;
    z-index: 30;
  }
  .brand-pill {
    background: #fff; border: 1px solid #e2e8f0; border-radius: 14px;
    padding: 7px 14px; display: inline-flex; align-items: center; gap: 8px;
    box-shadow: 0 4px 14px rgba(15,23,42,0.06);
  }
  .brand-pill img { height: 28px; display: block; }
  .brand-sep { color: #cbd5e1; font-weight: 700; font-size: 16px; }
  .brand-prod { font-size: 15px; font-weight: 800; color: #78350f; letter-spacing: -0.01em; }
  .chapter-pill {
    background: #ecfdf5; color: #065f46; border: 1px solid #a7f3d0;
    border-radius: 999px; padding: 6px 14px;
    font-size: 13px; font-weight: 800; letter-spacing: 0.05em; text-transform: uppercase;
  }
  .stage.dark .chapter-pill {
    background: rgba(16,185,129,0.2); color: #a7f3d0; border-color: rgba(52,211,153,0.4);
  }

  /* Badge persistente de ejemplo ilustrativo */
  .disclaimer-pill {
    position: absolute; top: 108px; left: 50%; transform: translateX(-50%);
    background: #fef3c7; border: 1px solid #fcd34d; color: #92400e;
    border-radius: 999px; padding: 6px 16px;
    font-size: 14px; font-weight: 800; white-space: nowrap;
    box-shadow: 0 4px 12px rgba(180,83,9,0.10);
    z-index: 30; opacity: 0;
  }

  /* Contenedor de escenas */
  .scene {
    position: absolute; top: 112px; left: 32px; right: 32px; bottom: 168px;
    display: flex; flex-direction: column; align-items: center; justify-content: center;
    opacity: 0; pointer-events: none;
  }
  .scene.has-disclaimer { top: 148px; }
  .scene.active { opacity: 1; }

  .eyebrow {
    font-size: 14px; font-weight: 800; letter-spacing: 0.08em; text-transform: uppercase;
    color: #047857; margin-bottom: 10px;
  }
  .stage.dark .eyebrow { color: #6ee7b7; }
  .h1 {
    font-size: 44px; font-weight: 900; line-height: 1.08; letter-spacing: -0.025em;
    text-align: center; color: #0f172a; margin-bottom: 14px;
  }
  .h2 {
    font-size: 35px; font-weight: 900; line-height: 1.12; letter-spacing: -0.02em;
    text-align: center; color: #0f172a; margin-bottom: 14px;
  }
  .stage.dark .h1, .stage.dark .h2 { color: #f8fafc; }
  .lead {
    font-size: 21px; line-height: 1.38; text-align: center; color: #475569;
    max-width: 610px; margin-bottom: 24px; font-weight: 500;
  }
  .stage.dark .lead { color: #cbd5e1; }

  /* Tarjetas base */
  .card {
    background: #fff; border: 1.5px solid #e2e8f0; border-radius: 22px;
    padding: 20px 24px; width: 100%;
    box-shadow: 0 12px 32px rgba(15,23,42,0.06);
  }
  .card-muted {
    background: #f8fafc; border: 1.5px solid #e2e8f0;
  }
  .strike-row {
    display: flex; align-items: center; gap: 14px;
    padding: 15px 18px; border-radius: 16px;
    background: #f8fafc; border: 1.5px solid #e2e8f0;
    position: relative; overflow: hidden;
  }
  .strike-line {
    position: absolute; left: 16px; right: 16px; top: 50%; height: 3px;
    background: #dc2626; border-radius: 99px; transform-origin: left center; transform: scaleX(0);
  }
  .hero-icon {
    width: 44px; height: 44px; border-radius: 12px;
    display: flex; align-items: center; justify-content: center;
    font-size: 22px; flex-shrink: 0;
  }
  .card-title { font-size: 22px; font-weight: 800; color: #0f172a; }
  .card-sub { font-size: 16px; color: #64748b; margin-top: 2px; line-height: 1.3; }

  /* Escena Roles */
  .roles-stack { display: flex; flex-direction: column; gap: 12px; width: 100%; }
  .role-card {
    display: flex; align-items: center; gap: 16px;
    background: #fff; border: 2px solid #e2e8f0; border-radius: 20px;
    padding: 18px 20px; box-shadow: 0 8px 24px rgba(15,23,42,0.05);
  }
  .role-arrow {
    display: flex; align-items: center; justify-content: center;
    height: 26px; width: 100%;
  }
  .role-badge {
    font-size: 12px; font-weight: 800; text-transform: uppercase; letter-spacing: 0.06em;
    padding: 3px 10px; border-radius: 999px; display: inline-block; margin-bottom: 4px;
  }

  /* Escena Garantía 4 Candados */
  .ejemplo-box {
    width: 100%; background: #fffbeb; border: 2px solid #fcd34d; border-radius: 20px;
    padding: 14px 18px; margin-bottom: 16px;
  }
  .ejemplo-grid {
    display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; text-align: center;
    margin-top: 8px;
  }
  .ejemplo-stat {
    background: #fff; border: 1px solid #fde68a; border-radius: 12px; padding: 8px 6px;
  }
  .ejemplo-stat .v { font-size: 22px; font-weight: 900; color: #78350f; }
  .ejemplo-stat .k { font-size: 12px; font-weight: 700; color: #92400e; margin-top: 1px; }

  .locks-stack { display: flex; flex-direction: column; gap: 12px; width: 100%; }
  .lock-step {
    display: flex; align-items: flex-start; gap: 14px;
    background: #fff; border: 2px solid #e2e8f0; border-radius: 18px;
    padding: 14px 18px; transition: none;
  }
  .lock-step.lit {
    border-color: #059669; background: #f0fdf4;
    box-shadow: 0 10px 26px rgba(5,150,105,0.14);
  }
  .lock-step.lit-amber {
    border-color: #d97706; background: #fffbeb;
    box-shadow: 0 10px 26px rgba(217,119,6,0.14);
  }
  .lock-num {
    width: 40px; height: 40px; border-radius: 12px; flex-shrink: 0;
    background: #e2e8f0; color: #475569; font-weight: 900; font-size: 19px;
    display: flex; align-items: center; justify-content: center;
  }
  .lock-step.lit .lock-num { background: #059669; color: #fff; }
  .lock-step.lit-amber .lock-num { background: #d97706; color: #fff; }
  .lock-tag {
    display: inline-block; font-size: 12px; font-weight: 800; padding: 2px 9px;
    border-radius: 999px; background: #dcfce7; color: #166534; margin-top: 5px;
  }

  /* Marco de celular para capturas reales */
  .phone-wrap {
    position: relative; width: 372px; height: 790px;
    border-radius: 40px; padding: 11px;
    background: linear-gradient(145deg, #1e293b, #0f172a);
    box-shadow: 0 22px 46px rgba(15,23,42,0.24), 0 0 0 1px rgba(255,255,255,0.12) inset;
    flex-shrink: 0;
  }
  .phone-notch {
    position: absolute; top: 18px; left: 50%; transform: translateX(-50%);
    width: 96px; height: 18px; border-radius: 99px; background: #0f172a; z-index: 5;
  }
  .phone-screen {
    position: relative; width: 100%; height: 100%;
    border-radius: 32px; overflow: hidden; background: #fff;
  }
  .phone-screen img {
    position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; object-position: top center;
    opacity: 0;
  }
  .side-chip {
    background: #fff; border: 1.5px solid #e2e8f0; border-radius: 14px;
    padding: 8px 14px; font-size: 15px; font-weight: 800; color: #0f172a;
    box-shadow: 0 8px 20px rgba(15,23,42,0.10);
    display: inline-flex; align-items: center; gap: 6px;
  }
  .callout-row {
    display: flex; gap: 10px; justify-content: center; flex-wrap: wrap; margin-bottom: 14px;
  }

  /* Escena 6 Cierre */
  .close-logo {
    background: #fff; border-radius: 22px; padding: 14px 28px;
    display: inline-flex; align-items: center; gap: 12px;
    margin-bottom: 26px; box-shadow: 0 16px 40px rgba(0,0,0,0.25);
  }
  .close-logo img { height: 42px; }
  .close-box {
    width: 100%; background: rgba(255,255,255,0.08);
    border: 1.5px solid rgba(110,231,183,0.35); border-radius: 24px;
    padding: 26px 26px; text-align: left;
  }
  .close-item {
    display: flex; align-items: center; gap: 12px; font-size: 21px;
    color: #f1f5f9; font-weight: 600; padding: 10px 0;
    border-bottom: 1px solid rgba(255,255,255,0.10);
  }
  .close-item:last-child { border-bottom: none; }
  .close-cta {
    margin-top: 26px; background: #10b981; color: #022c22;
    font-size: 24px; font-weight: 900; padding: 16px 32px;
    border-radius: 999px; box-shadow: 0 12px 30px rgba(16,185,129,0.35);
    text-align: center;
  }

  /* Subtítulo en cápsula oscura inferior */
  .subtitle-zone {
    position: absolute; bottom: 34px; left: 28px; right: 28px;
    display: flex; justify-content: center; align-items: flex-end; min-height: 118px;
    z-index: 50;
  }
  .subtitle-pill {
    background: rgba(15,23,42,0.92); color: #f8fafc;
    padding: 16px 24px; border-radius: 20px;
    font-size: 25px; font-weight: 700; line-height: 1.32;
    text-align: center; max-width: 656px;
    box-shadow: 0 12px 32px rgba(15,23,42,0.28);
    border: 1px solid rgba(255,255,255,0.12);
  }
  .stage.dark .subtitle-pill {
    background: rgba(2,6,23,0.92); border-color: rgba(52,211,153,0.32);
  }
</style>
</head>
<body>
<div class="stage" id="stage">
  <div class="stories-bar" id="stories-bar">
    ${timeline.map((_, i) => `<div class="story-seg"><div class="story-fill" id="sfill-${i}"></div></div>`).join('')}
  </div>

  <div class="header">
    <div class="brand-pill">
      <img src="${assets.logoLamda}" alt="LAMDA">
      <span class="brand-sep">×</span>
      <span class="brand-prod">${cfg.marca}</span>
    </div>
    <div class="chapter-pill" id="chapter-pill">POOL MAYORISTA</div>
  </div>

  <div class="disclaimer-pill" id="disclaimer-pill">
    ⚠️ ${ej.nota_disclaimer}
  </div>

  <!-- ESCENA 1: APERTURA -->
  <section class="scene" id="scene-apertura">
    <div class="eyebrow">Gualeguaychú ↔ La Plata · Hola, ${cfg.destinatario_nombre}</div>
    <div class="h1">Venta directa a comercios,<br>sin carga administrativa</div>
    <div class="lead">Conectamos directo a <strong>${cfg.marca}</strong> con comercios verificados de La Plata.</div>
    <div style="display:flex; flex-direction:column; gap:14px; width:100%;">
      <div class="strike-row" id="ap-s1">
        <div class="hero-icon" style="background:#fee2e2;">📦</div>
        <div>
          <div class="card-title">Pallet cerrado de 540 kg</div>
          <div class="card-sub">Difícil de colocar de entrada en una dietética</div>
        </div>
        <div class="strike-line" id="ap-l1"></div>
      </div>
      <div class="strike-row" id="ap-s2">
        <div class="hero-icon" style="background:#fee2e2;">💬</div>
        <div>
          <div class="card-title">10 chats sueltos por WhatsApp</div>
          <div class="card-sub">Perseguir transferencias y adivinar quién pagó</div>
        </div>
        <div class="strike-line" id="ap-l2"></div>
      </div>
      <div class="card" id="ap-ok" style="border-color:#059669; background:#f0fdf4; display:flex; align-items:center; gap:16px; margin-top:8px;">
        <div class="hero-icon" style="background:#059669; color:#fff;">✓</div>
        <div>
          <div class="card-title" style="color:#065f46;">Un lote consolidado, 100% ordenado</div>
          <div class="card-sub" style="color:#047857;">Comercios con CUIT · Señas auditadas · Entrega en La Plata</div>
        </div>
      </div>
    </div>
  </section>

  <!-- ESCENA 2: LOS 3 ROLES -->
  <section class="scene" id="scene-roles">
    <div class="eyebrow">El esquema completo</div>
    <div class="h2">Tres roles bien delimitados</div>
    <div class="lead" style="margin-bottom:18px;">Cada uno hace lo suyo, sin intermediación opaca.</div>
    <div class="roles-stack">
      <div class="role-card" id="role-1" style="border-color:#b45309;">
        <div class="hero-icon" style="background:#fef3c7; width:56px; height:56px; font-size:28px;">🏭</div>
        <div>
          <span class="role-badge" style="background:#fef3c7; color:#92400e;">Origen · ${cfg.ubicacion}</span>
          <div class="card-title">${cfg.marca}</div>
          <div class="card-sub">Producís · Fijás tu precio neto en planta · Facturás directo</div>
        </div>
      </div>
      <div class="role-arrow"><svg width="26" height="26" viewBox="0 0 24 24" fill="none"><path d="M12 3v15m0 0l-5.5-5.5M12 18l5.5-5.5" stroke="#047857" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round"/></svg></div>
      <div class="role-card" id="role-2" style="border-color:#047857; background:#f0fdf4;">
        <div class="hero-icon" style="background:#047857; color:#fff; width:56px; height:56px; font-size:28px;">🛡️</div>
        <div>
          <span class="role-badge" style="background:#d1fae5; color:#065f46;">Garante y nodo en La Plata</span>
          <div class="card-title">LAMDA</div>
          <div class="card-sub">Verifica CUIT · Coordina flete · Audita pagos · Recibe y entrega</div>
        </div>
      </div>
      <div class="role-arrow"><svg width="26" height="26" viewBox="0 0 24 24" fill="none"><path d="M12 3v15m0 0l-5.5-5.5M12 18l5.5-5.5" stroke="#047857" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round"/></svg></div>
      <div class="role-card" id="role-3" style="border-color:#0284c7;">
        <div class="hero-icon" style="background:#e0f2fe; width:56px; height:56px; font-size:28px;">🏪</div>
        <div>
          <span class="role-badge" style="background:#e0f2fe; color:#0369a1;">Destino · Región La Plata</span>
          <div class="card-title">Comercios B2B</div>
          <div class="card-sub">Reservan cajas enteras con precio final consolidado puesto en La Plata</div>
        </div>
      </div>
    </div>
  </section>

  <!-- ESCENA 3: TU PLATA Y TU CARGA (4 CANDADOS) -->
  <section class="scene has-disclaimer" id="scene-garantia_cobro">
    <div class="h2" style="font-size:33px; margin-bottom:10px;">Cuándo cobrás cada peso<br><span style="color:#047857;">(y por qué nunca despachás a ciegas)</span></div>
    <div class="ejemplo-box">
      <div style="font-size:13px; font-weight:800; color:#92400e; text-transform:uppercase; letter-spacing:0.05em;">
        Referencia solo de ejemplo · ${ej.producto_corto}
      </div>
      <div class="ejemplo-grid">
        <div class="ejemplo-stat">
          <div class="v">${ej.cajas} cj</div>
          <div class="k">× ${ej.peso_caja_kg} kg (${ej.cajas * ej.peso_caja_kg} kg)</div>
        </div>
        <div class="ejemplo-stat">
          <div class="v">${fmtArs(ej.precio_neto_caja)}</div>
          <div class="k">${fmtArs(ej.precio_neto_kg)}/kg neto s/IVA ni flete</div>
        </div>
        <div class="ejemplo-stat">
          <div class="v">${ej.sena_pct}% / ${ej.saldo_pct}%</div>
          <div class="k">Seña / Saldo (configurable)</div>
        </div>
      </div>
    </div>

    <div class="locks-stack">
      <div class="lock-step" id="lk-1">
        <div class="lock-num">1</div>
        <div>
          <div class="card-title" style="font-size:20px;">Reservas firmes con CUIT</div>
          <div class="card-sub" style="font-size:15px;">Se suman comercios hasta completar las ${ej.cajas} cajas ejemplo. <strong>No movés una sola caja todavía.</strong></div>
        </div>
      </div>
      <div class="lock-step" id="lk-2">
        <div class="lock-num">2</div>
        <div>
          <div class="card-title" style="font-size:20px;">${ej.sena_pct}% de seña acreditada en TU cuenta</div>
          <div class="card-sub" style="font-size:15px;">Ejemplo: ${fmtArs(senaEstEjemplo)} netos base auditados por LAMDA <strong>antes de autorizar la salida.</strong></div>
          <span class="lock-tag">🟢 Luz Verde de despacho</span>
        </div>
      </div>
      <div class="lock-step" id="lk-3">
        <div class="lock-num">3</div>
        <div>
          <div class="card-title" style="font-size:20px;">Viaje y recepción en Depósito LAMDA</div>
          <div class="card-sub" style="font-size:15px;">Carga consolidada con control físico en <strong>${cfg.deposito_lamda_dir}</strong>.</div>
        </div>
      </div>
      <div class="lock-step" id="lk-4">
        <div class="lock-num">4</div>
        <div>
          <div class="card-title" style="font-size:20px;">${ej.saldo_pct}% saldo + tu factura antes de entregar</div>
          <div class="card-sub" style="font-size:15px;">Candado físico: <strong>ninguna caja se entrega</strong> sin el 100% acreditado y facturado.</div>
          <span class="lock-tag" style="background:#fef3c7; color:#92400e;">🔒 Entrega protegida</span>
        </div>
      </div>
    </div>
  </section>

  <!-- ESCENA 4: PANTALLA REAL #1 -->
  <section class="scene has-disclaimer" id="scene-pantalla_propuesta">
    <div class="h2" style="font-size:31px; margin-bottom:8px;">Tu portal real desde el celular</div>
    <div class="callout-row">
      <div class="side-chip" id="p4-c1">💰 1 solo neto en mano</div>
      <div class="side-chip" id="p4-c2">🚛 4 expresos reales</div>
    </div>
    <div class="phone-wrap">
      <div class="phone-notch"></div>
      <div class="phone-screen">
        <img id="img-p4-1" src="${assets.capPropuesta}" alt="Propuesta Helnut's">
        <img id="img-p4-2" src="${assets.capExpresos}" alt="Expresos Gualeguaychú">
      </div>
    </div>
  </section>

  <!-- ESCENA 5: PANTALLA REAL #2 -->
  <section class="scene has-disclaimer" id="scene-pantalla_pallet_cobros">
    <div class="h2" style="font-size:31px; margin-bottom:8px;">Pallet en vivo y ARCA en 1 clic</div>
    <div class="callout-row">
      <div class="side-chip" id="p5-c1">📦 Pallet ${ej.cajas} cajas + CUIT</div>
      <div class="side-chip" id="p5-c2">🧾 Extracto + ARCA 1 clic</div>
    </div>
    <div class="phone-wrap">
      <div class="phone-notch"></div>
      <div class="phone-screen">
        <img id="img-p5-1" src="${assets.capPallet}" alt="Pallet en vivo">
        <img id="img-p5-2" src="${assets.capArca || assets.capPlanilla}" alt="Extracto y Facturación ARCA">
      </div>
    </div>
  </section>

  <!-- ESCENA 6: CIERRE -->
  <section class="scene" id="scene-cierre">
    <div class="close-logo">
      <img src="${assets.logoLamda}" alt="LAMDA">
      <span class="brand-sep">×</span>
      <span style="font-size:21px; font-weight:900; color:#78350f;">${cfg.marca}</span>
    </div>
    <div class="eyebrow">Todo bajo tu control</div>
    <div class="h1" style="font-size:40px;">Listo para recorrer juntos<br>en la reunión</div>
    <div class="close-box">
      <div class="close-item">🔒 Hoy está en <strong>Modo Prueba Privado</strong></div>
      <div class="close-item">👀 Solo lo vemos vos y LAMDA</div>
      <div class="close-item">🎛️ Ajustamos juntos cajas, seña y precio neto</div>
      <div class="close-item">🚀 Sale a comercios recién cuando confirmes</div>
    </div>
    <div class="close-cta">¡Nos vemos pronto, ${cfg.destinatario_nombre}!</div>
  </section>

  <div class="subtitle-zone">
    <div class="subtitle-pill" id="subtitle-pill"></div>
  </div>
</div>

<script>
  const DATA = ${safeJson};
  const TIMELINE = DATA.timeline;
  const TOTAL_DUR = TIMELINE[TIMELINE.length - 1].end;

  function clamp01(v) { return Math.max(0, Math.min(1, v)); }
  function easeOut(t) { const x = clamp01(t); return 1 - Math.pow(1 - x, 3); }

  function setFadeSlide(el, prog, dy = 18) {
    if (!el) return;
    const p = easeOut(prog);
    el.style.opacity = String(p);
    el.style.transform = 'translateY(' + ((1 - p) * dy).toFixed(1) + 'px)';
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
    const dur = sc.end - sc.start;
    const prog = clamp01(localT / dur);

    const stage = document.getElementById('stage');
    stage.classList.toggle('dark', sc.id === 'cierre');
    document.getElementById('chapter-pill').textContent = sc.etiqueta || 'POOL MAYORISTA';

    const disc = document.getElementById('disclaimer-pill');
    disc.style.opacity = sc.mostrar_badge_ejemplo ? '1' : '0';

    // Activar solo la escena vigente
    for (const s of TIMELINE) {
      const el = document.getElementById('scene-' + s.id);
      if (el) el.classList.toggle('active', s.id === sc.id);
    }

    // Animaciones por escena
    if (sc.id === 'apertura') {
      setFadeSlide(document.getElementById('ap-s1'), (localT - 0.15) / 0.6);
      setFadeSlide(document.getElementById('ap-s2'), (localT - 0.45) / 0.6);
      const l1 = document.getElementById('ap-l1');
      const l2 = document.getElementById('ap-l2');
      if (l1) l1.style.transform = 'scaleX(' + easeOut((localT - 2.6) / 0.7).toFixed(3) + ')';
      if (l2) l2.style.transform = 'scaleX(' + easeOut((localT - 3.6) / 0.7).toFixed(3) + ')';
      setFadeSlide(document.getElementById('ap-ok'), (localT - 4.4) / 0.8, 22);
    }

    if (sc.id === 'roles') {
      setFadeSlide(document.getElementById('role-1'), (localT - 0.2) / 0.7);
      setFadeSlide(document.getElementById('role-2'), (localT - dur * 0.28) / 0.7);
      setFadeSlide(document.getElementById('role-3'), (localT - dur * 0.56) / 0.7);
    }

    if (sc.id === 'garantia_cobro') {
      const lk1 = document.getElementById('lk-1');
      const lk2 = document.getElementById('lk-2');
      const lk3 = document.getElementById('lk-3');
      const lk4 = document.getElementById('lk-4');
      // Sincronizado con la mención de cada paso en la locución (~35%, 52%, 70%, 84%)
      lk1.classList.toggle('lit', prog >= 0.30);
      lk2.classList.toggle('lit', prog >= 0.50);
      lk3.classList.toggle('lit', prog >= 0.68);
      lk4.classList.toggle('lit-amber', prog >= 0.82);
    }

    if (sc.id === 'pantalla_propuesta') {
      const img1 = document.getElementById('img-p4-1');
      const img2 = document.getElementById('img-p4-2');
      const c1 = document.getElementById('p4-c1');
      const c2 = document.getElementById('p4-c2');
      const sw = clamp01((prog - 0.48) / 0.08);
      img1.style.opacity = String(1 - sw);
      img2.style.opacity = String(sw);
      img1.style.transform = 'scale(' + (1.0 + prog * 0.03).toFixed(3) + ')';
      img2.style.transform = 'scale(' + (1.02 - (1 - sw) * 0.02 + Math.max(0, prog - 0.5) * 0.03).toFixed(3) + ')';
      c1.style.background = sw < 0.5 ? '#ecfdf5' : '#fff';
      c1.style.borderColor = sw < 0.5 ? '#059669' : '#e2e8f0';
      c2.style.background = sw >= 0.5 ? '#ecfdf5' : '#fff';
      c2.style.borderColor = sw >= 0.5 ? '#059669' : '#e2e8f0';
    }

    if (sc.id === 'pantalla_pallet_cobros') {
      const img1 = document.getElementById('img-p5-1');
      const img2 = document.getElementById('img-p5-2');
      const c1 = document.getElementById('p5-c1');
      const c2 = document.getElementById('p5-c2');
      const sw = clamp01((prog - 0.48) / 0.08);
      img1.style.opacity = String(1 - sw);
      img2.style.opacity = String(sw);
      img1.style.transform = 'scale(' + (1.0 + prog * 0.025).toFixed(3) + ')';
      img2.style.transform = 'scale(' + (1.0 + Math.max(0, prog - 0.5) * 0.025).toFixed(3) + ')';
      c1.style.background = sw < 0.5 ? '#ecfdf5' : '#fff';
      c1.style.borderColor = sw < 0.5 ? '#059669' : '#e2e8f0';
      c2.style.background = sw >= 0.5 ? '#f5f3ff' : '#fff';
      c2.style.borderColor = sw >= 0.5 ? '#7c3aed' : '#e2e8f0';
    }

    // Subtítulo activo sincronizado
    const subEl = document.getElementById('subtitle-pill');
    const subs = sc.subs || [];
    let subText = subs[0]?.texto || '';
    for (const s of subs) {
      if (localT >= s.start) subText = s.texto;
    }
    subEl.textContent = subText;
  };

  window.renderAt(0);
</script>
</body>
</html>`;
}

// ============================================================================
// 5. RENDERIZADO DETERMINISTA DE FRAMES → FFMPEG PIPE → MP4 H.264 + AAC
// ============================================================================
async function renderizarMp4({ htmlPath, audioMasterPath, outMp4Path, posterPath, totalDurSec }) {
    fs.mkdirSync(path.dirname(outMp4Path), { recursive: true });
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

        // Poster (segundo 4.8 de la apertura)
        await page.evaluate(() => window.renderAt(4.8));
        const posterBuf = await captureJpg();
        await sharp(posterBuf).webp({ quality: 86 }).toFile(posterPath);

        // Render inteligente ultra-rápido:
        // Captura el DOM solo cuando el estado visual cambia (con step de 2 frames = 12fps en transiciones),
        // manteniendo el output final en 24 fps estándar WhatsApp con audio 48kHz exacto.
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
                const lks = ['lk-1','lk-2','lk-3','lk-4'].map(id => {
                    const e = document.getElementById(id);
                    return e ? (e.className) : '';
                }).join('|');
                const p4 = (document.getElementById('img-p4-2')?.style.opacity || '0');
                const p5 = (document.getElementById('img-p5-2')?.style.opacity || '0');
                const ap = ['ap-s1','ap-s2','ap-ok','ap-l1','ap-l2'].map(id => {
                    const e = document.getElementById(id);
                    return e ? ((e.style.opacity || '') + ':' + (e.style.transform || '')) : '';
                }).join(',');
                const rl = ['role-1','role-2','role-3'].map(id => {
                    const e = document.getElementById(id);
                    return e ? (e.style.opacity || '') : '';
                }).join(',');
                const sbar = Math.floor(sec * 2); // barra de progreso suave 2 veces/seg
                return [scId, sbar, sub, lks, Number(p4).toFixed(2), Number(p5).toFixed(2), ap, rl].join('::');
            }, t);

            // En escenas con captura de celular, muestrear 12fps durante crossfade/ken-burns suave
            const isMoving = stateKey !== lastKey;
            if (!lastJpg || (isMoving && (i % 2 === 0 || !stateKey.includes('pantalla_')))) {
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

function escapeHtml(str) {
    return String(str ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

function construirHtmlCapsula(serieCfg, capCfg, timeline, capDataUrls, logoLamdaDataUrl) {
    const safeTimeline = JSON.stringify({ timeline }).replace(/</g, '\\u003c');
    const escenaSections = capCfg.escenas.map((esc) => {
        const tipo = esc.tipo || 'pantalla_movil';
        if (tipo === 'portada_capsula') {
            return `
  <section class="scene" id="scene-${escapeHtml(esc.id)}">
    <div style="width:110px;height:110px;border-radius:30px;background:#ecfdf5;border:2px solid #6ee7b7;display:flex;align-items:center;justify-content:center;font-size:56px;margin-bottom:28px;box-shadow:0 16px 36px rgba(4,120,87,0.12);">${escapeHtml(esc.icono || '🎯')}</div>
    <div class="eyebrow">${escapeHtml(esc.eyebrow || capCfg.numero)}</div>
    <div class="h1" style="font-size:42px;">${escapeHtml(esc.titulo)}</div>
    <div class="lead">${escapeHtml(esc.subtitulo || '')}</div>
    <div class="card" style="background:#f0fdf4;border-color:#a7f3d0;text-align:center;margin-top:8px;">
      <div style="font-size:15px;font-weight:800;color:#065f46;text-transform:uppercase;letter-spacing:0.06em;">${escapeHtml(capCfg.numero)} · Serie Pool Productores</div>
      <div style="font-size:21px;font-weight:800;color:#0f172a;margin-top:4px;">${escapeHtml(serieCfg.marca)} × LAMDA</div>
    </div>
  </section>`;
        }
        if (tipo === 'pasos_clave') {
            const items = (esc.pasos || []).map(p => `
      <div class="lock-step lit" style="align-items:flex-start;">
        <div class="lock-num" style="background:#059669;color:#fff;">${escapeHtml(p.num)}</div>
        <div>
          <div class="card-title" style="font-size:20px;">${escapeHtml(p.titulo)}</div>
          <div class="card-sub" style="font-size:16px;margin-top:4px;line-height:1.35;">${escapeHtml(p.desc)}</div>
        </div>
      </div>`).join('');
            return `
  <section class="scene" id="scene-${escapeHtml(esc.id)}">
    <div class="eyebrow">${escapeHtml(esc.etiqueta)}</div>
    <div class="h2" style="font-size:33px;margin-bottom:20px;">${escapeHtml(esc.titulo)}</div>
    <div class="locks-stack">${items}</div>
  </section>`;
        }
        if (tipo === 'cierre_capsula') {
            const items = (esc.items || []).map(it => `<div class="close-item">${escapeHtml(it)}</div>`).join('');
            return `
  <section class="scene dark-scene" id="scene-${escapeHtml(esc.id)}">
    <div class="close-logo">
      <img src="${logoLamdaDataUrl}" alt="LAMDA">
      <span class="brand-sep">×</span>
      <span style="font-size:21px;font-weight:900;color:#78350f;">${escapeHtml(serieCfg.marca)}</span>
    </div>
    <div class="eyebrow">${escapeHtml(capCfg.numero)}</div>
    <div class="h1" style="font-size:38px;">${escapeHtml(esc.titulo)}</div>
    <div class="close-box">${items}</div>
    <div class="close-cta">${escapeHtml(esc.cta || '¡Seguimos!')}</div>
  </section>`;
        }
        const chipsHtml = (esc.chips || []).map(c => `<div class="side-chip" style="background:#ecfdf5;border-color:#059669;">${escapeHtml(c)}</div>`).join('');
        const imgUrl = capDataUrls[esc.captura] || '';
        return `
  <section class="scene ${esc.mostrar_badge_ejemplo ? 'has-disclaimer' : ''}" id="scene-${escapeHtml(esc.id)}">
    <div class="h2" style="font-size:31px;margin-bottom:8px;">${escapeHtml(esc.titulo)}</div>
    <div class="callout-row">${chipsHtml}</div>
    <div class="phone-wrap">
      <div class="phone-notch"></div>
      <div class="phone-screen">
        <img src="${imgUrl}" alt="${escapeHtml(esc.titulo)}" style="opacity:1;transform:scale(1);">
      </div>
    </div>
  </section>`;
    }).join('\n');

    return `<!DOCTYPE html>
<html lang="es">
<head>
<meta charset="UTF-8">
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body { width: 720px; height: 1280px; overflow: hidden; font-family: 'Segoe UI', -apple-system, BlinkMacSystemFont, 'Inter', Roboto, Arial, sans-serif; background: #fafaf7; color: #0f172a; }
  .stage { position: relative; width: 720px; height: 1280px; overflow: hidden; background: radial-gradient(circle at 14% 10%, rgba(4,120,87,0.10), transparent 42%), radial-gradient(circle at 88% 82%, rgba(180,83,9,0.08), transparent 45%), #fafaf7; }
  .stage.dark { background: radial-gradient(circle at 20% 18%, rgba(16,185,129,0.22), transparent 46%), radial-gradient(circle at 85% 84%, rgba(217,119,6,0.16), transparent 48%), #0f172a; color: #f8fafc; }
  .stories-bar { position: absolute; top: 24px; left: 28px; right: 28px; display: flex; gap: 8px; z-index: 40; }
  .story-seg { flex: 1; height: 5px; border-radius: 99px; background: rgba(15,23,42,0.12); overflow: hidden; }
  .stage.dark .story-seg { background: rgba(255,255,255,0.22); }
  .story-fill { height: 100%; width: 0%; background: #047857; border-radius: 99px; }
  .stage.dark .story-fill { background: #34d399; }
  .header { position: absolute; top: 46px; left: 32px; right: 32px; display: flex; align-items: center; justify-content: space-between; z-index: 30; }
  .brand-pill { background: #fff; border: 1px solid #e2e8f0; border-radius: 14px; padding: 7px 14px; display: inline-flex; align-items: center; gap: 8px; box-shadow: 0 4px 14px rgba(15,23,42,0.06); }
  .brand-pill img { height: 28px; display: block; }
  .brand-sep { color: #cbd5e1; font-weight: 700; font-size: 16px; }
  .brand-prod { font-size: 15px; font-weight: 800; color: #78350f; }
  .chapter-pill { background: #ecfdf5; color: #065f46; border: 1px solid #a7f3d0; border-radius: 999px; padding: 6px 14px; font-size: 13px; font-weight: 800; letter-spacing: 0.05em; text-transform: uppercase; }
  .stage.dark .chapter-pill { background: rgba(16,185,129,0.2); color: #a7f3d0; border-color: rgba(52,211,153,0.4); }
  .disclaimer-pill { position: absolute; top: 108px; left: 50%; transform: translateX(-50%); background: #fef3c7; border: 1px solid #fcd34d; color: #92400e; border-radius: 999px; padding: 6px 16px; font-size: 14px; font-weight: 800; white-space: nowrap; z-index: 30; opacity: 0; }
  .scene { position: absolute; top: 112px; left: 32px; right: 32px; bottom: 168px; display: flex; flex-direction: column; align-items: center; justify-content: center; opacity: 0; pointer-events: none; }
  .scene.has-disclaimer { top: 148px; }
  .scene.active { opacity: 1; }
  .eyebrow { font-size: 14px; font-weight: 800; letter-spacing: 0.08em; text-transform: uppercase; color: #047857; margin-bottom: 10px; }
  .stage.dark .eyebrow { color: #6ee7b7; }
  .h1 { font-size: 42px; font-weight: 900; line-height: 1.09; letter-spacing: -0.025em; text-align: center; color: #0f172a; margin-bottom: 14px; }
  .h2 { font-size: 33px; font-weight: 900; line-height: 1.12; letter-spacing: -0.02em; text-align: center; color: #0f172a; margin-bottom: 14px; }
  .stage.dark .h1, .stage.dark .h2 { color: #f8fafc; }
  .lead { font-size: 21px; line-height: 1.38; text-align: center; color: #475569; max-width: 600px; margin-bottom: 20px; font-weight: 500; }
  .card { background: #fff; border: 1.5px solid #e2e8f0; border-radius: 22px; padding: 20px 24px; width: 100%; box-shadow: 0 12px 32px rgba(15,23,42,0.06); }
  .locks-stack { display: flex; flex-direction: column; gap: 16px; width: 100%; }
  .lock-step { display: flex; align-items: flex-start; gap: 14px; background: #fff; border: 2px solid #059669; border-radius: 18px; padding: 18px 20px; box-shadow: 0 10px 26px rgba(5,150,105,0.12); }
  .lock-num { width: 42px; height: 42px; border-radius: 12px; flex-shrink: 0; font-weight: 900; font-size: 20px; display: flex; align-items: center; justify-content: center; }
  .card-title { font-size: 21px; font-weight: 800; color: #0f172a; }
  .card-sub { font-size: 16px; color: #475569; }
  .phone-wrap { position: relative; width: 372px; height: 790px; border-radius: 40px; padding: 11px; background: linear-gradient(145deg, #1e293b, #0f172a); box-shadow: 0 22px 46px rgba(15,23,42,0.24); flex-shrink: 0; }
  .phone-notch { position: absolute; top: 18px; left: 50%; transform: translateX(-50%); width: 96px; height: 18px; border-radius: 99px; background: #0f172a; z-index: 5; }
  .phone-screen { position: relative; width: 100%; height: 100%; border-radius: 32px; overflow: hidden; background: #fff; }
  .phone-screen img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; object-position: top center; }
  .callout-row { display: flex; gap: 8px; justify-content: center; flex-wrap: wrap; margin-bottom: 12px; }
  .side-chip { border: 1.5px solid #e2e8f0; border-radius: 14px; padding: 7px 13px; font-size: 14px; font-weight: 800; color: #0f172a; box-shadow: 0 6px 16px rgba(15,23,42,0.08); }
  .close-logo { background: #fff; border-radius: 22px; padding: 14px 28px; display: inline-flex; align-items: center; gap: 12px; margin-bottom: 24px; box-shadow: 0 16px 40px rgba(0,0,0,0.25); }
  .close-logo img { height: 40px; }
  .close-box { width: 100%; background: rgba(255,255,255,0.08); border: 1.5px solid rgba(110,231,183,0.35); border-radius: 24px; padding: 22px 24px; text-align: left; }
  .close-item { display: flex; align-items: center; gap: 12px; font-size: 20px; color: #f1f5f9; font-weight: 600; padding: 10px 0; border-bottom: 1px solid rgba(255,255,255,0.10); }
  .close-item:last-child { border-bottom: none; }
  .close-cta { margin-top: 24px; background: #10b981; color: #022c22; font-size: 22px; font-weight: 900; padding: 15px 30px; border-radius: 999px; text-align: center; }
  .subtitle-zone { position: absolute; bottom: 34px; left: 28px; right: 28px; display: flex; justify-content: center; align-items: flex-end; min-height: 118px; z-index: 50; }
  .subtitle-pill { background: rgba(15,23,42,0.92); color: #f8fafc; padding: 15px 22px; border-radius: 20px; font-size: 24px; font-weight: 700; line-height: 1.32; text-align: center; max-width: 656px; border: 1px solid rgba(255,255,255,0.12); }
  .stage.dark .subtitle-pill { background: rgba(2,6,23,0.92); border-color: rgba(52,211,153,0.32); }
</style>
</head>
<body>
<div class="stage" id="stage">
  <div class="stories-bar">${timeline.map((_, i) => `<div class="story-seg"><div class="story-fill" id="sfill-${i}"></div></div>`).join('')}</div>
  <div class="header">
    <div class="brand-pill"><img src="${logoLamdaDataUrl}" alt="LAMDA"><span class="brand-sep">×</span><span class="brand-prod">${escapeHtml(serieCfg.marca)}</span></div>
    <div class="chapter-pill" id="chapter-pill">${escapeHtml(capCfg.numero)}</div>
  </div>
  <div class="disclaimer-pill" id="disclaimer-pill">⚠️ ${escapeHtml(serieCfg.nota_disclaimer || '')}</div>
  ${escenaSections}
  <div class="subtitle-zone"><div class="subtitle-pill" id="subtitle-pill"></div></div>
</div>
<script>
  const TIMELINE = ${safeTimeline}.timeline;
  const TOTAL_DUR = TIMELINE[TIMELINE.length - 1].end;
  function clamp01(v) { return Math.max(0, Math.min(1, v)); }
  window.renderAt = function(tSec) {
    const t = Math.max(0, Math.min(TOTAL_DUR, tSec));
    let activeIdx = 0;
    for (let i = 0; i < TIMELINE.length; i++) {
      if (t >= TIMELINE[i].start) activeIdx = i;
      const fill = document.getElementById('sfill-' + i);
      if (fill) fill.style.width = (clamp01((t - TIMELINE[i].start) / (TIMELINE[i].end - TIMELINE[i].start)) * 100).toFixed(2) + '%';
    }
    const sc = TIMELINE[activeIdx];
    const localT = t - sc.start;
    document.getElementById('stage').classList.toggle('dark', Boolean(sc.is_dark));
    document.getElementById('chapter-pill').textContent = sc.etiqueta || 'POOL MAYORISTA';
    document.getElementById('disclaimer-pill').style.opacity = sc.mostrar_badge_ejemplo ? '1' : '0';
    for (const s of TIMELINE) {
      const el = document.getElementById('scene-' + s.id);
      if (el) el.classList.toggle('active', s.id === sc.id);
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

async function main() {
    validarEntornoLaboratorio();
    const args = parseArgs(process.argv);
    if (!args.config && !args.serie) {
        console.error('Uso: node scripts/generarVideoBienvenidaProductorPool.js --config <cfg.json> [--serie <serie.json>]');
        process.exit(1);
    }

    const ALL_CAP_FILES = [
        'cap_propuesta_precio.png', 'cap_etapa1_expresos.png', 'cap_pallet_vivo.png', 'cap_planilla_cobros.png',
        'cap_vidriera_planta.png', 'cap_cuenta_cbu_arca.png', 'cap_historial_transportes.png', 'cap_vista_comprador.png',
        'cap_arca_emitidas.png', 'cap_etapa4_transito.png', 'cap_etapa5_liquidado.png'
    ];

    const resizeCapDataUrl = async (dir, capName) => {
        const p = path.join(dir, capName);
        if (!fs.existsSync(p)) return '';
        const buf = await sharp(p).resize({ width: 700, withoutEnlargement: true }).jpeg({ quality: 92 }).toBuffer();
        return `data:image/jpeg;base64,${buf.toString('base64')}`;
    };

    // Modo Serie de Cápsulas (C1..C5) reutilizando capturas reales
    if (args.serie) {
        const seriePath = path.resolve(ROOT_DIR, args.serie);
        const serieCfg = JSON.parse(fs.readFileSync(seriePath, 'utf8'));
        const sharedCapDir = args.capturesDir
            ? path.resolve(ROOT_DIR, args.capturesDir)
            : path.join(ROOT_DIR, 'tmp', 'video-pool', serieCfg.slug_base || 'helnuts-bruno', 'captures');
        if (!ALL_CAP_FILES.every(f => fs.existsSync(path.join(sharedCapDir, f)))) {
            throw new Error(`Faltan capturas en ${sharedCapDir}. Corré primero el generador con --config para tomar las capturas Ola 6.`);
        }
        const logoLamdaDataUrl = fileToDataUrl(LOGO_LAMDA_PATH, 'image/png');
        const capDataUrls = {};
        for (const f of ALL_CAP_FILES) capDataUrls[f] = await resizeCapDataUrl(sharedCapDir, f);

        const onlySet = args.only ? new Set(args.only.split(',').map(s => s.trim().toUpperCase()).filter(Boolean)) : null;
        for (const capCfg of serieCfg.capsulas) {
            if (onlySet && !onlySet.has(String(capCfg.id).toUpperCase())) {
                console.log(`⏭️ Saltando ${capCfg.id} (no incluido en --only)`);
                continue;
            }
            console.log(`\n🎬 === GENERANDO ${capCfg.id}: ${capCfg.titulo_serie} ===`);
            const cWorkDir = path.join(ROOT_DIR, 'tmp', 'video-pool', capCfg.slug);
            const cAudioDir = path.join(cWorkDir, 'audio');
            fs.mkdirSync(cAudioDir, { recursive: true });

            const timeline = [];
            let cursor = 0;
            for (const escena of capCfg.escenas) {
                const cleanWav = path.join(cAudioDir, `${escena.id}.wav`);
                let wavPath = cleanWav;
                let audioDur = 0;
                if (args.reuseAudio && fs.existsSync(cleanWav)) {
                    audioDur = leerDuracionWavSeg(cleanWav);
                    console.log(`♻️ TTS reutilizado [${escena.id}]: ${audioDur.toFixed(2)}s`);
                } else {
                    const tts = await sintetizarEscenaTts({ slug: capCfg.slug, voz: serieCfg.voz }, escena, cAudioDir);
                    wavPath = tts.wavPath;
                    audioDur = tts.durationSec;
                }
                const leadSec = 0.25;
                const tailSec = escena.tipo === 'cierre_capsula' ? 1.0 : 0.45;
                const dur = audioDur + leadSec + tailSec;
                timeline.push({
                    id: escena.id,
                    etiqueta: escena.etiqueta,
                    mostrar_badge_ejemplo: Boolean(escena.mostrar_badge_ejemplo),
                    is_dark: escena.tipo === 'cierre_capsula',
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
            const audioMasterPath = construirPistaAudioMaestra(timeline, cWorkDir);
            const htmlPath = path.join(cWorkDir, 'escenario.html');
            fs.writeFileSync(htmlPath, construirHtmlCapsula(serieCfg, capCfg, timeline, capDataUrls, logoLamdaDataUrl), 'utf8');
            const outMp4Path = path.resolve(ROOT_DIR, capCfg.output_rel);
            const posterPath = path.resolve(ROOT_DIR, capCfg.poster_rel || capCfg.output_rel.replace(/\.mp4$/i, '_poster.webp'));
            await renderizarMp4({ htmlPath, audioMasterPath, outMp4Path, posterPath, totalDurSec });
            const sizeMb = (fs.statSync(outMp4Path).size / (1024 * 1024)).toFixed(2);
            console.log(`🎉 [${capCfg.id}] LISTA: ${outMp4Path} (${sizeMb} MB · ${totalDurSec.toFixed(1)}s)`);
        }
        return;
    }

    const cfgPath = path.resolve(ROOT_DIR, args.config);
    const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
    const workDir = path.join(ROOT_DIR, 'tmp', 'video-pool', cfg.slug);
    const capturesDir = args.capturesDir ? path.resolve(ROOT_DIR, args.capturesDir) : path.join(workDir, 'captures');
    const audioDir = path.join(workDir, 'audio');
    fs.mkdirSync(capturesDir, { recursive: true });
    fs.mkdirSync(audioDir, { recursive: true });

    // 1. Capturas reales del portal en :3005 (incluye las 7 nuevas pantallas Ola 6)
    const yaHayCapturas = args.reuseCaptures && ALL_CAP_FILES.every(f => fs.existsSync(path.join(capturesDir, f)));
    if (!yaHayCapturas) {
        await capturarPantallasRealesPortal(cfg, capturesDir, { noReset: args.noReset });
    } else {
        console.log('♻️ Reutilizando capturas reales existentes.');
    }

    // 2. Locución Gemini TTS por escena
    const timeline = [];
    let cursor = 0;
    for (const escena of cfg.escenas) {
        const cleanWav = path.join(audioDir, `${escena.id}.wav`);
        let wavPath = cleanWav;
        let audioDur = 0;
        if (args.reuseAudio && fs.existsSync(cleanWav)) {
            audioDur = leerDuracionWavSeg(cleanWav);
            console.log(`♻️ TTS reutilizado [${escena.id}]: ${audioDur.toFixed(2)}s`);
        } else {
            const tts = await sintetizarEscenaTts(cfg, escena, audioDir);
            wavPath = tts.wavPath;
            audioDur = tts.durationSec;
        }
        const leadSec = 0.25;
        const tailSec = escena.id === 'cierre' ? 1.1 : 0.55;
        const dur = audioDur + leadSec + tailSec;
        timeline.push({
            id: escena.id,
            etiqueta: escena.etiqueta,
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

    // 3. Mezcla de pista maestra (voz + cortina instrumental suave)
    const audioMasterPath = construirPistaAudioMaestra(timeline, workDir);

    // 4. Escenario HTML y render MP4 (pre-redimensionar capturas al tamaño exacto del marco para máxima velocidad)
    const assets = {
        logoLamda: fileToDataUrl(LOGO_LAMDA_PATH, 'image/png'),
        capPropuesta: await resizeCapDataUrl(capturesDir, 'cap_propuesta_precio.png'),
        capExpresos: await resizeCapDataUrl(capturesDir, 'cap_etapa1_expresos.png'),
        capPallet: await resizeCapDataUrl(capturesDir, 'cap_pallet_vivo.png'),
        capPlanilla: await resizeCapDataUrl(capturesDir, 'cap_planilla_cobros.png'),
        capArca: await resizeCapDataUrl(capturesDir, 'cap_arca_emitidas.png')
    };
    const htmlPath = path.join(workDir, 'escenario.html');
    fs.writeFileSync(htmlPath, construirHtmlEscenario(cfg, timeline, assets), 'utf8');

    const outMp4Path = path.resolve(ROOT_DIR, cfg.output_rel);
    const posterPath = path.resolve(ROOT_DIR, cfg.poster_rel || cfg.output_rel.replace(/\.mp4$/i, '_poster.webp'));

    await renderizarMp4({ htmlPath, audioMasterPath, outMp4Path, posterPath, totalDurSec });

    const sizeMb = (fs.statSync(outMp4Path).size / (1024 * 1024)).toFixed(2);
    console.log(`\n🎉 VIDEO LISTO: ${outMp4Path} (${sizeMb} MB · ${totalDurSec.toFixed(1)}s · ${VIDEO_W}×${VIDEO_H} @ ${FPS}fps)`);
    console.log(`🖼️  POSTER:      ${posterPath}`);
}

main()
    .catch((err) => {
        console.error('❌ Error generando video:', err.message);
        process.exit(1);
    })
    .finally(async () => {
        await pool.end().catch(() => {});
    });
