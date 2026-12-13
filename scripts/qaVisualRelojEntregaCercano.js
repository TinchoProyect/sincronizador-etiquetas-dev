'use strict';

/**
 * QA Visual e Interactivo en Modo Laboratorio (`etiquetas_pruebas`) para el
 * Reloj de Entrega Cercano y Modal de Próxima Entrega en `nodo-tienda-vecino.html`.
 */

const assert = require('assert');
const http = require('http');
const path = require('path');
const { spawn } = require('child_process');
const { Pool } = require('pg');
const puppeteer = require('puppeteer');

require('dotenv').config({ path: path.resolve(__dirname, '../.env') });

const dbName = String(process.env.DB_NAME || '').trim().toLowerCase();
const flagLab = String(process.env.LAMDA_MODO_LABORATORIO || '').trim().toLowerCase();
if (dbName !== 'etiquetas_pruebas' || flagLab !== 'true') {
  throw new Error(`BLOQUEADO: Solo ejecutable en etiquetas_pruebas + LAMDA_MODO_LABORATORIO=true (actual: ${process.env.DB_NAME} / ${process.env.LAMDA_MODO_LABORATORIO}).`);
}

const TEST_PORT = 3196;
const BASE_URL = `http://127.0.0.1:${TEST_PORT}`;

function esperarServidor(url, timeoutMs = 30000) {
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

async function auditarEscenario(browser, opts) {
  const { nombre, slug, fechaSimulada, viewports, esperarPostCorte } = opts;
  const page = await browser.newPage();
  const consoleErrors = [];
  const pageErrors = [];
  const httpErrors = [];

  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      consoleErrors.push(msg.text());
    }
  });
  page.on('pageerror', (err) => pageErrors.push(err.message));
  page.on('response', (res) => {
    const status = res.status();
    if (status >= 400 && !res.url().includes('favicon.ico')) {
      httpErrors.push(`${status} ${res.url()}`);
    }
  });

  try {
    let modalInfo = null;
    const pillPorViewport = {};

    for (const vp of viewports) {
      await page.setViewport(vp);
      const url = `${BASE_URL}/tienda/${slug}`;
      await page.goto(url, { waitUntil: 'networkidle2', timeout: 30000 });
      await page.evaluate(async (f) => {
        if (typeof cargarTienda === 'function') await cargarTienda(f);
      }, fechaSimulada);
      await page.waitForSelector('#btn-cierre-vivo-header.visible', { timeout: 15000 });
      await new Promise((r) => setTimeout(r, 250));

      const layout = await page.evaluate(() => {
        const doc = document.documentElement;
        const leftBtn = document.getElementById('btn-open-drawer');
        const brandBox = document.getElementById('hero-brand-box');
        const logoBox = document.getElementById('brand-logo-box');
        const pill = document.getElementById('btn-cierre-vivo-header');
        const pillText = document.getElementById('cierre-vivo-texto')?.textContent?.trim() || '';
        const brandImg = logoBox?.querySelector('img');
        const rectLeft = leftBtn.getBoundingClientRect();
        const rectPill = pill.getBoundingClientRect();
        const rectBrandVisible = brandImg && brandImg.getBoundingClientRect().width > 0
          ? brandImg.getBoundingClientRect()
          : brandBox.getBoundingClientRect();

        return {
          viewportW: window.innerWidth,
          scrollW: doc.scrollWidth,
          clientW: doc.clientWidth,
          pillText,
          isPostCorte: pill.classList.contains('is-post-corte'),
          hasLiveClass: document.querySelector('.hero-inner')?.classList.contains('has-live-cierre'),
          rectLeftRight: rectLeft.right,
          rectBrandLeft: rectBrandVisible.left,
          rectBrandRight: rectBrandVisible.right,
          rectPillLeft: rectPill.left,
          rectPillHeight: rectPill.height
        };
      });

      assert(layout.hasLiveClass, `[${nombre} ${vp.width}px] Falta .hero-inner.has-live-cierre`);
      assert(layout.rectPillHeight >= 34, `[${nombre} ${vp.width}px] Altura píldora ${layout.rectPillHeight} < 34`);
      assert(layout.scrollW <= layout.clientW, `[${nombre} ${vp.width}px] Overflow horizontal: scrollW=${layout.scrollW} > clientW=${layout.clientW}`);
      assert(layout.rectLeftRight <= layout.rectBrandLeft + 2, `[${nombre} ${vp.width}px] Colisión drawer/marca`);
      assert(layout.rectBrandRight <= layout.rectPillLeft + 2, `[${nombre} ${vp.width}px] Colisión marca/píldora (${layout.rectBrandRight} > ${layout.rectPillLeft})`);
      assert.strictEqual(layout.isPostCorte, esperarPostCorte, `[${nombre} ${vp.width}px] .is-post-corte=${layout.isPostCorte}, esperado=${esperarPostCorte}`);

      pillPorViewport[`${vp.width}x${vp.height}`] = layout.pillText;

      if (vp.width === 390) {
        await page.click('#btn-cierre-vivo-header');
        await page.waitForSelector('#cierre-tanda-modal.open', { timeout: 5000 });
        await new Promise((r) => setTimeout(r, 200));

        modalInfo = await page.evaluate(() => {
          const modal = document.getElementById('cierre-tanda-modal-content');
          const avisoEl = modal.querySelector('[data-testid="aviso-cierre-semanal-pasado"]');
          const entregaEl = modal.querySelector('[data-testid="cierre-modal-entrega"]');
          const limiteEl = modal.querySelector('[data-testid="cierre-modal-limite"]');
          const tituloEl = document.getElementById('cierre-tanda-modal-titulo');
          const cdEl = document.getElementById('cierre-tanda-modal-countdown');
          const subtituloEl = tituloEl?.nextElementSibling;
          const st = typeof STATE !== 'undefined' ? STATE : window.STATE;
          const resumenCheckout = typeof window.formatearResumenEntregaTienda === 'function' && st?.proximaEntrega?.asignada
            ? window.formatearResumenEntregaTienda(st.proximaEntrega.asignada, { prox: st.proximaEntrega, capitalizar: false })
            : '';

          return {
            titulo: tituloEl?.textContent?.trim() || '',
            subtitulo: subtituloEl?.textContent?.trim() || '',
            avisoPostCorte: avisoEl?.textContent?.trim() || null,
            entrega: entregaEl?.textContent?.trim() || '',
            limite: limiteEl?.textContent?.trim() || '',
            countdown: cdEl?.textContent?.trim() || '',
            textoCompleto: modal.innerText.replace(/\s+/g, ' ').trim(),
            resumenCheckout,
            modalOverflow: document.documentElement.scrollWidth > document.documentElement.clientWidth
          };
        });

        assert(!modalInfo.modalOverflow, `[${nombre}] Overflow horizontal al abrir modal`);
        assert(!/\btandas?\b/i.test(modalInfo.textoCompleto), `[${nombre}] Se encontró jerga técnica 'tanda' en el modal: ${modalInfo.textoCompleto}`);

        await page.click('[data-testid="btn-entendido-cierre-tanda"]');
        await new Promise((r) => setTimeout(r, 150));
      }
    }

    assert.strictEqual(consoleErrors.length, 0, `[${nombre}] console.error: ${consoleErrors.join(' | ')}`);
    assert.strictEqual(pageErrors.length, 0, `[${nombre}] pageerror: ${pageErrors.join(' | ')}`);
    assert.strictEqual(httpErrors.length, 0, `[${nombre}] HTTP >= 400: ${httpErrors.join(' | ')}`);

    return { pillPorViewport, modalInfo };
  } finally {
    await page.close();
  }
}

async function run() {
  const pool = new Pool({
    host: process.env.DB_HOST || 'localhost',
    port: Number(process.env.DB_PORT || 5432),
    database: process.env.DB_NAME,
    user: process.env.DB_USER || 'postgres',
    password: process.env.DB_PASSWORD
  });

  const qRes = await pool.query(
    `SELECT id, slug, config_ventanas_corte
     FROM public.nodos_maestro
     WHERE slug = 'paraiso'
     LIMIT 1`
  );
  assert(qRes.rows.length === 1, 'No se encontró nodo paraiso en etiquetas_pruebas');
  const paraisoBackup = qRes.rows[0];

  let serverProc = null;
  let browser = null;

  try {
    // Configurar temporalmente ventana miércoles 10:00 -> jueves (Jueves y Viernes) en laboratorio
    await pool.query(
      `UPDATE public.nodos_maestro
       SET config_ventanas_corte = $1::jsonb
       WHERE id = $2`,
      [
        JSON.stringify([
          {
            dia_entrega: 'Jueves',
            cierre_dia: 'Miércoles',
            cierre_hora: '10:00',
            ventana_retiro: 'Jueves y Viernes'
          }
        ]),
        paraisoBackup.id
      ]
    );

    serverProc = spawn(process.execPath, [path.resolve(__dirname, '../src/produccion/app.js')], {
      cwd: path.resolve(__dirname, '..'),
      env: {
        ...process.env,
        PRODUCCION_PORT: String(TEST_PORT),
        PORT: String(TEST_PORT),
        LAMDA_MODO_LABORATORIO: 'true',
        DB_NAME: 'etiquetas_pruebas'
      },
      stdio: ['ignore', 'pipe', 'pipe']
    });

    await esperarServidor(`${BASE_URL}/tienda/paraiso`, 30000);

    browser = await puppeteer.launch({
      headless: 'new',
      args: ['--no-sandbox', '--disable-setuid-sandbox']
    });

    // (a) Domingo antes del corte (Mié 16 10:00 -> Jue 17 y Vie 18)
    const escA = await auditarEscenario(browser, {
      nombre: '(a) Domingo antes del corte',
      slug: 'paraiso',
      fechaSimulada: '2026-12-13T17:55:00-03:00',
      viewports: [
        { width: 360, height: 800 },
        { width: 390, height: 844 },
        { width: 1280, height: 800 }
      ],
      esperarPostCorte: false
    });
    assert.strictEqual(escA.pillPorViewport['390x844'], 'Este Jue · 2d 16h');
    assert.strictEqual(escA.modalInfo.avisoPostCorte, null);
    assert.strictEqual(escA.modalInfo.entrega, 'Este jueves 17 y viernes 18 de diciembre');
    assert.strictEqual(escA.modalInfo.limite, 'Este miércoles 16 de diciembre a las 10:00 hs');
    assert.strictEqual(escA.modalInfo.countdown, 'Faltan 2 días y 16 horas');
    assert.strictEqual(escA.modalInfo.resumenCheckout, 'este jueves 17 y viernes 18 de diciembre');

    // (b) Miércoles post-10:00 hs recién cerrado el corte
    const escB = await auditarEscenario(browser, {
      nombre: '(b) Miércoles post-10:00 hs (cerrado)',
      slug: 'paraiso',
      fechaSimulada: '2026-12-16T10:30:00-03:00',
      viewports: [
        { width: 360, height: 800 },
        { width: 390, height: 844 },
        { width: 1280, height: 800 }
      ],
      esperarPostCorte: true
    });
    assert.strictEqual(escB.pillPorViewport['390x844'], 'Próx. Jue 24 · abierto');
    assert(escB.modalInfo.avisoPostCorte, 'Debe mostrar aviso de cierre semanal pasado');
    assert(escB.modalInfo.avisoPostCorte.includes('hoy a las 10:00 hs'), `Aviso debe mencionar hoy 10:00 hs: ${escB.modalInfo.avisoPostCorte}`);
    assert(escB.modalInfo.avisoPostCorte.includes('el jueves de la semana que viene (24 y 25 de diciembre)'), `Aviso debe mencionar semana que viene: ${escB.modalInfo.avisoPostCorte}`);
    assert.strictEqual(escB.modalInfo.entrega, 'El jueves de la semana que viene (24 y 25 de diciembre)');
    assert.strictEqual(escB.modalInfo.limite, 'El próximo miércoles 23 de diciembre a las 10:00 hs');
    assert.strictEqual(escB.modalInfo.resumenCheckout, 'el jueves de la semana que viene (24 y 25 de diciembre)');

    // (c) Últimas horas previas al corte (Miércoles 07:55 hs)
    const escC = await auditarEscenario(browser, {
      nombre: '(c) Miércoles 2h antes del corte',
      slug: 'paraiso',
      fechaSimulada: '2026-12-16T07:54:30-03:00',
      viewports: [
        { width: 390, height: 844 },
        { width: 1280, height: 800 }
      ],
      esperarPostCorte: false
    });
    assert.strictEqual(escC.pillPorViewport['390x844'], 'Mañ. Jue · 2h 05m');
    assert.strictEqual(escC.modalInfo.avisoPostCorte, null);
    assert.strictEqual(escC.modalInfo.entrega, 'Mañana jueves 17 y viernes 18 de diciembre');
    assert.strictEqual(escC.modalInfo.limite, 'Hoy miércoles 16 de diciembre a las 10:00 hs');
    assert.strictEqual(escC.modalInfo.countdown, 'Cierra hoy a las 10:00 hs · quedan 2 h 5 min');

    // (d) Multi-ventana MORO post-corte lunes (próxima entrega sigue en la misma semana)
    const escD = await auditarEscenario(browser, {
      nombre: '(d) MORO post-corte lunes (misma semana)',
      slug: 'moro',
      fechaSimulada: '2026-12-14T15:00:00-03:00',
      viewports: [
        { width: 390, height: 844 },
        { width: 1280, height: 800 }
      ],
      esperarPostCorte: false
    });
    assert(escD.pillPorViewport['390x844'].startsWith('Este Vie · '), `Píldora MORO debe decir 'Este Vie · ...': ${escD.pillPorViewport['390x844']}`);
    assert(!escD.modalInfo.entrega.includes('semana que viene'), `MORO misma semana NO debe decir semana que viene: ${escD.modalInfo.entrega}`);
    assert(escD.modalInfo.entrega.startsWith('Este viernes 18 de diciembre'), `MORO entrega esperada: ${escD.modalInfo.entrega}`);

    // También probar Checkout UI real en Paraíso (si hay producto disponible, verificar step header y banner)
    const pageCk = await browser.newPage();
    const ckErrors = [];
    pageCk.on('pageerror', (e) => ckErrors.push(e.message));
    await pageCk.setViewport({ width: 390, height: 844 });
    await pageCk.goto(`${BASE_URL}/tienda/paraiso`, { waitUntil: 'networkidle2', timeout: 30000 });
    await pageCk.evaluate(async (f) => {
      if (typeof cargarTienda === 'function') await cargarTienda(f);
    }, '2026-12-16T10:30:00-03:00');
    await pageCk.waitForSelector('.btn-add', { timeout: 10000 }).catch(() => null);
    const ckVerif = await pageCk.evaluate(() => {
      const btnAdd = document.querySelector('.btn-add');
      if (!btnAdd) return { tieneProductos: false };
      btnAdd.click();
      return { tieneProductos: true };
    });
    if (ckVerif.tieneProductos) {
      await new Promise((r) => setTimeout(r, 200));
      const ckTexts = await pageCk.evaluate(() => {
        if (typeof window.iniciarCheckoutWizard === 'function') window.iniciarCheckoutWizard();
        else if (typeof window.abrirModalCheckout === 'function') window.abrirModalCheckout();
        const modal = document.getElementById('checkout-modal');
        return modal ? modal.innerText.replace(/\s+/g, ' ').trim() : '';
      });
      if (ckTexts) {
        assert(!/Jueves \d+ de diciembre \(Jueves y Viernes\)/i.test(ckTexts), `Checkout aún tiene formato redundante: ${ckTexts}`);
      }
    }
    assert.strictEqual(ckErrors.length, 0, `Errores en Checkout: ${ckErrors.join(' | ')}`);
    await pageCk.close();

    console.log(JSON.stringify({
      ok: true,
      escenarios: {
        a_antes_del_corte: {
          pills: escA.pillPorViewport,
          modal: {
            titulo: escA.modalInfo.titulo,
            subtitulo: escA.modalInfo.subtitulo,
            entrega: escA.modalInfo.entrega,
            limite: escA.modalInfo.limite,
            countdown: escA.modalInfo.countdown,
            resumenCheckout: escA.modalInfo.resumenCheckout,
            textoCompleto: escA.modalInfo.textoCompleto
          }
        },
        b_post_corte_cerrado: {
          pills: escB.pillPorViewport,
          modal: {
            titulo: escB.modalInfo.titulo,
            subtitulo: escB.modalInfo.subtitulo,
            avisoPostCorte: escB.modalInfo.avisoPostCorte,
            entrega: escB.modalInfo.entrega,
            limite: escB.modalInfo.limite,
            countdown: escB.modalInfo.countdown,
            resumenCheckout: escB.modalInfo.resumenCheckout,
            textoCompleto: escB.modalInfo.textoCompleto
          }
        },
        c_ultimas_horas: {
          pills: escC.pillPorViewport,
          modal: {
            titulo: escC.modalInfo.titulo,
            entrega: escC.modalInfo.entrega,
            limite: escC.modalInfo.limite,
            countdown: escC.modalInfo.countdown,
            textoCompleto: escC.modalInfo.textoCompleto
          }
        },
        d_moro_misma_semana: {
          pills: escD.pillPorViewport,
          modal: {
            titulo: escD.modalInfo.titulo,
            avisoPostCorte: escD.modalInfo.avisoPostCorte,
            entrega: escD.modalInfo.entrega,
            limite: escD.modalInfo.limite,
            textoCompleto: escD.modalInfo.textoCompleto
          }
        }
      }
    }, null, 2));
  } finally {
    if (browser) await browser.close().catch(() => {});
    if (serverProc) serverProc.kill('SIGTERM');
    await pool.query(
      `UPDATE public.nodos_maestro
       SET config_ventanas_corte = $1::jsonb
       WHERE id = $2`,
      [
        JSON.stringify(paraisoBackup.config_ventanas_corte || []),
        paraisoBackup.id
      ]
    ).catch((e) => console.error('Error restaurando Paraíso:', e));
    await pool.end().catch(() => {});
  }
}

run().catch((err) => {
  console.error('ERROR QA:', err);
  process.exit(1);
});
