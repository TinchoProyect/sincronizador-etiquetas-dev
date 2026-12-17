(function (root) {
    'use strict';

    /**
     * Editor Visual Compartido de Zona de Cobertura Barrial (`CoberturaBarrial v2`).
     * Reutilizado de forma idéntica en `/gestor` (móvil/desktop) y `/centro-nodos` (desktop).
     * Incluye física vectorial 1:1 (60 fps sin rebote), encuadre automático de zoom,
     * traslación completa del polígono (cuerpo + handle central `✥`), midpoints adaptativos
     * y pestaña de Rutas de paso / Corredores (`corredores_ruta`).
     */

    const STYLE_ID = 'cob-barrial-editor-styles';
    const OVERLAY_ID = 'cob-barrial-editor-overlay';
    const MAX_UNDO = 25;
    const MIN_MIDPOINT_PX = 44;

    function esc(str) {
        return String(str ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function clonar(obj) {
        return JSON.parse(JSON.stringify(obj));
    }

    function inyectarEstilos() {
        if (typeof document === 'undefined' || document.getElementById(STYLE_ID)) return;
        const st = document.createElement('style');
        st.id = STYLE_ID;
        st.textContent = `
            #${OVERLAY_ID} {
                position: fixed;
                inset: 0;
                z-index: 99980;
                background: rgba(15, 23, 42, 0.72);
                backdrop-filter: blur(3px);
                display: flex;
                align-items: center;
                justify-content: center;
                padding: 12px;
                box-sizing: border-box;
                font-family: inherit;
            }
            #${OVERLAY_ID} * { box-sizing: border-box; }
            .cob-ed-shell {
                width: 100%;
                max-width: 1060px;
                max-height: calc(100dvh - 24px);
                background: #ffffff;
                border-radius: 16px;
                box-shadow: 0 24px 60px rgba(15, 23, 42, 0.35);
                display: flex;
                flex-direction: column;
                overflow: hidden;
                color: #0f172a;
            }
            .cob-ed-head {
                display: flex;
                align-items: center;
                justify-content: space-between;
                gap: 10px;
                padding: 12px 16px;
                border-bottom: 1px solid #e2e8f0;
                background: #f8fafc;
                flex-shrink: 0;
            }
            .cob-ed-title { font-size: 1rem; font-weight: 900; margin: 0; line-height: 1.25; }
            .cob-ed-sub { font-size: 0.76rem; color: #64748b; font-weight: 700; margin-top: 2px; }
            .cob-ed-close {
                width: 34px;
                height: 34px;
                border-radius: 999px;
                border: 1px solid #cbd5e1;
                background: #ffffff;
                color: #0f172a;
                font-weight: 900;
                cursor: pointer;
                flex-shrink: 0;
            }
            .cob-ed-body {
                display: grid;
                grid-template-columns: 375px 1fr;
                flex: 1;
                min-height: 0;
                overflow: hidden;
            }
            .cob-ed-side {
                padding: 13px;
                border-right: 1px solid #e2e8f0;
                overflow-y: auto;
                background: #ffffff;
                display: flex;
                flex-direction: column;
                gap: 10px;
            }
            .cob-ed-map-pane {
                position: relative;
                display: flex;
                flex-direction: column;
                min-height: 340px;
                background: #e2e8f0;
            }
            #cob-ed-leaflet-map {
                flex: 1;
                width: 100%;
                min-height: 320px;
                z-index: 1;
            }
            .cob-ed-map-overlay-top {
                position: absolute;
                top: 10px;
                left: 52px;
                right: 10px;
                z-index: 450;
                display: flex;
                flex-wrap: wrap;
                gap: 6px;
                pointer-events: none;
            }
            .cob-ed-map-overlay-top > * { pointer-events: auto; }
            .cob-ed-pill-hint {
                background: rgba(15, 23, 42, 0.86);
                color: #ffffff;
                padding: 6px 10px;
                border-radius: 999px;
                font-size: 0.74rem;
                font-weight: 800;
                box-shadow: 0 4px 12px rgba(0, 0, 0, 0.22);
            }
            .cob-ed-pill-btn {
                background: #ffffff;
                color: #0f172a;
                border: 1.5px solid #cbd5e1;
                padding: 5px 10px;
                border-radius: 999px;
                font-size: 0.74rem;
                font-weight: 900;
                cursor: pointer;
                font-family: inherit;
                box-shadow: 0 4px 12px rgba(0, 0, 0, 0.16);
            }
            .cob-ed-pill-del {
                background: #dc2626;
                color: #ffffff;
                border: 2px solid #ffffff;
                padding: 5px 11px;
                border-radius: 999px;
                font-size: 0.74rem;
                font-weight: 900;
                cursor: pointer;
                font-family: inherit;
                box-shadow: 0 4px 12px rgba(0, 0, 0, 0.25);
            }
            .cob-ed-card {
                border: 1px solid #e2e8f0;
                background: #f8fafc;
                border-radius: 11px;
                padding: 10px 12px;
            }
            .cob-ed-switch {
                display: flex;
                align-items: center;
                gap: 9px;
                cursor: pointer;
                font-size: 0.83rem;
                font-weight: 800;
                color: #0f172a;
            }
            .cob-ed-switch input { width: 17px; height: 17px; accent-color: #16a34a; cursor: pointer; }
            .cob-ed-tabs {
                display: grid;
                grid-template-columns: repeat(3, 1fr);
                gap: 5px;
            }
            .cob-ed-tab {
                padding: 7px 5px;
                border-radius: 9px;
                border: 1.5px solid #cbd5e1;
                background: #ffffff;
                color: #334155;
                font-size: 0.72rem;
                font-weight: 900;
                cursor: pointer;
                font-family: inherit;
                text-align: center;
                line-height: 1.2;
            }
            .cob-ed-tab.active-base { border-color: #16a34a; background: #f0fdf4; color: #166534; }
            .cob-ed-tab.active-cor { border-color: #0284c7; background: #e0f2fe; color: #075985; }
            .cob-ed-tab.active-ext { border-color: #d97706; background: #fffbeb; color: #92400e; }
            .cob-ed-label {
                display: block;
                font-size: 0.73rem;
                font-weight: 800;
                color: #475569;
                margin-bottom: 4px;
            }
            .cob-ed-input {
                width: 100%;
                padding: 7px 10px;
                border-radius: 8px;
                border: 1px solid #cbd5e1;
                font-size: 0.82rem;
                font-weight: 700;
                font-family: inherit;
                background: #ffffff;
                color: #0f172a;
            }
            .cob-ed-btn-row { display: flex; flex-wrap: wrap; gap: 6px; }
            .cob-ed-btn-sm {
                padding: 6px 9px;
                border-radius: 8px;
                border: 1px solid #cbd5e1;
                background: #ffffff;
                color: #0f172a;
                font-size: 0.74rem;
                font-weight: 800;
                cursor: pointer;
                font-family: inherit;
            }
            .cob-ed-btn-sm.active {
                border-color: #0284c7;
                background: #e0f2fe;
                color: #075985;
            }
            .cob-ed-btn-sm:disabled { opacity: 0.45; cursor: not-allowed; }
            .cob-ed-foot {
                padding: 10px 16px;
                border-top: 1px solid #e2e8f0;
                background: #f8fafc;
                display: flex;
                align-items: center;
                justify-content: space-between;
                gap: 10px;
                flex-wrap: wrap;
                flex-shrink: 0;
            }
            .cob-ed-foot-status-wrap {
                display: flex;
                align-items: center;
                gap: 8px;
                flex-wrap: wrap;
                flex: 1;
                min-width: 220px;
            }
            .cob-ed-foot-actions {
                display: flex;
                gap: 8px;
                align-items: center;
            }
            .cob-ed-foot-pill {
                display: inline-flex;
                align-items: center;
                gap: 5px;
                padding: 5px 11px;
                border-radius: 999px;
                font-size: 0.75rem;
                font-weight: 900;
                cursor: pointer;
                font-family: inherit;
                border: 1.5px solid #cbd5e1;
                background: #f1f5f9;
                color: #334155;
                transition: background 0.15s ease, border-color 0.15s ease, transform 0.1s ease;
                max-width: 100%;
                text-align: left;
            }
            .cob-ed-foot-pill:hover:not(:disabled) { transform: translateY(-1px); }
            .cob-ed-foot-pill:disabled { opacity: 0.65; cursor: not-allowed; }
            .cob-ed-foot-pill.activa {
                background: #dcfce7;
                border-color: #22c55e;
                color: #166534;
            }
            .cob-ed-foot-pill.incompleta {
                background: #fef9c3;
                border-color: #eab308;
                color: #854d0e;
            }
            .cob-ed-foot-pill.pausa {
                background: #fef3c7;
                border-color: #f59e0b;
                color: #92400e;
            }
            .cob-ed-foot-pill.vacio {
                background: #f1f5f9;
                border-color: #cbd5e1;
                color: #475569;
            }
            .cob-ed-btn-primary {
                padding: 10px 18px;
                border-radius: 10px;
                border: none;
                background: #16a34a;
                color: #ffffff;
                font-size: 0.88rem;
                font-weight: 900;
                cursor: pointer;
                font-family: inherit;
            }
            .cob-ed-btn-primary:disabled { opacity: 0.5; cursor: not-allowed; }
            .cob-ed-vertex {
                width: 22px;
                height: 22px;
                border-radius: 999px;
                background: #ffffff;
                border: 2.5px solid var(--cob-v-color, #16a34a);
                box-shadow: 0 2px 7px rgba(0, 0, 0, 0.32);
                display: flex;
                align-items: center;
                justify-content: center;
                font-size: 0.64rem;
                font-weight: 900;
                color: #0f172a;
                cursor: grab;
                user-select: none;
            }
            .cob-ed-vertex:active { cursor: grabbing; }
            .cob-ed-vertex.selected {
                background: #dc2626;
                border-color: #ffffff;
                color: #ffffff;
                transform: scale(1.14);
            }
            .cob-ed-waypoint {
                width: 22px;
                height: 22px;
                border-radius: 6px;
                background: #0284c7;
                border: 2px solid #ffffff;
                box-shadow: 0 2px 7px rgba(0, 0, 0, 0.34);
                display: flex;
                align-items: center;
                justify-content: center;
                font-size: 0.64rem;
                font-weight: 900;
                color: #ffffff;
                cursor: grab;
                user-select: none;
            }
            .cob-ed-waypoint:active { cursor: grabbing; }
            .cob-ed-waypoint.selected {
                background: #dc2626;
                transform: scale(1.14);
            }
            .cob-ed-move-handle {
                width: 30px;
                height: 30px;
                border-radius: 999px;
                background: rgba(15, 23, 42, 0.9);
                border: 2px solid #ffffff;
                color: #ffffff;
                display: flex;
                align-items: center;
                justify-content: center;
                font-size: 0.92rem;
                font-weight: 900;
                box-shadow: 0 3px 10px rgba(0, 0, 0, 0.36);
                cursor: grab;
                user-select: none;
            }
            .cob-ed-move-handle:active { cursor: grabbing; }
            .cob-ed-poly-draggable { cursor: move !important; }
            .cob-ed-midpoint {
                width: 17px;
                height: 17px;
                border-radius: 999px;
                background: #ffffff;
                border: 2px solid #0284c7;
                color: #0284c7;
                font-size: 11px;
                font-weight: 900;
                line-height: 13px;
                text-align: center;
                box-shadow: 0 1px 4px rgba(0, 0, 0, 0.25);
                cursor: pointer;
                user-select: none;
            }
            @media (max-width: 820px) {
                #${OVERLAY_ID} { padding: 0; }
                .cob-ed-shell {
                    max-width: 100%;
                    max-height: 100dvh;
                    height: 100dvh;
                    border-radius: 0;
                }
                .cob-ed-body {
                    grid-template-columns: 1fr;
                    grid-template-rows: 270px 1fr;
                    overflow-y: auto;
                }
                .cob-ed-map-pane { order: 1; min-height: 260px; height: 270px; }
                #cob-ed-leaflet-map { min-height: 260px; height: 270px; }
                .cob-ed-side { order: 2; border-right: none; border-top: 1px solid #e2e8f0; overflow-y: visible; }
                .cob-ed-vertex, .cob-ed-waypoint { width: 26px; height: 26px; font-size: 0.68rem; }
                .cob-ed-foot { padding: 8px 12px; gap: 8px; }
                .cob-ed-foot-status-wrap { width: 100%; min-width: 0; }
                .cob-ed-foot-pill { width: 100%; justify-content: center; font-size: 0.74rem; }
                .cob-ed-foot-actions { width: 100%; }
                .cob-ed-btn-primary { flex: 1; }
            }
        `;
        document.head.appendChild(st);
    }

    function openModal(opts = {}) {
        const Helper = root.CoberturaBarrialHelper;
        const Geo = root.GeoPoligonoHelper;
        const L = root.L;
        if (!Helper || !Geo || !L) {
            alert('Falta cargar Leaflet o CoberturaBarrialHelper para abrir el editor.');
            return;
        }
        inyectarEstilos();

        const prevOverlay = document.getElementById(OVERLAY_ID);
        if (prevOverlay) {
            try { prevOverlay._cleanup && prevOverlay._cleanup(); } catch (_) {}
            prevOverlay.remove();
        }

        const nodoInfo = opts.nodoInfo || {};
        const modoAdmin = Boolean(opts.modoAdmin);
        const cfg = Helper.normalizarConfigEnvioBarrial(opts.configActual || {}, nodoInfo);
        const bloqueado = !modoAdmin && (Boolean(opts.bloqueadoGestor) || Boolean(cfg.bloquear_edicion_gestor));
        const fetchFn = typeof opts.fetchFn === 'function' ? opts.fetchFn : root.fetch.bind(root);
        const geocoderUrl = String(opts.geocoderUrl || '/api/produccion/nodos/geocodificar-ar').trim();

        const state = {
            cfg,
            desactivadoManual: false,
            tab: 'base', // 'base' | 'corredores' | 'extendida'
            corredorIdx: 0,
            selectedIdx: null,
            undoStack: [],
            testPin: null,
            map: null,
            layersExt: null,
            layersCorredores: null,
            layersBase: null,
            layersHandles: null,
            layersMidpoints: null,
            layersTest: null,
            activePolyLayer: null,
            activeCircleLayer: null,
            activeCorridorLine: null,
            activeCorridorBuffer: null,
            vertexMarkers: [],
            moveHandleMarker: null,
            isDragging: false,
            lastDragEndAt: 0,
            guardando: false
        };

        const overlay = document.createElement('div');
        overlay.id = OVERLAY_ID;
        overlay.setAttribute('data-testid', 'cob-editor-overlay');

        overlay.innerHTML = `
            <div class="cob-ed-shell" role="dialog" aria-modal="true" aria-label="Configurar zona de cobertura barrial">
                <div class="cob-ed-head">
                    <div>
                        <h3 class="cob-ed-title">🗺️ Zona de Cobertura de Reparto Barrial</h3>
                        <div class="cob-ed-sub">${esc(nodoInfo.nombre_marca || nodoInfo.slug || 'Nodo')} · Polígono, rutas de paso y 2° anillo</div>
                    </div>
                    <button type="button" class="cob-ed-close" id="cob-ed-btn-close" aria-label="Cerrar">✕</button>
                </div>

                <div class="cob-ed-body">
                    <div class="cob-ed-side" id="cob-ed-side-controls"></div>
                    <div class="cob-ed-map-pane">
                        <div class="cob-ed-map-overlay-top" id="cob-ed-map-top-pills"></div>
                        <div id="cob-ed-leaflet-map"></div>
                    </div>
                </div>

                <div class="cob-ed-foot">
                    <div class="cob-ed-foot-status-wrap">
                        <button type="button" class="cob-ed-foot-pill vacio" id="cob-ed-btn-toggle-activo" data-testid="cob-editor-pill-activo" title="Tocar para activar o pausar el límite geográfico" ${bloqueado ? 'disabled' : ''}></button>
                        <div id="cob-ed-status-msg" style="font-size:0.76rem; font-weight:800; color:#475569; min-width:0;"></div>
                    </div>
                    <div class="cob-ed-foot-actions">
                        <button type="button" class="cob-ed-btn-sm" id="cob-ed-btn-cancelar">Cancelar</button>
                        <button type="button" class="cob-ed-btn-primary" id="cob-ed-btn-guardar" data-testid="cob-editor-guardar" ${bloqueado ? 'disabled' : ''}>
                            💾 Guardar zona
                        </button>
                    </div>
                </div>
            </div>
        `;

        document.body.appendChild(overlay);

        function obtenerCentroDefaultNodo() {
            return {
                lat: Number(nodoInfo.latitud) || state.cfg.zona_base?.centro?.lat || -35.002103,
                lng: Number(nodoInfo.longitud) || state.cfg.zona_base?.centro?.lng || -58.005906
            };
        }

        function obtenerZonaActiva() {
            return state.tab === 'extendida' ? state.cfg.zona_extendida : state.cfg.zona_base;
        }

        function obtenerCorredorActivo() {
            const lista = Array.isArray(state.cfg.corredores_ruta) ? state.cfg.corredores_ruta : [];
            if (lista.length === 0) return null;
            if (state.corredorIdx < 0 || state.corredorIdx >= lista.length) state.corredorIdx = 0;
            return lista[state.corredorIdx] || null;
        }

        function asegurarCorredorInicial() {
            if (!Array.isArray(state.cfg.corredores_ruta)) state.cfg.corredores_ruta = [];
            if (state.cfg.corredores_ruta.length === 0) {
                state.cfg.corredores_ruta.push(Helper.normalizarCorredorRuta({
                    id: 'cor_1',
                    activa: true,
                    nombre: 'Ruta de paso 1',
                    waypoints: [],
                    ancho_metros: Helper.DEFAULT_ANCHO_CORREDOR_M,
                    tarifa_modo: 'BASE'
                }, 0));
                state.corredorIdx = 0;
            }
            return obtenerCorredorActivo();
        }

        function pushUndo() {
            state.undoStack.push({
                tab: state.tab,
                corredorIdx: state.corredorIdx,
                zona_base: clonar(state.cfg.zona_base),
                zona_extendida: clonar(state.cfg.zona_extendida),
                corredores_ruta: clonar(state.cfg.corredores_ruta || [])
            });
            if (state.undoStack.length > MAX_UNDO) state.undoStack.shift();
        }

        function recalcularTodo() {
            const centroDef = obtenerCentroDefaultNodo();
            state.cfg.zona_base = Helper.normalizarZonaGeografica(state.cfg.zona_base, {
                esExtendida: false,
                barrioNombre: nodoInfo.barrio_zona || '',
                centroFallback: centroDef
            });
            state.cfg.zona_extendida = Helper.normalizarZonaGeografica(state.cfg.zona_extendida, {
                esExtendida: true,
                barrioNombre: nodoInfo.barrio_zona || '',
                centroFallback: state.cfg.zona_base.centro || centroDef
            });
            state.cfg.corredores_ruta = (Array.isArray(state.cfg.corredores_ruta) ? state.cfg.corredores_ruta : [])
                .slice(0, Helper.MAX_CORREDORES)
                .map((c, idx) => Helper.normalizarCorredorRuta(c, idx));
            if (state.corredorIdx >= state.cfg.corredores_ruta.length) {
                state.corredorIdx = Math.max(0, state.cfg.corredores_ruta.length - 1);
            }
            const tieneCorValido = state.cfg.corredores_ruta.some(c => c.activa && c.geometria_valida);
            state.cfg.cobertura_efectiva_activa = Boolean(state.cfg.activo && (state.cfg.zona_base.geometria_valida || tieneCorValido));
            if (state.testPin) {
                revaluarTestPin();
            }
        }

        function limpiarErrorSiExiste() {
            if (document.getElementById('cob-ed-status-msg')?.dataset?.tone === 'error') {
                setStatus('');
            }
        }

        function autoActivarSiCorresponde() {
            if (bloqueado || state.desactivadoManual || state.cfg.activo) return false;
            const tieneCorValido = (state.cfg.corredores_ruta || []).some(c => c.activa && c.geometria_valida);
            if (state.cfg.zona_base?.geometria_valida || tieneCorValido) {
                state.cfg.activo = true;
                recalcularTodo();
                return true;
            }
            return false;
        }

        function renderFooterStatusPill() {
            const btn = document.getElementById('cob-ed-btn-toggle-activo');
            if (!btn) return;
            const zb = state.cfg.zona_base || {};
            const nVerts = (zb.poligono || []).length;
            const corValidos = (state.cfg.corredores_ruta || []).filter(c => c.geometria_valida);
            const corActivos = corValidos.filter(c => c.activa);
            let detalle = '';
            if (zb.geometria_valida) {
                detalle = zb.tipo === 'POLIGONO'
                    ? `${nVerts} vértices`
                    : `Radio ${Helper.formatearDistanciaHumana(zb.radio_metros)}`;
                if (corActivos.length > 0) detalle += ` + ${corActivos.length} ruta${corActivos.length > 1 ? 's' : ''}`;
            } else if (corActivos.length > 0) {
                detalle = `${corActivos.length} ruta${corActivos.length > 1 ? 's' : ''}`;
            } else if (corValidos.length > 0) {
                detalle = `${corValidos.length} ruta${corValidos.length > 1 ? 's' : ''}`;
            }

            btn.classList.remove('activa', 'incompleta', 'pausa', 'vacio');
            if (state.cfg.activo) {
                if (state.cfg.cobertura_efectiva_activa) {
                    btn.classList.add('activa');
                    btn.textContent = `🟢 Límite ACTIVO (${detalle})`;
                } else {
                    btn.classList.add('incompleta');
                    btn.textContent = `🟡 Límite ACTIVO · Marcá ≥ 3 pts (${nVerts}/3)`;
                }
            } else if (detalle) {
                btn.classList.add('pausa');
                btn.textContent = `⏸️ En pausa (${detalle}) · Tocar para activar`;
            } else {
                btn.classList.add('vacio');
                btn.textContent = '⚪ Sin límite · Tocá el mapa para dibujar';
            }
        }

        function revaluarTestPin() {
            if (!state.testPin) return;
            state.testPin.evalRes = Helper.evaluarCoberturaBarrial(
                state.testPin.lat,
                state.testPin.lng,
                state.cfg,
                {
                    cargoBase: Number(nodoInfo.cargo_envio_barrial || 0),
                    subtotalProductos: 0,
                    nodoLat: nodoInfo.latitud,
                    nodoLng: nodoInfo.longitud,
                    barrioNombre: nodoInfo.barrio_zona
                }
            );
        }

        function agregarCapasDeZonaABounds(bounds, zObj) {
            if (!zObj) return;
            if (zObj.tipo === 'POLIGONO' && Array.isArray(zObj.poligono) && zObj.poligono.length >= 2) {
                zObj.poligono.forEach(p => bounds.extend([p.lat, p.lng]));
            } else if (zObj.tipo === 'RADIO' && zObj.centro && zObj.radio_metros) {
                try {
                    const tmpC = L.circle([zObj.centro.lat, zObj.centro.lng], { radius: Number(zObj.radio_metros) });
                    if (typeof tmpC.getBounds === 'function') bounds.extend(tmpC.getBounds());
                } catch (_) {
                    bounds.extend([zObj.centro.lat, zObj.centro.lng]);
                }
            }
        }

        function encuadrarVistaZona(targetMode = 'activa') {
            if (!state.map) return;
            const bounds = L.latLngBounds([]);
            if (targetMode === 'inicial') {
                agregarCapasDeZonaABounds(bounds, state.cfg.zona_base);
                (state.cfg.corredores_ruta || []).forEach(c => {
                    if (c.activa && Array.isArray(c.waypoints) && c.waypoints.length >= 2) {
                        const buf = Geo.generarPoligonoBufferDeCamino(c.waypoints, c.ancho_metros);
                        (buf.length >= 3 ? buf : c.waypoints).forEach(p => bounds.extend([p.lat, p.lng]));
                    }
                });
                if (!bounds.isValid() && state.cfg.zona_extendida?.activa) {
                    agregarCapasDeZonaABounds(bounds, state.cfg.zona_extendida);
                }
            } else if (state.tab === 'corredores') {
                const cor = obtenerCorredorActivo();
                if (cor && Array.isArray(cor.waypoints) && cor.waypoints.length >= 2) {
                    const buf = Geo.generarPoligonoBufferDeCamino(cor.waypoints, cor.ancho_metros);
                    (buf.length >= 3 ? buf : cor.waypoints).forEach(p => bounds.extend([p.lat, p.lng]));
                } else {
                    agregarCapasDeZonaABounds(bounds, state.cfg.zona_base);
                }
            } else if (state.tab === 'extendida') {
                agregarCapasDeZonaABounds(bounds, state.cfg.zona_extendida);
            } else {
                agregarCapasDeZonaABounds(bounds, state.cfg.zona_base);
            }

            try {
                if (bounds.isValid()) {
                    state.map.fitBounds(bounds, { padding: [48, 48], maxZoom: 16, animate: false });
                } else {
                    const c = obtenerCentroDefaultNodo();
                    state.map.setView([c.lat, c.lng], 15, { animate: false });
                }
            } catch (_) {}
        }

        function renderMapPills() {
            const box = document.getElementById('cob-ed-map-top-pills');
            if (!box) return;
            const hints = [];
            if (bloqueado) {
                hints.push('<span class="cob-ed-pill-hint">🔒 Solo lectura (administrado por LAMDA)</span>');
            } else if (state.tab === 'corredores') {
                const cor = obtenerCorredorActivo();
                const nPts = cor ? (cor.waypoints || []).length : 0;
                hints.push(`<span class="cob-ed-pill-hint">${nPts < 2 ? `Tocá el mapa para trazar puntos de la ruta (${nPts}/2 mín.)` : `${nPts} puntos · Ancho ±${Helper.formatearDistanciaHumana(cor.ancho_metros)}`}</span>`);
                if (cor && state.selectedIdx !== null && nPts > 2) {
                    hints.push(`<button type="button" class="cob-ed-pill-del" id="cob-ed-btn-del-sel" data-testid="cob-editor-quitar-vertice">🗑 Quitar punto #${state.selectedIdx + 1}</button>`);
                }
            } else {
                const z = obtenerZonaActiva();
                if (state.tab === 'extendida' && !z.activa) {
                    hints.push('<span class="cob-ed-pill-hint">Activá el 2° anillo en el panel para editarlo</span>');
                } else if (z.tipo === 'POLIGONO') {
                    const n = (z.poligono || []).length;
                    hints.push(`<span class="cob-ed-pill-hint">${n < 3 ? `Tocá el mapa para marcar vértices (${n}/3 mín.)` : `${n} vértices · Arrastrá esquinas o ✥ para mover`}</span>`);
                    if (state.selectedIdx !== null && n > 3) {
                        hints.push(`<button type="button" class="cob-ed-pill-del" id="cob-ed-btn-del-sel" data-testid="cob-editor-quitar-vertice">🗑 Quitar esquina #${state.selectedIdx + 1}</button>`);
                    }
                } else {
                    hints.push(`<span class="cob-ed-pill-hint">Arrastrá el centro · Radio ${Helper.formatearDistanciaHumana(z.radio_metros)}</span>`);
                }
            }
            hints.push(`<button type="button" class="cob-ed-pill-btn" id="cob-ed-btn-centrar" data-testid="cob-editor-centrar" title="Encuadrar zoom sobre la zona">🎯 Centrar zona</button>`);
            box.innerHTML = hints.join('');

            const btnCentrar = document.getElementById('cob-ed-btn-centrar');
            if (btnCentrar) {
                btnCentrar.onclick = (ev) => {
                    ev.stopPropagation();
                    encuadrarVistaZona('activa');
                    renderMidpoints();
                };
            }
            const btnDel = document.getElementById('cob-ed-btn-del-sel');
            if (btnDel) {
                btnDel.onclick = () => {
                    if (state.tab === 'corredores') {
                        const cor = obtenerCorredorActivo();
                        if (!cor || !Array.isArray(cor.waypoints) || cor.waypoints.length <= 2 || state.selectedIdx === null) return;
                        pushUndo();
                        cor.waypoints.splice(state.selectedIdx, 1);
                        state.selectedIdx = null;
                        recalcularTodo();
                        renderCapasMapa();
                        renderSideControls();
                        return;
                    }
                    const zona = obtenerZonaActiva();
                    if (!Array.isArray(zona.poligono) || zona.poligono.length <= 3 || state.selectedIdx === null) return;
                    pushUndo();
                    zona.poligono.splice(state.selectedIdx, 1);
                    state.selectedIdx = null;
                    recalcularTodo();
                    renderCapasMapa();
                    renderSideControls();
                };
            }
        }

        function renderMidpoints() {
            if (!state.map || !state.layersMidpoints) return;
            state.layersMidpoints.clearLayers();
            if (bloqueado || state.isDragging) return;

            if (state.tab === 'corredores') {
                const cor = obtenerCorredorActivo();
                if (!cor || !cor.activa) return;
                const wps = cor.waypoints || [];
                if (wps.length < 2 || wps.length >= Helper.MAX_WAYPOINTS_CORREDOR) return;
                for (let i = 0; i < wps.length - 1; i++) {
                    const pA = wps[i];
                    const pB = wps[i + 1];
                    const pxA = state.map.latLngToContainerPoint([pA.lat, pA.lng]);
                    const pxB = state.map.latLngToContainerPoint([pB.lat, pB.lng]);
                    if (pxA.distanceTo(pxB) < MIN_MIDPOINT_PX) continue;
                    const midLat = Number(((pA.lat + pB.lat) / 2).toFixed(6));
                    const midLng = Number(((pA.lng + pB.lng) / 2).toFixed(6));
                    const insertIdx = i + 1;
                    const midM = L.marker([midLat, midLng], {
                        draggable: true,
                        icon: L.divIcon({
                            className: '',
                            html: '<div class="cob-ed-midpoint" title="Tocar o arrastrar para agregar punto en ruta">+</div>',
                            iconSize: [17, 17],
                            iconAnchor: [8, 8]
                        })
                    });
                    let dragged = false;
                    midM.on('dragstart', () => {
                        dragged = true;
                        state.isDragging = true;
                        pushUndo();
                        state.layersMidpoints.eachLayer((lyr) => {
                            if (lyr !== midM) state.layersMidpoints.removeLayer(lyr);
                        });
                        const ll = midM.getLatLng();
                        const cAct = obtenerCorredorActivo();
                        if (cAct) cAct.waypoints.splice(insertIdx, 0, { lat: Number(ll.lat.toFixed(6)), lng: Number(ll.lng.toFixed(6)) });
                    });
                    midM.on('drag', () => {
                        const ll = midM.getLatLng();
                        const cAct = obtenerCorredorActivo();
                        if (!cAct || !cAct.waypoints[insertIdx]) return;
                        cAct.waypoints[insertIdx] = { lat: Number(ll.lat.toFixed(6)), lng: Number(ll.lng.toFixed(6)) };
                        state.activeCorridorLine?.setLatLngs(cAct.waypoints.map(x => [x.lat, x.lng]));
                        const buf = Geo.generarPoligonoBufferDeCamino(cAct.waypoints, cAct.ancho_metros);
                        if (buf.length >= 3) state.activeCorridorBuffer?.setLatLngs(buf.map(x => [x.lat, x.lng]));
                    });
                    midM.on('dragend', () => {
                        const ll = midM.getLatLng();
                        const cAct = obtenerCorredorActivo();
                        if (cAct && cAct.waypoints[insertIdx]) {
                            cAct.waypoints[insertIdx] = { lat: Number(ll.lat.toFixed(6)), lng: Number(ll.lng.toFixed(6)) };
                        }
                        state.isDragging = false;
                        state.lastDragEndAt = Date.now();
                        state.selectedIdx = insertIdx;
                        limpiarErrorSiExiste();
                        recalcularTodo();
                        autoActivarSiCorresponde();
                        renderCapasMapa();
                        renderSideControls();
                    });
                    midM.on('click', (ev) => {
                        L.DomEvent.stopPropagation(ev);
                        if (dragged) return;
                        const cAct = obtenerCorredorActivo();
                        if (!cAct || cAct.waypoints.length >= Helper.MAX_WAYPOINTS_CORREDOR) return;
                        pushUndo();
                        cAct.waypoints.splice(insertIdx, 0, { lat: midLat, lng: midLng });
                        state.selectedIdx = insertIdx;
                        limpiarErrorSiExiste();
                        recalcularTodo();
                        autoActivarSiCorresponde();
                        renderCapasMapa();
                        renderSideControls();
                    });
                    midM.addTo(state.layersMidpoints);
                }
                return;
            }

            const zAct = obtenerZonaActiva();
            if (!zAct || (state.tab === 'extendida' && !zAct.activa) || zAct.tipo !== 'POLIGONO') return;
            const pts = zAct.poligono || [];
            if (pts.length < 3 || pts.length >= Helper.MAX_VERTICES) return;

            for (let i = 0; i < pts.length; i++) {
                const pA = pts[i];
                const pB = pts[(i + 1) % pts.length];
                const pxA = state.map.latLngToContainerPoint([pA.lat, pA.lng]);
                const pxB = state.map.latLngToContainerPoint([pB.lat, pB.lng]);
                if (pxA.distanceTo(pxB) < MIN_MIDPOINT_PX) continue;

                const midLat = Number(((pA.lat + pB.lat) / 2).toFixed(6));
                const midLng = Number(((pA.lng + pB.lng) / 2).toFixed(6));
                const insertIdx = i + 1;
                const midM = L.marker([midLat, midLng], {
                    draggable: true,
                    icon: L.divIcon({
                        className: '',
                        html: '<div class="cob-ed-midpoint" title="Tocar o arrastrar para sumar esquina">+</div>',
                        iconSize: [17, 17],
                        iconAnchor: [8, 8]
                    })
                });
                let dragged = false;
                midM.on('dragstart', () => {
                    dragged = true;
                    state.isDragging = true;
                    pushUndo();
                    state.layersMidpoints.eachLayer((lyr) => {
                        if (lyr !== midM) state.layersMidpoints.removeLayer(lyr);
                    });
                    if (state.moveHandleMarker) state.moveHandleMarker.setOpacity(0);
                    const ll = midM.getLatLng();
                    const zLive = obtenerZonaActiva();
                    if (zLive && Array.isArray(zLive.poligono)) {
                        zLive.poligono.splice(insertIdx, 0, { lat: Number(ll.lat.toFixed(6)), lng: Number(ll.lng.toFixed(6)) });
                    }
                });
                midM.on('drag', () => {
                    const ll = midM.getLatLng();
                    const zLive = obtenerZonaActiva();
                    if (!zLive || !zLive.poligono || !zLive.poligono[insertIdx]) return;
                    zLive.poligono[insertIdx] = { lat: Number(ll.lat.toFixed(6)), lng: Number(ll.lng.toFixed(6)) };
                    state.activePolyLayer?.setLatLngs(zLive.poligono.map(x => [x.lat, x.lng]));
                });
                midM.on('dragend', () => {
                    const ll = midM.getLatLng();
                    const zLive = obtenerZonaActiva();
                    if (zLive && zLive.poligono && zLive.poligono[insertIdx]) {
                        zLive.poligono[insertIdx] = { lat: Number(ll.lat.toFixed(6)), lng: Number(ll.lng.toFixed(6)) };
                    }
                    state.isDragging = false;
                    state.lastDragEndAt = Date.now();
                    state.selectedIdx = insertIdx;
                    limpiarErrorSiExiste();
                    recalcularTodo();
                    if (state.tab === 'base') autoActivarSiCorresponde();
                    renderCapasMapa();
                    renderSideControls();
                });
                midM.on('click', (ev) => {
                    L.DomEvent.stopPropagation(ev);
                    if (dragged) return;
                    const zLive = obtenerZonaActiva();
                    if (!zLive || (zLive.poligono || []).length >= Helper.MAX_VERTICES) return;
                    pushUndo();
                    zLive.poligono.splice(insertIdx, 0, { lat: midLat, lng: midLng });
                    state.selectedIdx = insertIdx;
                    limpiarErrorSiExiste();
                    recalcularTodo();
                    if (state.tab === 'base') autoActivarSiCorresponde();
                    renderCapasMapa();
                    renderSideControls();
                });
                midM.addTo(state.layersMidpoints);
            }
        }

        function enlazarArrastreCuerpoPoligono(polyLayer) {
            if (!polyLayer || !state.map || bloqueado) return;
            polyLayer.on('mousedown', (ev) => {
                if (bloqueado || state.isDragging) return;
                const origEv = ev?.originalEvent;
                if (origEv) {
                    if (origEv.pointerType === 'touch') return;
                    if (typeof origEv.button === 'number' && origEv.button !== 0) return;
                }
                const zLive = obtenerZonaActiva();
                if (!zLive || zLive.tipo !== 'POLIGONO' || (zLive.poligono || []).length < 3) return;

                L.DomEvent.stop(ev);
                const ptsOrig = clonar(zLive.poligono);
                const startLL = ev.latlng;
                if (!startLL) return;

                pushUndo();
                state.isDragging = true;
                state.layersMidpoints.clearLayers();
                const wasDragging = state.map.dragging && state.map.dragging.enabled();
                if (wasDragging) state.map.dragging.disable();

                const onBodyMove = (mEv) => {
                    if (!mEv?.latlng || !state.isDragging) return;
                    const dLat = mEv.latlng.lat - startLL.lat;
                    const dLng = mEv.latlng.lng - startLL.lng;
                    const shifted = ptsOrig.map(p => ({
                        lat: Number((p.lat + dLat).toFixed(6)),
                        lng: Number((p.lng + dLng).toFixed(6))
                    }));
                    obtenerZonaActiva().poligono = shifted;
                    polyLayer.setLatLngs(shifted.map(x => [x.lat, x.lng]));
                    state.vertexMarkers.forEach((mk, idx) => {
                        if (shifted[idx]) mk.setLatLng([shifted[idx].lat, shifted[idx].lng]);
                    });
                    if (state.moveHandleMarker && shifted.length >= 3) {
                        const bc = Geo.calcularBboxYCentroide(shifted);
                        if (bc.centroide_lat !== null) state.moveHandleMarker.setLatLng([bc.centroide_lat, bc.centroide_lng]);
                    }
                };

                let finalizado = false;
                const onBodyEnd = () => {
                    if (finalizado) return;
                    finalizado = true;
                    state.map && state.map.off('mousemove', onBodyMove);
                    state.map && state.map.off('mouseup', onBodyEnd);
                    root.removeEventListener('mouseup', onBodyEnd);
                    if (wasDragging && state.map && state.map.dragging) state.map.dragging.enable();
                    state.isDragging = false;
                    state.lastDragEndAt = Date.now();
                    limpiarErrorSiExiste();
                    recalcularTodo();
                    if (state.tab === 'base') autoActivarSiCorresponde();
                    renderCapasMapa();
                    renderSideControls();
                };

                state.map.on('mousemove', onBodyMove);
                state.map.on('mouseup', onBodyEnd);
                root.addEventListener('mouseup', onBodyEnd, { once: true });
            });
        }

        function renderCapasMapa() {
            if (!state.map) return;
            state.layersBase.clearLayers();
            state.layersCorredores.clearLayers();
            state.layersExt.clearLayers();
            state.layersHandles.clearLayers();
            state.layersMidpoints.clearLayers();
            state.layersTest.clearLayers();
            state.activePolyLayer = null;
            state.activeCircleLayer = null;
            state.activeCorridorLine = null;
            state.activeCorridorBuffer = null;
            state.vertexMarkers = [];
            state.moveHandleMarker = null;

            // 1. Dibujar Zona Extendida
            const ze = state.cfg.zona_extendida;
            if (ze.activa) {
                const esActivaExt = state.tab === 'extendida';
                const opFillExt = esActivaExt ? 0.18 : 0.08;
                if (ze.tipo === 'POLIGONO' && (ze.poligono || []).length >= 3) {
                    const pl = L.polygon(ze.poligono.map(p => [p.lat, p.lng]), {
                        color: ze.color || '#f59e0b',
                        weight: esActivaExt ? 3 : 2,
                        dashArray: '6,5',
                        fillColor: ze.color || '#f59e0b',
                        fillOpacity: opFillExt,
                        interactive: esActivaExt && !bloqueado,
                        className: (esActivaExt && !bloqueado) ? 'cob-ed-poly-draggable' : ''
                    }).addTo(state.layersExt);
                    if (esActivaExt) {
                        state.activePolyLayer = pl;
                        enlazarArrastreCuerpoPoligono(pl);
                    }
                } else if (ze.tipo === 'RADIO' && ze.centro) {
                    const cl = L.circle([ze.centro.lat, ze.centro.lng], {
                        radius: Number(ze.radio_metros || 3500),
                        color: ze.color || '#f59e0b',
                        weight: esActivaExt ? 3 : 2,
                        dashArray: '6,5',
                        fillColor: ze.color || '#f59e0b',
                        fillOpacity: opFillExt,
                        interactive: false
                    }).addTo(state.layersExt);
                    if (esActivaExt) state.activeCircleLayer = cl;
                }
            }

            // 2. Dibujar Zona Base
            const zb = state.cfg.zona_base;
            const esActivaBase = state.tab === 'base';
            const opFillBase = esActivaBase ? 0.22 : 0.1;
            if (zb.tipo === 'POLIGONO') {
                const pts = zb.poligono || [];
                if (pts.length >= 3) {
                    const pl = L.polygon(pts.map(p => [p.lat, p.lng]), {
                        color: zb.color || '#16a34a',
                        weight: esActivaBase ? 3 : 2,
                        fillColor: zb.color || '#16a34a',
                        fillOpacity: opFillBase,
                        interactive: esActivaBase && !bloqueado,
                        className: (esActivaBase && !bloqueado) ? 'cob-ed-poly-draggable' : ''
                    }).addTo(state.layersBase);
                    if (esActivaBase) {
                        state.activePolyLayer = pl;
                        enlazarArrastreCuerpoPoligono(pl);
                    }
                } else if (pts.length === 2) {
                    const pl2 = L.polyline(pts.map(p => [p.lat, p.lng]), {
                        color: zb.color || '#16a34a',
                        weight: 2.5,
                        dashArray: '5,4',
                        interactive: false
                    }).addTo(state.layersBase);
                    if (esActivaBase) state.activePolyLayer = pl2;
                }
            } else if (zb.tipo === 'RADIO' && zb.centro) {
                const cl = L.circle([zb.centro.lat, zb.centro.lng], {
                    radius: Number(zb.radio_metros || 1200),
                    color: zb.color || '#16a34a',
                    weight: esActivaBase ? 3 : 2,
                    fillColor: zb.color || '#16a34a',
                    fillOpacity: opFillBase,
                    interactive: false
                }).addTo(state.layersBase);
                if (esActivaBase) state.activeCircleLayer = cl;
            }

            // 3. Dibujar Corredores / Rutas de paso
            (state.cfg.corredores_ruta || []).forEach((cor, idx) => {
                const esCorActivo = state.tab === 'corredores' && idx === state.corredorIdx;
                if (!cor.activa && !esCorActivo) return;
                const wps = cor.waypoints || [];
                const colCor = cor.color || '#0284c7';
                if (wps.length >= 2) {
                    const bufPts = Geo.generarPoligonoBufferDeCamino(wps, cor.ancho_metros);
                    if (bufPts.length >= 3) {
                        const bufLayer = L.polygon(bufPts.map(p => [p.lat, p.lng]), {
                            color: colCor,
                            weight: esCorActivo ? 2.5 : 1.5,
                            opacity: cor.activa ? (esCorActivo ? 0.9 : 0.6) : 0.35,
                            fillColor: colCor,
                            fillOpacity: cor.activa ? (esCorActivo ? 0.2 : 0.1) : 0.05,
                            interactive: false
                        }).addTo(state.layersCorredores);
                        if (esCorActivo) state.activeCorridorBuffer = bufLayer;
                    }
                    const lineLayer = L.polyline(wps.map(p => [p.lat, p.lng]), {
                        color: '#0369a1',
                        weight: esCorActivo ? 3.5 : 2,
                        dashArray: '7,5',
                        opacity: cor.activa ? 0.95 : 0.4,
                        interactive: false
                    }).addTo(state.layersCorredores);
                    if (esCorActivo) state.activeCorridorLine = lineLayer;
                }
            });

            // 4. Handles editables de la pestaña activa
            if (!bloqueado) {
                if (state.tab === 'corredores') {
                    const corAct = obtenerCorredorActivo();
                    if (corAct) {
                        const wps = corAct.waypoints || [];
                        wps.forEach((p, idx) => {
                            const isSel = state.selectedIdx === idx;
                            const wm = L.marker([p.lat, p.lng], {
                                draggable: true,
                                icon: L.divIcon({
                                    className: '',
                                    html: `<div class="cob-ed-waypoint ${isSel ? 'selected' : ''}" data-testid="cob-editor-waypoint-${idx + 1}">${idx + 1}</div>`,
                                    iconSize: [26, 26],
                                    iconAnchor: [13, 13]
                                })
                            });
                            wm.on('dragstart', () => {
                                state.isDragging = true;
                                pushUndo();
                                state.layersMidpoints.clearLayers();
                            });
                            wm.on('drag', () => {
                                const ll = wm.getLatLng();
                                const cLive = obtenerCorredorActivo();
                                if (!cLive || !cLive.waypoints[idx]) return;
                                cLive.waypoints[idx] = { lat: Number(ll.lat.toFixed(6)), lng: Number(ll.lng.toFixed(6)) };
                                state.activeCorridorLine?.setLatLngs(cLive.waypoints.map(x => [x.lat, x.lng]));
                                const buf = Geo.generarPoligonoBufferDeCamino(cLive.waypoints, cLive.ancho_metros);
                                if (buf.length >= 3) state.activeCorridorBuffer?.setLatLngs(buf.map(x => [x.lat, x.lng]));
                            });
                            wm.on('dragend', () => {
                                const ll = wm.getLatLng();
                                const cLive = obtenerCorredorActivo();
                                if (cLive && cLive.waypoints[idx]) {
                                    cLive.waypoints[idx] = { lat: Number(ll.lat.toFixed(6)), lng: Number(ll.lng.toFixed(6)) };
                                }
                                state.isDragging = false;
                                state.lastDragEndAt = Date.now();
                                limpiarErrorSiExiste();
                                recalcularTodo();
                                autoActivarSiCorresponde();
                                renderCapasMapa();
                                renderSideControls();
                            });
                            wm.on('click', (ev) => {
                                L.DomEvent.stopPropagation(ev);
                                state.selectedIdx = isSel ? null : idx;
                                renderCapasMapa();
                            });
                            wm.on('contextmenu', (ev) => {
                                L.DomEvent.stop(ev);
                                const cLive = obtenerCorredorActivo();
                                if (!cLive || cLive.waypoints.length <= 2) return;
                                pushUndo();
                                cLive.waypoints.splice(idx, 1);
                                state.selectedIdx = null;
                                recalcularTodo();
                                renderCapasMapa();
                                renderSideControls();
                            });
                            wm.addTo(state.layersHandles);
                            state.vertexMarkers.push(wm);
                        });
                        renderMidpoints();
                    }
                } else {
                    const zAct = obtenerZonaActiva();
                    const editable = state.tab === 'base' || zAct.activa;
                    if (editable) {
                        if (zAct.tipo === 'POLIGONO') {
                            const pts = zAct.poligono || [];
                            const vColor = state.tab === 'extendida' ? '#d97706' : '#16a34a';

                            pts.forEach((p, idx) => {
                                const isSel = state.selectedIdx === idx;
                                const vm = L.marker([p.lat, p.lng], {
                                    draggable: true,
                                    icon: L.divIcon({
                                        className: '',
                                        html: `<div class="cob-ed-vertex ${isSel ? 'selected' : ''}" data-testid="cob-editor-vertex-${idx + 1}" style="--cob-v-color:${vColor};">${idx + 1}</div>`,
                                        iconSize: [26, 26],
                                        iconAnchor: [13, 13]
                                    })
                                });
                                vm.on('dragstart', () => {
                                    state.isDragging = true;
                                    pushUndo();
                                    state.layersMidpoints.clearLayers();
                                    if (state.moveHandleMarker) state.moveHandleMarker.setOpacity(0);
                                });
                                vm.on('drag', () => {
                                    const ll = vm.getLatLng();
                                    const zLive = obtenerZonaActiva();
                                    if (!zLive || !zLive.poligono || !zLive.poligono[idx]) return;
                                    zLive.poligono[idx] = { lat: Number(ll.lat.toFixed(6)), lng: Number(ll.lng.toFixed(6)) };
                                    state.activePolyLayer?.setLatLngs(zLive.poligono.map(x => [x.lat, x.lng]));
                                });
                                vm.on('dragend', () => {
                                    const ll = vm.getLatLng();
                                    const zLive = obtenerZonaActiva();
                                    if (zLive && zLive.poligono && zLive.poligono[idx]) {
                                        zLive.poligono[idx] = { lat: Number(ll.lat.toFixed(6)), lng: Number(ll.lng.toFixed(6)) };
                                    }
                                    state.isDragging = false;
                                    state.lastDragEndAt = Date.now();
                                    limpiarErrorSiExiste();
                                    recalcularTodo();
                                    if (state.tab === 'base') autoActivarSiCorresponde();
                                    renderCapasMapa();
                                    renderSideControls();
                                });
                                vm.on('click', (ev) => {
                                    L.DomEvent.stopPropagation(ev);
                                    state.selectedIdx = isSel ? null : idx;
                                    renderCapasMapa();
                                });
                                vm.on('contextmenu', (ev) => {
                                    L.DomEvent.stop(ev);
                                    const zLive = obtenerZonaActiva();
                                    if (!zLive || zLive.poligono.length <= 3) return;
                                    pushUndo();
                                    zLive.poligono.splice(idx, 1);
                                    state.selectedIdx = null;
                                    recalcularTodo();
                                    renderCapasMapa();
                                    renderSideControls();
                                });
                                vm.addTo(state.layersHandles);
                                state.vertexMarkers.push(vm);
                            });

                            // Handle central `✥` para trasladar toda la zona (PC y móvil)
                            if (pts.length >= 3) {
                                const bc = Geo.calcularBboxYCentroide(pts);
                                const cenLat = bc.centroide_lat ?? pts[0].lat;
                                const cenLng = bc.centroide_lng ?? pts[0].lng;
                                let origPtsSnap = null;
                                let startHandleLL = null;
                                const moveM = L.marker([cenLat, cenLng], {
                                    draggable: true,
                                    zIndexOffset: 200,
                                    icon: L.divIcon({
                                        className: '',
                                        html: '<div class="cob-ed-move-handle" data-testid="cob-editor-move-poly" title="Arrastrá para mover toda la zona">✥</div>',
                                        iconSize: [30, 30],
                                        iconAnchor: [15, 15]
                                    })
                                });
                                moveM.on('dragstart', () => {
                                    state.isDragging = true;
                                    pushUndo();
                                    state.layersMidpoints.clearLayers();
                                    origPtsSnap = clonar(obtenerZonaActiva().poligono || []);
                                    startHandleLL = moveM.getLatLng();
                                });
                                moveM.on('drag', () => {
                                    if (!origPtsSnap || !startHandleLL) return;
                                    const curLL = moveM.getLatLng();
                                    const dLat = curLL.lat - startHandleLL.lat;
                                    const dLng = curLL.lng - startHandleLL.lng;
                                    const shifted = origPtsSnap.map(p => ({
                                        lat: Number((p.lat + dLat).toFixed(6)),
                                        lng: Number((p.lng + dLng).toFixed(6))
                                    }));
                                    obtenerZonaActiva().poligono = shifted;
                                    state.activePolyLayer?.setLatLngs(shifted.map(x => [x.lat, x.lng]));
                                    state.vertexMarkers.forEach((mk, idx) => {
                                        if (shifted[idx]) mk.setLatLng([shifted[idx].lat, shifted[idx].lng]);
                                    });
                                });
                                moveM.on('dragend', () => {
                                    if (origPtsSnap && startHandleLL) {
                                        const curLL = moveM.getLatLng();
                                        const dLat = curLL.lat - startHandleLL.lat;
                                        const dLng = curLL.lng - startHandleLL.lng;
                                        obtenerZonaActiva().poligono = origPtsSnap.map(p => ({
                                            lat: Number((p.lat + dLat).toFixed(6)),
                                            lng: Number((p.lng + dLng).toFixed(6))
                                        }));
                                    }
                                    origPtsSnap = null;
                                    startHandleLL = null;
                                    state.isDragging = false;
                                    state.lastDragEndAt = Date.now();
                                    limpiarErrorSiExiste();
                                    recalcularTodo();
                                    if (state.tab === 'base') autoActivarSiCorresponde();
                                    renderCapasMapa();
                                    renderSideControls();
                                });
                                moveM.on('click', (ev) => { L.DomEvent.stopPropagation(ev); });
                                moveM.addTo(state.layersHandles);
                                state.moveHandleMarker = moveM;
                            }

                            renderMidpoints();
                        } else if (zAct.tipo === 'RADIO' && zAct.centro) {
                            const cm = L.marker([zAct.centro.lat, zAct.centro.lng], {
                                draggable: true,
                                icon: L.divIcon({
                                    className: '',
                                    html: `<div class="cob-ed-vertex" data-testid="cob-editor-radio-center" style="--cob-v-color:${state.tab === 'extendida' ? '#d97706' : '#16a34a'};">⌖</div>`,
                                    iconSize: [26, 26],
                                    iconAnchor: [13, 13]
                                })
                            });
                            cm.on('dragstart', () => {
                                state.isDragging = true;
                                pushUndo();
                            });
                            cm.on('drag', () => {
                                const ll = cm.getLatLng();
                                const zLive = obtenerZonaActiva();
                                if (!zLive) return;
                                zLive.centro = { lat: Number(ll.lat.toFixed(6)), lng: Number(ll.lng.toFixed(6)) };
                                state.activeCircleLayer?.setLatLng([zLive.centro.lat, zLive.centro.lng]);
                            });
                            cm.on('dragend', () => {
                                const ll = cm.getLatLng();
                                const zLive = obtenerZonaActiva();
                                if (zLive) zLive.centro = { lat: Number(ll.lat.toFixed(6)), lng: Number(ll.lng.toFixed(6)) };
                                state.isDragging = false;
                                state.lastDragEndAt = Date.now();
                                limpiarErrorSiExiste();
                                recalcularTodo();
                                if (state.tab === 'base') autoActivarSiCorresponde();
                                renderCapasMapa();
                                renderSideControls();
                            });
                            cm.addTo(state.layersHandles);
                            state.vertexMarkers.push(cm);
                        }
                    }
                }
            }

            // 5. Pin de prueba de dirección
            if (state.testPin) {
                const ev = state.testPin.evalRes;
                const colPin = ev?.estado === 'EN_ZONA_BASE'
                    ? '#16a34a'
                    : (ev?.estado === 'EN_CORREDOR_RUTA'
                        ? '#0284c7'
                        : (ev?.estado === 'EN_ZONA_EXTENDIDA' ? '#d97706' : '#dc2626'));
                L.circleMarker([state.testPin.lat, state.testPin.lng], {
                    radius: 9,
                    color: '#ffffff',
                    weight: 3,
                    fillColor: colPin,
                    fillOpacity: 1
                }).bindTooltip(esc(state.testPin.label || 'Dirección probada'), { permanent: false }).addTo(state.layersTest);
            }

            renderMapPills();
        }

        function setStatus(txt, tone = 'info') {
            const el = document.getElementById('cob-ed-status-msg');
            if (!el) return;
            el.dataset.tone = tone;
            if (tone === 'error' && txt) {
                el.style.color = '#b91c1c';
                el.style.background = '#fee2e2';
                el.style.border = '1px solid #fca5a5';
                el.style.borderRadius = '7px';
                el.style.padding = '4px 8px';
            } else {
                el.style.color = tone === 'ok' ? '#15803d' : '#475569';
                el.style.background = 'transparent';
                el.style.border = 'none';
                el.style.borderRadius = '0';
                el.style.padding = '0';
            }
            el.textContent = txt || '';
        }

        function renderSideControls() {
            const side = document.getElementById('cob-ed-side-controls');
            renderFooterStatusPill();
            if (!side) return;
            const disAttr = bloqueado ? 'disabled' : '';
            const isExt = state.tab === 'extendida';
            const isCor = state.tab === 'corredores';
            const corLista = state.cfg.corredores_ruta || [];
            const corAct = isCor ? obtenerCorredorActivo() : null;

            let testHtml = '';
            if (state.testPin && state.testPin.evalRes) {
                const ev = state.testPin.evalRes;
                const distTxt = ev.distancia_centro_metros ? ` (${Helper.formatearDistanciaHumana(ev.distancia_centro_metros)} del centro)` : '';
                if (ev.estado === 'EN_ZONA_BASE') {
                    testHtml = `<div data-testid="cob-editor-test-result" style="margin-top:6px; padding:7px 9px; border-radius:8px; background:#dcfce7; color:#166534; font-size:0.77rem; font-weight:800;">🟢 Dentro de ${esc(ev.zona_nombre)} · Tarifa base${distTxt}</div>`;
                } else if (ev.estado === 'EN_CORREDOR_RUTA') {
                    const distCorTxt = ev.distancia_corredor_metros !== undefined && ev.distancia_corredor_metros !== null
                        ? ` (a ${Helper.formatearDistanciaHumana(ev.distancia_corredor_metros)} de la ruta)`
                        : '';
                    const cargoCorTxt = Number(ev.cargo_efectivo || 0) > 0 ? `+$${Math.round(ev.cargo_efectivo).toLocaleString('es-AR')}` : 'Tarifa base ($0)';
                    testHtml = `<div data-testid="cob-editor-test-result" style="margin-top:6px; padding:7px 9px; border-radius:8px; background:#e0f2fe; color:#075985; font-size:0.77rem; font-weight:800;">🛣️ Dentro de ruta de paso (${esc(ev.zona_nombre)}) · ${cargoCorTxt}${distCorTxt}</div>`;
                } else if (ev.estado === 'EN_ZONA_EXTENDIDA') {
                    testHtml = `<div data-testid="cob-editor-test-result" style="margin-top:6px; padding:7px 9px; border-radius:8px; background:#fef3c7; color:#92400e; font-size:0.77rem; font-weight:800;">🟡 2° Anillo (${esc(ev.zona_nombre)}) · +$${Math.round(ev.cargo_efectivo).toLocaleString('es-AR')}${distTxt}</div>`;
                } else if (ev.estado === 'SIN_RESTRICCION') {
                    testHtml = `<div data-testid="cob-editor-test-result" style="margin-top:6px; padding:7px 9px; border-radius:8px; background:#e0f2fe; color:#075985; font-size:0.77rem; font-weight:800;">ℹ️ Sin límite activo · Entrega abierta${distTxt}</div>`;
                } else {
                    testHtml = `<div data-testid="cob-editor-test-result" style="margin-top:6px; padding:7px 9px; border-radius:8px; background:#fee2e2; color:#991b1b; font-size:0.77rem; font-weight:800;">🔴 Fuera de zona · Envío barrial bloqueado${distTxt}</div>`;
                }
            }

            let panelTabHtml = '';
            if (isCor) {
                const pillsRutas = corLista.map((c, idx) => `
                    <button type="button" class="cob-ed-btn-sm ${idx === state.corredorIdx ? 'active' : ''}" data-cor-idx="${idx}"
                        style="${c.activa ? '' : 'opacity:0.6;'}">
                        ${c.activa ? '🛣️' : '⏸️'} Ruta ${idx + 1} (${(c.waypoints || []).length} pt)
                    </button>
                `).join('');
                const corDeshabAttr = (bloqueado || !corAct) ? 'disabled' : '';
                const esCargoPropio = corAct?.tarifa_modo === 'CARGO_PROPIO';

                panelTabHtml = `
                    <div class="cob-ed-card" style="display:flex; flex-direction:column; gap:9px;">
                        <div style="display:flex; justify-content:space-between; align-items:center; gap:6px; flex-wrap:wrap;">
                            <span style="font-size:0.76rem; font-weight:900; color:#075985;">Recorridos habituales (hasta ${Helper.MAX_CORREDORES})</span>
                            ${corLista.length < Helper.MAX_CORREDORES ? `
                                <button type="button" class="cob-ed-btn-sm" id="cob-btn-add-corredor" data-testid="cob-editor-add-corredor"
                                    style="background:#0284c7; color:#ffffff; border-color:#0284c7;" ${disAttr}>
                                    ➕ Agregar ruta
                                </button>
                            ` : ''}
                        </div>
                        ${corLista.length > 0 ? `<div class="cob-ed-btn-row" id="cob-corredores-pills">${pillsRutas}</div>` : `
                            <div style="font-size:0.75rem; color:#475569; font-weight:700; line-height:1.4; padding:6px 8px; background:#ffffff; border:1px dashed #94a3b8; border-radius:8px;">
                                Marcá un recorrido habitual (ej. de tu barrio al Centro) para cubrir pedidos a pocas cuadras de esa ruta. Tocá el mapa o pulsá <strong>➕ Agregar ruta</strong>.
                            </div>
                        `}
                        ${corAct ? `
                            <label class="cob-ed-switch">
                                <input type="checkbox" id="cob-chk-cor-activa" data-testid="cob-editor-cor-activa" ${corAct.activa ? 'checked' : ''} ${disAttr}>
                                <span>Ruta activa</span>
                            </label>
                            <div>
                                <label class="cob-ed-label">Nombre visible del recorrido</label>
                                <input type="text" id="cob-inp-cor-nombre" data-testid="cob-editor-cor-nombre" class="cob-ed-input" maxlength="80" value="${esc(corAct.nombre || '')}" ${corDeshabAttr}>
                            </div>
                            <div>
                                <label class="cob-ed-label">Cobertura a cada lado de la ruta: <strong id="cob-lbl-cor-ancho">${Helper.formatearDistanciaHumana(corAct.ancho_metros)}</strong></label>
                                <input type="range" id="cob-inp-cor-ancho" data-testid="cob-editor-cor-ancho" min="${Helper.MIN_ANCHO_CORREDOR_M}" max="${Helper.MAX_ANCHO_CORREDOR_M}" step="50" value="${Number(corAct.ancho_metros || 300)}" style="width:100%;" ${corDeshabAttr}>
                                <div class="cob-ed-btn-row" style="margin-top:4px;">
                                    <button type="button" class="cob-ed-btn-sm ${Number(corAct.ancho_metros) === 200 ? 'active' : ''}" data-cor-ancho-preset="200" ${corDeshabAttr}>±200 m (2 cuadras)</button>
                                    <button type="button" class="cob-ed-btn-sm ${Number(corAct.ancho_metros) === 300 ? 'active' : ''}" data-cor-ancho-preset="300" ${corDeshabAttr}>±300 m</button>
                                    <button type="button" class="cob-ed-btn-sm ${Number(corAct.ancho_metros) === 500 ? 'active' : ''}" data-cor-ancho-preset="500" ${corDeshabAttr}>±500 m</button>
                                </div>
                            </div>
                            <div>
                                <label class="cob-ed-label">Tarifa del envío sobre esta ruta</label>
                                <div class="cob-ed-btn-row">
                                    <button type="button" class="cob-ed-btn-sm ${!esCargoPropio ? 'active' : ''}" id="cob-btn-cor-tarifa-base" data-testid="cob-editor-cor-tarifa-base" ${corDeshabAttr}>Igual que mi barrio</button>
                                    <button type="button" class="cob-ed-btn-sm ${esCargoPropio ? 'active' : ''}" id="cob-btn-cor-tarifa-cargo" data-testid="cob-editor-cor-tarifa-cargo" ${corDeshabAttr}>Con cargo</button>
                                </div>
                                ${esCargoPropio ? `
                                    <div style="display:grid; grid-template-columns:1fr 1fr; gap:8px; margin-top:7px;">
                                        <div>
                                            <label class="cob-ed-label">Cargo ($)</label>
                                            <input type="number" min="0" step="100" id="cob-inp-cor-cargo" data-testid="cob-editor-cor-cargo" class="cob-ed-input" value="${Number(corAct.cargo || 0)}" ${corDeshabAttr}>
                                        </div>
                                        <div>
                                            <label class="cob-ed-label">Gratis desde ($)</label>
                                            <input type="number" min="0" step="500" id="cob-inp-cor-bonif" data-testid="cob-editor-cor-bonif" class="cob-ed-input" placeholder="Opcional" value="${corAct.bonificado_desde_monto ? Number(corAct.bonificado_desde_monto) : ''}" ${corDeshabAttr}>
                                        </div>
                                    </div>
                                ` : ''}
                            </div>
                            <div class="cob-ed-btn-row">
                                <button type="button" class="cob-ed-btn-sm" id="cob-btn-undo" data-testid="cob-editor-undo" ${bloqueado || state.undoStack.length === 0 ? 'disabled' : ''}>↩ Deshacer</button>
                                <button type="button" class="cob-ed-btn-sm" id="cob-btn-cor-limpiar" data-testid="cob-editor-cor-limpiar" ${corDeshabAttr}>🧹 Limpiar pts</button>
                                <button type="button" class="cob-ed-btn-sm" id="cob-btn-cor-eliminar" data-testid="cob-editor-cor-eliminar" style="color:#b91c1c; border-color:#fecaca;" ${corDeshabAttr}>🗑 Quitar ruta</button>
                            </div>
                            <div style="font-size:0.72rem; color:#64748b; font-weight:700; line-height:1.35;">
                                Puntos: <strong>${(corAct.waypoints || []).length}</strong> / ${Helper.MAX_WAYPOINTS_CORREDOR}. Tocá el mapa para trazar ida/vuelta y arrastrá los cuadraditos azules.
                            </div>
                        ` : ''}
                    </div>
                `;
            } else {
                const zAct = obtenerZonaActiva();
                const disZonaAttr = (bloqueado || (isExt && !zAct.activa)) ? 'disabled' : '';
                panelTabHtml = `
                    <div class="cob-ed-card" style="display:flex; flex-direction:column; gap:9px;">
                        ${isExt ? `
                            <label class="cob-ed-switch">
                                <input type="checkbox" id="cob-chk-ext-activa" data-testid="cob-editor-ext-activa" ${zAct.activa ? 'checked' : ''} ${disAttr}>
                                <span>Habilitar 2° anillo de alrededores con cargo</span>
                            </label>
                            <div style="display:grid; grid-template-columns:1fr 1fr; gap:8px;">
                                <div>
                                    <label class="cob-ed-label">Cargo adicional ($)</label>
                                    <input type="number" min="0" step="100" id="cob-inp-ext-cargo" data-testid="cob-editor-ext-cargo" class="cob-ed-input" value="${Number(zAct.cargo || 0)}" ${disZonaAttr}>
                                </div>
                                <div>
                                    <label class="cob-ed-label">Gratis desde ($ opc.)</label>
                                    <input type="number" min="0" step="500" id="cob-inp-ext-bonif" data-testid="cob-editor-ext-bonif" class="cob-ed-input" placeholder="Sin bonif." value="${zAct.bonificado_desde_monto ? Number(zAct.bonificado_desde_monto) : ''}" ${disZonaAttr}>
                                </div>
                            </div>
                        ` : ''}

                        <div>
                            <label class="cob-ed-label">Nombre visible de la zona</label>
                            <input type="text" id="cob-inp-nombre" class="cob-ed-input" maxlength="80" value="${esc(zAct.nombre || '')}" ${disZonaAttr}>
                        </div>

                        <div>
                            <label class="cob-ed-label">Forma geométrica</label>
                            <div class="cob-ed-btn-row">
                                <button type="button" class="cob-ed-btn-sm ${zAct.tipo === 'POLIGONO' ? 'active' : ''}" id="cob-btn-tipo-poli" data-testid="cob-editor-tipo-poligono" ${disZonaAttr}>📐 Polígono</button>
                                <button type="button" class="cob-ed-btn-sm ${zAct.tipo === 'RADIO' ? 'active' : ''}" id="cob-btn-tipo-radio" data-testid="cob-editor-tipo-radio" ${disZonaAttr}>⭕ Radio</button>
                            </div>
                        </div>

                        ${zAct.tipo === 'POLIGONO' ? `
                            <div class="cob-ed-btn-row">
                                <button type="button" class="cob-ed-btn-sm" id="cob-btn-molde" data-testid="cob-editor-molde" ${disZonaAttr}>⭕ Molde 1 km</button>
                                <button type="button" class="cob-ed-btn-sm" id="cob-btn-undo" data-testid="cob-editor-undo" ${bloqueado || state.undoStack.length === 0 ? 'disabled' : ''}>↩ Deshacer</button>
                                <button type="button" class="cob-ed-btn-sm" id="cob-btn-limpiar" data-testid="cob-editor-limpiar" ${disZonaAttr}>🗑 Limpiar</button>
                            </div>
                            <div style="font-size:0.72rem; color:#64748b; font-weight:700; line-height:1.35;">
                                Vértices: <strong>${(zAct.poligono || []).length}</strong> / ${Helper.MAX_VERTICES}. Arrastrá las esquinas hasta las calles límite o mové la zona completa desde <strong>✥</strong>.
                            </div>
                        ` : `
                            <div>
                                <label class="cob-ed-label">Radio desde el centro: <strong>${Helper.formatearDistanciaHumana(zAct.radio_metros)}</strong></label>
                                <input type="range" id="cob-inp-radio" data-testid="cob-editor-radio-range" min="300" max="15000" step="100" value="${Number(zAct.radio_metros || 1200)}" style="width:100%;" ${disZonaAttr}>
                            </div>
                            <button type="button" class="cob-ed-btn-sm" id="cob-btn-convertir-poli" data-testid="cob-editor-convertir-poli" ${disZonaAttr}>📐 Convertir este radio en polígono editable</button>
                        `}
                    </div>
                `;
            }

            const corCountAct = corLista.filter(c => c.activa && c.geometria_valida).length;
            side.innerHTML = `
                ${bloqueado ? `
                    <div style="padding:9px 11px; border-radius:10px; background:#fef2f2; border:1px solid #fecaca; color:#991b1b; font-size:0.78rem; font-weight:800;">
                        🔒 La edición de esta zona fue bloqueada por Administración LAMDA.
                    </div>
                ` : ''}

                <div class="cob-ed-card">
                    <label class="cob-ed-switch">
                        <input type="checkbox" id="cob-chk-activo" data-testid="cob-editor-activo" ${state.cfg.activo ? 'checked' : ''} ${disAttr}>
                        <span>Activar límite geográfico de reparto</span>
                    </label>
                    <label class="cob-ed-switch" style="margin-top:8px; font-size:0.78rem; color:#475569;">
                        <input type="checkbox" id="cob-chk-coord-activo" data-testid="cob-editor-coord-activo" ${state.cfg.coordinacion_fuera_zona?.activo ? 'checked' : ''} ${disAttr}>
                        <span>Permitir pedidos fuera de zona a coordinar (con pago bloqueado hasta aprobar)</span>
                    </label>
                    ${state.cfg.coordinacion_fuera_zona?.activo ? `
                        <div style="margin-top:8px; display:flex; align-items:center; gap:8px;">
                            <label class="cob-ed-label" style="margin:0; flex:1;">Radio máximo de coordinación (km):</label>
                            <input type="number" id="cob-inp-coord-radio-km" data-testid="cob-editor-coord-radio-km" class="cob-ed-input" min="1" max="100" step="1"
                              style="width:76px;" value="${Math.round(Number(state.cfg.coordinacion_fuera_zona?.radio_max_metros || 25000) / 1000)}" ${disAttr}>
                        </div>
                    ` : ''}
                    ${modoAdmin ? `
                        <label class="cob-ed-switch" style="margin-top:8px; font-size:0.78rem; color:#475569;">
                            <input type="checkbox" id="cob-chk-bloq-gestor" data-testid="cob-editor-bloquear-gestor" ${state.cfg.bloquear_edicion_gestor ? 'checked' : ''}>
                            <span>🔒 Bloquear edición al Gestor</span>
                        </label>
                    ` : ''}
                </div>

                <div class="cob-ed-tabs">
                    <button type="button" class="cob-ed-tab ${state.tab === 'base' ? 'active-base' : ''}" id="cob-btn-tab-base" data-testid="cob-editor-tab-base">
                        🟢 Zona Base
                    </button>
                    <button type="button" class="cob-ed-tab ${state.tab === 'corredores' ? 'active-cor' : ''}" id="cob-btn-tab-corredores" data-testid="cob-editor-tab-corredores">
                        🛣️ Rutas${corCountAct > 0 ? ` (${corCountAct})` : ''}
                    </button>
                    <button type="button" class="cob-ed-tab ${state.tab === 'extendida' ? 'active-ext' : ''}" id="cob-btn-tab-ext" data-testid="cob-editor-tab-ext">
                        🟡 2° Anillo
                    </button>
                </div>

                ${panelTabHtml}

                ${(!isExt && !isCor) ? `
                    <div class="cob-ed-card">
                        <label class="cob-ed-label">Aviso personalizado fuera de zona (opcional)</label>
                        <input type="text" id="cob-inp-msg-fuera" class="cob-ed-input" maxlength="240" placeholder="Ej: Repartimos sin cargo solo dentro de Barrio El Paraíso." value="${esc(state.cfg.mensaje_fuera_zona || '')}" ${disAttr}>
                    </div>
                ` : ''}

                <div class="cob-ed-card">
                    <label class="cob-ed-label">🔎 Probar una dirección</label>
                    <div style="display:flex; gap:6px;">
                        <input type="text" id="cob-inp-test-dir" data-testid="cob-editor-test-input" class="cob-ed-input" placeholder="Ej: Diag 74 2540, La Plata" value="${esc(state.testPin?.query || '')}">
                        <button type="button" class="cob-ed-btn-sm" id="cob-btn-test-dir" data-testid="cob-editor-test-btn" style="flex-shrink:0; background:#0f172a; color:#ffffff; border-color:#0f172a;">Probar</button>
                    </div>
                    ${testHtml}
                </div>
            `;

            // Enlazar eventos comunes
            const chkAct = document.getElementById('cob-chk-activo');
            if (chkAct) chkAct.onchange = () => {
                const marcado = Boolean(chkAct.checked);
                state.cfg.activo = marcado;
                state.desactivadoManual = !marcado;
                if (document.getElementById('cob-ed-status-msg')?.dataset?.tone === 'error') setStatus('');
                recalcularTodo();
                renderSideControls();
            };
            const chkBloq = document.getElementById('cob-chk-bloq-gestor');
            if (chkBloq) chkBloq.onchange = () => { state.cfg.bloquear_edicion_gestor = Boolean(chkBloq.checked); };
            const chkCoord = document.getElementById('cob-chk-coord-activo');
            if (chkCoord) chkCoord.onchange = () => {
                if (!state.cfg.coordinacion_fuera_zona) {
                    state.cfg.coordinacion_fuera_zona = { activo: false, radio_max_metros: 25000 };
                }
                state.cfg.coordinacion_fuera_zona.activo = Boolean(chkCoord.checked);
                recalcularTodo();
                if (state.testPin) { revaluarTestPin(); renderMapPills(); }
                renderSideControls();
            };
            const inpCoordKm = document.getElementById('cob-inp-coord-radio-km');
            if (inpCoordKm) inpCoordKm.oninput = () => {
                if (!state.cfg.coordinacion_fuera_zona) {
                    state.cfg.coordinacion_fuera_zona = { activo: true, radio_max_metros: 25000 };
                }
                const km = Math.max(1, Math.min(100, Number(inpCoordKm.value || 25)));
                state.cfg.coordinacion_fuera_zona.radio_max_metros = Math.round(km * 1000);
                if (state.testPin) { revaluarTestPin(); renderMapPills(); }
            };

            document.getElementById('cob-btn-tab-base').onclick = () => {
                state.tab = 'base';
                state.selectedIdx = null;
                renderCapasMapa();
                encuadrarVistaZona('activa');
                renderMidpoints();
                renderSideControls();
            };
            document.getElementById('cob-btn-tab-corredores').onclick = () => {
                state.tab = 'corredores';
                state.selectedIdx = null;
                renderCapasMapa();
                encuadrarVistaZona('activa');
                renderMidpoints();
                renderSideControls();
            };
            document.getElementById('cob-btn-tab-ext').onclick = () => {
                state.tab = 'extendida';
                state.selectedIdx = null;
                renderCapasMapa();
                encuadrarVistaZona('activa');
                renderMidpoints();
                renderSideControls();
            };

            const btnUndo = document.getElementById('cob-btn-undo');
            if (btnUndo) btnUndo.onclick = () => {
                const snap = state.undoStack.pop();
                if (!snap) return;
                state.cfg.zona_base = snap.zona_base;
                state.cfg.zona_extendida = snap.zona_extendida;
                state.cfg.corredores_ruta = snap.corredores_ruta || [];
                state.tab = snap.tab;
                state.corredorIdx = snap.corredorIdx || 0;
                state.selectedIdx = null;
                recalcularTodo();
                renderCapasMapa();
                renderSideControls();
            };

            if (isCor) {
                const btnAddCor = document.getElementById('cob-btn-add-corredor');
                if (btnAddCor) btnAddCor.onclick = () => {
                    if ((state.cfg.corredores_ruta || []).length >= Helper.MAX_CORREDORES) return;
                    pushUndo();
                    const nIdx = state.cfg.corredores_ruta.length;
                    state.cfg.corredores_ruta.push(Helper.normalizarCorredorRuta({
                        id: `cor_${Date.now().toString(36)}`,
                        activa: true,
                        nombre: `Ruta de paso ${nIdx + 1}`,
                        waypoints: [],
                        ancho_metros: Helper.DEFAULT_ANCHO_CORREDOR_M,
                        tarifa_modo: 'BASE'
                    }, nIdx));
                    state.corredorIdx = nIdx;
                    state.selectedIdx = null;
                    if (!state.cfg.activo) state.cfg.activo = true;
                    recalcularTodo();
                    renderCapasMapa();
                    renderSideControls();
                };
                document.querySelectorAll('#cob-corredores-pills [data-cor-idx]').forEach(btn => {
                    btn.onclick = () => {
                        state.corredorIdx = Number(btn.getAttribute('data-cor-idx') || 0);
                        state.selectedIdx = null;
                        renderCapasMapa();
                        encuadrarVistaZona('activa');
                        renderMidpoints();
                        renderSideControls();
                    };
                });
                const chkCorAct = document.getElementById('cob-chk-cor-activa');
                if (chkCorAct && corAct) chkCorAct.onchange = () => {
                    corAct.activa = Boolean(chkCorAct.checked);
                    if (corAct.activa && !state.cfg.activo) state.cfg.activo = true;
                    recalcularTodo();
                    renderCapasMapa();
                    renderSideControls();
                };
                const inpCorNom = document.getElementById('cob-inp-cor-nombre');
                if (inpCorNom && corAct) inpCorNom.oninput = () => {
                    corAct.nombre = inpCorNom.value.slice(0, 80);
                };
                const aplicarAnchoCorredor = (metrosVal) => {
                    if (!corAct) return;
                    corAct.ancho_metros = Helper.clampAnchoCorredorMetros(metrosVal, 300);
                    const lblA = document.getElementById('cob-lbl-cor-ancho');
                    if (lblA) lblA.textContent = Helper.formatearDistanciaHumana(corAct.ancho_metros);
                    if (state.activeCorridorBuffer && (corAct.waypoints || []).length >= 2) {
                        const buf = Geo.generarPoligonoBufferDeCamino(corAct.waypoints, corAct.ancho_metros);
                        if (buf.length >= 3) state.activeCorridorBuffer.setLatLngs(buf.map(x => [x.lat, x.lng]));
                    }
                    if (state.testPin) revaluarTestPin();
                };
                const inpCorAncho = document.getElementById('cob-inp-cor-ancho');
                if (inpCorAncho) {
                    inpCorAncho.oninput = () => aplicarAnchoCorredor(inpCorAncho.value);
                    inpCorAncho.onchange = () => {
                        limpiarErrorSiExiste();
                        recalcularTodo();
                        autoActivarSiCorresponde();
                        renderSideControls();
                    };
                }
                document.querySelectorAll('[data-cor-ancho-preset]').forEach(btn => {
                    btn.onclick = () => {
                        aplicarAnchoCorredor(Number(btn.getAttribute('data-cor-ancho-preset') || 300));
                        limpiarErrorSiExiste();
                        recalcularTodo();
                        autoActivarSiCorresponde();
                        renderSideControls();
                    };
                });
                const btnTBase = document.getElementById('cob-btn-cor-tarifa-base');
                if (btnTBase && corAct) btnTBase.onclick = () => {
                    corAct.tarifa_modo = 'BASE';
                    corAct.cargo = 0;
                    corAct.bonificado_desde_monto = null;
                    recalcularTodo();
                    renderSideControls();
                };
                const btnTCargo = document.getElementById('cob-btn-cor-tarifa-cargo');
                if (btnTCargo && corAct) btnTCargo.onclick = () => {
                    corAct.tarifa_modo = 'CARGO_PROPIO';
                    recalcularTodo();
                    renderSideControls();
                };
                const inpCorCargo = document.getElementById('cob-inp-cor-cargo');
                if (inpCorCargo && corAct) inpCorCargo.oninput = () => {
                    corAct.cargo = Math.max(0, Number(inpCorCargo.value || 0));
                    if (state.testPin) revaluarTestPin();
                };
                const inpCorBonif = document.getElementById('cob-inp-cor-bonif');
                if (inpCorBonif && corAct) inpCorBonif.oninput = () => {
                    const v = Number(inpCorBonif.value || 0);
                    corAct.bonificado_desde_monto = v > 0 ? v : null;
                    if (state.testPin) revaluarTestPin();
                };
                const btnCorLimpiar = document.getElementById('cob-btn-cor-limpiar');
                if (btnCorLimpiar && corAct) btnCorLimpiar.onclick = () => {
                    pushUndo();
                    corAct.waypoints = [];
                    state.selectedIdx = null;
                    recalcularTodo();
                    renderCapasMapa();
                    renderSideControls();
                };
                const btnCorEliminar = document.getElementById('cob-btn-cor-eliminar');
                if (btnCorEliminar && corAct) btnCorEliminar.onclick = () => {
                    pushUndo();
                    state.cfg.corredores_ruta.splice(state.corredorIdx, 1);
                    state.corredorIdx = Math.max(0, state.corredorIdx - 1);
                    state.selectedIdx = null;
                    recalcularTodo();
                    renderCapasMapa();
                    renderSideControls();
                };
            } else {
                const chkExt = document.getElementById('cob-chk-ext-activa');
                if (chkExt) chkExt.onchange = () => {
                    state.cfg.zona_extendida.activa = Boolean(chkExt.checked);
                    if (chkExt.checked && !state.cfg.activo) state.cfg.activo = true;
                    recalcularTodo();
                    renderCapasMapa();
                    renderSideControls();
                };
                const inpExtCargo = document.getElementById('cob-inp-ext-cargo');
                if (inpExtCargo) inpExtCargo.oninput = () => {
                    state.cfg.zona_extendida.cargo = Math.max(0, Number(inpExtCargo.value || 0));
                    if (state.testPin) { revaluarTestPin(); renderMapPills(); }
                };
                const inpExtBonif = document.getElementById('cob-inp-ext-bonif');
                if (inpExtBonif) inpExtBonif.oninput = () => {
                    const v = Number(inpExtBonif.value || 0);
                    state.cfg.zona_extendida.bonificado_desde_monto = v > 0 ? v : null;
                };
                const inpNom = document.getElementById('cob-inp-nombre');
                if (inpNom) inpNom.oninput = () => {
                    obtenerZonaActiva().nombre = inpNom.value.slice(0, 80);
                };
                const inpMsgFuera = document.getElementById('cob-inp-msg-fuera');
                if (inpMsgFuera) inpMsgFuera.oninput = () => {
                    state.cfg.mensaje_fuera_zona = inpMsgFuera.value.slice(0, 240);
                };
                document.getElementById('cob-btn-tipo-poli').onclick = () => {
                    const z = obtenerZonaActiva();
                    if (z.tipo === 'POLIGONO') return;
                    pushUndo();
                    z.tipo = 'POLIGONO';
                    if (!Array.isArray(z.poligono) || z.poligono.length < 3) {
                        const c = z.centro || obtenerCentroDefaultNodo();
                        z.poligono = Helper.crearPoligonoMoldeCircular(c.lat, c.lng, z.radio_metros || (isExt ? 3000 : 1000), 8);
                    }
                    limpiarErrorSiExiste();
                    recalcularTodo();
                    if (!isExt) autoActivarSiCorresponde();
                    renderCapasMapa();
                    encuadrarVistaZona('activa');
                    renderMidpoints();
                    renderSideControls();
                };
                document.getElementById('cob-btn-tipo-radio').onclick = () => {
                    const z = obtenerZonaActiva();
                    if (z.tipo === 'RADIO') return;
                    pushUndo();
                    z.tipo = 'RADIO';
                    if (!z.centro) z.centro = obtenerCentroDefaultNodo();
                    recalcularTodo();
                    if (!isExt) autoActivarSiCorresponde();
                    renderCapasMapa();
                    encuadrarVistaZona('activa');
                    renderSideControls();
                };
                const btnMolde = document.getElementById('cob-btn-molde');
                if (btnMolde) btnMolde.onclick = () => {
                    const z = obtenerZonaActiva();
                    pushUndo();
                    const c = (Geo.normalizarPunto(z.centro)) || obtenerCentroDefaultNodo();
                    z.poligono = Helper.crearPoligonoMoldeCircular(c.lat, c.lng, isExt ? 2500 : 1000, 8);
                    state.selectedIdx = null;
                    recalcularTodo();
                    if (!isExt) autoActivarSiCorresponde();
                    renderCapasMapa();
                    encuadrarVistaZona('activa');
                    renderMidpoints();
                    renderSideControls();
                };
                const btnLimpiar = document.getElementById('cob-btn-limpiar');
                if (btnLimpiar) btnLimpiar.onclick = () => {
                    const z = obtenerZonaActiva();
                    pushUndo();
                    z.poligono = [];
                    state.selectedIdx = null;
                    recalcularTodo();
                    renderCapasMapa();
                    renderSideControls();
                };
                const inpRadio = document.getElementById('cob-inp-radio');
                if (inpRadio) {
                    inpRadio.oninput = () => {
                        const z = obtenerZonaActiva();
                        z.radio_metros = Helper.clampRadioMetros(inpRadio.value, 1200);
                        state.activeCircleLayer?.setRadius(Number(z.radio_metros));
                        const lbl = inpRadio.previousElementSibling?.querySelector('strong');
                        if (lbl) lbl.textContent = Helper.formatearDistanciaHumana(z.radio_metros);
                    };
                    inpRadio.onchange = () => {
                        recalcularTodo();
                        if (!isExt) autoActivarSiCorresponde();
                        renderCapasMapa();
                        renderSideControls();
                    };
                }
                const btnConv = document.getElementById('cob-btn-convertir-poli');
                if (btnConv) btnConv.onclick = () => {
                    const z = obtenerZonaActiva();
                    pushUndo();
                    const c = z.centro || obtenerCentroDefaultNodo();
                    z.poligono = Helper.crearPoligonoMoldeCircular(c.lat, c.lng, z.radio_metros || 1200, 10);
                    z.tipo = 'POLIGONO';
                    recalcularTodo();
                    if (!isExt) autoActivarSiCorresponde();
                    renderCapasMapa();
                    encuadrarVistaZona('activa');
                    renderMidpoints();
                    renderSideControls();
                };
            }

            const btnTest = document.getElementById('cob-btn-test-dir');
            if (btnTest) {
                btnTest.onclick = async () => {
                    const qEl = document.getElementById('cob-inp-test-dir');
                    const q = String(qEl?.value || '').trim();
                    if (!q) return;
                    setStatus('Buscando dirección en el mapa...');
                    try {
                        const sep = geocoderUrl.includes('?') ? '&' : '?';
                        const r = await fetchFn(`${geocoderUrl}${sep}q=${encodeURIComponent(q)}`);
                        const d = await r.json().catch(() => ({}));
                        const prim = Array.isArray(d?.resultados) ? d.resultados[0] : (d?.resultado || null);
                        if (!prim || !Number.isFinite(Number(prim.lat))) {
                            setStatus('No encontramos esa dirección para probar.', 'error');
                            return;
                        }
                        state.testPin = {
                            query: q,
                            lat: Number(prim.lat),
                            lng: Number(prim.lng),
                            label: String(prim.direccion_formateada || prim.display_name || q),
                            evalRes: null
                        };
                        revaluarTestPin();
                        state.map.setView([state.testPin.lat, state.testPin.lng], 14);
                        renderCapasMapa();
                        renderSideControls();
                        setStatus('');
                    } catch (_) {
                        setStatus('Error de comunicación al geocodificar la dirección.', 'error');
                    }
                };
            }
        }

        let cerrado = false;
        function inicializarMapa() {
            const cBase = obtenerCentroDefaultNodo();
            const map = L.map('cob-ed-leaflet-map', {
                zoomControl: true,
                zoomAnimation: false,
                fadeAnimation: false,
                markerZoomAnimation: false
            }).setView([cBase.lat, cBase.lng], 15);
            L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
                attribution: '© OpenStreetMap',
                maxZoom: 19
            }).addTo(map);

            state.layersExt = L.layerGroup().addTo(map);
            state.layersCorredores = L.layerGroup().addTo(map);
            state.layersBase = L.layerGroup().addTo(map);
            state.layersHandles = L.layerGroup().addTo(map);
            state.layersMidpoints = L.layerGroup().addTo(map);
            state.layersTest = L.layerGroup().addTo(map);
            state.map = map;

            map.on('zoomend', () => {
                if (!cerrado && !state.isDragging) renderMidpoints();
            });

            map.on('click', (ev) => {
                if (bloqueado || !ev?.latlng) return;
                if (state.isDragging || (Date.now() - state.lastDragEndAt) < 180) return;

                if (state.tab === 'corredores') {
                    const corAct = asegurarCorredorInicial();
                    if (!corAct) return;
                    if (!corAct.activa) corAct.activa = true;
                    if ((corAct.waypoints || []).length >= Helper.MAX_WAYPOINTS_CORREDOR) {
                        setStatus(`Máximo de ${Helper.MAX_WAYPOINTS_CORREDOR} puntos en esta ruta.`, 'error');
                        return;
                    }
                    pushUndo();
                    corAct.waypoints = corAct.waypoints || [];
                    corAct.waypoints.push({
                        lat: Number(ev.latlng.lat.toFixed(6)),
                        lng: Number(ev.latlng.lng.toFixed(6))
                    });
                    state.selectedIdx = corAct.waypoints.length - 1;
                    if (document.getElementById('cob-ed-status-msg')?.dataset?.tone === 'error') setStatus('');
                    recalcularTodo();
                    autoActivarSiCorresponde();
                    renderCapasMapa();
                    renderSideControls();
                    return;
                }

                const zAct = obtenerZonaActiva();
                if (state.tab === 'extendida' && !zAct.activa) return;
                if (zAct.tipo === 'POLIGONO') {
                    if ((zAct.poligono || []).length >= Helper.MAX_VERTICES) {
                        setStatus(`Máximo de ${Helper.MAX_VERTICES} vértices alcanzado.`, 'error');
                        return;
                    }
                    pushUndo();
                    zAct.poligono = zAct.poligono || [];
                    zAct.poligono.push({
                        lat: Number(ev.latlng.lat.toFixed(6)),
                        lng: Number(ev.latlng.lng.toFixed(6))
                    });
                    state.selectedIdx = zAct.poligono.length - 1;
                    if (document.getElementById('cob-ed-status-msg')?.dataset?.tone === 'error') setStatus('');
                    recalcularTodo();
                    if (state.tab === 'base') autoActivarSiCorresponde();
                    renderCapasMapa();
                    renderSideControls();
                } else if (zAct.tipo === 'RADIO') {
                    pushUndo();
                    zAct.centro = {
                        lat: Number(ev.latlng.lat.toFixed(6)),
                        lng: Number(ev.latlng.lng.toFixed(6))
                    };
                    if (document.getElementById('cob-ed-status-msg')?.dataset?.tone === 'error') setStatus('');
                    recalcularTodo();
                    if (state.tab === 'base') autoActivarSiCorresponde();
                    renderCapasMapa();
                    renderSideControls();
                }
            });

            renderCapasMapa();
            const aplicarEncuadreInicial = () => {
                if (cerrado || !state.map) return;
                try { map.invalidateSize(); } catch (_) {}
                encuadrarVistaZona('inicial');
                renderMidpoints();
            };
            if (typeof root.requestAnimationFrame === 'function') {
                root.requestAnimationFrame(() => aplicarEncuadreInicial());
            }
            setTimeout(aplicarEncuadreInicial, 160);
        }

        function cerrarModal() {
            cerrado = true;
            try {
                if (state.map) {
                    state.map.stop();
                    state.map.off();
                    state.map.remove();
                }
            } catch (_) {}
            state.map = null;
            overlay.remove();
        }
        overlay._cleanup = () => {
            cerrado = true;
            try {
                if (state.map) {
                    state.map.stop();
                    state.map.off();
                    state.map.remove();
                }
            } catch (_) {}
            state.map = null;
        };

        document.getElementById('cob-ed-btn-close').onclick = cerrarModal;
        document.getElementById('cob-ed-btn-cancelar').onclick = cerrarModal;
        const btnTogglePill = document.getElementById('cob-ed-btn-toggle-activo');
        if (btnTogglePill) {
            btnTogglePill.onclick = () => {
                if (bloqueado || state.guardando) return;
                const nuevoEstado = !state.cfg.activo;
                state.cfg.activo = nuevoEstado;
                state.desactivadoManual = !nuevoEstado;
                if (document.getElementById('cob-ed-status-msg')?.dataset?.tone === 'error') setStatus('');
                recalcularTodo();
                renderCapasMapa();
                renderSideControls();
            };
        }
        document.getElementById('cob-ed-btn-guardar').onclick = async () => {
            if (bloqueado || state.guardando) return;
            const val = Helper.validarConfigEnvioBarrialParaGuardar(state.cfg, nodoInfo);
            if (!val.ok) {
                setStatus(val.error || 'Revisá la geometría antes de guardar.', 'error');
                return;
            }
            state.guardando = true;
            const btnSave = document.getElementById('cob-ed-btn-guardar');
            if (btnSave) { btnSave.disabled = true; btnSave.textContent = 'Guardando...'; }
            setStatus('Guardando zona de cobertura...');
            try {
                const ok = typeof opts.onSave === 'function' ? await opts.onSave(val.config) : true;
                if (ok !== false) {
                    cerrarModal();
                } else {
                    setStatus('No se pudo guardar la zona.', 'error');
                }
            } catch (e) {
                setStatus(e?.message || 'Error al guardar la zona de cobertura.', 'error');
            } finally {
                state.guardando = false;
                if (btnSave) { btnSave.disabled = false; btnSave.textContent = '💾 Guardar zona'; }
            }
        };

        renderSideControls();
        inicializarMapa();
        overlay._editorState = state;
    }

    root.CoberturaBarrialEditor = {
        openModal
    };
}(typeof globalThis !== 'undefined' ? globalThis : this));
