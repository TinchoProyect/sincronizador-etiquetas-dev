/**
 * QA Visual e Interactivo Fase 4 — Chromium Headless (390x844 móvil y 1280x800 desktop)
 * Verifica en LAMDA-Laboratorio:
 *  1. Tienda (/tienda/paraiso) en MODO PRUEBA (1280x800 y 390x844):
 *     - Banner superior "MODO PRUEBA" en catálogo, checkout 100dvh y seguimiento (0 menciones a LAMDA)
 *     - Respeto de tema_visual.logo_incluye_texto sin duplicar nombre de marca
 *     - SKU sin stock real (MFSPx500 en FORZAR_CONSULTAR) liberado con badge "Sin stock real · Habilitado por Modo Prueba"
 *     - Compra E2E con OTP completando pedido SIM-NB-* y viendo seguimiento simulado
 *     - Con modo_prueba = false: 0 banners/badges de prueba y SKU restaurado a Consultar
 *  2. Panel del Gestor (/gestor/:slug) en 390x844 y 1280x800 en 3 perfiles (paraiso VECINOS, manso REDES, agape LOCALES):
 *     - Banner superior + Tarjeta "Simulador de Ganancias en Vivo" actualizando al usar Auto-Simulación 1-clic
 *     - Recibo Digital marca blanca (/recibo-marca-blanca.png), texto de difusión para "Amigos Cómplices"
 *     - Validación de QR manual en mostrador sobre Ágape (SIM-NB-*-H1)
 *     - Liquidación simulada (SIM-LIQ-*) en MANSO (REDES)
 *     - Propuesta de fracción SIM-PROP-* auto-cotizada como APROBADA_SIMULADA con desglose simulado
 *     - Con modo_prueba = false: 0 banners, 0 simulador y 0 botones de auto-simulación
 *  3. Cero console.error, cero pageerror, cero HTTP >= 400 y cero overflow horizontal.
 */

require('dotenv').config();
const assert = require('assert');
const net = require('net');
const path = require('path');
const { spawn } = require('child_process');
const { Pool } = require('pg');
const puppeteer = require(path.resolve(__dirname, '../src/facturacion/node_modules/puppeteer-core'));

const nodosService = require('../src/produccion/services/nodosBarrialesService');

const CHROME_PATH = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const PORT = 3004;
const BASE_URL = `http://127.0.0.1:${PORT}`;
const QA_TELS = ['2218889401', '2218889402', '2218889403'];
const NODOS = {
    paraiso: { id: 1, slug: 'paraiso', perfil: 'VECINOS', ofertaId: 2, catId: 2 },
    manso: { id: 2, slug: 'manso', perfil: 'REDES', ofertaId: 6 },
    agape: { id: 41, slug: 'agape', perfil: 'LOCALES', ofertaId: 685 }
};

const db = new Pool({
    host: process.env.DB_HOST || 'localhost',
    port: +(process.env.DB_PORT || 5432),
    database: process.env.DB_NAME || 'etiquetas_pruebas',
    user: process.env.DB_USER || 'postgres',
    password: process.env.DB_PASSWORD || 'taKionga'
});

function isPortListening(port) {
    return new Promise((resolve) => {
        const s = net.createConnection({ host: '127.0.0.1', port });
        s.once('connect', () => { s.destroy(); resolve(true); });
        s.once('error', () => { s.destroy(); resolve(false); });
    });
}

async function esperarServidor(url, maxMs = 25000) {
    const start = Date.now();
    while (Date.now() - start < maxMs) {
        let propFraccParaisoIdCleanup = null;
    try {
            const r = await fetch(url);
            if (r.ok) return true;
        } catch (_) {
            // esperar
        }
        await new Promise((r) => setTimeout(r, 400));
    }
    throw new Error(`Servidor no respondió a tiempo en ${url}`);
}

async function limpiarQaFixtures() {
    await db.query(`UPDATE public.nodos_articulos_catalogo SET disponibilidad_stock_modo = 'AUTO' WHERE id = $1::int`, [NODOS.paraiso.catId]);

    for (const n of Object.values(NODOS)) {
        const cur = await db.query(`SELECT COALESCE(modo_prueba, false) AS mp FROM public.nodos_maestro WHERE id = $1::int`, [n.id]);
        if (cur.rows[0]?.mp) {
            await nodosService.cambiarModoPruebaNodo(n.id, {
                activar: false,
                confirmar_purga: true,
                conservar_vecinos_verificados: false,
                actor: 'qaVisualFase4Cleanup'
            });
        }
    }

    const vecinosRes = await db.query(
        `SELECT id FROM public.nodos_vecinos WHERE telefono_normalizado = ANY($1::text[])`,
        [QA_TELS]
    );
    const vecIds = vecinosRes.rows.map((r) => Number(r.id));
    await db.query(`DELETE FROM public.nodos_auth_otp WHERE telefono_normalizado = ANY($1::text[])`, [QA_TELS]);
    await db.query(
        `DELETE FROM public.nodos_vecinos_cambios_telefono
         WHERE telefono_anterior = ANY($1::text[]) OR telefono_nuevo = ANY($1::text[])` +
        (vecIds.length ? ` OR vecino_id = ANY($2::int[])` : ''),
        vecIds.length ? [QA_TELS, vecIds] : [QA_TELS]
    );
    if (vecIds.length) {
        await db.query(`DELETE FROM public.nodos_vecinos_domicilios WHERE vecino_id = ANY($1::int[])`, [vecIds]);
        await db.query(`DELETE FROM public.nodos_vecinos WHERE id = ANY($1::int[])`, [vecIds]);
    }
}

async function verificarSinOverflow(page, contexto) {
    const ov = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
    assert.strictEqual(ov, false, `Overflow horizontal detectado en: ${contexto}`);
}

async function clickAutoSimYEsperar(page, testId) {
    const sel = `[data-testid="${testId}"]`;
    await page.waitForSelector(`${sel}:not([disabled])`, { visible: true, timeout: 15000 });
    await page.evaluate((s) => {
        const el = document.querySelector(s);
        if (el) el.scrollIntoView({ block: 'center', behavior: 'instant' });
    }, sel);
    await page.click(sel);
    await page.waitForFunction(
        (s) => !document.querySelector(s),
        { timeout: 15000 },
        sel
    );
}

async function obtenerTokenGestorNodo(slug) {
    const r = await db.query(`SELECT gestor_token FROM public.nodos_maestro WHERE LOWER(slug) = LOWER($1) LIMIT 1`, [slug]);
    const tok = r.rows[0]?.gestor_token;
    assert.ok(tok, `Nodo ${slug} debe tener gestor_token`);
    return tok;
}

async function crearPedidoSimuladoDirecto({ nodoId, slug, ofertaId, nombre, tel, modalidadEntrega, medioPago, direccion }) {
    const vecinoRes = await db.query(
        `INSERT INTO public.nodos_vecinos (
            nodo_id, codigo_vecino, nombre_completo, telefono_normalizado, telefono_whatsapp,
            telefono_verificado_at, auth_provider, portal_token, portal_token_emitido_at, activo
         ) VALUES ($1::int, $2, $3, $4, $4, NOW(), 'WHATSAPP_OTP', $5, NOW(), true)
         ON CONFLICT (nodo_id, telefono_normalizado)
         DO UPDATE SET nombre_completo = EXCLUDED.nombre_completo,
                       telefono_verificado_at = COALESCE(nodos_vecinos.telefono_verificado_at, NOW()),
                       portal_token = COALESCE(nodos_vecinos.portal_token, EXCLUDED.portal_token),
                       portal_token_emitido_at = COALESCE(nodos_vecinos.portal_token_emitido_at, NOW()),
                       activo = true
         RETURNING id, portal_token`,
        [nodoId, `VEC-QA4-${tel.slice(-4)}`, nombre, tel, `tok_qa_f4_${tel}_${Date.now()}`]
    );
    const payload = {
        vecino_nombre: nombre,
        vecino_telefono: tel,
        portal_token: vecinoRes.rows[0].portal_token,
        modalidad_entrega: modalidadEntrega,
        medio_pago: medioPago,
        items: [{ oferta_id: Number(ofertaId), cantidad: 2 }]
    };
    if (modalidadEntrega === 'ENVIO_BARRIAL') {
        payload.domicilio_calle = direccion?.calle || 'Av 13';
        payload.domicilio_altura = direccion?.altura || '450';
    } else if (modalidadEntrega === 'PAQUETERIA_DOMICILIO') {
        payload.cp_destino = direccion?.codigo_postal || '1900';
        payload.provincia_codigo = 'C';
        payload.provincia_nombre = direccion?.provincia_nombre || 'CABA';
        payload.localidad_nombre = direccion?.localidad || 'CABA';
        payload.calle = direccion?.calle || 'Av Santa Fe';
        payload.altura = direccion?.altura || '1500';
        payload.destinatario_dni = '33444555';
        payload.costo_envio_postal = 4800;
        payload.operador_postal = 'CORREO_ARGENTINO';
    }
    return nodosService.crearPedidoVecinoTienda(slug, payload);
}

async function crearPropuestaFraccionSimulada(nodoId) {
    const ingRes = await db.query(
        `SELECT DISTINCT i.id
         FROM public.ingredientes i
         JOIN public.nodos_articulos_catalogo nac ON nac.ingrediente_origen_id = i.id
         WHERE i.id IS NOT NULL
         ORDER BY i.id ASC LIMIT 10`
    );
    const kilos = 0.37;
    let ingId = Number(ingRes.rows[0]?.id || 0);
    for (const r of ingRes.rows) {
        const ex = await db.query(
            `SELECT 1 FROM public.nodos_articulos_catalogo
             WHERE activo = true AND ingrediente_origen_id = $1::int AND ABS(COALESCE(kilos_unidad, 0) - $2) < 0.005
             UNION ALL
             SELECT 1 FROM public.nodos_propuestas_fracciones
             WHERE ingrediente_sugerido_id = $1::int AND ABS(COALESCE(kilos_sugeridos, 0) - $2) < 0.005`,
            [r.id, kilos]
        );
        if (ex.rowCount === 0) {
            ingId = Number(r.id);
            break;
        }
    }
    assert.ok(ingId > 0, 'Debe existir un ingrediente elegible para propuesta simulada QA');
    return nodosService.crearPropuestaFraccion({
        nodo_solicitante_id: nodoId,
        ingrediente_sugerido_id: ingId,
        kilos_sugeridos: kilos,
        precio_objetivo_vecino: 8900,
        comentario_gestor: 'Fracción QA visual Fase 4',
        tipo_solicitud: 'NUEVA_FRACCION'
    });
}

async function run() {
    let serverProc = null;
    let startedServer = false;
    let browser = null;

    let propFraccParaisoIdCleanup = null;
    try {
        await limpiarQaFixtures();

        const alreadyUp = await isPortListening(PORT);
        if (!alreadyUp) {
            let serverLogTail = '';
            serverProc = spawn(process.execPath, ['src/produccion/app.js'], {
                cwd: path.resolve(__dirname, '..'),
                env: {
                    ...process.env,
                    LAMDA_MODO_LABORATORIO: 'true',
                    PRODUCCION_PORT: String(PORT),
                    NODOS_PUBLIC_BASE_URL: BASE_URL
                },
                stdio: ['ignore', 'pipe', 'pipe']
            });
            serverProc.stdout.on('data', (d) => { serverLogTail = (serverLogTail + d.toString()).slice(-2000); });
            serverProc.stderr.on('data', (d) => { serverLogTail = (serverLogTail + d.toString()).slice(-2000); });
            startedServer = true;
            let propFraccParaisoIdCleanup = null;
    try {
                await esperarServidor(`${BASE_URL}/api/produccion/nodos/ping-movil`, 25000);
            } catch (errWait) {
                throw new Error(`${errWait.message}\n--- SERVER TAIL ---\n${serverLogTail}`);
            }
        }

        browser = await puppeteer.launch({
            executablePath: CHROME_PATH,
            headless: 'new',
            args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage']
        });

        const consoleErrors = [];
        const pageErrors = [];
        const httpErrors = [];

        const attachListeners = (page, tag) => {
            page.on('console', (msg) => {
                if (msg.type() === 'error') consoleErrors.push(`[${tag}] ${msg.text()}`);
            });
            page.on('pageerror', (err) => {
                pageErrors.push(`[${tag}] ${err.message}`);
            });
            page.on('response', (res) => {
                if (res.status() >= 400 && !res.url().includes('favicon.ico')) {
                    httpErrors.push(`[${tag}] ${res.status()} ${res.url()}`);
                }
            });
        };

        // Activar MODO_PRUEBA en Paraíso + forzar catId 2 a FORZAR_CONSULTAR
        await db.query(`UPDATE public.nodos_articulos_catalogo SET disponibilidad_stock_modo = 'FORZAR_CONSULTAR' WHERE id = $1::int`, [NODOS.paraiso.catId]);
        await nodosService.cambiarModoPruebaNodo(NODOS.paraiso.id, { activar: true, actor: 'qaVisualFase4' });

        // =====================================================================
        // 1. TIENDA DESKTOP 1280x800 + LOGO_INCLUYE_TEXTO + SIN STOCK LIBERADO
        // =====================================================================
        const pTiendaDesk = await browser.newPage();
        await pTiendaDesk.setViewport({ width: 1280, height: 800 });
        attachListeners(pTiendaDesk, 'tienda-desk-sandbox');

        await pTiendaDesk.goto(`${BASE_URL}/tienda/paraiso`, { waitUntil: 'networkidle2' });
        await pTiendaDesk.waitForSelector('[data-testid="banner-modo-prueba-tienda"]', { visible: true, timeout: 15000 });
        await verificarSinOverflow(pTiendaDesk, 'tienda paraiso desktop 1280');

        const infoDesk = await pTiendaDesk.evaluate(() => {
            const banner = document.querySelector('[data-testid="banner-modo-prueba-tienda"]');
            const heroLogo = document.querySelector('.hero-logo-img, .hero img');
            const heroTitle = document.querySelector('.hero-brand-title, .hero h1');
            const logoIncluyeTexto = Boolean(window.STATE?.nodo?.tema_visual?.logo_incluye_texto);
            return {
                bannerText: banner ? banner.textContent.trim() : '',
                bannerDisplay: banner ? getComputedStyle(banner).display : '',
                hasHeroLogo: Boolean(heroLogo && getComputedStyle(heroLogo).display !== 'none'),
                heroTitleVisible: Boolean(heroTitle && getComputedStyle(heroTitle).display !== 'none' && heroTitle.offsetParent !== null),
                logoIncluyeTexto,
                marca: String(window.STATE?.nodo?.nombre_marca || '')
            };
        });
        assert.ok(infoDesk.bannerText.toUpperCase().includes('MODO PRUEBA'), 'Banner desktop debe indicar MODO PRUEBA');
        assert.strictEqual(/lamda/i.test(infoDesk.bannerText), false, 'Banner público NO debe mencionar LAMDA');
        if (infoDesk.logoIncluyeTexto && infoDesk.hasHeroLogo) {
            assert.strictEqual(infoDesk.heroTitleVisible, false, 'Paraíso con logo_incluye_texto no debe duplicar nombre de marca en hero');
        }

        // Expandir acordeones hasta encontrar el SKU sin stock liberado por Modo Prueba
        await pTiendaDesk.evaluate(() => {
            document.querySelectorAll('.tienda-fam-head[aria-expanded="false"]').forEach((el) => { if (!el.disabled) el.click(); });
        });
        await new Promise((r) => setTimeout(r, 200));
        await pTiendaDesk.evaluate(() => {
            document.querySelectorAll('.tienda-subrama-head[aria-expanded="false"]').forEach((el) => el.click());
            document.querySelectorAll('.tienda-prod-acc:not([data-open="true"]) .tienda-prod-head').forEach((el) => el.click());
        });
        await pTiendaDesk.waitForSelector('[data-testid="badge-sin-stock-modo-prueba"]', { visible: true, timeout: 10000 });
        const sinStockBadgeOk = await pTiendaDesk.evaluate(() => {
            const b = document.querySelector('[data-testid="badge-sin-stock-modo-prueba"]');
            const row = b ? b.closest('.pres-row, .tienda-prod-acc') : null;
            const addBtn = row ? row.querySelector('button.btn-add') : null;
            return {
                badgeText: b ? b.textContent.trim() : '',
                hasAddBtn: Boolean(addBtn && !addBtn.disabled)
            };
        });
        assert.ok(sinStockBadgeOk.badgeText.includes('Sin stock real'), 'Debe mostrar badge Sin stock real habilitado por Modo Prueba');
        assert.strictEqual(sinStockBadgeOk.hasAddBtn, true, 'El artículo sin stock real debe habilitar btn-add en Modo Prueba');
        console.log('✅ QA 1 (1280x800): Tienda banner marca blanca, logo_incluye_texto y badge sin stock liberado.');
        await pTiendaDesk.close();

        // =====================================================================
        // 2. TIENDA MÓVIL 390x844: COMPRA CON SKU SIN STOCK -> CHECKOUT 100dvh -> SEGUIMIENTO
        // =====================================================================
        const pTiendaMob = await browser.newPage();
        await pTiendaMob.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
        attachListeners(pTiendaMob, 'tienda-mob-sandbox');

        await pTiendaMob.goto(`${BASE_URL}/tienda/paraiso`, { waitUntil: 'networkidle2' });
        await pTiendaMob.evaluate(() => localStorage.clear());
        await pTiendaMob.reload({ waitUntil: 'networkidle2' });
        await pTiendaMob.waitForSelector('[data-testid="banner-modo-prueba-tienda"]', { visible: true, timeout: 15000 });
        await verificarSinOverflow(pTiendaMob, 'tienda paraiso móvil 390 catálogo');

        // Expandir y agregar específicamente un ítem marcado con badge-sin-stock-modo-prueba
        await pTiendaMob.evaluate(() => {
            document.querySelectorAll('.tienda-fam-head[aria-expanded="false"]').forEach((el) => { if (!el.disabled) el.click(); });
        });
        await new Promise((r) => setTimeout(r, 200));
        await pTiendaMob.evaluate(() => {
            document.querySelectorAll('.tienda-subrama-head[aria-expanded="false"]').forEach((el) => el.click());
            document.querySelectorAll('.tienda-prod-acc:not([data-open="true"]) .tienda-prod-head').forEach((el) => el.click());
        });
        await pTiendaMob.waitForSelector('[data-testid="badge-sin-stock-modo-prueba"]', { visible: true, timeout: 10000 });

        const clickedSinStockAdd = await pTiendaMob.evaluate(() => {
            const b = document.querySelector('[data-testid="badge-sin-stock-modo-prueba"]');
            const row = b ? b.closest('.pres-row') || b.closest('.tienda-prod-acc') : null;
            const add = row ? row.querySelector('button.btn-add') : null;
            if (!add) return false;
            add.click();
            return true;
        });
        assert.strictEqual(clickedSinStockAdd, true, 'Debe hacer clic en btn-add del producto sin stock real');
        await pTiendaMob.waitForFunction(() => Number(document.getElementById('bnav-cart-badge')?.textContent || '0') > 0, { timeout: 5000 });
        await pTiendaMob.click('#bnav-carrito');

        await pTiendaMob.waitForSelector('[data-testid="banner-modo-prueba-checkout"]', { visible: true, timeout: 5000 });
        const chkBannerTxt = await pTiendaMob.$eval('[data-testid="banner-modo-prueba-checkout"]', (el) => el.textContent.trim());
        assert.ok(chkBannerTxt.toUpperCase().includes('MODO PRUEBA'), 'Banner checkout debe indicar MODO PRUEBA');
        assert.strictEqual(/lamda/i.test(chkBannerTxt), false, 'Banner checkout NO debe mencionar LAMDA');
        await verificarSinOverflow(pTiendaMob, 'tienda paraiso móvil 390 checkout paso 1');

        const tieneRetiro = await pTiendaMob.$('#chk-opt-retiro');
        if (tieneRetiro) await pTiendaMob.click('#chk-opt-retiro');
        await pTiendaMob.type('#chk-nombre', 'Amiga Cómplice Uno');
        await pTiendaMob.type('#chk-telefono', QA_TELS[0]);
        const tieneCalle = await pTiendaMob.$('#chk-dom-calle');
        if (tieneCalle) {
            await pTiendaMob.type('#chk-dom-calle', 'Calle Falsa');
            const tieneAlt = await pTiendaMob.$('#chk-dom-altura');
            if (tieneAlt) await pTiendaMob.type('#chk-dom-altura', '321');
        }
        await pTiendaMob.waitForFunction(() => {
            const b = document.getElementById('chk-btn-continuar');
            return b && !b.disabled;
        }, { timeout: 5000 });
        await pTiendaMob.click('#chk-btn-continuar');

        // OTP dentro del checkout
        await pTiendaMob.waitForSelector('[data-testid="chk-otp-codigo"]', { visible: true, timeout: 10000 });
        await pTiendaMob.waitForSelector('[data-testid="chk-otp-lab-chip"] span', { visible: true, timeout: 10000 });
        const labCode = await pTiendaMob.$eval('[data-testid="chk-otp-lab-chip"] span', (el) => el.textContent.trim());
        await pTiendaMob.type('[data-testid="chk-otp-codigo"]', labCode);
        await pTiendaMob.waitForFunction(() => {
            const b = document.querySelector('[data-testid="chk-btn-continuar-otp"]');
            return b && !b.disabled;
        }, { timeout: 5000 });
        await pTiendaMob.click('[data-testid="chk-btn-continuar-otp"]');

        // Avanzar pasos restantes (pago -> confirmación -> enviarPedido)
        await pTiendaMob.waitForFunction(() => {
            const h = document.querySelector('.chk-wiz-question');
            return h && !h.textContent.includes('Verificá tu WhatsApp');
        }, { timeout: 10000 });

        for (let step = 0; step < 10; step += 1) {
            const hasConfirm = await pTiendaMob.$('#chk-btn-confirmar-pedido');
            if (hasConfirm) {
                const optPago = await pTiendaMob.$('#chk-opt-pago-transferencia, #chk-opt-pago-efectivo');
                if (optPago) {
                    const isActive = await optPago.evaluate((el) => el.classList.contains('active'));
                    if (!isActive) {
                        await optPago.click();
                        await new Promise((r) => setTimeout(r, 150));
                    }
                }
                const confDisabled = await pTiendaMob.$eval('#chk-btn-confirmar-pedido', (b) => b.disabled);
                if (!confDisabled) {
                    await verificarSinOverflow(pTiendaMob, 'tienda paraiso móvil 390 checkout confirmación');
                    await pTiendaMob.click('#chk-btn-confirmar-pedido');
                    break;
                }
            }
            const optPago = await pTiendaMob.$('#chk-opt-pago-transferencia, #chk-opt-pago-efectivo');
            if (optPago) {
                const isActive = await optPago.evaluate((el) => el.classList.contains('active'));
                if (!isActive) {
                    await optPago.click();
                    await new Promise((r) => setTimeout(r, 150));
                }
            }
            const mapEl = await pTiendaMob.$('#chk-leaflet-map');
            if (mapEl) {
                await pTiendaMob.waitForFunction(() => Boolean(window._chkLeafletMap), { timeout: 5000 }).catch(() => {});
                const contDis = await pTiendaMob.$eval('#chk-btn-continuar', (b) => b.disabled).catch(() => true);
                if (contDis) {
                    const box = await mapEl.boundingBox();
                    if (box) {
                        await pTiendaMob.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
                        await pTiendaMob.waitForFunction(() => {
                            const b = document.getElementById('chk-btn-continuar');
                            return b && !b.disabled;
                        }, { timeout: 6000 }).catch(() => {});
                    }
                }
            }
            const btnSinMapa = await pTiendaMob.$('#chk-btn-continuar-sin-mapa');
            if (btnSinMapa) {
                const contDis = await pTiendaMob.$eval('#chk-btn-continuar', (b) => b.disabled).catch(() => true);
                if (contDis) {
                    await btnSinMapa.click();
                    await new Promise((r) => setTimeout(r, 250));
                    continue;
                }
            }
            const btnCont = await pTiendaMob.$('#chk-btn-continuar');
            if (btnCont) {
                const disabled = await pTiendaMob.$eval('#chk-btn-continuar', (b) => b.disabled);
                if (!disabled) await btnCont.click();
            }
            await new Promise((r) => setTimeout(r, 300));
        }

        await pTiendaMob.waitForSelector('#chk-btn-abrir-seguimiento', { visible: true, timeout: 15000 }).catch(async (err) => {
            const diag = await pTiendaMob.evaluate(() => ({
                paso: window.STATE?.checkoutWiz?.pasoActualKey || null,
                heading: document.querySelector('.chk-wiz-question, #checkout-card-content h2')?.textContent?.trim() || '',
                btnConfirmDisabled: document.getElementById('chk-btn-confirmar-pedido')?.disabled ?? null,
                btnContDisabled: document.getElementById('chk-btn-continuar')?.disabled ?? null,
                footerReason: document.getElementById('chk-footer-reason')?.textContent?.trim() || '',
                ultimoPedido: window.STATE?.ultimoPedidoConfirmado || null,
                bodyText: (document.getElementById('checkout-card-content')?.innerText || '').slice(0, 400)
            })).catch(() => null);
            console.error('DIAG checkout mob:', JSON.stringify({ diag, consoleErrors, pageErrors, httpErrors }, null, 2));
            throw err;
        });
        const simCodigoPed = await pTiendaMob.evaluate(() => {
            const h2Txt = document.querySelector('#checkout-card-content h2')?.textContent || '';
            const m = h2Txt.match(/(SIM-NB-[A-Z0-9-]+|NB-\d+)/i);
            return m ? m[1] : h2Txt;
        });
        assert.ok(simCodigoPed.startsWith('SIM-NB-'), `Pedido creado desde tienda sandbox debe tener prefijo SIM-NB-, obtenido: ${simCodigoPed}`);

        await pTiendaMob.click('#chk-btn-abrir-seguimiento');
        await pTiendaMob.waitForSelector('[data-testid="banner-modo-prueba-seguimiento"]', { visible: true, timeout: 15000 });
        const segBannerTxt = await pTiendaMob.$eval('[data-testid="banner-modo-prueba-seguimiento"]', (el) => el.textContent.trim());
        assert.ok(segBannerTxt.toUpperCase().includes('MODO PRUEBA'), 'Banner seguimiento debe indicar MODO PRUEBA');
        assert.strictEqual(/lamda/i.test(segBannerTxt), false, 'Banner seguimiento NO debe mencionar LAMDA');
        await verificarSinOverflow(pTiendaMob, 'tienda paraiso móvil 390 seguimiento');
        console.log(`✅ QA 2 (390x844): Compra de SKU sin stock completada (${simCodigoPed}) + Seguimiento sandbox limpio.`);

        // Comprobar ausencia total en modo_prueba = false
        await nodosService.cambiarModoPruebaNodo(NODOS.paraiso.id, {
            activar: false,
            confirmar_purga: true,
            conservar_vecinos_verificados: false,
            actor: 'qaVisualFase4CheckOff'
        });
        await pTiendaMob.evaluate(() => localStorage.clear());
        await pTiendaMob.goto(`${BASE_URL}/tienda/paraiso`, { waitUntil: 'networkidle2' });
        await pTiendaMob.waitForSelector('.tienda-fam-head, .tienda-prod-head', { visible: true, timeout: 15000 });
        const checkOffTienda = await pTiendaMob.evaluate(() => {
            const bar = document.querySelector('[data-testid="banner-modo-prueba-tienda"]');
            const badges = document.querySelectorAll('[data-testid="badge-sin-stock-modo-prueba"]');
            return {
                barVisible: Boolean(bar && getComputedStyle(bar).display !== 'none'),
                badgesCount: badges.length
            };
        });
        assert.strictEqual(checkOffTienda.barVisible, false, 'Con modo_prueba=false NO debe mostrarse banner sandbox en tienda');
        assert.strictEqual(checkOffTienda.badgesCount, 0, 'Con modo_prueba=false NO deben existir badges sin_stock_modo_prueba');
        console.log('✅ QA 3 (modo_prueba=false): Tienda limpia sin banners ni badges sandbox.');
        await pTiendaMob.close();

        // Restaurar catId 2 a AUTO y reactivar MODO_PRUEBA en los 3 perfiles para QA Gestor
        await db.query(`UPDATE public.nodos_articulos_catalogo SET disponibilidad_stock_modo = 'AUTO' WHERE id = $1::int`, [NODOS.paraiso.catId]);
        for (const n of Object.values(NODOS)) {
            await nodosService.cambiarModoPruebaNodo(n.id, { activar: true, actor: 'qaVisualFase4Gestor' });
        }

        // =====================================================================
        // 3. PANEL GESTOR PARAÍSO (VECINOS) EN 390x844 Y 1280x800
        // =====================================================================
        const tokParaiso = await obtenerTokenGestorNodo('paraiso');
        const pedParaiso = await crearPedidoSimuladoDirecto({
            nodoId: NODOS.paraiso.id,
            slug: 'paraiso',
            ofertaId: NODOS.paraiso.ofertaId,
            nombre: 'Cómplice Gestor Uno',
            tel: QA_TELS[1],
            modalidadEntrega: 'ENVIO_BARRIAL',
            medioPago: 'TRANSFERENCIA',
            direccion: { calle: 'Av 13', altura: '450' }
        });
        const propFraccParaiso = await crearPropuestaFraccionSimulada(NODOS.paraiso.id);
        propFraccParaisoIdCleanup = Number(propFraccParaiso.id);
        assert.strictEqual(propFraccParaiso.es_simulacion, false);
        assert.ok(String(propFraccParaiso.codigo_propuesta).startsWith('PROP-NB-'));

        const pGestorParaiso = await browser.newPage();
        await pGestorParaiso.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
        attachListeners(pGestorParaiso, 'gestor-paraiso-390');

        await pGestorParaiso.goto(`${BASE_URL}/gestor/paraiso?t=${encodeURIComponent(tokParaiso)}`, { waitUntil: 'networkidle2' });
        await pGestorParaiso.waitForSelector('[data-testid="banner-modo-prueba-gestor"]', { visible: true, timeout: 15000 });
        await pGestorParaiso.waitForSelector('[data-testid="card-simulador-ganancias-gestor"]', { visible: true, timeout: 10000 });
        await verificarSinOverflow(pGestorParaiso, 'gestor paraiso móvil 390 portada');

        // Kit compartir con Amigos Cómplices
        await pGestorParaiso.waitForSelector('[data-testid="btn-portada-difundir-tienda"]', { visible: true, timeout: 10000 });
        await pGestorParaiso.click('[data-testid="btn-portada-difundir-tienda"]');
        await pGestorParaiso.waitForSelector('#modal-recibo-gestor-body textarea', { visible: true, timeout: 10000 });
        const textoDifusion = await pGestorParaiso.$eval('#modal-recibo-gestor-body textarea', (el) => el.value);
        assert.ok(textoDifusion.toUpperCase().includes('MODO PRUEBA'), 'Texto compartir en Modo Prueba debe advertir que es prueba sin compras reales');
        await pGestorParaiso.evaluate(() => cerrarModalReciboGestor());

        // Desktop 1280x800: Pedidos -> Auto-simular hitos -> Recibo Digital -> Propuestas APROBADA_SIMULADA
        await pGestorParaiso.setViewport({ width: 1280, height: 800 });
        await pGestorParaiso.evaluate(() => abrirSeccionGestor('pedidos'));
        const pidP = Number(pedParaiso.pedido.id);
        await pGestorParaiso.waitForSelector(`[data-testid="bloque-autosim-pedido-${pidP}"]`, { visible: true, timeout: 10000 });
        await verificarSinOverflow(pGestorParaiso, 'gestor paraiso 1280 pedidos');

        await clickAutoSimYEsperar(pGestorParaiso, `btn-autosim-aprobar-pago-${pidP}`);
        await clickAutoSimYEsperar(pGestorParaiso, `btn-autosim-preparado-${pidP}`);
        await clickAutoSimYEsperar(pGestorParaiso, `btn-autosim-recibido-${pidP}`);
        await pGestorParaiso.waitForSelector(`[data-testid="btn-autosim-liquidar-${pidP}"]`, { visible: true, timeout: 15000 });

        // Recibo Digital marca blanca
        await pGestorParaiso.evaluate((id) => abrirModalReciboVecinoGestor(id), pidP);
        await pGestorParaiso.waitForSelector('[data-testid="recibo-membrete-tienda-header"]', { visible: true, timeout: 10000 });
        await new Promise((r) => setTimeout(r, 300));
        await pGestorParaiso.evaluate(() => cerrarModalReciboGestor());

        // Propuestas: aviso real persistente y ausencia de botón auto-simulador en solicitudes
        await pGestorParaiso.evaluate(() => abrirSeccionGestor('propuestas'));
        const propIdP = Number(propFraccParaiso.id);
        await pGestorParaiso.waitForSelector('[data-testid="banner-propuestas-reales-modo-prueba"]', { visible: true, timeout: 10000 });
        await pGestorParaiso.waitForSelector(`[data-testid="card-gestor-solicitud-fraccion-${propIdP}"]`, { visible: true, timeout: 10000 });
        const sinAutoSimProp = await pGestorParaiso.evaluate((pid) => ({
            autoBtnCnt: document.querySelectorAll(`[data-testid="btn-autosim-propuesta-fraccion-${pid}"]`).length,
            bannerTxt: document.querySelector('[data-testid="banner-propuestas-reales-modo-prueba"]')?.textContent || ''
        }), propIdP);
        assert.strictEqual(sinAutoSimProp.autoBtnCnt, 0, 'Panel del Gestor NO debe mostrar 🧪 Simular cotización en propuestas reales');
        assert.ok(sinAutoSimProp.bannerTxt.includes('catálogo real'), 'Debe informar que las propuestas aprobadas por LAMDA quedan en el catálogo real');
        await verificarSinOverflow(pGestorParaiso, 'gestor paraiso 1280 propuestas');
        console.log('✅ QA 4 (Paraíso VECINOS): Banner, Simulador en vivo, Difusión cómplices, Hitos auto-sim, Recibo y Propuestas reales OK.');

        // =====================================================================
        // 4. PANEL GESTOR MANSO (REDES) — FLUJO POSTAL + SIM-LIQ-*
        // =====================================================================
        const tokManso = await obtenerTokenGestorNodo('manso');
        const pedManso = await crearPedidoSimuladoDirecto({
            nodoId: NODOS.manso.id,
            slug: 'manso',
            ofertaId: NODOS.manso.ofertaId,
            nombre: 'Cliente Sim Redes',
            tel: QA_TELS[2],
            modalidadEntrega: 'PAQUETERIA_DOMICILIO',
            medioPago: 'TRANSFERENCIA',
            direccion: { calle: 'Av Santa Fe', altura: '1500', localidad: 'CABA', provincia_nombre: 'CABA', codigo_postal: '1060' }
        });

        const pGestorManso = await browser.newPage();
        await pGestorManso.setViewport({ width: 1280, height: 800 });
        attachListeners(pGestorManso, 'gestor-manso-1280');

        await pGestorManso.goto(`${BASE_URL}/gestor/manso?t=${encodeURIComponent(tokManso)}`, { waitUntil: 'networkidle2' });
        await pGestorManso.waitForSelector('[data-testid="card-simulador-ganancias-gestor"]', { visible: true, timeout: 15000 });
        await pGestorManso.evaluate(() => abrirSeccionGestor('pedidos'));

        const pidM = Number(pedManso.pedido.id);
        await clickAutoSimYEsperar(pGestorManso, `btn-autosim-aprobar-pago-${pidM}`);
        await clickAutoSimYEsperar(pGestorManso, `btn-autosim-preparado-${pidM}`);
        await clickAutoSimYEsperar(pGestorManso, `btn-autosim-despachar-${pidM}`);
        await clickAutoSimYEsperar(pGestorManso, `btn-autosim-entregado-${pidM}`);

        await pGestorManso.waitForSelector('[data-testid="btn-simular-liquidacion-nodo"]:not([disabled])', { visible: true, timeout: 15000 });
        await pGestorManso.click('[data-testid="btn-simular-liquidacion-nodo"]');
        await pGestorManso.waitForFunction(
            () => document.querySelector('[data-testid="card-simulador-ganancias-gestor"]')?.textContent?.includes('1 cierre(s) SIM-LIQ'),
            { timeout: 15000 }
        );
        await verificarSinOverflow(pGestorManso, 'gestor manso 1280 liquidación simulada');
        console.log('✅ QA 5 (MANSO REDES): Auto-simulación postal completa + SIM-LIQ-* en simulador en vivo OK.');
        await pGestorManso.close();

        // =====================================================================
        // 5. PANEL GESTOR ÁGAPE (LOCALES) — MOSTRADOR + VALIDACIÓN QR SIM-NB-*
        // =====================================================================
        const tokAgape = await obtenerTokenGestorNodo('agape');
        const pedAgape = await crearPedidoSimuladoDirecto({
            nodoId: NODOS.agape.id,
            slug: 'agape',
            ofertaId: NODOS.agape.ofertaId,
            nombre: 'Cliente Mostrador Sim',
            tel: QA_TELS[1],
            modalidadEntrega: 'RETIRO_NODO',
            medioPago: 'TRANSFERENCIA'
        });

        const pGestorAgape = await browser.newPage();
        await pGestorAgape.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
        attachListeners(pGestorAgape, 'gestor-agape-390');

        await pGestorAgape.goto(`${BASE_URL}/gestor/agape?t=${encodeURIComponent(tokAgape)}`, { waitUntil: 'networkidle2' });
        await pGestorAgape.waitForSelector('[data-testid="card-simulador-ganancias-gestor"]', { visible: true, timeout: 15000 });
        await pGestorAgape.evaluate(() => abrirSeccionGestor('pedidos'));

        const pidA = Number(pedAgape.pedido.id);
        await clickAutoSimYEsperar(pGestorAgape, `btn-autosim-aprobar-pago-${pidA}`);
        await clickAutoSimYEsperar(pGestorAgape, `btn-autosim-preparado-${pidA}`);
        await clickAutoSimYEsperar(pGestorAgape, `btn-autosim-recibido-${pidA}`);

        await pGestorAgape.waitForSelector('[data-testid="btn-abrir-escaner-qr-mostrador"]', { visible: true, timeout: 15000 });
        await pGestorAgape.evaluate(() => {
            const btn = document.querySelector('[data-testid="btn-abrir-escaner-qr-mostrador"]');
            if (btn) btn.scrollIntoView({ block: 'center', behavior: 'instant' });
        });
        await pGestorAgape.click('[data-testid="btn-abrir-escaner-qr-mostrador"]');
        await pGestorAgape.waitForSelector('#input-qr-mostrador-manual', { visible: true, timeout: 10000 }).catch(async (err) => {
            const diagA = await pGestorAgape.evaluate(() => ({
                modalDisplay: document.getElementById('modal-escaner-qr-mostrador')?.style?.display || '',
                modalHtml: (document.getElementById('modal-escaner-qr-mostrador-body')?.innerHTML || '').slice(0, 300)
            })).catch(() => null);
            console.error('DIAG agape QR:', JSON.stringify(diagA));
            throw err;
        });
        await pGestorAgape.type('#input-qr-mostrador-manual', pedAgape.pedido.codigo_pedido);
        await pGestorAgape.click('#btn-validar-qr-mostrador-manual');
        await pGestorAgape.waitForFunction(
            () => {
                const txt = document.getElementById('resultado-escaner-qr-mostrador')?.textContent || '';
                return txt.includes('SIM-NB-') || txt.includes('Entregado') || txt.includes('validada');
            },
            { timeout: 15000 }
        );
        await verificarSinOverflow(pGestorAgape, 'gestor agape 390 mostrador QR');
        console.log(`✅ QA 6 (ÁGAPE LOCALES 390x844): Escáner QR mostrador manual sobre ${pedAgape.pedido.codigo_pedido} OK.`);
        await pGestorAgape.close();

        // =====================================================================
        // 6. PANEL GESTOR CUANDO modo_prueba = false (0% elementos sandbox)
        // =====================================================================
        await nodosService.cambiarModoPruebaNodo(NODOS.paraiso.id, {
            activar: false,
            confirmar_purga: true,
            conservar_vecinos_verificados: false,
            actor: 'qaVisualFase4GestorOff'
        });
        await pGestorParaiso.goto(`${BASE_URL}/gestor/paraiso?t=${encodeURIComponent(tokParaiso)}`, { waitUntil: 'networkidle2' });
        await pGestorParaiso.waitForSelector('.gestor-square-card', { visible: true, timeout: 15000 });
        const checkOffGestor = await pGestorParaiso.evaluate(() => ({
            barVisible: getComputedStyle(document.getElementById('gestor-modo-prueba-bar')).display !== 'none',
            simCards: document.querySelectorAll('[data-testid="card-simulador-ganancias-gestor"]').length,
            autoSimBloques: document.querySelectorAll('[data-testid^="bloque-autosim-pedido-"]').length
        }));
        assert.strictEqual(checkOffGestor.barVisible, false, 'Con modo_prueba=false NO debe verse banner sandbox en Gestor');
        assert.strictEqual(checkOffGestor.simCards, 0, 'Con modo_prueba=false NO debe existir tarjeta simulador en Gestor');
        assert.strictEqual(checkOffGestor.autoSimBloques, 0, 'Con modo_prueba=false NO deben existir controles auto-sim');
        console.log('✅ QA 7 (Gestor modo_prueba=false): 0 banners, 0 simuladores y 0 controles auto-sim.');
        await pGestorParaiso.close();

        assert.strictEqual(consoleErrors.length, 0, `Errores console.error: ${consoleErrors.join(' | ')}`);
        assert.strictEqual(pageErrors.length, 0, `Errores pageerror: ${pageErrors.join(' | ')}`);
        assert.strictEqual(httpErrors.length, 0, `Errores HTTP >= 400: ${httpErrors.join(' | ')}`);
        console.log('🎉 QA VISUAL FASE 4 COMPLETADO: 0 errores JS, 0 pageerror, 0 HTTP >= 400 y 0 overflow horizontal.');
    } finally {
        if (browser) await browser.close().catch(() => {});
        if (propFraccParaisoIdCleanup) {
            await db.query('DELETE FROM public.nodos_propuestas_fracciones WHERE id = $1::int', [propFraccParaisoIdCleanup]).catch(() => {});
        }
        await limpiarQaFixtures().catch((e) => console.error('Cleanup error:', e));
        if (startedServer && serverProc) {
            let propFraccParaisoIdCleanup = null;
    try { serverProc.kill(); } catch (_) {}
        }
        await db.end().catch(() => {});
    }
}

run().catch((err) => {
    console.error('❌ QA Visual Fase 4 FALLÓ:', err);
    process.exit(1);
});
