// -------------------------------------------------------------
// CONTROLADOR DE ACOMODACIÓN (Google Maps + SortableJS) Fase 12
// -------------------------------------------------------------
let sortableInstance = null;
let currentMap = null;
let currentMarkers = [];
let currentPolyline = null;
let paradasTemporales = [];

window.abrirModalAcomodar = async () => {
    await cargarGoogleMapsMovil();
    document.getElementById('modal-acomodar-ruta').style.display = 'flex';
    paradasTemporales = [...agruparEntregasEnParadas(state.entregas)];
    renderizarListaCompacta();
    inicializarMapaAcomodar();
    iniciarSortable();
    renderizarBotonesGoogleMaps();
};

window.cerrarModalAcomodar = () => {
    document.getElementById('modal-acomodar-ruta').style.display = 'none';
};

window.guardarAcomodacion = async () => {
    const btn = document.getElementById('btn-guardar-acomodacion');
    btn.textContent = 'Guardando...';
    btn.disabled = true;

    const nuevoOrdenEntregas = paradasTemporales.flatMap(p => p.entregas);
    const nuevoOrdenIds = nuevoOrdenEntregas.map(e => {
        const val = String(e.id_presupuesto);
        return (val.startsWith('RT-') || val.startsWith('SOB-') || val.startsWith('PR-') || /^NL-\d+$/i.test(val) || /^PM-\d+$/i.test(val)) ? val : parseInt(val);
    });
    
    try {
        const res = await fetch(`${API_BASE_URL}/api/logistica/movil/rutas/${state.ruta.id}/reordenar`, {
            method: 'PUT',
            headers: { 'Authorization': `Bearer ${state.sesion.token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ orden: nuevoOrdenIds })
        });
        const data = await res.json();
        if (data.success) {
            state.entregas = nuevoOrdenEntregas;
            renderizarEntregas();
            cerrarModalAcomodar();
        } else alert('Error al guardar: ' + data.error);
    } catch(err) { alert('Error de red al guardar ordenamiento.'); }
    finally {
        btn.textContent = '✅ Confirmar Orden';
        btn.disabled = false;
    }
};

async function cargarGoogleMapsMovil() {
    if (window.google && window.google.maps) return;
    try {
        const res = await fetch('/api/logistica/config');
        const data = await res.json();
        const apiKey = data.data?.googleMapsApiKey;
        if (!apiKey) return;
        return new Promise((resolve) => {
            const script = document.createElement('script');
            script.src = `https://maps.googleapis.com/maps/api/js?key=${apiKey}&libraries=places`;
            script.onload = resolve;
            document.head.appendChild(script);
        });
    } catch(e) { console.error("[MAPA] Error cargando Maps", e); }
}

function inicializarMapaAcomodar() {
    if (!window.google) return;
    let lat = -34.6; let lng = -58.4;
    for (let p of paradasTemporales) {
        let d = p.entregas[0]?.domicilio;
        if (d && d.latitud && d.latitud !== 'null') { lat = parseFloat(d.latitud); lng = parseFloat(d.longitud); break; }
    }
    if (!currentMap) {
        currentMap = new google.maps.Map(document.getElementById('mapa-acomodar'), {
            center: { lat, lng }, zoom: 12, disableDefaultUI: true, zoomControl: true
        });
    }
    dibujarMapa();
}

function dibujarMapa() {
    if (!currentMap) return;
    currentMarkers.forEach(m => m.setMap(null)); currentMarkers = [];
    if (currentPolyline) currentPolyline.setMap(null);
    const path = []; const bounds = new google.maps.LatLngBounds();

    paradasTemporales.forEach((parada, index) => {
        const dom = parada.entregas[0]?.domicilio;
        if (dom && dom.latitud && dom.latitud !== 'null' && dom.longitud !== 'null') {
            const pos = { lat: parseFloat(dom.latitud), lng: parseFloat(dom.longitud) };
            path.push(pos); bounds.extend(pos);
            const marker = new google.maps.Marker({
                position: pos, map: currentMap,
                label: { text: (index + 1).toString(), color: 'white', fontWeight: 'bold' },
                icon: { path: google.maps.SymbolPath.CIRCLE, scale: 14, fillColor: '#2563eb', fillOpacity: 1, strokeColor: '#ffffff', strokeWeight: 2 }
            });
            currentMarkers.push(marker);
        }
    });

    if (path.length > 1) {
        currentPolyline = new google.maps.Polyline({
            path: path, geodesic: true, strokeColor: '#2563eb', strokeOpacity: 0.8, strokeWeight: 4, map: currentMap
        });
    }
    if (path.length > 0) {
        currentMap.fitBounds(bounds);
        if (path.length === 1) currentMap.setZoom(15);
    }
}

function renderizarListaCompacta() {
    const list = document.getElementById('lista-acomodar');
    list.innerHTML = paradasTemporales.map((parada, index) => {
        const pE = parada.entregas.find(e => !(e.es_sobre_efectivo || String(e.id_presupuesto).startsWith('SOB-')) && e.domicilio?.direccion)
            || parada.entregas[0];
        const esNl = Boolean(pE.es_nodo_local || /^NL-\d+$/i.test(String(pE.id_presupuesto || '')));
        const esPm = Boolean(pE.es_pool_mayorista || /^PM-\d+$/i.test(String(pE.id_presupuesto || '')));
        const nlId = esNl ? Number(pE.pedido_nodo_id || String(pE.id_presupuesto || '').replace(/^NL-/i, '')) : 0;
        const tieneRetiro = !esNl && !esPm && parada.entregas.some(e =>
            e.es_orden_retiro === true || e.tipo_comprobante === 'Orden de Retiro' || e.estado === 'Orden de Retiro'
            || (e.estado === 'Orden de Tratamiento' && e.estado_tratamiento !== 'COMPLETADO')
        );
        const tieneEntrega = !esNl && !esPm && parada.entregas.some(e =>
            !(e.es_sobre_efectivo || String(e.id_presupuesto).startsWith('SOB-'))
            && !(e.es_orden_retiro === true || e.tipo_comprobante === 'Orden de Retiro' || e.estado === 'Orden de Retiro')
            && !(e.estado === 'Orden de Tratamiento' && e.estado_tratamiento !== 'COMPLETADO')
        );
        const esMixta = tieneEntrega && tieneRetiro;
        const badgeBg = esPm ? '#4f46e5' : (pE.es_nodo_local ? '#059669' : (esMixta ? '#ea580c' : '#2563eb'));
        const pref = esPm
            ? `🤝 [Pool #${pE.codigo_orden || pE.id_presupuesto}] `
            : (pE.es_nodo_local ? `🛵 [${pE.nodo_nombre_marca || 'Tienda'} #${pE.codigo_pedido || ''}] ` : '');
        const tagMixta = esMixta
            ? `<span style="margin-left:6px; background:#ffedd5; color:#c2410c; border:1px solid #fdba74; padding:2px 6px; border-radius:4px; font-size:0.72rem; font-weight:800;">📦+🔄 ${parada.entregas.length}</span>`
            : (parada.entregas.length > 1 ? `<span style="margin-left:6px; background:#eff6ff; color:#1d4ed8; border:1px solid #bfdbfe; padding:2px 6px; border-radius:4px; font-size:0.72rem; font-weight:800;">${parada.entregas.length} ítems</span>` : '');
        return `
            <div class="acomodar-item" data-key="${parada.key}" style="display: flex; align-items: center; padding: 14px; border-bottom: 1px solid #cbd5e1; background: white;">
                <div class="drag-handle" style="cursor: grab; padding-right: 16px; color: #94a3b8; font-size: 1.5rem;">☰</div>
                <div style="flex: 1; overflow: hidden;">
                    <div style="font-weight: 800; color: #1e293b; font-size: 1rem; text-overflow: ellipsis; overflow: hidden; white-space: nowrap;">
                        <span style="background: ${badgeBg}; color: white; padding: 3px 8px; border-radius: 6px; font-size: 0.85rem; margin-right: 8px; display: inline-block; width: 28px; text-align: center;">${index + 1}</span>
                        ${pref}${pE.cliente.nombre || 'Cliente #'+pE.cliente.id}${tagMixta}
                    </div>
                    <div style="color: #64748b; font-size: 0.85rem; margin-top: 4px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">
                        📍 ${pE.domicilio.direccion || 'Sin dirección registrada'}
                    </div>
                </div>
                ${esNl ? `
                <button type="button" data-testid="nl-acomodar-btn-pin-${pE.id_presupuesto}"
                    onclick="event.stopPropagation(); window.abrirModalPinNodoLocalMovil(${nlId}, { desdeAcomodar: true })"
                    style="margin-left: 8px; flex-shrink: 0; background: #f0f9ff; color: #0369a1; border: 1px solid #7dd3fc; border-radius: 8px; padding: 6px 10px; font-weight: 800; font-size: 0.8rem; cursor: pointer;">
                    📍 Pin
                </button>` : ''}
            </div>
        `;
    }).join('');
}

function iniciarSortable() {
    const list = document.getElementById('lista-acomodar');
    if (sortableInstance) sortableInstance.destroy();
    if (typeof Sortable !== 'undefined') {
        sortableInstance = Sortable.create(list, {
            animation: 150, handle: '.drag-handle', ghostClass: 'sortable-ghost',
            onEnd: function (evt) {
                const item = paradasTemporales.splice(evt.oldIndex, 1)[0];
                paradasTemporales.splice(evt.newIndex, 0, item);
                dibujarMapa(); renderizarListaCompacta(); renderizarBotonesGoogleMaps();
            }
        });
    }
}

let currentGPS = null;

async function obtenerGPS() {
    return new Promise((resolve) => {
        if (!navigator.geolocation) {
            resolve(null);
            return;
        }
        navigator.geolocation.getCurrentPosition(
            (pos) => resolve({ lat: pos.coords.latitude, lng: pos.coords.longitude }),
            () => resolve(null),
            { enableHighAccuracy: true, timeout: 5000, maximumAge: 0 }
        );
    });
}

async function renderizarBotonesGoogleMaps() {
    const contenedor = document.getElementById('contenedor-tramos-mapa');
    if (!contenedor) return;
    
    // Obtener GPS si es la primera vez (silenciosamente)
    if (!currentGPS) {
        currentGPS = await obtenerGPS();
    }

    // Extraer coordenadas válidas
    const puntosValidos = [];
    paradasTemporales.forEach((parada, index) => {
        const dom = parada.entregas[0]?.domicilio;
        if (dom && dom.latitud && dom.latitud !== 'null' && dom.longitud !== 'null') {
            puntosValidos.push({ 
                lat: parseFloat(dom.latitud), 
                lng: parseFloat(dom.longitud), 
                numero: index + 1 
            });
        }
    });

    if (puntosValidos.length === 0) {
        contenedor.style.display = 'none';
        return;
    }

    contenedor.style.display = 'block';
    
    // Batching de hasta 10 paradas por tramo
    let tramos = [];
    let i = 0;
    while (i < puntosValidos.length) {
        let chunk = puntosValidos.slice(i, i + 10);
        tramos.push(chunk);
        if (i + 10 >= puntosValidos.length) break;
        i += 9; // El último elemento de este chunk es el primero del siguiente
    }

    // Generar HTML
    const htmlBotones = tramos.map((tramo, index) => {
        if (tramo.length === 0) return '';
        
        let origen, destino, waypointsArr;
        
        if (index === 0) {
            // Primer tramo: Origen = Ubicación Actual, Waypoints = [0..N-2], Destino = N-1
            origen = currentGPS ? `${currentGPS.lat},${currentGPS.lng}` : ''; // Si está vacío, Google asume Current Location
            destino = `${tramo[tramo.length - 1].lat},${tramo[tramo.length - 1].lng}`;
            waypointsArr = tramo.slice(0, tramo.length - 1);
        } else {
            // Tramos siguientes: Origen = tramo[0], Waypoints = [1..N-2], Destino = N-1
            origen = `${tramo[0].lat},${tramo[0].lng}`;
            destino = `${tramo[tramo.length - 1].lat},${tramo[tramo.length - 1].lng}`;
            waypointsArr = tramo.slice(1, tramo.length - 1);
        }

        let url = `https://www.google.com/maps/dir/?api=1&destination=${destino}`;
        if (origen) {
            url += `&origin=${origen}`;
        }
        if (waypointsArr.length > 0) {
            const wpStr = waypointsArr.map(p => `${p.lat},${p.lng}`).join('|');
            url += `&waypoints=${wpStr}`;
        }
        
        let label = `🗺️ Tramo ${index + 1} [${tramo[0].numero}-${tramo[tramo.length-1].numero}]`;
        if (index === 0) {
            label = `🗺️ Iniciar Recorrido [1-${tramo[tramo.length-1].numero}]`;
        }
        
        return `<button onclick="window.open('${url}', '_blank')" style="background: #e0e7ff; color: #4338ca; border: 1px solid #c7d2fe; padding: 6px 12px; border-radius: 6px; font-weight: bold; margin-right: 8px; cursor: pointer; font-size: 0.9rem;">${label}</button>`;
    }).join('');

    contenedor.innerHTML = htmlBotones || '<span style="color: #64748b; font-size: 0.9rem;">No hay coordenadas suficientes</span>';
}

window.sincronizarParadaNodoLocalEnAcomodar = (paradaUpd) => {
    if (!paradaUpd) return;
    const pid = Number(paradaUpd.pedido_nodo_id || String(paradaUpd.id || '').replace(/^NL-/i, ''));
    if (!pid) return;
    paradasTemporales.forEach((parada) => {
        (parada.entregas || []).forEach((e) => {
            const eid = Number(e.pedido_nodo_id || String(e.id_presupuesto || '').replace(/^NL-/i, ''));
            if (eid === pid) {
                e.latitud = paradaUpd.latitud;
                e.longitud = paradaUpd.longitud;
                e.domicilio_latitud = paradaUpd.latitud;
                e.domicilio_longitud = paradaUpd.longitud;
                if (e.domicilio) {
                    e.domicilio.latitud = paradaUpd.latitud;
                    e.domicilio.longitud = paradaUpd.longitud;
                }
            }
        });
    });
    dibujarMapa();
    renderizarListaCompacta();
    renderizarBotonesGoogleMaps();
};
