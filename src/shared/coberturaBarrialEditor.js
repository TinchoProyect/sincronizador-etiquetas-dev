(function (root) {
    'use strict';

    /**
     * Editor Visual Compartido de Zona de Cobertura Barrial (`CoberturaBarrial v1`).
     * Reutilizado de forma idéntica en `/gestor` (móvil/desktop) y `/centro-nodos` (desktop).
     * Requiere `window.L`, `window.GeoPoligonoHelper` y `window.CoberturaBarrialHelper`.
     */

    const STYLE_ID = 'cob-barrial-editor-styles';
    const OVERLAY_ID = 'cob-barrial-editor-overlay';
    const MAX_UNDO = 25;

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
                max-width: 1020px;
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
                grid-template-columns: 360px 1fr;
                flex: 1;
                min-height: 0;
                overflow: hidden;
            }
            .cob-ed-side {
                padding: 14px;
                border-right: 1px solid #e2e8f0;
                overflow-y: auto;
                background: #ffffff;
                display: flex;
                flex-direction: column;
                gap: 11px;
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
            .cob-ed-pill-del {
                background: #dc2626;
                color: #ffffff;
                border: 2px solid #ffffff;
                padding: 6px 12px;
                border-radius: 999px;
                font-size: 0.76rem;
                font-weight: 900;
                cursor: pointer;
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
                font-size: 0.84rem;
                font-weight: 800;
                color: #0f172a;
            }
            .cob-ed-switch input { width: 18px; height: 18px; accent-color: #16a34a; cursor: pointer; }
            .cob-ed-tabs {
                display: grid;
                grid-template-columns: 1fr 1fr;
                gap: 6px;
            }
            .cob-ed-tab {
                padding: 8px 8px;
                border-radius: 9px;
                border: 1.5px solid #cbd5e1;
                background: #ffffff;
                color: #334155;
                font-size: 0.77rem;
                font-weight: 900;
                cursor: pointer;
                font-family: inherit;
                text-align: center;
            }
            .cob-ed-tab.active-base { border-color: #16a34a; background: #f0fdf4; color: #166534; }
            .cob-ed-tab.active-ext { border-color: #d97706; background: #fffbeb; color: #92400e; }
            .cob-ed-label {
                display: block;
                font-size: 0.74rem;
                font-weight: 800;
                color: #475569;
                margin-bottom: 4px;
            }
            .cob-ed-input {
                width: 100%;
                padding: 8px 10px;
                border-radius: 8px;
                border: 1px solid #cbd5e1;
                font-size: 0.84rem;
                font-weight: 700;
                font-family: inherit;
                background: #ffffff;
                color: #0f172a;
            }
            .cob-ed-btn-row { display: flex; flex-wrap: wrap; gap: 6px; }
            .cob-ed-btn-sm {
                padding: 7px 10px;
                border-radius: 8px;
                border: 1px solid #cbd5e1;
                background: #ffffff;
                color: #0f172a;
                font-size: 0.76rem;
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
                width: 28px;
                height: 28px;
                border-radius: 999px;
                background: #ffffff;
                border: 3px solid var(--cob-v-color, #16a34a);
                box-shadow: 0 2px 8px rgba(0, 0, 0, 0.32);
                display: flex;
                align-items: center;
                justify-content: center;
                font-size: 0.68rem;
                font-weight: 900;
                color: #0f172a;
            }
            .cob-ed-vertex.selected {
                background: #dc2626;
                border-color: #ffffff;
                color: #ffffff;
                transform: scale(1.12);
            }
            .cob-ed-midpoint {
                width: 18px;
                height: 18px;
                border-radius: 999px;
                background: #ffffff;
                border: 2px solid #0284c7;
                color: #0284c7;
                font-size: 12px;
                font-weight: 900;
                line-height: 14px;
                text-align: center;
                box-shadow: 0 1px 4px rgba(0, 0, 0, 0.25);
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
                    grid-template-rows: 260px 1fr;
                    overflow-y: auto;
                }
                .cob-ed-map-pane { order: 1; min-height: 250px; height: 260px; }
                #cob-ed-leaflet-map { min-height: 250px; height: 260px; }
                .cob-ed-side { order: 2; border-right: none; border-top: 1px solid #e2e8f0; overflow-y: visible; }
                .cob-ed-foot { padding: 10px 12px; }
                .cob-ed-btn-primary { width: 100%; }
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
            tab: 'base', // 'base' | 'extendida'
            selectedIdx: null,
            undoStack: [],
            testPin: null, // { lat, lng, label, evalRes }
            map: null,
            layersBase: null,
            layersExt: null,
            layersHandles: null,
            layersTest: null,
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
                        <div class="cob-ed-sub">${esc(nodoInfo.nombre_marca || nodoInfo.slug || 'Nodo')} · Polígono o radio exacto sobre el mapa</div>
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
                    <div id="cob-ed-status-msg" style="font-size:0.78rem; font-weight:800; color:#475569; flex:1; min-width:180px;"></div>
                    <div style="display:flex; gap:8px; align-items:center;">
                        <button type="button" class="cob-ed-btn-sm" id="cob-ed-btn-cancelar">Cancelar</button>
                        <button type="button" class="cob-ed-btn-primary" id="cob-ed-btn-guardar" data-testid="cob-editor-guardar" ${bloqueado ? 'disabled' : ''}>
                            💾 Guardar zona
                        </button>
                    </div>
                </div>
            </div>
        `;

        document.body.appendChild(overlay);

        function obtenerZonaActiva() {
            return state.tab === 'extendida' ? state.cfg.zona_extendida : state.cfg.zona_base;
        }

        function pushUndo() {
            const z = obtenerZonaActiva();
            state.undoStack.push({
                tab: state.tab,
                tipo: z.tipo,
                poligono: clonar(z.poligono || []),
                centro: clonar(z.centro || null),
                radio_metros: z.radio_metros
            });
            if (state.undoStack.length > MAX_UNDO) state.undoStack.shift();
        }

        function recalcularZonaActiva() {
            const z = obtenerZonaActiva();
            const norm = Helper.normalizarZonaGeografica(z, {
                esExtendida: state.tab === 'extendida',
                barrioNombre: nodoInfo.barrio_zona || '',
                centroFallback: state.cfg.zona_base.centro || { lat: nodoInfo.latitud || -35.002103, lng: nodoInfo.longitud || -58.005906 }
            });
            if (state.tab === 'extendida') {
                state.cfg.zona_extendida = norm;
            } else {
                state.cfg.zona_base = norm;
            }
            if (state.testPin) {
                revaluarTestPin();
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

        function renderMapPills() {
            const box = document.getElementById('cob-ed-map-top-pills');
            if (!box) return;
            const z = obtenerZonaActiva();
            const isExt = state.tab === 'extendida';
            const hints = [];
            if (bloqueado) {
                hints.push('<span class="cob-ed-pill-hint">🔒 Solo lectura (administrado por LAMDA)</span>');
            } else if (isExt && !z.activa) {
                hints.push('<span class="cob-ed-pill-hint">Activá el 2° anillo en el panel para editarlo</span>');
            } else if (z.tipo === 'POLIGONO') {
                const n = (z.poligono || []).length;
                hints.push(`<span class="cob-ed-pill-hint">${n < 3 ? `Tocá el mapa para marcar vértices (${n}/3 mín.)` : `${n} vértices · Tocá o arrastrá esquinas`}</span>`);
                if (state.selectedIdx !== null && n > 3) {
                    hints.push(`<button type="button" class="cob-ed-pill-del" id="cob-ed-btn-del-sel" data-testid="cob-editor-quitar-vertice">🗑 Quitar esquina #${state.selectedIdx + 1}</button>`);
                }
            } else {
                hints.push(`<span class="cob-ed-pill-hint">Arrastrá el centro · Radio ${Helper.formatearDistanciaHumana(z.radio_metros)}</span>`);
            }
            box.innerHTML = hints.join('');
            const btnDel = document.getElementById('cob-ed-btn-del-sel');
            if (btnDel) {
                btnDel.onclick = () => {
                    const zona = obtenerZonaActiva();
                    if (!Array.isArray(zona.poligono) || zona.poligono.length <= 3 || state.selectedIdx === null) return;
                    pushUndo();
                    zona.poligono.splice(state.selectedIdx, 1);
                    state.selectedIdx = null;
                    recalcularZonaActiva();
                    renderCapasMapa();
                    renderSideControls();
                };
            }
        }

        function renderCapasMapa() {
            if (!state.map) return;
            state.layersBase.clearLayers();
            state.layersExt.clearLayers();
            state.layersHandles.clearLayers();
            state.layersTest.clearLayers();

            // 1. Dibujar Zona Extendida debajo si está activa
            const ze = state.cfg.zona_extendida;
            if (ze.activa) {
                const opFillExt = state.tab === 'extendida' ? 0.18 : 0.08;
                if (ze.tipo === 'POLIGONO' && (ze.poligono || []).length >= 3) {
                    L.polygon(ze.poligono.map(p => [p.lat, p.lng]), {
                        color: ze.color || '#f59e0b',
                        weight: state.tab === 'extendida' ? 3 : 2,
                        dashArray: '6,5',
                        fillColor: ze.color || '#f59e0b',
                        fillOpacity: opFillExt,
                        interactive: false
                    }).addTo(state.layersExt);
                } else if (ze.tipo === 'RADIO' && ze.centro) {
                    L.circle([ze.centro.lat, ze.centro.lng], {
                        radius: Number(ze.radio_metros || 3500),
                        color: ze.color || '#f59e0b',
                        weight: state.tab === 'extendida' ? 3 : 2,
                        dashArray: '6,5',
                        fillColor: ze.color || '#f59e0b',
                        fillOpacity: opFillExt,
                        interactive: false
                    }).addTo(state.layersExt);
                }
            }

            // 2. Dibujar Zona Base
            const zb = state.cfg.zona_base;
            const opFillBase = state.tab === 'base' ? 0.22 : 0.1;
            if (zb.tipo === 'POLIGONO') {
                const pts = zb.poligono || [];
                if (pts.length >= 3) {
                    L.polygon(pts.map(p => [p.lat, p.lng]), {
                        color: zb.color || '#16a34a',
                        weight: state.tab === 'base' ? 3 : 2,
                        fillColor: zb.color || '#16a34a',
                        fillOpacity: opFillBase,
                        interactive: false
                    }).addTo(state.layersBase);
                } else if (pts.length === 2) {
                    L.polyline(pts.map(p => [p.lat, p.lng]), {
                        color: zb.color || '#16a34a',
                        weight: 2.5,
                        dashArray: '5,4',
                        interactive: false
                    }).addTo(state.layersBase);
                }
            } else if (zb.tipo === 'RADIO' && zb.centro) {
                L.circle([zb.centro.lat, zb.centro.lng], {
                    radius: Number(zb.radio_metros || 1200),
                    color: zb.color || '#16a34a',
                    weight: state.tab === 'base' ? 3 : 2,
                    fillColor: zb.color || '#16a34a',
                    fillOpacity: opFillBase,
                    interactive: false
                }).addTo(state.layersBase);
            }

            // 3. Handles de edición de la zona activa
            const zAct = obtenerZonaActiva();
            const editable = !bloqueado && (state.tab === 'base' || zAct.activa);
            if (editable) {
                if (zAct.tipo === 'POLIGONO') {
                    const pts = zAct.poligono || [];
                    const vColor = state.tab === 'extendida' ? '#d97706' : '#16a34a';
                    if (pts.length >= 3) {
                        for (let i = 0; i < pts.length; i++) {
                            const pA = pts[i];
                            const pB = pts[(i + 1) % pts.length];
                            const midLat = Number(((pA.lat + pB.lat) / 2).toFixed(6));
                            const midLng = Number(((pA.lng + pB.lng) / 2).toFixed(6));
                            const insertIdx = i + 1;
                            const midM = L.marker([midLat, midLng], {
                                draggable: true,
                                icon: L.divIcon({
                                    className: '',
                                    html: '<div class="cob-ed-midpoint" title="Tocar o arrastrar para sumar esquina">+</div>',
                                    iconSize: [18, 18],
                                    iconAnchor: [9, 9]
                                })
                            });
                            let dragged = false;
                            midM.on('dragstart', () => {
                                dragged = true;
                                pushUndo();
                                const ll = midM.getLatLng();
                                zAct.poligono.splice(insertIdx, 0, { lat: Number(ll.lat.toFixed(6)), lng: Number(ll.lng.toFixed(6)) });
                            });
                            midM.on('drag', () => {
                                const ll = midM.getLatLng();
                                zAct.poligono[insertIdx] = { lat: Number(ll.lat.toFixed(6)), lng: Number(ll.lng.toFixed(6)) };
                                recalcularZonaActiva();
                            });
                            midM.on('dragend', () => {
                                recalcularZonaActiva();
                                state.selectedIdx = insertIdx;
                                renderCapasMapa();
                                renderSideControls();
                            });
                            midM.on('click', (ev) => {
                                L.DomEvent.stopPropagation(ev);
                                if (dragged) return;
                                if ((zAct.poligono || []).length >= Helper.MAX_VERTICES) return;
                                pushUndo();
                                zAct.poligono.splice(insertIdx, 0, { lat: midLat, lng: midLng });
                                state.selectedIdx = insertIdx;
                                recalcularZonaActiva();
                                renderCapasMapa();
                                renderSideControls();
                            });
                            midM.addTo(state.layersHandles);
                        }
                    }

                    pts.forEach((p, idx) => {
                        const isSel = state.selectedIdx === idx;
                        const vm = L.marker([p.lat, p.lng], {
                            draggable: true,
                            icon: L.divIcon({
                                className: '',
                                html: `<div class="cob-ed-vertex ${isSel ? 'selected' : ''}" style="--cob-v-color:${vColor};">${idx + 1}</div>`,
                                iconSize: [28, 28],
                                iconAnchor: [14, 14]
                            })
                        });
                        vm.on('dragstart', () => { pushUndo(); });
                        vm.on('drag', () => {
                            const ll = vm.getLatLng();
                            zAct.poligono[idx] = { lat: Number(ll.lat.toFixed(6)), lng: Number(ll.lng.toFixed(6)) };
                            recalcularZonaActiva();
                        });
                        vm.on('dragend', () => {
                            recalcularZonaActiva();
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
                            if (zAct.poligono.length <= 3) return;
                            pushUndo();
                            zAct.poligono.splice(idx, 1);
                            state.selectedIdx = null;
                            recalcularZonaActiva();
                            renderCapasMapa();
                            renderSideControls();
                        });
                        vm.addTo(state.layersHandles);
                    });
                } else if (zAct.tipo === 'RADIO' && zAct.centro) {
                    const cm = L.marker([zAct.centro.lat, zAct.centro.lng], {
                        draggable: true,
                        icon: L.divIcon({
                            className: '',
                            html: `<div class="cob-ed-vertex" style="--cob-v-color:${state.tab === 'extendida' ? '#d97706' : '#16a34a'};">⌖</div>`,
                            iconSize: [28, 28],
                            iconAnchor: [14, 14]
                        })
                    });
                    cm.on('dragstart', () => { pushUndo(); });
                    cm.on('drag', () => {
                        const ll = cm.getLatLng();
                        zAct.centro = { lat: Number(ll.lat.toFixed(6)), lng: Number(ll.lng.toFixed(6)) };
                        recalcularZonaActiva();
                    });
                    cm.on('dragend', () => {
                        recalcularZonaActiva();
                        renderCapasMapa();
                        renderSideControls();
                    });
                    cm.addTo(state.layersHandles);
                }
            }

            // 4. Pin de prueba de dirección
            if (state.testPin) {
                const ev = state.testPin.evalRes;
                const colPin = ev?.estado === 'EN_ZONA_BASE' ? '#16a34a' : (ev?.estado === 'EN_ZONA_EXTENDIDA' ? '#d97706' : '#dc2626');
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
            el.style.color = tone === 'error' ? '#b91c1c' : (tone === 'ok' ? '#15803d' : '#475569');
            el.textContent = txt || '';
        }

        function renderSideControls() {
            const side = document.getElementById('cob-ed-side-controls');
            if (!side) return;
            const zAct = obtenerZonaActiva();
            const isExt = state.tab === 'extendida';
            const disAttr = bloqueado ? 'disabled' : '';
            const disZonaAttr = (bloqueado || (isExt && !zAct.activa)) ? 'disabled' : '';

            let testHtml = '';
            if (state.testPin && state.testPin.evalRes) {
                const ev = state.testPin.evalRes;
                const distTxt = ev.distancia_centro_metros ? ` (${Helper.formatearDistanciaHumana(ev.distancia_centro_metros)} del centro)` : '';
                if (ev.estado === 'EN_ZONA_BASE') {
                    testHtml = `<div data-testid="cob-editor-test-result" style="margin-top:6px; padding:7px 9px; border-radius:8px; background:#dcfce7; color:#166534; font-size:0.77rem; font-weight:800;">🟢 Dentro de ${esc(ev.zona_nombre)} · Tarifa base${distTxt}</div>`;
                } else if (ev.estado === 'EN_ZONA_EXTENDIDA') {
                    testHtml = `<div data-testid="cob-editor-test-result" style="margin-top:6px; padding:7px 9px; border-radius:8px; background:#fef3c7; color:#92400e; font-size:0.77rem; font-weight:800;">🟡 2° Anillo (${esc(ev.zona_nombre)}) · +$${Math.round(ev.cargo_efectivo).toLocaleString('es-AR')}${distTxt}</div>`;
                } else if (ev.estado === 'SIN_RESTRICCION') {
                    testHtml = `<div data-testid="cob-editor-test-result" style="margin-top:6px; padding:7px 9px; border-radius:8px; background:#e0f2fe; color:#075985; font-size:0.77rem; font-weight:800;">ℹ️ Sin límite activo · Entrega abierta${distTxt}</div>`;
                } else {
                    testHtml = `<div data-testid="cob-editor-test-result" style="margin-top:6px; padding:7px 9px; border-radius:8px; background:#fee2e2; color:#991b1b; font-size:0.77rem; font-weight:800;">🔴 Fuera de zona · Envío barrial bloqueado${distTxt}</div>`;
                }
            }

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
                    <button type="button" class="cob-ed-tab ${state.tab === 'extendida' ? 'active-ext' : ''}" id="cob-btn-tab-ext" data-testid="cob-editor-tab-ext">
                        🟡 2° Anillo (+Cargo)
                    </button>
                </div>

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
                        <div style="font-size:0.73rem; color:#64748b; font-weight:700; line-height:1.35;">
                            Vértices: <strong>${(zAct.poligono || []).length}</strong> / ${Helper.MAX_VERTICES}. Tocá el mapa o usá el molde y arrastrá las esquinas hasta las calles límite.
                        </div>
                    ` : `
                        <div>
                            <label class="cob-ed-label">Radio desde el centro: <strong>${Helper.formatearDistanciaHumana(zAct.radio_metros)}</strong></label>
                            <input type="range" id="cob-inp-radio" data-testid="cob-editor-radio-range" min="300" max="15000" step="100" value="${Number(zAct.radio_metros || 1200)}" style="width:100%;" ${disZonaAttr}>
                        </div>
                        <button type="button" class="cob-ed-btn-sm" id="cob-btn-convertir-poli" data-testid="cob-editor-convertir-poli" ${disZonaAttr}>📐 Convertir este radio en polígono editable</button>
                    `}
                </div>

                ${!isExt ? `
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

            // Enlazar eventos de controles
            const chkAct = document.getElementById('cob-chk-activo');
            if (chkAct) chkAct.onchange = () => {
                state.cfg.activo = Boolean(chkAct.checked);
                if (state.testPin) revaluarTestPin();
                renderSideControls();
            };
            const chkBloq = document.getElementById('cob-chk-bloq-gestor');
            if (chkBloq) chkBloq.onchange = () => { state.cfg.bloquear_edicion_gestor = Boolean(chkBloq.checked); };
            document.getElementById('cob-btn-tab-base').onclick = () => {
                state.tab = 'base';
                state.selectedIdx = null;
                renderCapasMapa();
                renderSideControls();
            };
            document.getElementById('cob-btn-tab-ext').onclick = () => {
                state.tab = 'extendida';
                state.selectedIdx = null;
                renderCapasMapa();
                renderSideControls();
            };
            const chkExt = document.getElementById('cob-chk-ext-activa');
            if (chkExt) chkExt.onchange = () => {
                state.cfg.zona_extendida.activa = Boolean(chkExt.checked);
                if (chkExt.checked && !state.cfg.activo) state.cfg.activo = true;
                recalcularZonaActiva();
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
                    const c = z.centro || state.cfg.zona_base.centro || { lat: nodoInfo.latitud || -35.002103, lng: nodoInfo.longitud || -58.005906 };
                    z.poligono = Helper.crearPoligonoMoldeCircular(c.lat, c.lng, z.radio_metros || (isExt ? 3000 : 1000), 8);
                }
                recalcularZonaActiva();
                renderCapasMapa();
                renderSideControls();
            };
            document.getElementById('cob-btn-tipo-radio').onclick = () => {
                const z = obtenerZonaActiva();
                if (z.tipo === 'RADIO') return;
                pushUndo();
                z.tipo = 'RADIO';
                if (!z.centro) {
                    z.centro = { lat: Number(nodoInfo.latitud) || -35.002103, lng: Number(nodoInfo.longitud) || -58.005906 };
                }
                recalcularZonaActiva();
                renderCapasMapa();
                renderSideControls();
            };
            const btnMolde = document.getElementById('cob-btn-molde');
            if (btnMolde) btnMolde.onclick = () => {
                const z = obtenerZonaActiva();
                pushUndo();
                const c = z.centro || state.map.getCenter();
                z.poligono = Helper.crearPoligonoMoldeCircular(c.lat, c.lng, isExt ? 2500 : 1000, 8);
                state.selectedIdx = null;
                if (!isExt) state.cfg.activo = true;
                recalcularZonaActiva();
                renderCapasMapa();
                renderSideControls();
            };
            const btnUndo = document.getElementById('cob-btn-undo');
            if (btnUndo) btnUndo.onclick = () => {
                const snap = state.undoStack.pop();
                if (!snap) return;
                const target = snap.tab === 'extendida' ? state.cfg.zona_extendida : state.cfg.zona_base;
                target.tipo = snap.tipo;
                target.poligono = snap.poligono;
                target.centro = snap.centro;
                target.radio_metros = snap.radio_metros;
                state.tab = snap.tab;
                state.selectedIdx = null;
                recalcularZonaActiva();
                renderCapasMapa();
                renderSideControls();
            };
            const btnLimpiar = document.getElementById('cob-btn-limpiar');
            if (btnLimpiar) btnLimpiar.onclick = () => {
                const z = obtenerZonaActiva();
                pushUndo();
                z.poligono = [];
                state.selectedIdx = null;
                recalcularZonaActiva();
                renderCapasMapa();
                renderSideControls();
            };
            const inpRadio = document.getElementById('cob-inp-radio');
            if (inpRadio) inpRadio.oninput = () => {
                const z = obtenerZonaActiva();
                z.radio_metros = Helper.clampRadioMetros(inpRadio.value, 1200);
                recalcularZonaActiva();
                renderCapasMapa();
                const lbl = inpRadio.previousElementSibling?.querySelector('strong');
                if (lbl) lbl.textContent = Helper.formatearDistanciaHumana(z.radio_metros);
            };
            const btnConv = document.getElementById('cob-btn-convertir-poli');
            if (btnConv) btnConv.onclick = () => {
                const z = obtenerZonaActiva();
                pushUndo();
                const c = z.centro || { lat: nodoInfo.latitud || -35.002103, lng: nodoInfo.longitud || -58.005906 };
                z.poligono = Helper.crearPoligonoMoldeCircular(c.lat, c.lng, z.radio_metros || 1200, 10);
                z.tipo = 'POLIGONO';
                recalcularZonaActiva();
                renderCapasMapa();
                renderSideControls();
            };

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
            const cBase = state.cfg.zona_base.centro || {
                lat: Number(nodoInfo.latitud) || -35.002103,
                lng: Number(nodoInfo.longitud) || -58.005906
            };
            const map = L.map('cob-ed-leaflet-map', {
                zoomControl: true,
                zoomAnimation: false,
                fadeAnimation: false,
                markerZoomAnimation: false
            }).setView([cBase.lat, cBase.lng], 14);
            L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
                attribution: '© OpenStreetMap',
                maxZoom: 19
            }).addTo(map);

            state.layersExt = L.layerGroup().addTo(map);
            state.layersBase = L.layerGroup().addTo(map);
            state.layersHandles = L.layerGroup().addTo(map);
            state.layersTest = L.layerGroup().addTo(map);
            state.map = map;

            // Ajustar vista si ya hay polígono guardado
            if (state.cfg.zona_base.geometria_valida) {
                try {
                    if (state.cfg.zona_base.tipo === 'POLIGONO' && state.cfg.zona_base.poligono.length >= 3) {
                        const bounds = L.polygon(state.cfg.zona_base.poligono.map(p => [p.lat, p.lng])).getBounds();
                        if (bounds.isValid()) map.fitBounds(bounds, { padding: [24, 24], maxZoom: 15 });
                    }
                } catch (_) {}
            }

            map.on('click', (ev) => {
                if (bloqueado || !ev?.latlng) return;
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
                    recalcularZonaActiva();
                    renderCapasMapa();
                    renderSideControls();
                } else if (zAct.tipo === 'RADIO') {
                    pushUndo();
                    zAct.centro = {
                        lat: Number(ev.latlng.lat.toFixed(6)),
                        lng: Number(ev.latlng.lng.toFixed(6))
                    };
                    recalcularZonaActiva();
                    renderCapasMapa();
                    renderSideControls();
                }
            });

            renderCapasMapa();
            setTimeout(() => {
                if (cerrado || !state.map) return;
                try { map.invalidateSize(); } catch (_) {}
            }, 180);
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
    }

    root.CoberturaBarrialEditor = {
        openModal
    };
}(typeof globalThis !== 'undefined' ? globalThis : this));
