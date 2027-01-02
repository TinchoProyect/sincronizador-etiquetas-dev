'use strict';

require('dotenv').config();
process.env.DB_NAME = 'etiquetas_pruebas';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const db = require('../src/produccion/config/database');
const nodosBarrialesService = require('../src/produccion/services/nodosBarrialesService');
const { MIGRACION_KEY, MIGRACION_KEY_V2 } = require('../src/produccion/scripts/configurarRecesoInicialParaiso');

const rootDir = path.join(__dirname, '..');

async function run() {
    console.log('\n=== TEST E2E MODO RECESO v2 (2 MODALIDADES + SALTO INTELIGENTE DE ALMANAQUE) ===');

    // Guardar estado previo de Paraíso (1), Pulpha (5) y Ágape (6) para restaurar en finally
    const bakRows = (await db.query(
        `SELECT id, COALESCE(config_receso, '{}'::jsonb) AS config_receso, COALESCE(modo_prueba, false) AS modo_prueba
         FROM public.nodos_maestro
         WHERE id IN (1, 5, 6)
         ORDER BY id`
    )).rows;
    const bakById = new Map(bakRows.map(r => [Number(r.id), r]));
    assert(bakById.has(1) && bakById.has(5) && bakById.has(6), 'Deben existir nodos 1 (Paraíso), 5 (Pulpha) y 6 (Ágape)');

    let pedidoSimuladoCreadoId = null;
    let vecinoSimuladoCreadoId = null;
    let loteCanastoCreadoId = null;
    const telTest = '2216009876';

    try {
        // ------------------------------------------------------------------
        // CASO 1: Paraíso (VECINOS) — Modalidad 1: RECIBIR_PEDIDOS_DIFERIR_ENTREGA
        // Vacaciones 2027-01-01 -> lunes 2027-01-18
        // Primera entrega real: jueves 2027-01-21 (cierre: miércoles 20/01 10:00 hs)
        // ------------------------------------------------------------------
        const portalParaiso = await nodosBarrialesService.obtenerDatosPortalNodo('paraiso', '2027-01-02T14:00:00-03:00');
        assert(Array.isArray(portalParaiso.ofertas_publicadas) && portalParaiso.ofertas_publicadas.length > 0, 'Paraíso debe mostrar el catálogo completo durante el receso');
        const recPar = portalParaiso.nodo?.receso_tienda;
        assert(recPar, 'Debe devolver nodo.receso_tienda');
        assert.strictEqual(recPar.en_receso_ahora, true, 'Paraíso el 2/1/2027 debe estar en_receso_ahora = true');
        assert.strictEqual(recPar.modo_operacion, 'RECIBIR_PEDIDOS_DIFERIR_ENTREGA', 'Paraíso debe estar en RECIBIR_PEDIDOS_DIFERIR_ENTREGA');
        assert.strictEqual(recPar.permite_comprar_en_receso, true, 'Paraíso debe permitir comprar durante el receso');
        assert.strictEqual(recPar.bloquea_pedidos_ahora, false, 'Paraíso NO debe bloquear pedidos en Modalidad 1');
        assert.strictEqual(recPar.tipo_servicio_nodo, 'REPARTO_DOMICILIO');
        assert.strictEqual(recPar.reapertura_larga, 'lunes 18 de enero');
        assert.strictEqual(recPar.primera_entrega_iso, '2027-01-21', `Esperaba primera_entrega_iso='2027-01-21', obtuvo '${recPar.primera_entrega_iso}'`);
        assert.strictEqual(recPar.primera_entrega_larga, 'jueves 21 de enero');
        assert(recPar.cierre_primera_entrega_label.includes('miércoles 20 de enero') && recPar.cierre_primera_entrega_label.includes('10:00'), `Cierre inesperado: ${recPar.cierre_primera_entrega_label}`);
        assert(recPar.mensaje_catalogo.includes('jueves 21 de enero') && recPar.mensaje_catalogo.includes('miércoles 20 de enero'), `Mensaje catálogo inesperado: ${recPar.mensaje_catalogo}`);
        assert.strictEqual(portalParaiso.proxima_entrega?.asignada?.fecha_entrega_iso, '2027-01-21', 'proxima_entrega.asignada debe saltar 07/01 y 14/01 hasta 21/01');

        // Crear pedido simulado en Paraíso durante el receso (10/01/2027) -> debe PERMITIR y agendar al 21/01
        await db.query('UPDATE public.nodos_maestro SET modo_prueba = true WHERE id = 1');
        const ofertaSample = portalParaiso.ofertas_publicadas[0];
        const resPed = await nodosBarrialesService.crearPedidoVecinoTienda('paraiso', {
            vecino_nombre: 'Vecino Test Receso',
            vecino_telefono: telTest,
            modalidad_entrega: 'ENVIO_BARRIAL',
            domicilio_calle: 'Calle 50',
            domicilio_altura: '1234',
            latitud: -34.9205,
            longitud: -57.9536,
            permitir_fuera_zona: true,
            medio_pago: 'TRANSFERENCIA',
            items: [{ oferta_id: ofertaSample.oferta_id, cantidad: 1 }],
            fecha_hora_simulada: '2027-01-10T15:00:00-03:00',
            _gestor_asistido: { actor: 'TEST_RECESO_E2E', esAdminLamda: true }
        });
        assert(resPed && resPed.pedido && resPed.pedido.id, 'Debe crear el pedido simulado en Modalidad 1');
        pedidoSimuladoCreadoId = Number(resPed.pedido.id);
        vecinoSimuladoCreadoId = Number(resPed.pedido.vecino_id || 0) || null;
        loteCanastoCreadoId = Number(resPed.pedido.lote_canasto_id || 0) || null;

        const fechaCompIso = new Date(resPed.pedido.fecha_entrega_comprometida).toISOString().slice(0, 10);
        assert.strictEqual(fechaCompIso, '2027-01-21', `El pedido debe agendarse al 2027-01-21, obtuvo ${fechaCompIso}`);
        const corteDate = new Date(resPed.pedido.fecha_corte_ciclo_at);
        const corteAr = corteDate.toLocaleDateString('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' });
        assert.strictEqual(corteAr, '2027-01-20', `El corte del pedido debe ser 2027-01-20, obtuvo ${corteAr}`);
        await db.query('UPDATE public.nodos_maestro SET modo_prueba = $1 WHERE id = 1', [Boolean(bakById.get(1).modo_prueba)]);
        console.log(`✅ CASO 1 OK: Paraíso en Modalidad 1 permite pedir durante receso; primera entrega ${recPar.primera_entrega_larga} (cierre ${recPar.cierre_primera_entrega_label}); pedido ${resPed.pedido.codigo_pedido} agendado al ${fechaCompIso}.`);

        // ------------------------------------------------------------------
        // CASO 2: Reapertura automática lunes 18 de enero 2027 00:05 hs
        // El cartel de vacaciones se apaga solo y la entrega sigue siendo 21/01 sin saltos
        // ------------------------------------------------------------------
        const portalParaiso18 = await nodosBarrialesService.obtenerDatosPortalNodo('paraiso', '2027-01-18T00:05:00-03:00');
        assert.strictEqual(portalParaiso18.nodo.receso_tienda.en_receso_ahora, false, 'El lunes 18/01 el receso debe finalizar automáticamente');
        assert.strictEqual(portalParaiso18.nodo.receso_tienda.finalizado_automatico, true);
        assert.strictEqual(portalParaiso18.proxima_entrega?.asignada?.fecha_entrega_iso, '2027-01-21', 'El lunes 18/01 debe continuar apuntando al jueves 21/01');
        console.log('✅ CASO 2 OK: Reapertura automática el lunes 18/01 a las 00:05 hs manteniendo continuidad al jueves 21/01.');

        // ------------------------------------------------------------------
        // CASO 3: Modalidad 2 (PAUSAR_PEDIDOS) + Punto de retiro (LOCALES: Ágape) + validaciones + sellos v1/v2
        // ------------------------------------------------------------------
        // 3a. Modalidad 2 en Paraíso bloquea con HTTP 409 TIENDA_EN_RECESO
        await nodosBarrialesService.actualizarConfigRecesoNodo(1, {
            activo: true,
            modo_operacion: 'PAUSAR_PEDIDOS',
            motivo_tipo: 'VACACIONES',
            fecha_inicio: '2027-01-01',
            fecha_reapertura: '2027-01-18'
        });
        let bloqueado = false;
        let statusRecibido = 0;
        let codeRecibido = '';
        try {
            await nodosBarrialesService.crearPedidoVecinoTienda('paraiso', {
                vecino_nombre: 'Test Vecino Bloqueado',
                vecino_telefono: '2215551234',
                items: [{ oferta_id: ofertaSample.oferta_id, cantidad: 1 }],
                fecha_hora_simulada: '2027-01-10T15:00:00-03:00'
            });
        } catch (err) {
            bloqueado = true;
            statusRecibido = err.statusCode || 0;
            codeRecibido = err.code || '';
        }
        assert.strictEqual(bloqueado, true, 'PAUSAR_PEDIDOS debe bloquear pedidos durante el receso');
        assert.strictEqual(statusRecibido, 409);
        assert.strictEqual(codeRecibido, 'TIENDA_EN_RECESO');
        // Restaurar Paraíso a su config v2 enseguida
        await db.query(
            'UPDATE public.nodos_maestro SET config_receso = $1::jsonb, updated_at = NOW() WHERE id = 1',
            [JSON.stringify(bakById.get(1).config_receso || {})]
        );

        // 3b. Nodo LOCALES (#6 Ágape: corta Martes 22:00 -> entrega Jueves) en Modalidad 1
        await nodosBarrialesService.actualizarConfigRecesoNodo(6, {
            activo: true,
            modo_operacion: 'RECIBIR_PEDIDOS_DIFERIR_ENTREGA',
            motivo_tipo: 'VACACIONES',
            fecha_inicio: '2027-01-01',
            fecha_reapertura: '2027-01-18'
        });
        const portalAgape = await nodosBarrialesService.obtenerDatosPortalNodo('agape', '2027-01-02T14:00:00-03:00');
        const recAgape = portalAgape.nodo.receso_tienda;
        assert.strictEqual(recAgape.tipo_servicio_nodo, 'PUNTO_RETIRO');
        assert.strictEqual(recAgape.primera_entrega_iso, '2027-01-21');
        assert(recAgape.mensaje_catalogo.toLowerCase().includes('retirar en el local'), `Mensaje de punto de retiro debe mencionar retiro en local: ${recAgape.mensaje_catalogo}`);

        // 3c. Pulpha: receso futuro, motivo OTRO, validaciones HTTP 400 y desactivación
        const ref = await nodosBarrialesService.actualizarConfigRecesoNodo(5, {
            activo: true,
            modo_operacion: 'PAUSAR_PEDIDOS',
            motivo_tipo: 'REFORMAS_INVENTARIO',
            fecha_inicio: '2027-03-01',
            fecha_reapertura: '2027-03-05',
            mensaje_personalizado: 'Estamos renovando el local.'
        });
        assert.strictEqual(ref.receso_tienda.programado_futuro, true);
        assert.strictEqual(ref.receso_tienda.en_receso_ahora, false);

        let invalidoStatus = 0;
        try {
            await nodosBarrialesService.actualizarConfigRecesoNodo(5, {
                activo: true,
                motivo_tipo: 'VACACIONES',
                fecha_inicio: '2027-02-10',
                fecha_reapertura: '2027-02-05'
            });
        } catch (err) {
            invalidoStatus = err.statusCode || 0;
        }
        assert.strictEqual(invalidoStatus, 400);

        const off = await nodosBarrialesService.actualizarConfigRecesoNodo(5, { activo: false });
        assert.strictEqual(off.receso_tienda.en_receso_ahora, false);

        // 3d. Sellos v1 y v2 presentes en nodos_configuracion_canal
        const sellosRes = await db.query(
            `SELECT migraciones_puntuales_aplicadas ->> $1 AS v1,
                    migraciones_puntuales_aplicadas ->> $2 AS v2
             FROM public.nodos_configuracion_canal
             WHERE id = 1`,
            [MIGRACION_KEY, MIGRACION_KEY_V2]
        );
        assert(sellosRes.rows[0]?.v1, `Falta sello ${MIGRACION_KEY}`);
        assert(sellosRes.rows[0]?.v2, `Falta sello ${MIGRACION_KEY_V2}`);
        console.log('✅ CASO 3 OK: Modalidad 2 bloquea HTTP 409, Ágape (LOCALES) habla de retiro en local, validaciones HTTP 400 y sellos v1/v2 OK.');

        // ------------------------------------------------------------------
        // CASO 4: Frontend VM — nodo-tienda-vecino.html y nodo-panel-gestor.html
        // ------------------------------------------------------------------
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

        const tiendaHtml = fs.readFileSync(path.join(rootDir, 'src/produccion/pages/nodo-tienda-vecino.html'), 'utf8');
        const tiendaMainScript = [...tiendaHtml.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)].map(m => m[1]).sort((a, b) => b.length - a.length)[0];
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

        const prodSampleId = Number(ofertaSample.oferta_id);
        // 4a. Modalidad 1 en Paraíso: banner visible + SÍ deja agregar al carrito + fraseo correcto >= 14 días
        vm.runInContext(`
            STATE.nodo = {
              id: 1, slug: 'paraiso', nombre_marca: 'Paraíso',
              permitir_envio_barrial: true, permitir_retiro_nodo: false,
              config_receso: ${JSON.stringify(portalParaiso.nodo.config_receso)},
              receso_tienda: ${JSON.stringify(portalParaiso.nodo.receso_tienda)}
            };
            STATE.proximaEntrega = ${JSON.stringify(portalParaiso.proxima_entrega)};
            STATE.productos = [{ oferta_id: ${prodSampleId}, sku_nodo: 'BF24X50', nombre_publico: 'BARRA Flor 24 x 50g', precio_venta_vecino: 49722 }];
            STATE.carrito = {};
            renderizarBannerRecesoTienda();
            actualizarTickRelojCierreTienda(${Date.parse('2027-01-02T14:00:00-03:00')});
            modificarCarrito(${prodSampleId}, 1);
        `, tiendaSandbox);

        const bannerEl = getTiendaEl('tienda-receso-banner');
        const pillTxtEl = getTiendaEl('cierre-vivo-texto');
        const modalEl = getTiendaEl('receso-tienda-modal');
        assert.strictEqual(bannerEl.style.display, 'block');
        assert(bannerEl.innerHTML.includes('jueves 21 de enero') && bannerEl.innerHTML.includes('Carrito habilitado'));
        assert(pillTxtEl.textContent.includes('21/01'), `Pill debe mostrar 21/01, obtuvo '${pillTxtEl.textContent}'`);
        assert.strictEqual(modalEl.classList.contains('open'), false, 'Modal de bloqueo NO debe abrirse en Modalidad 1');
        const carritoMod1 = vm.runInContext(`STATE.carrito[${prodSampleId}]`, tiendaSandbox);
        assert.strictEqual(carritoMod1, 1, 'En Modalidad 1 SÍ debe permitir agregar al carrito');

        const frase21 = vm.runInContext(
            `formatearEntregaHumanaTienda(${JSON.stringify(portalParaiso.proxima_entrega.asignada)}, ${Date.parse('2027-01-02T14:00:00-03:00')}, { capitalizar: true }).frase`,
            tiendaSandbox
        );
        assert(!frase21.toLowerCase().includes('semana que viene'), `No debe decir 'semana que viene' cuando faltan 19 días: '${frase21}'`);
        assert(frase21.toLowerCase().includes('jueves 21'), `Debe mencionar 'jueves 21': '${frase21}'`);

        // 4b. Modalidad 2 (PAUSAR_PEDIDOS): bloquea agregar al carrito y abre modal
        const recesoPausadoMock = {
            ...portalParaiso.nodo.receso_tienda,
            config: { ...portalParaiso.nodo.config_receso, modo_operacion: 'PAUSAR_PEDIDOS' },
            modo_operacion: 'PAUSAR_PEDIDOS',
            permite_comprar_en_receso: false,
            bloquea_pedidos_ahora: true,
            mensaje_intento_compra: 'A partir del lunes 18 de enero vas a poder hacer pedidos.'
        };
        vm.runInContext(`
            STATE.nodo.receso_tienda = ${JSON.stringify(recesoPausadoMock)};
            STATE.carrito = {};
            modificarCarrito(${prodSampleId}, 1);
        `, tiendaSandbox);
        assert.strictEqual(modalEl.classList.contains('open'), true, 'En Modalidad 2 debe abrir modal de pausa');
        assert.strictEqual(vm.runInContext('Object.keys(STATE.carrito).length', tiendaSandbox), 0);

        // 4c. Panel Gestor renderiza las 2 modalidades y la vista previa calcula jue 21/01 y mié 20/01 10:00 hs
        const gestorHtml = fs.readFileSync(path.join(rootDir, 'src/produccion/pages/nodo-panel-gestor.html'), 'utf8');
        const gestorMainScript = [...gestorHtml.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)].map(m => m[1]).sort((a, b) => b.length - a.length)[0];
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
            GSTATE.nodo = {
              id: 1, slug: 'paraiso', nombre_marca: 'Paraíso',
              permitir_envio_barrial: true, permitir_retiro_nodo: false,
              config_ventanas_corte: ${JSON.stringify(portalParaiso.nodo.config_ventanas_corte)},
              config_receso: ${JSON.stringify(portalParaiso.nodo.config_receso)},
              receso_tienda: ${JSON.stringify(portalParaiso.nodo.receso_tienda)}
            };
            renderSeccionRecesoGestor();
        `, gestorSandbox);
        assert(recesoFormHtml.includes('cfg-receso-modo-diferir') && recesoFormHtml.includes('cfg-receso-modo-pausar'), 'Formulario del gestor debe mostrar las 2 modalidades');
        const previewCalc = vm.runInContext(`_calcularPrimeraEntregaPostRecesoPreviewGestor('2027-01-18', GSTATE.nodo)`, gestorSandbox);
        assert.strictEqual(previewCalc.iso_entrega, '2027-01-21');
        assert.strictEqual(previewCalc.entrega_larga, 'jueves 21 de enero');
        assert.strictEqual(previewCalc.cierre_largo, 'miércoles 20 de enero a las 10:00 hs');
        console.log(`✅ CASO 4 OK: Tienda pública (Mod1 habilita carrito + frase '${frase21}' + Mod2 bloquea con modal) y Panel Gestor (2 modalidades + preview '${previewCalc.entrega_larga}' / cierre '${previewCalc.cierre_largo}') verificados.`);

        console.log('\n🎉 TODOS LOS TESTS E2E DE MODO RECESO v2 PASARON OK.');
    } finally {
        // Limpiar registros de prueba creados durante Caso 1
        if (pedidoSimuladoCreadoId) {
            await db.query('DELETE FROM public.nodos_pedidos_eventos_tracking WHERE pedido_id = $1', [pedidoSimuladoCreadoId]).catch(() => {});
            await db.query('DELETE FROM public.nodos_pedidos_items WHERE pedido_id = $1', [pedidoSimuladoCreadoId]).catch(() => {});
            await db.query('DELETE FROM public.nodos_vecinos_movimientos_cc WHERE pedido_vecino_id = $1', [pedidoSimuladoCreadoId]).catch(() => {});
            await db.query('DELETE FROM public.nodos_movimientos_cta_cte WHERE pedido_vecino_id = $1', [pedidoSimuladoCreadoId]).catch(() => {});
            await db.query('DELETE FROM public.nodos_pedidos_vecinos WHERE id = $1', [pedidoSimuladoCreadoId]).catch(() => {});
        }
        if (vecinoSimuladoCreadoId) {
            await db.query('DELETE FROM public.nodos_vecinos_domicilios WHERE vecino_id = $1', [vecinoSimuladoCreadoId]).catch(() => {});
            await db.query('DELETE FROM public.nodos_vecinos WHERE id = $1 AND telefono_normalizado = $2', [vecinoSimuladoCreadoId, telTest]).catch(() => {});
        }
        if (loteCanastoCreadoId) {
            const cnt = await db.query('SELECT COUNT(*)::int AS c FROM public.nodos_pedidos_vecinos WHERE lote_canasto_id = $1', [loteCanastoCreadoId]).catch(() => ({ rows: [{ c: 1 }] }));
            if (cnt.rows[0]?.c === 0) {
                await db.query('DELETE FROM public.nodos_lotes_canasto WHERE id = $1', [loteCanastoCreadoId]).catch(() => {});
            }
        }
        // Restaurar configuración original de los 3 nodos tocados
        for (const nid of [1, 5, 6]) {
            const b = bakById.get(nid);
            if (!b) continue;
            await db.query(
                'UPDATE public.nodos_maestro SET config_receso = $1::jsonb, modo_prueba = $2, updated_at = NOW() WHERE id = $3',
                [JSON.stringify(b.config_receso || {}), Boolean(b.modo_prueba), nid]
            );
        }
    }
}

run()
    .then(async () => { await db.end(); process.exit(0); })
    .catch(async (err) => {
        console.error('❌ FALLO TEST E2E RECESO v2:', err);
        try { await db.end(); } catch (_) {}
        process.exit(1);
    });
