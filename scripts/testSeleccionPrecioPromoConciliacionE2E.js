/**
 * Test E2E en Runtime Real — Selección e Impacto de Precio Promo en Mesa de Conciliación IA
 * Valida:
 *  1) Sincronización de referencias en conciliacionController.js (capa_operador vs nivel_1_exacto / nivel_2_sugerencias)
 *  2) Toggle ESTANDAR <-> PROMO y $/kg <-> $/bulto en modalGestionCostos.js (con refs compartidas y separadas)
 *  3) Preservación de scrollTop al alternar precios
 *  4) Impacto exacto del costo promo ($7.980,00/kg -> $79.800,00/bulto para NMAMAF2X5 10kg)
 *  5) Soporte en EXACTO, SUGERENCIA, HABITUAL y CHOFER_IA (incluyendo banner #1 recomendado)
 *  6) Recálculo dinámico de costo fiscalmente equivalente con crédito fiscal
 */
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const rootDir = path.join(__dirname, '..');

function mkEl(id = '') {
    return {
        id,
        innerHTML: '',
        scrollTop: 0,
        style: {},
        value: '',
        classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
        querySelector() { return null; },
        querySelectorAll() { return []; },
        addEventListener() {},
        appendChild() {},
        remove() {}
    };
}

function crearOfertaAbel(overrides = {}) {
    return {
        id: 2508,
        proveedor_id: 99,
        proveedor_nombre: 'Abel',
        codigo_proveedor: 'NCB-2508',
        descripcion_proveedor: 'Nuez pelada mariposa cobriza',
        especificacion: 'Mariposa - Pelado',
        modo_empaque: 'GRANEL',
        peso_unitario: 10,
        kilos_empaque: 10,
        cantidad_bultos: 1,
        cantidad_valor: 10,
        unidad_medida: 'Kilogramo',
        presentacion_maestra: '1 x 10 kg',
        precio_costo_bulto: 84000,
        costo_kilo_calculado: 8400,
        precio_promo_kilo: 7980,
        precio_promo_bulto: 79800,
        tiene_promo: true,
        tipo_precio: 'ESTANDAR',
        modo_precio: 'KILO',
        es_antigua: false,
        antiguedad_dias: 3,
        etiqueta_antiguedad: '🟢 Hace 3 días',
        nivel: 'MATCH_EXACTO',
        prioridad_ia: 1,
        es_recomendada_top: true,
        justificacion: 'Coincidencia de filtros de etiquetas activas.',
        sugerencia_fiscal_compra: {
            tiene_credito_fiscal: false,
            alicuota_iva_compra_real: 0,
            perfil_proveedor: 'INFORMAL'
        },
        recargo_fiscal_equivalente_pct: 25,
        costo_fiscalmente_equivalente_kg: 10500,
        ...overrides
    };
}

function crearPayloadBase({ separarReferencias = false } = {}) {
    const abelOp = crearOfertaAbel();
    const abelSug = crearOfertaAbel({ id: 2509, codigo_proveedor: 'CNP-2508', descripcion_proveedor: 'Nuez pelada mariposa dorada', precio_costo_bulto: 105000, costo_kilo_calculado: 10500, precio_promo_kilo: 9975, precio_promo_bulto: 99750 });
    const abelHab = crearOfertaAbel({ id: 2510, codigo_proveedor: 'HAB-2508' });
    const abelIA = crearOfertaAbel({ id: 2511, codigo_proveedor: 'IA-2508' });
    return {
        articulo_lamda: {
            articulo_id: 'NMAMAF2X5',
            descripcion: 'Nuez CHLER MPSA AMLGHT x 10kg',
            familia: 'Frutos Secos',
            kilos_unidad: 10,
            costo_base_actual: 84000,
            costo_kilo_actual: 8400,
            porcentaje_iva: 21,
            es_ruta_consolidada_bd: true,
            tags_activos_paso_1: []
        },
        total_escaneadas: 3581,
        proveedores_conteo: { Abel: 2 },
        capa_lotes: [],
        capa_facturas_reales: { supabase_estado: { ok: true }, vinculados: [], sugerencias: [], hermanos_mismo_ingrediente: [] },
        capa_habitual: [abelHab],
        capa_operador: {
            exactos: [abelOp],
            sugerencias: [abelSug],
            tags_activos: [],
            es_ruta_consolidada: true
        },
        nivel_1_exacto: separarReferencias ? [{ ...abelOp }] : [abelOp],
        nivel_2_sugerencias: separarReferencias ? [{ ...abelSug }] : [abelSug],
        capa_chofer_ia: [abelIA],
        recomendacion_principal_ia: separarReferencias ? { ...abelIA } : abelIA,
        ficha_semantica_ia: { entidad: 'Nuez' }
    };
}

function cargarModalEnVm() {
    const contentArea = mkEl('conciliacion-content-area');
    const headerInfo = mkEl('art-target-header-info');
    const els = {
        'conciliacion-content-area': contentArea,
        'art-target-header-info': headerInfo
    };
    const capturedConfirmArgs = [];
    const ctx = {
        window: {},
        document: {
            getElementById: (id) => els[id] || null,
            querySelector: () => null,
            querySelectorAll: () => [],
            createElement: (tag) => mkEl(tag),
            body: mkEl('body')
        },
        console,
        setTimeout: () => 0,
        clearTimeout: () => {},
        fetch: async () => ({ ok: true, json: async () => ({ success: true, data: {} }) }),
        Swal: {
            fire: async () => ({ isConfirmed: false }),
            showLoading: () => {}
        },
        Intl,
        Number,
        String,
        Array,
        Object,
        Boolean,
        Math,
        Date,
        JSON,
        parseFloat,
        parseInt,
        isNaN,
        isFinite
    };
    ctx.window = ctx;
    vm.createContext(ctx);
    const code = fs.readFileSync(path.join(rootDir, 'src/produccion/js/components/modalGestionCostos.js'), 'utf8');
    vm.runInContext(code, ctx, { filename: 'modalGestionCostos.js' });

    // Interceptar confirmación final para inspeccionar los parámetros exactos que se enviarían al backend
    vm.runInContext(`
        window.__capturedConfirmArgs = [];
        confirmarCostoReposicionDesdeIA = async function(...args) {
            window.__capturedConfirmArgs.push(args);
        };
        window.__setConciliacionState = function(data, tab) {
            datosEstadoActualConciliacion = data;
            articuloIdActualConciliacion = data.articulo_lamda.articulo_id;
            window.tabConciliacionActiva = tab;
            renderizarContenidoConciliacion(data);
        };
    `, ctx);

    return { ctx, contentArea, capturedConfirmArgs: ctx.window.__capturedConfirmArgs };
}

async function main() {
    // 1. Verificar contrato de conciliacionController.js (código fuente sincroniza capa_operador y recomendacion_principal_ia)
    const ctrlSrc = fs.readFileSync(path.join(rootDir, 'src/produccion/controllers/conciliacionController.js'), 'utf8');
    assert(ctrlSrc.includes('resultado.capa_operador.exactos = resultado.nivel_1_exacto'), 'Controlador debe re-sincronizar capa_operador.exactos');
    assert(ctrlSrc.includes('resultado.capa_operador.sugerencias = resultado.nivel_2_sugerencias'), 'Controlador debe re-sincronizar capa_operador.sugerencias');
    assert(ctrlSrc.includes('resultado.recomendacion_principal_ia = matchTop'), 'Controlador debe re-sincronizar recomendacion_principal_ia');
    console.log('✅ [TEST 1] Contrato de sincronización en conciliacionController.js: OK');

    // 2. Probar con referencias SEPARADAS (reproduciendo exactamente el bug reportado por el usuario)
    for (const separar of [true, false]) {
        const { ctx, contentArea, capturedConfirmArgs } = cargarModalEnVm();
        const payload = crearPayloadBase({ separarReferencias: separar });
        ctx.window.__setConciliacionState(payload, 'OPERADOR');

        assert(contentArea.innerHTML.includes('Impactar Costo ($84.000,00/bulto)'), `Inicial debe mostrar $84.000,00/bulto (separar=${separar})`);
        assert(contentArea.innerHTML.includes('btn-toggle-tipo-precio active-estandar'), `Inicial debe marcar Precio Estándar activo (separar=${separar})`);

        // Simular scroll previo y clic en 🔥 Precio Promo
        contentArea.scrollTop = 412;
        ctx.window.toggleTipoPrecioTarjeta('EXACTO', 0, 'PROMO');
        assert.strictEqual(contentArea.scrollTop, 412, `Debe preservar scrollTop al alternar Promo (separar=${separar})`);
        assert(contentArea.innerHTML.includes('btn-toggle-tipo-precio active-promo'), `Debe activar clase active-promo tras clic (separar=${separar})`);
        assert(contentArea.innerHTML.includes('🔥 Costo Promo / kg'), `Debe cambiar etiqueta a Costo Promo / kg (separar=${separar})`);
        assert(contentArea.innerHTML.includes('$7.980,00/kg'), `Debe mostrar $7.980,00/kg (separar=${separar})`);
        assert(contentArea.innerHTML.includes('🔥 Impactar Costo Promo ($79.800,00/bulto)'), `Botón debe actualizarse a $79.800,00/bulto (separar=${separar})`);
        // Equivalente c/CF debe recalcularse con promo: 7980 * 1.25 = 9975
        assert(contentArea.innerHTML.includes('Equiv. c/CF: $9.975,00/kg'), `Equivalente c/CF debe actualizarse a $9.975,00/kg con promo (separar=${separar})`);

        // Clic en Impactar Costo Promo
        await ctx.window.seleccionarEImpactarCostoTarjeta('EXACTO', 0);
        assert.strictEqual(capturedConfirmArgs.length, 1, 'Debe disparar confirmarCostoReposicionDesdeIA una vez');
        const args = capturedConfirmArgs[0];
        assert.strictEqual(args[0], 'NMAMAF2X5', 'articuloId debe ser NMAMAF2X5');
        assert.strictEqual(args[1], 79800, 'nuevoCostoBase debe ser 79800');
        assert.strictEqual(args[6], 79800, 'precioCostoBulto debe ser 79800');
        assert.strictEqual(args[7], 7980, 'costoKiloCalculado debe ser 7980');
        assert(String(args[11]).includes('[PRECIO PROMOCIONAL SELECCIONADO]'), 'Justificación debe marcar [PRECIO PROMOCIONAL SELECCIONADO]');

        // Verificar SUGERENCIA (Abel CNP-2508 dorada promo $9.975/kg)
        ctx.window.toggleTipoPrecioTarjeta('SUGERENCIA', 0, 'PROMO');
        assert(contentArea.innerHTML.includes('🔥 Impactar Costo Promo ($99.750,00/bulto)'), `SUGERENCIA debe pasar a $99.750,00/bulto (separar=${separar})`);

        // Verificar alternancia $/bulto y vuelta a ESTANDAR
        ctx.window.toggleModoPrecioTarjeta('EXACTO', 0, 'BULTO');
        ctx.window.toggleTipoPrecioTarjeta('EXACTO', 0, 'ESTANDAR');
        assert(contentArea.innerHTML.includes('Impactar Costo ($84.000,00/bulto)'), `Vuelta a ESTANDAR debe mostrar $84.000,00/bulto (separar=${separar})`);

        // Verificar HABITUAL
        ctx.window.cambiarTabConciliacion('HABITUAL');
        ctx.window.toggleTipoPrecioTarjeta('HABITUAL', 0, 'PROMO');
        assert(contentArea.innerHTML.includes('🔥 Impactar Costo Promo ($79.800,00/bulto)'), `HABITUAL debe actualizar promo (separar=${separar})`);

        // Verificar CHOFER_IA (incluyendo banner superior #1 recomendado)
        ctx.window.cambiarTabConciliacion('CHOFER_IA');
        ctx.window.toggleTipoPrecioTarjeta('CHOFER_IA', 0, 'PROMO');
        assert(contentArea.innerHTML.includes('🔥 Impactar Promo Recomendada ($7.980,00/kg • $79.800,00/bulto)'), `Banner #1 CHOFER_IA debe actualizarse a Precio Promo (separar=${separar})`);

        console.log(`✅ [TEST ${separar ? '2' : '3'}] Flujo Promo/Bulto/Scroll/Banner #1 con referencias ${separar ? 'SEPARADAS' : 'COMPARTIDAS'}: OK`);
    }

    console.log('\n🎉 TODOS LOS TESTS E2E DE PRECIO PROMO PASARON EXITOSAMENTE');
}

main().catch(err => {
    console.error('❌ FALLO EN TEST E2E PRECIO PROMO:', err);
    process.exitCode = 1;
});
