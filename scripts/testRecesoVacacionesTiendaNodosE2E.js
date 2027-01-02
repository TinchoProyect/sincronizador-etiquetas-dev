'use strict';

require('dotenv').config();
process.env.DB_NAME = 'etiquetas_pruebas';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const db = require('../src/produccion/config/database');
const nodosBarrialesService = require('../src/produccion/services/nodosBarrialesService');
const { MIGRACION_KEY } = require('../src/produccion/scripts/configurarRecesoInicialParaiso');

const rootDir = path.join(__dirname, '..');

async function run() {
    console.log('\n=== TEST E2E MODO RECESO / VACACIONES + PARAISO (HASTA LUNES 18 ENE) ===');

    // Guardar estado de Pulpha (nodo 5) para Caso 3 y restaurar en finally
    const pulphaBak = (await db.query('SELECT id, COALESCE(config_receso, \'{}\'::jsonb) AS config_receso FROM public.nodos_maestro WHERE id = 5 LIMIT 1')).rows[0];
    assert(pulphaBak, 'Debe existir nodo 5 (Pulpha)');

    try {
        // CASO 1: Paraíso en receso por vacaciones desde 2027-01-01 hasta lunes 2027-01-18
        const portalParaiso = await nodosBarrialesService.obtenerDatosPortalNodo('paraiso', '2027-01-02T14:00:00-03:00');
        assert(Array.isArray(portalParaiso.ofertas_publicadas) && portalParaiso.ofertas_publicadas.length > 0, 'Paraíso debe seguir mostrando el catálogo completo durante el receso');
        const recPar = portalParaiso.nodo?.receso_tienda;
        assert(recPar, 'Debe devolver nodo.receso_tienda');
        assert.strictEqual(recPar.en_receso_ahora, true, 'Paraíso el 2/1/2027 debe estar en_receso_ahora = true');
        assert.strictEqual(recPar.reapertura_larga, 'lunes 18 de enero', `Reapertura esperada 'lunes 18 de enero', obtuvo '${recPar.reapertura_larga}'`);
        assert(recPar.mensaje_intento_compra.includes('lunes 18 de enero'), `mensaje_intento_compra debe mencionar 'lunes 18 de enero': ${recPar.mensaje_intento_compra}`);

        // Intentar crear un pedido en Paraíso el 10/1/2027 -> debe bloquearse con 409 TIENDA_EN_RECESO
        let bloqueado = false;
        let statusRecibido = 0;
        let codeRecibido = '';
        try {
            await nodosBarrialesService.crearPedidoVecinoTienda('paraiso', {
                vecino_nombre: 'Test Vecino',
                vecino_telefono: '2215551234',
                items: [{ oferta_id: portalParaiso.ofertas_publicadas[0].oferta_id, cantidad: 1 }],
                fecha_hora_simulada: '2027-01-10T15:00:00-03:00'
            });
        } catch (err) {
            bloqueado = true;
            statusRecibido = err.statusCode || 0;
            codeRecibido = err.code || '';
        }
        assert.strictEqual(bloqueado, true, 'crearPedidoVecino debe bloquear pedidos durante el receso');
        assert.strictEqual(statusRecibido, 409, `Debe responder HTTP 409, obtuvo ${statusRecibido}`);
        assert.strictEqual(codeRecibido, 'TIENDA_EN_RECESO', `Debe responder code TIENDA_EN_RECESO, obtuvo ${codeRecibido}`);
        console.log(`✅ CASO 1 OK: Paraíso visible (${portalParaiso.ofertas_publicadas.length} productos), en receso hasta '${recPar.reapertura_larga}', pedido bloqueado con HTTP 409 TIENDA_EN_RECESO.`);

        // CASO 2: Reapertura automática el lunes 18 de enero de 2027 a las 00:05
        const portalParaiso18 = await nodosBarrialesService.obtenerDatosPortalNodo('paraiso', '2027-01-18T00:05:00-03:00');
        assert.strictEqual(portalParaiso18.nodo.receso_tienda.en_receso_ahora, false, 'El lunes 18/01/2027 la tienda debe reabrir automáticamente');
        assert.strictEqual(portalParaiso18.nodo.receso_tienda.finalizado_automatico, true, 'Debe marcar finalizado_automatico = true');
        console.log('✅ CASO 2 OK: Reapertura automática verificada el lunes 18 de enero a las 00:05 hs.');

        // CASO 3: Autogestión en otro Nodo (Pulpha) con distintos motivos, receso futuro y validaciones
        const ref = await nodosBarrialesService.actualizarConfigRecesoNodo(5, {
            activo: true,
            motivo_tipo: 'REFORMAS_INVENTARIO',
            fecha_inicio: '2027-03-01',
            fecha_reapertura: '2027-03-05',
            mensaje_personalizado: 'Estamos renovando el local.'
        });
        assert.strictEqual(ref.receso_tienda.motivo_label, 'Mejoras e inventario');
        assert.strictEqual(ref.receso_tienda.programado_futuro, true, 'Receso futuro debe quedar programado_futuro = true');
        assert.strictEqual(ref.receso_tienda.en_receso_ahora, false, 'Receso futuro no debe frenar compras hoy');

        const otro = await nodosBarrialesService.actualizarConfigRecesoNodo(5, {
            activo: true,
            motivo_tipo: 'OTRO',
            motivo_personalizado: 'Mudanza de local',
            fecha_inicio: '2027-01-01',
            fecha_reapertura: '2027-01-12'
        });
        assert.strictEqual(otro.receso_tienda.en_receso_ahora, true);
        assert(otro.receso_tienda.titulo_banner.includes('Mudanza de local'), `Título debe incluir motivo personalizado: ${otro.receso_tienda.titulo_banner}`);

        // Validación fecha_reapertura <= fecha_inicio -> HTTP 400
        let invalidoRechazado = false;
        let invalidoStatus = 0;
        try {
            await nodosBarrialesService.actualizarConfigRecesoNodo(5, {
                activo: true,
                motivo_tipo: 'VACACIONES',
                fecha_inicio: '2027-02-10',
                fecha_reapertura: '2027-02-05'
            });
        } catch (err) {
            invalidoRechazado = true;
            invalidoStatus = err.statusCode || 0;
        }
        assert.strictEqual(invalidoRechazado, true, 'Debe rechazar fecha_reapertura <= fecha_inicio');
        assert.strictEqual(invalidoStatus, 400, `Debe devolver HTTP 400, obtuvo ${invalidoStatus}`);

        // Validación OTRO sin detalle -> HTTP 400
        let otroVacioRechazado = false;
        try {
            await nodosBarrialesService.actualizarConfigRecesoNodo(5, {
                activo: true,
                motivo_tipo: 'OTRO',
                motivo_personalizado: '',
                fecha_inicio: '2027-02-01',
                fecha_reapertura: '2027-02-05'
            });
        } catch (err) {
            otroVacioRechazado = err.statusCode === 400;
        }
        assert.strictEqual(otroVacioRechazado, true, 'Debe exigir detalle cuando motivo_tipo === OTRO');

        // Desactivar manualmente
        const off = await nodosBarrialesService.actualizarConfigRecesoNodo(5, { activo: false });
        assert.strictEqual(off.receso_tienda.en_receso_ahora, false);
        assert.strictEqual(off.receso_tienda.activo_config, false);

        // Sello único en nodos_configuracion_canal
        const selloRes = await db.query(
            'SELECT migraciones_puntuales_aplicadas ->> $1 AS ts FROM public.nodos_configuracion_canal WHERE id = 1',
            [MIGRACION_KEY]
        );
        assert(selloRes.rows[0]?.ts, `Debe existir el sello ${MIGRACION_KEY} en nodos_configuracion_canal`);
        console.log('✅ CASO 3 OK: Autogestión universal, motivos múltiples, receso futuro, validaciones HTTP 400 y sello único OK.');

        // CASO 4a: UI nodo-tienda-vecino.html en VM (banner visible, bloqueo de compra con modal, reapertura automática)
        const tiendaHtml = fs.readFileSync(path.join(rootDir, 'src/produccion/pages/nodo-tienda-vecino.html'), 'utf8');
        const tiendaScripts = [...tiendaHtml.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)];
        const tiendaMainScript = tiendaScripts.map(m => m[1]).sort((a, b) => b.length - a.length)[0];

        const makeClassList = () => {
            const s = new Set();
            return {
                add: (c) => s.add(c),
                remove: (c) => s.delete(c),
                toggle: (c, f) => { if (f === true) s.add(c); else if (f === false) s.delete(c); else if (s.has(c)) s.delete(c); else s.add(c); },
                contains: (c) => s.has(c)
            };
        };
        const mkEl = (id = '') => ({
            id, tagName: 'DIV', value: '', innerHTML: '', textContent: '', style: {}, dataset: {},
            classList: makeClassList(),
            setAttribute() {}, getAttribute() { return null; }, addEventListener() {},
            appendChild() {}, removeChild() {}, querySelector() { return null; }, querySelectorAll() { return []; },
            closest() { return null; }, scrollIntoView() {}
        });
        const tiendaEls = new Map();
        const getTiendaEl = (id) => {
            if (!tiendaEls.has(id)) tiendaEls.set(id, mkEl(id));
            return tiendaEls.get(id);
        };
        const tiendaSandbox = {
            console,
            document: {
                body: mkEl('body'), head: mkEl('head'), documentElement: mkEl('html'),
                getElementById: (id) => getTiendaEl(id),
                querySelector: () => mkEl(),
                querySelectorAll: () => [],
                createElement: () => mkEl(),
                addEventListener() {}
            },
            window: {
                location: { origin: 'https://logistica.lamdaser.com', pathname: '/tienda/paraiso', search: '', hash: '' },
                history: { pushState() {}, replaceState() {} },
                addEventListener() {}, scrollTo() {},
                matchMedia: () => ({ matches: false, addEventListener() {} })
            },
            navigator: { userAgent: 'Mozilla/5.0' },
            localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
            sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} },
            setTimeout: () => 0, clearTimeout() {}, setInterval: () => 0, clearInterval() {},
            fetch: async () => ({ ok: true, status: 200, text: async () => '{}' }),
            URLSearchParams, encodeURIComponent, decodeURIComponent, Intl, Math, Number, String, Boolean,
            Array, Object, Map, Set, Date, JSON, RegExp, parseInt, parseFloat, isNaN, isFinite
        };
        tiendaSandbox.window.document = tiendaSandbox.document;
        vm.createContext(tiendaSandbox);
        vm.runInContext(tiendaMainScript, tiendaSandbox);

        const recesoActivoJson = JSON.stringify(portalParaiso.nodo.receso_tienda);
        const recesoReabiertoJson = JSON.stringify(portalParaiso18.nodo.receso_tienda);
        const prodSampleId = Number(portalParaiso.ofertas_publicadas[0].oferta_id);

        vm.runInContext(`
            STATE.nodo = {
              id: 1, slug: 'paraiso', nombre_marca: 'Paraíso',
              config_receso: ${JSON.stringify(portalParaiso.nodo.config_receso)},
              receso_tienda: ${recesoActivoJson}
            };
            STATE.productos = [{ oferta_id: ${prodSampleId}, sku_nodo: 'BF24X50', nombre_publico: 'BARRA Flor 24 x 50g', precio_venta_vecino: 49722 }];
            STATE.carrito = {};
            renderizarBannerRecesoTienda();
            modificarCarrito(${prodSampleId}, 1);
        `, tiendaSandbox);

        const bannerEl = getTiendaEl('tienda-receso-banner');
        const modalEl = getTiendaEl('receso-tienda-modal');
        const modalCardEl = getTiendaEl('receso-tienda-modal-content');
        assert.strictEqual(bannerEl.style.display, 'block', 'Banner de receso debe mostrarse en el catálogo');
        assert(bannerEl.innerHTML.includes('lunes 18 de enero'), 'Banner debe indicar lunes 18 de enero');
        assert.strictEqual(modalEl.classList.contains('open'), true, 'Al intentar sumar al carrito debe abrirse el modal de receso');
        assert(modalCardEl.innerHTML.includes('lunes 18 de enero'), 'Modal debe avisar que a partir del lunes 18 de enero se pueden hacer pedidos');
        const carritoEnReceso = vm.runInContext('Object.keys(STATE.carrito).length', tiendaSandbox);
        assert.strictEqual(carritoEnReceso, 0, 'No debe agregar productos al carrito mientras está en receso');

        // Al simular reapertura automática del lunes 18, permite comprar normalmente
        vm.runInContext(`
            STATE.nodo.receso_tienda = ${recesoReabiertoJson};
            renderizarBannerRecesoTienda();
            cerrarModalAvisoRecesoTienda();
            modificarCarrito(${prodSampleId}, 1);
        `, tiendaSandbox);
        assert.strictEqual(bannerEl.style.display, 'none', 'Banner debe ocultarse el 18/01');
        const carritoPost = vm.runInContext(`STATE.carrito[${prodSampleId}]`, tiendaSandbox);
        assert.strictEqual(carritoPost, 1, 'El 18/01 debe volver a agregar al carrito normalmente');

        // CASO 4b: UI nodo-panel-gestor.html contiene menú y formulario de receso
        const gestorHtml = fs.readFileSync(path.join(rootDir, 'src/produccion/pages/nodo-panel-gestor.html'), 'utf8');
        assert(gestorHtml.includes('data-testid="menu-item-receso"'), 'Panel gestor debe incluir ítem de menú Receso o vacaciones');
        const gestorScripts = [...gestorHtml.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)];
        const gestorMainScript = gestorScripts.map(m => m[1]).sort((a, b) => b.length - a.length)[0];
        const gestorEls = new Map();
        const getGestorEl = (id) => {
            if (!gestorEls.has(id)) gestorEls.set(id, mkEl(id));
            return gestorEls.get(id);
        };
        const gestorSandbox = {
            console,
            document: {
                body: mkEl('body'), head: mkEl('head'),
                getElementById: (id) => getGestorEl(id),
                querySelector: () => mkEl(), querySelectorAll: () => [],
                createElement: () => mkEl(), addEventListener() {}
            },
            window: {
                location: { origin: 'https://logistica.lamdaser.com', pathname: '/gestor/paraiso', search: '', hash: '' },
                history: { pushState() {}, replaceState() {} },
                addEventListener() {}, scrollTo() {}, matchMedia: () => ({ matches: false, addEventListener() {} })
            },
            navigator: { userAgent: 'Mozilla/5.0' },
            localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
            sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} },
            setTimeout: () => 0, clearTimeout() {}, setInterval: () => 0, clearInterval() {},
            fetch: async () => ({ ok: true, status: 200, text: async () => '{}' }),
            URLSearchParams, encodeURIComponent, decodeURIComponent, Intl, Math, Number, String, Boolean,
            Array, Object, Map, Set, Date, JSON, RegExp, parseInt, parseFloat, isNaN, isFinite
        };
        gestorSandbox.window.document = gestorSandbox.document;
        vm.createContext(gestorSandbox);
        vm.runInContext(gestorMainScript, gestorSandbox);
        const recesoFormHtml = vm.runInContext(`
            GSTATE.nodo = { id: 1, slug: 'paraiso', nombre_marca: 'Paraíso', config_receso: ${JSON.stringify(portalParaiso.nodo.config_receso)}, receso_tienda: ${recesoActivoJson} };
            renderSeccionRecesoGestor();
        `, gestorSandbox);
        assert(recesoFormHtml.includes('cfg-receso-activo') && recesoFormHtml.includes('cfg-receso-motivo') && recesoFormHtml.includes('cfg-receso-reapertura') && recesoFormHtml.includes('cfg-receso-preview'), 'Formulario de receso del gestor debe renderizar todos los controles y vista previa');
        console.log('✅ CASO 4 OK: Tienda pública (banner + modal de receso + reapertura) y Panel Gestor verificados.');

        console.log('\n🎉 TODOS LOS TESTS E2E DE MODO RECESO / VACACIONES PASARON OK.');
    } finally {
        await db.query(
            'UPDATE public.nodos_maestro SET config_receso = $1::jsonb, updated_at = NOW() WHERE id = 5',
            [JSON.stringify(pulphaBak.config_receso || {})]
        );
    }
}

run()
    .then(async () => { await db.end(); process.exit(0); })
    .catch(async (err) => {
        console.error('❌ FALLO TEST E2E RECESO:', err);
        try { await db.end(); } catch (_) {}
        process.exit(1);
    });
