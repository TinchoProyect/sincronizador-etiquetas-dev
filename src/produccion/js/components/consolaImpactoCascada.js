(function () {
    'use strict';

    const LS_PISO_GANANCIA_KEY = 'lamda_piso_ganancia_real';

    function leerPisoGananciaInicial() {
        try {
            const raw = localStorage.getItem(LS_PISO_GANANCIA_KEY);
            const num = raw !== null && raw !== '' ? Number(raw) : NaN;
            if (Number.isFinite(num) && num >= 0) return num;
        } catch (_) {}
        return 500;
    }

    const TAB_ALIAS = {
        listas_activas: 'listas_activas',
        puerta_nodos: 'puerta_nodos',
        ofertas_nodos: 'puerta_nodos',
        catalogo_nodos: 'puerta_nodos',
        atencion_alertas: 'atencion_alertas',
        rentabilidad_coherencia: 'atencion_alertas',
        en_suspenso: 'atencion_alertas',
        auditoria_tecnica: 'auditoria_tecnica',
        secundario: 'auditoria_tecnica'
    };

    function normalizarTab(tabId) {
        return TAB_ALIAS[String(tabId || '').trim()] || 'listas_activas';
    }

    const STATE = {
        radarData: null,
        simulacionActual: null,
        tabActiva: 'listas_activas', // 'listas_activas' | 'puerta_nodos' | 'atencion_alertas' | 'auditoria_tecnica'
        subTabSecundaria: 'apagadas_b2b', // 'apagadas_b2b' | 'bunker_sin_exp' | 'ingredientes' | 'manuales'
        modo: 'RADAR', // 'RADAR' | 'DISPARADOR' | 'CRITERIOS'
        criteriosFiltro: 'TODOS',
        criteriosBusqueda: '',
        criteriosExpandidos: new Set(),
        tipoDisparador: 'INGREDIENTE', // 'INGREDIENTE' | 'ARTICULO_BUNKER'
        itemSeleccionado: null,
        calidadSeleccionadaId: null,
        adoptarCalibreSecundario: false,
        incluirManualesIds: new Set(),
        ldnsSeleccionadas: new Set(['LDN_1', 'LDN_2', 'LDN_3', 'LDN_4', 'LDN_5', 'LDN_6', 'LDN_8']),
        listasSeleccionadas: new Set(), // Solo Listas Mayoristas B2B (canal_comercial !== 'NODOS')
        listasInicializadas: false,
        // Prudencia comercial: Puerta de Nodos SIEMPRE apagada por defecto
        incluirCanalNodos: false,
        nodosSeleccionados: new Set(),
        nodosExpandidos: new Set(),
        incluirApagadasAlAplicar: false,
        pisoGananciaReal: leerPisoGananciaInicial(),
        filtroListaB2BId: '',
        filtroBusquedaArticulo: '',
        skusFiltroExplicito: null,
        etiquetaFiltroExplicito: '',
        mostrarMicroDiferencias: false,
        skusExcluidos: new Set(),
        skusExpandidos: new Set(),
        cargando: false
    };

    const LDN_LABELS = [
        { key: 'LDN_1', corto: 'LDN 1', label: 'LDN 1 · Bulto Directo' },
        { key: 'LDN_2', corto: 'LDN 2', label: 'LDN 2 · Fraccionados' },
        { key: 'LDN_3', corto: 'LDN 3', label: 'LDN 3 · Mixes' },
        { key: 'LDN_4', corto: 'LDN 4', label: 'LDN 4 · Tostaderos' },
        { key: 'LDN_5', corto: 'LDN 5', label: 'LDN 5 · Barritas' },
        { key: 'LDN_6', corto: 'LDN 6', label: 'LDN 6 · Granolas' },
        { key: 'LDN_8', corto: 'LDN 8', label: 'LDN 8 · Combos' }
    ];

    const LDN_BADGE_MAP = {
        LDN_1: 'LDN 1',
        LDN_2: 'LDN 2',
        LDN_3: 'LDN 3',
        LDN_4: 'LDN 4',
        LDN_5: 'LDN 5',
        LDN_6: 'LDN 6',
        LDN_8: 'LDN 8'
    };

    function fmtMoney(n) {
        const val = Number(n || 0);
        return '$' + val.toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    }

    function fmtMoney0(n) {
        const val = Number(n || 0);
        return '$' + Math.round(val).toLocaleString('es-AR');
    }

    function fmtDiff(n) {
        const val = Number(n || 0);
        return (val >= 0 ? '+' : '') + fmtMoney(val);
    }

    function fmtPct(n) {
        const val = Number(n || 0);
        return (val > 0 ? '+' : '') + val.toFixed(1) + '%';
    }

    function esc(s) {
        return String(s ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function normSkuJs(s) {
        return String(s || '').trim().toUpperCase();
    }

    function esModoFoco() {
        return STATE.skusFiltroExplicito instanceof Set && STATE.skusFiltroExplicito.size > 0;
    }

    function pasaFiltroFocoSku(sku) {
        if (!esModoFoco()) return true;
        return STATE.skusFiltroExplicito.has(normSkuJs(sku));
    }

    function obtenerIngredientesVisiblesFoco(sim) {
        const c = sim?.cambios || {};
        const todos = c.ingredientes || [];
        if (!esModoFoco()) return todos;
        const ingIdsFoco = new Set();
        for (const r of (c.listas_b2b || [])) {
            if (pasaFiltroFocoSku(r.articulo_numero) && Number(r.origen_ingrediente_id) > 0) ingIdsFoco.add(Number(r.origen_ingrediente_id));
        }
        for (const a of (c.articulos || [])) {
            if (pasaFiltroFocoSku(a.articulo_id) && Number(a.origen_ingrediente_id) > 0) ingIdsFoco.add(Number(a.origen_ingrediente_id));
        }
        for (const pn of (sim?.puerta_nodos_estado?.por_nodo || [])) {
            for (const ofe of (pn.ofertas || [])) {
                if (pasaFiltroFocoSku(ofe.sku_nodo) && Number(ofe.origen_ingrediente_id) > 0) ingIdsFoco.add(Number(ofe.origen_ingrediente_id));
            }
        }
        return todos.filter(i => ingIdsFoco.has(Number(i.ingrediente_id)));
    }

    function resolveLamdaUrl(localUrl) {
        if (typeof window.LAMDA_RESOLVE_URL === 'function') {
            return window.LAMDA_RESOLVE_URL(localUrl);
        }
        return localUrl;
    }

    function buildUrlFinanzasBunker(sku, listaId = null) {
        const q = `sku=${encodeURIComponent(String(sku || '').trim())}&abrir=precios`
            + (listaId ? `&lista_id=${encodeURIComponent(String(listaId))}` : '');
        return resolveLamdaUrl(`http://localhost:3005/pages/listado-bunker.html?${q}`);
    }

    function buildUrlFichaBunker(sku) {
        return resolveLamdaUrl(`http://localhost:3005/pages/bunker.html?edit=${encodeURIComponent(String(sku || '').trim())}`);
    }

    function buildUrlIngrediente(ingId, nombre = '') {
        const q = `ingrediente_id=${encodeURIComponent(String(ingId))}`
            + (nombre ? `&buscar=${encodeURIComponent(String(nombre).trim())}` : '');
        return resolveLamdaUrl(`http://localhost:3002/pages/ingredientes.html?${q}`);
    }

    function renderAccesosDirectos({ sku = '', listaId = null, tieneReceta = false, ingredienteId = null, ingredienteNombre = '', compacto = false } = {}) {
        const skuClean = String(sku || '').trim();
        const esMixVirtual = /^MIX-\d+$/i.test(skuClean);
        const ingNum = Number(ingredienteId || 0);
        const pad = compacto ? 'padding:3px 7px;font-size:0.70rem;' : 'padding:4px 9px;font-size:0.73rem;';
        const baseCss = `${pad}display:inline-flex;align-items:center;gap:4px;border-radius:6px;text-decoration:none;font-weight:700;white-space:nowrap;`;
        const links = [];

        if (skuClean && !esMixVirtual) {
            links.push(
                `<a href="${esc(buildUrlFinanzasBunker(skuClean, listaId))}" target="_blank" rel="noopener" style="${baseCss}background:rgba(16,185,129,0.14);border:1px solid rgba(16,185,129,0.38);color:#6ee7b7;">💰 Finanzas Búnker</a>`
            );
            links.push(
                `<a href="${esc(buildUrlFichaBunker(skuClean))}" target="_blank" rel="noopener" style="${baseCss}background:rgba(56,189,248,0.12);border:1px solid rgba(56,189,248,0.35);color:#bae6fd;">${tieneReceta ? '🧪 Receta / Ficha' : '📋 Ficha'}</a>`
            );
        }
        if (ingNum > 0) {
            links.push(
                `<a href="${esc(buildUrlIngrediente(ingNum, ingredienteNombre))}" target="_blank" rel="noopener" style="${baseCss}background:rgba(245,158,11,0.14);border:1px solid rgba(245,158,11,0.38);color:#fde68a;">🌾 Ingrediente #${ingNum}</a>`
            );
            if (typeof window.abrirModalCriterioCostoIngrediente === 'function') {
                links.push(
                    `<button type="button" onclick="window._consolaCascadaAbrirCriterioIng(${ingNum})" style="${baseCss}background:rgba(56,189,248,0.12);border:1px solid rgba(56,189,248,0.38);color:#bae6fd;cursor:pointer;">⚖️ Criterio de costo</button>`
                );
            }
        }
        if (links.length === 0) return '';
        return `<div style="display:flex;flex-wrap:wrap;gap:5px;align-items:center;">${links.join('')}</div>`;
    }

    function obtenerListasMayoristas() {
        const all = STATE.radarData?.selectores?.listas || [];
        return all.filter(l => String(l.canal_comercial || 'MAYORISTA').toUpperCase() !== 'NODOS');
    }

    function obtenerPuertaNodos(sim) {
        const src = sim?.puerta_nodos_estado || STATE.radarData?.puerta_nodos_estado;
        if (!src) {
            return {
                total_nodos_activos: 0,
                nodos_con_pendientes: 0,
                total_ofertas_pendientes: 0,
                total_skus_pendientes: 0,
                variacion_pct_promedio: 0,
                por_nodo: []
            };
        }
        if (!esModoFoco()) return src;
        // En modo foco, filtrar las ofertas de cada nodo solo a los SKUs enfocados
        const skusSet = new Set();
        let totOf = 0;
        let sumPct = 0;
        let conPend = 0;
        const porNodo = (src.por_nodo || []).map(n => {
            const ofs = (n.ofertas || []).filter(o => pasaFiltroFocoSku(o.sku_nodo));
            if (ofs.length > 0) conPend += 1;
            let sPct = 0;
            let maxAbs = 0;
            let suben = 0;
            let bajan = 0;
            ofs.forEach(o => {
                skusSet.add(normSkuJs(o.sku_nodo));
                totOf += 1;
                sPct += Number(o.diff_vecino_pct || 0);
                sumPct += Number(o.diff_vecino_pct || 0);
                if (Math.abs(o.diff_vecino_pct || 0) > Math.abs(maxAbs)) maxAbs = Number(o.diff_vecino_pct || 0);
                if (Number(o.diff_vecino || 0) > 1) suben += 1;
                else if (Number(o.diff_vecino || 0) < -1) bajan += 1;
            });
            return {
                ...n,
                ofertas: ofs,
                ofertas_pendientes: ofs.length,
                ofertas_suben: suben,
                ofertas_bajan: bajan,
                variacion_pct_promedio: ofs.length > 0 ? Number((sPct / ofs.length).toFixed(1)) : 0,
                variacion_pct_max: Number(maxAbs.toFixed(1)),
                al_dia: ofs.length === 0
            };
        });
        return {
            total_nodos_activos: porNodo.length,
            nodos_con_pendientes: conPend,
            total_ofertas_pendientes: totOf,
            total_skus_pendientes: skusSet.size,
            variacion_pct_promedio: totOf > 0 ? Number((sumPct / totOf).toFixed(1)) : 0,
            por_nodo: porNodo
        };
    }

    function sincronizarSimulacionDesdeRadar(radar) {
        if (!radar) return null;
        return {
            ok: true,
            piso_ganancia_real: radar.piso_ganancia_real ?? STATE.pisoGananciaReal,
            cambios: radar.divergencias || {},
            resumen: radar.resumen || {},
            resumen_ejecutivo: radar.resumen_ejecutivo || null,
            puerta_nodos_estado: radar.puerta_nodos_estado || null,
            calibres_secundarios_omitidos: [],
            alertas_costo_cero: radar.alertas_costo_cero || [],
            alertas_ganancia_baja: radar.alertas_ganancia_baja || [],
            alertas_en_suspenso: radar.alertas_en_suspenso || [],
            alertas_nodos_en_suspenso: radar.alertas_nodos_en_suspenso || [],
            alertas_mano_obra: radar.alertas_mano_obra || [],
            alertas_referencia_bulto_ingrediente: radar.alertas_referencia_bulto_ingrediente || [],
            criterios_activos: radar.criterios_activos || [],
            criterios_para_revisar: radar.criterios_para_revisar || [],
            inconsistencias_estructurales: radar.inconsistencias_estructurales || []
        };
    }

    function renderCeldaArticulo(descripcion, sku, ldn, extraBadgesHtml = '') {
        const nom = String(descripcion || '').trim() || String(sku || '-');
        const cod = String(sku || '').trim();
        const ldnTxt = LDN_BADGE_MAP[ldn] || (ldn ? String(ldn).replace('_', ' ') : '');
        return `
          <div style="display:flex;flex-direction:column;gap:2px;">
            <strong style="color:#f8fafc;font-size:0.83rem;line-height:1.25;">${esc(nom)}</strong>
            <div style="display:flex;align-items:center;gap:5px;flex-wrap:wrap;">
              ${cod ? `<span style="font-family:monospace;font-size:0.69rem;padding:1px 6px;border-radius:4px;background:#1e293b;color:#cbd5e1;">${esc(cod)}</span>` : ''}
              ${ldnTxt ? `<span style="font-size:0.67rem;padding:1px 6px;border-radius:4px;background:rgba(56,189,248,0.12);color:#93c5fd;font-weight:700;">${esc(ldnTxt)}</span>` : ''}
              ${extraBadgesHtml || ''}
            </div>
          </div>
        `;
    }

    function calcularResumenMayorista(sim, soloDisponibles = true) {
        const todas = (sim?.cambios?.listas_b2b || []).filter(r => {
            if (!pasaFiltroFocoSku(r.articulo_numero)) return false;
            if (String(r.canal_comercial || 'MAYORISTA').toUpperCase() === 'NODOS') return false;
            return soloDisponibles ? r.disponible === true : r.disponible !== true;
        });
        const microOcultas = todas.filter(r => Math.abs(Number(r.diff_precio || 0)) <= 1.0).length;
        const visibles = STATE.mostrarMicroDiferencias
            ? todas
            : todas.filter(r => Math.abs(Number(r.diff_precio || 0)) > 1.0);
        return { todas, visibles, microOcultas };
    }

    function agruparListasPorArticulo(filas) {
        const mapa = new Map();
        for (const r of filas) {
            const skuKey = normSkuJs(r.articulo_numero);
            if (!skuKey) continue;
            if (!mapa.has(skuKey)) {
                mapa.set(skuKey, {
                    sku_key: skuKey,
                    sku: r.articulo_numero,
                    descripcion_generada: r.descripcion_generada || r.articulo_numero,
                    ldn: r.ldn || '',
                    tiene_receta: Boolean(r.tiene_receta),
                    origen_ingrediente_id: r.origen_ingrediente_id || null,
                    origen_ingrediente_nombre: r.origen_ingrediente_nombre || null,
                    origen_costo_detalle: r.origen_costo_detalle || null,
                    items: []
                });
            }
            const g = mapa.get(skuKey);
            if (!g.origen_ingrediente_id && r.origen_ingrediente_id) {
                g.origen_ingrediente_id = r.origen_ingrediente_id;
                g.origen_ingrediente_nombre = r.origen_ingrediente_nombre || null;
            }
            if (!g.origen_costo_detalle && r.origen_costo_detalle) {
                g.origen_costo_detalle = r.origen_costo_detalle;
            }
            if (r.tiene_receta) g.tiene_receta = true;
            g.items.push(r);
        }
        return Array.from(mapa.values());
    }

    function pasaFiltroTextoGrupo(textoBase, sku, ldn, extra = '') {
        if (STATE.skusFiltroExplicito instanceof Set && STATE.skusFiltroExplicito.size > 0) {
            if (!STATE.skusFiltroExplicito.has(normSkuJs(sku))) return false;
        }
        const queryRaw = String(STATE.filtroBusquedaArticulo || '').trim();
        if (!queryRaw) return true;
        const idxSku = STATE.radarData?.indice_busqueda_sku;
        const corpusSku = (idxSku && sku) ? (idxSku[normSkuJs(sku)] || '') : '';
        const bolsa = `${corpusSku} ${textoBase || ''} ${sku || ''} ${ldn || ''} ${extra || ''}`;
        if (window.LamdaBusqueda && typeof window.LamdaBusqueda.cumpleBusquedaLamda === 'function') {
            return window.LamdaBusqueda.cumpleBusquedaLamda(bolsa, queryRaw);
        }
        const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
        const tokens = norm(queryRaw).split(/\s+/).filter(Boolean);
        if (tokens.length === 0) return true;
        const bolsaNorm = norm(bolsa);
        return tokens.every(t => bolsaNorm.includes(t));
    }

    function obtenerSkusUnicosVisibles(sim) {
        const c = sim?.cambios || {};
        const set = new Set();
        const { visibles: actVis } = calcularResumenMayorista(sim, true);
        actVis.forEach(r => set.add(normSkuJs(r.articulo_numero)));
        if (STATE.tabActiva === 'auditoria_tecnica') {
            const { visibles: apaVis } = calcularResumenMayorista(sim, false);
            apaVis.forEach(r => set.add(normSkuJs(r.articulo_numero)));
        }
        const pn = obtenerPuertaNodos(sim);
        (pn.por_nodo || []).forEach(n => (n.ofertas || []).forEach(o => set.add(normSkuJs(o.sku_nodo))));
        (c.articulos || []).forEach(r => { if (pasaFiltroFocoSku(r.articulo_id)) set.add(normSkuJs(r.articulo_id)); });
        return set;
    }

    function actualizarBadgeHeader(radar) {
        const btn = document.getElementById('btn-radar-costos-header');
        const badge = document.getElementById('radar-costos-badge');
        const icono = document.getElementById('radar-costos-icono');
        const suspPill = document.getElementById('radar-suspenso-pill');
        if (!btn || !badge) return;

        const rej = radar?.resumen_ejecutivo || {};
        const skusB2B = Number(rej.skus_b2b_activos ?? 0);
        const nodosPend = Number(rej.nodos_con_pendientes ?? radar?.puerta_nodos_estado?.nodos_con_pendientes ?? 0);
        const ofertasNodosPend = Number(rej.ofertas_nodos_pendientes ?? radar?.puerta_nodos_estado?.total_ofertas_pendientes ?? 0);
        const varNodosPct = Number(rej.variacion_nodos_pct_promedio ?? radar?.puerta_nodos_estado?.variacion_pct_promedio ?? 0);
        const refBultos = Number(rej.alertas_referencia_bulto_count ?? radar?.alertas_referencia_bulto_ingrediente?.length ?? 0);
        const enSuspensoActivas = Number(rej.en_suspenso_activas ?? radar?.alertas_en_suspenso?.length ?? 0);
        const enSuspensoNodos = Number(rej.en_suspenso_nodos_activas ?? radar?.alertas_nodos_en_suspenso?.length ?? 0);

        if (skusB2B > 0) {
            if (icono) icono.textContent = '📡';
            badge.textContent = String(skusB2B);
            badge.style.background = '#ef4444';
            badge.style.color = '#ffffff';
            btn.style.borderColor = 'rgba(239,68,68,0.6)';
            btn.title = `${skusB2B} artículo(s) pendiente(s) en Listas Mayoristas`
                + (nodosPend > 0 ? ` · Acumulado en Puerta de Nodos: ${nodosPend} nodo(s) (${ofertasNodosPend} ofertas, prom. ${fmtPct(varNodosPct)})` : '')
                + (refBultos > 0 ? ` · ${refBultos} bulto(s) de referencia difieren del ingrediente` : '');
        } else if (nodosPend > 0) {
            if (icono) icono.textContent = '🏘️';
            badge.textContent = `${nodosPend}N`;
            badge.style.background = '#0284c7';
            badge.style.color = '#f0f9ff';
            btn.style.borderColor = 'rgba(56,189,248,0.55)';
            btn.title = `Mayoristas al día · Acumulado en Puerta de Nodos: ${nodosPend} nodo(s) (${ofertasNodosPend} ofertas, prom. ${fmtPct(varNodosPct)})`;
        } else {
            if (icono) icono.textContent = '🟢';
            badge.textContent = '0';
            badge.style.background = '#10b981';
            badge.style.color = '#062e22';
            btn.style.borderColor = 'rgba(16,185,129,0.5)';
            const notas = [];
            if (refBultos > 0) notas.push(`${refBultos} bulto(s) de referencia por revisar`);
            if (enSuspensoActivas > 0) notas.push(`${enSuspensoActivas} En Suspenso`);
            btn.title = notas.length > 0
                ? `Listas y Nodos al día · ${notas.join(' · ')}`
                : 'Precios al día en Mayoristas y Nodos';
        }

        if (suspPill) {
            if (enSuspensoActivas > 0) {
                suspPill.style.display = 'inline-flex';
                suspPill.textContent = `🚫 ${enSuspensoActivas}`;
                suspPill.title = `${enSuspensoActivas} oferta(s) activas En Suspenso${enSuspensoNodos > 0 ? ` (${enSuspensoNodos} Canal Nodos)` : ''}. Hacé clic para revisar.`;
            } else {
                suspPill.style.display = 'none';
                suspPill.textContent = '';
                suspPill.title = '';
            }
        }
    }

    async function cargarRadarEnSegundoPlano() {
        try {
            const url = `/api/produccion/costos-grafo/radar?piso_ganancia_real=${encodeURIComponent(STATE.pisoGananciaReal)}`;
            const resp = await fetch(url);
            if (!resp.ok) return null;
            const data = await resp.json();
            STATE.radarData = data;
            window.pizarraRadarOficial = data;
            if (typeof window.construirIndiceVeredictoRadarPizarra === 'function') {
                window.construirIndiceVeredictoRadarPizarra(data);
            }
            if (window.pizarraSimulacionMaster && typeof window.auditarIncidenciaLineasNegocio === 'function') {
                window.auditarIncidenciaLineasNegocio(window.articuloSeleccionadoId, window.ingredienteSeleccionadoId);
            }
            if (!STATE.listasInicializadas && Array.isArray(data?.selectores?.listas)) {
                STATE.listasSeleccionadas.clear();
                obtenerListasMayoristas().forEach(l => STATE.listasSeleccionadas.add(Number(l.id)));
                STATE.listasInicializadas = true;
            }
            actualizarBadgeHeader(data);
            return data;
        } catch (err) {
            console.warn('⚠️ [ConsolaCascada] Error consultando Radar:', err.message);
            return null;
        }
    }

    function asegurarModalDom() {
        if (!document.getElementById('style-consola-cascada-swal-zindex')) {
            const stSwal = document.createElement('style');
            stSwal.id = 'style-consola-cascada-swal-zindex';
            stSwal.textContent = '.swal2-container { z-index: 25000 !important; }';
            document.head.appendChild(stSwal);
        }
        let modal = document.getElementById('modal-consola-cascada');
        if (modal) return modal;

        modal = document.createElement('div');
        modal.id = 'modal-consola-cascada';
        modal.style.cssText = [
            'display:none', 'position:fixed', 'inset:0', 'z-index:9000',
            'background:rgba(2,6,23,0.82)', 'backdrop-filter:blur(4px)',
            'padding:18px', 'overflow-y:auto', 'font-family:inherit'
        ].join(';');
        modal.innerHTML = `
          <div style="max-width:1180px;margin:0 auto;background:#0f172a;border:1px solid #334155;border-radius:16px;color:#f8fafc;box-shadow:0 24px 60px rgba(0,0,0,0.55);overflow:hidden;">
            <div style="display:flex;justify-content:space-between;align-items:center;padding:16px 22px;background:#111c32;border-bottom:1px solid #1e293b;gap:12px;flex-wrap:wrap;">
              <div>
                <h2 style="margin:0;font-size:1.10rem;font-weight:800;letter-spacing:-0.01em;">
                  Radar de Costos y Actualización de Precios
                </h2>
                <div style="font-size:0.78rem;color:#94a3b8;margin-top:2px;">
                  Control por canal: actualizá Mayoristas y decidí qué Nodos abrir cuando corresponda
                </div>
              </div>
              <button type="button" onclick="window.cerrarConsolaImpactoCascada()" style="background:#1e293b;color:#e2e8f0;border:1px solid #334155;border-radius:8px;padding:7px 14px;cursor:pointer;font-weight:700;font-size:0.82rem;">✕ Cerrar</button>
            </div>
            <div id="consola-cascada-body" style="padding:18px 22px;"></div>
          </div>
        `;
        document.body.appendChild(modal);
        return modal;
    }

    function obtenerSelectores() {
        return STATE.radarData?.selectores || { ingredientes: [], articulos_bunker: [], listas: [], nodos: [] };
    }

    function filtrarItemsBusqueda(termRaw) {
        const selectores = obtenerSelectores();
        const queryRaw = String(termRaw || '').trim();
        const idxSku = STATE.radarData?.indice_busqueda_sku;
        const lista = STATE.tipoDisparador === 'INGREDIENTE'
            ? (selectores.ingredientes || [])
            : (selectores.articulos_bunker || []);
        const filtrados = !queryRaw
            ? lista
            : lista.filter(it => {
                const corpus = STATE.tipoDisparador === 'INGREDIENTE'
                    ? `[${it.id}] ${it.codigo || ''} ${it.nombre} ${it.rol_ingrediente || ''} ${it.texto_busqueda || ''}`
                    : `${it.texto_busqueda || (idxSku && idxSku[normSkuJs(it.articulo_id)]) || ''} ${it.nombre || ''} ${it.articulo_id || ''}`;
                if (window.LamdaBusqueda && typeof window.LamdaBusqueda.cumpleBusquedaLamda === 'function') {
                    return window.LamdaBusqueda.cumpleBusquedaLamda(corpus, queryRaw);
                }
                const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
                const tokens = norm(queryRaw).split(/\s+/).filter(Boolean);
                const hay = norm(corpus);
                return tokens.every(t => hay.includes(t));
            });
        return filtrados.slice(0, 40);
    }

    function renderBloqueOrigenCostoDetalle(g) {
        const od = g?.origen_costo_detalle || g?.items?.find(it => it.origen_costo_detalle)?.origen_costo_detalle || null;
        if (!od) return '';

        const pct = od.diff_costo_pct;
        const tienePct = pct !== null && pct !== undefined && Number.isFinite(Number(pct));
        const pctNum = tienePct ? Number(pct) : 0;
        const sube = pctNum >= 0;
        const badgePct = tienePct
            ? `<span style="padding:1px 6px;border-radius:4px;font-weight:700;font-size:0.71rem;background:${sube ? 'rgba(239,68,68,0.16)' : 'rgba(16,185,129,0.16)'};color:${sube ? '#fca5a5' : '#6ee7b7'};border:1px solid ${sube ? 'rgba(239,68,68,0.35)' : 'rgba(16,185,129,0.35)'};">${sube ? '+' : ''}${pctNum.toFixed(1)}%</span>`
            : '';

        const icono = od.tipo === 'PACK' ? '📦'
            : od.tipo === 'COMBO' ? '🎁'
                : od.tipo === 'RECETA' ? '🧪'
                    : '📄';

        const badgeDescalce = od.descalce_kilos
            ? `<span style="padding:1px 7px;border-radius:4px;font-weight:700;font-size:0.71rem;background:rgba(239,68,68,0.20);color:#fecaca;border:1px solid rgba(239,68,68,0.50);white-space:nowrap;">⚠️ Receta suma ${Number(od.kilos_receta_mp || 0).toFixed(2)} kg vs ficha ${Number(od.kilos_ficha || 0).toFixed(2)} kg</span>`
            : '';

        const badgeStockCrit = od.ingrediente_alerta_stock_corta
            ? `<span style="padding:1px 7px;border-radius:4px;font-weight:700;font-size:0.71rem;background:rgba(245,158,11,0.18);color:#fde68a;border:1px solid rgba(245,158,11,0.45);white-space:nowrap;">${esc(od.ingrediente_alerta_stock_corta)}</span>`
            : '';

        return `
          <div style="margin-bottom:8px;padding:8px 10px;border-radius:7px;background:#111c33;border:1px solid #263449;font-size:0.75rem;line-height:1.45;display:flex;flex-direction:column;gap:3px;">
            <div style="display:flex;align-items:center;gap:7px;flex-wrap:wrap;color:#cbd5e1;">
              <strong style="color:#94a3b8;">Costo base:</strong>
              <span>${fmtMoney(od.costo_bulto_actual_lista)}</span>
              <span style="color:#64748b;">→</span>
              <strong style="color:#f8fafc;">${fmtMoney(od.costo_bulto_nuevo)}</strong>
              <span style="color:#64748b;">(${fmtMoney(od.costo_kg_actual_lista)}/kg → ${fmtMoney(od.costo_kg_nuevo)}/kg)</span>
              ${badgePct}
            </div>
            <div style="display:flex;align-items:center;gap:7px;flex-wrap:wrap;color:#93c5fd;">
              <span>${icono} <strong style="color:#e2e8f0;">Origen:</strong> ${esc(od.formula_resumen || '-')}</span>
              ${badgeDescalce}
              ${badgeStockCrit}
            </div>
          </div>
        `;
    }

    function renderTablaB2BAgrupada(sim, soloDisponibles) {
        const { visibles, microOcultas } = calcularResumenMayorista(sim, soloDisponibles);
        let filasFiltradas = visibles;
        if (STATE.filtroListaB2BId) {
            const lidTarget = Number(STATE.filtroListaB2BId);
            filasFiltradas = filasFiltradas.filter(r => Number(r.lista_id) === lidTarget);
        }
        const grupos = agruparListasPorArticulo(filasFiltradas).filter(g =>
            pasaFiltroTextoGrupo(g.descripcion_generada, g.sku, g.ldn)
        );

        const infoMicroEl = document.getElementById('radar-b2b-micro-info');
        if (infoMicroEl) {
            infoMicroEl.textContent = microOcultas > 0
                ? `(${microOcultas} ajustes menores a $1 ocultos)`
                : '';
        }

        if (grupos.length === 0) {
            return soloDisponibles
                ? `<div style="padding:28px;text-align:center;color:#94a3b8;font-size:0.86rem;">✓ Sin diferencias pendientes en Listas Mayoristas Activas.</div>`
                : `<div style="padding:24px;text-align:center;color:#94a3b8;font-size:0.84rem;">Sin diferencias en Listas Apagadas (disponible = false).</div>`;
        }

        const piso = Number(sim?.piso_ganancia_real ?? STATE.pisoGananciaReal);
        return `
          <table style="width:100%;border-collapse:collapse;font-size:0.81rem;">
            <thead><tr style="background:#152036;color:#94a3b8;text-align:left;position:sticky;top:0;z-index:2;border-bottom:1px solid #263449;">
              <th style="padding:9px 10px;width:36px;">Sel.</th>
              <th style="padding:9px 10px;min-width:230px;">Producto</th>
              <th style="padding:9px 10px;">Cambio por Lista (Actual → Nuevo)</th>
              <th style="padding:9px 10px;width:110px;text-align:right;"></th>
            </tr></thead>
            <tbody>
              ${grupos.slice(0, 150).map(g => {
                  const incluido = !STATE.skusExcluidos.has(g.sku_key);
                  const expandido = STATE.skusExpandidos.has(g.sku_key);
                  const primeraListaId = g.items[0]?.lista_id || null;
                  const tieneAlertaGan = g.items.some(it => it.alerta_ganancia_baja && it.disponible);
                  const badgeAlert = tieneAlertaGan
                      ? `<span title="Alguna lista queda por debajo del piso de Ganancia Real ($${piso})" style="font-size:0.66rem;padding:1px 6px;border-radius:4px;background:rgba(245,158,11,0.18);color:#fde68a;font-weight:700;">⚠️ Margen</span>`
                      : '';

                  const chipsHtml = g.items.map(it => {
                      const sube = Number(it.diff_precio) >= 0;
                      const colorDiff = sube ? '#fca5a5' : '#6ee7b7';
                      return `
                        <span style="display:inline-flex;align-items:center;gap:4px;padding:3px 8px;border-radius:6px;background:#162238;border:1px solid #263449;font-size:0.74rem;line-height:1.25;">
                          <strong style="color:#e2e8f0;">${esc(it.lista_nombre || `Lista ${it.lista_id}`)}:</strong>
                          <span style="color:#94a3b8;">${fmtMoney0(it.precio_actual)}</span>
                          <span style="color:#64748b;">→</span>
                          <strong style="color:#f8fafc;">${fmtMoney0(it.precio_nuevo)}</strong>
                          <span style="color:${colorDiff};font-weight:700;">(${sube ? '+' : ''}${fmtMoney0(it.diff_precio)})</span>
                        </span>
                      `;
                  }).join('');

                  const detalleRow = expandido ? `
                    <tr style="background:#0c1425;">
                      <td></td>
                      <td colspan="3" style="padding:8px 12px 12px 12px;">
                        ${renderBloqueOrigenCostoDetalle(g)}
                        <table style="width:100%;border-collapse:collapse;font-size:0.76rem;border:1px solid #263449;border-radius:8px;overflow:hidden;margin-bottom:8px;">
                          <thead><tr style="background:#162238;color:#94a3b8;text-align:left;">
                            <th style="padding:6px 9px;">Lista</th>
                            <th style="padding:6px 9px;">Actual</th>
                            <th style="padding:6px 9px;">Nuevo</th>
                            <th style="padding:6px 9px;">Diferencia</th>
                            <th style="padding:6px 9px;">Ganancia Real (Act → Nva)</th>
                            <th style="padding:6px 9px;text-align:right;">Editar</th>
                          </tr></thead>
                          <tbody>
                            ${g.items.map(it => {
                                const ganAct = it.ganancia_real_actual !== null && it.ganancia_real_actual !== undefined ? fmtMoney(it.ganancia_real_actual) : '-';
                                const ganNva = it.ganancia_real_nueva !== null && it.ganancia_real_nueva !== undefined ? fmtMoney(it.ganancia_real_nueva) : '-';
                                const colorGan = it.alerta_ganancia_baja ? (it.disponible ? '#fca5a5' : '#fde68a') : '#6ee7b7';
                                return `
                                  <tr style="border-top:1px solid #1e293b;">
                                    <td style="padding:6px 9px;color:#e2e8f0;font-weight:600;">${esc(it.lista_nombre || `Lista ${it.lista_id}`)}</td>
                                    <td style="padding:6px 9px;color:#94a3b8;">${fmtMoney(it.precio_actual)}</td>
                                    <td style="padding:6px 9px;color:#6ee7b7;font-weight:700;">${fmtMoney(it.precio_nuevo)}</td>
                                    <td style="padding:6px 9px;color:${it.diff_precio >= 0 ? '#fca5a5' : '#6ee7b7'};font-weight:700;">${fmtDiff(it.diff_precio)}</td>
                                    <td style="padding:6px 9px;color:${colorGan};font-weight:700;">${ganAct} → ${ganNva}</td>
                                    <td style="padding:6px 9px;text-align:right;">
                                      <a href="${esc(buildUrlFinanzasBunker(g.sku, it.lista_id))}" target="_blank" rel="noopener" style="color:#6ee7b7;font-weight:700;text-decoration:none;">Abrir lista →</a>
                                    </td>
                                  </tr>
                                `;
                            }).join('')}
                          </tbody>
                        </table>
                        ${renderAccesosDirectos({
                            sku: g.sku,
                            listaId: primeraListaId,
                            tieneReceta: g.tiene_receta,
                            ingredienteId: g.origen_ingrediente_id,
                            ingredienteNombre: g.origen_ingrediente_nombre,
                            compacto: true
                        })}
                      </td>
                    </tr>
                  ` : '';

                  return `
                    <tr style="border-top:1px solid #1e293b;opacity:${incluido ? '1' : '0.42'};">
                      <td style="padding:10px;vertical-align:top;">
                        <input type="checkbox" ${incluido ? 'checked' : ''} onchange="window._consolaCascadaToggleSku('${esc(g.sku_key)}', this.checked)" style="cursor:pointer;" />
                      </td>
                      <td style="padding:10px;vertical-align:top;">
                        ${renderCeldaArticulo(g.descripcion_generada, g.sku, g.ldn, badgeAlert)}
                      </td>
                      <td style="padding:10px;vertical-align:top;">
                        <div style="display:flex;flex-wrap:wrap;gap:6px;">${chipsHtml}</div>
                      </td>
                      <td style="padding:10px;vertical-align:top;text-align:right;">
                        <button type="button" onclick="window._consolaCascadaToggleExpandSku('${esc(g.sku_key)}')" style="padding:4px 9px;border-radius:6px;border:1px solid #334155;background:#162238;color:#cbd5e1;cursor:pointer;font-size:0.73rem;white-space:nowrap;">
                          ${expandido ? '▾ Ocultar' : `▸ Detalle (${g.items.length})`}
                        </button>
                      </td>
                    </tr>
                    ${detalleRow}
                  `;
              }).join('')}
            </tbody>
          </table>
        `;
    }

    function renderTablaPuertaNodos(sim) {
        const pn = obtenerPuertaNodos(sim);
        const nodos = (pn.por_nodo || []).filter(n => {
            if (!STATE.filtroBusquedaArticulo) return true;
            if (pasaFiltroTextoGrupo(n.nombre_marca, n.codigo_nodo, '', n.slug)) return true;
            return (n.ofertas || []).some(o => pasaFiltroTextoGrupo(o.descripcion_generada, o.sku_nodo, o.ldn, n.nombre_marca));
        });

        if (nodos.length === 0) {
            return `<div style="padding:26px;text-align:center;color:#94a3b8;font-size:0.86rem;">No hay nodos activos para mostrar con el filtro actual.</div>`;
        }

        const headerResumen = pn.total_ofertas_pendientes > 0
            ? `<div style="padding:11px 14px;border-bottom:1px solid #1e293b;background:#132038;display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;font-size:0.80rem;">
                 <span style="color:#e2e8f0;">
                   Acumulado actual: <strong>${pn.nodos_con_pendientes} de ${pn.total_nodos_activos} nodo(s)</strong> · <strong>${pn.total_ofertas_pendientes}</strong> oferta(s) (${pn.total_skus_pendientes} producto(s)) · Variación prom. <strong style="color:${pn.variacion_pct_promedio >= 0 ? '#fca5a5' : '#6ee7b7'};">${fmtPct(pn.variacion_pct_promedio)}</strong>
                 </span>
                 <div style="display:flex;gap:6px;">
                   <button type="button" onclick="window._consolaCascadaSelNodosPendientes(true)" style="padding:4px 9px;border-radius:6px;border:1px solid rgba(56,189,248,0.45);background:rgba(14,165,233,0.16);color:#bae6fd;font-size:0.73rem;font-weight:700;cursor:pointer;">Abrir todos con pendientes</button>
                   <button type="button" onclick="window._consolaCascadaSelNodosPendientes(false)" style="padding:4px 9px;border-radius:6px;border:1px solid #334155;background:#0f172a;color:#cbd5e1;font-size:0.73rem;font-weight:700;cursor:pointer;">Retener todos</button>
                 </div>
               </div>`
            : `<div style="padding:11px 14px;border-bottom:1px solid #1e293b;background:rgba(16,185,129,0.08);color:#a7f3d0;font-size:0.80rem;">
                 ✓ Todos los nodos activos están al día con el costo vigente.
               </div>`;

        const cardsHtml = nodos.map(n => {
            const incluido = STATE.incluirCanalNodos && STATE.nodosSeleccionados.has(Number(n.nodo_id));
            const expandido = STATE.nodosExpandidos.has(Number(n.nodo_id));
            const diasTxt = n.dias_sin_actualizar === null
                ? 'Sin fecha'
                : (n.dias_sin_actualizar === 0 ? 'Actualizado hoy' : `Hace ${n.dias_sin_actualizar} d`);
            const estadoPill = n.al_dia
                ? `<span style="padding:2px 8px;border-radius:999px;background:rgba(16,185,129,0.16);color:#6ee7b7;font-size:0.72rem;font-weight:700;">✓ Al día</span>`
                : `<span style="padding:2px 8px;border-radius:999px;background:rgba(245,158,11,0.16);color:#fde68a;font-size:0.72rem;font-weight:700;">⏳ ${n.ofertas_pendientes} art. · ${fmtPct(n.variacion_pct_promedio)}</span>`;
            const compuertaPill = incluido
                ? `<span style="padding:2px 8px;border-radius:999px;background:rgba(14,165,233,0.22);border:1px solid rgba(56,189,248,0.45);color:#bae6fd;font-size:0.70rem;font-weight:700;">Incluido en este impacto</span>`
                : (n.al_dia ? '' : `<span style="padding:2px 8px;border-radius:999px;background:#1e293b;color:#94a3b8;font-size:0.70rem;font-weight:700;">Retenido</span>`);

            const ofsFiltradas = (n.ofertas || []).filter(o =>
                !STATE.filtroBusquedaArticulo || pasaFiltroTextoGrupo(o.descripcion_generada, o.sku_nodo, o.ldn, n.nombre_marca)
            );
            const tablaOfertas = (expandido && ofsFiltradas.length > 0) ? `
              <div style="border-top:1px solid #1e293b;background:#0b1220;padding:8px 12px 12px 12px;overflow-x:auto;">
                <table style="width:100%;border-collapse:collapse;font-size:0.76rem;">
                  <thead><tr style="color:#94a3b8;text-align:left;border-bottom:1px solid #1e293b;">
                    <th style="padding:6px 8px;">Producto</th>
                    <th style="padding:6px 8px;">Base LAMDA (Act → Nvo)</th>
                    <th style="padding:6px 8px;">Margen Nodo</th>
                    <th style="padding:6px 8px;">Precio Público (Act → Nvo)</th>
                    <th style="padding:6px 8px;">Var. %</th>
                    <th style="padding:6px 8px;">Gan. Gestor</th>
                  </tr></thead>
                  <tbody>
                    ${ofsFiltradas.slice(0, 100).map(o => `
                      <tr style="border-top:1px solid #172033;">
                        <td style="padding:6px 8px;">${renderCeldaArticulo(o.descripcion_generada, o.sku_nodo, o.ldn)}</td>
                        <td style="padding:6px 8px;color:#cbd5e1;">${fmtMoney0(o.precio_base_nodo_snapshot_actual)} → <strong>${fmtMoney0(o.precio_base_nodo_snapshot_nuevo)}</strong></td>
                        <td style="padding:6px 8px;color:#cbd5e1;">${Number(o.margen_gestor_pct_preservado || 0).toFixed(1)}%</td>
                        <td style="padding:6px 8px;color:#93c5fd;font-weight:700;">${fmtMoney0(o.precio_venta_vecino_actual)} → ${fmtMoney0(o.precio_venta_vecino_nuevo)}</td>
                        <td style="padding:6px 8px;font-weight:700;color:${o.diff_vecino >= 0 ? '#fca5a5' : '#6ee7b7'};">${fmtPct(o.diff_vecino_pct)}</td>
                        <td style="padding:6px 8px;color:#6ee7b7;">${fmtMoney0(o.ganancia_unitaria_gestor_nuevo)}</td>
                      </tr>
                    `).join('')}
                  </tbody>
                </table>
              </div>
            ` : '';

            return `
              <div style="border-bottom:1px solid #1e293b;background:${incluido ? 'rgba(14,165,233,0.06)' : 'transparent'};">
                <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;padding:11px 14px;flex-wrap:wrap;">
                  <label style="display:flex;align-items:center;gap:10px;cursor:pointer;min-width:210px;">
                    <input type="checkbox" ${incluido ? 'checked' : ''} onchange="window._consolaCascadaToggleNodo(${n.nodo_id}, this.checked)" style="width:16px;height:16px;accent-color:#0ea5e9;cursor:pointer;" />
                    <div>
                      <div style="font-weight:800;font-size:0.86rem;color:#f8fafc;">${esc(n.nombre_marca)}</div>
                      <div style="font-size:0.71rem;color:#94a3b8;">${esc(diasTxt)} · Margen Nodo ${Number(n.margen_gestor_default_pct || 0).toFixed(0)}%${n.ofertas_pendientes > 0 ? ` · ↑${n.ofertas_suben} ↓${n.ofertas_bajan}` : ''}</div>
                    </div>
                  </label>
                  <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                    ${estadoPill}
                    ${compuertaPill}
                    ${n.ofertas_pendientes > 0 ? `
                      <button type="button" onclick="window._consolaCascadaToggleExpandNodo(${n.nodo_id})" style="padding:4px 9px;border-radius:6px;border:1px solid #334155;background:#162238;color:#cbd5e1;cursor:pointer;font-size:0.72rem;white-space:nowrap;">
                        ${expandido ? '▾ Ocultar' : `▸ Ver productos (${n.ofertas_pendientes})`}
                      </button>
                    ` : ''}
                  </div>
                </div>
                ${tablaOfertas}
              </div>
            `;
        }).join('');

        return `${headerResumen}${cardsHtml}`;
    }

    function renderTablaEnSuspenso(sim) {
        const listRaw = (sim?.alertas_en_suspenso || []).filter(a => {
            const sku = a.articulo_numero || a.sku || '';
            return pasaFiltroFocoSku(sku) && pasaFiltroTextoGrupo(a.descripcion_generada, sku, a.ldn, a.lista_nombre);
        });
        if (listRaw.length === 0) return '';
        return `
          <table style="width:100%;border-collapse:collapse;font-size:0.79rem;">
            <thead><tr style="background:#162238;color:#94a3b8;text-align:left;">
              <th style="padding:7px 9px;">Lista</th>
              <th style="padding:7px 9px;">Producto</th>
              <th style="padding:7px 9px;">Motivo</th>
              <th style="padding:7px 9px;">Precio / Margen</th>
              <th style="padding:7px 9px;">Gan. Real</th>
              <th style="padding:7px 9px;">Acciones</th>
            </tr></thead>
            <tbody>
              ${listRaw.slice(0, 150).map(a => {
                  const sku = a.articulo_numero || a.sku || '';
                  const esNodos = String(a.canal_comercial || '').toUpperCase() === 'NODOS' || Number(a.lista_id) === 8;
                  const motivo = a.motivo_suspenso || a.motivo_nuevo || a.motivo_actual || 'PERDIDA_NETA';
                  const puedeEximir = motivo !== 'PRECIO_CERO';
                  const precioVal = a.precio_actual ?? a.precio_nuevo ?? 0;
                  const margenVal = a.margen_ganancia ?? a.margen_nuevo ?? a.margen_actual ?? 0;
                  const ganVal = a.ganancia_real_actual ?? a.ganancia_real_nueva ?? 0;
                  return `
                    <tr style="border-top:1px solid #1e293b;">
                      <td style="padding:7px 9px;">
                        <span style="padding:2px 6px;border-radius:4px;font-size:0.69rem;font-weight:700;background:${esNodos ? '#b45309' : '#7f1d1d'};color:#fff;">
                          ${esc(a.lista_nombre || `Lista ${a.lista_id}`)}
                        </span>
                      </td>
                      <td style="padding:7px 9px;">${renderCeldaArticulo(a.descripcion_generada || sku, sku, a.ldn)}</td>
                      <td style="padding:7px 9px;">
                        <span style="color:#fca5a5;font-weight:700;">${esc(a.motivo_etiqueta || motivo)}</span>
                        ${a.exencion_caducada ? `<div style="font-size:0.68rem;color:#fcd34d;">Exención caducada (&gt;2%)</div>` : ''}
                      </td>
                      <td style="padding:7px 9px;">${fmtMoney(precioVal)} <div style="font-size:0.70rem;color:#94a3b8;">${Number(margenVal).toFixed(1)}%</div></td>
                      <td style="padding:7px 9px;font-weight:700;color:#fca5a5;">${fmtMoney(ganVal)}</td>
                      <td style="padding:7px 9px;">
                        <div style="display:flex;flex-wrap:wrap;gap:5px;align-items:center;">
                          ${puedeEximir ? `
                            <button type="button" data-sku="${esc(sku)}" data-nombre="${esc(a.descripcion_generada || sku)}"
                              onclick="window._consolaCascadaEximirSuspenso(${Number(a.lista_id)}, this.dataset.sku, this.dataset.nombre)"
                              style="padding:3px 8px;border-radius:6px;border:1px solid #38bdf8;background:#0c4a6e;color:#e0f2fe;font-size:0.70rem;font-weight:700;cursor:pointer;">
                              🛡️ Eximir margen
                            </button>` : `<span style="font-size:0.69rem;color:#94a3b8;">$0 no eximible</span>`}
                        </div>
                      </td>
                    </tr>
                  `;
              }).join('')}
            </tbody>
          </table>
        `;
    }

    function renderAtencionYAlertas(sim) {
        const critsRev = (sim?.criterios_para_revisar || []).filter(c =>
            pasaFiltroTextoGrupo(`${c.nombre} ${c.origen_label || ''}`, c.bulto_primario_sku || '', '', (c.motivos_revision || []).map(m => m.mensaje).join(' '))
        );
        const refs = (sim?.alertas_referencia_bulto_ingrediente || []).filter(r =>
            pasaFiltroTextoGrupo(`${r.nombre} ${r.bulto_nombre}`, r.bulto_sku, '', (r.mixes_afectados || []).join(' '))
        );
        const susp = (sim?.alertas_en_suspenso || []).filter(a => {
            const sku = a.articulo_numero || a.sku || '';
            return pasaFiltroFocoSku(sku) && pasaFiltroTextoGrupo(a.descripcion_generada, sku, a.ldn, a.lista_nombre);
        });
        const ganActivas = (sim?.alertas_ganancia_baja || []).filter(r =>
            r.disponible && pasaFiltroTextoGrupo(r.descripcion_generada, r.articulo_numero, r.ldn, r.lista_nombre)
        );
        const alertasMo = (sim?.alertas_mano_obra || []).filter(r =>
            pasaFiltroTextoGrupo(r.descripcion_generada, r.articulo_numero, r.ldn, r.mensaje || '')
        );
        const incons = (sim?.inconsistencias_estructurales || []).filter(r =>
            r.severidad === 'PRIMARIA_ACTIVA' && pasaFiltroTextoGrupo(r.descripcion_generada, r.articulo_numero, r.ldn, r.mensaje || '')
        );

        const bloques = [];
        if (critsRev.length > 0) {
            bloques.push({
                open: true,
                border: 'rgba(245,158,11,0.42)',
                bg: 'rgba(245,158,11,0.10)',
                color: '#fde68a',
                titulo: `🧭 Criterios de costo para revisar (${critsRev.length})`,
                html: `
                  <div style="padding:8px 12px;font-size:0.77rem;color:#cbd5e1;border-bottom:1px solid #1e293b;">
                    Cambió el stock, el costo de entrada o se cumplió el plazo de revisión en estos ingredientes.
                  </div>
                  <table style="width:100%;border-collapse:collapse;font-size:0.79rem;">
                    <thead><tr style="background:#162238;color:#94a3b8;text-align:left;">
                      <th style="padding:7px 10px;">Ingrediente</th>
                      <th style="padding:7px 10px;">Criterio actual</th>
                      <th style="padding:7px 10px;">Motivo</th>
                      <th style="padding:7px 10px;text-align:right;">Acción</th>
                    </tr></thead>
                    <tbody>
                      ${critsRev.map(c => `
                        <tr style="border-top:1px solid #1e293b;">
                          <td style="padding:8px 10px;"><strong style="color:#f8fafc;">${esc(c.nombre)}</strong> <span style="color:#94a3b8;font-size:0.70rem;">#${c.ingrediente_id}</span></td>
                          <td style="padding:8px 10px;color:#cbd5e1;">${esc(c.origen_label || '—')} <div style="font-size:0.70rem;color:#94a3b8;">${fmtMoney(c.costo_patron_actual)}/kg</div></td>
                          <td style="padding:8px 10px;color:#fde68a;font-size:0.75rem;">${esc((c.motivos_revision || []).map(m => m.mensaje).join(' · '))}</td>
                          <td style="padding:8px 10px;text-align:right;">
                            <button type="button" onclick="window._consolaCascadaAbrirCriterioIng(${Number(c.ingrediente_id)})"
                              style="padding:5px 10px;border-radius:6px;border:1px solid #f59e0b;background:rgba(245,158,11,0.18);color:#fde68a;font-size:0.73rem;font-weight:700;cursor:pointer;white-space:nowrap;">
                              ⚖️ Decidir
                            </button>
                          </td>
                        </tr>
                      `).join('')}
                    </tbody>
                  </table>
                `
            });
        }
        if (refs.length > 0) {
            bloques.push({
                open: true,
                border: 'rgba(56,189,248,0.4)',
                bg: 'rgba(14,165,233,0.10)',
                color: '#bae6fd',
                titulo: `🔗 Bultos de referencia vs Ingrediente de receta (${refs.length})`,
                html: `
                  <div style="padding:8px 12px;font-size:0.77rem;color:#cbd5e1;border-bottom:1px solid #1e293b;">
                    El bulto marcado como referencia tiene un costo distinto al guardado hoy en el ingrediente de receta. Nada se modificó solo; podés simular su adopción en 1 clic.
                  </div>
                  <table style="width:100%;border-collapse:collapse;font-size:0.79rem;">
                    <thead><tr style="background:#162238;color:#94a3b8;text-align:left;">
                      <th style="padding:7px 10px;">Ingrediente</th>
                      <th style="padding:7px 10px;">Bulto de referencia</th>
                      <th style="padding:7px 10px;">Receta → Bulto ($/kg)</th>
                      <th style="padding:7px 10px;">Alcance activo</th>
                      <th style="padding:7px 10px;text-align:right;">Acción</th>
                    </tr></thead>
                    <tbody>
                      ${refs.map(r => `
                        <tr style="border-top:1px solid #1e293b;">
                          <td style="padding:8px 10px;">
                            <strong style="color:#f8fafc;">${esc(r.nombre)}</strong>
                            <div style="font-size:0.70rem;color:#94a3b8;">#${r.ingrediente_id}</div>
                          </td>
                          <td style="padding:8px 10px;">
                            <code style="color:#93c5fd;">[${esc(r.bulto_sku)}]</code>
                            <div style="font-size:0.71rem;color:#94a3b8;">${esc(r.bulto_nombre)}</div>
                          </td>
                          <td style="padding:8px 10px;">
                            <span style="color:#94a3b8;">${fmtMoney(r.costo_patron_actual)}</span> → <strong style="color:#f8fafc;">${fmtMoney(r.bulto_costo_kg)}</strong>
                            <div style="font-size:0.70rem;font-weight:700;color:${r.diff_kg >= 0 ? '#fca5a5' : '#6ee7b7'};">${fmtDiff(r.diff_kg)}/kg (${fmtPct(r.diff_pct)})</div>
                          </td>
                          <td style="padding:8px 10px;font-size:0.74rem;color:#cbd5e1;">
                            ${r.skus_activos_count} art. activo(s)
                            ${r.mixes_afectados && r.mixes_afectados.length > 0 ? `<div style="font-size:0.69rem;color:#94a3b8;">${esc(r.mixes_afectados.slice(0, 3).join(', '))}${r.mixes_afectados.length > 3 ? ` y ${r.mixes_afectados.length - 3} más` : ''}</div>` : ''}
                          </td>
                          <td style="padding:8px 10px;text-align:right;white-space:nowrap;">
                            <button type="button" onclick="window._consolaCascadaAbrirCriterioIng(${Number(r.ingrediente_id)})"
                              style="padding:5px 9px;border-radius:6px;border:1px solid #475569;background:#162238;color:#e2e8f0;font-size:0.72rem;font-weight:700;cursor:pointer;margin-right:4px;white-space:nowrap;">
                              ⚖️ Decidir
                            </button>
                            <button type="button" onclick="window._consolaCascadaSimularAdopcionReferencia(${Number(r.ingrediente_id)}, ${Number(r.bulto_costo_kg)})"
                              style="padding:5px 10px;border-radius:6px;border:1px solid #38bdf8;background:#0284c7;color:#fff;font-size:0.73rem;font-weight:700;cursor:pointer;white-space:nowrap;">
                              ⚡ Simular adopción
                            </button>
                          </td>
                        </tr>
                      `).join('')}
                    </tbody>
                  </table>
                `
            });
        }
        if (susp.length > 0) {
            bloques.push({
                open: refs.length === 0,
                border: 'rgba(239,68,68,0.42)',
                bg: 'rgba(239,68,68,0.10)',
                color: '#fecaca',
                titulo: `🚫 Ofertas En Suspenso (${susp.length})`,
                html: renderTablaEnSuspenso(sim)
            });
        }
        if (ganActivas.length > 0) {
            const piso = Number(sim?.piso_ganancia_real ?? STATE.pisoGananciaReal);
            bloques.push({
                open: false,
                border: 'rgba(245,158,11,0.38)',
                bg: 'rgba(245,158,11,0.08)',
                color: '#fde68a',
                titulo: `📉 Ganancia Real debajo de ${fmtMoney(piso)} en listas activas (${ganActivas.length})`,
                html: `
                  <table style="width:100%;border-collapse:collapse;font-size:0.78rem;">
                    <thead><tr style="background:#162238;color:#94a3b8;text-align:left;">
                      <th style="padding:7px 9px;">Producto</th>
                      <th style="padding:7px 9px;">Lista / Margen</th>
                      <th style="padding:7px 9px;">Precio</th>
                      <th style="padding:7px 9px;">Gan. Real (Act → Proy)</th>
                      <th style="padding:7px 9px;">Abrir</th>
                    </tr></thead>
                    <tbody>
                      ${ganActivas.slice(0, 100).map(r => `
                        <tr style="border-top:1px solid #1e293b;">
                          <td style="padding:7px 9px;">${renderCeldaArticulo(r.descripcion_generada, r.articulo_numero, r.ldn)}</td>
                          <td style="padding:7px 9px;">${esc(r.lista_nombre)} <span style="color:#94a3b8;">(${Number(r.margen_ganancia || 0).toFixed(1)}%)</span></td>
                          <td style="padding:7px 9px;">${fmtMoney(r.precio_actual)} → ${fmtMoney(r.precio_nuevo)}</td>
                          <td style="padding:7px 9px;color:#fca5a5;font-weight:700;">${fmtMoney(r.ganancia_real_actual)} → ${fmtMoney(r.ganancia_real_nueva)}</td>
                          <td style="padding:7px 9px;"><a href="${esc(buildUrlFinanzasBunker(r.articulo_numero, r.lista_id))}" target="_blank" rel="noopener" style="color:#6ee7b7;font-weight:700;text-decoration:none;">Lista →</a></td>
                        </tr>
                      `).join('')}
                    </tbody>
                  </table>
                `
            });
        }
        if (alertasMo.length > 0) {
            bloques.push({
                open: false,
                border: 'rgba(148,163,184,0.35)',
                bg: 'rgba(30,41,59,0.55)',
                color: '#e2e8f0',
                titulo: `⏱️ Mano de Obra a revisar (${alertasMo.length})`,
                html: `
                  <table style="width:100%;border-collapse:collapse;font-size:0.78rem;">
                    <thead><tr style="background:#162238;color:#94a3b8;text-align:left;">
                      <th style="padding:7px 9px;">Producto</th>
                      <th style="padding:7px 9px;">Detalle</th>
                      <th style="padding:7px 9px;">Actual → Sugerida</th>
                      <th style="padding:7px 9px;">Editar</th>
                    </tr></thead>
                    <tbody>
                      ${alertasMo.slice(0, 100).map(mo => `
                        <tr style="border-top:1px solid #1e293b;">
                          <td style="padding:7px 9px;">${renderCeldaArticulo(mo.descripcion_generada, mo.articulo_numero, mo.ldn)}</td>
                          <td style="padding:7px 9px;color:#cbd5e1;">${esc(mo.mensaje)}</td>
                          <td style="padding:7px 9px;">${fmtMoney(mo.mo_actual_promedio)} → <strong style="color:#fde68a;">${fmtMoney(mo.mo_sugerida)}</strong></td>
                          <td style="padding:7px 9px;"><button type="button" onclick="window._consolaCascadaAbrirEnPizarra('${esc(mo.articulo_numero)}')" style="padding:3px 8px;border-radius:6px;border:1px solid #475569;background:#1e293b;color:#fde68a;font-size:0.71rem;font-weight:700;cursor:pointer;">Ir a Pizarra</button></td>
                        </tr>
                      `).join('')}
                    </tbody>
                  </table>
                `
            });
        }
        if (incons.length > 0) {
            bloques.push({
                open: false,
                border: 'rgba(148,163,184,0.35)',
                bg: 'rgba(30,41,59,0.55)',
                color: '#e2e8f0',
                titulo: `🧩 Incoherencias estructurales (${incons.length})`,
                html: `
                  <table style="width:100%;border-collapse:collapse;font-size:0.78rem;">
                    <thead><tr style="background:#162238;color:#94a3b8;text-align:left;">
                      <th style="padding:7px 9px;">Producto</th>
                      <th style="padding:7px 9px;">Diagnóstico</th>
                    </tr></thead>
                    <tbody>
                      ${incons.slice(0, 100).map(inc => `
                        <tr style="border-top:1px solid #1e293b;">
                          <td style="padding:7px 9px;">${renderCeldaArticulo(inc.descripcion_generada, inc.articulo_numero, inc.ldn)}</td>
                          <td style="padding:7px 9px;color:#cbd5e1;">${esc(inc.mensaje)}</td>
                        </tr>
                      `).join('')}
                    </tbody>
                  </table>
                `
            });
        }

        if (bloques.length === 0) {
            return `<div style="padding:28px;text-align:center;color:#6ee7b7;font-size:0.86rem;">✓ Todo en orden. Sin bultos de referencia desfasados ni alertas activas.</div>`;
        }

        return `<div style="padding:12px;display:flex;flex-direction:column;gap:10px;">
          ${bloques.map(b => `
            <details ${b.open ? 'open' : ''} style="border:1px solid ${b.border};border-radius:10px;overflow:hidden;background:#0f172a;">
              <summary style="padding:10px 14px;background:${b.bg};color:${b.color};font-weight:800;font-size:0.82rem;cursor:pointer;list-style:revert;">
                ${esc(b.titulo)}
              </summary>
              <div style="overflow-x:auto;">${b.html}</div>
            </details>
          `).join('')}
        </div>`;
    }

    function renderizarSoloTablaActiva() {
        const sim = STATE.simulacionActual;
        const container = document.getElementById('consola-cascada-tabla-scroll');
        if (!sim || !container) return;

        const c = sim.cambios || {};
        const manuales = c.listas_manuales_omitidas || [];
        let tablaHtml = '';

        if (STATE.tabActiva === 'listas_activas') {
            tablaHtml = renderTablaB2BAgrupada(sim, true);
        } else if (STATE.tabActiva === 'puerta_nodos') {
            tablaHtml = renderTablaPuertaNodos(sim);
        } else if (STATE.tabActiva === 'atencion_alertas') {
            tablaHtml = renderAtencionYAlertas(sim);
        } else if (STATE.tabActiva === 'auditoria_tecnica') {
            if (STATE.subTabSecundaria === 'apagadas_b2b') {
                tablaHtml = renderTablaB2BAgrupada(sim, false);
            } else if (STATE.subTabSecundaria === 'bunker_sin_exp') {
                const artsTodos = (c.articulos || []).filter(r =>
                    pasaFiltroTextoGrupo(r.descripcion_generada, r.articulo_id, r.ldn)
                );
                const sinImpacto = artsTodos.filter(a => !a.impacta_lista_activa);
                const listaMostrar = sinImpacto.length > 0 ? sinImpacto : artsTodos;
                if (listaMostrar.length === 0) {
                    tablaHtml = `<div style="padding:20px;text-align:center;color:#94a3b8;">Sin desfases en Artículos Búnker internos.</div>`;
                } else {
                    tablaHtml = `
                      <table style="width:100%;border-collapse:collapse;font-size:0.80rem;">
                        <thead><tr style="background:#162238;color:#94a3b8;text-align:left;position:sticky;top:0;">
                          <th style="padding:8px;width:34px;">Sel.</th>
                          <th style="padding:8px;">Artículo</th>
                          <th style="padding:8px;">Exposición</th>
                          <th style="padding:8px;">Costo Base Actual → Nuevo</th>
                          <th style="padding:8px;">Diferencia</th>
                        </tr></thead>
                        <tbody>
                          ${listaMostrar.slice(0, 150).map(r => {
                              const skuKey = normSkuJs(r.articulo_id);
                              const incluido = !STATE.skusExcluidos.has(skuKey);
                              return `
                                <tr style="border-top:1px solid #1e293b;opacity:${incluido ? '1' : '0.45'};">
                                  <td style="padding:8px;"><input type="checkbox" ${incluido ? 'checked' : ''} onchange="window._consolaCascadaToggleSku('${esc(skuKey)}', this.checked)" /></td>
                                  <td style="padding:8px;">${renderCeldaArticulo(r.descripcion_generada, r.articulo_id, r.ldn)}</td>
                                  <td style="padding:8px;font-size:0.73rem;color:#94a3b8;">${r.en_lista_activa ? `${r.listas_activas_count} lista(s)` : 'Sin listas activas'}</td>
                                  <td style="padding:8px;">${fmtMoney(r.costo_base_actual)} → <strong style="color:#6ee7b7;">${fmtMoney(r.costo_base_nuevo)}</strong></td>
                                  <td style="padding:8px;color:${r.diff >= 0 ? '#fca5a5' : '#6ee7b7'};font-weight:700;">${fmtDiff(r.diff)}</td>
                                </tr>
                              `;
                          }).join('')}
                        </tbody>
                      </table>
                    `;
                }
            } else if (STATE.subTabSecundaria === 'ingredientes') {
                const qIng = String(STATE.filtroBusquedaArticulo || '').trim();
                const listData = obtenerIngredientesVisiblesFoco(sim).filter(r => {
                    if (!qIng) return true;
                    if (window.LamdaBusqueda && typeof window.LamdaBusqueda.cumpleBusquedaIngredienteLamda === 'function') {
                        return window.LamdaBusqueda.cumpleBusquedaIngredienteLamda(r, qIng);
                    }
                    const txt = `${r.nombre || ''} ${r.codigo || ''} ${r.rol_ingrediente || ''}`.toLowerCase();
                    return qIng.toLowerCase().split(/\s+/).filter(Boolean).every(t => txt.includes(t));
                });
                if (listData.length === 0) {
                    tablaHtml = `<div style="padding:20px;text-align:center;color:#94a3b8;">Sin cambios pendientes en Ingredientes / Puentes.</div>`;
                } else {
                    tablaHtml = `
                      <table style="width:100%;border-collapse:collapse;font-size:0.80rem;">
                        <thead><tr style="background:#162238;color:#94a3b8;text-align:left;position:sticky;top:0;">
                          <th style="padding:8px;">Ingrediente</th>
                          <th style="padding:8px;">Rol</th>
                          <th style="padding:8px;">Actual → Nuevo</th>
                          <th style="padding:8px;">Acceso</th>
                        </tr></thead>
                        <tbody>
                          ${listData.slice(0, 150).map(r => `
                            <tr style="border-top:1px solid #1e293b;">
                              <td style="padding:8px;"><strong style="color:#f8fafc;">${esc(r.nombre)}</strong> <span style="color:#94a3b8;font-size:0.71rem;">#${r.ingrediente_id}</span></td>
                              <td style="padding:8px;color:#94a3b8;font-size:0.74rem;">${esc(r.rol_ingrediente)}</td>
                              <td style="padding:8px;">${fmtMoney(r.costo_actual)} → <strong style="color:#6ee7b7;">${fmtMoney(r.costo_nuevo)}</strong></td>
                              <td style="padding:8px;">${renderAccesosDirectos({ ingredienteId: r.ingrediente_id, ingredienteNombre: r.nombre, compacto: true })}</td>
                            </tr>
                          `).join('')}
                        </tbody>
                      </table>
                    `;
                }
            } else if (STATE.subTabSecundaria === 'manuales') {
                const listData = manuales.filter(r =>
                    pasaFiltroTextoGrupo(r.descripcion_generada, r.articulo_numero, r.ldn, r.lista_nombre)
                );
                if (listData.length === 0) {
                    tablaHtml = `<div style="padding:20px;text-align:center;color:#94a3b8;">No hay precios manuales protegidos alcanzados.</div>`;
                } else {
                    tablaHtml = `
                      <table style="width:100%;border-collapse:collapse;font-size:0.80rem;">
                        <thead><tr style="background:#162238;color:#94a3b8;text-align:left;position:sticky;top:0;">
                          <th style="padding:8px;">Actualizar</th>
                          <th style="padding:8px;">Lista</th>
                          <th style="padding:8px;">Producto</th>
                          <th style="padding:8px;">Manual Protegido</th>
                          <th style="padding:8px;">Sugerido por Fórmula</th>
                        </tr></thead>
                        <tbody>
                          ${listData.slice(0, 150).map(r => `
                            <tr style="border-top:1px solid #1e293b;">
                              <td style="padding:8px;"><input type="checkbox" ${STATE.incluirManualesIds.has(Number(r.lista_articulo_id)) ? 'checked' : ''} onchange="window._consolaCascadaToggleManual(${r.lista_articulo_id}, this.checked)" /></td>
                              <td style="padding:8px;"><strong>${esc(r.lista_nombre)}</strong><div style="font-size:0.69rem;color:${r.disponible ? '#6ee7b7' : '#94a3b8'};">${r.disponible ? 'Activa' : 'Apagada'}</div></td>
                              <td style="padding:8px;">${renderCeldaArticulo(r.descripcion_generada, r.articulo_numero, r.ldn)}</td>
                              <td style="padding:8px;color:#fcd34d;font-weight:700;">${fmtMoney(r.precio_actual)}</td>
                              <td style="padding:8px;">${fmtMoney(r.precio_sugerido_formula)} (${fmtDiff(r.diff_teorica)})</td>
                            </tr>
                          `).join('')}
                        </tbody>
                      </table>
                    `;
                }
            }
        }

        container.innerHTML = tablaHtml;
    }

    function renderizarTablaSimulacion() {
        const sim = STATE.simulacionActual;
        if (!sim) {
            return `<div style="padding:24px;text-align:center;color:#94a3b8;background:#132038;border:1px solid #1e293b;border-radius:12px;font-size:0.85rem;">Elegí un ingrediente o bulto, ingresá el nuevo costo y presioná <strong>Previsualizar impacto</strong> (no guarda nada hasta confirmar).</div>`;
        }

        if (sim.requiere_seleccion_calidad) {
            const cands = sim.calidades_candidatas || [];
            return `
              <div style="padding:16px;border-radius:10px;border:1px solid #f59e0b;background:rgba(245,158,11,0.10);margin-bottom:12px;">
                <div style="font-weight:700;color:#fcd34d;margin-bottom:6px;">⚠️ Elegí a qué ingrediente aplicar este cambio (${esc(sim.articulo_id)})</div>
                <div style="font-size:0.83rem;color:#fef3c7;margin-bottom:10px;">${esc(sim.mensaje)}</div>
                <div style="display:flex;flex-direction:column;gap:8px;">
                  ${cands.map(c => `
                    <label style="display:flex;align-items:center;gap:8px;padding:8px 10px;background:#0f172a;border-radius:8px;border:1px solid ${Number(STATE.calidadSeleccionadaId) === Number(c.ingrediente_id) ? '#10b981' : '#334155'};cursor:pointer;">
                      <input type="radio" name="cascada-calidad-radio" value="${c.ingrediente_id}" ${Number(STATE.calidadSeleccionadaId) === Number(c.ingrediente_id) ? 'checked' : ''} onchange="window._consolaCascadaSetCalidad(${c.ingrediente_id})" />
                      <span><strong>${esc(c.nombre)}</strong> <span style="color:#94a3b8;font-size:0.75rem;">(#${c.ingrediente_id})</span> — actual: ${fmtMoney(c.costo_patron)} ${c.es_vinculo_costo_primario ? '<span style="color:#6ee7b7;font-size:0.73rem;">(Referencia)</span>' : ''}</span>
                    </label>
                  `).join('')}
                </div>
              </div>
            `;
        }

        const c = sim.cambios || {};
        const alertasZero = (sim.alertas_costo_cero || []).filter(a => pasaFiltroFocoSku(a.sku));
        const calibresOmitidos = sim.calibres_secundarios_omitidos || [];
        const critsRev = (sim.criterios_para_revisar || []).filter(c =>
            pasaFiltroTextoGrupo(`${c.nombre} ${c.origen_label || ''}`, c.bulto_primario_sku || '', '', '')
        );
        const refsBulto = (sim.alertas_referencia_bulto_ingrediente || []).filter(r =>
            pasaFiltroTextoGrupo(`${r.nombre} ${r.bulto_nombre}`, r.bulto_sku, '', '')
        );
        const alertasSusp = (sim.alertas_en_suspenso || []).filter(a => pasaFiltroFocoSku(a.articulo_numero || a.sku));
        const ganActivasCount = (sim.alertas_ganancia_baja || []).filter(a => a.disponible && pasaFiltroFocoSku(a.articulo_numero)).length;
        const moCount = (sim.alertas_mano_obra || []).filter(a => pasaFiltroFocoSku(a.articulo_numero)).length;
        const incActivasCount = (sim.inconsistencias_estructurales || []).filter(i => i.severidad === 'PRIMARIA_ACTIVA' && pasaFiltroFocoSku(i.articulo_numero)).length;
        const manuales = (c.listas_manuales_omitidas || []).filter(r => pasaFiltroFocoSku(r.articulo_numero));

        const { visibles: filasActivasVis, microOcultas: microAct } = calcularResumenMayorista(sim, true);
        const { visibles: filasApagadasVis, microOcultas: microApa } = calcularResumenMayorista(sim, false);
        const gruposActivos = agruparListasPorArticulo(filasActivasVis);
        const gruposApagados = agruparListasPorArticulo(filasApagadasVis);
        const bunkerSinImpacto = (c.articulos || []).filter(a => !a.impacta_lista_activa && pasaFiltroFocoSku(a.articulo_id));
        const ingsVis = obtenerIngredientesVisiblesFoco(sim);
        const pn = obtenerPuertaNodos(sim);

        const atencionTotal = critsRev.length + refsBulto.length + alertasSusp.length + (ganActivasCount > 0 ? 1 : 0) + (moCount > 0 ? 1 : 0) + (incActivasCount > 0 ? 1 : 0);
        const atencionItemsCount = critsRev.length + refsBulto.length + alertasSusp.length;

        let avisosHtml = '';
        if (calibresOmitidos.length > 0) {
            avisosHtml += `
              <div style="padding:10px 14px;border-radius:10px;border:1px solid rgba(56,189,248,0.42);background:rgba(14,165,233,0.10);color:#e0f2fe;font-size:0.80rem;margin-bottom:12px;display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;">
                <div>
                  ℹ️ <strong>Calibre alternativo:</strong> este cambio se simula solo sobre <code>[${esc(calibresOmitidos[0].bulto_disparador_sku)}]</code>, sin alterar recetas de <strong>${esc(calibresOmitidos[0].nombre)}</strong> (referencia actual: <code>[${esc(calibresOmitidos[0].bulto_primario_sku)}]</code> ${fmtMoney(calibresOmitidos[0].bulto_primario_costo_kg)}/kg).
                </div>
                <button type="button" onclick="window._consolaCascadaAdoptarCalibreSecundario()" style="padding:5px 11px;border-radius:7px;border:1px solid #38bdf8;background:#0284c7;color:#fff;font-size:0.74rem;font-weight:700;cursor:pointer;white-space:nowrap;">
                  Adoptar este costo en recetas
                </button>
              </div>
            `;
        }
        if (alertasZero.length > 0) {
            avisosHtml += `
              <div style="padding:9px 13px;border-radius:10px;border:1px solid rgba(239,68,68,0.45);background:rgba(239,68,68,0.10);color:#fecaca;font-size:0.79rem;margin-bottom:12px;">
                <strong>🛑 Protección anti-$0:</strong> ${alertasZero.length} artículo(s) bloqueado(s) porque su costo base figura en $0,00. No se bajarán a $0.
              </div>
            `;
        }

        // 3 Tarjetas Ejecutivas Limpias
        const nodosSelCount = STATE.incluirCanalNodos ? STATE.nodosSeleccionados.size : 0;
        const tarjetasHtml = `
          <div style="display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px;margin-bottom:12px;">
            <button type="button" onclick="window._consolaCascadaSetTab('listas_activas')" style="text-align:left;padding:12px 14px;border-radius:11px;cursor:pointer;background:${STATE.tabActiva === 'listas_activas' ? 'rgba(16,185,129,0.12)' : '#132038'};border:1px solid ${STATE.tabActiva === 'listas_activas' ? 'rgba(16,185,129,0.55)' : '#1e293b'};color:#f8fafc;">
              <div style="font-size:0.72rem;color:#94a3b8;font-weight:700;text-transform:uppercase;letter-spacing:0.03em;">Listas Mayoristas</div>
              <div style="font-size:1.35rem;font-weight:800;margin-top:2px;color:${gruposActivos.length > 0 ? '#f8fafc' : '#6ee7b7'};">${gruposActivos.length} <span style="font-size:0.80rem;font-weight:600;color:#94a3b8;">art. (${filasActivasVis.length} precios)</span></div>
            </button>
            <button type="button" onclick="window._consolaCascadaSetTab('puerta_nodos')" style="text-align:left;padding:12px 14px;border-radius:11px;cursor:pointer;background:${STATE.tabActiva === 'puerta_nodos' ? 'rgba(14,165,233,0.12)' : '#132038'};border:1px solid ${STATE.tabActiva === 'puerta_nodos' ? 'rgba(56,189,248,0.55)' : '#1e293b'};color:#f8fafc;">
              <div style="font-size:0.72rem;color:#94a3b8;font-weight:700;text-transform:uppercase;letter-spacing:0.03em;">Puerta de Nodos · ${nodosSelCount > 0 ? `🔓 ${nodosSelCount} de ${pn.total_nodos_activos}` : '🔒 Cerrada'}</div>
              <div style="font-size:1.10rem;font-weight:800;margin-top:5px;color:${pn.nodos_con_pendientes > 0 ? '#bae6fd' : '#6ee7b7'};">
                ${pn.nodos_con_pendientes > 0 ? `${pn.nodos_con_pendientes} nodo(s) · ${pn.total_ofertas_pendientes} of. (${fmtPct(pn.variacion_pct_promedio)})` : '✓ Todos al día'}
              </div>
            </button>
            <button type="button" onclick="window._consolaCascadaSetTab('atencion_alertas')" style="text-align:left;padding:12px 14px;border-radius:11px;cursor:pointer;background:${STATE.tabActiva === 'atencion_alertas' ? 'rgba(245,158,11,0.12)' : '#132038'};border:1px solid ${STATE.tabActiva === 'atencion_alertas' ? 'rgba(245,158,11,0.55)' : '#1e293b'};color:#f8fafc;">
              <div style="font-size:0.72rem;color:#94a3b8;font-weight:700;text-transform:uppercase;letter-spacing:0.03em;">Atención</div>
              <div style="font-size:1.10rem;font-weight:800;margin-top:5px;color:${atencionItemsCount > 0 ? '#fde68a' : '#94a3b8'};">
                ${atencionItemsCount > 0 ? `${critsRev.length > 0 ? `${critsRev.length} crit. · ` : ''}${refsBulto.length} ref. · ${alertasSusp.length} suspenso` : (atencionTotal > 0 ? 'Solo avisos internos' : '✓ Sin alertas')}
              </div>
            </button>
          </div>
        `;

        const tabs = [
            { id: 'listas_activas', label: `📦 Listas Mayoristas (${gruposActivos.length})` },
            { id: 'puerta_nodos', label: `🏘️ Puerta de Nodos (${pn.nodos_con_pendientes} pend.)` },
            { id: 'atencion_alertas', label: `⚠️ Atención (${critsRev.length + refsBulto.length + alertasSusp.length})` },
            { id: 'auditoria_tecnica', label: `🔍 Auditoría técnica` }
        ];

        const filasParaDropdown = STATE.tabActiva === 'auditoria_tecnica' ? filasApagadasVis : filasActivasVis;
        const listasConCambiosMap = new Map();
        for (const r of filasParaDropdown) {
            if (!listasConCambiosMap.has(Number(r.lista_id))) {
                listasConCambiosMap.set(Number(r.lista_id), r.lista_nombre || `Lista ${r.lista_id}`);
            }
        }
        const listasDropdown = Array.from(listasConCambiosMap.entries());
        const microOcultasActual = STATE.tabActiva === 'auditoria_tecnica' ? microApa : microAct;
        const mostrarToolbarLista = STATE.tabActiva === 'listas_activas'
            || (STATE.tabActiva === 'auditoria_tecnica' && STATE.subTabSecundaria === 'apagadas_b2b');

        const toolbarBuscadorHtml = `
          <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-bottom:8px;">
            ${mostrarToolbarLista ? `
              <select id="radar-b2b-lista-filter" onchange="window._consolaCascadaSetFiltroListaB2B(this.value)" style="background:#132038;color:#f8fafc;border:1px solid #263449;border-radius:8px;padding:6px 9px;font-size:0.78rem;">
                <option value="">Todas las listas (${listasDropdown.length})</option>
                ${listasDropdown.map(([lid, nom]) => `<option value="${lid}" ${String(STATE.filtroListaB2BId) === String(lid) ? 'selected' : ''}>${esc(nom)}</option>`).join('')}
              </select>
            ` : ''}
            <input id="radar-b2b-search-input" type="text" value="${esc(STATE.filtroBusquedaArticulo)}" oninput="window._consolaCascadaSetBusquedaArt(this.value)" placeholder="Buscar producto, código o nodo..." style="flex:1;min-width:200px;background:#132038;color:#f8fafc;border:1px solid #263449;border-radius:8px;padding:6px 10px;font-size:0.78rem;" />
            ${STATE.tabActiva === 'listas_activas' ? `
              <div style="display:flex;gap:4px;">
                <button type="button" onclick="window._consolaCascadaSelTodosSkus(true)" style="padding:5px 9px;border-radius:7px;border:1px solid #263449;background:#132038;color:#6ee7b7;font-size:0.72rem;cursor:pointer;font-weight:700;">✓ Todos</button>
                <button type="button" onclick="window._consolaCascadaSelTodosSkus(false)" style="padding:5px 9px;border-radius:7px;border:1px solid #263449;background:#132038;color:#fda4af;font-size:0.72rem;cursor:pointer;font-weight:700;">✕ Ninguno</button>
              </div>
            ` : ''}
            ${STATE.tabActiva === 'auditoria_tecnica' && mostrarToolbarLista ? `
              <label style="display:inline-flex;align-items:center;gap:5px;cursor:pointer;font-size:0.74rem;color:#94a3b8;">
                <input type="checkbox" ${STATE.mostrarMicroDiferencias ? 'checked' : ''} onchange="window._consolaCascadaToggleMicroDiff(this.checked)" />
                <span>Incluir &lt; $1</span>
                <span id="radar-b2b-micro-info">${microOcultasActual > 0 ? `(${microOcultasActual})` : ''}</span>
              </label>
            ` : ''}
          </div>
        `;

        const subTabsAuditoriaHtml = STATE.tabActiva === 'auditoria_tecnica' ? `
          <div style="margin-bottom:8px;padding:9px 12px;background:#132038;border:1px solid #263449;border-radius:9px;">
            <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;margin-bottom:8px;">
              <span style="font-size:0.75rem;color:#94a3b8;">Capa técnica bajo demanda: no suma al contador principal ni se modifica salvo que lo indiques.</span>
              <label style="display:inline-flex;align-items:center;gap:5px;font-size:0.74rem;color:${STATE.incluirApagadasAlAplicar ? '#fde68a' : '#94a3b8'};cursor:pointer;font-weight:700;">
                <input type="checkbox" ${STATE.incluirApagadasAlAplicar ? 'checked' : ''} onchange="window._consolaCascadaToggleIncluirApagadas(this.checked)" />
                <span>Incluir listas apagadas al impactar</span>
              </label>
            </div>
            <div style="display:flex;gap:6px;flex-wrap:wrap;">
              <button type="button" onclick="window._consolaCascadaSetSubTabSec('apagadas_b2b')" style="padding:5px 10px;border-radius:7px;border:1px solid ${STATE.subTabSecundaria === 'apagadas_b2b' ? '#f59e0b' : '#263449'};background:${STATE.subTabSecundaria === 'apagadas_b2b' ? 'rgba(245,158,11,0.16)' : '#0f172a'};color:#f8fafc;cursor:pointer;font-size:0.73rem;font-weight:700;">Listas Apagadas (${gruposApagados.length})</button>
              <button type="button" onclick="window._consolaCascadaSetSubTabSec('bunker_sin_exp')" style="padding:5px 10px;border-radius:7px;border:1px solid ${STATE.subTabSecundaria === 'bunker_sin_exp' ? '#f59e0b' : '#263449'};background:${STATE.subTabSecundaria === 'bunker_sin_exp' ? 'rgba(245,158,11,0.16)' : '#0f172a'};color:#f8fafc;cursor:pointer;font-size:0.73rem;font-weight:700;">Búnker interno (${bunkerSinImpacto.length})</button>
              <button type="button" onclick="window._consolaCascadaSetSubTabSec('ingredientes')" style="padding:5px 10px;border-radius:7px;border:1px solid ${STATE.subTabSecundaria === 'ingredientes' ? '#f59e0b' : '#263449'};background:${STATE.subTabSecundaria === 'ingredientes' ? 'rgba(245,158,11,0.16)' : '#0f172a'};color:#f8fafc;cursor:pointer;font-size:0.73rem;font-weight:700;">Ingredientes / Puentes (${ingsVis.length})</button>
              <button type="button" onclick="window._consolaCascadaSetSubTabSec('manuales')" style="padding:5px 10px;border-radius:7px;border:1px solid ${STATE.subTabSecundaria === 'manuales' ? '#f59e0b' : '#263449'};background:${STATE.subTabSecundaria === 'manuales' ? 'rgba(245,158,11,0.16)' : '#0f172a'};color:#f8fafc;cursor:pointer;font-size:0.73rem;font-weight:700;">🔒 Precios Manuales (${manuales.length})</button>
            </div>
          </div>
        ` : '';

        return `
          ${avisosHtml}
          ${tarjetasHtml}
          <div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:10px;border-bottom:1px solid #1e293b;padding-bottom:8px;">
            ${tabs.map(t => `
              <button type="button" onclick="window._consolaCascadaSetTab('${t.id}')" style="padding:6px 12px;border-radius:8px;border:1px solid ${STATE.tabActiva === t.id ? '#38bdf8' : 'transparent'};background:${STATE.tabActiva === t.id ? 'rgba(56,189,248,0.16)' : 'transparent'};color:${STATE.tabActiva === t.id ? '#f8fafc' : '#94a3b8'};cursor:pointer;font-size:0.79rem;font-weight:700;">${esc(t.label)}</button>
            `).join('')}
          </div>
          ${subTabsAuditoriaHtml}
          ${toolbarBuscadorHtml}
          <div id="consola-cascada-tabla-scroll" style="max-height:360px;overflow:auto;border:1px solid #1e293b;border-radius:10px;background:#0b1220;"></div>
        `;
    }

    function obtenerEtiquetaBotonImpactar() {
        const resMay = STATE.simulacionActual ? calcularResumenMayorista(STATE.simulacionActual, true) : { visibles: [] };
        const b2bRealesCount = (resMay.visibles || []).filter(r =>
            STATE.listasSeleccionadas.has(Number(r.lista_id)) &&
            !STATE.skusExcluidos.has(norm(r.articulo_numero || r.sku))
        ).length;
        const nodosCount = STATE.incluirCanalNodos ? STATE.nodosSeleccionados.size : 0;
        if (b2bRealesCount === 0 && nodosCount > 0) return `✅ Impactar en ${nodosCount} Tienda${nodosCount === 1 ? '' : 's'} Nodo${nodosCount === 1 ? '' : 's'}`;
        if (b2bRealesCount > 0 && nodosCount === 0) return '✅ Impactar Mayoristas (Nodos retenidos)';
        if (b2bRealesCount > 0 && nodosCount > 0) return `✅ Impactar Mayoristas + ${nodosCount} Nodo${nodosCount === 1 ? '' : 's'}`;
        return '✅ Impactar selección';
    }

    function renderizarModal() {
        const body = document.getElementById('consola-cascada-body');
        if (!body) return;
        const listasMayoristas = obtenerListasMayoristas();
        const searchTerm = document.getElementById('cascada-search-input')?.value || '';
        const newCostVal = document.getElementById('cascada-nuevo-costo-input')?.value || '';
        const candidatos = filtrarItemsBusqueda(searchTerm);
        const enFoco = esModoFoco();
        const pn = obtenerPuertaNodos(STATE.simulacionActual);
        const nodosActivos = pn.por_nodo || [];

        const panelCanalesHtml = `
          <div style="display:grid;grid-template-columns:1fr 1.15fr;gap:12px;margin-bottom:14px;">
            <div style="padding:11px 13px;background:#132038;border-radius:11px;border:1px solid #1e293b;">
              <div style="font-size:0.76rem;font-weight:800;color:#cbd5e1;margin-bottom:7px;">Listas Mayoristas LAMDA</div>
              <div style="display:flex;flex-wrap:wrap;gap:9px;font-size:0.77rem;">
                ${listasMayoristas.map(lp => `
                  <label style="display:inline-flex;align-items:center;gap:5px;cursor:pointer;color:#e2e8f0;">
                    <input type="checkbox" ${STATE.listasSeleccionadas.has(Number(lp.id)) ? 'checked' : ''} onchange="window._consolaCascadaToggleLista(${lp.id}, this.checked)" style="accent-color:#10b981;cursor:pointer;" />
                    <span>${esc(lp.nombre)}</span>
                  </label>
                `).join('')}
              </div>
            </div>
            <div style="padding:11px 13px;background:${STATE.incluirCanalNodos ? 'rgba(14,165,233,0.10)' : '#132038'};border-radius:11px;border:1px solid ${STATE.incluirCanalNodos ? 'rgba(56,189,248,0.45)' : '#1e293b'};">
              <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
                <label style="display:inline-flex;align-items:center;gap:7px;cursor:pointer;color:${STATE.incluirCanalNodos ? '#bae6fd' : '#e2e8f0'};font-weight:800;font-size:0.78rem;">
                  <input type="checkbox" ${STATE.incluirCanalNodos ? 'checked' : ''} onchange="window._consolaCascadaToggleCanalNodos(this.checked)" style="accent-color:#0ea5e9;width:15px;height:15px;cursor:pointer;" />
                  <span>🏘️ Abrir Puerta de Nodos</span>
                </label>
                <span style="font-size:0.70rem;color:${STATE.incluirCanalNodos ? '#7dd3fc' : '#94a3b8'};">
                  ${STATE.incluirCanalNodos ? `${STATE.nodosSeleccionados.size} seleccionado(s)` : 'Desmarcado por defecto'}
                </span>
              </div>
              <div style="display:flex;flex-wrap:wrap;gap:6px;margin-top:8px;">
                ${nodosActivos.map(n => {
                    const sel = STATE.incluirCanalNodos && STATE.nodosSeleccionados.has(Number(n.nodo_id));
                    return `
                      <label title="${n.al_dia ? 'Al día' : `${n.ofertas_pendientes} oferta(s) pendientes (${fmtPct(n.variacion_pct_promedio)})`}"
                        style="display:inline-flex;align-items:center;gap:4px;padding:3px 8px;border-radius:999px;font-size:0.71rem;cursor:pointer;border:1px solid ${sel ? 'rgba(56,189,248,0.6)' : '#263449'};background:${sel ? 'rgba(14,165,233,0.22)' : '#0f172a'};color:${sel ? '#e0f2fe' : '#cbd5e1'};">
                        <input type="checkbox" ${sel ? 'checked' : ''} onchange="window._consolaCascadaToggleNodo(${n.nodo_id}, this.checked)" style="accent-color:#0ea5e9;cursor:pointer;" />
                        <span>${esc(n.nombre_marca)}</span>
                        ${n.al_dia ? '<span style="color:#6ee7b7;">✓</span>' : `<span style="color:#fde68a;font-weight:700;">${n.ofertas_pendientes}</span>`}
                      </label>
                    `;
                }).join('')}
              </div>
            </div>
          </div>
        `;

        const critsListaHeader = STATE.radarData?.criterios_activos || [];
        const critsRevHeader = STATE.radarData?.criterios_para_revisar || [];
        const critsPillLabel = critsRevHeader.length > 0
            ? `🧭 Criterios activos (${critsListaHeader.length}) · <span style="color:#fde68a;">${critsRevHeader.length} rev.</span>`
            : `🧭 Criterios activos (${critsListaHeader.length})`;

        body.innerHTML = `
          <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:12px;">
            <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
              <button type="button" onclick="window._consolaCascadaSetModo('RADAR')" style="padding:7px 14px;border-radius:8px;border:1px solid ${STATE.modo === 'RADAR' ? '#f59e0b' : '#263449'};background:${STATE.modo === 'RADAR' ? 'rgba(245,158,11,0.16)' : '#132038'};color:#f8fafc;font-weight:700;font-size:0.82rem;cursor:pointer;">${enFoco ? `🎯 Foco (${STATE.skusFiltroExplicito.size} SKU)` : '📡 Pendientes'}</button>
              <button type="button" onclick="window._consolaCascadaSetModo('CRITERIOS')" style="padding:7px 14px;border-radius:8px;border:1px solid ${STATE.modo === 'CRITERIOS' ? '#38bdf8' : '#263449'};background:${STATE.modo === 'CRITERIOS' ? 'rgba(56,189,248,0.16)' : '#132038'};color:#f8fafc;font-weight:700;font-size:0.82rem;cursor:pointer;">${critsPillLabel}</button>
              ${(!enFoco || STATE.skusFiltroExplicito.size === 1) ? `<button type="button" onclick="window._consolaCascadaSetModo('DISPARADOR')" style="padding:7px 14px;border-radius:8px;border:1px solid ${STATE.modo === 'DISPARADOR' ? '#10b981' : '#263449'};background:${STATE.modo === 'DISPARADOR' ? 'rgba(16,185,129,0.16)' : '#132038'};color:#f8fafc;font-weight:700;font-size:0.82rem;cursor:pointer;">⚡ Simular cambio de costo</button>` : ''}
              ${enFoco ? `<button type="button" onclick="window._consolaCascadaLimpiarFiltroSkus()" style="padding:6px 11px;border-radius:8px;border:1px solid #475569;background:#1e293b;color:#e2e8f0;font-weight:700;font-size:0.77rem;cursor:pointer;">✕ Ver todo</button>` : ''}
            </div>
            <details style="position:relative;">
              <summary style="cursor:pointer;font-size:0.76rem;color:#94a3b8;font-weight:700;padding:6px 10px;border-radius:8px;border:1px solid #1e293b;background:#132038;">⚙️ Filtros avanzados</summary>
              <div style="position:absolute;right:0;top:36px;z-index:20;width:360px;padding:12px;border-radius:10px;background:#111c32;border:1px solid #334155;box-shadow:0 16px 40px rgba(0,0,0,0.5);">
                <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:10px;padding-bottom:8px;border-bottom:1px solid #1e293b;font-size:0.78rem;">
                  <label for="cascada-piso-ganancia-input" style="color:#cbd5e1;font-weight:700;">Piso Ganancia Real ($):</label>
                  <input id="cascada-piso-ganancia-input" type="number" min="0" step="50" value="${esc(STATE.pisoGananciaReal)}" onchange="window._consolaCascadaSetPisoGanancia(this.value)" style="width:90px;background:#0f172a;color:#6ee7b7;border:1px solid #334155;border-radius:6px;padding:4px 8px;text-align:right;font-weight:800;font-family:monospace;" />
                </div>
                <div style="font-size:0.74rem;color:#94a3b8;font-weight:700;margin-bottom:6px;">Líneas de Negocio (LDN):</div>
                <div style="display:flex;flex-direction:column;gap:5px;font-size:0.76rem;">
                  ${LDN_LABELS.map(l => `
                    <label style="display:inline-flex;align-items:center;gap:6px;cursor:pointer;color:#e2e8f0;">
                      <input type="checkbox" ${STATE.ldnsSeleccionadas.has(l.key) ? 'checked' : ''} onchange="window._consolaCascadaToggleLdn('${l.key}', this.checked)" />
                      <span>${esc(l.label)}</span>
                    </label>
                  `).join('')}
                </div>
              </div>
            </details>
          </div>

          ${STATE.modo === 'DISPARADOR' ? `
            <div style="padding:12px 14px;background:#132038;border:1px solid #263449;border-radius:11px;margin-bottom:12px;">
              <div style="display:flex;gap:9px;flex-wrap:wrap;align-items:center;margin-bottom:8px;">
                <select id="cascada-tipo-disparador" onchange="window._consolaCascadaSetTipo(this.value)" style="background:#0f172a;color:#f8fafc;border:1px solid #334155;border-radius:8px;padding:7px 10px;font-size:0.80rem;">
                  <option value="INGREDIENTE" ${STATE.tipoDisparador === 'INGREDIENTE' ? 'selected' : ''}>Ingrediente / Insumo (por kg)</option>
                  <option value="ARTICULO_BUNKER" ${STATE.tipoDisparador === 'ARTICULO_BUNKER' ? 'selected' : ''}>Bulto comercial (LDN 1)</option>
                </select>
                <input id="cascada-search-input" type="text" value="${esc(searchTerm)}" oninput="window._consolaCascadaRefrescarLista()" placeholder="Buscar ingrediente o bulto..." style="flex:1;min-width:210px;background:#0f172a;color:#f8fafc;border:1px solid #334155;border-radius:8px;padding:7px 10px;font-size:0.80rem;" />
                <input id="cascada-nuevo-costo-input" type="number" step="0.01" min="0" value="${esc(newCostVal)}" placeholder="Nuevo costo ($)" style="width:155px;background:#0f172a;color:#f8fafc;border:1px solid #334155;border-radius:8px;padding:7px 10px;font-size:0.80rem;" />
                <button type="button" onclick="window._consolaCascadaSimular()" ${STATE.cargando ? 'disabled' : ''} style="padding:7px 14px;border-radius:8px;border:1px solid #38bdf8;background:#0284c7;color:#fff;font-weight:700;font-size:0.80rem;cursor:pointer;">🔍 Previsualizar</button>
              </div>
              <div id="cascada-search-results" style="max-height:130px;overflow-y:auto;border:1px solid #1e293b;border-radius:8px;background:#0b1220;">
                ${candidatos.map(it => {
                    const idKey = STATE.tipoDisparador === 'INGREDIENTE' ? String(it.id) : String(it.articulo_id);
                    const sel = STATE.itemSeleccionado && String(STATE.itemSeleccionado.key) === idKey;
                    const label = STATE.tipoDisparador === 'INGREDIENTE'
                        ? `<strong>${esc(it.nombre)}</strong> <span style="color:#94a3b8;">[#${it.id}]</span> · ${fmtMoney(it.costo_patron)}/kg`
                        : `<strong>${esc(it.nombre)}</strong> <span style="color:#94a3b8;">[${esc(it.articulo_id)}]</span> · ${fmtMoney(it.costo_base)}`;
                    return `<div onclick="window._consolaCascadaElegir('${esc(idKey)}', ${Number(it.costo_patron ?? it.costo_base ?? 0)})" style="padding:6px 10px;cursor:pointer;font-size:0.79rem;border-bottom:1px solid #172033;background:${sel ? 'rgba(16,185,129,0.20)' : 'transparent'};">${label}</div>`;
                }).join('')}
              </div>
            </div>
          ` : ''}

          ${STATE.modo === 'CRITERIOS' ? `
            <div id="consola-criterios-container" style="padding:12px 14px;background:#0b1220;border:1px solid #1e293b;border-radius:11px;min-height:220px;">
              ${typeof window.renderVistaCriteriosActivosHtml === 'function'
                  ? window.renderVistaCriteriosActivosHtml(critsListaHeader, {
                      filtro: STATE.criteriosFiltro,
                      busqueda: STATE.criteriosBusqueda,
                      expandidos: STATE.criteriosExpandidos,
                      prefix: 'rcrit'
                  })
                  : '<div style="padding:20px;color:#94a3b8;text-align:center;">Módulo de criterios no disponible.</div>'}
            </div>
          ` : `
          ${panelCanalesHtml}

          <div id="consola-cascada-preview">${renderizarTablaSimulacion()}</div>

          <div style="display:flex;justify-content:space-between;align-items:center;margin-top:14px;gap:10px;flex-wrap:wrap;padding-top:12px;border-top:1px solid #1e293b;">
            <div id="consola-cascada-status" style="font-size:0.80rem;color:#94a3b8;">${STATE.cargando ? '⏳ Calculando...' : 'Nada se modifica hasta que confirmes.'}</div>
            <div style="display:flex;gap:10px;flex-wrap:wrap;">
              ${STATE.modo === 'RADAR' ? `<button type="button" onclick="window._consolaCascadaSimular()" ${STATE.cargando ? 'disabled' : ''} style="padding:8px 14px;border-radius:8px;border:1px solid #334155;background:#162238;color:#e2e8f0;font-weight:700;font-size:0.81rem;cursor:pointer;">↻ Actualizar vista</button>` : ''}
              <button type="button" onclick="window._consolaCascadaAplicar()" ${STATE.cargando ? 'disabled' : ''} style="padding:9px 18px;border-radius:8px;border:none;background:#10b981;color:#052e20;font-weight:800;font-size:0.83rem;cursor:pointer;">${esc(obtenerEtiquetaBotonImpactar())}</button>
            </div>
          </div>
          `}
        `;
        if (STATE.modo === 'CRITERIOS') {
            const box = document.getElementById('consola-criterios-container');
            if (box) {
                box.querySelectorAll('[data-rcrit-filtro]').forEach(btn => {
                    btn.addEventListener('click', () => {
                        STATE.criteriosFiltro = btn.getAttribute('data-rcrit-filtro');
                        renderizarModal();
                    });
                });
                const inp = box.querySelector('[data-rcrit-search]');
                if (inp) {
                    inp.addEventListener('input', () => {
                        STATE.criteriosBusqueda = inp.value;
                        renderizarModal();
                        const inp2 = document.querySelector('#consola-criterios-container [data-rcrit-search]');
                        if (inp2) {
                            inp2.focus();
                            inp2.setSelectionRange(inp2.value.length, inp2.value.length);
                        }
                    });
                }
                box.querySelectorAll('[data-rcrit-toggle]').forEach(btn => {
                    btn.addEventListener('click', () => {
                        const id = Number(btn.getAttribute('data-rcrit-toggle'));
                        if (STATE.criteriosExpandidos.has(id)) STATE.criteriosExpandidos.delete(id);
                        else STATE.criteriosExpandidos.add(id);
                        renderizarModal();
                    });
                });
                box.querySelectorAll('[data-rcrit-decidir]').forEach(btn => {
                    btn.addEventListener('click', () => {
                        window._consolaCascadaAbrirCriterioIng(Number(btn.getAttribute('data-rcrit-decidir')));
                    });
                });
                box.querySelectorAll('[data-rcrit-renovar]').forEach(btn => {
                    btn.addEventListener('click', () => {
                        if (typeof window.ejecutarAccionRapidaCriterioIngrediente === 'function') {
                            window.ejecutarAccionRapidaCriterioIngrediente(Number(btn.getAttribute('data-rcrit-renovar')), 'RENOVAR_VIGENCIA', async () => {
                                const radar = await cargarRadarEnSegundoPlano();
                                if (radar) STATE.simulacionActual = sincronizarSimulacionDesdeRadar(radar);
                                renderizarModal();
                            });
                        }
                    });
                });
                box.querySelectorAll('[data-rcrit-auto]').forEach(btn => {
                    btn.addEventListener('click', () => {
                        if (typeof window.ejecutarAccionRapidaCriterioIngrediente === 'function') {
                            window.ejecutarAccionRapidaCriterioIngrediente(Number(btn.getAttribute('data-rcrit-auto')), 'VOLVER_AUTOMATICO', async () => {
                                const radar = await cargarRadarEnSegundoPlano();
                                if (radar) STATE.simulacionActual = sincronizarSimulacionDesdeRadar(radar);
                                renderizarModal();
                            });
                        }
                    });
                });
            }
        } else {
            renderizarSoloTablaActiva();
        }
    }

    function construirPayload(incluirExclusiones = true) {
        let disparador;
        if (STATE.modo === 'RADAR') {
            disparador = { tipo: 'FULL_GRAPH' };
        } else if (!STATE.itemSeleccionado) {
            throw new Error('Seleccioná primero un ingrediente o bulto para simular.');
        } else {
            const rawCosto = document.getElementById('cascada-nuevo-costo-input')?.value;
            const costoNum = Number(rawCosto);
            if (!Number.isFinite(costoNum) || costoNum < 0) {
                throw new Error('Ingresá un costo numérico válido mayor o igual a 0.');
            }
            if (STATE.tipoDisparador === 'INGREDIENTE') {
                disparador = {
                    tipo: 'INGREDIENTE',
                    ingrediente_id: Number(STATE.itemSeleccionado.key),
                    nuevo_costo_patron: costoNum
                };
            } else {
                disparador = {
                    tipo: 'ARTICULO_BUNKER',
                    articulo_id: String(STATE.itemSeleccionado.key),
                    nuevo_costo_base: costoNum,
                    ingrediente_calidad_id: STATE.calidadSeleccionadaId ? Number(STATE.calidadSeleccionadaId) : undefined,
                    ...(STATE.adoptarCalibreSecundario ? { adoptar_calibre_secundario: true } : {})
                };
            }
        }
        const listasIds = Array.from(STATE.listasSeleccionadas);
        const nodosIds = STATE.incluirCanalNodos ? Array.from(STATE.nodosSeleccionados) : [];
        return {
            disparador,
            filtros: {
                ldns_seleccionadas: Array.from(STATE.ldnsSeleccionadas),
                listas_seleccionadas: listasIds,
                ninguna_lista_b2b: listasIds.length === 0,
                incluir_canal_nodos: STATE.incluirCanalNodos && nodosIds.length > 0,
                nodos_seleccionados: nodosIds,
                solo_listas_activas: !STATE.incluirApagadasAlAplicar,
                piso_ganancia_real: STATE.pisoGananciaReal,
                incluir_manuales_ids: Array.from(STATE.incluirManualesIds),
                articulos_excluidos: incluirExclusiones ? Array.from(STATE.skusExcluidos) : [],
                articulos_incluidos: esModoFoco() ? Array.from(STATE.skusFiltroExplicito) : undefined,
                min_diff_precio: (STATE.modo === 'RADAR' && !STATE.mostrarMicroDiferencias) ? 1 : 0
            }
        };
    }

    async function simularActual() {
        try {
            const payload = construirPayload(false);
            STATE.cargando = true;
            renderizarModal();
            const resp = await fetch('/api/produccion/costos-grafo/simular', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload)
            });
            const data = await resp.json();
            if (!resp.ok && !data.requiere_seleccion_calidad) {
                throw new Error(data.error || 'Error simulando impacto.');
            }
            STATE.simulacionActual = data;
            STATE.cargando = false;
            renderizarModal();
        } catch (err) {
            STATE.cargando = false;
            renderizarModal();
            const st = document.getElementById('consola-cascada-status');
            if (st) st.innerHTML = `<span style="color:#fca5a5;">❌ ${esc(err.message)}</span>`;
        }
    }

    function construirResumenConfirmacionHumana(simPrev) {
        const c = simPrev?.cambios || {};
        const artMap = new Map();
        const listasNombres = new Set();
        let filasMayoristas = 0;
        let filasListaBaseNodos = 0;
        let filasGanBajaActivas = 0;

        for (const r of (c.listas_b2b || [])) {
            const skuKey = normSkuJs(r.articulo_numero);
            if (STATE.skusExcluidos.has(skuKey)) continue;
            if (!artMap.has(skuKey)) artMap.set(skuKey, r.descripcion_generada || r.articulo_numero);
            if (String(r.canal_comercial || 'MAYORISTA').toUpperCase() === 'NODOS') {
                filasListaBaseNodos += 1;
            } else {
                filasMayoristas += 1;
                if (r.lista_nombre) listasNombres.add(r.lista_nombre);
                if (r.disponible && r.alerta_ganancia_baja) filasGanBajaActivas += 1;
            }
        }
        const catNodos = (c.catalogo_nodos || []).filter(r => !STATE.skusExcluidos.has(normSkuJs(r.sku_nodo)));
        const ofeNodos = (c.ofertas_nodos || []).filter(r => !STATE.skusExcluidos.has(normSkuJs(r.sku_nodo)));
        const nodosNombresSet = new Set(ofeNodos.map(o => o.nodo_nombre).filter(Boolean));
        const artsBunker = (c.articulos || []).filter(r => !STATE.skusExcluidos.has(normSkuJs(r.articulo_id)));
        const ings = c.ingredientes || [];
        const totalNodosActivos = Number(simPrev?.puerta_nodos_estado?.total_nodos_activos || obtenerSelectores().nodos?.length || 0);
        const nodosActualizadosIds = new Set(ofeNodos.map(o => Number(o.nodo_id)));
        const nodosRetenidos = Math.max(0, totalNodosActivos - nodosActualizadosIds.size);

        const totalImpactos = filasMayoristas + filasListaBaseNodos + catNodos.length + ofeNodos.length + artsBunker.length + ings.length + STATE.incluirManualesIds.size;
        return {
            totalImpactos,
            articulosCount: artMap.size,
            filasMayoristas,
            filasListaBaseNodos,
            filasGanBajaActivas,
            listasNombres: Array.from(listasNombres),
            catNodosCount: catNodos.length,
            ofeNodosCount: ofeNodos.length,
            nodosNombres: Array.from(nodosNombresSet),
            nodosRetenidos,
            artsBunkerCount: artsBunker.length,
            ingsCount: ings.length,
            manualesOptInCount: STATE.incluirManualesIds.size
        };
    }

    async function confirmarImpactoUsuario(resumen) {
        const html = `
          <div style="text-align:left;font-size:0.86rem;line-height:1.55;color:#e2e8f0;">
            ${resumen.filasMayoristas > 0
                ? `<div>• <strong>Listas Mayoristas:</strong> ${resumen.articulosCount} producto(s) · ${resumen.filasMayoristas} precio(s)${resumen.listasNombres.length > 0 ? ` (${esc(resumen.listasNombres.join(', '))})` : ''}.</div>`
                : `<div style="color:#94a3b8;">• Listas Mayoristas: sin cambios en la selección.</div>`}
            ${STATE.incluirCanalNodos && STATE.nodosSeleccionados.size > 0
                ? `<div>• <strong>Puerta de Nodos abierta:</strong> ${resumen.ofeNodosCount} oferta(s) en <strong>${esc(resumen.nodosNombres.join(', ') || `${STATE.nodosSeleccionados.size} nodo(s)`)}</strong>${resumen.filasListaBaseNodos > 0 ? ` · Lista Base Nodos (L8): ${resumen.filasListaBaseNodos} precio(s)` : ''} (aplica automáticamente el margen de cada titular).${resumen.nodosRetenidos > 0 && resumen.ofeNodosCount > 0 ? ` <span style="color:#94a3b8;">${resumen.nodosRetenidos} nodo(s) quedan retenidos intactos.</span>` : ''}</div>`
                : `<div style="color:#94a3b8;">• <strong>Puerta de Nodos cerrada:</strong> ninguna tienda vecinal será modificada.</div>`}
            ${resumen.filasGanBajaActivas > 0 ? `<div style="color:#fde68a;margin-top:4px;">• ⚠️ ${resumen.filasGanBajaActivas} fila(s) activa(s) quedan debajo del piso de Ganancia Real (${fmtMoney(STATE.pisoGananciaReal)}).</div>` : ''}
            ${resumen.manualesOptInCount > 0 ? `<div style="color:#93c5fd;">• ✏️ ${resumen.manualesOptInCount} precio(s) manual(es) marcado(s) serán actualizados.</div>` : ''}
          </div>
        `;
        if (window.Swal && typeof window.Swal.fire === 'function') {
            const resSwal = await window.Swal.fire({
                icon: resumen.filasGanBajaActivas > 0 ? 'warning' : 'question',
                title: '¿Confirmás impactar esta selección?',
                html,
                background: '#0f172a',
                color: '#f8fafc',
                showCancelButton: true,
                confirmButtonColor: '#10b981',
                cancelButtonColor: '#475569',
                confirmButtonText: 'Sí, impactar ahora',
                cancelButtonText: 'Cancelar',
                didOpen: (popup) => {
                    const c = popup?.closest?.('.swal2-container');
                    if (c) c.style.zIndex = '25000';
                }
            });
            return Boolean(resSwal && resSwal.isConfirmed);
        }
        return window.confirm(`Se actualizarán ${resumen.filasMayoristas} precio(s) mayoristas y ${resumen.ofeNodosCount} oferta(s) en Nodos. ¿Confirmás?`);
    }

    async function aplicarActual() {
        try {
            const payload = construirPayload(true);
            STATE.cargando = true;
            renderizarModal();
            const stPrep = document.getElementById('consola-cascada-status');
            if (stPrep) stPrep.textContent = '⏳ Preparando resumen de confirmación...';

            const simResp = await fetch('/api/produccion/costos-grafo/simular', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload)
            });
            const simPrev = await simResp.json();
            if (!simResp.ok && !simPrev.requiere_seleccion_calidad) {
                throw new Error(simPrev.error || 'No se pudo previsualizar la selección actual.');
            }
            STATE.cargando = false;
            if (simPrev.requiere_seleccion_calidad) {
                STATE.simulacionActual = simPrev;
                renderizarModal();
                return;
            }
            renderizarModal();

            const resumenHum = construirResumenConfirmacionHumana(simPrev);
            if (resumenHum.totalImpactos === 0) {
                if (window.Swal) {
                    await window.Swal.fire({
                        icon: 'info',
                        title: 'Sin cambios para impactar',
                        text: 'No hay cambios pendientes en los canales seleccionados.',
                        background: '#0f172a',
                        color: '#f8fafc',
                        didOpen: (popup) => {
                            const c = popup?.closest?.('.swal2-container');
                            if (c) c.style.zIndex = '25000';
                        }
                    });
                }
                return;
            }

            const okConf = await confirmarImpactoUsuario(resumenHum);
            if (!okConf) return;

            STATE.cargando = true;
            renderizarModal();
            const resp = await fetch('/api/produccion/costos-grafo/aplicar', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload)
            });
            const data = await resp.json();
            if (!resp.ok) {
                throw new Error(data.error || 'No se pudieron impactar los precios.');
            }
            STATE.cargando = false;
            STATE.adoptarCalibreSecundario = false;
            if (typeof window.inicializarPizarra === 'function') {
                await window.inicializarPizarra(true);
            }
            await cargarRadarEnSegundoPlano();
            if (typeof window.recargarModuloNodosBarriales === 'function') {
                window.recargarModuloNodosBarriales().catch(() => {});
            }
            STATE.simulacionActual = sincronizarSimulacionDesdeRadar(STATE.radarData);
            renderizarModal();
            const st = document.getElementById('consola-cascada-status');
            if (st) {
                const r = data.resumen || {};
                const nodosMsg = (r.nodos_actualizados_ids || []).length > 0
                    ? `${r.nodos_actualizados_ids.length} nodo(s) actualizado(s) · ${r.nodos_retenidos_count || 0} retenido(s)`
                    : 'Nodos retenidos intactos';
                st.innerHTML = `<span style="color:#6ee7b7;font-weight:700;">✅ Listo: ${r.listas_modificadas || 0} precio(s) B2B · ${nodosMsg}.</span>`;
            }
        } catch (err) {
            STATE.cargando = false;
            renderizarModal();
            const st = document.getElementById('consola-cascada-status');
            if (st) st.innerHTML = `<span style="color:#fca5a5;">❌ ${esc(err.message)}</span>`;
        }
    }

    function seleccionarTabInicialInteligente(sim) {
        if (!sim) return 'listas_activas';
        const { visibles: actVis } = calcularResumenMayorista(sim, true);
        if (actVis.length > 0) return 'listas_activas';
        const pn = obtenerPuertaNodos(sim);
        if (pn.nodos_con_pendientes > 0) return 'puerta_nodos';
        const refs = sim.alertas_referencia_bulto_ingrediente || [];
        const susp = sim.alertas_en_suspenso || [];
        if (refs.length > 0 || susp.length > 0) return 'atencion_alertas';
        if (esModoFoco()) return 'auditoria_tecnica';
        return 'listas_activas';
    }

    window.refrescarRadarCostos = cargarRadarEnSegundoPlano;
    window._consolaCascadaGetTabActiva = () => STATE.tabActiva;

    window.abrirConsolaImpactoCascada = async function (opts = {}) {
        const modal = asegurarModalDom();
        modal.style.display = 'block';
        STATE.skusExcluidos.clear();
        STATE.adoptarCalibreSecundario = false;
        // Prudencia por defecto: abrir siempre con Puerta de Nodos cerrada
        STATE.incluirCanalNodos = false;
        STATE.nodosSeleccionados.clear();

        if (opts && opts.modo === 'DISPARADOR') {
            STATE.skusFiltroExplicito = null;
            STATE.etiquetaFiltroExplicito = '';
            STATE.modo = 'DISPARADOR';
            STATE.tipoDisparador = String(opts.tipoDisparador || 'ARTICULO_BUNKER').toUpperCase() === 'INGREDIENTE'
                ? 'INGREDIENTE'
                : 'ARTICULO_BUNKER';
            STATE.itemSeleccionado = null;
            STATE.calidadSeleccionadaId = null;
            STATE.simulacionActual = null;
            STATE.cargando = true;
            renderizarModal();
            const radar = await cargarRadarEnSegundoPlano();
            STATE.cargando = false;
            if (radar) {
                const sels = obtenerSelectores();
                if (STATE.tipoDisparador === 'INGREDIENTE' && opts.ingredienteId) {
                    const hitIng = (sels.ingredientes || []).find(i => Number(i.id) === Number(opts.ingredienteId));
                    if (hitIng) STATE.itemSeleccionado = { key: String(hitIng.id), costo: Number(hitIng.costo_patron || 0) };
                } else if (opts.articuloId) {
                    const targetSku = String(opts.articuloId).trim().toUpperCase();
                    const hitArt = (sels.articulos_bunker || []).find(a => String(a.articulo_id || '').trim().toUpperCase() === targetSku);
                    if (hitArt) STATE.itemSeleccionado = { key: String(hitArt.articulo_id), costo: Number(hitArt.costo_base || 0) };
                }
            }
            renderizarModal();
            const inpSearch = document.getElementById('cascada-search-input');
            if (inpSearch && opts.articuloId && STATE.tipoDisparador === 'ARTICULO_BUNKER') {
                inpSearch.value = String(opts.articuloId).trim();
            }
            const inpCosto = document.getElementById('cascada-nuevo-costo-input');
            const costoPre = opts.nuevoCostoBase !== undefined && opts.nuevoCostoBase !== null && opts.nuevoCostoBase !== ''
                ? Number(opts.nuevoCostoBase)
                : (STATE.itemSeleccionado ? Number(STATE.itemSeleccionado.costo || 0) : NaN);
            if (inpCosto && Number.isFinite(costoPre) && costoPre > 0) {
                inpCosto.value = String(costoPre);
            }
            if (opts.autoSimular === true && STATE.itemSeleccionado && Number.isFinite(costoPre) && costoPre > 0) {
                await simularActual();
            }
            return;
        }

        if (opts && Array.isArray(opts.skusEnfocados) && opts.skusEnfocados.length > 0) {
            STATE.skusFiltroExplicito = new Set(opts.skusEnfocados.map(normSkuJs).filter(Boolean));
            STATE.etiquetaFiltroExplicito = String(opts.etiquetaFiltro || '');
            STATE.modo = 'RADAR';
            STATE.tabActiva = normalizarTab(opts.tabInicial || 'listas_activas');
        } else {
            STATE.skusFiltroExplicito = null;
            STATE.etiquetaFiltroExplicito = '';
            STATE.modo = 'RADAR';
            STATE.tabActiva = opts?.tabInicial ? normalizarTab(opts.tabInicial) : 'listas_activas';
        }
        STATE.cargando = true;
        renderizarModal();
        const radar = await cargarRadarEnSegundoPlano();
        STATE.cargando = false;
        if (radar && STATE.modo === 'RADAR') {
            STATE.simulacionActual = sincronizarSimulacionDesdeRadar(radar);
            const tabIniRaw = String(opts?.tabInicial || '').trim();
            if (!tabIniRaw) {
                STATE.tabActiva = seleccionarTabInicialInteligente(STATE.simulacionActual);
            }
            if (['catalogo_nodos', 'puerta_nodos', 'ofertas_nodos'].includes(tabIniRaw)) {
                const pnIni = obtenerPuertaNodos(STATE.simulacionActual);
                const nodosConPend = (pnIni.por_nodo || []).filter(n => Number(n.ofertas_pendientes || 0) > 0);
                const hayBaseNodosPend = ((STATE.simulacionActual?.cambios?.catalogo_nodos || []).some(c => pasaFiltroFocoSku(c.sku_nodo)))
                    || ((STATE.simulacionActual?.cambios?.listas_b2b || []).some(r => String(r.canal_comercial || '').toUpperCase() === 'NODOS' && pasaFiltroFocoSku(r.articulo_numero)));
                if (nodosConPend.length > 0) {
                    STATE.incluirCanalNodos = true;
                    nodosConPend.forEach(n => STATE.nodosSeleccionados.add(Number(n.nodo_id)));
                } else if (hayBaseNodosPend && (pnIni.por_nodo || []).length > 0) {
                    STATE.incluirCanalNodos = true;
                    (pnIni.por_nodo || []).forEach(n => STATE.nodosSeleccionados.add(Number(n.nodo_id)));
                }
            }
        }
        renderizarModal();
    };

    window._consolaCascadaLimpiarFiltroSkus = function () {
        STATE.skusFiltroExplicito = null;
        STATE.etiquetaFiltroExplicito = '';
        renderizarModal();
    };

    window.cerrarConsolaImpactoCascada = function () {
        const modal = document.getElementById('modal-consola-cascada');
        if (modal) modal.style.display = 'none';
    };

    window._consolaCascadaSetModo = function (m) {
        STATE.modo = m;
        STATE.skusExcluidos.clear();
        STATE.adoptarCalibreSecundario = false;
        if (m === 'RADAR' || m === 'CRITERIOS') {
            STATE.simulacionActual = STATE.radarData ? sincronizarSimulacionDesdeRadar(STATE.radarData) : null;
        } else {
            STATE.simulacionActual = null;
        }
        renderizarModal();
    };

    window._consolaCascadaAbrirCriterioIng = function (ingredienteId) {
        if (typeof window.abrirModalCriterioCostoIngrediente !== 'function') return;
        const ingNum = Number(ingredienteId || 0);
        if (!ingNum) return;
        window.abrirModalCriterioCostoIngrediente(ingNum, {
            onGuardado: async () => {
                STATE.cargando = true;
                renderizarModal();
                const radar = await cargarRadarEnSegundoPlano();
                STATE.cargando = false;
                if (radar) STATE.simulacionActual = sincronizarSimulacionDesdeRadar(radar);
                renderizarModal();
            },
            onGuardadoSimular: async (d) => {
                await window._consolaCascadaSimularAdopcionReferencia(ingNum, Number(d?.costo_patron_nuevo || 0));
            }
        });
    };

    window._consolaCascadaSetPisoGanancia = async function (val) {
        const n = Number(val);
        const nuevoPiso = Number.isFinite(n) && n >= 0 ? n : 500;
        STATE.pisoGananciaReal = nuevoPiso;
        try {
            localStorage.setItem(LS_PISO_GANANCIA_KEY, String(nuevoPiso));
        } catch (_) {}
        if (STATE.modo === 'RADAR') {
            STATE.cargando = true;
            renderizarModal();
            const radar = await cargarRadarEnSegundoPlano();
            STATE.cargando = false;
            if (radar) STATE.simulacionActual = sincronizarSimulacionDesdeRadar(radar);
            renderizarModal();
        } else if (STATE.simulacionActual) {
            await simularActual();
        }
    };

    window._consolaCascadaSetTipo = function (t) {
        STATE.tipoDisparador = t;
        STATE.itemSeleccionado = null;
        STATE.calidadSeleccionadaId = null;
        STATE.adoptarCalibreSecundario = false;
        renderizarModal();
    };

    let _timerRefrescarListaCascada = null;
    window._consolaCascadaRefrescarLista = function () {
        if (_timerRefrescarListaCascada) clearTimeout(_timerRefrescarListaCascada);
        _timerRefrescarListaCascada = setTimeout(() => {
            _timerRefrescarListaCascada = null;
            const container = document.getElementById('cascada-search-results');
            if (!container) return;
            const term = document.getElementById('cascada-search-input')?.value || '';
            const candidatos = filtrarItemsBusqueda(term);
            container.innerHTML = candidatos.map(it => {
                const idKey = STATE.tipoDisparador === 'INGREDIENTE' ? String(it.id) : String(it.articulo_id);
                const sel = STATE.itemSeleccionado && String(STATE.itemSeleccionado.key) === idKey;
                const label = STATE.tipoDisparador === 'INGREDIENTE'
                    ? `<strong>${esc(it.nombre)}</strong> <span style="color:#94a3b8;">[#${it.id}]</span> · ${fmtMoney(it.costo_patron)}/kg`
                    : `<strong>${esc(it.nombre)}</strong> <span style="color:#94a3b8;">[${esc(it.articulo_id)}]</span> · ${fmtMoney(it.costo_base)}`;
                return `<div onclick="window._consolaCascadaElegir('${esc(idKey)}', ${Number(it.costo_patron ?? it.costo_base ?? 0)})" style="padding:6px 10px;cursor:pointer;font-size:0.79rem;border-bottom:1px solid #172033;background:${sel ? 'rgba(16,185,129,0.20)' : 'transparent'};">${label}</div>`;
            }).join('');
        }, 140);
    };

    window._consolaCascadaElegir = function (key, costoActual) {
        STATE.itemSeleccionado = { key };
        STATE.calidadSeleccionadaId = null;
        STATE.adoptarCalibreSecundario = false;
        renderizarModal();
        const inp = document.getElementById('cascada-nuevo-costo-input');
        if (inp) inp.value = String(costoActual || 0);
    };

    window._consolaCascadaSetCalidad = function (ingId) {
        STATE.calidadSeleccionadaId = Number(ingId);
        simularActual();
    };

    window._consolaCascadaAdoptarCalibreSecundario = function () {
        STATE.adoptarCalibreSecundario = true;
        simularActual();
    };

    window._consolaCascadaSimularAdopcionReferencia = function (ingredienteId, bultoCostoKg) {
        STATE.modo = 'DISPARADOR';
        STATE.tipoDisparador = 'INGREDIENTE';
        STATE.itemSeleccionado = { key: String(ingredienteId) };
        STATE.calidadSeleccionadaId = null;
        STATE.adoptarCalibreSecundario = false;
        STATE.tabActiva = 'listas_activas';
        renderizarModal();
        const inp = document.getElementById('cascada-nuevo-costo-input');
        if (inp) inp.value = String(bultoCostoKg || 0);
        simularActual();
    };

    window._consolaCascadaSetTab = function (tabId) {
        STATE.tabActiva = normalizarTab(tabId);
        STATE.filtroListaB2BId = '';
        const pv = document.getElementById('consola-cascada-preview');
        if (pv) {
            pv.innerHTML = renderizarTablaSimulacion();
            renderizarSoloTablaActiva();
        }
    };

    window._consolaCascadaSetSubTabSec = function (subId) {
        STATE.subTabSecundaria = subId;
        STATE.filtroListaB2BId = '';
        const pv = document.getElementById('consola-cascada-preview');
        if (pv) {
            pv.innerHTML = renderizarTablaSimulacion();
            renderizarSoloTablaActiva();
        }
    };

    window._consolaCascadaToggleIncluirApagadas = function (checked) {
        STATE.incluirApagadasAlAplicar = Boolean(checked);
        const pv = document.getElementById('consola-cascada-preview');
        if (pv) {
            pv.innerHTML = renderizarTablaSimulacion();
            renderizarSoloTablaActiva();
        }
    };

    window._consolaCascadaToggleLdn = function (k, checked) {
        if (checked) STATE.ldnsSeleccionadas.add(k);
        else STATE.ldnsSeleccionadas.delete(k);
    };

    window._consolaCascadaToggleLista = function (id, checked) {
        if (checked) STATE.listasSeleccionadas.add(Number(id));
        else STATE.listasSeleccionadas.delete(Number(id));
        renderizarModal();
    };

    window._consolaCascadaToggleCanalNodos = function (checked) {
        if (checked) {
            STATE.incluirCanalNodos = true;
            if (STATE.nodosSeleccionados.size === 0) {
                const pn = obtenerPuertaNodos(STATE.simulacionActual);
                const pendientes = (pn.por_nodo || []).filter(n => n.ofertas_pendientes > 0);
                if (pendientes.length > 0) {
                    pendientes.forEach(n => STATE.nodosSeleccionados.add(Number(n.nodo_id)));
                } else {
                    (pn.por_nodo || []).forEach(n => STATE.nodosSeleccionados.add(Number(n.nodo_id)));
                }
            }
        } else {
            STATE.incluirCanalNodos = false;
            STATE.nodosSeleccionados.clear();
        }
        renderizarModal();
    };

    window._consolaCascadaToggleNodo = function (nodoId, checked) {
        const nid = Number(nodoId);
        if (checked) {
            STATE.nodosSeleccionados.add(nid);
            STATE.incluirCanalNodos = true;
        } else {
            STATE.nodosSeleccionados.delete(nid);
            if (STATE.nodosSeleccionados.size === 0) STATE.incluirCanalNodos = false;
        }
        renderizarModal();
    };

    window._consolaCascadaSelNodosPendientes = function (abrir) {
        STATE.nodosSeleccionados.clear();
        if (abrir) {
            const pn = obtenerPuertaNodos(STATE.simulacionActual);
            const pendientes = (pn.por_nodo || []).filter(n => n.ofertas_pendientes > 0);
            pendientes.forEach(n => STATE.nodosSeleccionados.add(Number(n.nodo_id)));
            STATE.incluirCanalNodos = STATE.nodosSeleccionados.size > 0;
        } else {
            STATE.incluirCanalNodos = false;
        }
        renderizarModal();
    };

    window._consolaCascadaToggleExpandNodo = function (nodoId) {
        const nid = Number(nodoId);
        if (STATE.nodosExpandidos.has(nid)) STATE.nodosExpandidos.delete(nid);
        else STATE.nodosExpandidos.add(nid);
        renderizarSoloTablaActiva();
    };

    window._consolaCascadaToggleManual = function (id, checked) {
        if (checked) STATE.incluirManualesIds.add(Number(id));
        else STATE.incluirManualesIds.delete(Number(id));
    };

    window._consolaCascadaSetFiltroListaB2B = function (val) {
        STATE.filtroListaB2BId = val || '';
        renderizarSoloTablaActiva();
    };

    let _timerBusquedaArtCascada = null;
    window._consolaCascadaSetBusquedaArt = function (val) {
        STATE.filtroBusquedaArticulo = val || '';
        if (_timerBusquedaArtCascada) clearTimeout(_timerBusquedaArtCascada);
        _timerBusquedaArtCascada = setTimeout(() => {
            _timerBusquedaArtCascada = null;
            renderizarSoloTablaActiva();
        }, 140);
    };

    window._consolaCascadaToggleMicroDiff = function (checked) {
        STATE.mostrarMicroDiferencias = Boolean(checked);
        const pv = document.getElementById('consola-cascada-preview');
        if (pv) {
            pv.innerHTML = renderizarTablaSimulacion();
            renderizarSoloTablaActiva();
        }
    };

    window._consolaCascadaToggleSku = function (skuKey, checked) {
        const k = normSkuJs(skuKey);
        if (checked) STATE.skusExcluidos.delete(k);
        else STATE.skusExcluidos.add(k);
        renderizarSoloTablaActiva();
    };

    window._consolaCascadaToggleExpandSku = function (skuKey) {
        const k = normSkuJs(skuKey);
        if (STATE.skusExpandidos.has(k)) STATE.skusExpandidos.delete(k);
        else STATE.skusExpandidos.add(k);
        renderizarSoloTablaActiva();
    };

    window._consolaCascadaSelTodosSkus = function (seleccionar) {
        const sim = STATE.simulacionActual;
        if (!sim) return;
        const visibles = obtenerSkusUnicosVisibles(sim);
        if (seleccionar) visibles.forEach(k => STATE.skusExcluidos.delete(k));
        else visibles.forEach(k => STATE.skusExcluidos.add(k));
        renderizarSoloTablaActiva();
    };

    window._consolaCascadaSimular = simularActual;
    window._consolaCascadaAplicar = aplicarActual;

    window._consolaCascadaEximirSuspenso = async function (listaId, sku, nombre, activar = true) {
        try {
            let motivo = 'Exención consciente autorizada desde Radar';
            if (activar && window.Swal && typeof window.Swal.fire === 'function') {
                const { value, isConfirmed } = await window.Swal.fire({
                    icon: 'question',
                    title: 'Eximir margen',
                    html: `<div style="font-size:0.84rem;color:#cbd5e1;text-align:left;margin-bottom:8px;">
                        Vas a levantar temporalmente el estado <strong>En Suspenso</strong> de <strong>${esc(nombre || sku)}</strong> en esta lista. Caduca automáticamente si el costo supera <strong>+2%</strong>.
                    </div>`,
                    input: 'text',
                    inputLabel: 'Motivo comercial',
                    inputValue: 'Precio estratégico aprobado',
                    showCancelButton: true,
                    confirmButtonText: '🛡️ Aprobar Exención',
                    cancelButtonText: 'Cancelar',
                    confirmButtonColor: '#0284c7',
                    background: '#0f172a',
                    color: '#f8fafc',
                    inputValidator: (v) => (!v || !String(v).trim()) ? 'Ingresá un motivo breve.' : null,
                    didOpen: (popup) => {
                        const c = popup?.closest?.('.swal2-container');
                        if (c) c.style.zIndex = '25000';
                    }
                });
                if (!isConfirmed) return;
                motivo = String(value).trim();
            }
            const resp = await fetch(`/api/produccion/listas/${Number(listaId)}/articulos/${encodeURIComponent(sku)}/exencion-margen`, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ activar: Boolean(activar), motivo })
            });
            const data = await resp.json().catch(() => ({}));
            if (!resp.ok || data.error) throw new Error(data.error || `HTTP ${resp.status}`);
            const radarAct = await cargarRadarEnSegundoPlano();
            if (STATE.modo === 'RADAR' && radarAct) {
                STATE.simulacionActual = sincronizarSimulacionDesdeRadar(radarAct);
                renderizarModal();
            } else if (STATE.simulacionActual) {
                await simularActual();
            }
        } catch (err) {
            if (window.Swal) {
                window.Swal.fire({
                    icon: 'error',
                    title: 'No se pudo actualizar',
                    text: err.message,
                    background: '#0f172a',
                    color: '#f8fafc',
                    didOpen: (popup) => {
                        const c = popup?.closest?.('.swal2-container');
                        if (c) c.style.zIndex = '25000';
                    }
                });
            } else {
                alert('Error: ' + err.message);
            }
        }
    };

    function obtenerContextoSkuFoco(sku) {
        const cleanSku = String(sku || '').trim();
        const skuUpper = cleanSku.toUpperCase();
        const master = window.pizarraSimulacionMaster || {};
        const art = (master.articulosBunker || []).find(a => normSkuJs(a.articulo_id) === skuUpper)
            || (STATE.radarData?.selectores?.articulos_bunker || []).find(a => normSkuJs(a.articulo_id) === skuUpper)
            || null;
        let ldnNum = Number(art?.ldn_canonica?.ldn || 0);
        if (!ldnNum && (art?.ldn_codigo || art?.ldn)) {
            const mLdn = String(art.ldn_codigo || art.ldn).match(/(\d+)/);
            if (mLdn) ldnNum = Number(mLdn[1]);
        }
        if (!ldnNum) ldnNum = art?.tiene_receta ? 2 : 1;
        const kilosUnidad = Math.max(0.001, Number(art?.kilos_unidad || 1));
        const costoBase = Number(art?.costo_base || 0);
        return {
            sku: art?.articulo_id || cleanSku,
            nombre: art?.descripcion_generada || art?.descripcion || art?.nombre || cleanSku,
            ldnNum,
            kilosUnidad,
            costoBase,
            artMaster: art
        };
    }

    window._consolaCascadaAbrirConciliacion = function (sku) {
        const cleanSku = String(sku || '').trim();
        if (!cleanSku) return;
        window.cerrarConsolaImpactoCascada();
        if (typeof window.abrirModuloConciliacionIA === 'function') {
            window.abrirModuloConciliacionIA(cleanSku);
        }
    };

    window._consolaCascadaSimularSkuFoco = function (sku) {
        const ctx = obtenerContextoSkuFoco(sku);
        STATE.modo = 'DISPARADOR';
        STATE.tipoDisparador = 'ARTICULO_BUNKER';
        STATE.itemSeleccionado = { key: ctx.sku };
        STATE.calidadSeleccionadaId = null;
        STATE.adoptarCalibreSecundario = false;
        renderizarModal();
        const costoInp = document.getElementById('cascada-nuevo-costo-input');
        if (costoInp) costoInp.value = String(ctx.costoBase || 0);
    };

    window._consolaCascadaAbrirEnPizarra = function (sku) {
        const cleanSku = String(sku || '').trim();
        if (!cleanSku) return;
        window.cerrarConsolaImpactoCascada();
        const ctx = obtenerContextoSkuFoco(cleanSku);
        if (ctx.ldnNum >= 1 && ctx.ldnNum <= 8 && typeof window.cambiarContextoLDN === 'function') {
            window.cambiarContextoLDN(ctx.ldnNum);
        }
        const searchEl = document.getElementById('search-articulos');
        if (searchEl) searchEl.value = ctx.sku;
        if (typeof window.filtrarArticulos === 'function') window.filtrarArticulos(true);
        if (typeof window.seleccionarArticulo === 'function') window.seleccionarArticulo(ctx.sku);
    };

    window._consolaCascadaRefrescarSiAbierta = function () {
        const modal = document.getElementById('modal-consola-cascada');
        if (modal && modal.style.display && modal.style.display !== 'none' && STATE.radarData) {
            renderizarModal();
        }
    };

    document.addEventListener('DOMContentLoaded', () => {
        cargarRadarEnSegundoPlano();
        try {
            const params = new URLSearchParams(window.location.search || '');
            const abrirRadar = (params.get('radar') || '').trim().toLowerCase();
            if (abrirRadar === '1' || abrirRadar === 'true') {
                const skuParam = (params.get('sku') || '').trim();
                setTimeout(() => {
                    if (typeof window.abrirConsolaImpactoCascada === 'function') {
                        window.abrirConsolaImpactoCascada({
                            skusEnfocados: skuParam ? [skuParam] : undefined,
                            etiquetaFiltro: skuParam ? `Ingreso reciente: ${skuParam}` : ''
                        });
                    }
                }, 150);
            }
        } catch (_) {}
    });
})();
