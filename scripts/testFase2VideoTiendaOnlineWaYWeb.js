'use strict';

/**
 * Verificación E2E de Fase 2 — Video Master Explicativo de Tienda Online (WhatsApp + /emprender)
 *
 * Comprueba:
 *  1. Integridad técnica del master MP4 (`h264`, `yuv420p`, `720x1280`, `aac`, `< 3 MB`) y póster WebP (`< 80 KB`).
 *  2. Lógica determinista de `detectarContextoHiloNodosWa` (primer contacto, pedido de lista,
 *     consulta de cómo funciona, anti-repetición estricta tras `lamda_video` y aislamiento `MAYORISTA`).
 *  3. Higiene comercial 1:1 en `/emprender/index.html`, `nodosCaptacionCrmService.js` y `whatsappAgenteHibridoLlmService.js`.
 *  4. Streaming HTTP `206 Partial Content` (Range) de `/api/crm/whatsapp/video-tienda-online-mp4`.
 *  5. Capturas visuales desktop (1440×900) y móvil (390×844) de `/emprender` en Puppeteer (opcional con `--qa-visual=<dir>`).
 */

const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const http = require('http');
const { execFileSync } = require('child_process');
const express = require('express');
const ffprobeBin = require('ffprobe-static').path;

const ROOT = path.resolve(__dirname, '..');
const MP4_PATH = path.join(ROOT, 'pagina-publica-web', 'assets', 'emprender-explicativo.mp4');
const POSTER_PATH = path.join(ROOT, 'pagina-publica-web', 'assets', 'emprender-video-poster.webp');
const EMPRENDER_HTML_PATH = path.join(ROOT, 'pagina-publica-web', 'dist', 'emprender', 'index.html');
const DIST_DIR = path.join(ROOT, 'pagina-publica-web', 'dist');

const nodosCaptacionCrm = require(path.join(ROOT, 'src', 'services', 'nodosCaptacionCrmService.js'));

function parseQaVisualDir() {
    const arg = process.argv.find(a => a.startsWith('--qa-visual='));
    return arg ? arg.slice('--qa-visual='.length).trim() : '';
}

async function runHttpRangeTest() {
    const app = express();
    app.get('/api/crm/whatsapp/video-tienda-online-mp4', (req, res) => {
        res.setHeader('Content-Type', 'video/mp4');
        res.setHeader('Content-Disposition', 'inline; filename="Tienda_Online_LAMDA_44s.mp4"');
        return res.sendFile(MP4_PATH);
    });
    const srv = await new Promise(resolve => {
        const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    try {
        const port = srv.address().port;
        const resp = await fetch(`http://127.0.0.1:${port}/api/crm/whatsapp/video-tienda-online-mp4`, {
            headers: { Range: 'bytes=0-1023' }
        });
        assert.strictEqual(resp.status, 206, `Se esperaba HTTP 206 Range, llegó ${resp.status}`);
        assert.strictEqual(resp.headers.get('content-type'), 'video/mp4');
        const buf = Buffer.from(await resp.arrayBuffer());
        assert.strictEqual(buf.length, 1024, `Se esperaban 1024 bytes, llegaron ${buf.length}`);
        console.log('  ✅ HTTP Range streaming (206 Partial Content · video/mp4 · 1024 bytes) OK');
    } finally {
        srv.close();
    }
}

async function runQaVisual(outDir) {
    const puppeteer = require('puppeteer');
    fs.mkdirSync(outDir, { recursive: true });
    const app = express();
    app.use('/web-assets', express.static(path.join(DIST_DIR, 'web-assets')));
    app.get('/emprender', (req, res) => res.sendFile(EMPRENDER_HTML_PATH));
    app.get('/logo_LAMDA.png', (req, res) => {
        const p = path.join(DIST_DIR, 'logo_LAMDA.png');
        if (fs.existsSync(p)) return res.sendFile(p);
        res.status(404).end();
    });
    const srv = await new Promise(resolve => {
        const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const baseUrl = `http://127.0.0.1:${srv.address().port}`;
    const browser = await puppeteer.launch({
        headless: 'new',
        args: ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage']
    });
    const viewports = [
        { key: 'desktop_1366x768', width: 1366, height: 768, deviceScaleFactor: 1 },
        { key: 'mobile_390x844', width: 390, height: 844, deviceScaleFactor: 2 }
    ];
    try {
        for (const vp of viewports) {
            const page = await browser.newPage();
            const mp4Requests = [];
            page.on('request', req => {
                if (req.url().includes('emprender-explicativo.mp4')) mp4Requests.push(req.url());
            });
            await page.setViewport({ width: vp.width, height: vp.height, deviceScaleFactor: vp.deviceScaleFactor });
            await page.goto(`${baseUrl}/emprender`, { waitUntil: 'networkidle2' });

            const initCheck = await page.evaluate(() => {
                const modal = document.getElementById('modalVideoEmprender');
                return {
                    hasOverflow: document.documentElement.scrollWidth > window.innerWidth + 1,
                    modalDisplay: modal ? getComputedStyle(modal).display : 'missing'
                };
            });
            assert.strictEqual(initCheck.hasOverflow, false, `Overflow horizontal detectado en /emprender (${vp.key})`);
            assert.strictEqual(initCheck.modalDisplay, 'none', `El modal de video debería iniciar oculto (${vp.key})`);
            assert.strictEqual(mp4Requests.length, 0, `preload="none" incumplido: se pidió el MP4 antes del clic (${vp.key})`);

            await page.screenshot({ path: path.join(outDir, `emprender_clean_${vp.key}.png`) });

            if (vp.key === 'desktop_1366x768') {
                const heroBtns = await page.evaluate(() => {
                    const p = document.querySelector('.hero-band .btn-sage').getBoundingClientRect();
                    const v = document.getElementById('btnHeroVerVideoEmprender').getBoundingClientRect();
                    const a = document.querySelector('.hero-band a.btn-outline').getBoundingClientRect();
                    return {
                        primary: { top: p.top, height: p.height },
                        video: { top: v.top, height: v.height },
                        anchor: { top: a.top, height: a.height }
                    };
                });
                assert.ok(Math.abs(heroBtns.primary.top - heroBtns.video.top) <= 2, `Botones del Hero desalineados verticalmente: primary=${heroBtns.primary.top}, video=${heroBtns.video.top}`);
                assert.ok(Math.abs(heroBtns.primary.top - heroBtns.anchor.top) <= 2, `Botón de ancla del Hero saltó de fila: primary=${heroBtns.primary.top}, anchor=${heroBtns.anchor.top}`);
                assert.ok(Math.abs(heroBtns.primary.height - heroBtns.video.height) <= 2, `Alturas desparejas en Hero: primary=${heroBtns.primary.height}, video=${heroBtns.video.height}`);
                console.log(`  ✅ Fila CTA Hero desktop alineada: primary=${heroBtns.primary.height.toFixed(1)}px, video=${heroBtns.video.height.toFixed(1)}px, anchor=${heroBtns.anchor.height.toFixed(1)}px`);
            }

            // Captura del disparador discreto sobre el simulador
            await page.evaluate(() => document.getElementById('simulador-ganancias').scrollIntoView({ behavior: 'instant', block: 'start' }));
            await new Promise(r => setTimeout(r, 150));
            await page.screenshot({ path: path.join(outDir, `emprender_sim_trigger_${vp.key}.png`) });
            await page.evaluate(() => window.scrollTo(0, 0));
            await new Promise(r => setTimeout(r, 100));

            // Abrir desde Hero y validar geometría exacta contenida en el viewport
            await page.click('#btnHeroVerVideoEmprender');
            await page.waitForSelector('#modalVideoEmprender.open', { visible: true, timeout: 3000 });
            await new Promise(r => setTimeout(r, 350));

            const geom = await page.evaluate(() => {
                const shell = document.querySelector('.video-lightbox-shell').getBoundingClientRect();
                const video = document.getElementById('emprenderVideoExplicativo').getBoundingClientRect();
                const closeBtn = document.getElementById('btnCerrarModalVideoEmprender').getBoundingClientRect();
                const foot = document.querySelector('.video-lightbox-foot').getBoundingClientRect();
                return {
                    innerWidth: window.innerWidth,
                    innerHeight: window.innerHeight,
                    shell: { top: shell.top, bottom: shell.bottom, left: shell.left, right: shell.right, width: shell.width, height: shell.height },
                    video: { width: video.width, height: video.height, ratio: video.height > 0 ? video.width / video.height : 0 },
                    closeBtn: { top: closeBtn.top, bottom: closeBtn.bottom, right: closeBtn.right },
                    foot: { top: foot.top, bottom: foot.bottom }
                };
            });

            assert.ok(geom.shell.top >= -0.5, `Shell recortado arriba (${geom.shell.top}) en ${vp.key}`);
            assert.ok(geom.shell.bottom <= geom.innerHeight + 0.5, `Shell desborda abajo (${geom.shell.bottom} > ${geom.innerHeight}) en ${vp.key}`);
            assert.ok(geom.shell.left >= -0.5, `Shell recortado a la izquierda (${geom.shell.left}) en ${vp.key}`);
            assert.ok(geom.shell.right <= geom.innerWidth + 0.5, `Shell recortado a la derecha (${geom.shell.right} > ${geom.innerWidth}) en ${vp.key}`);
            assert.ok(Math.abs(geom.video.ratio - (9 / 16)) < 0.03, `Proporción de video alterada (${geom.video.ratio.toFixed(3)}) en ${vp.key}`);
            assert.ok(geom.foot.bottom <= geom.innerHeight + 0.5, `Pie del modal fuera de pantalla en ${vp.key}`);
            await page.screenshot({ path: path.join(outDir, `emprender_modal_${vp.key}.png`) });

            // Probar cierre 1: Escape
            await page.keyboard.press('Escape');
            await new Promise(r => setTimeout(r, 150));
            const closeEsc = await page.evaluate(() => ({
                isOpen: document.getElementById('modalVideoEmprender').classList.contains('open'),
                paused: document.getElementById('emprenderVideoExplicativo').paused
            }));
            assert.strictEqual(closeEsc.isOpen, false, `Escape no cerró el modal (${vp.key})`);
            assert.strictEqual(closeEsc.paused, true, `Escape no pausó el video (${vp.key})`);

            // Reabrir desde link discreto del simulador y probar cierre 2: clic en backdrop exterior
            await page.evaluate(() => document.getElementById('btnSimVerVideoEmprender').scrollIntoView({ behavior: 'instant', block: 'center' }));
            await page.click('#btnSimVerVideoEmprender');
            await page.waitForSelector('#modalVideoEmprender.open', { visible: true, timeout: 3000 });
            await page.mouse.click(4, 4);
            await new Promise(r => setTimeout(r, 150));
            const closeBackdrop = await page.evaluate(() => ({
                isOpen: document.getElementById('modalVideoEmprender').classList.contains('open'),
                paused: document.getElementById('emprenderVideoExplicativo').paused
            }));
            assert.strictEqual(closeBackdrop.isOpen, false, `Clic exterior no cerró el modal (${vp.key})`);
            assert.strictEqual(closeBackdrop.paused, true, `Clic exterior no pausó el video (${vp.key})`);

            // Reabrir desde Hero y probar cierre 3: botón ✕
            await page.evaluate(() => window.scrollTo(0, 0));
            await page.click('#btnHeroVerVideoEmprender');
            await page.waitForSelector('#modalVideoEmprender.open', { visible: true, timeout: 3000 });
            await page.click('#btnCerrarModalVideoEmprender');
            await new Promise(r => setTimeout(r, 150));
            const closeBtnRes = await page.evaluate(() => ({
                isOpen: document.getElementById('modalVideoEmprender').classList.contains('open'),
                paused: document.getElementById('emprenderVideoExplicativo').paused
            }));
            assert.strictEqual(closeBtnRes.isOpen, false, `Botón ✕ no cerró el modal (${vp.key})`);
            assert.strictEqual(closeBtnRes.paused, true, `Botón ✕ no pausó el video (${vp.key})`);

            console.log(`  ✅ QA geométrico ${vp.key}: shell ${Math.round(geom.shell.width)}×${Math.round(geom.shell.height)}px (top=${Math.round(geom.shell.top)}, bottom=${Math.round(geom.shell.bottom)}/${geom.innerHeight}), video ${Math.round(geom.video.width)}×${Math.round(geom.video.height)}px, 0 requests MP4 iniciales, 3 cierres OK`);
            await page.close();
        }
        console.log(`  ✅ Capturas QA guardadas en ${outDir}`);
    } finally {
        await browser.close();
        srv.close();
    }
}

async function main() {
    console.log('🧪 [TEST FASE 2] Verificando Video Master + Consola/Asistente IA + /emprender...');

    // 1. Assets multimedia
    assert.ok(fs.existsSync(MP4_PATH), 'Falta pagina-publica-web/assets/emprender-explicativo.mp4');
    assert.ok(fs.existsSync(POSTER_PATH), 'Falta pagina-publica-web/assets/emprender-video-poster.webp');

    const probe = JSON.parse(execFileSync(ffprobeBin, [
        '-v', 'quiet', '-print_format', 'json', '-show_format', '-show_streams', MP4_PATH
    ], { encoding: 'utf8' }));
    const sizeMb = Number(probe.format.size) / (1024 * 1024);
    const vStream = probe.streams.find(s => s.codec_type === 'video');
    const aStream = probe.streams.find(s => s.codec_type === 'audio');
    assert.ok(vStream, 'El MP4 no tiene pista de video');
    assert.ok(aStream, 'El MP4 no tiene pista de audio');
    assert.strictEqual(vStream.codec_name, 'h264');
    assert.strictEqual(vStream.pix_fmt, 'yuv420p');
    assert.strictEqual(vStream.width, 720);
    assert.strictEqual(vStream.height, 1280);
    assert.strictEqual(aStream.codec_name, 'aac');
    assert.ok(sizeMb < 3.0, `El MP4 pesa ${sizeMb.toFixed(2)} MB (máx esperado < 3.0 MB)`);
    const posterKb = fs.statSync(POSTER_PATH).size / 1024;
    assert.ok(posterKb < 80, `El póster WebP pesa ${posterKb.toFixed(1)} KB (máx esperado < 80 KB)`);
    console.log(`  ✅ Assets OK: MP4 ${sizeMb.toFixed(2)} MB (${Number(probe.format.duration).toFixed(2)}s H.264/AAC 720x1280) · Póster ${posterKb.toFixed(1)} KB`);

    // 2. Lógica determinista de sugerencia + memoria anti-repetición
    const c1 = nodosCaptacionCrm.detectarContextoHiloNodosWa({
        categoriaContacto: 'PROSPECTO_NODO',
        mensajesRecientes: [{ id: 1, from_me: false, cuerpo: 'Hola, vi lo de abrir mi propia tienda online de alimentos saludables' }]
    });
    assert.strictEqual(c1.esFrenteNodos, true);
    assert.strictEqual(c1.esPrimerContactoTiendaOnline, true);
    assert.strictEqual(c1.sugerirVideoExplicativoNodos, true, 'Debe sugerir video en primer contacto');

    const c2 = nodosCaptacionCrm.detectarContextoHiloNodosWa({
        categoriaContacto: 'PROSPECTO_NODO',
        mensajesRecientes: [
            { id: 1, from_me: false, cuerpo: 'Hola, quiero mi propia tienda' },
            { id: 2, from_me: true, cuerpo: 'Buen día! Te cuento cómo trabajamos.' },
            { id: 3, from_me: true, cuerpo: 'Revisalo y me contás.' },
            { id: 4, from_me: false, cuerpo: 'Dale pero pasame la lista de precios' }
        ]
    });
    assert.strictEqual(c2.pideListaPreciosEnNodos, true);
    assert.strictEqual(c2.sugerirVideoExplicativoNodos, true, 'Debe sugerir video cuando piden lista de precios');

    const c3 = nodosCaptacionCrm.detectarContextoHiloNodosWa({
        categoriaContacto: 'PROSPECTO_NODO',
        mensajesRecientes: [
            { id: 1, from_me: false, cuerpo: 'Hola, me interesa la tienda propia' },
            { id: 2, from_me: true, cuerpo: 'Hola! Te paso info.' },
            { id: 3, from_me: true, cuerpo: 'Avisame qué dudas tenés.' },
            { id: 4, from_me: false, cuerpo: 'Cómo funciona el sistema? Estoy un poco perdida' }
        ]
    });
    assert.strictEqual(c3.pideExplicacionFuncionamiento, true);
    assert.strictEqual(c3.sugerirVideoExplicativoNodos, true, 'Debe sugerir video cuando consultan cómo funciona');

    const c4 = nodosCaptacionCrm.detectarContextoHiloNodosWa({
        categoriaContacto: 'PROSPECTO_NODO',
        mensajesRecientes: [
            { id: 1, from_me: false, cuerpo: 'Hola, quiero mi tienda online' },
            { id: 2, from_me: true, cuerpo: '🎬 [Tienda_Online_LAMDA_44s.mp4] Mirá este video', origen_envio: 'lamda_video', tipo_mensaje: 'video', media_filename: 'Tienda_Online_LAMDA_44s.mp4' },
            { id: 3, from_me: false, cuerpo: 'Igual pasame la lista de precios' }
        ]
    });
    assert.strictEqual(c4.videoExplicativoYaEnviado, true);
    assert.strictEqual(c4.sugerirVideoExplicativoNodos, false, 'No debe volver a sugerir el video si ya fue enviado en el hilo');

    const c4db = nodosCaptacionCrm.detectarContextoHiloNodosWa({
        categoriaContacto: 'PROSPECTO_NODO',
        videoExplicativoYaEnviadoDb: true,
        mensajesRecientes: [{ id: 1, from_me: false, cuerpo: 'Hola, quiero mi tienda online, cómo funciona?' }]
    });
    assert.strictEqual(c4db.sugerirVideoExplicativoNodos, false, 'No debe sugerir si BD reporta video previo');

    const c5 = nodosCaptacionCrm.detectarContextoHiloNodosWa({
        frenteActivo: 'MAYORISTA',
        categoriaContacto: 'PROSPECTO',
        mensajesRecientes: [{ id: 1, from_me: false, cuerpo: 'Pasame la lista de precios mayorista' }]
    });
    assert.strictEqual(c5.esFrenteNodos, false);
    assert.strictEqual(c5.sugerirVideoExplicativoNodos, false, 'No debe sugerir en carril MAYORISTA');
    console.log('  ✅ Detección determinista + memoria anti-repetición OK (6 escenarios)');

    // 3. Higiene comercial 1:1, austeridad y hash SHA-256 anti-caché en /emprender y servicios IA
    assert.ok(fs.existsSync(EMPRENDER_HTML_PATH), 'Falta pagina-publica-web/dist/emprender/index.html');
    const htmlEmprender = fs.readFileSync(EMPRENDER_HTML_PATH, 'utf8');
    const htmlIndex = fs.readFileSync(path.join(DIST_DIR, 'index.html'), 'utf8');
    const cssHashReal = crypto.createHash('sha256').update(fs.readFileSync(path.join(DIST_DIR, 'web-assets', 'lamda-web.css'), 'utf8'), 'utf8').digest('hex').slice(0, 10);
    const jsHashReal = crypto.createHash('sha256').update(fs.readFileSync(path.join(DIST_DIR, 'web-assets', 'lamda-web-core.js'), 'utf8'), 'utf8').digest('hex').slice(0, 10);

    for (const [nombre, html] of [['/emprender', htmlEmprender], ['/', htmlIndex]]) {
        assert.ok(!html.includes('20261220e'), `${nombre} aún conserva versión manual fija 20261220e`);
        assert.ok(html.includes(`/web-assets/lamda-web.css?v=${cssHashReal}`), `${nombre} no tiene el hash SHA-256 real de lamda-web.css (${cssHashReal})`);
        assert.ok(html.includes(`/web-assets/lamda-web-core.js?v=${jsHashReal}`), `${nombre} no tiene el hash SHA-256 real de lamda-web-core.js (${jsHashReal})`);
    }
    const headersTxt = fs.readFileSync(path.join(DIST_DIR, '_headers'), 'utf8');
    assert.ok(!headersTxt.includes('max-age=604800\n  Content-Type: video/mp4'), '_headers aún duplica Cache-Control en emprender-explicativo.mp4');

    assert.ok(!htmlEmprender.includes('id="video-explicativo"'), '/emprender aún incluye la sección fija #video-explicativo');
    assert.ok(!htmlEmprender.includes('emprender-video-stage'), '/emprender aún incluye la grilla emprender-video-stage');
    assert.ok(htmlEmprender.includes('id="modalVideoEmprender"'), '/emprender no incluye #modalVideoEmprender');
    assert.ok(htmlEmprender.includes('preload="none"'), 'El video del lightbox debe usar preload="none"');
    assert.ok(htmlEmprender.includes('id="btnHeroVerVideoEmprender"'), '/emprender no incluye #btnHeroVerVideoEmprender');
    assert.ok(htmlEmprender.includes('id="btnSimVerVideoEmprender"'), '/emprender no incluye #btnSimVerVideoEmprender');
    assert.ok(htmlEmprender.includes('class="btn btn-video"'), '/emprender no usa .btn-video en el Hero');
    assert.ok(htmlEmprender.includes('<svg class="video-play-svg"'), '/emprender no incluye ícono SVG de Play en el Hero');
    assert.ok(htmlEmprender.includes('Ver video explicativo'), '/emprender no incluye copy explícito "Ver video explicativo"');
    assert.ok(htmlEmprender.includes('video-dur-badge'), '/emprender no incluye pastilla de duración 0:45');
    assert.ok(htmlEmprender.includes('class="inline-video-pill"'), '/emprender no usa .inline-video-pill sobre el simulador');
    assert.ok(!htmlEmprender.includes('▶ Ver cómo funciona'), '/emprender aún conserva carácter plano "▶ Ver cómo funciona"');
    assert.ok(!htmlEmprender.includes('▶ Mirar explicación'), '/emprender aún conserva carácter plano "▶ Mirar explicación"');
    assert.ok(htmlEmprender.includes('/web-assets/emprender-explicativo.mp4'), '/emprender no referencia emprender-explicativo.mp4');
    assert.ok(htmlEmprender.includes('/web-assets/emprender-video-poster.webp'), '/emprender no referencia emprender-video-poster.webp');
    assert.ok(htmlEmprender.includes('VideoObject'), '/emprender no incluye JSON-LD VideoObject');
    assert.ok(htmlEmprender.includes('Pedidos ya fraccionados y separados por cliente'), '/emprender no incluye el copy alineado');
    assert.ok(!/rotulad[oa]\s+con\s+(?:tu|su)\s+marca/i.test(htmlEmprender), '/emprender aún menciona "rotulado con tu marca"');
    assert.ok(!/hoja\s+de\s+ruta/i.test(htmlEmprender), '/emprender aún menciona "hoja de ruta"');
    console.log(`  ✅ Austeridad y cache-busting SHA-256 OK (css=${cssHashReal}, js=${jsHashReal})`);

    const txtSvcNodos = fs.readFileSync(path.join(ROOT, 'src', 'services', 'nodosCaptacionCrmService.js'), 'utf8');
    const txtSvcLlm = fs.readFileSync(path.join(ROOT, 'src', 'services', 'whatsappAgenteHibridoLlmService.js'), 'utf8');
    assert.ok(!/rotulad[oa]\s+con\s+(?:tu|su)\s+marca/i.test(txtSvcNodos), 'nodosCaptacionCrmService aún menciona rotulado con marca');
    assert.ok(!/hoja\s+de\s+ruta\s+de\s+entregas/i.test(txtSvcNodos), 'nodosCaptacionCrmService aún menciona hoja de ruta');
    assert.ok(!/fraccionado\s+con\s+su\s+marca/i.test(txtSvcLlm), 'whatsappAgenteHibridoLlmService aún menciona fraccionado con su marca');
    console.log('  ✅ Higiene comercial 1:1 en /emprender y servicios IA OK');

    // 4. Chequeo de sintaxis de todos los JS modificados
    const filesToCheck = [
        'src/facturacion/services/whatsappService.js',
        'src/facturacion/controllers/whatsappController.js',
        'src/services/nodosCaptacionCrmService.js',
        'src/services/whatsappAgenteHibridoLlmService.js',
        'src/app-etiquetas/routes/crmWhatsappHub.js',
        'src/app-etiquetas/js/crm-whatsapp-mesa-agentes.js',
        'src/app-etiquetas/js/crm-whatsapp-hub.js',
        'src/logistica/app.js',
        'scripts/sitio-web/layoutBase.js',
        'scripts/sitio-web/pageEmprender.js',
        'scripts/sitio-web/assetsWeb.js',
        'scripts/generarSitioInstitucionalIA.js'
    ];
    for (const rel of filesToCheck) {
        execFileSync(process.execPath, ['--check', path.join(ROOT, rel)]);
    }
    console.log(`  ✅ node --check aprobado en ${filesToCheck.length} archivos`);

    // 5. Prueba HTTP Range (206) y verificar ruta real en crmWhatsappHub.js
    const hubCode = fs.readFileSync(path.join(ROOT, 'src', 'app-etiquetas', 'routes', 'crmWhatsappHub.js'), 'utf8');
    assert.ok(hubCode.includes('/crm/whatsapp/video-tienda-online-mp4'), 'Falta GET /crm/whatsapp/video-tienda-online-mp4');
    assert.ok(hubCode.includes('/crm/whatsapp/enviar-video-tienda-online'), 'Falta POST /crm/whatsapp/enviar-video-tienda-online');
    const waSvcCode = fs.readFileSync(path.join(ROOT, 'src', 'facturacion', 'services', 'whatsappService.js'), 'utf8');
    assert.ok(waSvcCode.includes('sendMediaAsDocument: false'), 'Falta sendMediaAsDocument: false en enviarVideoArchivo');
    const waCtrlCode = fs.readFileSync(path.join(ROOT, 'src', 'facturacion', 'controllers', 'whatsappController.js'), 'utf8');
    assert.ok(waCtrlCode.includes("'pagina-publica-web', 'assets'"), 'Falta pagina-publica-web/assets en allowedRoots');
    await runHttpRangeTest();

    // 6. QA visual opcional
    const qaDir = parseQaVisualDir();
    if (qaDir) {
        await runQaVisual(qaDir);
    }

    console.log('🎉 [TEST FASE 2] TODAS LAS ASERCIONES APROBADAS.');
}

main().catch(err => {
    console.error('❌ [TEST FASE 2] FALLO:', err);
    process.exit(1);
});
