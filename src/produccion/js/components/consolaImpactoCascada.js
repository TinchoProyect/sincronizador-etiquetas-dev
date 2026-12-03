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

    const STATE = {
        radarData: null,
        simulacionActual: null,
        tabActiva: 'listas_activas', // 'listas_activas' | 'ofertas_nodos' | 'catalogo_nodos' | 'rentabilidad_coherencia' | 'secundario'
        subTabSecundaria: 'apagadas_b2b', // 'apagadas_b2b' | 'bunker_sin_exp' | 'ingredientes' | 'manuales'
        modo: 'RADAR', // 'RADAR' | 'DISPARADOR'
        tipoDisparador: 'INGREDIENTE', // 'INGREDIENTE' | 'ARTICULO_BUNKER'
        itemSeleccionado: null,
        calidadSeleccionadaId: null,
        incluirManualesIds: new Set(),
        ldnsSeleccionadas: new Set(['LDN_1', 'LDN_2', 'LDN_3', 'LDN_4', 'LDN_5', 'LDN_6', 'LDN_8']),
        listasSeleccionadas: new Set(), // Solo Listas Mayoristas B2B (canal_comercial !== 'NODOS')
        listasInicializadas: false,
        incluirCanalNodos: true,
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

    function fmtDiff(n) {
        const val = Number(n || 0);
        return (val >= 0 ? '+' : '') + fmtMoney(val);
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
        for (const cat of (c.catalogo_nodos || [])) {
            if (pasaFiltroFocoSku(cat.sku_nodo) && Number(cat.origen_ingrediente_id) > 0) ingIdsFoco.add(Number(cat.origen_ingrediente_id));
        }
        for (const ofe of (c.ofertas_nodos || [])) {
            if (pasaFiltroFocoSku(ofe.sku_nodo) && Number(ofe.origen_ingrediente_id) > 0) ingIdsFoco.add(Number(ofe.origen_ingrediente_id));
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
        const pad = compacto ? 'padding:2px 6px;font-size:0.69rem;' : 'padding:3px 8px;font-size:0.72rem;';
        const baseCss = `${pad}display:inline-flex;align-items:center;gap:4px;border-radius:6px;text-decoration:none;font-weight:700;white-space:nowrap;`;
        const links = [];

        if (skuClean && !esMixVirtual) {
            links.push(
                `<a href="${esc(buildUrlFinanzasBunker(skuClean, listaId))}" target="_blank" rel="noopener" title="Abrir Finanzas Búnker filtrado en ${esc(skuClean)}" style="${baseCss}background:rgba(16,185,129,0.16);border:1px solid rgba(16,185,129,0.45);color:#6ee7b7;">💰 Finanzas Búnker</a>`
            );
            links.push(
                `<a href="${esc(buildUrlFichaBunker(skuClean))}" target="_blank" rel="noopener" title="${tieneReceta ? 'Ver Receta y Ficha en Búnker' : 'Ver Ficha del artículo en Búnker'}" style="${baseCss}background:rgba(56,189,248,0.14);border:1px solid rgba(56,189,248,0.4);color:#bae6fd;">${tieneReceta ? '🧪 Ver Receta / Ficha' : '📋 Ver Ficha'}</a>`
            );
        }
        if (ingNum > 0) {
            links.push(
                `<a href="${esc(buildUrlIngrediente(ingNum, ingredienteNombre))}" target="_blank" rel="noopener" title="Ir al Ingrediente #${ingNum}" style="${baseCss}background:rgba(245,158,11,0.16);border:1px solid rgba(245,158,11,0.45);color:#fde68a;">🌾 Ingrediente (#${ingNum})</a>`
            );
        }
        if (links.length === 0) return '';
        return `<div style="display:flex;flex-wrap:wrap;gap:4px;align-items:center;">${links.join('')}</div>`;
    }

    function obtenerListasMayoristas() {
        const all = STATE.radarData?.selectores?.listas || [];
        return all.filter(l => String(l.canal_comercial || 'MAYORISTA').toUpperCase() !== 'NODOS');
    }

    function sincronizarSimulacionDesdeRadar(radar) {
        if (!radar) return null;
        return {
            ok: true,
            piso_ganancia_real: radar.piso_ganancia_real ?? STATE.pisoGananciaReal,
            cambios: radar.divergencias || {},
            resumen: radar.resumen || {},
            resumen_ejecutivo: radar.resumen_ejecutivo || null,
            alertas_costo_cero: radar.alertas_costo_cero || [],
            alertas_ganancia_baja: radar.alertas_ganancia_baja || [],
            alertas_en_suspenso: radar.alertas_en_suspenso || [],
            alertas_nodos_en_suspenso: radar.alertas_nodos_en_suspenso || [],
            alertas_mano_obra: radar.alertas_mano_obra || [],
            inconsistencias_estructurales: radar.inconsistencias_estructurales || []
        };
    }

    function renderCeldaArticulo(descripcion, sku, ldn, extraBadgesHtml = '') {
        const nom = String(descripcion || '').trim() || String(sku || '-');
        const cod = String(sku || '').trim();
        const ldnTxt = LDN_BADGE_MAP[ldn] || (ldn ? String(ldn).replace('_', ' ') : '');
        return `
          <div style="display:flex;flex-direction:column;gap:3px;">
            <strong style="color:#f8fafc;font-size:0.82rem;line-height:1.25;">${esc(nom)}</strong>
            <div style="display:flex;align-items:center;gap:5px;flex-wrap:wrap;">
              ${cod ? `<span style="font-family:monospace;font-size:0.69rem;padding:1px 6px;border-radius:4px;background:#1e293b;border:1px solid #334155;color:#cbd5e1;">${esc(cod)}</span>` : ''}
              ${ldnTxt ? `<span style="font-size:0.67rem;padding:1px 6px;border-radius:4px;background:rgba(56,189,248,0.14);border:1px solid rgba(56,189,248,0.3);color:#bae6fd;font-weight:700;">${esc(ldnTxt)}</span>` : ''}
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
                    items: []
                });
            }
            const g = mapa.get(skuKey);
            if (!g.origen_ingrediente_id && r.origen_ingrediente_id) {
                g.origen_ingrediente_id = r.origen_ingrediente_id;
                g.origen_ingrediente_nombre = r.origen_ingrediente_nombre || null;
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
        if (STATE.tabActiva === 'secundario') {
            const { visibles: apaVis } = calcularResumenMayorista(sim, false);
            apaVis.forEach(r => set.add(normSkuJs(r.articulo_numero)));
        }
        (c.catalogo_nodos || []).forEach(r => { if (pasaFiltroFocoSku(r.sku_nodo)) set.add(normSkuJs(r.sku_nodo)); });
        (c.ofertas_nodos || []).forEach(r => { if (pasaFiltroFocoSku(r.sku_nodo)) set.add(normSkuJs(r.sku_nodo)); });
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
        const desfasesActivos = Number(radar?.total_desfases_activos ?? radar?.total_desfases ?? 0);
        const secundarios = Number(radar?.total_desfases_secundarios || 0);
        const ganBajaActivas = Number(rej.alertas_ganancia_baja_activas || 0);
        const moActivas = Number(rej.alertas_mano_obra_activas ?? radar?.alertas_mano_obra?.length ?? 0);
        const inconsActivas = Number(rej.inconsistencias_activas || 0);
        const enSuspensoActivas = Number(rej.en_suspenso_activas ?? radar?.alertas_en_suspenso?.length ?? 0);
        const enSuspensoNodos = Number(rej.en_suspenso_nodos_activas ?? radar?.alertas_nodos_en_suspenso?.length ?? 0);

        if (desfasesActivos > 0) {
            if (icono) icono.textContent = '🕸️';
            badge.textContent = String(desfasesActivos);
            badge.style.background = '#ef4444';
            badge.style.color = '#ffffff';
            btn.style.borderColor = 'rgba(239,68,68,0.65)';
            btn.title = `Radar Activo: ${desfasesActivos} desfase(s) de precios B2B y Nodos pendiente(s) de impactar`
                + (enSuspensoActivas > 0 ? ` · ${enSuspensoActivas} En Suspenso${enSuspensoNodos > 0 ? ` (${enSuspensoNodos} Canal Nodos)` : ''}` : '')
                + ` · ${secundarios} secundario(s) · Auditoría: ${ganBajaActivas} Gan. Real baja / ${moActivas} MO / ${inconsActivas} Incoherencias`;
        } else {
            if (icono) icono.textContent = '🟢';
            badge.textContent = '0';
            badge.style.background = '#10b981';
            badge.style.color = '#062e22';
            btn.style.borderColor = 'rgba(16,185,129,0.55)';
            const notasConsultivas = [];
            if (enSuspensoActivas > 0) notasConsultivas.push(`${enSuspensoActivas} En Suspenso${enSuspensoNodos > 0 ? ` (${enSuspensoNodos} Nodos)` : ''}`);
            if (ganBajaActivas > 0 || moActivas > 0 || inconsActivas > 0) {
                notasConsultivas.push(`${ganBajaActivas + moActivas + inconsActivas} obs. de auditoría interna`);
            }
            if (secundarios > 0) notasConsultivas.push(`${secundarios} en listas apagadas`);
            btn.title = notasConsultivas.length > 0
                ? `Precios activos B2B y Nodos al día (0 desfases) · Consultivo en modal: ${notasConsultivas.join(' · ')}`
                : 'Radar de Costos al día (0 desfases detectados)';
        }

        if (suspPill) {
            if (enSuspensoActivas > 0) {
                suspPill.style.display = 'inline-flex';
                suspPill.textContent = `🚫 ${enSuspensoActivas}`;
                suspPill.title = `${enSuspensoActivas} oferta(s) activas En Suspenso${enSuspensoNodos > 0 ? ` (${enSuspensoNodos} Canal Nodos)` : ''}. Hacé clic para revisar En Suspenso.`;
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
        let modal = document.getElementById('modal-consola-cascada');
        if (modal) return modal;

        modal = document.createElement('div');
        modal.id = 'modal-consola-cascada';
        modal.style.cssText = [
            'display:none', 'position:fixed', 'inset:0', 'z-index:9999',
            'background:rgba(2,6,23,0.84)', 'backdrop-filter:blur(4px)',
            'padding:18px', 'overflow-y:auto', 'font-family:inherit'
        ].join(';');
        modal.innerHTML = `
          <div style="max-width:1280px;margin:0 auto;background:#0f172a;border:1px solid #334155;border-radius:14px;color:#f8fafc;box-shadow:0 24px 60px rgba(0,0,0,0.55);overflow:hidden;">
            <div style="display:flex;justify-content:space-between;align-items:center;padding:15px 20px;background:#1e293b;border-bottom:1px solid #334155;gap:12px;flex-wrap:wrap;">
              <div>
                <h2 style="margin:0;font-size:1.12rem;display:flex;align-items:center;gap:8px;">
                  <span>🕸️ Radar de Costos y Actualización de Precios</span>
                </h2>
                <div style="font-size:0.78rem;color:#94a3b8;margin-top:3px;">
                  Vista principal enfocada en Listas Activas (disponible = true) + Canal Nodos · Protección Anti-$0 y Piso Ganancia Real
                </div>
              </div>
              <button type="button" onclick="window.cerrarConsolaImpactoCascada()" style="background:#334155;color:#f8fafc;border:none;border-radius:8px;padding:7px 14px;cursor:pointer;font-weight:700;">✕ Cerrar</button>
            </div>
            <div id="consola-cascada-body" style="padding:16px 20px;"></div>
          </div>
        `;
        document.body.appendChild(modal);
        return modal;
    }

    function obtenerSelectores() {
        return STATE.radarData?.selectores || { ingredientes: [], articulos_bunker: [], listas: [] };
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
                : '(sin ajustes menores a $1)';
        }

        const incPorSku = new Map();
        for (const inc of (sim?.inconsistencias_estructurales || [])) {
            const k = normSkuJs(inc.articulo_numero);
            if (!incPorSku.has(k)) incPorSku.set(k, []);
            incPorSku.get(k).push(inc);
        }

        if (grupos.length === 0) {
            return soloDisponibles
                ? `<div style="padding:20px;text-align:center;color:#94a3b8;">✅ Sin diferencias pendientes en Listas Mayoristas Activas para los filtros seleccionados.</div>`
                : `<div style="padding:20px;text-align:center;color:#94a3b8;">Sin diferencias en Listas Mayoristas Apagadas (disponible = false) para los filtros seleccionados.</div>`;
        }

        const piso = Number(sim?.piso_ganancia_real ?? STATE.pisoGananciaReal);
        return `
          <table style="width:100%;border-collapse:collapse;font-size:0.80rem;">
            <thead><tr style="background:#1e293b;color:#cbd5e1;text-align:left;position:sticky;top:0;z-index:2;">
              <th style="padding:8px;width:34px;">Sel.</th>
              <th style="padding:8px;min-width:255px;">Artículo y Accesos</th>
              <th style="padding:8px;">Listas afectadas (Actual → Nuevo)</th>
              <th style="padding:8px;width:125px;text-align:right;">Detalle</th>
            </tr></thead>
            <tbody>
              ${grupos.slice(0, 150).map(g => {
                  const incluido = !STATE.skusExcluidos.has(g.sku_key);
                  const expandido = STATE.skusExpandidos.has(g.sku_key);
                  const incsSku = incPorSku.get(g.sku_key) || [];
                  const primeraListaId = g.items[0]?.lista_id || null;

                  const badgeIncons = incsSku.length > 0
                      ? `<span title="${esc(incsSku.map(x => x.mensaje).join(' | '))}" style="font-size:0.67rem;padding:1px 6px;border-radius:4px;background:rgba(245,158,11,0.18);border:1px solid rgba(245,158,11,0.5);color:#fde68a;font-weight:700;">🧩 ${incsSku.length} incoh.</span>`
                      : '';

                  const chipsHtml = g.items.map(it => {
                      const sube = Number(it.diff_precio) >= 0;
                      const colorDiff = sube ? '#fca5a5' : '#6ee7b7';
                      const ganBajaHtml = it.alerta_ganancia_baja
                          ? `<span title="Ganancia Real proyectada ${fmtMoney(it.ganancia_real_nueva)} por debajo del piso ${fmtMoney(piso)}" style="padding:1px 5px;border-radius:4px;background:${it.disponible ? 'rgba(239,68,68,0.22)' : 'rgba(245,158,11,0.2)'};color:${it.disponible ? '#fecaca' : '#fde68a'};font-size:0.68rem;font-weight:800;">⚠️ Gan ${fmtMoney(it.ganancia_real_nueva)}</span>`
                          : '';
                      return `
                        <span style="display:inline-flex;align-items:center;gap:5px;padding:3px 8px;border-radius:6px;background:#1e293b;border:1px solid ${it.alerta_ganancia_baja ? (it.disponible ? 'rgba(239,68,68,0.5)' : 'rgba(245,158,11,0.45)') : '#334155'};font-size:0.74rem;line-height:1.25;">
                          <strong style="color:#e2e8f0;">${esc(it.lista_nombre || `Lista ${it.lista_id}`)}:</strong>
                          <span style="color:#94a3b8;">${fmtMoney(it.precio_actual)}</span>
                          <span style="color:#64748b;">→</span>
                          <strong style="color:#6ee7b7;">${fmtMoney(it.precio_nuevo)}</strong>
                          <span style="color:${colorDiff};font-weight:700;">(${fmtDiff(it.diff_precio)})</span>
                          ${ganBajaHtml}
                        </span>
                      `;
                  }).join('');

                  const detalleRow = expandido ? `
                    <tr style="background:#0f172a;">
                      <td></td>
                      <td colspan="3" style="padding:6px 10px 10px 10px;">
                        <table style="width:100%;border-collapse:collapse;font-size:0.76rem;border:1px solid #334155;border-radius:6px;overflow:hidden;">
                          <thead><tr style="background:#1e293b;color:#94a3b8;text-align:left;">
                            <th style="padding:5px 8px;">Lista</th>
                            <th style="padding:5px 8px;">Actual</th>
                            <th style="padding:5px 8px;">Nuevo</th>
                            <th style="padding:5px 8px;">Dif.</th>
                            <th style="padding:5px 8px;">Ganancia Real (Act → Nva)</th>
                            <th style="padding:5px 8px;text-align:right;">Abrir</th>
                          </tr></thead>
                          <tbody>
                            ${g.items.map(it => {
                                const ganAct = it.ganancia_real_actual !== null && it.ganancia_real_actual !== undefined ? fmtMoney(it.ganancia_real_actual) : '-';
                                const ganNva = it.ganancia_real_nueva !== null && it.ganancia_real_nueva !== undefined ? fmtMoney(it.ganancia_real_nueva) : '-';
                                const colorGan = it.alerta_ganancia_baja ? (it.disponible ? '#fca5a5' : '#fde68a') : '#6ee7b7';
                                return `
                                  <tr style="border-top:1px solid #1e293b;">
                                    <td style="padding:5px 8px;color:#e2e8f0;font-weight:600;">${esc(it.lista_nombre || `Lista ${it.lista_id}`)}</td>
                                    <td style="padding:5px 8px;color:#94a3b8;">${fmtMoney(it.precio_actual)}</td>
                                    <td style="padding:5px 8px;color:#6ee7b7;font-weight:700;">${fmtMoney(it.precio_nuevo)}</td>
                                    <td style="padding:5px 8px;color:${it.diff_precio >= 0 ? '#fca5a5' : '#6ee7b7'};font-weight:700;">${fmtDiff(it.diff_precio)}</td>
                                    <td style="padding:5px 8px;color:${colorGan};font-weight:700;">${ganAct} → ${ganNva}</td>
                                    <td style="padding:5px 8px;text-align:right;">
                                      <a href="${esc(buildUrlFinanzasBunker(g.sku, it.lista_id))}" target="_blank" rel="noopener" style="color:#6ee7b7;font-weight:700;text-decoration:none;">💰 Abrir lista</a>
                                    </td>
                                  </tr>
                                `;
                            }).join('')}
                          </tbody>
                        </table>
                      </td>
                    </tr>
                  ` : '';

                  return `
                    <tr style="border-top:1px solid #334155;opacity:${incluido ? '1' : '0.45'};">
                      <td style="padding:8px;vertical-align:top;">
                        <input type="checkbox" ${incluido ? 'checked' : ''} onchange="window._consolaCascadaToggleSku('${esc(g.sku_key)}', this.checked)" title="Incluir o excluir este artículo al impactar precios" />
                      </td>
                      <td style="padding:8px;vertical-align:top;">
                        ${renderCeldaArticulo(g.descripcion_generada, g.sku, g.ldn, badgeIncons)}
                        <div style="margin-top:5px;">
                          ${renderAccesosDirectos({
                              sku: g.sku,
                              listaId: primeraListaId,
                              tieneReceta: g.tiene_receta,
                              ingredienteId: g.origen_ingrediente_id,
                              ingredienteNombre: g.origen_ingrediente_nombre,
                              compacto: true
                          })}
                        </div>
                      </td>
                      <td style="padding:8px;vertical-align:top;">
                        <div style="display:flex;flex-wrap:wrap;gap:5px;">${chipsHtml}</div>
                      </td>
                      <td style="padding:8px;vertical-align:top;text-align:right;">
                        <button type="button" onclick="window._consolaCascadaToggleExpandSku('${esc(g.sku_key)}')" style="padding:4px 8px;border-radius:6px;border:1px solid #475569;background:#1e293b;color:#cbd5e1;cursor:pointer;font-size:0.72rem;white-space:nowrap;">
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

    function renderTablaRentabilidadYCoherencia(sim) {
        const alertasGan = (sim?.alertas_ganancia_baja || []).filter(r =>
            pasaFiltroTextoGrupo(r.descripcion_generada, r.articulo_numero, r.ldn, r.lista_nombre)
        );
        const alertasMo = (sim?.alertas_mano_obra || []).filter(r =>
            pasaFiltroTextoGrupo(r.descripcion_generada, r.articulo_numero, r.ldn, r.mensaje || '')
        );
        const incons = (sim?.inconsistencias_estructurales || []).filter(r =>
            pasaFiltroTextoGrupo(r.descripcion_generada, r.articulo_numero, r.ldn, `${r.mensaje || ''} ${r.lista_nombre || ''}`)
        );
        const piso = Number(sim?.piso_ganancia_real ?? STATE.pisoGananciaReal);
        const primarias = alertasGan.filter(r => r.disponible);
        const secundarias = alertasGan.filter(r => !r.disponible);

        const renderBloqueGanancia = (rows, titulo, esPrimaria) => {
            if (rows.length === 0) return '';
            const bgHead = esPrimaria ? 'rgba(239,68,68,0.16)' : 'rgba(245,158,11,0.12)';
            const borderCol = esPrimaria ? 'rgba(239,68,68,0.45)' : 'rgba(245,158,11,0.4)';
            const textCol = esPrimaria ? '#fecaca' : '#fde68a';
            return `
              <div style="margin-bottom:12px;border:1px solid ${borderCol};border-radius:8px;overflow:hidden;">
                <div style="padding:8px 12px;background:${bgHead};color:${textCol};font-weight:800;font-size:0.80rem;">
                  ${titulo} (${rows.length})
                </div>
                <table style="width:100%;border-collapse:collapse;font-size:0.78rem;">
                  <thead><tr style="background:#1e293b;color:#cbd5e1;text-align:left;">
                    <th style="padding:7px;">Artículo</th>
                    <th style="padding:7px;">Lista / Modo</th>
                    <th style="padding:7px;">Precio (Act → Proy)</th>
                    <th style="padding:7px;">Ganancia Real (Act → Proy)</th>
                    <th style="padding:7px;">Accesos Directos</th>
                  </tr></thead>
                  <tbody>
                    ${rows.slice(0, 120).map(r => `
                      <tr style="border-top:1px solid #334155;">
                        <td style="padding:7px;">${renderCeldaArticulo(r.descripcion_generada, r.articulo_numero, r.ldn)}</td>
                        <td style="padding:7px;">
                          <strong style="color:#e2e8f0;">${esc(r.lista_nombre)}</strong>
                          <div style="font-size:0.70rem;color:#94a3b8;">${esc(r.modo_calculo)} · Margen ${Number(r.margen_ganancia || 0).toFixed(1)}%</div>
                        </td>
                        <td style="padding:7px;">${fmtMoney(r.precio_actual)} → <strong>${fmtMoney(r.precio_nuevo)}</strong></td>
                        <td style="padding:7px;">
                          <strong style="color:${esPrimaria ? '#fca5a5' : '#fde68a'};">${fmtMoney(r.ganancia_real_actual)} → ${fmtMoney(r.ganancia_real_nueva)}</strong>
                          <div style="font-size:0.70rem;color:#94a3b8;">Faltan ${fmtMoney(r.faltante_piso)} vs piso ${fmtMoney(piso)}</div>
                        </td>
                        <td style="padding:7px;">
                          ${renderAccesosDirectos({
                              sku: r.articulo_numero,
                              listaId: r.lista_id,
                              tieneReceta: r.tiene_receta,
                              ingredienteId: r.origen_ingrediente_id,
                              ingredienteNombre: r.origen_ingrediente_nombre,
                              compacto: true
                          })}
                        </td>
                      </tr>
                    `).join('')}
                  </tbody>
                </table>
              </div>
            `;
        };

        const inconsHtml = incons.length > 0 ? `
          <div style="margin-bottom:8px;border:1px solid rgba(56,189,248,0.4);border-radius:8px;overflow:hidden;">
            <div style="padding:8px 12px;background:rgba(56,189,248,0.14);color:#bae6fd;font-weight:800;font-size:0.80rem;">
              🧩 Incoherencias Estructurales Detectadas por Datos (${incons.length})
            </div>
            <table style="width:100%;border-collapse:collapse;font-size:0.78rem;">
              <thead><tr style="background:#1e293b;color:#cbd5e1;text-align:left;">
                <th style="padding:7px;">Severidad</th>
                <th style="padding:7px;">Artículo</th>
                <th style="padding:7px;">Diagnóstico Estructural</th>
                <th style="padding:7px;">Accesos Directos</th>
              </tr></thead>
              <tbody>
                ${incons.slice(0, 120).map(inc => {
                    const esAct = inc.severidad === 'PRIMARIA_ACTIVA';
                    return `
                      <tr style="border-top:1px solid #334155;">
                        <td style="padding:7px;">
                          <span style="padding:2px 7px;border-radius:999px;font-size:0.70rem;font-weight:800;background:${esAct ? 'rgba(239,68,68,0.22)' : 'rgba(245,158,11,0.18)'};color:${esAct ? '#fecaca' : '#fde68a'};">
                            ${esAct ? '🔴 Activa' : '🟡 Secundaria'}
                          </span>
                        </td>
                        <td style="padding:7px;">${renderCeldaArticulo(inc.descripcion_generada, inc.articulo_numero, inc.ldn)}</td>
                        <td style="padding:7px;color:#e2e8f0;">
                          <div style="font-size:0.70rem;color:#93c5fd;font-weight:700;">${esc(inc.tipo)}</div>
                          <div>${esc(inc.mensaje)}</div>
                        </td>
                        <td style="padding:7px;">
                          ${renderAccesosDirectos({
                              sku: inc.articulo_numero,
                              listaId: inc.lista_id || null,
                              tieneReceta: inc.tiene_receta,
                              ingredienteId: inc.origen_ingrediente_id,
                              ingredienteNombre: inc.origen_ingrediente_nombre,
                              compacto: true
                          })}
                        </td>
                      </tr>
                    `;
                }).join('')}
              </tbody>
            </table>
          </div>
        ` : '';

        const alertasMoHtml = alertasMo.length > 0 ? `
          <div style="margin-bottom:12px;border:1px solid rgba(251,191,36,0.42);border-radius:8px;overflow:hidden;">
            <div style="padding:8px 12px;background:rgba(251,191,36,0.14);color:#fde68a;font-weight:800;font-size:0.80rem;">
              ⏱️ Auditoría Determinista de Mano de Obra (${alertasMo.length})
            </div>
            <table style="width:100%;border-collapse:collapse;font-size:0.78rem;">
              <thead><tr style="background:#1e293b;color:#cbd5e1;text-align:left;">
                <th style="padding:7px;">Estado MO</th>
                <th style="padding:7px;">Artículo</th>
                <th style="padding:7px;">Diagnóstico / Medición Real</th>
                <th style="padding:7px;">MO Actual → Sugerida</th>
                <th style="padding:7px;">Accesos Directos</th>
              </tr></thead>
              <tbody>
                ${alertasMo.slice(0, 120).map(mo => {
                    const esApagadaMed = mo.tipo === 'MO_APAGADA_CON_MEDICION';
                    const esDesfasada = mo.tipo === 'MO_DESFASADA';
                    const badgeBg = esApagadaMed ? 'rgba(239,68,68,0.22)' : (esDesfasada ? 'rgba(245,158,11,0.2)' : 'rgba(148,163,184,0.18)');
                    const badgeCol = esApagadaMed ? '#fecaca' : (esDesfasada ? '#fde68a' : '#cbd5e1');
                    const badgeLbl = esApagadaMed ? '🔴 MO apagada c/medición' : (esDesfasada ? '🟡 MO desfasada' : '⚪ Sin medición/MO');
                    return `
                      <tr style="border-top:1px solid #334155;">
                        <td style="padding:7px;">
                          <span style="padding:2px 7px;border-radius:999px;font-size:0.70rem;font-weight:800;background:${badgeBg};color:${badgeCol};">${badgeLbl}</span>
                        </td>
                        <td style="padding:7px;">${renderCeldaArticulo(mo.descripcion_generada, mo.articulo_numero, mo.ldn)}</td>
                        <td style="padding:7px;color:#e2e8f0;">
                          <div>${esc(mo.mensaje)}</div>
                          <div style="font-size:0.70rem;color:#94a3b8;">Tarifa ref.: ${fmtMoney(mo.tarifa_hora_canonica)}/h · ${mo.listas_activas_count} lista(s) activa(s)</div>
                        </td>
                        <td style="padding:7px;">
                          <span>${fmtMoney(mo.mo_actual_promedio)}</span> → <strong style="color:#fde68a;">${fmtMoney(mo.mo_sugerida)}</strong>
                        </td>
                        <td style="padding:7px;">
                          <div style="display:flex;flex-wrap:wrap;gap:4px;align-items:center;">
                            <button type="button" onclick="window._consolaCascadaAbrirEnPizarra('${esc(mo.articulo_numero)}')" style="padding:2px 7px;font-size:0.69rem;border-radius:6px;border:1px solid rgba(251,191,36,0.45);background:rgba(251,191,36,0.16);color:#fde68a;font-weight:700;cursor:pointer;">⏱️ Editar MO aquí</button>
                            ${renderAccesosDirectos({
                                sku: mo.articulo_numero,
                                tieneReceta: mo.tiene_receta,
                                ingredienteId: mo.origen_ingrediente_id,
                                ingredienteNombre: mo.origen_ingrediente_nombre,
                                compacto: true
                            })}
                          </div>
                        </td>
                      </tr>
                    `;
                }).join('')}
              </tbody>
            </table>
          </div>
        ` : '';

        if (!primarias.length && !secundarias.length && !incons.length && !alertasMo.length) {
            return `<div style="padding:22px;text-align:center;color:#6ee7b7;">✅ Ninguna fila por debajo del piso de Ganancia Real (${fmtMoney(piso)}), ni alertas de Mano de Obra ni incoherencias estructurales detectadas.</div>`;
        }

        return `
          <div style="padding:10px;">
            ${alertasMoHtml}
            ${renderBloqueGanancia(primarias, `🔴 Alertas Primarias (Listas Activas) con Ganancia Real < ${fmtMoney(piso)}`, true)}
            ${inconsHtml}
            ${renderBloqueGanancia(secundarias, `🟡 Alertas Secundarias (Listas Apagadas disponible = false) con Ganancia Real < ${fmtMoney(piso)}`, false)}
          </div>
        `;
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
        } else if (STATE.tabActiva === 'ofertas_nodos') {
            const listData = (c.ofertas_nodos || []).filter(r =>
                pasaFiltroTextoGrupo(r.descripcion_generada, r.sku_nodo, r.ldn, r.nodo_nombre)
            );
            if (listData.length === 0) {
                tablaHtml = `<div style="padding:18px;text-align:center;color:#94a3b8;">Sin cambios pendientes en Ofertas en Tiendas de Nodos.</div>`;
            } else {
                tablaHtml = `
                  <table style="width:100%;border-collapse:collapse;font-size:0.80rem;">
                    <thead><tr style="background:#1e293b;color:#cbd5e1;text-align:left;position:sticky;top:0;">
                      <th style="padding:7px;width:34px;">Sel.</th>
                      <th style="padding:7px;">Nodo</th>
                      <th style="padding:7px;">Artículo y Accesos</th>
                      <th style="padding:7px;">Base LAMDA → Nodo</th>
                      <th style="padding:7px;">Margen Nodo</th>
                      <th style="padding:7px;">Precio Vecino (Act → Nvo)</th>
                      <th style="padding:7px;">Gan. Neta Gestor</th>
                    </tr></thead>
                    <tbody>
                      ${listData.slice(0, 150).map(r => {
                          const skuKey = normSkuJs(r.sku_nodo);
                          const incluido = !STATE.skusExcluidos.has(skuKey);
                          return `
                            <tr style="border-top:1px solid #334155;opacity:${incluido ? '1' : '0.45'};">
                              <td style="padding:7px;"><input type="checkbox" ${incluido ? 'checked' : ''} onchange="window._consolaCascadaToggleSku('${esc(skuKey)}', this.checked)" /></td>
                              <td style="padding:7px;font-weight:700;color:#e2e8f0;">${esc(r.nodo_nombre)}</td>
                              <td style="padding:7px;">
                                ${renderCeldaArticulo(r.descripcion_generada, r.sku_nodo, r.ldn)}
                                <div style="margin-top:4px;">${renderAccesosDirectos({ sku: r.sku_nodo, listaId: r.lista_precio_bunker_id, tieneReceta: r.tiene_receta, ingredienteId: r.origen_ingrediente_id, ingredienteNombre: r.origen_ingrediente_nombre, compacto: true })}</div>
                              </td>
                              <td style="padding:7px;">${fmtMoney(r.precio_base_nodo_snapshot_actual)} → <strong style="color:#e2e8f0;">${fmtMoney(r.precio_base_nodo_snapshot_nuevo)}</strong></td>
                              <td style="padding:7px;">${Number(r.margen_gestor_pct_preservado || 0).toFixed(1)}%</td>
                              <td style="padding:7px;font-weight:700;color:#93c5fd;">${fmtMoney(r.precio_venta_vecino_actual)} → ${fmtMoney(r.precio_venta_vecino_nuevo)}</td>
                              <td style="padding:7px;color:#6ee7b7;font-weight:700;">${fmtMoney(r.ganancia_unitaria_gestor_nuevo)}</td>
                            </tr>
                          `;
                      }).join('')}
                    </tbody>
                  </table>
                `;
            }
        } else if (STATE.tabActiva === 'catalogo_nodos') {
            const listData = (c.catalogo_nodos || []).filter(r =>
                pasaFiltroTextoGrupo(r.descripcion_generada, r.sku_nodo, r.ldn)
            );
            if (listData.length === 0) {
                tablaHtml = `<div style="padding:18px;text-align:center;color:#94a3b8;">Sin cambios pendientes en Precio Base LAMDA → Nodo.</div>`;
            } else {
                tablaHtml = `
                  <table style="width:100%;border-collapse:collapse;font-size:0.80rem;">
                    <thead><tr style="background:#1e293b;color:#cbd5e1;text-align:left;position:sticky;top:0;">
                      <th style="padding:7px;width:34px;">Sel.</th>
                      <th style="padding:7px;">Artículo y Accesos</th>
                      <th style="padding:7px;">Costo Puro (Act → Nvo)</th>
                      <th style="padding:7px;">Precio Base LAMDA → Nodo (Act → Nvo)</th>
                    </tr></thead>
                    <tbody>
                      ${listData.slice(0, 150).map(r => {
                          const skuKey = normSkuJs(r.sku_nodo);
                          const incluido = !STATE.skusExcluidos.has(skuKey);
                          return `
                            <tr style="border-top:1px solid #334155;opacity:${incluido ? '1' : '0.45'};">
                              <td style="padding:7px;"><input type="checkbox" ${incluido ? 'checked' : ''} onchange="window._consolaCascadaToggleSku('${esc(skuKey)}', this.checked)" /></td>
                              <td style="padding:7px;">
                                ${renderCeldaArticulo(r.descripcion_generada, r.sku_nodo, r.ldn)}
                                <div style="margin-top:4px;">${renderAccesosDirectos({ sku: r.sku_nodo, tieneReceta: r.tiene_receta, ingredienteId: r.origen_ingrediente_id, ingredienteNombre: r.origen_ingrediente_nombre, compacto: true })}</div>
                              </td>
                              <td style="padding:7px;">${fmtMoney(r.costo_puro_total_actual)} → ${fmtMoney(r.costo_puro_total_nuevo)}</td>
                              <td style="padding:7px;font-weight:700;color:#6ee7b7;">${fmtMoney(r.precio_base_nodo_final_actual)} → ${fmtMoney(r.precio_base_nodo_final_nuevo)}</td>
                            </tr>
                          `;
                      }).join('')}
                    </tbody>
                  </table>
                `;
            }
        } else if (STATE.tabActiva === 'rentabilidad_coherencia') {
            tablaHtml = renderTablaRentabilidadYCoherencia(sim);
        } else if (STATE.tabActiva === 'en_suspenso') {
            tablaHtml = renderTablaEnSuspenso(sim);
        } else if (STATE.tabActiva === 'secundario') {
            if (STATE.subTabSecundaria === 'apagadas_b2b') {
                tablaHtml = renderTablaB2BAgrupada(sim, false);
            } else if (STATE.subTabSecundaria === 'bunker_sin_exp') {
                const artsTodos = (c.articulos || []).filter(r =>
                    pasaFiltroTextoGrupo(r.descripcion_generada, r.articulo_id, r.ldn)
                );
                const sinImpacto = artsTodos.filter(a => !a.impacta_lista_activa);
                const listaMostrar = sinImpacto.length > 0 ? sinImpacto : artsTodos;
                if (listaMostrar.length === 0) {
                    tablaHtml = `<div style="padding:18px;text-align:center;color:#94a3b8;">Sin desfases en Artículos Búnker sin exposición activa.</div>`;
                } else {
                    tablaHtml = `
                      <table style="width:100%;border-collapse:collapse;font-size:0.80rem;">
                        <thead><tr style="background:#1e293b;color:#cbd5e1;text-align:left;position:sticky;top:0;">
                          <th style="padding:7px;width:34px;">Sel.</th>
                          <th style="padding:7px;">Artículo y Accesos</th>
                          <th style="padding:7px;">Exposición</th>
                          <th style="padding:7px;">Costo Base Actual</th>
                          <th style="padding:7px;">Costo Base Nuevo</th>
                          <th style="padding:7px;">Diferencia</th>
                        </tr></thead>
                        <tbody>
                          ${listaMostrar.slice(0, 150).map(r => {
                              const skuKey = normSkuJs(r.articulo_id);
                              const incluido = !STATE.skusExcluidos.has(skuKey);
                              return `
                                <tr style="border-top:1px solid #334155;opacity:${incluido ? '1' : '0.45'};">
                                  <td style="padding:7px;"><input type="checkbox" ${incluido ? 'checked' : ''} onchange="window._consolaCascadaToggleSku('${esc(skuKey)}', this.checked)" /></td>
                                  <td style="padding:7px;">
                                    ${renderCeldaArticulo(r.descripcion_generada, r.articulo_id, r.ldn)}
                                    <div style="margin-top:4px;">${renderAccesosDirectos({ sku: r.articulo_id, tieneReceta: r.tiene_receta, ingredienteId: r.origen_ingrediente_id, ingredienteNombre: r.origen_ingrediente_nombre, compacto: true })}</div>
                                  </td>
                                  <td style="padding:7px;font-size:0.72rem;color:#94a3b8;">
                                    ${r.en_lista_activa ? `${r.listas_activas_count} lista(s) activa(s) s/impacto >= $1` : 'Sin listas activas'}
                                  </td>
                                  <td style="padding:7px;">${fmtMoney(r.costo_base_actual)}</td>
                                  <td style="padding:7px;font-weight:700;color:#6ee7b7;">${fmtMoney(r.costo_base_nuevo)}</td>
                                  <td style="padding:7px;color:${r.diff >= 0 ? '#fca5a5' : '#6ee7b7'};font-weight:700;">${fmtDiff(r.diff)}</td>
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
                    tablaHtml = `<div style="padding:18px;text-align:center;color:#94a3b8;">Sin cambios pendientes en Ingredientes / Puentes.</div>`;
                } else {
                    tablaHtml = `
                      <table style="width:100%;border-collapse:collapse;font-size:0.80rem;">
                        <thead><tr style="background:#1e293b;color:#cbd5e1;text-align:left;position:sticky;top:0;">
                          <th style="padding:7px;">Ingrediente</th>
                          <th style="padding:7px;">Rol</th>
                          <th style="padding:7px;">Actual</th>
                          <th style="padding:7px;">Nuevo</th>
                          <th style="padding:7px;">Acceso</th>
                        </tr></thead>
                        <tbody>
                          ${listData.slice(0, 150).map(r => `
                            <tr style="border-top:1px solid #334155;">
                              <td style="padding:7px;">
                                <strong style="color:#f8fafc;">${esc(r.nombre)}</strong>
                                <div style="font-size:0.70rem;color:#94a3b8;">#${r.ingrediente_id}${r.codigo ? ` · Cód. ${esc(r.codigo)}` : ''}</div>
                              </td>
                              <td style="padding:7px;">${esc(r.rol_ingrediente)}</td>
                              <td style="padding:7px;">${fmtMoney(r.costo_actual)}</td>
                              <td style="padding:7px;font-weight:700;color:#6ee7b7;">${fmtMoney(r.costo_nuevo)}</td>
                              <td style="padding:7px;">${renderAccesosDirectos({ ingredienteId: r.ingrediente_id, ingredienteNombre: r.nombre, compacto: true })}</td>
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
                    tablaHtml = `<div style="padding:18px;text-align:center;color:#94a3b8;">No hay precios manuales protegidos alcanzados por esta consulta.</div>`;
                } else {
                    tablaHtml = `
                      <table style="width:100%;border-collapse:collapse;font-size:0.80rem;">
                        <thead><tr style="background:#1e293b;color:#cbd5e1;text-align:left;position:sticky;top:0;">
                          <th style="padding:7px;">Actualizar</th>
                          <th style="padding:7px;">Lista / Estado</th>
                          <th style="padding:7px;">Artículo y Accesos</th>
                          <th style="padding:7px;">Precio Manual Protegido</th>
                          <th style="padding:7px;">Sugerido por Fórmula</th>
                        </tr></thead>
                        <tbody>
                          ${listData.slice(0, 150).map(r => `
                            <tr style="border-top:1px solid #334155;">
                              <td style="padding:7px;"><input type="checkbox" ${STATE.incluirManualesIds.has(Number(r.lista_articulo_id)) ? 'checked' : ''} onchange="window._consolaCascadaToggleManual(${r.lista_articulo_id}, this.checked)" /></td>
                              <td style="padding:7px;">
                                <strong>${esc(r.lista_nombre)}</strong>
                                <div style="font-size:0.69rem;color:${r.disponible ? '#6ee7b7' : '#94a3b8'};">${r.disponible ? '🟢 Activa' : '⚪ Apagada'}</div>
                              </td>
                              <td style="padding:7px;">
                                ${renderCeldaArticulo(r.descripcion_generada, r.articulo_numero, r.ldn)}
                                <div style="margin-top:4px;">${renderAccesosDirectos({ sku: r.articulo_numero, listaId: r.lista_id, tieneReceta: r.tiene_receta, ingredienteId: r.origen_ingrediente_id, ingredienteNombre: r.origen_ingrediente_nombre, compacto: true })}</div>
                              </td>
                              <td style="padding:7px;color:#fcd34d;font-weight:700;">${fmtMoney(r.precio_actual)}</td>
                              <td style="padding:7px;">${fmtMoney(r.precio_sugerido_formula)} (${fmtDiff(r.diff_teorica)})</td>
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

    function renderTablaEnSuspenso(sim) {
        const listRaw = (sim?.alertas_en_suspenso || []).filter(a => {
            const sku = a.articulo_numero || a.sku || '';
            return pasaFiltroFocoSku(sku) && pasaFiltroTextoGrupo(a.descripcion_generada, sku, a.ldn, a.lista_nombre);
        });
        if (listRaw.length === 0) {
            return `<div style="padding:18px;text-align:center;color:#6ee7b7;background:rgba(16,185,129,0.08);border:1px solid rgba(16,185,129,0.25);border-radius:8px;">✅ No hay artículos activos En Suspenso bajo los filtros actuales.</div>`;
        }
        return `
          <div style="margin-bottom:10px;padding:9px 12px;border-radius:8px;border:1px solid rgba(239,68,68,0.45);background:rgba(239,68,68,0.1);color:#fecaca;font-size:0.79rem;">
            <strong>🚫 Artículos En Suspenso (${listRaw.length}):</strong> En catálogos externos y Portal B2B muestran <strong>"Solicitar cotización"</strong> (sin precio roto) hasta regularizar margen, costo o aprobar una Exención Consciente (+2% de tolerancia en costo).
          </div>
          <table style="width:100%;border-collapse:collapse;font-size:0.80rem;">
            <thead><tr style="background:#1e293b;color:#cbd5e1;text-align:left;position:sticky;top:0;">
              <th style="padding:7px;">Canal / Lista</th>
              <th style="padding:7px;">Artículo</th>
              <th style="padding:7px;">Motivo</th>
              <th style="padding:7px;">Precio / Margen</th>
              <th style="padding:7px;">Gan. Real</th>
              <th style="padding:7px;">Acciones</th>
            </tr></thead>
            <tbody>
              ${listRaw.slice(0, 180).map(a => {
                  const sku = a.articulo_numero || a.sku || '';
                  const esNodos = String(a.canal_comercial || '').toUpperCase() === 'NODOS' || Number(a.lista_id) === 8;
                  const motivo = a.motivo_suspenso || a.motivo_nuevo || a.motivo_actual || 'PERDIDA_NETA';
                  const puedeEximir = motivo !== 'PRECIO_CERO';
                  const precioVal = a.precio_actual ?? a.precio_nuevo ?? 0;
                  const margenVal = a.margen_ganancia ?? a.margen_nuevo ?? a.margen_actual ?? 0;
                  const ganVal = a.ganancia_real_actual ?? a.ganancia_real_nueva ?? 0;
                  const listaNombreEsc = esc(a.lista_nombre || `Lista ${a.lista_id}`);
                  const skuEsc = esc(sku);
                  const nombreEsc = esc(a.descripcion_generada || sku);
                  return `
                    <tr style="border-top:1px solid #334155;background:${esNodos ? 'rgba(245,158,11,0.08)' : 'transparent'};">
                      <td style="padding:7px;">
                        <span style="display:inline-block;padding:2px 6px;border-radius:4px;font-size:0.69rem;font-weight:800;background:${esNodos ? '#b45309' : '#7f1d1d'};color:#fff;">
                          ${esNodos ? '🏘️ NODOS' : 'B2B'} · ${listaNombreEsc}
                        </span>
                      </td>
                      <td style="padding:7px;">
                        ${renderCeldaArticulo(a.descripcion_generada || sku, sku, a.ldn)}
                      </td>
                      <td style="padding:7px;">
                        <span style="color:#fca5a5;font-weight:700;">${esc(motivo)}</span>
                        ${a.motivo_etiqueta ? `<div style="font-size:0.70rem;color:#cbd5e1;">${esc(a.motivo_etiqueta)}</div>` : ''}
                        ${a.exencion_caducada ? `<div style="margin-top:2px;"><span style="display:inline-block;padding:1px 5px;border-radius:4px;background:rgba(245,158,11,0.22);border:1px solid rgba(245,158,11,0.55);color:#fcd34d;font-size:0.68rem;font-weight:700;">⏰ Exención caducada (&gt;2%)</span></div>` : ''}
                        ${esNodos ? `<div style="font-size:0.69rem;color:#fcd34d;">🛡️ Tienda vecinal preservada intacta</div>` : ''}
                      </td>
                      <td style="padding:7px;">
                        <div>${fmtMoney(precioVal)}</div>
                        <div style="font-size:0.70rem;color:#94a3b8;">Margen ${Number(margenVal).toFixed(2)}%</div>
                      </td>
                      <td style="padding:7px;font-weight:700;color:#fca5a5;">${fmtMoney(ganVal)}</td>
                      <td style="padding:7px;">
                        <div style="display:flex;flex-wrap:wrap;gap:5px;align-items:center;">
                          ${puedeEximir ? `
                            <button type="button" data-sku="${skuEsc}" data-nombre="${nombreEsc}"
                              onclick="window._consolaCascadaEximirSuspenso(${Number(a.lista_id)}, this.dataset.sku, this.dataset.nombre)"
                              style="padding:3px 8px;border-radius:6px;border:1px solid #38bdf8;background:#0c4a6e;color:#e0f2fe;font-size:0.71rem;font-weight:700;cursor:pointer;">
                              🛡️ Eximir margen
                            </button>` : `<span style="font-size:0.69rem;color:#94a3b8;">$0 no eximible</span>`}
                          ${renderAccesosDirectos({
                              sku,
                              listaId: a.lista_id,
                              tieneReceta: a.tiene_receta,
                              ingredienteId: a.origen_ingrediente_id,
                              ingredienteNombre: a.origen_ingrediente_nombre,
                              compacto: true
                          })}
                        </div>
                      </td>
                    </tr>
                  `;
              }).join('')}
            </tbody>
          </table>
        `;
    }

    function renderizarTablaSimulacion() {
        const sim = STATE.simulacionActual;
        if (!sim) {
            return `<div style="padding:20px;text-align:center;color:#94a3b8;background:#1e293b;border-radius:10px;">Seleccioná un modo y ejecutá <strong>Previsualizar Impacto (Sin Guardar)</strong> para inspeccionar todos los precios antes de aplicarlos.</div>`;
        }

        if (sim.requiere_seleccion_calidad) {
            const cands = sim.calidades_candidatas || [];
            return `
              <div style="padding:16px;border-radius:10px;border:1px solid #f59e0b;background:rgba(245,158,11,0.12);margin-bottom:14px;">
                <div style="font-weight:700;color:#fcd34d;margin-bottom:6px;">⚠️ Selección de Calidad Obligatoria (${esc(sim.articulo_id)})</div>
                <div style="font-size:0.84rem;color:#fef3c7;margin-bottom:10px;">${esc(sim.mensaje)}</div>
                <div style="display:flex;flex-direction:column;gap:8px;">
                  ${cands.map(c => `
                    <label style="display:flex;align-items:center;gap:8px;padding:8px 10px;background:#0f172a;border-radius:8px;border:1px solid ${Number(STATE.calidadSeleccionadaId) === Number(c.ingrediente_id) ? '#10b981' : '#334155'};cursor:pointer;">
                      <input type="radio" name="cascada-calidad-radio" value="${c.ingrediente_id}" ${Number(STATE.calidadSeleccionadaId) === Number(c.ingrediente_id) ? 'checked' : ''} onchange="window._consolaCascadaSetCalidad(${c.ingrediente_id})" />
                      <span><strong>${esc(c.nombre)}</strong> <span style="color:#94a3b8;font-size:0.76rem;">(#${c.ingrediente_id})</span> — Costo actual: ${fmtMoney(c.costo_patron)} ${c.es_vinculo_costo_primario ? '<span style="color:#6ee7b7;font-size:0.75rem;">(Vínculo primario)</span>' : ''}</span>
                    </label>
                  `).join('')}
                </div>
              </div>
            `;
        }

        const c = sim.cambios || {};
        const alertasZero = (sim.alertas_costo_cero || []).filter(a => pasaFiltroFocoSku(a.sku));
        const alertasGan = (sim.alertas_ganancia_baja || []).filter(a => pasaFiltroFocoSku(a.articulo_numero));
        const alertasSusp = (sim.alertas_en_suspenso || []).filter(a => pasaFiltroFocoSku(a.articulo_numero || a.sku));
        const alertasNodosSusp = (sim.alertas_nodos_en_suspenso || []).filter(a => pasaFiltroFocoSku(a.articulo_numero || a.sku));
        const alertasMoVis = (sim.alertas_mano_obra || []).filter(a => pasaFiltroFocoSku(a.articulo_numero));
        const incons = (sim.inconsistencias_estructurales || []).filter(i => pasaFiltroFocoSku(i.articulo_numero));
        const manuales = (c.listas_manuales_omitidas || []).filter(r => pasaFiltroFocoSku(r.articulo_numero));
        const catNodosVis = (c.catalogo_nodos || []).filter(r => pasaFiltroFocoSku(r.sku_nodo));
        const ofertasNodosVis = (c.ofertas_nodos || []).filter(r => pasaFiltroFocoSku(r.sku_nodo));
        const ingsVis = obtenerIngredientesVisiblesFoco(sim);

        const { visibles: filasActivasVis, microOcultas: microAct } = calcularResumenMayorista(sim, true);
        const { visibles: filasApagadasVis, microOcultas: microApa } = calcularResumenMayorista(sim, false);
        const gruposActivos = agruparListasPorArticulo(filasActivasVis);
        const gruposApagados = agruparListasPorArticulo(filasApagadasVis);

        const bunkerSinImpacto = (c.articulos || []).filter(a => !a.impacta_lista_activa && pasaFiltroFocoSku(a.articulo_id));
        const skusSecundariosUnicos = new Set([
            ...gruposApagados.map(g => g.sku_key),
            ...bunkerSinImpacto.map(a => normSkuJs(a.articulo_id))
        ]);

        const piso = Number(sim?.piso_ganancia_real ?? STATE.pisoGananciaReal);
        const ganActivasCount = alertasGan.filter(a => a.disponible).length;
        const ganApagadasCount = alertasGan.filter(a => !a.disponible).length;
        const incActivasCount = incons.filter(i => i.severidad === 'PRIMARIA_ACTIVA').length;
        const incApagadasCount = incons.filter(i => i.severidad !== 'PRIMARIA_ACTIVA').length;

        let banners = '';
        if (alertasNodosSusp.length > 0) {
            banners += `
              <div style="padding:10px 14px;border-radius:8px;border:1px solid rgba(245,158,11,0.65);background:rgba(180,83,9,0.22);color:#fef3c7;font-size:0.80rem;margin-bottom:10px;">
                <div style="font-weight:800;margin-bottom:4px;">⚠️ En Suspenso (Canal Nodos · ${alertasNodosSusp.length} artículo(s) prioritario(s)):</div>
                <div style="color:#fde68a;">Sus tiendas vecinales y catálogo nodo permanecen protegidos (sin desactivar ofertas ni sobrescribir precios rotos) hasta regularizar margen, costo o aprobar Exención Consciente.</div>
              </div>
            `;
        }
        if (alertasZero.length > 0) {
            banners += `
              <div style="padding:10px 14px;border-radius:8px;border:1px solid rgba(239,68,68,0.55);background:rgba(239,68,68,0.12);color:#fecaca;font-size:0.80rem;margin-bottom:10px;">
                <div style="font-weight:800;margin-bottom:6px;">🛑 Alertas Costo $0,00 (${alertasZero.length} bloqueada(s) por seguridad anti-baja a $0):</div>
                <div style="display:flex;flex-direction:column;gap:6px;max-height:145px;overflow-y:auto;">
                  ${alertasZero.slice(0, 20).map(a => {
                      const motivo = a.motivo_humano
                          ? esc(a.motivo_humano)
                          : `falta costo de <strong>${esc(a.nombre)}</strong> (#${a.ingrediente_id})`;
                      return `
                        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;padding:5px 9px;border-radius:6px;background:rgba(127,29,29,0.5);border:1px solid rgba(248,113,113,0.4);">
                          <div>
                            <strong>${esc(a.articulo_nombre || a.sku)}</strong>
                            <span style="font-family:monospace;font-size:0.72rem;color:#fecaca;">[${esc(a.sku)}]</span>
                            ${a.tiene_lista_activa ? '<span style="font-size:0.68rem;padding:1px 5px;border-radius:4px;background:#ef4444;color:#fff;font-weight:800;margin-left:4px;">ACTIVA</span>' : '<span style="font-size:0.68rem;padding:1px 5px;border-radius:4px;background:#475569;color:#e2e8f0;margin-left:4px;">SECUNDARIA</span>'}
                            · ${motivo}
                          </div>
                          ${renderAccesosDirectos({
                              sku: a.sku,
                              listaId: a.lista_id || null,
                              tieneReceta: a.tiene_receta,
                              ingredienteId: a.ingrediente_id > 0 ? a.ingrediente_id : null,
                              ingredienteNombre: a.nombre,
                              compacto: true
                          })}
                        </div>
                      `;
                  }).join('')}
                </div>
              </div>
            `;
        }

        if (manuales.length > 0) {
            banners += `
              <div style="padding:8px 14px;border-radius:8px;border:1px solid rgba(245,158,11,0.45);background:rgba(245,158,11,0.09);color:#fde68a;font-size:0.79rem;margin-bottom:10px;">
                <strong>🔒 Precios Manuales Protegidos (${manuales.length}):</strong> No se modificarán automáticamente (visibles dentro de Secundario → 🔒 Precios Manuales).
              </div>
            `;
        }

        const primAlertasTotal = ganActivasCount + incActivasCount + alertasMoVis.length;
        const secAlertasTotal = ganApagadasCount + incApagadasCount;

        const tabs = [
            { id: 'listas_activas', label: `🟢 Listas Activas B2B (${gruposActivos.length} art. / ${filasActivasVis.length} precios)` },
            { id: 'ofertas_nodos', label: `🏘️ Ofertas Nodos (${ofertasNodosVis.length})` },
            { id: 'catalogo_nodos', label: `🏷️ Base LAMDA → Nodo (${catNodosVis.length})` },
            { id: 'rentabilidad_coherencia', label: `⚠️ Gan. Real < $${piso}, MO & Coherencia (${primAlertasTotal} prim. · ${secAlertasTotal} sec.)` },
            { id: 'en_suspenso', label: `🚫 En Suspenso (${alertasSusp.length})` },
            { id: 'secundario', label: `📁 Secundario · Listas Apagadas / Sin exposición (${skusSecundariosUnicos.size})` }
        ];

        const filasParaDropdown = STATE.tabActiva === 'secundario' ? filasApagadasVis : filasActivasVis;
        const listasConCambiosMap = new Map();
        for (const r of filasParaDropdown) {
            if (!listasConCambiosMap.has(Number(r.lista_id))) {
                listasConCambiosMap.set(Number(r.lista_id), r.lista_nombre || `Lista ${r.lista_id}`);
            }
        }
        const listasDropdown = Array.from(listasConCambiosMap.entries());
        const microOcultasActual = STATE.tabActiva === 'secundario' ? microApa : microAct;

        const mostrarToolbarLista = STATE.tabActiva === 'listas_activas'
            || (STATE.tabActiva === 'secundario' && STATE.subTabSecundaria === 'apagadas_b2b');

        let bannerFiltroExplicitoHtml = '';
        if (STATE.skusFiltroExplicito instanceof Set && STATE.skusFiltroExplicito.size > 0) {
            const skusFocoArr = Array.from(STATE.skusFiltroExplicito);
            const skuFoco = skusFocoArr.length === 1 ? skusFocoArr[0] : '';
            const ctxFoco = skuFoco ? obtenerContextoSkuFoco(skuFoco) : null;
            const hayImpactoVisibleFoco = (gruposActivos.length + catNodosVis.length + ofertasNodosVis.length) > 0;

            let notaFocoHtml = '';
            if (ctxFoco && !hayImpactoVisibleFoco) {
                if (ctxFoco.listasTotalesCount > 0 && ctxFoco.listasActivasCount === 0) {
                    notaFocoHtml = `<div style="font-size:0.75rem;color:#fde68a;background:rgba(245,158,11,0.12);border:1px solid rgba(245,158,11,0.35);border-radius:6px;padding:6px 10px;">ℹ️ Este artículo tiene sus <strong>${ctxFoco.listasTotalesCount} lista(s) B2B apagadas</strong> (<code>disponible = false</code> — no se activará ninguna automáticamente)${ctxFoco.loteDifiere ? ` y su último lote (${fmtMoney(ctxFoco.costoLoteKg)}/kg) aún requiere conciliarse primero en <strong>🤖 Conciliar IA (ver lote)</strong> o simularse con <strong>⚡ Simular Costo Puntual</strong>` : ''}.</div>`;
                } else if (ctxFoco.listasTotalesCount === 0) {
                    notaFocoHtml = `<div style="font-size:0.75rem;color:#fde68a;background:rgba(245,158,11,0.12);border:1px solid rgba(245,158,11,0.35);border-radius:6px;padding:6px 10px;">ℹ️ Este artículo aún no tiene listas comerciales asignadas${ctxFoco.loteDifiere ? `; podés conciliar primero el costo de su lote (${fmtMoney(ctxFoco.costoLoteKg)}/kg) en <strong>🤖 Conciliar IA</strong>` : ''}.</div>`;
                } else if (ctxFoco.loteDifiere) {
                    notaFocoHtml = `<div style="font-size:0.75rem;color:#bae6fd;background:rgba(2,132,199,0.12);border:1px solid rgba(56,189,248,0.35);border-radius:6px;padding:6px 10px;">ℹ️ Su costo base actual ya coincide con las listas, pero ingresó un lote a <strong>${fmtMoney(ctxFoco.costoLoteKg)}/kg</strong> (vs ${fmtMoney(ctxFoco.costoActualKg)}/kg). Conciliá primero el lote en <strong>🤖 Conciliar IA (ver lote)</strong> o simulalo con <strong>⚡ Simular Costo Puntual</strong>.</div>`;
                } else {
                    notaFocoHtml = `<div style="font-size:0.75rem;color:#cbd5e1;background:rgba(15,23,42,0.55);border:1px solid #334155;border-radius:6px;padding:6px 10px;">ℹ️ Sin desfases de precios activos en este momento. Usá los accesos directos para conciliar lotes o revisar en Pizarra.</div>`;
                }
            }

            const accionesFocoHtml = ctxFoco ? `
              <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;">
                <button type="button" onclick="window._consolaCascadaAbrirConciliacion('${esc(ctxFoco.sku)}')" style="padding:4px 10px;border-radius:6px;border:1px solid rgba(139,92,246,0.55);background:linear-gradient(135deg,#4f46e5,#7c3aed);color:#fff;font-size:0.74rem;font-weight:700;cursor:pointer;">🤖 Conciliar IA (ver lote)</button>
                <button type="button" onclick="window._consolaCascadaAbrirEnPizarra('${esc(ctxFoco.sku)}')" style="padding:4px 10px;border-radius:6px;border:1px solid rgba(56,189,248,0.45);background:rgba(56,189,248,0.16);color:#bae6fd;font-size:0.74rem;font-weight:700;cursor:pointer;">🔎 Ver en Pizarra (LDN ${ctxFoco.ldnNum})</button>
                <a href="${esc(buildUrlFinanzasBunker(ctxFoco.sku))}" target="_blank" rel="noopener" style="padding:4px 10px;border-radius:6px;border:1px solid rgba(16,185,129,0.45);background:rgba(16,185,129,0.16);color:#6ee7b7;font-size:0.74rem;font-weight:700;text-decoration:none;display:inline-flex;align-items:center;">💰 Finanzas Búnker</a>
                <button type="button" onclick="window._consolaCascadaSimularSkuFoco('${esc(ctxFoco.sku)}')" style="padding:4px 10px;border-radius:6px;border:1px solid rgba(245,158,11,0.5);background:rgba(245,158,11,0.18);color:#fde68a;font-size:0.74rem;font-weight:700;cursor:pointer;">⚡ Simular Costo Puntual</button>
                <button type="button" onclick="window._consolaCascadaLimpiarFiltroSkus()" style="padding:4px 10px;border-radius:6px;border:1px solid rgba(168,85,247,0.55);background:#1e1b4b;color:#e9d5ff;font-size:0.74rem;font-weight:700;cursor:pointer;">✕ Ver Radar Completo</button>
              </div>
            ` : `<button type="button" onclick="window._consolaCascadaLimpiarFiltroSkus()" style="padding:4px 10px;border-radius:6px;border:1px solid rgba(168,85,247,0.55);background:#1e1b4b;color:#e9d5ff;font-size:0.74rem;font-weight:700;cursor:pointer;">✕ Ver Radar Completo</button>`;

            bannerFiltroExplicitoHtml = `
              <div style="margin-bottom:8px;padding:9px 12px;background:rgba(147,51,234,0.16);border:1px solid rgba(168,85,247,0.5);border-radius:8px;display:flex;flex-direction:column;gap:8px;font-size:0.78rem;color:#f3e8ff;">
                <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;">
                  <span>🎯 <strong>Radar prefiltrado (${STATE.skusFiltroExplicito.size} SKU${STATE.skusFiltroExplicito.size === 1 ? '' : 's'}):</strong> ${ctxFoco ? `<strong>${esc(ctxFoco.nombre)}</strong> <span style="font-family:monospace;color:#e9d5ff;">[${esc(ctxFoco.sku)}]</span> · <span style="color:#bae6fd;font-weight:700;">LDN ${ctxFoco.ldnNum}</span>` : esc(STATE.etiquetaFiltroExplicito || 'Artículos afectados')}</span>
                  ${accionesFocoHtml}
                </div>
                ${notaFocoHtml}
              </div>
            `;
        }

        const toolbarBuscadorHtml = `
          ${bannerFiltroExplicitoHtml}
          <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-bottom:8px;padding:8px 10px;background:#1e293b;border-radius:9px;border:1px solid #334155;">
            ${mostrarToolbarLista ? `
              <select id="radar-b2b-lista-filter" onchange="window._consolaCascadaSetFiltroListaB2B(this.value)" style="background:#0f172a;color:#f8fafc;border:1px solid #475569;border-radius:7px;padding:6px 9px;font-size:0.78rem;">
                <option value="">Todas las listas (${listasDropdown.length})</option>
                ${listasDropdown.map(([lid, nom]) => `<option value="${lid}" ${String(STATE.filtroListaB2BId) === String(lid) ? 'selected' : ''}>${esc(nom)}</option>`).join('')}
              </select>
            ` : ''}
            <input id="radar-b2b-search-input" type="text" value="${esc(STATE.filtroBusquedaArticulo)}" oninput="window._consolaCascadaSetBusquedaArt(this.value)" placeholder="Buscar por nombre o código (palabras separadas)..." style="flex:1;min-width:210px;background:#0f172a;color:#f8fafc;border:1px solid #475569;border-radius:7px;padding:6px 10px;font-size:0.78rem;" />
            ${mostrarToolbarLista ? `
              <label style="display:inline-flex;align-items:center;gap:5px;cursor:pointer;font-size:0.76rem;color:#cbd5e1;">
                <input type="checkbox" ${STATE.mostrarMicroDiferencias ? 'checked' : ''} onchange="window._consolaCascadaToggleMicroDiff(this.checked)" />
                <span>Ver diferencias menores a $1</span>
                <span id="radar-b2b-micro-info" style="color:#94a3b8;font-size:0.72rem;">${microOcultasActual > 0 ? `(${microOcultasActual} ocultos)` : ''}</span>
              </label>
            ` : ''}
            <div style="display:flex;gap:4px;">
              <button type="button" onclick="window._consolaCascadaSelTodosSkus(true)" style="padding:4px 8px;border-radius:6px;border:1px solid #334155;background:#0f172a;color:#6ee7b7;font-size:0.72rem;cursor:pointer;font-weight:700;">✓ Todos</button>
              <button type="button" onclick="window._consolaCascadaSelTodosSkus(false)" style="padding:4px 8px;border-radius:6px;border:1px solid #334155;background:#0f172a;color:#fda4af;font-size:0.72rem;cursor:pointer;font-weight:700;">✕ Ninguno</button>
            </div>
          </div>
        `;

        const subTabsSecundariaHtml = STATE.tabActiva === 'secundario' ? `
          <div style="margin-bottom:8px;padding:9px 12px;background:#1e293b;border:1px solid #475569;border-radius:9px;">
            <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;margin-bottom:8px;">
              <span style="font-size:0.77rem;color:#cbd5e1;">
                📁 <strong>Secundario · Listas Apagadas / Sin exposición a venta:</strong> elementos ocultos en tiendas/listas (<code>disponible = false</code>) o internos sin impacto activo. No suman al badge principal del Radar.
              </span>
              <label style="display:inline-flex;align-items:center;gap:5px;font-size:0.75rem;color:${STATE.incluirApagadasAlAplicar ? '#fde68a' : '#94a3b8'};cursor:pointer;font-weight:700;">
                <input type="checkbox" ${STATE.incluirApagadasAlAplicar ? 'checked' : ''} onchange="window._consolaCascadaToggleIncluirApagadas(this.checked)" />
                <span>Incluir listas apagadas al impactar cambios</span>
              </label>
            </div>
            <div style="display:flex;gap:6px;flex-wrap:wrap;">
              <button type="button" onclick="window._consolaCascadaSetSubTabSec('apagadas_b2b')" style="padding:5px 10px;border-radius:7px;border:1px solid ${STATE.subTabSecundaria === 'apagadas_b2b' ? '#f59e0b' : '#334155'};background:${STATE.subTabSecundaria === 'apagadas_b2b' ? 'rgba(245,158,11,0.18)' : '#0f172a'};color:#f8fafc;cursor:pointer;font-size:0.74rem;font-weight:700;">Listas Apagadas (${gruposApagados.length} art. / ${filasApagadasVis.length} filas)</button>
              <button type="button" onclick="window._consolaCascadaSetSubTabSec('bunker_sin_exp')" style="padding:5px 10px;border-radius:7px;border:1px solid ${STATE.subTabSecundaria === 'bunker_sin_exp' ? '#f59e0b' : '#334155'};background:${STATE.subTabSecundaria === 'bunker_sin_exp' ? 'rgba(245,158,11,0.18)' : '#0f172a'};color:#f8fafc;cursor:pointer;font-size:0.74rem;font-weight:700;">Artículos Búnker sin exposición (${bunkerSinImpacto.length})</button>
              <button type="button" onclick="window._consolaCascadaSetSubTabSec('ingredientes')" style="padding:5px 10px;border-radius:7px;border:1px solid ${STATE.subTabSecundaria === 'ingredientes' ? '#f59e0b' : '#334155'};background:${STATE.subTabSecundaria === 'ingredientes' ? 'rgba(245,158,11,0.18)' : '#0f172a'};color:#f8fafc;cursor:pointer;font-size:0.74rem;font-weight:700;">Ingredientes / Puentes (${ingsVis.length})</button>
              <button type="button" onclick="window._consolaCascadaSetSubTabSec('manuales')" style="padding:5px 10px;border-radius:7px;border:1px solid ${STATE.subTabSecundaria === 'manuales' ? '#f59e0b' : '#334155'};background:${STATE.subTabSecundaria === 'manuales' ? 'rgba(245,158,11,0.18)' : '#0f172a'};color:#f8fafc;cursor:pointer;font-size:0.74rem;font-weight:700;">🔒 Precios Manuales (${manuales.length})</button>
            </div>
          </div>
        ` : '';

        return `
          ${banners}
          <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:10px;font-size:0.77rem;">
            <span style="padding:4px 10px;background:rgba(16,185,129,0.15);border:1px solid rgba(16,185,129,0.35);color:#a7f3d0;border-radius:999px;">🟢 Activos B2B (&gt; $1): <strong>${gruposActivos.length} art. (${filasActivasVis.length} filas)</strong></span>
            <span style="padding:4px 10px;background:#1e293b;border-radius:999px;">Canal Nodos: <strong>${catNodosVis.length} Base / ${ofertasNodosVis.length} Ofertas</strong></span>
            <span style="padding:4px 10px;background:${ganActivasCount > 0 ? 'rgba(239,68,68,0.18)' : '#1e293b'};border-radius:999px;">Gan. Real &lt; ${fmtMoney(piso)}: <strong>${ganActivasCount} act. / ${ganApagadasCount} sec.</strong></span>
            <span style="padding:4px 10px;background:${alertasMoVis.length > 0 ? 'rgba(251,191,36,0.18)' : '#1e293b'};border:1px solid ${alertasMoVis.length > 0 ? 'rgba(251,191,36,0.4)' : 'transparent'};color:${alertasMoVis.length > 0 ? '#fde68a' : '#cbd5e1'};border-radius:999px;">⏱️ MO a revisar: <strong>${alertasMoVis.length}</strong></span>
            <span style="padding:4px 10px;background:#1e293b;border-radius:999px;">Incoherencias: <strong>${incons.length}</strong></span>
            <span style="padding:4px 10px;background:#1e293b;color:#94a3b8;border-radius:999px;">📁 Secundario apagado: <strong>${skusSecundariosUnicos.size} art. (${filasApagadasVis.length} filas)</strong></span>
          </div>
          <div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:10px;">
            ${tabs.map(t => `
              <button type="button" onclick="window._consolaCascadaSetTab('${t.id}')" style="padding:6px 11px;border-radius:8px;border:1px solid ${STATE.tabActiva === t.id ? '#38bdf8' : '#334155'};background:${STATE.tabActiva === t.id ? 'rgba(56,189,248,0.18)' : '#1e293b'};color:#f8fafc;cursor:pointer;font-size:0.77rem;font-weight:600;">${esc(t.label)}</button>
            `).join('')}
          </div>
          ${subTabsSecundariaHtml}
          ${toolbarBuscadorHtml}
          <div id="consola-cascada-tabla-scroll" style="max-height:370px;overflow:auto;border:1px solid #334155;border-radius:10px;background:#0b1120;"></div>
        `;
    }

    function renderizarModal() {
        const body = document.getElementById('consola-cascada-body');
        if (!body) return;
        const listasMayoristas = obtenerListasMayoristas();
        const searchTerm = document.getElementById('cascada-search-input')?.value || '';
        const newCostVal = document.getElementById('cascada-nuevo-costo-input')?.value || '';
        const candidatos = filtrarItemsBusqueda(searchTerm);

        const enFoco = esModoFoco();
        const selectorB2bNodosHtml = `
            <div style="padding:10px 12px;background:#1e293b;border-radius:10px;border:1px solid #334155;">
              <div style="font-size:0.78rem;font-weight:700;color:#cbd5e1;margin-bottom:6px;">Listas Mayoristas B2B y Canal Nodos a actualizar:</div>
              <div style="display:flex;flex-wrap:wrap;gap:8px;font-size:0.76rem;align-items:center;">
                ${listasMayoristas.map(lp => `
                  <label style="display:inline-flex;align-items:center;gap:4px;cursor:pointer;">
                    <input type="checkbox" ${STATE.listasSeleccionadas.has(Number(lp.id)) ? 'checked' : ''} onchange="window._consolaCascadaToggleLista(${lp.id}, this.checked)" />
                    <span>${esc(lp.nombre)}</span>
                  </label>
                `).join('')}
              </div>
              <div style="margin-top:8px;padding-top:7px;border-top:1px dashed #334155;">
                <label style="display:inline-flex;align-items:center;gap:6px;cursor:pointer;color:#6ee7b7;font-weight:800;font-size:0.78rem;">
                  <input type="checkbox" ${STATE.incluirCanalNodos ? 'checked' : ''} onchange="window._consolaCascadaToggleCanalNodos(this.checked)" />
                  <span>🏘️ Canal Nodos (Precio Base Lista Nodos + Tiendas)</span>
                </label>
              </div>
            </div>
        `;
        const selectorLdnChecksHtml = `
              <div style="display:flex;flex-wrap:wrap;gap:8px;font-size:0.76rem;">
                ${LDN_LABELS.map(l => `
                  <label style="display:inline-flex;align-items:center;gap:4px;cursor:pointer;">
                    <input type="checkbox" ${STATE.ldnsSeleccionadas.has(l.key) ? 'checked' : ''} onchange="window._consolaCascadaToggleLdn('${l.key}', this.checked)" />
                    <span>${esc(l.label)}</span>
                  </label>
                `).join('')}
              </div>
        `;

        body.innerHTML = `
          <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:14px;">
            <div style="display:flex;gap:10px;flex-wrap:wrap;align-items:center;">
              <button type="button" onclick="window._consolaCascadaSetModo('RADAR')" style="padding:8px 14px;border-radius:8px;border:1px solid ${STATE.modo === 'RADAR' ? '#f59e0b' : '#334155'};background:${STATE.modo === 'RADAR' ? 'rgba(245,158,11,0.18)' : '#1e293b'};color:#f8fafc;font-weight:700;cursor:pointer;">${enFoco ? `🎯 Radar Enfocado (${STATE.skusFiltroExplicito.size} SKU${STATE.skusFiltroExplicito.size === 1 ? '' : 's'})` : '📡 Radar Global (Desfases Pendientes)'}</button>
              ${(!enFoco || STATE.skusFiltroExplicito.size === 1) ? `<button type="button" onclick="window._consolaCascadaSetModo('DISPARADOR')" style="padding:8px 14px;border-radius:8px;border:1px solid ${STATE.modo === 'DISPARADOR' ? '#10b981' : '#334155'};background:${STATE.modo === 'DISPARADOR' ? 'rgba(16,185,129,0.18)' : '#1e293b'};color:#f8fafc;font-weight:700;cursor:pointer;">⚡ Simular Cambio de Costo Puntual</button>` : ''}
              ${enFoco ? `<button type="button" onclick="window._consolaCascadaLimpiarFiltroSkus()" style="padding:7px 12px;border-radius:8px;border:1px solid #475569;background:#1e293b;color:#e2e8f0;font-weight:700;font-size:0.78rem;cursor:pointer;">✕ Ver Radar Completo</button>` : ''}
            </div>
            <div style="display:flex;align-items:center;gap:8px;padding:6px 10px;background:#1e293b;border:1px solid #334155;border-radius:8px;font-size:0.78rem;">
              <label for="cascada-piso-ganancia-input" style="color:#cbd5e1;font-weight:700;">Piso Ganancia Real ($):</label>
              <input id="cascada-piso-ganancia-input" type="number" min="0" step="50" value="${esc(STATE.pisoGananciaReal)}" onchange="window._consolaCascadaSetPisoGanancia(this.value)" style="width:82px;background:#0f172a;color:#6ee7b7;border:1px solid #475569;border-radius:6px;padding:4px 8px;text-align:right;font-weight:800;font-family:monospace;" />
            </div>
          </div>

          ${STATE.modo === 'DISPARADOR' ? `
            <div style="padding:14px;background:#1e293b;border:1px solid #334155;border-radius:10px;margin-bottom:14px;">
              <div style="display:flex;gap:10px;flex-wrap:wrap;align-items:center;margin-bottom:10px;">
                <select id="cascada-tipo-disparador" onchange="window._consolaCascadaSetTipo(this.value)" style="background:#0f172a;color:#f8fafc;border:1px solid #475569;border-radius:8px;padding:7px 10px;">
                  <option value="INGREDIENTE" ${STATE.tipoDisparador === 'INGREDIENTE' ? 'selected' : ''}>Ingrediente / Puente (por kg)</option>
                  <option value="ARTICULO_BUNKER" ${STATE.tipoDisparador === 'ARTICULO_BUNKER' ? 'selected' : ''}>Bulto / Artículo Búnker (LDN 1)</option>
                </select>
                <input id="cascada-search-input" type="text" value="${esc(searchTerm)}" oninput="window._consolaCascadaRefrescarLista()" placeholder="Buscar por nombre o código (palabras separadas)..." style="flex:1;min-width:220px;background:#0f172a;color:#f8fafc;border:1px solid #475569;border-radius:8px;padding:7px 10px;" />
                <input id="cascada-nuevo-costo-input" type="number" step="0.01" min="0" value="${esc(newCostVal)}" placeholder="Nuevo costo ($)" style="width:160px;background:#0f172a;color:#f8fafc;border:1px solid #475569;border-radius:8px;padding:7px 10px;" />
              </div>
              <div id="cascada-search-results" style="max-height:145px;overflow-y:auto;border:1px solid #334155;border-radius:8px;background:#0f172a;">
                ${candidatos.map(it => {
                    const idKey = STATE.tipoDisparador === 'INGREDIENTE' ? String(it.id) : String(it.articulo_id);
                    const sel = STATE.itemSeleccionado && String(STATE.itemSeleccionado.key) === idKey;
                    const label = STATE.tipoDisparador === 'INGREDIENTE'
                        ? `<strong>${esc(it.nombre)}</strong> <span style="color:#94a3b8;">[#${it.id} · ${esc(it.rol_ingrediente)}]</span> · ${fmtMoney(it.costo_patron)}`
                        : `<strong>${esc(it.nombre)}</strong> <span style="color:#94a3b8;">[${esc(it.articulo_id)}]</span> · Base ${fmtMoney(it.costo_base)}`;
                    return `<div onclick="window._consolaCascadaElegir('${esc(idKey)}', ${Number(it.costo_patron ?? it.costo_base ?? 0)})" style="padding:6px 10px;cursor:pointer;font-size:0.80rem;border-bottom:1px solid #1e293b;background:${sel ? 'rgba(16,185,129,0.22)' : 'transparent'};">${label}</div>`;
                }).join('')}
              </div>
            </div>
          ` : ''}

          ${enFoco ? `
            <div style="display:flex;flex-direction:column;gap:10px;margin-bottom:14px;">
              ${selectorB2bNodosHtml}
              <details id="radar-foco-ldn-details" style="padding:8px 12px;background:#1e293b;border-radius:10px;border:1px solid #334155;">
                <summary style="cursor:pointer;font-size:0.78rem;font-weight:700;color:#cbd5e1;">Filtros avanzados por LDN (${STATE.ldnsSeleccionadas.size}/${LDN_LABELS.length} incluidas en foco)</summary>
                <div style="margin-top:8px;">${selectorLdnChecksHtml}</div>
              </details>
            </div>
          ` : `
            <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-bottom:14px;">
              <div style="padding:10px 12px;background:#1e293b;border-radius:10px;border:1px solid #334155;">
                <div style="font-size:0.78rem;font-weight:700;color:#cbd5e1;margin-bottom:6px;">Líneas de Negocio (LDN) a incluir:</div>
                ${selectorLdnChecksHtml}
              </div>
              ${selectorB2bNodosHtml}
            </div>
          `}

          <div id="consola-cascada-preview">${renderizarTablaSimulacion()}</div>

          <div style="display:flex;justify-content:space-between;align-items:center;margin-top:14px;gap:10px;flex-wrap:wrap;">
            <div id="consola-cascada-status" style="font-size:0.82rem;color:#94a3b8;">${STATE.cargando ? '⏳ Calculando impacto de costos...' : 'Modo seguro: al impactar solo se actualizan listas ACTIVAS (disponible = true), salvo opt-in explícito en Secundario.'}</div>
            <div style="display:flex;gap:10px;flex-wrap:wrap;">
              <button type="button" onclick="window._consolaCascadaSimular()" ${STATE.cargando ? 'disabled' : ''} style="padding:9px 16px;border-radius:8px;border:1px solid #38bdf8;background:#0284c7;color:#fff;font-weight:700;cursor:pointer;">🔍 Previsualizar Impacto (Sin Guardar)</button>
              <button type="button" onclick="window._consolaCascadaAplicar()" ${STATE.cargando ? 'disabled' : ''} style="padding:9px 16px;border-radius:8px;border:none;background:#10b981;color:#062e22;font-weight:800;cursor:pointer;">✅ Impactar Precios Seleccionados</button>
            </div>
          </div>
        `;
        renderizarSoloTablaActiva();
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
                    ingrediente_calidad_id: STATE.calidadSeleccionadaId ? Number(STATE.calidadSeleccionadaId) : undefined
                };
            }
        }
        const listasIds = Array.from(STATE.listasSeleccionadas);
        return {
            disparador,
            filtros: {
                ldns_seleccionadas: Array.from(STATE.ldnsSeleccionadas),
                listas_seleccionadas: listasIds,
                ninguna_lista_b2b: listasIds.length === 0,
                incluir_canal_nodos: STATE.incluirCanalNodos,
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
        let filasGanBajaActivas = 0;

        for (const r of (c.listas_b2b || [])) {
            const skuKey = normSkuJs(r.articulo_numero);
            if (STATE.skusExcluidos.has(skuKey)) continue;
            if (!artMap.has(skuKey)) artMap.set(skuKey, r.descripcion_generada || r.articulo_numero);
            if (String(r.canal_comercial || 'MAYORISTA').toUpperCase() !== 'NODOS') {
                filasMayoristas += 1;
                if (r.lista_nombre) listasNombres.add(r.lista_nombre);
                if (r.disponible && r.alerta_ganancia_baja) filasGanBajaActivas += 1;
            }
        }
        const catNodos = (c.catalogo_nodos || []).filter(r => !STATE.skusExcluidos.has(normSkuJs(r.sku_nodo)));
        catNodos.forEach(r => {
            const k = normSkuJs(r.sku_nodo);
            if (!artMap.has(k)) artMap.set(k, r.descripcion_generada || r.sku_nodo);
        });
        const ofeNodos = (c.ofertas_nodos || []).filter(r => !STATE.skusExcluidos.has(normSkuJs(r.sku_nodo)));
        const nodosAfectados = new Set(ofeNodos.map(o => Number(o.nodo_id)));
        const artsBunker = (c.articulos || []).filter(r => !STATE.skusExcluidos.has(normSkuJs(r.articulo_id)));
        artsBunker.forEach(r => {
            const k = normSkuJs(r.articulo_id);
            if (!artMap.has(k)) artMap.set(k, r.descripcion_generada || r.articulo_id);
        });
        const ings = c.ingredientes || [];
        const manualesProt = c.listas_manuales_omitidas || [];

        const totalImpactos = filasMayoristas + catNodos.length + ofeNodos.length + artsBunker.length + ings.length + STATE.incluirManualesIds.size;
        return {
            totalImpactos,
            articulosCount: artMap.size,
            muestraNombres: Array.from(artMap.values()).slice(0, 5),
            filasMayoristas,
            filasGanBajaActivas,
            listasNombres: Array.from(listasNombres),
            catNodosCount: catNodos.length,
            ofeNodosCount: ofeNodos.length,
            nodosCount: nodosAfectados.size,
            artsBunkerCount: artsBunker.length,
            ingsCount: ings.length,
            manualesProtegidasCount: manualesProt.length,
            manualesOptInCount: STATE.incluirManualesIds.size
        };
    }

    async function confirmarImpactoUsuario(resumen) {
        if (window.Swal && typeof window.Swal.fire === 'function') {
            const listaEjemplos = resumen.muestraNombres.length > 0
                ? `<div style="margin-top:8px;font-size:0.79rem;color:#94a3b8;">Incluye: ${resumen.muestraNombres.map(n => `<strong style="color:#e2e8f0;">${esc(n)}</strong>`).join(', ')}${resumen.articulosCount > 5 ? ` y ${resumen.articulosCount - 5} más` : ''}</div>`
                : '';
            const resSwal = await window.Swal.fire({
                icon: resumen.filasGanBajaActivas > 0 ? 'warning' : 'question',
                title: '¿Confirmás impactar estos precios?',
                html: `
                  <div style="text-align:left;font-size:0.86rem;line-height:1.5;color:#e2e8f0;">
                    <div>• <strong>${resumen.articulosCount}</strong> artículo(s) distinto(s) seleccionado(s).</div>
                    <div>• <strong>${resumen.filasMayoristas}</strong> precio(s) en Listas Mayoristas B2B${resumen.listasNombres.length > 0 ? ` (${esc(resumen.listasNombres.join(', '))})` : ''}.</div>
                    <div>• Alcance de listas: <strong>${STATE.incluirApagadasAlAplicar ? 'Activas + Apagadas (opt-in explícito)' : 'Solo Listas ACTIVAS (apagadas intactas)'}</strong>.</div>
                    ${STATE.incluirCanalNodos
                        ? `<div>• <strong>Canal Nodos:</strong> <strong>${resumen.catNodosCount}</strong> Precio(s) Base LAMDA → Nodo y <strong>${resumen.ofeNodosCount}</strong> oferta(s) en <strong>${resumen.nodosCount}</strong> tienda(s).</div>`
                        : `<div style="color:#94a3b8;">• Canal Nodos desmarcado (no se modificará Lista Base Nodos ni tiendas).</div>`}
                    ${resumen.artsBunkerCount > 0 ? `<div>• <strong>${resumen.artsBunkerCount}</strong> costo(s) base en Artículos Búnker${resumen.ingsCount > 0 ? ` y <strong>${resumen.ingsCount}</strong> ingrediente(s)` : ''}.</div>` : ''}
                    ${resumen.filasGanBajaActivas > 0 ? `<div style="color:#fca5a5;margin-top:4px;">• ⚠️ <strong>${resumen.filasGanBajaActivas}</strong> fila(s) activa(s) quedarían con Ganancia Real &lt; ${fmtMoney(STATE.pisoGananciaReal)}.</div>` : ''}
                    ${resumen.manualesProtegidasCount > 0 ? `<div style="color:#fde68a;">• 🔒 <strong>${resumen.manualesProtegidasCount}</strong> precio(s) manual(es) permanecerán intactos.</div>` : ''}
                    ${resumen.manualesOptInCount > 0 ? `<div style="color:#93c5fd;">• ✏️ <strong>${resumen.manualesOptInCount}</strong> precio(s) manual(es) marcado(s) manualmente serán actualizados.</div>` : ''}
                    ${listaEjemplos}
                  </div>
                `,
                background: '#0f172a',
                color: '#f8fafc',
                showCancelButton: true,
                confirmButtonColor: '#10b981',
                cancelButtonColor: '#475569',
                confirmButtonText: 'Sí, impactar precios',
                cancelButtonText: 'Cancelar'
            });
            return Boolean(resSwal && resSwal.isConfirmed);
        }
        return window.confirm(
            `Se actualizarán ${resumen.articulosCount} artículo(s): ${resumen.filasMayoristas} precios en Listas Mayoristas. ¿Confirmás continuar?`
        );
    }

    async function aplicarActual() {
        try {
            const payload = construirPayload(true);
            const simResp = await fetch('/api/produccion/costos-grafo/simular', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload)
            });
            const simPrev = await simResp.json();
            if (!simResp.ok && !simPrev.requiere_seleccion_calidad) {
                throw new Error(simPrev.error || 'No se pudo previsualizar la selección actual.');
            }
            if (simPrev.requiere_seleccion_calidad) {
                STATE.simulacionActual = simPrev;
                renderizarModal();
                return;
            }

            const resumenHum = construirResumenConfirmacionHumana(simPrev);
            if (resumenHum.totalImpactos === 0) {
                if (window.Swal) {
                    await window.Swal.fire({ icon: 'info', title: 'Sin cambios para impactar', text: 'No hay artículos ni listas seleccionadas con diferencias pendientes.', background: '#0f172a', color: '#f8fafc' });
                } else {
                    alert('No hay precios seleccionados con diferencias para impactar.');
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
            await cargarRadarEnSegundoPlano();
            if (typeof window.recargarModuloNodosBarriales === 'function') {
                window.recargarModuloNodosBarriales().catch(() => {});
            }
            STATE.simulacionActual = sincronizarSimulacionDesdeRadar(STATE.radarData);
            renderizarModal();
            const st = document.getElementById('consola-cascada-status');
            if (st) {
                const r = data.resumen || {};
                st.innerHTML = `<span style="color:#6ee7b7;font-weight:700;">✅ Precios actualizados: ${r.listas_modificadas || 0} precios B2B (${r.cambios_mayoristas_historial || 0} historial / ${r.notificaciones_clientes_pendientes || 0} avisos a clientes) · ${r.catalogo_nodos_modificados || 0} Base Nodos · ${r.ofertas_nodos_modificadas || 0} ofertas en tiendas.</span>`;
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

        const c = sim.cambios || {};
        const ofeVis = (c.ofertas_nodos || []).filter(r => pasaFiltroFocoSku(r.sku_nodo));
        if (ofeVis.length > 0) return 'ofertas_nodos';

        const catVis = (c.catalogo_nodos || []).filter(r => pasaFiltroFocoSku(r.sku_nodo));
        if (catVis.length > 0) return 'catalogo_nodos';

        const suspVis = (sim.alertas_en_suspenso || []).filter(a => pasaFiltroFocoSku(a.articulo_numero || a.sku));
        if (suspVis.length > 0) return 'en_suspenso';

        const ganVis = (sim.alertas_ganancia_baja || []).filter(a => pasaFiltroFocoSku(a.articulo_numero));
        const moVis = (sim.alertas_mano_obra || []).filter(a => pasaFiltroFocoSku(a.articulo_numero));
        const incVis = (sim.inconsistencias_estructurales || []).filter(i => pasaFiltroFocoSku(i.articulo_numero));
        if ((ganVis.length + moVis.length + incVis.length) > 0) return 'rentabilidad_coherencia';

        if (esModoFoco()) {
            const { visibles: apaVis } = calcularResumenMayorista(sim, false);
            const bunkerSec = (c.articulos || []).filter(a => !a.impacta_lista_activa && pasaFiltroFocoSku(a.articulo_id));
            if (apaVis.length > 0 || bunkerSec.length > 0) return 'secundario';
        }
        return 'listas_activas';
    }

    window.refrescarRadarCostos = cargarRadarEnSegundoPlano;
    window._consolaCascadaGetTabActiva = () => STATE.tabActiva;

    window.abrirConsolaImpactoCascada = async function (opts = {}) {
        const modal = asegurarModalDom();
        modal.style.display = 'block';
        STATE.skusExcluidos.clear();
        if (opts && Array.isArray(opts.skusEnfocados) && opts.skusEnfocados.length > 0) {
            STATE.skusFiltroExplicito = new Set(opts.skusEnfocados.map(normSkuJs).filter(Boolean));
            STATE.etiquetaFiltroExplicito = String(opts.etiquetaFiltro || '');
            STATE.modo = 'RADAR';
            STATE.tabActiva = opts.tabInicial || 'listas_activas';
        } else {
            STATE.skusFiltroExplicito = null;
            STATE.etiquetaFiltroExplicito = '';
            STATE.modo = 'RADAR';
            STATE.tabActiva = (opts && opts.tabInicial) ? opts.tabInicial : 'listas_activas';
        }
        STATE.cargando = true;
        renderizarModal();
        const radar = await cargarRadarEnSegundoPlano();
        STATE.cargando = false;
        if (radar && STATE.modo === 'RADAR') {
            STATE.simulacionActual = sincronizarSimulacionDesdeRadar(radar);
            if (!opts?.tabInicial) {
                STATE.tabActiva = seleccionarTabInicialInteligente(STATE.simulacionActual);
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
        STATE.simulacionActual = (m === 'RADAR' && STATE.radarData)
            ? sincronizarSimulacionDesdeRadar(STATE.radarData)
            : null;
        renderizarModal();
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
        renderizarModal();
    };
    window._consolaCascadaRefrescarLista = function () {
        const container = document.getElementById('cascada-search-results');
        if (!container) return;
        const term = document.getElementById('cascada-search-input')?.value || '';
        const candidatos = filtrarItemsBusqueda(term);
        container.innerHTML = candidatos.map(it => {
            const idKey = STATE.tipoDisparador === 'INGREDIENTE' ? String(it.id) : String(it.articulo_id);
            const sel = STATE.itemSeleccionado && String(STATE.itemSeleccionado.key) === idKey;
            const label = STATE.tipoDisparador === 'INGREDIENTE'
                ? `<strong>${esc(it.nombre)}</strong> <span style="color:#94a3b8;">[#${it.id} · ${esc(it.rol_ingrediente)}]</span> · ${fmtMoney(it.costo_patron)}`
                : `<strong>${esc(it.nombre)}</strong> <span style="color:#94a3b8;">[${esc(it.articulo_id)}]</span> · Base ${fmtMoney(it.costo_base)}`;
            return `<div onclick="window._consolaCascadaElegir('${esc(idKey)}', ${Number(it.costo_patron ?? it.costo_base ?? 0)})" style="padding:6px 10px;cursor:pointer;font-size:0.80rem;border-bottom:1px solid #1e293b;background:${sel ? 'rgba(16,185,129,0.22)' : 'transparent'};">${label}</div>`;
        }).join('');
    };
    window._consolaCascadaElegir = function (key, costoActual) {
        STATE.itemSeleccionado = { key };
        STATE.calidadSeleccionadaId = null;
        renderizarModal();
        const inp = document.getElementById('cascada-nuevo-costo-input');
        if (inp) inp.value = String(costoActual || 0);
    };
    window._consolaCascadaSetCalidad = function (ingId) {
        STATE.calidadSeleccionadaId = Number(ingId);
        simularActual();
    };
    window._consolaCascadaSetTab = function (tabId) {
        STATE.tabActiva = tabId;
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
    };
    window._consolaCascadaToggleCanalNodos = function (checked) {
        STATE.incluirCanalNodos = Boolean(checked);
    };
    window._consolaCascadaToggleManual = function (id, checked) {
        if (checked) STATE.incluirManualesIds.add(Number(id));
        else STATE.incluirManualesIds.delete(Number(id));
    };
    window._consolaCascadaSetFiltroListaB2B = function (val) {
        STATE.filtroListaB2BId = val || '';
        renderizarSoloTablaActiva();
    };
    window._consolaCascadaSetBusquedaArt = function (val) {
        STATE.filtroBusquedaArticulo = val || '';
        renderizarSoloTablaActiva();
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
        if (seleccionar) {
            visibles.forEach(k => STATE.skusExcluidos.delete(k));
        } else {
            visibles.forEach(k => STATE.skusExcluidos.add(k));
        }
        renderizarSoloTablaActiva();
    };
    window._consolaCascadaSimular = simularActual;
    window._consolaCascadaAplicar = aplicarActual;
    window._consolaCascadaEximirSuspenso = async function (listaId, sku, nombre, activar = true) {
        try {
            let motivo = 'Exención consciente autorizada desde Radar/Consola';
            if (activar && window.Swal && typeof window.Swal.fire === 'function') {
                const { value, isConfirmed } = await window.Swal.fire({
                    icon: 'question',
                    title: 'Eximir margen (Exención Consciente)',
                    html: `<div style="font-size:0.84rem;color:#cbd5e1;text-align:left;margin-bottom:8px;">
                        Vas a levantar temporalmente el estado <strong>En Suspenso</strong> de <strong>${esc(nombre || sku)}</strong> en esta lista.<br>
                        La exención caducará automáticamente si el costo vivo supera <strong>+2%</strong> del costo actual de referencia.
                    </div>`,
                    input: 'text',
                    inputLabel: 'Motivo operativo / comercial',
                    inputValue: 'Precio estratégico aprobado',
                    inputPlaceholder: 'Ej: Liquidación / acuerdo comercial',
                    showCancelButton: true,
                    confirmButtonText: '🛡️ Aprobar Exención',
                    cancelButtonText: 'Cancelar',
                    confirmButtonColor: '#0284c7',
                    background: '#0f172a',
                    color: '#f8fafc',
                    inputValidator: (v) => (!v || !String(v).trim()) ? 'Ingresá un motivo breve.' : null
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
            if (!resp.ok || data.error) {
                throw new Error(data.error || `HTTP ${resp.status}`);
            }
            if (window.Swal && typeof window.Swal.fire === 'function') {
                window.Swal.fire({
                    toast: true,
                    position: 'top-end',
                    icon: 'success',
                    title: activar ? 'Exención aprobada (+2% tolerancia)' : 'Exención quitada',
                    showConfirmButton: false,
                    timer: 2400,
                    background: '#0f172a',
                    color: '#f8fafc'
                });
            }
            const radarAct = await cargarRadarEnSegundoPlano();
            const modoRadar = STATE.modo === 'radar' || STATE.simulacionActual?.modo === 'RADAR';
            if (modoRadar && radarAct) {
                sincronizarSimulacionDesdeRadar(radarAct);
                renderizarModal();
            } else if (STATE.simulacionActual) {
                await simularActual();
            }
            if (typeof window.inicializarPizarra === 'function') {
                window.inicializarPizarra(true).catch(() => {});
            }
        } catch (err) {
            if (window.Swal && typeof window.Swal.fire === 'function') {
                window.Swal.fire({
                    icon: 'error',
                    title: 'No se pudo actualizar la exención',
                    text: err.message,
                    background: '#0f172a',
                    color: '#f8fafc'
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
        const artMaster = (master.articulosBunker || []).find(
            a => normSkuJs(a.articulo_id) === skuUpper
        );
        const artSelector = (STATE.radarData?.selectores?.articulos_bunker || []).find(
            a => normSkuJs(a.articulo_id) === skuUpper
        );
        const art = artMaster || artSelector || null;
        let ldnNum = Number(artMaster?.ldn_canonica?.ldn || 0);
        if (!ldnNum && (artSelector?.ldn_codigo || artSelector?.ldn)) {
            const mLdn = String(artSelector.ldn_codigo || artSelector.ldn).match(/(\d+)/);
            if (mLdn) ldnNum = Number(mLdn[1]);
        }
        if (!ldnNum) ldnNum = artMaster?.tiene_receta ? 2 : 1;

        const kilosUnidad = Math.max(0.001, Number(art?.kilos_unidad || 1));
        const costoBase = Number(art?.costo_base || 0);
        const costoActualKg = costoBase > 0 ? (costoBase / kilosUnidad) : 0;

        const listasArt = (master.articulosListas || []).filter(
            la => normSkuJs(la.articulo_numero) === skuUpper
        );
        const listasActivasCount = listasArt.length > 0
            ? listasArt.filter(la => la.disponible === true).length
            : Number(artSelector?.listas_activas_count || 0);
        const listasTotalesCount = listasArt.length > 0
            ? listasArt.length
            : Number(artSelector?.listas_totales_count || 0);

        const loteReciente = (master.lotes || []).find(
            l => normSkuJs(l.destino_id) === skuUpper
        ) || null;
        const costoLoteKg = loteReciente
            ? Number(loteReciente.costo_kilo_al_momento || 0)
            : Number(artSelector?.costo_ultimo_lote_kg || 0);
        const loteDifiere = costoLoteKg > 0 && Math.abs(costoLoteKg - costoActualKg) >= 0.5;

        return {
            sku: art?.articulo_id || cleanSku,
            nombre: art?.descripcion_generada || art?.descripcion || art?.nombre || cleanSku,
            ldnNum,
            kilosUnidad,
            costoBase,
            costoActualKg,
            listasActivasCount,
            listasTotalesCount,
            loteReciente,
            costoLoteKg,
            loteDifiere,
            artMaster: artMaster || null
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
        renderizarModal();
        const searchInp = document.getElementById('cascada-search-input');
        if (searchInp) {
            searchInp.value = ctx.sku;
            window._consolaCascadaRefrescarLista();
        }
        const costoInp = document.getElementById('cascada-nuevo-costo-input');
        if (costoInp) {
            const sugeridoBulto = ctx.costoLoteKg > 0
                ? Number((ctx.costoLoteKg * ctx.kilosUnidad).toFixed(2))
                : ctx.costoBase;
            costoInp.value = String(sugeridoBulto || 0);
        }
    };

    window._consolaCascadaAbrirEnPizarra = function (sku) {
        const cleanSku = String(sku || '').trim();
        if (!cleanSku) return;
        if (typeof window._consolaCascadaCerrar === 'function') window._consolaCascadaCerrar();
        else {
            const modal = document.getElementById('modal-consola-cascada');
            if (modal) modal.style.display = 'none';
        }
        const ctx = obtenerContextoSkuFoco(cleanSku);
        const art = ctx.artMaster;
        const ldnArt = ctx.ldnNum;
        if (ldnArt >= 1 && ldnArt <= 8 && typeof window.cambiarContextoLDN === 'function') {
            window.cambiarContextoLDN(ldnArt);
        } else if (typeof window.cambiarContextoLDN === 'function') {
            window.cambiarContextoLDN(2);
        }

        const searchEl = document.getElementById('search-articulos');
        if (searchEl) {
            searchEl.value = ctx.sku;
        }

        if (ldnArt === 1) {
            const accSin = document.getElementById('accordion-sin-receta');
            if (accSin && !accSin.classList.contains('open') && typeof window.toggleAccordion === 'function') {
                window.toggleAccordion('accordion-sin-receta');
            }
            if (art) {
                const famName = String(art.familia_nombre || art.familia || art.rubro || 'Sin Familia').trim();
                const famIdKey = art.familia_id ? String(art.familia_id) : famName.toLowerCase().replace(/\s+/g, '_');
                const subfamName = String(art.propiedades_dinamicas?.articulo_principal || art.descripcion || 'Sin Atributo Principal').trim();
                const subfamKey = `${famIdKey}___${subfamName.toLowerCase()}`;
                if (window.pizarraFamiliasDesplegadas instanceof Set) window.pizarraFamiliasDesplegadas.add(famIdKey);
                if (window.pizarraSubfamiliasDesplegadas instanceof Set) window.pizarraSubfamiliasDesplegadas.add(subfamKey);
            }
        } else if (ldnArt === 2) {
            const accCon = document.getElementById('accordion-con-receta');
            if (accCon && !accCon.classList.contains('open') && typeof window.toggleAccordion === 'function') {
                window.toggleAccordion('accordion-con-receta');
            }
        }

        if (typeof window.filtrarArticulos === 'function') {
            window.filtrarArticulos(true);
        } else if (typeof window.renderizarArticulosBunkerLDN1 === 'function') {
            window.renderizarArticulosBunkerLDN1();
        }

        const sec = document.getElementById('contrast-section');
        if (sec && !sec.classList.contains('open') && typeof window.toggleAccordion === 'function') {
            window.toggleAccordion('contrast-section');
        }
        if (typeof window.seleccionarArticulo === 'function') {
            window.seleccionarArticulo(ctx.sku);
        }
        setTimeout(() => {
            const targetEl = (ldnArt === 1 ? document.getElementById('accordion-sin-receta') : document.getElementById('accordion-con-receta'))
                || document.getElementById('panel-mo-directa-pizarra')
                || document.getElementById('contrast-art-header');
            if (targetEl && typeof targetEl.scrollIntoView === 'function') {
                targetEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
            }
        }, 120);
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
