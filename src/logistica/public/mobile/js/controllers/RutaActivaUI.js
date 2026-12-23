// --- RutaActivaUI.js ---

function escRetiroHtml(val) {
    return String(val ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function esOrdenRetiroComercial(item) {
    if (!item) return false;
    return item.es_orden_retiro === true
        || item.tipo_comprobante === 'Orden de Retiro'
        || item.estado === 'Orden de Retiro';
}

const RADIO_MISMO_LOCAL_MOVIL_M = 120;

function normalizarCoordMovil(v) {
    if (v === null || v === undefined || v === '' || v === 'null') return null;
    const n = Number(v);
    return Number.isFinite(n) && n !== 0 ? n : null;
}

function calcularDistanciaMetrosMovil(lat1, lng1, lat2, lng2) {
    const la1 = normalizarCoordMovil(lat1);
    const lo1 = normalizarCoordMovil(lng1);
    const la2 = normalizarCoordMovil(lat2);
    const lo2 = normalizarCoordMovil(lng2);
    if (la1 === null || lo1 === null || la2 === null || lo2 === null) return null;
    const toRad = (deg) => (deg * Math.PI) / 180;
    const dLat = toRad(la2 - la1);
    const dLng = toRad(lo2 - lo1);
    const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(la1)) * Math.cos(toRad(la2)) * Math.sin(dLng / 2) ** 2;
    return 6371000 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function esDireccionGenericaMovil(dir) {
    const s = String(dir ?? '').trim();
    if (!s) return true;
    return /^(sin direcci[oó]n( asignada| registrada)?|retiro en cliente|retiro mantenimiento|retiro de sobre|domicilio cliente|presentaci[oó]n comercial)$/i.test(s);
}

function normalizarDireccionComparacionMovil(dir) {
    if (esDireccionGenericaMovil(dir)) return '';
    return String(dir)
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/\b(calle|avenida|av\.?|diagonal|diag\.?|dg\.?|nro\.?|num\.?|n°|no\.?)\b/g, ' ')
        .replace(/[^a-z0-9]+/g, ' ')
        .trim();
}

function esMismoPuntoFisicoMovil(domA, domB, radioMetros = RADIO_MISMO_LOCAL_MOVIL_M) {
    const idA = (domA && domA.id !== null && domA.id !== undefined && String(domA.id).trim() !== '' && String(domA.id) !== 'sin_dom' && String(domA.id) !== 'default')
        ? String(domA.id).trim()
        : null;
    const idB = (domB && domB.id !== null && domB.id !== undefined && String(domB.id).trim() !== '' && String(domB.id) !== 'sin_dom' && String(domB.id) !== 'default')
        ? String(domB.id).trim()
        : null;

    if (idA && idB && idA === idB) return true;

    const dist = calcularDistanciaMetrosMovil(domA?.latitud ?? domA?.lat, domA?.longitud ?? domA?.lng, domB?.latitud ?? domB?.lat, domB?.longitud ?? domB?.lng);
    if (dist !== null) {
        return dist <= radioMetros;
    }

    const dirA = domA?.direccion ?? '';
    const dirB = domB?.direccion ?? '';
    if ((!idA && esDireccionGenericaMovil(dirA)) || (!idB && esDireccionGenericaMovil(dirB))) {
        return true;
    }

    const nA = normalizarDireccionComparacionMovil(dirA);
    const nB = normalizarDireccionComparacionMovil(dirB);
    return Boolean(nA && nB && nA === nB);
}

function filtrarDomiciliosAlternativosParadaMovil(domActual, entregasParada = []) {
    const candidatos = [];
    for (const ent of entregasParada) {
        if (Array.isArray(ent?.domicilios_alternativos)) {
            for (const d of ent.domicilios_alternativos) {
                if (d && d.id != null) candidatos.push(d);
            }
        }
    }
    if (candidatos.length === 0) return [];

    const resultado = [];
    const actualId = domActual?.id != null ? String(domActual.id) : null;
    const matchActual = actualId ? candidatos.find(d => String(d.id) === actualId) : null;
    if (matchActual) {
        resultado.push(matchActual);
    } else if (actualId && domActual?.direccion) {
        resultado.push({
            id: domActual.id,
            alias: domActual.alias || null,
            direccion: domActual.direccion,
            localidad: domActual.localidad || null,
            latitud: domActual.latitud ?? null,
            longitud: domActual.longitud ?? null
        });
    }

    for (const cand of candidatos) {
        if (actualId && String(cand.id) === actualId) continue;
        if (!resultado.some(prev => esMismoPuntoFisicoMovil(prev, cand, RADIO_MISMO_LOCAL_MOVIL_M))) {
            resultado.push(cand);
        }
    }
    return resultado;
}

function renderizarEntregas() {
    const container = document.getElementById('entregas-container');

    if (!state.entregas || state.entregas.length === 0) {
        container.innerHTML = `
            <div class="empty-state">
                <div class="empty-state-icon">📦</div>
                <h2>Ruta Sin Entregas</h2>
                <p>Esta ruta no tiene entregas asignadas.</p>
                ${state.ruta ? `
                <button onclick="window.abrirModalAgregarPedidos()" style="margin-top: 1.5rem; padding: 12px 20px; background: #8b5cf6; color: white; border: none; border-radius: 8px; font-weight: bold; font-size: 1.1rem; width: 100%; box-shadow: 0 4px 6px rgba(139,92,246,0.2);">
                    ➕ Agregar Pedidos
                </button>
                <button onclick="window.eliminarRutaActiva()" style="margin-top: 0.75rem; padding: 12px 20px; background: #ef4444; color: white; border: none; border-radius: 8px; font-weight: bold; font-size: 1.1rem; width: 100%; box-shadow: 0 4px 6px rgba(239,68,68,0.2);">
                    🗑️ Eliminar Hoja de Ruta
                </button>
                ` : ''}
            </div>
        `;
        return;
    }

    const paradas = agruparEntregasEnParadas(state.entregas);

    const totalPedidos = state.entregas.length;
    const estadosFinalizados = ['ENTREGADO', 'RETIRADO', 'RECHAZADO', 'REPROGRAMADO'];
    const completados = state.entregas.filter(e => estadosFinalizados.includes(e.estado_logistico)).length;
    const ruta100Porciento = (totalPedidos > 0 && completados === totalPedidos);

    let routeHeaderHTML = '';
    if (state.ruta) {
        const isArmando = state.ruta.estado === 'ARMANDO';
        
        let headerActionsHTML = '';
        const enPausaHeader = Boolean(state.ruta.en_pausa);
        const btnRetiroEnRutaHTML = `
                <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 6px; width: 100%;">
                    <button id="btn-cargar-retiro-ruta" onclick="window.abrirRetiroEnRuta()" ${enPausaHeader ? 'disabled' : ''} style="background: ${enPausaHeader ? '#cbd5e1' : '#d97706'}; color: ${enPausaHeader ? '#64748b' : 'white'}; padding: 10px 10px; border: none; border-radius: 8px; font-weight: 800; font-size: 0.88rem; box-shadow: 0 2px 5px rgba(217,119,6,0.28); width: 100%; cursor: ${enPausaHeader ? 'not-allowed' : 'pointer'};">
                        📦 Cargar Retiro
                    </button>
                    <button id="btn-levantar-sobre-ruta" onclick="window.abrirLevantarSobreEnRuta()" ${enPausaHeader ? 'disabled' : ''} style="background: ${enPausaHeader ? '#cbd5e1' : '#7c3aed'}; color: ${enPausaHeader ? '#64748b' : 'white'}; padding: 10px 10px; border: none; border-radius: 8px; font-weight: 800; font-size: 0.88rem; box-shadow: 0 2px 5px rgba(124,58,237,0.28); width: 100%; cursor: ${enPausaHeader ? 'not-allowed' : 'pointer'};">
                        💵 Levantar Sobre
                    </button>
                </div>
        `;
        if (ruta100Porciento) {
            headerActionsHTML = `
                ${btnRetiroEnRutaHTML}
                <button onclick="finalizarRutaDelDia()" style="background: #dc2626; color: white; padding: 14px 16px; border: none; border-radius: 8px; font-weight: 800; font-size: 1.1rem; box-shadow: 0 4px 6px rgba(220,38,38,0.3); width: 100%; animation: pulse 2s infinite;">
                    🏁 FINALIZAR HOJA DE RUTA
                </button>
            `;
        } else {
            headerActionsHTML = `
                <button onclick="window.toggleEstadoRuta('${isArmando ? 'EN_CAMINO' : 'ARMANDO'}')" style="background: ${isArmando ? '#059669' : '#f59e0b'}; color: white; padding: 10px 16px; border: none; border-radius: 6px; font-weight: bold; font-size: 1rem; box-shadow: 0 2px 4px rgba(0,0,0,0.1); width: 100%;">
                    ${isArmando ? '🚀 Iniciar Ruta' : '⏹ Detener Ruta'}
                </button>
                ${!isArmando ? `
                <button onclick="window.togglePausaRuta(${!state.ruta.en_pausa})" style="background: ${state.ruta.en_pausa ? '#059669' : '#ea580c'}; color: white; padding: 10px 16px; border: none; border-radius: 6px; font-weight: bold; font-size: 1rem; box-shadow: 0 2px 4px rgba(0,0,0,0.1); width: 100%;">
                    ${state.ruta.en_pausa ? '▶️ Reanudar Ruta' : '⏸ Pausar Ruta'}
                </button>
                ` : ''}
                ${isArmando ? `
                <button onclick="window.abrirModalAgregarPedidos()" style="background: #8b5cf6; color: white; padding: 10px 16px; border: none; border-radius: 6px; font-weight: bold; font-size: 1rem; box-shadow: 0 2px 4px rgba(0,0,0,0.1); width: 100%;">
                    ➕ Agregar Pedidos
                </button>` : ''}
                <button onclick="window.abrirModalAcomodar()" style="background: #3b82f6; color: white; padding: 10px 16px; border: none; border-radius: 6px; font-weight: bold; font-size: 1rem; box-shadow: 0 2px 4px rgba(0,0,0,0.1); width: 100%;">
                    🗺️ Acomodar Ruta
                </button>
                ${btnRetiroEnRutaHTML}
            `;
        }

        const bgColor = state.ruta.en_pausa ? '#fffbeb' : 'white';
        const borderColor = state.ruta.en_pausa ? '#ea580c' : (ruta100Porciento ? '#dc2626' : (isArmando ? '#d97706' : '#059669'));
        const textColor = state.ruta.en_pausa ? '#ea580c' : (ruta100Porciento ? '#dc2626' : (isArmando ? '#d97706' : '#059669'));
        const estadoTexto = state.ruta.en_pausa ? '⏸ RUTA EN PAUSA' : (ruta100Porciento ? '100% Completado' : (isArmando ? 'Modo Armado' : '▶ Ruta Iniciada'));

        routeHeaderHTML = `
            <style>
                @keyframes pulse {
                    0% { transform: scale(1); }
                    50% { transform: scale(1.02); }
                    100% { transform: scale(1); }
                }
            </style>
            <div style="margin-bottom: 1.5rem; padding: 12px; background: ${bgColor}; border-radius: 8px; box-shadow: 0 2px 4px rgba(0,0,0,0.05); display: flex; flex-direction: ${ruta100Porciento ? 'column' : 'row'}; justify-content: space-between; align-items: ${ruta100Porciento ? 'stretch' : 'center'}; gap: 12px; border-left: 4px solid ${borderColor};">
                <div style="display: flex; flex-direction: column;">
                    <span style="font-size: 0.8rem; color: #64748b; font-weight: bold; text-transform: uppercase;">Estado Actual</span>
                    <span style="font-weight: 800; color: ${textColor}; font-size: 1.1rem;">
                        ${estadoTexto}
                    </span>
                </div>
                <div style="display: flex; flex-direction: column; gap: 8px;">
                    ${headerActionsHTML}
                </div>
            </div>
        `;
    }

    container.innerHTML = routeHeaderHTML + paradas.map((parada, index) => {
        const esCompletadaTotal = parada.entregas.every(e => {
            if (!['ENTREGADO', 'ENTREGADO_PARCIAL', 'RETIRADO', 'RECHAZADO', 'REPROGRAMADO'].includes(e.estado_logistico)) return false;
            if (e.es_pool_mayorista || /^PM-\d+$/i.test(String(e.id_presupuesto || ''))) {
                const pendPm = Number(e.cajas_pendientes_entrega ?? Math.max(0, Number(e.cajas_aprobadas_qc || 0) - Number(e.cajas_entregadas || 0)));
                return pendPm <= 0;
            }
            return e.estado_logistico !== 'ENTREGADO_PARCIAL';
        });
        // Preferir una entrega con dirección válida como cabecera de la parada
        const primerEntrega = parada.entregas.find(e => !(e.es_sobre_efectivo || String(e.id_presupuesto).startsWith('SOB-')) && e.domicilio?.direccion)
            || parada.entregas.find(e => e.domicilio?.direccion)
            || parada.entregas[0];

        const sobresParada = parada.entregas.filter(e => e.es_sobre_efectivo || String(e.id_presupuesto).startsWith('SOB-'));
        const itemsNoSobre = parada.entregas.filter(e => !(e.es_sobre_efectivo || String(e.id_presupuesto).startsWith('SOB-')));
        const tieneSobre = sobresParada.length > 0;
        const esSoloSobre = tieneSobre && itemsNoSobre.length === 0;
        const esVisitaPreventaParada = parada.entregas.some(e => e.es_visita_preventa === true || String(e.id_presupuesto).startsWith('PR-') || e.estado === 'Visita Comercial');
        const esNodoLocalParada = parada.entregas.some(e => e.es_nodo_local === true || /^NL-\d+$/i.test(String(e.id_presupuesto || '')));
        const esPoolMayoristaParada = parada.entregas.some(e => e.es_pool_mayorista === true || /^PM-\d+$/i.test(String(e.id_presupuesto || '')));

        const esOrdenTratamiento = !esSoloSobre && !esVisitaPreventaParada && !esNodoLocalParada && !esPoolMayoristaParada && primerEntrega.estado === 'Orden de Tratamiento';
        const esOrdenRetiro = !esSoloSobre && !esVisitaPreventaParada && !esNodoLocalParada && !esPoolMayoristaParada && itemsNoSobre.some(e => esOrdenRetiroComercial(e));
        const tieneRetiroParada = !esSoloSobre && !esVisitaPreventaParada && !esNodoLocalParada && !esPoolMayoristaParada && itemsNoSobre.some(e =>
            esOrdenRetiroComercial(e) || (e.estado === 'Orden de Tratamiento' && e.estado_tratamiento !== 'COMPLETADO')
        );
        const tieneEntregaTratamientoParada = !esSoloSobre && !esVisitaPreventaParada && !esNodoLocalParada && !esPoolMayoristaParada && itemsNoSobre.some(e =>
            e.estado === 'Orden de Tratamiento' && e.estado_tratamiento === 'COMPLETADO'
        );
        const tieneEntregaVentaParada = !esSoloSobre && !esVisitaPreventaParada && !esNodoLocalParada && !esPoolMayoristaParada && itemsNoSobre.some(e =>
            !esOrdenRetiroComercial(e) && e.estado !== 'Orden de Tratamiento'
        );
        const esSoloRetiro = tieneRetiroParada && !tieneEntregaVentaParada && !tieneEntregaTratamientoParada;
        const esParadaMixtaEntregaRetiro = tieneRetiroParada && (tieneEntregaVentaParada || tieneEntregaTratamientoParada);
        const esEntregaTratamientoParada = tieneEntregaTratamientoParada && !tieneRetiroParada && !tieneEntregaVentaParada;
        const esRetiro = esSoloRetiro;

        const claseCard = esCompletadaTotal ? 'entrega-card completada' : 'entrega-card';
        const pendientes = parada.entregas.filter(e => {
            if (e.es_pool_mayorista || /^PM-\d+$/i.test(String(e.id_presupuesto || ''))) {
                const pendPm = Number(e.cajas_pendientes_entrega ?? Math.max(0, Number(e.cajas_aprobadas_qc || 0) - Number(e.cajas_entregadas || 0)));
                return pendPm > 0;
            }
            return !['ENTREGADO', 'RETIRADO', 'RECHAZADO', 'REPROGRAMADO'].includes(e.estado_logistico);
        }).length;
        const estiloBorde = !esCompletadaTotal
            ? (esPoolMayoristaParada
                ? 'border-left: 5px solid #4f46e5; background: #eef2ff;'
                : (esNodoLocalParada
                ? 'border-left: 5px solid #059669; background: #ecfdf5;'
                : (esVisitaPreventaParada
                ? 'border-left: 5px solid #ea580c; background: #fff7ed;'
                : (esSoloSobre
                    ? 'border-left: 5px solid #7c3aed; background: #faf5ff;'
                    : (esParadaMixtaEntregaRetiro
                        ? 'border-left: 5px solid #ea580c;'
                        : (esRetiro
                            ? 'border-left: 5px solid #d35400;'
                            : (tieneSobre ? 'border-left: 5px solid #7c3aed;' : '')))))))
            : '';

        let headerBadgeHTML = esCompletadaTotal 
            ? '<div class="entrega-badge badge-completada">Completada</div>'
            : `<div class="entrega-badge badge-pendiente">${pendientes} Pendiente(s)</div>`;

        let dropdownDomicilios = '';
        const alternativosRealesParada = (!esNodoLocalParada && !esPoolMayoristaParada && !esVisitaPreventaParada)
            ? filtrarDomiciliosAlternativosParadaMovil(primerEntrega.domicilio, parada.entregas)
            : [];
        if (alternativosRealesParada.length > 1) {
            dropdownDomicilios = `
                <div style="margin-top: 1rem; padding: 10px; background: #eff6ff; border: 2px solid #3b82f6; border-radius: 8px; box-shadow: 0 2px 4px rgba(59,130,246,0.15);">
                    <label style="display: block; font-size: 0.8rem; color: #1e3a8a; font-weight: 800; margin-bottom: 6px; text-transform: uppercase;">🔄 Destino Alternativo Disponible:</label>
                    <div style="position: relative;">
                        <select onchange="window.cambiarDomicilio('${parada.key}', this.value)" style="width: 100%; padding: 12px 35px 12px 12px; font-size: 0.95rem; font-weight: bold; background-color: white; color: #1e3a8a; border: 1px solid #bfdbfe; border-radius: 6px; appearance: none; outline: none; cursor: pointer;">
                            ${alternativosRealesParada.map(d => `<option value="${d.id}" ${parseInt(d.id, 10) === parseInt(primerEntrega.domicilio?.id, 10) ? 'selected' : ''}>📍 ${escRetiroHtml(d.direccion || '')} ${d.localidad ? '(' + escRetiroHtml(d.localidad) + ')' : ''}</option>`).join('')}
                        </select>
                        <div style="position: absolute; right: 12px; top: 14px; pointer-events: none; color: #3b82f6; font-size: 0.9rem; font-weight: bold;">▼</div>
                    </div>
                </div>
            `;
        }

        const pedidosListHTML = parada.entregas.map(entrega => {
            const esSobreItem = entrega.es_sobre_efectivo === true || String(entrega.id_presupuesto).startsWith('SOB-') || entrega.estado === 'Sobre de Efectivo';
            const esVisitaItem = entrega.es_visita_preventa === true || String(entrega.id_presupuesto).startsWith('PR-') || entrega.estado === 'Visita Comercial';
            const esNodoLocalItem = entrega.es_nodo_local === true || /^NL-\d+$/i.test(String(entrega.id_presupuesto || ''));
            const esPoolItem = entrega.es_pool_mayorista === true || /^PM-\d+$/i.test(String(entrega.id_presupuesto || ''));
            const completado = esPoolItem
                ? Number(entrega.cajas_pendientes_entrega ?? Math.max(0, Number(entrega.cajas_aprobadas_qc || 0) - Number(entrega.cajas_entregadas || 0))) <= 0
                : ['ENTREGADO', 'RETIRADO', 'RECHAZADO', 'REPROGRAMADO'].includes(entrega.estado_logistico);

            if (esPoolItem) {
                const enPausaPm = Boolean(state.ruta && state.ruta.en_pausa);
                const cajasPendPm = Number(entrega.cajas_pendientes_entrega ?? Math.max(0, Number(entrega.cajas_aprobadas_qc || 0) - Number(entrega.cajas_entregadas || 0)));
                const cajasCuarPm = Number(entrega.cajas_cuarentena_qc || 0);
                const disablePmBtn = completado || enPausaPm;
                const txtPmBtn = completado
                    ? (entrega.estado_logistico === 'ENTREGADO_PARCIAL' ? '✓ Entrega Parcial OK' : '✓ Entregado')
                    : (enPausaPm ? 'Pausado' : `✅ Entregar (${cajasPendPm} caja${cajasPendPm === 1 ? '' : 's'})`);
                const bgPmBtn = completado ? '#dcfce7' : (enPausaPm ? '#cbd5e1' : '#4f46e5');
                const colPmBtn = completado ? '#166534' : (enPausaPm ? '#94a3b8' : 'white');
                const rotList = Array.isArray(entrega.pool_meta?.rotulos_aprobados) ? entrega.pool_meta.rotulos_aprobados : [];

                return `
                    <div class="pedido-item" style="display: flex; flex-direction: column; padding: 0.75rem 0.65rem; margin-top: 0.35rem; border-radius: 8px; background: #ffffff; border: 1px solid #c7d2fe; gap: 7px;">
                        <div style="display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 6px;">
                            <div style="font-weight: 800; color: #3730a3; display: flex; align-items: center; gap: 6px; flex-wrap: wrap;">
                                <span>🤝 Pool · ${entrega.codigo_orden || entrega.id_presupuesto}</span>
                                <span style="font-size:0.72rem; background:#e0e7ff; color:#3730a3; padding:2px 6px; border-radius:4px;">${entrega.productor_marca || ''}</span>
                            </div>
                            <span style="font-size: 0.72rem; font-weight: 800; padding: 2px 7px; border-radius: 4px; background: ${completado ? '#dcfce7' : '#e0e7ff'}; color: ${completado ? '#166534' : '#3730a3'};">
                                ${entrega.estado_logistico}
                            </span>
                        </div>
                        <div style="font-size: 0.84rem; color: #1e293b; font-weight: 700;">
                            📦 ${entrega.producto_nombre || ''} · Aprobadas QC: <strong>${entrega.cajas_aprobadas_qc || 0}</strong> · Entregadas: <strong>${entrega.cajas_entregadas || 0}</strong>
                        </div>
                        ${rotList.length > 0 ? `<div style="font-size:0.74rem; color:#475569;">🏷️ Rótulos: <code>${rotList.join(', ')}</code></div>` : ''}
                        ${cajasCuarPm > 0 ? `<div style="font-size:0.78rem; font-weight:800; color:#92400e; background:#fef3c7; border:1px solid #f59e0b; padding:4px 8px; border-radius:6px;">⚠️ Atención: ${cajasCuarPm} caja(s) retenida(s) en cuarentena QC. Entregar únicamente las ${cajasPendPm} aprobadas.</div>` : ''}
                        ${entrega.foto_entrega_url ? `<div style="font-size:0.76rem;"><a href="${entrega.foto_entrega_url}" target="_blank" style="color:#4f46e5; font-weight:700;">📷 Ver foto de entrega</a></div>` : ''}
                        ${entrega.cliente?.telefono ? `<div style="font-size: 0.82rem; font-weight: 700;"><a href="tel:${entrega.cliente.telefono}" style="color: #0284c7; text-decoration: none;">📞 Llamar: ${entrega.cliente.telefono}</a></div>` : ''}
                        <div style="display: flex; flex-wrap: wrap; gap: 6px; justify-content: flex-end; margin-top: 4px;">
                            ${!completado ? `
                            <button class="btn-confirmar-sm"
                                    onclick="window.quitarPedido('${entrega.id_presupuesto}')"
                                    style="padding: 0.5rem; font-weight: bold; border-radius: 0.5rem; background: #fee2e2; color: #dc2626; border: 1px solid #fca5a5;">
                                ❌ Quitar
                            </button>
                            <button class="btn-confirmar-sm"
                                    onclick="window.registrarIncidencia('${entrega.id_presupuesto}', false)"
                                    ${enPausaPm ? 'disabled' : ''}
                                    style="padding: 0.5rem 0.7rem; font-weight: bold; border-radius: 0.5rem; background: #ffedd5; color: #ea580c; border: 1px solid #fed7aa;">
                                ⚠️ No Entregado
                            </button>
                            ` : ''}
                            <button class="btn-confirmar-sm"
                                    onclick="confirmarEntrega('${entrega.id_presupuesto}', 'pool_mayorista')"
                                    ${disablePmBtn ? 'disabled' : ''}
                                    style="padding: 0.5rem 1rem; font-weight: bold; border-radius: 0.5rem; background: ${bgPmBtn}; color: ${colPmBtn}; border: none; min-width: 155px;">
                                ${txtPmBtn}
                            </button>
                        </div>
                    </div>
                `;
            }

            if (esNodoLocalItem) {
                const enPausaNl = Boolean(state.ruta && state.ruta.en_pausa);
                const disableNlBtn = completado || enPausaNl;
                const txtNlBtn = completado
                    ? (entrega.estado_logistico === 'REPROGRAMADO' ? '🔄 Reprogramado' : '✓ Entregado')
                    : (enPausaNl ? 'Pausado' : '✅ Confirmar Entrega');
                const bgNlBtn = completado ? '#dcfce7' : (enPausaNl ? '#cbd5e1' : '#059669');
                const colNlBtn = completado ? '#166534' : (enPausaNl ? '#94a3b8' : 'white');
                const itemsNlHtml = Array.isArray(entrega.items) && entrega.items.length > 0
                    ? `<ul style="margin: 6px 0 0 0; padding-left: 1.1rem; font-size: 0.78rem; color: #334155;">${entrega.items.map(it => `<li><strong>${it.cantidad}x</strong> ${it.descripcion || it.nombre_oficial_lamda}</li>`).join('')}</ul>`
                    : '';
                const altNl = (entrega.tiene_alternativo_activo && entrega.entrega_alternativa)
                    ? entrega.entrega_alternativa
                    : null;
                const telAltLimpio = altNl?.telefono_alternativo ? String(altNl.telefono_alternativo).replace(/[^\d+]/g, '') : '';
                const altNlHtml = altNl ? `
                    <details class="nl-alt-details" data-testid="nl-alt-details-${entrega.id_presupuesto}"
                        style="margin-top: 2px; border: 1.5px solid #f59e0b; border-radius: 8px; background: #fffbeb; padding: 7px 9px;">
                        <summary data-testid="nl-alt-summary-${entrega.id_presupuesto}"
                            style="cursor: pointer; font-weight: 800; font-size: 0.82rem; color: #92400e; list-style: none;">
                            🔁 Ver punto alternativo (${altNl.emoji || '📍'} ${altNl.alias || 'Alternativo'})
                        </summary>
                        <div style="margin-top: 7px; padding-top: 7px; border-top: 1px dashed #fcd34d; font-size: 0.8rem; color: #78350f; display: flex; flex-direction: column; gap: 4px;">
                            <div><strong>📍 Dirección:</strong> ${altNl.direccion_legible || ''}${altNl.piso_depto ? ` (${altNl.piso_depto})` : ''}${altNl.localidad ? ` · ${altNl.localidad}` : ''}</div>
                            ${altNl.franja_horaria ? `<div><strong>🕒 Horario:</strong> ${altNl.franja_horaria}</div>` : ''}
                            ${altNl.condicion ? `<div><strong>📌 Condición:</strong> ${altNl.condicion}</div>` : ''}
                            ${altNl.persona_autorizada ? `<div><strong>👤 Recibe:</strong> ${altNl.persona_autorizada}</div>` : ''}
                            ${altNl.referencia ? `<div><strong>📝 Ref.:</strong> ${altNl.referencia}</div>` : ''}
                            <div style="display: flex; flex-wrap: wrap; gap: 6px; margin-top: 4px;">
                                ${telAltLimpio ? `
                                    <a href="tel:${telAltLimpio}" style="padding: 6px 10px; border-radius: 6px; background: #ffffff; border: 1px solid #0284c7; color: #0284c7; font-weight: 800; font-size: 0.78rem; text-decoration: none;">
                                        📞 Llamar (${altNl.telefono_alternativo})
                                    </a>
                                ` : ''}
                                <button type="button" data-testid="nl-alt-maps-${entrega.id_presupuesto}"
                                    onclick="navegarAEntrega(${altNl.latitud ?? 'null'}, ${altNl.longitud ?? 'null'}, '${encodeURIComponent(altNl.direccion_legible || '')}')"
                                    style="padding: 6px 11px; border-radius: 6px; background: #f59e0b; color: #ffffff; border: none; font-weight: 800; font-size: 0.78rem; cursor: pointer;">
                                    📍 Ir al alternativo (Google Maps)
                                </button>
                            </div>
                        </div>
                    </details>
                ` : '';

                return `
                    <div class="pedido-item" style="display: flex; flex-direction: column; padding: 0.75rem 0.65rem; margin-top: 0.35rem; border-radius: 8px; background: #ffffff; border: 1px solid #a7f3d0; gap: 8px;">
                        <div style="display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 6px;">
                            <div style="font-weight: 800; color: #065f46; display: flex; align-items: center; gap: 6px; flex-wrap: wrap;">
                                <span>🛵 ${entrega.nodo_nombre_marca || 'Tienda'} · #${entrega.codigo_pedido || entrega.id_presupuesto}</span>
                                ${entrega.numero_tracking ? `<code style="font-size: 0.72rem; background: #ecfdf5; color: #047857; padding: 1px 6px; border-radius: 4px; border: 1px solid #6ee7b7;">${entrega.numero_tracking}</code>` : ''}
                            </div>
                            <span style="font-size: 0.72rem; font-weight: 800; padding: 2px 7px; border-radius: 4px; background: ${completado ? '#dcfce7' : '#d1fae5'}; color: #065f46;">
                                ${entrega.estado_logistico}
                            </span>
                        </div>
                        ${(entrega.domicilio_alias || entrega.franja_corta) ? `<div style="font-size: 0.78rem; font-weight: 800; color: #065f46; background: #d1fae5; padding: 4px 8px; border-radius: 5px; display: inline-block; align-self: flex-start;">${[entrega.domicilio_alias ? `${entrega.domicilio_emoji || '🏠'} ${entrega.domicilio_alias}` : '', entrega.franja_corta ? `🕒 ${entrega.franja_corta}` : ''].filter(Boolean).join(' · ')}</div>` : ''}
                        ${entrega.ventana_estimada_label ? `<div style="font-size: 0.76rem; font-weight: 800; color: #1d4ed8; background: #eff6ff; padding: 3px 8px; border-radius: 5px; display: inline-block; align-self: flex-start; border: 1px solid #bfdbfe;">🕒 Estimado: ${entrega.ventana_estimada_label}</div>` : ''}
                        ${entrega.alternativa_promovida ? `<div style="font-size: 0.76rem; font-weight: 800; color: #0369a1; background: #e0f2fe; padding: 3px 8px; border-radius: 5px; display: inline-block; align-self: flex-start;">⇄ Destino alternativo promovido</div>` : ''}
                        ${entrega.entregado_en_alternativo ? `<div style="font-size: 0.76rem; font-weight: 800; color: #15803d; background: #dcfce7; padding: 3px 8px; border-radius: 5px; display: inline-block; align-self: flex-start;">✓ Entregado en punto alternativo</div>` : ''}
                        ${(entrega.entregado_a_tercero && entrega.entrega_tercero) ? `<div style="font-size: 0.78rem; font-weight: 800; color: #92400e; background: #fef3c7; padding: 4px 8px; border-radius: 5px; border-left: 3px solid #d97706;">🤝 Recibió tercero: ${entrega.entrega_tercero.nombre || 'Tercero'}${entrega.entrega_tercero.lugar_referencia ? ` · ${entrega.entrega_tercero.lugar_referencia}` : ''}${entrega.entrega_tercero.telefono ? ` · Tel: ${entrega.entrega_tercero.telefono}` : ''}${entrega.foto_entrega_url ? ` · <a href="${entrega.foto_entrega_url}" target="_blank" style="color:#b45309; text-decoration:underline;">📷 Ver foto</a>` : ''}</div>` : (entrega.foto_entrega_url ? `<div style="font-size: 0.76rem;"><a href="${entrega.foto_entrega_url}" target="_blank" style="color:#047857; font-weight:700;">📷 Ver foto de entrega</a></div>` : '')}
                        ${entrega.referencias_domicilio ? `<div style="font-size: 0.8rem; color: #065f46; background: #ecfdf5; padding: 5px 8px; border-radius: 5px; border-left: 3px solid #10b981;">📝 ${entrega.referencias_domicilio}</div>` : ''}
                        ${entrega.cliente?.telefono ? `<div style="font-size: 0.82rem; font-weight: 700;"><a href="tel:${entrega.cliente.telefono}" style="color: #0284c7; text-decoration: none;">📞 Llamar: ${entrega.cliente.telefono}</a></div>` : ''}
                        ${altNlHtml}
                        ${itemsNlHtml}
                        <div style="display: flex; flex-wrap: wrap; gap: 6px; justify-content: flex-end; margin-top: 4px;">
                            ${!completado ? `
                            <button class="btn-confirmar-sm"
                                    data-testid="nl-movil-btn-pin-${entrega.id_presupuesto}"
                                    onclick="window.abrirModalPinNodoLocalMovil(${Number(entrega.pedido_nodo_id || String(entrega.id_presupuesto).replace(/^NL-/i, ''))})"
                                    style="padding: 0.5rem 0.7rem; font-weight: bold; border-radius: 0.5rem; background: #f0f9ff; color: #0369a1; border: 1px solid #7dd3fc;">
                                📍 Corregir pin
                            </button>
                            <button class="btn-confirmar-sm"
                                    onclick="window.quitarPedido('${entrega.id_presupuesto}')"
                                    style="padding: 0.5rem; font-weight: bold; border-radius: 0.5rem; background: #fee2e2; color: #dc2626; border: 1px solid #fca5a5;">
                                ❌ Quitar
                            </button>
                            <button class="btn-confirmar-sm"
                                    onclick="window.registrarIncidencia('${entrega.id_presupuesto}', false)"
                                    ${enPausaNl ? 'disabled' : ''}
                                    style="padding: 0.5rem 0.7rem; font-weight: bold; border-radius: 0.5rem; background: #ffedd5; color: #ea580c; border: 1px solid #fed7aa;">
                                ⚠️ No Entregado
                            </button>
                            ` : ''}
                            <button class="btn-confirmar-sm"
                                    onclick="confirmarEntrega('${entrega.id_presupuesto}', 'nodo_local')"
                                    ${disableNlBtn ? 'disabled' : ''}
                                    style="padding: 0.5rem 1rem; font-weight: bold; border-radius: 0.5rem; background: ${bgNlBtn}; color: ${colNlBtn}; border: none; min-width: 145px;">
                                ${txtNlBtn}
                            </button>
                        </div>
                    </div>
                `;
            }

            if (esVisitaItem) {
                const codProsp = entrega.codigo_prospecto || entrega.cliente?.id || String(entrega.id_presupuesto);
                const idProspReal = entrega.id_prospecto_real || String(entrega.id_presupuesto).replace('PR-', '');
                const esClienteActivoVisita = entrega.origen_contacto === 'CLIENTE_ACTIVO' || String(entrega.rubro || '').includes('Cliente Activo');
                const enPausa = Boolean(state.ruta && state.ruta.en_pausa);
                const esNoEncontrada = entrega.estado_logistico === 'RECHAZADO'
                    || ['NO_ENCONTRADO', 'NO_CONCRETADA'].includes(entrega.estado_ruta)
                    || entrega.estado_prospecto === 'DESCARTADO'
                    || String(entrega.notas || '').includes('No concretada:');
                const disableVisitaBtn = completado || enPausa;
                const txtVisitaBtn = completado
                    ? (esNoEncontrada ? '🚫 No Encontrado' : '✅ Visitado')
                    : (enPausa ? 'Pausado' : (esClienteActivoVisita ? '✅ Registrar Paso' : '🤝 Registrar Visita'));
                const bgVisitaBtn = completado ? (esNoEncontrada ? '#fee2e2' : '#dcfce7') : (enPausa ? '#cbd5e1' : '#0d9488');
                const colVisitaBtn = completado ? (esNoEncontrada ? '#991b1b' : '#166534') : (enPausa ? '#94a3b8' : 'white');

                return `
                    <div class="pedido-item" style="display: flex; justify-content: space-between; align-items: center; padding: 0.75rem 0.65rem; margin-top: 0.35rem; border-radius: 8px; background: #f0fdfa; border: 1px solid #99f6e4; flex-wrap: wrap; gap: 8px;">
                        <div style="flex: 1; min-width: 160px;">
                            <div style="font-weight: 800; color: #0f766e; display: flex; align-items: center; flex-wrap: wrap; gap: 6px;">
                                <span>${esClienteActivoVisita ? `⭐ Visita a Cliente Activo (${codProsp})` : `🎯 Visita Contacto (${codProsp})`}</span>
                                <span style="font-size: 0.7rem; color: ${completado ? (esNoEncontrada ? '#991b1b' : '#166534') : '#115e59'}; background: ${completado ? (esNoEncontrada ? '#fee2e2' : '#dcfce7') : '#ccfbf1'}; border: 1px solid ${completado ? (esNoEncontrada ? '#fca5a5' : '#bbf7d0') : '#5eead4'}; padding: 2px 6px; border-radius: 4px; font-weight: bold;">
                                    ${completado ? (esNoEncontrada ? '🚫 LOCAL NO ENCONTRADO' : '✅ VISITADO') : (esClienteActivoVisita ? '⭐ Servicio / Sin Pedido' : `🏷️ ${entrega.rubro || 'Comercio'}`)}
                                </span>
                            </div>
                            ${entrega.contacto_nombre || entrega.telefono_whatsapp ? `
                                <div style="font-size: 0.8rem; color: #7c2d12; margin-top: 4px; font-weight: 600;">
                                    ${entrega.contacto_nombre ? `👤 ${entrega.contacto_nombre} (${entrega.contacto_rol || 'Contacto'}) ` : ''}
                                    ${entrega.telefono_whatsapp ? `📱 ${entrega.telefono_whatsapp}` : ''}
                                </div>
                            ` : ''}
                            ${entrega.notas ? `
                                <div style="font-size: 0.76rem; color: #9a3412; margin-top: 4px; background: rgba(255,255,255,0.65); padding: 4px 7px; border-radius: 5px; line-height: 1.3;">
                                    💡 <i>${entrega.notas}</i>
                                </div>
                            ` : ''}
                        </div>
                        <div style="display: flex; flex-wrap: wrap; gap: 6px; justify-content: flex-end;">
                            ${!completado ? `
                            <button class="btn-confirmar-sm" 
                                    onclick="window.quitarPedido('${entrega.id_presupuesto}')" 
                                    style="padding: 0.5rem; font-weight: bold; border-radius: 0.5rem; background: #fee2e2; color: #dc2626; border: 1px solid #fca5a5;">
                                ❌ Quitar
                            </button>
                            <button class="btn-confirmar-sm" 
                                    onclick="window.registrarVisitaNoConcretadaEnRuta('${idProspReal}')" 
                                    ${enPausa ? 'disabled' : ''}
                                    style="padding: 0.5rem 0.75rem; font-weight: bold; border-radius: 0.5rem; background: #fff1f2; color: #be123c; border: 1px solid #fda4af; box-shadow: 0 1px 2px rgba(0,0,0,0.05);">
                                🚫 No Encontrado
                            </button>
                            ` : ''}
                            <button class="btn-confirmar-sm" 
                                     onclick="window.abrirModalVisitaPreventaEnRuta('${idProspReal}')" 
                                    ${disableVisitaBtn ? 'disabled' : ''}
                                    style="padding: 0.5rem 1rem; font-weight: bold; border-radius: 0.5rem; background: ${bgVisitaBtn}; color: ${colVisitaBtn}; border: none; min-width: 135px; box-shadow: 0 2px 4px rgba(234,88,12,0.2);">
                                ${txtVisitaBtn}
                            </button>
                        </div>
                    </div>
                `;
            }

            if (esSobreItem) {
                const codSobre = entrega.codigo_sobre || String(entrega.id_presupuesto).replace('SOB-', '');
                const idSobreReal = entrega.id_sobre_real || String(entrega.id_presupuesto).replace('SOB-', '');
                const montoSobre = parseFloat(entrega.monto_declarado || 0);
                const tieneFotos = Boolean(entrega.foto_frente_url || entrega.foto_dorso_url);
                const enPausa = Boolean(state.ruta && state.ruta.en_pausa);
                const disableSobreBtn = completado || enPausa;
                const txtSobreBtn = completado ? '✓ Sobre Retirado' : (enPausa ? 'Pausado' : '💵 Retirar Sobre');
                const bgSobreBtn = completado ? '#dcfce7' : (enPausa ? '#cbd5e1' : '#7c3aed');
                const colSobreBtn = completado ? '#166534' : (enPausa ? '#94a3b8' : 'white');

                return `
                    <div class="pedido-item" style="display: flex; justify-content: space-between; align-items: center; padding: 0.75rem 0.6rem; margin-top: 0.35rem; border-radius: 8px; background: #f5f3ff; border: 1px solid #ddd6fe; flex-wrap: wrap; gap: 8px;">
                        <div style="flex: 1; min-width: 150px;">
                            <div style="font-weight: 800; color: #5b21b6; display: flex; align-items: center; flex-wrap: wrap; gap: 6px;">
                                <span>💵 Sobre #${codSobre}</span>
                                <span style="font-size: 0.7rem; color: ${completado ? '#166534' : '#6d28d9'}; background: ${completado ? '#dcfce7' : '#ede9fe'}; border: 1px solid ${completado ? '#bbf7d0' : '#c4b5fd'}; padding: 2px 6px; border-radius: 4px; font-weight: bold;">
                                    ${completado ? '✅ RETIRADO' : '⏳ LISTO P/ RETIRAR'}
                                </span>
                            </div>
                            <div style="font-size: 0.9rem; font-weight: 800; color: #6d28d9; margin-top: 4px; display: flex; align-items: center; gap: 8px;">
                                <span>💰 $${montoSobre.toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
                                ${tieneFotos ? `<button type="button" onclick="window.verFotosSobreMovil('${codSobre}', '${entrega.foto_frente_url || ''}', '${entrega.foto_dorso_url || ''}')" style="background: #ede9fe; color: #5b21b6; border: 1px solid #c4b5fd; border-radius: 4px; padding: 2px 8px; font-size: 0.75rem; font-weight: bold; cursor: pointer;">📷 Fotos</button>` : ''}
                            </div>
                        </div>
                        <div style="display: flex; flex-wrap: wrap; gap: 6px; justify-content: flex-end;">
                            ${!completado ? `
                            <button class="btn-confirmar-sm" 
                                    onclick="window.quitarPedido('${entrega.id_presupuesto}')" 
                                    style="padding: 0.5rem; font-weight: bold; border-radius: 0.5rem; background: #fee2e2; color: #dc2626; border: 1px solid #fca5a5; box-shadow: 0 1px 2px rgba(0,0,0,0.05);">
                                ❌ Quitar
                            </button>
                            ` : `
                            <button class="btn-confirmar-sm" 
                                    onclick="window.enviarAvisoSobreRetirado('${idSobreReal}', '${codSobre}')" 
                                    style="padding: 0.5rem 0.75rem; font-weight: bold; border-radius: 0.5rem; background: #25d366; color: white; border: none; box-shadow: 0 2px 4px rgba(37,211,102,0.25);">
                                📲 Avisar WhatsApp
                            </button>
                            `}
                            <button class="btn-confirmar-sm" 
                                    onclick="window.confirmarRetiroSobreEnRuta('${idSobreReal}', '${codSobre}')" 
                                    ${disableSobreBtn ? 'disabled' : ''}
                                    style="padding: 0.5rem 1rem; font-weight: bold; border-radius: 0.5rem; background: ${bgSobreBtn}; color: ${colSobreBtn}; border: none; min-width: 120px; box-shadow: 0 2px 4px rgba(124,58,237,0.2);">
                                ${txtSobreBtn}
                            </button>
                        </div>
                    </div>
                `;
            }

            const esOrdenTratamiento = entrega.estado === 'Orden de Tratamiento';
            const esOrdenRetiro = esOrdenRetiroComercial(entrega);
            const esEntregaTratamiento = esOrdenTratamiento && entrega.estado_tratamiento === 'COMPLETADO';
            const esItemRetiro = (esOrdenTratamiento && !esEntregaTratamiento) || esOrdenRetiro;
            
            const lomasoft = entrega.comprobante_lomasoft || entrega.id_factura_lomasoft;
            let badgeBillingHTML = '';
            if (!esOrdenTratamiento && !esOrdenRetiro) {
                if (entrega.esta_facturado || lomasoft || entrega.factura_estado === 'APROBADA') {
                    badgeBillingHTML = `<span style="font-size: 0.70rem; color: white; background: #10b981; padding: 2px 6px; border-radius: 4px; font-weight: bold;">🧾 Facturado</span>`;
                } else if (entrega.factura_estado === 'BORRADOR' || entrega.estado === 'Enviado a Facturación') {
                    badgeBillingHTML = `<span style="font-size: 0.70rem; color: white; background: #f59e0b; padding: 2px 6px; border-radius: 4px; font-weight: bold;">📄 Enviado</span>`;
                } else {
                    badgeBillingHTML = `<span style="font-size: 0.70rem; color: white; background: #475569; padding: 2px 6px; border-radius: 4px; font-weight: bold; cursor: pointer;" onclick="event.stopPropagation(); Swal.fire('Pendiente', 'Pedido pendiente de facturar', 'info')">⏳ Pte. Facturación</span>`;
                }
            } else if (esOrdenRetiro) {
                badgeBillingHTML = `<span style="font-size: 0.70rem; color: white; background: ${completado ? '#16a34a' : '#ea580c'}; padding: 2px 7px; border-radius: 4px; font-weight: 800;">${completado ? '✅ RETIRADO' : '🔄 RETIRO DE MERCADERÍA'}</span>`;
            }
            const badgeLomasoft = badgeBillingHTML;

            let textoBoton = completado ? (esItemRetiro ? '✓ Retirado' : '✓ Entregado') : (esItemRetiro ? '🔄 Retirar' : 'Entregar');
            let backgroundBoton = completado ? '#dcfce7' : (esItemRetiro ? '#ea580c' : '#2563eb');
            let colorTextoBoton = completado ? '#166534' : 'white';
            
            let detalleRetiroHTML = '';
            let btnCompletarCargaHTML = '';
            let disableMainBtn = completado;

            // Bloqueo táctil por Pausa de Telemetría (Regla de Negocio)
            if (state.ruta && state.ruta.en_pausa) {
                disableMainBtn = true;
                backgroundBoton = '#cbd5e1';
                colorTextoBoton = '#94a3b8';
                textoBoton = 'Pausado';
            }

            if (esOrdenTratamiento) {
                const tieneCheckin = entrega.detalles && entrega.detalles.length > 0;
                
                if (tieneCheckin) {
                    const d = entrega.detalles[0]; // Aggregate array has the JSON payload
                    const tipoBultoTxt = d.tipo_bulto ? `${escRetiroHtml(d.tipo_bulto)}` : 'bulto(s)';
                    const etiTxt = (!d.sin_datos_etiqueta && (d.codigo_articulo_informado || d.numero_lote_informado))
                        ? `🏷️ ${[d.codigo_articulo_informado ? `Art. ${escRetiroHtml(d.codigo_articulo_informado)}` : '', d.numero_lote_informado ? `Lote ${escRetiroHtml(d.numero_lote_informado)}` : ''].filter(Boolean).join(' · ')}`
                        : (d.motivo_sin_etiqueta ? `🏷️ Sin etiqueta: ${escRetiroHtml(d.motivo_sin_etiqueta)}` : '');
                    const respNom = [entrega.responsable_nombre, entrega.responsable_apellido].filter(Boolean).join(' ').trim();
                    const respFull = [respNom, entrega.responsable_cargo ? `(${entrega.responsable_cargo})` : '', entrega.responsable_celular].filter(Boolean).join(' · ');

                    detalleRetiroHTML = `
                        <div style="font-size: 0.8rem; color: ${esEntregaTratamiento ? '#1e40af' : '#15803d'}; background: ${esEntregaTratamiento ? '#dbeafe' : '#dcfce7'}; padding: 6px 8px; border-radius: 6px; margin-top: 5px; display: block;">
                            <div><strong>${esEntregaTratamiento ? '📦 Entrega de Tratamiento' : '✅ Pre-retiro Listo'}</strong> · ${d.bultos || 1} ${tipoBultoTxt} · <strong>${d.kilos} kg</strong> · ${escRetiroHtml(d.descripcion_externa || '')}</div>
                            ${d.motivo ? `<div style="font-size: 0.75rem; margin-top: 2px; color: #334155;">Motivo: ${escRetiroHtml(d.motivo)}</div>` : ''}
                            ${etiTxt ? `<div style="font-size: 0.74rem; margin-top: 2px; color: #0f172a;">${etiTxt}</div>` : ''}
                            ${respFull ? `<div style="font-size: 0.74rem; margin-top: 2px; color: #475569;">👤 ${escRetiroHtml(respFull)}</div>` : ''}
                        </div>
                    `;
                    if (!esEntregaTratamiento && !(state.ruta && state.ruta.en_pausa)) {
                        btnCompletarCargaHTML = `
                            <button class="btn-confirmar-sm" 
                                    onclick="window.abrirModalContingencia('${entrega.hash}', true, false)" 
                                    style="padding: 0.5rem; font-weight: bold; border-radius: 0.5rem; background: #f3f4f6; color: #4b5563; border: 1px solid #d1d5db; box-shadow: 0 1px 2px rgba(0,0,0,0.05);">
                                ✏️ Modificar
                            </button>
                            ${completado ? `
                            ${entrega.hash ? `
                            <button class="btn-confirmar-sm"
                                    id="btn-pdf-view-${entrega.hash}"
                                    onclick="window.descargarYCompartirPDF('${entrega.hash}', false)"
                                    title="Ver comprobante PDF de respaldo"
                                    style="padding: 0.45rem 0.6rem; font-weight: 700; font-size: 0.78rem; border-radius: 0.5rem; background: #f8fafc; color: #475569; border: 1px solid #cbd5e1;">
                                📄 PDF
                            </button>
                            ` : ''}
                            <button class="btn-confirmar-sm" 
                                    onclick="window.anularRetiroEnRuta(${entrega.id_orden_real})" 
                                    style="padding: 0.5rem; font-weight: bold; border-radius: 0.5rem; background: #fee2e2; color: #dc2626; border: 1px solid #fca5a5; box-shadow: 0 1px 2px rgba(0,0,0,0.05);">
                                🗑️ Anular
                            </button>
                            ` : ''}
                        `;
                    }
                } else {
                    const linkEnvTxt = entrega.ultimo_envio_checkin_at ? ' · 📲 Link enviado' : '';
                    detalleRetiroHTML = `
                        <div style="font-size: 0.8rem; color: #b45309; background: #fef3c7; padding: 5px 8px; border-radius: 6px; margin-top: 5px; display: inline-block; font-weight: 700;">
                            ⏳ Check-in Pendiente${linkEnvTxt}
                        </div>
                    `;
                    btnCompletarCargaHTML = `
                        ${!(state.ruta && state.ruta.en_pausa) ? `
                        <button class="btn-confirmar-sm" 
                                onclick="window.abrirModalContingencia('${entrega.hash}', false, true)" 
                                style="padding: 0.5rem 0.75rem; font-weight: bold; border-radius: 0.5rem; background: #fef08a; color: #854d0e; border: 1px solid #fde047; box-shadow: 0 1px 2px rgba(0,0,0,0.05);">
                            📝 Relevar y Retirar
                        </button>
                        ` : ''}
                        <button class="btn-confirmar-sm" 
                                onclick="window.EnvioCheckinRetiroModal && window.EnvioCheckinRetiroModal.abrirParaOrden(${entrega.id_orden_real}, { apiBaseUrl: API_BASE_URL, onDone: () => cargarRutaActiva() })" 
                                style="padding: 0.5rem 0.7rem; font-weight: bold; border-radius: 0.5rem; background: #dcfce7; color: #166534; border: 1px solid #86efac; box-shadow: 0 1px 2px rgba(0,0,0,0.05);">
                            📲 Link
                        </button>
                    `;
                    disableMainBtn = true;
                    backgroundBoton = '#cbd5e1';
                    colorTextoBoton = '#94a3b8';
                }
            }

            const estiloFilaItem = esOrdenRetiro
                ? 'display: flex; justify-content: space-between; align-items: center; padding: 0.75rem 0.65rem; margin-top: 0.35rem; border-radius: 8px; background: #fff7ed; border: 1px solid #fdba74; flex-wrap: wrap; gap: 8px;'
                : 'display: flex; justify-content: space-between; align-items: center; padding: 0.75rem 0; border-bottom: 1px solid #f1f5f9; flex-wrap: wrap; gap: 8px;';

            return `
                <div class="pedido-item" style="${estiloFilaItem}">
                    <div style="flex: 1; min-width: 140px;">
                        <div style="font-weight: 700; color: ${esOrdenRetiro ? '#9a3412' : '#475569'}; display: flex; align-items: center; flex-wrap: wrap; gap: 6px;">
                            <span>${(() => {
                                const idStr = String(entrega.id_presupuesto || '');
                                if (esOrdenTratamiento) {
                                    const idRt = idStr.toUpperCase().startsWith('RT-') ? idStr : `RT-${idStr}`;
                                    return `${esEntregaTratamiento ? '📦 Entrega Mant.' : '↩️ Retiro'} #${idRt}`;
                                }
                                if (esOrdenRetiro) return `🔄 Retiro #${idStr}`;
                                return `📦 Pedido #${idStr}`;
                            })()}</span>
                            ${badgeLomasoft}
                        </div>
                        ${entrega.total ? (esOrdenRetiro
                            ? `<div style="font-size: 0.82rem; color: #c2410c; margin-top: 4px; font-weight: 600;">↩️ Valor ref. devolución: $${parseFloat(entrega.total).toFixed(2)}</div>`
                            : `<div style="font-size: 0.85rem; color: #059669; margin-top: 4px;">💰 $${parseFloat(entrega.total).toFixed(2)}</div>`) : ''}
                        ${entrega.ventana_estimada_label ? `<div style="font-size: 0.74rem; color: #1d4ed8; background: #eff6ff; border: 1px solid #bfdbfe; padding: 2px 7px; border-radius: 4px; display: inline-block; margin-top: 4px; font-weight: 700;">🕒 Estimado: ${entrega.ventana_estimada_label}</div>` : ''}
                        ${(entrega.entregado_a_tercero && entrega.entrega_tercero) ? `<div style="font-size: 0.76rem; color: #92400e; background: #fef3c7; border-left: 3px solid #d97706; padding: 3px 7px; border-radius: 4px; margin-top: 4px; font-weight: 700;">🤝 Recibió: ${entrega.entrega_tercero.nombre || entrega.entrega_tercero.receptor_nombre || 'Tercero'}${(entrega.entrega_tercero.lugar_referencia || entrega.entrega_tercero.referencia_lugar) ? ` · ${entrega.entrega_tercero.lugar_referencia || entrega.entrega_tercero.referencia_lugar}` : ''}${entrega.entrega_tercero.telefono ? ` · Tel: ${entrega.entrega_tercero.telefono}` : ''}</div>` : ''}
                        ${detalleRetiroHTML}
                    </div>
                    <div style="display: flex; flex-wrap: wrap; gap: 6px; justify-content: flex-end;">
                        ${btnCompletarCargaHTML}
                        ${!completado ? `
                        <button class="btn-confirmar-sm" 
                                onclick="window.quitarPedido('${entrega.id_presupuesto}')" 
                                style="padding: 0.5rem; font-weight: bold; border-radius: 0.5rem; background: #fee2e2; color: #dc2626; border: 1px solid #fca5a5; box-shadow: 0 1px 2px rgba(0,0,0,0.05);">
                            ❌ Quitar
                        </button>
                        <button class="btn-confirmar-sm" 
                                onclick="window.registrarIncidencia('${entrega.id_presupuesto}', ${esItemRetiro ? 'true' : 'false'})" 
                                ${(state.ruta && state.ruta.en_pausa) ? 'disabled' : ''}
                                style="padding: 0.5rem; font-weight: bold; border-radius: 0.5rem; background: #ffedd5; color: #ea580c; border: 1px solid #fed7aa; box-shadow: 0 1px 2px rgba(0,0,0,0.05);">
                            ${esItemRetiro ? '⚠️ No Retirado' : '⚠️ No Entregado'}
                        </button>
                        ` : `
                        ${!esOrdenTratamiento && !esOrdenRetiro ? `
                        <button class="btn-confirmar-sm" 
                                onclick="confirmarEntrega('${entrega.id_presupuesto}', 'entrega')" 
                                style="padding: 0.5rem 0.75rem; font-weight: bold; border-radius: 0.5rem; background: #25d366; color: white; border: none; box-shadow: 0 2px 4px rgba(37,211,102,0.25);">
                            📲 Avisar WhatsApp
                        </button>
                        ` : ''}
                        ${esItemRetiro ? `
                        <button class="btn-confirmar-sm" 
                                onclick="window.enviarAvisoRetiroMovil('${entrega.id_presupuesto}', ${esOrdenRetiro ? 'true' : 'false'})" 
                                style="padding: 0.5rem 0.75rem; font-weight: bold; border-radius: 0.5rem; background: #25d366; color: white; border: none; box-shadow: 0 2px 4px rgba(37,211,102,0.25);">
                            📲 Avisar WhatsApp
                        </button>
                        ` : ''}
                        `}
                        <button class="btn-confirmar-sm" 
                                onclick="confirmarEntrega('${entrega.id_presupuesto}', '${esOrdenTratamiento && !esItemRetiro ? 'entrega_tratamiento' : (esItemRetiro ? 'retiro' : 'entrega')}')" 
                                ${disableMainBtn ? 'disabled' : ''}
                                style="padding: 0.5rem 1rem; font-weight: bold; border-radius: 0.5rem; background: ${backgroundBoton}; color: ${colorTextoBoton}; border: none; min-width: 100px;">
                            ${textoBoton}
                        </button>
                    </div>
                </div>
            `;
        }).join('');

        return `
            <div class="${claseCard}" data-parada-key="${parada.key}" style="${estiloBorde} box-shadow: 0 4px 6px -1px rgba(0,0,0,0.1); margin-bottom: 1.5rem; transition: all 0.2s ease;">
                <div class="entrega-header" style="margin-top: 8px;">
                    <div class="entrega-numero" style="background: ${esNodoLocalParada ? '#059669' : (esVisitaPreventaParada ? '#ea580c' : (esSoloSobre ? '#7c3aed' : (esParadaMixtaEntregaRetiro ? '#ea580c' : (esRetiro ? '#d35400' : (esEntregaTratamientoParada ? '#2563eb' : '#1e3a8a')))))}; opacity: 0.9;">
                        ${index + 1}
                    </div>
                    <div style="flex: 1;">${headerBadgeHTML}</div>
                    <div style="display: flex; gap: 0.25rem;">
                        <button onclick="window.moverParada('${parada.key}', -1)" ${index === 0 ? 'disabled style="opacity:0.3;"' : ''} class="btn-ordenar" style="padding: 6px 14px; background: #e2e8f0; color: #334155; border: none; border-radius: 6px; font-weight: bold; font-size: 1.1rem; box-shadow: 0 1px 2px rgba(0,0,0,0.1);">↑</button>
                        <button onclick="window.moverParada('${parada.key}', 1)" ${index === paradas.length - 1 ? 'disabled style="opacity:0.3;"' : ''} class="btn-ordenar" style="padding: 6px 14px; background: #e2e8f0; color: #334155; border: none; border-radius: 6px; font-weight: bold; font-size: 1.1rem; box-shadow: 0 1px 2px rgba(0,0,0,0.1);">↓</button>
                    </div>
                </div>
                
                <div class="entrega-cliente" style="margin-top: 0.75rem;">
                    <div style="font-size: 1.1rem; font-weight: 800; color: ${esNodoLocalParada ? '#065f46' : (esVisitaPreventaParada ? '#c2410c' : '#1e40af')}; margin-bottom: 0.25rem;">
                        ${esNodoLocalParada ? `🛵 [${primerEntrega.nodo_nombre_marca || 'Tienda'}]` : `[${primerEntrega.cliente.id || 'S/N'}]`} ${primerEntrega.cliente.nombre || 'Cliente sin nombre'}
                    </div>
                    ${esNodoLocalParada ? `<div style="background: #059669; color: white; padding: 2px 7px; border-radius: 4px; font-size: 0.7rem; margin-top: 4px; display: inline-block; font-weight: bold;">🛵 ENTREGA NODO LOCAL${primerEntrega.ruta_maestra_nombre ? ` · ${primerEntrega.ruta_maestra_nombre}` : ''}</div>` : ''}
                    ${esVisitaPreventaParada ? '<div style="background: #ea580c; color: white; padding: 2px 7px; border-radius: 4px; font-size: 0.7rem; margin-top: 4px; display: inline-block; font-weight: bold;">🎯 VISITA DE PREVENTA / PRESENTACIÓN EMPRESA</div>' : ''}
                    ${esSoloSobre ? '<div style="background: #7c3aed; color: white; padding: 2px 6px; border-radius: 4px; font-size: 0.7rem; margin-top: 4px; display: inline-block; font-weight: bold;">💵 PASO A RETIRAR SOBRE</div>' : ''}
                    ${(!esSoloSobre && tieneSobre) ? '<div style="background: #7c3aed; color: white; padding: 2px 6px; border-radius: 4px; font-size: 0.7rem; margin-top: 4px; margin-right: 4px; display: inline-block; font-weight: bold;">💵 + RETIRAR SOBRE</div>' : ''}
                    ${esParadaMixtaEntregaRetiro ? '<div style="background: #ea580c; color: white; padding: 2px 7px; border-radius: 4px; font-size: 0.7rem; margin-top: 4px; margin-right: 4px; display: inline-block; font-weight: 800;">📦 ENTREGA + 🔄 RETIRO</div>' : ''}
                    ${esRetiro ? '<div style="background: #e67e22; color: white; padding: 2px 7px; border-radius: 4px; font-size: 0.7rem; margin-top: 4px; display: inline-block; font-weight: 800;">🔄 RETIRO DE MERCADERÍA</div>' : ''}
                    ${esEntregaTratamientoParada ? '<div style="background: #2563eb; color: white; padding: 2px 6px; border-radius: 4px; font-size: 0.7rem; margin-top: 4px; display: inline-block;">ENTREGA MANTENIMIENTO</div>' : ''}
                </div>
                
                <div class="entrega-direccion" style="margin-top: 0.5rem; padding-bottom: 0.75rem; border-bottom: 2px dashed #e2e8f0; font-size: 0.9rem;">
                    📍 ${primerEntrega.domicilio.direccion || 'Sin dirección'}
                    ${primerEntrega.domicilio.localidad ? `<br><small style="color: #64748b; margin-left: 1.5rem;">${primerEntrega.domicilio.localidad}</small>` : ''}
                    ${dropdownDomicilios}
                </div>
                
                <div class="entregas-lista-interna" style="margin-bottom: 1rem;">
                    ${pedidosListHTML}
                </div>
                
                <div class="entrega-actions">
                    <button class="btn-navegar" onclick="navegarAEntrega(${primerEntrega.domicilio.latitud || 'null'}, ${primerEntrega.domicilio.longitud || 'null'}, '${encodeURIComponent(primerEntrega.domicilio.direccion || '')}')"
                            style="width: 100%; padding: 0.85rem; background: #f8fafc; color: #2563eb; border: 2px solid #bfdbfe; border-radius: 0.5rem; font-weight: bold; font-size: 1rem;">
                        🗺️ Abrir GPS al Domicilio
                    </button>
                </div>
            </div>
        `;
    }).join('');

    container.classList.add('fade-in');
}

function agruparEntregasEnParadas(entregas) {
    if (!entregas || entregas.length === 0) return [];

    const normCid = (e) => String(e.cliente?.id || '').trim().replace(/^0+/, '');
    const prioridadInternaItem = (e) => {
        if (e.es_sobre_efectivo === true || String(e.id_presupuesto).startsWith('SOB-')) return 3;
        if (esOrdenRetiroComercial(e) || (e.estado === 'Orden de Tratamiento' && e.estado_tratamiento !== 'COMPLETADO')) return 2;
        return 1; // Entregas primero
    };

    const paradas = [];
    const mapaParadas = new Map();
    const anclasPorCliente = new Map(); // cid -> Array<{ key, dom }>

    entregas.forEach(entrega => {
        if (entrega.es_nodo_local === true || /^NL-\d+$/i.test(String(entrega.id_presupuesto || ''))) {
            const key = `NL_${entrega.pedido_nodo_id || String(entrega.id_presupuesto).replace(/^NL-/i, '')}`;
            if (!mapaParadas.has(key)) {
                const nuevaParada = { key, entregas: [] };
                paradas.push(nuevaParada);
                mapaParadas.set(key, nuevaParada);
            }
            mapaParadas.get(key).entregas.push(entrega);
            return;
        }
        if (entrega.es_pool_mayorista === true || /^PM-\d+$/i.test(String(entrega.id_presupuesto || ''))) {
            const key = `PM_${entrega.pool_orden_id || String(entrega.id_presupuesto).replace(/^PM-/i, '')}`;
            if (!mapaParadas.has(key)) {
                const nuevaParada = { key, entregas: [] };
                paradas.push(nuevaParada);
                mapaParadas.set(key, nuevaParada);
            }
            mapaParadas.get(key).entregas.push(entrega);
            return;
        }
        if (entrega.es_visita_preventa === true || String(entrega.id_presupuesto || '').startsWith('PR-') || entrega.estado === 'Visita Comercial') {
            const key = `PR_${entrega.id_prospecto_real || String(entrega.id_presupuesto).replace(/^PR-/i, '')}`;
            if (!mapaParadas.has(key)) {
                const nuevaParada = { key, entregas: [] };
                paradas.push(nuevaParada);
                mapaParadas.set(key, nuevaParada);
            }
            mapaParadas.get(key).entregas.push(entrega);
            return;
        }

        const cid = normCid(entrega);
        const candDom = {
            id: entrega.domicilio?.id ?? null,
            direccion: entrega.domicilio?.direccion ?? '',
            latitud: entrega.domicilio?.latitud ?? null,
            longitud: entrega.domicilio?.longitud ?? null
        };

        if (!anclasPorCliente.has(cid)) {
            anclasPorCliente.set(cid, []);
        }
        const anclasCli = anclasPorCliente.get(cid);
        const anclaMatch = anclasCli.find(anc => esMismoPuntoFisicoMovil(anc.dom, candDom, RADIO_MISMO_LOCAL_MOVIL_M));

        let key;
        if (anclaMatch) {
            key = anclaMatch.key;
            if (normalizarCoordMovil(anclaMatch.dom.latitud) === null && normalizarCoordMovil(candDom.latitud) !== null) {
                anclaMatch.dom.latitud = candDom.latitud;
                anclaMatch.dom.longitud = candDom.longitud;
            }
            if (!anclaMatch.dom.id && candDom.id) {
                anclaMatch.dom.id = candDom.id;
            }
            if (esDireccionGenericaMovil(anclaMatch.dom.direccion) && !esDireccionGenericaMovil(candDom.direccion)) {
                anclaMatch.dom.direccion = candDom.direccion;
            }
        } else {
            const idxSuc = anclasCli.length + 1;
            key = `${cid}_${candDom.id || ('loc' + idxSuc)}`;
            anclasCli.push({ key, dom: { ...candDom } });
        }

        if (!mapaParadas.has(key)) {
            const nuevaParada = {
                key: key,
                entregas: []
            };
            paradas.push(nuevaParada);
            mapaParadas.set(key, nuevaParada);
        }

        mapaParadas.get(key).entregas.push(entrega);
    });

    // En paradas con múltiples operaciones (ej: Pedido + Retiro + Sobre), ordenar internamente: Pedido -> Retiro -> Sobre
    paradas.forEach(p => {
        if (p.entregas.length > 1) {
            p.entregas.sort((a, b) => prioridadInternaItem(a) - prioridadInternaItem(b));
        }
    });

    return paradas;
}

/**
 * Recordatorio anti-olvido intra-parada: si al asentar una entrega/retiro/sobre en un local
 * todavía queda otra gestión pendiente en ESA MISMA parada física, alerta de inmediato con acción a 1 toque.
 * Retorna `true` si mostró el recordatorio intra-parada.
 */
window.verificarPendientesMismaParada = async function(idRecienProcesado) {
    try {
        if (!idRecienProcesado || typeof Swal === 'undefined') return false;
        const lista = Array.isArray(state?.entregas) ? state.entregas : [];
        if (lista.length === 0) return false;

        const idBuscado = String(idRecienProcesado).trim().toUpperCase();
        const paradas = agruparEntregasEnParadas(lista);
        const paradaActual = paradas.find(p =>
            p.entregas.some(e => String(e.id_presupuesto || '').trim().toUpperCase() === idBuscado)
        );
        if (!paradaActual || paradaActual.entregas.length <= 1) return false;

        const esPendienteItem = (e) => {
            if (e.es_pool_mayorista || /^PM-\d+$/i.test(String(e.id_presupuesto || ''))) {
                const pendPm = Number(e.cajas_pendientes_entrega ?? Math.max(0, Number(e.cajas_aprobadas_qc || 0) - Number(e.cajas_entregadas || 0)));
                return pendPm > 0;
            }
            return !['ENTREGADO', 'RETIRADO', 'RECHAZADO', 'REPROGRAMADO'].includes(e.estado_logistico);
        };

        const pendientes = paradaActual.entregas.filter(e =>
            String(e.id_presupuesto || '').trim().toUpperCase() !== idBuscado && esPendienteItem(e)
        );
        if (pendientes.length === 0) return false;

        const sig = pendientes[0];
        const nombreCli = paradaActual.entregas[0]?.cliente?.nombre || 'este comercio';

        const describirItemPendiente = (it) => {
            const idStr = String(it.id_presupuesto || '');
            const esSobre = it.es_sobre_efectivo === true || idStr.startsWith('SOB-') || it.estado === 'Sobre de Efectivo';
            const esTrat = it.estado === 'Orden de Tratamiento';
            const esEntMant = esTrat && it.estado_tratamiento === 'COMPLETADO';
            const esRetCom = esOrdenRetiroComercial(it);

            if (esSobre) {
                const codS = it.codigo_sobre || idStr.replace(/^SOB-/i, '');
                return `💵 <strong>Sobre #${escRetiroHtml(codS)}</strong> (retirar sobre físico)`;
            }
            if (esTrat && !esEntMant) {
                const idRt = idStr.toUpperCase().startsWith('RT-') ? idStr : `RT-${idStr}`;
                if (Array.isArray(it.detalles) && it.detalles.length > 0) {
                    const d = it.detalles[0];
                    return `↩️ <strong>Retiro #${escRetiroHtml(idRt)}</strong> (${d.bultos || 1} ${escRetiroHtml(d.tipo_bulto || 'bulto')} · ${d.kilos} kg · ${escRetiroHtml(d.descripcion_externa || 'Pre-retiro listo')})`;
                }
                return `↩️ <strong>Retiro #${escRetiroHtml(idRt)}</strong> (relevar bultos y retirar)`;
            }
            if (esRetCom) {
                return `🔄 <strong>Orden de Retiro #${escRetiroHtml(idStr)}</strong>`;
            }
            if (esEntMant) {
                return `📦 <strong>Entrega Mantenimiento #${escRetiroHtml(idStr)}</strong>`;
            }
            return `📦 <strong>Pedido #${escRetiroHtml(idStr)}</strong>`;
        };

        const sigIdStr = String(sig.id_presupuesto || '');
        const sigEsSobre = sig.es_sobre_efectivo === true || sigIdStr.startsWith('SOB-') || sig.estado === 'Sobre de Efectivo';
        const sigEsTrat = sig.estado === 'Orden de Tratamiento';
        const sigEsEntMant = sigEsTrat && sig.estado_tratamiento === 'COMPLETADO';
        const sigEsRetCom = esOrdenRetiroComercial(sig);
        const sigEsRetiro = (sigEsTrat && !sigEsEntMant) || sigEsRetCom;
        const sigTieneCheckin = sigEsTrat && Array.isArray(sig.detalles) && sig.detalles.length > 0;

        let textoConfirmBtn = '👉 Gestionar ahora';
        if (sigEsSobre) {
            textoConfirmBtn = `💵 Retirar Sobre #${sig.codigo_sobre || sigIdStr.replace(/^SOB-/i, '')}`;
        } else if (sigEsTrat && !sigEsEntMant) {
            textoConfirmBtn = sigTieneCheckin
                ? `🔄 Validar Retiro #${sigIdStr}`
                : `📝 Relevar y Retirar #${sigIdStr}`;
        } else if (sigEsRetCom) {
            textoConfirmBtn = `🔄 Retirar #${sigIdStr} ahora`;
        } else {
            textoConfirmBtn = `📦 Entregar #${sigIdStr} ahora`;
        }

        const tituloModal = pendientes.length === 1
            ? '⚠️ Queda 1 gestión en este local'
            : `⚠️ Quedan ${pendientes.length} gestiones en este local`;

        const resAlerta = await Swal.fire({
            title: tituloModal,
            html: `
                <div style="text-align: left; font-size: 0.92rem; color: #334155;">
                    <p style="margin: 0 0 10px 0;">Antes de retirarte de <strong>${escRetiroHtml(nombreCli)}</strong>, recordá resolver:</p>
                    <div style="background: #fff7ed; border: 1.5px solid #fdba74; border-left: 5px solid #ea580c; border-radius: 8px; padding: 10px 12px; display: flex; flex-direction: column; gap: 6px;">
                        ${pendientes.map(it => `<div style="font-size: 0.88rem; color: #7c2d12;">• ${describirItemPendiente(it)}</div>`).join('')}
                    </div>
                </div>
            `,
            icon: 'warning',
            showCancelButton: true,
            showDenyButton: sigEsRetiro,
            confirmButtonText: textoConfirmBtn,
            denyButtonText: '⚠️ No se pudo retirar',
            cancelButtonText: 'Ver en la tarjeta',
            confirmButtonColor: sigEsRetiro ? '#ea580c' : (sigEsSobre ? '#7c3aed' : '#2563eb'),
            denyButtonColor: '#b45309',
            cancelButtonColor: '#64748b'
        });

        if (resAlerta.isConfirmed) {
            if (sigEsSobre) {
                const idSob = sig.id_sobre_real || sigIdStr.replace(/^SOB-/i, '');
                const codSob = sig.codigo_sobre || idSob;
                window.confirmarRetiroSobreEnRuta(idSob, codSob);
            } else if (sigEsTrat && !sigEsEntMant) {
                if (sigTieneCheckin) {
                    window.abrirValidarRetiro(sig.id_orden_real || sigIdStr.replace(/^RT-/i, ''), sig);
                } else if (sig.hash) {
                    window.abrirModalContingencia(sig.hash, false, true);
                } else {
                    window.abrirContingenciaRetiro(sig.id_orden_real || sigIdStr.replace(/^RT-/i, ''), sig);
                }
            } else if (sigEsRetCom) {
                confirmarEntrega(sigIdStr, 'retiro');
            } else if (sigEsEntMant) {
                confirmarEntrega(sigIdStr, 'entrega_tratamiento');
            } else {
                confirmarEntrega(sigIdStr, 'entrega');
            }
        } else if (resAlerta.isDenied && sigEsRetiro) {
            window.registrarIncidencia(sigIdStr, true);
        }

        return true;
    } catch (err) {
        console.warn('[INTRA-PARADA] Error verificando pendientes de la parada:', err);
        return false;
    }
};

window.enviarAvisoRetiroMovil = async (idItem, esComercial = false) => {
    const idStr = String(idItem || '').trim();
    const labelCod = (!esComercial && !idStr.toUpperCase().startsWith('RT-')) ? `RT-${idStr}` : idStr;

    const resConfirm = await Swal.fire({
        title: `📲 Avisar Retiro #${escRetiroHtml(labelCod)}`,
        text: `¿Enviar confirmación corta por WhatsApp al cliente por el retiro #${labelCod}?`,
        icon: 'question',
        showCancelButton: true,
        confirmButtonText: '📲 Enviar WhatsApp',
        cancelButtonText: 'Cancelar',
        confirmButtonColor: '#25d366',
        cancelButtonColor: '#64748b'
    });
    if (!resConfirm.isConfirmed) return;

    Swal.fire({
        title: 'Enviando WhatsApp...',
        allowOutsideClick: false,
        didOpen: () => Swal.showLoading()
    });

    try {
        const res = await fetch(`${API_BASE_URL}/api/logistica/movil/retiros/${encodeURIComponent(idStr)}/notificar`, {
            method: 'POST',
            headers: {
                'Authorization': `Bearer ${state.sesion.token}`,
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({
                tipo: esComercial ? 'comercial' : 'tratamiento',
                es_orden_retiro: Boolean(esComercial)
            })
        });
        const data = await res.json();
        if (res.ok && data.success && data.whatsapp_enviado) {
            await Swal.fire({
                icon: 'success',
                title: '📲 ¡WhatsApp Enviado!',
                text: `Se envió la confirmación de retiro (#${data.codigo_retiro || labelCod}) a ${(data.destinatarios || []).join(', ')}.`,
                timer: 2200,
                showConfirmButton: false
            });
        } else {
            Swal.fire('No se pudo enviar', data.error || 'Verifique que el cliente tenga WhatsApp activo.', 'warning');
        }
    } catch (err) {
        Swal.fire('Error de Red', 'No se pudo conectar con el servidor.', 'error');
    }
};

async function despacharWhatsAppSobreRetiradoMovil(idSobreReal, codigoSobre) {
    // 1. Intentar endpoint directo de móvil
    try {
        const response = await fetch(`${API_BASE_URL}/api/logistica/movil/sobres-efectivo/${idSobreReal}/notificar-retiro`, {
            method: 'POST',
            headers: {
                'Authorization': `Bearer ${state.sesion.token}`,
                'Content-Type': 'application/json'
            }
        });
        if (response.status !== 404) {
            const data = await response.json();
            return {
                enviado: Boolean(data.success && data.whatsapp_enviado),
                destinatarios: data.destinatarios || [],
                error: data.error || null
            };
        }
    } catch (e) {
        console.warn('[SOBRE-WA] Fallback a resolución directa:', e.message);
    }

    // 2. Fallback directo vía /api/logistica/pagos-efectivo/:id + /api/facturacion/whatsapp/enviar-mensaje
    const resSobre = await fetch(`${API_BASE_URL}/api/logistica/pagos-efectivo/${encodeURIComponent(codigoSobre || idSobreReal)}`);
    const dataSobre = await resSobre.json();
    if (!dataSobre.success || !dataSobre.sobre) {
        return { enviado: false, destinatarios: [], error: 'No se pudo obtener la información del sobre.' };
    }

    const sobre = dataSobre.sobre;
    const codFinal = sobre.codigo_sobre || codigoSobre;
    const nombreCliente = sobre.cliente_nombre_fantasia || sobre.cliente_razon_social || sobre.colaborador_nombre || 'Cliente';

    let telefonos = [];
    if (sobre.cliente_telefono) {
        try {
            const parsed = typeof sobre.cliente_telefono === 'string' && sobre.cliente_telefono.trim().startsWith('[')
                ? JSON.parse(sobre.cliente_telefono)
                : null;
            if (Array.isArray(parsed)) {
                parsed.forEach(c => {
                    if (c && c.numero && c.enviar_alerta !== false) {
                        telefonos.push(String(c.numero).trim());
                    }
                });
                if (telefonos.length === 0) {
                    parsed.forEach(c => {
                        if (c && c.numero) telefonos.push(String(c.numero).trim());
                    });
                }
            } else {
                const digits = String(sobre.cliente_telefono).replace(/\D/g, '');
                if (digits.length >= 8) telefonos.push(digits);
            }
        } catch (errP) {
            const digits = String(sobre.cliente_telefono).replace(/\D/g, '');
            if (digits.length >= 8) telefonos.push(digits);
        }
    }
    if (telefonos.length === 0 && sobre.colaborador_telefono) {
        const digits = String(sobre.colaborador_telefono).replace(/\D/g, '');
        if (digits.length >= 8) telefonos.push(digits);
    }

    if (telefonos.length === 0) {
        return { enviado: false, destinatarios: [], error: 'El cliente no tiene número de WhatsApp configurado.' };
    }

    const codNorm = String(codFinal || '').trim().replace(/^#+/, '');
    const mensajeTexto = codNorm ? `Sobre #${codNorm} retirado.\nMuchas gracias.` : 'Sobre retirado.\nMuchas gracias.';
    let enviados = 0;
    const errores = [];

    for (const destino of telefonos) {
        try {
            const resWa = await fetch(`${API_BASE_URL}/api/facturacion/whatsapp/enviar-mensaje`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    destinatarios: destino,
                    mensajeTexto
                })
            });
            const dataWa = await resWa.json().catch(() => ({}));
            if (resWa.ok && dataWa.success) {
                enviados++;
            } else {
                errores.push(dataWa.error || dataWa.message || `Error HTTP ${resWa.status}`);
            }
        } catch (errWa) {
            errores.push(errWa.message);
        }
    }

    return {
        enviado: enviados > 0,
        destinatarios: telefonos,
        error: errores.join(' | ') || null
    };
}

window.confirmarRetiroSobreEnRuta = async (idSobreReal, codigoSobre, domicilioIdOpcional = null) => {
    const codDisplay = String(codigoSobre || idSobreReal || '').trim().replace(/^#+/, '');
    const resConfirm = await Swal.fire({
        title: `💵 Retirar Sobre #${escRetiroHtml(codDisplay)}`,
        html: `
            <div style="text-align: left; font-size: 0.9rem; color: #334155;">
                <p style="margin: 0 0 10px 0;">¿Confirma que recibió el sobre físico cerrado en el domicilio del cliente?</p>
                <div style="background: #f5f3ff; border: 1px dashed #c4b5fd; border-radius: 6px; padding: 8px 10px; font-size: 0.82rem; color: #5b21b6;">
                    <strong>Aviso corto por WhatsApp (sin montos):</strong><br>
                    <span style="font-family: inherit; color: #334155;">Sobre #${escRetiroHtml(codDisplay)} retirado.<br>Muchas gracias.</span>
                </div>
            </div>
        `,
        icon: 'question',
        showCancelButton: true,
        showDenyButton: true,
        confirmButtonText: '📢 Retirar y Avisar WhatsApp',
        denyButtonText: '💾 Solo Retirar',
        cancelButtonText: 'Cancelar',
        confirmButtonColor: '#7c3aed',
        denyButtonColor: '#059669',
        cancelButtonColor: '#64748b'
    });
    if (!resConfirm.isConfirmed && !resConfirm.isDenied) return;

    const notificarWa = resConfirm.isConfirmed;

    Swal.fire({
        title: notificarWa ? 'Retirando sobre y avisando...' : 'Registrando retiro...',
        allowOutsideClick: false,
        didOpen: () => Swal.showLoading()
    });

    try {
        const response = await fetch(`${API_BASE_URL}/api/logistica/movil/sobres-efectivo/${encodeURIComponent(idSobreReal)}/retirar`, {
            method: 'POST',
            headers: {
                'Authorization': `Bearer ${state.sesion.token}`,
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({
                notificar: notificarWa,
                id_ruta: state.ruta ? state.ruta.id : null,
                id_domicilio_entrega: domicilioIdOpcional || null
            })
        });
        const data = await response.json();
        if (response.status === 409 && data.code === 'SOBRE_PENDIENTE_ENSOBRADO') {
            Swal.close();
            await window.mostrarQrLinkSobrePendienteChofer(idSobreReal, data.codigo_sobre || codDisplay);
            return;
        }
        if (data.success) {
            const codReal = data.sobre?.codigo_sobre || codDisplay;
            const idNumReal = data.sobre?.id || idSobreReal;
            let waOk = Boolean(data.whatsapp_enviado);
            let waErr = (data.whatsapp_errores || []).join(', ');
            if (notificarWa && data.whatsapp_enviado === undefined) {
                const fallbackWa = await despacharWhatsAppSobreRetiradoMovil(idNumReal, codReal);
                waOk = fallbackWa.enviado;
                waErr = fallbackWa.error || '';
            }
            await Swal.fire({
                icon: 'success',
                title: '💵 ¡Sobre Retirado!',
                text: notificarWa
                    ? (waOk
                        ? `Sobre #${codReal} vinculado a la ruta y aviso corto enviado por WhatsApp.`
                        : `Sobre #${codReal} vinculado a la ruta (no se pudo enviar WhatsApp: ${waErr || 'sin número'}).`)
                    : `Sobre #${codReal} registrado como retirado en esta Hoja de Ruta.`,
                timer: 2300,
                showConfirmButton: false
            });
            await cargarRutaActiva();
            await window.verificarPendientesMismaParada(`SOB-${idNumReal}`);
        } else {
            Swal.fire('Atención', data.error || 'No se pudo registrar el retiro del sobre.', 'warning');
        }
    } catch (err) {
        console.error('[SOBRE] Error al retirar sobre:', err);
        Swal.fire('Error de Red', 'No se pudo conectar con el servidor.', 'error');
    }
};

window.enviarAvisoSobreRetirado = async (idSobreReal, codigoSobre) => {
    const codDisplay = String(codigoSobre || idSobreReal || '').trim().replace(/^#+/, '');
    const resConfirm = await Swal.fire({
        title: `📲 Avisar Sobre Retirado`,
        html: `
            <div style="text-align: left; font-size: 0.9rem; color: #334155;">
                <p style="margin: 0 0 10px 0;">Se enviará el aviso corto por WhatsApp al cliente (sin mencionar montos):</p>
                <div style="background: #ecfdf5; border: 1px solid #6ee7b7; border-radius: 6px; padding: 10px; font-size: 0.86rem; color: #065f46;">
                    Sobre <strong>#${escRetiroHtml(codDisplay)}</strong> retirado.<br>
                    Muchas gracias.
                </div>
            </div>
        `,
        icon: 'info',
        showCancelButton: true,
        confirmButtonText: '📲 Enviar WhatsApp Ahora',
        cancelButtonText: 'Cancelar',
        confirmButtonColor: '#25d366',
        cancelButtonColor: '#64748b'
    });
    if (!resConfirm.isConfirmed) return;

    Swal.fire({
        title: 'Enviando WhatsApp...',
        allowOutsideClick: false,
        didOpen: () => Swal.showLoading()
    });

    try {
        const resultadoWa = await despacharWhatsAppSobreRetiradoMovil(idSobreReal, codDisplay);
        if (resultadoWa.enviado) {
            await Swal.fire({
                icon: 'success',
                title: '📲 ¡WhatsApp Enviado!',
                text: `Se envió la confirmación de retiro (#${codDisplay}) a ${(resultadoWa.destinatarios || []).join(', ')}.`,
                timer: 2200,
                showConfirmButton: false
            });
        } else {
            Swal.fire('No se pudo enviar', resultadoWa.error || 'Verifique que el cliente tenga WhatsApp cargado y el servicio activo.', 'warning');
        }
    } catch (err) {
        console.error('[SOBRE-WA] Error al enviar aviso:', err);
        Swal.fire('Error de Red', 'No se pudo conectar con el servidor.', 'error');
    }
};

window.mostrarQrLinkSobrePendienteChofer = async (idSobreOrCodigo, codigoSobreLabel = '') => {
    Swal.fire({
        title: 'Cargando enlace del sobre...',
        allowOutsideClick: false,
        didOpen: () => Swal.showLoading()
    });

    try {
        const res = await fetch(`${API_BASE_URL}/api/logistica/movil/sobres-efectivo/${encodeURIComponent(idSobreOrCodigo)}/qr-link`, {
            headers: { 'Authorization': `Bearer ${state.sesion.token}` }
        });
        const info = await res.json();
        if (!res.ok || !info.success) {
            Swal.fire('Atención', info.error || 'No se pudo obtener el enlace del sobre.', 'warning');
            return;
        }

        const tieneWa = Array.isArray(info.destinatarios_whatsapp) && info.destinatarios_whatsapp.length > 0;

        const modalRes = await Swal.fire({
            title: `🟡 ${escRetiroHtml(info.codigo_sobre || codigoSobreLabel)} sin cerrar`,
            html: `
                <div style="text-align: center; font-size: 0.88rem; color: #334155;">
                    <div style="background: #fffbeb; border: 1px solid #f59e0b; border-radius: 8px; padding: 8px 10px; color: #92400e; font-weight: 700; margin-bottom: 10px; text-align: left;">
                        🔒 Política LAMDA: Para levantar el sobre, <strong>${escRetiroHtml(info.cliente_nombre || 'el cliente')}</strong> primero debe completar el conteo y las 2 fotos.
                    </div>
                    ${info.qr_data_url ? `
                        <div style="display: inline-block; background: #ffffff; padding: 8px; border: 1px solid #cbd5e1; border-radius: 10px; margin-bottom: 8px;">
                            <img src="${info.qr_data_url}" alt="QR Sobre" style="width: 200px; height: 200px; display: block;" />
                        </div>
                        <div style="font-size: 0.76rem; color: #64748b; margin-bottom: 10px;">Mostrale este QR al cliente para que lo cierre ahora en su celular</div>
                    ` : ''}
                    <div style="display: flex; gap: 6px; justify-content: center; flex-wrap: wrap;">
                        <button type="button" id="btn-copy-link-sobre-pend" style="background: #334155; color: #fff; border: none; border-radius: 6px; padding: 7px 11px; font-size: 0.78rem; font-weight: 700; cursor: pointer;">
                            📋 Copiar Link
                        </button>
                        ${tieneWa ? `
                            <button type="button" id="btn-send-wa-sobre-pend" style="background: #059669; color: #fff; border: none; border-radius: 6px; padding: 7px 11px; font-size: 0.78rem; font-weight: 700; cursor: pointer;">
                                📲 Enviar Link por WhatsApp LAMDA
                            </button>
                        ` : ''}
                    </div>
                    <div id="msg-feedback-sobre-pend" style="font-size: 0.76rem; color: #059669; font-weight: 700; margin-top: 6px; min-height: 16px;"></div>
                </div>
            `,
            showCancelButton: true,
            confirmButtonText: '🔄 Ya lo cerró · Verificar y Levantar',
            cancelButtonText: 'Cerrar',
            confirmButtonColor: '#7c3aed',
            cancelButtonColor: '#64748b',
            didOpen: () => {
                const msgEl = document.getElementById('msg-feedback-sobre-pend');
                const btnCopy = document.getElementById('btn-copy-link-sobre-pend');
                const btnWa = document.getElementById('btn-send-wa-sobre-pend');
                if (btnCopy) {
                    btnCopy.onclick = () => {
                        navigator.clipboard?.writeText(info.url_ensobrado);
                        if (msgEl) msgEl.textContent = '✅ Enlace copiado al portapapeles.';
                    };
                }
                if (btnWa) {
                    btnWa.onclick = async () => {
                        btnWa.disabled = true;
                        btnWa.textContent = 'Enviando...';
                        try {
                            const rWa = await fetch(`${API_BASE_URL}/api/logistica/pagos-efectivo/enviar-solicitud-omnicanal`, {
                                method: 'POST',
                                headers: { 'Content-Type': 'application/json' },
                                body: JSON.stringify({
                                    codigo_sobre: info.codigo_sobre,
                                    url_ensobrado: info.url_ensobrado,
                                    qr_data_url: info.qr_data_url,
                                    cliente_nombre: info.cliente_nombre,
                                    canales: { whatsapp: true, email: false },
                                    destinatarios_whatsapp: info.destinatarios_whatsapp,
                                    adjuntar_qr_wa: true,
                                    mensaje_whatsapp: `Enlace para completar el sobre #${info.codigo_sobre}: ${info.url_ensobrado}\nMuchas gracias.`
                                })
                            });
                            const dWa = await rWa.json();
                            if (rWa.ok && dWa.success && dWa.resultados?.whatsapp?.success !== false) {
                                if (msgEl) msgEl.textContent = `✅ Link enviado por WhatsApp a ${info.destinatarios_whatsapp.join(', ')}.`;
                            } else {
                                if (msgEl) msgEl.textContent = `⚠️ ${dWa.resultados?.whatsapp?.error || dWa.error || 'No se pudo enviar'}`;
                            }
                        } catch (e) {
                            if (msgEl) msgEl.textContent = `⚠️ ${e.message}`;
                        } finally {
                            btnWa.disabled = false;
                            btnWa.textContent = '📲 Enviar Link por WhatsApp LAMDA';
                        }
                    };
                }
            }
        });

        if (modalRes.isConfirmed) {
            Swal.fire({ title: 'Verificando con Portal B2B...', allowOutsideClick: false, didOpen: () => Swal.showLoading() });
            const rCheck = await fetch(`${API_BASE_URL}/api/logistica/movil/sobres-efectivo/disponibles-ruta?id_ruta=${state.ruta?.id || ''}&q=${encodeURIComponent(info.codigo_sobre)}&sync=1`, {
                headers: { 'Authorization': `Bearer ${state.sesion.token}` }
            });
            const dCheck = await rCheck.json();
            await cargarRutaActiva();
            const match = (dCheck.sobres || []).find(s => String(s.codigo_sobre).toUpperCase() === String(info.codigo_sobre).toUpperCase());
            if (match && match.listo_para_levantar) {
                await window.confirmarRetiroSobreEnRuta(match.id, match.codigo_sobre);
            } else {
                await Swal.fire('Aún pendiente', `El sobre ${info.codigo_sobre} todavía figura sin cerrar por el cliente.`, 'info');
            }
        }
    } catch (err) {
        Swal.fire('Error de Red', err.message || 'No se pudo consultar el sobre.', 'error');
    }
};

window.generarSobreNuevoDesdeRutaChofer = async (codigoCliente, nombreCliente) => {
    Swal.fire({ title: 'Generando sobre...', allowOutsideClick: false, didOpen: () => Swal.showLoading() });
    try {
        const res = await fetch(`${API_BASE_URL}/api/logistica/pagos-efectivo/crear-sobre-derivado`, {
            method: 'POST',
            headers: {
                'Authorization': `Bearer ${state.sesion.token}`,
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({
                cliente_id: codigoCliente,
                monto_declarado: null,
                colaborador_nombre: nombreCliente,
                derivado_por: 'Chofer / Móvil LAMDA'
            })
        });
        const data = await res.json();
        if (res.ok && data.success && data.sobre?.id) {
            await window.mostrarQrLinkSobrePendienteChofer(data.sobre.id, data.codigo_sobre);
        } else {
            Swal.fire('Error', data.error || 'No se pudo generar el sobre.', 'error');
        }
    } catch (err) {
        Swal.fire('Error de Red', err.message, 'error');
    }
};

window.abrirLevantarSobreEnRuta = async () => {
    if (!state.ruta) {
        Swal.fire('Atención', 'No hay una Hoja de Ruta activa seleccionada.', 'warning');
        return;
    }
    if (state.ruta.en_pausa) {
        Swal.fire('Ruta en Pausa', 'Reanudá la ruta antes de levantar un sobre.', 'warning');
        return;
    }

    Swal.fire({
        title: 'Sincronizando sobres...',
        html: '<div style="font-size:0.88rem; color:#64748b;">Consultando sobres cerrados en el Portal B2B...</div>',
        allowOutsideClick: false,
        didOpen: () => Swal.showLoading()
    });

    let payloadInicial = { sobres: [], clientes_ruta: [] };
    try {
        const res = await fetch(`${API_BASE_URL}/api/logistica/movil/sobres-efectivo/disponibles-ruta?id_ruta=${state.ruta.id}&sync=1`, {
            headers: { 'Authorization': `Bearer ${state.sesion.token}` }
        });
        const data = await res.json();
        if (data.success) payloadInicial = data;
        await cargarRutaActiva();
    } catch (err) {
        Swal.fire('Error de Red', 'No se pudo consultar los sobres disponibles.', 'error');
        return;
    }

    const renderSobresBoxHtml = (listaSobres) => {
        if (!Array.isArray(listaSobres) || listaSobres.length === 0) {
            return `<div style="padding: 12px; text-align: center; color: #64748b; font-size: 0.84rem; background: #f8fafc; border-radius: 8px; border: 1px dashed #cbd5e1;">No hay sobres pendientes detectados con ese filtro.</div>`;
        }
        return listaSobres.map(s => {
            const montoStr = s.monto_declarado ? `$${Number(s.monto_declarado).toLocaleString('es-AR', { minimumFractionDigits: 2 })}` : 'Monto a definir';
            const tagRuta = s.es_cliente_ruta
                ? `<span style="background:#ede9fe; color:#5b21b6; font-size:0.68rem; font-weight:800; padding:1px 6px; border-radius:4px;">En esta ruta</span>`
                : '';
            if (s.listo_para_levantar) {
                return `
                    <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; padding:10px; background:#f5f3ff; border:1.5px solid #c4b5fd; border-left:4px solid #7c3aed; border-radius:8px; margin-bottom:7px;">
                        <div style="min-width:0; flex:1;">
                            <div style="font-weight:800; color:#4c1d95; font-size:0.9rem; display:flex; align-items:center; gap:5px; flex-wrap:wrap;">
                                <span>🟢 ${escRetiroHtml(s.codigo_sobre)}</span>
                                ${tagRuta}
                            </div>
                            <div style="font-size:0.82rem; font-weight:700; color:#1e293b; margin-top:2px;">${escRetiroHtml(s.cliente_nombre)}</div>
                            <div style="font-size:0.78rem; color:#6d28d9; font-weight:800; margin-top:2px;">💰 ${montoStr} · 📸 Fotos OK</div>
                        </div>
                        <button type="button" class="btn-pick-sobre-listo" data-id="${s.id}" data-cod="${escRetiroHtml(s.codigo_sobre)}"
                                style="background:#7c3aed; color:#fff; border:none; border-radius:7px; padding:9px 12px; font-weight:800; font-size:0.82rem; cursor:pointer; flex-shrink:0;">
                            💵 Levantar
                        </button>
                    </div>
                `;
            }
            return `
                <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; padding:10px; background:#fffbeb; border:1px solid #fcd34d; border-left:4px solid #f59e0b; border-radius:8px; margin-bottom:7px;">
                    <div style="min-width:0; flex:1;">
                        <div style="font-weight:800; color:#92400e; font-size:0.88rem; display:flex; align-items:center; gap:5px; flex-wrap:wrap;">
                            <span>🟡 ${escRetiroHtml(s.codigo_sobre)}</span>
                            <span style="font-size:0.68rem; background:#fef3c7; color:#b45309; padding:1px 5px; border-radius:4px;">Sin cerrar</span>
                            ${tagRuta}
                        </div>
                        <div style="font-size:0.82rem; font-weight:700; color:#1e293b; margin-top:2px;">${escRetiroHtml(s.cliente_nombre)}</div>
                        <div style="font-size:0.75rem; color:#b45309; margin-top:2px;">Faltan conteo y fotos del cliente</div>
                    </div>
                    <button type="button" class="btn-qr-sobre-pend" data-id="${s.id}" data-cod="${escRetiroHtml(s.codigo_sobre)}"
                            style="background:#d97706; color:#fff; border:none; border-radius:7px; padding:8px 10px; font-weight:800; font-size:0.78rem; cursor:pointer; flex-shrink:0;">
                        📲 Link / QR
                    </button>
                </div>
            `;
        }).join('');
    };

    const clientesRuta = payloadInicial.clientes_ruta || [];
    const clientesNuevoSobreHtml = clientesRuta.length > 0 ? `
        <details style="margin-top: 10px; border-top: 1px dashed #cbd5e1; padding-top: 8px;">
            <summary style="cursor: pointer; font-size: 0.78rem; font-weight: 800; color: #475569;">
                ➕ ¿El cliente no creó el sobre aún? Generar QR nuevo
            </summary>
            <div style="display: flex; flex-direction: column; gap: 5px; margin-top: 8px; max-height: 150px; overflow-y: auto;">
                ${clientesRuta.map(c => `
                    <button type="button" class="btn-new-sobre-cli"
                            data-cod="${escRetiroHtml(c.codigo_bunker_cliente || c.cliente_id)}"
                            data-nom="${encodeURIComponent(c.cliente_nombre)}"
                            style="text-align:left; padding:8px 10px; background:#f8fafc; border:1px solid #cbd5e1; border-radius:6px; font-size:0.82rem; font-weight:700; color:#1e293b; cursor:pointer;">
                        📲 Generar QR para <strong>${escRetiroHtml(c.cliente_nombre)}</strong> <span style="color:#64748b; font-weight:normal;">(${escRetiroHtml(c.codigo_bunker_cliente || c.cliente_id)})</span>
                    </button>
                `).join('')}
            </div>
        </details>
    ` : '';

    Swal.fire({
        title: '💵 Levantar Sobre en Ruta',
        html: `
            <div style="text-align: left;">
                <div style="display: flex; gap: 6px; margin-bottom: 10px;">
                    <input id="swal-buscar-sobre-ruta" type="text" placeholder="Buscar N° sobre (ej: 252326) o cliente..."
                           style="flex:1; padding:9px 10px; border:1px solid #cbd5e1; border-radius:8px; font-size:0.9rem; box-sizing:border-box;" autocomplete="off">
                    <button type="button" id="btn-resync-sobres-ruta" title="Sincronizar con Portal B2B"
                            style="background:#0d9488; color:#fff; border:none; border-radius:8px; padding:9px 12px; font-weight:800; cursor:pointer;">
                        🔄
                    </button>
                </div>
                <div id="swal-lista-sobres-ruta" style="max-height: 290px; overflow-y: auto;">
                    ${renderSobresBoxHtml(payloadInicial.sobres)}
                </div>
                ${clientesNuevoSobreHtml}
            </div>
        `,
        showCancelButton: true,
        showConfirmButton: false,
        cancelButtonText: 'Cerrar',
        didOpen: () => {
            const box = document.getElementById('swal-lista-sobres-ruta');
            const inp = document.getElementById('swal-buscar-sobre-ruta');
            const btnSync = document.getElementById('btn-resync-sobres-ruta');

            const bindBotonesLista = () => {
                if (!box) return;
                box.querySelectorAll('.btn-pick-sobre-listo').forEach(btn => {
                    btn.onclick = () => {
                        const idSob = btn.getAttribute('data-id');
                        const codSob = btn.getAttribute('data-cod');
                        Swal.close();
                        window.confirmarRetiroSobreEnRuta(idSob, codSob);
                    };
                });
                box.querySelectorAll('.btn-qr-sobre-pend').forEach(btn => {
                    btn.onclick = () => {
                        const idSob = btn.getAttribute('data-id');
                        const codSob = btn.getAttribute('data-cod');
                        Swal.close();
                        window.mostrarQrLinkSobrePendienteChofer(idSob, codSob);
                    };
                });
            };
            bindBotonesLista();

            document.querySelectorAll('.btn-new-sobre-cli').forEach(btn => {
                btn.onclick = () => {
                    const codCli = btn.getAttribute('data-cod');
                    const nomCli = decodeURIComponent(btn.getAttribute('data-nom') || '');
                    Swal.close();
                    window.generarSobreNuevoDesdeRutaChofer(codCli, nomCli);
                };
            });

            let timerSearch;
            const consultar = async (forzarSync = false) => {
                if (!box) return;
                const q = (inp?.value || '').trim();
                box.innerHTML = `<div style="padding:12px; text-align:center; color:#64748b; font-size:0.84rem;">${forzarSync ? '🔄 Sincronizando con Portal B2B...' : 'Buscando...'}</div>`;
                try {
                    const r = await fetch(`${API_BASE_URL}/api/logistica/movil/sobres-efectivo/disponibles-ruta?id_ruta=${state.ruta.id}&q=${encodeURIComponent(q)}&sync=${forzarSync ? '1' : '0'}`, {
                        headers: { 'Authorization': `Bearer ${state.sesion.token}` }
                    });
                    const d = await r.json();
                    if (d.success) {
                        box.innerHTML = renderSobresBoxHtml(d.sobres);
                        bindBotonesLista();
                        if (forzarSync) cargarRutaActiva();
                    }
                } catch (_) {
                    box.innerHTML = `<div style="padding:12px; text-align:center; color:#dc2626; font-size:0.84rem;">Error de conexión</div>`;
                }
            };

            if (inp) {
                inp.addEventListener('input', () => {
                    clearTimeout(timerSearch);
                    timerSearch = setTimeout(() => consultar(false), 280);
                });
            }
            if (btnSync) {
                btnSync.onclick = () => consultar(true);
            }
        }
    });
};

window.verificarSobresSueltosPostEntrega = async (sobresPendientes, clienteNombre = 'este cliente') => {
    if (!Array.isArray(sobresPendientes) || sobresPendientes.length === 0) return false;
    const sobresYaRetiradosEnRuta = new Set(
        (state.entregas || [])
            .filter(e => (e.es_sobre_efectivo || String(e.id_presupuesto).startsWith('SOB-')) && e.estado_logistico === 'RETIRADO')
            .map(e => String(e.codigo_sobre || '').toUpperCase())
    );
    const candidatos = sobresPendientes.filter(s => !sobresYaRetiradosEnRuta.has(String(s.codigo_sobre || '').toUpperCase()));
    if (candidatos.length === 0) return false;

    const sobListo = candidatos.find(s => s.estado === 'PREPARADO' && s.tiene_fotos_completas !== false);
    if (sobListo) {
        const montoStr = sobListo.monto_declarado ? `$${Number(sobListo.monto_declarado).toLocaleString('es-AR', { minimumFractionDigits: 2 })}` : '';
        const resPrompt = await Swal.fire({
            title: `💵 Sobre ${escRetiroHtml(sobListo.codigo_sobre)} Detectado`,
            html: `
                <div style="text-align: left; font-size: 0.92rem; color: #334155;">
                    <p style="margin: 0 0 8px 0;"><strong>${escRetiroHtml(clienteNombre)}</strong> tiene un sobre cerrado listo para retirar por chofer:</p>
                    <div style="background: #f5f3ff; border-left: 4px solid #7c3aed; padding: 10px; border-radius: 6px;">
                        <strong>${escRetiroHtml(sobListo.codigo_sobre)}</strong> ${montoStr ? `· <strong>${montoStr}</strong>` : ''}<br>
                        <span style="font-size: 0.8rem; color: #6d28d9;">✅ Conteo y fotografías verificadas por el cliente</span>
                    </div>
                    <p style="margin: 10px 0 0 0;">¿Te entregó el sobre físico ahora mismo?</p>
                </div>
            `,
            icon: 'info',
            showCancelButton: true,
            confirmButtonColor: '#7c3aed',
            cancelButtonColor: '#64748b',
            confirmButtonText: `💵 Levantar ${sobListo.codigo_sobre}`,
            cancelButtonText: 'Más tarde'
        });
        if (resPrompt.isConfirmed) {
            await window.confirmarRetiroSobreEnRuta(sobListo.id, sobListo.codigo_sobre);
        }
        return true;
    }

    const sobSinCerrar = candidatos.find(s => s.estado === 'PENDIENTE_ENSOBRADO');
    if (sobSinCerrar) {
        const resPend = await Swal.fire({
            title: `🟡 Sobre ${escRetiroHtml(sobSinCerrar.codigo_sobre)} sin cerrar`,
            html: `
                <div style="text-align: left; font-size: 0.9rem; color: #334155;">
                    <p style="margin: 0 0 8px 0;"><strong>${escRetiroHtml(clienteNombre)}</strong> tiene iniciado el sobre <strong>${escRetiroHtml(sobSinCerrar.codigo_sobre)}</strong>, pero aún no cargó el conteo y las 2 fotos.</p>
                    <p style="margin: 0; font-size: 0.82rem; color: #92400e;">Si te quiere entregar efectivo ahora, mostrale el QR/enlace para que lo cierre primero.</p>
                </div>
            `,
            icon: 'warning',
            showCancelButton: true,
            confirmButtonColor: '#d97706',
            cancelButtonColor: '#64748b',
            confirmButtonText: '📲 Mostrar QR / Link',
            cancelButtonText: 'Cerrar'
        });
        if (resPend.isConfirmed) {
            await window.mostrarQrLinkSobrePendienteChofer(sobSinCerrar.id, sobSinCerrar.codigo_sobre);
        }
        return true;
    }

    return false;
};

window.registrarVisitaNoConcretadaEnRuta = async (idProspectoReal) => {
    const item = state.entregas.find(e => String(e.id_prospecto_real) === String(idProspectoReal) || String(e.id_presupuesto) === `PR-${idProspectoReal}`);
    const nombreComercio = item?.cliente?.nombre || 'Comercio';
    const notasPrevias = (item?.notas || '').trim();

    const { value: formNoConcretada } = await Swal.fire({
        title: `🚫 Visita No Concretada`,
        html: `
            <div style="text-align: left; display: flex; flex-direction: column; gap: 0.75rem; font-size: 0.88rem;">
                <div style="background: #fff1f2; border: 1px solid #fecdd3; border-radius: 0.5rem; padding: 0.6rem 0.75rem; color: #9f1239;">
                    🏪 <b>${nombreComercio}</b><br>
                    📍 <span style="font-size: 0.8rem;">${item?.domicilio?.direccion || 'Sin dirección'}</span>
                </div>

                <div>
                    <label style="font-weight: 700; color: #334155; font-size: 0.8rem; display: block; margin-bottom: 4px;">Motivo por el que no se concretó la visita:</label>
                    <select id="swal-no-visita-motivo" style="width: 100%; padding: 0.65rem; border: 1px solid #cbd5e1; border-radius: 0.45rem; font-size: 0.9rem; font-weight: 700; color: #1e293b; background: white;">
                        <option value="No encontré físicamente el local" selected>📍 No encontré físicamente el local</option>
                        <option value="Local cerrado / Sin atención en este horario">🔒 Local cerrado / Sin atención en este horario</option>
                        <option value="El comercio ya no existe / Cerró definitivamente">🏚️ El comercio ya no existe / Cerró</option>
                        <option value="Rubro distinto / No trabaja nuestra línea">🏷️ Rubro distinto / No corresponde</option>
                    </select>
                </div>

                <div>
                    <label style="font-weight: 700; color: #334155; font-size: 0.8rem; display: block; margin-bottom: 4px;">📝 Observación adicional (opcional):</label>
                    <input id="swal-no-visita-notas" type="text" placeholder="Ej: En esa numeración hay una casa particular..." style="width: 100%; padding: 0.6rem; border: 1px solid #cbd5e1; border-radius: 0.45rem; font-size: 0.85rem; box-sizing: border-box;">
                </div>
            </div>
        `,
        showCancelButton: true,
        confirmButtonText: '🚫 Asentar como No Encontrado',
        cancelButtonText: 'Cancelar',
        confirmButtonColor: '#dc2626',
        cancelButtonColor: '#64748b',
        preConfirm: () => {
            const motivoSel = document.getElementById('swal-no-visita-motivo').value;
            const obsExtra = document.getElementById('swal-no-visita-notas').value.trim();
            const fechaHoyStr = new Date().toLocaleDateString('es-AR', { day: '2-digit', month: '2-digit', year: 'numeric' });
            const prefijo = `[Visita en Ruta ${fechaHoyStr} - No concretada: ${motivoSel}]`;
            const notasCompuestas = [prefijo, obsExtra, notasPrevias].filter(Boolean).join(' | ');
            return {
                no_concretada: true,
                motivo_no_concretada: motivoSel,
                estado: 'DESCARTADO',
                notas: notasCompuestas,
                enviar_catalogo_whatsapp: false
            };
        }
    });

    if (!formNoConcretada) return;

    Swal.fire({
        title: 'Asentando parada...',
        allowOutsideClick: false,
        didOpen: () => Swal.showLoading()
    });

    try {
        const res = await fetch(`${API_BASE_URL}/api/logistica/prospectos/${idProspectoReal}/visita-ruta`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(formNoConcretada)
        });
        const data = await res.json();
        if (data.success) {
            await Swal.fire({
                icon: 'success',
                title: '🚫 Parada Asentada',
                text: `Se registró "${formNoConcretada.motivo_no_concretada}" para ${nombreComercio}. La parada quedó asentada en la Hoja de Ruta.`,
                timer: 2200,
                showConfirmButton: false
            });
            await cargarRutaActiva();
        } else {
            Swal.fire('Error', data.error || 'No se pudo asentar la parada.', 'error');
        }
    } catch (err) {
        Swal.fire('Error de Red', err.message, 'error');
    }
};

window.abrirModalVisitaPreventaEnRuta = async (idProspectoReal) => {
    const item = state.entregas.find(e => String(e.id_prospecto_real) === String(idProspectoReal) || String(e.id_presupuesto) === `PR-${idProspectoReal}`);
    const nombreComercio = item?.cliente?.nombre || 'Comercio';
    const esClienteActivoVisita = item?.origen_contacto === 'CLIENTE_ACTIVO' || String(item?.rubro || '').includes('Cliente Activo');
    const contactoActual = item?.contacto_nombre || '';
    const rolActual = item?.contacto_rol || 'ENCARGADO';
    const telActual = item?.telefono_whatsapp || '';
    const emailActual = item?.email || '';
    const notasActuales = item?.notas || '';

    if (esClienteActivoVisita) {
        const { value: formCliValues } = await Swal.fire({
            title: `⭐ Visita a Cliente: ${nombreComercio}`,
            html: `
                <div style="text-align: left; display: flex; flex-direction: column; gap: 0.65rem; font-size: 0.86rem;">
                    <div style="background: #f0fdfa; border: 1px solid #99f6e4; border-radius: 0.5rem; padding: 0.6rem 0.75rem; color: #0f766e; font-size: 0.8rem;">
                        📍 <b>${item?.domicilio?.direccion || 'Domicilio del Cliente'}</b><br>
                        <span style="color: #115e59;">🤝 Visita de atención comercial / servicio (Sin pedido activo, sin factura ni retiro)</span>
                    </div>
                    <div>
                        <label style="font-weight: 700; color: #334155; font-size: 0.78rem;">📝 Nota u observación de la visita (opcional)</label>
                        <textarea id="swal-visita-notas" rows="3" placeholder="Ej: Pasé por el local a saludar y ver si necesitaban mercadería..." style="width: 100%; padding: 0.55rem; border: 1px solid #cbd5e1; border-radius: 0.45rem; font-size: 0.84rem; margin-top: 4px; box-sizing: border-box;">${notasActuales}</textarea>
                    </div>
                </div>
            `,
            showCancelButton: true,
            confirmButtonText: '✅ Registrar que pasé por el Cliente',
            cancelButtonText: 'Cancelar',
            confirmButtonColor: '#0d9488',
            cancelButtonColor: '#64748b',
            preConfirm: () => {
                return {
                    contacto_nombre: contactoActual || 'Cliente Activo',
                    contacto_rol: 'CLIENTE',
                    telefono_whatsapp: telActual,
                    email: emailActual,
                    notas: document.getElementById('swal-visita-notas').value.trim() || 'Visita de servicio / contacto realizada en ruta.',
                    fecha_revisita: null,
                    enviar_catalogo_whatsapp: false
                };
            }
        });
        if (!formCliValues) return;

        Swal.fire({
            title: 'Registrando paso por cliente...',
            allowOutsideClick: false,
            didOpen: () => Swal.showLoading()
        });

        try {
            const res = await fetch(`${API_BASE_URL}/api/logistica/prospectos/${idProspectoReal}/visita-ruta`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(formCliValues)
            });
            const data = await res.json();
            if (data.success) {
                await Swal.fire({
                    icon: 'success',
                    title: '⭐ ¡Paso por Cliente Registrado!',
                    text: `Se dejó constancia en la Hoja de Ruta que pasaste por "${nombreComercio}".`,
                    timer: 2000,
                    showConfirmButton: false
                });
                await cargarRutaActiva();
            } else {
                Swal.fire('Error', data.error || 'No se pudo registrar la visita.', 'error');
            }
        } catch (err) {
            Swal.fire('Error de Red', err.message, 'error');
        }
        return;
    }

    const { value: formValues } = await Swal.fire({
        title: `🎯 Visita: ${nombreComercio}`,
        html: `
            <div style="text-align: left; display: flex; flex-direction: column; gap: 0.65rem; font-size: 0.85rem;">
                <div style="background: #fff7ed; border: 1px solid #fed7aa; border-radius: 0.5rem; padding: 0.5rem 0.65rem; color: #9a3412; font-size: 0.78rem; display: flex; justify-content: space-between; align-items: center; gap: 6px; flex-wrap: wrap;">
                    <span>📍 <b>${item?.domicilio?.direccion || 'Sin dirección'}</b> • 🏷️ ${item?.rubro || 'Comercio'}</span>
                    <button type="button" onclick="Swal.close(); window.registrarVisitaNoConcretadaEnRuta('${idProspectoReal}');" style="background: #fee2e2; color: #be123c; border: 1px solid #fda4af; border-radius: 5px; padding: 4px 8px; font-size: 0.74rem; font-weight: 800; cursor: pointer;">
                        🚫 No encontré el local
                    </button>
                </div>

                <div style="display: grid; grid-template-columns: 1.2fr 1fr; gap: 0.45rem;">
                    <div>
                        <label style="font-weight: 700; color: #334155; font-size: 0.75rem;">👤 ¿Quién te atendió?</label>
                        <input id="swal-visita-contacto" type="text" value="${contactoActual.replace(/"/g, '&quot;')}" placeholder="Ej: Lucía / Fiambrería" style="width: 100%; padding: 0.55rem; border: 1px solid #cbd5e1; border-radius: 0.45rem; font-size: 0.85rem; margin-top: 2px;">
                    </div>
                    <div>
                        <label style="font-weight: 700; color: #334155; font-size: 0.75rem;">Rol / Sector</label>
                        <select id="swal-visita-rol" style="width: 100%; padding: 0.55rem; border: 1px solid #cbd5e1; border-radius: 0.45rem; font-size: 0.82rem; margin-top: 2px;">
                            <option value="ENCARGADO" ${rolActual === 'ENCARGADO' ? 'selected' : ''}>Encargado/a</option>
                            <option value="DUEÑO" ${rolActual === 'DUEÑO' ? 'selected' : ''}>Dueño/a</option>
                            <option value="FIAMBRERIA_MOSTRADOR" ${rolActual === 'FIAMBRERIA_MOSTRADOR' ? 'selected' : ''}>Fiambrería / Mostrador</option>
                            <option value="COMPRADOR" ${rolActual === 'COMPRADOR' ? 'selected' : ''}>Compras</option>
                            <option value="EMPLEADO" ${rolActual === 'EMPLEADO' ? 'selected' : ''}>Empleado/a</option>
                        </select>
                    </div>
                </div>

                <div>
                    <label style="font-weight: 700; color: #334155; font-size: 0.75rem;">📱 WhatsApp / Teléfono (para enviar Lista PDF)</label>
                    <input id="swal-visita-tel" type="tel" value="${telActual.replace(/"/g, '&quot;')}" placeholder="Ej: 221 555-1234" style="width: 100%; padding: 0.55rem; border: 1px solid #cbd5e1; border-radius: 0.45rem; font-size: 0.9rem; font-weight: 700; margin-top: 2px;">
                </div>

                <label style="display: flex; align-items: center; gap: 0.5rem; background: #ecfdf5; border: 1px solid #6ee7b7; padding: 0.55rem 0.65rem; border-radius: 0.5rem; cursor: pointer; color: #065f46; font-weight: 700; font-size: 0.8rem;">
                    <input type="checkbox" id="swal-visita-enviar-wa" checked style="width: 18px; height: 18px; accent-color: #059669;">
                    <span>📄 Enviar Lista Mayorista PDF por WhatsApp al guardar (si tiene N°)</span>
                </label>

                <div>
                    <label style="font-weight: 700; color: #334155; font-size: 0.75rem;">📝 Notas de la visita / Qué productos buscan</label>
                    <textarea id="swal-visita-notas" rows="3" placeholder="Ej: Pasé hoy, me atendió la chica de fiambrería. Dejé lista, volver martes a la mañana..." style="width: 100%; padding: 0.55rem; border: 1px solid #cbd5e1; border-radius: 0.45rem; font-size: 0.82rem; margin-top: 2px;">${notasActuales}</textarea>
                </div>

                <div>
                    <label style="font-weight: 700; color: #334155; font-size: 0.75rem;">📅 Agendar próxima visita (opcional)</label>
                    <input id="swal-visita-fecha" type="datetime-local" style="width: 100%; padding: 0.5rem; border: 1px solid #cbd5e1; border-radius: 0.45rem; font-size: 0.82rem; margin-top: 2px;">
                </div>
            </div>
        `,
        showCancelButton: true,
        confirmButtonText: '✅ Confirmar Visita Realizada',
        cancelButtonText: 'Cancelar',
        confirmButtonColor: '#ea580c',
        cancelButtonColor: '#64748b',
        preConfirm: () => {
            return {
                contacto_nombre: document.getElementById('swal-visita-contacto').value.trim(),
                contacto_rol: document.getElementById('swal-visita-rol').value,
                telefono_whatsapp: document.getElementById('swal-visita-tel').value.trim(),
                email: emailActual,
                notas: document.getElementById('swal-visita-notas').value.trim(),
                fecha_revisita: document.getElementById('swal-visita-fecha').value || null,
                enviar_catalogo_whatsapp: document.getElementById('swal-visita-enviar-wa').checked
            };
        }
    });

    if (!formValues) return;

    Swal.fire({
        title: 'Guardando visita...',
        html: formValues.enviar_catalogo_whatsapp && formValues.telefono_whatsapp
            ? 'Registrando visita y enviando Catálogo PDF por WhatsApp...'
            : 'Actualizando Hoja de Ruta...',
        allowOutsideClick: false,
        didOpen: () => Swal.showLoading()
    });

    try {
        const res = await fetch(`${API_BASE_URL}/api/logistica/prospectos/${idProspectoReal}/visita-ruta`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(formValues)
        });
        const data = await res.json();
        if (data.success) {
            await Swal.fire({
                icon: 'success',
                title: '🤝 ¡Visita Registrada!',
                text: data.whatsapp_enviado
                    ? 'Se marcó la parada como visitada y se envió el catálogo PDF por WhatsApp.'
                    : 'La visita comercial quedó asentada en la Hoja de Ruta y en Preventa.',
                timer: 2200,
                showConfirmButton: false
            });
            await cargarRutaActiva();
        } else {
            Swal.fire('Error', data.error || 'No se pudo registrar la visita.', 'error');
        }
    } catch (err) {
        Swal.fire('Error de Red', err.message, 'error');
    }
};

window.cambiarDomicilio = (paradaKeyOrClienteId, nuevoDomicilioId) => {
    const paradasActuales = agruparEntregasEnParadas(state.entregas);
    const paradaTarget = paradasActuales.find(p => String(p.key) === String(paradaKeyOrClienteId))
        || paradasActuales.find(p => parseInt(p.entregas[0]?.cliente?.id, 10) === parseInt(paradaKeyOrClienteId, 10));

    const entregasAfectadas = paradaTarget
        ? paradaTarget.entregas
        : state.entregas.filter(e => parseInt(e.cliente?.id, 10) === parseInt(paradaKeyOrClienteId, 10));

    let nuevoObj = null;
    for (const e of entregasAfectadas) {
        if (Array.isArray(e.domicilios_alternativos)) {
            nuevoObj = e.domicilios_alternativos.find(d => parseInt(d.id, 10) === parseInt(nuevoDomicilioId, 10));
            if (nuevoObj) break;
        }
    }

    if (nuevoObj && entregasAfectadas.length > 0) {
        const idsParada = entregasAfectadas.map(e => e.id_presupuesto);
        entregasAfectadas.forEach(e => {
            e.domicilio = { ...e.domicilio, ...nuevoObj };
        });

        fetch(`${API_BASE_URL}/api/logistica/movil/pedidos/${encodeURIComponent(idsParada[0])}/domicilio`, {
            method: 'PUT',
            headers: { 'Authorization': `Bearer ${state.sesion.token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ id_domicilio_entrega: nuevoObj.id, ids_parada: idsParada })
        }).catch(err => console.error('Error silencioso mutando domicilio físico de parada', err));
    }
    renderizarEntregas();
};

window.moverParada = async (paradaKey, direccion) => {
    const paradas = agruparEntregasEnParadas(state.entregas);
    const index = paradas.findIndex(p => p.key === paradaKey);
    
    if (index === -1) return;
    if (direccion === -1 && index === 0) return;
    if (direccion === 1 && index === paradas.length - 1) return;
    
    // Intercambiar
    const nuevaPosicion = index + direccion;
    const temp = paradas[index];
    paradas[index] = paradas[nuevaPosicion];
    paradas[nuevaPosicion] = temp;
    
    // Aplicar a vector y renderizar
    state.entregas = paradas.flatMap(p => p.entregas);
    renderizarEntregas();
    
    // Guardar vía backend silencioso
    const nuevoOrdenIds = state.entregas.map(e => {
        const val = String(e.id_presupuesto);
        return (val.startsWith('RT-') || val.startsWith('SOB-') || val.startsWith('PR-') || /^NL-\d+$/i.test(val) || /^PM-\d+$/i.test(val)) ? val : parseInt(val);
    });
    try {
        await fetch(`${API_BASE_URL}/api/logistica/movil/rutas/${state.ruta.id}/reordenar`, {
            method: 'PUT',
            headers: { 'Authorization': `Bearer ${state.sesion.token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ orden: nuevoOrdenIds })
        });
    } catch(err) { 
        console.error('Fallo Network en Reordenamiento:', err); 
    }
};

function navegarAEntrega(latitud, longitud, direccion) {
    if (!latitud || !longitud || latitud === 'null' || longitud === 'null') {
        alert('❌ Esta entrega no tiene coordenadas GPS válidas para navegar.');
        return;
    }

    const direccionEncoded = encodeURIComponent(decodeURIComponent(direccion));
    const link = `https://www.google.com/maps/dir/?api=1&destination=${latitud},${longitud}&destination_place_id=${direccionEncoded}`;

    console.log('[NAVEGACION] Abriendo Google Maps:', link);
    window.open(link, '_blank');
}

async function confirmarEntregaNodoLocalUi(presupuestoId) {
    const listaEntregas = (typeof state !== 'undefined' && Array.isArray(state?.entregas)) ? state.entregas : (window.state?.entregas || []);
    const entregaData = listaEntregas.find(e => String(e.id_presupuesto) === String(presupuestoId));
    const nombreVecinoDef = entregaData?.cliente?.nombre || 'Comprador';
    const marcaNodo = entregaData?.nodo_nombre_marca || 'Tienda';
    const codPedido = entregaData?.codigo_pedido || presupuestoId;
    const altObj = (entregaData?.tiene_alternativo_activo && entregaData?.entrega_alternativa)
        ? entregaData.entrega_alternativa
        : null;
    const escSwalNl = (s) => String(s || '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

    let nlModoTercero = false;
    let nlTerceroVinculo = 'Vecino / Comercio cercano';
    let nlFotoBase64 = null;

    const leerDatosFormNl = () => {
        const receptorNombre = document.getElementById('nl-receptor-nombre')?.value.trim();
        if (!receptorNombre) {
            Swal.showValidationMessage('Ingresá quién recibe el paquete');
            return false;
        }
        const lugarRef = document.getElementById('nl-tercero-lugar')?.value.trim() || '';
        const telTercero = document.getElementById('nl-tercero-telefono')?.value.trim() || '';
        if (nlModoTercero && !lugarRef) {
            Swal.showValidationMessage('Indicá el local, comercio o referencia donde se deja el paquete');
            return false;
        }
        return {
            receptor_nombre: receptorNombre,
            receptor_dni: document.getElementById('nl-receptor-dni')?.value.trim() || null,
            observaciones: document.getElementById('nl-receptor-obs')?.value.trim() || null,
            entregado_en_alternativo: Boolean(document.getElementById('nl-entregado-alternativo')?.checked),
            entregado_a_tercero: nlModoTercero,
            tercero_vinculo: nlModoTercero ? nlTerceroVinculo : null,
            tercero_referencia_lugar: nlModoTercero ? lugarRef : null,
            tercero_telefono: nlModoTercero && telTercero ? telTercero : null,
            foto_entrega: nlFotoBase64 || null
        };
    };

    const { value: formRes, isConfirmed, isDenied } = await Swal.fire({
        title: `🛵 Confirmar Entrega #${codPedido}`,
        html: `
            <div style="text-align: left; font-size: 0.9rem; color: #334155;">
                <div style="background: #ecfdf5; border: 1px solid #a7f3d0; color: #065f46; padding: 8px 10px; border-radius: 6px; margin-bottom: 10px; font-weight: 700;">
                    🏷️ ${escSwalNl(marcaNodo)} · 👤 ${escSwalNl(nombreVecinoDef)}
                </div>
                <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 8px; margin-bottom: 12px;">
                    <button type="button" id="nl-btn-modo-titular" style="padding: 8px 6px; border-radius: 8px; font-weight: 800; font-size: 0.82rem; cursor: pointer; border: 2px solid #059669; background: #ecfdf5; color: #065f46;">
                        👤 Recibió titular
                    </button>
                    <button type="button" id="nl-btn-modo-tercero" style="padding: 8px 6px; border-radius: 8px; font-weight: 800; font-size: 0.82rem; cursor: pointer; border: 1.5px solid #cbd5e1; background: #f8fafc; color: #475569;">
                        🏪 Vecino / Comercio
                    </button>
                </div>
                ${altObj ? `
                    <label style="display:flex; align-items:flex-start; gap:8px; background:#fffbeb; border:1.5px solid #f59e0b; padding:9px 10px; border-radius:8px; margin-bottom:12px; cursor:pointer; color:#92400e; font-size:0.84rem; font-weight:800;">
                        <input type="checkbox" id="nl-entregado-alternativo" style="margin-top:2px; width:17px; height:17px; accent-color:#d97706;">
                        <span>🔁 Entregado en punto alternativo (${escSwalNl(`${altObj.emoji || '📍'} ${altObj.alias || 'Alternativo'}${altObj.direccion_legible ? ` — ${altObj.direccion_legible}` : ''}`)})</span>
                    </label>
                ` : ''}
                <label id="nl-lbl-receptor" style="display:block; font-weight:700; margin-bottom:4px;">Nombre de quien recibe *</label>
                <input id="nl-receptor-nombre" type="text" value="${nombreVecinoDef.replace(/"/g, '&quot;')}" style="width:100%; padding:8px; border:1px solid #cbd5e1; border-radius:6px; margin-bottom:10px; box-sizing:border-box;">
                <div id="nl-bloque-tercero" style="display:none; background:#fffbeb; border:1.5px solid #f59e0b; border-radius:8px; padding:10px; margin-bottom:10px;">
                    <div style="font-size:0.78rem; font-weight:800; color:#92400e; margin-bottom:6px;">📍 ¿Dónde queda guardado el pedido?</div>
                    <div style="display:flex; flex-wrap:wrap; gap:6px; margin-bottom:8px;">
                        <button type="button" class="nl-chip-tercero" data-vinculo="Comercio cercano" data-prefijo="Local cercano: " style="font-size:0.74rem; padding:4px 8px; border-radius:999px; border:1px solid #f59e0b; background:#fef3c7; color:#92400e; font-weight:700; cursor:pointer;">🏪 Local cercano</button>
                        <button type="button" class="nl-chip-tercero" data-vinculo="Vecino/a" data-prefijo="Vecino/a de " style="font-size:0.74rem; padding:4px 8px; border-radius:999px; border:1px solid #f59e0b; background:#fef3c7; color:#92400e; font-weight:700; cursor:pointer;">🏠 Vecino/a</button>
                        <button type="button" class="nl-chip-tercero" data-vinculo="Portería / Seguridad" data-prefijo="Portería / Seguridad" style="font-size:0.74rem; padding:4px 8px; border-radius:999px; border:1px solid #f59e0b; background:#fef3c7; color:#92400e; font-weight:700; cursor:pointer;">🛡️ Portería</button>
                        <button type="button" class="nl-chip-tercero" data-vinculo="Familiar" data-prefijo="Familiar en domicilio" style="font-size:0.74rem; padding:4px 8px; border-radius:999px; border:1px solid #f59e0b; background:#fef3c7; color:#92400e; font-weight:700; cursor:pointer;">👪 Familiar</button>
                    </div>
                    <label style="display:block; font-weight:700; font-size:0.82rem; color:#78350f; margin-bottom:4px;">Comercio / lugar / referencia *</label>
                    <input id="nl-tercero-lugar" type="text" placeholder="Ej: Local de lencería a unos metros, Kiosco esquina..." style="width:100%; padding:8px; border:1px solid #fbbf24; border-radius:6px; margin-bottom:8px; box-sizing:border-box; background:#ffffff;">
                    <label style="display:block; font-weight:700; font-size:0.82rem; color:#78350f; margin-bottom:4px;">Teléfono de quien recibe (opcional)</label>
                    <input id="nl-tercero-telefono" type="tel" placeholder="Ej: 221-555-1234" style="width:100%; padding:8px; border:1px solid #fbbf24; border-radius:6px; box-sizing:border-box; background:#ffffff;">
                </div>
                <div style="margin-bottom:10px; display:flex; align-items:center; justify-content:space-between; gap:8px; flex-wrap:wrap; background:#f8fafc; border:1px dashed #cbd5e1; border-radius:8px; padding:8px 10px;">
                    <input type="file" id="nl-input-foto-entrega" accept="image/*" capture="environment" style="display:none;">
                    <button type="button" id="nl-btn-foto-entrega" style="background:#ffffff; border:1px solid #94a3b8; color:#334155; padding:6px 10px; border-radius:6px; font-weight:700; font-size:0.8rem; cursor:pointer;">
                        📷 Foto del local / paquete (opcional)
                    </button>
                    <span id="nl-status-foto-entrega" style="font-size:0.76rem; font-weight:700; color:#64748b;">Sin foto</span>
                </div>
                <label style="display:block; font-weight:700; margin-bottom:4px;">DNI (opcional)</label>
                <input id="nl-receptor-dni" type="text" placeholder="Ej: 32123456" style="width:100%; padding:8px; border:1px solid #cbd5e1; border-radius:6px; margin-bottom:10px; box-sizing:border-box;">
                <label style="display:block; font-weight:700; margin-bottom:4px;">Observaciones de entrega (opcional)</label>
                <textarea id="nl-receptor-obs" rows="2" placeholder="Ej: Recibido en portería..." style="width:100%; padding:8px; border:1px solid #cbd5e1; border-radius:6px; box-sizing:border-box; resize:none;"></textarea>
            </div>
        `,
        showCancelButton: true,
        showDenyButton: true,
        confirmButtonText: '📢 Entregar y Avisar',
        denyButtonText: '✅ Solo Marcar Entregado',
        cancelButtonText: 'Cancelar',
        confirmButtonColor: '#059669',
        denyButtonColor: '#2563eb',
        cancelButtonColor: '#64748b',
        didOpen: () => {
            const btnTitular = document.getElementById('nl-btn-modo-titular');
            const btnTercero = document.getElementById('nl-btn-modo-tercero');
            const bloqueTercero = document.getElementById('nl-bloque-tercero');
            const inputNombre = document.getElementById('nl-receptor-nombre');
            const lblReceptor = document.getElementById('nl-lbl-receptor');
            const inputLugar = document.getElementById('nl-tercero-lugar');

            const aplicarModo = (esTercero) => {
                nlModoTercero = esTercero;
                if (esTercero) {
                    btnTercero.style.border = '2px solid #d97706';
                    btnTercero.style.background = '#fef3c7';
                    btnTercero.style.color = '#92400e';
                    btnTitular.style.border = '1.5px solid #cbd5e1';
                    btnTitular.style.background = '#f8fafc';
                    btnTitular.style.color = '#475569';
                    bloqueTercero.style.display = 'block';
                    lblReceptor.textContent = 'Nombre de quien recibe (vecino/comercio) *';
                    if (inputNombre && inputNombre.value.trim() === nombreVecinoDef.trim()) {
                        inputNombre.value = '';
                        inputNombre.placeholder = 'Ej: Soledad';
                    }
                    inputNombre?.focus();
                } else {
                    btnTitular.style.border = '2px solid #059669';
                    btnTitular.style.background = '#ecfdf5';
                    btnTitular.style.color = '#065f46';
                    btnTercero.style.border = '1.5px solid #cbd5e1';
                    btnTercero.style.background = '#f8fafc';
                    btnTercero.style.color = '#475569';
                    bloqueTercero.style.display = 'none';
                    lblReceptor.textContent = 'Nombre de quien recibe *';
                    if (inputNombre && !inputNombre.value.trim()) {
                        inputNombre.value = nombreVecinoDef;
                    }
                }
            };

            btnTitular?.addEventListener('click', () => aplicarModo(false));
            btnTercero?.addEventListener('click', () => aplicarModo(true));

            document.querySelectorAll('.nl-chip-tercero').forEach((chip) => {
                chip.addEventListener('click', () => {
                    nlTerceroVinculo = chip.getAttribute('data-vinculo') || 'Vecino / Comercio cercano';
                    const prefijo = chip.getAttribute('data-prefijo') || '';
                    if (inputLugar && !inputLugar.value.trim()) {
                        inputLugar.value = prefijo;
                    }
                    inputLugar?.focus();
                });
            });

            const btnFoto = document.getElementById('nl-btn-foto-entrega');
            const inputFoto = document.getElementById('nl-input-foto-entrega');
            const statusFoto = document.getElementById('nl-status-foto-entrega');
            btnFoto?.addEventListener('click', () => inputFoto?.click());
            inputFoto?.addEventListener('change', async (e) => {
                const file = e.target?.files?.[0];
                if (!file) return;
                btnFoto.disabled = true;
                btnFoto.textContent = '⏳ Procesando...';
                try {
                    nlFotoBase64 = await procesarImagen(file, 1000, 'color');
                    if (statusFoto) {
                        statusFoto.textContent = '✅ Foto lista';
                        statusFoto.style.color = '#059669';
                    }
                    btnFoto.textContent = '🔄 Cambiar foto';
                } catch (errFoto) {
                    Swal.showValidationMessage(`Error procesando foto: ${errFoto.message}`);
                    btnFoto.textContent = '📷 Foto del local / paquete (opcional)';
                } finally {
                    btnFoto.disabled = false;
                }
            });
        },
        preConfirm: leerDatosFormNl,
        preDeny: leerDatosFormNl
    });

    if (!isConfirmed && !isDenied) return;

    const payloadDatos = formRes || {
        receptor_nombre: nombreVecinoDef,
        receptor_dni: null,
        observaciones: null,
        entregado_en_alternativo: false,
        entregado_a_tercero: false,
        tercero_vinculo: null,
        tercero_referencia_lugar: null,
        tercero_telefono: null,
        foto_entrega: null
    };

    let latitud = null;
    let longitud = null;
    if (navigator.geolocation) {
        await new Promise(resolve => {
            navigator.geolocation.getCurrentPosition(
                pos => { latitud = pos.coords.latitude; longitud = pos.coords.longitude; resolve(); },
                () => resolve(),
                { timeout: 1500, enableHighAccuracy: true }
            );
        });
    }

    Swal.fire({ title: 'Registrando entrega...', allowOutsideClick: false, didOpen: () => Swal.showLoading() });
    try {
        const res = await fetch(`${API_BASE_URL}/api/logistica/movil/entregas/confirmar`, {
            method: 'POST',
            headers: { 'Authorization': `Bearer ${state.sesion.token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({
                id_presupuesto: presupuestoId,
                tipo_confirmacion: 'detallada',
                nuevo_estado: 'ENTREGADO',
                receptor_nombre: payloadDatos.receptor_nombre,
                receptor_dni: payloadDatos.receptor_dni,
                observaciones: payloadDatos.observaciones,
                entregado_en_alternativo: Boolean(payloadDatos.entregado_en_alternativo),
                entregado_a_tercero: Boolean(payloadDatos.entregado_a_tercero),
                tercero_vinculo: payloadDatos.tercero_vinculo,
                tercero_referencia_lugar: payloadDatos.tercero_referencia_lugar,
                tercero_telefono: payloadDatos.tercero_telefono,
                foto_entrega: payloadDatos.foto_entrega,
                latitud,
                longitud,
                notificar_cliente: Boolean(isConfirmed)
            })
        });
        const data = await res.json();
        Swal.close();
        if (data.success) {
            await Swal.fire({
                icon: 'success',
                title: '✅ Entrega Confirmada',
                text: `El pedido #${codPedido} quedó marcado como ENTREGADO (Hito 6).`,
                timer: 1800,
                showConfirmButton: false
            });
            if (typeof cargarRutaActiva === 'function') await cargarRutaActiva();
        } else {
            Swal.fire('Error', data.error || 'No se pudo confirmar la entrega', 'error');
        }
    } catch (err) {
        Swal.close();
        Swal.fire('Error de Red', err.message, 'error');
    }
}

async function confirmarEntregaPoolMayoristaUi(presupuestoId) {
    const listaEntregas = (typeof state !== 'undefined' && Array.isArray(state?.entregas)) ? state.entregas : (window.state?.entregas || []);
    const entregaData = listaEntregas.find(e => String(e.id_presupuesto) === String(presupuestoId));
    const nombreComercio = entregaData?.cliente?.nombre || 'Cliente Pool';
    const marcaProd = entregaData?.productor_marca || 'Pool Mayorista';
    const codOrden = entregaData?.codigo_orden || presupuestoId;
    const pendientes = Math.max(1, Number(entregaData?.cajas_pendientes_entrega ?? (Number(entregaData?.cajas_aprobadas_qc || 1) - Number(entregaData?.cajas_entregadas || 0))));
    const cuar = Number(entregaData?.cajas_cuarentena_qc || 0);
    const escSwalPm = (s) => String(s || '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

    let pmFotoBase64 = null;

    const { value: formRes, isConfirmed } = await Swal.fire({
        title: `🤝 Confirmar Entrega ${escSwalPm(codOrden)}`,
        html: `
            <div style="text-align:left; font-size:0.9rem; color:#334155;">
                <div style="background:#eef2ff; border:1px solid #c7d2fe; color:#3730a3; padding:8px 10px; border-radius:6px; margin-bottom:10px; font-weight:700;">
                    🏭 ${escSwalPm(marcaProd)} · 🏪 ${escSwalPm(nombreComercio)}
                </div>
                ${cuar > 0 ? `<div style="background:#fef3c7; border:1px solid #f59e0b; color:#92400e; padding:7px 9px; border-radius:6px; margin-bottom:10px; font-size:0.8rem; font-weight:700;">⚠️ ${cuar} caja(s) retenida(s) en cuarentena QC. Entregar hasta ${pendientes} caja(s) aprobadas.</div>` : ''}
                <label style="display:block; font-weight:700; margin-bottom:4px;">Cajas a entregar ahora (máx. ${pendientes}) *</label>
                <input id="pm-cajas-entregar" type="number" min="1" max="${pendientes}" value="${pendientes}" style="width:100%; padding:8px; border:1px solid #cbd5e1; border-radius:6px; margin-bottom:10px; box-sizing:border-box; font-weight:800;">
                <label style="display:block; font-weight:700; margin-bottom:4px;">Nombre de quien recibe *</label>
                <input id="pm-receptor-nombre" type="text" value="${escSwalPm(nombreComercio)}" style="width:100%; padding:8px; border:1px solid #cbd5e1; border-radius:6px; margin-bottom:10px; box-sizing:border-box;">
                <label style="display:block; font-weight:700; margin-bottom:4px;">DNI (opcional)</label>
                <input id="pm-receptor-dni" type="text" placeholder="Ej: 30123456" style="width:100%; padding:8px; border:1px solid #cbd5e1; border-radius:6px; margin-bottom:10px; box-sizing:border-box;">
                <div style="margin-bottom:10px; display:flex; align-items:center; justify-content:space-between; gap:8px; flex-wrap:wrap; background:#f8fafc; border:1px dashed #cbd5e1; border-radius:8px; padding:8px 10px;">
                    <input type="file" id="pm-input-foto-entrega" accept="image/*" capture="environment" style="display:none;">
                    <button type="button" id="pm-btn-foto-entrega" style="background:#ffffff; border:1px solid #94a3b8; color:#334155; padding:6px 10px; border-radius:6px; font-weight:700; font-size:0.8rem; cursor:pointer;">
                        📷 Foto de entrega (opcional)
                    </button>
                    <span id="pm-status-foto-entrega" style="font-size:0.76rem; font-weight:700; color:#64748b;">Sin foto</span>
                </div>
                <label style="display:block; font-weight:700; margin-bottom:4px;">Observaciones (opcional)</label>
                <textarea id="pm-receptor-obs" rows="2" placeholder="Ej: Cajas íntegras en mostrador..." style="width:100%; padding:8px; border:1px solid #cbd5e1; border-radius:6px; box-sizing:border-box; resize:none;"></textarea>
            </div>
        `,
        showCancelButton: true,
        confirmButtonText: '✅ Confirmar Entrega Pool',
        cancelButtonText: 'Cancelar',
        confirmButtonColor: '#4f46e5',
        didOpen: () => {
            const btnFoto = document.getElementById('pm-btn-foto-entrega');
            const inputFoto = document.getElementById('pm-input-foto-entrega');
            const statusFoto = document.getElementById('pm-status-foto-entrega');
            btnFoto?.addEventListener('click', () => inputFoto?.click());
            inputFoto?.addEventListener('change', async (e) => {
                const file = e.target?.files?.[0];
                if (!file) return;
                btnFoto.disabled = true;
                btnFoto.textContent = '⏳ Procesando...';
                try {
                    pmFotoBase64 = await procesarImagen(file, 1000, 'color');
                    if (statusFoto) {
                        statusFoto.textContent = '✅ Foto lista';
                        statusFoto.style.color = '#059669';
                    }
                    btnFoto.textContent = '🔄 Cambiar foto';
                } catch (errFoto) {
                    Swal.showValidationMessage(`Error procesando foto: ${errFoto.message}`);
                    btnFoto.textContent = '📷 Foto de entrega (opcional)';
                } finally {
                    btnFoto.disabled = false;
                }
            });
        },
        preConfirm: () => {
            const cajas = parseInt(document.getElementById('pm-cajas-entregar')?.value || '0', 10);
            const receptorNombre = document.getElementById('pm-receptor-nombre')?.value.trim();
            if (!Number.isInteger(cajas) || cajas < 1 || cajas > pendientes) {
                Swal.showValidationMessage(`Indicá entre 1 y ${pendientes} cajas.`);
                return false;
            }
            if (!receptorNombre) {
                Swal.showValidationMessage('Ingresá el nombre de quien recibe.');
                return false;
            }
            return {
                cajas_entregadas_ahora: cajas,
                receptor_nombre: receptorNombre,
                receptor_dni: document.getElementById('pm-receptor-dni')?.value.trim() || null,
                observaciones: document.getElementById('pm-receptor-obs')?.value.trim() || null,
                foto_entrega: pmFotoBase64 || null
            };
        }
    });

    if (!isConfirmed || !formRes) return;

    let latitud = null;
    let longitud = null;
    if (navigator.geolocation) {
        await new Promise(resolve => {
            navigator.geolocation.getCurrentPosition(
                pos => { latitud = pos.coords.latitude; longitud = pos.coords.longitude; resolve(); },
                () => resolve(),
                { timeout: 1500, enableHighAccuracy: true }
            );
        });
    }

    Swal.fire({ title: 'Registrando entrega Pool...', allowOutsideClick: false, didOpen: () => Swal.showLoading() });
    try {
        const res = await fetch(`${API_BASE_URL}/api/logistica/movil/entregas/confirmar`, {
            method: 'POST',
            headers: { 'Authorization': `Bearer ${state.sesion.token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({
                id_presupuesto: presupuestoId,
                tipo_confirmacion: 'detallada',
                ...formRes,
                latitud,
                longitud
            })
        });
        const data = await res.json();
        if (!res.ok || !data.success) throw new Error(data.error || 'Error al confirmar entrega Pool');
        Swal.fire('✅ Entrega Pool Confirmada', `${data.cajas_entregadas}/${data.cajas_aprobadas_qc} cajas aprobadas entregadas.`, 'success');
        if (typeof window.cargarRutaActiva === 'function') await window.cargarRutaActiva();
    } catch (err) {
        Swal.fire('Error', err.message, 'error');
    }
}

async function confirmarOrdenRetiroComercialUi(presupuestoId) {
    const listaEntregas = Array.isArray(state?.entregas) ? state.entregas : (window.state?.entregas || []);
    const entregaData = listaEntregas.find(e => String(e.id_presupuesto) === String(presupuestoId));
    const nombreComercio = entregaData?.cliente?.nombre || 'Cliente';

    let items = [];
    try {
        const resDet = await fetch(`${API_BASE_URL}/api/logistica/movil/pedidos/${encodeURIComponent(presupuestoId)}/detalles`, {
            headers: { 'Authorization': `Bearer ${state.sesion.token}` }
        });
        const dataDet = await resDet.json();
        if (dataDet.success && Array.isArray(dataDet.data)) {
            items = dataDet.data;
        }
    } catch (_) {}

    const itemsHtml = items.length > 0
        ? `
            <div style="margin: 10px 0; max-height: 150px; overflow-y: auto; background: #fff7ed; border: 1px solid #fdba74; border-radius: 6px; padding: 8px 10px;">
                <div style="font-size: 0.78rem; font-weight: 800; color: #9a3412; margin-bottom: 4px;">Mercadería a retirar:</div>
                ${items.map(it => `<div style="font-size: 0.84rem; color: #7c2d12; padding: 2px 0;">• <strong>${parseFloat(it.cantidad)} u.</strong> — ${escRetiroHtml(it.descripcion_bunker || it.descripcion || it.articulo || '')}</div>`).join('')}
            </div>
        `
        : '';

    const leerFormRetCom = () => ({
        receptor_nombre: document.getElementById('retcom-receptor-nombre')?.value.trim() || nombreComercio,
        observaciones: document.getElementById('retcom-obs')?.value.trim() || null
    });

    const { value: formVal, isConfirmed, isDenied } = await Swal.fire({
        title: `🔄 Confirmar Retiro #${escRetiroHtml(presupuestoId)}`,
        html: `
            <div style="text-align: left; font-size: 0.9rem; color: #334155;">
                <div style="font-weight: 700; color: #1e293b; margin-bottom: 6px;">🏪 ${escRetiroHtml(nombreComercio)}</div>
                ${itemsHtml}
                <label style="display:block; font-weight:700; font-size:0.82rem; margin-top:8px; margin-bottom:4px;">Quién entrega la mercadería (opcional)</label>
                <input id="retcom-receptor-nombre" type="text" placeholder="Ej: Encargado / Mostrador" style="width:100%; padding:8px; border:1px solid #cbd5e1; border-radius:6px; box-sizing:border-box; margin-bottom:8px;">
                <label style="display:block; font-weight:700; font-size:0.82rem; margin-bottom:4px;">Observaciones (opcional)</label>
                <input id="retcom-obs" type="text" placeholder="Ej: Mercadería cerrada OK" style="width:100%; padding:8px; border:1px solid #cbd5e1; border-radius:6px; box-sizing:border-box;">
            </div>
        `,
        showCancelButton: true,
        showDenyButton: true,
        confirmButtonText: '📢 Retirar y Avisar WhatsApp',
        denyButtonText: '💾 Solo Retirar',
        cancelButtonText: 'Cancelar',
        confirmButtonColor: '#ea580c',
        denyButtonColor: '#059669',
        cancelButtonColor: '#64748b',
        preConfirm: leerFormRetCom,
        preDeny: leerFormRetCom
    });

    if (!isConfirmed && !isDenied) return;
    const notificarWa = Boolean(isConfirmed);

    let latitud = null;
    let longitud = null;
    if (navigator.geolocation) {
        await new Promise(resolve => {
            navigator.geolocation.getCurrentPosition(
                pos => { latitud = pos.coords.latitude; longitud = pos.coords.longitude; resolve(); },
                () => resolve(),
                { timeout: 1500, enableHighAccuracy: true }
            );
        });
    }

    Swal.fire({
        title: notificarWa ? 'Confirmando retiro y avisando...' : 'Registrando retiro...',
        allowOutsideClick: false,
        didOpen: () => Swal.showLoading()
    });

    try {
        const res = await fetch(`${API_BASE_URL}/api/logistica/movil/entregas/confirmar`, {
            method: 'POST',
            headers: {
                'Authorization': `Bearer ${state.sesion.token}`,
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({
                id_presupuesto: presupuestoId,
                tipo_confirmacion: 'detallada',
                nuevo_estado: 'RETIRADO',
                receptor_nombre: formVal?.receptor_nombre || nombreComercio,
                observaciones: formVal?.observaciones || null,
                latitud,
                longitud,
                notificar_cliente: notificarWa
            })
        });
        const data = await res.json();
        if (res.ok && data.success) {
            await Swal.fire({
                icon: 'success',
                title: '✅ ¡Retiro Registrado!',
                text: notificarWa
                    ? (data.whatsapp_enviado
                        ? `El retiro #${presupuestoId} quedó asentado y se envió el aviso corto por WhatsApp.`
                        : `El retiro #${presupuestoId} quedó asentado (WhatsApp no enviado: ${(data.whatsapp_errores || []).join(', ') || 'sin contacto activo'}).`)
                    : `El retiro #${presupuestoId} quedó asentado en la Hoja de Ruta.`,
                timer: 2000,
                showConfirmButton: false
            });
            await cargarRutaActiva();
            await window.verificarPendientesMismaParada(presupuestoId);
        } else {
            Swal.fire('Error', data.error || 'No se pudo confirmar el retiro.', 'error');
        }
    } catch (err) {
        Swal.fire('Error de Red', err.message || 'No se pudo conectar con el servidor.', 'error');
    }
}

function confirmarEntrega(presupuestoId, tipoPedido = 'entrega') {
    console.log('[ENTREGA] Confirmar', tipoPedido, 'de presupuesto:', presupuestoId);

    if (/^NL-\d+$/i.test(String(presupuestoId || ''))) {
        confirmarEntregaNodoLocalUi(presupuestoId);
        return;
    }

    if (/^PM-\d+$/i.test(String(presupuestoId || ''))) {
        confirmarEntregaPoolMayoristaUi(presupuestoId);
        return;
    }

    const entregaEnRuta = (window.state?.entregas || state?.entregas || []).find(e => String(e.id_presupuesto) === String(presupuestoId));
    if (esOrdenRetiroComercial(entregaEnRuta)) {
        confirmarOrdenRetiroComercialUi(presupuestoId);
        return;
    }

    // FASE 3 Intercepción: Retiros de Mantenimiento
    if (tipoPedido === 'retiro' && String(presupuestoId).startsWith('RT-')) {
        const idOrden = presupuestoId.replace('RT-', '');
        const ordenData = state.entregas.find(e => e.id_presupuesto === presupuestoId);
        
        if (ordenData.estado_logistico === 'PENDIENTE_CLIENTE') {
            // Carga Manual (Contingencia)
            window.abrirContingenciaRetiro(idOrden, ordenData);
            return;
        } else if (ordenData.estado_logistico === 'PENDIENTE_VALIDACION') {
            // Validar Visualmente
            window.abrirValidarRetiro(idOrden, ordenData);
            return;
        }
    }

    // Para entregas de pedidos estándar, unificar con el flujo completo de Registro de Conformidad + Aviso WhatsApp (igual al escaneo QR)
    if (tipoPedido === 'entrega' && !String(presupuestoId).startsWith('RT-')) {
        onScanSuccess(String(presupuestoId));
        return;
    }

    import('../modules/confirmacion.js?v=2').then(module => {
        module.mostrarModalOpciones(presupuestoId, tipoPedido);
    }).catch(error => {
        console.error('[ENTREGA] Error al cargar módulo:', error);
        alert('❌ Error crítico al cargar módulo de confirmación: ' + (error.message || error));
    });
}

function finalizarRutaDelDia() {
    import('../modules/ruta.js?v=2').then(module => {
        module.finalizarRutaDelDia();
    }).catch(error => {
        console.error('[RUTA] Error al cargar módulo:', error);
        alert('Error al cargar módulo de ruta');
    });
}

// -------------------------------------------------------------
// Controladores de Vida Operativa de Ruta (Fase 11)
// -------------------------------------------------------------

window.toggleEstadoRuta = async (nuevoEstado) => {
    if (!state.ruta) return;

    if (nuevoEstado !== 'EN_CAMINO') {
        // Detener ruta / Volver a modo armado
        const resConfirm = await Swal.fire({
            title: '⏹ Detener Ruta',
            text: '¿Desea detener la ruta y regresar a MODO ARMADO para editar pedidos?',
            icon: 'warning',
            showCancelButton: true,
            confirmButtonText: 'Sí, Detener Ruta',
            cancelButtonText: 'Cancelar',
            confirmButtonColor: '#f59e0b',
            cancelButtonColor: '#64748b'
        });
        if (!resConfirm.isConfirmed) return;

        try {
            const res = await fetch(`${API_BASE_URL}/api/logistica/movil/rutas/${state.ruta.id}/estado`, {
                method: 'PUT',
                headers: { 'Authorization': `Bearer ${state.sesion.token}`, 'Content-Type': 'application/json' },
                body: JSON.stringify({ estado: nuevoEstado })
            });
            const data = await res.json();
            if (data.success) {
                state.ruta.estado = nuevoEstado;
                renderizarEntregas(); 
            } else Swal.fire('Error', data.error || 'No se pudo cambiar el estado', 'error');
        } catch(err) {
            console.error('[TOGGLE ESTADO] Error de red:', err);
            Swal.fire('Error de Red', 'No se pudo conectar con el servidor. Verifique su conexión.', 'error');
        }
        return;
    }

    // Caso INICIAR RUTA (nuevoEstado === 'EN_CAMINO'):
    // 1. Consultar GPS rápido del chofer (no bloqueante) + destinatarios y ventanas ETA
    Swal.fire({
        title: 'Calculando ruta y horarios...',
        html: '<div style="font-size:0.9rem; color:#64748b;">Obteniendo clientes y calculando ventanas estimadas de llegada...</div>',
        allowOutsideClick: false,
        didOpen: () => Swal.showLoading()
    });

    let origenLatGps = null;
    let origenLngGps = null;
    if (navigator.geolocation) {
        await new Promise((resolve) => {
            navigator.geolocation.getCurrentPosition(
                (pos) => {
                    origenLatGps = pos.coords.latitude;
                    origenLngGps = pos.coords.longitude;
                    resolve();
                },
                () => resolve(),
                { timeout: 1200, enableHighAccuracy: false }
            );
        });
    }

    const consultarDestinatariosEta = async (margenMin) => {
        const qs = new URLSearchParams({ margen_salida_min: String(margenMin || 0) });
        if (origenLatGps != null && origenLngGps != null) {
            qs.set('origen_lat', String(origenLatGps));
            qs.set('origen_lng', String(origenLngGps));
        }
        const resp = await fetch(`${API_BASE_URL}/api/logistica/movil/rutas/${state.ruta.id}/destinatarios-inicio?${qs.toString()}`, {
            headers: { 'Authorization': `Bearer ${state.sesion.token}` }
        });
        return resp.json();
    };

    let clientesRuta = [];
    let resumenEta = null;
    try {
        const d = await consultarDestinatariosEta(0);
        if (d.success && Array.isArray(d.clientes)) {
            clientesRuta = d.clientes;
            resumenEta = d.resumen_eta || null;
        }
    } catch (e) {
        console.warn('[INICIAR-RUTA] Error consultando destinatarios de inicio:', e.message);
    }

    // Si no hay clientes cargados en la ruta
    if (clientesRuta.length === 0) {
        const resSimple = await Swal.fire({
            title: '🚀 Iniciar Ruta',
            text: '¿Desea iniciar la ruta de reparto ahora?',
            icon: 'question',
            showCancelButton: true,
            confirmButtonText: 'Sí, Iniciar',
            cancelButtonText: 'Cancelar',
            confirmButtonColor: '#059669',
            cancelButtonColor: '#64748b'
        });
        if (!resSimple.isConfirmed) return;

        try {
            const res = await fetch(`${API_BASE_URL}/api/logistica/movil/rutas/${state.ruta.id}/estado`, {
                method: 'PUT',
                headers: { 'Authorization': `Bearer ${state.sesion.token}`, 'Content-Type': 'application/json' },
                body: JSON.stringify({ estado: 'EN_CAMINO', notificar_clientes: false })
            });
            const data = await res.json();
            if (data.success) {
                state.ruta.estado = 'EN_CAMINO';
                renderizarEntregas();
            } else Swal.fire('Error', data.error || 'No se pudo iniciar la ruta', 'error');
        } catch(err) {
            Swal.fire('Error de Red', err.message, 'error');
        }
        return;
    }

    // 2. Construir modal interactivo con selección de clientes + ventanas ETA
    let margenSalidaMin = 0;
    let incluirHorarioEstimado = true;
    const escInicio = (s) => String(s || '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

    const generarListaHtmlInicio = (lista) => lista.map((c, idx) => {
        const partesBadge = [];
        if (c.tipo_parada === 'ENTREGA_NODO_LOCAL') partesBadge.push(`🛵 ${c.nodo_nombre_marca || 'Tienda'} #${c.codigo_pedido || ''}`);
        else if (Array.isArray(c.pedidos) && c.pedidos.length > 0) partesBadge.push(`📦 Pedido #${c.pedidos.join(', #')}`);
        if (Array.isArray(c.retiros) && c.retiros.length > 0) partesBadge.push(`🔄 Retiro #${c.retiros.join(', #')}`);
        if (Array.isArray(c.sobres) && c.sobres.length > 0) partesBadge.push(`💵 Sobre #${c.sobres.join(', #')}`);
        if (c.tipo_parada === 'VISITA_COMERCIAL') partesBadge.push(`🎯 Presentación Empresa`);

        let badgeStyle = 'background: #dcfce7; color: #166534;';
        if (c.tipo_parada === 'ENTREGA_NODO_LOCAL') badgeStyle = 'background: #d1fae5; color: #065f46; border: 1px solid #6ee7b7;';
        else if (c.tipo_parada === 'VISITA_COMERCIAL') badgeStyle = 'background: #ffedd5; color: #c2410c; border: 1px solid #fdba74;';
        else if (c.tipo_parada === 'SOLO_SOBRE') badgeStyle = 'background: #ede9fe; color: #5b21b6;';
        else if (c.tipo_parada === 'SOLO_RETIRO') badgeStyle = 'background: #ffedd5; color: #c2410c;';
        else if (partesBadge.length > 1) badgeStyle = 'background: #e0e7ff; color: #3730a3;';

        const badgeTipo = `<span style="${badgeStyle} padding: 2px 6px; border-radius: 4px; font-size: 0.7rem; font-weight: bold;">${escInicio(partesBadge.join(' + '))}</span>`;

        const badgeEta = !c.sin_coordenadas && c.ventana_label
            ? `<span style="background:#eff6ff; color:#1d4ed8; border:1px solid #bfdbfe; padding:2px 6px; border-radius:4px; font-size:0.7rem; font-weight:800;">🕒 ${escInicio(c.ventana_label)}${c.eta_puntual_hora ? ` (aprox. ${escInicio(c.eta_puntual_hora)})` : ''}</span>`
            : `<span style="background:#fef3c7; color:#92400e; border:1px solid #fcd34d; padding:2px 6px; border-radius:4px; font-size:0.7rem; font-weight:700;">⚠️ Sin GPS${c.ventana_label ? ` · Est. ${escInicio(c.ventana_label)}` : ''}</span>`;

        const alertaFranja = c.fuera_de_franja_cliente && c.franja_cliente_label
            ? `<div style="font-size:0.72rem; color:#b45309; background:#fef3c7; border:1px solid #f59e0b; padding:3px 6px; border-radius:4px; margin-top:4px; font-weight:800;">⚠️ Cliente pidió ${escInicio(c.franja_cliente_label)} (cae fuera de su franja)</div>`
            : '';

        const infoContacto = c.tiene_whatsapp
            ? `<div style="font-size: 0.75rem; color: #059669; font-weight: 600; margin-top: 2px; display: flex; align-items: center; gap: 4px; flex-wrap: wrap;">
                 <span>📱</span> <span>${escInicio(c.destinatarios.map(d => `${d.nombre}: ${d.numero}`).join(' • '))}</span>
                 ${c.tiene_email && c.tipo_parada !== 'ENTREGA_NODO_LOCAL' ? `<span style="color:#475569; margin-left:4px;">✉️ ${escInicio(c.email)}</span>` : ''}
               </div>`
            : (c.tiene_email
                ? `<div style="font-size: 0.74rem; color: #475569; font-weight: bold; margin-top: 2px;">
                     ✉️ Sin WhatsApp • Correo registrado: ${escInicio(c.email)}
                   </div>`
                : `<div style="font-size: 0.72rem; color: #dc2626; font-weight: bold; margin-top: 2px;">
                     ⚠️ ${c.tipo_parada === 'VISITA_COMERCIAL' ? 'Visita presencial en frío (sin teléfono aún)' : 'Sin WhatsApp configurado'}
                   </div>`);

        return `
            <div style="display: flex; align-items: flex-start; gap: 10px; padding: 10px; border-bottom: 1px solid #f1f5f9; background: ${c.tiene_whatsapp ? '#ffffff' : '#f8fafc'}; text-align: left;">
                <input type="checkbox" 
                       class="chk-cliente-inicio" 
                       data-id="${c.cliente_id}" 
                       ${c.tiene_whatsapp ? 'checked' : 'disabled'}
                       style="margin-top: 3px; width: 18px; height: 18px; cursor: pointer; accent-color: #059669; flex-shrink: 0;">
                <div style="flex: 1; min-width: 0;">
                    <div style="display: flex; justify-content: space-between; align-items: center; gap: 6px; flex-wrap: wrap;">
                        <span style="font-weight: 700; font-size: 0.88rem; color: #1e293b; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">
                            ${idx + 1}. ${escInicio(c.nombre)}
                        </span>
                        <div style="display:flex; gap:4px; flex-wrap:wrap;">${badgeTipo}${badgeEta}</div>
                    </div>
                    <div style="font-size: 0.76rem; color: #64748b; margin-top: 2px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">
                        📍 ${escInicio(c.direccion)}
                    </div>
                    ${alertaFranja}
                    ${infoContacto}
                </div>
            </div>
        `;
    }).join('');

    const generarPreviewHtmlInicio = (lista, incluirEta) => {
        const sampleEntrega = lista.find(c => c.tipo_parada === 'ENTREGA' || c.tipo_parada === 'ENTREGA_Y_RETIRO');
        const sampleRetiro = lista.find(c => c.tipo_parada === 'SOLO_RETIRO');
        const sampleSobre = lista.find(c => c.tipo_parada === 'SOLO_SOBRE');
        const sampleNodo = lista.find(c => c.tipo_parada === 'ENTREGA_NODO_LOCAL');
        const partes = [];
        if (sampleEntrega) {
            const txtPed = (Array.isArray(sampleEntrega.pedidos) && sampleEntrega.pedidos.length > 0)
                ? (sampleEntrega.pedidos.length > 1 ? `pedidos #${sampleEntrega.pedidos.join(', #')}` : `pedido #${sampleEntrega.pedidos[0]}`)
                : 'pedido';
            const etaL = (incluirEta && sampleEntrega.ventana_label)
                ? ` Estimamos pasar entre las ${sampleEntrega.ventana_label}.`
                : '';
            partes.push(`<div><strong>LAMDA (Entrega):</strong> <em>"LAMDA en camino con su ${escInicio(txtPed)}.${escInicio(etaL)} Muchas gracias."</em></div>`);
        }
        if (sampleRetiro) {
            const txtRet = (Array.isArray(sampleRetiro.retiros) && sampleRetiro.retiros.length > 0)
                ? (sampleRetiro.retiros.length > 1 ? `retiros #${sampleRetiro.retiros.join(', #')}` : `retiro #${sampleRetiro.retiros[0]}`)
                : 'retiro';
            const etaR = (incluirEta && sampleRetiro.ventana_label)
                ? ` Estimamos pasar entre las ${sampleRetiro.ventana_label}.`
                : '';
            partes.push(`<div${partes.length > 0 ? ' style="margin-top:6px;"' : ''}><strong>LAMDA (Retiro):</strong> <em>"LAMDA en camino para ${escInicio(txtRet)}.${escInicio(etaR)} Muchas gracias."</em></div>`);
        }
        if (sampleSobre) {
            const txtSob = (Array.isArray(sampleSobre.sobres) && sampleSobre.sobres.length > 0)
                ? (sampleSobre.sobres.length > 1 ? `los sobres #${sampleSobre.sobres.join(', #')}` : `el sobre #${sampleSobre.sobres[0]}`)
                : 'el sobre';
            const etaS = (incluirEta && sampleSobre.ventana_label)
                ? ` Estimamos pasar entre las ${sampleSobre.ventana_label}.`
                : '';
            partes.push(`<div${partes.length > 0 ? ' style="margin-top:6px;"' : ''}><strong>LAMDA (Sobre):</strong> <em>"LAMDA en camino para retirar ${escInicio(txtSob)}.${escInicio(etaS)} Muchas gracias."</em></div>`);
        }
        if (sampleNodo) {
            const marca = sampleNodo.nodo_nombre_marca || 'Tienda';
            const nombreN = sampleNodo.nombre || '';
            const codN = sampleNodo.codigo_pedido || '';
            const saludoN = nombreN ? `Hola ${nombreN}, te` : 'Te';
            const etaN = (incluirEta && sampleNodo.ventana_label)
                ? ` Estimamos pasar hoy entre las ${sampleNodo.ventana_label}.`
                : '';
            partes.push(`<div${partes.length > 0 ? ' style="margin-top:6px;"' : ''}><strong>${escInicio(marca)} (Marca Blanca):</strong> <em>"${escInicio(saludoN)} avisamos que tu pedido #${escInicio(codN)} de ${escInicio(marca)} ya salió en reparto hacia tu domicilio.${escInicio(etaN)} ¡Muchas gracias!"</em></div>`);
        }
        if (partes.length === 0) {
            return '<em>Se enviará el aviso correspondiente a cada destinatario seleccionado.</em>';
        }
        return partes.join('');
    };

    const conWhatsApp = clientesRuta.filter(c => c.tiene_whatsapp);
    let cantSeleccionados = conWhatsApp.length;
    const textoOrigenResumen = (res) => {
        if (!res) return 'Calculando recorrido...';
        const origenNom = res.origen_usado?.nombre || 'Base';
        const motorTxt = res.fuente_calculo === 'GOOGLE_DIRECTIONS' ? 'Tránsito Google' : 'Estimación local';
        const distTxt = res.distancia_total_km != null ? ` · ${res.distancia_total_km} km` : '';
        const minTxt = res.tiempo_estimado_min != null ? ` · ~${res.tiempo_estimado_min} min totales` : '';
        return `Origen: ${origenNom} · ${motorTxt}${distTxt}${minTxt}`;
    };

    const modalHtml = `
        <div style="font-family: inherit; width: 100%; box-sizing: border-box;">
            <p style="font-size: 0.86rem; color: #475569; margin: 0 0 8px 0; text-align: center;">
                Verificá los horarios estimados y a qué clientes notificar por WhatsApp:
            </p>

            <div style="background:#f8fafc; border:1px solid #cbd5e1; border-radius:8px; padding:8px 10px; margin-bottom:8px; text-align:left;">
                <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:6px; margin-bottom:6px;">
                    <span style="font-size:0.76rem; font-weight:800; color:#334155;">🚚 Salida de camioneta:</span>
                    <div style="display:flex; gap:4px;">
                        <button type="button" class="btn-margen-eta" data-margen="0" style="padding:3px 8px; border-radius:5px; font-size:0.72rem; font-weight:800; cursor:pointer; border:1.5px solid #059669; background:#ecfdf5; color:#065f46;">Salgo ahora</button>
                        <button type="button" class="btn-margen-eta" data-margen="15" style="padding:3px 8px; border-radius:5px; font-size:0.72rem; font-weight:700; cursor:pointer; border:1px solid #cbd5e1; background:#fff; color:#475569;">+15 min</button>
                        <button type="button" class="btn-margen-eta" data-margen="30" style="padding:3px 8px; border-radius:5px; font-size:0.72rem; font-weight:700; cursor:pointer; border:1px solid #cbd5e1; background:#fff; color:#475569;">+30 min</button>
                    </div>
                </div>
                <label style="display:flex; align-items:center; gap:6px; font-size:0.76rem; font-weight:700; color:#1e293b; cursor:pointer;">
                    <input type="checkbox" id="chk-incluir-eta-movil" checked style="width:15px; height:15px; accent-color:#059669;">
                    <span>🕒 Incluir ventana horaria estimada en el WhatsApp</span>
                </label>
                <div id="txt-eta-origen-movil" style="font-size:0.7rem; color:#64748b; margin-top:4px;">${escInicio(textoOrigenResumen(resumenEta))}</div>
            </div>

            <div style="display: flex; justify-content: space-between; align-items: center; background: #f1f5f9; padding: 6px 10px; border-radius: 6px; margin-bottom: 8px;">
                <span id="txt-contador-modal" style="font-size: 0.8rem; font-weight: bold; color: #334155;">
                    Notificar: ${cantSeleccionados} de ${clientesRuta.length} clientes
                </span>
                <div style="display: flex; gap: 6px;">
                    <button type="button" id="btn-modal-sel-todos" style="background: #ffffff; border: 1px solid #cbd5e1; border-radius: 4px; padding: 3px 8px; font-size: 0.72rem; font-weight: 600; color: #334155; cursor: pointer;">
                        Todos
                    </button>
                    <button type="button" id="btn-modal-des-todos" style="background: #ffffff; border: 1px solid #cbd5e1; border-radius: 4px; padding: 3px 8px; font-size: 0.72rem; font-weight: 600; color: #334155; cursor: pointer;">
                        Ninguno
                    </button>
                </div>
            </div>

            <div id="lista-clientes-inicio-movil" style="max-height: 220px; overflow-y: auto; border: 1px solid #e2e8f0; border-radius: 8px; background: #ffffff;">
                ${generarListaHtmlInicio(clientesRuta)}
            </div>

            <div id="preview-msg-inicio-movil" style="margin-top: 8px; background: #f8fafc; border: 1px dashed #cbd5e1; border-radius: 6px; padding: 8px; font-size: 0.73rem; color: #475569; text-align: left;">
                ${generarPreviewHtmlInicio(clientesRuta, incluirHorarioEstimado)}
            </div>
        </div>
    `;

    const result = await Swal.fire({
        title: '🚀 Iniciar Hoja de Ruta',
        html: modalHtml,
        showCancelButton: true,
        showDenyButton: true,
        confirmButtonText: `🚀 Iniciar y Notificar (${cantSeleccionados})`,
        denyButtonText: '⏩ Iniciar sin Notificar',
        cancelButtonText: 'Cancelar',
        confirmButtonColor: '#059669',
        denyButtonColor: '#64748b',
        cancelButtonColor: '#94a3b8',
        customClass: {
            confirmButton: 'swal2-confirm swal2-styled',
            denyButton: 'swal2-deny swal2-styled',
            cancelButton: 'swal2-cancel swal2-styled'
        },
        didOpen: () => {
            const getCheckboxes = () => document.querySelectorAll('.chk-cliente-inicio:not(:disabled)');
            const updateCount = () => {
                const checked = document.querySelectorAll('.chk-cliente-inicio:checked');
                cantSeleccionados = checked.length;
                const txtCont = document.getElementById('txt-contador-modal');
                if (txtCont) txtCont.innerText = `Notificar: ${cantSeleccionados} de ${clientesRuta.length} clientes`;
                
                const btnConfirm = Swal.getConfirmButton();
                if (btnConfirm) {
                    btnConfirm.innerText = `🚀 Iniciar y Notificar (${cantSeleccionados})`;
                }
            };
            const bindCheckboxListeners = () => {
                document.querySelectorAll('.chk-cliente-inicio').forEach(chk => {
                    chk.addEventListener('change', updateCount);
                });
            };
            bindCheckboxListeners();

            document.getElementById('btn-modal-sel-todos')?.addEventListener('click', () => {
                getCheckboxes().forEach(c => c.checked = true);
                updateCount();
            });

            document.getElementById('btn-modal-des-todos')?.addEventListener('click', () => {
                getCheckboxes().forEach(c => c.checked = false);
                updateCount();
            });

            document.getElementById('chk-incluir-eta-movil')?.addEventListener('change', (e) => {
                incluirHorarioEstimado = Boolean(e.target.checked);
                const prevEl = document.getElementById('preview-msg-inicio-movil');
                if (prevEl) prevEl.innerHTML = generarPreviewHtmlInicio(clientesRuta, incluirHorarioEstimado);
            });

            document.querySelectorAll('.btn-margen-eta').forEach((btn) => {
                btn.addEventListener('click', async () => {
                    const nuevoMargen = Number(btn.getAttribute('data-margen') || 0);
                    if (nuevoMargen === margenSalidaMin) return;
                    margenSalidaMin = nuevoMargen;
                    document.querySelectorAll('.btn-margen-eta').forEach((b) => {
                        const active = Number(b.getAttribute('data-margen')) === margenSalidaMin;
                        b.style.border = active ? '1.5px solid #059669' : '1px solid #cbd5e1';
                        b.style.background = active ? '#ecfdf5' : '#ffffff';
                        b.style.color = active ? '#065f46' : '#475569';
                        b.style.fontWeight = active ? '800' : '700';
                    });
                    const checkedIds = new Set(Array.from(document.querySelectorAll('.chk-cliente-inicio:checked')).map(el => el.getAttribute('data-id')));
                    const txtOrig = document.getElementById('txt-eta-origen-movil');
                    if (txtOrig) txtOrig.textContent = 'Recalculando ventanas horarias...';
                    try {
                        const d = await consultarDestinatariosEta(margenSalidaMin);
                        if (d.success && Array.isArray(d.clientes)) {
                            clientesRuta = d.clientes;
                            resumenEta = d.resumen_eta || null;
                            const listaEl = document.getElementById('lista-clientes-inicio-movil');
                            if (listaEl) {
                                listaEl.innerHTML = generarListaHtmlInicio(clientesRuta);
                                document.querySelectorAll('.chk-cliente-inicio:not(:disabled)').forEach((chk) => {
                                    chk.checked = checkedIds.has(chk.getAttribute('data-id'));
                                });
                                bindCheckboxListeners();
                                updateCount();
                            }
                            const prevEl = document.getElementById('preview-msg-inicio-movil');
                            if (prevEl) prevEl.innerHTML = generarPreviewHtmlInicio(clientesRuta, incluirHorarioEstimado);
                            if (txtOrig) txtOrig.textContent = textoOrigenResumen(resumenEta);
                        }
                    } catch (errRecalc) {
                        if (txtOrig) txtOrig.textContent = `⚠️ Error recalculando: ${errRecalc.message}`;
                    }
                });
            });
        }
    });

    if (!result.isConfirmed && !result.isDenied) {
        // Cancelado
        return;
    }

    const notificar = result.isConfirmed;
    const selectedIds = notificar 
        ? Array.from(document.querySelectorAll('.chk-cliente-inicio:checked')).map(el => el.getAttribute('data-id'))
        : [];

    Swal.fire({
        title: 'Iniciando ruta...',
        html: notificar && selectedIds.length > 0
            ? 'Actualizando estado y despachando avisos de WhatsApp en segundo plano...'
            : 'Actualizando estado de la ruta...',
        allowOutsideClick: false,
        didOpen: () => Swal.showLoading()
    });

    try {
        const res = await fetch(`${API_BASE_URL}/api/logistica/movil/rutas/${state.ruta.id}/estado`, {
            method: 'PUT',
            headers: { 'Authorization': `Bearer ${state.sesion.token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ 
                estado: 'EN_CAMINO',
                notificar_clientes: notificar,
                clientes_ids: selectedIds,
                incluir_horario: incluirHorarioEstimado,
                margen_salida_min: margenSalidaMin,
                origen_lat: origenLatGps,
                origen_lng: origenLngGps
            })
        });
        const data = await res.json();
        
        if (data.success) {
            state.ruta.estado = 'EN_CAMINO';
            if (typeof cargarRutaActiva === 'function') {
                await cargarRutaActiva();
            } else {
                renderizarEntregas();
            }

            Swal.fire({
                icon: 'success',
                title: '🚀 ¡Ruta Iniciada!',
                text: notificar && selectedIds.length > 0 
                    ? `Ruta en camino. Notificando por WhatsApp a ${selectedIds.length} clientes en segundo plano.` 
                    : 'Ruta iniciada correctamente sin emitir notificaciones.',
                timer: 2500,
                showConfirmButton: false
            });
        } else {
            Swal.fire('Error', data.error || 'No se pudo iniciar la ruta', 'error');
        }
    } catch(err) {
        console.error('[INICIAR RUTA] Error de red:', err);
        Swal.fire('Error de Red', 'No se pudo conectar con el servidor. Verifique su conexión.', 'error');
    }
};

window.quitarPedido = async (idPresupuesto) => {
    const esRet = String(idPresupuesto || '').toUpperCase().startsWith('RT-');
    if (!confirm(`¿Está seguro que desea devolver este ${esRet ? 'retiro' : 'pedido'} a PENDIENTES? (Se desvinculará de la hoja de ruta)`)) return;
    try {
        const res = await fetch(`${API_BASE_URL}/api/logistica/movil/rutas/${state.ruta.id}/pedidos/${idPresupuesto}`, {
            method: 'DELETE',
            headers: { 'Authorization': `Bearer ${state.sesion.token}` }
        });
        const data = await res.json();
        if (data.success) {
            // Eliminar de state local y renderizar
            state.entregas = state.entregas.filter(e => e.id_presupuesto != idPresupuesto);
            renderizarEntregas();
        } else alert("Error: " + data.error);
    } catch(err) { alert("Error de red."); }
};

window.registrarIncidencia = async (idPresupuesto, esRetiro = false) => {
    const esNodoLocal = /^NL-\d+$/i.test(String(idPresupuesto || ''));
    const listaEnt = (typeof state !== 'undefined' && Array.isArray(state?.entregas)) ? state.entregas : (window.state?.entregas || []);
    const entregaObj = esNodoLocal
        ? listaEnt.find(e => String(e.id_presupuesto) === String(idPresupuesto))
        : null;
    const altRescate = (entregaObj?.tiene_alternativo_activo && entregaObj?.entrega_alternativa)
        ? entregaObj.entrega_alternativa
        : null;
    const escInc = (s) => String(s || '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

    const opcionesIncidencia = esNodoLocal
        ? {
            'Ausente en domicilio': 'Ausente en domicilio',
            'Dirección no encontrada / inaccesible': 'Dirección no encontrada / inaccesible',
            'Rechazado por el comprador': 'Rechazado por el comprador',
            'Reprogramado por cliente': 'Reprogramado por cliente'
        }
        : (esRetiro
        ? {
            'Mercadería no disponible / no preparada': 'Mercadería no disponible / no preparada',
            'Local Cerrado/Ausente': 'Local Cerrado/Ausente',
            'Cliente desistió del retiro': 'Cliente desistió del retiro',
            'Reprogramado': 'Reprogramado'
        }
        : {
            'Local Cerrado/Ausente': 'Local Cerrado/Ausente',
            'Rechazo Total': 'Rechazo Total',
            'Siniestro/Problema Técnico': 'Siniestro/Problema Técnico',
            'Reprogramado': 'Reprogramado'
        });

    let motivo = null;
    if (altRescate) {
        const opcionesOptHtml = Object.entries(opcionesIncidencia)
            .map(([k, v]) => `<option value="${escInc(k)}">${escInc(v)}</option>`)
            .join('');
        const { value: motHtml, isConfirmed: incConf } = await Swal.fire({
            title: '❌ Registrar Incidencia',
            html: `
                <div style="text-align: left; font-size: 0.9rem;">
                    <div data-testid="incidencia-rescate-alt" style="background: #fffbeb; border: 2px solid #f59e0b; border-radius: 10px; padding: 11px; margin-bottom: 14px; color: #78350f;">
                        <div style="font-weight: 900; color: #92400e; margin-bottom: 4px;">
                            🔁 ¡Este cliente dejó un punto alternativo!
                        </div>
                        <div style="font-size: 0.84rem; margin-bottom: 6px;">
                            <strong>${escInc(`${altRescate.emoji || '📍'} ${altRescate.alias || 'Alternativo'}`)}:</strong> ${escInc(altRescate.direccion_legible || '')}
                            ${altRescate.franja_horaria ? ` · 🕒 ${escInc(altRescate.franja_horaria)}` : ''}
                            ${altRescate.condicion ? `<br><span style="font-size: 0.78rem;">${escInc(altRescate.condicion)}</span>` : ''}
                        </div>
                        <button type="button" id="btn-rescate-alt-maps" data-testid="btn-rescate-alt-maps"
                            onclick="navegarAEntrega(${altRescate.latitud ?? 'null'}, ${altRescate.longitud ?? 'null'}, '${encodeURIComponent(altRescate.direccion_legible || '')}'); Swal.close();"
                            style="width: 100%; padding: 10px 12px; border-radius: 8px; border: none; background: #d97706; color: #ffffff; font-weight: 900; font-size: 0.9rem; cursor: pointer;">
                            📍 Navegar al punto alternativo
                        </button>
                    </div>
                    <label for="swal-inc-motivo-sel" style="display: block; font-weight: 800; color: #334155; margin-bottom: 6px;">
                        Si tampoco podés entregar ahí, seleccioná el motivo:
                    </label>
                    <select id="swal-inc-motivo-sel" style="width: 100%; padding: 10px; border: 1.5px solid #cbd5e1; border-radius: 8px; font-size: 0.92rem; font-weight: 700;">
                        <option value="">Seleccione un motivo...</option>
                        ${opcionesOptHtml}
                    </select>
                </div>
            `,
            showCancelButton: true,
            confirmButtonText: 'Registrar Incidencia',
            cancelButtonText: 'Cancelar',
            confirmButtonColor: '#ea580c',
            cancelButtonColor: '#64748b',
            preConfirm: () => {
                const v = document.getElementById('swal-inc-motivo-sel')?.value || '';
                if (!v) {
                    Swal.showValidationMessage('Debe seleccionar un motivo obligatoriamente');
                    return false;
                }
                return v;
            }
        });
        if (!incConf || !motHtml) return;
        motivo = motHtml;
    } else {
        const { value: motSel } = await Swal.fire({
            title: esRetiro ? '⚠️ Retiro No Concretado' : '❌ Registrar Incidencia',
            input: 'select',
            inputOptions: opcionesIncidencia,
            inputPlaceholder: 'Seleccione un motivo...',
            showCancelButton: true,
            confirmButtonText: 'Registrar Incidencia',
            cancelButtonText: 'Cancelar',
            confirmButtonColor: '#ea580c',
            cancelButtonColor: '#64748b',
            inputValidator: (value) => {
                return new Promise((resolve) => {
                    if (value) {
                        resolve();
                    } else {
                        resolve('Debe seleccionar un motivo obligatoriamente');
                    }
                });
            }
        });
        motivo = motSel;
    }

    if (!motivo) return;

    let latitud = null;
    let longitud = null;
    if (navigator.geolocation) {
        navigator.geolocation.getCurrentPosition(
            pos => {
                latitud = pos.coords.latitude;
                longitud = pos.coords.longitude;
            },
            err => console.warn('[GPS] Error en gps de incidencia:', err.message),
            { timeout: 2000, enableHighAccuracy: true }
        );
    }

    Swal.fire({
        title: 'Registrando incidencia...',
        allowOutsideClick: false,
        didOpen: () => Swal.showLoading()
    });

    try {
        const response = await fetch(`${API_BASE_URL}/api/logistica/movil/entregas/incidencia`, {
            method: 'POST',
            headers: {
                'Authorization': `Bearer ${state.sesion.token}`,
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({
                id_presupuesto: idPresupuesto,
                motivo: motivo,
                latitud: latitud,
                longitud: longitud
            })
        });

        const resData = await response.json();
        Swal.close();

        if (resData.success) {
            await Swal.fire({
                icon: 'success',
                title: esRetiro ? '¡Retiro Reprogramado!' : '¡Incidencia Registrada!',
                text: esRetiro
                    ? 'El retiro fue devuelto a pendientes con su motivo registrado.'
                    : 'El pedido fue devuelto a la base con su motivo registrado.',
                confirmButtonColor: '#ea580c'
            });
            if (typeof window.cargarRutaActiva === 'function') {
                await window.cargarRutaActiva();
            } else if (typeof cargarRutaActiva === 'function') {
                await cargarRutaActiva();
            } else {
                state.entregas = state.entregas.filter(e => e.id_presupuesto != idPresupuesto);
                renderizarEntregas();
            }
        } else {
            Swal.fire('Error', resData.error || 'No se pudo registrar la incidencia', 'error');
        }
    } catch (err) {
        Swal.close();
        console.error('[INCIDENCIA] Error de red:', err);
        Swal.fire('Error de Red', 'No se pudo conectar con el servidor.', 'error');
    }
};

window.eliminarRutaActiva = async () => {
    if (!confirm("⚠️ ATENCIÓN: ¿Está absolutamente seguro de ELIMINAR toda la hora de ruta? Solo se permite si no hay pedidos adosados.")) return;
    try {
        const res = await fetch(`${API_BASE_URL}/api/logistica/movil/rutas/${state.ruta.id}`, {
            method: 'DELETE',
            headers: { 'Authorization': `Bearer ${state.sesion.token}` }
        });
        const data = await res.json();
        if (data.success) {
            alert("Ruta eliminada con éxito.");
            window.location.reload(); // Hard reset
        } else alert("Error: " + data.error);
    } catch(err) { alert("Error de red."); }
};

// ==========================================
// FEATURE: Agregar Pedidos desde Ruta Activa
// Permite inyectar pedidos pendientes sin
// abandonar la vista de la ruta actual.
// ==========================================

/**
 * Abre un modal tipo slide-over con la lista de pedidos
 * pendientes disponibles para asignar a la ruta activa.
 * Reutiliza el endpoint GET /pedidos-pendientes y
 * PUT /rutas/:id/asignar del backend.
 */
window.abrirModalAgregarPedidos = async () => {
    if (!state.ruta) return alert('No hay una ruta activa para agregar pedidos.');

    // Crear el modal de carga inmediatamente para feedback visual
    const modalId = 'modal-agregar-pedidos';
    const modalHtml = `
    <div id="${modalId}" class="modal-mobile" style="display: flex;">
        <div class="modal-content-mobile" style="padding: 0; max-height: 90vh; display: flex; flex-direction: column;">
            <!-- Cabecera fija -->
            <div style="padding: 1.25rem 1.5rem; border-bottom: 1px solid #e2e8f0; display: flex; justify-content: space-between; align-items: center; flex-shrink: 0;">
                <h2 style="font-size: 1.15rem; margin: 0; color: #1e293b;">➕ Agregar Pedidos a Ruta</h2>
                <button onclick="document.getElementById('${modalId}').remove()" style="background: none; border: none; font-size: 1.5rem; color: #64748b; cursor: pointer;">&times;</button>
            </div>
            <!-- Cuerpo scrollable -->
            <div id="agregar-pedidos-lista" style="flex: 1; overflow-y: auto; padding: 1rem;">
                <div class="loading-screen" style="padding: 2rem; text-align: center;"><div class="spinner"></div><p>Buscando pendientes...</p></div>
            </div>
            <!-- Pie fijo con botón de confirmar -->
            <div style="padding: 1rem 1.5rem; border-top: 1px solid #e2e8f0; flex-shrink: 0; background: #f8fafc;">
                <button id="btn-confirmar-agregar" onclick="window.ejecutarAgregarPedidos()" disabled style="width: 100%; padding: 0.875rem; background: #8b5cf6; color: white; border: none; border-radius: 0.5rem; font-weight: bold; font-size: 1rem; opacity: 0.5; box-shadow: 0 4px 6px -1px rgba(139, 92, 246, 0.2);">
                    📌 Agregar Seleccionados (0)
                </button>
            </div>
        </div>
    </div>`;
    document.body.insertAdjacentHTML('beforeend', modalHtml);

    // Obtener pendientes del servidor
    try {
        const response = await fetch(`${API_BASE_URL}/api/logistica/movil/pedidos-pendientes`, {
            headers: { 'Authorization': `Bearer ${state.sesion.token}` }
        });
        const result = await response.json();
        const listaContainer = document.getElementById('agregar-pedidos-lista');

        if (result.success && result.data && result.data.length > 0) {
            // Filtrar pedidos que ya están en la ruta activa y excluir sobres dejados en mostrador/depósito (LOCAL)
            const idsEnRuta = new Set(state.entregas.map(e => String(e.id_presupuesto)));
            const disponibles = result.data.filter(p => {
                if (idsEnRuta.has(String(p.id))) return false;
                const esSobre = String(p.id).startsWith('SOB-') || p.es_sobre_efectivo === true || p.estado === 'Sobre de Efectivo';
                if (esSobre && (p.modalidad_entrega === 'LOCAL' || p.estado_sobre === 'RECIBIDO_LOCAL' || p.estado_logistico === 'EN_MOSTRADOR')) {
                    return false;
                }
                return true;
            });

            if (disponibles.length === 0) {
                listaContainer.innerHTML = `
                    <div style="text-align: center; padding: 2rem; color: #64748b;">
                        <div style="font-size: 2rem; margin-bottom: 0.5rem;">✅</div>
                        <p>Todos los pedidos ya están asignados a esta ruta.</p>
                    </div>`;
                return;
            }

            listaContainer.innerHTML = disponibles.map(p => {
                const esSobre = String(p.id).startsWith('SOB-') || p.es_sobre_efectivo === true || p.estado === 'Sobre de Efectivo';
                const esVisita = String(p.id).startsWith('PR-') || p.es_visita_preventa === true || p.estado === 'Visita Comercial';
                const esNodoLocal = p.es_nodo_local === true || /^NL-\d+$/i.test(String(p.id || ''));
                const esRetCom = esOrdenRetiroComercial(p);
                const esIngreso = !esSobre && !esVisita && !esNodoLocal && (p.estado === 'Orden de Tratamiento' || esRetCom);
                const iconColor = esNodoLocal ? '#059669' : (esVisita ? '#ea580c' : (esSobre ? '#7c3aed' : (esIngreso ? '#dc2626' : '#2563eb')));
                const bgRow = esNodoLocal ? 'background: #ecfdf5;' : (esVisita ? 'background: #fff7ed;' : (esSobre ? 'background: #faf5ff;' : ''));
                const esTratP = String(p.id || '').toUpperCase().startsWith('RT-') || p.estado === 'Orden de Tratamiento';
                const esDevMantP = esTratP && p.estado_tratamiento === 'COMPLETADO';
                const badgeCheckinModal = (esTratP && !esDevMantP)
                    ? `<span style="margin-left:6px; font-size:0.7rem; padding:2px 6px; border-radius:4px; font-weight:700; background:${p.tiene_checkin ? '#dcfce7' : '#fef3c7'}; color:${p.tiene_checkin ? '#166534' : '#92400e'};">${p.tiene_checkin ? '✅ Pre-retiro' : '⏳ Check-in Pte.'}</span>`
                    : '';
                const labelTitulo = esNodoLocal
                    ? `🛵 ${p.nodo_nombre_marca || 'Tienda'} · #${p.codigo_pedido || p.id}`
                    : (esVisita
                    ? `🎯 VISITA COMERCIAL (${p.codigo_prospecto || p.id}) • ${p.rubro || 'Comercio'}`
                    : (esSobre
                        ? `💵 SOBRE #${p.codigo_sobre || String(p.id).replace('SOB-', '')} ($${parseFloat(p.monto_declarado || p.total || 0).toLocaleString('es-AR', { minimumFractionDigits: 2 })})`
                        : (esTratP
                            ? `${esDevMantP ? '📦 Entrega Mant.' : '↩️ Retiro'} #${String(p.id).toUpperCase().startsWith('RT-') ? p.id : `RT-${p.id}`}`
                            : `${esRetCom ? '🔄 Retiro #' : '📦 Pedido #'}${p.id}`)));
                return `
                <div style="display: flex; align-items: center; gap: 0.75rem; padding: 0.75rem; border-bottom: 1px solid #f1f5f9; ${bgRow}">
                    <input type="checkbox" class="chk-agregar-pedido" value="${p.id}" onchange="window.actualizarBtnAgregar()" style="width: 22px; height: 22px; accent-color: #8b5cf6; flex-shrink: 0;">
                    <div style="flex: 1; min-width: 0;">
                        <div style="font-weight: 700; color: ${iconColor}; font-size: 0.95rem;">${labelTitulo}${badgeCheckinModal}</div>
                        <div style="font-size: 0.9rem; color: #334155; margin-top: 2px;">👤 <strong>[${p.cliente_id || p.id_cliente || 'S/N'}]</strong> ${p.cliente_nombre}</div>
                        <div style="font-size: 0.8rem; color: #64748b; margin-top: 2px;">📍 ${p.domicilio_direccion || 'Sin domicilio'}</div>
                    </div>
                </div>`;
            }).join('');
        } else {
            listaContainer.innerHTML = `
                <div style="text-align: center; padding: 2rem; color: #64748b;">
                    <div style="font-size: 2rem; margin-bottom: 0.5rem;">📭</div>
                    <p>No hay pedidos pendientes disponibles.</p>
                </div>`;
        }
    } catch (error) {
        console.error('[AGREGAR] Error al obtener pendientes:', error);
        document.getElementById('agregar-pedidos-lista').innerHTML = `
            <div style="text-align: center; padding: 2rem; color: #ef4444;">❌ Error de conexión</div>`;
    }
};

/**
 * Actualiza el texto y estado del botón "Agregar Seleccionados"
 * según la cantidad de checkboxes tildados en el modal.
 */
window.actualizarBtnAgregar = () => {
    const seleccionados = document.querySelectorAll('.chk-agregar-pedido:checked');
    const btn = document.getElementById('btn-confirmar-agregar');
    if (!btn) return;
    if (seleccionados.length > 0) {
        btn.innerHTML = `📌 Agregar Seleccionados (${seleccionados.length})`;
        btn.disabled = false;
        btn.style.opacity = '1';
    } else {
        btn.innerHTML = `📌 Agregar Seleccionados (0)`;
        btn.disabled = true;
        btn.style.opacity = '0.5';
    }
};

/**
 * Ejecuta la asignación de los pedidos seleccionados a la ruta activa.
 * Llama al endpoint PUT /rutas/:id/asignar y recarga la vista.
 */
window.ejecutarAgregarPedidos = async () => {
    const seleccionados = Array.from(document.querySelectorAll('.chk-agregar-pedido:checked')).map(cb => {
        const val = String(cb.value);
        return (val.startsWith('RT-') || val.startsWith('SOB-') || val.startsWith('PR-') || /^NL-\d+$/i.test(val)) ? val : parseInt(val);
    });
    if (seleccionados.length === 0) return;

    const btn = document.getElementById('btn-confirmar-agregar');
    const textoOriginal = btn.innerHTML;
    btn.disabled = true;
    btn.innerHTML = 'Asignando...';

    try {
        const response = await fetch(`${API_BASE_URL}/api/logistica/movil/rutas/${state.ruta.id}/asignar`, {
            method: 'PUT',
            headers: {
                'Authorization': `Bearer ${state.sesion.token}`,
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({ ids_presupuestos: seleccionados })
        });
        const result = await response.json();

        if (result.success) {
            // Cerrar modal y recargar la ruta activa con los nuevos pedidos
            document.getElementById('modal-agregar-pedidos').remove();
            alert(`✅ Se agregaron ${seleccionados.length} pedido(s) a la ruta.`);
            cargarRutaActiva();
        } else {
            alert(result.error || 'No se pudieron asignar los pedidos.');
            btn.disabled = false;
            btn.innerHTML = textoOriginal;
        }
    } catch (error) {
        console.error('[AGREGAR] Error al asignar:', error);
        alert('Error de conexión al asignar pedidos.');
        btn.disabled = false;
        btn.innerHTML = textoOriginal;
    }
};

// ==========================================
// FEATURE FASE 3: RETIROS DE MANTENIMIENTO
// ==========================================

window.descargarYCompartirPDF = async (hash, isShareContext = false) => {
    let btnId = isShareContext ? `btn-pdf-share-${hash}` : `btn-pdf-view-${hash}`;
    let btn = document.getElementById(btnId);
    let originalText = btn ? btn.innerHTML : '';
    
    if (btn) {
        btn.disabled = true;
        btn.innerHTML = '⏳ Generando documento...';
    }

    try {
        const response = await fetch(`${API_BASE_URL}/api/logistica/tratamientos/print/${hash}`);
        if (!response.ok) throw new Error('Fallo al obtener el documento PDF');
        
        const blob = await response.blob();
        const file = new File([blob], `Tratamiento_${hash}.pdf`, { type: 'application/pdf' });

        if (isShareContext) {
            // Contexto: Compartir vía WhatsApp o mail usando Web Share API
            if (navigator.canShare && navigator.canShare({ files: [file] })) {
                await navigator.share({
                    files: [file],
                    title: `Certificado de Retiro/Entrega`,
                    text: `Adjunto el informe de la Orden de Tratamiento referenciado.`
                });
            } else {
                // Fallback para navs sin soporte a Web Share con archivos
                Swal.fire({
                    title: 'Aviso',
                    text: 'Su navegador no soporta adjuntar archivos directamente a WhatsApp. Le descargaremos el PDF para que pueda enviarlo manualmente.',
                    icon: 'info'
                });
                const url = window.URL.createObjectURL(blob);
                const a = document.createElement('a');
                a.href = url;
                a.download = `Tratamiento_${hash}.pdf`;
                document.body.appendChild(a);
                a.click();
                window.URL.revokeObjectURL(url);
            }
        } else {
            // Contexto: Generar y ver
            const url = window.URL.createObjectURL(blob);
            window.open(url, '_blank');
        }
    } catch (e) {
        Swal.fire('Error', 'No se pudo generar o compartir el informe. Verifique su red.', 'error');
        console.error(e);
    } finally {
        if (btn) {
            btn.disabled = false;
            btn.innerHTML = originalText;
        }
    }
};

window.montarBloqueEvidenciaChofer = (idOrden) => {
    const box = document.getElementById('chofer-retiro-ev-box');
    if (!box || !idOrden) return;

    const renderList = (items = [], msg = '') => {
        const listEl = document.getElementById('chofer-ev-list');
        const msgEl = document.getElementById('chofer-ev-msg');
        if (msgEl) msgEl.textContent = msg || '';
        if (!listEl) return;
        const fotos = items.filter(i => i.tipo_media === 'foto').length;
        const videos = items.filter(i => i.tipo_media === 'video').length;
        listEl.innerHTML = items.length > 0
            ? `<div style="font-size:0.78rem; color:#065f46; font-weight:700;">📎 ${fotos} foto(s) · ${videos} video cargado(s)</div>`
            : `<div style="font-size:0.76rem; color:#64748b;">Sin evidencia multimedia adjunta aún.</div>`;
    };

    const cargar = async () => {
        try {
            const res = await fetch(`${API_BASE_URL}/api/logistica/tratamientos/${idOrden}/evidencias`, {
                headers: { 'Authorization': `Bearer ${state.sesion.token}` }
            });
            const json = await res.json();
            if (res.ok && json.success) renderList(json.items || []);
        } catch (_) {}
    };

    const subir = async (file) => {
        if (!file) return;
        const msgEl = document.getElementById('chofer-ev-msg');
        if (msgEl) msgEl.textContent = `Subiendo ${file.name}...`;
        try {
            const fd = new FormData();
            fd.append('archivo', file);
            fd.append('categoria', 'defecto');
            fd.append('origen_carga', 'CHOFER');
            const res = await fetch(`${API_BASE_URL}/api/logistica/tratamientos/${idOrden}/evidencias`, {
                method: 'POST',
                headers: { 'Authorization': `Bearer ${state.sesion.token}` },
                body: fd
            });
            const json = await res.json();
            if (!res.ok || !json.success) throw new Error(json.error || 'Error subiendo archivo');
            await cargar();
            if (msgEl) msgEl.textContent = '✅ Evidencia guardada.';
        } catch (err) {
            if (msgEl) msgEl.textContent = `⚠️ ${err.message}`;
        }
    };

    ['chofer-ev-foto', 'chofer-ev-foto-cam', 'chofer-ev-foto-gal', 'chofer-ev-video', 'chofer-ev-video-cam', 'chofer-ev-video-gal'].forEach(inpId => {
        const inp = document.getElementById(inpId);
        if (inp) inp.onchange = (e) => { if (e.target.files?.[0]) subir(e.target.files[0]); e.target.value = ''; };
    });
    cargar();
};

const htmlBloqueEvidenciaChofer = () => {
    const esMovil = (typeof window !== 'undefined') && (
        window.innerWidth < 768 || (window.matchMedia && window.matchMedia('(pointer: coarse)').matches)
    );
    const controlesHtml = esMovil
        ? `
            <div style="display:flex; flex-direction:column; gap:6px;">
                <div style="display:grid; grid-template-columns:1.6fr 1fr; gap:6px;">
                    <label style="display:flex; align-items:center; justify-content:center; padding:9px 6px; border-radius:6px; background:#e0f2fe; border:1px solid #0284c7; color:#0369a1; font-size:0.78rem; font-weight:800; cursor:pointer;">
                        📸 Sacar foto
                        <input id="chofer-ev-foto-cam" type="file" accept="image/*" capture="environment" style="display:none;">
                    </label>
                    <label style="display:flex; align-items:center; justify-content:center; padding:9px 6px; border-radius:6px; background:#ffffff; border:1px solid #cbd5e1; color:#334155; font-size:0.76rem; font-weight:700; cursor:pointer;">
                        🖼️ Galería
                        <input id="chofer-ev-foto-gal" type="file" accept="image/*" style="display:none;">
                    </label>
                </div>
                <div style="display:grid; grid-template-columns:1.6fr 1fr; gap:6px;">
                    <label style="display:flex; align-items:center; justify-content:center; padding:9px 6px; border-radius:6px; background:#f3e8ff; border:1px solid #7c3aed; color:#6d28d9; font-size:0.78rem; font-weight:800; cursor:pointer;">
                        🎥 Grabar video
                        <input id="chofer-ev-video-cam" type="file" accept="video/*" capture="environment" style="display:none;">
                    </label>
                    <label style="display:flex; align-items:center; justify-content:center; padding:9px 6px; border-radius:6px; background:#ffffff; border:1px solid #cbd5e1; color:#334155; font-size:0.76rem; font-weight:700; cursor:pointer;">
                        📁 Galería
                        <input id="chofer-ev-video-gal" type="file" accept="video/*" style="display:none;">
                    </label>
                </div>
            </div>
        `
        : `
            <div style="display:grid; grid-template-columns:1fr 1fr; gap:6px;">
                <label style="display:flex; align-items:center; justify-content:center; padding:8px 6px; border-radius:6px; background:#e0f2fe; border:1px solid #0284c7; color:#0369a1; font-size:0.78rem; font-weight:700; cursor:pointer;">
                    📷 Sumar Foto
                    <input id="chofer-ev-foto" type="file" accept="image/*" style="display:none;">
                </label>
                <label style="display:flex; align-items:center; justify-content:center; padding:8px 6px; border-radius:6px; background:#f3e8ff; border:1px solid #7c3aed; color:#6d28d9; font-size:0.78rem; font-weight:700; cursor:pointer;">
                    🎥 Video 15s
                    <input id="chofer-ev-video" type="file" accept="video/*" style="display:none;">
                </label>
            </div>
        `;
    return `
        <div id="chofer-retiro-ev-box" style="margin-top:12px; padding:10px; background:#f8fafc; border:1px solid #cbd5e1; border-radius:8px; text-align:left;">
            <div style="font-size:0.82rem; font-weight:700; color:#1e293b; margin-bottom:4px;">📸 Evidencia visual (opcional)</div>
            <div id="chofer-ev-list" style="margin-bottom:8px;"></div>
            ${controlesHtml}
            <div id="chofer-ev-msg" style="margin-top:5px; font-size:0.75rem; color:#0369a1; font-weight:600;"></div>
        </div>
    `;
};

window.abrirValidarRetiro = (idOrden, ordenData) => {
    let htmlDetalles = '<div style="margin-bottom: 1rem; color: #64748b; font-size: 0.9rem;">No hay detalles pre-cargados por el cliente. Deberá usar contingencia.</div>';
    
    if (ordenData.detalles && ordenData.detalles.length > 0) {
        htmlDetalles = ordenData.detalles.map(d => {
            const tipoBultoTxt = d.tipo_bulto ? escRetiroHtml(d.tipo_bulto) : 'bulto(s)';
            const etiTxt = (!d.sin_datos_etiqueta && (d.codigo_articulo_informado || d.numero_lote_informado))
                ? `<div style="color:#0f172a; font-size:0.82rem; margin-top:4px;">🏷️ ${[d.codigo_articulo_informado ? `Art. ${escRetiroHtml(d.codigo_articulo_informado)}` : '', d.numero_lote_informado ? `Lote ${escRetiroHtml(d.numero_lote_informado)}` : ''].filter(Boolean).join(' · ')}</div>`
                : (d.motivo_sin_etiqueta ? `<div style="color:#b45309; font-size:0.82rem; margin-top:4px;">🏷️ Sin etiqueta: ${escRetiroHtml(d.motivo_sin_etiqueta)}</div>` : '');
            return `
                <div style="background: #f8fafc; padding: 10px; border-radius: 6px; margin-bottom: 8px; border-left: 4px solid #3b82f6;">
                    <div style="font-weight: bold; color: #1e293b;">${escRetiroHtml(d.descripcion_externa || '')}</div>
                    <div style="color: #475569; font-size: 0.85rem; margin-top: 4px;">📦 ${d.bultos || 1} ${tipoBultoTxt} &nbsp;|&nbsp; ⚖️ ${d.kilos} Kg</div>
                    ${d.motivo ? `<div style="color: #64748b; font-size: 0.82rem; margin-top: 3px;">Motivo: ${escRetiroHtml(d.motivo)}</div>` : ''}
                    ${etiTxt}
                </div>
            `;
        }).join('');
    }

    const respNom = [ordenData.responsable_nombre, ordenData.responsable_apellido].filter(Boolean).join(' ').trim();
    const respInfo = [respNom, ordenData.responsable_cargo ? `(${ordenData.responsable_cargo})` : '', ordenData.responsable_celular].filter(Boolean).join(' · ');

    Swal.fire({
        title: `✔️ Validar Retiro #RT-${idOrden}`,
        html: `
            <div style="text-align: left;">
                <p style="margin-bottom:4px;"><strong>Cliente:</strong> ${escRetiroHtml(ordenData.cliente?.nombre || '')}</p>
                ${respInfo ? `<p style="margin-top:0; font-size:0.85rem; color:#475569;"><strong>Entrega:</strong> ${escRetiroHtml(respInfo)}</p>` : ''}
                <div style="margin-top: 12px;">
                    <strong style="color: #475569; display: block; margin-bottom: 8px;">Mercadería a Retirar:</strong>
                    ${htmlDetalles}
                </div>
                ${htmlBloqueEvidenciaChofer()}
            </div>
        `,
        icon: 'info',
        showCancelButton: true,
        showDenyButton: true,
        confirmButtonColor: '#ea580c',
        denyButtonColor: '#059669',
        cancelButtonColor: '#64748b',
        confirmButtonText: '📢 Retirar y Avisar WhatsApp',
        denyButtonText: '💾 Solo Retirar',
        cancelButtonText: 'Cancelar',
        didOpen: () => window.montarBloqueEvidenciaChofer(idOrden)
    }).then((result) => {
        if (result.isConfirmed || result.isDenied) {
            window.ejecutarValidacionRetiro(idOrden, ordenData.hash, Boolean(result.isConfirmed));
        }
    });
};

window.ejecutarValidacionRetiro = async (idOrden, hash, notificarWa = true) => {
    Swal.fire({
        title: notificarWa ? 'Registrando retiro y avisando...' : 'Registrando retiro...',
        allowOutsideClick: false,
        didOpen: () => Swal.showLoading()
    });
    try {
        const response = await fetch(`${API_BASE_URL}/api/logistica/movil/retiros/${idOrden}/validar`, {
            method: 'POST',
            headers: {
                'Authorization': `Bearer ${state.sesion.token}`,
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({ notificar: notificarWa })
        });
        const data = await response.json();
        if (data.success) {
            await Swal.fire({
                title: '✅ ¡Retiro Registrado!',
                text: notificarWa
                    ? (data.whatsapp_enviado
                        ? `Retiro #RT-${idOrden} subido al camión y aviso corto enviado por WhatsApp.`
                        : `Retiro #RT-${idOrden} subido al camión (WhatsApp no enviado: ${(data.whatsapp_errores || []).join(', ') || 'sin contacto activo'}).`)
                    : `Retiro #RT-${idOrden} subido al camión.`,
                icon: 'success',
                timer: 2000,
                showConfirmButton: false
            });
            await cargarRutaActiva();
            await window.verificarPendientesMismaParada(`RT-${idOrden}`);
        } else Swal.fire('Error', data.error || 'No se pudo validar el retiro', 'error');
    } catch(err) { Swal.fire('Error', 'Falla de conexión de Red', 'error'); }
};

window.abrirContingenciaRetiro = (idOrden, ordenData) => {
    if (ordenData && ordenData.hash && ordenData.hash !== 'null' && ordenData.hash !== 'undefined') {
        window.abrirModalContingencia(ordenData.hash, false, true);
        return;
    }

    const leerFormCont = () => ({
        desc: document.getElementById('swal-desc')?.value || '',
        kilos: (document.getElementById('swal-kilos')?.value || '').replace(',', '.'),
        bultos: document.getElementById('swal-bultos')?.value || ''
    });

    Swal.fire({
        title: `📦 Relevar y Retirar #RT-${idOrden}`,
        html: `
            <div style="text-align: left;">
                <p style="font-size: 0.9rem; color: #64748b; margin-bottom: 1rem;">El cliente no completó el Pre-Checkin. Ingrese los bultos recibidos.</p>
                <input id="swal-desc" class="swal2-input" placeholder="Descripción de la mercadería" style="width: 88%; display: flex; box-sizing: border-box; margin: 0 auto 10px auto;">
                <div style="display: flex; gap: 10px; justify-content: center; margin-bottom: 10px;">
                    <input id="swal-kilos" type="number" class="swal2-input" placeholder="Kilos (Ej: 5)" step="0.1" style="width: 45%; margin:0;">
                    <input id="swal-bultos" type="number" class="swal2-input" placeholder="Bultos" style="width: 45%; margin:0;">
                </div>
                ${htmlBloqueEvidenciaChofer()}
            </div>
        `,
        focusConfirm: false,
        showCancelButton: true,
        showDenyButton: true,
        confirmButtonText: '📢 Retirar y Avisar WhatsApp',
        denyButtonText: '💾 Solo Retirar',
        cancelButtonText: 'Cancelar',
        confirmButtonColor: '#ea580c',
        denyButtonColor: '#059669',
        didOpen: () => window.montarBloqueEvidenciaChofer(idOrden),
        preConfirm: leerFormCont,
        preDeny: leerFormCont
    }).then(async (result) => {
        if (result.isConfirmed || result.isDenied) {
            const val = result.value || leerFormCont();
            const notificarWa = Boolean(result.isConfirmed);
            if (!val.kilos || !val.bultos) return Swal.fire('Error', 'Debe especificar Kilos y Bultos', 'error');
            try {
                const response = await fetch(`${API_BASE_URL}/api/logistica/movil/retiros/${idOrden}/contingencia`, {
                    method: 'POST',
                    headers: { 'Authorization': `Bearer ${state.sesion.token}`, 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        descripcion_externa: val.desc || 'S/D',
                        kilos: parseFloat(val.kilos),
                        bultos: parseFloat(val.bultos),
                        notificar: notificarWa
                    })
                });
                const data = await response.json();
                if (data.success) {
                    await Swal.fire({
                        icon: 'success',
                        title: '✅ ¡Retiro Registrado!',
                        text: notificarWa && data.whatsapp_enviado
                            ? `Retiro #RT-${idOrden} subido al camión y aviso enviado por WhatsApp.`
                            : `Retiro #RT-${idOrden} subido al camión.`,
                        timer: 2000,
                        showConfirmButton: false
                    });
                    await cargarRutaActiva();
                    await window.verificarPendientesMismaParada(`RT-${idOrden}`);
                } else Swal.fire('Error', data.error, 'error');
            } catch(err) { Swal.fire('Error de Red', err.toString(), 'error'); }
        }
    });
};

// ==========================================
// FEATURE FASE 3: GENERAR QR (ASISTENTE)
// ==========================================

window.abrirAsistenteInmunizacionChofer = () => {
    window.cerrarSidebar();
    
    let htmlContent = `
        <div style="text-align: left;">
            <p style="font-size: 0.9rem; color: #64748b; margin-bottom: 1rem;">Busque al cliente para crear el registro y enviarle el panel de Check-In a su celular.</p>
            <input id="swal-cliente-search" class="swal2-input" placeholder="Nombre del Cliente" style="width: 100%; box-sizing: border-box; margin: 0 auto 10px auto;" autocomplete="off">
            <div id="swal-cliente-results" style="max-height: 150px; overflow-y: auto; background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 6px; text-align: left; position: relative;"></div>
        </div>
    `;

    Swal.fire({
        title: '🦠 Generar QR Tratamiento',
        html: htmlContent,
        showCancelButton: true,
        showConfirmButton: false, // The user selects from the list directly
        cancelButtonText: 'Cancelar',
        didOpen: () => {
            const inputElement = document.getElementById('swal-cliente-search');
            let timeoutToken;
            inputElement.addEventListener('input', (e) => {
                clearTimeout(timeoutToken);
                const query = e.target.value.trim();
                timeoutToken = setTimeout(async () => {
                    const resultsBox = document.getElementById('swal-cliente-results');
                    if (!query || (query.length < 2 && !/^\d+$/.test(query))) {
                        resultsBox.innerHTML = '';
                        return;
                    }
                    resultsBox.innerHTML = '<div style="padding: 10px; color:#64748b;">Buscando...</div>';
                    try {
                        const headers = state.sesion?.token ? { 'Authorization': `Bearer ${state.sesion.token}` } : {};
                        const res = await fetch(`${API_BASE_URL}/api/logistica/tratamientos/clientes?q=${encodeURIComponent(query)}`, { headers });
                        const data = await res.json();
                        if (data.success && data.data.length > 0) {
                            resultsBox.innerHTML = data.data.map(c => {
                                const nomVis = c.nombre_display || c.cliente_nombre_comercial || `${c.nombre || ''} ${c.apellido || ''}`.trim() || `Cliente #${c.id}`;
                                const dirTxt = c.domicilio_direccion ? `<div style="font-size:0.75rem; color:#64748b;">📍 ${escRetiroHtml(c.domicilio_direccion)}</div>` : '';
                                return `
                                    <div onclick="window.generarQRChoferPayload(${c.id}, '${nomVis.replace(/'/g, "\\'")}')" style="padding: 10px; border-bottom: 1px solid #e2e8f0; cursor: pointer; color:#1e293b; font-weight: bold;">
                                        <div>${escRetiroHtml(nomVis)} <span style="font-size: 0.75rem; color:#64748b; font-weight: normal;">[#${c.id}]</span></div>
                                        ${dirTxt}
                                    </div>
                                `;
                            }).join('');
                        } else {
                            resultsBox.innerHTML = '<div style="padding: 10px; color:#64748b;">Sin resultados</div>';
                        }
                    } catch(err) {
                        resultsBox.innerHTML = '<div style="padding: 10px; color:#ef4444;">Error de red</div>';
                    }
                }, 400);
            });
        }
    });
};

window.generarQRChoferPayload = async (idCliente, nombreCliente) => {
    Swal.close();
    Swal.fire({ title: 'Generando registro...', allowOutsideClick: false, didOpen: () => { Swal.showLoading(); } });
    try {
        const response = await fetch(`${API_BASE_URL}/api/logistica/tratamientos/generar-qr-chofer`, {
            method: 'POST',
            headers: { 'Authorization': `Bearer ${state.sesion.token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ id_cliente: idCliente, id_ruta: state.ruta ? state.ruta.id : null })
        });
        const data = await response.json();
        
        if (data.success) {
            cargarRutaActiva();
            if (window.EnvioCheckinRetiroModal && data.data?.id_orden) {
                await window.EnvioCheckinRetiroModal.abrirParaOrden(data.data.id_orden, {
                    apiBaseUrl: API_BASE_URL,
                    mostrarBotonDejarEnPool: true,
                    onDone: () => cargarRutaActiva()
                });
            } else {
                await Swal.fire('⚡ Ticket Generado', `Se creó el ticket #RT-${data.data?.id_orden || ''} para ${nombreCliente}.`, 'success');
            }
        } else {
            Swal.fire('Error', data.error, 'error');
        }
    } catch(err) { Swal.fire('Error', 'Fallo conexión con origen', 'error'); }
};


// --- Carga Directa de Retiro / Devolución en Ruta (reutilizando #modal-contingencia-checkin) ---

window.abrirRetiroEnRuta = () => {
    if (!state.ruta) {
        Swal.fire('Atención', 'No hay una Hoja de Ruta activa seleccionada.', 'warning');
        return;
    }
    if (state.ruta.en_pausa) {
        Swal.fire('Ruta en Pausa', 'Reanudá la ruta antes de cargar un retiro o devolución.', 'warning');
        return;
    }

    // Extraer clientes únicos presentes en las paradas de esta Hoja de Ruta
    const mapaClientes = new Map();
    (state.entregas || []).forEach(e => {
        if (e.es_visita_preventa || String(e.id_presupuesto).startsWith('PR-')) return;
        const cid = parseInt(e.cliente?.id, 10);
        if (!cid || isNaN(cid)) return;
        if (!mapaClientes.has(cid)) {
            mapaClientes.set(cid, {
                id: cid,
                nombre: e.cliente?.nombre || `Cliente #${cid}`,
                domicilioId: e.domicilio?.id ? parseInt(e.domicilio.id, 10) : null,
                direccion: e.domicilio?.direccion || ''
            });
        }
    });
    const clientesRuta = Array.from(mapaClientes.values());

    const listaRutaHtml = clientesRuta.length > 0
        ? `
            <div style="margin-bottom: 14px;">
                <div style="font-size: 0.78rem; font-weight: 800; color: #475569; text-transform: uppercase; margin-bottom: 6px;">
                    🚚 Clientes de esta Hoja de Ruta (1 toque)
                </div>
                <div style="display: flex; flex-direction: column; gap: 6px; max-height: 220px; overflow-y: auto;">
                    ${clientesRuta.map((c, i) => `
                        <button type="button" class="btn-sel-cliente-ruta"
                                data-cid="${c.id}"
                                data-nombre="${encodeURIComponent(c.nombre)}"
                                data-dom="${c.domicilioId || ''}"
                                style="text-align: left; padding: 10px 12px; background: #f8fafc; border: 1px solid #cbd5e1; border-left: 4px solid #d97706; border-radius: 8px; cursor: pointer; width: 100%;">
                            <div style="font-weight: 800; color: #1e293b; font-size: 0.92rem;">${i + 1}. [${c.id}] ${c.nombre}</div>
                            ${c.direccion ? `<div style="font-size: 0.78rem; color: #64748b; margin-top: 2px;">📍 ${c.direccion}</div>` : ''}
                        </button>
                    `).join('')}
                </div>
            </div>
        `
        : '';

    Swal.fire({
        title: '📦 Cargar Retiro / Devolución',
        html: `
            <div style="text-align: left;">
                ${listaRutaHtml}
                <div style="border-top: 1px dashed #cbd5e1; padding-top: 10px;">
                    <div style="font-size: 0.78rem; font-weight: 800; color: #475569; text-transform: uppercase; margin-bottom: 6px;">
                        🔍 O buscar otro cliente del padrón
                    </div>
                    <input id="swal-retiro-cliente-search" class="swal2-input" placeholder="Nombre o código de cliente..." style="width: 100%; box-sizing: border-box; margin: 0 0 8px 0; font-size: 0.95rem;" autocomplete="off">
                    <div id="swal-retiro-cliente-results" style="max-height: 150px; overflow-y: auto; background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 6px; text-align: left;"></div>
                </div>
            </div>
        `,
        showCancelButton: true,
        showConfirmButton: false,
        cancelButtonText: 'Cancelar',
        didOpen: () => {
            document.querySelectorAll('.btn-sel-cliente-ruta').forEach(btn => {
                btn.addEventListener('click', () => {
                    const cid = parseInt(btn.dataset.cid, 10);
                    const nombre = decodeURIComponent(btn.dataset.nombre || '');
                    const domId = btn.dataset.dom ? parseInt(btn.dataset.dom, 10) : null;
                    Swal.close();
                    window.abrirModalRetiroEnRutaCheckin(cid, nombre, domId);
                });
            });

            const inputElement = document.getElementById('swal-retiro-cliente-search');
            const resultsBox = document.getElementById('swal-retiro-cliente-results');
            let timeoutToken;
            if (inputElement && resultsBox) {
                inputElement.addEventListener('input', (e) => {
                    clearTimeout(timeoutToken);
                    const query = e.target.value.trim();
                    if (!query || (query.length < 2 && !/^\d+$/.test(query))) {
                        resultsBox.innerHTML = '';
                        return;
                    }
                    timeoutToken = setTimeout(async () => {
                        resultsBox.innerHTML = '<div style="padding: 10px; color:#64748b;">Buscando...</div>';
                        try {
                            const headers = state.sesion?.token ? { 'Authorization': `Bearer ${state.sesion.token}` } : {};
                            const res = await fetch(`${API_BASE_URL}/api/logistica/tratamientos/clientes?q=${encodeURIComponent(query)}`, { headers });
                            const data = await res.json();
                            if (data.success && data.data.length > 0) {
                                resultsBox.innerHTML = data.data.map(c => {
                                    const nomCompleto = c.nombre_display || c.cliente_nombre_comercial || `${c.nombre || ''} ${c.apellido || ''}`.trim() || `Cliente #${c.id}`;
                                    return `
                                        <div class="res-retiro-cliente-item"
                                             data-cid="${c.id}"
                                             data-dom=""
                                             data-nombre="${encodeURIComponent(nomCompleto)}"
                                             style="padding: 10px; border-bottom: 1px solid #e2e8f0; cursor: pointer; color:#1e293b; font-weight: bold;">
                                            <div>[${c.id}] ${escRetiroHtml(nomCompleto)}</div>
                                            ${c.domicilio_direccion ? `<div style="font-size:0.75rem; color:#64748b; font-weight:normal;">📍 ${escRetiroHtml(c.domicilio_direccion)}</div>` : ''}
                                        </div>
                                    `;
                                }).join('');
                                resultsBox.querySelectorAll('.res-retiro-cliente-item').forEach(row => {
                                    row.addEventListener('click', () => {
                                        const cid = parseInt(row.dataset.cid, 10);
                                        const dom = row.dataset.dom ? parseInt(row.dataset.dom, 10) : null;
                                        const nom = decodeURIComponent(row.dataset.nombre || '');
                                        Swal.close();
                                        window.abrirModalRetiroEnRutaCheckin(cid, nom, dom);
                                    });
                                });
                            } else {
                                resultsBox.innerHTML = '<div style="padding: 10px; color:#64748b;">Sin resultados</div>';
                            }
                        } catch (err) {
                            resultsBox.innerHTML = '<div style="padding: 10px; color:#ef4444;">Error de red</div>';
                        }
                    }, 350);
                });
            }
        }
    });
};

function actualizarLiveContingenciaMovil() {
    const bultos = parseInt(document.getElementById('checkin-bultos')?.value || '1', 10) || 1;
    const tipo = document.getElementById('checkin-tipo-bulto')?.value || 'Bolsa';
    const kgRaw = String(document.getElementById('checkin-kilos')?.value || '').replace(',', '.');
    const kilos = parseFloat(kgRaw);
    const prod = (document.getElementById('checkin-descripcion')?.value || '').trim() || 'mercadería';
    const warnBox = document.getElementById('checkin-inversion-warn');
    const warnMsg = document.getElementById('checkin-inversion-msg');
    const resEl = document.getElementById('checkin-live-resumen');

    const uni = bultos === 1 ? tipo.toLowerCase() : (tipo.toLowerCase().endsWith('s') ? tipo.toLowerCase() : `${tipo.toLowerCase()}s`);
    if (resEl) {
        resEl.textContent = (kilos > 0)
            ? `Resumen: ${bultos} ${uni} (${kilos} kg totales) de ${prod}`
            : 'Indicá envases y kilos totales.';
    }
    if (warnBox && warnMsg) {
        const sospecha = (bultos >= 4 && kilos > 0 && kilos <= 2) || (bultos >= 5 && kilos > 0 && kilos < bultos * 0.35);
        warnBox.style.display = sospecha ? 'flex' : 'none';
        if (sospecha) {
            warnMsg.textContent = `⚠️ ¿Seguro son ${bultos} ${uni} que pesan ${kilos} kg, o es ${Math.max(1, Math.round(kilos))} envase de ${bultos} kg?`;
        }
    }
}

function inicializarControlesModalContingenciaMovil() {
    const bultosEl = document.getElementById('checkin-bultos');
    const kilosEl = document.getElementById('checkin-kilos');
    const tipoEl = document.getElementById('checkin-tipo-bulto');
    const chkSinEtiq = document.getElementById('checkin-sin-etiqueta');
    const boxSinEtiq = document.getElementById('box-checkin-motivo-sin-etiqueta');

    if (chkSinEtiq && boxSinEtiq) {
        chkSinEtiq.onchange = () => {
            boxSinEtiq.style.display = chkSinEtiq.checked ? 'block' : 'none';
        };
    }

    ['checkin-bultos', 'checkin-kilos', 'checkin-tipo-bulto', 'checkin-descripcion'].forEach(id => {
        const el = document.getElementById(id);
        if (el && !el.dataset.boundLiveRetiro) {
            el.addEventListener('input', actualizarLiveContingenciaMovil);
            el.addEventListener('change', actualizarLiveContingenciaMovil);
            el.dataset.boundLiveRetiro = '1';
        }
    });

    const btnSwap = document.getElementById('btn-checkin-swap');
    if (btnSwap && !btnSwap.dataset.boundSwap && bultosEl && kilosEl) {
        btnSwap.onclick = () => {
            const b = parseInt(bultosEl.value, 10) || 1;
            const k = parseFloat(String(kilosEl.value || '').replace(',', '.')) || 1;
            bultosEl.value = String(Math.max(1, Math.round(k)));
            kilosEl.value = String(b);
            actualizarLiveContingenciaMovil();
        };
        btnSwap.dataset.boundSwap = '1';
    }
}

function configurarBotonesSubmitContingenciaMovil(marcarRetirado) {
    const btnMain = document.getElementById('btn-submit-contingencia');
    const btnSinWa = document.getElementById('btn-submit-contingencia-sin-wa');
    const notiInput = document.getElementById('checkin-notificar-wa');
    if (notiInput) notiInput.value = '1';
    if (marcarRetirado) {
        if (btnMain) {
            btnMain.textContent = '📢 Guardar, Retirar y Avisar WhatsApp';
            btnMain.style.background = '#ea580c';
        }
        if (btnSinWa) {
            btnSinWa.style.display = 'block';
            btnSinWa.textContent = '💾 Solo Guardar y Retirar';
        }
    } else {
        if (btnMain) {
            btnMain.textContent = '💾 Guardar Cambios';
            btnMain.style.background = '#2563eb';
        }
        if (btnSinWa) {
            btnSinWa.style.display = 'none';
        }
    }
}

window.abrirModalRetiroEnRutaCheckin = async (clienteId, clienteNombre, domicilioId = null) => {
    try {
        const modal = document.getElementById('modal-contingencia-checkin');
        const form = document.getElementById('form-contingencia-checkin');
        const hashInput = document.getElementById('checkin-hash');
        const clienteInput = document.getElementById('checkin-cliente-id');
        const domInput = document.getElementById('checkin-domicilio-id');
        const marcarInput = document.getElementById('checkin-marcar-retirado');
        const banner = document.getElementById('checkin-cliente-banner');
        const titulo = document.getElementById('modal-contingencia-titulo');
        const btnSubmit = document.getElementById('btn-submit-contingencia');
        const selectChofer = document.getElementById('checkin-chofer-nombre');

        if (!modal || !form || !hashInput || !clienteInput) {
            Swal.fire('Error de UI', 'El formulario de Check-in no está disponible en esta vista.', 'error');
            return;
        }

        try {
            if (!state.choferes || state.choferes.length === 0) {
                const sesion = JSON.parse(localStorage.getItem('sesion_chofer') || '{}');
                const resChoferes = await fetch(`${API_BASE_URL}/api/logistica/usuarios/choferes`, {
                    headers: sesion.token ? { 'Authorization': `Bearer ${sesion.token}` } : {}
                });
                const dataChoferes = await resChoferes.json();
                if (dataChoferes.success) state.choferes = dataChoferes.data;
            }
            if (state.choferes && state.choferes.length > 0 && selectChofer) {
                selectChofer.innerHTML = '<option value="">Seleccione Chofer</option>' +
                    state.choferes.map(c => `<option value="${c.nombre_completo}">${c.nombre_completo}</option>`).join('');
            }
        } catch (e) { console.error('[MODAL] Error cargando dropdown choferes:', e); }

        form.reset();
        inicializarControlesModalContingenciaMovil();
        hashInput.value = '';
        clienteInput.value = String(clienteId);
        if (domInput) domInput.value = domicilioId ? String(domicilioId) : '';
        if (marcarInput) marcarInput.value = '1';
        const bultosEl = document.getElementById('checkin-bultos');
        const tipoEl = document.getElementById('checkin-tipo-bulto');
        const boxSinEtiq = document.getElementById('box-checkin-motivo-sin-etiqueta');
        if (bultosEl) bultosEl.value = '1';
        if (tipoEl) tipoEl.value = 'Bolsa';
        if (boxSinEtiq) boxSinEtiq.style.display = 'none';

        if (banner) {
            banner.textContent = `📦 Retiro en ruta — [#${clienteId}] ${clienteNombre}`;
            banner.style.display = 'block';
        }
        if (titulo) titulo.textContent = '📦 Cargar Retiro / Devolución';
        configurarBotonesSubmitContingenciaMovil(true);

        const ahora = new Date();
        ahora.setMinutes(ahora.getMinutes() - ahora.getTimezoneOffset());
        const inputFecha = document.getElementById('checkin-fecha');
        if (inputFecha) inputFecha.value = ahora.toISOString().slice(0, 16);

        const choferDefault = (state.ruta && state.ruta.chofer && state.ruta.chofer.nombre_completo)
            || (state.sesion && (state.sesion.nombre || state.sesion.usuario))
            || '';
        if (selectChofer && choferDefault) {
            selectChofer.value = choferDefault;
            if (!selectChofer.value) {
                const opt = document.createElement('option');
                opt.value = choferDefault;
                opt.textContent = choferDefault;
                selectChofer.appendChild(opt);
                selectChofer.value = choferDefault;
            }
        }

        actualizarLiveContingenciaMovil();
        modal.style.display = 'flex';
    } catch (error) {
        console.error('[RETIRO-EN-RUTA] Error abriendo modal:', error);
        Swal.fire('Error', 'No se pudo abrir el formulario de retiro.', 'error');
    }
};

window.anularRetiroEnRuta = async (idOrden) => {
    const confirmRes = await Swal.fire({
        title: `🗑️ ¿Anular Retiro RT-${idOrden}?`,
        text: 'Se eliminará este retiro de la Hoja de Ruta abierta.',
        icon: 'warning',
        showCancelButton: true,
        confirmButtonColor: '#dc2626',
        cancelButtonColor: '#64748b',
        confirmButtonText: 'Sí, anular',
        cancelButtonText: 'Cancelar'
    });
    if (!confirmRes.isConfirmed) return;

    try {
        const res = await fetch(`${API_BASE_URL}/api/logistica/movil/retiros/${idOrden}`, {
            method: 'DELETE',
            headers: { 'Authorization': `Bearer ${state.sesion.token}` }
        });
        const data = await res.json();
        if (data.success) {
            await Swal.fire({ icon: 'success', title: 'Retiro anulado', timer: 1400, showConfirmButton: false });
            cargarRutaActiva();
        } else {
            Swal.fire('Error', data.error || 'No se pudo anular el retiro.', 'error');
        }
    } catch (err) {
        Swal.fire('Error de Red', err.message, 'error');
    }
};

// --- Carga Contingente Dinámica (Check-in Chofer) ---

window.abrirModalContingencia = async (hash, esEdicion, marcarRetiradoAhora = false) => {
    try {
        // Guard: validate hash
        if (!hash || hash === 'null' || hash === 'undefined') {
            Swal.fire('Error de Datos', 'Esta orden no tiene un código QR/hash asociado. Contacte al administrador para regenerarlo.', 'error');
            return;
        }

        const modal = document.getElementById('modal-contingencia-checkin');
        const form = document.getElementById('form-contingencia-checkin');
        const hashInput = document.getElementById('checkin-hash');
        const clienteInput = document.getElementById('checkin-cliente-id');
        const domInput = document.getElementById('checkin-domicilio-id');
        const marcarInput = document.getElementById('checkin-marcar-retirado');
        const banner = document.getElementById('checkin-cliente-banner');
        const titulo = document.getElementById('modal-contingencia-titulo');
        const btnSubmit = document.getElementById('btn-submit-contingencia');

        // Guard: DOM elements must exist
        if (!modal || !form || !hashInput) {
            console.error('[MODAL] Elemento(s) del modal no encontrado(s) en el DOM:', { modal: !!modal, form: !!form, hashInput: !!hashInput });
            Swal.fire('Error de UI', 'El formulario de Check-in no está disponible en esta vista.', 'error');
            return;
        }

        inicializarControlesModalContingenciaMovil();
        if (clienteInput) clienteInput.value = '';
        if (domInput) domInput.value = '';
        if (marcarInput) marcarInput.value = marcarRetiradoAhora ? '1' : '0';
        if (banner) { banner.textContent = ''; banner.style.display = 'none'; }
        if (titulo) {
            titulo.textContent = esEdicion
                ? '✏️ Modificar Retiro'
                : (marcarRetiradoAhora ? '📦 Relevar y Retirar en el Lugar' : '📋 Carga Contingente (Check-in)');
        }
        configurarBotonesSubmitContingenciaMovil(Boolean(marcarRetiradoAhora));
        
        // ALWAYS load chofer dropdown first (before reset to avoid visual flash)
        const selectChofer = document.getElementById('checkin-chofer-nombre');
        try {
            if (!state.choferes || state.choferes.length === 0) {
                const sesion = JSON.parse(localStorage.getItem('sesion_chofer') || '{}');
                const resChoferes = await fetch(`${API_BASE_URL}/api/logistica/usuarios/choferes`, {
                    headers: sesion.token ? { 'Authorization': `Bearer ${sesion.token}` } : {}
                });
                const dataChoferes = await resChoferes.json();
                if (dataChoferes.success) state.choferes = dataChoferes.data;
            }
            if (state.choferes && state.choferes.length > 0) {
                selectChofer.innerHTML = '<option value="">Seleccione Chofer</option>' +
                    state.choferes.map(c => `<option value="${c.nombre_completo}">${c.nombre_completo}</option>`).join('');
            }
        } catch(e) { console.error('[MODAL] Error cargando dropdown choferes:', e); }

        const bultosEl = document.getElementById('checkin-bultos');
        const tipoEl = document.getElementById('checkin-tipo-bulto');
        const cargoEl = document.getElementById('checkin-responsable-cargo');
        const codEl = document.getElementById('checkin-codigo-articulo');
        const lotEl = document.getElementById('checkin-numero-lote');
        const chkSinEtiq = document.getElementById('checkin-sin-etiqueta');
        const boxSinEtiq = document.getElementById('box-checkin-motivo-sin-etiqueta');
        const motSinEl = document.getElementById('checkin-motivo-sin-etiqueta');

        if (esEdicion) {
            // EDIT MODE: fetch saved data first, then populate (no form.reset())
            Swal.fire({ title: 'Cargando datos...', allowOutsideClick: false, didOpen: () => Swal.showLoading() });
            
            const response = await fetch(`${API_BASE_URL}/api/logistica/tratamientos/sesion/${hash}`);
            const data = await response.json();
            
            Swal.close();
            
            if (data.success && data.data) {
                const d = data.data;
                const det = d.detalles || {};
                // Populate all fields with saved values
                hashInput.value = hash;
                document.getElementById('checkin-descripcion').value = det.descripcion_externa || '';
                document.getElementById('checkin-kilos').value = det.kilos || '';
                if (bultosEl) bultosEl.value = det.bultos || '1';
                if (tipoEl && det.tipo_bulto) tipoEl.value = det.tipo_bulto;
                document.getElementById('checkin-motivo').value = det.motivo || '';
                document.getElementById('checkin-responsable-nombre').value = d.responsable_nombre || '';
                document.getElementById('checkin-responsable-apellido').value = d.responsable_apellido || '';
                if (cargoEl) cargoEl.value = d.responsable_cargo || '';
                document.getElementById('checkin-responsable-celular').value = d.responsable_celular || '';
                if (codEl) codEl.value = det.codigo_articulo_informado || det.articulo_numero || '';
                if (lotEl) lotEl.value = det.numero_lote_informado || '';
                if (chkSinEtiq && boxSinEtiq) {
                    chkSinEtiq.checked = Boolean(det.sin_datos_etiqueta);
                    boxSinEtiq.style.display = chkSinEtiq.checked ? 'block' : 'none';
                }
                if (motSinEl) motSinEl.value = det.motivo_sin_etiqueta || '';
                // Set chofer in dropdown
                if (d.chofer_nombre) selectChofer.value = d.chofer_nombre;
                // Set datetime from saved value, fallback to now
                if (d.fecha_validacion_chofer) {
                    const fd = new Date(d.fecha_validacion_chofer);
                    fd.setMinutes(fd.getMinutes() - fd.getTimezoneOffset());
                    document.getElementById('checkin-fecha').value = fd.toISOString().slice(0,16);
                } else {
                    const ahora = new Date();
                    ahora.setMinutes(ahora.getMinutes() - ahora.getTimezoneOffset());
                    document.getElementById('checkin-fecha').value = ahora.toISOString().slice(0,16);
                }
            } else {
                // Fetch failed — reset and open blank for manual entry
                form.reset();
                hashInput.value = hash;
                if (bultosEl) bultosEl.value = '1';
                if (tipoEl) tipoEl.value = 'Bolsa';
                if (chkSinEtiq) chkSinEtiq.checked = false;
                if (boxSinEtiq) boxSinEtiq.style.display = 'none';
                const ahora = new Date();
                ahora.setMinutes(ahora.getMinutes() - ahora.getTimezoneOffset());
                document.getElementById('checkin-fecha').value = ahora.toISOString().slice(0,16);
            }
        } else {
            // NEW CHECK-IN MODE: reset form, set defaults
            form.reset();
            hashInput.value = hash;
            if (bultosEl) bultosEl.value = '1';
            if (tipoEl) tipoEl.value = 'Bolsa';
            if (chkSinEtiq) chkSinEtiq.checked = false;
            if (boxSinEtiq) boxSinEtiq.style.display = 'none';
            const ahora = new Date();
            ahora.setMinutes(ahora.getMinutes() - ahora.getTimezoneOffset());
            document.getElementById('checkin-fecha').value = ahora.toISOString().slice(0,16);
            // Pre-select the route's assigned chofer
            if (state.ruta && state.ruta.chofer) {
                selectChofer.value = state.ruta.chofer.nombre_completo;
            }
        }
        
        actualizarLiveContingenciaMovil();
        modal.style.display = 'flex';
    } catch (error) {
        Swal.fire('Error', 'Fallo al inicializar el modal de contingencia', 'error');
    }
};

window.cerrarModalContingencia = () => {
    document.getElementById('modal-contingencia-checkin').style.display = 'none';
};

window.guardarCheckinContingencia = async (event) => {
    event.preventDefault();
    const btnSubmit = document.getElementById('btn-submit-contingencia');
    const btnSinWa = document.getElementById('btn-submit-contingencia-sin-wa');
    const textoOriginalBtn = btnSubmit.textContent;
    btnSubmit.disabled = true;
    if (btnSinWa) btnSinWa.disabled = true;
    btnSubmit.textContent = 'Guardando...';

    const hash = (document.getElementById('checkin-hash')?.value || '').trim();
    const clienteIdRuta = (document.getElementById('checkin-cliente-id')?.value || '').trim();
    const domicilioIdRuta = (document.getElementById('checkin-domicilio-id')?.value || '').trim();
    const marcarRetirado = document.getElementById('checkin-marcar-retirado')?.value === '1';
    const notificarWa = document.getElementById('checkin-notificar-wa')?.value !== '0';
    const esRetiroEnRuta = (!hash && clienteIdRuta !== '');
    
    // Captura y Sanitización
    const kilosRaw = document.getElementById('checkin-kilos').value.trim();
    const kilosVal = parseFloat(kilosRaw.replace(',', '.'));
    const bultosVal = parseInt(document.getElementById('checkin-bultos').value, 10);

    if (isNaN(kilosVal) || kilosVal <= 0) {
        Swal.fire('Atención', 'Los Kilos deben ser expresados en valores numéricos mayores a 0', 'warning');
        btnSubmit.disabled = false;
        if (btnSinWa) btnSinWa.disabled = false;
        btnSubmit.textContent = textoOriginalBtn;
        return;
    }

    const codArt = (document.getElementById('checkin-codigo-articulo')?.value || '').trim();
    const numLote = (document.getElementById('checkin-numero-lote')?.value || '').trim();
    const sinEtiq = Boolean(document.getElementById('checkin-sin-etiqueta')?.checked) || !codArt || !numLote;
    const motSinEtiq = (document.getElementById('checkin-motivo-sin-etiqueta')?.value || '').trim();

    if (sinEtiq && motSinEtiq.length < 3) {
        const chkSinEtiq = document.getElementById('checkin-sin-etiqueta');
        const boxSinEtiq = document.getElementById('box-checkin-motivo-sin-etiqueta');
        if (chkSinEtiq) chkSinEtiq.checked = true;
        if (boxSinEtiq) boxSinEtiq.style.display = 'block';
        Swal.fire('Faltan datos de etiqueta', 'Ingresá Código de Artículo y Nº de Lote, o explicá brevemente por qué no están disponibles.', 'warning');
        btnSubmit.disabled = false;
        if (btnSinWa) btnSinWa.disabled = false;
        btnSubmit.textContent = textoOriginalBtn;
        return;
    }

    const payload = {
        descripcion_externa: document.getElementById('checkin-descripcion').value.trim(),
        kilos: kilosVal,
        bultos: bultosVal,
        tipo_bulto: document.getElementById('checkin-tipo-bulto')?.value || 'Bolsa',
        motivo: document.getElementById('checkin-motivo').value.trim(),
        responsable_nombre: document.getElementById('checkin-responsable-nombre').value.trim(),
        responsable_apellido: document.getElementById('checkin-responsable-apellido').value.trim(),
        responsable_cargo: (document.getElementById('checkin-responsable-cargo')?.value || '').trim(),
        responsable_celular: document.getElementById('checkin-responsable-celular').value.trim(),
        codigo_articulo_informado: codArt || null,
        numero_lote_informado: numLote || null,
        sin_datos_etiqueta: sinEtiq,
        motivo_sin_etiqueta: sinEtiq ? motSinEtiq : null,
        chofer_nombre: document.getElementById('checkin-chofer-nombre').value.trim(),
        fecha_evento: document.getElementById('checkin-fecha').value,
        marcar_retirado_ahora: marcarRetirado,
        notificar: notificarWa
    };

    try {
        let response;
        if (esRetiroEnRuta) {
            response = await fetch(`${API_BASE_URL}/api/logistica/movil/retiros/en-ruta`, {
                method: 'POST',
                headers: {
                    'Authorization': `Bearer ${state.sesion.token}`,
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify({
                    ...payload,
                    id_ruta: state.ruta ? state.ruta.id : null,
                    id_cliente: parseInt(clienteIdRuta, 10),
                    id_domicilio_entrega: domicilioIdRuta ? parseInt(domicilioIdRuta, 10) : null
                })
            });
        } else {
            response = await fetch(`${API_BASE_URL}/api/logistica/tratamientos/chofer/checkin/${hash}`, {
                method: 'PUT',
                headers: { 
                    'Authorization': `Bearer ${state.sesion.token}`,
                    'Content-Type': 'application/json' 
                },
                body: JSON.stringify(payload)
            });
        }

        const data = await response.json();

        if (data.success) {
            window.cerrarModalContingencia();
            const idOrdenRes = data.data?.id_orden
                || (state.entregas || []).find(e => e.hash === hash)?.id_orden_real
                || '';
            const codRtLabel = idOrdenRes ? `RT-${idOrdenRes}` : 'Retiro';

            if (esRetiroEnRuta || marcarRetirado) {
                await Swal.fire({
                    icon: 'success',
                    title: '✅ ¡Retiro Registrado!',
                    text: notificarWa
                        ? (data.whatsapp_enviado
                            ? `${codRtLabel} subido al camión y aviso corto enviado por WhatsApp.`
                            : `${codRtLabel} subido al camión (WhatsApp no enviado: ${(data.whatsapp_errores || []).join(', ') || 'sin contacto activo'}).`)
                        : `${codRtLabel} subido al camión.`,
                    timer: 2000,
                    showConfirmButton: false
                });
            } else {
                await Swal.fire({
                    icon: 'success',
                    title: '✅ Cambios Guardados',
                    text: 'Los datos del retiro se actualizaron correctamente.',
                    timer: 1600,
                    showConfirmButton: false
                });
            }
            
            await cargarRutaActiva();
            if ((esRetiroEnRuta || marcarRetirado) && idOrdenRes) {
                await window.verificarPendientesMismaParada(`RT-${idOrdenRes}`);
            }
        } else {
            throw new Error(data.error || 'Error al persistir contingencia');
        }

    } catch (error) {
        Swal.fire('Falla de Red', error.message, 'error');
    } finally {
        btnSubmit.disabled = false;
        if (btnSinWa) btnSinWa.disabled = false;
        btnSubmit.textContent = textoOriginalBtn;
    }
};

// ==========================================
// FEATURE: ESCÁNER DE CÓDIGO QR PARA ENTREGAS
// ==========================================
let html5QrcodeScanner = null;

window.abrirScanner = () => {
    document.getElementById('modal-scanner-qr').style.display = 'flex';
    
    if (!html5QrcodeScanner) {
        html5QrcodeScanner = new Html5Qrcode("scanner-reader");
    }
    
    const config = { fps: 10, qrbox: { width: 250, height: 250 } };
    
    html5QrcodeScanner.start(
        { facingMode: "environment" },
        config,
        onScanSuccess,
        onScanFailure
    ).catch(err => {
        console.error("No se pudo iniciar la cámara:", err);
        Swal.fire("Error de Cámara", "No se pudo acceder a la cámara trasera. Asegúrese de otorgar los permisos necesarios.", "error");
        window.cerrarScanner();
    });
};

window.cerrarScanner = () => {
    document.getElementById('modal-scanner-qr').style.display = 'none';
    if (html5QrcodeScanner && html5QrcodeScanner.isScanning) {
        html5QrcodeScanner.stop().catch(err => console.error("Error al detener la cámara:", err));
    }
};

async function onScanSuccess(decodedText, decodedResult) {
    console.log(`[SCANNER] Código detectado: ${decodedText}`);
    
    // Cerrar escáner para evitar lecturas múltiples consecutivas
    window.cerrarScanner();
    
    // Buscar patrón UUID o extraer identificador desde URL/Query/Hash escaneado
    const uuidMatch = decodedText.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
    let token = uuidMatch ? uuidMatch[0] : decodedText.trim();
    if (!uuidMatch && (token.includes('http://') || token.includes('https://') || token.includes('/') || token.includes('?') || token.includes('='))) {
        try {
            const urlObj = new URL(token);
            const paramCandidate = urlObj.searchParams.get('seguimiento') || urlObj.searchParams.get('id') || urlObj.searchParams.get('token') || urlObj.searchParams.get('hash') || urlObj.searchParams.get('pedido') || urlObj.searchParams.get('qr');
            if (paramCandidate) {
                token = paramCandidate.trim();
            } else if (urlObj.hash && urlObj.hash.length > 1) {
                token = urlObj.hash.substring(1).replace(/^\/+/, '').trim();
            } else {
                const pathParts = urlObj.pathname.split('/').filter(Boolean);
                if (pathParts.length > 0) token = pathParts[pathParts.length - 1].trim();
            }
        } catch (e) {
            const rawParts = token.split(/[/?&#=]/).filter(Boolean);
            if (rawParts.length > 0) token = rawParts[rawParts.length - 1].trim();
        }
    }
    
    // Normalizar token en cliente (quitar sufijo de bulto si existe)
    let baseToken = token;
    const packageMatch = token.match(/^([0-9]+)-[0-9]+$/);
    if (packageMatch) {
        baseToken = packageMatch[1];
    }

    // Resolver ID local del presupuesto (soportando id_presupuesto, id_presupuesto_ext, supabase_pedido_id y paradas NL- por tracking_token/codigo_pedido)
    let localBudgetId = null;
    const baseTokenLower = String(baseToken || '').toLowerCase();
    const foundEntrega = state.entregas.find(e => 
        String(e.id_presupuesto) === String(baseToken) || 
        (e.hash && String(e.hash).toLowerCase() === baseTokenLower) || 
        (e.tracking_token && String(e.tracking_token).toLowerCase() === baseTokenLower) ||
        (e.codigo_pedido && String(e.codigo_pedido).toLowerCase() === baseTokenLower) ||
        (e.id_presupuesto_ext && String(e.id_presupuesto_ext).toLowerCase() === baseTokenLower) ||
        (e.supabase_pedido_id && String(e.supabase_pedido_id).toLowerCase() === baseTokenLower)
    );
    if (foundEntrega) {
        localBudgetId = foundEntrega.id_presupuesto;
        if (foundEntrega.es_nodo_local === true || /^NL-\d+$/i.test(String(foundEntrega.id_presupuesto || ''))) {
            if (foundEntrega.estado_logistico === 'ENTREGADO') {
                const isConfirmNl = await Swal.fire({
                    title: '⚠️ Entrega ya Registrada',
                    html: `El pedido <strong>#${foundEntrega.codigo_pedido || foundEntrega.id_presupuesto}</strong> ya figura como <strong>ENTREGADO</strong>.`,
                    icon: 'info',
                    confirmButtonText: 'Entendido',
                    confirmButtonColor: '#059669'
                });
                if (isConfirmNl) return;
            }
            return confirmarEntregaNodoLocalUi(foundEntrega.id_presupuesto);
        }
        if (foundEntrega.es_pool_mayorista === true || /^PM-\d+$/i.test(String(foundEntrega.id_presupuesto || ''))) {
            return confirmarEntregaPoolMayoristaUi(foundEntrega.id_presupuesto);
        }
        const esRetiroScan = String(foundEntrega.id_presupuesto || '').toUpperCase().startsWith('RT-') || foundEntrega.estado === 'Orden de Tratamiento' || esOrdenRetiroComercial(foundEntrega);
        if (foundEntrega.estado_logistico === 'ENTREGADO' || foundEntrega.estado_logistico === 'RECHAZADO' || foundEntrega.estado_logistico === 'PENDIENTE_CLIENTE') {
            const isConfirm = await Swal.fire({
                title: esRetiroScan ? '⚠️ Retiro ya Procesado' : '⚠️ Pedido ya Procesado',
                html: `Este ${esRetiroScan ? 'retiro' : 'pedido'} ya fue registrado como <strong>${foundEntrega.estado_logistico}</strong>.<br>¿Desea volver a capturar las evidencias y editar el registro?`,
                icon: 'warning',
                showCancelButton: true,
                confirmButtonText: 'Sí, Editar',
                cancelButtonText: 'Cancelar',
                confirmButtonColor: '#3b82f6',
                cancelButtonColor: '#64748b'
            });
            if (!isConfirm.isConfirmed) {
                return;
            }
        }
    } else if (/^\d+$/.test(baseToken)) {
        localBudgetId = parseInt(baseToken);
    }

    let items = [];
    const lookupToken = localBudgetId || baseToken;
    if (lookupToken) {
        try {
            const detailsResp = await fetch(`${API_BASE_URL}/api/logistica/movil/pedidos/${encodeURIComponent(lookupToken)}/detalles`, {
                headers: { 'Authorization': `Bearer ${state.sesion.token}` }
            });
            const detailsData = await detailsResp.json();
            if (detailsData.success) {
                items = detailsData.data;
            }
        } catch (err) {
            console.error('[SCANNER] Error recuperando detalles del pedido:', err);
        }
    }

    // Obtener ubicación GPS de forma rápida
    let latitud = null;
    let longitud = null;
    if (navigator.geolocation) {
        navigator.geolocation.getCurrentPosition(
            pos => {
                latitud = pos.coords.latitude;
                longitud = pos.coords.longitude;
                console.log('[GPS] Ubicación capturada:', latitud, longitud);
            },
            err => console.warn('[GPS] Error al obtener ubicación:', err.message),
            { timeout: 3000, enableHighAccuracy: true }
        );
    }
    
    let base64Remito = null;
    let base64Bulto = null;

    // Construir bloque HTML dinámico para la edición de cantidades
    let itemsHtml = '';
    if (items && items.length > 0) {
        itemsHtml = `
            <div style="width: 100%; border-top: 1.5px dashed #cbd5e1; padding-top: 15px; margin-top: 10px; text-align: left;">
                <h4 style="margin: 0 0 10px 0; font-size: 0.95rem; color: #1e3a8a; display: flex; align-items: center; gap: 6px;">
                    📋 Ajustar Cantidades (Entrega Parcial)
                </h4>
                <div style="max-height: 140px; overflow-y: auto; border: 1px solid #e2e8f0; border-radius: 6px; padding: 8px; background: #f8fafc; margin-bottom: 10px;">
                    ${items.map(item => `
                        <div style="display: flex; flex-direction: column; margin-bottom: 8px; font-size: 0.85rem; padding-bottom: 6px; border-bottom: 1px solid #f1f5f9;">
                            <div style="display: flex; justify-content: space-between; align-items: center;">
                                <span style="flex: 1; font-weight: 500; color: #334155; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; margin-right: 8px;" title="${item.descripcion}">${item.descripcion}</span>
                                <div style="display: flex; align-items: center; gap: 4px;">
                                    <input type="number" 
                                           class="input-cant-articulo" 
                                           data-codigo="${item.codigo_barras}" 
                                           data-max="${item.cantidad}" 
                                           value="${item.cantidad}" 
                                           min="0" 
                                           max="${item.cantidad}" 
                                           style="width: 65px; padding: 4px; border: 1px solid #cbd5e1; border-radius: 4px; text-align: center; font-weight: bold; color: #1e293b;">
                                    <span style="color: #64748b; font-size: 0.75rem;">/ ${parseFloat(item.cantidad)}</span>
                                </div>
                            </div>
                            <span id="badge-dev-${item.codigo_barras}" style="display: none; font-size: 0.7rem; color: #dc2626; background: #fee2e2; border: 1px solid #fca5a5; padding: 2px 6px; border-radius: 4px; font-weight: bold; margin-top: 4px; align-self: flex-start;">
                                ❌ Devuelve al camión: 0 u.
                            </span>
                        </div>
                    `).join('')}
                </div>
                <div style="margin-top: 8px;">
                    <label style="font-size: 0.8rem; font-weight: bold; color: #475569; display: block; margin-bottom: 4px;">📝 Observaciones Chofer / Motivo de cambio:</label>
                    <textarea id="input-observaciones-chofer" 
                              placeholder="Ej: Cliente rechazó 2 cajas..." 
                              style="width: 100%; height: 50px; padding: 6px; border: 1px solid #cbd5e1; border-radius: 6px; font-size: 0.8rem; box-sizing: border-box; resize: none;"></textarea>
                </div>
            </div>
        `;
    }
    
    // Mostrar modal interactivo "Registro de Conformidad"
    const esRetiroHeader = foundEntrega && (String(foundEntrega.id_presupuesto || '').toUpperCase().startsWith('RT-') || foundEntrega.estado === 'Orden de Tratamiento' || esOrdenRetiroComercial(foundEntrega));
    const headerPedidoHtml = foundEntrega
        ? `<div style="width: 100%; background: ${esRetiroHeader ? '#fff7ed' : '#eff6ff'}; border: 1px solid ${esRetiroHeader ? '#fdba74' : '#bfdbfe'}; border-radius: 6px; padding: 8px 10px; font-size: 0.85rem; color: ${esRetiroHeader ? '#9a3412' : '#1e40af'}; font-weight: 700; text-align: center;">
               ${esRetiroHeader ? '↩️ Retiro' : '📦 Pedido'} #${foundEntrega.id_presupuesto} — ${foundEntrega.cliente?.nombre || 'Cliente'}
           </div>`
        : '';

    let lamdaModoTercero = false;
    let lamdaTerceroVinculo = 'Vecino / Comercio cercano';

    const leerDatosTerceroLamda = () => {
        if (!lamdaModoTercero) {
            return { entregado_a_tercero: false };
        }
        const recNombre = document.getElementById('lamda-receptor-nombre')?.value.trim() || '';
        const refLugar = document.getElementById('lamda-tercero-lugar')?.value.trim() || '';
        const telTercero = document.getElementById('lamda-tercero-telefono')?.value.trim() || '';
        if (!recNombre) {
            Swal.showValidationMessage('Ingresá el nombre de quien recibe el pedido');
            return false;
        }
        if (!refLugar) {
            Swal.showValidationMessage('Indicá el comercio, vecino o referencia donde se deja el pedido');
            return false;
        }
        return {
            entregado_a_tercero: true,
            receptor_nombre: recNombre,
            tercero_vinculo: lamdaTerceroVinculo,
            tercero_referencia_lugar: refLugar,
            tercero_telefono: telTercero || null
        };
    };

    const result = await Swal.fire({
        title: '📋 Registro de Conformidad',
        html: `
            <div style="display: flex; flex-direction: column; gap: 12px; align-items: center; width: 100%; box-sizing: border-box; padding: 5px;">
                ${headerPedidoHtml}
                <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 8px; width: 100%;">
                    <button type="button" id="lamda-btn-modo-titular" style="padding: 8px 6px; border-radius: 8px; font-weight: 800; font-size: 0.8rem; cursor: pointer; border: 2px solid #2563eb; background: #eff6ff; color: #1e40af;">
                        👤 Recibió titular / local
                    </button>
                    <button type="button" id="lamda-btn-modo-tercero" style="padding: 8px 6px; border-radius: 8px; font-weight: 800; font-size: 0.8rem; cursor: pointer; border: 1.5px solid #cbd5e1; background: #f8fafc; color: #475569;">
                        🏪 Vecino / Comercio
                    </button>
                </div>
                <div id="lamda-bloque-tercero" style="display:none; width:100%; text-align:left; background:#fffbeb; border:1.5px solid #f59e0b; border-radius:8px; padding:10px; box-sizing:border-box;">
                    <div style="font-size:0.78rem; font-weight:800; color:#92400e; margin-bottom:6px;">📍 Datos de quien recibe por el cliente</div>
                    <div style="display:flex; flex-wrap:wrap; gap:6px; margin-bottom:8px;">
                        <button type="button" class="lamda-chip-tercero" data-vinculo="Comercio cercano" data-prefijo="Local cercano: " style="font-size:0.73rem; padding:4px 8px; border-radius:999px; border:1px solid #f59e0b; background:#fef3c7; color:#92400e; font-weight:700; cursor:pointer;">🏪 Local cercano</button>
                        <button type="button" class="lamda-chip-tercero" data-vinculo="Vecino/a" data-prefijo="Vecino/a de " style="font-size:0.73rem; padding:4px 8px; border-radius:999px; border:1px solid #f59e0b; background:#fef3c7; color:#92400e; font-weight:700; cursor:pointer;">🏠 Vecino/a</button>
                        <button type="button" class="lamda-chip-tercero" data-vinculo="Encargado/a" data-prefijo="Encargado/a" style="font-size:0.73rem; padding:4px 8px; border-radius:999px; border:1px solid #f59e0b; background:#fef3c7; color:#92400e; font-weight:700; cursor:pointer;">🛡️ Encargado/a</button>
                        <button type="button" class="lamda-chip-tercero" data-vinculo="Familiar" data-prefijo="Familiar" style="font-size:0.73rem; padding:4px 8px; border-radius:999px; border:1px solid #f59e0b; background:#fef3c7; color:#92400e; font-weight:700; cursor:pointer;">👪 Familiar</button>
                    </div>
                    <label style="display:block; font-weight:700; font-size:0.8rem; color:#78350f; margin-bottom:3px;">Nombre de quien recibe *</label>
                    <input id="lamda-receptor-nombre" type="text" placeholder="Ej: Soledad" style="width:100%; padding:7px; border:1px solid #fbbf24; border-radius:6px; margin-bottom:8px; box-sizing:border-box; background:#ffffff;">
                    <label style="display:block; font-weight:700; font-size:0.8rem; color:#78350f; margin-bottom:3px;">Comercio / lugar / referencia *</label>
                    <input id="lamda-tercero-lugar" type="text" placeholder="Ej: Local de lencería al lado, Kiosco esquina..." style="width:100%; padding:7px; border:1px solid #fbbf24; border-radius:6px; margin-bottom:8px; box-sizing:border-box; background:#ffffff;">
                    <label style="display:block; font-weight:700; font-size:0.8rem; color:#78350f; margin-bottom:3px;">Teléfono (opcional)</label>
                    <input id="lamda-tercero-telefono" type="tel" placeholder="Ej: 221-555-1234" style="width:100%; padding:7px; border:1px solid #fbbf24; border-radius:6px; box-sizing:border-box; background:#ffffff;">
                </div>
                <input type="file" id="input-foto-remito" accept="image/*" capture="environment" style="display:none;">
                <input type="file" id="input-foto-bulto" accept="image/*" capture="environment" style="display:none;">
                <p style="margin: 0; font-size: 0.9rem; color: #475569; text-align: center;">
                    Seleccione evidencias fotográficas opcionales para la entrega del pedido.
                </p>
                
                <div style="display: flex; gap: 30px; justify-content: center; width: 100%; margin: 6px 0;">
                    <div id="status-remito" style="display: flex; flex-direction: column; align-items: center; gap: 5px;">
                        <div id="icon-remito" style="font-size: 2rem; opacity: 0.4; transition: all 0.3s ease;">📄</div>
                        <span id="label-remito" style="font-size: 0.75rem; font-weight: bold; color: #64748b;">Sin Remito</span>
                    </div>
                    <div id="status-bulto" style="display: flex; flex-direction: column; align-items: center; gap: 5px;">
                        <div id="icon-bulto" style="font-size: 2rem; opacity: 0.4; transition: all 0.3s ease;">📦</div>
                        <span id="label-bulto" style="font-size: 0.75rem; font-weight: bold; color: #64748b;">Sin Foto Bulto</span>
                    </div>
                </div>

                <div style="display: flex; flex-direction: column; gap: 10px; width: 100%;">
                    <button id="btn-capture-remito" type="button" class="swal2-confirm swal2-styled" style="background-color: #3b82f6; margin: 0; display: flex; align-items: center; justify-content: center; gap: 8px; padding: 10px; border-radius: 6px; font-weight: 600; cursor: pointer;">
                        📷 Tomar Foto Remito Firmado
                    </button>
                    <button id="btn-capture-bulto" type="button" class="swal2-confirm swal2-styled" style="background-color: #059669; margin: 0; display: flex; align-items: center; justify-content: center; gap: 8px; padding: 10px; border-radius: 6px; font-weight: 600; cursor: pointer;">
                        📦 Tomar Foto Bulto/Entorno
                    </button>
                </div>
                
                ${itemsHtml}
            </div>
        `,
        showCancelButton: true,
        showDenyButton: true,
        confirmButtonText: '📢 Guardar y Notificar',
        denyButtonText: '💾 Solo Guardar',
        cancelButtonText: 'Cancelar',
        confirmButtonColor: '#2563eb', // Azul primario
        denyButtonColor: '#10b981',    // Verde secundario
        cancelButtonColor: '#64748b',  // Gris cancelar
        customClass: {
            confirmButton: 'swal2-confirm swal2-styled',
            denyButton: 'swal2-deny swal2-styled',
            cancelButton: 'swal2-cancel swal2-styled'
        },
        preConfirm: leerDatosTerceroLamda,
        preDeny: leerDatosTerceroLamda,
        didOpen: () => {
            const btnTitularL = document.getElementById('lamda-btn-modo-titular');
            const btnTerceroL = document.getElementById('lamda-btn-modo-tercero');
            const bloqueTerceroL = document.getElementById('lamda-bloque-tercero');
            const inputNombreL = document.getElementById('lamda-receptor-nombre');
            const inputLugarL = document.getElementById('lamda-tercero-lugar');
            const toggleModoLamda = (esTerc) => {
                lamdaModoTercero = esTerc;
                if (esTerc) {
                    btnTerceroL.style.border = '2px solid #d97706';
                    btnTerceroL.style.background = '#fef3c7';
                    btnTerceroL.style.color = '#92400e';
                    btnTitularL.style.border = '1.5px solid #cbd5e1';
                    btnTitularL.style.background = '#f8fafc';
                    btnTitularL.style.color = '#475569';
                    bloqueTerceroL.style.display = 'block';
                    inputNombreL?.focus();
                } else {
                    btnTitularL.style.border = '2px solid #2563eb';
                    btnTitularL.style.background = '#eff6ff';
                    btnTitularL.style.color = '#1e40af';
                    btnTerceroL.style.border = '1.5px solid #cbd5e1';
                    btnTerceroL.style.background = '#f8fafc';
                    btnTerceroL.style.color = '#475569';
                    bloqueTerceroL.style.display = 'none';
                }
            };
            btnTitularL?.addEventListener('click', () => toggleModoLamda(false));
            btnTerceroL?.addEventListener('click', () => toggleModoLamda(true));
            document.querySelectorAll('.lamda-chip-tercero').forEach((chip) => {
                chip.addEventListener('click', () => {
                    lamdaTerceroVinculo = chip.getAttribute('data-vinculo') || 'Vecino / Comercio cercano';
                    const pref = chip.getAttribute('data-prefijo') || '';
                    if (inputLugarL && !inputLugarL.value.trim()) inputLugarL.value = pref;
                    inputLugarL?.focus();
                });
            });

            const btnRemito = document.getElementById('btn-capture-remito');
            const btnBulto = document.getElementById('btn-capture-bulto');
            const inputRemito = document.getElementById('input-foto-remito');
            const inputBulto = document.getElementById('input-foto-bulto');

            btnRemito.addEventListener('click', () => inputRemito.click());
            btnBulto.addEventListener('click', () => inputBulto.click());

            // Listener para procesar foto de remito
            inputRemito.onchange = async (e) => {
                const file = e.target.files[0];
                if (file) {
                    btnRemito.disabled = true;
                    btnRemito.innerText = '⏳ Procesando Remito...';
                    try {
                        base64Remito = await procesarImagen(file, 1000, 'grayscale');
                        document.getElementById('icon-remito').style.opacity = '1.0';
                        document.getElementById('icon-remito').innerText = '✅📄';
                        document.getElementById('label-remito').innerText = 'Capturado';
                        document.getElementById('label-remito').style.color = '#10b981';
                        btnRemito.innerText = '🔄 Recapturar Remito';
                        btnRemito.style.backgroundColor = '#2563eb';
                    } catch (err) {
                        console.error('Error procesando imagen remito:', err);
                        Swal.showValidationMessage(`Error al procesar la foto del remito: ${err.message}`);
                        btnRemito.innerText = '📷 Tomar Foto Remito Firmado';
                    } finally {
                        btnRemito.disabled = false;
                    }
                }
            };

            // Listener para procesar foto de bulto
            inputBulto.onchange = async (e) => {
                const file = e.target.files[0];
                if (file) {
                    btnBulto.disabled = true;
                    btnBulto.innerText = '⏳ Procesando Bulto...';
                    try {
                        base64Bulto = await procesarImagen(file, 1000, 'color');
                        document.getElementById('icon-bulto').style.opacity = '1.0';
                        document.getElementById('icon-bulto').innerText = '✅📦';
                        document.getElementById('label-bulto').innerText = 'Capturado';
                        document.getElementById('label-bulto').style.color = '#10b981';
                        btnBulto.innerText = '🔄 Recapturar Bulto';
                        btnBulto.style.backgroundColor = '#047857';
                    } catch (err) {
                        console.error('Error procesando imagen bulto:', err);
                        Swal.showValidationMessage(`Error al procesar la foto del bulto: ${err.message}`);
                        btnBulto.innerText = '📦 Tomar Foto Bulto/Entorno';
                    } finally {
                        btnBulto.disabled = false;
                    }
                }
            };

            // Listener dinámico para actualización visual de devoluciones al camión
            document.querySelectorAll('.input-cant-articulo').forEach(input => {
                input.addEventListener('input', () => {
                    const codigo = input.getAttribute('data-codigo');
                    const maxVal = parseFloat(input.getAttribute('data-max') || 0);
                    const newVal = parseFloat(input.value || 0);
                    const badge = document.getElementById(`badge-dev-${codigo}`);
                    if (badge) {
                        const dev = Math.max(0, maxVal - newVal);
                        if (dev > 0) {
                            badge.style.display = 'inline-block';
                            badge.textContent = `❌ Devuelve al camión: ${dev} u.`;
                        } else {
                            badge.style.display = 'none';
                        }
                    }
                });
            });
        }
    });

    if (!result.isConfirmed && !result.isDenied) {
        console.log('[SCANNER] Confirmación cancelada por el chofer.');
        return;
    }

    const notificar = result.isConfirmed; // true para Guardar y Notificar, false para Solo Guardar (isDenied)
    const terceroDataLamda = (result.value && typeof result.value === 'object') ? result.value : { entregado_a_tercero: false };

    // Leer modificaciones de cantidades
    const itemsModificados = [];
    let hasQuantityError = false;
    document.querySelectorAll('.input-cant-articulo').forEach(input => {
        const codigo = input.getAttribute('data-codigo');
        const maxVal = parseFloat(input.getAttribute('data-max'));
        const newVal = parseFloat(input.value || 0);
        if (newVal < 0 || newVal > maxVal) {
            hasQuantityError = true;
        } else if (newVal < maxVal) {
            itemsModificados.push({ codigo_barras: codigo, cantidad: newVal });
        }
    });

    if (hasQuantityError) {
        Swal.fire('Error de validación', 'Las cantidades ingresadas deben ser mayores o iguales a 0 y menores o iguales a las originales.', 'error');
        return;
    }

    const obsChoferText = document.getElementById('input-observaciones-chofer')?.value || '';

    // Mostrar loading mientras el servidor procesa e impacta la base
    Swal.fire({
        title: 'Confirmando entrega...',
        html: 'Enviando confirmación de entrega y procesando evidencias...',
        allowOutsideClick: false,
        didOpen: () => Swal.showLoading()
    });
    
    try {
        const response = await fetch(`${API_BASE_URL}/api/logistica/movil/entregas/escanear-qr`, {
            method: 'POST',
            headers: {
                'Authorization': `Bearer ${state.sesion.token}`,
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({ 
                uuid: foundEntrega?.supabase_pedido_id || token,
                foto_remito: base64Remito,
                foto_bulto: base64Bulto,
                latitud: latitud,
                longitud: longitud,
                notificar: notificar,
                itemsModificados: itemsModificados,
                observaciones_chofer: obsChoferText,
                entregado_a_tercero: Boolean(terceroDataLamda.entregado_a_tercero),
                receptor_nombre: terceroDataLamda.receptor_nombre || null,
                tercero_vinculo: terceroDataLamda.tercero_vinculo || null,
                tercero_referencia_lugar: terceroDataLamda.tercero_referencia_lugar || null,
                tercero_telefono: terceroDataLamda.tercero_telefono || null
            })
        });
        
        const resData = await response.json();
        Swal.close();

        // Limpiar inputs de archivo locales para evitar comportamientos extraños en siguientes fotos
        const ir = document.getElementById('input-foto-remito');
        const ib = document.getElementById('input-foto-bulto');
        if (ir) ir.value = '';
        if (ib) ib.value = '';
        
        if (resData.success) {
            // Confirmación exitosa de entrega
            await Swal.fire({
                title: '✅ Entrega Registrada',
                text: `El pedido #${resData.id_presupuesto} se ha marcado como ENTREGADO exitosamente.`,
                icon: 'success',
                timer: 2000,
                showConfirmButton: false
            });
            
            // Recargar ruta activa
            if (typeof cargarRutaActiva === 'function') {
                await cargarRutaActiva();
            }

            // 1. Verificar primero si quedan gestiones pendientes en ESTA MISMA parada física (ej: Retiro RT-*, Orden de Retiro, Sobre u otro Pedido)
            const yaMostroIntraParada = (typeof window.verificarPendientesMismaParada === 'function')
                ? await window.verificarPendientesMismaParada(resData.id_presupuesto || foundEntrega?.id_presupuesto)
                : false;

            // 2. Solo si no se disparó alerta intra-parada, verificar si el cliente tiene retiros sueltos en el Pool (fuera de esta ruta)
            const idsYaEnRuta = new Set((state.entregas || []).map(e => String(e.id_presupuesto).toUpperCase()));
            const retirosFueraDeRuta = Array.isArray(resData.retirosPendientes)
                ? resData.retirosPendientes.filter(r => !idsYaEnRuta.has(`RT-${r.id_orden}`))
                : [];

            if (!yaMostroIntraParada && retirosFueraDeRuta.length > 0) {
                const ret = retirosFueraDeRuta[0];
                const count = retirosFueraDeRuta.length;
                const detsHtml = Array.isArray(ret.detalles) && ret.detalles.length > 0
                    ? `<ul style="margin: 6px 0 0 15px; padding: 0;">${ret.detalles.map(d => `<li>${d.bultos || 1} ${escRetiroHtml(d.tipo_bulto || 'bulto')} · ${parseFloat(d.kilos)} kg — ${escRetiroHtml(d.descripcion_externa || d.codigo_articulo_informado || 'Mercadería')}</li>`).join('')}</ul>`
                    : `<div style="font-size:0.84rem; color:#92400e; margin-top:4px;">⏳ Check-in pendiente (relevar bultos en el lugar)</div>`;

                const confirmRetiro = await Swal.fire({
                    title: '⚠️ Retiro Pendiente Detectado',
                    html: `
                        <div style="text-align: left; font-size: 0.93rem;">
                            <p>El cliente <strong>${escRetiroHtml(ret.cliente_nombre)}</strong> posee <strong>${count}</strong> ticket(s) de retiro pendiente(s) en el sistema.</p>
                            <div style="background: #fffbeb; border-left: 4px solid #d97706; padding: 10px; border-radius: 6px; margin-top: 10px;">
                                <strong>Ticket #RT-${ret.id_orden}</strong><br>
                                • Fecha: ${new Date(ret.fecha_creacion).toLocaleDateString('es-AR')}
                                ${detsHtml}
                            </div>
                            <p style="margin-top: 10px;">¿Desea relevar y retirar esta mercadería ahora mismo?</p>
                        </div>
                    `,
                    icon: 'warning',
                    showCancelButton: true,
                    confirmButtonColor: '#ea580c',
                    cancelButtonColor: '#64748b',
                    confirmButtonText: '🔄 Gestionar Retiro Ahora',
                    cancelButtonText: 'Más tarde'
                });
                
                if (confirmRetiro.isConfirmed) {
                    const idOrden = ret.id_orden;
                    const mockRetiro = {
                        id_presupuesto: `RT-${idOrden}`,
                        id_orden_real: idOrden,
                        hash: ret.codigo_qr_hash,
                        cliente: { id: ret.cliente_id, nombre: ret.cliente_nombre },
                        detalles: ret.detalles || [],
                        estado_logistico: ret.estado_logistico
                    };
                    if (ret.estado_logistico === 'PENDIENTE_CLIENTE' || !ret.detalles || ret.detalles.length === 0) {
                        window.abrirContingenciaRetiro(idOrden, mockRetiro);
                    } else {
                        window.abrirValidarRetiro(idOrden, mockRetiro);
                    }
                }
            } else if (!yaMostroIntraParada && Array.isArray(resData.sobresEfectivoPendientes) && resData.sobresEfectivoPendientes.length > 0) {
                await window.verificarSobresSueltosPostEntrega(
                    resData.sobresEfectivoPendientes,
                    resData.cliente_nombre || foundEntrega?.cliente?.nombre || 'este cliente'
                );
            }
        } else {
            Swal.fire("Error al Confirmar", resData.error || "No se pudo procesar el código QR.", "error");
        }
    } catch (err) {
        Swal.close();
        console.error("Error al procesar escaneo QR:", err);
        Swal.fire("Error del Servidor", "Ocurrió un error al comunicarse con la API móvil.", "error");
    }
}

/**
 * Procesa y comprime una foto usando HTML5 Canvas
 */
function procesarImagen(file, maxDimension, colorMode) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = function (event) {
            const img = new Image();
            img.onload = function () {
                const canvas = document.createElement('canvas');
                let width = img.width;
                let height = img.height;

                // Redimensionar proporcionalmente
                if (width > height) {
                    if (width > maxDimension) {
                        height = Math.round((height * maxDimension) / width);
                        width = maxDimension;
                    }
                } else {
                    if (height > maxDimension) {
                        width = Math.round((width * maxDimension) / height);
                        height = maxDimension;
                    }
                }

                canvas.width = width;
                canvas.height = height;
                const ctx = canvas.getContext('2d');
                ctx.drawImage(img, 0, 0, width, height);

                // Escala de grises + alto contraste para remitos
                if (colorMode === 'grayscale') {
                    const imgData = ctx.getImageData(0, 0, width, height);
                    const data = imgData.data;
                    for (let i = 0; i < data.length; i += 4) {
                        const r = data[i];
                        const g = data[i + 1];
                        const b = data[i + 2];
                        // Luminancia
                        let v = 0.2126 * r + 0.7152 * g + 0.0722 * b;
                        
                        // Contraste agresivo
                        v = v > 128 ? Math.min(v * 1.2, 255) : v * 0.8;
                        
                        data[i] = v;     // R
                        data[i + 1] = v; // G
                        data[i + 2] = v; // B
                    }
                    ctx.putImageData(imgData, 0, 0);
                }

                // Compresión ligera JPEG a calidad 0.6
                const base64 = canvas.toDataURL('image/jpeg', 0.6);
                resolve(base64);
            };
            img.onerror = () => reject(new Error("Error al decodificar la imagen de la cámara."));
            img.src = event.target.result;
        };
        reader.onerror = () => reject(new Error("Error al leer el archivo de la cámara."));
        reader.readAsDataURL(file);
    });
}

function onScanFailure(error) {
    // Silenciar errores continuos de búsqueda de foco de QR
}

// =========================================================================
// Editor táctil de Pin / Ubicación para paradas de Nodos Locales (NL-*)
// =========================================================================
window.__leafletMovilPinPromise = null;
function asegurarLeafletMovilEditorPin() {
    if (window.L) return Promise.resolve(window.L);
    if (window.__leafletMovilPinPromise) return window.__leafletMovilPinPromise;
    window.__leafletMovilPinPromise = new Promise((resolve, reject) => {
        if (!document.getElementById('leaflet-movil-pin-css')) {
            const link = document.createElement('link');
            link.id = 'leaflet-movil-pin-css';
            link.rel = 'stylesheet';
            link.href = 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.css';
            document.head.appendChild(link);
        }
        const script = document.createElement('script');
        script.src = 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.js';
        script.onload = () => resolve(window.L);
        script.onerror = () => reject(new Error('No se pudo cargar el mapa Leaflet'));
        document.head.appendChild(script);
    });
    return window.__leafletMovilPinPromise;
}

window.abrirModalPinNodoLocalMovil = async function (pedidoNodoId, opts = {}) {
    const pid = Number(pedidoNodoId || 0);
    if (!pid) return;

    const ent = (Array.isArray(state.entregas) ? state.entregas : [])
        .find(e => Number(e.pedido_nodo_id || String(e.id_presupuesto || '').replace(/^NL-/i, '')) === pid) || null;
    const latIni = Number.isFinite(Number(ent?.domicilio?.latitud ?? ent?.latitud)) && Number(ent?.domicilio?.latitud ?? ent?.latitud) !== 0
        ? Number(ent?.domicilio?.latitud ?? ent?.latitud)
        : -34.9214;
    const lngIni = Number.isFinite(Number(ent?.domicilio?.longitud ?? ent?.longitud)) && Number(ent?.domicilio?.longitud ?? ent?.longitud) !== 0
        ? Number(ent?.domicilio?.longitud ?? ent?.longitud)
        : -57.9545;

    const escMob = (s) => String(s || '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

    let modal = document.getElementById('modal-pin-nl-movil');
    if (modal) modal.remove();

    modal = document.createElement('div');
    modal.id = 'modal-pin-nl-movil';
    modal.style.cssText = 'position:fixed; inset:0; z-index:10060; background:#ffffff; display:flex; flex-direction:column;';
    modal.innerHTML = `
        <div style="background:#059669; color:#ffffff; padding:12px 14px; display:flex; justify-content:space-between; align-items:center;">
            <div style="overflow:hidden;">
                <div style="font-weight:800; font-size:1rem; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">📍 Corregir pin · #${escMob(ent?.codigo_pedido || ('NL-' + pid))}</div>
                <div style="font-size:0.76rem; opacity:0.92; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">${escMob(ent?.cliente?.nombre || '')} · ${escMob(ent?.domicilio?.direccion || ent?.domicilio_direccion || '')}</div>
            </div>
            <button type="button" id="btn-cerrar-pin-nl-movil" style="background:none; border:none; color:#fff; font-size:1.6rem; cursor:pointer; padding:0 4px;">✕</button>
        </div>
        <div style="padding:10px 12px; display:flex; flex-direction:column; gap:8px; flex:1; overflow-y:auto;">
            <button type="button" id="nl-movil-btn-gps"
                style="width:100%; padding:11px; border-radius:10px; border:1px solid #bae6fd; background:#e0f2fe; color:#0369a1; font-weight:800; font-size:0.95rem; cursor:pointer;">
                🎯 Usar mi GPS actual
            </button>
            <div style="display:flex; gap:6px;">
                <input type="text" id="nl-movil-search" placeholder="Buscar calle y altura (ej: 39 667)"
                    value="${escMob(ent?.domicilio?.direccion || ent?.domicilio_direccion || '')}"
                    style="flex:1; padding:9px 10px; border:1px solid #cbd5e1; border-radius:8px; font-size:0.92rem;" />
                <button type="button" id="nl-movil-btn-search"
                    style="background:#0284c7; color:#fff; border:none; border-radius:8px; padding:9px 14px; font-weight:800; cursor:pointer;">
                    🔎
                </button>
            </div>
            <div id="nl-movil-results" style="display:none; flex-direction:column; gap:5px;"></div>
            <div style="position:relative; flex:1; min-height:240px; border-radius:12px; overflow:hidden; border:1px solid #cbd5e1; background:#f1f5f9;">
                <div id="nl-movil-map" style="width:100%; height:100%; min-height:240px;"></div>
                <div style="position:absolute; top:50%; left:50%; transform:translate(-50%, -100%); pointer-events:none; z-index:900; font-size:2.1rem; filter:drop-shadow(0 2px 4px rgba(0,0,0,0.35));">📍</div>
            </div>
            <div style="display:flex; justify-content:space-between; align-items:center; font-size:0.78rem; color:#475569;">
                <span>Mové el mapa para centrar la puerta</span>
                <code id="nl-movil-coords" style="background:#f1f5f9; padding:2px 7px; border-radius:5px; font-weight:700;">${latIni.toFixed(6)}, ${lngIni.toFixed(6)}</code>
            </div>
            <label style="display:flex; align-items:center; gap:8px; cursor:pointer; font-size:0.84rem; font-weight:700; color:#0f172a; background:#f8fafc; padding:9px 10px; border-radius:8px; border:1px solid #e2e8f0;">
                <input type="checkbox" id="nl-movil-libreta" checked style="width:17px; height:17px;" />
                <span>Actualizar también la libreta del comprador</span>
            </label>
        </div>
        <div style="padding:10px 12px max(env(safe-area-inset-bottom), 10px); border-top:1px solid #e2e8f0; background:#ffffff; display:flex; gap:8px;">
            <button type="button" id="nl-movil-cancel" style="flex:1; padding:12px; border-radius:10px; border:1px solid #cbd5e1; background:#ffffff; color:#334155; font-weight:700; font-size:0.95rem;">Cancelar</button>
            <button type="button" id="nl-movil-save" style="flex:2; padding:12px; border-radius:10px; border:none; background:#059669; color:#ffffff; font-weight:800; font-size:0.98rem;">💾 Guardar Ubicación</button>
        </div>
    `;
    document.body.appendChild(modal);

    let selLat = latIni;
    let selLng = lngIni;
    let selGpsOrigen = 'LOGISTICA_MANUAL';
    let mapInst = null;

    const cerrarModal = () => {
        try { if (mapInst) mapInst.remove(); } catch (_) {}
        modal.remove();
    };
    document.getElementById('btn-cerrar-pin-nl-movil').onclick = cerrarModal;
    document.getElementById('nl-movil-cancel').onclick = cerrarModal;

    const actualizarCoords = (la, ln, origen = null) => {
        selLat = Number(Number(la).toFixed(7));
        selLng = Number(Number(ln).toFixed(7));
        if (origen) selGpsOrigen = origen;
        const el = document.getElementById('nl-movil-coords');
        if (el) el.textContent = `${selLat.toFixed(6)}, ${selLng.toFixed(6)}`;
    };

    try {
        const L = await asegurarLeafletMovilEditorPin();
        mapInst = L.map('nl-movil-map').setView([latIni, lngIni], 16);
        L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
            attribution: '© OpenStreetMap',
            maxZoom: 19
        }).addTo(mapInst);
        mapInst.on('moveend', () => {
            const c = mapInst.getCenter();
            if (c) actualizarCoords(c.lat, c.lng);
        });
        mapInst.on('click', (e) => {
            if (e?.latlng) {
                mapInst.panTo(e.latlng);
                actualizarCoords(e.latlng.lat, e.latlng.lng, 'LOGISTICA_MANUAL');
            }
        });
        setTimeout(() => { try { mapInst.invalidateSize(); } catch (_) {} }, 120);
    } catch (errMap) {
        const mb = document.getElementById('nl-movil-map');
        if (mb) mb.innerHTML = `<div style="padding:18px; color:#b91c1c; text-align:center;">${escMob(errMap.message)}</div>`;
    }

    document.getElementById('nl-movil-btn-gps').onclick = () => {
        const btnGps = document.getElementById('nl-movil-btn-gps');
        if (!navigator.geolocation) {
            alert('GPS no disponible en este dispositivo.');
            return;
        }
        btnGps.disabled = true;
        btnGps.textContent = '⏳ Obteniendo GPS...';
        navigator.geolocation.getCurrentPosition(
            (pos) => {
                btnGps.disabled = false;
                btnGps.textContent = '🎯 Usar mi GPS actual';
                const la = pos.coords.latitude;
                const ln = pos.coords.longitude;
                if (mapInst) mapInst.setView([la, ln], 17);
                actualizarCoords(la, ln, 'CHOFER_GPS');
            },
            (err) => {
                btnGps.disabled = false;
                btnGps.textContent = '🎯 Usar mi GPS actual';
                alert('No se pudo obtener GPS: ' + err.message);
            },
            { enableHighAccuracy: true, timeout: 8000, maximumAge: 0 }
        );
    };

    const buscarMovil = async () => {
        const q = String(document.getElementById('nl-movil-search')?.value || '').trim();
        const resBox = document.getElementById('nl-movil-results');
        const btnS = document.getElementById('nl-movil-btn-search');
        if (q.length < 3) return;
        btnS.disabled = true;
        try {
            const resp = await fetch(`${API_BASE_URL}/api/logistica/movil/geocodificar-ar?q=${encodeURIComponent(q)}&partido=La%20Plata`, {
                headers: { 'Authorization': `Bearer ${state.sesion.token}` }
            });
            const data = await resp.json();
            const lista = Array.isArray(data?.resultados) ? data.resultados : [];
            if (lista.length === 0) {
                resBox.style.display = 'flex';
                resBox.innerHTML = '<div style="font-size:0.78rem; color:#b45309;">Sin coincidencias. Mové el mapa manualmente.</div>';
                return;
            }
            const first = lista[0];
            if (mapInst) mapInst.setView([Number(first.lat), Number(first.lng)], 17);
            actualizarCoords(first.lat, first.lng, 'LOGISTICA_MANUAL');
            resBox.style.display = 'flex';
            resBox.innerHTML = lista.slice(0, 3).map((it, idx) => `
                <button type="button" data-idx="${idx}" class="nl-mov-geo-opt"
                    style="text-align:left; padding:7px 10px; border-radius:8px; border:1px solid #bae6fd; background:#f0f9ff; color:#0c4a6e; font-size:0.8rem; font-weight:700;">
                    📍 ${escMob(it.display_name)}
                </button>
            `).join('');
            resBox.querySelectorAll('.nl-mov-geo-opt').forEach((b) => {
                b.onclick = () => {
                    const ch = lista[Number(b.dataset.idx)];
                    if (!ch) return;
                    if (mapInst) mapInst.setView([Number(ch.lat), Number(ch.lng)], 17);
                    actualizarCoords(ch.lat, ch.lng, 'LOGISTICA_MANUAL');
                };
            });
        } catch (errS) {
            resBox.style.display = 'flex';
            resBox.innerHTML = `<div style="font-size:0.78rem; color:#b91c1c;">${escMob(errS.message)}</div>`;
        } finally {
            btnS.disabled = false;
        }
    };

    document.getElementById('nl-movil-btn-search').onclick = buscarMovil;
    document.getElementById('nl-movil-search').addEventListener('keydown', (e) => {
        if (e.key === 'Enter') { e.preventDefault(); buscarMovil(); }
    });

    document.getElementById('nl-movil-save').onclick = async () => {
        const btnSave = document.getElementById('nl-movil-save');
        btnSave.disabled = true;
        btnSave.textContent = 'Guardando...';
        try {
            const resp = await fetch(`${API_BASE_URL}/api/logistica/movil/rutas/nodo-local/${pid}/ubicacion`, {
                method: 'PUT',
                headers: {
                    'Authorization': `Bearer ${state.sesion.token}`,
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify({
                    latitud: selLat,
                    longitud: selLng,
                    gps_origen: selGpsOrigen,
                    actualizar_libreta_vecino: Boolean(document.getElementById('nl-movil-libreta')?.checked)
                })
            });
            const data = await resp.json();
            if (!resp.ok || !data.success) {
                throw new Error(data.error || 'No se pudo guardar ubicación');
            }
            const paradaUpd = data.parada;
            if (paradaUpd && Array.isArray(state.entregas)) {
                state.entregas.forEach((e) => {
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
            }
            cerrarModal();
            renderizarEntregas();
            if (opts.desdeAcomodar && typeof window.sincronizarParadaNodoLocalEnAcomodar === 'function') {
                window.sincronizarParadaNodoLocalEnAcomodar(paradaUpd);
            }
        } catch (errSave) {
            btnSave.disabled = false;
            btnSave.textContent = '💾 Guardar Ubicación';
            alert('Error al guardar pin: ' + errSave.message);
        }
    };
};

