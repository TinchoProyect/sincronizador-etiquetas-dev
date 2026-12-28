#!/usr/bin/env node
'use strict';

/**
 * Captura en alta nitidez (2x) las 2 vistas del prototipo aislado de Carga Mixta
 * para Pueblo Viejo SRL (Leo Martilan) y valida las interacciones clave sin errores JS.
 *
 * Salidas (ignoradas en git por /reports/):
 *   - reports/LAMDA_Pool_Demo_CargaMixta_Panel_Leo.png
 *   - reports/LAMDA_Pool_Demo_CargaMixta_Tienda_B2B.png
 */

require('dotenv').config();
const fs = require('fs');
const path = require('path');
const puppeteer = require('puppeteer');

const ROOT_DIR = path.resolve(__dirname, '..');
const REPORTS_DIR = path.join(ROOT_DIR, 'reports');
const BASE_URL = 'http://127.0.0.1:3005/mobile/pool-carga-mixta-demo.html';

function validarEntornoLaboratorio() {
  const dbName = String(process.env.DB_NAME || '').trim().toLowerCase();
  const flagLab = String(process.env.LAMDA_MODO_LABORATORIO || process.env.MODO_LABORATORIO || '').trim().toLowerCase();
  if (dbName !== 'etiquetas_pruebas' && flagLab !== 'true' && flagLab !== '1') {
    throw new Error('BLOQUEADO: Este script solo puede ejecutarse en Modo Laboratorio (etiquetas_pruebas).');
  }
}

async function main() {
  validarEntornoLaboratorio();
  fs.mkdirSync(REPORTS_DIR, { recursive: true });

  const browser = await puppeteer.launch({
    headless: 'new',
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--font-render-hinting=none']
  });

  try {
    const errors = [];

    const setupPage = async () => {
      const page = await browser.newPage();
      await page.setViewport({ width: 1280, height: 820, deviceScaleFactor: 2 });
      page.on('console', (msg) => {
        if (msg.type() === 'error') errors.push(`[console.error] ${msg.text()}`);
      });
      page.on('pageerror', (err) => {
        errors.push(`[pageerror] ${err.message}`);
      });
      return page;
    };

    // 1. Captura Panel de Leo (48 / 65 espacios)
    const pLeo = await setupPage();
    await pLeo.goto(`${BASE_URL}?vista=productor&escenario=avanzado&capture=1`, { waitUntil: 'networkidle0' });
    await pLeo.waitForSelector('#van-grid .van-cell');
    const leoStats = await pLeo.evaluate(() => ({
      kpiEsp: document.getElementById('kpi-esp')?.textContent?.trim(),
      kpiCajas: document.getElementById('kpi-cajas')?.textContent?.trim(),
      cells: document.querySelectorAll('#van-grid .van-cell').length
    }));
    const outLeo = path.join(REPORTS_DIR, 'LAMDA_Pool_Demo_CargaMixta_Panel_Leo.png');
    await pLeo.screenshot({ path: outLeo, fullPage: true });
    await pLeo.close();
    console.log('PNG Leo:', outLeo, fs.statSync(outLeo).size, 'bytes', leoStats);

    // 2. Captura Tienda B2B (pedido mixto 6,5 esp. -> 54,5 / 65)
    const pTienda = await setupPage();
    await pTienda.goto(`${BASE_URL}?vista=tienda&escenario=pedido-mixto&capture=1`, { waitUntil: 'networkidle0' });
    await pTienda.waitForSelector('#store-sku-list .store-sku-card');
    const tiendaStats = await pTienda.evaluate(() => ({
      freeBig: document.getElementById('store-free-big')?.textContent?.trim(),
      meterLeft: document.getElementById('meter-store-left')?.textContent?.trim(),
      sena: document.getElementById('sum-sena')?.textContent?.trim(),
      sumEsp: document.getElementById('sum-esp')?.textContent?.trim()
    }));
    const outTienda = path.join(REPORTS_DIR, 'LAMDA_Pool_Demo_CargaMixta_Tienda_B2B.png');
    await pTienda.screenshot({ path: outTienda, fullPage: true });
    await pTienda.close();
    console.log('PNG Tienda:', outTienda, fs.statSync(outTienda).size, 'bytes', tiendaStats);

    // 3. Prueba funcional headless de interacciones clave
    const pTest = await setupPage();
    await pTest.goto(`${BASE_URL}?vista=productor&escenario=avanzado`, { waitUntil: 'networkidle0' });

    // a) Llenar camioneta al tope y verificar bloqueo + 3 salidas resaltadas
    await pTest.click('#btn-llenar');
    const fullCheck = await pTest.evaluate(() => ({
      kpiEsp: document.getElementById('kpi-esp')?.textContent?.trim(),
      simDisabled: document.getElementById('btn-sim-reserva')?.disabled,
      bannerVisible: !document.getElementById('full-banner')?.classList.contains('hidden'),
      exit1Highlight: document.getElementById('exit-card-1')?.classList.contains('is-highlighted'),
      exit2Highlight: document.getElementById('exit-card-2')?.classList.contains('is-highlighted'),
      exit3Highlight: document.getElementById('exit-card-3')?.classList.contains('is-highlighted')
    }));
    console.log('Test Llenar 65/65:', fullCheck);

    // b) Escalar a Expreso Externo (120 esp.)
    await pTest.click('#btn-exit-expreso');
    const expresoCheck = await pTest.evaluate(() => ({
      kpiEsp: document.getElementById('kpi-esp')?.textContent?.trim(),
      cells: document.querySelectorAll('#van-grid .van-cell').length,
      freightVisible: !document.getElementById('freight-bar')?.classList.contains('hidden')
    }));
    console.log('Test Expreso 120:', expresoCheck);

    // c) Abrir Camioneta #2
    await pTest.click('#btn-exit-segunda');
    const carga2Check = await pTest.evaluate(() => ({
      kpiEsp: document.getElementById('kpi-esp')?.textContent?.trim(),
      switcherBtns: document.querySelectorAll('#carga-switcher .carga-pill-btn').length
    }));
    console.log('Test Camioneta #2:', carga2Check);

    // d) Restaurar, ir a Tienda B2B con pedido-mixto y confirmar reserva -> vuelve a Panel Leo sumado
    await pTest.goto(`${BASE_URL}?vista=tienda&escenario=pedido-mixto`, { waitUntil: 'networkidle0' });
    await pTest.click('#btn-confirm-cart');
    await pTest.click('#tab-productor');
    const confirmCheck = await pTest.evaluate(() => ({
      kpiEsp: document.getElementById('kpi-esp')?.textContent?.trim(),
      kpiComercios: document.getElementById('kpi-comercios')?.textContent?.trim()
    }));
    console.log('Test Confirmación Tienda -> Panel Leo:', confirmCheck);
    await pTest.close();

    if (errors.length > 0) {
      console.error('ERRORES DETECTADOS:', errors);
      process.exitCode = 1;
    } else {
      console.log('OK: 0 console.error y 0 pageerror.');
    }
  } finally {
    await browser.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
