#!/usr/bin/env node
/**
 * Verificación automatizada de alineación comercial, SEO/301, modal contextual
 * y QA geométrico (1366x768 y 390x844) para lamdaser.com en Laboratorio.
 */
'use strict';

require('dotenv').config();
const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const puppeteer = require('puppeteer');

const ROOT = path.resolve(__dirname, '..');
const DIST = path.join(ROOT, 'pagina-publica-web', 'dist');
const BASE = 'http://127.0.0.1:3005';

async function waitForServer(timeoutMs = 15000) {
    const t0 = Date.now();
    while (Date.now() - t0 < timeoutMs) {
        try {
            const r = await fetch(`${BASE}/health`);
            if (r.ok) return;
        } catch (_) {}
        await new Promise(r => setTimeout(r, 350));
    }
    throw new Error('Servidor :3005 no respondió /health');
}

(async () => {
    await waitForServer();

    // 1. Hashes SHA-256 actualizados en las 4 páginas generadas
    const css = fs.readFileSync(path.join(DIST, 'web-assets', 'lamda-web.css'), 'utf8');
    const js = fs.readFileSync(path.join(DIST, 'web-assets', 'lamda-web-core.js'), 'utf8');
    const cssHash = crypto.createHash('sha256').update(css, 'utf8').digest('hex').slice(0, 10);
    const jsHash = crypto.createHash('sha256').update(js, 'utf8').digest('hex').slice(0, 10);

    for (const rel of ['index.html', 'comprar/index.html', 'emprender/index.html', 'productores/index.html']) {
        const html = fs.readFileSync(path.join(DIST, rel), 'utf8');
        assert.ok(html.includes(`/web-assets/lamda-web.css?v=${cssHash}`), `CSS hash desactualizado en ${rel}`);
        assert.ok(html.includes(`/web-assets/lamda-web-core.js?v=${jsHash}`), `JS hash desactualizado en ${rel}`);
    }
    console.log(`✅ W1 PASS — Hashes SHA-256 actualizados en las 4 páginas (css=${cssHash}, js=${jsHash})`);

    // 2. /productores limpio: cero "sobres cerrados", cero pool-hero.webp, cero "Ver Portal B2B", con diagrama 2D
    const prodHtml = fs.readFileSync(path.join(DIST, 'productores', 'index.html'), 'utf8');
    assert.ok(!/sobres?\s+cerrados?/i.test(prodHtml), 'W2: /productores todavía menciona sobres cerrados');
    assert.ok(!prodHtml.includes('pool-hero.webp'), 'W2: /productores todavía carga pool-hero.webp');
    assert.ok(!prodHtml.includes('Ver Portal B2B'), 'W2: /productores todavía tiene el botón Ver Portal B2B');
    assert.ok(!/Multi-formato/i.test(prodHtml), 'W2: /productores todavía menciona multi-formato');
    assert.ok(prodHtml.includes('pool-2d-panel'), 'W2: falta diagrama 2D nativo .pool-2d-panel');
    assert.ok(prodHtml.includes('lote piloto') && prodHtml.includes('pre-auditadas') && prodHtml.includes('compulsa'), 'W2: faltan pilares reales');
    console.log('✅ W2 PASS — /productores alineado al modelo real + diagrama 2D nativo');

    // 3. / (index.html) convivencia + FAQ #4 + ES/中文
    const homeHtml = fs.readFileSync(path.join(DIST, 'index.html'), 'utf8');
    assert.ok(homeHtml.includes('convivencia-pool-card'), 'W3: falta bloque de convivencia');
    assert.ok(homeHtml.includes('abrirModalInvitacionPoolMayorista'), 'W3: falta CTA de invitación al Pool');
    assert.ok(homeHtml.includes('data-i18n="faq4_q"'), 'W3: falta FAQ #4');
    assert.ok(homeHtml.includes('联合拼单 (Pool) · 源头工厂直发批次'), 'W3: falta traducción 中文 de convivencia');
    assert.ok(homeHtml.includes('faq4_q: "联合拼单（Pool）源头直发批次如何运作及申请参与？"'), 'W3: falta traducción 中文 de FAQ #4');
    console.log('✅ W3 PASS — / incluye bloque de convivencia + FAQ #4 en ES y 中文');

    // 4. Redirección 301 /mayorista -> / en worker.js y en :3005 + llms.txt
    const r301 = await fetch(`${BASE}/mayorista?utm=test`, { redirect: 'manual' });
    assert.strictEqual(r301.status, 301, `W4: :3005/mayorista devolvió ${r301.status}`);
    assert.strictEqual(r301.headers.get('location'), '/institucional.html?utm=test');

    const workerSrc = fs.readFileSync(path.join(ROOT, 'pagina-publica-web', 'worker.js'), 'utf8');
    const fnBody = workerSrc.replace(/export\s+default\s+/, 'return ');
    const workerObj = new Function(fnBody)();
    const wRes = await workerObj.fetch(new Request('https://lamdaser.com/mayorista?utm=test'));
    assert.strictEqual(wRes.status, 301, `W4: worker /mayorista devolvió ${wRes.status}`);
    assert.strictEqual(wRes.headers.get('location'), 'https://lamdaser.com/?utm=test');

    const wResSlash = await workerObj.fetch(new Request('https://lamdaser.com/mayorista/'));
    assert.strictEqual(wResSlash.status, 301);
    assert.strictEqual(wResSlash.headers.get('location'), 'https://lamdaser.com/');

    const llms = fs.readFileSync(path.join(DIST, 'llms.txt'), 'utf8');
    assert.ok(llms.includes('/mayorista') && llms.includes('lotes piloto') && llms.includes('pre-auditadas'), 'W4: llms.txt desactualizado');
    console.log('✅ W4 PASS — Redirección 301 /mayorista (worker + :3005) y llms.txt actualizados');

    // 5. QA geométrico Puppeteer en 1366x768 y 390x844 (0 overflow + 0 errores JS + modales contextuales)
    const browser = await puppeteer.launch({
        headless: 'new',
        args: ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage']
    });
    try {
        const viewports = [
            { name: 'desktop_1366x768', width: 1366, height: 768 },
            { name: 'mobile_390x844', width: 390, height: 844 }
        ];
        for (const vp of viewports) {
            const page = await browser.newPage();
            const pageErrors = [];
            page.on('pageerror', (e) => pageErrors.push(e.message));
            await page.setViewport({ width: vp.width, height: vp.height });

            // /productores + modal productor
            await page.goto(`${BASE}/productores`, { waitUntil: 'networkidle2' });
            const prodCheck = await page.evaluate(() => ({
                scrollW: document.documentElement.scrollWidth,
                innerW: window.innerWidth,
                has2d: Boolean(document.querySelector('.pool-2d-panel')),
                boxes: document.querySelectorAll('.pool-2d-box').length
            }));
            assert.strictEqual(prodCheck.has2d, true);
            assert.strictEqual(prodCheck.boxes, 15);
            assert.ok(prodCheck.scrollW <= prodCheck.innerW + 1, `Overflow en /productores ${vp.name}: ${prodCheck.scrollW} > ${prodCheck.innerW}`);

            await page.click('.hero-band .btn-plum');
            await page.waitForSelector('#modalContactoWeb.open', { visible: true });
            const prodModal = await page.evaluate(() => ({
                lblNombre: document.getElementById('lblContactoNombre')?.textContent || '',
                phEmail: document.getElementById('contactoEmail')?.placeholder || '',
                lblMsg: document.getElementById('lblContactoMensaje')?.textContent || ''
            }));
            assert.ok(prodModal.lblNombre.includes('establecimiento'), `Modal productor no contextualizó nombre: ${prodModal.lblNombre}`);
            assert.ok(prodModal.phEmail.includes('tuplanta'), `Modal productor no contextualizó email: ${prodModal.phEmail}`);
            await page.click('#modalContactoWeb .modal-close');

            // /institucional.html ES + ZH + modal invitación Pool
            await page.goto(`${BASE}/institucional.html`, { waitUntil: 'networkidle2' });
            const homeEs = await page.evaluate(() => ({
                scrollW: document.documentElement.scrollWidth,
                innerW: window.innerWidth
            }));
            assert.ok(homeEs.scrollW <= homeEs.innerW + 1, `Overflow en /institucional.html ES ${vp.name}: ${homeEs.scrollW} > ${homeEs.innerW}`);

            await page.click('.convivencia-pool-card button');
            await page.waitForSelector('#modalContactoWeb.open', { visible: true });
            const invModal = await page.evaluate(() => ({
                ref: document.getElementById('contactoArtRefBox')?.textContent || '',
                msg: document.getElementById('contactoMensaje')?.value || '',
                lblNombre: document.getElementById('lblContactoNombre')?.textContent || ''
            }));
            assert.ok(invModal.ref.includes('Pool Mayorista'), `Modal invitación Pool sin badge ref: ${invModal.ref}`);
            assert.ok(invModal.msg.includes('Pool Mayorista'), `Modal invitación Pool sin mensaje precargado: ${invModal.msg}`);
            assert.ok(invModal.lblNombre.includes('comercio'), `Modal invitación Pool sin label comercio: ${invModal.lblNombre}`);
            await page.click('#modalContactoWeb .modal-close');

            await page.evaluate(() => window.setLanguage('zh'));
            const homeZh = await page.evaluate(() => ({
                scrollW: document.documentElement.scrollWidth,
                innerW: window.innerWidth,
                poolCta: document.querySelector('[data-i18n="pool_inv_cta"]')?.textContent || ''
            }));
            assert.ok(homeZh.scrollW <= homeZh.innerW + 1, `Overflow en /institucional.html ZH ${vp.name}: ${homeZh.scrollW} > ${homeZh.innerW}`);
            assert.ok(homeZh.poolCta.includes('邀请'), `Falta traducción ZH en botón CTA: ${homeZh.poolCta}`);

            assert.strictEqual(pageErrors.length, 0, `Errores JS en ${vp.name}: ${pageErrors.join(' | ')}`);
            console.log(`✅ W5 PASS (${vp.name}) — 0 overflow, 0 JS errors, modales contextuales ES/ZH OK`);
            await page.close();
        }
    } finally {
        await browser.close();
    }

    console.log('\n🎉 SUITE WEB PÚBLICA POOL MAYORISTA: W1..W5 PASS (5/5)');
})().catch((err) => {
    console.error('❌ FALLO VERIFICACIÓN WEB PÚBLICA:', err);
    process.exit(1);
});
