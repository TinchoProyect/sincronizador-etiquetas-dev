/**
 * =========================================================================
 * MÓDULO ACCORDION LDN 1 — PIZARRA INTELIGENTE DE COSTOS (LAMDA B2B)
 * =========================================================================
 * Encapsula la lógica de maquetado dual, toggle de acordeones y conteos
 * de la pestaña [LDN 1] Comercialización Directa.
 * 
 * Regla de Negocio:
 * - Sin Receta (tiene_receta === false): Comercialización Directa.
 * - Con Receta (tiene_receta === true): Transformados / Auditoría.
 * - Exclusión Mutua: La apertura de un acordeón cierra automáticamente el hermano.
 * - Preservación de Estado: El colapso del DOM NO limpia window.articuloSeleccionadoId
 *   ni altera la Pizarra Comercial y Contraste Multilista.
 */

// Estados colapsables globales para jerarquía de Pizarra (Replegados por defecto)
window.pizarraFamiliasDesplegadas = window.pizarraFamiliasDesplegadas || new Set();
window.pizarraSubfamiliasDesplegadas = window.pizarraSubfamiliasDesplegadas || new Set();
window._pizarraSearchQueryActiva = window._pizarraSearchQueryActiva || '';
window._pizarraSearchFamColapsadas = window._pizarraSearchFamColapsadas || new Set();
window._pizarraSearchSubColapsadas = window._pizarraSearchSubColapsadas || new Set();

// Helpers deterministas de Vínculo Puente AP y Costo Vivo vs Costo Patrón BD
window.construirSetSkusPuenteProduccion = function(masterData) {
    const master = masterData || window.pizarraSimulacionMaster || {};
    const skusPuente = new Set();
    const todos = master.articulosBunker || [];
    const recetas = master.recetas || [];
    const recetaIngs = master.recetaIngredientes || [];
    const compMix = master.composicionMix || [];
    const mixIds = new Set(compMix.map(cm => Number(cm.mix_id)));

    todos.forEach(a => {
        const sku = String(a.articulo_id || '').trim().toLowerCase();
        if (!sku) return;
        const famId = Number(a.familia_id || 0);
        const famNombre = String(a.familia_nombre || a.familia || '').toLowerCase().trim();
        const descLower = String(a.descripcion || '').toLowerCase().trim();
        if (
            famId === 42 ||
            famNombre === 'produccion' ||
            descLower === 'articulo puente' ||
            descLower === 'unidad productiva' ||
            sku.startsWith('prod')
        ) {
            skusPuente.add(sku);
        }
    });

    (window.tostaderosConfigsLDN4 || []).forEach(t => {
        if (t.ap_codigo) skusPuente.add(String(t.ap_codigo).trim().toLowerCase());
        if (t.up_codigo) skusPuente.add(String(t.up_codigo).trim().toLowerCase());
    });

    ['aptpgxk', 'aptspgxk', 'aptspgxkpm', 'cctgxk', 'cctsgxk', 'emb-gz6u9k', 'mfspxk', 'bfx50g', 'gfgnfx1', 'gsgnfx1'].forEach(s => skusPuente.add(s));

    recetas.forEach(r => {
        const skuR = String(r.articulo_numero || '').trim().toLowerCase();
        if (!skuR) return;
        if (recetaIngs.some(ri => ri.receta_id === r.id && mixIds.has(Number(ri.ingrediente_id)))) {
            skusPuente.add(skuR);
        }
    });

    return skusPuente;
};

window.obtenerVinculoPuenteAPIngrediente = function(ing, skusPuenteOpt) {
    if (!ing) return { esPuenteAP: false, apCodigo: null, circuitoLDN: null, labelOrigen: '' };
    const skusPuente = skusPuenteOpt || window.construirSetSkusPuenteProduccion();
    const tost = (window.tostaderosConfigsLDN4 || []).find(t => Number(t.ing_id) === Number(ing.id));
    if (tost) {
        return {
            esPuenteAP: true,
            apCodigo: tost.ap_codigo,
            upCodigo: tost.up_codigo,
            circuitoLDN: 4,
            labelOrigen: '🥜 Tostadero [LDN 4]'
        };
    }

    const candidatos = [];
    if (ing.articulo_vinculado_numero) candidatos.push(String(ing.articulo_vinculado_numero).trim());
    if (Array.isArray(ing.bunker_articulos)) {
        ing.bunker_articulos.forEach(b => {
            const c = String(b.codigo || b.articulo_id || '').trim();
            if (c && !candidatos.includes(c)) candidatos.push(c);
        });
    }

    const matchAp = candidatos.find(c => skusPuente.has(c.toLowerCase()));
    if (!matchAp) {
        return { esPuenteAP: false, apCodigo: null, circuitoLDN: null, labelOrigen: '' };
    }

    const apUpper = matchAp.toUpperCase();
    let circuitoLDN = 3;
    let labelOrigen = '🧪 Puente Mix [LDN 3]';
    if (Number(ing.id) === 141 || apUpper === 'BFX50G') {
        circuitoLDN = 5;
        labelOrigen = '🍫 Barritas [LDN 5]';
    } else if (Number(ing.id) === 122 || Number(ing.id) === 131 || apUpper === 'GFGNFX1' || apUpper === 'GSGNFX1') {
        circuitoLDN = 6;
        labelOrigen = '🥣 Granolas [LDN 6]';
    } else if (['APTPGXK', 'APTSPGXK', 'APTSPGXKPM', 'CCTGXK', 'CCTSGXK', 'EMB-GZ6U9K'].includes(apUpper)) {
        circuitoLDN = 4;
        labelOrigen = '🥜 Tostadero [LDN 4]';
    }

    return {
        esPuenteAP: true,
        apCodigo: matchAp,
        circuitoLDN,
        labelOrigen
    };
};

window.obtenerContextoCostoIngrediente = function(ingredienteId) {
    const master = window.pizarraSimulacionMaster || {};
    const ing = (master.ingredientes || []).find(i => Number(i.id) === Number(ingredienteId));
    const costoPatronBD = parseFloat(ing?.costo_patron || 0);
    const tost = (window.tostaderosConfigsLDN4 || []).find(t => Number(t.ing_id) === Number(ingredienteId));

    let costoVivoSim = costoPatronBD;
    if (tost && !isNaN(parseFloat(tost.costo_ingrediente_simulado)) && parseFloat(tost.costo_ingrediente_simulado) > 0) {
        costoVivoSim = parseFloat(tost.costo_ingrediente_simulado);
    } else if (typeof window.resolverCostoIngrediente === 'function') {
        const resuelto = parseFloat(window.resolverCostoIngrediente(Number(ingredienteId)));
        if (!isNaN(resuelto) && resuelto > 0) costoVivoSim = resuelto;
    } else if (window.ingredientesSim && window.ingredientesSim[ingredienteId] && parseFloat(window.ingredientesSim[ingredienteId].costo_sim) > 0) {
        costoVivoSim = parseFloat(window.ingredientesSim[ingredienteId].costo_sim);
    }

    const hayDesfaseIngrediente = Math.abs(costoVivoSim - costoPatronBD) >= 0.05;
    const vinculoPuente = window.obtenerVinculoPuenteAPIngrediente(ing);

    return {
        ingredienteId: Number(ingredienteId),
        costoPatronBD,
        costoVivoSim,
        hayDesfaseIngrediente,
        esTostaderoLDN4: Boolean(tost),
        apCodigo: tost ? tost.ap_codigo : vinculoPuente.apCodigo,
        costoBaseApSim: tost ? parseFloat(tost.costo_base_ap_simulado ?? tost.costo_ap_simulado ?? 0) : null,
        tostConfig: tost || null,
        vinculoPuente
    };
};

window.togglePizarraColapsarFamilia = function(famKey, e) {
    if (e && typeof e.stopPropagation === 'function') e.stopPropagation();
    const searchInput = document.getElementById('search-articulos');
    const enBusqueda = Boolean(searchInput && searchInput.value.trim().length > 0);
    if (enBusqueda) {
        if (!window._pizarraSearchFamColapsadas || !(window._pizarraSearchFamColapsadas instanceof Set)) {
            window._pizarraSearchFamColapsadas = new Set();
        }
        if (window._pizarraSearchFamColapsadas.has(famKey)) {
            window._pizarraSearchFamColapsadas.delete(famKey);
        } else {
            window._pizarraSearchFamColapsadas.add(famKey);
        }
    } else {
        if (!window.pizarraFamiliasDesplegadas || !(window.pizarraFamiliasDesplegadas instanceof Set)) {
            window.pizarraFamiliasDesplegadas = new Set();
        }
        if (window.pizarraFamiliasDesplegadas.has(famKey)) {
            window.pizarraFamiliasDesplegadas.delete(famKey);
        } else {
            window.pizarraFamiliasDesplegadas.add(famKey);
        }
    }
    if (typeof window.renderizarArticulosBunkerLDN1 === 'function') {
        window.renderizarArticulosBunkerLDN1();
    }
};

window.togglePizarraColapsarSubfamilia = function(subfamKey, e) {
    if (e && typeof e.stopPropagation === 'function') e.stopPropagation();
    const searchInput = document.getElementById('search-articulos');
    const enBusqueda = Boolean(searchInput && searchInput.value.trim().length > 0);
    if (enBusqueda) {
        if (!window._pizarraSearchSubColapsadas || !(window._pizarraSearchSubColapsadas instanceof Set)) {
            window._pizarraSearchSubColapsadas = new Set();
        }
        if (window._pizarraSearchSubColapsadas.has(subfamKey)) {
            window._pizarraSearchSubColapsadas.delete(subfamKey);
        } else {
            window._pizarraSearchSubColapsadas.add(subfamKey);
        }
    } else {
        if (!window.pizarraSubfamiliasDesplegadas || !(window.pizarraSubfamiliasDesplegadas instanceof Set)) {
            window.pizarraSubfamiliasDesplegadas = new Set();
        }
        if (window.pizarraSubfamiliasDesplegadas.has(subfamKey)) {
            window.pizarraSubfamiliasDesplegadas.delete(subfamKey);
        } else {
            window.pizarraSubfamiliasDesplegadas.add(subfamKey);
        }
    }
    if (typeof window.renderizarArticulosBunkerLDN1 === 'function') {
        window.renderizarArticulosBunkerLDN1();
    }
};

// Alternar apertura/cierre de acordeón de forma totalmente independiente
function toggleAccordion(id) {
    const targetItem = document.getElementById(id);
    if (!targetItem) return;

    // Alternar el acordeón seleccionado de forma independiente
    targetItem.classList.toggle('open');
    const isOpen = targetItem.classList.contains('open');
    const targetIcon = targetItem.querySelector('.accordion-icon');
    if (targetIcon) {
        targetIcon.innerText = isOpen ? '🔽' : '▶️';
    }

    if (window.VigíaPizarra) {
        const titulo = targetItem.querySelector('.accordion-title span')?.innerText || id;
        window.VigíaPizarra.logEvent('PANEL', `Acordeón LDN 1 "${titulo}" ${isOpen ? 'DESPLEGADO 🔽' : 'REPLEGADO ▶️'}`, {
            accordionId: id,
            isOpen: isOpen
        });
    }
}

// Motor de Búsqueda Unificado LAMDA (Política Universal Fase 49 - Single Source of Truth)
window.obtenerTextoBusquedaArticulo = function(art) {
    if (!art) return '';

    const extraTokens = [];
    const master = window.pizarraSimulacionMaster;
    const skuUpper = (art.articulo_id || '').trim().toUpperCase();
    const cacheSig = master
        ? `${(master.ingredientes || []).length}_${(master.articulosBunker || []).length}_${(master.recetas || []).length}_${(master.recetaIngredientes || []).length}_${(master.composicionMix || []).length}`
        : '0';

    if (typeof art._searchTextPizarra === 'string' && art._searchTextPizarraSig === cacheSig) {
        return art._searchTextPizarra;
    }

    if (master) {
        let idx = master._idxBusquedaPizarra;
        if (!idx || idx.sig !== cacheSig) {
            const ingById = new Map();
            (master.ingredientes || []).forEach(i => { if (i && i.id !== undefined) ingById.set(i.id, i); });
            const artBySkuUpper = new Map();
            (master.articulosBunker || []).forEach(a => {
                const k = (a && a.articulo_id ? String(a.articulo_id) : '').trim().toUpperCase();
                if (k && !artBySkuUpper.has(k)) artBySkuUpper.set(k, a);
            });
            const recsBySkuUpper = new Map();
            (master.recetas || []).forEach(r => {
                const k = (r && r.articulo_numero ? String(r.articulo_numero) : '').trim().toUpperCase();
                if (!k) return;
                let arr = recsBySkuUpper.get(k);
                if (!arr) { arr = []; recsBySkuUpper.set(k, arr); }
                arr.push(r);
            });
            const riByRecetaId = new Map();
            (master.recetaIngredientes || []).forEach(ri => {
                if (!ri || ri.receta_id === undefined) return;
                let arr = riByRecetaId.get(ri.receta_id);
                if (!arr) { arr = []; riByRecetaId.set(ri.receta_id, arr); }
                arr.push(ri);
            });
            const compByMixId = new Map();
            (master.composicionMix || []).forEach(c => {
                if (!c || c.mix_id === undefined) return;
                let arr = compByMixId.get(c.mix_id);
                if (!arr) { arr = []; compByMixId.set(c.mix_id, arr); }
                arr.push(c);
            });
            idx = { sig: cacheSig, ingById, artBySkuUpper, recsBySkuUpper, riByRecetaId, compByMixId };
            master._idxBusquedaPizarra = idx;
        }

        const skuHijoPack = String(art.pack_hijo_codigo || '').trim().toUpperCase();
        if (skuHijoPack) {
            const hijoArt = idx.artBySkuUpper.get(skuHijoPack);
            if (hijoArt) {
                if (hijoArt.descripcion_generada) extraTokens.push(hijoArt.descripcion_generada);
                if (hijoArt.familia_nombre) extraTokens.push(hijoArt.familia_nombre);
                if (window.LamdaBusqueda && typeof window.LamdaBusqueda.extraerTokensPropiedadesDinamicas === 'function') {
                    const hToks = window.LamdaBusqueda.extraerTokensPropiedadesDinamicas(hijoArt.propiedades_dinamicas);
                    for (let h = 0; h < hToks.length; h++) extraTokens.push(hToks[h]);
                }
            }
        }

        const skuParaReceta = skuHijoPack || skuUpper;
        const recs = idx.recsBySkuUpper.get(skuParaReceta) || [];
        const ingsAlimUnicos = new Map();
        recs.forEach(r => {
            const ingsRec = idx.riByRecetaId.get(r.id) || [];
            ingsRec.forEach(ri => {
                const ing = idx.ingById.get(ri.ingrediente_id);
                if (!ing || ing.es_insumo || ing.unidad_medida === 'Unidades') return;
                if (!ingsAlimUnicos.has(ing.id)) ingsAlimUnicos.set(ing.id, ing);
            });
        });

        // Solo respaldar por nombre/código del ingrediente en mono-ingrediente puro (evita contaminación de bolsas/envases y mixes)
        if (ingsAlimUnicos.size === 1) {
            const unicoIng = Array.from(ingsAlimUnicos.values())[0];
            const esMix = unicoIng.es_mix || (idx.compByMixId.get(unicoIng.id) || []).length > 0;
            if (!esMix) {
                if (unicoIng.nombre) extraTokens.push(unicoIng.nombre);
                if (unicoIng.codigo) extraTokens.push(unicoIng.codigo);
            }
        }
    }

    let text = '';
    if (window.LamdaBusqueda && typeof window.LamdaBusqueda.construirTextoBusquedaArticulo === 'function') {
        text = window.LamdaBusqueda.construirTextoBusquedaArticulo(art, extraTokens);
    } else {
        const fallback = [
            art.articulo_id, art.descripcion_generada, art.descripcion,
            art.familia_nombre, art.rubro, art.sub_rubro, ...extraTokens
        ];
        text = fallback.filter(Boolean).join(' ').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    }

    art._searchTextPizarra = text;
    art._searchTextPizarraSig = cacheSig;
    return text;
};

/**
 * Particiona el 100% de master.ingredientes en 3 universos mutuamente excluyentes:
 *  1) materiasPrimasVinculadas -> Acordeón 3 (vínculo a SKU en skusComercializacionDirecta)
 *  2) insumosPuenteAP          -> Acordeón 4-A (!vinculoDirecto && vinculoPuente.esPuenteAP)
 *  3) ingredientesHuerfanos    -> Acordeón 4-B (!vinculoDirecto && !vinculoPuente.esPuenteAP)
 */
window.particionarIngredientesPizarra = function(masterData) {
    const master = masterData || window.pizarraSimulacionMaster || {};
    const todos = master.articulosBunker || [];
    const ingredientesList = master.ingredientes || [];
    const recetasList = master.recetas || [];
    const recetaIngredientesList = master.recetaIngredientes || [];
    const skusPuenteSet = window.construirSetSkusPuenteProduccion(master);

    const artBySkuLower = new Map();
    const skusComercializacionDirecta = new Set();

    todos.forEach(a => {
        const skuLower = String(a.articulo_id || '').trim().toLowerCase();
        if (!skuLower) return;
        artBySkuLower.set(skuLower, a);

        const esPack = a.pack_hijo_codigo && String(a.pack_hijo_codigo).trim() !== '';
        const famId = Number(a.familia_id || 0);
        const famNombre = String(a.familia_nombre || a.familia || '').toLowerCase().trim();
        const descLower = String(a.descripcion || '').toLowerCase().trim();
        const tipoEst = a.ldn_canonica?.tipoEstructura || '';
        const esProduccionInterna = famId === 42 ||
            tipoEst === 'WIP_AP' ||
            tipoEst === 'WIP_UP' ||
            tipoEst === 'WIP_PREMEZCLA' ||
            famNombre === 'produccion' ||
            descLower === 'articulo puente' ||
            descLower === 'unidad productiva' ||
            skuLower.startsWith('prod');

        if (!esPack && a.tiene_receta !== true && !esProduccionInterna) {
            skusComercializacionDirecta.add(skuLower);
        }
    });

    const materiasPrimasVinculadas = [];
    const insumosPuenteAP = [];
    const ingredientesHuerfanos = [];
    const metaPorIngId = new Map();

    ingredientesList.forEach(ing => {
        const vincNum = String(ing.articulo_vinculado_numero || '').toLowerCase().trim();
        const codigosBunker = Array.isArray(ing.bunker_articulos)
            ? ing.bunker_articulos.map(b => String(b.codigo || b.articulo_id || '').trim()).filter(Boolean)
            : [];
        const codigosBunkerLower = codigosBunker.map(c => c.toLowerCase());

        const tieneVinculoDirectoTablaMaestra = vincNum !== '' && skusComercializacionDirecta.has(vincNum);
        const tieneVinculoDirectoJunction = codigosBunkerLower.some(code => skusComercializacionDirecta.has(code));
        const tieneVinculoComercialDirecto = tieneVinculoDirectoTablaMaestra || tieneVinculoDirectoJunction;

        const vinculoPuente = tieneVinculoComercialDirecto
            ? { esPuenteAP: false, apCodigo: null, circuitoLDN: null, labelOrigen: '' }
            : window.obtenerVinculoPuenteAPIngrediente(ing, skusPuenteSet);

        // Detectar vínculo dual en standby: el ingrediente apunta a un SKU con doble juego
        // que actualmente opera en Producción Propia y cuya receta consume a este mismo ingrediente.
        let vinculoDualStandby = null;
        if (!tieneVinculoComercialDirecto && !vinculoPuente.esPuenteAP) {
            const skusCandLower = [];
            if (vincNum) skusCandLower.push(vincNum);
            codigosBunkerLower.forEach(c => { if (!skusCandLower.includes(c)) skusCandLower.push(c); });
            for (const skuCandLower of skusCandLower) {
                const artCand = artBySkuLower.get(skuCandLower);
                if (!artCand || artCand.tiene_receta !== true || artCand.receta_dormida === true) continue;
                const recCandIds = recetasList
                    .filter(r => String(r.articulo_numero || '').trim().toLowerCase() === skuCandLower)
                    .map(r => r.id);
                const consumeASiMismo = recetaIngredientesList.some(ri =>
                    recCandIds.includes(ri.receta_id) && Number(ri.ingrediente_id) === Number(ing.id)
                );
                if (consumeASiMismo) {
                    vinculoDualStandby = { sku: artCand.articulo_id, ingId: ing.id };
                    break;
                }
            }
        }

        const extraSet = new Set();
        const pushExtra = (val) => {
            if (val === null || val === undefined) return;
            const s = String(val).trim();
            if (s) extraSet.add(s);
        };
        if (ing.articulo_vinculado_numero) pushExtra(ing.articulo_vinculado_numero);
        codigosBunker.forEach(pushExtra);
        if (vinculoPuente.apCodigo) pushExtra(vinculoPuente.apCodigo);
        if (vinculoPuente.upCodigo) pushExtra(vinculoPuente.upCodigo);
        if (vinculoDualStandby?.sku) pushExtra(vinculoDualStandby.sku);

        const skusParaDescribir = [];
        if (vincNum) skusParaDescribir.push(vincNum);
        codigosBunkerLower.forEach(c => skusParaDescribir.push(c));
        if (vinculoPuente.apCodigo) skusParaDescribir.push(String(vinculoPuente.apCodigo).trim().toLowerCase());
        if (vinculoPuente.upCodigo) skusParaDescribir.push(String(vinculoPuente.upCodigo).trim().toLowerCase());

        skusParaDescribir.forEach(skuKey => {
            const artObj = artBySkuLower.get(skuKey);
            if (artObj) {
                if (artObj.descripcion_generada) pushExtra(artObj.descripcion_generada);
                if (artObj.descripcion) pushExtra(artObj.descripcion);
                if (artObj.familia_nombre) pushExtra(artObj.familia_nombre);
                if (window.LamdaBusqueda && typeof window.LamdaBusqueda.extraerTokensPropiedadesDinamicas === 'function') {
                    window.LamdaBusqueda.extraerTokensPropiedadesDinamicas(artObj.propiedades_dinamicas).forEach(pushExtra);
                }
            }
        });

        let universo = 'HUERFANO';
        if (tieneVinculoComercialDirecto) {
            universo = 'VINCULADO_DIRECTO';
            materiasPrimasVinculadas.push(ing);
        } else if (vinculoPuente.esPuenteAP) {
            universo = 'PUENTE_AP';
            insumosPuenteAP.push(ing);
        } else {
            ingredientesHuerfanos.push(ing);
        }

        metaPorIngId.set(ing.id, {
            universo,
            tieneVinculoComercialDirecto,
            vinculoPuente,
            vinculoDualStandby,
            extraTokens: Array.from(extraSet)
        });
    });

    return {
        skusComercializacionDirecta,
        skusPuenteSet,
        artBySkuLower,
        materiasPrimasVinculadas,
        insumosPuenteAP,
        ingredientesHuerfanos,
        metaPorIngId
    };
};

window.coincideBusquedaIngredientePizarra = function(ing, queryRaw, searchTerms, extraTokens) {
    if (!searchTerms || searchTerms.length === 0) return true;
    if (window.LamdaBusqueda && typeof window.LamdaBusqueda.cumpleBusquedaIngredienteLamda === 'function') {
        return window.LamdaBusqueda.cumpleBusquedaIngredienteLamda(ing, queryRaw, extraTokens);
    }
    const extras = Array.isArray(extraTokens) ? extraTokens.join(' ') : '';
    const searchableText = `${ing.id || ''} #${ing.id || ''} ${ing.codigo || ''} ${ing.nombre || ''} ${ing.articulo_vinculado_numero || ''} ${extras}`
        .toLowerCase()
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "");
    return searchTerms.every(term => (typeof term === 'object' && term.type === 'isolated_num'
        ? term.regex.test(searchableText)
        : searchableText.includes(term)));
};

function setEstadoAcordeon(accEl, abrir) {
    if (!accEl) return;
    if (abrir) {
        accEl.classList.add('open');
    } else {
        accEl.classList.remove('open');
    }
    const icon = accEl.querySelector('.accordion-icon');
    if (icon) {
        icon.innerText = abrir ? '🔽' : '▶️';
    }
}

// Renderizado dual en LDN 1 según flag relacional PostgreSQL `tiene_receta`
function renderizarArticulosBunkerLDN1() {
    const searchInput = document.getElementById('search-articulos');
    const queryRaw = searchInput ? searchInput.value : '';
    const queryTrim = queryRaw.trim();
    const searchTerms = (window.LamdaBusqueda && typeof window.LamdaBusqueda.parsearTerminosLamda === 'function')
        ? window.LamdaBusqueda.parsearTerminosLamda(queryRaw)
        : queryRaw.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim().split(/\s+/).filter(Boolean);
    const hayBusquedaActiva = searchTerms.length > 0 && queryTrim.length > 0;
    if (queryTrim !== window._pizarraSearchQueryActiva) {
        window._pizarraSearchQueryActiva = queryTrim;
        window._pizarraSearchFamColapsadas = new Set();
        window._pizarraSearchSubColapsadas = new Set();
    }
    
    const gridSinReceta = document.getElementById('grid-sin-receta');
    const gridConRecetaMono = document.getElementById('grid-con-receta-mono');
    const gridConRecetaCompuestas = document.getElementById('grid-con-receta-compuestas');
    const gridConRecetaUP = document.getElementById('grid-con-receta-up');
    const gridIngredientes = document.getElementById('grid-ingredientes-relacionados');

    if (!gridSinReceta) return;

    gridSinReceta.innerHTML = '';
    if (gridConRecetaMono) gridConRecetaMono.innerHTML = '';
    if (gridConRecetaCompuestas) gridConRecetaCompuestas.innerHTML = '';
    if (gridConRecetaUP) gridConRecetaUP.innerHTML = '';
    if (gridIngredientes) gridIngredientes.innerHTML = '';

    const master = window.pizarraSimulacionMaster;
    if (!master || !master.articulosBunker) {
        return;
    }

    const todos = master.articulosBunker;
    const ingredientesList = window.pizarraSimulacionMaster.ingredientes || [];
    const lotesList = window.pizarraSimulacionMaster.lotes || [];
    const recetasList = window.pizarraSimulacionMaster.recetas || [];
    const recetaIngredientesList = window.pizarraSimulacionMaster.recetaIngredientes || [];
    const composicionMixList = window.pizarraSimulacionMaster.composicionMix || [];
    
    let countSin = 0;
    let countConMono = 0;
    let countConCompuestas = 0;
    let countConUP = 0;
    let countIng = 0;

    // -------------------------------------------------------------------------
    // PASO 1: Renderizar solo Comercialización Directa (Sin Receta) en el 1er Acordeón
    // El buscador query (Motor Unificado LAMDA) impacta EXCLUSIVAMENTE sobre esta sección
    // -------------------------------------------------------------------------
    const directosSinRecetaVisibles = [];
    const articulosListasRef = Array.isArray(master.articulosListas) ? master.articulosListas : [];
    const listasByArtMap = new Map();
    articulosListasRef.forEach(la => {
        if (!la || !la.articulo_numero) return;
        let arr = listasByArtMap.get(la.articulo_numero);
        if (!arr) { arr = []; listasByArtMap.set(la.articulo_numero, arr); }
        arr.push(la);
    });
    const ingsListByArtSkuLowerMap = new Map();
    const agregarVinculoIngSku = (codRaw, ingObj) => {
        const cod = String(codRaw || '').trim();
        if (!cod || !ingObj) return;
        const k = cod.toLowerCase();
        if (!ingsListByArtSkuLowerMap.has(k)) ingsListByArtSkuLowerMap.set(k, []);
        const arr = ingsListByArtSkuLowerMap.get(k);
        if (!arr.some(x => Number(x.id) === Number(ingObj.id))) {
            arr.push(ingObj);
        }
    };
    ingredientesList.forEach(ing => {
        if (ing.articulo_vinculado_numero) agregarVinculoIngSku(ing.articulo_vinculado_numero, ing);
        if (Array.isArray(ing.bunker_articulos)) {
            ing.bunker_articulos.forEach(b => {
                agregarVinculoIngSku(b && (b.codigo || b.articulo_id || b.bunker_articulo_id), ing);
            });
        }
    });
    const ingByArtSkuMap = new Map();
    ingsListByArtSkuLowerMap.forEach((arr, kLower) => {
        arr.sort((a, b) => {
            const aPrim = (typeof window.esVinculoPrimarioBultoIngrediente === 'function')
                ? window.esVinculoPrimarioBultoIngrediente(kLower, a.id)
                : false;
            const bPrim = (typeof window.esVinculoPrimarioBultoIngrediente === 'function')
                ? window.esVinculoPrimarioBultoIngrediente(kLower, b.id)
                : false;
            if (aPrim !== bPrim) return aPrim ? -1 : 1;
            return Number(a.id) - Number(b.id);
        });
        ingByArtSkuMap.set(kLower, arr[0]);
        const skuCanon = String(arr[0].articulo_vinculado_numero || '').trim();
        if (skuCanon && skuCanon.toLowerCase() === kLower) ingByArtSkuMap.set(skuCanon, arr[0]);
    });
    todos.forEach(a => {
        const sku = String(a && a.articulo_id || '').trim();
        if (!sku) return;
        const firstIng = ingByArtSkuMap.get(sku.toLowerCase());
        if (firstIng && !ingByArtSkuMap.has(sku)) ingByArtSkuMap.set(sku, firstIng);
    });
    const famByIdMap = new Map();
    const listFamMaster = master.familiasBunker || master.familias || master.bunkerFamilias || [];
    if (Array.isArray(listFamMaster)) {
        listFamMaster.forEach(f => {
            if (f && (f.nombre || f.familia_nombre)) {
                famByIdMap.set(Number(f.id), String(f.nombre || f.familia_nombre).trim());
            }
        });
    }
    const descFacturaMap = window.pizarraDescalcesFacturaMap instanceof Map ? window.pizarraDescalcesFacturaMap : null;

    // Helper de Resolución de Nombre de Familia Búnker (Single Source of Truth)
    function obtenerPizarraFamiliaNombre(art) {
        if (art && art.familia_nombre && String(art.familia_nombre).trim()) {
            return String(art.familia_nombre).trim();
        }
        if (art && art.familia && String(art.familia).trim()) {
            return String(art.familia).trim();
        }
        if (art && art.nombre_familia && String(art.nombre_familia).trim()) {
            return String(art.nombre_familia).trim();
        }
        if (art && art.propiedades_dinamicas?.familia_nombre && String(art.propiedades_dinamicas.familia_nombre).trim()) {
            return String(art.propiedades_dinamicas.familia_nombre).trim();
        }
        if (art && art.familia_id !== undefined && art.familia_id !== null) {
            const famNom = famByIdMap.get(Number(art.familia_id));
            if (famNom) return famNom;
        }
        if (art && art.rubro && String(art.rubro).trim()) {
            return String(art.rubro).trim();
        }
        return 'Sin Familia';
    }

    // Single Source of Truth frontend para cobertura fiscal informal (paridad exacta con gobernanzaIvaService / costosGrafoService)
    window.calcularCoberturaFiscalInformalArt = function(art, costoBulto, ivaVentaPct, iibbPct = 4) {
        const costo = Number(costoBulto) || 0;
        if (!art || art.compra_tiene_credito_fiscal !== false || art.cobertura_fiscal_informal_activa !== true || costo <= 0) {
            return 0;
        }
        const modo = String(art.cobertura_fiscal_informal_modo || 'PARIDAD_GANANCIA').trim().toUpperCase();
        let factor = 0;
        if (modo === 'TASA_FIJA' || modo === 'FIJA' || modo === 'MODALIDAD_B') {
            factor = Math.max(0, Number(art.cobertura_fiscal_informal_pct || 0)) / 100;
        } else {
            const ivaDec = Math.max(0, Number(ivaVentaPct ?? 21)) / 100;
            const iibbDec = Math.max(0, Number(iibbPct ?? 4)) / 100;
            const denom = 1 - ivaDec - (iibbDec * (1 + ivaDec));
            factor = denom > 0.05 ? (ivaDec / denom) : ivaDec;
        }
        return Math.round((costo * factor + 1e-11) * 100) / 100;
    };

    const desarmeHijosByPackMap = new Map();
    todos.forEach(a => {
        const pCod = String(a?.origen_desarme_pack_codigo || '').trim().toUpperCase();
        const pUn = parseInt(a?.origen_desarme_unidades, 10) || 0;
        if (!pCod || pUn < 2) return;
        if (!desarmeHijosByPackMap.has(pCod)) desarmeHijosByPackMap.set(pCod, []);
        desarmeHijosByPackMap.get(pCod).push({
            articulo_id: a.articulo_id,
            descripcion_generada: a.descripcion_generada || a.descripcion || a.articulo_id,
            origen_desarme_unidades: pUn
        });
    });
    const listasCanalByIdMap = new Map();
    (master.listasPrecios || []).forEach(lp => {
        if (lp && lp.id !== undefined) {
            listasCanalByIdMap.set(Number(lp.id), String(lp.canal_comercial || 'MAYORISTA').toUpperCase());
        }
    });

    // Helper Unificado de Finanzas Búnker (Single Source of Truth)
    function obtenerFinanzasBunkerArticulo(art) {
        const kilosUnidad = parseFloat(art.kilos_unidad || 0);
        const curMaster = window.pizarraSimulacionMaster;
        const curListas = (curMaster && Array.isArray(curMaster.articulosListas)) ? curMaster.articulosListas : [];
        const articulosDelArt = (curMaster === master && curListas === articulosListasRef)
            ? (listasByArtMap.get(art.articulo_id) || [])
            : curListas.filter(la => la.articulo_numero === art.articulo_id);

        const listasActivasArt = articulosDelArt.filter(la => la.disponible !== false);
        const poolRefArt = listasActivasArt.length > 0 ? listasActivasArt : articulosDelArt;
        const listaPatron = poolRefArt.find(la => la.es_patron === true) ||
                            poolRefArt.find(la => la.lista_id === 1) ||
                            poolRefArt[0];

        let costoKilo = 0;
        let porcentajeIva = parseFloat(art.porcentaje_iva || 21);

        if (listaPatron) {
            if (listaPatron.iva !== null && listaPatron.iva !== undefined && !isNaN(parseFloat(listaPatron.iva))) {
                porcentajeIva = parseFloat(listaPatron.iva);
            }
            if (listaPatron.disponible !== false && listaPatron.costo_base_sobrescrito !== null && listaPatron.costo_base_sobrescrito !== undefined && parseFloat(listaPatron.costo_base_sobrescrito) > 0) {
                costoKilo = parseFloat(listaPatron.costo_base_sobrescrito);
            }
        }

        if (costoKilo === 0 && parseFloat(art.costo_base || 0) > 0 && kilosUnidad > 0) {
            costoKilo = parseFloat(art.costo_base) / kilosUnidad;
        } else if (costoKilo === 0 && listaPatron && listaPatron.costo_base_sobrescrito !== null && listaPatron.costo_base_sobrescrito !== undefined && parseFloat(listaPatron.costo_base_sobrescrito) > 0) {
            costoKilo = parseFloat(listaPatron.costo_base_sobrescrito);
        }

        const costoBulto = costoKilo * kilosUnidad;
        let listasDesfasadasCount = 0;
        const vOficial = (typeof window.consultarVeredictoOficialRadarSku === 'function')
            ? window.consultarVeredictoOficialRadarSku(art.articulo_id)
            : null;
        if (vOficial && vOficial.vigente) {
            listasDesfasadasCount = Number(vOficial.mayoristasCount || 0) + Number(vOficial.nodosCount || 0);
        } else if (costoBulto > 0 && articulosDelArt.length > 0) {
            articulosDelArt.forEach(la => {
                if (la.disponible === false) return;
                if (String(la.modo_calculo || 'AUTOMATIC').trim().toUpperCase() === 'MANUAL') return;
                const m = parseFloat(la.margen_ganancia || 0);
                const mo = (art.receta_dormida !== true && la.mano_obra_activa !== false) ? parseFloat(la.costo_tiempo || 0) : 0;
                const ivaBase = parseFloat(la.iva !== null && la.iva !== undefined ? la.iva : porcentajeIva);
                const modoIva = String(la.modo_iva || 'COMPLETO').toUpperCase();
                let ivaEf = ivaBase;
                if (modoIva === 'MEDIO') ivaEf = ivaBase / 2;
                else if (modoIva === 'SIN' || modoIva === 'EXENTO') ivaEf = 0;
                const cobMonto = window.calcularCoberturaFiscalInformalArt(art, costoBulto, ivaEf);
                const rawPEsp = (costoBulto * (1 + (m / 100)) + cobMonto + mo) * (1 + (ivaEf / 100));
                const canalLista = listasCanalByIdMap.get(Number(la.lista_id)) || String(la.canal_comercial || 'MAYORISTA').toUpperCase();
                const pEsp = canalLista === 'NODOS' ? Math.round(rawPEsp) : rawPEsp;
                const pGrab = parseFloat(la.precio_final || 0);
                if (Math.abs(pEsp - pGrab) > 1.00) listasDesfasadasCount++;
            });
        }

        return {
            costoKilo,
            costoBulto,
            porcentajeIva,
            listasDesfasadasCount
        };
    }
    window.obtenerFinanzasBunkerArticulo = obtenerFinanzasBunkerArticulo;

    function construirCardDirectaLDN1(art, infoDescalceFact) {
        const stockBultos = parseFloat(art.stock_consolidado || 0);
        const kilosUnidad = parseFloat(art.kilos_unidad || 0);
        const totalKilos = stockBultos * kilosUnidad;

        const finanzas = obtenerFinanzasBunkerArticulo(art);
        const costoBaseBulto = finanzas.costoBulto;
        const costoKilo = finanzas.costoKilo;
        const porcentajeIva = finanzas.porcentajeIva;

        // -------------------------------------------------------------------------
        // EVALUACIÓN DETERMINISTA DEL SEMÁFORO DE COSTOS ($/KG) VS INGREDIENTE FÁBRICA
        // -------------------------------------------------------------------------
        const ingsVincCard = ingsListByArtSkuLowerMap.get(String(art.articulo_id || '').trim().toLowerCase()) || [];
        const ingVinculado = ingsVincCard[0] || ingByArtSkuMap.get(art.articulo_id) || null;

        let badgeSemaforo = `<span class="art-badge-tipo" style="background: rgba(148, 163, 184, 0.15); color: #94a3b8; border: 1px solid rgba(148, 163, 184, 0.3);" title="Artículo sin ingrediente de fábrica vinculado">⚪ Sin Vínculo</span>`;
        let bordeSemaforoStyle = '';

        if (ingVinculado) {
            const costoIngKilo = parseFloat(ingVinculado.costo_patron || 0);
            const diffKilo = costoKilo - costoIngKilo;

            if (Math.abs(diffKilo) < 0.05) {
                badgeSemaforo = `<span class="art-badge-tipo success" style="box-shadow: 0 0 6px rgba(16, 185, 129, 0.3);" title="Costo $/kg del artículo es idéntico al del insumo en fábrica ($${costoKilo.toLocaleString('es-AR', {minimumFractionDigits: 2})}/kg)">🟢 Alineado 100%</span>`;
                bordeSemaforoStyle = 'border-color: rgba(16, 185, 129, 0.4);';
            } else if (costoKilo > costoIngKilo) {
                const diffFmt = diffKilo.toLocaleString('es-AR', {minimumFractionDigits: 2});
                const costoKiloFmt = costoKilo.toLocaleString('es-AR', {minimumFractionDigits: 2});
                badgeSemaforo = `
                    <div style="display: flex; flex-direction: column; gap: 4px; align-items: flex-start;">
                        <span class="art-badge-tipo danger" style="box-shadow: 0 0 8px rgba(239, 68, 68, 0.4); background: rgba(239, 68, 68, 0.18); color: #f87171; border: 1px solid rgba(239, 68, 68, 0.4);" title="Desfasaje positivo: El costo $/kg del artículo es mayor que en fábrica (+$${diffFmt}/kg)">🔴 Superior (+$${diffFmt}/kg)</span>
                        <button onclick="sincronizarIngredienteDesdeArticulo('${art.articulo_id}', ${ingVinculado.id})" 
                            style="background: rgba(239, 68, 68, 0.15); color: #f87171; border: 1px solid rgba(239, 68, 68, 0.4); padding: 2px 8px; border-radius: 5px; font-size: 0.7rem; font-weight: 700; cursor: pointer; transition: all 0.2s;"
                            title="Transferir $${costoKiloFmt}/kg al insumo en fábrica '${ingVinculado.nombre}'">
                            ⚡ Actualizar Insumo ($${costoKiloFmt}/kg)
                        </button>
                    </div>
                `;
                bordeSemaforoStyle = 'border-color: rgba(239, 68, 68, 0.45);';
            } else {
                const diffFmt = Math.abs(diffKilo).toLocaleString('es-AR', {minimumFractionDigits: 2});
                const costoKiloFmt = costoKilo.toLocaleString('es-AR', {minimumFractionDigits: 2});
                badgeSemaforo = `
                    <div style="display: flex; flex-direction: column; gap: 4px; align-items: flex-start;">
                        <span class="art-badge-tipo warning" style="box-shadow: 0 0 8px rgba(245, 158, 11, 0.4); background: rgba(245, 158, 11, 0.18); color: #fbbf24; border: 1px solid rgba(245, 158, 11, 0.4);" title="Alerta de margen: El costo $/kg del artículo está por debajo del insumo en fábrica (-$${diffFmt}/kg)">🟡 Inferior (-$${diffFmt}/kg)</span>
                        <button onclick="sincronizarIngredienteDesdeArticulo('${art.articulo_id}', ${ingVinculado.id})" 
                            style="background: rgba(245, 158, 11, 0.15); color: #fbbf24; border: 1px solid rgba(245, 158, 11, 0.4); padding: 2px 8px; border-radius: 5px; font-size: 0.7rem; font-weight: 700; cursor: pointer; transition: all 0.2s;"
                            title="Transferir $${costoKiloFmt}/kg al insumo en fábrica '${ingVinculado.nombre}'">
                            ⚡ Actualizar Insumo ($${costoKiloFmt}/kg)
                        </button>
                    </div>
                `;
                bordeSemaforoStyle = 'border-color: rgba(245, 158, 11, 0.45);';
            }
        }

        const card = document.createElement('div');
        const isSelected = Array.isArray(window.articulosSeleccionadosIds)
            ? window.articulosSeleccionadosIds.includes(art.articulo_id)
            : window.articuloSeleccionadoId === art.articulo_id;

        card.className = `articulo-card` + (isSelected ? ' active' : '');
        if (bordeSemaforoStyle && !isSelected) {
            card.style.cssText = bordeSemaforoStyle;
        }
        card.setAttribute('data-tooltip', `${art.descripcion_generada || art.descripcion} | Stock: ${stockBultos} bultos (${totalKilos.toFixed(1)} kg tot.) | Costo: $${costoBaseBulto.toLocaleString('es-AR', {minimumFractionDigits:2})}/bulto ($${costoKilo.toLocaleString('es-AR', {minimumFractionDigits:2})}/kg) [CTRL+Clic para multiselección]`);
        card.onclick = (e) => {
            if (typeof window.seleccionarArticuloMulti === 'function') {
                window.seleccionarArticuloMulti(art.articulo_id, e);
            } else if (typeof window.seleccionarArticulo === 'function') {
                window.seleccionarArticulo(art.articulo_id);
            }
        };

        const badgeIva = `<span class="art-badge-tipo warning" title="IVA Implícito en Búnker">IVA ${porcentajeIva}%</span>`;
        const origenDesarmePack = String(art.origen_desarme_pack_codigo || '').trim();
        const origenDesarmeUnid = parseInt(art.origen_desarme_unidades, 10) || 0;
        const hijosDesarme = desarmeHijosByPackMap.get(String(art.articulo_id || '').trim().toUpperCase()) || [];
        let badgeDesarmeHtml = '';
        if (origenDesarmePack && origenDesarmeUnid >= 2) {
            badgeDesarmeHtml = `<div style="margin-top: 4px;"><span style="display:inline-flex;align-items:center;gap:4px;width:100%;box-sizing:border-box;padding:2px 6px;border-radius:4px;background:rgba(6,182,212,0.16);border:1px solid rgba(6,182,212,0.42);color:#67e8f9;font-size:0.67rem;font-weight:700;" title="Unidad derivada por desarme Top-Down: su costo y disponibilidad provienen del pack cerrado [${origenDesarmePack}] ÷ ${origenDesarmeUnid}">🔓 Desarme ← ${origenDesarmePack} (÷${origenDesarmeUnid})</span></div>`;
        } else if (hijosDesarme.length > 0) {
            const listaHijosTxt = hijosDesarme.map(h => `${h.articulo_id} (×${h.origen_desarme_unidades})`).join(', ');
            badgeDesarmeHtml = `<div style="margin-top: 4px;"><span style="display:inline-flex;align-items:center;gap:4px;width:100%;box-sizing:border-box;padding:2px 6px;border-radius:4px;background:rgba(99,102,241,0.16);border:1px solid rgba(99,102,241,0.42);color:#a5b4fc;font-size:0.67rem;font-weight:700;" title="Pack origen: al actualizar su costo se propaga automáticamente a ${listaHijosTxt}">📦 Abastece a ${listaHijosTxt}</span></div>`;
        }
        const badgeCoberturaFiscalHtml = (art.compra_tiene_credito_fiscal === false && art.cobertura_fiscal_informal_activa === true)
            ? `<div style="margin-top: 3px;"><span style="display:inline-flex;align-items:center;gap:4px;padding:1px 6px;border-radius:4px;background:rgba(16,185,129,0.12);border:1px solid rgba(16,185,129,0.32);color:#6ee7b7;font-size:0.63rem;font-weight:700;" title="Compra sin crédito fiscal con cobertura informal activa (${art.cobertura_fiscal_informal_modo || 'PARIDAD_GANANCIA'})">🛡️ Cobertura ${String(art.cobertura_fiscal_informal_modo || 'PARIDAD_GANANCIA') === 'TASA_FIJA' ? `${Number(art.cobertura_fiscal_informal_pct || 0)}%` : 'PARIDAD'}</span></div>`
            : '';
        const badgeDescalceFacturaHtml = infoDescalceFact ? (() => {
            const partes = [];
            if (infoDescalceFact.descalce_iva) partes.push(`IVA Factura ${infoDescalceFact.iva_factura}%`);
            if (infoDescalceFact.desvio_costo) partes.push(`Costo ${infoDescalceFact.diff_costo_pct > 0 ? '+' : ''}${infoDescalceFact.diff_costo_pct}%`);
            if (infoDescalceFact.compra_informal) partes.push('Informal 0%');
            const bgColor = infoDescalceFact.descalce_iva ? 'rgba(239, 68, 68, 0.18)' : 'rgba(245, 158, 11, 0.16)';
            const bdColor = infoDescalceFact.descalce_iva ? 'rgba(239, 68, 68, 0.45)' : 'rgba(245, 158, 11, 0.45)';
            const txColor = infoDescalceFact.descalce_iva ? '#fca5a5' : '#fde68a';
            return `<div style="margin-top: 4px;"><button type="button" onclick="event.stopPropagation(); abrirModuloConciliacionIA('${art.articulo_id}', null, { tab_inicial: 'FACTURAS_REALES' })" style="width: 100%; text-align: left; background: ${bgColor}; border: 1px solid ${bdColor}; color: ${txColor}; border-radius: 4px; padding: 2px 6px; font-size: 0.67rem; font-weight: 700; cursor: pointer;" title="Revisar en Solapa Facturas / Compras Reales (${infoDescalceFact.proveedor_nombre})">🧾 ${partes.join(' · ')} →</button></div>`;
        })() : '';
        const badgeCompraDirectaHtml = art.receta_dormida === true
            ? `<div style="margin-top: 4px; display: flex; align-items: center; justify-content: space-between; gap: 4px; padding: 3px 6px; border-radius: 4px; background: rgba(245, 158, 11, 0.14); border: 1px solid rgba(245, 158, 11, 0.35);">
                 <span style="font-size: 0.67rem; font-weight: 700; color: #fcd34d;" title="Artículo con receta física pausada: se abastece como Compra Directa en LDN 1 (M.O. efectiva $0)">🛒 Compra Directa (Receta pausada)</span>
                 <button type="button" onclick="event.stopPropagation(); window.conmutarModoAbastecimientoArticulo('${art.articulo_id}', 'PRODUCCION_PROPIA')" style="background: rgba(16, 185, 129, 0.18); border: 1px solid rgba(16, 185, 129, 0.45); color: #6ee7b7; padding: 2px 6px; border-radius: 4px; font-size: 0.65rem; font-weight: 800; cursor: pointer; white-space: nowrap;" title="Reactivar receta en LAMDA (volver a LDN 2 Producción Propia sin alterar precios B2B)">⇄ Producción Propia</button>
               </div>`
            : '';

        const badgeIngVinculadoHtml = ingVinculado
            ? `<div style="margin-top: 4px;">
                 <button type="button" onclick="event.stopPropagation(); if (typeof window.enfocarIngredienteVinculadoEnLDN1 === 'function') window.enfocarIngredienteVinculadoEnLDN1('${art.articulo_id}', ${ingVinculado.id});"
                     style="width: 100%; text-align: left; display: flex; align-items: center; gap: 5px; padding: 3px 7px; border-radius: 5px; font-size: 0.69rem; font-weight: ${isSelected ? '800' : '600'}; cursor: pointer; box-sizing: border-box; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; ${isSelected ? 'background: rgba(16, 185, 129, 0.20); border: 1px solid #10b981; color: #a7f3d0; box-shadow: 0 0 8px rgba(16, 185, 129, 0.25);' : 'background: rgba(6, 182, 212, 0.10); border: 1px solid rgba(6, 182, 212, 0.30); color: #7dd3fc;'}"
                     title="Ingrediente vinculado: [#${ingVinculado.id}] ${ingVinculado.nombre}${ingsVincCard.length > 1 ? ` (y ${ingsVincCard.length - 1} más)` : ''}. Hacé clic para verlo destacado abajo.">
                     <span style="overflow:hidden; text-overflow:ellipsis;">🔗 Ingrediente: [#${ingVinculado.id}] ${ingVinculado.nombre}${ingsVincCard.length > 1 ? ` (+${ingsVincCard.length - 1})` : ''}</span>
                 </button>
               </div>`
            : '';

        const detailsOpenAttr = window.pizarraCardsDetalleAbierto ? 'open' : '';

        card.innerHTML = `
            <div>
                <div style="display: flex; justify-content: space-between; align-items: center; gap: 6px; margin-bottom: 2px;">
                    <div class="art-code">${art.articulo_id}</div>
                    <button onclick="event.stopPropagation(); abrirModuloConciliacionIA('${art.articulo_id}')" 
                        style="background: linear-gradient(135deg, #6366f1, #8b5cf6); color: white; border: none; padding: 2px 7px; border-radius: 4px; font-size: 0.66rem; font-weight: 700; cursor: pointer; box-shadow: 0 0 6px rgba(139, 92, 246, 0.35); white-space: nowrap;" 
                        title="Abrir Mesa Integrada de Fuentes de Reposición (Tabla B4.1 & Lotes Supabase)">
                        🤖 Conciliar IA
                    </button>
                </div>
                <div class="art-name-compact" title="${art.descripcion_generada || art.descripcion}">${art.descripcion_generada || art.descripcion}</div>
            </div>
            <div style="margin-top: 6px; display: flex; justify-content: space-between; align-items: center; gap: 6px; font-size: 0.74rem; background: rgba(0, 0, 0, 0.25); padding: 4px 7px; border-radius: 5px; border: 1px solid rgba(245, 158, 11, 0.16);">
                <span style="color: #f59e0b; font-weight: 700;" title="Costo total del bulto cerrado provisto por Búnker">💰 $${costoBaseBulto.toLocaleString('es-AR', {minimumFractionDigits: 2})}</span>
                <button onclick="event.stopPropagation(); abrirEdicionManualCostoIva('${art.articulo_id}')" 
                    style="background: rgba(96, 165, 250, 0.15); color: #60a5fa; border: 1px solid rgba(96, 165, 250, 0.3); border-radius: 4px; padding: 1px 6px; font-size: 0.69rem; font-weight: 600; cursor: pointer; transition: all 0.2s;" 
                    title="Editar manualmente el Costo $/kg e IVA de este artículo">
                    ✏️ $${costoKilo.toLocaleString('es-AR', {minimumFractionDigits: 2})}/kg
                </button>
            </div>
            ${badgeIngVinculadoHtml}
            ${badgeCompraDirectaHtml}
            ${badgeDescalceFacturaHtml}
            ${finanzas.listasDesfasadasCount > 0 ? `<div style="margin-top: 5px; padding: 4px 7px; border-radius: 5px; background: rgba(245, 158, 11, 0.18); border: 1px solid rgba(245, 158, 11, 0.45); display: flex; justify-content: space-between; align-items: center; gap: 6px; font-size: 0.69rem; color: #fde68a;" title="Hay ${finanzas.listasDesfasadasCount} lista(s) de venta cuyo precio final grabado en BD no refleja este costo de ${costoBaseBulto.toLocaleString('es-AR', {minimumFractionDigits: 2})}/bulto"><span>🟠 ${finanzas.listasDesfasadasCount} lista(s) sin recalcular</span><button onclick="event.stopPropagation(); abrirEdicionManualCostoIva('${art.articulo_id}')" style="background: linear-gradient(135deg, #f59e0b, #ea580c); color: white; border: none; border-radius: 4px; padding: 2px 7px; font-size: 0.66rem; font-weight: 800; cursor: pointer; white-space: nowrap;">⚡ Actualizar</button></div>` : ''}
            <div style="margin-top: 5px; display: flex; align-items: center; justify-content: space-between; gap: 6px;">
                ${badgeSemaforo}
            </div>
            <details class="pizarra-card-details" ${detailsOpenAttr} onclick="event.stopPropagation()">
                <summary>▸ Ver stock, IVA y detalles</summary>
                <div class="pizarra-card-details-body">
                    <div class="art-stock-info" style="display: flex; justify-content: space-between; align-items: center; font-size: 0.71rem; padding-bottom: 4px; border-bottom: 1px dashed rgba(255, 255, 255, 0.08);">
                        <span style="color: var(--text-secondary);">Stock: <strong style="color: ${stockBultos > 0 ? '#10b981' : '#ef4444'}; font-weight: 700;">${stockBultos.toLocaleString('es-AR')} bultos</strong></span>
                        <span style="color: #06b6d4; font-weight: 600;" title="Totalidad de kilos disponibles en depósito">📦 ${totalKilos.toFixed(1).replace('.', ',')} kg tot.</span>
                    </div>
                    <div style="display: flex; justify-content: space-between; align-items: center; font-size: 0.70rem; color: #94a3b8; margin-top: 4px;">
                        <span>${kilosUnidad.toFixed(2)} kg/bulto</span>
                        ${badgeIva}
                    </div>
                    ${badgeDesarmeHtml}
                    ${badgeCoberturaFiscalHtml}
                </div>
            </details>
        `;
        return card;
    }

    const familiasMap = new Map();

    todos.forEach(art => {
        const esPack = art.pack_hijo_codigo && art.pack_hijo_codigo.trim() !== '';
        if (esPack) return;
        if (art.tiene_receta === true) return; // Solo artículos directos sin receta

        // Excluir artículos de producción interna (APs y UPs) de la Comercialización Directa de LDN 1
        const famNombre = String(art.familia_nombre || art.familia || '').toLowerCase().trim();
        const descLower = String(art.descripcion || '').toLowerCase().trim();
        const esProduccionInterna = famNombre === 'produccion' ||
                                    descLower === 'articulo puente' ||
                                    descLower === 'unidad productiva' ||
                                    String(art.articulo_id || '').startsWith('PROD');
        if (esProduccionInterna) return;

        let matchQuery = true;
        if (searchTerms.length > 0) {
            const searchableText = window.obtenerTextoBusquedaArticulo(art);
            matchQuery = (window.LamdaBusqueda && typeof window.LamdaBusqueda.cumpleTerminosLamda === 'function')
                ? window.LamdaBusqueda.cumpleTerminosLamda(searchableText, searchTerms)
                : searchTerms.every(term => searchableText.includes(term));
        }

        if (!matchQuery) return;

        const infoDescalceFact = descFacturaMap ? descFacturaMap.get(String(art.articulo_id || '').trim().toUpperCase()) : null;
        if (window.filtroDescalcesFacturaActivo === true) {
            if (!infoDescalceFact) return;
            const subF = String(window.subfiltroDescalcesFactura || 'TODOS').toUpperCase();
            if (subF === 'IVA' && !infoDescalceFact.descalce_iva) return;
            if (subF === 'COSTO' && !infoDescalceFact.desvio_costo) return;
            if (subF === 'INFORMAL' && !infoDescalceFact.compra_informal) return;
        }

        directosSinRecetaVisibles.push(art);
        countSin++;

        const kilosUnidad = parseFloat(art.kilos_unidad || 0);

        // Clasificar en mapa jerárquico Nivel 1 & Nivel 2 (construcción lazy del DOM solo al desplegar)
        const famName = obtenerPizarraFamiliaNombre(art);
        const famIdKey = art.familia_id ? String(art.familia_id) : famName.toLowerCase().replace(/\s+/g, '_');
        const apRaw = art.propiedades_dinamicas?.articulo_principal;
        const apTxt = (apRaw && typeof apRaw === 'object') ? (apRaw.valor || apRaw.termino || '') : apRaw;
        const subfamName = String(apTxt || art.descripcion || 'Sin Atributo Principal').trim();
        const subfamKey = `${famIdKey}___${subfamName.toLowerCase()}`;

        if (!familiasMap.has(famIdKey)) {
            familiasMap.set(famIdKey, {
                famKey: famIdKey,
                famName: famName,
                subfamiliasMap: new Map()
            });
        }
        const famObj = familiasMap.get(famIdKey);
        if (!famObj.subfamiliasMap.has(subfamKey)) {
            famObj.subfamiliasMap.set(subfamKey, {
                subfamKey: subfamKey,
                subfamName: subfamName,
                cards: []
            });
        }
        famObj.subfamiliasMap.get(subfamKey).cards.push({ art, kilosUnidad, infoDescalceFact });
    });

    // RENDERIZADO JERÁRQUICO EN EL DOM DE gridSinReceta
    if (directosSinRecetaVisibles.length === 0) {
        gridSinReceta.innerHTML = '<div class="empty-state">No se encontraron artículos directos (sin receta).</div>';
    } else {
        const familiasArray = Array.from(familiasMap.values()).sort((a, b) => a.famName.localeCompare(b.famName));

        if (!searchTerms.length) {
            console.log(`🌳 [VIGÍA-FAMILIAS] Se detectaron ${familiasArray.length} familias en [LDN 1]:`, familiasArray.map(f => `${f.famName} (${Array.from(f.subfamiliasMap.values()).reduce((acc, s) => acc + s.cards.length, 0)} arts)`).join(', '));
        }

        familiasArray.forEach(famObj => {
            const isFamExpanded = hayBusquedaActiva
                ? !(window._pizarraSearchFamColapsadas && window._pizarraSearchFamColapsadas.has(famObj.famKey))
                : ((window.pizarraFamiliasDesplegadas && typeof window.pizarraFamiliasDesplegadas.has === 'function')
                    ? window.pizarraFamiliasDesplegadas.has(famObj.famKey)
                    : false);
            const isFamCollapsed = !isFamExpanded;

            const subfamiliasArray = Array.from(famObj.subfamiliasMap.values()).sort((a, b) => a.subfamName.localeCompare(b.subfamName));
            let totalArtsInFam = 0;
            subfamiliasArray.forEach(s => totalArtsInFam += s.cards.length);

            const famContainer = document.createElement('div');
            famContainer.className = 'pizarra-familia-group';
            famContainer.style.cssText = 'grid-column: 1 / -1; width: 100%; margin-bottom: 3px; background: rgba(15, 23, 42, 0.5); border: 1px solid rgba(168, 85, 247, 0.35); border-radius: 6px; overflow: hidden; box-shadow: 0 2px 6px rgba(0, 0, 0, 0.2);';

            const famHeader = document.createElement('div');
            famHeader.className = 'pizarra-fam-header';
            famHeader.style.cssText = 'padding: 8px 14px; background: linear-gradient(90deg, rgba(126, 34, 206, 0.3) 0%, rgba(88, 28, 135, 0.2) 100%); border-left: 5px solid #a855f7; cursor: pointer; user-select: none; display: flex; align-items: center; justify-content: space-between; border-bottom: 1px solid rgba(168, 85, 247, 0.2);';
            famHeader.onclick = (e) => window.togglePizarraColapsarFamilia(famObj.famKey, e);

            famHeader.innerHTML = `
                <div style="display: flex; align-items: center; gap: 10px; font-weight: 700; color: #c084fc; font-size: 0.95rem;">
                    <span style="font-size: 0.85rem; width: 16px; text-align: center; color: #a855f7;">${isFamCollapsed ? '▶' : '▼'}</span>
                    <span>🌳 FAMILIA: <strong style="color: #f3e8ff; text-transform: uppercase; letter-spacing: 0.5px;">${famObj.famName}</strong></span>
                    <span style="background: rgba(168, 85, 247, 0.25); color: #e9d5ff; padding: 2px 9px; border-radius: 12px; font-size: 0.75rem; font-weight: 700; border: 1px solid rgba(168, 85, 247, 0.4);">${totalArtsInFam} artículo${totalArtsInFam === 1 ? '' : 's'}</span>
                </div>
                <div style="font-size: 0.78rem; color: #c084fc; font-weight: 600;">
                    ${isFamCollapsed ? 'Desplegar ➕' : 'Replegar ➖'}
                </div>
            `;
            famContainer.appendChild(famHeader);

            if (!isFamCollapsed) {
                const subBody = document.createElement('div');
                subBody.style.cssText = 'padding: 4px 6px; width: 100%;';

                subfamiliasArray.forEach(subObj => {
                    const isSubExpanded = hayBusquedaActiva
                        ? !(window._pizarraSearchSubColapsadas && window._pizarraSearchSubColapsadas.has(subObj.subfamKey))
                        : ((window.pizarraSubfamiliasDesplegadas && typeof window.pizarraSubfamiliasDesplegadas.has === 'function')
                            ? window.pizarraSubfamiliasDesplegadas.has(subObj.subfamKey)
                            : false);
                    const isSubCollapsed = !isSubExpanded;
                    subObj.cards.sort((a, b) => a.kilosUnidad - b.kilosUnidad);

                    const subContainer = document.createElement('div');
                    subContainer.className = 'pizarra-subfam-group';
                    subContainer.style.cssText = 'margin-bottom: 3px; background: rgba(30, 41, 59, 0.6); border: 1px solid rgba(56, 189, 248, 0.3); border-radius: 5px; overflow: hidden; width: 100%;';

                    const subHeader = document.createElement('div');
                    subHeader.className = 'pizarra-subfam-header';
                    subHeader.style.cssText = 'padding: 6px 12px; background: linear-gradient(90deg, rgba(2, 132, 199, 0.25) 0%, rgba(3, 105, 161, 0.15) 100%); border-left: 4px solid #38bdf8; cursor: pointer; user-select: none; display: flex; align-items: center; justify-content: space-between; border-bottom: 1px solid rgba(56, 189, 248, 0.2);';
                    subHeader.onclick = (e) => window.togglePizarraColapsarSubfamilia(subObj.subfamKey, e);

                    subHeader.innerHTML = `
                        <div style="display: flex; align-items: center; gap: 8px; font-weight: 700; color: #38bdf8; font-size: 0.88rem;">
                            <span style="font-size: 0.78rem; width: 14px; text-align: center; color: #0284c7;">${isSubCollapsed ? '▶' : '▼'}</span>
                            <span>🏷️ ATRIBUTO: <strong style="color: #e0f2fe; text-transform: uppercase;">${subObj.subfamName}</strong></span>
                            <span style="background: rgba(56, 189, 248, 0.25); color: #bae6fd; padding: 1px 8px; border-radius: 10px; font-size: 0.72rem; font-weight: 700; border: 1px solid rgba(56, 189, 248, 0.4);">${subObj.cards.length} artículo${subObj.cards.length === 1 ? '' : 's'}</span>
                        </div>
                        <div style="font-size: 0.75rem; color: #38bdf8; font-weight: 600;">
                            ${isSubCollapsed ? 'Desplegar ➕' : 'Replegar ➖'}
                        </div>
                    `;
                    subContainer.appendChild(subHeader);

                    if (!isSubCollapsed) {
                        const cardsGrid = document.createElement('div');
                        cardsGrid.className = 'articulos-grid';
                        cardsGrid.style.cssText = 'display: grid; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); gap: 10px; padding: 10px; width: 100%;';
                        subObj.cards.forEach(cItem => {
                            cardsGrid.appendChild(construirCardDirectaLDN1(cItem.art, cItem.infoDescalceFact));
                        });
                        subContainer.appendChild(cardsGrid);
                    }

                    subBody.appendChild(subContainer);
                });

                famContainer.appendChild(subBody);
            }

            gridSinReceta.appendChild(famContainer);
        });
    }

    // -------------------------------------------------------------------------
    // PASO 2: Resolver los Artículos Seleccionados (Soporte Multiselección CTRL+Clic)
    // Debe corresponder estrictamente a los artículos VISIBLES en la búsqueda
    // -------------------------------------------------------------------------
    if (!Array.isArray(window.articulosSeleccionadosIds) || window.articulosSeleccionadosIds.length === 0) {
        window.articulosSeleccionadosIds = window.articuloSeleccionadoId ? [window.articuloSeleccionadoId] : [];
    }

    let seleccionadosVisibles = directosSinRecetaVisibles.filter(a => window.articulosSeleccionadosIds.includes(a.articulo_id));

    // Continuidad automática LDN 1 -> LDN 2: si hay bulto raíz seleccionado en LDN 1 y pasamos a LDN 2 con texto en el buscador
    if (Number(window.contextoLDN || 1) === 2 && seleccionadosVisibles.length === 0 && window.articuloRaizTrazadoId && !window.deseleccionManual && !window.ingredienteSeleccionadoId) {
        const raizObj = todos.find(a => a.articulo_id === window.articuloRaizTrazadoId);
        if (raizObj) {
            seleccionadosVisibles = [raizObj];
        }
    }

    // Si el usuario deseleccionó manualmente o no hay selección activa, mantener estado neutral sin forzar auto-selección
    if (window.deseleccionManual || (!window.articuloSeleccionadoId && !window.ingredienteSeleccionadoId && seleccionadosVisibles.length === 0)) {
        seleccionadosVisibles = [];
        window.articulosSeleccionadosIds = [];
        window.articuloSeleccionadoId = null;
    }

    const articuloSeleccionadoObj = seleccionadosVisibles[0] || null;

    // -------------------------------------------------------------------------
    // PASO 3: Partición Única y Exhaustiva del 100% de Ingredientes + Búsqueda Soberana
    // -------------------------------------------------------------------------
    const particion = window.particionarIngredientesPizarra(master);

    // Resolver SIEMPRE los ingredientes vinculados a los artículos seleccionados (incluso con búsqueda activa)
    const ingsVinculadosASeleccion = [];
    const idsVinculadosASeleccionSet = new Set();
    if (seleccionadosVisibles.length > 0) {
        const selIdsLower = seleccionadosVisibles.map(a => String(a.articulo_id || '').trim().toLowerCase());
        const selArtIds = seleccionadosVisibles.map(a => a.articulo_id);

        const ingsDirectos = ingredientesList.filter(i => {
            const vincNum = String(i.articulo_vinculado_numero || '').trim().toLowerCase();
            const vincArray = Array.isArray(i.bunker_articulos)
                ? i.bunker_articulos.map(b => String(b.codigo || b.articulo_id || b.bunker_articulo_id || '').trim().toLowerCase())
                : [];

            return selIdsLower.includes(vincNum) ||
                vincArray.some(code => selIdsLower.includes(code)) ||
                selIdsLower.includes(String(i.id)) ||
                (i.codigo && selIdsLower.includes(String(i.codigo).toLowerCase()));
        });

        const recsDelSel = recetasList.filter(r => selArtIds.includes(r.articulo_numero));
        const recIds = recsDelSel.map(r => r.id);
        const ingIdsInRec = recetaIngredientesList.filter(ri => recIds.includes(ri.receta_id)).map(ri => ri.ingrediente_id);
        const ingsReceta = ingredientesList.filter(i => ingIdsInRec.includes(i.id));

        [...ingsDirectos, ...ingsReceta].forEach(i => {
            if (!idsVinculadosASeleccionSet.has(i.id)) {
                idsVinculadosASeleccionSet.add(i.id);
                ingsVinculadosASeleccion.push(i);
            }
        });
    }

    const ingMap = new Map();
    if (Number(window.contextoLDN || 1) === 2 && seleccionadosVisibles.length > 0) {
        // En LDN 2 con bulto seleccionado desde LDN 1: enfocar estrictamente sus ingredientes vinculados
        ingsVinculadosASeleccion.forEach(i => ingMap.set(i.id, i));
    } else if (hayBusquedaActiva) {
        particion.materiasPrimasVinculadas.forEach(i => {
            const meta = particion.metaPorIngId.get(i.id);
            if (window.coincideBusquedaIngredientePizarra(i, queryRaw, searchTerms, meta ? meta.extraTokens : [])) {
                ingMap.set(i.id, i);
            }
        });
        // Garantizar que el ingrediente vinculado al artículo seleccionado SIEMPRE esté presente aunque el texto buscado sea distinto
        ingsVinculadosASeleccion.forEach(i => ingMap.set(i.id, i));
    } else if (seleccionadosVisibles.length > 0) {
        ingsVinculadosASeleccion.forEach(i => ingMap.set(i.id, i));
    } else if (window.ingredienteSeleccionadoId) {
        const ingSel = ingredientesList.find(i => i.id === window.ingredienteSeleccionadoId);
        if (ingSel) {
            ingMap.set(ingSel.id, ingSel);
        }
    } else {
        // Estado neutral sin búsqueda ni selección: mostrar catálogo completo de Materias Primas Vinculadas
        particion.materiasPrimasVinculadas.forEach(i => ingMap.set(i.id, i));
    }

    const ingredientesAsociados = Array.from(ingMap.values());
    const puenteAPVisibles = hayBusquedaActiva
        ? particion.insumosPuenteAP.filter(ing => {
            const meta = particion.metaPorIngId.get(ing.id);
            return window.coincideBusquedaIngredientePizarra(ing, queryRaw, searchTerms, meta ? meta.extraTokens : []);
        })
        : particion.insumosPuenteAP.slice();
    const huerfanosVisibles = hayBusquedaActiva
        ? particion.ingredientesHuerfanos.filter(ing => {
            const meta = particion.metaPorIngId.get(ing.id);
            return window.coincideBusquedaIngredientePizarra(ing, queryRaw, searchTerms, meta ? meta.extraTokens : []);
        })
        : particion.ingredientesHuerfanos.slice();

    const esModoFocoSinVinculo = (seleccionadosVisibles.length > 0 && ingsVinculadosASeleccion.length === 0);
    const idsIngredientesAsociados = window.ingredienteSeleccionadoId
        ? [Number(window.ingredienteSeleccionadoId)]
        : (seleccionadosVisibles.length > 0
            ? Array.from(idsVinculadosASeleccionSet)
            : (hayBusquedaActiva
                ? Array.from(new Set([
                    ...ingredientesAsociados.map(i => i.id),
                    ...puenteAPVisibles.map(i => i.id),
                    ...huerfanosVisibles.map(i => i.id)
                ]))
                : []));

    // -------------------------------------------------------------------------
    // PASO 4: Renderizar Acordeón 3 (Materias Primas Vinculadas / Relacionado)
    // -------------------------------------------------------------------------
    const accIngredientesEl = document.getElementById('accordion-ingredientes-relacionados') || (gridIngredientes ? gridIngredientes.closest('.accordion-item') : null);
    if (gridIngredientes) {
        if (ingredientesAsociados.length === 0) {
            if (hayBusquedaActiva) {
                gridIngredientes.innerHTML = '<div class="empty-state" style="grid-column: 1/-1;">No se encontraron materias primas vinculadas con ese filtro.</div>';
                setEstadoAcordeon(accIngredientesEl, false);
            } else {
                const emptyCard = document.createElement('div');
                emptyCard.className = 'articulo-card empty-link-card';
                emptyCard.style.gridColumn = '1 / -1';
                emptyCard.style.border = '1px dashed #f59e0b';
                emptyCard.style.background = 'rgba(245, 158, 11, 0.06)';
                emptyCard.style.padding = '14px';
                emptyCard.style.borderRadius = '10px';
                emptyCard.style.display = 'flex';
                emptyCard.style.flexDirection = 'column';
                emptyCard.style.alignItems = 'center';
                emptyCard.style.gap = '8px';
                emptyCard.style.textAlign = 'center';

                if (seleccionadosVisibles.length === 1 && articuloSeleccionadoObj) {
                    const cleanArtDesc = (articuloSeleccionadoObj.descripcion_generada || articuloSeleccionadoObj.descripcion || '').replace(/'/g, "\\'");
                    emptyCard.innerHTML = `
                        <div style="font-size: 0.88rem; font-weight: 700; color: #fbbf24; display: flex; align-items: center; gap: 6px;">
                            <span>⚠️ Sin Ingrediente de Fábrica Vinculado Estructuralmente</span>
                        </div>
                        <div style="font-size: 0.76rem; color: #cbd5e1; max-width: 520px; line-height: 1.4;">
                            El artículo seleccionado <strong style="color: #38bdf8;">[${articuloSeleccionadoObj.articulo_id}] ${articuloSeleccionadoObj.descripcion_generada || articuloSeleccionadoObj.descripcion}</strong> no posee un puntero registrado en la tabla de ingredientes de PostgreSQL.
                        </div>
                        <button class="btn btn-primary" onclick="abrirModalVinculacionEstructural('${articuloSeleccionadoObj.articulo_id}', '${cleanArtDesc}')" style="margin-top: 4px; padding: 6px 14px; font-size: 0.78rem; background: #0284c7; border: 1px solid #0369a1; border-radius: 6px; cursor: pointer; color: white; font-weight: 600; display: inline-flex; align-items: center; gap: 6px;">
                            🔗 Vincular Ingrediente de Fábrica (BD Estructural)
                        </button>
                    `;

                    // Auto-expandir el Acordeón 3 (Insumos) solo en selección única sin vínculo
                    setEstadoAcordeon(accIngredientesEl, true);
                } else if (seleccionadosVisibles.length > 1) {
                    emptyCard.innerHTML = `
                        <div style="font-size: 0.88rem; font-weight: 700; color: #f59e0b; display: flex; align-items: center; gap: 6px;">
                            <span>⚠️ Multiselección Activa (${seleccionadosVisibles.length} Artículos Seleccionados)</span>
                        </div>
                        <div style="font-size: 0.76rem; color: #cbd5e1; max-width: 520px; line-height: 1.4;">
                            Ninguno de los artículos seleccionados posee un ingrediente de fábrica vinculado. La herramienta de vinculación requiere seleccionar <strong>exactamente 1 solo artículo</strong>.
                        </div>
                        <button class="btn btn-secondary" disabled style="margin-top: 4px; padding: 6px 14px; font-size: 0.78rem; background: #334155; border: 1px solid #475569; border-radius: 6px; cursor: not-allowed; color: #94a3b8; font-weight: 600; display: inline-flex; align-items: center; gap: 6px; opacity: 0.65;" title="Deshabilitado: Selecciona 1 solo artículo para vincular">
                            🔒 Vincular Ingrediente (Requiere 1 solo artículo seleccionado)
                        </button>
                    `;
                } else {
                    emptyCard.innerHTML = `
                        <div style="font-size: 0.80rem; color: #94a3b8;">
                            No hay materias primas vinculadas registradas en fábrica.
                        </div>
                    `;
                }

                gridIngredientes.appendChild(emptyCard);
            }
        } else {
            const skuCtxPrimario = (articuloSeleccionadoObj && articuloSeleccionadoObj.articulo_id) || '';
            const hayMultiIngAsociados = ingredientesAsociados.length >= 2;
            const haySeleccionConVinc = seleccionadosVisibles.length > 0 && idsVinculadosASeleccionSet.size > 0;
            const skusSelBadge = seleccionadosVisibles.map(a => a.articulo_id).join(', ');
            const ingredientesAsociadosOrdenados = [...ingredientesAsociados].sort((a, b) => {
                const aVinc = idsVinculadosASeleccionSet.has(a.id);
                const bVinc = idsVinculadosASeleccionSet.has(b.id);
                if (aVinc !== bVinc) return aVinc ? -1 : 1;
                const aPrim = skuCtxPrimario ? window.esVinculoPrimarioBultoIngrediente(skuCtxPrimario, a.id) : false;
                const bPrim = skuCtxPrimario ? window.esVinculoPrimarioBultoIngrediente(skuCtxPrimario, b.id) : false;
                if (aPrim !== bPrim) return aPrim ? -1 : 1;
                const aParts = window.contarParticipacionesActivasIngredientePizarra(a.id);
                const bParts = window.contarParticipacionesActivasIngredientePizarra(b.id);
                const aRes = !a.es_insumo && aParts === 0;
                const bRes = !b.es_insumo && bParts === 0;
                if (aRes !== bRes) return aRes ? 1 : -1;
                return bParts - aParts;
            });

            if (haySeleccionConVinc && accIngredientesEl) {
                setEstadoAcordeon(accIngredientesEl, true);
            }

            ingredientesAsociadosOrdenados.forEach(ing => {
                countIng++;
                const esVincASeleccion = idsVinculadosASeleccionSet.has(ing.id);
                const participacionesActivas = window.contarParticipacionesActivasIngredientePizarra(ing.id);
                const enReserva = !ing.es_insumo && participacionesActivas === 0;
                const stockActualKg = parseFloat(ing.stock_actual !== undefined && ing.stock_actual !== null ? ing.stock_actual : (ing.stock_potencial || 0));
                const stockBultosCerrados = parseInt(ing.stock_bultos || 0);
                const costoPatron = parseFloat(ing.costo_patron || 0);
                const ivaVal = ing.porcentaje_iva || ing.iva || 21;

                let loteAsignado = null;
                if (Array.isArray(ing.lotes_cajas_cerradas) && ing.lotes_cajas_cerradas.length > 0) {
                    loteAsignado = ing.lotes_cajas_cerradas[0];
                } else if (lotesList && lotesList.length > 0) {
                    loteAsignado = lotesList.find(l => 
                        (ing.articulo_vinculado_numero && l.destino_id === ing.articulo_vinculado_numero) || 
                        l.destino_id === ing.id.toString() ||
                        (ing.codigo && l.destino_id === ing.codigo.toString())
                    );
                }

                // Consolidar todos los artículos vinculados en la relación N->1 antes de armar handlers
                let vinculosCodigos = [];
                if (Array.isArray(ing.bunker_articulos) && ing.bunker_articulos.length > 0) {
                    vinculosCodigos = ing.bunker_articulos.map(b => b.codigo || b.articulo_id).filter(Boolean);
                }
                if (ing.articulo_vinculado_numero && !vinculosCodigos.includes(ing.articulo_vinculado_numero)) {
                    vinculosCodigos.unshift(ing.articulo_vinculado_numero);
                }
                const vinculosLabel = vinculosCodigos.length > 0 ? `(${vinculosCodigos.join(', ')})` : '';
                const skuPrincipalIng = (articuloSeleccionadoObj && articuloSeleccionadoObj.articulo_id) || vinculosCodigos[0] || '';
                const skuPrincipalEscaped = String(skuPrincipalIng || '').replace(/'/g, "\\'");
                const artPrincipalObj = articuloSeleccionadoObj || (skuPrincipalIng ? particion.artBySkuLower.get(String(skuPrincipalIng).trim().toLowerCase()) : null);
                const cleanDesc = (artPrincipalObj?.descripcion_generada || artPrincipalObj?.descripcion || ing.nombre || '').replace(/'/g, "\\'");

                const skuCtxCheck = skuPrincipalIng || skuCtxPrimario;
                const esPrimarioBulto = skuCtxCheck ? window.esVinculoPrimarioBultoIngrediente(skuCtxCheck, ing.id) : false;
                const esIngSeleccionado = Number(window.ingredienteSeleccionadoId) === Number(ing.id);
                const ingCard = document.createElement('div');
                ingCard.id = `ing-card-${ing.id}`;
                ingCard.className = `articulo-card ingredient-card${esIngSeleccionado ? ' selected active' : ''}${esVincASeleccion ? ' ingrediente-vinculado-activo' : ''}${enReserva ? ' ingrediente-en-reserva' : ''}`;
                if (esVincASeleccion) {
                    ingCard.style.border = '2px solid #10b981';
                    ingCard.style.borderColor = '#10b981';
                    ingCard.style.background = 'linear-gradient(135deg, rgba(16, 185, 129, 0.14), rgba(15, 23, 42, 0.9))';
                    ingCard.style.boxShadow = '0 0 14px rgba(16, 185, 129, 0.35)';
                } else {
                    ingCard.style.borderColor = esIngSeleccionado ? '#38bdf8' : (enReserva ? 'rgba(148, 163, 184, 0.25)' : 'rgba(6, 182, 212, 0.4)');
                    ingCard.style.background = enReserva
                        ? 'linear-gradient(135deg, rgba(15, 23, 42, 0.72), rgba(30, 41, 59, 0.65))'
                        : 'linear-gradient(135deg, rgba(6, 182, 212, 0.05), rgba(15, 23, 42, 0.8))';
                    if (haySeleccionConVinc && !esIngSeleccionado) {
                        ingCard.style.opacity = '0.48';
                    } else if (enReserva && !esIngSeleccionado) {
                        ingCard.style.opacity = '0.7';
                    }
                    if (esIngSeleccionado) {
                        ingCard.style.boxShadow = '0 0 10px rgba(56, 189, 248, 0.35)';
                    }
                }

                const badgeVinculadoSeleccionHtml = esVincASeleccion
                    ? `<div style="margin-bottom: 4px;"><span style="display: inline-flex; align-items: center; gap: 4px; padding: 2px 7px; border-radius: 4px; font-size: 0.66rem; font-weight: 800; background: rgba(16, 185, 129, 0.24); color: #a7f3d0; border: 1px solid #10b981; letter-spacing: 0.2px;">🎯 VINCULADO A [${skusSelBadge}]</span></div>`
                    : '';

                const badgePrimarioReservaHtml = `
                    ${badgeVinculadoSeleccionHtml}
                    <div style="display:flex; flex-wrap:wrap; gap:4px; align-items:center; margin-top:4px;">
                        ${(hayMultiIngAsociados || esPrimarioBulto) ? (esPrimarioBulto
                            ? `<span style="padding:1px 6px; border-radius:4px; font-size:0.67rem; font-weight:800; background:rgba(16,185,129,0.18); color:#6ee7b7; border:1px solid rgba(16,185,129,0.42);">⭐ Primario</span>`
                            : `<button type="button" onclick="event.stopPropagation(); window.fijarVinculoPrimarioIngrediente(${ing.id}, '${skuPrincipalEscaped}')" style="padding:1px 6px; border-radius:4px; font-size:0.67rem; font-weight:700; background:rgba(56,189,248,0.12); color:#7dd3fc; border:1px solid rgba(56,189,248,0.35); cursor:pointer;" title="Marcar este ingrediente como receptor primario de costo del bulto">☆ Fijar primario</button>`)
                        : ''}
                        ${enReserva
                            ? `<span style="padding:1px 6px; border-radius:4px; font-size:0.67rem; font-weight:700; background:rgba(148,163,184,0.16); color:#cbd5e1; border:1px solid rgba(148,163,184,0.35);">⏸️ En reserva (0 recetas)</span>`
                            : ''}
                    </div>
                `;
                const btnRegularizarSaldoHtml = (enReserva && Math.abs(stockActualKg) > 0.001)
                    ? `<button type="button" onclick="event.stopPropagation(); window.abrirModalRegularizarSaldoIngrediente(${ing.id}, '${skuPrincipalEscaped}')" style="width: 100%; background: rgba(245, 158, 11, 0.16); border: 1px solid rgba(245, 158, 11, 0.42); color: #fde68a; padding: 4px 8px; font-size: 0.70rem; font-weight: 700; border-radius: 4px; cursor: pointer;" title="Ajustar saldo a 0 o traspasar ${stockActualKg.toFixed(2)} kg al ingrediente activo/primario">⚖️ Regularizar saldo (${stockActualKg.toFixed(2)} kg)</button>`
                    : '';

                ingCard.onclick = () => {
                    window.seleccionarIngredientePuntual(ing.id, {
                        stockKilos: stockActualKg,
                        stockBultosCerrados: stockBultosCerrados,
                        costoPatron: costoPatron,
                        lote: loteAsignado ? loteAsignado.lote_id_supabase : 'Sin Lote'
                    });
                };

                const loteHtml = loteAsignado 
                    ? `<div style="margin-top: 4px; font-size: 0.70rem; color: #a78bfa; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;" title="Lote: ${loteAsignado.lote_codigo_corto || loteAsignado.lote_id_supabase}${loteAsignado.proveedor_nombre ? ' | Proveedor: ' + loteAsignado.proveedor_nombre : ''}${loteAsignado.articulo_descripcion ? ' | ' + loteAsignado.articulo_descripcion : ''}">
                         🏷️ Lote: <strong>${loteAsignado.proveedor_nombre ? loteAsignado.proveedor_nombre + ' • ' : ''}${(loteAsignado.lote_codigo_corto || loteAsignado.lote_id_supabase || '').substring(0, 10)}</strong> | FOB: $${parseFloat(loteAsignado.costo_kilo_al_momento || 0).toLocaleString('es-AR')}/kg
                       </div>`
                    : `<div style="margin-top: 4px; font-size: 0.70rem; color: var(--text-secondary);">🏷️ Sin lote asignado activo</div>`;

                const estadoMono = (typeof window.auditarEstadoFraccionesMono === 'function') 
                    ? window.auditarEstadoFraccionesMono(ing.id) 
                    : { total: 0, todosAlDia: false, soloNodosPendiente: false, pendientes: 0, pendientesSoloNodos: 0, diffRef: 0 };

                let btnMonoPropagarHtml = '';
                if (estadoMono.total > 0) {
                    const semM = resolverEstiloSemaforoLDN2({
                        estaAlDia: estadoMono.todosAlDia,
                        soloNodosPendiente: estadoMono.soloNodosPendiente,
                        diffRef: estadoMono.diffRef
                    });
                    if (estadoMono.todosAlDia) {
                        btnMonoPropagarHtml = `
                            <button onclick="propagarIngredienteAFraccionesMono(${ing.id})" 
                                style="width: 100%; background: rgba(16, 185, 129, 0.15); color: #34d399; border: 1px solid rgba(16, 185, 129, 0.4); padding: 4px 8px; border-radius: 4px; font-size: 0.72rem; font-weight: 700; cursor: pointer; transition: all 0.2s;"
                                onmouseover="this.style.background='rgba(16, 185, 129, 0.25)'" onmouseout="this.style.background='rgba(16, 185, 129, 0.15)'"
                                title="Las ${estadoMono.total} fracciones directas [LDN 2] están 100% al día con el costo patrón de $${costoPatron.toFixed(2)}/kg. Hacé clic para ver la auditoría de costos.">
                                🟢 Fracciones [LDN 2] al Día (Ver Auditoría)
                            </button>
                        `;
                    } else if (estadoMono.soloNodosPendiente) {
                        btnMonoPropagarHtml = `
                            <button onclick="propagarIngredienteAFraccionesMono(${ing.id}, { premarcarNodos: true })" 
                                style="width: 100%; background: ${semM.btnBg}; color: ${semM.btnColor}; border: 1px solid ${semM.btnBorder}; padding: 4px 8px; border-radius: 4px; font-size: 0.72rem; font-weight: 800; cursor: pointer;"
                                title="Listas mayoristas al día. Solo difiere Canal Nodos (Lista 8) en ${estadoMono.pendientesSoloNodos} fracción(es).">
                                🏠 Impactar en Nodos [LDN 2] (${estadoMono.pendientesSoloNodos})
                            </button>
                        `;
                    } else {
                        btnMonoPropagarHtml = `
                            <button onclick="propagarIngredienteAFraccionesMono(${ing.id})" 
                                style="width: 100%; background: ${semM.btnBg}; color: ${semM.btnColor}; border: 1px solid ${semM.btnBorder}; padding: 4px 8px; border-radius: 4px; font-size: 0.72rem; font-weight: 800; cursor: pointer;"
                                title="Detectada variación (${semM.etiqueta}): hay ${estadoMono.pendientes} fracción(es) directas en [LDN 2] pendientes de propagar en BD. Hacé clic para impactar.">
                                ${semM.icono} ${semM.flecha} Propagar B2B [LDN 2] (${estadoMono.pendientes} pendientes)
                            </button>
                        `;
                    }
                } else {
                    btnMonoPropagarHtml = `
                        <button onclick="propagarIngredienteAFraccionesMono(${ing.id})" 
                            style="width: 100%; background: rgba(255, 255, 255, 0.05); color: #94a3b8; border: 1px solid rgba(255, 255, 255, 0.1); padding: 4px 8px; border-radius: 4px; font-size: 0.70rem; cursor: pointer;"
                            title="Sin fracciones mono registradas en [LDN 2] para este ingrediente">
                            📦 Sin Fracciones Directas [LDN 2]
                        </button>
                    `;
                }

                // Auditoría de participación en Mixes (LDN 3) para tarjeta de Ingrediente Vinculado
                const mixesVinculados = (composicionMixList || []).filter(cm => cm.ingrediente_id === ing.id).map(cm => cm.mix_id);
                const uniqueMixesVinc = [...new Set(mixesVinculados)];
                let btnMixesVincHtml = '';
                if (uniqueMixesVinc.length > 0) {
                    btnMixesVincHtml = `
                        <button onclick="event.stopPropagation(); if(window.cambiarContextoLDN) window.cambiarContextoLDN(3);" 
                            style="width: 100%; background: rgba(168, 85, 247, 0.18); color: #c084fc; border: 1px solid rgba(168, 85, 247, 0.45); padding: 4px 8px; border-radius: 4px; font-size: 0.71rem; font-weight: 700; cursor: pointer; display: flex; align-items: center; justify-content: center; gap: 4px;"
                            title="Este insumo forma parte de ${uniqueMixesVinc.length} fórmula(s) de mezcla interna (Mixes). Hacé clic para ir a [LDN 3] e impactar la cascada de mixes.">
                            🧪 Incide en ${uniqueMixesVinc.length} Mix${uniqueMixesVinc.length > 1 ? 'es' : ''} (Ir a [LDN 3])
                        </button>
                    `;
                }

                ingCard.innerHTML = `
                    <div>
                        <div class="art-code" style="color: #06b6d4;">[ING #${ing.id}] <span style="color: #38bdf8;">${vinculosLabel}</span></div>
                        <div class="art-name-compact" title="${ing.nombre}" style="font-weight: 600; color: #f3f4f6;">${ing.nombre}</div>
                        ${badgePrimarioReservaHtml}
                    </div>
                    <div style="margin-top: 6px; padding: 6px; background: rgba(0, 0, 0, 0.25); border-radius: 6px; border: 1px solid rgba(255, 255, 255, 0.05);">
                        <div style="display: flex; justify-content: space-between; font-size: 0.72rem; margin-bottom: 2px;">
                            <span style="color: var(--text-secondary);">Stock Suelto:</span>
                            <strong style="color: ${stockActualKg > 0 ? '#10b981' : '#ef4444'};">🧪 ${stockActualKg.toFixed(2).replace('.', ',')} kg</strong>
                        </div>
                        <div style="display: flex; justify-content: space-between; font-size: 0.72rem;">
                            <span style="color: var(--text-secondary);">Cajas Cerradas:</span>
                            <strong style="color: #38bdf8;">📦 ${stockBultosCerrados} bultos</strong>
                        </div>
                    </div>
                    <div style="margin-top: 6px; display: flex; justify-content: space-between; align-items: center; font-size: 0.72rem;">
                        <span style="color: #f59e0b; font-weight: 700;">💰 $${costoPatron.toLocaleString('es-AR', {minimumFractionDigits: 2})}/kg</span>
                        <span class="art-badge-tipo" style="background: rgba(245, 158, 11, 0.15); color: #fbbf24;">IVA ${ivaVal}%</span>
                    </div>
                    ${loteHtml}
                    <div style="margin-top: 8px; padding-top: 6px; border-top: 1px dashed rgba(255, 255, 255, 0.08); display: flex; flex-direction: column; gap: 4px;" onclick="event.stopPropagation();">
                        ${btnMonoPropagarHtml}
                        ${btnMixesVincHtml}
                        ${btnRegularizarSaldoHtml}
                        <button onclick="event.stopPropagation(); window.abrirModalSustitucionIngrediente && window.abrirModalSustitucionIngrediente(${ing.id})" style="width: 100%; background: rgba(168, 85, 247, 0.16); border: 1px solid rgba(168, 85, 247, 0.42); color: #e9d5ff; padding: 4px 8px; font-size: 0.71rem; font-weight: 700; border-radius: 4px; cursor: pointer;" title="Ver en qué mixes/recetas participa y reemplazar por otro ingrediente">⇄ Dónde participa / Sustituir</button>
                        <div style="display: flex; justify-content: space-between; align-items: center; gap: 4px;">
                            <button onclick="abrirModalVinculacionEstructural('${skuPrincipalEscaped}', '${cleanDesc}')" style="background: rgba(59, 130, 246, 0.15); border: 1px solid rgba(59, 130, 246, 0.3); color: #60a5fa; padding: 2px 6px; font-size: 0.68rem; border-radius: 4px; cursor: pointer;" title="Agregar otro artículo a la relación N->1">➕ Vincular Otro</button>
                            <button onclick="revocarVinculoEstructural(${ing.id}, '${skuPrincipalEscaped}')" style="background: rgba(239, 68, 68, 0.15); border: 1px solid rgba(239, 68, 68, 0.3); color: #f87171; padding: 2px 6px; font-size: 0.68rem; border-radius: 4px; cursor: pointer;" title="Revocar vínculo relacional en PostgreSQL">🗑️ Revocar Vínculo</button>
                        </div>
                    </div>
                `;
                gridIngredientes.appendChild(ingCard);
            });
            if (hayBusquedaActiva) {
                setEstadoAcordeon(accIngredientesEl, countIng > 0);
            }
        }
    }

    // -------------------------------------------------------------------------
    // PASO 4-B: Separación Determinista entre Insumos con Vínculo Puente AP vs Huérfanos Reales
    // -------------------------------------------------------------------------
    const gridPuenteAP = document.getElementById('grid-ingredientes-puente-ap');
    const badgePuenteAP = document.getElementById('count-ingredientes-puente-ap');
    const accPuenteAP = document.getElementById('accordion-ingredientes-puente-ap');
    const gridHuerfanos = document.getElementById('grid-ingredientes-huerfanos');
    const badgeHuerfanos = document.getElementById('count-ingredientes-huerfanos');
    const accHuerfanos = document.getElementById('accordion-ingredientes-huerfanos');
    let countPuenteAP = 0;
    let countHuerfanos = 0;

    if (gridPuenteAP || gridHuerfanos) {
        if (gridPuenteAP) gridPuenteAP.innerHTML = '';
        if (gridHuerfanos) gridHuerfanos.innerHTML = '';

        const construirTarjetaInsumoFabrica = (ing, esPuenteAP, vinculoPuente) => {
            const cleanDesc = (ing.nombre || '').replace(/'/g, "\\'");
            const stockKg = parseFloat(ing.stock_actual || 0);
            const participacionesAct = window.contarParticipacionesActivasIngredientePizarra(ing.id);
            const enReservaFab = !esPuenteAP && !ing.es_insumo && participacionesAct === 0;
            const ctxCosto = window.obtenerContextoCostoIngrediente(ing.id);
            const costoPatron = ctxCosto.costoPatronBD;
            const costoVivoSim = ctxCosto.costoVivoSim;
            const hayDesfaseIng = ctxCosto.hayDesfaseIngrediente;
            const ivaVal = parseFloat(ing.porcentaje_iva || 21);

            const estadoMono = (typeof window.auditarEstadoFraccionesMono === 'function')
                ? window.auditarEstadoFraccionesMono(ing.id)
                : { total: 0, todosAlDia: false, soloNodosPendiente: false, pendientes: 0, pendientesSoloNodos: 0, diffRef: 0 };

            let btnMonoPropagarHtml = '';
            if (estadoMono.total > 0) {
                const semM2 = resolverEstiloSemaforoLDN2({
                    estaAlDia: estadoMono.todosAlDia && !hayDesfaseIng,
                    soloNodosPendiente: estadoMono.soloNodosPendiente && !hayDesfaseIng,
                    diffRef: estadoMono.diffRef
                });
                if (estadoMono.todosAlDia && !hayDesfaseIng) {
                    btnMonoPropagarHtml = `
                        <button onclick="propagarIngredienteAFraccionesMono(${ing.id})" 
                            style="width: 100%; background: rgba(16, 185, 129, 0.15); color: #34d399; border: 1px solid rgba(16, 185, 129, 0.4); padding: 4px 8px; border-radius: 4px; font-size: 0.72rem; font-weight: 700; cursor: pointer; transition: all 0.2s;"
                            onmouseover="this.style.background='rgba(16, 185, 129, 0.25)'" onmouseout="this.style.background='rgba(16, 185, 129, 0.15)'"
                            title="Las ${estadoMono.total} presentaciones derivadas están 100% al día con $${costoPatron.toFixed(2)}/kg. Hacé clic para ver la auditoría Antes/Después.">
                            🟢 Fracciones al Día (${estadoMono.total}) · Ver Auditoría
                        </button>
                    `;
                } else if (estadoMono.soloNodosPendiente && !hayDesfaseIng) {
                    btnMonoPropagarHtml = `
                        <button onclick="propagarIngredienteAFraccionesMono(${ing.id}, { premarcarNodos: true })" 
                            style="width: 100%; background: ${semM2.btnBg}; color: ${semM2.btnColor}; border: 1px solid ${semM2.btnBorder}; padding: 4px 8px; border-radius: 4px; font-size: 0.72rem; font-weight: 800; cursor: pointer;"
                            title="Listas mayoristas al día. Solo difiere Canal Nodos (Lista 8) en ${estadoMono.pendientesSoloNodos} presentación(es).">
                            🏠 Impactar en Nodos (${estadoMono.pendientesSoloNodos})
                        </button>
                    `;
                } else {
                    const cantPend = estadoMono.pendientes > 0 ? estadoMono.pendientes : estadoMono.total;
                    btnMonoPropagarHtml = `
                        <button onclick="propagarIngredienteAFraccionesMono(${ing.id})" 
                            style="width: 100%; background: ${semM2.btnBg}; color: ${semM2.btnColor}; border: 1px solid ${semM2.btnBorder}; padding: 4px 8px; border-radius: 4px; font-size: 0.72rem; font-weight: 800; cursor: pointer;"
                            title="Propagar costo (${semM2.etiqueta}) a ${cantPend} presentación(es) derivada(s) y packs con vista Antes/Después.">
                            ${semM2.icono} ${semM2.flecha} Propagar B2B (${cantPend} pendientes)
                        </button>
                    `;
                }
            }

            const mixesQueConsumen = (composicionMixList || []).filter(cm => cm.ingrediente_id === ing.id).map(cm => cm.mix_id);
            const uniqueMixes = [...new Set(mixesQueConsumen)];
            let btnMixesHtml = '';
            if (uniqueMixes.length > 0 || (esPuenteAP && vinculoPuente.circuitoLDN === 3)) {
                const labelMix = uniqueMixes.length > 0
                    ? `🧪 Incide en ${uniqueMixes.length} Mix${uniqueMixes.length > 1 ? 'es' : ''} (Ver LDN 3)`
                    : `🧪 Puente de Mixes (Ver LDN 3)`;
                btnMixesHtml = `
                    <button onclick="event.stopPropagation(); window.seleccionarIngredienteHuerfano(${ing.id}); if(window.cambiarContextoLDN) window.cambiarContextoLDN(3);" 
                        style="width: 100%; background: rgba(168, 85, 247, 0.15); color: #c084fc; border: 1px solid rgba(168, 85, 247, 0.4); padding: 3px 6px; border-radius: 4px; font-size: 0.70rem; font-weight: 700; cursor: pointer; display: flex; align-items: center; justify-content: center; gap: 4px;">
                        ${labelMix}
                    </button>
                `;
            }

            const participaEnGranolas = uniqueMixes.includes(132) || (master.granolasInsumos || []).some(gi => gi.ingrediente_id === ing.id) || (esPuenteAP && vinculoPuente.circuitoLDN === 6);
            let btnGranolaHtml = '';
            if (participaEnGranolas) {
                btnGranolaHtml = `
                    <button onclick="event.stopPropagation(); window.seleccionarIngredienteHuerfano(${ing.id}); if(window.cambiarContextoLDN) window.cambiarContextoLDN(6);" 
                        style="width: 100%; background: rgba(234, 179, 8, 0.15); color: #facc15; border: 1px solid rgba(234, 179, 8, 0.4); padding: 3px 6px; border-radius: 4px; font-size: 0.70rem; font-weight: 700; cursor: pointer; display: flex; align-items: center; justify-content: center; gap: 4px;">
                        🌾 Incide en Granolas (Ver LDN 6)
                    </button>
                `;
            }

            let btnBarritasHtml = '';
            if (esPuenteAP && vinculoPuente.circuitoLDN === 5) {
                btnBarritasHtml = `
                    <button onclick="event.stopPropagation(); window.seleccionarIngredienteHuerfano(${ing.id}); if(window.cambiarContextoLDN) window.cambiarContextoLDN(5);" 
                        style="width: 100%; background: rgba(251, 146, 60, 0.15); color: #fb923c; border: 1px solid rgba(251, 146, 60, 0.4); padding: 3px 6px; border-radius: 4px; font-size: 0.70rem; font-weight: 700; cursor: pointer; display: flex; align-items: center; justify-content: center; gap: 4px;">
                        🍫 Circuito Barritas (Ver LDN 5)
                    </button>
                `;
            }

            const participaEnTostadero = (esPuenteAP && vinculoPuente.circuitoLDN === 4) || ctxCosto.esTostaderoLDN4;
            let btnTostaderoHtml = '';
            if (participaEnTostadero) {
                btnTostaderoHtml = `
                    <button onclick="event.stopPropagation(); window.seleccionarIngredienteHuerfano(${ing.id}); if(window.cambiarContextoLDN) window.cambiarContextoLDN(4);" 
                        style="width: 100%; background: rgba(249, 115, 22, 0.15); color: #fb923c; border: 1px solid rgba(249, 115, 22, 0.4); padding: 3px 6px; border-radius: 4px; font-size: 0.70rem; font-weight: 700; cursor: pointer; display: flex; align-items: center; justify-content: center; gap: 4px;"
                        title="Elaborado en Tostadero (UP Externa). Hacé clic para abrir su panel en [LDN 4].">
                        🥜 Elaborado en Tostadero (Ver LDN 4)
                    </button>
                `;
            }

            const esSeleccionado = window.ingredienteSeleccionadoId === ing.id;
            const accentHex = esPuenteAP ? '#0ea5e9' : '#f59e0b';
            const accentRgbaBorder = esPuenteAP ? 'rgba(14, 165, 233, 0.35)' : (enReservaFab ? 'rgba(148, 163, 184, 0.22)' : 'rgba(245, 158, 11, 0.3)');
            const accentRgbaBgSel = esPuenteAP ? 'rgba(14, 165, 233, 0.16)' : 'rgba(245, 158, 11, 0.15)';
            const accentRgbaBg = esPuenteAP ? 'rgba(14, 165, 233, 0.05)' : (enReservaFab ? 'rgba(15, 23, 42, 0.55)' : 'rgba(245, 158, 11, 0.04)');

            const ingCard = document.createElement('div');
            ingCard.className = `articulo-card ${esSeleccionado ? 'selected active' : ''}${enReservaFab ? ' ingrediente-en-reserva' : ''}`;
            ingCard.style.borderColor = esSeleccionado ? accentHex : accentRgbaBorder;
            ingCard.style.background = esSeleccionado ? accentRgbaBgSel : accentRgbaBg;
            if (enReservaFab && !esSeleccionado) {
                ingCard.style.opacity = '0.68';
            }
            if (esSeleccionado) {
                ingCard.style.boxShadow = esPuenteAP ? '0 0 12px rgba(14, 165, 233, 0.38)' : '0 0 12px rgba(245, 158, 11, 0.4)';
            }
            ingCard.style.cursor = 'pointer';
            ingCard.setAttribute(
                'data-tooltip',
                esPuenteAP
                    ? `[ING #${ing.id}] ${ing.nombre} | Abastecido por Artículo Puente [${vinculoPuente.apCodigo}] (${vinculoPuente.labelOrigen})`
                    : (enReservaFab
                        ? `[ING #${ing.id}] ${ing.nombre} | En reserva (0 recetas activas)`
                        : `[ING #${ing.id}] ${ing.nombre} | Insumo Huérfano Sin Vínculo Estructural`)
            );
            ingCard.onclick = () => window.seleccionarIngredienteHuerfano(ing.id);

            const metaIngFab = (particion.metaPorIngId && typeof particion.metaPorIngId.get === 'function')
                ? particion.metaPorIngId.get(ing.id)
                : null;
            const vinculoDualStandby = metaIngFab?.vinculoDualStandby || null;
            const badgeVinculoHtml = esPuenteAP
                ? `<span class="art-badge-tipo" style="background: rgba(14, 165, 233, 0.18); color: #38bdf8; border: 1px solid rgba(14, 165, 233, 0.42); font-weight: 700;" title="${vinculoPuente.labelOrigen} · Artículo Puente [${vinculoPuente.apCodigo}]">🌉 Puente AP: ${vinculoPuente.apCodigo}</span>`
                : (vinculoDualStandby
                    ? `<span class="art-badge-tipo" style="background: rgba(56, 189, 248, 0.16); color: #7dd3fc; border: 1px solid rgba(56, 189, 248, 0.42); font-weight: 700;" title="Vínculo directo al bulto [${vinculoDualStandby.sku}] pausado para evitar ciclo mientras opere en Producción Propia">🔄 Vínculo dual en standby (${vinculoDualStandby.sku} · Producción)</span>`
                    : (enReservaFab
                        ? `<span class="art-badge-tipo" style="background: rgba(148, 163, 184, 0.16); color: #cbd5e1; border: 1px solid rgba(148, 163, 184, 0.35); font-weight: 700;">⏸️ En reserva (0 recetas)</span>`
                        : `<span class="art-badge-tipo warning">Sin Vínculo</span>`));
            const btnRegularizarFabHtml = (!esPuenteAP && enReservaFab && Math.abs(stockKg) > 0.001)
                ? `<button type="button" onclick="event.stopPropagation(); window.abrirModalRegularizarSaldoIngrediente(${ing.id}, '')" style="width: 100%; background: rgba(245, 158, 11, 0.16); border: 1px solid rgba(245, 158, 11, 0.42); color: #fde68a; padding: 4px 6px; font-size: 0.70rem; font-weight: 700; border-radius: 4px; cursor: pointer;" title="Ajustar saldo a 0 o traspasar ${stockKg.toFixed(2)} kg al ingrediente activo/primario">⚖️ Regularizar saldo (${stockKg.toFixed(2)} kg)</button>`
                : '';

            const costoComparativoHtml = hayDesfaseIng
                ? `
                    <div style="margin-top: 6px; padding: 4px 6px; border-radius: 4px; background: rgba(245, 158, 11, 0.12); border: 1px solid rgba(245, 158, 11, 0.32); font-size: 0.69rem;">
                        <div style="display:flex; justify-content:space-between; align-items:center;">
                            <span style="color:#94a3b8;">Patrón BD:</span>
                            <strong style="color:#cbd5e1;">$${costoPatron.toLocaleString('es-AR', {minimumFractionDigits: 2})}/kg</strong>
                        </div>
                        <div style="display:flex; justify-content:space-between; align-items:center; margin-top:2px;">
                            <span style="color:#fbbf24; font-weight:700;">⚡ Vivo Simulado:</span>
                            <span style="display:inline-flex; align-items:center; gap:3px;">
                                <strong style="color:#fbbf24;">$${costoVivoSim.toLocaleString('es-AR', {minimumFractionDigits: 2})}/kg</strong>
                                <button onclick="event.stopPropagation(); window.abrirEdicionManualCostoIngrediente(${ing.id});" style="background: none; border: none; cursor: pointer; font-size: 0.70rem; padding: 0 2px;" title="Editar costo patrón manualmente">✏️</button>
                            </span>
                        </div>
                    </div>
                `
                : `
                    <div style="margin-top: 6px; display: flex; justify-content: space-between; align-items: center; font-size: 0.72rem;">
                        <div style="display: flex; align-items: center; gap: 4px;">
                            <span style="color: ${esPuenteAP ? '#38bdf8' : '#f59e0b'}; font-weight: 700;">💰 $${costoPatron.toLocaleString('es-AR', {minimumFractionDigits: 2})}/kg</span>
                            <button onclick="event.stopPropagation(); window.abrirEdicionManualCostoIngrediente(${ing.id});" style="background: none; border: none; cursor: pointer; font-size: 0.72rem; padding: 0 2px;" title="Editar costo manualmente">✏️</button>
                        </div>
                        <span class="art-badge-tipo" style="background: rgba(245, 158, 11, 0.15); color: #fbbf24;">IVA ${ivaVal}%</span>
                    </div>
                `;

            const accionesInferioresHtml = esPuenteAP
                ? `
                    <div style="display: flex; gap: 6px; justify-content: center;">
                        <button onclick="window.abrirModuloConciliacionIA('ING-${ing.id}', null, { es_ingrediente: true, ingrediente_id: ${ing.id} })" style="flex: 1; background: linear-gradient(135deg, rgba(2, 132, 199, 0.28), rgba(14, 165, 233, 0.18)); border: 1px solid rgba(56, 189, 248, 0.45); color: #bae6fd; padding: 4px 6px; font-size: 0.71rem; font-weight: 700; border-radius: 4px; cursor: pointer; display: flex; align-items: center; justify-content: center; gap: 4px;" title="Conciliar costo con IA">🤖 Conciliar IA</button>
                    </div>
                `
                : `
                    <div style="display: flex; gap: 6px; justify-content: center;">
                        <button onclick="window.abrirModuloConciliacionIA('ING-${ing.id}', null, { es_ingrediente: true, ingrediente_id: ${ing.id} })" style="flex: 1; background: linear-gradient(135deg, rgba(2, 132, 199, 0.35), rgba(99, 102, 241, 0.35)); border: 1px solid #38bdf8; color: #bae6fd; padding: 4px 6px; font-size: 0.72rem; font-weight: 700; border-radius: 4px; cursor: pointer; display: flex; align-items: center; justify-content: center; gap: 4px; transition: all 0.2s;" title="Conciliar costo con IA y proveedores de Tabla Maestra">🤖 Conciliar IA</button>
                        <button onclick="abrirModalVinculacionEstructural('', '${cleanDesc}')" style="background: rgba(245, 158, 11, 0.2); border: 1px solid rgba(245, 158, 11, 0.4); color: #fbbf24; padding: 4px 8px; font-size: 0.72rem; font-weight: 600; border-radius: 4px; cursor: pointer;" title="Vincular este insumo a un artículo de comercialización directa">🔗 Vincular</button>
                    </div>
                `;

            ingCard.innerHTML = `
                <div>
                    <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 2px; gap: 4px;">
                        <div class="art-code" style="color: ${esPuenteAP ? '#38bdf8' : '#f59e0b'}; font-weight: 700;">ING #${ing.id}${ing.codigo ? ` · [${ing.codigo}]` : ''}</div>
                        ${badgeVinculoHtml}
                    </div>
                    <div class="art-name-compact" title="${ing.nombre}" style="font-weight: 600;">${ing.nombre}</div>
                </div>
                <div class="art-stock-info" style="margin-top: 4px; padding-top: 4px; border-top: 1px dashed rgba(255, 255, 255, 0.08);">
                    <div style="display: flex; justify-content: space-between; font-size: 0.72rem; margin-bottom: 2px;">
                        <span style="color: var(--text-secondary);">Stock Fábrica:</span>
                        <strong style="color: ${stockKg > 0 ? '#10b981' : '#ef4444'}; font-weight: 700;">📦 ${stockKg.toFixed(1).replace('.', ',')} kg</strong>
                    </div>
                </div>
                ${costoComparativoHtml}
                <div style="margin-top: 8px; padding-top: 6px; border-top: 1px dashed rgba(255, 255, 255, 0.08); display: flex; flex-direction: column; gap: 4px;" onclick="event.stopPropagation();">
                    ${btnMonoPropagarHtml}
                    ${btnTostaderoHtml}
                    ${btnMixesHtml}
                    ${btnBarritasHtml}
                    ${btnGranolaHtml}
                    ${btnRegularizarFabHtml}
                    <button onclick="event.stopPropagation(); window.abrirModalSustitucionIngrediente && window.abrirModalSustitucionIngrediente(${ing.id})" style="width: 100%; background: rgba(168, 85, 247, 0.16); border: 1px solid rgba(168, 85, 247, 0.42); color: #e9d5ff; padding: 4px 6px; font-size: 0.71rem; font-weight: 700; border-radius: 4px; cursor: pointer; display: flex; align-items: center; justify-content: center; gap: 4px;" title="Ver en qué mixes y recetas participa y sustituir por otro ingrediente">⇄ Dónde participa / Sustituir</button>
                    ${accionesInferioresHtml}
                </div>
            `;
            return ingCard;
        };

        if (gridPuenteAP) {
            puenteAPVisibles.forEach(ing => {
                const meta = particion.metaPorIngId.get(ing.id);
                const vinculoPuente = meta ? meta.vinculoPuente : window.obtenerVinculoPuenteAPIngrediente(ing, particion.skusPuenteSet);
                countPuenteAP++;
                gridPuenteAP.appendChild(construirTarjetaInsumoFabrica(ing, true, vinculoPuente));
            });
        }
        if (gridHuerfanos) {
            const huerfanosOrdenados = [...huerfanosVisibles].sort((a, b) => {
                const aParts = window.contarParticipacionesActivasIngredientePizarra(a.id);
                const bParts = window.contarParticipacionesActivasIngredientePizarra(b.id);
                const aRes = !a.es_insumo && aParts === 0;
                const bRes = !b.es_insumo && bParts === 0;
                if (aRes !== bRes) return aRes ? 1 : -1;
                return bParts - aParts;
            });
            huerfanosOrdenados.forEach(ing => {
                const meta = particion.metaPorIngId.get(ing.id);
                const vinculoPuente = meta ? meta.vinculoPuente : { esPuenteAP: false, apCodigo: null, circuitoLDN: null, labelOrigen: '' };
                countHuerfanos++;
                gridHuerfanos.appendChild(construirTarjetaInsumoFabrica(ing, false, vinculoPuente));
            });
        }

        if (badgePuenteAP) {
            badgePuenteAP.innerText = `${countPuenteAP} insumo${countPuenteAP !== 1 ? 's' : ''}`;
        }
        if (gridPuenteAP && countPuenteAP === 0) {
            gridPuenteAP.innerHTML = '<div class="empty-state" style="grid-column: 1/-1;">No se encontraron insumos vinculados a Artículos Puente con ese filtro.</div>';
        }
        if (accPuenteAP && hayBusquedaActiva) {
            setEstadoAcordeon(accPuenteAP, countPuenteAP > 0);
        }

        if (badgeHuerfanos) {
            badgeHuerfanos.innerText = `${countHuerfanos} insumo${countHuerfanos !== 1 ? 's' : ''}`;
        }
        if (gridHuerfanos && countHuerfanos === 0) {
            gridHuerfanos.innerHTML = '<div class="empty-state" style="grid-column: 1/-1;">No se encontraron insumos huérfanos sin vínculo relacional.</div>';
        }
        if (accHuerfanos && hayBusquedaActiva) {
            setEstadoAcordeon(accHuerfanos, countHuerfanos > 0);
        }
    }

    // -------------------------------------------------------------------------
    // PASO 5: Renderizar Acordeón 2 (Transformados con Receta) en función del ingrediente asociado
    // -------------------------------------------------------------------------
    const idsAsocSet = new Set(idsIngredientesAsociados);
    const recsBySkuLowerMap = new Map();
    recetasList.forEach(r => {
        const k = (r.articulo_numero || '').trim().toLowerCase();
        if (!k) return;
        let arr = recsBySkuLowerMap.get(k);
        if (!arr) { arr = []; recsBySkuLowerMap.set(k, arr); }
        arr.push(r);
    });
    const riByRecetaIdMap = new Map();
    recetaIngredientesList.forEach(ri => {
        if (ri.receta_id === undefined) return;
        let arr = riByRecetaIdMap.get(ri.receta_id);
        if (!arr) { arr = []; riByRecetaIdMap.set(ri.receta_id, arr); }
        arr.push(ri);
    });
    const ingByIdMap = new Map();
    ingredientesList.forEach(i => ingByIdMap.set(i.id, i));
    const compByMixIdMap = new Map();
    const mixIdsWithAsocIngSet = new Set();
    composicionMixList.forEach(cm => {
        let arr = compByMixIdMap.get(cm.mix_id);
        if (!arr) { arr = []; compByMixIdMap.set(cm.mix_id, arr); }
        arr.push(cm);
        if (idsAsocSet.has(cm.ingrediente_id)) mixIdsWithAsocIngSet.add(cm.mix_id);
    });
    const relsUpAll = Array.isArray(master.articulosProduccionExternaRelacion)
        ? master.articulosProduccionExternaRelacion
        : [];
    const upProdCodesSet = new Set();
    const upApPreCodesSet = new Set();
    relsUpAll.forEach(r => {
        const cProd = String(r.articulo_produccion_codigo || '').trim().toUpperCase();
        const cKilo = String(r.articulo_kilo_codigo || '').trim().toUpperCase();
        const cPre = String(r.articulo_premezcla_codigo || '').trim().toUpperCase();
        if (cProd) upProdCodesSet.add(cProd);
        if (cKilo) upApPreCodesSet.add(cKilo);
        if (cPre) upApPreCodesSet.add(cPre);
    });
    const listasBySkuLowerMap = new Map();
    const skusConListasUpperSet = new Set();
    articulosListasRef.forEach(l => {
        const kRaw = String(l.articulo_numero || '').trim();
        if (!kRaw) return;
        skusConListasUpperSet.add(kRaw.toUpperCase());
        const kl = kRaw.toLowerCase();
        let arr = listasBySkuLowerMap.get(kl);
        if (!arr) { arr = []; listasBySkuLowerMap.set(kl, arr); }
        arr.push(l);
    });
    const packPadreByHijoLowerMap = new Map();
    todos.forEach(p => {
        if (p.pack_hijo_codigo) {
            const hl = p.pack_hijo_codigo.trim().toLowerCase();
            if (hl && !packPadreByHijoLowerMap.has(hl)) packPadreByHijoLowerMap.set(hl, p);
        }
    });

    const haySeleccionExplicita = (seleccionadosVisibles.length > 0) || Boolean(window.ingredienteSeleccionadoId);
    const esQueryCodigoOId = /^#?\d+$/.test(queryTrim);

    todos.forEach(art => {
        // NOTA: Solo los artículos fraccionados con receta o Packs Padres reales (con pack_hijo_codigo) DEBEN mostrarse en Acordeón 2
        const esPackPadre = Boolean(art.pack_hijo_codigo && String(art.pack_hijo_codigo).trim() !== '') && !art.tiene_receta;
        if (art.tiene_receta !== true && !esPackPadre) return;

        const skuEvaluadoReceta = esPackPadre ? (art.pack_hijo_codigo || '').trim() : art.articulo_id;

        const recetasDelArt = recsBySkuLowerMap.get(skuEvaluadoReceta.toLowerCase()) || [];
        const ingredientesDeReceta = [];
        recetasDelArt.forEach(r => {
            const arr = riByRecetaIdMap.get(r.id);
            if (arr) {
                for (let k = 0; k < arr.length; k++) ingredientesDeReceta.push(arr[k]);
            }
        });
        
        // Verificar consumo del ingrediente del artículo seleccionado
        const consumeIngredienteSeleccionado = ingredientesDeReceta.some(
            ri => idsAsocSet.has(ri.ingrediente_id) || mixIdsWithAsocIngSet.has(ri.ingrediente_id)
        );

        // 3 modos deterministas en [LDN 2]:
        // - Modo A (haySeleccionExplicita): trazabilidad estructural por bulto o ingrediente seleccionado.
        // - Modo B (hayBusquedaActiva sin selección): match directo por nomenclador completo del artículo
        //   (con fallback por código/ID de ingrediente solo cuando la búsqueda es numérica pura o #id).
        // - Modo C (neutral): mostrar todos los transformados y packs.
        if (haySeleccionExplicita) {
            if (!consumeIngredienteSeleccionado) return;
        } else if (hayBusquedaActiva) {
            const searchableText = window.obtenerTextoBusquedaArticulo(art);
            const codeNorm = (art.articulo_id || '').toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
            const fullIndex = `${searchableText} ${codeNorm}`;
            const matchArt = (window.LamdaBusqueda && typeof window.LamdaBusqueda.cumpleTerminosLamda === 'function')
                ? window.LamdaBusqueda.cumpleTerminosLamda(fullIndex, searchTerms)
                : searchTerms.every(term => (typeof term === 'object' && term.type === 'isolated_num' ? term.regex.test(fullIndex) : fullIndex.includes(term)));
            if (!matchArt && !(esQueryCodigoOId && consumeIngredienteSeleccionado)) return;
        }

        const stockBultos = parseFloat(art.stock_consolidado || 0);
        const kilosUnidad = parseFloat(art.kilos_unidad || 0);
        const totalKilos = stockBultos * kilosUnidad;

        const card = document.createElement('div');
        const isSelected = window.articuloSeleccionadoId === art.articulo_id;
        card.className = `articulo-card` + (isSelected ? ' active' : '');
        card.setAttribute('data-tooltip', `${art.descripcion_generada || art.descripcion} | Stock: ${stockBultos} bultos (${totalKilos.toFixed(1)} kg tot.)`);
        card.onclick = () => {
            if (typeof window.seleccionarArticulo === 'function') {
                window.seleccionarArticulo(art.articulo_id);
            }
        };

        // Filtrar solo ingredientes alimenticios descartando insumos de empaque
        const rIngsAlimentos = ingredientesDeReceta.filter(ri => {
            const ingObj = ingByIdMap.get(ri.ingrediente_id);
            return ingObj && !ingObj.es_insumo && ingObj.unidad_medida !== 'Unidades';
        });

        // Verificar si la receta consume un ingrediente que a su vez es un Mix
        const tieneIngredienteMix = rIngsAlimentos.some(ri => {
            const ingObj = ingByIdMap.get(ri.ingrediente_id);
            return ingObj && (ingObj.es_mix || compByMixIdMap.has(ingObj.id));
        });

        // Categorización 100% relacional en 3 Sub-Secciones: UP (Fábrica WIP_UP), AP/Pre-Mezcla (WIP_AP/WIP_PREMEZCLA/Fam42), y Fraccionados Comerciales/Packs
        const ctxApUp = (typeof window.resolverCircuitoApExternoUP === 'function')
            ? window.resolverCircuitoApExternoUP(art.articulo_id)
            : null;
        const skuUpperArt = String(art.articulo_id || '').trim().toUpperCase();
        const skuLowerArt = String(art.articulo_id || '').trim().toLowerCase();
        const tipoEstLdn = art.ldn_canonica?.tipoEstructura || '';
        const esUnidadProductiva = tipoEstLdn === 'WIP_UP' || upProdCodesSet.has(skuUpperArt);
        const esApOPreMezclaUp = upApPreCodesSet.has(skuUpperArt);
        const tieneListasB2B = skusConListasUpperSet.has(skuUpperArt);
        const esMixOPuente = !esUnidadProductiva && (
            Number(art.familia_id) === 42 ||
            tipoEstLdn === 'WIP_AP' ||
            tipoEstLdn === 'WIP_PREMEZCLA' ||
            Boolean(ctxApUp && ctxApUp.esApExternoUP) ||
            esApOPreMezclaUp ||
            (!tieneListasB2B && (tieneIngredienteMix || rIngsAlimentos.length > 1))
        );

        if (esUnidadProductiva) {
            const packPadreContenedor = packPadreByHijoLowerMap.get(skuLowerArt) || null;
            const badgeTipo = packPadreContenedor
                ? `<span class="art-badge-tipo pack-hijo" style="background: rgba(236, 72, 153, 0.2); color: #f472b6; border: 1px solid rgba(236, 72, 153, 0.4);" title="Forma parte del pack padre ${packPadreContenedor.articulo_id}">👶 Hijo de Pack (${packPadreContenedor.articulo_id})</span>`
                : `<span class="art-badge-tipo" style="background: rgba(168, 85, 247, 0.15); color: #c084fc; border: 1px solid rgba(168, 85, 247, 0.3);">🏭 UP (Planta)</span>`;
            card.innerHTML = `
                <div>
                    <div class="art-code" style="color: ${packPadreContenedor ? '#f472b6' : '#c084fc'};">${art.articulo_id}</div>
                    <div class="art-name-compact" title="${art.descripcion_generada || art.descripcion}">${art.descripcion_generada || art.descripcion}</div>
                </div>
                <div class="art-stock-info" style="margin-top: 4px; padding-top: 4px; border-top: 1px dashed rgba(255, 255, 255, 0.08); display: flex; justify-content: space-between; align-items: center; font-size: 0.72rem;">
                    <span style="color: var(--text-secondary);">Stock: <strong style="color: ${stockBultos > 0 ? '#10b981' : '#ef4444'}; font-weight: 700;">${stockBultos.toLocaleString('es-AR')} bultos</strong></span>
                    <span style="color: #06b6d4; font-weight: 600;" title="Totalidad de kilos disponibles en depósito">📦 ${totalKilos.toFixed(1).replace('.', ',')} kg tot.</span>
                </div>
                <div class="art-footer" style="margin-top: 6px;">
                    <span>${kilosUnidad.toFixed(2)} kg/bulto</span>
                    ${badgeTipo}
                </div>
            `;
            if (gridConRecetaUP) gridConRecetaUP.appendChild(card);
            countConUP++;
        } else if (esMixOPuente) {
            const packPadreContenedor = packPadreByHijoLowerMap.get(skuLowerArt) || null;
            const badgeTipo = packPadreContenedor
                ? `<span class="art-badge-tipo pack-hijo" style="background: rgba(236, 72, 153, 0.2); color: #f472b6; border: 1px solid rgba(236, 72, 153, 0.4);" title="Forma parte del pack padre ${packPadreContenedor.articulo_id}">👶 Hijo de Pack (${packPadreContenedor.articulo_id})</span>`
                : (ctxApUp && ctxApUp.esApExternoUP
                    ? `<span class="art-badge-tipo" style="background: rgba(244, 114, 182, 0.16); color: ${ctxApUp.ldnColor}; border: 1px solid ${ctxApUp.ldnColor};">🏭 AP Externo UP</span>`
                    : `<span class="art-badge-tipo warning">🧩 Mix / AP</span>`);

            // Desglose determinista de costos para Mix / AP (Unificado con calcularCostoBaseKiloArticulo y circuito UP si aplica)
            const laArts = listasBySkuLowerMap.get(skuLowerArt) || [];
            const laArtsActivas = laArts.filter(l => l.disponible !== false);
            const poolLaMix = laArtsActivas.length > 0 ? laArtsActivas : laArts;
            const laArt = poolLaMix.find(l => l.es_patron) || poolLaMix.find(l => l.lista_id === 1) || poolLaMix[0];
            let costoTiempoVal = (laArt && laArt.mano_obra_activa !== false) ? parseFloat(laArt?.costo_tiempo || 0) : 0;

            let costoIngredientesTotal = 0;
            const nombresIngredientesComp = [];
            let mixRelacionadoObj = null;
            let costoMixFormulaSim = 0;

            if (ctxApUp && ctxApUp.esApExternoUP) {
                costoIngredientesTotal = Number((ctxApUp.costoBaseApKiloSim * (kilosUnidad || 1)).toFixed(2));
                if (Number.isFinite(ctxApUp.costoTiempoApKilo)) {
                    costoTiempoVal = Number((ctxApUp.costoTiempoApKilo * (kilosUnidad || 1)).toFixed(2));
                }
            } else {
                // Costo de ingredientes de la receta (Materia Prima + Bolsa de empaque de receta, SIN mano de obra)
                ingredientesDeReceta.forEach(ri => {
                    const ingObj = ingByIdMap.get(ri.ingrediente_id);
                    if (!ingObj) return;
                    const cant = parseFloat(ri.cantidad || 0);

                    // Si este ingrediente es un Mix, calcular costo a partir de su composición
                    const compMix = compByMixIdMap.get(ingObj.id) || [];
                    let costoKiloIng = 0;
                    if (compMix.length > 0) {
                        const totalKg = compMix.reduce((s, cm) => s + parseFloat(cm.cantidad || 0), 0);
                        const total$ = compMix.reduce((s, cm) => {
                            const cIng = ingByIdMap.get(cm.ingrediente_id);
                            const cKg = parseFloat(cIng?.costo_patron || 0);
                            return s + (parseFloat(cm.cantidad || 0) * cKg);
                        }, 0);
                        costoKiloIng = totalKg > 0 ? (total$ / totalKg) : parseFloat(ingObj.costo_patron || 0);
                        mixRelacionadoObj = ingObj;
                        costoMixFormulaSim = costoKiloIng;
                    } else {
                        costoKiloIng = parseFloat(ingObj.costo_patron || 0);
                    }

                    costoIngredientesTotal += (cant * costoKiloIng);
                    nombresIngredientesComp.push(`${ingObj.nombre} (${cant.toFixed(2)} kg)`);
                });
            }

            // UNIFICACIÓN MATEMÁTICA: costo_base_sobrescrito almacena estrictamente el costo base por kg (SIN M.O., pues M.O. vive en costo_tiempo)
            const costoBaseTotalBultoMix = (ctxApUp && ctxApUp.esApExternoUP)
                ? Number((ctxApUp.costoBaseApKiloSim * (kilosUnidad || 1)).toFixed(2))
                : costoIngredientesTotal;
            const costoKiloBaseSobrescritoMix = (ctxApUp && ctxApUp.esApExternoUP)
                ? ctxApUp.costoBaseApKiloSim
                : (kilosUnidad > 0 ? (costoBaseTotalBultoMix / kilosUnidad) : costoBaseTotalBultoMix);
            const costoNetoOperativoBultoMix = Number((costoBaseTotalBultoMix + costoTiempoVal).toFixed(2));
            const costoNetoOperativoKiloMix = (ctxApUp && ctxApUp.esApExternoUP && ctxApUp.costoTotalApKiloSim > 0)
                ? ctxApUp.costoTotalApKiloSim
                : (kilosUnidad > 0 ? (costoNetoOperativoBultoMix / kilosUnidad) : costoNetoOperativoBultoMix);

            // Semáforo de certeza visual BD vs Simulación (Verifica AP + Fórmula Mix + Ingrediente Simple vinculado)
            let costoOficialBDMix = parseFloat(art.costo_base) || 0;
            if (costoOficialBDMix <= 0 && laArt && laArt.disponible !== false && laArt.costo_base_sobrescrito !== null && laArt.costo_base_sobrescrito !== undefined && parseFloat(laArt.costo_base_sobrescrito) > 0) {
                const cKiloBD = parseFloat(laArt.costo_base_sobrescrito);
                costoOficialBDMix = cKiloBD * (kilosUnidad || 1);
            }
            const diffCostoMix = Math.abs(costoBaseTotalBultoMix - costoOficialBDMix);
            const mixPatronSincronizado = (ctxApUp && ctxApUp.esApExternoUP)
                ? true
                : (!mixRelacionadoObj || Math.abs(costoMixFormulaSim - parseFloat(mixRelacionadoObj.costo_patron || 0)) < 0.05);

            const skuCleanLower = art.articulo_id.trim().toLowerCase();
            const simpleVincObj = (ctxApUp && ctxApUp.ingEspejoId)
                ? (ingredientesList.find(i => Number(i.id) === Number(ctxApUp.ingEspejoId)) || null)
                : ingredientesList.find(i => {
                    const esMix = composicionMixList.some(cm => cm.mix_id === i.id);
                    if (esMix) return false;
                    if (String(i.articulo_vinculado_numero || '').trim().toLowerCase() === skuCleanLower) return true;
                    if (Array.isArray(i.articulos_vinculados) && i.articulos_vinculados.some(av => String(av.codigo || av.bunker_articulo_id || '').trim().toLowerCase() === skuCleanLower)) return true;
                    return false;
                });
            const simplePatronSincronizado = !simpleVincObj || Math.abs(costoNetoOperativoKiloMix - parseFloat(simpleVincObj.costo_patron || 0)) < 0.05;

            const estaSincronizadoMix = diffCostoMix < 0.05 && costoOficialBDMix > 0 && mixPatronSincronizado && simplePatronSincronizado;

            // Identificar Línea de Negocio Destino de forma 100% estructural desde articulos_produccion_externa_relacion
            const skuUpperAP = art.articulo_id.trim().toUpperCase();
            let destinoLdnNum = 3;
            let destinoLdnLabel = '🧪 Flujo [LDN 3] Mixes';
            let destinoLdnColor = '#c084fc';
            if (ctxApUp && ctxApUp.esApExternoUP) {
                destinoLdnNum = ctxApUp.lineaNegocio;
                destinoLdnLabel = ctxApUp.ldnLabel;
                destinoLdnColor = ctxApUp.ldnColor;
            } else {
                const relPreMezcla = (master.articulosProduccionExternaRelacion || []).find(r =>
                    String(r.articulo_premezcla_codigo || '').trim().toUpperCase() === skuUpperAP
                );
                if (relPreMezcla) {
                    const lnPM = Number(relPreMezcla.linea_negocio);
                    if (lnPM === 5) {
                        destinoLdnNum = 5;
                        destinoLdnLabel = '🍫 Pre-Mezcla ➔ [LDN 5] Barritas';
                        destinoLdnColor = '#fb923c';
                    } else if (lnPM === 6) {
                        destinoLdnNum = 6;
                        destinoLdnLabel = '🥣 Pre-Mezcla ➔ [LDN 6] Granolas';
                        destinoLdnColor = '#f472b6';
                    } else if (Number.isFinite(lnPM) && lnPM > 0) {
                        destinoLdnNum = lnPM;
                        destinoLdnLabel = `🏭 Pre-Mezcla ➔ [LDN ${lnPM}]`;
                        destinoLdnColor = '#c084fc';
                    }
                }
            }

            // Evaluar si el circuito aguas abajo tiene al menos 1 lista comercial activa (disponible === true)
            const ofertaAguasAbajo = (!ctxApUp && typeof window.evaluarOfertaActivaAguasAbajoMixOAp === 'function')
                ? window.evaluarOfertaActivaAguasAbajoMixOAp({ articuloId: art.articulo_id, mixId: mixRelacionadoObj?.id || null })
                : { tieneOfertaActiva: true };
            const sinOfertaActivaMix = !ctxApUp && !ofertaAguasAbajo.tieneOfertaActiva;

            if (sinOfertaActivaMix) {
                card.dataset.sinOfertaActiva = 'true';
                if (!estaSincronizadoMix) {
                    card.style.opacity = '0.78';
                    card.style.border = '1px dashed rgba(148, 163, 184, 0.38)';
                }
            }

            const semaforoMixHtml = estaSincronizadoMix
                ? `<div style="margin-top: 5px; padding: 3px 6px; border-radius: 4px; background: rgba(16, 185, 129, 0.15); border: 1px solid rgba(16, 185, 129, 0.3); display: flex; align-items: center; justify-content: space-between; font-size: 0.68rem; color: #34d399;" title="Costo de Receta / Circuito UP, Artículo Puente e Ingrediente Simple 100% sincronizados en PostgreSQL">
                     <span>🟢 Grabado en BD${sinOfertaActivaMix ? ' · ⏸️ Sin oferta' : ''}</span>
                     <span style="font-weight: 700;">$${costoOficialBDMix.toLocaleString('es-AR', {minimumFractionDigits: 2})}</span>
                   </div>`
                : (sinOfertaActivaMix
                    ? `<div style="margin-top: 5px; padding: 3px 6px; border-radius: 4px; background: rgba(100, 116, 139, 0.16); border: 1px solid rgba(148, 163, 184, 0.32); display: flex; align-items: center; justify-content: space-between; font-size: 0.67rem; color: #cbd5e1;" title="Circuito sin presentaciones comerciales activas (disponible = true) aguas abajo. No afecta precios de venta actuales.">
                         <span>⏸️ Sin oferta activa</span>
                         <span style="font-weight: 600;">Sim: $${costoBaseTotalBultoMix.toLocaleString('es-AR', {minimumFractionDigits: 2})} <small style="color:#94a3b8;">(BD: $${costoOficialBDMix.toLocaleString('es-AR', {minimumFractionDigits: 2})})</small></span>
                       </div>`
                    : `<div style="margin-top: 5px; padding: 3px 6px; border-radius: 4px; background: rgba(245, 158, 11, 0.15); border: 1px solid rgba(245, 158, 11, 0.3); display: flex; align-items: center; justify-content: space-between; font-size: 0.68rem; color: #fbbf24;" title="Costo simulado en memoria pendiente de impactar en BD">
                         <span>🟡 Simulado</span>
                         <span style="font-weight: 700;">Sim: $${costoBaseTotalBultoMix.toLocaleString('es-AR', {minimumFractionDigits: 2})}</span>
                       </div>`);

            const accionNavegarLdn = (ctxApUp && ctxApUp.esApExternoUP)
                ? `window.navegarACircuitoApExternoUP('${art.articulo_id}')`
                : `if (typeof window.cambiarContextoLDN === 'function') window.cambiarContextoLDN(${destinoLdnNum});`;

            // Botón de acción quirúrgica individual para el Mix / AP + Inspector de Costos + Conciliación 5 Solapas + Salto directo a su LDN
            const btnRadiografiaMixHtml = `
                <div style="display: inline-flex; gap: 3px; align-items: center; flex-wrap: wrap;">
                    <button type="button" onclick="event.stopPropagation(); window.abrirRadiografiaCostosArticulo('${art.articulo_id}')" style="background: rgba(56, 189, 248, 0.15); border: 1px solid rgba(56, 189, 248, 0.4); color: #38bdf8; padding: 2px 6px; border-radius: 4px; font-size: 0.66rem; font-weight: 700; cursor: pointer; display: inline-flex; align-items: center; gap: 2px;" title="Ver radiografía financiera paso a paso">
                        📊 Costos
                    </button>
                    <button type="button" onclick="event.stopPropagation(); window.abrirModuloConciliacionIA('${art.articulo_id}')" style="background: rgba(16, 185, 129, 0.14); border: 1px solid rgba(16, 185, 129, 0.42); color: #6ee7b7; padding: 2px 6px; border-radius: 4px; font-size: 0.65rem; font-weight: 700; cursor: pointer;" title="Abrir Mesa Integrada (Proveedores vs Producción Propia LAMDA)">
                        🤖 Conciliar
                    </button>
                    <button type="button" onclick="event.stopPropagation(); ${accionNavegarLdn}" style="background: rgba(168, 85, 247, 0.15); border: 1px solid ${destinoLdnColor}; color: ${destinoLdnColor}; padding: 2px 6px; border-radius: 4px; font-size: 0.65rem; font-weight: 700; cursor: pointer;" title="Ir a ${destinoLdnLabel} para ver y actualizar sus presentaciones comerciales finales">
                        ➔ LDN ${destinoLdnNum}
                    </button>
                </div>
            `;
            const btnQuirurgicoMixHtml = estaSincronizadoMix
                ? `
                <div style="margin-top: 6px; display: flex; justify-content: space-between; align-items: center; gap: 4px;">
                    ${btnRadiografiaMixHtml}
                    <button class="btn-impactar-quirurgico" style="background: rgba(16, 185, 129, 0.1); border: 1px solid rgba(16, 185, 129, 0.3); color: #34d399; padding: 2px 8px; border-radius: 4px; font-size: 0.70rem; font-weight: 700; cursor: default;" disabled title="Precios y costos 100% al día en PostgreSQL">
                        ✓ Al día en BD
                    </button>
                </div>
                `
                : (ctxApUp && ctxApUp.esApExternoUP
                    ? `
                    <div style="margin-top: 6px; display: flex; justify-content: space-between; align-items: center; gap: 4px;">
                        ${btnRadiografiaMixHtml}
                        <button type="button" class="btn-impactar-quirurgico" onclick="event.stopPropagation(); window.navegarACircuitoApExternoUP('${art.articulo_id}')" style="background: rgba(244, 114, 182, 0.18); border: 1px solid ${destinoLdnColor}; color: ${destinoLdnColor}; padding: 2px 8px; border-radius: 4px; font-size: 0.70rem; font-weight: 800; cursor: pointer; display: inline-flex; align-items: center; gap: 4px;" title="Este AP pertenece a un circuito completo de Producción Externa (UP → AP → Ingrediente espejo). Abrilo en LDN ${destinoLdnNum} para impactarlo sin truncar la masa ni la maquila.">
                            🏭 Ir a LDN ${destinoLdnNum}
                        </button>
                    </div>
                    `
                    : (sinOfertaActivaMix
                        ? `
                        <div style="margin-top: 6px; display: flex; justify-content: space-between; align-items: center; gap: 4px;">
                            ${btnRadiografiaMixHtml}
                            <button type="button" class="btn-impactar-quirurgico" onclick="event.stopPropagation(); window.impactarArticuloCompuestoQuirurgico('${art.articulo_id}', ${costoKiloBaseSobrescritoMix})" style="background: rgba(100, 116, 139, 0.18); border: 1px solid rgba(148, 163, 184, 0.42); color: #cbd5e1; padding: 2px 8px; border-radius: 4px; font-size: 0.68rem; font-weight: 600; cursor: pointer; display: inline-flex; align-items: center; gap: 4px;" title="Opcional: alinear costo interno en BD ($${costoKiloBaseSobrescritoMix.toFixed(2)}/kg) aunque no tenga ofertas activas a la venta">
                                🔄 Actualizar costo interno
                            </button>
                        </div>
                        `
                        : `
                        <div style="margin-top: 6px; display: flex; justify-content: space-between; align-items: center; gap: 4px;">
                            ${btnRadiografiaMixHtml}
                            <button type="button" class="btn-impactar-quirurgico" onclick="event.stopPropagation(); window.impactarArticuloCompuestoQuirurgico('${art.articulo_id}', ${costoKiloBaseSobrescritoMix})" style="background: rgba(245, 158, 11, 0.25); border: 1px solid #f59e0b; color: #fbbf24; padding: 2px 8px; border-radius: 4px; font-size: 0.70rem; font-weight: 800; cursor: pointer; box-shadow: 0 0 6px rgba(245, 158, 11, 0.3); display: inline-flex; align-items: center; gap: 4px;" title="Guardar nuevo costo simulado ($${costoKiloBaseSobrescritoMix.toFixed(2)}/kg) en BD">
                                ⚡ Impactar en BD
                            </button>
                        </div>
                        `));

            const infoTiempoMixHtml = costoTiempoVal > 0 
                ? `<div style="font-size: 0.68rem; color: #38bdf8; margin-top: 2px; display: flex; justify-content: space-between; align-items: center;" title="Mano de Obra / Tiempo de elaboración por bulto">
                     <span>⏱️ + M.O. (Tiempo):</span>
                     <strong>+$${costoTiempoVal.toLocaleString('es-AR', {minimumFractionDigits: 2})}</strong>
                   </div>
                   <div style="font-size: 0.70rem; color: #fcd34d; margin-top: 2px; padding-top: 2px; border-top: 1px dotted rgba(255, 255, 255, 0.12); display: flex; justify-content: space-between; align-items: center;" title="Costo Total Operativo del bulto (Costo Base + Mano de Obra)">
                     <span>💰 = Costo Total c/M.O.:</span>
                     <strong>$${costoNetoOperativoBultoMix.toLocaleString('es-AR', {minimumFractionDigits: 2})}</strong>
                   </div>` 
                : '';

            const labelCostoBaseMix = (ctxApUp && ctxApUp.esApExternoUP)
                ? '🏭 Costo Base (Circuito UP):'
                : '📦 Costo Base (Receta):';

            const infoCostoBaseMixHtml = `
                <div style="font-size: 0.65rem; color: ${destinoLdnColor}; margin-top: 3px; font-weight: 700;">
                    ${destinoLdnLabel}
                </div>
                <div style="font-size: 0.70rem; color: #34d399; margin-top: 3px; padding-top: 3px; border-top: 1px dashed rgba(255, 255, 255, 0.1); display: flex; justify-content: space-between; align-items: center;" title="Costo Base completo del bulto/carro comercial (${kilosUnidad.toFixed(2)} kg) sin M.O.">
                    <span>${labelCostoBaseMix}</span>
                    <strong>$${costoBaseTotalBultoMix.toLocaleString('es-AR', {minimumFractionDigits: 2})}</strong>
                </div>
                ${infoTiempoMixHtml}
                <div style="font-size: 0.68rem; color: #94a3b8; margin-top: 2px; display: flex; justify-content: space-between; align-items: center;" title="Costo base por kilogramo ($${costoKiloBaseSobrescritoMix.toFixed(2)}/kg) | Costo Neto con M.O.: $${costoNetoOperativoKiloMix.toFixed(2)}/kg">
                    <span>⚖️ Base / Total c/MO (kg):</span>
                    <strong style="color: #cbd5e1;">$${costoKiloBaseSobrescritoMix.toLocaleString('es-AR', {minimumFractionDigits: 2})} / $${costoNetoOperativoKiloMix.toLocaleString('es-AR', {minimumFractionDigits: 2})}</strong>
                </div>
            `;

            const detailsOpenMixAttr = window.pizarraCardsDetalleAbierto ? 'open' : '';
            const accionPrincipalMixHtml = estaSincronizadoMix
                ? `<span style="font-size:0.68rem; color:#34d399; font-weight:700;">🟢 Al día</span>`
                : (ctxApUp && ctxApUp.esApExternoUP
                    ? `<button type="button" class="btn-impactar-quirurgico" onclick="event.stopPropagation(); window.navegarACircuitoApExternoUP('${art.articulo_id}')" style="background: rgba(244, 114, 182, 0.18); border: 1px solid ${destinoLdnColor}; color: ${destinoLdnColor}; padding: 2px 8px; border-radius: 4px; font-size: 0.68rem; font-weight: 800; cursor: pointer; white-space: nowrap;">🏭 Ir a LDN ${destinoLdnNum}</button>`
                    : (sinOfertaActivaMix
                        ? `<button type="button" class="btn-impactar-quirurgico" onclick="event.stopPropagation(); window.impactarArticuloCompuestoQuirurgico('${art.articulo_id}', ${costoKiloBaseSobrescritoMix})" style="background: rgba(100, 116, 139, 0.18); border: 1px solid rgba(148, 163, 184, 0.42); color: #cbd5e1; padding: 2px 8px; border-radius: 4px; font-size: 0.67rem; font-weight: 600; cursor: pointer; white-space: nowrap;">🔄 Alinear interno</button>`
                        : `<button type="button" class="btn-impactar-quirurgico" onclick="event.stopPropagation(); window.impactarArticuloCompuestoQuirurgico('${art.articulo_id}', ${costoKiloBaseSobrescritoMix})" style="background: rgba(245, 158, 11, 0.25); border: 1px solid #f59e0b; color: #fbbf24; padding: 2px 8px; border-radius: 4px; font-size: 0.68rem; font-weight: 800; cursor: pointer; white-space: nowrap;">⚡ Actualizar</button>`));

            card.innerHTML = `
                <div>
                    <div style="display:flex; justify-content:space-between; align-items:center; gap:6px;">
                        <div class="art-code" style="color: ${packPadreContenedor ? '#f472b6' : '#f59e0b'};">${art.articulo_id}</div>
                        <span style="font-size:0.63rem; color:${destinoLdnColor}; font-weight:700;">${destinoLdnLabel}</span>
                    </div>
                    <div class="art-name-compact" title="${art.descripcion_generada || art.descripcion}">${art.descripcion_generada || art.descripcion}</div>
                </div>
                <div style="margin-top:6px; display:flex; justify-content:space-between; align-items:center; font-size:0.73rem; background:rgba(0,0,0,0.25); padding:4px 7px; border-radius:5px; border:1px solid rgba(255,255,255,0.08);">
                    <span style="color:#e2e8f0; font-weight:700;">$${costoBaseTotalBultoMix.toLocaleString('es-AR', {minimumFractionDigits: 2})}</span>
                    <span style="color:#94a3b8; font-size:0.69rem;">$${costoKiloBaseSobrescritoMix.toLocaleString('es-AR', {minimumFractionDigits: 2})}/kg</span>
                </div>
                <div style="margin-top:5px; display:flex; justify-content:space-between; align-items:center; gap:6px;">
                    <div style="flex:1; min-width:0;">${semaforoMixHtml}</div>
                    ${accionPrincipalMixHtml}
                </div>
                <details class="pizarra-card-details" ${detailsOpenMixAttr} onclick="event.stopPropagation()">
                    <summary>▸ Ver desglose, stock y herramientas</summary>
                    <div class="pizarra-card-details-body">
                        <div class="art-stock-info" style="display: flex; justify-content: space-between; align-items: center; font-size: 0.71rem; padding-bottom: 4px; border-bottom: 1px dashed rgba(255, 255, 255, 0.08);">
                            <span style="color: var(--text-secondary);">Stock: <strong style="color: ${stockBultos > 0 ? '#10b981' : '#ef4444'}; font-weight: 700;">${stockBultos.toLocaleString('es-AR')} bultos</strong></span>
                            <span style="color: #06b6d4; font-weight: 600;">📦 ${totalKilos.toFixed(1).replace('.', ',')} kg tot.</span>
                        </div>
                        ${infoCostoBaseMixHtml}
                        <div style="margin-top:6px;">${btnRadiografiaMixHtml}</div>
                        <div class="art-footer" style="margin-top: 6px;">
                            <span>${kilosUnidad.toFixed(2)} kg/bulto</span>
                            ${badgeTipo}
                        </div>
                    </div>
                </details>
            `;
            if (gridConRecetaCompuestas) gridConRecetaCompuestas.appendChild(card);
            countConCompuestas++;

            // Pareo Estructural en Familia 42: Resolver la Unidad Productiva (UP) correspondiente al Carro (AP) mediante articulosProduccionExternaRelacion
            let upMatchCode = null;
            const dataMaster = window.pizarraSimulacionMaster;
            if (dataMaster && Array.isArray(dataMaster.articulosProduccionExternaRelacion)) {
                const rel = dataMaster.articulosProduccionExternaRelacion.find(r => 
                    (r.articulo_kilo_codigo || '').trim().toUpperCase() === art.articulo_id.trim().toUpperCase()
                );
                if (rel) {
                    upMatchCode = rel.articulo_produccion_codigo;
                }
            }

            if (upMatchCode) {
                const upArt = todos.find(a => a.articulo_id === upMatchCode);
                if (upArt && gridConRecetaUP) {
                    const alreadyRendered = Array.from(gridConRecetaUP.children).some(child => child.querySelector('.art-code')?.innerText === upArt.articulo_id);
                    if (!alreadyRendered) {
                        const stockBultosUP = parseFloat(upArt.stock_consolidado || 0);
                        const kilosUnidadUP = parseFloat(upArt.kilos_unidad || 0);
                        const totalKilosUP = stockBultosUP * kilosUnidadUP;

                        const upCard = document.createElement('div');
                        const isSelectedUP = window.articuloSeleccionadoId === upArt.articulo_id;
                        upCard.className = `articulo-card` + (isSelectedUP ? ' active' : '');
                        upCard.setAttribute('data-tooltip', `${upArt.descripcion_generada || upArt.descripcion} | Unidad Productiva`);
                        upCard.onclick = () => {
                            if (typeof window.seleccionarArticulo === 'function') {
                                window.seleccionarArticulo(upArt.articulo_id);
                            }
                        };
                        const badgeTipoUP = `<span class="art-badge-tipo" style="background: rgba(168, 85, 247, 0.15); color: #c084fc; border: 1px solid rgba(168, 85, 247, 0.3);">🏭 UP (Planta)</span>`;
                        upCard.innerHTML = `
                            <div>
                                <div class="art-code" style="color: #c084fc;">${upArt.articulo_id}</div>
                                <div class="art-name-compact" title="${upArt.descripcion_generada || upArt.descripcion}">${upArt.descripcion_generada || upArt.descripcion}</div>
                            </div>
                            <div class="art-stock-info" style="margin-top: 4px; padding-top: 4px; border-top: 1px dashed rgba(255, 255, 255, 0.08); display: flex; justify-content: space-between; align-items: center; font-size: 0.72rem;">
                                <span style="color: var(--text-secondary);">Stock: <strong style="color: ${stockBultosUP > 0 ? '#10b981' : '#ef4444'}; font-weight: 700;">${stockBultosUP.toLocaleString('es-AR')} bultos</strong></span>
                                <span style="color: #06b6d4; font-weight: 600;" title="Totalidad de kilos disponibles en depósito">📦 ${totalKilosUP.toFixed(1).replace('.', ',')} kg tot.</span>
                            </div>
                            <div class="art-footer" style="margin-top: 6px;">
                                <span>${kilosUnidadUP.toFixed(2)} kg/bulto</span>
                                ${badgeTipoUP}
                            </div>
                        `;
                        gridConRecetaUP.appendChild(upCard);
                        countConUP++;
                    }
                }
            }
        } else {
            // Desglose determinista de costos para tarjeta Mono (100%) o Pack Padre de Mono
            // IMPORTANTE: Verificar si el artículo tiene receta PROPIA sobre su propio SKU (no la heredada de pack_hijo_codigo)
            const tieneRecetaPropia = recetasList.some(r => (r.articulo_numero || '').trim().toLowerCase() === art.articulo_id.trim().toLowerCase()) || art.tiene_receta === true;
            const skuHijoClean = (art.pack_hijo_codigo || '').trim().toLowerCase();
            const bultoOrigenClean = (window.articuloSeleccionadoId || '').trim().toLowerCase();
            const esPack = (art.es_pack === true || (art.pack_unidades && parseInt(art.pack_unidades) > 1)) &&
                           Boolean(art.pack_hijo_codigo) &&
                           !tieneRecetaPropia &&
                           skuHijoClean !== art.articulo_id.trim().toLowerCase() &&
                           skuHijoClean !== bultoOrigenClean;

            const insumosEmpaqueReceta = ingredientesDeReceta.filter(ri => {
                const ingObj = ingredientesList.find(i => i.id === ri.ingrediente_id);
                return ingObj && (ingObj.es_insumo || ingObj.unidad_medida === 'Unidades');
            });
            const costoInsumosRecetaVal = insumosEmpaqueReceta.reduce((sum, ri) => {
                const ingObj = ingredientesList.find(i => i.id === ri.ingrediente_id);
                return sum + (parseFloat(ri.cantidad || 0) * parseFloat(ingObj?.costo_patron || 0));
            }, 0);

            const nombresInsumosStr = insumosEmpaqueReceta.map(ri => {
                const ingObj = ingredientesList.find(i => i.id === ri.ingrediente_id);
                return ingObj ? ingObj.nombre : 'Insumo';
            }).join(', ');

            const master = window.pizarraSimulacionMaster || {};
            const laArts = (master.articulosListas || []).filter(l => (l.articulo_numero || '').trim().toLowerCase() === art.articulo_id.trim().toLowerCase());
            const laArtsActivas = laArts.filter(l => l.disponible !== false);
            const poolLaMono = laArtsActivas.length > 0 ? laArtsActivas : laArts;
            const laArt = poolLaMono.find(l => l.es_patron) || poolLaMono.find(l => l.lista_id === 1) || poolLaMono[0];
            const costoTiempoVal = (laArt && laArt.mano_obra_activa !== false) ? parseFloat(laArt?.costo_tiempo || 0) : 0;

            const ingAlim = rIngsAlimentos[0];
            const ingAlimObj = ingAlim ? ingredientesList.find(i => i.id === ingAlim.ingrediente_id) : null;
            const costoKiloMatPrima = ingAlimObj
                ? window.obtenerContextoCostoIngrediente(ingAlimObj.id).costoVivoSim
                : (insumosEmpaqueReceta.length > 0 ? 0 : ((parseFloat(art.costo_base) || 0) / (kilosUnidad || 1)));

            const insumosListaPropiaRows = (master.insumosListas || []).filter(ins => {
                return laArt && ins.lista_articulo_id === laArt.id && (ins.incluido === true || ins.incluido === 'true');
            });
            const costoInsumosListaPropia = insumosListaPropiaRows.reduce((sum, ins) => sum + (parseFloat(ins.cantidad || 0) * parseFloat(ins.costo_unitario_capturado || ins.costo_unitario_en_vivo || 0)), 0);
            const nombresInsumosListaPropia = insumosListaPropiaRows.map(i => i.descripcion || 'Empaque Pack').join(', ');
            
            let costoBaseTotalBulto = 0;
            let costoKiloBaseSobrescrito = 0;
            let empaqueDesgloseHtml = '';
            let insListaAplicado = 0;
            const tieneEmpaqueEnReceta = insumosEmpaqueReceta.length > 0;

            if (esPack && art.pack_hijo_codigo) {
                const hijoObj = todos.find(a => (a.articulo_id || '').toLowerCase() === (art.pack_hijo_codigo || '').toLowerCase());
                const kilosHijo = parseFloat(hijoObj?.kilos_unidad) || 1;
                const packUnidades = parseInt(art.pack_unidades) || 10;

                // 1. Insumos propios del pack en bunker_lista_insumos (ej: Bolsa 30x40 exterior para el pack)
                const costoInsumosPackPropio = costoInsumosListaPropia;
                const nombresInsumosPack = nombresInsumosListaPropia;
                insListaAplicado = costoInsumosPackPropio;

                // 2. Mano de obra e insumos de lista del hijo (sin duplicar si el hijo ya tiene bolsa en receta)
                const laHijos = (master.articulosListas || []).filter(l => (l.articulo_numero || '').trim().toLowerCase() === (art.pack_hijo_codigo || '').trim().toLowerCase());
                const laHijosActivos = laHijos.filter(l => l.disponible !== false);
                const poolLaHijo = laHijosActivos.length > 0 ? laHijosActivos : laHijos;
                const laHijo = (laArt ? laHijosActivos.find(l => l.lista_id === laArt.lista_id) : null) || poolLaHijo.find(l => l.es_patron) || poolLaHijo[0];
                const moHijo = (laHijo && laHijo.mano_obra_activa !== false) ? (parseFloat(laHijo.costo_tiempo) || 0) : 0;
                let insListaHijo = 0;
                if (!tieneEmpaqueEnReceta && laHijo) {
                    insListaHijo = (master.insumosListas || [])
                        .filter(ins => ins.lista_articulo_id === laHijo.id && (ins.incluido === true || ins.incluido === 'true'))
                        .reduce((sum, ins) => sum + (parseFloat(ins.cantidad || 0) * parseFloat(ins.costo_unitario_capturado || ins.costo_unitario_en_vivo || 0)), 0);
                }

                // 3. Costo del hijo usando estrictamente ri.cantidad de la receta (unificado con Modal y Backend)
                const costoMatPrimaHijo = rIngsAlimentos.length > 0
                    ? rIngsAlimentos.reduce((sum, ri) => {
                        const iObj = ingredientesList.find(i => i.id === ri.ingrediente_id);
                        const cKg = iObj ? window.obtenerContextoCostoIngrediente(iObj.id).costoVivoSim : costoKiloMatPrima;
                        return sum + ((parseFloat(ri.cantidad) || 0) * cKg);
                    }, 0)
                    : (tieneEmpaqueEnReceta ? 0 : (costoKiloMatPrima * kilosHijo));

                const costoBultoHijo = costoMatPrimaHijo + costoInsumosRecetaVal + insListaHijo + moHijo;
                costoBaseTotalBulto = (costoBultoHijo * packUnidades) + costoInsumosPackPropio;
                costoKiloBaseSobrescrito = costoBaseTotalBulto / (kilosUnidad || 1);

                if (costoInsumosPackPropio > 0) {
                    empaqueDesgloseHtml += `
                        <div style="font-size: 0.68rem; color: #c084fc; margin-top: 3px; display: flex; justify-content: space-between; align-items: center;" title="Empaque contenedor del pack: ${nombresInsumosPack}">
                            <span>📦 Pack (${nombresInsumosPack}):</span>
                            <strong>$${costoInsumosPackPropio.toLocaleString('es-AR', {minimumFractionDigits: 2})}</strong>
                        </div>
                    `;
                }
                if (costoInsumosRecetaVal > 0) {
                    empaqueDesgloseHtml += `
                        <div style="font-size: 0.68rem; color: #fbbf24; margin-top: 2px; display: flex; justify-content: space-between; align-items: center;" title="Empaque individual de las ${packUnidades} unidades hijas: $${(costoInsumosRecetaVal * packUnidades).toLocaleString('es-AR', {minimumFractionDigits: 2})} en total">
                            <span>📦 Hijos (${packUnidades}x ${nombresInsumosStr || 'Bolsa'}):</span>
                            <strong>$${(costoInsumosRecetaVal * packUnidades).toLocaleString('es-AR', {minimumFractionDigits: 2})}</strong>
                        </div>
                    `;
                }
                if (moHijo > 0) {
                    empaqueDesgloseHtml += `
                        <div style="font-size: 0.68rem; color: #38bdf8; margin-top: 2px; display: flex; justify-content: space-between; align-items: center;" title="Mano de obra de fraccionamiento de las ${packUnidades} unidades hijas: $${(moHijo * packUnidades).toLocaleString('es-AR', {minimumFractionDigits: 2})} en total">
                            <span>⏱️ MO Hijos (${packUnidades}x):</span>
                            <strong>$${(moHijo * packUnidades).toLocaleString('es-AR', {minimumFractionDigits: 2})}</strong>
                        </div>
                    `;
                }
            } else {
                // Fórmula unificada con Modal y Backend: usar estrictamente ri.cantidad de la receta (nunca kilosUnidad cuando existe receta)
                const cantRecetaAlim = rIngsAlimentos.reduce((sum, ri) => sum + (parseFloat(ri.cantidad) || 0), 0);
                const costoMatPrimaBulto = rIngsAlimentos.length > 0
                    ? rIngsAlimentos.reduce((sum, ri) => {
                        const iObj = ingredientesList.find(i => i.id === ri.ingrediente_id);
                        const cKg = iObj ? window.obtenerContextoCostoIngrediente(iObj.id).costoVivoSim : costoKiloMatPrima;
                        return sum + ((parseFloat(ri.cantidad) || 0) * cKg);
                    }, 0)
                    : (tieneEmpaqueEnReceta ? 0 : (costoKiloMatPrima * (kilosUnidad || 1)));
                const kilosMostrarMp = rIngsAlimentos.length > 0 ? cantRecetaAlim : (kilosUnidad || 1);
                insListaAplicado = !tieneEmpaqueEnReceta ? costoInsumosListaPropia : 0;
                costoBaseTotalBulto = costoMatPrimaBulto + costoInsumosRecetaVal + insListaAplicado;
                costoKiloBaseSobrescrito = costoBaseTotalBulto / (kilosUnidad || 1);

                empaqueDesgloseHtml = `
                    <div style="font-size: 0.68rem; color: #cbd5e1; margin-top: 3px; display: flex; justify-content: space-between; align-items: center;" title="Materia prima por receta: ${kilosMostrarMp.toFixed(2)} kg × $${costoKiloMatPrima.toLocaleString('es-AR', {minimumFractionDigits: 2})}/kg">
                        <span>🌱 Mat. Prima (${kilosMostrarMp.toFixed(2)}kg):</span>
                        <strong>$${costoMatPrimaBulto.toLocaleString('es-AR', {minimumFractionDigits: 2})}</strong>
                    </div>
                `;
                if (costoInsumosRecetaVal > 0 || insListaAplicado > 0) {
                    const empValShow = costoInsumosRecetaVal > 0 ? costoInsumosRecetaVal : insListaAplicado;
                    const empNameShow = costoInsumosRecetaVal > 0 ? (nombresInsumosStr || 'Bolsa') : (nombresInsumosListaPropia || 'Bolsa');
                    empaqueDesgloseHtml += `
                        <div style="font-size: 0.68rem; color: #fbbf24; margin-top: 2px; display: flex; justify-content: space-between; align-items: center;" title="Insumos de empaque: ${empNameShow}">
                            <span>📦 + Empaque (${empNameShow}):</span>
                            <strong>+$${empValShow.toLocaleString('es-AR', {minimumFractionDigits: 2})}</strong>
                        </div>
                    `;
                }
            }

            const diagnosticosCard = (typeof window.diagnosticarAnomaliasArticuloLDN2 === 'function')
                ? window.diagnosticarAnomaliasArticuloLDN2(art, {
                    esPack,
                    tieneRecetaPropia,
                    recetaItems: ingredientesDeReceta,
                    costoInsumosListaPropia,
                    laArts
                })
                : [];
            const badgesDiagnosticoHtml = (typeof window.renderBadgesDiagnosticoLDN2 === 'function')
                ? window.renderBadgesDiagnosticoLDN2(diagnosticosCard)
                : '';

            // SEMÁFORO DE CERTEZA VISUAL: Base de Datos vs Simulación en Memoria
            // Nota: costo_base y costo_base_sobrescrito en PostgreSQL NO incrustan bunker_lista_insumos propios (ej: Bolsa 30x40 de ATyS10x150),
            // los cuales se suman por separado en insListaAplicado sin duplicarse.
            const costoSinInsSim = costoBaseTotalBulto - insListaAplicado;
            let costoSinInsBD = parseFloat(art.costo_base) || 0;
            if (costoSinInsBD <= 0 && laArt && laArt.disponible !== false && laArt.costo_base_sobrescrito !== null && laArt.costo_base_sobrescrito !== undefined && parseFloat(laArt.costo_base_sobrescrito) > 0) {
                const costoKiloBD = parseFloat(laArt.costo_base_sobrescrito);
                costoSinInsBD = costoKiloBD * (kilosUnidad || 1);
            }
            const costoOficialBD = costoSinInsBD + insListaAplicado;
            const ingAlimCtx = ingAlimObj ? window.obtenerContextoCostoIngrediente(ingAlimObj.id) : null;
            const auditListas = window.auditarEstadoListasArticuloPizarra(art, costoBaseTotalBulto, insListaAplicado, costoOficialBD, ingAlimCtx);
            const estaSincronizado = auditListas.alDiaEnTodasListas;
            const costoTotalConMoBulto = costoBaseTotalBulto + costoTiempoVal;
            const nombresPublicos = auditListas.listasOfrecidas.filter(o => o.esPublico).map(o => o.nombre);
            const badgeOfrecidoHtml = auditListas.listasOfrecidas.length > 0
                ? `<div style="margin-top: 3px; font-size: 0.65rem; color: #38bdf8; display: flex; justify-content: space-between; gap: 4px;" title="Listas ofrecidas (disponible=true): ${auditListas.listasOfrecidas.map(o => o.nombre).join(', ')}">
                     <span>🛒 Ofrecido (${auditListas.listasOfrecidas.length} list.)</span>
                     ${nombresPublicos.length > 0 ? `<strong style="color:#6ee7b7;">${nombresPublicos.join(' + ')}</strong>` : ''}
                   </div>`
                : `<div style="margin-top: 3px; font-size: 0.64rem; color: #64748b;">Sin ofrecer al público actualmente</div>`;

            const semCardL2 = resolverEstiloSemaforoLDN2({
                estaAlDia: auditListas.alDiaEnTodasListas,
                soloNodosPendiente: auditListas.soloNodosPendiente,
                diffRef: auditListas.diffRef
            });
            const semaforoHtml = estaSincronizado 
                ? `<div style="margin-top: 5px; padding: 3px 6px; border-radius: 4px; background: rgba(16, 185, 129, 0.15); border: 1px solid rgba(16, 185, 129, 0.3); display: flex; align-items: center; justify-content: space-between; font-size: 0.67rem; color: #34d399;" title="Costo Base y todas las listas activas coinciden con PostgreSQL: $${costoOficialBD.toLocaleString('es-AR', {minimumFractionDigits: 2})}">
                     <span>🟢 Al día en BD y Listas</span>
                     <span style="font-weight: 700;">$${costoOficialBD.toLocaleString('es-AR', {minimumFractionDigits: 2})}${costoTiempoVal > 0 ? ` <span style="color:#a7f3d0; font-weight:600;">(c/MO: $${(costoOficialBD + costoTiempoVal).toLocaleString('es-AR', {minimumFractionDigits: 2})})</span>` : ''}</span>
                   </div>`
                : (auditListas.soloNodosPendiente
                    ? `<div style="margin-top: 5px; padding: 3px 6px; border-radius: 4px; background: ${semCardL2.bg}; border: 1px solid ${semCardL2.border}; display: flex; align-items: center; justify-content: space-between; font-size: 0.67rem; color: ${semCardL2.color};" title="Listas Mayoristas B2B al día. Solo difiere Lista Base Nodos (L8) en ${auditListas.maxDiffNodos >= 0 ? '+' : ''}$${(auditListas.maxDiffNodos || 0).toFixed(2)}">
                         <span>🏠 B2B al día · Nodos ${semCardL2.flecha}</span>
                         <span style="font-weight: 700;">L8 ${auditListas.maxDiffNodos >= 0 ? '+' : ''}$${(auditListas.maxDiffNodos || 0).toFixed(2)}</span>
                       </div>`
                    : `<div style="margin-top: 5px; padding: 3px 6px; border-radius: 4px; background: ${semCardL2.bg}; border: 1px solid ${semCardL2.border}; display: flex; align-items: center; justify-content: space-between; font-size: 0.67rem; color: ${semCardL2.color};" title="Variación pendiente (${semCardL2.etiqueta}) en costo o en ${auditListas.listasMayoristasPendientesCount} lista(s) B2B">
                         <span>${semCardL2.icono} ${semCardL2.flecha} ${semCardL2.etiqueta} (${auditListas.listasMayoristasPendientesCount > 0 ? `${auditListas.listasMayoristasPendientesCount} list.` : 'Costo'})</span>
                         <span style="font-weight: 700;">Sim: $${costoBaseTotalBulto.toLocaleString('es-AR', {minimumFractionDigits: 2})}${costoTiempoVal > 0 ? ` (c/MO: $${costoTotalConMoBulto.toLocaleString('es-AR', {minimumFractionDigits: 2})})` : ''}</span>
                       </div>`);

            // Botón de acción quirúrgica individual + Inspector de Costos / Finanzas + Conciliación 5 Solapas + Switcher Compra Directa
            const puedeConmutarCompraDirecta = (art.tiene_receta_fisica === true || tieneRecetaPropia) &&
                !esPack &&
                Number(art.familia_id) !== 42 &&
                !esApOPreMezclaUp;
            const btnCompraDirectaHtml = puedeConmutarCompraDirecta
                ? `<button type="button" onclick="event.stopPropagation(); window.conmutarModoAbastecimientoArticulo('${art.articulo_id}', 'COMPRA_DIRECTA')" style="background: rgba(245, 158, 11, 0.14); border: 1px solid rgba(245, 158, 11, 0.40); color: #fcd34d; padding: 2px 6px; border-radius: 4px; font-size: 0.65rem; font-weight: 700; cursor: pointer; display: inline-flex; align-items: center; gap: 2px;" title="Pasar a Compra Directa en LDN 1 (pausa receta y pone M.O. en $0 sin tocar precios B2B)">⇄ Compra Directa</button>`
                : '';
            const btnRadiografiaHtml = `
                <div style="display: inline-flex; gap: 4px; align-items: center; flex-wrap: wrap;">
                    <button type="button" onclick="event.stopPropagation(); window.abrirRadiografiaCostosArticulo('${art.articulo_id}')" style="background: rgba(56, 189, 248, 0.15); border: 1px solid rgba(56, 189, 248, 0.4); color: #38bdf8; padding: 2px 7px; border-radius: 4px; font-size: 0.68rem; font-weight: 700; cursor: pointer; display: inline-flex; align-items: center; gap: 3px;" title="Ver radiografía financiera paso a paso de cómo se compone el costo y las listas de precios">
                        📊 Costos
                    </button>
                    <button type="button" onclick="event.stopPropagation(); window.abrirModuloConciliacionIA('${art.articulo_id}')" style="background: rgba(16, 185, 129, 0.14); border: 1px solid rgba(16, 185, 129, 0.42); color: #6ee7b7; padding: 2px 7px; border-radius: 4px; font-size: 0.67rem; font-weight: 700; cursor: pointer; display: inline-flex; align-items: center; gap: 3px;" title="Comparar ofertas de proveedores vs Costo de Fraccionado Propio LAMDA (Solapa 5)">
                        🤖 Conciliar
                    </button>
                    ${btnCompraDirectaHtml}
                </div>
            `;
            const targetIngIdQuirurgico = ingAlimObj ? ingAlimObj.id : (window.ingredienteSeleccionadoId || insumosEmpaqueReceta[0]?.ingrediente_id || ingredientesAsociados[0]?.id || null);
            const btnQuirurgicoHtml = estaSincronizado
                ? `
                <div style="margin-top: 6px; display: flex; justify-content: space-between; align-items: center; gap: 4px;">
                    ${btnRadiografiaHtml}
                    <span style="color: #34d399; font-size: 0.70rem; font-weight: 700; white-space: nowrap;" title="Precios y costos al día">🟢 ✓ Al día</span>
                </div>
                `
                : (auditListas.soloNodosPendiente
                    ? `
                    <div style="margin-top: 6px; display: flex; justify-content: space-between; align-items: center; gap: 4px;">
                        ${btnRadiografiaHtml}
                        <button class="btn-impactar-quirurgico" onclick="event.stopPropagation(); if (typeof window.guardarPresentacionCompletaSimulada === 'function') window.guardarPresentacionCompletaSimulada('${art.articulo_id}', { soloNodos: true }); else window.propagarIngredienteAFraccionesMono(${targetIngIdQuirurgico}, { premarcarNodos: true });" style="background: ${semCardL2.btnBg}; border: 1px solid ${semCardL2.btnBorder}; color: ${semCardL2.btnColor}; padding: 2px 8px; border-radius: 4px; font-size: 0.70rem; font-weight: 800; cursor: pointer; display: inline-flex; align-items: center; gap: 4px;" title="Listas mayoristas al día. Impactar actualización en Tiendas Nodos (Lista 8)">
                            🏠 Impactar en Nodos
                        </button>
                    </div>
                    `
                    : `
                    <div style="margin-top: 6px; display: flex; justify-content: space-between; align-items: center; gap: 4px;">
                        ${btnRadiografiaHtml}
                        <button class="btn-impactar-quirurgico" onclick="event.stopPropagation(); window.impactarFraccionQuirurgica('${art.articulo_id}', ${targetIngIdQuirurgico})" style="background: ${semCardL2.btnBg}; border: 1px solid ${semCardL2.btnBorder}; color: ${semCardL2.btnColor}; padding: 2px 8px; border-radius: 4px; font-size: 0.70rem; font-weight: 800; cursor: pointer; display: inline-flex; align-items: center; gap: 4px;" title="Detectada variación B2B vs BD. Hacé clic para guardar en BD">
                            ⚡ Impactar en BD
                        </button>
                    </div>
                    `);

            const infoTiempoHtml = costoTiempoVal > 0 
                ? `<div style="font-size: 0.68rem; color: #38bdf8; margin-top: 2px; display: flex; justify-content: space-between; align-items: center;" title="Mano de Obra / Tiempo de fraccionamiento (se suma íntegro al precio sin recargarle margen encima)">
                     <span>⏱️ + M.O. (${esPack ? 'Armado Pack' : 'Tiempo'}):</span>
                     <strong>+$${costoTiempoVal.toLocaleString('es-AR', {minimumFractionDigits: 2})}</strong>
                   </div>
                   <div style="font-size: 0.70rem; color: #fcd34d; margin-top: 2px; padding-top: 2px; border-top: 1px dotted rgba(255, 255, 255, 0.15); display: flex; justify-content: space-between; align-items: center;" title="Costo Total Operativo del Bulto (Materia Prima + Empaque + Mano de Obra)">
                     <span>💰 = Costo Total c/M.O.:</span>
                     <strong>$${costoTotalConMoBulto.toLocaleString('es-AR', {minimumFractionDigits: 2})}</strong>
                   </div>` 
                : '';

            const infoCostoBaseHtml = `
                <div style="font-size: 0.70rem; color: #34d399; margin-top: 3px; padding-top: 3px; border-top: 1px dashed rgba(255, 255, 255, 0.1); display: flex; justify-content: space-between; align-items: center;" title="Costo Base de mercadería + empaque (${kilosUnidad.toFixed(2)} kg = $${costoKiloBaseSobrescrito.toLocaleString('es-AR', {minimumFractionDigits: 2})}/kg) sobre el que se aplica el % de Margen">
                    <span>📦 = Costo Base (s/MO):</span>
                    <strong>$${costoBaseTotalBulto.toLocaleString('es-AR', {minimumFractionDigits: 2})} <span style="font-size:0.63rem; color:#94a3b8; font-weight:600;">($${costoKiloBaseSobrescrito.toLocaleString('es-AR', {minimumFractionDigits: 2})}/kg)</span></strong>
                </div>
                ${infoTiempoHtml}
            `;

            const packPadreContenedor = todos.find(p => p.pack_hijo_codigo && p.pack_hijo_codigo.trim().toLowerCase() === art.articulo_id.trim().toLowerCase());
            const ldnArt = art.ldn_canonica || null;
            let badgeCanonicalHtml = `<span class="art-badge-tipo success">📦 Fracc. Directo (LDN 2)</span>`;
            if (ldnArt && ldnArt.codigo && ldnArt.codigo !== 'LDN_2') {
                const lblLdn = ldnArt.codigo === 'LDN_3' ? '🧪 Fracc. Mix (LDN 3)' : `🏭 ${ldnArt.tag || ldnArt.codigo}`;
                badgeCanonicalHtml = `<span class="art-badge-tipo" style="background: ${ldnArt.bgColor || 'rgba(139, 92, 246, 0.18)'}; color: ${ldnArt.color || '#c4b5fd'}; border: 1px solid ${ldnArt.borderColor || 'rgba(139, 92, 246, 0.4)'};">${lblLdn}</span>`;
            }
            const badgeTipo = esPack
                ? `<span class="art-badge-tipo" style="background: rgba(168, 85, 247, 0.2); color: #e9d5ff; border: 1px solid rgba(168, 85, 247, 0.4);">📦 Pack Padre (${art.pack_unidades || 10}x)</span>`
                : (packPadreContenedor
                    ? `<span class="art-badge-tipo pack-hijo" style="background: rgba(236, 72, 153, 0.2); color: #f472b6; border: 1px solid rgba(236, 72, 153, 0.4);" title="Forma parte del pack padre ${packPadreContenedor.articulo_id}">👶 Hijo de Pack (${packPadreContenedor.articulo_id})</span>`
                    : badgeCanonicalHtml);

            const varPctL2 = costoOficialBD > 0 ? (((costoBaseTotalBulto - costoOficialBD) / costoOficialBD) * 100) : 0;
            const varPctL2Txt = Math.abs(varPctL2) >= 0.1 ? ` ${varPctL2 > 0 ? '+' : ''}${varPctL2.toFixed(1).replace('.', ',')}%` : '';
            const nListL2 = auditListas.listasMayoristasPendientesCount > 0 ? `${auditListas.listasMayoristasPendientesCount} list.` : 'Costo';
            const estadoDirectoL2 = estaSincronizado
                ? `🟢 Al día`
                : (auditListas.soloNodosPendiente
                    ? `🟣 B2B al día · Falta Nodos`
                    : (semCardL2.estado === 'BAJA'
                        ? `🔵 Bajó costo${varPctL2Txt} (${nListL2})`
                        : `🟠 Precio desactualizado${varPctL2Txt} (${nListL2})`));
            const tooltipDirectoL2 = estaSincronizado
                ? `Costo base y listas comerciales sincronizados con PostgreSQL: $${costoOficialBD.toLocaleString('es-AR', {minimumFractionDigits: 2})}`
                : (auditListas.soloNodosPendiente
                    ? `Listas mayoristas B2B al día. Solo falta actualizar Lista Base Nodos (L8): ${auditListas.maxDiffNodos >= 0 ? '+' : ''}$${(auditListas.maxDiffNodos || 0).toFixed(2)}`
                    : (semCardL2.estado === 'BAJA'
                        ? `Costo bajó: tus listas quedaron arriba del nuevo costo. BD $${costoOficialBD.toFixed(2)} → Nuevo $${costoBaseTotalBulto.toFixed(2)}`
                        : `Costo subió: tus listas quedaron abajo del nuevo costo. BD $${costoOficialBD.toFixed(2)} → Nuevo $${costoBaseTotalBulto.toFixed(2)}`));
            const btnPrincipalMonoHtml = estaSincronizado
                ? `<span style="font-size:0.68rem; color:#34d399; font-weight:700; white-space:nowrap;">✓ Al día</span>`
                : (auditListas.soloNodosPendiente
                    ? `<button type="button" class="btn-impactar-quirurgico" onclick="event.stopPropagation(); if (typeof window.guardarPresentacionCompletaSimulada === 'function') window.guardarPresentacionCompletaSimulada('${art.articulo_id}', { soloNodos: true }); else window.propagarIngredienteAFraccionesMono(${targetIngIdQuirurgico}, { premarcarNodos: true });" style="background: ${semCardL2.btnBg}; border: 1px solid ${semCardL2.btnBorder}; color: ${semCardL2.btnColor}; padding: 2px 8px; border-radius: 4px; font-size: 0.68rem; font-weight: 800; cursor: pointer; white-space: nowrap;">🏠 Impactar en Nodos</button>`
                    : `<button type="button" class="btn-impactar-quirurgico" onclick="event.stopPropagation(); window.impactarFraccionQuirurgica('${art.articulo_id}', ${targetIngIdQuirurgico})" style="background: ${semCardL2.btnBg}; border: 1px solid ${semCardL2.btnBorder}; color: ${semCardL2.btnColor}; padding: 2px 8px; border-radius: 4px; font-size: 0.68rem; font-weight: 800; cursor: pointer; white-space: nowrap;">⚡ Actualizar</button>`);
            const detailsOpenMonoAttr = window.pizarraCardsDetalleAbierto ? 'open' : '';

            card.innerHTML = `
                <div>
                    <div style="display:flex; justify-content:space-between; align-items:center; gap:6px;">
                        <div class="art-code" style="color: ${esPack ? '#c084fc' : (packPadreContenedor ? '#f472b6' : '#10b981')};">${art.articulo_id}</div>
                        ${esPack ? `<span style="font-size:0.62rem; padding:1px 5px; border-radius:4px; background:rgba(168,85,247,0.2); color:#e9d5ff; border:1px solid rgba(168,85,247,0.4); font-weight:700;">📦 Pack ${art.pack_unidades || 10}x</span>` : ''}
                    </div>
                    <div class="art-name-compact" title="${art.descripcion_generada || art.descripcion}">${art.descripcion_generada || art.descripcion}</div>
                </div>
                <div style="margin-top:6px; display:flex; justify-content:space-between; align-items:center; font-size:0.73rem; background:rgba(0,0,0,0.25); padding:4px 7px; border-radius:5px; border:1px solid rgba(255,255,255,0.08);" title="${costoTiempoVal > 0 ? `Base s/MO: $${costoBaseTotalBulto.toFixed(2)} | Total c/MO: $${costoTotalConMoBulto.toFixed(2)}` : 'Costo base del bulto'}">
                    <span style="color:#e2e8f0; font-weight:700;">$${costoBaseTotalBulto.toLocaleString('es-AR', {minimumFractionDigits: 2})}</span>
                    <span style="color:#94a3b8; font-size:0.69rem;">$${costoKiloBaseSobrescrito.toLocaleString('es-AR', {minimumFractionDigits: 2})}/kg</span>
                </div>
                ${badgesDiagnosticoHtml}
                <div style="margin-top:5px; padding:4px 7px; border-radius:5px; background:${estaSincronizado ? 'rgba(16,185,129,0.12)' : semCardL2.bg}; border:1px solid ${estaSincronizado ? 'rgba(16,185,129,0.32)' : semCardL2.border}; display:flex; justify-content:space-between; align-items:center; gap:6px; font-size:0.69rem; color:${estaSincronizado ? '#34d399' : semCardL2.color};" title="${tooltipDirectoL2}">
                    <span style="font-weight:700;">${estadoDirectoL2}</span>
                    ${btnPrincipalMonoHtml}
                </div>
                <details class="pizarra-card-details" ${detailsOpenMonoAttr} onclick="event.stopPropagation()">
                    <summary>▸ Ver desglose, stock y herramientas</summary>
                    <div class="pizarra-card-details-body">
                        <div class="art-stock-info" style="display: flex; justify-content: space-between; align-items: center; font-size: 0.71rem; padding-bottom: 4px; border-bottom: 1px dashed rgba(255, 255, 255, 0.08);">
                            <span style="color: var(--text-secondary);">Stock: <strong style="color: ${stockBultos > 0 ? '#10b981' : '#ef4444'}; font-weight: 700;">${stockBultos.toLocaleString('es-AR')} bultos</strong></span>
                            <span style="color: #06b6d4; font-weight: 600;">📦 ${totalKilos.toFixed(1).replace('.', ',')} kg tot.</span>
                        </div>
                        ${empaqueDesgloseHtml}
                        ${infoCostoBaseHtml}
                        ${badgeOfrecidoHtml}
                        <div style="margin-top:6px;">${btnRadiografiaHtml}</div>
                        <div class="art-footer" style="margin-top: 6px;">
                            <span>${kilosUnidad.toFixed(2)} kg/bulto</span>
                            ${badgeTipo}
                        </div>
                    </div>
                </details>
            `;
            if (gridConRecetaMono) gridConRecetaMono.appendChild(card);
            countConMono++;
        }
    });

    // Actualización de badges de conteo
    const badgeSin = document.getElementById('count-sin-receta');
    const badgeCon = document.getElementById('count-con-receta');
    const badgeConMono = document.getElementById('count-con-receta-mono');
    const badgeConCompuestas = document.getElementById('count-con-receta-compuestas');
    const badgeConUP = document.getElementById('count-con-receta-up');
    const badgeIng = document.getElementById('count-ingredientes-relacionados');

    const totalConReceta = countConMono + countConCompuestas + countConUP;

    if (badgeSin) badgeSin.innerText = `${countSin} artículo${countSin !== 1 ? 's' : ''}`;
    if (badgeCon) badgeCon.innerText = `${totalConReceta} artículo${totalConReceta !== 1 ? 's' : ''}`;
    if (badgeConMono) badgeConMono.innerText = `${countConMono} artículo${countConMono !== 1 ? 's' : ''}`;
    if (badgeConCompuestas) badgeConCompuestas.innerText = `${countConCompuestas} artículo${countConCompuestas !== 1 ? 's' : ''}`;
    if (badgeConUP) badgeConUP.innerText = `${countConUP} artículo${countConUP !== 1 ? 's' : ''}`;
    if (badgeIng) {
        badgeIng.innerText = esModoFocoSinVinculo
            ? '⚠️ Sin vínculo'
            : `${countIng} insumo${countIng !== 1 ? 's' : ''}`;
    }

    // Despliegue de estados vacíos si corresponde
    if (countSin === 0) {
        gridSinReceta.innerHTML = '<div class="empty-state" style="grid-column: 1/-1;">No se encontraron artículos directos (sin receta).</div>';
    }
    if (gridConRecetaMono && countConMono === 0) {
        gridConRecetaMono.innerHTML = '<div class="empty-state" style="grid-column: 1/-1;">No se encontraron fraccionados comerciales ni packs con este filtro.</div>';
    }
    if (gridConRecetaCompuestas && countConCompuestas === 0) {
        gridConRecetaCompuestas.innerHTML = '<div class="empty-state" style="grid-column: 1/-1;">No se encontraron mezclas o artículos puente.</div>';
    }
    if (gridConRecetaUP && countConUP === 0) {
        gridConRecetaUP.innerHTML = '<div class="empty-state" style="grid-column: 1/-1;">No se encontraron unidades productivas (UP).</div>';
    }
    if (gridIngredientes && countIng === 0 && ingredientesAsociados.length > 0) {
        gridIngredientes.innerHTML = '<div class="empty-state" style="grid-column: 1/-1;">No se encontraron insumos o ingredientes vinculados.</div>';
    }

    const filtrarSeccionesVacias = (hayBusquedaActiva || haySeleccionExplicita) && totalConReceta > 0;
    const setVisibilidadSubseccion = (gridEl, countSub) => {
        const wrapper = gridEl && gridEl.parentElement;
        if (!wrapper || !wrapper.style) return;
        wrapper.style.display = (filtrarSeccionesVacias && countSub === 0) ? 'none' : 'block';
    };
    setVisibilidadSubseccion(gridConRecetaMono, countConMono);
    setVisibilidadSubseccion(gridConRecetaCompuestas, countConCompuestas);
    setVisibilidadSubseccion(gridConRecetaUP, countConUP);

    // -------------------------------------------------------------------------
    // CONTROL DE VISIBILIDAD Y CABECERA DINÁMICA DE TRANSPARENCIA (LDN 1 vs LDN 2)
    // -------------------------------------------------------------------------
    const accSinReceta = document.getElementById('accordion-sin-receta');
    const accConReceta = document.getElementById('accordion-con-receta');
    const articulosTitle = document.getElementById('articulos-title');
    const contextoActual = window.contextoLDN || 1;

    if (articulosTitle) {
        if (contextoActual === 2) {
            // Resolver si hay un ingrediente principal asociado para auditoría/propagación
            const ingPrincipalId = window.ingredienteSeleccionadoId
                || (seleccionadosVisibles.length > 0 && ingredientesAsociados.length > 0 ? ingredientesAsociados[0].id : null)
                || (hayBusquedaActiva && idsIngredientesAsociados.length === 1 ? idsIngredientesAsociados[0] : null);
            let btnMasterMonoHtml = '';
            if (ingPrincipalId) {
                const estadoMono = (typeof window.auditarEstadoFraccionesMono === 'function') 
                    ? window.auditarEstadoFraccionesMono(ingPrincipalId) 
                    : { total: 0, todosAlDia: false, soloNodosPendiente: false, pendientes: 0, pendientesSoloNodos: 0, diffRef: 0 };
                if (estadoMono.total > 0) {
                    const semMasterM = resolverEstiloSemaforoLDN2({
                        estaAlDia: estadoMono.todosAlDia,
                        soloNodosPendiente: estadoMono.soloNodosPendiente,
                        diffRef: estadoMono.diffRef
                    });
                    btnMasterMonoHtml = estadoMono.todosAlDia
                        ? `<button onclick="propagarIngredienteAFraccionesMono(${ingPrincipalId})" style="margin-left: 10px; background: rgba(16, 185, 129, 0.2); color: #34d399; border: 1px solid rgba(16, 185, 129, 0.4); padding: 3px 10px; border-radius: 4px; font-size: 0.72rem; font-weight: 700; cursor: pointer;" title="Fracciones al día en BD. Ver auditoría">🟢 Fracciones al Día (${estadoMono.total})</button>`
                        : (estadoMono.soloNodosPendiente
                            ? `<button onclick="propagarIngredienteAFraccionesMono(${ingPrincipalId}, { premarcarNodos: true })" style="margin-left: 10px; background: ${semMasterM.btnBg}; color: ${semMasterM.btnColor}; border: 1px solid ${semMasterM.btnBorder}; padding: 3px 10px; border-radius: 4px; font-size: 0.72rem; font-weight: 800; cursor: pointer;" title="Listas mayoristas al día. Impactar Canal Nodos (Lista 8)">🏠 Impactar en Nodos (${estadoMono.pendientesSoloNodos})</button>`
                            : `<button onclick="propagarIngredienteAFraccionesMono(${ingPrincipalId})" style="margin-left: 10px; background: ${semMasterM.btnBg}; color: ${semMasterM.btnColor}; border: 1px solid ${semMasterM.btnBorder}; padding: 3px 10px; border-radius: 4px; font-size: 0.72rem; font-weight: 800; cursor: pointer;" title="Impactar todas las fracciones mono en BD">⚡ Impactar B2B (${estadoMono.pendientes} pendientes)</button>`);
                }
            }

            if (seleccionadosVisibles.length === 1) {
                const artSel = seleccionadosVisibles[0];
                const nameSel = artSel.descripcion_generada || artSel.descripcion;
                articulosTitle.innerHTML = `⚙️ Transformados con Receta <span style="font-size: 0.78rem; font-weight: 500; color: #38bdf8; background: rgba(56, 189, 248, 0.15); padding: 3px 8px; border-radius: 4px; border: 1px solid rgba(56, 189, 248, 0.3); margin-left: 8px;">🔍 Filtro Activo desde LDN 1: [${artSel.articulo_id}] ${nameSel}</span> <button type="button" onclick="window.limpiarFocoArticuloLDN1EnLDN2()" style="margin-left: 6px; background: rgba(148, 163, 184, 0.16); color: #e2e8f0; border: 1px solid rgba(148, 163, 184, 0.35); padding: 2px 8px; border-radius: 4px; font-size: 0.70rem; font-weight: 700; cursor: pointer;" title="Quitar foco del artículo de LDN 1 y ver todas las coincidencias">✕ Ver todos</button> ${btnMasterMonoHtml}`;
            } else if (seleccionadosVisibles.length > 1) {
                const codesSel = seleccionadosVisibles.map(a => a.articulo_id).join(', ');
                articulosTitle.innerHTML = `⚙️ Transformados con Receta <span style="font-size: 0.78rem; font-weight: 500; color: #fbbf24; background: rgba(251, 191, 36, 0.15); padding: 3px 8px; border-radius: 4px; border: 1px solid rgba(251, 191, 36, 0.3); margin-left: 8px;">🔍 Filtro Activo desde LDN 1 (${seleccionadosVisibles.length} artículos): [${codesSel}]</span> <button type="button" onclick="window.limpiarFocoArticuloLDN1EnLDN2()" style="margin-left: 6px; background: rgba(148, 163, 184, 0.16); color: #e2e8f0; border: 1px solid rgba(148, 163, 184, 0.35); padding: 2px 8px; border-radius: 4px; font-size: 0.70rem; font-weight: 700; cursor: pointer;" title="Quitar foco de artículos de LDN 1 y ver todas las coincidencias">✕ Ver todos</button> ${btnMasterMonoHtml}`;
            } else if (window.ingredienteSeleccionadoId) {
                const ingSel = ingredientesList.find(i => i.id === window.ingredienteSeleccionadoId);
                const ingName = ingSel ? ingSel.nombre : `Insumo #${window.ingredienteSeleccionadoId}`;
                articulosTitle.innerHTML = `⚙️ Transformados con Receta <span style="font-size: 0.78rem; font-weight: 600; color: #fbbf24; background: rgba(245, 158, 11, 0.15); padding: 3px 8px; border-radius: 4px; border: 1px solid rgba(245, 158, 11, 0.3); margin-left: 8px;">🎯 Insumo de Fábrica Activo: [ING #${window.ingredienteSeleccionadoId}] ${ingName}</span> ${btnMasterMonoHtml}`;
            } else if (hayBusquedaActiva) {
                const escQ = queryTrim.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
                articulosTitle.innerHTML = `⚙️ Transformados con Receta <span style="font-size: 0.78rem; font-weight: 600; color: #34d399; background: rgba(16, 185, 129, 0.14); padding: 3px 8px; border-radius: 4px; border: 1px solid rgba(16, 185, 129, 0.35); margin-left: 8px;">🔍 Búsqueda Activa: "${escQ}" (${totalConReceta} coincidencia${totalConReceta === 1 ? '' : 's'})</span> ${btnMasterMonoHtml}`;
            } else {
                articulosTitle.innerHTML = `⚙️ Transformados con Receta <span style="font-size: 0.78rem; font-weight: 500; color: #94a3b8; background: rgba(148, 163, 184, 0.15); padding: 3px 8px; border-radius: 4px; border: 1px solid rgba(148, 163, 184, 0.3); margin-left: 8px;">🔍 Mostrando Todos los Transformados (Sin Selección Previa)</span>`;
            }
        } else if (contextoActual === 1) {
            articulosTitle.innerHTML = '📦 Artículos [LDN 1]: Comercialización Directa';
        }
    }

    if (accConReceta) {
        // En LDN 1 (Comercialización Directa Limpia): Ocultar el acordeón de transformados
        // En LDN 2 (Transición / Transformados): Mostrar y expandir el acordeón de transformados
        accConReceta.style.display = (contextoActual === 1) ? 'none' : 'block';
        if (contextoActual === 2) {
            setEstadoAcordeon(accConReceta, true);
        }
    }
    if (accSinReceta) {
        accSinReceta.style.display = (contextoActual === 2) ? 'none' : 'block';
        if (contextoActual === 1 && hayBusquedaActiva) {
            setEstadoAcordeon(accSinReceta, countSin > 0);
        }
    }

    // -------------------------------------------------------------------------
    // AVISO PUENTE [LDN 1 -> LDN 2]: Si hay búsqueda activa en LDN 1 y existen coincidencias con receta en LDN 2
    // -------------------------------------------------------------------------
    const wrapperLdn1 = document.getElementById('ldn1-accordions-wrapper') || (accSinReceta ? accSinReceta.parentNode : null);
    let avisoPuenteEl = document.getElementById('aviso-puente-ldn1-a-ldn2');
    const hayFiltroActivoLdn1 = contextoActual === 1 && searchTerms.length > 0 && queryRaw.trim().length > 0;
    let coincidenciasEnLdn2 = [];

    if (hayFiltroActivoLdn1) {
        coincidenciasEnLdn2 = todos.filter(art => {
            const skuLower = String(art.articulo_id || '').trim().toLowerCase();
            if (!skuLower) return false;
            const esPackPadre = Boolean(art.pack_hijo_codigo && String(art.pack_hijo_codigo).trim() !== '') && !art.tiene_receta;
            if (art.tiene_receta !== true && !esPackPadre) return false;

            const famId = Number(art.familia_id || 0);
            const famNombre = String(art.familia_nombre || art.familia || '').toLowerCase().trim();
            const descLower = String(art.descripcion || '').toLowerCase().trim();
            const tipoEst = art.ldn_canonica?.tipoEstructura || '';
            const esProdInt = famId === 42 ||
                tipoEst === 'WIP_UP' ||
                tipoEst === 'WIP_AP' ||
                tipoEst === 'WIP_PREMEZCLA' ||
                famNombre === 'produccion' ||
                descLower === 'articulo puente' ||
                descLower === 'unidad productiva' ||
                skuLower.startsWith('prod');
            if (esProdInt) return false;

            const searchableText = window.obtenerTextoBusquedaArticulo(art);
            const fullIndex = `${searchableText} ${skuLower}`;
            return (window.LamdaBusqueda && typeof window.LamdaBusqueda.cumpleTerminosLamda === 'function')
                ? window.LamdaBusqueda.cumpleTerminosLamda(fullIndex, searchTerms)
                : searchTerms.every(term => (typeof term === 'object' && term.type === 'isolated_num' ? term.regex.test(fullIndex) : fullIndex.includes(term)));
        });
    }

    if (hayFiltroActivoLdn1 && coincidenciasEnLdn2.length > 0 && wrapperLdn1) {
        if (!avisoPuenteEl) {
            avisoPuenteEl = document.createElement('div');
            avisoPuenteEl.id = 'aviso-puente-ldn1-a-ldn2';
            if (accSinReceta && accSinReceta.parentNode === wrapperLdn1) {
                wrapperLdn1.insertBefore(avisoPuenteEl, accSinReceta);
            } else {
                wrapperLdn1.insertBefore(avisoPuenteEl, wrapperLdn1.firstChild);
            }
        }
        const escTxt = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
        const muestra = coincidenciasEnLdn2.slice(0, 8);
        const resto = coincidenciasEnLdn2.length - muestra.length;
        const chipsHtml = muestra.map(a => {
            const skuEsc = escTxt(a.articulo_id);
            const nomEsc = escTxt(a.descripcion_generada || a.descripcion || a.articulo_id);
            return `<button type="button" onclick="window.irALdn2DesdeAvisoBusqueda('${skuEsc}')" style="background:rgba(16,185,129,0.14);border:1px solid rgba(16,185,129,0.42);color:#a7f3d0;padding:3px 8px;border-radius:6px;font-size:0.74rem;font-weight:700;cursor:pointer;display:inline-flex;align-items:center;gap:5px;" title="Ir a [LDN 2] y abrir ${nomEsc}"><span style="font-family:monospace;color:#6ee7b7;">[${skuEsc}]</span><span>${nomEsc}</span></button>`;
        }).join('');

        avisoPuenteEl.style.cssText = 'margin-bottom:10px;padding:10px 14px;border-radius:8px;background:rgba(16,185,129,0.09);border:1px solid rgba(16,185,129,0.38);display:flex;flex-direction:column;gap:8px;';
        avisoPuenteEl.innerHTML = `
            <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;">
                <div style="font-size:0.80rem;color:#d1fae5;font-weight:600;">
                    ℹ️ También hay <strong>${coincidenciasEnLdn2.length}</strong> artículo(s) con receta alojado(s) en <strong>[LDN 2] Transformados</strong> que coinciden con <code>"${escTxt(queryRaw.trim())}"</code>:
                </div>
                <button type="button" onclick="window.irALdn2DesdeAvisoBusqueda()" style="background:linear-gradient(135deg,#059669,#10b981);color:#062e22;border:none;padding:5px 12px;border-radius:6px;font-size:0.76rem;font-weight:800;cursor:pointer;white-space:nowrap;">
                    ⚙️ Ver en [LDN 2]
                </button>
            </div>
            <div style="display:flex;flex-wrap:wrap;gap:6px;align-items:center;">
                ${chipsHtml}
                ${resto > 0 ? `<span style="font-size:0.73rem;color:#94a3b8;font-weight:600;">+${resto} más en [LDN 2]</span>` : ''}
            </div>
        `;
        avisoPuenteEl.style.display = 'flex';
    } else if (avisoPuenteEl) {
        avisoPuenteEl.style.display = 'none';
        avisoPuenteEl.innerHTML = '';
    }

    // -------------------------------------------------------------------------
    // VIGÍA DEPURADOR COMPLETO EN CONSOLA F12 (AUDITORÍA DE INTEGRIDAD EN TIEMPO REAL)
    // -------------------------------------------------------------------------
    if (window.VigíaPizarra) {
        window.VigíaPizarra.logEvent('RENDER_LDN', `Renderizado LDN (Fase ${contextoActual}) completado para [${seleccionadosVisibles.map(a => a.articulo_id).join(', ')}]`, {
            faseActiva: contextoActual,
            articulosSeleccionados: seleccionadosVisibles.map(a => a.articulo_id),
            filtroActivoHeader: seleccionadosVisibles.length > 0 ? seleccionadosVisibles.map(a => `${a.articulo_id} - ${a.descripcion_generada || a.descripcion}`) : 'Todos los transformados',
            ingredientesDetectados: ingredientesAsociados.map(i => `[ING #${i.id}] ${i.nombre}`),
            conteoRecetasMono: countConMono,
            conteoRecetasMixAP: countConCompuestas,
            conteoRecetasUP: countConUP,
            totalTransformados: totalConReceta,
            insumosEnFabrica: countIng,
            insumosHuerfanos: countHuerfanos
        });
    }

    if (typeof window.auditarIncidenciaLineasNegocio === 'function') {
        window.auditarIncidenciaLineasNegocio(
            window.articuloSeleccionadoId || null,
            window.articuloSeleccionadoId ? null : (window.ingredienteSeleccionadoId || null)
        );
    }
}

// Salto directo desde aviso puente de búsqueda [LDN 1] -> [LDN 2]
window.irALdn2DesdeAvisoBusqueda = function(skuOpcional) {
    if (typeof window.cambiarContextoLDN === 'function') {
        window.cambiarContextoLDN(2);
    }
    const accCon = document.getElementById('accordion-con-receta');
    if (accCon) {
        setEstadoAcordeon(accCon, true);
    }
    if (skuOpcional && typeof window.seleccionarArticulo === 'function') {
        window.seleccionarArticulo(skuOpcional);
    }
    if (accCon && typeof accCon.scrollIntoView === 'function') {
        setTimeout(() => accCon.scrollIntoView({ behavior: 'smooth', block: 'start' }), 60);
    }
};

// Exportar globalmente para el controlador visual
window.toggleAccordion = toggleAccordion;
window.renderizarArticulosBunkerLDN1 = renderizarArticulosBunkerLDN1;

// -------------------------------------------------------------------------
// HERRAMIENTA DE VINCULACIÓN Y REVOCACIÓN ESTRUCTURAL MANUAL (CERO PARCHES)
// -------------------------------------------------------------------------
window.abrirModalVinculacionEstructural = function(artId, artDesc) {
    if (typeof Swal === 'undefined') {
        alert('SweetAlert2 no está disponible');
        return;
    }

    if (Array.isArray(window.articulosSeleccionadosIds) && window.articulosSeleccionadosIds.length > 1) {
        Swal.fire({
            icon: 'warning',
            title: 'Multiselección Activa',
            text: 'Debes seleccionar exactamente 1 solo artículo en el catálogo para establecer una vinculación estructural en PostgreSQL.',
            confirmButtonText: 'Entendido'
        });
        return;
    }

    const ingredientesList = window.pizarraSimulacionMaster?.ingredientes || [];

    Swal.fire({
        title: '🔗 Vinculación Estructural de Ingrediente',
        html: `
            <div style="text-align: left; font-size: 0.85rem; margin-bottom: 12px;">
                <div style="background: rgba(59, 130, 246, 0.1); border-left: 3px solid #3b82f6; padding: 8px 12px; margin-bottom: 12px; border-radius: 4px;">
                    <strong>Artículo Búnker Directo:</strong> <span style="color: #38bdf8;">[${artId}]</span> ${artDesc}
                </div>
                <label style="font-weight: 600; display: block; margin-bottom: 4px;">Buscar Ingrediente en Fábrica (Filtrado Acumulativo por Espacios):</label>
                <input type="text" id="swal-input-search-ing" class="swal2-input" placeholder="Escribe grupo de términos (ej: coco escamas)..." style="margin: 0 0 10px 0; width: 100%; box-sizing: border-box;">
                <div id="swal-ingredientes-list-container" style="max-height: 220px; overflow-y: auto; border: 1px solid rgba(255,255,255,0.1); border-radius: 6px; padding: 6px; background: rgba(15,23,42,0.6);">
                    <!-- Cargado dinámicamente -->
                </div>
            </div>
        `,
        showCancelButton: true,
        confirmButtonText: '💾 Guardar Vínculo en PostgreSQL',
        cancelButtonText: 'Cancelar',
        focusConfirm: false,
        didOpen: () => {
            const inputSearch = document.getElementById('swal-input-search-ing');
            const listContainer = document.getElementById('swal-ingredientes-list-container');
            let selectedIngId = null;

            const renderOptions = () => {
                const queryRaw = inputSearch.value || '';
                const queryNorm = queryRaw.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim();
                const searchTerms = queryNorm.split(/\s+/).filter(Boolean);

                const filtered = ingredientesList.filter(ing => {
                    if (ing.es_insumo) return false;
                    if (searchTerms.length === 0) return true;
                    const text = `${ing.id} ${ing.codigo || ''} ${ing.nombre || ''} ${ing.articulo_vinculado_numero || ''}`.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
                    return searchTerms.every(term => text.includes(term));
                });

                if (filtered.length === 0) {
                    listContainer.innerHTML = `<div style="padding: 10px; color: #94a3b8; font-size: 0.78rem; text-align: center;">No se encontraron ingredientes coincidentes con "${queryRaw}".</div>`;
                    return;
                }

                listContainer.innerHTML = filtered.map(ing => `
                    <label style="display: flex; justify-content: space-between; align-items: center; padding: 6px 10px; border-bottom: 1px solid rgba(255,255,255,0.05); cursor: pointer; border-radius: 4px; margin-bottom: 2px;" class="swal-ing-option">
                        <div style="display: flex; align-items: center; gap: 8px;">
                            <input type="radio" name="swal_selected_ing" value="${ing.id}" ${selectedIngId === ing.id ? 'checked' : ''} style="cursor: pointer;">
                            <div>
                                <strong style="color: #38bdf8; font-size: 0.80rem;">[ING #${ing.id}] ${ing.nombre}</strong>
                                ${ing.articulo_vinculado_numero ? `<span style="font-size: 0.70rem; color: #f59e0b; margin-left: 6px;">(Vinculado a: ${ing.articulo_vinculado_numero})</span>` : ''}
                            </div>
                        </div>
                        <span style="font-size: 0.75rem; color: #10b981;">Stock: ${parseFloat(ing.stock_actual || 0).toFixed(2)} kg</span>
                    </label>
                `).join('');

                listContainer.querySelectorAll('input[name="swal_selected_ing"]').forEach(radio => {
                    radio.onchange = () => {
                        selectedIngId = parseInt(radio.value);
                    };
                });
            };

            inputSearch.oninput = renderOptions;
            renderOptions();
        },
        preConfirm: () => {
            const checked = document.querySelector('input[name="swal_selected_ing"]:checked');
            if (!checked) {
                Swal.showValidationMessage('Debes seleccionar un ingrediente de fábrica para realizar el vínculo.');
                return false;
            }
            return parseInt(checked.value);
        }
    }).then(async (result) => {
        if (result.isConfirmed && result.value) {
            const ingId = result.value;
            try {
                const response = await fetch(`/api/produccion/ingredientes/${ingId}`, {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ articulo_vinculado_numero: artId })
                });

                if (!response.ok) {
                    throw new Error(`HTTP Error ${response.status}`);
                }

                if (window.VigíaPizarra) {
                    window.VigíaPizarra.logEvent('BD', `Vínculo estructural ESTABLECIDO en PostgreSQL: [Ingrediente #${ingId}] <-> [Artículo ${artId}]`, {
                        ingredienteId: ingId,
                        articuloId: artId
                    });
                }

                Swal.fire({
                    icon: 'success',
                    title: '¡Vínculo Guardado en PostgreSQL!',
                    text: `El Ingrediente #${ingId} quedó estructuralmente vinculado al Artículo ${artId}.`,
                    timer: 1800,
                    showConfirmButton: false
                });

                // Actualización instantánea en la memoria RAM del cliente para renderizado sin F5
                if (window.pizarraSimulacionMaster && Array.isArray(window.pizarraSimulacionMaster.ingredientes)) {
                    const ingTarget = window.pizarraSimulacionMaster.ingredientes.find(i => i.id === ingId);
                    if (ingTarget) {
                        ingTarget.articulo_vinculado_numero = artId;
                    }
                }

                // Renderizado automático e inmediato del DOM de todos los acordeones
                if (typeof renderizarArticulosBunkerLDN1 === 'function') {
                    renderizarArticulosBunkerLDN1();
                }

                // Rehidratación silenciosa en segundo plano desde el servidor
                if (typeof window.inicializarPizarra === 'function') {
                    window.inicializarPizarra(true);
                }
            } catch (err) {
                console.error('Error al guardar vínculo estructural:', err);
                Swal.fire('Error', `No se pudo guardar el vínculo en PostgreSQL: ${err.message}`, 'error');
            }
        }
    });
};

window.revocarVinculoEstructural = function(ingId, artId) {
    if (typeof Swal === 'undefined') return;

    Swal.fire({
        title: '¿Revocar Vínculo Estructural?',
        text: `¿Deseas eliminar el vínculo en PostgreSQL entre el Ingrediente #${ingId} y el Artículo [${artId}]?`,
        icon: 'warning',
        showCancelButton: true,
        confirmButtonColor: '#ef4444',
        cancelButtonColor: '#64748b',
        confirmButtonText: 'Sí, Revocar Vínculo',
        cancelButtonText: 'Cancelar'
    }).then(async (result) => {
        if (result.isConfirmed) {
            try {
                const response = await fetch(`/api/produccion/ingredientes/${ingId}`, {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ articulo_vinculado_numero: null, revocar_articulo_id: artId })
                });

                if (!response.ok) {
                    throw new Error(`HTTP Error ${response.status}`);
                }

                if (window.VigíaPizarra) {
                    window.VigíaPizarra.logEvent('BD', `Vínculo estructural REVOCADO en PostgreSQL: [Ingrediente #${ingId}] </-> [Artículo ${artId}]`, {
                        ingredienteId: ingId,
                        articuloId: artId
                    });
                }

                Swal.fire({
                    icon: 'success',
                    title: 'Vínculo Revocado',
                    text: `El Ingrediente #${ingId} ya no está vinculado al Artículo ${artId}.`,
                    timer: 1600,
                    showConfirmButton: false
                });

                // Actualización instantánea en la memoria RAM del cliente para renderizado sin F5
                if (window.pizarraSimulacionMaster && Array.isArray(window.pizarraSimulacionMaster.ingredientes)) {
                    const ingTarget = window.pizarraSimulacionMaster.ingredientes.find(i => i.id === ingId);
                    if (ingTarget) {
                        ingTarget.articulo_vinculado_numero = null;
                    }
                }

                // Renderizado automático e inmediato del DOM de todos los acordeones
                if (typeof renderizarArticulosBunkerLDN1 === 'function') {
                    renderizarArticulosBunkerLDN1();
                }

                // Rehidratación silenciosa en segundo plano desde el servidor
                if (typeof window.inicializarPizarra === 'function') {
                    window.inicializarPizarra(true);
                }
            } catch (err) {
                console.error('Error al revocar vínculo estructural:', err);
                Swal.fire('Error', `No se pudo revocar el vínculo: ${err.message}`, 'error');
            }
        }
    });
};

// -------------------------------------------------------------------------
// MANEJO DE MULTISELECCIÓN CON TECLA CONTROL (CTRL + CLIC)
// -------------------------------------------------------------------------
window.seleccionarArticuloMulti = function(articuloId, event) {
    const isCtrl = event && (event.ctrlKey || event.metaKey);

    if (!Array.isArray(window.articulosSeleccionadosIds)) {
        window.articulosSeleccionadosIds = window.articuloSeleccionadoId ? [window.articuloSeleccionadoId] : [];
    }

    if (isCtrl) {
        const idx = window.articulosSeleccionadosIds.indexOf(articuloId);
        if (idx >= 0) {
            if (window.articulosSeleccionadosIds.length > 1) {
                window.articulosSeleccionadosIds.splice(idx, 1);
            }
        } else {
            window.articulosSeleccionadosIds.push(articuloId);
        }
    } else {
        window.articulosSeleccionadosIds = [articuloId];
    }

    window.articuloSeleccionadoId = window.articulosSeleccionadosIds[0];
    window.ingredienteSeleccionadoId = null;
    window.ingredienteRaizTrazadoId = null;
    window.ultimoIngredienteSeleccionadoId = null;
    window.deseleccionManual = false;

    if (window.VigíaPizarra) {
        window.VigíaPizarra.logEvent('ARTICULO', `Multiselección [CTRL+Clic]: ${window.articulosSeleccionadosIds.length} artículos seleccionados`, {
            articulos: window.articulosSeleccionadosIds
        });
    }

    if (typeof window.seleccionarArticulo === 'function') {
        window.seleccionarArticulo(window.articuloSeleccionadoId);
    }

    if (typeof window.renderizarArticulosBunkerLDN1 === 'function') {
        window.renderizarArticulosBunkerLDN1();
    }
};

// -------------------------------------------------------------------------
// SELECCIÓN DE INGREDIENTE PUNTUAL Y HUÉRFANOS DE FÁBRICA
// -------------------------------------------------------------------------
window.seleccionarIngredientePuntual = function(ingId, metaVigia = null) {
    const ingIdNum = Number(ingId);
    if (!Number.isInteger(ingIdNum) || ingIdNum <= 0) return;

    window.deseleccionManual = false;
    window._ldn4VerTodosManual = false;
    window.ingredienteSeleccionadoId = ingIdNum;
    window.articuloSeleccionadoId = null;
    window.articulosSeleccionadosIds = [];
    window.articuloRaizTrazadoId = null;
    window.ingredienteRaizTrazadoId = ingIdNum;
    window.ultimoIngredienteSeleccionadoId = ingIdNum;

    if (window.VigíaPizarra) {
        const master = window.pizarraSimulacionMaster;
        const ingObj = (master?.ingredientes || []).find(i => Number(i.id) === ingIdNum);
        const ingLabel = ingObj ? ingObj.nombre : `#${ingIdNum}`;
        window.VigíaPizarra.logEvent('ARTICULO', `Ficha de Ingrediente seleccionada: [Ingrediente #${ingIdNum}] ${ingLabel}`, {
            ingredienteId: ingIdNum,
            ...(metaVigia && typeof metaVigia === 'object' ? metaVigia : {})
        });
    }

    if (typeof window.auditarIncidenciaLineasNegocio === 'function') {
        window.auditarIncidenciaLineasNegocio(null, ingIdNum);
    }

    if (typeof window.renderizarArticulosBunkerLDN1 === 'function') {
        window.renderizarArticulosBunkerLDN1();
    }
};

window.enfocarIngredienteVinculadoEnLDN1 = function(articuloId, ingId) {
    if (articuloId && typeof window.seleccionarArticuloMulti === 'function') {
        window.seleccionarArticuloMulti(articuloId, null);
    }
    const accIng = document.getElementById('accordion-ingredientes-relacionados');
    if (accIng && !accIng.classList.contains('open')) {
        accIng.classList.add('open');
        const ic = accIng.querySelector('.accordion-icon');
        if (ic) ic.innerText = '▼';
    }
    const ingCardEl = document.getElementById(`ing-card-${Number(ingId)}`);
    if (ingCardEl && typeof ingCardEl.scrollIntoView === 'function') {
        ingCardEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
};

window.limpiarFocoArticuloLDN1EnLDN2 = function() {
    window.articuloSeleccionadoId = null;
    window.articulosSeleccionadosIds = [];
    window.articuloRaizTrazadoId = null;
    window.ingredienteSeleccionadoId = null;
    window.ingredienteRaizTrazadoId = null;
    window.ultimoIngredienteSeleccionadoId = null;
    window.deseleccionManual = false;
    if (typeof window.auditarIncidenciaLineasNegocio === 'function') {
        window.auditarIncidenciaLineasNegocio(null, null);
    }
    if (typeof window.renderizarArticulosBunkerLDN1 === 'function') {
        window.renderizarArticulosBunkerLDN1();
    }
};

window.seleccionarIngredienteHuerfano = function(ingId) {
    return window.seleccionarIngredientePuntual(ingId);
};

window.abrirEdicionManualCostoIngrediente = async function(ingId) {
    const master = window.pizarraSimulacionMaster;
    const ing = (master?.ingredientes || []).find(i => i.id === Number(ingId));
    if (!ing) return;

    const { value: nuevoCosto } = await Swal.fire({
        title: `Editar Costo Patrón`,
        text: `Insumo #${ing.id}: ${ing.nombre}`,
        input: 'number',
        inputValue: ing.costo_patron || 0,
        inputAttributes: {
            step: '0.01',
            min: '0'
        },
        showCancelButton: true,
        confirmButtonText: 'Guardar Costo',
        cancelButtonText: 'Cancelar',
        confirmButtonColor: '#0284c7'
    });

    if (nuevoCosto !== undefined && nuevoCosto !== null && !isNaN(parseFloat(nuevoCosto))) {
        const costoVal = parseFloat(nuevoCosto);
        try {
            Swal.fire({
                title: 'Guardando...',
                allowOutsideClick: false,
                didOpen: () => Swal.showLoading()
            });

            const res = await fetch('/api/produccion/conciliacion/articulos/confirmar', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    articulo_id: `ING-${ing.id}`,
                    es_ingrediente: true,
                    ingrediente_id: ing.id,
                    nuevo_costo_base: costoVal,
                    costo_kilo_calculado: costoVal,
                    proveedor_nombre: 'Ajuste Manual Operador',
                    descripcion_proveedor: `${ing.nombre} (Edición Manual Taller)`,
                    justificacion_determinista: 'Actualización manual de costo patrón desde Pizarra'
                })
            });
            const data = await res.json();
            if (!data.success) throw new Error(data.message);

            ing.costo_patron = costoVal;
            Swal.fire('¡Actualizado!', `Costo de ${ing.nombre} actualizado a $${costoVal.toFixed(2)}/kg`, 'success');
            
            if (typeof window.inicializarPizarra === 'function') {
                await window.inicializarPizarra(true);
            }
            if (typeof window.renderizarArticulosBunkerLDN1 === 'function') {
                window.renderizarArticulosBunkerLDN1();
            }
            if (typeof window.auditarIncidenciaLineasNegocio === 'function') {
                window.auditarIncidenciaLineasNegocio(null, ing.id);
            }
        } catch (e) {
            Swal.fire('Error', e.message, 'error');
        }
    }
};

async function sincronizarIngredienteDesdeArticulo(articuloId, ingredienteId) {
    const result = await Swal.fire({
        title: '¿Actualizar Insumo de Fábrica?',
        html: `
            <div style="text-align: left; font-size: 0.9rem; color: #334155;">
                <p>Se actualizará el costo del ingrediente en fábrica (catálogo oficial en <code>public.ingredientes.costo_patron</code>):</p>
                <ul>
                    <li><strong>Artículo Comercial:</strong> [${articuloId}]</li>
                    <li><strong>Ingrediente ID:</strong> #${ingredienteId}</li>
                </ul>
            </div>
        `,
        icon: 'question',
        showCancelButton: true,
        confirmButtonColor: '#ef4444',
        cancelButtonColor: '#64748b',
        confirmButtonText: 'Sí, Actualizar Insumo',
        cancelButtonText: 'Cancelar'
    });

    if (!result.isConfirmed) return;

    try {
        Swal.fire({
            title: 'Actualizando insumo en fábrica...',
            allowOutsideClick: false,
            didOpen: () => Swal.showLoading()
        });

        const response = await fetch('/api/produccion/simulacion/sincronizar-ingrediente', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ articulo_id: articuloId, ingrediente_id: ingredienteId })
        });

        const resData = await response.json();
        if (!resData.success) throw new Error(resData.message || 'Error al sincronizar');

        if (window.VigíaPizarra) {
            window.VigíaPizarra.logEvent('INSUMO_FABRICA', `⚡ Costo Patrón Transferido al Insumo de Fábrica: [Ingrediente #${ingredienteId}] <- SKU [${articuloId}]`, {
                articuloId: articuloId,
                ingredienteId: ingredienteId,
                respuesta: resData.message
            });
        }

        Swal.fire('¡Insumo Actualizado!', resData.message, 'success');

        window.articuloSeleccionadoId = articuloId;
        window.articulosSeleccionadosIds = [articuloId];

        if (typeof window.inicializarPizarra === 'function') {
            await window.inicializarPizarra(true);
        } else if (typeof window.renderizarArticulosBunkerLDN1 === 'function') {
            window.renderizarArticulosBunkerLDN1();
        }
        if (typeof window.refrescarRadarCostos === 'function') {
            window.refrescarRadarCostos();
        }
    } catch (err) {
        console.error('❌ Error al sincronizar ingrediente:', err);
        Swal.fire('Error', err.message || 'No se pudo actualizar el ingrediente.', 'error');
    }
}

// Módulo de Edición Manual de Costo por Kilo e IVA con Réplica al Ingrediente de Fábrica
window.abrirEdicionManualCostoIva = async function(articuloId) {
    const master = window.pizarraSimulacionMaster;
    if (!master || !master.articulosBunker) return;

    const art = master.articulosBunker.find(a => a.articulo_id === articuloId);
    if (!art) return;

    const kilosUnidad = parseFloat(art.kilos_unidad) || 1;
    const origenDesarmePack = String(art.origen_desarme_pack_codigo || '').trim();
    const origenDesarmeUnid = parseInt(art.origen_desarme_unidades, 10) || 0;

    // Caso 1: Unidad derivada por desarme Top-Down -> bloquear edición directa ciega y redirigir al Pack Origen
    if (origenDesarmePack && origenDesarmeUnid >= 2) {
        const resDeriv = await Swal.fire({
            icon: 'info',
            title: '🔓 Artículo derivado de un Pack cerrado',
            html: `
                <div style="text-align: left; font-size: 0.86rem; color: #e2e8f0; line-height: 1.55;">
                    <p style="margin-bottom: 8px;">El costo de compra de <strong>[${art.articulo_id}] ${art.descripcion_generada || art.descripcion}</strong> se calcula automáticamente desarmando el pack origen:</p>
                    <div style="padding: 8px 10px; border-radius: 6px; background: rgba(6,182,212,0.14); border: 1px solid rgba(6,182,212,0.4); color: #67e8f9; font-weight: 700; margin-bottom: 10px;">
                        📦 [${origenDesarmePack}] ÷ ${origenDesarmeUnid} u. = costo unitario de [${art.articulo_id}]
                    </div>
                    <p style="font-size: 0.80rem; color: #cbd5e1; margin-bottom: 6px;">• Para actualizar el <strong>costo de compra</strong> (porque aumentó el proveedor), editalo siempre en <strong>${origenDesarmePack}</strong>.</p>
                    <p style="font-size: 0.80rem; color: #cbd5e1;">• Para ajustar solo el <strong>precio de venta en tiendas</strong> (sin cambiar el costo), hacelo en <strong>Centro de Nodos → 💰 Márgenes LAMDA</strong>.</p>
                </div>
            `,
            background: '#151e2e',
            color: '#f3f4f6',
            showCancelButton: true,
            showDenyButton: true,
            confirmButtonColor: '#0284c7',
            denyButtonColor: '#10b981',
            cancelButtonColor: '#64748b',
            confirmButtonText: `📡 Editar Pack ${origenDesarmePack} en Radar`,
            denyButtonText: `✏️ Edición rápida de ${origenDesarmePack}`,
            cancelButtonText: 'Cerrar'
        });
        if (resDeriv.isConfirmed && typeof window.abrirConsolaImpactoCascada === 'function') {
            await window.abrirConsolaImpactoCascada({
                modo: 'DISPARADOR',
                tipoDisparador: 'ARTICULO_BUNKER',
                articuloId: origenDesarmePack
            });
        } else if (resDeriv.isDenied) {
            await window.abrirEdicionManualCostoIva(origenDesarmePack);
        }
        return;
    }

    const hijosDesarmeEd = (master.articulosBunker || []).filter(h =>
        String(h?.origen_desarme_pack_codigo || '').trim().toUpperCase() === String(art.articulo_id || '').trim().toUpperCase()
        && (parseInt(h?.origen_desarme_unidades, 10) || 0) >= 2
    );
    const finanzasActuales = (typeof window.obtenerFinanzasBunkerArticulo === 'function')
        ? window.obtenerFinanzasBunkerArticulo(art)
        : { costoBulto: parseFloat(art.costo_base) || 0, costoKilo: (parseFloat(art.costo_base) || 0) / kilosUnidad, porcentajeIva: parseFloat(art.porcentaje_iva || art.iva || 21) };
    let costoBaseBulto = finanzasActuales.costoBulto;
    const ivaActual = finanzasActuales.porcentajeIva;

    // Buscar si hay ingrediente vinculado
    const ingredientesList = master.ingredientes || [];
    const ingVinculado = ingredientesList.find(ing => {
        const vinculacionesDirectas = ing.bunker_articulos || [];
        const esDirecto = ing.articulo_vinculado_numero === art.articulo_id;
        const esJunction = vinculacionesDirectas.some(b => (b.codigo || b.articulo_id) === art.articulo_id);
        return esDirecto || esJunction;
    });

    let costoKiloActual = kilosUnidad > 0 ? (costoBaseBulto / kilosUnidad) : costoBaseBulto;
    if (costoKiloActual <= 0 && ingVinculado && parseFloat(ingVinculado.costo_patron) > 0) {
        costoKiloActual = parseFloat(ingVinculado.costo_patron);
        costoBaseBulto = costoKiloActual * kilosUnidad;
    }

    const artSkuUpperEd = String(art.articulo_id || '').trim().toUpperCase();
    const otroPrimarioEd = ingVinculado
        ? ((master.ingredienteBunkerLinks || []).find(
            lk => Number(lk.ingrediente_id) === Number(ingVinculado.id)
               && Boolean(lk.es_vinculo_costo_primario)
               && String(lk.bunker_articulo_id || '').trim().toUpperCase() !== artSkuUpperEd
        ) || (Array.isArray(ingVinculado.bunker_articulos)
            ? ingVinculado.bunker_articulos.find(b => Boolean(b.es_vinculo_costo_primario) && String(b.codigo || b.articulo_id || '').trim().toUpperCase() !== artSkuUpperEd)
            : null))
        : null;
    const esCalibreSecundarioEd = Boolean(otroPrimarioEd);
    const skuPrimarioRefEd = otroPrimarioEd ? (otroPrimarioEd.bunker_articulo_id || otroPrimarioEd.codigo || otroPrimarioEd.articulo_id) : null;

    const ingInfoHTML = ingVinculado 
        ? `<div style="margin-top: 10px; padding: 8px; background: rgba(59, 130, 246, 0.1); border: 1px solid rgba(59, 130, 246, 0.2); border-radius: 6px; font-size: 0.78rem; color: #93c5fd;">
             🔗 <strong>Ingrediente Vinculado en Fábrica:</strong> #${ingVinculado.id} ${ingVinculado.nombre} (Costo Patrón actual: $${parseFloat(ingVinculado.costo_patron || 0).toFixed(2)}/kg)
             ${esCalibreSecundarioEd ? `<div style="margin-top:4px; color:#cbd5e1;">ℹ️ <em>Calibre alternativo: la referencia actual es <code>${skuPrimarioRefEd}</code>. Por defecto no modifica recetas.</em></div>` : ''}
           </div>`
        : `<div style="margin-top: 10px; padding: 8px; background: rgba(148, 163, 184, 0.1); border: 1px solid rgba(148, 163, 184, 0.2); border-radius: 6px; font-size: 0.78rem; color: #94a3b8;">
             ⚪ <em>No se detectó ingrediente en fábrica directamente vinculado a este artículo.</em>
           </div>`;

    const coberturaChipHTML = (art.compra_tiene_credito_fiscal === false && art.cobertura_fiscal_informal_activa === true)
        ? `<div style="margin-top: 10px; padding: 7px 9px; background: rgba(16, 185, 129, 0.12); border: 1px solid rgba(16, 185, 129, 0.35); border-radius: 6px; font-size: 0.76rem; color: #6ee7b7;">
             🛡️ <strong>Cobertura fiscal activa:</strong> ${String(art.cobertura_fiscal_informal_modo || 'PARIDAD_GANANCIA') === 'TASA_FIJA' ? `TASA_FIJA (${Number(art.cobertura_fiscal_informal_pct || 0)}%)` : 'PARIDAD_GANANCIA'} — se preservará automáticamente al recalcular listas.
           </div>`
        : '';

    const hijosDesarmePreviewHTML = hijosDesarmeEd.length > 0
        ? `<div style="margin-top: 10px; padding: 8px 10px; background: rgba(99, 102, 241, 0.12); border: 1px solid rgba(99, 102, 241, 0.38); border-radius: 6px; font-size: 0.76rem; color: #c7d2fe;">
             📦 <strong>Pack Origen de Desarme:</strong> al guardar se actualizará automáticamente el costo base de:<br/>
             ${hijosDesarmeEd.map(h => {
                 const un = parseInt(h.origen_desarme_unidades, 10) || 1;
                 const cPrev = (costoBaseBulto / un).toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
                 return `· <strong>[${h.articulo_id}]</strong> (${un} u./pack) ➜ <strong id="swal-desarme-hijo-${h.articulo_id}">$${cPrev}</strong>/u.`;
             }).join('<br/>')}
             <div style="margin-top: 8px; display: flex; align-items: center; gap: 8px;">
               <input type="checkbox" id="swal-sync-nodos-desarme" style="width: 15px; height: 15px; cursor: pointer;">
               <label for="swal-sync-nodos-desarme" style="font-size: 0.76rem; font-weight: 700; color: #7dd3fc; cursor: pointer;">
                 🏘️ Propagar también a Lista Base Nodos (L8) y Tiendas Nodos
               </label>
             </div>
           </div>`
        : '';

    const hijosPreviewJs = hijosDesarmeEd.map(h => ({ id: h.articulo_id, un: parseInt(h.origen_desarme_unidades, 10) || 1 }));

    const swalResult = await Swal.fire({
        title: `✏️ Edición Manual de Costo e IVA`,
        html: `
            <div style="text-align: left; font-size: 0.85rem; color: #e2e8f0;">
                <p style="margin-bottom: 8px;">Artículo: <strong>[${art.articulo_id}] ${art.descripcion_generada || art.descripcion}</strong> (${kilosUnidad} kg/bulto)</p>
                
                <div style="margin-bottom: 12px;">
                    <label style="display: block; font-weight: 600; margin-bottom: 4px; color: #38bdf8;">💰 Nuevo Costo por Kilo ($/kg):</label>
                    <input id="swal-costo-kilo" type="number" step="0.01" class="swal2-input" style="width: 100%; margin: 0; background: #0f172a; color: #fff; border: 1px solid #334155;" value="${costoKiloActual.toFixed(2)}">
                    <span style="font-size: 0.75rem; color: #f59e0b; display: block; margin-top: 4px;">
                        ➡️ Costo Bulto resultante: <strong id="swal-preview-bulto">$${costoBaseBulto.toLocaleString('es-AR', {minimumFractionDigits: 2})}</strong>
                    </span>
                </div>

                <div style="margin-bottom: 12px;">
                    <label style="display: block; font-weight: 600; margin-bottom: 4px; color: #a855f7;">📊 Tasa de IVA (%):</label>
                    <select id="swal-iva" class="swal2-input" style="width: 100%; margin: 0; background: #0f172a; color: #fff; border: 1px solid #334155;">
                        <option value="21" ${ivaActual === 21 ? 'selected' : ''}>21.0% (Tasa General)</option>
                        <option value="10.5" ${ivaActual === 10.5 ? 'selected' : ''}>10.5% (Tasa Reducida)</option>
                        <option value="0" ${ivaActual === 0 ? 'selected' : ''}>0.0% (Exento)</option>
                    </select>
                </div>

                ${coberturaChipHTML}
                ${hijosDesarmePreviewHTML}
                ${ingInfoHTML}

                ${ingVinculado ? `
                <div style="margin-top: 12px; display: flex; align-items: center; gap: 8px;">
                    <input type="checkbox" id="swal-sync-ingrediente" style="width: 16px; height: 16px; cursor: pointer;">
                    <label for="swal-sync-ingrediente" style="font-size: 0.8rem; font-weight: 600; color: #34d399; cursor: pointer;">
                        ⚡ Replicar $/kg e IVA al Ingrediente de Fábrica (#${ingVinculado.id})
                    </label>
                </div>
                ` : ''}
            </div>
        `,
        background: '#151e2e',
        color: '#f3f4f6',
        showCancelButton: true,
        showDenyButton: hijosDesarmeEd.length > 0,
        confirmButtonColor: '#10b981',
        denyButtonColor: '#0284c7',
        cancelButtonColor: '#64748b',
        confirmButtonText: '⚡ Guardar e Impactar en BD',
        denyButtonText: '📡 Previsualizar en Radar',
        cancelButtonText: 'Cancelar',
        focusConfirm: false,
        didOpen: () => {
            const inpCk = document.getElementById('swal-costo-kilo');
            if (inpCk) {
                inpCk.addEventListener('input', () => {
                    const v = parseFloat(inpCk.value) || 0;
                    const bulto = v * kilosUnidad;
                    const prevB = document.getElementById('swal-preview-bulto');
                    if (prevB) prevB.innerText = '$' + bulto.toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
                    hijosPreviewJs.forEach(hp => {
                        const elH = document.getElementById(`swal-desarme-hijo-${hp.id}`);
                        if (elH) elH.innerText = '$' + (bulto / hp.un).toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
                    });
                });
            }
        },
        preDeny: () => {
            const costoKilo = parseFloat(document.getElementById('swal-costo-kilo')?.value);
            return { costoBulto: Number.isFinite(costoKilo) && costoKilo > 0 ? Number((costoKilo * kilosUnidad).toFixed(2)) : null };
        },
        preConfirm: () => {
            const costoKilo = parseFloat(document.getElementById('swal-costo-kilo').value);
            const iva = parseFloat(document.getElementById('swal-iva').value);
            const syncIng = document.getElementById('swal-sync-ingrediente')?.checked || false;
            const syncNodos = document.getElementById('swal-sync-nodos-desarme')?.checked || false;

            if (isNaN(costoKilo) || costoKilo <= 0) {
                Swal.showValidationMessage('Por favor ingrese un costo por kilo válido mayor a 0');
                return false;
            }
            return { costoKilo, iva, syncIng, syncNodos };
        }
    });

    if (swalResult.isDenied) {
        const denyCostoBulto = swalResult.value?.costoBulto;
        if (typeof window.abrirConsolaImpactoCascada === 'function') {
            await window.abrirConsolaImpactoCascada({
                modo: 'DISPARADOR',
                tipoDisparador: 'ARTICULO_BUNKER',
                articuloId: art.articulo_id,
                nuevoCostoBase: denyCostoBulto,
                autoSimular: denyCostoBulto !== null
            });
        }
        return;
    }

    const formValues = swalResult.value;
    if (!swalResult.isConfirmed || !formValues) return;

    try {
        Swal.fire({
            title: 'Actualizando parámetros...',
            allowOutsideClick: false,
            didOpen: () => Swal.showLoading()
        });

        const response = await fetch('/api/produccion/simulacion/sincronizar-ingrediente', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                articulo_id: articuloId,
                ingrediente_id: formValues.syncIng && ingVinculado ? ingVinculado.id : null,
                costo_kilo_manual: formValues.costoKilo,
                iva_manual: formValues.iva,
                sincronizar_nodos: Boolean(formValues.syncNodos)
            })
        });

        const resData = await response.json();
        if (!resData.success) throw new Error(resData.message || 'Error al actualizar');

        window.articuloSeleccionadoId = articuloId;
        window.articulosSeleccionadosIds = [articuloId];

        if (typeof window.inicializarPizarra === 'function') {
            await window.inicializarPizarra(true);
        } else if (typeof window.renderizarArticulosBunkerLDN1 === 'function') {
            window.renderizarArticulosBunkerLDN1();
        }
        if (typeof window.refrescarRadarCostos === 'function') {
            window.refrescarRadarCostos();
        }

        Swal.fire({
            icon: 'success',
            title: 'Parámetros Actualizados',
            text: resData.message,
            timer: 2200,
            showConfirmButton: false,
            background: '#151e2e',
            color: '#f3f4f6'
        });

    } catch (err) {
        Swal.fire({
            icon: 'error',
            title: 'Error de Actualización',
            text: err.message,
            background: '#151e2e',
            color: '#f3f4f6'
        });
    }
};

// Diagnóstico transparente de anomalías estructurales o fiscales en LDN 2 (no adivina, señala para corregir con dato real)
window.diagnosticarAnomaliasArticuloLDN2 = function(art, opts = {}) {
    const master = window.pizarraSimulacionMaster || {};
    const diags = [];
    if (!art) return diags;

    const skuLower = String(art.articulo_id || '').trim().toLowerCase();
    const kilos = parseFloat(art.kilos_unidad) > 0 ? parseFloat(art.kilos_unidad) : 1;
    const ingredientesList = master.ingredientes || [];
    const esPack = opts.esPack !== undefined
        ? Boolean(opts.esPack)
        : Boolean(art.es_pack === true || (art.pack_hijo_codigo && parseInt(art.pack_unidades) > 1));
    const recetasArt = (master.recetas || []).filter(r => String(r.articulo_numero || '').trim().toLowerCase() === skuLower);
    const tieneRecetaPropia = opts.tieneRecetaPropia !== undefined
        ? Boolean(opts.tieneRecetaPropia)
        : (art.tiene_receta === true || recetasArt.length > 0);
    const recetaItems = Array.isArray(opts.recetaItems)
        ? opts.recetaItems
        : (master.recetaIngredientes || []).filter(ri => recetasArt.some(r => r.id === ri.receta_id));
    const laArts = Array.isArray(opts.laArts)
        ? opts.laArts
        : (master.articulosListas || []).filter(l => String(l.articulo_numero || '').trim().toLowerCase() === skuLower);
    let costoInsumosListaPropia = opts.costoInsumosListaPropia !== undefined ? parseFloat(opts.costoInsumosListaPropia || 0) : 0;
    if (opts.costoInsumosListaPropia === undefined && laArts.length > 0) {
        const laRef = laArts.find(l => Number(l.lista_id) === 1) || laArts[0];
        const insLista = (master.insumosListas || []).filter(ins => ins.lista_articulo_id === laRef.id && ins.incluido);
        costoInsumosListaPropia = insLista.reduce((s, ins) => s + (parseFloat(ins.cantidad || 0) * parseFloat(ins.costo_unitario_capturado || 0)), 0);
    }

    // 1. Bandera contradictoria: tiene receta activa pero bunker_articulos.no_producido_por_lambda = true
    if (tieneRecetaPropia && art.no_producido_por_lambda === true) {
        diags.push({
            tipo: 'NO_PROD_CON_RECETA',
            icono: '⚠️',
            texto: 'Reventa c/Receta',
            severidad: 'warn',
            detalle: 'Marcado no_producido_por_lambda=true en Búnker pero posee receta activa (se propaga por receta; conviene desmarcar Reventa en Búnker).'
        });
    }

    // 2. IVA especial preservado (10.5% / 0%)
    const ivaArt = art.porcentaje_iva !== null && art.porcentaje_iva !== undefined ? parseFloat(art.porcentaje_iva) : 21;
    if (isFinite(ivaArt) && Math.abs(ivaArt - 21) >= 0.01) {
        diags.push({
            tipo: 'IVA_ESPECIAL',
            icono: '🏷️',
            texto: `IVA ${ivaArt.toLocaleString('es-AR')}%`,
            severidad: 'info',
            detalle: `Alícuota reducida/exenta (${ivaArt}%) protegida contra sobrescritura durante la propagación.`
        });
    }

    // 3. Receta ≠ Kilos (solo fracción directa)
    const alimItems = recetaItems.filter(ri => {
        const iObj = ingredientesList.find(i => i.id === ri.ingrediente_id);
        return iObj && !iObj.es_insumo && iObj.unidad_medida !== 'Unidades';
    });
    const insItems = recetaItems.filter(ri => {
        const iObj = ingredientesList.find(i => i.id === ri.ingrediente_id);
        return iObj && (iObj.es_insumo || iObj.unidad_medida === 'Unidades');
    });

    if (!esPack && alimItems.length > 0) {
        const sumAlimCant = alimItems.reduce((s, ri) => s + (parseFloat(ri.cantidad) || 0), 0);
        if (Math.abs(sumAlimCant - kilos) > 0.001) {
            diags.push({
                tipo: 'RECETA_DIFIERE_KILOS',
                icono: '⚠️',
                texto: `Receta ${sumAlimCant.toFixed(2)}kg ≠ Bulto ${kilos.toFixed(2)}kg`,
                severidad: 'danger',
                detalle: `La receta consume ${sumAlimCant.toFixed(2)} kg pero el artículo figura con kilos_unidad = ${kilos.toFixed(2)} kg. Revisar peso real en Búnker o Receta.`
            });
        }
    }

    // 4. Insumo / materia prima en $0 en la receta
    const itemsEnCero = recetaItems
        .map(ri => ingredientesList.find(i => i.id === ri.ingrediente_id))
        .filter(iObj => iObj && (parseFloat(iObj.costo_patron) || 0) <= 0);
    if (itemsEnCero.length > 0) {
        const nombresCero = [...new Set(itemsEnCero.map(i => i.nombre))].join(', ');
        diags.push({
            tipo: 'INSUMO_CERO',
            icono: '⚠️',
            texto: 'Insumo en $0',
            severidad: 'danger',
            detalle: `Ingrediente/empaque con costo_patron = $0 en receta: ${nombresCero}.`
        });
    }

    // 5. Doble bolsa (bolsa en receta + bunker_lista_insumos en fracción directa)
    if (!esPack && insItems.length > 0 && costoInsumosListaPropia > 0.01) {
        diags.push({
            tipo: 'DOBLE_BOLSA',
            icono: '⚠️',
            texto: 'Doble bolsa (Receta+Lista)',
            severidad: 'warn',
            detalle: `Posee empaque en receta y además $${costoInsumosListaPropia.toFixed(2)} en bunker_lista_insumos (el motor evita duplicarlo; conviene limpiar la lista).`
        });
    }

    // 6. Auditoría determinista de Mano de Obra (cruce medición carro + tarifa canónica + listas activas)
    const auditMo = (typeof window !== 'undefined' && typeof window.auditarManoObraArticuloPizarra === 'function')
        ? window.auditarManoObraArticuloPizarra(art.articulo_id)
        : null;
    if (auditMo && auditMo.alerta_tipo) {
        const esUrgenteMo = auditMo.alerta_tipo === 'MO_APAGADA_CON_MEDICION';
        const esDesfaseMo = auditMo.alerta_tipo === 'MO_DESFASADA';
        diags.push({
            tipo: auditMo.alerta_tipo,
            icono: '⏱️',
            texto: auditMo.alerta_texto,
            severidad: esUrgenteMo ? 'danger' : (esDesfaseMo ? 'warn' : 'muted'),
            detalle: `Medición real: ${auditMo.minutos_medidos ? `${auditMo.minutos_medidos} min (${auditMo.mediciones_count} carro/s)` : 'sin mediciones'} · Tarifa canónica: $${(auditMo.tarifa_hora_canonica || 0).toLocaleString('es-AR')}/h · MO actual prom.: $${(auditMo.mo_actual_promedio || 0).toFixed(2)} vs sugerida $${(auditMo.mo_sugerida || 0).toFixed(2)}.`
        });
    } else {
        const listasMoOff = laArts.filter(l => l.disponible !== false && l.mano_obra_activa === false && (parseFloat(l.costo_tiempo) || 0) > 0);
        if (listasMoOff.length > 0) {
            diags.push({
                tipo: 'MO_INACTIVA',
                icono: 'ℹ️',
                texto: 'M.O. desactivada',
                severidad: 'muted',
                detalle: `${listasMoOff.length} lista(s) activa(s) tienen mano_obra_activa=false pese a tener costo_tiempo cargado.`
            });
        }
    }

    return diags;
};

window.renderBadgesDiagnosticoLDN2 = function(diags, compacto = false) {
    if (!Array.isArray(diags) || diags.length === 0) return '';
    const palette = {
        danger: 'background: rgba(239, 68, 68, 0.16); color: #fca5a5; border: 1px solid rgba(239, 68, 68, 0.42);',
        warn: 'background: rgba(245, 158, 11, 0.16); color: #fcd34d; border: 1px solid rgba(245, 158, 11, 0.42);',
        info: 'background: rgba(14, 165, 233, 0.16); color: #7dd3fc; border: 1px solid rgba(14, 165, 233, 0.42);',
        muted: 'background: rgba(148, 163, 184, 0.14); color: #cbd5e1; border: 1px solid rgba(148, 163, 184, 0.32);'
    };
    const pills = diags.map(d => `
        <span style="${palette[d.severidad] || palette.muted} padding: ${compacto ? '1px 4px' : '1px 6px'}; border-radius: 3px; font-size: ${compacto ? '0.60rem' : '0.63rem'}; font-weight: 700; display: inline-flex; align-items: center; gap: 2px; line-height: 1.25;" title="${String(d.detalle || '').replace(/"/g, '&quot;')}">
            ${d.icono} ${d.texto}
        </span>
    `).join('');
    return `<div style="display: flex; flex-wrap: wrap; gap: 3px; margin-top: ${compacto ? '3px' : '4px'};">${pills}</div>`;
};

function resolverEstiloSemaforoLDN2({ estaAlDia = false, soloNodosPendiente = false, diffRef = 0, direccion = null } = {}) {
    if (typeof window !== 'undefined' && typeof window.obtenerEstiloSemaforoPizarra === 'function') {
        return window.obtenerEstiloSemaforoPizarra({ estaAlDia, soloNodosPendiente, diffRef, direccion });
    }
    if (estaAlDia) {
        return { estado: 'AL_DIA', icono: '🟢', flecha: '', etiqueta: 'Al día', color: '#34d399', bg: 'rgba(16, 185, 129, 0.16)', border: 'rgba(16, 185, 129, 0.38)', btnBg: 'rgba(16, 185, 129, 0.14)', btnColor: '#34d399', btnBorder: 'rgba(16, 185, 129, 0.38)' };
    }
    const esBaja = direccion ? direccion === 'BAJA' : (Number(diffRef) < -0.02);
    if (soloNodosPendiente) {
        return { estado: 'SOLO_NODOS', icono: '🏠', flecha: esBaja ? '▼' : (Number(diffRef) > 0.02 ? '▲' : ''), etiqueta: 'Solo Nodos', color: '#a78bfa', bg: 'rgba(167, 139, 250, 0.16)', border: 'rgba(167, 139, 250, 0.45)', btnBg: 'linear-gradient(135deg, #7c3aed 0%, #6d28d9 100%)', btnColor: '#ffffff', btnBorder: '#8b5cf6' };
    }
    if (esBaja) {
        return { estado: 'BAJA', icono: '🔵', flecha: '▼', etiqueta: 'Bajó costo', color: '#38bdf8', bg: 'rgba(56, 189, 248, 0.16)', border: 'rgba(56, 189, 248, 0.42)', btnBg: 'linear-gradient(135deg, #0284c7 0%, #0369a1 100%)', btnColor: '#ffffff', btnBorder: '#0284c7' };
    }
    return { estado: 'SUBA', icono: '🟠', flecha: '▲', etiqueta: 'Subió costo', color: '#fb923c', bg: 'rgba(245, 158, 11, 0.20)', border: 'rgba(245, 158, 11, 0.48)', btnBg: 'linear-gradient(135deg, #f59e0b 0%, #ea580c 100%)', btnColor: '#ffffff', btnBorder: '#f59e0b' };
}

// Auditoría Unificada de Costo + Listas Activas (Evita contradicción entre tarjetas LDN 2 y botón Propagar)
window.auditarEstadoListasArticuloPizarra = function(art, costoBaseTotalSim, insListaAplicado, costoOficialBD, ingContexto = null) {
    const master = window.pizarraSimulacionMaster || {};
    const listas = (master.listasPrecios || []).filter(l => l.activa !== false);
    const kilos = parseFloat(art.kilos_unidad) > 0 ? parseFloat(art.kilos_unidad) : 1;
    const skuLower = String(art.articulo_id || '').trim().toLowerCase();
    const costoSinInsSim = Number((costoBaseTotalSim - (insListaAplicado || 0)).toFixed(2));
    const diffCosto = Number((costoBaseTotalSim - costoOficialBD).toFixed(2));
    const costoDesactualizado = Math.abs(diffCosto) >= 0.05 || costoOficialBD <= 0;
    const hayDesfaseIng = Boolean(ingContexto && ingContexto.hayDesfaseIngrediente);
    const diffIng = ingContexto ? Number(((parseFloat(ingContexto.costoVivoSim) || 0) - (parseFloat(ingContexto.costoPatronBD) || 0)).toFixed(2)) : 0;

    let listasMayoristasPendientesCount = 0;
    let listasNodosPendientesCount = 0;
    let maxDiffMayorista = 0;
    let maxDiffNodos = 0;
    let precioLista1BD = 0;
    let precioLista1Nuevo = 0;
    let dispLista1 = false;
    let precioLista6BD = 0;
    let precioLista6Nuevo = 0;
    let dispLista6 = false;
    let precioLista8BD = 0;
    let precioLista8Nuevo = 0;
    let dispLista8 = false;
    const listasOfrecidas = [];

    listas.forEach((l, idx) => {
        const laActual = (master.articulosListas || []).find(c =>
            c.lista_id === l.id && String(c.articulo_numero || '').trim().toLowerCase() === skuLower
        );
        const esNodos = String(l?.canal_comercial || '').toUpperCase() === 'NODOS' || Number(l?.id) === 8;
        const keySim = `${l.id}_${art.articulo_id}`;
        const listasSimMap = (typeof window !== 'undefined' && window.listasArticulosSim) ? window.listasArticulosSim : null;
        const laSim = listasSimMap ? listasSimMap[keySim] : null;
        const dispCambio = Boolean(laSim && laSim.disponible !== undefined && laActual && Boolean(laSim.disponible) !== Boolean(laActual.disponible !== false));
        const editManualSesion = Boolean(
            dispCambio ||
            (laSim && (
                Math.abs((parseFloat(laSim.margen_simulado) || 0) - (parseFloat(laSim.margen_inicial_simulado) || 0)) > 0.01 ||
                Math.abs((parseFloat(laSim.precio_simulado) || 0) - (parseFloat(laSim.precio_inicial_simulado) || 0)) > 0.5
            ))
        );
        if (!laActual && !(laSim && laSim.disponible === true)) return;
        if (esNodos && laActual && laActual.disponible === false && !dispCambio) return;
        if (!esNodos && laActual && laActual.disponible === false && !editManualSesion) return;

        if (laActual && laActual.disponible !== false) {
            const nombreLower = String(l.nombre || '').toLowerCase();
            listasOfrecidas.push({
                id: l.id,
                nombre: l.nombre || `Lista #${l.id}`,
                esPublico: l.id === 6 || nombreLower.includes('consumidor') || esNodos
            });
        }

        const margenLista = parseFloat(laActual?.margen_ganancia || 0);
        const moLista = (laActual && laActual.mano_obra_activa !== false) ? parseFloat(laActual?.costo_tiempo || 0) : 0;
        const ivaLista = parseFloat(laActual?.iva ?? art.porcentaje_iva ?? 21);
        const modoIva = String(laActual?.modo_iva || 'COMPLETO').toUpperCase();
        let ivaEf = ivaLista;
        if (modoIva === 'MEDIO') ivaEf = ivaLista / 2;
        else if (modoIva === 'SIN' || modoIva === 'EXENTO') ivaEf = 0;

        let precioObj = Number((((costoBaseTotalSim * (1 + (margenLista / 100))) + moLista) * (1 + (ivaEf / 100))).toFixed(2));
        let casc = null;
        if (typeof window.calcularCascadaArticuloLista === 'function') {
            casc = window.calcularCascadaArticuloLista(art.articulo_id, l.id);
            if (casc && isFinite(casc.precioFinalCalculado)) {
                precioObj = Number(casc.precioFinalCalculado.toFixed(2));
            }
        }
        const precioObjEff = esNodos ? Math.round(precioObj) : precioObj;

        const precioBD = parseFloat(laActual?.precio_final || 0);
        if (Number(l.id) === 1 || (idx === 0 && !dispLista1 && precioLista1BD === 0)) {
            precioLista1BD = precioBD;
            precioLista1Nuevo = precioObjEff;
            if (Number(l.id) === 1) dispLista1 = Boolean(laActual && laActual.disponible !== false);
        }
        if (Number(l.id) === 6 || String(l.nombre || '').toLowerCase().includes('consumidor')) {
            precioLista6BD = precioBD;
            precioLista6Nuevo = precioObjEff;
            dispLista6 = Boolean(laActual && laActual.disponible !== false);
        }
        if (esNodos || Number(l.id) === 8) {
            precioLista8BD = precioBD;
            precioLista8Nuevo = precioObjEff;
            dispLista8 = Boolean(laActual && laActual.disponible !== false);
        }

        if (!laActual) return;
        const esModoManualLista = String(laActual.modo_calculo || 'AUTOMATIC').trim().toUpperCase() === 'MANUAL';
        if (esModoManualLista && !editManualSesion) return;
        const costoSinInsSimLista = (casc && isFinite(casc.costoBaseSinInsumosLista))
            ? Number(casc.costoBaseSinInsumosLista.toFixed(2))
            : costoSinInsSim;
        const costoSobrescritoBultoBD = (laActual.costo_base_sobrescrito !== null && parseFloat(laActual.costo_base_sobrescrito) > 0)
            ? Number((parseFloat(laActual.costo_base_sobrescrito) * kilos).toFixed(2))
            : costoOficialBD;
        const diffCostoListaSigned = Number((costoSinInsSimLista - costoSobrescritoBultoBD).toFixed(2));
        const diffCostoLista = Math.abs(diffCostoListaSigned);
        const diffPrecioSigned = Number((precioObjEff - precioBD).toFixed(2));
        const diffPrecio = Math.abs(diffPrecioSigned);
        const tolPrecio = 1.00;
        if ((precioBD > 0 && diffPrecio >= tolPrecio) || diffCostoLista >= 0.05) {
            if (esNodos) {
                listasNodosPendientesCount++;
                const candNodos = (precioBD > 0 && diffPrecio >= tolPrecio) ? diffPrecioSigned : diffCostoListaSigned;
                if (Math.abs(candNodos) > Math.abs(maxDiffNodos)) maxDiffNodos = candNodos;
            } else {
                listasMayoristasPendientesCount++;
                const candMay = (precioBD > 0 && diffPrecio >= tolPrecio) ? diffPrecioSigned : diffCostoListaSigned;
                if (Math.abs(candMay) > Math.abs(maxDiffMayorista)) maxDiffMayorista = candMay;
            }
        }
    });

    let listasPendientesCount = listasMayoristasPendientesCount + listasNodosPendientesCount;
    let alDiaMayorista = !costoDesactualizado && !hayDesfaseIng && listasMayoristasPendientesCount === 0;
    let soloNodosPendiente = alDiaMayorista && listasNodosPendientesCount > 0;
    let alDiaEnTodasListas = alDiaMayorista && listasNodosPendientesCount === 0;
    let costoDesactualizadoOut = costoDesactualizado;
    let maxDiffMayOut = maxDiffMayorista;
    let maxDiffNodosOut = maxDiffNodos;

    const vOf = (!hayDesfaseIng && typeof window.consultarVeredictoOficialRadarSku === 'function')
        ? window.consultarVeredictoOficialRadarSku(art.articulo_id)
        : null;
    if (vOf && vOf.vigente) {
        listasMayoristasPendientesCount = Number(vOf.mayoristasCount || 0);
        listasNodosPendientesCount = Number(vOf.nodosCount || 0);
        listasPendientesCount = listasMayoristasPendientesCount + listasNodosPendientesCount;
        alDiaMayorista = listasMayoristasPendientesCount === 0;
        soloNodosPendiente = alDiaMayorista && listasNodosPendientesCount > 0;
        alDiaEnTodasListas = alDiaMayorista && listasNodosPendientesCount === 0;
        costoDesactualizadoOut = Boolean(vOf.costoDesactualizado);
        maxDiffMayOut = Number(vOf.maxDiffMayorista || 0);
        maxDiffNodosOut = Number(vOf.maxDiffNodos || 0);
    }

    const diffRef = Math.abs(diffCosto) >= 0.05
        ? diffCosto
        : (Math.abs(diffIng) >= 0.02 ? diffIng : (alDiaMayorista ? maxDiffNodosOut : maxDiffMayOut));
    const estadoSemaforo = alDiaEnTodasListas ? 'AL_DIA' : (soloNodosPendiente ? 'SOLO_NODOS' : (diffRef < -0.02 ? 'BAJA' : 'SUBA'));

    return {
        alDiaEnTodasListas,
        alDiaMayorista,
        soloNodosPendiente,
        costoDesactualizado: costoDesactualizadoOut,
        listasPendientesCount,
        listasMayoristasPendientesCount,
        listasNodosPendientesCount,
        maxDiffMayorista: maxDiffMayOut,
        maxDiffNodos: maxDiffNodosOut,
        diffCosto,
        diffRef,
        estadoSemaforo,
        listasOfrecidas,
        precioLista1BD,
        precioLista1Nuevo,
        dispLista1,
        precioLista6BD,
        precioLista6Nuevo,
        dispLista6,
        precioLista8BD,
        precioLista8Nuevo,
        dispLista8
    };
};

// Función Helper Determinista: Obtiene las fracciones directas Y sus Packs Padres derivados (Línea 2)
// Alineada 100% con el backend: excluye Familia 42, obsoletos y solo_produccion_externa; permite fracciones con receta activa aunque arrastren no_producido_por_lambda=true.
window.obtenerArticulosMonoIngredientesDeIngrediente = function(ingredienteId) {
    const master = window.pizarraSimulacionMaster;
    if (!master || !master.articulosBunker) return [];

    const todos = master.articulosBunker || [];
    const recetasList = master.recetas || [];
    const recetaIngredientesList = master.recetaIngredientes || [];
    const ingredientesList = master.ingredientes || [];

    const composicionMixList = master.composicionMix || [];
    const relsUpAll = Array.isArray(master.articulosProduccionExternaRelacion)
        ? master.articulosProduccionExternaRelacion
        : [];
    const skusWipUpRelSet = new Set();
    relsUpAll.forEach(r => {
        if (r.articulo_produccion_codigo) skusWipUpRelSet.add(String(r.articulo_produccion_codigo).trim().toUpperCase());
        if (r.articulo_kilo_codigo) skusWipUpRelSet.add(String(r.articulo_kilo_codigo).trim().toUpperCase());
        if (r.articulo_premezcla_codigo) skusWipUpRelSet.add(String(r.articulo_premezcla_codigo).trim().toUpperCase());
    });

    // 1. Fracciones comerciales con receta directa activa (100% relacional: cero heurísticas léxicas)
    const fraccionesDirectas = todos.filter(art => {
        if (art.tiene_receta !== true || art.receta_dormida === true) return false;
        if (Number(art.familia_id) === 42) return false;
        if (art.solo_produccion_externa === true || art.propiedades_dinamicas?.obsoleto === true) return false;

        const tipoEstLdn = art.ldn_canonica?.tipoEstructura || '';
        if (tipoEstLdn === 'WIP_UP' || tipoEstLdn === 'WIP_AP' || tipoEstLdn === 'WIP_PREMEZCLA') return false;

        const codeUpper = String(art.articulo_id || '').trim().toUpperCase();
        if (skusWipUpRelSet.has(codeUpper)) return false;

        const codeStr = codeUpper.toLowerCase();
        const recetasDelArt = recetasList.filter(r => (r.articulo_numero || '').trim().toLowerCase() === codeStr);
        const recetaIds = recetasDelArt.map(r => r.id);
        const ingredientesDeReceta = recetaIngredientesList.filter(ri => recetaIds.includes(ri.receta_id));

        const consumeIngrediente = ingredientesDeReceta.some(ri => ri.ingrediente_id === ingredienteId);
        if (!consumeIngrediente) return false;

        const rIngsAlimentos = ingredientesDeReceta.filter(ri => {
            const ingItem = ingredientesList.find(i => i.id === ri.ingrediente_id);
            return ingItem && !ingItem.es_insumo && ingItem.unidad_medida !== 'Unidades';
        });
        const tieneIngredienteMix = rIngsAlimentos.some(ri => {
            const ingItem = ingredientesList.find(i => i.id === ri.ingrediente_id);
            return ingItem && (ingItem.es_mix || composicionMixList.some(cm => cm.mix_id === ingItem.id));
        });

        // Excluir fórmulas multi-ingrediente no simples o APs consumidores directos de Mix
        return rIngsAlimentos.length === 1 && !tieneIngredienteMix;
    });

    const skusHijosSet = new Set(fraccionesDirectas.map(f => (f.articulo_id || '').trim().toLowerCase()));

    // 2. Packs Padres derivados de estas fracciones mono
    const packsPadres = todos.filter(art => {
        if (!art.es_pack && (!art.pack_unidades || parseInt(art.pack_unidades) <= 1)) return false;
        if (!art.pack_hijo_codigo) return false;
        if (art.tiene_receta === true) return false;
        if (Number(art.familia_id) === 42 || art.solo_produccion_externa === true || art.propiedades_dinamicas?.obsoleto === true) return false;
        const hijoSku = (art.pack_hijo_codigo || '').trim().toLowerCase();
        return hijoSku && skusHijosSet.has(hijoSku) && hijoSku !== art.articulo_id.trim().toLowerCase();
    });

    return [...fraccionesDirectas, ...packsPadres];
};

// Función Helper Determinista: Audita el estado de sincronización de las fracciones mono de un ingrediente
window.auditarEstadoFraccionesMono = function(ingredienteId) {
    const master = window.pizarraSimulacionMaster;
    if (!master || !master.ingredientes) return { total: 0, pendientes: 0, alDia: 0, todosAlDia: false, rowsData: [] };
    const ing = master.ingredientes.find(i => i.id === ingredienteId);
    if (!ing) return { total: 0, pendientes: 0, alDia: 0, todosAlDia: false, rowsData: [] };

    const articulosMono = typeof window.obtenerArticulosMonoIngredientesDeIngrediente === 'function'
        ? window.obtenerArticulosMonoIngredientesDeIngrediente(ingredienteId)
        : [];

    const ctxIng = window.obtenerContextoCostoIngrediente(ingredienteId);
    if (articulosMono.length === 0) return { total: 0, pendientes: 0, alDia: 0, todosAlDia: false, rowsData: [], ctxIng };

    const costoKiloActivo = ctxIng.costoVivoSim;
    const lista1Id = (master.listasPrecios && master.listasPrecios[0]) ? master.listasPrecios[0].id : 1;

    const rowsData = articulosMono.map(art => {
        const kilos = parseFloat(art.kilos_unidad) || 1;
        const recArt = (master.recetas || []).filter(r => (r.articulo_numero || '').trim().toLowerCase() === art.articulo_id.trim().toLowerCase());
        const tieneRecetaPropia = recArt.length > 0 || art.tiene_receta === true;
        const skuHijoClean = (art.pack_hijo_codigo || '').trim().toLowerCase();
        const bultoOrigenClean = (ing.articulo_vinculado_numero || '').trim().toLowerCase();
        const esPack = (art.es_pack === true || (art.pack_unidades && parseInt(art.pack_unidades) > 1)) &&
                       Boolean(art.pack_hijo_codigo) &&
                       !tieneRecetaPropia &&
                       skuHijoClean !== art.articulo_id.trim().toLowerCase() &&
                       skuHijoClean !== bultoOrigenClean;

        const laArts = (master.articulosListas || []).filter(l => (l.articulo_numero || '').trim().toLowerCase() === art.articulo_id.trim().toLowerCase());
        const laArt = laArts.find(l => l.lista_id === lista1Id) || laArts.find(l => l.es_patron) || laArts[0];
        const costoTiempo = (laArt && laArt.mano_obra_activa !== false) ? parseFloat(laArt?.costo_tiempo || 0) : 0;

        const insumosListaPropiaRows = (master.insumosListas || []).filter(ins => {
            return laArt && ins.lista_articulo_id === laArt.id && (ins.incluido === true || ins.incluido === 'true');
        });
        const costoInsumosListaPropia = insumosListaPropiaRows.reduce((sum, ins) => sum + (parseFloat(ins.cantidad || 0) * parseFloat(ins.costo_unitario_capturado || ins.costo_unitario_en_vivo || 0)), 0);
        const nombresInsumosListaPropia = insumosListaPropiaRows.map(i => i.descripcion || 'Bolsa Pack').join(', ');

        let costoMatPrima = 0;
        let costoEmpaque = 0;
        let moHijosTotal = 0;
        let empaqueNombres = 'Sin empaque';
        let insListaAplicado = 0;
        let recetaItemsParaDiag = [];

        if (esPack && art.pack_hijo_codigo) {
            const hijo = (master.articulosBunker || []).find(a => (a.articulo_id || '').toLowerCase() === (art.pack_hijo_codigo || '').toLowerCase());
            const kilosHijo = parseFloat(hijo?.kilos_unidad) || 1;
            const unidades = parseInt(art.pack_unidades) || 10;

            const recHijo = (master.recetas || []).filter(r => (r.articulo_numero || '').trim().toLowerCase() === (art.pack_hijo_codigo || '').trim().toLowerCase());
            const recIdsHijo = recHijo.map(r => r.id);
            const ingRecHijo = (master.recetaIngredientes || []).filter(ri => recIdsHijo.includes(ri.receta_id));
            recetaItemsParaDiag = ingRecHijo;

            const alimHijo = ingRecHijo.filter(ri => {
                const iObj = master.ingredientes.find(i => i.id === ri.ingrediente_id);
                return iObj && !iObj.es_insumo && iObj.unidad_medida !== 'Unidades';
            });
            const insHijo = ingRecHijo.filter(ri => {
                const iObj = master.ingredientes.find(i => i.id === ri.ingrediente_id);
                return iObj && (iObj.es_insumo || iObj.unidad_medida === 'Unidades');
            });
            const costoEmpaqueHijos = insHijo.reduce((s, ri) => {
                const iObj = master.ingredientes.find(i => i.id === ri.ingrediente_id);
                return s + (parseFloat(ri.cantidad || 0) * parseFloat(iObj?.costo_patron || 0));
            }, 0) * unidades;

            const costoMatPrimaHijoUnit = alimHijo.length > 0
                ? alimHijo.reduce((s, ri) => {
                    const cant = parseFloat(ri.cantidad) || 0;
                    const cKg = Number(ri.ingrediente_id) === Number(ingredienteId)
                        ? costoKiloActivo
                        : window.obtenerContextoCostoIngrediente(ri.ingrediente_id).costoVivoSim;
                    return s + (cant * cKg);
                }, 0)
                : (insHijo.length > 0 ? 0 : (costoKiloActivo * kilosHijo));

            insListaAplicado = costoInsumosListaPropia;
            const laHijos = (master.articulosListas || []).filter(l => (l.articulo_numero || '').trim().toLowerCase() === (art.pack_hijo_codigo || '').trim().toLowerCase());
            const laHijo = (laArt ? laHijos.find(l => l.lista_id === laArt.lista_id) : null) || laHijos.find(l => l.es_patron) || laHijos[0];
            const moHijo = (laHijo && laHijo.mano_obra_activa !== false) ? (parseFloat(laHijo.costo_tiempo) || 0) : 0;
            let insListaHijo = 0;
            if (insHijo.length === 0 && laHijo) {
                insListaHijo = (master.insumosListas || [])
                    .filter(ins => ins.lista_articulo_id === laHijo.id && (ins.incluido === true || ins.incluido === 'true'))
                    .reduce((s, ins) => s + (parseFloat(ins.cantidad || 0) * parseFloat(ins.costo_unitario_capturado || ins.costo_unitario_en_vivo || 0)), 0);
            }
            moHijosTotal = moHijo * unidades;

            costoEmpaque = costoEmpaqueHijos + (insListaHijo * unidades) + costoInsumosListaPropia;
            costoMatPrima = costoMatPrimaHijoUnit * unidades;
            empaqueNombres = `${unidades}x Hijos ($${(costoEmpaqueHijos + (insListaHijo * unidades)).toFixed(2)})` + (costoInsumosListaPropia > 0 ? ` + Pack ${nombresInsumosListaPropia} ($${costoInsumosListaPropia.toFixed(2)})` : '');
        } else {
            const recIds = recArt.map(r => r.id);
            const ingRec = (master.recetaIngredientes || []).filter(ri => recIds.includes(ri.receta_id));
            recetaItemsParaDiag = ingRec;

            const alimRec = ingRec.filter(ri => {
                const iObj = master.ingredientes.find(i => i.id === ri.ingrediente_id);
                return iObj && !iObj.es_insumo && iObj.unidad_medida !== 'Unidades';
            });
            const insRec = ingRec.filter(ri => {
                const iObj = master.ingredientes.find(i => i.id === ri.ingrediente_id);
                return iObj && (iObj.es_insumo || iObj.unidad_medida === 'Unidades');
            });
            const costoEmpaqueReceta = insRec.reduce((s, ri) => {
                const iObj = master.ingredientes.find(i => i.id === ri.ingrediente_id);
                return s + (parseFloat(ri.cantidad || 0) * parseFloat(iObj?.costo_patron || 0));
            }, 0);
            insListaAplicado = insRec.length === 0 ? costoInsumosListaPropia : 0;
            costoEmpaque = costoEmpaqueReceta + insListaAplicado;

            costoMatPrima = alimRec.length > 0
                ? alimRec.reduce((s, ri) => {
                    const cant = parseFloat(ri.cantidad) || 0;
                    const cKg = Number(ri.ingrediente_id) === Number(ingredienteId)
                        ? costoKiloActivo
                        : window.obtenerContextoCostoIngrediente(ri.ingrediente_id).costoVivoSim;
                    return s + (cant * cKg);
                }, 0)
                : (insRec.length > 0 ? 0 : (costoKiloActivo * kilos));

            empaqueNombres = insRec.length > 0
                ? insRec.map(ri => {
                    const iObj = master.ingredientes.find(i => i.id === ri.ingrediente_id);
                    return iObj ? iObj.nombre : 'Bolsa';
                }).join(', ')
                : (nombresInsumosListaPropia || 'Sin empaque');
        }

        // En un Pack Padre, el Costo Base Total incluye: Mat. Prima Hijos + Empaque Hijos + M.O. Hijos + Empaque Propio del Pack
        const costoBaseTotal = costoMatPrima + costoEmpaque + moHijosTotal;
        const costoKiloBase = costoBaseTotal / kilos;
        const costoSinInsSim = costoBaseTotal - insListaAplicado;

        let costoSinInsBD = parseFloat(art.costo_base) || 0;
        if (costoSinInsBD <= 0 && laArt && laArt.disponible !== false && laArt.costo_base_sobrescrito !== null && laArt.costo_base_sobrescrito !== undefined && parseFloat(laArt.costo_base_sobrescrito) > 0) {
            costoSinInsBD = parseFloat(laArt.costo_base_sobrescrito) * kilos;
        }
        const costoOficialBD = costoSinInsBD + insListaAplicado;

        const margenLista1 = parseFloat(laArt?.margen_ganancia || 0);
        const ivaLista1 = parseFloat(laArt?.iva ?? art.porcentaje_iva ?? 21);
        const modoIva1 = String(laArt?.modo_iva || 'COMPLETO').toUpperCase();
        let ivaEf1 = ivaLista1;
        if (modoIva1 === 'MEDIO') ivaEf1 = ivaLista1 / 2;
        else if (modoIva1 === 'SIN' || modoIva1 === 'EXENTO') ivaEf1 = 0;

        const auditListas = window.auditarEstadoListasArticuloPizarra(art, costoBaseTotal, insListaAplicado, costoOficialBD, ctxIng);
        const precioLista1BD = auditListas.precioLista1BD || parseFloat(laArt?.precio_final || 0);
        const precioLista1Nuevo = auditListas.precioLista1Nuevo || Number((((costoBaseTotal * (1 + (margenLista1 / 100))) + costoTiempo) * (1 + (ivaEf1 / 100))).toFixed(2));
        const diff = Math.abs(costoBaseTotal - costoOficialBD);
        const varCostoPct = costoOficialBD > 0 ? ((costoBaseTotal - costoOficialBD) / costoOficialBD) * 100 : null;
        const varL1Pct = precioLista1BD > 0 ? ((precioLista1Nuevo - precioLista1BD) / precioLista1BD) * 100 : null;
        const estaSincronizado = auditListas.alDiaEnTodasListas;
        const estaSincronizadoMayorista = auditListas.alDiaMayorista;
        const soloNodosPendiente = auditListas.soloNodosPendiente;
        const diagnosticos = window.diagnosticarAnomaliasArticuloLDN2(art, {
            esPack,
            tieneRecetaPropia,
            recetaItems: recetaItemsParaDiag,
            costoInsumosListaPropia,
            laArts
        });

        return {
            sku: art.articulo_id,
            nombre: art.descripcion_generada || art.descripcion || art.articulo_id,
            esPack,
            packInfo: esPack ? `${art.pack_unidades || 10}x ${art.pack_hijo_codigo}` : null,
            kilos,
            costoMatPrima,
            costoEmpaque,
            empaqueNombres,
            moHijosTotal,
            costoTiempo,
            costoBaseTotal,
            costoKiloBase,
            costoOficialBD,
            varCostoPct,
            precioLista1BD,
            precioLista1Nuevo,
            dispLista1: Boolean(auditListas.dispLista1),
            varL1Pct,
            precioLista6BD: auditListas.precioLista6BD,
            precioLista6Nuevo: auditListas.precioLista6Nuevo,
            dispLista6: auditListas.dispLista6,
            precioLista8BD: auditListas.precioLista8BD,
            precioLista8Nuevo: auditListas.precioLista8Nuevo,
            dispLista8: auditListas.dispLista8,
            ivaReal: art.porcentaje_iva !== null && art.porcentaje_iva !== undefined ? parseFloat(art.porcentaje_iva) : 21,
            diagnosticos,
            diff,
            diffRef: auditListas.diffRef,
            maxDiffNodos: auditListas.maxDiffNodos,
            estadoSemaforo: auditListas.estadoSemaforo,
            estaSincronizado,
            estaSincronizadoMayorista,
            soloNodosPendiente
        };
    });

    const pendientes = rowsData.filter(r => !r.estaSincronizadoMayorista).length;
    const pendientesSoloNodos = rowsData.filter(r => r.soloNodosPendiente).length;
    const alDia = rowsData.filter(r => r.estaSincronizado).length;
    const todosAlDiaMayorista = rowsData.length > 0 && pendientes === 0 && !ctxIng.hayDesfaseIngrediente;
    const soloNodosPendiente = todosAlDiaMayorista && pendientesSoloNodos > 0;
    const todosAlDia = todosAlDiaMayorista && pendientesSoloNodos === 0;
    const diffIng = Number(((parseFloat(ctxIng.costoVivoSim) || 0) - (parseFloat(ctxIng.costoPatronBD) || 0)).toFixed(2));
    const maxRowDiff = rowsData.reduce((best, r) => (Math.abs(r.diffRef || 0) > Math.abs(best) ? (r.diffRef || 0) : best), 0);
    const diffRef = Math.abs(diffIng) >= 0.02 ? diffIng : maxRowDiff;
    const estadoSemaforo = todosAlDia ? 'AL_DIA' : (soloNodosPendiente ? 'SOLO_NODOS' : (diffRef < -0.02 ? 'BAJA' : 'SUBA'));

    return {
        total: rowsData.length,
        pendientes,
        pendientesSoloNodos,
        alDia,
        todosAlDia,
        todosAlDiaMayorista,
        soloNodosPendiente,
        diffRef,
        estadoSemaforo,
        rowsData,
        ctxIng
    };
};

// Función Quirúrgica: Impacta en la BD PostgreSQL únicamente 1 artículo puntual
window.impactarFraccionQuirurgica = async function(sku, ingredienteId) {
    if (!sku) return;
    const master = window.pizarraSimulacionMaster;
    const ing = master?.ingredientes?.find(i => i.id === ingredienteId);
    const ivaVal = parseFloat(ing?.porcentaje_iva || ing?.iva || 21);
    const ctxIng = ingredienteId ? window.obtenerContextoCostoIngrediente(ingredienteId) : null;

    const art = (master?.articulosBunker || []).find(a => (a.articulo_id || '').trim().toLowerCase() === sku.trim().toLowerCase());
    const artName = art?.descripcion_generada || art?.descripcion || sku;
    const listasActivasMaster = (master?.listasPrecios || []).filter(l => l.activa !== false);
    const nodosListIds = new Set(listasActivasMaster.filter(l => String(l.canal_comercial || '').toUpperCase() === 'NODOS' || Number(l.id) === 8).map(l => Number(l.id)));
    const laArtsSku = (master?.articulosListas || []).filter(la => String(la.articulo_numero || '').trim().toLowerCase() === sku.trim().toLowerCase() && la.disponible !== false);
    const participaEnNodos = laArtsSku.some(la => nodosListIds.has(Number(la.lista_id)));
    const tieneMayoristasActivas = laArtsSku.some(la => !nodosListIds.has(Number(la.lista_id)));
    const esExclusivoNodos = participaEnNodos && !tieneMayoristasActivas;

    const chkNodosQuirurgicoHtml = participaEnNodos ? `
        <div style="margin-top: 10px; padding: 8px 10px; border-radius: 6px; background: rgba(139, 92, 246, 0.14); border: 1px solid rgba(167, 139, 250, 0.45); font-size: 0.78rem;">
            <label style="display: flex; align-items: flex-start; gap: 7px; cursor: pointer; color: #e9d5ff; font-weight: 700;">
                <input type="checkbox" id="chk-quirurgico-sinc-nodos" ${esExclusivoNodos ? 'checked' : ''} style="margin-top: 2px; accent-color: #8b5cf6; cursor: pointer;">
                <span>🏘️ Sincronizar también Canal Nodos (Lista 8 + catálogo y tiendas preservando margen del gestor)</span>
            </label>
            <div style="font-size: 0.70rem; color: #cbd5e1; margin-top: 3px;">
                ${esExclusivoNodos ? 'Artículo exclusivo de Canal Nodos (0 listas mayoristas activas): tildado automáticamente.' : 'Si lo dejás destildado, solo se actualizan las listas mayoristas B2B.'}
            </div>
        </div>
    ` : '';

    const swalRes = await Swal.fire({
        title: `💾 Impactar en Base de Datos`,
        html: `
            <div style="text-align: left; font-size: 0.85rem; color: #e2e8f0;">
                <p style="margin-bottom: 6px;">¿Deseas impactar en la base de datos oficial <strong>únicamente</strong> este artículo?</p>
                <div style="background: rgba(16, 185, 129, 0.15); border: 1px solid rgba(16, 185, 129, 0.3); padding: 8px 12px; border-radius: 6px; margin-top: 8px;">
                    <div style="font-weight: 700; color: #34d399;">[${sku}] ${artName}</div>
                    <div style="font-size: 0.75rem; color: #94a3b8; margin-top: 4px;">Se actualizará el costo base y los precios de las listas activas asignadas en PostgreSQL respetando insumos y mano de obra.</div>
                </div>
                ${chkNodosQuirurgicoHtml}
            </div>
        `,
        icon: 'question',
        background: '#151e2e',
        color: '#f3f4f6',
        showCancelButton: true,
        confirmButtonColor: '#10b981',
        cancelButtonColor: '#64748b',
        confirmButtonText: 'Sí, Impactar Este Artículo',
        cancelButtonText: 'Cancelar',
        preConfirm: () => ({
            sincronizarNodos: participaEnNodos ? Boolean(document.getElementById('chk-quirurgico-sinc-nodos')?.checked) : false
        })
    });

    if (!swalRes.isConfirmed) return;
    const sincNodosQuirurgico = Boolean(swalRes.value?.sincronizarNodos);

    try {
        Swal.fire({
            title: `Impactando [${sku}] en BD...`,
            allowOutsideClick: false,
            didOpen: () => Swal.showLoading()
        });

        const res = await fetch('/api/produccion/simulacion/propagar-ingrediente-a-fracciones', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                ingrediente_id: ingredienteId,
                forzar_iva: false,
                articulos_target_ids: [sku],
                nuevo_costo_patron: ctxIng ? ctxIng.costoVivoSim : undefined,
                ap_codigo: (ctxIng && ctxIng.esTostaderoLDN4) ? ctxIng.apCodigo : undefined,
                nuevo_costo_base_ap: (ctxIng && ctxIng.esTostaderoLDN4) ? ctxIng.costoBaseApSim : undefined,
                sincronizar_nodos: sincNodosQuirurgico
            })
        });

        const resData = await res.json();
        if (!resData.success) throw new Error(resData.message || 'Error al impactar artículo.');

        if (typeof window.inicializarPizarra === 'function') {
            await window.inicializarPizarra(true);
        } else if (typeof window.renderizarArticulosBunkerLDN1 === 'function') {
            window.renderizarArticulosBunkerLDN1();
        }
        if (typeof window.refrescarRadarCostos === 'function') {
            window.refrescarRadarCostos();
        }

        const omitidosHtml = Array.isArray(resData.omitidos) && resData.omitidos.length > 0
            ? `<div style="margin-top:8px; padding:6px 8px; background:rgba(245,158,11,0.14); border:1px solid rgba(245,158,11,0.4); border-radius:5px; font-size:0.75rem; color:#fcd34d; text-align:left;"><strong>⚠️ Omitidos (${resData.omitidos.length}):</strong><br>${resData.omitidos.map(o => `• [${o.sku}] ${o.motivo}`).join('<br>')}</div>`
            : '';
        const advHtml = Array.isArray(resData.advertencias) && resData.advertencias.length > 0
            ? `<div style="margin-top:8px; padding:6px 8px; background:rgba(14,165,233,0.14); border:1px solid rgba(14,165,233,0.4); border-radius:5px; font-size:0.74rem; color:#7dd3fc; text-align:left;"><strong>ℹ️ Aviso técnico:</strong><br>${resData.advertencias.map(a => `• [${a.sku}] ${a.motivo}`).join('<br>')}</div>`
            : '';

        Swal.fire({
            icon: (omitidosHtml ? 'warning' : 'success'),
            title: omitidosHtml ? 'Impacto con Observaciones' : 'Impactado Exitosamente',
            html: `<div style="font-size:0.84rem; color:#e2e8f0;">El artículo <strong>[${sku}]</strong> quedó grabado y sincronizado en PostgreSQL.${omitidosHtml}${advHtml}</div>`,
            timer: (omitidosHtml || advHtml) ? undefined : 2200,
            showConfirmButton: Boolean(omitidosHtml || advHtml),
            background: '#151e2e',
            color: '#f3f4f6'
        });
    } catch (err) {
        Swal.fire({
            icon: 'error',
            title: 'Error al Impactar',
            text: err.message,
            background: '#151e2e',
            color: '#f3f4f6'
        });
    }
};

// Función Quirúrgica: Impacta en la BD PostgreSQL un artículo compuesto (Mix / AP) y sincroniza sus eslabones directos (Fórmula Mix + Ingrediente Simple)
window.impactarArticuloCompuestoQuirurgico = async function(sku, nuevoCostoKiloParam) {
    if (!sku) return;
    const master = window.pizarraSimulacionMaster;
    const skuLower = sku.trim().toLowerCase();
    const skuUpper = sku.trim().toUpperCase();

    // Barrera defensiva estructural: bloquear impacto parcial de cualquier AP vinculado a Producción Externa (LDN 4/5/6)
    const ctxApUp = (typeof window.resolverCircuitoApExternoUP === 'function')
        ? window.resolverCircuitoApExternoUP(sku)
        : null;
    const relApDirecta = !ctxApUp && Array.isArray(master?.articulosProduccionExternaRelacion)
        ? master.articulosProduccionExternaRelacion.find(r =>
            String(r.articulo_kilo_codigo || '').trim().toUpperCase() === skuUpper
        )
        : null;

    if ((ctxApUp && ctxApUp.esApExternoUP) || relApDirecta) {
        const lineaDestino = Number(ctxApUp?.lineaNegocio || relApDirecta?.linea_negocio) || 4;
        const upCodigo = ctxApUp?.upCodigo || relApDirecta?.articulo_produccion_codigo || '';
        const resSwal = await Swal.fire({
            icon: 'info',
            title: `Circuito UP Externo [${sku}]`,
            html: `
                <div style="text-align:left; font-size:0.84rem; color:#e2e8f0; line-height:1.45;">
                    <p style="margin-bottom:8px;">
                        <strong>[${sku}]</strong> es el Artículo Puente resultante de una Unidad Productiva Externa${upCodigo ? ` (<strong>UP ${upCodigo}</strong>)` : ''}.
                    </p>
                    <p style="margin-bottom:0; color:#cbd5e1;">
                        Por integridad contable (masa horneada + merma + tarifa maquila + agregados), no puede impactarse con una receta parcial desde <strong>[LDN 2]</strong>. Impactalo de forma atómica desde su circuito canónico en <strong>[LDN ${lineaDestino}]</strong>.
                    </p>
                </div>
            `,
            background: '#151e2e',
            color: '#f3f4f6',
            showCancelButton: true,
            confirmButtonText: `🏭 Ir a LDN ${lineaDestino}`,
            cancelButtonText: 'Cerrar',
            confirmButtonColor: '#ec4899',
            cancelButtonColor: '#64748b'
        });
        if (resSwal && resSwal.isConfirmed && typeof window.navegarACircuitoApExternoUP === 'function') {
            window.navegarACircuitoApExternoUP(sku);
        }
        return { bloqueado: true, motivo: 'AP_EXTERNO_UP', lineaNegocio: lineaDestino };
    }
    const art = (master?.articulosBunker || []).find(a => (a.articulo_id || '').trim().toLowerCase() === skuLower);
    const artName = art?.descripcion_generada || art?.descripcion || sku;
    const kilosUnidad = parseFloat(art?.kilos_unidad || 1);
    const laArts = (master?.articulosListas || []).filter(l => (l.articulo_numero || '').trim().toLowerCase() === skuLower);
    const laPatron = laArts.find(l => l.es_patron) || laArts.find(l => l.lista_id === 1) || laArts[0];
    const moPatron = (laPatron && laPatron.mano_obra_activa !== false) ? parseFloat(laPatron?.costo_tiempo || 0) : 0;

    // Recalcular de forma determinista el costo de receta (Mix + Bolsa de receta, SIN M.O.) y detectar Mix e Ingrediente Simple vinculados
    const recetasList = master?.recetas || [];
    const recetaArticulosList = master?.recetaArticulos || [];
    const recetaIngredientesList = master?.recetaIngredientes || [];
    const ingredientesList = master?.ingredientes || [];
    const composicionMixList = master?.composicionMix || [];

    const recsDirectas = recetasList.filter(r => (r.articulo_numero || '').trim().toLowerCase() === skuLower);
    const recsAsociadas = recetaArticulosList.filter(ra => (ra.articulo_numero || '').trim().toLowerCase() === skuLower);
    const recIds = [...new Set([...recsDirectas.map(r => r.id), ...recsAsociadas.map(ra => ra.receta_id)])];
    const ingsDeReceta = recetaIngredientesList.filter(ri => recIds.includes(ri.receta_id));

    let costoIngredientesTotal = 0;
    let mixVinculadoObj = null;
    let costoMixCalculado = 0;

    ingsDeReceta.forEach(ri => {
        const ingObj = ingredientesList.find(i => i.id === ri.ingrediente_id);
        if (!ingObj) return;
        const cant = parseFloat(ri.cantidad || 0);
        const compMix = composicionMixList.filter(cm => cm.mix_id === ingObj.id);
        let costoKiloIng = 0;
        if (compMix.length > 0) {
            const totalKg = compMix.reduce((s, cm) => s + parseFloat(cm.cantidad || 0), 0);
            const total$ = compMix.reduce((s, cm) => {
                const cIng = ingredientesList.find(i => i.id === cm.ingrediente_id);
                const cKg = parseFloat(cIng?.costo_patron || 0);
                return s + (parseFloat(cm.cantidad || 0) * cKg);
            }, 0);
            costoKiloIng = totalKg > 0 ? (total$ / totalKg) : parseFloat(ingObj.costo_patron || 0);
            mixVinculadoObj = ingObj;
            costoMixCalculado = costoKiloIng;
        } else {
            costoKiloIng = parseFloat(ingObj.costo_patron || 0);
        }
        costoIngredientesTotal += (cant * costoKiloIng);
    });

    const nuevoCostoKilo = costoIngredientesTotal > 0
        ? (kilosUnidad > 0 ? (costoIngredientesTotal / kilosUnidad) : costoIngredientesTotal)
        : (parseFloat(nuevoCostoKiloParam) || 0);
    const costoNetoOperativoKilo = nuevoCostoKilo + (kilosUnidad > 0 ? (moPatron / kilosUnidad) : moPatron);

    const simpleVinculadoObj = ingredientesList.find(i => {
        const esMix = composicionMixList.some(cm => cm.mix_id === i.id);
        if (esMix) return false;
        if (String(i.articulo_vinculado_numero || '').trim().toLowerCase() === skuLower) return true;
        if (Array.isArray(i.articulos_vinculados) && i.articulos_vinculados.some(av => String(av.codigo || av.bunker_articulo_id || '').trim().toLowerCase() === skuLower)) return true;
        return false;
    });

    const eslabonesExtraHtml = `
        ${mixVinculadoObj ? `<div style="font-size: 0.73rem; color: #c084fc; margin-top: 4px;">🧪 Se actualizará Fórmula Mix <strong>[#${mixVinculadoObj.id}] ${mixVinculadoObj.nombre}</strong>: <strong>$${costoMixCalculado.toLocaleString('es-AR', {minimumFractionDigits: 2})}/kg</strong></div>` : ''}
        ${simpleVinculadoObj ? `<div style="font-size: 0.73rem; color: #38bdf8; margin-top: 2px;">🧱 Se actualizará Ingrediente Simple <strong>[#${simpleVinculadoObj.id}] ${simpleVinculadoObj.nombre}</strong>: <strong>$${costoNetoOperativoKilo.toLocaleString('es-AR', {minimumFractionDigits: 2})}/kg</strong> (c/MO)</div>` : ''}
    `;

    const { isConfirmed } = await Swal.fire({
        title: `⚡ Impactar Costo en Base de Datos`,
        html: `
            <div style="text-align: left; font-size: 0.85rem; color: #e2e8f0;">
                <p style="margin-bottom: 6px;">¿Deseas impactar en la base de datos oficial este artículo compuesto y sus eslabones directos?</p>
                <div style="background: rgba(245, 158, 11, 0.15); border: 1px solid rgba(245, 158, 11, 0.3); padding: 8px 12px; border-radius: 6px; margin-top: 8px;">
                    <div style="font-weight: 700; color: #fbbf24;">[${sku}] ${artName}</div>
                    <div style="font-size: 0.75rem; color: #cbd5e1; margin-top: 4px;">
                        Costo Receta Base: <strong style="color: #38bdf8;">$${nuevoCostoKilo.toLocaleString('es-AR', {minimumFractionDigits: 2})}/kg</strong> 
                        (Bulto ${kilosUnidad.toFixed(2)}kg: <strong style="color: #34d399;">$${(nuevoCostoKilo * kilosUnidad).toLocaleString('es-AR', {minimumFractionDigits: 2})}</strong>)
                    </div>
                    ${moPatron > 0 ? `<div style="font-size: 0.73rem; color: #94a3b8; margin-top: 2px;">⏱️ M.O. Mezclado: +$${moPatron.toLocaleString('es-AR', {minimumFractionDigits: 2})} ➔ Neto Operativo: <strong>$${costoNetoOperativoKilo.toLocaleString('es-AR', {minimumFractionDigits: 2})}/kg</strong></div>` : ''}
                    ${eslabonesExtraHtml}
                    <div style="font-size: 0.71rem; color: #94a3b8; margin-top: 6px; border-top: 1px dashed rgba(255,255,255,0.12); padding-top: 4px;">Se sincronizará con la misma fórmula exacta en LDN 2, LDN 3, LDN 5 y LDN 6.</div>
                </div>
            </div>
        `,
        icon: 'question',
        background: '#151e2e',
        color: '#f3f4f6',
        showCancelButton: true,
        confirmButtonColor: '#f59e0b',
        cancelButtonColor: '#64748b',
        confirmButtonText: 'Sí, Impactar Este Artículo',
        cancelButtonText: 'Cancelar'
    });

    if (!isConfirmed) return;

    try {
        Swal.fire({
            title: `Impactando [${sku}] en BD...`,
            allowOutsideClick: false,
            didOpen: () => Swal.showLoading()
        });

        // 1. Si consume una Fórmula de Mix, persistir costo_patron del Mix en public.ingredientes
        if (mixVinculadoObj && costoMixCalculado > 0) {
            await fetch(`/api/produccion/ingredientes/${mixVinculadoObj.id}`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ costo_patron: parseFloat(costoMixCalculado.toFixed(4)) })
            });
            mixVinculadoObj.costo_patron = parseFloat(costoMixCalculado.toFixed(4));
        }

        // 2. Actualizar el Artículo Compuesto / Puente en bunker_lista_articulos y bunker_articulos
        const actualizaciones = (laArts.length > 0 ? laArts : [{ lista_id: 1, margen_ganancia: 0, costo_tiempo: moPatron, iva: art?.porcentaje_iva || 21, disponible: false }]).map(la => {
            const margen = parseFloat(la.margen_ganancia || 0);
            const mo = (la.mano_obra_activa !== false) ? parseFloat(la.costo_tiempo || 0) : 0;
            const iva = parseFloat(la.iva || art?.porcentaje_iva || 21);
            const costoBulto = nuevoCostoKilo * kilosUnidad;
            const precioFinal = (costoBulto * (1 + (margen / 100)) + mo) * (1 + (iva / 100));

            return {
                lista_id: la.lista_id,
                articulo_numero: sku,
                costo_base_sobrescrito: parseFloat(nuevoCostoKilo.toFixed(4)),
                margen_ganancia: margen,
                costo_tiempo: mo,
                iva: iva,
                precio_final: parseFloat(precioFinal.toFixed(2)),
                disponible: la.disponible !== false
            };
        });

        const res = await fetch('/api/produccion/simulacion/aplicar-precios', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ actualizaciones })
        });

        const resData = await res.json();
        if (!res.ok) throw new Error(resData.error || resData.detalle || 'Error al impactar artículo.');

        // 3. Si tiene Ingrediente Simple vinculado, persistir su costo neto operativo en public.ingredientes
        if (simpleVinculadoObj && costoNetoOperativoKilo > 0) {
            await fetch(`/api/produccion/ingredientes/${simpleVinculadoObj.id}`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ costo_patron: parseFloat(costoNetoOperativoKilo.toFixed(4)) })
            });
            simpleVinculadoObj.costo_patron = parseFloat(costoNetoOperativoKilo.toFixed(4));
        }

        if (typeof window.inicializarPizarra === 'function') {
            await window.inicializarPizarra(true);
        } else if (typeof window.renderizarArticulosBunkerLDN1 === 'function') {
            window.renderizarArticulosBunkerLDN1();
        }
        if (typeof window.refrescarRadarCostos === 'function') {
            window.refrescarRadarCostos();
        }

        Swal.fire({
            icon: 'success',
            title: 'Impactado Exitosamente',
            text: `El artículo [${sku}] y sus eslabones directos quedaron grabados y sincronizados en PostgreSQL.`,
            timer: 2000,
            showConfirmButton: false,
            background: '#151e2e',
            color: '#f3f4f6'
        });
    } catch (err) {
        Swal.fire({
            icon: 'error',
            title: 'Error al Impactar',
            text: err.message,
            background: '#151e2e',
            color: '#f3f4f6'
        });
    }
};

// Módulo de Propagación desde Ingrediente a Fracciones Mono-Ingredientes (100% Puros) con Radiografía Pre-Impacto Antes/Después
window.propagarIngredienteAFraccionesMono = async function(ingredienteId, opciones = {}) {
    const premarcarNodos = Boolean(opciones && opciones.premarcarNodos);
    const master = window.pizarraSimulacionMaster;
    if (!master || !master.ingredientes) return;

    const ing = master.ingredientes.find(i => i.id === ingredienteId);
    if (!ing) return;

    const ctxIng = window.obtenerContextoCostoIngrediente(ingredienteId);
    const costoPatronBD = ctxIng.costoPatronBD;
    const costoAPropagar = ctxIng.costoVivoSim;
    const hayDesfaseIng = ctxIng.hayDesfaseIngrediente;
    const ivaVal = parseFloat(ing.porcentaje_iva || ing.iva || 21);

    const articulosMono = window.obtenerArticulosMonoIngredientesDeIngrediente(ingredienteId);

    if (articulosMono.length === 0) {
        Swal.fire({
            icon: 'info',
            title: 'Sin Fracciones Asociadas',
            text: `No se encontraron fracciones derivadas ni packs para el Ingrediente #${ingredienteId} (${ing.nombre}).`,
            background: '#151e2e',
            color: '#f3f4f6'
        });
        return;
    }

    const estadoMono = window.auditarEstadoFraccionesMono(ingredienteId);
    if (estadoMono.total === 0) {
        Swal.fire({
            icon: 'info',
            title: 'Sin Fracciones Asociadas',
            text: `No se encontraron fracciones derivadas ni packs para el Ingrediente #${ingredienteId} (${ing.nombre}).`,
            background: '#151e2e',
            color: '#f3f4f6'
        });
        return;
    }

    const { rowsData, todosAlDia, pendientes } = estadoMono;

    const fmtVarPill = (pct) => {
        if (pct === null || pct === undefined || !isFinite(pct) || Math.abs(pct) < 0.05) {
            return `<span style="font-size:0.64rem; color:#94a3b8; margin-left:4px;">0,0%</span>`;
        }
        const color = pct > 0 ? '#fca5a5' : '#6ee7b7';
        const bg = pct > 0 ? 'rgba(239,68,68,0.16)' : 'rgba(16,185,129,0.16)';
        return `<span style="font-size:0.63rem; font-weight:800; color:${color}; background:${bg}; padding:1px 4px; border-radius:3px; margin-left:4px;">${pct > 0 ? '+' : ''}${pct.toFixed(1).replace('.', ',')}%</span>`;
    };

    const renderFilaMono = (row) => {
        const diagHtml = typeof window.renderBadgesDiagnosticoLDN2 === 'function'
            ? window.renderBadgesDiagnosticoLDN2(row.diagnosticos, true)
            : '';
        const l6Html = row.dispLista6
            ? `<div style="font-size:0.64rem; color:#6ee7b7; margin-top:2px;">CF (L6): <span style="color:#94a3b8;">$${(row.precioLista6BD || 0).toLocaleString('es-AR', {minimumFractionDigits: 2})}</span> → <strong>$${(row.precioLista6Nuevo || 0).toLocaleString('es-AR', {minimumFractionDigits: 2})}</strong></div>`
            : '';
        const l8Html = row.dispLista8
            ? `<div style="font-size:0.64rem; color:#c084fc; margin-top:2px;">Nodos (L8): <span style="color:#94a3b8;">$${(row.precioLista8BD || 0).toLocaleString('es-AR', {minimumFractionDigits: 2})}</span> → <strong>$${(row.precioLista8Nuevo || 0).toLocaleString('es-AR', {minimumFractionDigits: 2})}</strong></div>`
            : '';
        return `
        <tr style="border-bottom: 1px solid rgba(255,255,255,0.07); font-size: 0.73rem;">
            <td style="padding: 6px 4px; text-align: center;">
                <input type="checkbox" class="audit-check-sku" data-sku="${row.sku}" ${!todosAlDia && row.estaSincronizado ? '' : 'checked'} style="cursor: pointer; width: 15px; height: 15px;">
            </td>
            <td style="padding: 6px 4px; font-weight: 700; color: ${row.esPack ? '#c084fc' : '#34d399'};">
                <div style="display:flex; align-items:center; gap:5px;">
                    <span>${row.sku}</span>
                    <button type="button" onclick="window.abrirRadiografiaCostosArticulo('${row.sku}')" style="background: rgba(56,189,248,0.15); border: 1px solid rgba(56,189,248,0.4); color: #38bdf8; border-radius: 3px; padding: 1px 4px; font-size: 0.62rem; cursor: pointer;" title="Ver radiografía detallada de costos">📊</button>
                </div>
                <div style="font-size:0.65rem; font-weight:500; color:#cbd5e1; margin-top:1px;">${row.nombre}</div>
                ${row.esPack ? `<span style="display:block; font-size:0.63rem; color:#e9d5ff;">📦 Pack (${row.packInfo})</span>` : ''}
                ${diagHtml}
            </td>
            <td style="padding: 6px 4px; color: #94a3b8; white-space:nowrap;">${row.kilos.toFixed(2)} kg</td>
            <td style="padding: 6px 4px; text-align: right; color: #e2e8f0; white-space:nowrap;">$${row.costoMatPrima.toLocaleString('es-AR', {minimumFractionDigits: 2})}</td>
            <td style="padding: 6px 4px; text-align: right; color: #fbbf24; white-space:nowrap;" title="${row.empaqueNombres}">$${row.costoEmpaque.toLocaleString('es-AR', {minimumFractionDigits: 2})}</td>
            <td style="padding: 6px 4px; text-align: right; color: #38bdf8; white-space:nowrap;" title="${row.esPack ? `MO de ${row.packInfo}: $${(row.moHijosTotal || 0).toFixed(2)} (incluida en Base Bulto) | MO Armado Pack: $${row.costoTiempo.toFixed(2)}` : 'Mano de obra de fraccionamiento'}">
                $${(row.esPack ? (row.moHijosTotal || 0) : row.costoTiempo).toLocaleString('es-AR', {minimumFractionDigits: 2})}
                ${row.esPack && row.moHijosTotal > 0 ? `<span style="display:block; font-size:0.59rem; color:#93c5fd;">(Hijos en Base)</span>` : ''}
            </td>
            <td style="padding: 6px 4px; text-align: right; white-space:nowrap;">
                <div>
                    <span style="color:#94a3b8; font-size:0.68rem;">$${row.costoOficialBD.toLocaleString('es-AR', {minimumFractionDigits: 2})}</span>
                    <span style="color:#64748b; margin:0 2px;">→</span>
                    <strong style="color:#a7f3d0;">$${row.costoBaseTotal.toLocaleString('es-AR', {minimumFractionDigits: 2})}</strong>
                </div>
                <div>${fmtVarPill(row.varCostoPct)}</div>
            </td>
            <td style="padding: 6px 4px; text-align: right; white-space:nowrap;">
                ${(row.dispLista1 || !row.dispLista8) ? `
                <div>
                    <span style="color:#94a3b8; font-size:0.68rem;">L1: $${(row.precioLista1BD || 0).toLocaleString('es-AR', {minimumFractionDigits: 2})}</span>
                    <span style="color:#64748b; margin:0 2px;">→</span>
                    <strong style="color:#38bdf8;">$${(row.precioLista1Nuevo || 0).toLocaleString('es-AR', {minimumFractionDigits: 2})}</strong>
                    ${fmtVarPill(row.varL1Pct)}
                </div>` : (!row.dispLista6 ? `<div style="font-size:0.63rem; color:#94a3b8;">Exclusivo Canal Nodos</div>` : '')}
                ${l6Html}
                ${l8Html}
            </td>
            <td style="padding: 6px 4px; text-align: center; white-space:nowrap;">
                ${(() => {
                    const semR = resolverEstiloSemaforoLDN2({
                        estaAlDia: row.estaSincronizado,
                        soloNodosPendiente: row.soloNodosPendiente,
                        diffRef: row.diffRef
                    });
                    const lblR = row.estaSincronizado
                        ? '🟢 Al día'
                        : (row.soloNodosPendiente ? '🏠 Solo Nodos' : `${semR.icono} ${semR.flecha} ${semR.etiqueta}`);
                    return `<span style="background: ${semR.bg}; color: ${semR.color}; border: 1px solid ${semR.border}; padding: 2px 5px; border-radius: 3px; font-size: 0.65rem; font-weight: 700;" title="Grabado actual: $${row.costoOficialBD.toFixed(2)}">${lblR}</span>`;
                })()}
            </td>
        </tr>
        `;
    };
    const rowsPendientesMono = rowsData.filter(r => !r.estaSincronizado);
    const rowsAlDiaMono = rowsData.filter(r => r.estaSincronizado);
    const tableRowsHtml = (todosAlDia || rowsPendientesMono.length === 0 ? rowsData : rowsPendientesMono).map(renderFilaMono).join('');
    const foldedAlDiaMonoHtml = (!todosAlDia && rowsAlDiaMono.length > 0)
        ? `<details style="margin-top:8px; border:1px solid rgba(16,185,129,0.22); border-radius:6px; background:rgba(16,185,129,0.04);">
             <summary style="cursor:pointer; padding:6px 10px; font-size:0.72rem; color:#6ee7b7; font-weight:700;">🟢 Ver ${rowsAlDiaMono.length} presentación(es) que ya están al día</summary>
             <div style="max-height:200px; overflow-y:auto; border-top:1px solid rgba(255,255,255,0.07);">
               <table style="width:100%; border-collapse:collapse; text-align:left;">
                 <tbody>${rowsAlDiaMono.map(renderFilaMono).join('')}</tbody>
               </table>
             </div>
           </details>`
        : '';

    const bannerHtml = todosAlDia
        ? `
            <div style="padding: 8px 12px; background: rgba(16, 185, 129, 0.12); border: 1px solid rgba(16, 185, 129, 0.35); border-radius: 6px; font-size: 0.74rem; color: #6ee7b7; margin-bottom: 10px;">
                🟢 <strong>Fracciones y Packs 100% Sincronizados:</strong> Todas las presentaciones comerciales derivadas reflejan exactamente el costo de <strong>$${costoAPropagar.toLocaleString('es-AR', {minimumFractionDigits: 2})}/kg</strong> en la base de datos oficial. No hay variaciones pendientes.
            </div>
        `
        : `
            <div style="padding: 8px 12px; background: rgba(245, 158, 11, 0.12); border: 1px solid rgba(245, 158, 11, 0.35); border-radius: 6px; font-size: 0.74rem; color: #fbbf24; margin-bottom: 10px;">
                ⚠️ <strong>Variación Detectada (Vista Antes vs Después):</strong> Se actualizarán en una única transacción el Ingrediente${ctxIng.apCodigo ? `, su Puente [${ctxIng.apCodigo}]` : ''} y <strong>${pendientes > 0 ? pendientes : rowsData.length}</strong> presentación(es)/pack(s) seleccionados, preservando la alícuota real de IVA de cada presentación (10,5% / 21% / 0%), empaque y márgenes.
            </div>
        `;

    const resumenCostoIngredienteHtml = hayDesfaseIng
        ? `
            <div style="text-align: right; font-size: 0.76rem;">
                <span style="color:#94a3b8;">Patrón BD: $${costoPatronBD.toLocaleString('es-AR', {minimumFractionDigits: 2})}/kg</span>
                <span style="color:#64748b; margin:0 4px;">→</span>
                <strong style="color:#fbbf24;">Nuevo: $${costoAPropagar.toLocaleString('es-AR', {minimumFractionDigits: 2})}/kg</strong>
                <span style="font-size:0.68rem; color:#94a3b8; margin-left:4px;">(IVA ref. ${ivaVal}%)</span>
            </div>
        `
        : `
            <div style="color: #38bdf8; font-weight: 700; font-size: 0.78rem;">
                Patrón BD / A Propagar: $${costoAPropagar.toLocaleString('es-AR', {minimumFractionDigits: 2})}/kg <span style="font-size:0.68rem; color:#94a3b8;">(IVA ref. ${ivaVal}% · preserva alícuota propia)</span>
            </div>
        `;

    const modalHtml = `
        <div style="text-align: left; font-size: 0.85rem; color: #e2e8f0;">
            <div style="display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 6px; margin-bottom: 8px; padding: 6px 10px; background: rgba(255,255,255,0.03); border-radius: 6px; border: 1px solid rgba(255,255,255,0.07);">
                <div>
                    <span style="color: #94a3b8;">Ingrediente:</span> <strong>[#${ing.id}] ${ing.nombre}</strong>
                    ${ctxIng.apCodigo ? `<span style="margin-left: 6px; font-size: 0.70rem; background: rgba(14,165,233,0.18); color:#38bdf8; border:1px solid rgba(14,165,233,0.38); padding:1px 6px; border-radius:4px;">🌉 Puente AP: ${ctxIng.apCodigo}</span>` : ''}
                </div>
                ${resumenCostoIngredienteHtml}
            </div>

            ${bannerHtml}

            <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 6px; font-size: 0.75rem;">
                <span style="font-weight: 700; color: #e2e8f0;">Desglose Antes / Después por Presentación y Pack (${rowsData.length}):</span>
                <div>
                    <button type="button" onclick="document.querySelectorAll('.audit-check-sku').forEach(c => c.checked = true)" style="background: none; border: none; color: #38bdf8; cursor: pointer; text-decoration: underline; font-size: 0.72rem; margin-right: 8px;">Marcar Todos</button>
                    <button type="button" onclick="document.querySelectorAll('.audit-check-sku').forEach(c => c.checked = false)" style="background: none; border: none; color: #94a3b8; cursor: pointer; text-decoration: underline; font-size: 0.72rem;">Desmarcar Todos</button>
                </div>
            </div>

            <div style="max-height: 310px; overflow-y: auto; border: 1px solid rgba(255,255,255,0.1); border-radius: 6px; background: rgba(0,0,0,0.25);">
                <table style="width: 100%; border-collapse: collapse; text-align: left;">
                    <thead style="position: sticky; top: 0; background: #1e293b; color: #94a3b8; font-size: 0.68rem; border-bottom: 1px solid rgba(255,255,255,0.15);">
                        <tr>
                            <th style="padding: 6px 4px; text-align: center; width: 28px;">✓</th>
                            <th style="padding: 6px 4px;">SKU / Presentación</th>
                            <th style="padding: 6px 4px;">Peso</th>
                            <th style="padding: 6px 4px; text-align: right;">Mat. Prima</th>
                            <th style="padding: 6px 4px; text-align: right;">Empaque</th>
                            <th style="padding: 6px 4px; text-align: right;">M.O.</th>
                            <th style="padding: 6px 4px; text-align: right;">Costo Base (BD → Nuevo · Var %)</th>
                            <th style="padding: 6px 4px; text-align: right;">Listas Clave (BD → Nuevo)</th>
                            <th style="padding: 6px 4px; text-align: center;">Estado</th>
                        </tr>
                    </thead>
                    <tbody>
                        ${tableRowsHtml}
                    </tbody>
                </table>
            </div>
            ${foldedAlDiaMonoHtml}
        </div>
    `;

    const nodosInfoMono = (typeof window.consultarResumenCanalNodosPizarra === 'function')
        ? await window.consultarResumenCanalNodosPizarra(rowsData.map(r => r.sku))
        : { tieneNodos: false, skusNodos: [], catalogo: [], ofertas: [], ofertasCount: 0 };
    const activarNodosDefault = Boolean(premarcarNodos || estadoMono.soloNodosPendiente);
    window._pizarraOptInNodosMono = activarNodosDefault;
    const bloqueNodosHtml = (nodosInfoMono.tieneNodos && typeof window.renderBloqueOptInNodosPizarra === 'function')
        ? window.renderBloqueOptInNodosPizarra(nodosInfoMono, 'chk-nodos-mono-prop', { checkedByDefault: activarNodosDefault }).replace('<input type="checkbox"', '<input type="checkbox" onchange="window._pizarraOptInNodosMono = this.checked"')
        : '';

    const modalHtmlFinal = `
        ${modalHtml}
        ${bloqueNodosHtml}
    `;

    const semModalMono = resolverEstiloSemaforoLDN2({
        estaAlDia: todosAlDia,
        soloNodosPendiente: estadoMono.soloNodosPendiente,
        diffRef: estadoMono.diffRef
    });
    const confirmResult = await Swal.fire({
        title: todosAlDia
            ? `🟢 Presentaciones al día`
            : (estadoMono.soloNodosPendiente
                ? `🏠 Impactar en Nodos (${estadoMono.pendientesSoloNodos} presentación(es))`
                : `${semModalMono.icono} Actualizar precios (${pendientes > 0 ? pendientes : rowsData.length} pendiente(s))`),
        html: modalHtmlFinal,
        width: '960px',
        background: '#151e2e',
        color: '#f3f4f6',
        showCancelButton: true,
        confirmButtonColor: todosAlDia ? '#10b981' : (estadoMono.soloNodosPendiente ? '#7c3aed' : (semModalMono.estado === 'BAJA' ? '#0284c7' : '#f59e0b')),
        cancelButtonColor: todosAlDia ? '#475569' : '#64748b',
        confirmButtonText: todosAlDia ? '✓ Cerrar (Ya al día)' : (estadoMono.soloNodosPendiente ? '🏠 Impactar en Nodos' : '⚡ Confirmar actualización'),
        cancelButtonText: todosAlDia ? '↻ Re-aplicar igual' : 'Cancelar'
    });

    if (todosAlDia) {
        if (confirmResult.isConfirmed) {
            return;
        }
        if (confirmResult.dismiss !== Swal.DismissReason.cancel) {
            return;
        }
    } else {
        if (!confirmResult.isConfirmed) return;
    }
    const sincronizarNodosMono = Boolean(window._pizarraOptInNodosMono);

    const checkedInputs = document.querySelectorAll('.audit-check-sku:checked');
    const selectedSkus = Array.from(checkedInputs).map(i => i.getAttribute('data-sku'));

    if (selectedSkus.length === 0) {
        Swal.fire({
            icon: 'warning',
            title: 'Sin Artículos Seleccionados',
            text: 'No seleccionaste ningún artículo para impactar.',
            background: '#151e2e',
            color: '#f3f4f6'
        });
        return;
    }

    try {
        Swal.fire({
            title: `Propagando ${selectedSkus.length} artículo(s) a BD...`,
            allowOutsideClick: false,
            didOpen: () => Swal.showLoading()
        });

        // Si pertenece a un circuito de Tostadero [LDN 4], estacionar también tostadero_simulacion en el AP
        if (ctxIng.esTostaderoLDN4 && ctxIng.tostConfig && ctxIng.apCodigo) {
            try {
                const tost = ctxIng.tostConfig;
                const apArt = (master.articulosBunker || []).find(a => String(a.articulo_id || '').trim().toLowerCase() === String(ctxIng.apCodigo).trim().toLowerCase());
                const prevSim = apArt?.propiedades_dinamicas?.tostadero_simulacion || {};
                const payloadSimTost = {
                    ...prevSim,
                    tarifa: Number(tost.tarifa_maquila_simulada),
                    merma: Number(tost.merma_porc_simulada),
                    insumo_evaluado_sku: tost.crudo_sku,
                    insumo_evaluado_descripcion: tost.crudo_nombre,
                    es_comparacion_bulto_comprado: false,
                    costo_crudo_kg: Number(tost.costo_crudo_simulado),
                    costo_resultante_kg: Number((ctxIng.costoBaseApSim || 0).toFixed(2)),
                    updated_at: new Date().toISOString()
                };
                await fetch(`/api/logistica/bunker/tostadero-simulacion/${encodeURIComponent(ctxIng.apCodigo)}`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(payloadSimTost)
                });
            } catch (eSim) {
                console.warn('Aviso: no se pudo estacionar tostadero_simulacion:', eSim);
            }
        }

        const res = await fetch('/api/produccion/simulacion/propagar-ingrediente-a-fracciones', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                ingrediente_id: ingredienteId,
                forzar_iva: false,
                articulos_target_ids: selectedSkus,
                nuevo_costo_patron: costoAPropagar,
                ap_codigo: ctxIng.esTostaderoLDN4 ? ctxIng.apCodigo : undefined,
                nuevo_costo_base_ap: ctxIng.esTostaderoLDN4 ? ctxIng.costoBaseApSim : undefined,
                sincronizar_nodos: sincronizarNodosMono
            })
        });

        console.log(`[VIGÍA-PROPAGACIÓN] ⚡ INICIO: Propagando Ingrediente [#${ing.id}] (${ing.nombre}) a $${costoAPropagar.toFixed(2)}/kg para SKUs seleccionados:`, selectedSkus);

        const resData = await res.json();
        if (!resData.success) {
            const err = new Error(resData.message || 'Error al propagar ingrediente.');
            err.omitidos = resData.omitidos || [];
            throw err;
        }

        console.log(`[VIGÍA-PROPAGACIÓN] 🔄 RESPUESTA SERVIDOR: ${resData.message}`);

        // Sincronizar inmediatamente en RAM antes y después de rehidratar catálogos
        ing.costo_patron = costoAPropagar;
        if (window.ingredientesSim && window.ingredientesSim[ingredienteId]) {
            window.ingredientesSim[ingredienteId].costo_patron = costoAPropagar;
            window.ingredientesSim[ingredienteId].costo_sim = costoAPropagar;
        }
        if (ctxIng.tostConfig) {
            ctxIng.tostConfig.costo_ap_oficial_bd = costoAPropagar;
            if (ctxIng.costoBaseApSim) ctxIng.tostConfig.costo_base_ap_oficial_bd = ctxIng.costoBaseApSim;
        }

        if (typeof window.inicializarPizarra === 'function') {
            await window.inicializarPizarra(true);
        } else {
            if (typeof window.recalcularCascadaGlobalCompleta === 'function') {
                window.recalcularCascadaGlobalCompleta();
            }
            if (typeof window.renderizarArticulosBunkerLDN1 === 'function') {
                window.renderizarArticulosBunkerLDN1();
            }
        }
        if (typeof window.refrescarRadarCostos === 'function') window.refrescarRadarCostos();
        if (sincronizarNodosMono && nodosInfoMono.tieneNodos && typeof window.recargarModuloNodosBarriales === 'function') {
            window.recargarModuloNodosBarriales().catch(() => {});
        }

        const estadoPost = window.auditarEstadoFraccionesMono(ingredienteId);
        const omitidosList = Array.isArray(resData.omitidos) ? resData.omitidos : [];
        const advList = Array.isArray(resData.advertencias) ? resData.advertencias : [];
        const quedanNodosPend = !sincronizarNodosMono && estadoPost.pendientesSoloNodos > 0;
        const hayObs = omitidosList.length > 0 || advList.length > 0 || estadoPost.pendientes > 0 || (nodosInfoMono.tieneNodos && quedanNodosPend);

        const verifHtml = estadoPost.pendientes === 0
            ? `<div style="margin-top:8px; padding:6px 10px; background:rgba(16,185,129,0.14); border:1px solid rgba(16,185,129,0.4); border-radius:5px; font-size:0.76rem; color:#6ee7b7;">✅ <strong>Verificado contra PostgreSQL:</strong> 0 pendientes (${estadoPost.total}/${estadoPost.total} fracciones al día).</div>`
            : `<div style="margin-top:8px; padding:6px 10px; background:rgba(245,158,11,0.14); border:1px solid rgba(245,158,11,0.4); border-radius:5px; font-size:0.76rem; color:#fcd34d;">🟡 <strong>Quedan ${estadoPost.pendientes} pendiente(s)</strong> (ej. artículos destildados o con revisión requerida).</div>`;

        const nodosPostHtml = (nodosInfoMono.tieneNodos && typeof window.renderAvisoPostNodosPizarra === 'function')
            ? window.renderAvisoPostNodosPizarra(sincronizarNodosMono, { ...nodosInfoMono, hayCambiosPendientesNodos: quedanNodosPend }, `Propagación [#${ing.id}] ${ing.nombre}`)
            : '';

        const omitidosHtml = omitidosList.length > 0
            ? `<div style="margin-top:8px; padding:6px 10px; background:rgba(239,68,68,0.14); border:1px solid rgba(239,68,68,0.4); border-radius:5px; font-size:0.74rem; color:#fca5a5; text-align:left;"><strong>⚠️ SKUs omitidos por el motor (${omitidosList.length}):</strong><br>${omitidosList.map(o => `• <strong>[${o.sku}]</strong> ${o.motivo}`).join('<br>')}</div>`
            : '';

        const advHtml = advList.length > 0
            ? `<div style="margin-top:8px; padding:6px 10px; background:rgba(14,165,233,0.14); border:1px solid rgba(14,165,233,0.4); border-radius:5px; font-size:0.74rem; color:#7dd3fc; text-align:left;"><strong>ℹ️ Observaciones técnicas (${advList.length}):</strong><br>${advList.map(a => `• <strong>[${a.sku}]</strong> ${a.motivo}`).join('<br>')}</div>`
            : '';

        console.log(`[VIGÍA-PROPAGACIÓN] ✅ ÉXITO: Sincronización en BD y memoria completada. Pendientes post-rehidratación: ${estadoPost.pendientes}.`);

        Swal.fire({
            icon: omitidosList.length > 0 ? 'warning' : 'success',
            title: omitidosList.length > 0 ? 'Propagación con SKUs Omitidos' : 'Propagación Completada',
            html: `<div style="font-size:0.82rem; color:#e2e8f0; text-align:left;"><div>${resData.message}</div>${verifHtml}${nodosPostHtml}${omitidosHtml}${advHtml}</div>`,
            timer: hayObs ? undefined : 2600,
            showConfirmButton: hayObs,
            confirmButtonColor: '#10b981',
            background: '#151e2e',
            color: '#f3f4f6'
        });

    } catch (err) {
        const omitidosErrHtml = Array.isArray(err.omitidos) && err.omitidos.length > 0
            ? `<div style="margin-top:8px; padding:6px 10px; background:rgba(239,68,68,0.14); border:1px solid rgba(239,68,68,0.4); border-radius:5px; font-size:0.74rem; color:#fca5a5; text-align:left;">${err.omitidos.map(o => `• <strong>[${o.sku}]</strong> ${o.motivo}`).join('<br>')}</div>`
            : '';
        Swal.fire({
            icon: 'error',
            title: 'Error de Propagación',
            html: `<div style="font-size:0.82rem; color:#e2e8f0;">${err.message}${omitidosErrHtml}</div>`,
            background: '#151e2e',
            color: '#f3f4f6'
        });
    }
};

// =========================================================================
// INSPECTOR FINANCIERO PASO A PASO (ESTILO PESTAÑA FINANZAS DE ARTÍCULO BUNKER)
// Muestra exactamente cómo se compone el costo de cualquier Fracción, Pack Padre o Mix
// =========================================================================
window.abrirRadiografiaCostosArticulo = function(sku) {
    if (!sku) return;
    const master = window.pizarraSimulacionMaster;
    if (!master) return;

    const todos = master.articulosBunker || [];
    const art = todos.find(a => (a.articulo_id || '').trim().toLowerCase() === sku.trim().toLowerCase());
    if (!art) {
        Swal.fire({ icon: 'warning', title: 'Artículo no encontrado', text: `No se halló [${sku}] en memoria.`, background: '#151e2e', color: '#f3f4f6' });
        return;
    }

    const kilosUnidad = parseFloat(art.kilos_unidad) || 1;
    const recetasList = master.recetas || [];
    const recetaIngsList = master.recetaIngredientes || [];
    const ingredientesList = master.ingredientes || [];

    const recPropias = recetasList.filter(r => (r.articulo_numero || '').trim().toLowerCase() === art.articulo_id.trim().toLowerCase());
    const tieneRecetaPropia = recPropias.length > 0 || art.tiene_receta === true;

    const skuHijoClean = (art.pack_hijo_codigo || '').trim().toLowerCase();
    const esPack = (art.es_pack === true || (art.pack_unidades && parseInt(art.pack_unidades) > 1)) &&
                   Boolean(art.pack_hijo_codigo) &&
                   !tieneRecetaPropia &&
                   skuHijoClean !== art.articulo_id.trim().toLowerCase();

    const packPadreContenedor = todos.find(p => p.pack_hijo_codigo && p.pack_hijo_codigo.trim().toLowerCase() === art.articulo_id.trim().toLowerCase());

    const laArts = (master.articulosListas || []).filter(l => (l.articulo_numero || '').trim().toLowerCase() === art.articulo_id.trim().toLowerCase());
    const laArtPatron = laArts.find(l => l.es_patron) || laArts.find(l => l.lista_id === 1) || laArts[0];
    const moPropiaVal = (laArtPatron && laArtPatron.mano_obra_activa !== false) ? (parseFloat(laArtPatron.costo_tiempo) || 0) : 0;

    // Insumos propios en bunker_lista_insumos (ej: Bolsa 30x40 en un Pack Padre o insumo adicional de lista)
    const insumosListaPropios = (master.insumosListas || []).filter(ins => {
        return laArtPatron && ins.lista_articulo_id === laArtPatron.id && (ins.incluido === true || ins.incluido === 'true');
    });
    const costoInsumosListaPropios = insumosListaPropios.reduce((sum, ins) => sum + (parseFloat(ins.cantidad || 0) * parseFloat(ins.costo_unitario_capturado || ins.costo_unitario_en_vivo || 0)), 0);

    let pasoAPasoHtml = '';
    let costoBaseSimuladoBulto = 0;

    const ctxApUp = (typeof window.resolverCircuitoApExternoUP === 'function')
        ? window.resolverCircuitoApExternoUP(art.articulo_id)
        : null;

    if (ctxApUp && ctxApUp.esApExternoUP) {
        costoBaseSimuladoBulto = Number((ctxApUp.costoBaseApKiloSim * kilosUnidad).toFixed(2));
        const costoTotalOperativoConMo = Number((costoBaseSimuladoBulto + moPropiaVal).toFixed(2));
        const det = ctxApUp.detalleOrigen || {};
        let desgloseUpHtml = '';
        if (det.tipo === 'LDN6') {
            const filasSecos = (det.secos || []).map(s => `
                <div style="display:flex; justify-content:space-between; font-size:0.74rem; color:#fde68a; padding:2px 0;">
                    <span>• ${s.nombre} (${(s.kg_tanda || 0).toFixed(3)} kg × $${(s.costo_unit || 0).toLocaleString('es-AR', {minimumFractionDigits:2})}/kg)</span>
                    <strong>$${(s.subtotal_tanda || 0).toLocaleString('es-AR', {minimumFractionDigits:2})}</strong>
                </div>
            `).join('');
            desgloseUpHtml = `
                <div style="display:flex; justify-content:space-between; font-size:0.75rem; color:#cbd5e1; padding:2px 0;">
                    <span>• Pre-Mezcla [${det.crudoSku}] (${det.crudoKilos} kg):</span>
                    <strong>$${(det.costoBultoCrudo || 0).toLocaleString('es-AR', {minimumFractionDigits:2})}</strong>
                </div>
                <div style="display:flex; justify-content:space-between; font-size:0.75rem; color:#cbd5e1; padding:2px 0;">
                    <span>• Insumos UP (Miel 2,30 kg + Aceite Coco 0,48 kg):</span>
                    <strong>$${(det.costoInsumosUP || 0).toLocaleString('es-AR', {minimumFractionDigits:2})}</strong>
                </div>
                <div style="display:flex; justify-content:space-between; font-size:0.75rem; color:#cbd5e1; padding:2px 0;">
                    <span>• Merma ${det.mermaPorc}% ➔ Masa Horno ${det.masaSalidaHorno} kg + Maquila ($${(det.tarifaMaquila || 0).toLocaleString('es-AR', {minimumFractionDigits:2})}/kg):</span>
                    <strong>+$${(det.moMaquilaTanda || 0).toLocaleString('es-AR', {minimumFractionDigits:2})}</strong>
                </div>
                ${filasSecos}
                <div style="border-top: 1px dashed rgba(255,255,255,0.15); margin-top:4px; padding-top:4px; display:flex; justify-content:space-between; font-size:0.74rem; color:#f8fafc;">
                    <span>Total Tanda (${det.masaFinalKilos} kg finales):</span>
                    <strong>$${(det.costoTotalTanda || 0).toLocaleString('es-AR', {minimumFractionDigits:2})} ($${ctxApUp.costoBaseApKiloSim.toLocaleString('es-AR', {minimumFractionDigits:2})}/kg)</strong>
                </div>
            `;
        } else if (det.tipo === 'LDN5') {
            desgloseUpHtml = `
                <div style="display:flex; justify-content:space-between; font-size:0.75rem; color:#cbd5e1; padding:2px 0;">
                    <span>• Masa Pre-Mezcla + Miel + Aceite Coco [${det.crudoSku || 'MPB'}]:</span>
                    <strong>$${(det.costoMasaEntrada || 0).toLocaleString('es-AR', {minimumFractionDigits:2})}</strong>
                </div>
                <div style="display:flex; justify-content:space-between; font-size:0.75rem; color:#cbd5e1; padding:2px 0;">
                    <span>• Maquila UP (${det.unidadesTanda} u. × $${(det.tarifaUnitaria || 0).toLocaleString('es-AR', {minimumFractionDigits:2})}/u.):</span>
                    <strong>+$${(det.moMaquilaTanda || 0).toLocaleString('es-AR', {minimumFractionDigits:2})}</strong>
                </div>
                <div style="border-top: 1px dashed rgba(255,255,255,0.15); margin-top:4px; padding-top:4px; display:flex; justify-content:space-between; font-size:0.74rem; color:#f8fafc;">
                    <span>Total Tanda UP (${det.unidadesTanda} u. · $${(det.costoSalidaPorBarrita || 0).toFixed(2)} c/u):</span>
                    <strong>$${(det.costoTotalTanda || 0).toLocaleString('es-AR', {minimumFractionDigits:2})} ($${ctxApUp.costoBaseApKiloSim.toLocaleString('es-AR', {minimumFractionDigits:2})}/kg)</strong>
                </div>
            `;
        } else if (det.tipo === 'LDN4') {
            desgloseUpHtml = `
                <div style="display:flex; justify-content:space-between; font-size:0.75rem; color:#cbd5e1; padding:2px 0;">
                    <span>• Modo Rector (${det.modoRector}): Insumo [${det.crudoSku || 'UP'}] ($${(det.costoCrudo || 0).toLocaleString('es-AR', {minimumFractionDigits:2})}/kg) · Merma ${det.mermaPorc}% · Maquila $${(det.tarifaMaquila || 0).toLocaleString('es-AR', {minimumFractionDigits:2})}/kg</span>
                    <strong>$${ctxApUp.costoBaseApKiloSim.toLocaleString('es-AR', {minimumFractionDigits:2})}/kg</strong>
                </div>
            `;
        }
        pasoAPasoHtml = `
            <div style="background: rgba(15, 23, 42, 0.7); border: 1px solid rgba(244, 114, 182, 0.35); border-radius: 8px; padding: 10px 12px; margin-bottom: 10px;">
                <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; margin-bottom:6px; flex-wrap:wrap;">
                    <span style="font-size: 0.78rem; font-weight: 800; color: ${ctxApUp.ldnColor};">
                        ${ctxApUp.ldnLabel} · UP [${ctxApUp.upCodigo}]
                    </span>
                    <button type="button" onclick="Swal.close(); window.navegarACircuitoApExternoUP('${art.articulo_id}')" style="background:rgba(244,114,182,0.18); border:1px solid ${ctxApUp.ldnColor}; color:${ctxApUp.ldnColor}; border-radius:4px; padding:2px 8px; font-size:0.69rem; font-weight:700; cursor:pointer;">
                        🏭 Ir a LDN ${ctxApUp.lineaNegocio}
                    </button>
                </div>
                <div style="background: rgba(0,0,0,0.25); border-radius: 6px; padding: 8px 10px;">
                    ${desgloseUpHtml}
                    <div style="border-top: 1px solid rgba(16,185,129,0.35); margin-top: 6px; padding-top: 6px; display:flex; justify-content:space-between; font-size:0.80rem; color:#a7f3d0;">
                        <span><strong>= COSTO BASE CIRCUITO UP (${kilosUnidad.toFixed(2)} kg, s/M.O.):</strong></span>
                        <strong>$${costoBaseSimuladoBulto.toLocaleString('es-AR', {minimumFractionDigits:2})}</strong>
                    </div>
                    <div style="font-size: 0.73rem; font-weight: 700; color: #38bdf8; margin-top: 6px; margin-bottom: 2px; display:flex; justify-content:space-between;">
                        <span>+ Mano de Obra Taller AP:</span>
                        <strong>+$${moPropiaVal.toLocaleString('es-AR', {minimumFractionDigits:2})}</strong>
                    </div>
                    <div style="border-top: 1px solid rgba(251,191,36,0.45); margin-top: 5px; padding-top: 6px; display:flex; justify-content:space-between; font-size:0.84rem; color:#fde68a;">
                        <span><strong>💰 = COSTO TOTAL OPERATIVO (Circuito UP + M.O.):</strong></span>
                        <strong>$${costoTotalOperativoConMo.toLocaleString('es-AR', {minimumFractionDigits:2})}</strong>
                    </div>
                </div>
            </div>
        `;
    } else if (esPack && art.pack_hijo_codigo) {
        const hijoObj = todos.find(a => (a.articulo_id || '').trim().toLowerCase() === skuHijoClean);
        const kilosHijo = parseFloat(hijoObj?.kilos_unidad) || 1;
        const packUnidades = parseInt(art.pack_unidades) || 10;

        const recHijo = recetasList.filter(r => (r.articulo_numero || '').trim().toLowerCase() === skuHijoClean);
        const recIdsHijo = recHijo.map(r => r.id);
        const ingRecHijo = recetaIngsList.filter(ri => recIdsHijo.includes(ri.receta_id));

        const alimHijo = ingRecHijo.filter(ri => {
            const iObj = ingredientesList.find(i => i.id === ri.ingrediente_id);
            return iObj && !iObj.es_insumo && iObj.unidad_medida !== 'Unidades';
        });
        const insHijo = ingRecHijo.filter(ri => {
            const iObj = ingredientesList.find(i => i.id === ri.ingrediente_id);
            return iObj && (iObj.es_insumo || iObj.unidad_medida === 'Unidades');
        });

        let costoMatPrimaUnitHijo = 0;
        const filasMatPrimaHijo = alimHijo.map(ri => {
            const iObj = ingredientesList.find(i => i.id === ri.ingrediente_id);
            const cant = parseFloat(ri.cantidad) || kilosHijo;
            const cKilo = window.obtenerContextoCostoIngrediente(ri.ingrediente_id).costoVivoSim;
            const sub = cant * cKilo;
            costoMatPrimaUnitHijo += sub;
            return `<div style="display:flex; justify-content:space-between; font-size:0.75rem; color:#cbd5e1; padding:2px 0;">
                <span>• [#${iObj?.id}] ${iObj?.nombre || 'Ingrediente'} (${cant} kg × $${cKilo.toLocaleString('es-AR', {minimumFractionDigits:2})}/kg)</span>
                <strong>$${sub.toLocaleString('es-AR', {minimumFractionDigits:2})}</strong>
            </div>`;
        }).join('');

        if (alimHijo.length === 0) {
            costoMatPrimaUnitHijo = parseFloat(hijoObj?.costo_base || 0);
        }

        let costoEmpaqueUnitHijo = 0;
        const filasEmpaqueHijo = insHijo.map(ri => {
            const iObj = ingredientesList.find(i => i.id === ri.ingrediente_id);
            const cant = parseFloat(ri.cantidad) || 1;
            const cUnit = parseFloat(iObj?.costo_patron || 0);
            const sub = cant * cUnit;
            costoEmpaqueUnitHijo += sub;
            return `<div style="display:flex; justify-content:space-between; font-size:0.75rem; color:#fde68a; padding:2px 0;">
                <span>• 📦 ${cant}x ${iObj?.nombre || 'Bolsa Hijo'} ($${cUnit.toLocaleString('es-AR', {minimumFractionDigits:2})} c/u)</span>
                <strong>$${sub.toLocaleString('es-AR', {minimumFractionDigits:2})}</strong>
            </div>`;
        }).join('');

        const laHijos = (master.articulosListas || []).filter(l => (l.articulo_numero || '').trim().toLowerCase() === skuHijoClean);
        const laHijo = (laArtPatron ? laHijos.find(l => l.lista_id === laArtPatron.lista_id) : null) || laHijos.find(l => l.es_patron) || laHijos[0];
        const moUnitHijo = (laHijo && laHijo.mano_obra_activa !== false) ? (parseFloat(laHijo.costo_tiempo) || 0) : 0;

        const costoTotalUnitHijo = costoMatPrimaUnitHijo + costoEmpaqueUnitHijo + moUnitHijo;
        const subtotalHijosPack = costoTotalUnitHijo * packUnidades;
        costoBaseSimuladoBulto = subtotalHijosPack + costoInsumosListaPropios;

        const filasEmpaquePackPadre = insumosListaPropios.map(ins => {
            const cant = parseFloat(ins.cantidad) || 1;
            const cUnit = parseFloat(ins.costo_unitario_capturado || ins.costo_unitario_en_vivo || 0);
            const sub = cant * cUnit;
            return `<div style="display:flex; justify-content:space-between; font-size:0.75rem; color:#e9d5ff; padding:2px 0;">
                <span>• 📦 ${cant}x ${ins.descripcion || 'Bolsa Contenedora Pack'} ($${cUnit.toLocaleString('es-AR', {minimumFractionDigits:2})} c/u)</span>
                <strong>$${sub.toLocaleString('es-AR', {minimumFractionDigits:2})}</strong>
            </div>`;
        }).join('');

        pasoAPasoHtml = `
            <div style="background: rgba(168, 85, 247, 0.1); border: 1px solid rgba(168, 85, 247, 0.35); border-radius: 8px; padding: 10px 12px; margin-bottom: 10px;">
                <div style="font-weight: 800; color: #e9d5ff; font-size: 0.80rem; margin-bottom: 6px; display:flex; justify-content:space-between;">
                    <span>🔗 ESTRUCTURA PADRE-HIJO (${packUnidades} unidades de [${art.pack_hijo_codigo}])</span>
                    <span>Peso Total: ${kilosUnidad.toFixed(2)} kg</span>
                </div>

                <div style="background: rgba(0,0,0,0.25); border-radius: 6px; padding: 8px 10px; margin-bottom: 8px;">
                    <div style="font-size: 0.74rem; font-weight: 700; color: #38bdf8; margin-bottom: 4px;">
                        PASO 1: Costo de 1 Unidad Hija [${art.pack_hijo_codigo}] (${kilosHijo} kg)
                    </div>
                    ${filasMatPrimaHijo || `<div style="font-size:0.74rem; color:#94a3b8;">Materia Prima Hijo: $${costoMatPrimaUnitHijo.toFixed(2)}</div>`}
                    ${filasEmpaqueHijo}
                    <div style="display:flex; justify-content:space-between; font-size:0.75rem; color:#38bdf8; padding:2px 0;">
                        <span>• ⏱️ Mano de Obra Fraccionamiento Hijo (Tiempo):</span>
                        <strong>$${moUnitHijo.toLocaleString('es-AR', {minimumFractionDigits:2})}</strong>
                    </div>
                    <div style="border-top: 1px dashed rgba(255,255,255,0.15); margin-top: 4px; padding-top: 4px; display:flex; justify-content:space-between; font-size:0.76rem; color:#f8fafc;">
                        <span><strong>= Costo Completo de 1 Hijo Terminado:</strong></span>
                        <strong style="color:#34d399;">$${costoTotalUnitHijo.toLocaleString('es-AR', {minimumFractionDigits:2})}</strong>
                    </div>
                </div>

                <div style="background: rgba(0,0,0,0.25); border-radius: 6px; padding: 8px 10px; margin-bottom: 8px;">
                    <div style="font-size: 0.74rem; font-weight: 700; color: #c084fc; margin-bottom: 4px;">
                        PASO 2: Multiplicación por ${packUnidades} Unidades + Empaque Propio del Pack Padre
                    </div>
                    <div style="display:flex; justify-content:space-between; font-size:0.75rem; color:#cbd5e1; padding:2px 0;">
                        <span>• ${packUnidades}x Unidades Hijas ($${costoTotalUnitHijo.toLocaleString('es-AR', {minimumFractionDigits:2})} × ${packUnidades}):</span>
                        <strong>$${subtotalHijosPack.toLocaleString('es-AR', {minimumFractionDigits:2})}</strong>
                    </div>
                    <div style="font-size:0.68rem; color:#94a3b8; padding-left:10px; margin-bottom:3px;">
                        (Incluye: Mat. Prima $${(costoMatPrimaUnitHijo * packUnidades).toLocaleString('es-AR', {minimumFractionDigits:2})} + Bolsas Hijos $${(costoEmpaqueUnitHijo * packUnidades).toLocaleString('es-AR', {minimumFractionDigits:2})} + M.O. Hijos $${(moUnitHijo * packUnidades).toLocaleString('es-AR', {minimumFractionDigits:2})})
                    </div>
                    ${filasEmpaquePackPadre || `<div style="font-size:0.72rem; color:#64748b;">• Sin bolsa contenedora adicional en el Pack Padre ($0,00)</div>`}
                    <div style="border-top: 1px solid rgba(168,85,247,0.4); margin-top: 5px; padding-top: 5px; display:flex; justify-content:space-between; font-size:0.82rem; color:#a7f3d0;">
                        <span><strong>= COSTO BASE TOTAL DEL PACK PADRE (${kilosUnidad.toFixed(2)} kg):</strong></span>
                        <strong>$${costoBaseSimuladoBulto.toLocaleString('es-AR', {minimumFractionDigits:2})}</strong>
                    </div>
                    <div style="display:flex; justify-content:space-between; font-size:0.72rem; color:#94a3b8; margin-top:2px;">
                        <span>Costo Base Equivalente por Kilo (costo_base_sobrescrito):</span>
                        <strong>$${(costoBaseSimuladoBulto / kilosUnidad).toLocaleString('es-AR', {minimumFractionDigits:2})}/kg</strong>
                    </div>
                </div>
            </div>
        `;
    } else {
        // Artículo con Receta Propia (Mono-ingrediente o Compuesto/Mix) o Bulto Directo
        const recIds = recPropias.map(r => r.id);
        const ingRec = recetaIngsList.filter(ri => recIds.includes(ri.receta_id));

        const alimRec = ingRec.filter(ri => {
            const iObj = ingredientesList.find(i => i.id === ri.ingrediente_id);
            return iObj && !iObj.es_insumo && iObj.unidad_medida !== 'Unidades';
        });
        const insRec = ingRec.filter(ri => {
            const iObj = ingredientesList.find(i => i.id === ri.ingrediente_id);
            return iObj && (iObj.es_insumo || iObj.unidad_medida === 'Unidades');
        });

        let subtotalMatPrima = 0;
        const filasAlim = alimRec.map(ri => {
            const iObj = ingredientesList.find(i => i.id === ri.ingrediente_id);
            const cant = parseFloat(ri.cantidad) || kilosUnidad;
            const cKilo = window.obtenerContextoCostoIngrediente(ri.ingrediente_id).costoVivoSim;
            const sub = cant * cKilo;
            subtotalMatPrima += sub;
            return `<div style="display:flex; justify-content:space-between; font-size:0.75rem; color:#cbd5e1; padding:2px 0;">
                <span>• [#${iObj?.id}] ${iObj?.nombre || 'Ingrediente'} (${cant} kg × $${cKilo.toLocaleString('es-AR', {minimumFractionDigits:2})}/kg)</span>
                <strong>$${sub.toLocaleString('es-AR', {minimumFractionDigits:2})}</strong>
            </div>`;
        }).join('');

        if (alimRec.length === 0 && insRec.length === 0) {
            subtotalMatPrima = parseFloat(art.costo_base) || 0;
        }

        let subtotalEmpaqueReceta = 0;
        const filasEmpaque = insRec.map(ri => {
            const iObj = ingredientesList.find(i => i.id === ri.ingrediente_id);
            const cant = parseFloat(ri.cantidad) || 1;
            const cUnit = parseFloat(iObj?.costo_patron || 0);
            const sub = cant * cUnit;
            subtotalEmpaqueReceta += sub;
            return `<div style="display:flex; justify-content:space-between; font-size:0.75rem; color:#fde68a; padding:2px 0;">
                <span>• 📦 [Receta] ${cant}x ${iObj?.nombre || 'Empaque'} ($${cUnit.toLocaleString('es-AR', {minimumFractionDigits:2})} c/u)</span>
                <strong>$${sub.toLocaleString('es-AR', {minimumFractionDigits:2})}</strong>
            </div>`;
        }).join('');

        // Si no tiene insumos en receta pero tiene en bunker_lista_insumos
        const empaqueListaExtra = subtotalEmpaqueReceta === 0 ? costoInsumosListaPropios : 0;
        const filasEmpaqueLista = subtotalEmpaqueReceta === 0 ? insumosListaPropios.map(ins => {
            const cant = parseFloat(ins.cantidad) || 1;
            const cUnit = parseFloat(ins.costo_unitario_capturado || ins.costo_unitario_en_vivo || 0);
            return `<div style="display:flex; justify-content:space-between; font-size:0.75rem; color:#fde68a; padding:2px 0;">
                <span>• 📦 [Lista] ${cant}x ${ins.descripcion || 'Empaque'} ($${cUnit.toLocaleString('es-AR', {minimumFractionDigits:2})} c/u)</span>
                <strong>$${(cant * cUnit).toLocaleString('es-AR', {minimumFractionDigits:2})}</strong>
            </div>`;
        }).join('') : '';

        costoBaseSimuladoBulto = subtotalMatPrima + subtotalEmpaqueReceta + empaqueListaExtra;
        const costoTotalOperativoConMo = costoBaseSimuladoBulto + moPropiaVal;

        pasoAPasoHtml = `
            <div style="background: rgba(16, 185, 129, 0.08); border: 1px solid rgba(16, 185, 129, 0.3); border-radius: 8px; padding: 10px 12px; margin-bottom: 10px;">
                <div style="font-weight: 800; color: #34d399; font-size: 0.80rem; margin-bottom: 6px; display:flex; justify-content:space-between;">
                    <span>🔬 COMPOSICIÓN DEL COSTO DE LA PRESENTACIÓN</span>
                    <span>Peso Bulto: ${kilosUnidad.toFixed(2)} kg</span>
                </div>
                <div style="background: rgba(0,0,0,0.25); border-radius: 6px; padding: 8px 10px;">
                    <div style="font-size: 0.73rem; font-weight: 700; color: #38bdf8; margin-bottom: 3px;">1. Materia Prima (Receta):</div>
                    ${filasAlim || `<div style="font-size:0.74rem; color:#cbd5e1;">• Costo Base Directo: $${subtotalMatPrima.toLocaleString('es-AR', {minimumFractionDigits:2})}</div>`}
                    
                    <div style="font-size: 0.73rem; font-weight: 700; color: #fbbf24; margin-top: 6px; margin-bottom: 3px;">2. Insumos de Empaque (Bolsas / Envases):</div>
                    ${filasEmpaque || filasEmpaqueLista || `<div style="font-size:0.73rem; color:#64748b;">• Sin insumos de empaque configurados ($0,00)</div>`}

                    <div style="border-top: 1px solid rgba(16,185,129,0.35); margin-top: 6px; padding-top: 6px; display:flex; justify-content:space-between; font-size:0.80rem; color:#a7f3d0;">
                        <span><strong>= COSTO BASE (Mat. Prima + Empaque, s/M.O.):</strong> <span style="font-size:0.68rem; color:#94a3b8; font-weight:400;">($${(costoBaseSimuladoBulto / kilosUnidad).toLocaleString('es-AR', {minimumFractionDigits:2})}/kg — base para el % Margen)</span></span>
                        <strong>$${costoBaseSimuladoBulto.toLocaleString('es-AR', {minimumFractionDigits:2})}</strong>
                    </div>

                    <div style="font-size: 0.73rem; font-weight: 700; color: #38bdf8; margin-top: 6px; margin-bottom: 2px; display:flex; justify-content:space-between;">
                        <span>3. Mano de Obra Operativa (Tiempo de Fraccionamiento):</span>
                        <strong>+$${moPropiaVal.toLocaleString('es-AR', {minimumFractionDigits:2})}</strong>
                    </div>

                    <div style="border-top: 1px solid rgba(251,191,36,0.45); margin-top: 5px; padding-top: 6px; display:flex; justify-content:space-between; font-size:0.84rem; color:#fde68a;">
                        <span><strong>💰 = COSTO TOTAL OPERATIVO (Mat. Prima + Empaque + M.O.):</strong> <span style="font-size:0.68rem; color:#94a3b8; font-weight:400;">($${(costoTotalOperativoConMo / kilosUnidad).toLocaleString('es-AR', {minimumFractionDigits:2})}/kg)</span></span>
                        <strong>$${costoTotalOperativoConMo.toLocaleString('es-AR', {minimumFractionDigits:2})}</strong>
                    </div>
                </div>
                ${packPadreContenedor ? `
                    <div style="margin-top: 8px; padding: 6px 10px; background: rgba(236, 72, 153, 0.12); border: 1px solid rgba(236, 72, 153, 0.35); border-radius: 6px; font-size: 0.73rem; color: #f472b6; display:flex; justify-content:space-between; align-items:center;">
                        <span>👶 <strong>Hijo de Pack Padre [${packPadreContenedor.articulo_id}]:</strong> Al armar el pack, se suma este Costo Base ($${costoBaseSimuladoBulto.toFixed(2)}) + M.O. ($${moPropiaVal.toFixed(2)}) = <strong>$${(costoBaseSimuladoBulto + moPropiaVal).toFixed(2)} c/u</strong></span>
                        <button type="button" onclick="window.abrirRadiografiaCostosArticulo('${packPadreContenedor.articulo_id}')" style="background:#ec4899; color:#fff; border:none; border-radius:4px; padding:2px 7px; font-size:0.68rem; font-weight:700; cursor:pointer;">Ver Pack Padre ➔</button>
                    </div>
                ` : ''}
            </div>
        `;
    }

    // Comparativa BD vs Simulado (respetando insumos propios de bunker_lista_insumos sin duplicarlos)
    const empaqueListaAplicadoInspector = esPack
        ? costoInsumosListaPropios
        : ((recPropias.length > 0 && recetaIngsList.some(ri => recPropias.some(r => r.id === ri.receta_id) && ingredientesList.some(i => i.id === ri.ingrediente_id && (i.es_insumo || i.unidad_medida === 'Unidades')))) ? 0 : costoInsumosListaPropios);
    const costoSinInsSimInspector = costoBaseSimuladoBulto - empaqueListaAplicadoInspector;
    let costoSinInsBDInspector = parseFloat(art.costo_base) || 0;
    if (laArtPatron && laArtPatron.costo_base_sobrescrito !== null && laArtPatron.costo_base_sobrescrito !== undefined && parseFloat(laArtPatron.costo_base_sobrescrito) > 0) {
        const costoBultoBD = parseFloat(laArtPatron.costo_base_sobrescrito) * kilosUnidad;
        if (Math.abs(costoSinInsSimInspector - costoBultoBD) < 0.05 || Math.abs(costoSinInsSimInspector - costoSinInsBDInspector) >= 0.05) {
            costoSinInsBDInspector = costoBultoBD;
        }
    }
    const costoOficialBD = costoSinInsBDInspector + empaqueListaAplicadoInspector;
    const estaSincronizado = Math.abs(costoBaseSimuladoBulto - costoOficialBD) < 0.05 && costoOficialBD > 0;

    // Tabla de las Listas de Precios (Usando los nombres oficiales de master.listasPrecios en PostgreSQL)
    const listasCatalogo = master.listasPrecios || [];
    const listasOrdenadas = [...laArts].sort((a, b) => {
        const lpA = listasCatalogo.find(lp => lp.id === a.lista_id);
        const lpB = listasCatalogo.find(lp => lp.id === b.lista_id);
        const ordenA = lpA?.orden ?? a.lista_id ?? 0;
        const ordenB = lpB?.orden ?? b.lista_id ?? 0;
        return ordenA - ordenB;
    });

    const filasListasHtml = listasOrdenadas.map(la => {
        const listaOficial = listasCatalogo.find(lp => lp.id === la.lista_id);
        const nombreLista = listaOficial?.nombre || la.lista_nombre || `Lista #${la.lista_id}`;
        const cascadaFila = typeof window.calcularCascadaArticuloLista === 'function'
            ? window.calcularCascadaArticuloLista(art.articulo_id, la.lista_id)
            : null;
        const baseFila = cascadaFila ? cascadaFila.costoNetoBulto : costoBaseSimuladoBulto;
        const margen = parseFloat(la.margen_ganancia || 0);
        const mo = (la.mano_obra_activa !== false) ? (parseFloat(la.costo_tiempo) || 0) : 0;
        const costoTotalConMoFila = baseFila + mo;
        const gananciaMargenPesos = baseFila * (margen / 100);
        const iva = parseFloat(la.iva || art.porcentaje_iva || 21);
        const modoIva = String(la.modo_iva || 'COMPLETO').toUpperCase();
        let ivaEf = iva;
        if (modoIva === 'MEDIO') ivaEf = iva / 2;
        else if (modoIva === 'SIN') ivaEf = 0;
        const netoSim = (baseFila * (1 + (margen / 100))) + mo;
        const finalSim = cascadaFila ? cascadaFila.precioFinalCalculado : (netoSim * (1 + (ivaEf / 100)));
        const finalBD = parseFloat(la.precio_final || 0);
        const okLista = Math.abs(finalSim - finalBD) < 0.5;

        return `
            <tr style="border-bottom: 1px solid rgba(255,255,255,0.07); font-size: 0.72rem;">
                <td style="padding: 5px 6px; font-weight: 700; color: #e2e8f0;">${nombreLista}</td>
                <td style="padding: 5px 6px; text-align: right; color: #a7f3d0;">$${baseFila.toLocaleString('es-AR', {minimumFractionDigits:2})}</td>
                <td style="padding: 5px 6px; text-align: right; color: #38bdf8;">+$${mo.toLocaleString('es-AR', {minimumFractionDigits:2})}</td>
                <td style="padding: 5px 6px; text-align: right; font-weight: 700; color: #fde68a;">$${costoTotalConMoFila.toLocaleString('es-AR', {minimumFractionDigits:2})}</td>
                <td style="padding: 5px 6px; text-align: right; color: #fcd34d;" title="+$${gananciaMargenPesos.toLocaleString('es-AR', {minimumFractionDigits:2})} (${margen.toFixed(1)}% sobre Costo Base $${baseFila.toLocaleString('es-AR', {minimumFractionDigits:2})})">+${margen.toFixed(1)}% <span style="font-size:0.65rem; color:#94a3b8;">(+$${gananciaMargenPesos.toFixed(0)})</span></td>
                <td style="padding: 5px 6px; text-align: right; color: #cbd5e1;">$${netoSim.toLocaleString('es-AR', {minimumFractionDigits:2})}</td>
                <td style="padding: 5px 6px; text-align: right; color: #94a3b8;">${ivaEf}%</td>
                <td style="padding: 5px 6px; text-align: right; font-weight: 800; color: #34d399;">$${finalSim.toLocaleString('es-AR', {minimumFractionDigits:2})}</td>
                <td style="padding: 5px 6px; text-align: right; color: ${okLista ? '#6ee7b7' : '#fbbf24'};">
                    $${finalBD.toLocaleString('es-AR', {minimumFractionDigits:2})} ${okLista ? '🟢' : '🟡'}
                </td>
            </tr>
        `;
    }).join('');

    Swal.fire({
        title: `📊 Finanzas y Costos: [${art.articulo_id}]`,
        html: `
            <div style="text-align: left; font-size: 0.82rem; color: #e2e8f0;">
                <div style="display:flex; justify-content:space-between; align-items:center; background:rgba(255,255,255,0.04); padding:8px 12px; border-radius:6px; margin-bottom:10px;">
                    <div>
                        <div style="font-weight:800; color:#f8fafc; font-size:0.90rem;">${art.descripcion_generada || art.descripcion}</div>
                        <div style="font-size:0.72rem; color:#94a3b8;">Código: <strong>${art.articulo_id}</strong> | Kilos por Bulto: <strong>${kilosUnidad} kg</strong></div>
                    </div>
                    <div style="text-align:right;">
                        ${estaSincronizado 
                            ? `<span style="background:rgba(16,185,129,0.2); border:1px solid #10b981; color:#34d399; padding:3px 8px; border-radius:5px; font-size:0.72rem; font-weight:800;">🟢 Base BD: $${costoOficialBD.toLocaleString('es-AR', {minimumFractionDigits:2})} | Total c/MO: $${(costoOficialBD + moPropiaVal).toLocaleString('es-AR', {minimumFractionDigits:2})}</span>`
                            : `<span style="background:rgba(245,158,11,0.2); border:1px solid #f59e0b; color:#fbbf24; padding:3px 8px; border-radius:5px; font-size:0.72rem; font-weight:800;">🟡 Simulado $${costoBaseSimuladoBulto.toFixed(2)} vs BD $${costoOficialBD.toFixed(2)}</span>`
                        }
                    </div>
                </div>

                ${pasoAPasoHtml}

                <div style="font-weight: 700; color: #38bdf8; font-size: 0.78rem; margin-bottom: 5px; display:flex; justify-content:space-between; align-items:center;">
                    <span>💰 Formación de Precios en Listas Comerciales:</span>
                    <span style="font-size:0.68rem; color:#94a3b8; font-weight:400;">Neto s/IVA = Costo Total c/MO + (% Margen sobre Costo Base)</span>
                </div>
                <div style="max-height: 220px; overflow-y: auto; border: 1px solid rgba(255,255,255,0.1); border-radius: 6px; background: rgba(0,0,0,0.25);">
                    <table style="width: 100%; border-collapse: collapse; text-align: left;">
                        <thead style="position: sticky; top: 0; background: #1e293b; color: #94a3b8; font-size: 0.67rem; border-bottom: 1px solid rgba(255,255,255,0.15);">
                            <tr>
                                <th style="padding: 5px 6px;">Lista</th>
                                <th style="padding: 5px 6px; text-align: right;">Costo Base</th>
                                <th style="padding: 5px 6px; text-align: right;">⏱️ +M.O.</th>
                                <th style="padding: 5px 6px; text-align: right; color:#fde68a;">= Total c/M.O.</th>
                                <th style="padding: 5px 6px; text-align: right;">+Margen (s/Base)</th>
                                <th style="padding: 5px 6px; text-align: right;">= Neto s/IVA</th>
                                <th style="padding: 5px 6px; text-align: right;">IVA</th>
                                <th style="padding: 5px 6px; text-align: right;">Final Simulado</th>
                                <th style="padding: 5px 6px; text-align: right;">Grabado en BD</th>
                            </tr>
                        </thead>
                        <tbody>
                            ${filasListasHtml || `<tr><td colspan="9" style="padding:10px; text-align:center; color:#64748b;">Sin listas de precios asociadas</td></tr>`}
                        </tbody>
                    </table>
                </div>
            </div>
        `,
        width: '840px',
        background: '#151e2e',
        color: '#f3f4f6',
        confirmButtonColor: '#38bdf8',
        confirmButtonText: 'Cerrar Inspector de Costos'
    });
};

window.sincronizarIngredienteDesdeArticulo = sincronizarIngredienteDesdeArticulo;

// =========================================================================
// PAQUETE 1.4: VÍNCULO PRIMARIO + "EN RESERVA" + REGULARIZACIÓN DE SALDO
// =========================================================================
window.contarParticipacionesActivasIngredientePizarra = function(ingredienteId) {
    const master = window.pizarraSimulacionMaster || {};
    const ingNum = Number(ingredienteId);
    if (!ingNum) return 0;

    const recetasSet = new Set();
    (master.recetaIngredientes || []).forEach(ri => {
        if (Number(ri.ingrediente_id) === ingNum) recetasSet.add(`R_${ri.receta_id}`);
    });
    const mixesSet = new Set();
    (master.composicionMix || []).forEach(cm => {
        if (Number(cm.ingrediente_id) === ingNum) mixesSet.add(`M_${cm.mix_id}`);
    });
    const upSet = new Set();
    (master.articulosProduccionExternaRelacion || []).forEach(u => {
        if (Number(u.ingrediente_espejo_id) === ingNum) upSet.add(`U_${u.id}`);
    });
    return recetasSet.size + mixesSet.size + upSet.size;
};

window.esVinculoPrimarioBultoIngrediente = function(bultoSku, ingredienteId) {
    const master = window.pizarraSimulacionMaster || {};
    const skuNorm = String(bultoSku || '').trim().toUpperCase();
    const ingNum = Number(ingredienteId);
    if (!skuNorm || !ingNum) return false;

    const links = Array.isArray(master.ingredienteBunkerLinks) ? master.ingredienteBunkerLinks : [];
    const hitLink = links.find(l => Number(l.ingrediente_id) === ingNum && String(l.bunker_articulo_id || '').trim().toUpperCase() === skuNorm);
    if (hitLink) return Boolean(hitLink.es_vinculo_costo_primario);

    const ing = (master.ingredientes || []).find(i => Number(i.id) === ingNum);
    if (ing && Array.isArray(ing.bunker_articulos)) {
        const hitBa = ing.bunker_articulos.find(b => String(b.codigo || b.articulo_id || '').trim().toUpperCase() === skuNorm);
        if (hitBa) return Boolean(hitBa.es_vinculo_costo_primario);
    }
    return false;
};

window.fijarVinculoPrimarioIngrediente = async function(ingredienteId, bultoSku) {
    try {
        Swal.fire({ title: 'Fijando vínculo primario...', allowOutsideClick: false, didOpen: () => Swal.showLoading() });
        const res = await fetch(`/api/produccion/ingredientes/${Number(ingredienteId)}/vinculo-primario`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ bunker_articulo_id: bultoSku || null })
        });
        const data = await res.json();
        if (!res.ok || !data.success) throw new Error(data.error || data.detalle || 'No se pudo fijar el vínculo primario.');

        if (typeof window.inicializarPizarra === 'function') {
            await window.inicializarPizarra(true);
        }
        Swal.fire({
            icon: 'success',
            title: '⭐ Vínculo Primario Fijado',
            text: `Ingrediente #${ingredienteId} quedó como vínculo primario de [${data.bunker_articulo_id}].`,
            timer: 1800,
            showConfirmButton: false,
            background: '#151e2e',
            color: '#f3f4f6'
        });
    } catch (err) {
        Swal.fire({ icon: 'error', title: 'Error', text: err.message, background: '#151e2e', color: '#f3f4f6' });
    }
};

window.abrirModalRegularizarSaldoIngrediente = async function(ingredienteId, bultoSkuPref = '') {
    const master = window.pizarraSimulacionMaster || {};
    const ing = (master.ingredientes || []).find(i => Number(i.id) === Number(ingredienteId));
    if (!ing) return;

    const stockActual = parseFloat(ing.stock_actual || 0);
    if (Math.abs(stockActual) < 0.0001) {
        Swal.fire({ icon: 'info', title: 'Saldo ya en 0', text: `[#${ing.id}] ${ing.nombre} ya tiene saldo 0 kg.`, background: '#151e2e', color: '#f3f4f6' });
        return;
    }

    const skuRef = String(bultoSkuPref || ing.articulo_vinculado_numero || '').trim().toUpperCase();
    const candidatos = (master.ingredientes || [])
        .filter(other => Number(other.id) !== Number(ing.id) && !other.es_insumo && other.rol_ingrediente !== 'PUENTE_ELABORADO')
        .map(other => {
            const primSameBulto = skuRef ? window.esVinculoPrimarioBultoIngrediente(skuRef, other.id) : false;
            const mismoBulto = skuRef && (
                String(other.articulo_vinculado_numero || '').trim().toUpperCase() === skuRef ||
                (Array.isArray(other.bunker_articulos) && other.bunker_articulos.some(b => String(b.codigo || '').trim().toUpperCase() === skuRef))
            );
            const parts = window.contarParticipacionesActivasIngredientePizarra(other.id);
            return { other, primSameBulto, mismoBulto, parts };
        })
        .sort((a, b) => {
            if (a.primSameBulto !== b.primSameBulto) return a.primSameBulto ? -1 : 1;
            if (a.mismoBulto !== b.mismoBulto) return a.mismoBulto ? -1 : 1;
            if ((a.parts > 0) !== (b.parts > 0)) return a.parts > 0 ? -1 : 1;
            return String(a.other.nombre || '').localeCompare(String(b.other.nombre || ''));
        });

    const optsDestino = candidatos.map(({ other, primSameBulto, mismoBulto, parts }, idx) => {
        const tag = primSameBulto ? '⭐ Primario del bulto' : (mismoBulto ? '🔗 Mismo bulto' : `${parts} rec.`);
        return `<option value="${other.id}" ${idx === 0 && (primSameBulto || mismoBulto) ? 'selected' : ''}>[#${other.id}] ${other.nombre} (${tag} · ${parseFloat(other.stock_actual || 0).toFixed(2)} kg)</option>`;
    }).join('');

    const puedeTraspasar = stockActual > 0 && candidatos.length > 0;
    const defaultModo = (stockActual > 0 && candidatos.some(c => c.primSameBulto || c.mismoBulto)) ? 'TRASPASAR_A_DESTINO' : 'AJUSTE_CERO';

    const { value: formVals } = await Swal.fire({
        title: `⚖️ Regularizar Saldo — #${ing.id} ${ing.nombre}`,
        width: '560px',
        background: '#151e2e',
        color: '#f3f4f6',
        html: `
            <div style="text-align:left; font-size:0.84rem; display:flex; flex-direction:column; gap:10px;">
                <div style="padding:8px 10px; border-radius:6px; background:rgba(15,23,42,0.75); border:1px solid #334155;">
                    Saldo actual en fábrica: <strong style="color:${stockActual > 0 ? '#34d399' : '#fca5a5'};">${stockActual.toFixed(2)} kg</strong>
                </div>
                <label style="display:flex; align-items:flex-start; gap:8px; cursor:pointer; padding:8px; border-radius:6px; border:1px solid #334155; background:rgba(30,41,59,0.5);">
                    <input type="radio" name="reg-saldo-modo" value="AJUSTE_CERO" ${defaultModo === 'AJUSTE_CERO' ? 'checked' : ''} style="margin-top:3px;">
                    <div>
                        <strong>Ajustar saldo a 0,00 kg (Ajuste de inventario)</strong>
                        <div style="font-size:0.75rem; color:#94a3b8;">Registra movimiento formal <code>ajuste</code> por ${(-stockActual).toFixed(2)} kg y deja el ingrediente en 0.</div>
                    </div>
                </label>
                <label style="display:flex; align-items:flex-start; gap:8px; cursor:${puedeTraspasar ? 'pointer' : 'not-allowed'}; opacity:${puedeTraspasar ? '1' : '0.45'}; padding:8px; border-radius:6px; border:1px solid #334155; background:rgba(30,41,59,0.5);">
                    <input type="radio" name="reg-saldo-modo" value="TRASPASAR_A_DESTINO" ${defaultModo === 'TRASPASAR_A_DESTINO' ? 'checked' : ''} ${puedeTraspasar ? '' : 'disabled'} style="margin-top:3px;">
                    <div style="width:100%;">
                        <strong>Traspasar ${stockActual.toFixed(2)} kg a ingrediente activo/primario</strong>
                        <div style="font-size:0.75rem; color:#94a3b8; margin-bottom:6px;">Registra egreso formal en #${ing.id} e ingreso en el ingrediente destino.</div>
                        <select id="reg-saldo-destino-select" ${puedeTraspasar ? '' : 'disabled'} style="width:100%; background:#0f172a; color:#f8fafc; border:1px solid #475569; border-radius:5px; padding:5px 8px; font-size:0.78rem;">
                            ${optsDestino}
                        </select>
                    </div>
                </label>
                <input id="reg-saldo-motivo-input" type="text" placeholder="Observación opcional (ej: unificación por calidad reemplazada)" style="width:100%; background:#0f172a; color:#f8fafc; border:1px solid #475569; border-radius:5px; padding:6px 9px; font-size:0.79rem;">
            </div>
        `,
        showCancelButton: true,
        confirmButtonText: '⚖️ Confirmar Regularización',
        cancelButtonText: 'Cancelar',
        confirmButtonColor: '#0284c7',
        preConfirm: () => {
            const modoSel = document.querySelector('input[name="reg-saldo-modo"]:checked')?.value || 'AJUSTE_CERO';
            const destSel = document.getElementById('reg-saldo-destino-select')?.value;
            const motSel = document.getElementById('reg-saldo-motivo-input')?.value || '';
            return {
                modo: modoSel,
                destino_ingrediente_id: modoSel === 'TRASPASAR_A_DESTINO' && destSel ? Number(destSel) : null,
                motivo: motSel.trim()
            };
        }
    });

    if (!formVals) return;

    try {
        Swal.fire({ title: 'Registrando movimiento...', allowOutsideClick: false, didOpen: () => Swal.showLoading() });
        const res = await fetch(`/api/produccion/ingredientes/${Number(ing.id)}/regularizar-saldo`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(formVals)
        });
        const resp = await res.json();
        if (!res.ok || !resp.success) throw new Error(resp.error || resp.detalle || 'No se pudo regularizar el saldo.');
        if (typeof window.inicializarPizarra === 'function') {
            await window.inicializarPizarra(true);
        }
        Swal.fire({
            icon: 'success',
            title: 'Saldo Regularizado',
            text: formVals.modo === 'TRASPASAR_A_DESTINO'
                ? `Se traspasaron ${stockActual.toFixed(2)} kg hacia el ingrediente #${formVals.destino_ingrediente_id} y [#${ing.id}] quedó en 0,00 kg.`
                : `[#${ing.id}] ${ing.nombre} quedó en 0,00 kg con movimiento formal registrado.`,
            timer: 2200,
            showConfirmButton: false,
            background: '#151e2e',
            color: '#f3f4f6'
        });
    } catch (err) {
        Swal.fire({ icon: 'error', title: 'Error al Regularizar Saldo', text: err.message, background: '#151e2e', color: '#f3f4f6' });
    }
};

window.conmutarModoAbastecimientoArticulo = async function(sku, modoDestino) {
    const skuNorm = String(sku || '').trim();
    const modoNorm = String(modoDestino || '').trim().toUpperCase();
    if (!skuNorm || !['COMPRA_DIRECTA', 'PRODUCCION_PROPIA', 'AUTO'].includes(modoNorm)) return;

    const esCompraDirecta = modoNorm === 'COMPRA_DIRECTA';
    const titulo = esCompraDirecta
        ? `¿Pasar [${skuNorm}] a Compra Directa?`
        : `¿Reactivar Producción Propia para [${skuNorm}]?`;
    const detalleHtml = esCompraDirecta
        ? `<div style="text-align:left; font-size:0.88rem; line-height:1.45; color:#e2e8f0;">
             <p style="margin-bottom:8px;">Se conmutará <strong>${skuNorm}</strong> al circuito <strong>[LDN 1] Directo</strong>:</p>
             <ul style="margin:0 0 8px 18px; padding:0;">
               <li>Su receta física permanece <strong>pausada (sin borrarse)</strong> y conserva los minutos de M.O. configurados.</li>
               <li>La Mano de Obra efectiva pasa a <strong>$0</strong> y se sincroniza <code>no_producido_por_lambda = true</code> en Depósito.</li>
               <li>Pasa a alimentar el ingrediente vinculado (para propagar solo a fracciones activas) sin modificar <strong>precios B2B vigentes</strong>.</li>
             </ul>
           </div>`
        : `<div style="text-align:left; font-size:0.88rem; line-height:1.45; color:#e2e8f0;">
             <p style="margin-bottom:8px;">Se reactivará <strong>${skuNorm}</strong> en <strong>[LDN 2] Transformados</strong>:</p>
             <ul style="margin:0 0 8px 18px; padding:0;">
               <li>Vuelve a costear desde su receta vigente + empaque y reactiva su Mano de Obra configurada.</li>
               <li>Sincroniza <code>no_producido_por_lambda = false</code> en Búnker y Depósito, dejando en standby cualquier auto-vínculo cíclico.</li>
               <li>Mantiene intactos los <strong>precios B2B vigentes</strong> hasta que decidas impactar cambios.</li>
             </ul>
           </div>`;

    const confirmRes = await Swal.fire({
        icon: 'question',
        title: titulo,
        html: detalleHtml,
        showCancelButton: true,
        confirmButtonText: esCompraDirecta ? '⇄ Pasar a Compra Directa' : '⇄ Activar Producción Propia',
        cancelButtonText: 'Cancelar',
        confirmButtonColor: esCompraDirecta ? '#d97706' : '#059669',
        background: '#151e2e',
        color: '#f3f4f6'
    });
    if (!confirmRes.isConfirmed) return;

    try {
        Swal.fire({
            title: 'Actualizando modo de abastecimiento...',
            allowOutsideClick: false,
            background: '#151e2e',
            color: '#f3f4f6',
            didOpen: () => Swal.showLoading()
        });
        const res = await fetch(`/api/produccion/articulos/${encodeURIComponent(skuNorm)}/modo-abastecimiento`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ modo_abastecimiento: modoNorm })
        });
        const resp = await res.json();
        if (!res.ok || !resp.ok) {
            throw new Error(resp.error || `HTTP ${res.status}`);
        }
        if (typeof window.inicializarPizarra === 'function') {
            await window.inicializarPizarra(true);
        }
        if (typeof window.refrescarRadarSilenciosoPizarra === 'function') {
            window.refrescarRadarSilenciosoPizarra();
        }
        Swal.fire({
            icon: 'success',
            title: esCompraDirecta ? 'Compra Directa activa' : 'Producción Propia activa',
            text: `${resp.articulo_id} opera ahora en ${resp.ldn_canonica?.tag || resp.modo_abastecimiento_efectivo}. Los precios B2B vigentes permanecen sin cambios.`,
            timer: 2400,
            showConfirmButton: false,
            background: '#151e2e',
            color: '#f3f4f6'
        });
    } catch (err) {
        Swal.fire({
            icon: 'error',
            title: 'No se pudo cambiar el modo',
            text: err.message,
            background: '#151e2e',
            color: '#f3f4f6'
        });
    }
};

