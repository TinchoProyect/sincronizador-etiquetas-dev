(function () {
    'use strict';

    const API_BASE = '/api/logistica/rutas-maestras';
    const Geo = window.GeoPoligonoHelper;
    const Cal = window.RutasMaestrasCalendarioHelper;

    const LA_PLATA_CENTER = [-34.9186, -57.9545];
    const MAX_UNDO = 25;

    const HINTS_MODO = {
        EDIT: 'Modo Editar: arrastrá cualquier vértice blanco, clic o arrastrá un "+" para sumar vértice, clic derecho (o Shift+clic) sobre un vértice para borrarlo.',
        DRAW: 'Modo Dibujar libre: clic izquierdo agrega vértices · Clic en el 1.° vértice verde, doble clic o Enter cierra el polígono · Esc cancela.',
        CORRIDOR: 'Modo Corredor: clic izquierdo agrega puntos de recorrido (ej. 19 y 40 → Ensenada → Berisso → Av. 72), clic derecho quita un punto. Luego tocá "⚡ Generar polígono".',
        SIMULATE: 'Modo Simulador: hacé clic en cualquier punto del mapa para verificar cobertura, cortes horarios y vista previa Marca Blanca del comprador.'
    };

    const state = {
        catalogos: { puntos_base: [], nodos_maestro: [], choferes: [], dias_semana: [] },
        rutasLista: [],
        rutaActual: null,
        zonaActualId: null,
        excepcionesTrabajo: [],
        poligonoTrabajo: [],
        waypointsTrabajo: [],
        drawPoints: [],
        undoStack: [],
        mode: 'EDIT',
        mostrarSuperpuestas: false,
        simuladorAbierto: false,
        dirtyRuta: false,
        dirtyZona: false,
        simPinLatLng: null,
        vecinoTimer: null
    };

    let map = null;
    let baseLayers = {};
    let activeBaseLayerKey = 'osm';
    let depoLayer = null;
    let overlaySuperpuestasLayer = null;
    let activePolygonLayer = null;
    let editHandlesLayer = null;
    let corridorLayer = null;
    let drawLayer = null;
    let rubberBandLine = null;
    let searchPinLayer = null;
    let simPinLayer = null;
    let confirmResolver = null;

    function $(id) {
        return document.getElementById(id);
    }

    function escapeHtml(str) {
        return String(str ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function toast(msg, tipo = 'info', ms = 3400) {
        const cont = $('rm-toast-container');
        if (!cont) return;
        const el = document.createElement('div');
        el.className = `rm-toast ${tipo === 'success' ? 'rm-toast-success' : tipo === 'warning' ? 'rm-toast-warning' : tipo === 'error' ? 'rm-toast-error' : ''}`;
        el.textContent = msg;
        cont.appendChild(el);
        setTimeout(() => {
            el.remove();
        }, ms);
    }

    function pedirConfirmacion(titulo, mensaje, textoAceptar = 'Continuar') {
        $('confirm-titulo').textContent = titulo;
        $('confirm-mensaje').textContent = mensaje;
        $('btn-confirm-aceptar').textContent = textoAceptar;
        $('modal-confirmar').classList.remove('hidden');
        return new Promise(resolve => {
            confirmResolver = resolve;
        });
    }

    function cerrarModalConfirmacion(respuesta) {
        $('modal-confirmar').classList.add('hidden');
        if (confirmResolver) {
            const fn = confirmResolver;
            confirmResolver = null;
            fn(Boolean(respuesta));
        }
    }

    async function apiFetch(subPath, options = {}) {
        const res = await fetch(`${API_BASE}${subPath}`, {
            headers: {
                'Content-Type': 'application/json',
                ...(options.headers || {})
            },
            ...options
        });
        const json = await res.json().catch(() => ({}));
        if (!res.ok || json.success === false) {
            throw new Error(json.error || `Error HTTP ${res.status}`);
        }
        return json;
    }

    function actualizarBadgeDirty() {
        const hay = state.dirtyRuta || state.dirtyZona;
        const badge = $('badge-dirty');
        if (badge) badge.classList.toggle('hidden', !hay);
    }

    function marcarDirtyRuta(val = true) {
        state.dirtyRuta = val;
        actualizarBadgeDirty();
    }

    function marcarDirtyZona(val = true) {
        state.dirtyZona = val;
        actualizarBadgeDirty();
    }

    async function verificarCambiosAntesDeSalir() {
        if (!state.dirtyRuta && !state.dirtyZona) return true;
        return pedirConfirmacion(
            'Cambios sin guardar',
            'Tenés modificaciones pendientes en la ruta o en su polígono. Si continuás sin guardar, se perderán esos cambios.',
            'Descartar cambios'
        );
    }

    // ----------------------------------------------------------------------
    // Mapa Leaflet y Capas
    // ----------------------------------------------------------------------
    function initMap() {
        map = L.map('map-rutas-maestras', {
            center: LA_PLATA_CENTER,
            zoom: 12,
            zoomControl: false
        });

        L.control.zoom({ position: 'bottomright' }).addTo(map);

        baseLayers = {
            osm: L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
                maxZoom: 19,
                attribution: '&copy; OpenStreetMap'
            }),
            carto: L.tileLayer('https://{s}.basemaps.cartocdn.com/light_all/{z}/{x}/{y}{r}.png', {
                maxZoom: 19,
                attribution: '&copy; OpenStreetMap &copy; CARTO'
            })
        };
        baseLayers.osm.addTo(map);

        depoLayer = L.layerGroup().addTo(map);
        overlaySuperpuestasLayer = L.layerGroup().addTo(map);
        activePolygonLayer = L.layerGroup().addTo(map);
        editHandlesLayer = L.layerGroup().addTo(map);
        corridorLayer = L.layerGroup().addTo(map);
        drawLayer = L.layerGroup().addTo(map);
        searchPinLayer = L.layerGroup().addTo(map);
        simPinLayer = L.layerGroup().addTo(map);

        map.on('mousemove', e => {
            const lbl = $('cursor-coords-label');
            if (lbl) lbl.textContent = `Lat/Lng: ${e.latlng.lat.toFixed(5)}, ${e.latlng.lng.toFixed(5)}`;
            if (state.mode === 'DRAW' && state.drawPoints.length > 0) {
                const ultimo = state.drawPoints[state.drawPoints.length - 1];
                const previewPts = [[ultimo.lat, ultimo.lng], [e.latlng.lat, e.latlng.lng]];
                if (state.drawPoints.length >= 2) {
                    previewPts.push([state.drawPoints[0].lat, state.drawPoints[0].lng]);
                }
                if (!rubberBandLine) {
                    rubberBandLine = L.polyline(previewPts, {
                        color: '#0284c7',
                        weight: 2,
                        dashArray: '6,6',
                        interactive: false
                    }).addTo(drawLayer);
                } else {
                    rubberBandLine.setLatLngs(previewPts);
                }
            }
        });

        map.on('click', e => manejarClickMapa(e));
        map.on('dblclick', e => {
            if (state.mode === 'DRAW' && state.drawPoints.length >= 3) {
                L.DomEvent.stop(e);
                cerrarPoligonoDibujoLibre();
            }
        });
    }

    function cambiarCapaBase(key) {
        if (!map || !baseLayers[key] || key === activeBaseLayerKey) return;
        map.removeLayer(baseLayers[activeBaseLayerKey]);
        baseLayers[key].addTo(map);
        activeBaseLayerKey = key;
    }

    function renderPuntosBaseEnMapa() {
        if (!depoLayer) return;
        depoLayer.clearLayers();
        if (!$('chk-mostrar-depo').checked) return;

        for (const pb of state.catalogos.puntos_base || []) {
            if (!Number.isFinite(Number(pb.latitud)) || !Number.isFinite(Number(pb.longitud))) continue;
            const icon = L.divIcon({
                className: '',
                html: `<div style="background:#0f172a;color:#f8fafc;border:2px solid #38bdf8;border-radius:8px;padding:2px 7px;font-size:11px;font-weight:700;white-space:nowrap;box-shadow:0 2px 8px rgba(0,0,0,0.35);">🏭 ${escapeHtml(pb.alias || pb.nombre)}</div>`,
                iconAnchor: [40, 14]
            });
            L.marker([Number(pb.latitud), Number(pb.longitud)], { icon, interactive: true })
                .bindPopup(`<strong>${escapeHtml(pb.nombre)}</strong><br>Base de salida (${Number(pb.latitud).toFixed(5)}, ${Number(pb.longitud).toFixed(5)})`)
                .addTo(depoLayer);
        }
    }

    function renderSuperpuestasEnMapa() {
        if (!overlaySuperpuestasLayer) return;
        overlaySuperpuestasLayer.clearLayers();
        if (!state.mostrarSuperpuestas) return;

        const actualId = state.rutaActual ? Number(state.rutaActual.id) : null;
        for (const ruta of state.rutasLista) {
            if (Number(ruta.id) === actualId) continue;
            const color = ruta.color || '#64748b';
            for (const z of (ruta.zonas || [])) {
                if (z.activo === false) continue;
                const poli = Geo.normalizarPoligono(z.poligono_json);
                if (poli.length < 3) continue;
                L.polygon(poli.map(p => [p.lat, p.lng]), {
                    color,
                    weight: 2,
                    dashArray: '6,5',
                    fillColor: color,
                    fillOpacity: 0.08,
                    interactive: true
                }).bindTooltip(
                    `<strong>${escapeHtml(ruta.nombre)}</strong><br>${escapeHtml(z.nombre)} · ${escapeHtml(ruta.dia_entrega_nombre || '')}`,
                    { sticky: true }
                ).addTo(overlaySuperpuestasLayer);
            }
        }
    }

    function actualizarCapaPoligonoEnVivo() {
        if (!activePolygonLayer) return;
        activePolygonLayer.clearLayers();
        const poli = state.poligonoTrabajo;
        const badge = $('badge-vertices-zona');
        if (badge) badge.textContent = `${poli.length} vértice${poli.length === 1 ? '' : 's'}`;

        if (poli.length < 3) return;
        const color = $('ruta-color')?.value || state.rutaActual?.color || '#0ea5e9';
        L.polygon(poli.map(p => [p.lat, p.lng]), {
            color,
            weight: 3,
            fillColor: color,
            fillOpacity: state.mode === 'DRAW' ? 0.08 : 0.22,
            interactive: false
        }).addTo(activePolygonLayer);
    }

    function empujarUndo() {
        const snapshot = state.poligonoTrabajo.map(p => ({ lat: p.lat, lng: p.lng }));
        state.undoStack.push(snapshot);
        if (state.undoStack.length > MAX_UNDO) {
            state.undoStack.shift();
        }
        actualizarBotonUndo();
    }

    function actualizarBotonUndo() {
        const btn = $('btn-undo-poli');
        if (btn) btn.disabled = state.undoStack.length === 0;
    }

    function deshacerPoligono() {
        if (state.undoStack.length === 0) return;
        state.poligonoTrabajo = state.undoStack.pop();
        actualizarBotonUndo();
        marcarDirtyZona(true);
        actualizarCapaPoligonoEnVivo();
        reconstruirHandlesEdicion();
        toast('Cambio de vértice deshecho', 'info', 1800);
    }

    function reconstruirHandlesEdicion() {
        if (!editHandlesLayer) return;
        editHandlesLayer.clearLayers();
        if (state.mode !== 'EDIT' || state.poligonoTrabajo.length < 3) return;

        const color = $('ruta-color')?.value || state.rutaActual?.color || '#0284c7';
        const pts = state.poligonoTrabajo;

        // 1. Puntos medios (+) en cada arista: clic o arrastre inserta vértice
        for (let i = 0; i < pts.length; i++) {
            const pA = pts[i];
            const pB = pts[(i + 1) % pts.length];
            const midLat = Number(((pA.lat + pB.lat) / 2).toFixed(6));
            const midLng = Number(((pA.lng + pB.lng) / 2).toFixed(6));

            const midMarker = L.marker([midLat, midLng], {
                draggable: true,
                icon: L.divIcon({
                    className: '',
                    html: '<div class="rm-midpoint-handle" title="Clic o arrastrar para agregar vértice">+</div>',
                    iconSize: [14, 14],
                    iconAnchor: [7, 7]
                })
            });

            let dragged = false;
            const insertIdx = i + 1;

            midMarker.on('dragstart', () => {
                dragged = true;
                empujarUndo();
                const ll = midMarker.getLatLng();
                state.poligonoTrabajo.splice(insertIdx, 0, {
                    lat: Number(ll.lat.toFixed(6)),
                    lng: Number(ll.lng.toFixed(6))
                });
            });
            midMarker.on('drag', () => {
                const ll = midMarker.getLatLng();
                state.poligonoTrabajo[insertIdx] = {
                    lat: Number(ll.lat.toFixed(6)),
                    lng: Number(ll.lng.toFixed(6))
                };
                actualizarCapaPoligonoEnVivo();
            });
            midMarker.on('dragend', () => {
                marcarDirtyZona(true);
                reconstruirHandlesEdicion();
            });
            midMarker.on('click', ev => {
                L.DomEvent.stopPropagation(ev);
                if (dragged) return;
                empujarUndo();
                state.poligonoTrabajo.splice(insertIdx, 0, { lat: midLat, lng: midLng });
                marcarDirtyZona(true);
                actualizarCapaPoligonoEnVivo();
                reconstruirHandlesEdicion();
            });

            midMarker.addTo(editHandlesLayer);
        }

        // 2. Vértices reales arrastrables (clic derecho o Shift+clic elimina)
        pts.forEach((p, idx) => {
            const marker = L.marker([p.lat, p.lng], {
                draggable: true,
                icon: L.divIcon({
                    className: '',
                    html: `<div class="rm-vertex-handle" style="--rm-handle-color:${escapeHtml(color)};" title="Vértice ${idx + 1}: arrastrar para mover · clic derecho para borrar"></div>`,
                    iconSize: [14, 14],
                    iconAnchor: [7, 7]
                })
            });

            marker.on('dragstart', () => {
                empujarUndo();
            });
            marker.on('drag', () => {
                const ll = marker.getLatLng();
                state.poligonoTrabajo[idx] = {
                    lat: Number(ll.lat.toFixed(6)),
                    lng: Number(ll.lng.toFixed(6))
                };
                actualizarCapaPoligonoEnVivo();
            });
            marker.on('dragend', () => {
                marcarDirtyZona(true);
                reconstruirHandlesEdicion();
            });

            const intentarBorrarVertice = ev => {
                L.DomEvent.stop(ev);
                if (state.poligonoTrabajo.length <= 3) {
                    toast('Un polígono necesita al menos 3 vértices.', 'warning');
                    return;
                }
                empujarUndo();
                state.poligonoTrabajo.splice(idx, 1);
                marcarDirtyZona(true);
                actualizarCapaPoligonoEnVivo();
                reconstruirHandlesEdicion();
            };

            marker.on('contextmenu', intentarBorrarVertice);
            marker.on('click', ev => {
                L.DomEvent.stopPropagation(ev);
                if (ev.originalEvent && ev.originalEvent.shiftKey) {
                    intentarBorrarVertice(ev);
                }
            });

            marker.addTo(editHandlesLayer);
        });
    }

    function renderCorridorLayer() {
        if (!corridorLayer) return;
        corridorLayer.clearLayers();
        const badge = $('badge-waypoints-count');
        if (badge) badge.textContent = `${state.waypointsTrabajo.length} pts`;

        if (state.mode !== 'CORRIDOR' || state.waypointsTrabajo.length === 0) return;

        if (state.waypointsTrabajo.length >= 2) {
            L.polyline(state.waypointsTrabajo.map(p => [p.lat, p.lng]), {
                color: '#0f172a',
                weight: 3,
                dashArray: '7,6',
                interactive: false
            }).addTo(corridorLayer);
        }

        state.waypointsTrabajo.forEach((wp, idx) => {
            const marker = L.marker([wp.lat, wp.lng], {
                draggable: true,
                icon: L.divIcon({
                    className: '',
                    html: `<div class="rm-waypoint-handle" title="Waypoint ${idx + 1}: arrastrar o clic derecho para quitar">${idx + 1}</div>`,
                    iconSize: [22, 22],
                    iconAnchor: [11, 11]
                })
            });

            marker.on('drag', () => {
                const ll = marker.getLatLng();
                state.waypointsTrabajo[idx] = {
                    lat: Number(ll.lat.toFixed(6)),
                    lng: Number(ll.lng.toFixed(6))
                };
                const lineCoords = state.waypointsTrabajo.map(p => [p.lat, p.lng]);
                corridorLayer.eachLayer(l => {
                    if (l instanceof L.Polyline && !(l instanceof L.Polygon)) l.setLatLngs(lineCoords);
                });
            });
            marker.on('dragend', () => {
                marcarDirtyZona(true);
            });
            marker.on('contextmenu', ev => {
                L.DomEvent.stop(ev);
                state.waypointsTrabajo.splice(idx, 1);
                marcarDirtyZona(true);
                renderCorridorLayer();
            });

            marker.addTo(corridorLayer);
        });
    }

    function renderDrawLayer() {
        if (!drawLayer) return;
        drawLayer.clearLayers();
        rubberBandLine = null;
        if (state.mode !== 'DRAW' || state.drawPoints.length === 0) return;

        if (state.drawPoints.length >= 2) {
            L.polyline(state.drawPoints.map(p => [p.lat, p.lng]), {
                color: '#0284c7',
                weight: 3,
                interactive: false
            }).addTo(drawLayer);
        }

        state.drawPoints.forEach((pt, idx) => {
            const esPrimeroCerrable = idx === 0 && state.drawPoints.length >= 3;
            const m = L.marker([pt.lat, pt.lng], {
                icon: L.divIcon({
                    className: '',
                    html: `<div class="rm-draw-vertex-handle ${esPrimeroCerrable ? 'close-ready' : ''}" title="${esPrimeroCerrable ? 'Clic para cerrar polígono' : `Punto ${idx + 1}`}">${idx + 1}</div>`,
                    iconSize: [esPrimeroCerrable ? 20 : 16, esPrimeroCerrable ? 20 : 16],
                    iconAnchor: [esPrimeroCerrable ? 10 : 8, esPrimeroCerrable ? 10 : 8]
                })
            });
            if (esPrimeroCerrable) {
                m.on('click', ev => {
                    L.DomEvent.stopPropagation(ev);
                    cerrarPoligonoDibujoLibre();
                });
            } else {
                m.on('click', ev => L.DomEvent.stopPropagation(ev));
            }
            m.addTo(drawLayer);
        });
    }

    function cerrarPoligonoDibujoLibre() {
        if (state.drawPoints.length < 3) {
            toast('Necesitás al menos 3 vértices para cerrar un polígono.', 'warning');
            return;
        }
        empujarUndo();
        state.poligonoTrabajo = Geo.normalizarPoligono(state.drawPoints);
        state.drawPoints = [];
        marcarDirtyZona(true);
        setMapMode('EDIT');
        toast(`Polígono trazado con ${state.poligonoTrabajo.length} vértices. Ya podés retocarlo.`, 'success');
    }

    function manejarClickMapa(e) {
        const lat = Number(e.latlng.lat.toFixed(6));
        const lng = Number(e.latlng.lng.toFixed(6));

        if (state.mode === 'DRAW') {
            state.drawPoints.push({ lat, lng });
            renderDrawLayer();
            return;
        }
        if (state.mode === 'CORRIDOR') {
            state.waypointsTrabajo.push({ lat, lng });
            marcarDirtyZona(true);
            renderCorridorLayer();
            return;
        }
        if (state.mode === 'SIMULATE') {
            ejecutarSimulacionPunto(lat, lng);
        }
    }

    function setMapMode(newMode) {
        state.mode = newMode;
        document.querySelectorAll('.rm-mode-btn').forEach(btn => {
            btn.classList.toggle('active', btn.dataset.mode === newMode);
        });
        const hint = $('map-hint-banner');
        if (hint) hint.textContent = HINTS_MODO[newMode] || '';

        if (map) {
            if (newMode === 'DRAW') map.doubleClickZoom.disable();
            else map.doubleClickZoom.enable();
            map.getContainer().style.cursor = (newMode === 'EDIT') ? '' : 'crosshair';
        }

        if (newMode === 'DRAW') {
            state.drawPoints = [];
        }
        if (newMode === 'SIMULATE') {
            abrirSimulador(true);
        }

        actualizarCapaPoligonoEnVivo();
        reconstruirHandlesEdicion();
        renderCorridorLayer();
        renderDrawLayer();
    }

    function centrarMapaEnPoligono() {
        if (!map) return;
        const pts = state.poligonoTrabajo.length >= 3
            ? state.poligonoTrabajo
            : state.waypointsTrabajo;
        if (pts.length >= 2) {
            const bounds = L.latLngBounds(pts.map(p => [p.lat, p.lng]));
            map.fitBounds(bounds, { padding: [45, 45], maxZoom: 15 });
        } else {
            map.setView(LA_PLATA_CENTER, 12);
        }
    }

    // ----------------------------------------------------------------------
    // Simplificación Ramer-Douglas-Peucker
    // ----------------------------------------------------------------------
    function distanciaPerpendicularIso(p, a, b, cosLat) {
        const px = p.lng * cosLat, py = p.lat;
        const ax = a.lng * cosLat, ay = a.lat;
        const bx = b.lng * cosLat, by = b.lat;
        const dx = bx - ax;
        const dy = by - ay;
        const len2 = dx * dx + dy * dy;
        if (len2 <= 1e-18) return Math.hypot(px - ax, py - ay);
        return Math.abs((px - ax) * dy - (py - ay) * dx) / Math.sqrt(len2);
    }

    function rdpRecursivo(pts, tol, cosLat) {
        if (pts.length <= 2) return pts;
        let maxDist = 0;
        let maxIdx = 0;
        const inicio = pts[0];
        const fin = pts[pts.length - 1];
        for (let i = 1; i < pts.length - 1; i++) {
            const d = distanciaPerpendicularIso(pts[i], inicio, fin, cosLat);
            if (d > maxDist) {
                maxDist = d;
                maxIdx = i;
            }
        }
        if (maxDist > tol) {
            const izq = rdpRecursivo(pts.slice(0, maxIdx + 1), tol, cosLat);
            const der = rdpRecursivo(pts.slice(maxIdx), tol, cosLat);
            return izq.slice(0, -1).concat(der);
        }
        return [inicio, fin];
    }

    function simplificarPoligonoActivo() {
        const pts = state.poligonoTrabajo;
        if (pts.length <= 6) {
            toast('El polígono ya tiene pocos vértices.', 'info');
            return;
        }
        const latMedia = pts.reduce((a, p) => a + p.lat, 0) / pts.length;
        const cosLat = Math.max(0.2, Math.cos((latMedia * Math.PI) / 180));
        const tol = pts.length > 40 ? 0.0012 : 0.00055; // ~130m vs ~60m

        // Dividir por la mitad para preservar polígono cerrado sin colapsar inicio/fin
        const mitad = Math.floor(pts.length / 2);
        const arco1 = rdpRecursivo(pts.slice(0, mitad + 1), tol, cosLat);
        const arco2 = rdpRecursivo(pts.slice(mitad).concat([pts[0]]), tol, cosLat);
        const simplificado = Geo.normalizarPoligono(arco1.slice(0, -1).concat(arco2.slice(0, -1)));

        if (simplificado.length < 3 || simplificado.length >= pts.length) {
            toast('No se redujeron vértices manteniendo la silueta.', 'info');
            return;
        }

        empujarUndo();
        const antes = pts.length;
        state.poligonoTrabajo = simplificado;
        marcarDirtyZona(true);
        actualizarCapaPoligonoEnVivo();
        reconstruirHandlesEdicion();
        toast(`Polígono simplificado de ${antes} a ${simplificado.length} vértices (Ctrl+Z para deshacer).`, 'success');
    }

    function generarPoligonoDesdeCorredor() {
        if (state.waypointsTrabajo.length < 2) {
            toast('Marcá al menos 2 waypoints en el mapa para generar el corredor.', 'warning');
            setMapMode('CORRIDOR');
            return;
        }
        const ancho = Math.max(50, Math.round(Number($('zona-ancho-corredor').value) || 900));
        const generado = Geo.generarPoligonoBufferDeCamino(state.waypointsTrabajo, ancho);
        if (generado.length < 3) {
            toast('No se pudo generar el polígono con esos waypoints.', 'error');
            return;
        }
        empujarUndo();
        state.poligonoTrabajo = generado;
        marcarDirtyZona(true);
        setMapMode('EDIT');
        centrarMapaEnPoligono();
        toast(`Corredor generado (${generado.length} vértices, ${ancho} m). Podés retocarlo con el mouse.`, 'success');
    }

    // ----------------------------------------------------------------------
    // Carga y Render de Datos
    // ----------------------------------------------------------------------
    async function cargarTodo({ seleccionarRutaId = null, seleccionarZonaId = null } = {}) {
        const [catRes, listRes] = await Promise.all([
            apiFetch('/catalogos'),
            apiFetch('/?incluir_inactivas=true&incluir_zonas=true')
        ]);

        state.catalogos = catRes.data;
        state.rutasLista = listRes.data || [];

        poblarSelectsCatalogos();
        poblarSelectorRutasHeader();
        renderPuntosBaseEnMapa();
        renderSuperpuestasEnMapa();

        const targetId = seleccionarRutaId
            || (state.rutaActual ? state.rutaActual.id : null)
            || (state.rutasLista.find(r => r.codigo === 'RUTA_JUEVES_LP')?.id)
            || (state.rutasLista[0]?.id);

        if (targetId) {
            await seleccionarRuta(targetId, { zonaIdPreferida: seleccionarZonaId, omitirCheckDirty: true });
        }
    }

    function poblarSelectsCatalogos() {
        const dias = state.catalogos.dias_semana || [];
        const optDias = dias.map(d => `<option value="${d.id}">${escapeHtml(d.nombre)} (${d.id})</option>`).join('');

        $('ruta-dia-entrega').innerHTML = optDias;
        $('ruta-cierre-dia').innerHTML = optDias;
        $('new-ruta-dia').innerHTML = optDias;
        $('new-ruta-cierre-dia').innerHTML = optDias;
        $('new-ruta-dia').value = '4';
        $('new-ruta-cierre-dia').value = '3';

        $('nodo-cierre-dia').innerHTML = `<option value="">Heredar ruta</option>${optDias}`;

        const pbs = state.catalogos.puntos_base || [];
        $('ruta-punto-base').innerHTML = `<option value="">Sin especificar</option>` +
            pbs.map(p => `<option value="${p.id}">${escapeHtml(p.nombre)} (${escapeHtml(p.alias || p.id)})</option>`).join('');

        const chs = state.catalogos.choferes || [];
        $('ruta-chofer').innerHTML = `<option value="">Sin chofer fijo</option>` +
            chs.map(c => `<option value="${c.id}">${escapeHtml(c.nombre_completo)}</option>`).join('');

        const nodos = state.catalogos.nodos_maestro || [];
        const optNodos = nodos.map(n => `<option value="${n.id}">${escapeHtml(n.nombre_marca)} (${escapeHtml(n.slug)})</option>`).join('');
        $('nodo-select').innerHTML = optNodos || `<option value="">Sin nodos activos</option>`;
        $('vecino-filtro-nodo').innerHTML = `<option value="">Todos los nodos</option>${optNodos}`;

        $('sim-alcance').innerHTML = `<option value="GLOBAL">Todas las rutas maestras activas</option>` +
            nodos.map(n => `<option value="NODO:${n.id}">Vista Comprador: ${escapeHtml(n.nombre_marca)}</option>`).join('');
    }

    function poblarSelectorRutasHeader() {
        const sel = $('select-ruta-activa');
        if (!state.rutasLista.length) {
            sel.innerHTML = '<option value="">Sin rutas maestras creadas</option>';
            return;
        }
        sel.innerHTML = state.rutasLista.map(r => {
            const tagInactiva = r.activo ? '' : ' [ARCHIVADA]';
            const tarifaTag = Number(r.tarifa_neta_default || 0) === 0 ? 'Sin cargo' : `$${Number(r.tarifa_neta_default)}`;
            return `<option value="${r.id}">${escapeHtml(r.nombre)} (${escapeHtml(r.dia_entrega_nombre || '')} · ${tarifaTag})${tagInactiva}</option>`;
        }).join('');
        if (state.rutaActual) {
            sel.value = String(state.rutaActual.id);
        }
    }

    async function seleccionarRuta(rutaId, { zonaIdPreferida = null, omitirCheckDirty = false } = {}) {
        if (!omitirCheckDirty && !(await verificarCambiosAntesDeSalir())) {
            if (state.rutaActual) $('select-ruta-activa').value = String(state.rutaActual.id);
            return;
        }

        const res = await apiFetch(`/${rutaId}`);
        state.rutaActual = res.data;
        state.excepcionesTrabajo = Array.isArray(res.data.excepciones_calendario)
            ? res.data.excepciones_calendario.map(x => ({ ...x }))
            : [];
        state.dirtyRuta = false;
        state.dirtyZona = false;
        state.undoStack = [];
        actualizarBotonUndo();
        actualizarBadgeDirty();

        $('select-ruta-activa').value = String(res.data.id);
        poblarFormularioRuta(res.data);
        renderListaZonas(res.data.zonas || []);
        renderNodosVinculados(res.data.nodos || []);
        renderAsignacionesVecinos(res.data.asignaciones_vecinos || []);
        renderExcepciones();

        const zonas = res.data.zonas || [];
        const zonaTarget = (zonaIdPreferida ? zonas.find(z => Number(z.id) === Number(zonaIdPreferida)) : null) || zonas[0] || null;
        if (zonaTarget) {
            cargarZonaEnEditor(zonaTarget, { omitirCheck: true });
        } else {
            iniciarNuevaZonaVacia({ omitirCheck: true });
        }

        renderSuperpuestasEnMapa();
        centrarMapaEnPoligono();
        buscarVecinos();
    }

    function poblarFormularioRuta(r) {
        $('ruta-activo').checked = r.activo !== false;
        $('ruta-nombre').value = r.nombre || '';
        $('ruta-codigo').value = r.codigo || '';
        $('ruta-descripcion').value = r.descripcion || '';
        $('ruta-color').value = r.color || '#0ea5e9';
        marcarColorSwatch(r.color || '#0ea5e9');
        $('ruta-dia-entrega').value = String(r.dia_semana_entrega ?? 4);
        $('ruta-franja').value = r.franja_horaria_entrega || '';
        $('ruta-cierre-dia').value = String(r.cierre_dia_semana ?? 3);
        $('ruta-cierre-hora').value = r.cierre_hora || '10:00';
        $('ruta-tarifa').value = Number(r.tarifa_neta_default ?? 0);
        $('ruta-envio-gratis').value = Number(r.envio_gratis_desde_default ?? 0);
        $('ruta-punto-base').value = r.punto_base_salida_id ? String(r.punto_base_salida_id) : '';
        $('ruta-chofer').value = r.chofer_default_id ? String(r.chofer_default_id) : '';
        $('ruta-vehiculo').value = r.vehiculo_default || '';

        validarAlertasMarcaBlanca();
        actualizarPreviewMarcaBlanca();
    }

    function marcarColorSwatch(hex) {
        const target = String(hex || '').toLowerCase();
        document.querySelectorAll('#ruta-color-swatches .rm-color-swatch').forEach(btn => {
            btn.classList.toggle('selected', String(btn.dataset.color || '').toLowerCase() === target);
        });
    }

    function validarAlertasMarcaBlanca() {
        const hayFranja = Cal.contieneMencionLamda($('ruta-franja').value);
        const hayExc = Cal.contieneMencionLamda($('exc-motivo').value);
        const hayNodoTit = Cal.contieneMencionLamda($('nodo-titulo-override').value);

        $('alert-mb-franja').classList.toggle('hidden', !hayFranja);
        $('alert-mb-exc').classList.toggle('hidden', !hayExc);
        $('alert-mb-nodo-titulo').classList.toggle('hidden', !hayNodoTit);

        return { hayFranja, hayExc, hayNodoTit };
    }

    function actualizarPreviewMarcaBlanca() {
        if (!Cal) return;
        const res = Cal.calcularProximasSalidasRuta({
            ruta_maestra_id: state.rutaActual?.id || null,
            dia_semana_entrega: Number($('ruta-dia-entrega').value),
            cierre_dia_semana: Number($('ruta-cierre-dia').value),
            cierre_hora: $('ruta-cierre-hora').value || '10:00',
            franja_horaria_entrega: $('ruta-franja').value || '09:00 a 16:00 hs',
            excepciones_calendario: state.excepcionesTrabajo
        });

        const pill = $('preview-cierre-pill');
        const msg = $('preview-mensaje-vecino');
        const cont = $('preview-proximas-salidas');

        if (res.asignada) {
            const tarifa = Number($('ruta-tarifa').value || 0);
            const tarifaTxt = tarifa === 0 ? 'Sin cargo' : `$ ${tarifa.toLocaleString('es-AR')}`;
            pill.textContent = `⏳ Cierra ${res.asignada.cierre_dia_nombre} ${res.asignada.cierre_hora} hs · Entrega ${res.asignada.dia_entrega_nombre} ${res.asignada.fecha_entrega_corta} (${tarifaTxt})`;
        } else {
            pill.textContent = 'Sin salidas próximas';
        }
        msg.textContent = res.mensaje_vecino || '';
        cont.innerHTML = (res.proximas_ventanas || []).slice(0, 3).map(v => `
            <div class="rm-preview-salida-item">
                <span><strong>${escapeHtml(v.dia_entrega_nombre)} ${escapeHtml(v.fecha_entrega_corta)}</strong> · ${escapeHtml(v.ventana_retiro)}</span>
                <span class="rm-badge ${v.es_excepcion ? 'rm-badge-warning' : 'rm-badge-info'}">Cierra ${escapeHtml(v.cierre_dia_nombre)} ${escapeHtml(v.cierre_hora)}</span>
            </div>
        `).join('');
    }

    // ----------------------------------------------------------------------
    // Zonas
    // ----------------------------------------------------------------------
    function renderListaZonas(zonas) {
        const cont = $('lista-zonas');
        if (!zonas.length) {
            cont.innerHTML = '<div style="font-size:0.78rem;color:var(--rm-text-subtle);">Sin zonas cargadas todavía. Dibujá un polígono libre o usá Corredor.</div>';
            return;
        }
        cont.innerHTML = zonas.map(z => {
            const selected = Number(z.id) === Number(state.zonaActualId);
            const verts = Array.isArray(z.poligono_json) ? z.poligono_json.length : 0;
            const cps = Array.isArray(z.codigos_postales) && z.codigos_postales.length ? z.codigos_postales.join(', ') : '—';
            return `
                <div class="rm-list-item ${selected ? 'selected' : ''}" data-zona-id="${z.id}" style="cursor:pointer;">
                    <div class="rm-list-item-head">
                        <span class="rm-list-item-title">${escapeHtml(z.nombre)}</span>
                        <span class="rm-badge ${z.activo === false ? 'rm-badge-neutral' : 'rm-badge-info'}">${verts} vértices</span>
                    </div>
                    <div class="rm-list-item-sub">Código: ${escapeHtml(z.codigo)} · CPs: ${escapeHtml(cps)}</div>
                </div>
            `;
        }).join('');

        cont.querySelectorAll('[data-zona-id]').forEach(el => {
            el.addEventListener('click', async () => {
                const zId = Number(el.dataset.zonaId);
                if (zId === Number(state.zonaActualId)) return;
                if (state.dirtyZona && !(await verificarCambiosAntesDeSalir())) return;
                const zObj = (state.rutaActual?.zonas || []).find(x => Number(x.id) === zId);
                if (zObj) {
                    cargarZonaEnEditor(zObj, { omitirCheck: true });
                    centrarMapaEnPoligono();
                }
            });
        });
    }

    function cargarZonaEnEditor(z, { omitirCheck = false } = {}) {
        state.zonaActualId = Number(z.id);
        state.poligonoTrabajo = Geo.normalizarPoligono(z.poligono_json);
        state.waypointsTrabajo = Array.isArray(z.waypoints_json)
            ? z.waypoints_json.map(Geo.normalizarPunto).filter(Boolean)
            : [];
        state.undoStack = [];
        actualizarBotonUndo();
        if (omitirCheck) marcarDirtyZona(false);

        $('titulo-editor-zona').textContent = `Editando Zona #${z.id}`;
        $('zona-nombre').value = z.nombre || '';
        $('zona-codigo').value = z.codigo || '';
        $('zona-cps').value = Array.isArray(z.codigos_postales) ? z.codigos_postales.join(', ') : '';
        $('zona-orden').value = z.orden ?? 1;
        $('zona-ancho-corredor').value = z.ancho_metros || 900;
        $('zona-tarifa-override').value = z.tarifa_neta_override ?? '';
        $('zona-gratis-override').value = z.envio_gratis_desde_override ?? '';
        $('zona-activo').checked = z.activo !== false;

        renderListaZonas(state.rutaActual?.zonas || []);
        actualizarCapaPoligonoEnVivo();
        reconstruirHandlesEdicion();
        renderCorridorLayer();
    }

    async function iniciarNuevaZonaVacia({ omitirCheck = false } = {}) {
        if (!omitirCheck && state.dirtyZona && !(await verificarCambiosAntesDeSalir())) return;
        state.zonaActualId = null;
        state.poligonoTrabajo = [];
        state.waypointsTrabajo = [];
        state.undoStack = [];
        actualizarBotonUndo();
        marcarDirtyZona(false);

        $('titulo-editor-zona').textContent = 'Nueva Zona';
        const sig = (state.rutaActual?.zonas?.length || 0) + 1;
        $('zona-nombre').value = `Zona ${sig}`;
        $('zona-codigo').value = `ZONA_${sig}`;
        $('zona-cps').value = '';
        $('zona-orden').value = String(sig);
        $('zona-ancho-corredor').value = '900';
        $('zona-tarifa-override').value = '';
        $('zona-gratis-override').value = '';
        $('zona-activo').checked = true;

        renderListaZonas(state.rutaActual?.zonas || []);
        setMapMode('DRAW');
    }

    async function guardarZonaActual() {
        if (!state.rutaActual) return;
        const cps = Geo.normalizarCodigosPostales($('zona-cps').value);
        if (state.poligonoTrabajo.length < 3 && cps.length === 0) {
            toast('Dibujá un polígono de al menos 3 vértices (o cargá CPs) antes de guardar.', 'warning');
            return;
        }
        const payload = {
            id: state.zonaActualId || undefined,
            nombre: $('zona-nombre').value.trim(),
            codigo: $('zona-codigo').value.trim(),
            orden: Number($('zona-orden').value || 1),
            ancho_metros: Number($('zona-ancho-corredor').value || 900),
            waypoints_json: state.waypointsTrabajo,
            poligono_json: state.poligonoTrabajo,
            codigos_postales: cps,
            tarifa_neta_override: $('zona-tarifa-override').value !== '' ? Number($('zona-tarifa-override').value) : null,
            envio_gratis_desde_override: $('zona-gratis-override').value !== '' ? Number($('zona-gratis-override').value) : null,
            activo: $('zona-activo').checked
        };

        try {
            const sub = state.zonaActualId ? `/${state.rutaActual.id}/zonas/${state.zonaActualId}` : `/${state.rutaActual.id}/zonas`;
            const method = state.zonaActualId ? 'PUT' : 'POST';
            const res = await apiFetch(sub, { method, body: JSON.stringify(payload) });
            state.dirtyZona = false;
            actualizarBadgeDirty();
            await cargarTodo({ seleccionarRutaId: state.rutaActual.id, seleccionarZonaId: res.data.id });
            toast('Zona y polígono guardados correctamente.', 'success');
        } catch (err) {
            toast(err.message, 'error');
        }
    }

    async function eliminarZonaActual() {
        if (!state.rutaActual || !state.zonaActualId) {
            iniciarNuevaZonaVacia({ omitirCheck: true });
            return;
        }
        const ok = await pedirConfirmacion('Eliminar zona', `¿Eliminar la zona "${$('zona-nombre').value}" de esta ruta?`, 'Eliminar');
        if (!ok) return;
        try {
            await apiFetch(`/${state.rutaActual.id}/zonas/${state.zonaActualId}`, { method: 'DELETE' });
            state.dirtyZona = false;
            await cargarTodo({ seleccionarRutaId: state.rutaActual.id });
            toast('Zona eliminada.', 'success');
        } catch (err) {
            toast(err.message, 'error');
        }
    }

    // ----------------------------------------------------------------------
    // Ruta, Excepciones / Feriados
    // ----------------------------------------------------------------------
    function renderExcepciones() {
        const cont = $('lista-excepciones');
        if (!state.excepcionesTrabajo.length) {
            cont.innerHTML = '<div style="font-size:0.76rem;color:var(--rm-text-subtle);">Sin excepciones o feriados configurados.</div>';
            return;
        }
        cont.innerHTML = state.excepcionesTrabajo.map((exc, idx) => `
            <div class="rm-list-item">
                <div class="rm-list-item-head">
                    <span class="rm-list-item-title">${escapeHtml(exc.fecha_entrega_iso)} · ${exc.cancelada ? 'CANCELADA' : `Pasa a ${escapeHtml(exc.fecha_entrega_nueva_iso || exc.fecha_entrega_iso)}`}</span>
                    <button type="button" class="rm-btn rm-btn-sm rm-btn-danger" data-del-exc="${idx}">Quitar</button>
                </div>
                <div class="rm-list-item-sub">${escapeHtml(exc.motivo || 'Sin motivo')} ${exc.cierre_iso ? `· Cierre: ${escapeHtml(exc.cierre_iso)}` : ''}</div>
            </div>
        `).join('');

        cont.querySelectorAll('[data-del-exc]').forEach(btn => {
            btn.addEventListener('click', () => {
                state.excepcionesTrabajo.splice(Number(btn.dataset.delExc), 1);
                marcarDirtyRuta(true);
                renderExcepciones();
                actualizarPreviewMarcaBlanca();
            });
        });
    }

    function agregarExcepcion() {
        const { hayExc } = validarAlertasMarcaBlanca();
        if (hayExc) {
            toast('Regla Marca Blanca: quitá la palabra "LAMDA" del motivo visible.', 'error');
            return;
        }
        const fechaBase = $('exc-fecha-base').value;
        if (!/^\d{4}-\d{2}-\d{2}$/.test(fechaBase)) {
            toast('Seleccioná la fecha original de entrega.', 'warning');
            return;
        }
        const esCancelada = $('exc-tipo').value === 'CANCELAR';
        const motivo = $('exc-motivo').value.trim();
        const nueva = !esCancelada && /^\d{4}-\d{2}-\d{2}$/.test($('exc-fecha-nueva').value)
            ? $('exc-fecha-nueva').value
            : null;
        const cierreIso = !esCancelada && $('exc-cierre-nuevo').value
            ? `${$('exc-cierre-nuevo').value}:00-03:00`
            : null;

        state.excepcionesTrabajo = state.excepcionesTrabajo.filter(e => e.fecha_entrega_iso !== fechaBase);
        state.excepcionesTrabajo.push({
            fecha_entrega_iso: fechaBase,
            cancelada: esCancelada,
            fecha_entrega_nueva_iso: nueva,
            cierre_iso: cierreIso,
            motivo: motivo || (esCancelada ? 'Sin reparto por feriado' : 'Reprogramado por feriado')
        });

        marcarDirtyRuta(true);
        renderExcepciones();
        actualizarPreviewMarcaBlanca();
        $('exc-motivo').value = '';
        toast('Excepción agregada. Recordá guardar la Ruta para persistirla.', 'info');
    }

    async function guardarRutaActual() {
        if (!state.rutaActual) return;
        const { hayFranja } = validarAlertasMarcaBlanca();
        if (hayFranja) {
            toast('Regla Marca Blanca: quitá la palabra "LAMDA" de la franja horaria visible.', 'error');
            return;
        }

        const payload = {
            activo: $('ruta-activo').checked,
            nombre: $('ruta-nombre').value.trim(),
            codigo: $('ruta-codigo').value.trim(),
            descripcion: $('ruta-descripcion').value.trim() || null,
            color: $('ruta-color').value || '#0ea5e9',
            dia_semana_entrega: Number($('ruta-dia-entrega').value),
            franja_horaria_entrega: $('ruta-franja').value.trim(),
            cierre_dia_semana: Number($('ruta-cierre-dia').value),
            cierre_hora: $('ruta-cierre-hora').value,
            tarifa_neta_default: Number($('ruta-tarifa').value || 0),
            envio_gratis_desde_default: Number($('ruta-envio-gratis').value || 0),
            punto_base_salida_id: $('ruta-punto-base').value ? Number($('ruta-punto-base').value) : null,
            chofer_default_id: $('ruta-chofer').value ? Number($('ruta-chofer').value) : null,
            vehiculo_default: $('ruta-vehiculo').value.trim() || null,
            excepciones_calendario: state.excepcionesTrabajo
        };

        try {
            await apiFetch(`/${state.rutaActual.id}`, { method: 'PUT', body: JSON.stringify(payload) });
            state.dirtyRuta = false;
            actualizarBadgeDirty();
            await cargarTodo({ seleccionarRutaId: state.rutaActual.id, seleccionarZonaId: state.zonaActualId });
            toast('Configuración de ruta maestra guardada.', 'success');
        } catch (err) {
            toast(err.message, 'error');
        }
    }

    async function guardarTodoActivo() {
        if (state.dirtyRuta && state.dirtyZona) {
            await guardarRutaActual();
            await guardarZonaActual();
        } else if (state.dirtyZona) {
            await guardarZonaActual();
        } else if (state.dirtyRuta) {
            await guardarRutaActual();
        } else {
            await guardarZonaActual();
        }
    }

    async function archivarOEliminarRuta(hard) {
        if (!state.rutaActual) return;
        const ok = await pedirConfirmacion(
            hard ? 'Eliminar Ruta Maestra' : 'Archivar Ruta Maestra',
            hard
                ? `¿Eliminar físicamente "${state.rutaActual.nombre}"? Solo es posible si no tiene historial operativo.`
                : `¿Desactivar/archivar "${state.rutaActual.nombre}"?`,
            hard ? 'Eliminar' : 'Archivar'
        );
        if (!ok) return;
        try {
            await apiFetch(`/${state.rutaActual.id}${hard ? '?hard=true' : ''}`, { method: 'DELETE' });
            state.dirtyRuta = false;
            state.dirtyZona = false;
            state.rutaActual = null;
            await cargarTodo();
            toast(hard ? 'Ruta eliminada.' : 'Ruta archivada.', 'success');
        } catch (err) {
            toast(err.message, 'error', 5000);
        }
    }

    // ----------------------------------------------------------------------
    // Nodos Habilitados & Vecinos (Excepciones)
    // ----------------------------------------------------------------------
    function renderNodosVinculados(nodos) {
        const cont = $('lista-nodos-vinculados');
        if (!nodos.length) {
            cont.innerHTML = '<div style="font-size:0.78rem;color:var(--rm-text-subtle);">Todavía no hay nodos habilitados para esta ruta.</div>';
            return;
        }
        cont.innerHTML = nodos.map(n => `
            <div class="rm-list-item">
                <div class="rm-list-item-head">
                    <span class="rm-list-item-title">${escapeHtml(n.nombre_marca)} (${escapeHtml(n.slug)})</span>
                    <button type="button" class="rm-btn rm-btn-sm rm-btn-danger" data-unlnk-nodo="${n.nodo_id}">Desvincular</button>
                </div>
                <div class="rm-list-item-sub">
                    Modo: <strong>${escapeHtml(n.modo_coexistencia_postal)}</strong> ·
                    Título: ${escapeHtml(n.titulo_checkout_override || '(automático Marca Blanca)')} ·
                    ${n.tarifa_neta_override !== null ? `Tarifa: $${n.tarifa_neta_override}` : 'Hereda tarifa'}
                </div>
            </div>
        `).join('');

        cont.querySelectorAll('[data-unlnk-nodo]').forEach(btn => {
            btn.addEventListener('click', async () => {
                const nId = Number(btn.dataset.unlnkNodo);
                const ok = await pedirConfirmacion('Desvincular nodo', '¿Quitar esta ruta del nodo seleccionado?', 'Desvincular');
                if (!ok) return;
                try {
                    await apiFetch(`/${state.rutaActual.id}/nodos/${nId}`, { method: 'DELETE' });
                    await cargarTodo({ seleccionarRutaId: state.rutaActual.id, seleccionarZonaId: state.zonaActualId });
                    toast('Nodo desvinculado de la ruta.', 'success');
                } catch (err) {
                    toast(err.message, 'error');
                }
            });
        });
    }

    async function guardarVinculoNodo() {
        if (!state.rutaActual) return;
        const { hayNodoTit } = validarAlertasMarcaBlanca();
        if (hayNodoTit) {
            toast('Regla Marca Blanca: no podés usar "LAMDA" en el título visible del nodo.', 'error');
            return;
        }
        const nodoId = Number($('nodo-select').value);
        if (!nodoId) {
            toast('Seleccioná un nodo válido.', 'warning');
            return;
        }
        try {
            await apiFetch(`/${state.rutaActual.id}/nodos`, {
                method: 'POST',
                body: JSON.stringify({
                    nodo_id: nodoId,
                    autorizado_lamda: $('nodo-autorizado').checked,
                    activo_nodo: $('nodo-activo').checked,
                    modo_coexistencia_postal: $('nodo-coexistencia').value,
                    titulo_checkout_override: $('nodo-titulo-override').value.trim() || null,
                    cierre_dia_override: $('nodo-cierre-dia').value !== '' ? Number($('nodo-cierre-dia').value) : null,
                    cierre_hora_override: $('nodo-cierre-hora').value || null,
                    tarifa_neta_override: $('nodo-tarifa-override').value !== '' ? Number($('nodo-tarifa-override').value) : null,
                    envio_gratis_desde_override: $('nodo-gratis-override').value !== '' ? Number($('nodo-gratis-override').value) : null,
                    prioridad: Number($('nodo-prioridad').value || 10)
                })
            });
            await cargarTodo({ seleccionarRutaId: state.rutaActual.id, seleccionarZonaId: state.zonaActualId });
            toast('Vínculo de nodo actualizado.', 'success');
        } catch (err) {
            toast(err.message, 'error');
        }
    }

    async function buscarVecinos() {
        const nodoId = $('vecino-filtro-nodo').value || '';
        const q = $('vecino-buscar-q').value.trim();
        try {
            const params = new URLSearchParams();
            if (nodoId) params.set('nodo_id', nodoId);
            if (q) params.set('q', q);
            params.set('limit', '20');
            const res = await apiFetch(`/vecinos?${params.toString()}`);
            renderResultadosVecinos(res.data || []);
        } catch (err) {
            toast(err.message, 'error');
        }
    }

    function renderResultadosVecinos(vecinos) {
        const cont = $('lista-vecinos-busqueda');
        if (!vecinos.length) {
            cont.innerHTML = '<div style="font-size:0.76rem;color:var(--rm-text-subtle);">No se encontraron vecinos con ese filtro.</div>';
            return;
        }
        cont.innerHTML = vecinos.map(v => {
            const doms = Array.isArray(v.domicilios) ? v.domicilios : [];
            const domsHtml = doms.length > 0
                ? `<div style="margin-top:6px;display:flex;flex-direction:column;gap:4px;">
                    ${doms.map(d => `
                        <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;padding:4px 7px;border-radius:6px;background:rgba(15,23,42,0.04);border:1px solid rgba(15,23,42,0.08);font-size:0.74rem;">
                            <div style="min-width:0;flex:1;">
                                <strong>${escapeHtml(d.emoji || '🏠')} ${escapeHtml(d.alias || 'Domicilio')}</strong> — ${escapeHtml(d.direccion_legible || '')}
                                ${d.franja_horaria_preferida ? `<span style="color:var(--rm-text-subtle);"> · 🕒 ${escapeHtml(d.franja_horaria_preferida)}</span>` : ''}
                            </div>
                            <button type="button" class="rm-btn rm-btn-sm rm-btn-primary" data-asignar-domicilio="${d.id}">Aplicar a ${escapeHtml(d.alias || 'este lugar')}</button>
                        </div>
                    `).join('')}
                   </div>`
                : '';
            return `
                <div class="rm-list-item">
                    <div class="rm-list-item-head">
                        <span class="rm-list-item-title">${escapeHtml(v.nombre_completo)}</span>
                        <button type="button" class="rm-btn rm-btn-sm ${doms.length > 0 ? '' : 'rm-btn-primary'}" data-asignar-vecino="${v.id}" title="Aplicar regla general a todos sus domicilios">${doms.length > 0 ? 'Todo el vecino' : 'Aplicar regla'}</button>
                    </div>
                    <div class="rm-list-item-sub">${escapeHtml(v.nodo_marca)} · ${escapeHtml(v.direccion_calle || 'Sin dirección')} · ${escapeHtml(v.telefono_whatsapp || '')}</div>
                    ${domsHtml}
                </div>
            `;
        }).join('');

        cont.querySelectorAll('[data-asignar-domicilio]').forEach(btn => {
            btn.addEventListener('click', async () => {
                if (!state.rutaActual) return;
                try {
                    await apiFetch(`/${state.rutaActual.id}/asignaciones`, {
                        method: 'POST',
                        body: JSON.stringify({
                            nodo_vecino_domicilio_id: Number(btn.dataset.asignarDomicilio),
                            tipo_regla: $('vecino-tipo-regla').value,
                            motivo: $('vecino-motivo').value.trim() || null
                        })
                    });
                    await seleccionarRuta(state.rutaActual.id, { zonaIdPreferida: state.zonaActualId, omitirCheckDirty: true });
                    toast('Regla aplicada al domicilio específico.', 'success');
                } catch (err) {
                    toast(err.message, 'error');
                }
            });
        });

        cont.querySelectorAll('[data-asignar-vecino]').forEach(btn => {
            btn.addEventListener('click', async () => {
                if (!state.rutaActual) return;
                try {
                    await apiFetch(`/${state.rutaActual.id}/asignaciones`, {
                        method: 'POST',
                        body: JSON.stringify({
                            nodo_vecino_id: Number(btn.dataset.asignarVecino),
                            tipo_regla: $('vecino-tipo-regla').value,
                            motivo: $('vecino-motivo').value.trim() || null
                        })
                    });
                    await seleccionarRuta(state.rutaActual.id, { zonaIdPreferida: state.zonaActualId, omitirCheckDirty: true });
                    toast('Regla explícita aplicada al vecino.', 'success');
                } catch (err) {
                    toast(err.message, 'error');
                }
            });
        });
    }

    function renderAsignacionesVecinos(asigs) {
        const cont = $('lista-asignaciones-vecinos');
        if (!asigs.length) {
            cont.innerHTML = '<div style="font-size:0.76rem;color:var(--rm-text-subtle);">Sin excepciones manuales cargadas.</div>';
            return;
        }
        cont.innerHTML = asigs.map(a => {
            const tieneGps = Number.isFinite(Number(a.latitud)) && Number.isFinite(Number(a.longitud));
            const esDom = Boolean(a.nodo_vecino_domicilio_id);
            const alcanceBadge = esDom
                ? `<span class="rm-badge rm-badge-info">${escapeHtml(a.domicilio_emoji || '🏠')} ${escapeHtml(a.domicilio_alias || 'Domicilio')}</span>`
                : `<span class="rm-badge rm-badge-neutral">Todos sus domicilios</span>`;
            return `
                <div class="rm-list-item">
                    <div class="rm-list-item-head">
                        <span class="rm-list-item-title">
                            <span class="rm-badge ${a.tipo_regla === 'EXCLUIR' ? 'rm-badge-danger' : 'rm-badge-success'}">${escapeHtml(a.tipo_regla)}</span>
                            ${escapeHtml(a.nombre_completo)}
                            ${alcanceBadge}
                        </span>
                        <div class="rm-btn-row">
                            ${tieneGps ? `<button type="button" class="rm-btn rm-btn-sm" data-centrar-vecino="${a.latitud},${a.longitud}">📍</button>` : ''}
                            <button type="button" class="rm-btn rm-btn-sm rm-btn-danger" data-del-asig="${a.id}">Quitar</button>
                        </div>
                    </div>
                    <div class="rm-list-item-sub">${escapeHtml(a.nodo_marca)} · ${escapeHtml(a.domicilio_direccion_legible || a.direccion_calle || '')} ${a.domicilio_franja ? `· 🕒 ${escapeHtml(a.domicilio_franja)}` : ''} ${a.motivo ? `· ${escapeHtml(a.motivo)}` : ''}</div>
                </div>
            `;
        }).join('');

        cont.querySelectorAll('[data-centrar-vecino]').forEach(btn => {
            btn.addEventListener('click', () => {
                const [lat, lng] = btn.dataset.centrarVecino.split(',').map(Number);
                if (map && Number.isFinite(lat) && Number.isFinite(lng)) {
                    map.setView([lat, lng], 15);
                }
            });
        });
        cont.querySelectorAll('[data-del-asig]').forEach(btn => {
            btn.addEventListener('click', async () => {
                try {
                    await apiFetch(`/${state.rutaActual.id}/asignaciones/${btn.dataset.delAsig}`, { method: 'DELETE' });
                    await seleccionarRuta(state.rutaActual.id, { zonaIdPreferida: state.zonaActualId, omitirCheckDirty: true });
                    toast('Excepción quitada.', 'success');
                } catch (err) {
                    toast(err.message, 'error');
                }
            });
        });
    }

    // ----------------------------------------------------------------------
    // Simulador de Cobertura y Buscador Direcciones
    // ----------------------------------------------------------------------
    function abrirSimulador(forzarAbrir = null) {
        state.simuladorAbierto = forzarAbrir !== null ? forzarAbrir : !state.simuladorAbierto;
        $('panel-simulador').classList.toggle('hidden', !state.simuladorAbierto);
        $('btn-toggle-simulador').classList.toggle('active', state.simuladorAbierto);
        if (state.simuladorAbierto && state.mode !== 'SIMULATE') {
            setMapMode('SIMULATE');
        }
        if (!state.simuladorAbierto && simPinLayer) {
            simPinLayer.clearLayers();
            state.simPinLatLng = null;
        }
    }

    async function ejecutarSimulacionPunto(lat, lng) {
        state.simPinLatLng = { lat, lng };
        simPinLayer.clearLayers();
        L.marker([lat, lng], {
            icon: L.divIcon({
                className: '',
                html: '<div style="width:18px;height:18px;border-radius:50%;background:#dc2626;border:3px solid #ffffff;box-shadow:0 2px 8px rgba(0,0,0,0.45);"></div>',
                iconSize: [18, 18],
                iconAnchor: [9, 9]
            })
        }).addTo(simPinLayer);

        $('sim-punto-coords').textContent = `Punto evaluado: ${lat.toFixed(5)}, ${lng.toFixed(5)}`;
        const alcance = $('sim-alcance').value;
        const subtotal = Number($('sim-subtotal').value || 0);
        const fechaVal = $('sim-fecha-ref').value;
        const fechaRef = fechaVal ? `${fechaVal}:00-03:00` : null;

        try {
            if (alcance.startsWith('NODO:')) {
                const nodoId = Number(alcance.split(':')[1]);
                const res = await apiFetch('/simular-cobertura', {
                    method: 'POST',
                    body: JSON.stringify({ nodo_id: nodoId, latitud: lat, longitud: lng, subtotal_productos: subtotal, fecha_referencia: fechaRef })
                });
                renderSimResultadosNodo(res.data);
            } else {
                const res = await apiFetch('/simular-cobertura', {
                    method: 'POST',
                    body: JSON.stringify({ latitud: lat, longitud: lng, fecha_referencia: fechaRef })
                });
                renderSimResultadosGlobales(res.data || []);
            }
        } catch (err) {
            toast(err.message, 'error');
        }
    }

    function renderSimResultadosGlobales(matches) {
        const cont = $('sim-resultados');
        if (!matches.length) {
            cont.innerHTML = '<div class="rm-list-item"><span class="rm-badge rm-badge-danger">Fuera de zona</span><div class="rm-list-item-sub">Ninguna ruta maestra activa cubre este punto.</div></div>';
            return;
        }
        cont.innerHTML = matches.map(m => `
            <div class="rm-list-item">
                <div class="rm-list-item-head">
                    <span class="rm-list-item-title">${escapeHtml(m.nombre)}</span>
                    <span class="rm-badge rm-badge-success">${m.tarifa_neta === 0 ? 'Sin cargo' : `$${m.tarifa_neta}`}</span>
                </div>
                <div class="rm-list-item-sub">
                    Zona: ${escapeHtml(m.zona_nombre)}<br>
                    Próxima entrega: <strong>${escapeHtml(m.calendario?.asignada?.label_completo || '—')}</strong><br>
                    Cierre: ${escapeHtml(m.calendario?.asignada?.label_corte || '—')}
                </div>
            </div>
        `).join('');
    }

    function renderSimResultadosNodo(data) {
        const cont = $('sim-resultados');
        if (!data.rutas_coincidentes || !data.rutas_coincidentes.length) {
            cont.innerHTML = `
                <div class="rm-list-item">
                    <span class="rm-badge rm-badge-warning">Fuera de alcance local</span>
                    <div class="rm-list-item-sub">Para <strong>${escapeHtml(data.nombre_marca)}</strong> este punto queda fuera de las rutas locales habilitadas.</div>
                </div>
            `;
            return;
        }
        cont.innerHTML = data.rutas_coincidentes.map(r => `
            <div class="rm-list-item" style="border-color:#0284c7;background:#f0f9ff;">
                <div class="rm-list-item-head">
                    <span class="rm-list-item-title">${escapeHtml(r.titulo_checkout)}</span>
                    <span class="rm-badge rm-badge-success">${escapeHtml(r.tarifa_label)}</span>
                </div>
                <div class="rm-list-item-sub">
                    <strong>${escapeHtml(r.calendario?.asignada?.label_completo || '')}</strong><br>
                    ${escapeHtml(r.calendario?.mensaje_vecino || '')}
                </div>
            </div>
        `).join('');
    }

    async function buscarDireccionEnMapa() {
        const q = $('map-search-input').value.trim();
        const resBox = $('map-search-results');
        if (!q) {
            resBox.classList.add('hidden');
            return;
        }
        const matchCoords = q.match(/^\s*(-?\d+(?:\.\d+)?)\s*[,;\s]\s*(-?\d+(?:\.\d+)?)\s*$/);
        if (matchCoords) {
            const lat = Number(matchCoords[1]);
            const lng = Number(matchCoords[2]);
            resBox.classList.add('hidden');
            irAPuntoEnMapa(lat, lng, `Coordenadas (${lat.toFixed(5)}, ${lng.toFixed(5)})`);
            return;
        }
        try {
            const url = `https://nominatim.openstreetmap.org/search?format=json&limit=5&countrycodes=ar&q=${encodeURIComponent(q + ', Buenos Aires, Argentina')}`;
            const resp = await fetch(url);
            const items = await resp.json();
            if (!Array.isArray(items) || !items.length) {
                resBox.innerHTML = '<div style="font-size:0.74rem;padding:4px;">Sin coincidencias. Probá con localidad o lat, lng.</div>';
                resBox.classList.remove('hidden');
                return;
            }
            resBox.innerHTML = items.map(it => `
                <button type="button" class="rm-search-result-btn" data-lat="${it.lat}" data-lng="${it.lon}">
                    ${escapeHtml(it.display_name)}
                </button>
            `).join('');
            resBox.classList.remove('hidden');
            resBox.querySelectorAll('[data-lat]').forEach(btn => {
                btn.addEventListener('click', () => {
                    resBox.classList.add('hidden');
                    irAPuntoEnMapa(Number(btn.dataset.lat), Number(btn.dataset.lng), btn.textContent.trim());
                });
            });
        } catch (_) {
            toast('No se pudo consultar el geocodificador externo. Podés pegar "lat, lng" directamente.', 'warning');
        }
    }

    function irAPuntoEnMapa(lat, lng, titulo) {
        if (!map || !Number.isFinite(lat) || !Number.isFinite(lng)) return;
        searchPinLayer.clearLayers();
        L.marker([lat, lng]).bindPopup(escapeHtml(titulo)).addTo(searchPinLayer).openPopup();
        map.setView([lat, lng], 15);
        if (state.mode === 'SIMULATE') {
            ejecutarSimulacionPunto(lat, lng);
        }
    }

    // ----------------------------------------------------------------------
    // Eventos UI y Atajos Teclado
    // ----------------------------------------------------------------------
    function wireEvents() {
        document.querySelectorAll('.rm-tab-btn').forEach(btn => {
            btn.addEventListener('click', () => {
                const tab = btn.dataset.tab;
                document.querySelectorAll('.rm-tab-btn').forEach(b => b.classList.toggle('active', b === btn));
                document.querySelectorAll('.rm-tab-panel').forEach(p => p.classList.toggle('active', p.id === `tab-${tab}`));
            });
        });

        $('btn-volver-logistica').addEventListener('click', async () => {
            if (await verificarCambiosAntesDeSalir()) {
                window.location.href = '/pages/dashboard.html';
            }
        });

        $('select-ruta-activa').addEventListener('change', e => {
            if (e.target.value) seleccionarRuta(Number(e.target.value));
        });

        $('btn-nueva-ruta').addEventListener('click', () => {
            $('modal-nueva-ruta').classList.remove('hidden');
            $('new-ruta-nombre').focus();
        });
        $('btn-cerrar-modal-nueva-ruta').addEventListener('click', () => $('modal-nueva-ruta').classList.add('hidden'));
        $('btn-cancelar-modal-nueva-ruta').addEventListener('click', () => $('modal-nueva-ruta').classList.add('hidden'));

        $('form-nueva-ruta').addEventListener('submit', async e => {
            e.preventDefault();
            try {
                const res = await apiFetch('/', {
                    method: 'POST',
                    body: JSON.stringify({
                        nombre: $('new-ruta-nombre').value.trim(),
                        codigo: $('new-ruta-codigo').value.trim(),
                        dia_semana_entrega: Number($('new-ruta-dia').value),
                        franja_horaria_entrega: $('new-ruta-franja').value.trim(),
                        cierre_dia_semana: Number($('new-ruta-cierre-dia').value),
                        cierre_hora: $('new-ruta-cierre-hora').value,
                        tarifa_neta_default: Number($('new-ruta-tarifa').value || 0),
                        punto_base_salida_id: state.catalogos.puntos_base[0]?.id || null
                    })
                });
                $('modal-nueva-ruta').classList.add('hidden');
                $('form-nueva-ruta').reset();
                await cargarTodo({ seleccionarRutaId: res.data.id });
                toast('Nueva ruta maestra creada. Ya podés dibujar su zona.', 'success');
            } catch (err) {
                toast(err.message, 'error');
            }
        });

        $('btn-toggle-superpuestas').addEventListener('click', () => {
            state.mostrarSuperpuestas = !state.mostrarSuperpuestas;
            $('btn-toggle-superpuestas').classList.toggle('active', state.mostrarSuperpuestas);
            renderSuperpuestasEnMapa();
        });
        $('btn-toggle-simulador').addEventListener('click', () => abrirSimulador());
        $('btn-cerrar-simulador').addEventListener('click', () => abrirSimulador(false));

        $('btn-guardar-todo').addEventListener('click', guardarTodoActivo);
        $('btn-guardar-zona').addEventListener('click', guardarZonaActual);
        $('btn-guardar-zona-rapido').addEventListener('click', guardarZonaActual);
        $('btn-nueva-zona').addEventListener('click', () => iniciarNuevaZonaVacia());
        $('btn-eliminar-zona').addEventListener('click', eliminarZonaActual);
        $('btn-simplificar-zona').addEventListener('click', simplificarPoligonoActivo);
        $('btn-simplificar-mapa').addEventListener('click', simplificarPoligonoActivo);
        $('btn-generar-corredor').addEventListener('click', generarPoligonoDesdeCorredor);
        $('btn-modo-corredor-desde-panel').addEventListener('click', () => setMapMode('CORRIDOR'));
        $('btn-limpiar-waypoints').addEventListener('click', () => {
            state.waypointsTrabajo = [];
            marcarDirtyZona(true);
            renderCorridorLayer();
        });

        document.querySelectorAll('.rm-mode-btn').forEach(btn => {
            btn.addEventListener('click', () => setMapMode(btn.dataset.mode));
        });
        $('btn-undo-poli').addEventListener('click', deshacerPoligono);
        $('btn-centrar-mapa').addEventListener('click', centrarMapaEnPoligono);

        $('select-capa-base').addEventListener('change', e => cambiarCapaBase(e.target.value));
        $('chk-mostrar-depo').addEventListener('change', renderPuntosBaseEnMapa);

        $('btn-map-search').addEventListener('click', buscarDireccionEnMapa);
        $('map-search-input').addEventListener('keydown', e => {
            if (e.key === 'Enter') {
                e.preventDefault();
                buscarDireccionEnMapa();
            }
        });

        ['sim-alcance', 'sim-subtotal', 'sim-fecha-ref'].forEach(id => {
            $(id).addEventListener('change', () => {
                if (state.simPinLatLng) ejecutarSimulacionPunto(state.simPinLatLng.lat, state.simPinLatLng.lng);
            });
        });

        // Ruta & Corte inputs
        ['ruta-nombre', 'ruta-codigo', 'ruta-descripcion', 'ruta-activo', 'ruta-punto-base', 'ruta-chofer', 'ruta-vehiculo'].forEach(id => {
            $(id).addEventListener('input', () => marcarDirtyRuta(true));
            $(id).addEventListener('change', () => marcarDirtyRuta(true));
        });
        ['ruta-dia-entrega', 'ruta-franja', 'ruta-cierre-dia', 'ruta-cierre-hora', 'ruta-tarifa', 'ruta-envio-gratis'].forEach(id => {
            $(id).addEventListener('input', () => {
                marcarDirtyRuta(true);
                validarAlertasMarcaBlanca();
                actualizarPreviewMarcaBlanca();
            });
            $(id).addEventListener('change', () => {
                marcarDirtyRuta(true);
                validarAlertasMarcaBlanca();
                actualizarPreviewMarcaBlanca();
            });
        });
        $('ruta-color').addEventListener('input', () => {
            marcarDirtyRuta(true);
            marcarColorSwatch($('ruta-color').value);
            actualizarCapaPoligonoEnVivo();
            reconstruirHandlesEdicion();
        });
        document.querySelectorAll('#ruta-color-swatches .rm-color-swatch').forEach(btn => {
            btn.addEventListener('click', () => {
                $('ruta-color').value = btn.dataset.color;
                marcarDirtyRuta(true);
                marcarColorSwatch(btn.dataset.color);
                actualizarCapaPoligonoEnVivo();
                reconstruirHandlesEdicion();
            });
        });

        ['zona-nombre', 'zona-codigo', 'zona-cps', 'zona-orden', 'zona-tarifa-override', 'zona-gratis-override', 'zona-activo'].forEach(id => {
            $(id).addEventListener('input', () => marcarDirtyZona(true));
            $(id).addEventListener('change', () => marcarDirtyZona(true));
        });

        $('exc-tipo').addEventListener('change', () => {
            $('exc-reprog-fields').style.display = $('exc-tipo').value === 'CANCELAR' ? 'none' : 'grid';
        });
        $('exc-motivo').addEventListener('input', validarAlertasMarcaBlanca);
        $('btn-agregar-excepcion').addEventListener('click', agregarExcepcion);
        $('btn-guardar-ruta').addEventListener('click', guardarRutaActual);
        $('btn-archivar-ruta').addEventListener('click', () => archivarOEliminarRuta(false));
        $('btn-eliminar-ruta-hard').addEventListener('click', () => archivarOEliminarRuta(true));

        $('nodo-titulo-override').addEventListener('input', validarAlertasMarcaBlanca);
        $('btn-guardar-nodo-link').addEventListener('click', guardarVinculoNodo);

        $('vecino-filtro-nodo').addEventListener('change', buscarVecinos);
        $('vecino-buscar-q').addEventListener('input', () => {
            clearTimeout(state.vecinoTimer);
            state.vecinoTimer = setTimeout(buscarVecinos, 240);
        });

        $('btn-confirm-aceptar').addEventListener('click', () => cerrarModalConfirmacion(true));
        $('btn-confirm-cancelar').addEventListener('click', () => cerrarModalConfirmacion(false));
        $('btn-confirm-cerrar').addEventListener('click', () => cerrarModalConfirmacion(false));

        document.addEventListener('keydown', e => {
            if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
                e.preventDefault();
                guardarTodoActivo();
            } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && state.mode === 'EDIT' && state.undoStack.length > 0) {
                const tag = document.activeElement?.tagName;
                if (tag !== 'INPUT' && tag !== 'TEXTAREA') {
                    e.preventDefault();
                    deshacerPoligono();
                }
            } else if (e.key === 'Escape' && state.mode === 'DRAW') {
                state.drawPoints = [];
                setMapMode('EDIT');
                toast('Dibujo libre cancelado.', 'info', 1800);
            } else if (e.key === 'Enter' && state.mode === 'DRAW' && state.drawPoints.length >= 3) {
                e.preventDefault();
                cerrarPoligonoDibujoLibre();
            }
        });

        window.addEventListener('beforeunload', e => {
            if (state.dirtyRuta || state.dirtyZona) {
                e.preventDefault();
                e.returnValue = '';
            }
        });
    }

    document.addEventListener('DOMContentLoaded', async () => {
        try {
            initMap();
            wireEvents();
            setMapMode('EDIT');
            await cargarTodo();
        } catch (err) {
            console.error('❌ [RUTAS-MAESTRAS-UI] Error inicial:', err);
            toast(`Error al inicializar editor: ${err.message}`, 'error', 6000);
        }
    });
})();
