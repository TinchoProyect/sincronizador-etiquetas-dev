'use strict';

/**
 * Verificación automatizada en Modo Laboratorio (`etiquetas_pruebas`) de la
 * Pastilla Viva Discreta de Cierre + Modal Informativo Semanal en `nodo-tienda-vecino.html`.
 * Verifica:
 *  - Tramos >24h ("Cierra Xd XXh"), 1h-24h ("Cierra XXh XXm"), <60m ("Cierra en XX min") y cruce de corte (`<= 0`).
 *  - Responsive móvil (`360x800`, `412x915`) y desktop (`1280x800`) sin colisión ni scroll horizontal.
 *  - Multinodo dinámico (Paraíso con excepción feriado 8/12 + envío sin cargo, MANSO y MORO retiro local + E-commerce oculto).
 */

const assert = require('assert');
const path = require('path');
const { spawn } = require('child_process');
const http = require('http');
require('dotenv').config({ path: path.resolve(__dirname, '../.env') });

const dbName = String(process.env.DB_NAME || '').trim().toLowerCase();
const flagLab = String(process.env.LAMDA_MODO_LABORATORIO || '').trim().toLowerCase();
if (dbName !== 'etiquetas_pruebas' || flagLab !== 'true') {
    throw new Error(`BLOQUEADO: Solo ejecutable en etiquetas_pruebas + LAMDA_MODO_LABORATORIO=true (actual: ${process.env.DB_NAME} / ${process.env.LAMDA_MODO_LABORATORIO}).`);
}

const puppeteer = require('puppeteer');

const TEST_PORT = 3194;
const BASE_URL = `http://127.0.0.1:${TEST_PORT}`;

function esperarServidor(url, timeoutMs = 25000) {
    const start = Date.now();
    return new Promise((resolve, reject) => {
        const check = () => {
            const req = http.get(url, (res) => {
                res.resume();
                if (res.statusCode && res.statusCode < 500) {
                    resolve();
                } else if (Date.now() - start > timeoutMs) {
                    reject(new Error(`Timeout esperando ${url} (HTTP ${res.statusCode})`));
                } else {
                    setTimeout(check, 400);
                }
            });
            req.on('error', () => {
                if (Date.now() - start > timeoutMs) {
                    reject(new Error(`Timeout conectando a ${url}`));
                } else {
                    setTimeout(check, 400);
                }
            });
        };
        check();
    });
}

async function verificarViewportEnSlug(page, slug, viewport, query = '') {
    await page.setViewport(viewport);
    const consoleErrors = [];
    const onPageErr = (e) => consoleErrors.push(e.message);
    page.on('pageerror', onPageErr);

    await page.goto(`${BASE_URL}/tienda/${slug}${query}`, { waitUntil: 'networkidle2', timeout: 30000 });
    await page.waitForSelector('#btn-cierre-vivo-header.visible', { timeout: 15000 });
    await new Promise(r => setTimeout(r, 350));

    const layout = await page.evaluate(() => {
        const doc = document.documentElement;
        const leftBtn = document.getElementById('btn-open-drawer');
        const brandBox = document.getElementById('hero-brand-box');
        const logoBox = document.getElementById('brand-logo-box');
        const pill = document.getElementById('btn-cierre-vivo-header');
        const pillText = document.getElementById('cierre-vivo-texto')?.textContent?.trim() || '';

        const rectLeft = leftBtn.getBoundingClientRect();
        const rectPill = pill.getBoundingClientRect();
        const brandImg = logoBox?.querySelector('img');
        const rectBrandVisible = brandImg && brandImg.getBoundingClientRect().width > 0
            ? brandImg.getBoundingClientRect()
            : brandBox.getBoundingClientRect();

        return {
            viewportW: window.innerWidth,
            scrollW: doc.scrollWidth,
            clientW: doc.clientWidth,
            pillVisible: getComputedStyle(pill).display !== 'none',
            pillText,
            rectLeft: { left: rectLeft.left, right: rectLeft.right, top: rectLeft.top, bottom: rectLeft.bottom, height: rectLeft.height },
            rectBrand: { left: rectBrandVisible.left, right: rectBrandVisible.right, top: rectBrandVisible.top, bottom: rectBrandVisible.bottom, width: rectBrandVisible.width },
            rectPill: { left: rectPill.left, right: rectPill.right, top: rectPill.top, bottom: rectPill.bottom, height: rectPill.height, width: rectPill.width },
            hasLiveClass: document.querySelector('.hero-inner')?.classList.contains('has-live-cierre')
        };
    });

    page.off('pageerror', onPageErr);

    assert.strictEqual(consoleErrors.length, 0, `Errores JS en ${slug} (${viewport.width}px): ${consoleErrors.join('; ')}`);
    assert.strictEqual(layout.pillVisible, true, `Pastilla debe ser visible en ${slug} (${viewport.width}px)`);
    assert(layout.hasLiveClass, `.hero-inner.has-live-cierre requerido en ${slug}`);
    assert(layout.rectPill.height >= 34, `Altura táctil mínima >=34px en ${slug} (${viewport.width}px), actual ${layout.rectPill.height}`);
    assert(layout.scrollW <= layout.clientW, `Sin overflow horizontal en ${slug} (${viewport.width}px): scrollW=${layout.scrollW} > clientW=${layout.clientW}`);
    assert(layout.rectLeft.right <= layout.rectBrand.left + 2, `Colisión drawer/marca en ${slug} (${viewport.width}px): drawer.right=${layout.rectLeft.right}, brand.left=${layout.rectBrand.left}`);
    assert(layout.rectBrand.right <= layout.rectPill.left + 2, `Colisión marca/pastilla en ${slug} (${viewport.width}px): brand.right=${layout.rectBrand.right}, pill.left=${layout.rectPill.left}`);
    assert(layout.rectPill.right <= layout.viewportW + 1, `Pastilla fuera de viewport en ${slug} (${viewport.width}px)`);

    // Probar apertura y cierre del modal sereno
    await page.click('#btn-cierre-vivo-header');
    await page.waitForSelector('#cierre-tanda-modal.open', { timeout: 5000 });
    const modalInfo = await page.evaluate(() => {
        const modal = document.getElementById('cierre-tanda-modal');
        const titulo = document.getElementById('cierre-tanda-modal-titulo')?.textContent?.trim() || '';
        const text = document.getElementById('cierre-tanda-modal-content')?.textContent || '';
        return {
            abierto: modal.classList.contains('open'),
            titulo,
            text
        };
    });
    assert.strictEqual(modalInfo.abierto, true, `Modal debe abrirse en ${slug}`);
    assert(modalInfo.text.includes('Cierre de pedidos de esta tanda'), 'Modal debe incluir dato 1');
    assert(modalInfo.text.includes('Cuándo recibís tu pedido'), 'Modal debe incluir dato 2');
    assert(modalInfo.text.includes('Trabajamos por tandas semanales para prepararte todo fresco.'), 'Modal debe incluir mensaje anti-presión');

    await page.click('[data-testid="btn-entendido-cierre-tanda"]');
    await page.waitForFunction(() => !document.getElementById('cierre-tanda-modal')?.classList.contains('open'), { timeout: 4000 });

    return { layout, modalInfo: { titulo: modalInfo.titulo, fullText: modalInfo.text.replace(/\s+/g, ' '), excerpt: modalInfo.text.replace(/\s+/g, ' ').slice(0, 320) } };
}

async function main() {
    const serverProc = spawn('node', ['src/produccion/app.js'], {
        cwd: path.resolve(__dirname, '..'),
        env: { ...process.env, PRODUCCION_PORT: String(TEST_PORT) },
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true
    });
    const srvLogs = [];
    serverProc.stdout.on('data', d => srvLogs.push(d.toString()));
    serverProc.stderr.on('data', d => srvLogs.push(d.toString()));

    let browser = null;
    try {
        await esperarServidor(`${BASE_URL}/api/produccion/nodos/portal/paraiso`);

        browser = await puppeteer.launch({
            headless: 'new',
            args: ['--no-sandbox', '--disable-setuid-sandbox']
        });
        const page = await browser.newPage();

        // 1. Pruebas responsive reales en Paraíso (360px, 412px y 1280px)
        const paraiso360 = await verificarViewportEnSlug(page, 'paraiso', { width: 360, height: 800, isMobile: true, hasTouch: true });
        assert(paraiso360.modalInfo.titulo.includes('Próximo reparto en el barrio'), `Título inesperado Paraíso: ${paraiso360.modalInfo.titulo}`);
        assert(paraiso360.modalInfo.fullText.includes('Feriado 8/12'), 'Modal Paraíso debe incluir nota suave de excepción por feriado 8/12');
        assert(paraiso360.modalInfo.fullText.includes('Envío sin cargo en el barrio'), `Modal Paraíso debe indicar envío sin cargo. Recibido: ${paraiso360.modalInfo.fullText}`);

        const paraiso412 = await verificarViewportEnSlug(page, 'paraiso', { width: 412, height: 915, isMobile: true, hasTouch: true });
        const paraiso1280 = await verificarViewportEnSlug(page, 'paraiso', { width: 1280, height: 800 });

        // 2. Pruebas de tramos horarios (>24h, 1-24h, <60m y cruce de corte = 0 -> siguiente ciclo)
        const tramos = await page.evaluate(() => {
            const fDias = window.formatearTiempoRestanteCierreTienda((5 * 86400 + 5 * 3600 + 18 * 60) * 1000);
            const fHoras = window.formatearTiempoRestanteCierreTienda((8 * 3600 + 24 * 60 + 40) * 1000);
            const fMins = window.formatearTiempoRestanteCierreTienda((42 * 60 + 15) * 1000);
            const fCero = window.formatearTiempoRestanteCierreTienda(0);

            const antesCorte = STATE.proximaEntrega.asignada.fecha_entrega_iso;
            const tsDespuesCorte = Number(STATE.proximaEntrega.asignada.timestamp_corte) + 60 * 1000;
            window.actualizarTickRelojCierreTienda(tsDespuesCorte);
            const despuesCorte = STATE.proximaEntrega.asignada.fecha_entrega_iso;
            const pillDespuesCorte = document.getElementById('cierre-vivo-texto')?.textContent?.trim() || '';

            return { fDias, fHoras, fMins, fCero, antesCorte, despuesCorte, pillDespuesCorte };
        });

        assert.strictEqual(tramos.fDias.pill, 'Cierra 5d 05h');
        assert.strictEqual(tramos.fHoras.pill, 'Cierra 08h 24m');
        assert.strictEqual(tramos.fMins.pill, 'Cierra en 42 min');
        assert.strictEqual(tramos.fCero.vencido, true);
        assert.strictEqual(tramos.antesCorte, '2026-12-10');
        assert.strictEqual(tramos.despuesCorte, '2026-12-17', 'Al pasar el corte debe transicionar automáticamente a 2026-12-17');
        assert(/^Cierra \d+d \d{2}h$/.test(tramos.pillDespuesCorte), `Pill tras transición debe mostrar días/horas del nuevo ciclo: ${tramos.pillDespuesCorte}`);

        // 3. Pruebas multinodo en 360px: MORO (LOCALES -> pastilla visible + copy dinámico) y MANSO (REDES 24/7 -> pastilla oculta)
        const moro360 = await verificarViewportEnSlug(page, 'moro', { width: 360, height: 800, isMobile: true, hasTouch: true });
        assert(!moro360.modalInfo.fullText.includes('Paraíso'), 'MORO no debe hardcodear Paraíso');
        assert(moro360.modalInfo.titulo.includes('MORO'), `Título dinámico esperado para MORO: ${moro360.modalInfo.titulo}`);

        await page.setViewport({ width: 360, height: 800, isMobile: true, hasTouch: true });
        await page.goto(`${BASE_URL}/tienda/manso`, { waitUntil: 'networkidle2', timeout: 30000 });
        await new Promise(r => setTimeout(r, 350));
        const mansoEstado = await page.evaluate(() => {
            const pill = document.getElementById('btn-cierre-vivo-header');
            return {
                oculto: getComputedStyle(pill).display === 'none',
                overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth
            };
        });
        assert.strictEqual(mansoEstado.oculto, true, 'En MANSO (REDES 24/7) la pastilla de corte semanal debe permanecer oculta');
        assert.strictEqual(mansoEstado.overflow, false, 'MANSO 360px sin overflow');

        console.log(JSON.stringify({
            ok: true,
            tramos,
            paraiso: {
                w360: { pill: paraiso360.layout.pillText, overflow: paraiso360.layout.scrollW > paraiso360.layout.clientW, titulo: paraiso360.modalInfo.titulo, excerpt: paraiso360.modalInfo.excerpt },
                w412: { pill: paraiso412.layout.pillText, overflow: paraiso412.layout.scrollW > paraiso412.layout.clientW },
                w1280: { pill: paraiso1280.layout.pillText, overflow: paraiso1280.layout.scrollW > paraiso1280.layout.clientW }
            },
            moro360: { pill: moro360.layout.pillText, titulo: moro360.modalInfo.titulo, overflow: moro360.layout.scrollW > moro360.layout.clientW, excerpt: moro360.modalInfo.excerpt },
            manso360_redes24_7: mansoEstado
        }, null, 2));
    } finally {
        if (browser) await browser.close().catch(() => {});
        try { serverProc.kill(); } catch (_) {}
    }
}

main()
    .then(() => process.exit(0))
    .catch((err) => {
        console.error('❌ [VERIF-RELOJ-TIENDA] Falló:', err);
        process.exit(1);
    });
