'use strict';

require('dotenv').config();
process.env.DB_NAME = 'etiquetas_pruebas';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const db = require('../src/produccion/config/database');
const costosGrafoService = require('../src/produccion/services/costosGrafoService');
const nodosBarrialesService = require('../src/produccion/services/nodosBarrialesService');
const { recalcularOfertaSimbioticaPorcentaje } = require('../src/produccion/services/nodosCostosCanonicoService');

const rootDir = path.join(__dirname, '..');

async function run() {
    console.log('\n=== TEST E2E PRECIO FINAL REDONDO + PRECISION 4 DEC + PANEL GESTOR MOBILE ===');

    const pulphaRes = await db.query(`
        SELECT nog.id, nog.nodo_id, nog.articulo_catalogo_id, nog.precio_base_nodo_snapshot,
               nog.margen_gestor_pct, nog.precio_venta_vecino, nog.precio_venta_vecino_anterior,
               nog.ganancia_unitaria_gestor, nog.modo_fijacion_precio, nog.alerta_cambio_costo,
               nog.margen_personalizado, nac.sku_nodo
        FROM public.nodos_ofertas_gestor nog
        JOIN public.nodos_articulos_catalogo nac ON nac.id = nog.articulo_catalogo_id
        WHERE nog.nodo_id = 5
          AND UPPER(BTRIM(nac.sku_nodo)) = 'BF24X50'
        LIMIT 1
    `);
    assert.strictEqual(pulphaRes.rowCount, 1, 'Debe existir oferta BF24X50 en Pulpha (nodo 5)');
    const backup = pulphaRes.rows[0];
    const ofertaId = Number(backup.id);
    const catId = Number(backup.articulo_catalogo_id);
    const base = Math.round(Number(backup.precio_base_nodo_snapshot));
    assert(Math.abs(base - 38845) <= 2, `Base esperada ~$38845 en Pulpha BF24X50, obtuvo $${base}`);

    try {
        // CASO 1a: Fijar exactamente $50.000 en Pulpha BF24X50
        const upd50 = await nodosBarrialesService.actualizarOfertaGestor(ofertaId, { precio_venta_vecino: 50000 });
        assert.strictEqual(Number(upd50.precio_venta_vecino), 50000, `Debe guardar exactamente $50000, obtuvo ${upd50.precio_venta_vecino}`);
        assert.strictEqual(upd50.modo_fijacion_precio, 'PORCENTAJE', 'Debe mantenerse en modo PORCENTAJE simbiótico');
        assert.strictEqual(upd50.alerta_cambio_costo, false, 'No debe encender alerta');
        assert(Math.abs(Number(upd50.margen_gestor_pct) - 28.7167) < 0.01, `Margen esperado ~28.7167%, obtuvo ${upd50.margen_gestor_pct}`);
        assert.strictEqual(Number(upd50.ganancia_unitaria_gestor), 8773, `Ganancia limpia esperada $8773, obtuvo ${upd50.ganancia_unitaria_gestor}`);

        await nodosBarrialesService.recalcularOfertasYCatalogoDesdeCostoUnico(db, {
            nodoIds: [5],
            catalogoIds: [catId],
            actualizarCatalogoReferencia: false
        });
        const check50 = (await db.query('SELECT precio_venta_vecino, margen_gestor_pct, ganancia_unitaria_gestor FROM public.nodos_ofertas_gestor WHERE id = $1', [ofertaId])).rows[0];
        assert.strictEqual(Number(check50.precio_venta_vecino), 50000, `Tras recálculo debe seguir clavado en $50000, obtuvo ${check50.precio_venta_vecino}`);

        const radar50 = await costosGrafoService.obtenerRadarCostos(db, { incluirCatalogoSelectores: false });
        const pendPulpha50 = (radar50.puerta_nodos_estado?.por_nodo || [])
            .filter(n => Number(n.nodo_id) === 5)
            .flatMap(n => n.ofertas || [])
            .filter(o => String(o.sku_nodo || '').toUpperCase() === 'BF24X50');
        assert.strictEqual(pendPulpha50.length, 0, `Radar no debe reportar pendientes para Pulpha BF24X50 en $50000 (encontró ${pendPulpha50.length})`);
        console.log(`✅ CASO 1a OK: $50.000 clavado exacto (${Number(check50.margen_gestor_pct).toFixed(4)}%, ganancia $${check50.ganancia_unitaria_gestor}) + 0 pendientes en Radar.`);

        // CASO 1b: Fijar exactamente $49.999 en Pulpha BF24X50
        const upd49 = await nodosBarrialesService.actualizarOfertaGestor(ofertaId, { precio_venta_vecino: 49999 });
        assert.strictEqual(Number(upd49.precio_venta_vecino), 49999, `Debe guardar exactamente $49999, obtuvo ${upd49.precio_venta_vecino}`);
        await nodosBarrialesService.recalcularOfertasYCatalogoDesdeCostoUnico(db, {
            nodoIds: [5],
            catalogoIds: [catId],
            actualizarCatalogoReferencia: false
        });
        const check49 = (await db.query('SELECT precio_venta_vecino, margen_gestor_pct FROM public.nodos_ofertas_gestor WHERE id = $1', [ofertaId])).rows[0];
        assert.strictEqual(Number(check49.precio_venta_vecino), 49999, `Tras recálculo debe seguir clavado en $49999, obtuvo ${check49.precio_venta_vecino}`);
        const radar49 = await costosGrafoService.obtenerRadarCostos(db, { incluirCatalogoSelectores: false });
        const pendPulpha49 = (radar49.puerta_nodos_estado?.por_nodo || [])
            .filter(n => Number(n.nodo_id) === 5)
            .flatMap(n => n.ofertas || [])
            .filter(o => String(o.sku_nodo || '').toUpperCase() === 'BF24X50');
        assert.strictEqual(pendPulpha49.length, 0, `Radar no debe reportar pendientes para Pulpha BF24X50 en $49999 (encontró ${pendPulpha49.length})`);
        console.log(`✅ CASO 1b OK: $49.999 clavado exacto (${Number(check49.margen_gestor_pct).toFixed(4)}%) + 0 pendientes en Radar.`);

        // CASO 2: Guardia anti-pérdida (< costo base)
        let rechazada = false;
        let statusRecibido = 0;
        try {
            await nodosBarrialesService.actualizarOfertaGestor(ofertaId, { precio_venta_vecino: 5000 });
        } catch (e) {
            rechazada = true;
            statusRecibido = e.statusCode || 0;
        }
        assert.strictEqual(rechazada, true, 'Debe rechazar precio menor al costo base');
        assert.strictEqual(statusRecibido, 400, `Debe devolver statusCode 400, obtuvo ${statusRecibido}`);
        const checkPostRechazo = (await db.query('SELECT precio_venta_vecino FROM public.nodos_ofertas_gestor WHERE id = $1', [ofertaId])).rows[0];
        assert.strictEqual(Number(checkPostRechazo.precio_venta_vecino), 49999, 'No debe modificar el precio guardado tras rechazo');
        console.log('✅ CASO 2 OK: Guardia anti-pérdida (< costo base) rechaza con HTTP 400 sin tocar la oferta.');

        // CASO 3: Adaptación simbiótica ante cambio de costo base
        const simb = recalcularOfertaSimbioticaPorcentaje({
            baseFinal: 42730,
            ofertaPrev: { margen_gestor_pct: 28.7167 },
            ivaArticuloPct: 21,
            iibbPct: 4
        });
        assert.strictEqual(simb.modo_fijacion_precio, 'PORCENTAJE');
        assert(Math.abs(simb.precio_tienda - 55001) <= 2, `Ante suba de base a $42730, precio simbiótico debe subir a ~$55001 (obtuvo $${simb.precio_tienda})`);
        console.log(`✅ CASO 3 OK: Adaptación simbiótica OK ($42.730 × 1.287167 = $${simb.precio_tienda}).`);

        // CASO 4: VM DOM test sobre nodo-panel-gestor.html (triángulo bidireccional + Progressive Disclosure Mobile)
        const html = fs.readFileSync(path.join(rootDir, 'src/produccion/pages/nodo-panel-gestor.html'), 'utf8');
        const scriptMatches = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)];
        const mainScript = scriptMatches.map(m => m[1]).sort((a, b) => b.length - a.length)[0];
        assert(mainScript && mainScript.length > 50000, 'Debe encontrarse el bloque script principal de nodo-panel-gestor.html');

        const makeClassList = () => {
            const set = new Set();
            return {
                add: (c) => set.add(c),
                remove: (c) => set.delete(c),
                toggle: (c, force) => {
                    if (force === true) set.add(c);
                    else if (force === false) set.delete(c);
                    else if (set.has(c)) set.delete(c);
                    else set.add(c);
                },
                contains: (c) => set.has(c)
            };
        };
        const mkEl = (tagName = 'INPUT', value = '') => ({
            tagName,
            value,
            textContent: '',
            innerHTML: '',
            style: {},
            classList: makeClassList(),
            setAttribute() {},
            getAttribute() { return null; },
            addEventListener() {},
            appendChild() {},
            querySelector() { return null; },
            querySelectorAll() { return []; }
        });

        const precioInp = mkEl('INPUT', '50499');
        const margInp = mkEl('INPUT', '30');
        const ganInp = mkEl('INPUT', '9167');
        const listContainer = mkEl('DIV', '');
        const selectorMap = new Map([
            [`[data-oferta-input-precio="${ofertaId}"]`, precioInp],
            [`[data-oferta-precio-tienda="${ofertaId}"]`, precioInp],
            [`[data-oferta-input-margen="${ofertaId}"]`, margInp],
            [`[data-oferta-input-ganancia="${ofertaId}"]`, ganInp]
        ]);
        const mockDocument = {
            activeElement: null,
            body: mkEl('BODY'),
            head: mkEl('HEAD'),
            getElementById: (id) => (id === 'ofertas-lista-container' ? listContainer : null),
            querySelector: (sel) => selectorMap.get(sel) || null,
            querySelectorAll: () => [],
            createElement: (tag) => mkEl(String(tag).toUpperCase()),
            addEventListener() {}
        };
        const sandbox = {
            console,
            document: mockDocument,
            window: { location: { origin: 'http://localhost:3004', pathname: '/gestor/pulpha', search: '' }, addEventListener() {}, scrollTo() {}, matchMedia: () => ({ matches: false, addEventListener() {} }) },
            navigator: { userAgent: 'Mozilla/5.0' },
            localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
            sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} },
            setTimeout: () => 0,
            clearTimeout() {},
            setInterval: () => 0,
            clearInterval() {},
            fetch: async () => ({ ok: true, status: 200, text: async () => '{}' }),
            URLSearchParams,
            encodeURIComponent,
            decodeURIComponent,
            Intl,
            Math,
            Number,
            String,
            Boolean,
            Array,
            Object,
            Map,
            Set,
            Date,
            JSON,
            RegExp,
            parseInt,
            parseFloat,
            isNaN,
            isFinite
        };
        sandbox.window.document = mockDocument;
        vm.createContext(sandbox);
        vm.runInContext(mainScript, sandbox);

        // Inyectar estado mínimo de Pulpha con grupo Barra Flor
        vm.runInContext(`
            GSTATE.nodo = { id: 5, slug: 'pulpha', nombre_marca: 'Pulpha', alicuota_iva_margen_pct: 21, alicuota_iibb_margen_pct: 4 };
            GSTATE.ofertasEstadoTab = 'TODOS';
            GSTATE.ofertasCategoriaSel = 'TODAS';
            GSTATE.ofertasBusquedaTexto = '';
            GSTATE.ofertas = [
                {
                    id: ${ofertaId},
                    sku_nodo: 'BF24X50',
                    clave_producto_base: 'barra_flor',
                    nombre_base_oficial: 'BARRA Flor',
                    nombre_oficial_lamda: 'BARRA Flor 24 x 50g',
                    categoria_oficial_lamda: 'Cereales',
                    presentacion_corta: '24 x 50g',
                    kilos_unidad: 1.2,
                    precio_base_nodo_final: 38845,
                    margen_gestor_pct: 30,
                    precio_venta_vecino: 50499,
                    ganancia_unitaria_gestor: 9167,
                    publicado_tienda: true,
                    imagen_origen_modo_grupo: 'LAMDA_BASE'
                }
            ];
            GSTATE.ofertasExpandedFamilias.add('fam_0_cereales');
            GSTATE.ofertasExpandedGrupos.add('barra_flor');
        `, sandbox);

        // 4a) Progressive disclosure: presentaciones ANTES, config de grupo colapsada por defecto
        const htmlCerrado = vm.runInContext('renderizarListadoTarjetasOfertasHtml()', sandbox);
        assert(htmlCerrado.includes('data-oferta-input-precio="' + ofertaId + '"'), 'Debe renderizar input editable En tienda $');
        assert(htmlCerrado.includes('btn-toggle-cfg-grupo-barra_flor'), 'Debe renderizar botón colapsable de config de grupo');
        assert(!htmlCerrado.includes('img-mode-group-barra_flor'), 'Selector de foto de grupo debe iniciar colapsado por defecto');
        assert(!htmlCerrado.includes('Se guarda como <strong>% de margen</strong> simbiótico'), 'No debe repetir texto largo por presentación');
        const idxPres = htmlCerrado.indexOf('data-oferta-input-precio=');
        const idxCfgBtn = htmlCerrado.indexOf('btn-toggle-cfg-grupo-barra_flor');
        assert(idxPres > 0 && idxCfgBtn > idxPres, 'Presentaciones deben renderizarse ANTES del botón de configuración del grupo');

        // Al abrir config de grupo, aparecen los controles existentes intactos
        vm.runInContext(`toggleConfigGrupoGestor('barra_flor')`, sandbox);
        assert(listContainer.innerHTML.includes('img-mode-group-barra_flor'), 'Al desplegar config de grupo deben aparecer los botones de foto');
        assert(listContainer.innerHTML.includes('data-grupo-nombre="barra_flor"'), 'Al desplegar config de grupo debe aparecer input de nombre');

        // 4b) Triángulo bidireccional en vivo sin pisar el input activo
        mockDocument.activeElement = precioInp;
        precioInp.value = '5';
        vm.runInContext(`alEditarPrecioTiendaOfertaEnVivo(${ofertaId}, 38845, '5')`, sandbox);
        assert.strictEqual(precioInp.value, '5', 'No debe pisar el input de precio mientras el usuario escribe');
        assert.strictEqual(precioInp.classList.contains('is-below-base'), true, 'Debe marcar rojo transitorio mientras está < base');

        precioInp.value = '500';
        vm.runInContext(`alEditarPrecioTiendaOfertaEnVivo(${ofertaId}, 38845, '500')`, sandbox);
        assert.strictEqual(precioInp.value, '500', 'No debe pisar el input de precio en 500');

        precioInp.value = '50000';
        vm.runInContext(`alEditarPrecioTiendaOfertaEnVivo(${ofertaId}, 38845, '50000')`, sandbox);
        assert.strictEqual(precioInp.value, '50000', 'Input debe conservar 50000');
        assert.strictEqual(precioInp.classList.contains('is-below-base'), false, 'Debe quitar marca roja al superar base');
        assert.strictEqual(margInp.value, '28.72', `Margen visual esperado 28.72, obtuvo ${margInp.value}`);
        assert.strictEqual(ganInp.value, '8773', `Ganancia limpia esperada 8773, obtuvo ${ganInp.value}`);

        console.log('✅ CASO 4 OK: Progressive disclosure mobile + triángulo bidireccional en vivo verificados en nodo-panel-gestor.html.');
        console.log('\n🎉 TODOS LOS TESTS E2E DE PRECIO REDONDO Y PANEL MOBILE PASARON OK.');
    } finally {
        await db.query(
            `UPDATE public.nodos_ofertas_gestor
             SET precio_base_nodo_snapshot = $2,
                 margen_gestor_pct = $3,
                 precio_venta_vecino = $4,
                 precio_venta_vecino_anterior = $5,
                 ganancia_unitaria_gestor = $6,
                 modo_fijacion_precio = $7,
                 alerta_cambio_costo = $8,
                 margen_personalizado = $9
             WHERE id = $1`,
            [
                ofertaId,
                backup.precio_base_nodo_snapshot,
                backup.margen_gestor_pct,
                backup.precio_venta_vecino,
                backup.precio_venta_vecino_anterior,
                backup.ganancia_unitaria_gestor,
                backup.modo_fijacion_precio,
                backup.alerta_cambio_costo,
                backup.margen_personalizado
            ]
        );
    }
}

run()
    .then(async () => { await db.end(); process.exit(0); })
    .catch(async (err) => {
        console.error('❌ FALLO TEST E2E:', err);
        try { await db.end(); } catch (_) {}
        process.exit(1);
    });
