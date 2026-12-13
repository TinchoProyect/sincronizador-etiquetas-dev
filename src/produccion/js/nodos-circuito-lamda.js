/**
 * ============================================================================
 * INTEGRACIÓN EN ÁRBOL DE NODOS BARRIALES EN EL CIRCUITO TRADICIONAL DE LAMDA
 * ============================================================================
 * Sin paneles paralelos ni salto de ventanas: toda la validación, impresión
 * de remito, etiquetas térmicas Zebra por vecino, QR Maestro de Canasto y
 * chequeo operan directamente dentro de los acordeones habituales de
 * produccion.html (1. Imprimir -> 2. Armar Pedido -> 3. Pedido Listo -> 4. Retira).
 */

(function () {
    let estadoCircuitoNodos = {
        canastos: [],
        resumen_deposito: null,
        pedidos_aguardando_pago_reales: [],
        pedidos_aguardando_pago_simulacion: []
    };

    function fmtMoneda(val) {
        return '$' + Math.round(Number(val || 0)).toLocaleString('es-AR');
    }

    function escHtml(v) {
        return String(v ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    let panelRealesRetenidosAbierto = false;
    let panelEnsayosAbierto = false;

    function renderizarFranjaRealesRetenidosNodosLamda() {
        const contSec = document.getElementById('pedidos-imprimir-section');
        if (!contSec || !contSec.parentNode) return;
        const anchorNode = contSec.closest('.pedidos-por-cliente-section') || contSec;
        const parentHost = anchorNode.parentNode;
        if (!parentHost) return;
        const pedidosReales = Array.isArray(estadoCircuitoNodos.pedidos_aguardando_pago_reales)
            ? estadoCircuitoNodos.pedidos_aguardando_pago_reales
            : [];

        let hostWrap = document.getElementById('nodos-reales-retenidos-host-wrap');
        if (pedidosReales.length === 0) {
            if (hostWrap && hostWrap.parentNode) hostWrap.parentNode.removeChild(hostWrap);
            panelRealesRetenidosAbierto = false;
            return;
        }
        if (!hostWrap) {
            hostWrap = document.createElement('div');
            hostWrap.id = 'nodos-reales-retenidos-host-wrap';
            hostWrap.style.cssText = 'margin: 0 0 10px 0;';
            const ensayosWrap = document.getElementById('nodos-ensayos-host-wrap');
            parentHost.insertBefore(hostWrap, ensayosWrap || anchorNode);
        }

        const listaHtml = pedidosReales.map(p => {
            const itemsTxt = (p.items || []).slice(0, 4).map(it =>
                `<strong>${Number(it.cantidad || 1)}x</strong> [${escHtml(it.sku_nodo || 'S/C')}] ${escHtml(it.nombre_oficial_lamda || it.nombre_publico || '')}`
            ).join(' · ');
            const pagInfo = Number(p.monto_declarado_cliente || 0) > 0
                ? '<span style="color:#1d4ed8; font-weight:800;">🔔 Transferencia informada</span>'
                : '<span style="color:#92400e; font-weight:800;">⏳ Pendiente de transferencia</span>';
            return `
                <div data-testid="card-real-retenido-${p.id}" style="background:#ffffff; border:1px solid #cbd5e1; border-left:4px solid #7c3aed; border-radius:8px; padding:8px 10px; display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap;">
                    <div style="min-width:220px; flex:1;">
                        <div style="font-size:12.5px; font-weight:900; color:#0f172a;">
                            #${escHtml(p.codigo_pedido)} · ${escHtml(p.nombre_marca)} · 👤 ${escHtml(p.vecino_nombre)} (${fmtMoneda(p.total_vecino)})
                        </div>
                        <div style="font-size:11.5px; color:#475569; margin-top:2px;">${pagInfo}${p.fecha_entrega_label ? ` · Ventana: ${escHtml(p.fecha_entrega_label)}` : ''}</div>
                        ${itemsTxt ? `<div style="font-size:11px; color:#334155; margin-top:3px;">${itemsTxt}</div>` : ''}
                    </div>
                    <a href="/liquidacion-nodos" target="_blank" rel="noopener"
                        style="background:#6d28d9; color:#ffffff; text-decoration:none; border-radius:6px; padding:6px 10px; font-size:11.5px; font-weight:800;">
                        💳 Conciliar en Liquidación →
                    </a>
                </div>
            `;
        }).join('');

        hostWrap.innerHTML = `
            <div style="display:flex; align-items:center; justify-content:space-between; gap:10px; flex-wrap:wrap; background:#f5f3ff; border:1.5px solid #c4b5fd; border-radius:10px; padding:7px 12px;">
                <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
                    <button type="button" id="btn-toggle-reales-retenidos-nodos" data-testid="btn-toggle-reales-retenidos-nodos"
                        onclick="window.togglePanelRealesRetenidosNodos()"
                        style="background:${panelRealesRetenidosAbierto ? '#6d28d9' : '#ede9fe'}; color:${panelRealesRetenidosAbierto ? '#ffffff' : '#5b21b6'}; border:1.5px solid #a78bfa; border-radius:8px; padding:5px 11px; font-size:12px; font-weight:900; cursor:pointer;">
                        🏪 Nodos: ${pedidosReales.length} pedido(s) esperando acreditación bancaria ${panelRealesRetenidosAbierto ? '▼' : '▶'}
                    </button>
                    <span style="font-size:11.5px; color:#5b21b6; font-weight:700;">
                        Aún no ingresan a Pizarra ni stock hasta conciliarse el pago
                    </span>
                </div>
                <div style="display:flex; gap:10px; align-items:center;">
                    <a href="/liquidacion-nodos" target="_blank" rel="noopener" style="font-size:11.5px; font-weight:800; color:#5b21b6; text-decoration:underline;">Liquidación →</a>
                    <a href="/deposito-nodos" target="_blank" rel="noopener" style="font-size:11.5px; font-weight:800; color:#5b21b6; text-decoration:underline;">Mesa de Armado →</a>
                </div>
            </div>
            <div id="panel-reales-retenidos-nodos-lamda" data-testid="panel-reales-retenidos-nodos-lamda"
                style="display:${panelRealesRetenidosAbierto ? 'flex' : 'none'}; flex-direction:column; gap:7px; margin-top:7px; padding:10px; border-radius:10px; border:1px solid #c4b5fd; background:#faf5ff;">
                ${listaHtml}
            </div>
        `;
    }

    window.togglePanelRealesRetenidosNodos = function () {
        panelRealesRetenidosAbierto = !panelRealesRetenidosAbierto;
        renderizarFranjaRealesRetenidosNodosLamda();
    };

    function resolverEtapaCanastoUi(c = {}) {
        const raw = String(c.secuencia_efectiva_lamda || c.presup_secuencia || '').trim();
        if (raw) return raw;
        if (String(c.estado_canasto || '').toUpperCase() === 'ENTREGADO_AL_GESTOR') return 'Entregado';
        const maxHito = (c.pedidos_vecinos || []).reduce((mx, p) => Math.max(mx, Number(p.hito_tracking_actual || 1)), 1);
        if (maxHito >= 4) return 'Entregado';
        if (maxHito >= 3) return c.modulos_activos?.abastecimiento_modo === 'camioneta_lamda' ? 'Pedido_Listo' : 'Retira_Deposito';
        if (maxHito === 2 || String(c.estado_canasto || '').toUpperCase() === 'ARMANDO') return 'Armar_Pedido';
        return 'Imprimir';
    }

    function renderizarCarrilEnsayosNodosLamda() {
        const contSec = document.getElementById('pedidos-imprimir-section');
        if (!contSec || !contSec.parentNode) return;
        const anchorNode = contSec.closest('.pedidos-por-cliente-section') || contSec;
        const parentHost = anchorNode.parentNode;
        if (!parentHost) return;
        const canastosSim = (estadoCircuitoNodos.canastos || []).filter(c => Boolean(c.es_simulacion));
        const pedidosSimRetenidos = Array.isArray(estadoCircuitoNodos.pedidos_aguardando_pago_simulacion)
            ? estadoCircuitoNodos.pedidos_aguardando_pago_simulacion
            : [];

        let hostWrap = document.getElementById('nodos-ensayos-host-wrap');
        if (canastosSim.length === 0 && pedidosSimRetenidos.length === 0) {
            if (hostWrap && hostWrap.parentNode) hostWrap.parentNode.removeChild(hostWrap);
            panelEnsayosAbierto = false;
            return;
        }
        if (!hostWrap) {
            hostWrap = document.createElement('div');
            hostWrap.id = 'nodos-ensayos-host-wrap';
            hostWrap.style.cssText = 'margin: 0 0 14px 0;';
            parentHost.insertBefore(hostWrap, anchorNode);
        }

        // Agrupación opcional por nodo para aprobación en lote cuando hay >= 2 retenidos
        const simPorNodo = new Map();
        pedidosSimRetenidos.forEach(p => {
            const nid = Number(p.nodo_id || 0);
            if (!simPorNodo.has(nid)) simPorNodo.set(nid, { nombre_marca: p.nombre_marca || 'Nodo', ids: [] });
            simPorNodo.get(nid).ids.push(Number(p.id));
        });
        const loteBtnsHtml = Array.from(simPorNodo.entries())
            .filter(([, g]) => g.ids.length >= 2)
            .map(([nid, g]) => `
                <button type="button" data-testid="btn-sim-aprobar-todos-nodo-${nid}"
                    onclick='window.aprobarPagosSimuladosLoteDesdeProduccion(${JSON.stringify(g.ids)})'
                    style="background:#b45309; color:#ffffff; border:1px solid #92400e; border-radius:6px; padding:4px 8px; font-size:11px; font-weight:800; cursor:pointer; width:100%; margin-bottom:7px;">
                    ⚡ Aprobar todos (${g.ids.length}) de ${escHtml(g.nombre_marca)} → Canasto
                </button>
            `).join('');

        const col0CardsHtml = pedidosSimRetenidos.map(p => {
            const gpsTxt = (p.latitud != null && p.longitud != null) ? '📍 GPS OK' : '⚠️ Sin GPS';
            const estadoPagoTxt = Number(p.monto_declarado_cliente || 0) > 0 ? '🔔 Pago informado' : '⏳ Pendiente de pago';
            const itemsHtml = (p.items || []).slice(0, 5).map(m =>
                `<div style="font-size:11.5px; color:#334155;">• <strong>${Number(m.cantidad || 1)}x</strong> [${escHtml(m.sku_nodo || 'S/C')}] ${escHtml(m.nombre_oficial_lamda || m.nombre_publico || '')}</div>`
            ).join('') + ((p.items || []).length > 5 ? `<div style="font-size:11px; color:#64748b;">+ ${(p.items || []).length - 5} más...</div>` : '');
            return `
                <div data-testid="card-sim-retenido-${p.id}" style="background:#ffffff; border:1.5px solid #c084fc; border-radius:8px; padding:9px; margin-bottom:8px; box-shadow:0 2px 6px rgba(147,51,234,0.1);">
                    <div style="display:flex; justify-content:space-between; align-items:center; gap:6px; flex-wrap:wrap; margin-bottom:4px;">
                        <strong style="font-size:12.5px; color:#6b21a8;">🧪 #${escHtml(p.codigo_pedido)}</strong>
                        <span style="font-size:10.5px; font-weight:800; padding:2px 6px; border-radius:99px; background:#fef3c7; color:#78350f; border:1px solid #f59e0b;">SIMULACIÓN</span>
                    </div>
                    <div style="font-size:12px; font-weight:800; color:#0f172a;">${escHtml(p.nombre_marca)} · 👤 ${escHtml(p.vecino_nombre)}</div>
                    <div style="font-size:11px; color:#475569; margin:3px 0 6px;">
                        ${fmtMoneda(p.total_vecino)} · ${escHtml(p.modalidad_entrega === 'ENVIO_BARRIAL' ? 'Envío barrial' : 'Retira nodo')} · ${gpsTxt} · ${estadoPagoTxt}
                    </div>
                    <div style="background:#f8fafc; border:1px solid #e2e8f0; border-radius:6px; padding:6px 8px; margin-bottom:8px;">
                        ${itemsHtml || '<span style="font-size:11px; color:#64748b;">Sin ítems cargados</span>'}
                    </div>
                    <button type="button" data-testid="btn-sim-aprobar-pago-${p.id}" onclick="window.aprobarPagoSimuladoDesdeProduccion(${Number(p.id)})"
                        style="background:#7c3aed; color:#ffffff; border:none; border-radius:6px; padding:6px 10px; font-size:11.5px; font-weight:800; cursor:pointer; width:100%;">
                        🧪 Aprobar pago simulado → Canasto
                    </button>
                </div>
            `;
        }).join('');

        const col0Html = `
            <div data-testid="col-sim-etapa-0" style="background:#faf5ff; border:1.5px dashed #a855f7; border-radius:10px; padding:10px; min-width:250px; flex:1;">
                <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:8px;">
                    <span style="font-size:12.5px; font-weight:900; color:#581c87;">0. Aguardando Pago Simulado</span>
                    <span style="font-size:11px; font-weight:800; padding:2px 7px; border-radius:99px; background:#f3e8ff; color:#6b21a8;">${pedidosSimRetenidos.length}</span>
                </div>
                ${loteBtnsHtml}
                ${col0CardsHtml || '<div style="font-size:11.5px; color:#6b21a8; opacity:0.75; text-align:center; padding:12px 4px;">Sin pedidos simulados retenidos</div>'}
            </div>
        `;

        const etapasDef = [
            { key: 'Imprimir', titulo: '1. Imprimir Remito', badgeBg: '#fef3c7', badgeColor: '#92400e', match: (s) => s === 'Imprimir' || !s },
            { key: 'Armar_Pedido', titulo: '2. Armar Pedido', badgeBg: '#dbeafe', badgeColor: '#1e40af', match: (s) => s === 'Armar_Pedido' },
            { key: 'Pedido_Listo', titulo: '3. Listo / Retira Depósito', badgeBg: '#e0e7ff', badgeColor: '#3730a3', match: (s) => s === 'Pedido_Listo' || s === 'Retira_Deposito' },
            { key: 'Entregado', titulo: '4. Entregado al Gestor (Hito 4)', badgeBg: '#dcfce7', badgeColor: '#166534', match: (s) => s === 'Entregado' }
        ];

        const columnasHtml = etapasDef.map(et => {
            const lista = canastosSim.filter(c => et.match(resolverEtapaCanastoUi(c)));
            const cardsHtml = lista.map(c => {
                const etapaCur = resolverEtapaCanastoUi(c);
                const peds = c.pedidos_vecinos || [];
                const gpsOk = peds.filter(p => p.latitud != null && p.longitud != null).length;
                const consHtml = (c.consolidado_mercaderia || []).slice(0, 6).map(m =>
                    `<div style="font-size:11.5px; color:#334155;">• <strong>${m.bolsas_totales || 0}x</strong> [${m.sku || 'S/C'}] ${m.nombre_oficial || ''}</div>`
                ).join('') + ((c.consolidado_mercaderia || []).length > 6 ? `<div style="font-size:11px; color:#64748b;">+ ${(c.consolidado_mercaderia || []).length - 6} más...</div>` : '');

                let accionBtn = '';
                if (etapaCur === 'Imprimir' || !etapaCur) {
                    accionBtn = `<button type="button" data-testid="btn-sim-etapa-armar-${c.id}" onclick="window.cambiarEtapaCanastoLamda('${c.codigo_canasto}', 'ARMAR_CHEQUEO')" style="background:#2563eb; color:#fff; border:none; border-radius:6px; padding:6px 10px; font-size:11.5px; font-weight:800; cursor:pointer;">▶️ Pasar a Armar</button>`;
                } else if (etapaCur === 'Armar_Pedido') {
                    accionBtn = `<button type="button" data-testid="btn-sim-etapa-listo-${c.id}" onclick="window.cambiarEtapaCanastoLamda('${c.codigo_canasto}', 'PEDIDO_LISTO_REPARTO')" style="background:#4f46e5; color:#fff; border:none; border-radius:6px; padding:6px 10px; font-size:11.5px; font-weight:800; cursor:pointer;">📦 Armar Bolsas + Listo</button>`;
                } else if (etapaCur === 'Pedido_Listo' || etapaCur === 'Retira_Deposito') {
                    accionBtn = `<button type="button" data-testid="btn-sim-etapa-entregar-${c.id}" onclick="window.cambiarEtapaCanastoLamda('${c.codigo_canasto}', 'ENTREGADO_GESTOR')" style="background:#16a34a; color:#fff; border:none; border-radius:6px; padding:6px 10px; font-size:11.5px; font-weight:800; cursor:pointer;">📲 Entregar al Gestor (Hito 4)</button>`;
                } else {
                    accionBtn = `<button type="button" data-testid="btn-sim-etapa-reimprimir-${c.id}" onclick="window.cambiarEtapaCanastoLamda('${c.codigo_canasto}', 'IMPRIMIR_CON_FALTANTES')" style="background:#64748b; color:#fff; border:none; border-radius:6px; padding:6px 10px; font-size:11.5px; font-weight:800; cursor:pointer;">↩️ Volver a Imprimir</button>`;
                }

                return `
                    <div data-testid="card-sim-canasto-${c.codigo_canasto}" style="background:#ffffff; border:1.5px solid #f59e0b; border-radius:8px; padding:10px; margin-bottom:8px; box-shadow:0 2px 6px rgba(245,158,11,0.12);">
                        <div style="display:flex; justify-content:space-between; align-items:center; gap:6px; flex-wrap:wrap; margin-bottom:4px;">
                            <strong style="font-size:12.5px; color:#92400e;">🧪 ${c.codigo_canasto}</strong>
                            <span style="font-size:10.5px; font-weight:800; padding:2px 6px; border-radius:99px; background:#fef3c7; color:#78350f; border:1px solid #f59e0b;">SIMULACIÓN</span>
                        </div>
                        <div style="font-size:12px; font-weight:800; color:#0f172a;">${c.nombre_marca} · ${c.gestor_nombre || '-'}</div>
                        <div style="font-size:11px; color:#475569; margin:3px 0 6px;">
                            ${c.total_bolsas || 0} bolsas · ${Number(c.total_kilos_lote || 0)} kg · 📍 GPS ${gpsOk}/${peds.length}
                        </div>
                        <div style="background:#f8fafc; border:1px solid #e2e8f0; border-radius:6px; padding:6px 8px; margin-bottom:8px;">
                            ${consHtml || '<span style="font-size:11px; color:#64748b;">Sin artículos cargados</span>'}
                        </div>
                        <div style="display:flex; gap:6px; flex-wrap:wrap;">
                            ${accionBtn}
                            <button type="button" data-testid="btn-sim-etiquetas-${c.id}" onclick="window.abrirModalBolsasCanastoLamda('${c.codigo_canasto}')"
                                style="background:#fffbeb; color:#92400e; border:1px solid #f59e0b; border-radius:6px; padding:5px 9px; font-size:11.5px; font-weight:700; cursor:pointer;">
                                👁️ Ver Bolsas / Etiquetas
                            </button>
                            <button type="button" data-testid="btn-sim-qrmaestro-${c.id}" onclick="window.verQrMaestroCanastoDesdeProduccion(${c.id})"
                                style="background:#0f172a; color:#fcd34d; border:1px solid #334155; border-radius:6px; padding:5px 9px; font-size:11.5px; font-weight:700; cursor:pointer;">
                                👁️ QR Maestro (Sim)
                            </button>
                        </div>
                    </div>
                `;
            }).join('');

            return `
                <div style="background:#fffbeb; border:1px dashed #f59e0b; border-radius:10px; padding:10px; min-width:250px; flex:1;">
                    <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:8px;">
                        <span style="font-size:12.5px; font-weight:900; color:#78350f;">${et.titulo}</span>
                        <span style="font-size:11px; font-weight:800; padding:2px 7px; border-radius:99px; background:${et.badgeBg}; color:${et.badgeColor};">${lista.length}</span>
                    </div>
                    ${cardsHtml || '<div style="font-size:11.5px; color:#92400e; opacity:0.75; text-align:center; padding:12px 4px;">Sin canastos en esta etapa</div>'}
                </div>
            `;
        }).join('');

        const resumenToggleTxt = `🧪 Ensayos de Nodos (${pedidosSimRetenidos.length} por pagar · ${canastosSim.length} canastos) ${panelEnsayosAbierto ? '▼' : '▶'}`;
        hostWrap.innerHTML = `
            <div style="display:flex; align-items:center; justify-content:space-between; gap:10px; flex-wrap:wrap; background:#fffbeb; border:1.5px solid #f59e0b; border-radius:10px; padding:8px 12px;">
                <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
                    <button type="button" id="btn-toggle-ensayos-nodos-lamda" data-testid="btn-toggle-ensayos-nodos-lamda"
                        onclick="window.togglePanelEnsayosNodosLamda()"
                        style="background:${panelEnsayosAbierto ? '#b45309' : '#fef3c7'}; color:${panelEnsayosAbierto ? '#ffffff' : '#92400e'}; border:1.5px solid #f59e0b; border-radius:8px; padding:6px 12px; font-size:12.5px; font-weight:900; cursor:pointer;">
                        ${resumenToggleTxt}
                    </button>
                    <span style="font-size:12px; color:#78350f; font-weight:700;">
                        Carril aislado de entrenamiento (0% Presupuestos · 0% Stock · 0% AFIP · 0% Zebra física)
                    </span>
                </div>
                <a href="/deposito-nodos" target="_blank" rel="noopener" style="font-size:12px; font-weight:800; color:#92400e; text-decoration:underline;">
                    Abrir /deposito-nodos →
                </a>
            </div>
            <div id="panel-ensayos-nodos-lamda" data-testid="panel-ensayos-nodos-lamda"
                style="display:${panelEnsayosAbierto ? 'block' : 'none'}; margin-top:8px; padding:12px; border-radius:12px; border:2px dashed #f59e0b; background:repeating-linear-gradient(135deg, #fffbeb, #fffbeb 14px, #fef3c7 14px, #fef3c7 28px);">
                <div style="font-size:12.5px; font-weight:900; color:#78350f; margin-bottom:10px;">
                    🧪 CARRILES DE SIMULACIÓN DE NODOS — Aprobá pagos simulados y avanzá el lote de prueba sin afectar producción ni stock real
                </div>
                <div style="display:flex; gap:10px; flex-wrap:wrap; align-items:stretch;">
                    ${col0Html}
                    ${columnasHtml}
                </div>
            </div>
        `;
    }

    window.togglePanelEnsayosNodosLamda = function () {
        panelEnsayosAbierto = !panelEnsayosAbierto;
        renderizarCarrilEnsayosNodosLamda();
    };

    window.aprobarPagoSimuladoDesdeProduccion = async function (pedidoId) {
        try {
            const res = await fetch(`/api/produccion/nodos/simulacion/pedidos/${Number(pedidoId)}/accion`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ accion: 'APROBAR_PAGO_SIMULADO', actor: 'Producción LAMDA' })
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok || !data?.ok) {
                throw new Error(data?.error || 'No se pudo aprobar el pago simulado');
            }
            panelEnsayosAbierto = true;
            await cargarEstadoCircuitoNodos();
        } catch (err) {
            alert('Error: ' + err.message);
        }
    };

    window.aprobarPagosSimuladosLoteDesdeProduccion = async function (pedidoIds = []) {
        const ids = Array.isArray(pedidoIds) ? pedidoIds.map(Number).filter(n => n > 0) : [];
        if (ids.length === 0) return;
        try {
            for (const pid of ids) {
                const res = await fetch(`/api/produccion/nodos/simulacion/pedidos/${pid}/accion`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ accion: 'APROBAR_PAGO_SIMULADO', actor: 'Producción LAMDA' })
                });
                const data = await res.json().catch(() => ({}));
                if (!res.ok || !data?.ok) {
                    throw new Error(data?.error || `No se pudo aprobar pedido simulado #${pid}`);
                }
            }
            panelEnsayosAbierto = true;
            await cargarEstadoCircuitoNodos();
        } catch (err) {
            alert('Error: ' + err.message);
        }
    };

    async function cargarEstadoCircuitoNodos() {
        try {
            // Eliminar cualquier banner superior paralelo residual si existiera en caché DOM
            const oldPanel = document.getElementById('panel-circuito-nodos-lamda');
            if (oldPanel && oldPanel.parentNode) {
                oldPanel.parentNode.removeChild(oldPanel);
            }

            const res = await fetch('/api/produccion/nodos/circuito-lamda/estado');
            const data = await res.json();
            if (data && data.ok) {
                estadoCircuitoNodos = data;
                renderizarFranjaRealesRetenidosNodosLamda();
                renderizarCarrilEnsayosNodosLamda();
            }
        } catch (err) {
            console.warn('⚠️ [NodosCircuito] No se pudo cargar el estado de Nodos:', err.message);
        }
    }

    window.irABandejaCanastoLamda = function (seccionId, contenedorId, clienteId) {
        if (typeof window.forzarExpandirSeccion === 'function') {
            window.forzarExpandirSeccion(seccionId);
        }
        setTimeout(() => {
            if (typeof window.abrirAcordeonEnSeccion === 'function') {
                window.abrirAcordeonEnSeccion(clienteId, contenedorId);
            }
            const cont = document.getElementById(seccionId);
            if (cont) cont.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }, 250);
    };

    window.enfocarCanastoDesdeHash = async function () {
        const hash = String(window.location.hash || '');
        if (!hash.includes('canasto=')) return;
        const params = new URLSearchParams(hash.replace(/^#/, ''));
        const codigoCanasto = params.get('canasto');
        if (!codigoCanasto) return;

        await cargarEstadoCircuitoNodos();
        const canasto = (estadoCircuitoNodos.canastos || []).find(
            c => String(c.codigo_canasto || '').toUpperCase() === String(codigoCanasto).toUpperCase()
        );
        if (!canasto) return;

        const clienteIdNum = Number(canasto.cliente_id_logistica || (9000 + Number(canasto.nodo_id)));
        const sec = String(canasto.presup_secuencia || canasto.secuencia_operativa_lamda || 'Imprimir').trim();
        let seccionId = 'pedidos-imprimir-section';
        let contenedorId = 'pedidos-imprimir';
        if (sec === 'Armar_Pedido') {
            seccionId = 'pedidos-armar-section';
            contenedorId = 'pedidos-armar';
        } else if (sec === 'Pedido_Listo') {
            seccionId = 'pedidos-listo-section';
            contenedorId = 'pedidos-listo';
        } else if (sec === 'Retira_Deposito') {
            seccionId = 'pedidos-retira-section';
            contenedorId = 'pedidos-retira';
        }

        setTimeout(() => {
            window.irABandejaCanastoLamda(seccionId, contenedorId, clienteIdNum);
        }, 450);
    };

    window.cambiarEtapaCanastoLamda = async function (codigoCanasto, nuevaEtapa) {
        try {
            const res = await fetch(`/api/produccion/nodos/circuito-lamda/canastos/${encodeURIComponent(codigoCanasto)}/etapa`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ etapa: nuevaEtapa })
            });
            const data = await res.json();
            if (!res.ok || !data.ok) {
                throw new Error(data.error || 'No se pudo actualizar la etapa del Canasto');
            }

            estadoCircuitoNodos = data;
            renderizarFranjaRealesRetenidosNodosLamda();
            renderizarCarrilEnsayosNodosLamda();

            if (typeof window.cargarPedidosPorCliente === 'function') {
                await window.cargarPedidosPorCliente();
            }
            if (typeof window.cargarPedidosArticulos === 'function') {
                await window.cargarPedidosArticulos();
            }
            if (typeof window.actualizarResumenFaltantes === 'function') {
                window.actualizarResumenFaltantes();
            }
        } catch (err) {
            alert('Error: ' + err.message);
        }
    };

    function imprimirImagenEtiquetaEnNavegador(titulo, previewDataUrl) {
        if (!previewDataUrl) return;
        const iframeId = 'iframe-impresion-etiqueta-nodo';
        let iframe = document.getElementById(iframeId);
        if (iframe && iframe.parentNode) iframe.parentNode.removeChild(iframe);

        iframe = document.createElement('iframe');
        iframe.id = iframeId;
        iframe.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;';
        document.body.appendChild(iframe);

        const doc = iframe.contentWindow.document;
        doc.open();
        doc.write(`<!DOCTYPE html><html><head><title>${titulo}</title>
            <style>
                @page { margin: 4mm; }
                body { margin: 0; display: flex; justify-content: center; align-items: center; font-family: sans-serif; }
                img { max-width: 100%; height: auto; }
            </style></head>
            <body><img src="${previewDataUrl}" onload="setTimeout(function(){ window.focus(); window.print(); }, 120);" /></body></html>`);
        doc.close();
    }

    function mostrarPreviewEtiquetaZebraSwal(titulo, previewDataUrl, zplCode, onBack, opciones = {}) {
        const esSim = Boolean(opciones.esSimulacion) || /\bSIM-(NB|CAN|LIQ)-/i.test(String(titulo || '')) || /\bSIM-(NB|CAN|LIQ)-/i.test(String(zplCode || ''));
        window.__ultimaEtiquetaPreviewNodo = { titulo, previewDataUrl, zplCode, esSimulacion: esSim };
        Swal.fire({
            title: `${esSim ? '🧪 Vista Previa (Simulación) — ' : '🖨️ '}${titulo}`,
            width: '760px',
            html: `
                <div style="text-align: center;">
                    ${esSim ? `
                        <div data-testid="banner-preview-etiqueta-simulacion" style="background: #fef3c7; border: 1.5px solid #f59e0b; color: #92400e; font-size: 12px; font-weight: 900; padding: 8px 12px; border-radius: 8px; margin-bottom: 10px;">
                            🧪 SIMULACIÓN — Impresión Zebra física bloqueada (solo vista previa en pantalla)
                        </div>
                    ` : ''}
                    <div style="position: relative; background: #f1f5f9; padding: 12px; border-radius: 8px; border: 1px solid #cbd5e1; margin-bottom: 10px;">
                        <img src="${previewDataUrl}" alt="Preview Etiqueta Zebra" style="max-width: 100%; height: auto; border-radius: 4px; box-shadow: 0 2px 8px rgba(0,0,0,0.12);" />
                        ${esSim ? `
                            <div style="position:absolute; inset:0; display:flex; align-items:center; justify-content:center; pointer-events:none;">
                                <span style="transform:rotate(-16deg); background:rgba(217,119,6,0.88); color:#ffffff; border:2px solid #fef3c7; padding:6px 16px; border-radius:8px; font-size:15px; font-weight:900; letter-spacing:0.06em; box-shadow:0 4px 12px rgba(0,0,0,0.2);">
                                    🧪 SIMULACIÓN · SIN ZEBRA
                                </span>
                            </div>
                        ` : ''}
                    </div>
                    <div style="display: flex; gap: 8px; justify-content: center; flex-wrap: wrap; margin-bottom: 10px;">
                        ${esSim ? '' : `
                            <button type="button" onclick="window.__imprimirUltimaEtiquetaPreviewNodo()"
                                style="background: #0f172a; color: #fff; border: none; border-radius: 6px; padding: 8px 16px; font-size: 13px; font-weight: 700; cursor: pointer;">
                                🖨️ Imprimir Etiqueta Ahora (Zebra ZPL)
                            </button>
                        `}
                        <button type="button" onclick="window.__imprimirImagenRespaldoNavegadorNodo()"
                            style="background: #e2e8f0; color: #334155; border: 1px solid #cbd5e1; border-radius: 6px; padding: 8px 12px; font-size: 12px; font-weight: 700; cursor: pointer;">
                            🖼️ ${esSim ? 'Vista imprimible navegador (Simulación)' : 'Imprimir imagen (respaldo navegador)'}
                        </button>
                    </div>
                    <details style="text-align: left; font-size: 12px; color: #475569;">
                        <summary style="cursor: pointer; font-weight: 700;">Ver código térmico ZPL II generado</summary>
                        <pre style="background: #0f172a; color: #e2e8f0; padding: 10px; border-radius: 6px; max-height: 150px; overflow-y: auto; font-size: 11px; margin-top: 6px;">${(zplCode || '').replace(/</g, '&lt;')}</pre>
                    </details>
                </div>
            `,
            confirmButtonColor: '#16a34a',
            confirmButtonText: onBack ? '⬅️ Volver al Canasto' : 'Cerrar'
        }).then(() => {
            if (typeof onBack === 'function') onBack();
        });
    }

    window.__imprimirImagenRespaldoNavegadorNodo = function () {
        const info = window.__ultimaEtiquetaPreviewNodo;
        if (info && info.previewDataUrl) {
            imprimirImagenEtiquetaEnNavegador(info.titulo || 'Etiqueta Zebra Nodo', info.previewDataUrl);
        }
    };

    window.__imprimirUltimaEtiquetaPreviewNodo = async function () {
        const info = window.__ultimaEtiquetaPreviewNodo;
        if (!info || !info.zplCode) {
            alert('No hay código ZPL disponible para imprimir.');
            return;
        }
        try {
            const res = await fetch('/api/produccion/nodos/deposito/imprimir-zpl', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    zpl: info.zplCode,
                    tipo_etiqueta: 'ETIQUETA_NODO_PRODUCCION',
                    descripcion: info.titulo || 'Etiqueta Zebra Nodo'
                })
            });
            const data = await res.json();
            if (!res.ok || !data.ok) {
                throw new Error(data.error || 'Error despachando a Zebra');
            }
            const modo = data.despacho?.mode || 'OK';
            if (modo === 'BLOQUEADA_LABORATORIO') {
                Swal.fire({
                    icon: 'info',
                    title: 'Simulación en Modo Laboratorio',
                    text: 'Etiqueta ZPL validada y registrada en cola de Laboratorio (sin disparo físico a Zebra).'
                });
            } else if (modo === 'PENDIENTE_CONFIRMACION_GALPON') {
                Swal.fire({
                    icon: 'info',
                    title: 'Encolada para Galpón',
                    text: 'La etiqueta ZPL quedó retenida en cola pendiente hasta confirmar desde la PC física.'
                });
            } else {
                Swal.fire({
                    icon: 'success',
                    title: 'Enviada a impresora Zebra',
                    text: `Estado del puente: ${modo}`,
                    timer: 1600,
                    showConfirmButton: false
                });
            }
        } catch (err) {
            alert('Error enviando etiqueta ZPL: ' + err.message);
        }
    };

    /**
     * Modal en el mismo lugar para revisar/etiquetar todas las bolsas de los vecinos + QR Maestro del Canasto
     */
    window.abrirModalBolsasCanastoLamda = async function (codigoCanasto) {
        await cargarEstadoCircuitoNodos();
        const canasto = (estadoCircuitoNodos.canastos || []).find(
            c => c.codigo_canasto === codigoCanasto || String(c.id) === String(codigoCanasto)
        );
        if (!canasto) {
            alert('No se encontró información del Canasto ' + codigoCanasto);
            return;
        }

        const pedidos = canasto.pedidos_vecinos || [];
        const filasPedidos = pedidos.map(p => {
            const itemsTxt = (p.items || []).map(i => `<strong>${i.cantidad}x</strong> ${i.nombre_publico}${i.presentacion_etiqueta ? ` (${i.presentacion_etiqueta})` : ''}`).join(' · ');
            const lista = Boolean(p.bolsa_lista);
            return `
                <div style="border: 1px solid ${lista ? '#86efac' : '#cbd5e1'}; background: ${lista ? '#f0fdf4' : '#ffffff'}; border-radius: 8px; padding: 11px 12px; margin-bottom: 8px; display: flex; justify-content: space-between; align-items: center; gap: 10px; flex-wrap: wrap;">
                    <div style="text-align: left; flex: 1;">
                        <div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap;">
                            <span style="background: #0f172a; color: #fff; font-size: 11px; font-weight: 800; padding: 2px 7px; border-radius: 4px;">#${p.codigo_pedido}</span>
                            <strong style="font-size: 13.5px; color: #0f172a;">👤 ${p.vecino_nombre}</strong>
                            <span style="font-size: 11px; padding: 2px 8px; border-radius: 99px; font-weight: 700; background: ${lista ? '#dcfce7' : '#fef3c7'}; color: ${lista ? '#166534' : '#92400e'};">
                                ${lista ? '✅ Bolsa Etiquetada' : '⏳ Por Etiquetar'}
                            </span>
                        </div>
                        <div style="font-size: 12.5px; color: #334155; margin-top: 4px;">${itemsTxt}</div>
                        <div style="font-size: 11.5px; color: #64748b; margin-top: 2px;">
                            ${p.modalidad_entrega === 'ENVIO_BARRIAL' ? `🛵 Envío Barrial (${p.direccion_entrega})` : `🏪 Retira en ${canasto.nombre_marca}`} · Pago: <strong>${p.medio_pago}</strong>
                        </div>
                    </div>
                    <div>
                        <button type="button" onclick="window.armarYVerEtiquetaVecinoDesdeProduccion(${p.id}, '${canasto.codigo_canasto}', true)"
                            style="background: #16a34a; color: #fff; border: none; border-radius: 6px; padding: 7px 11px; font-size: 12px; font-weight: 700; cursor: pointer;">
                            🏷️ ${lista ? 'Ver / Reimprimir Etiqueta' : 'Etiqueta Zebra Vecino'}
                        </button>
                    </div>
                </div>
            `;
        }).join('');

        Swal.fire({
            title: `🏘️ ${canasto.nombre_marca} — Etiquetas del Canasto ${canasto.codigo_canasto}`,
            width: '800px',
            html: `
                <div style="text-align: left; font-size: 13px;">
                    <div style="background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px; padding: 10px 14px; margin-bottom: 12px; display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 8px;">
                        <div>
                            <div><strong>Gestor:</strong> ${canasto.gestor_nombre} · <strong>Entrega:</strong> ${canasto.fecha_entrega_label}</div>
                            <div style="color: #475569; margin-top: 2px;">Avance de bolsas vecinales: <strong>${canasto.bolsas_armadas}/${canasto.total_bolsas} etiquetadas</strong></div>
                        </div>
                        <div style="display: flex; gap: 6px; flex-wrap: wrap;">
                            <button type="button" onclick="window.verQrMaestroCanastoDesdeProduccion(${canasto.id})"
                                style="background: #0f172a; color: #fff; border: none; border-radius: 6px; padding: 7px 12px; font-size: 12px; font-weight: 700; cursor: pointer;">
                                ${canasto.es_simulacion ? '👁️ Vista Previa QR Maestro (Sim)' : '🖨️ Etiqueta QR Maestro Canasto'}
                            </button>
                            ${canasto.es_simulacion ? '' : `
                                <button type="button" onclick="window.imprimirTodoElCanastoZebraDesdeProduccion(${canasto.id}, '${canasto.codigo_canasto}')"
                                    style="background: #047857; color: #fff; border: none; border-radius: 6px; padding: 7px 12px; font-size: 12px; font-weight: 700; cursor: pointer;">
                                    🖨️ Imprimir Todo el Canasto en Zebra (1 clic)
                                </button>
                            `}
                        </div>
                    </div>
                    <div style="max-height: 350px; overflow-y: auto; padding-right: 4px;">
                        ${filasPedidos || '<p>No hay pedidos vecinales en este canasto.</p>'}
                    </div>
                </div>
            `,
            showCancelButton: true,
            confirmButtonColor: '#16a34a',
            confirmButtonText: '✅ Etiquetar Todas + Ver QR Maestro',
            cancelButtonText: 'Cerrar'
        }).then(async (result) => {
            if (result.isConfirmed) {
                await window.armarTodasBolsasYVerQrDesdeProduccion(canasto.id, canasto.codigo_canasto);
            }
        });
    };

    window.armarTodasBolsasYVerQrDesdeProduccion = async function (canastoId, codigoCanasto) {
        try {
            const res = await fetch(`/api/produccion/nodos/deposito/canastos/${canastoId}/armar-todo`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ operario: 'Equipo Producción LAMDA' })
            });
            const data = await res.json();
            if (!res.ok || !data.ok) throw new Error(data.error || 'Error al etiquetar todas las bolsas');

            await cargarEstadoCircuitoNodos();
            if (typeof window.cargarPedidosPorCliente === 'function') window.cargarPedidosPorCliente();
            if (data.etiqueta_canasto) {
                mostrarPreviewEtiquetaZebraSwal(
                    `QR Maestro Canasto ${codigoCanasto}`,
                    data.etiqueta_canasto.preview_rollo_base64 || data.etiqueta_canasto.preview_data_url,
                    data.etiqueta_canasto.zpl || data.etiqueta_canasto.zpl_code,
                    null,
                    { esSimulacion: Boolean(data.etiqueta_canasto.es_simulacion) || String(codigoCanasto || '').startsWith('SIM-') }
                );
            }
        } catch (err) {
            alert('Error al armar bolsas: ' + err.message);
        }
    };

    window.armarYVerEtiquetaVecinoDesdeProduccion = async function (pedidoId, codigoCanasto, volverAlModal = false) {
        try {
            const res = await fetch(`/api/produccion/nodos/deposito/pedidos/${pedidoId}/armar-bolsa`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ desmarcar: false, operario: 'Equipo Producción LAMDA' })
            });
            const data = await res.json();
            if (!res.ok || !data.ok) throw new Error(data.error || 'Error al generar etiqueta');

            await cargarEstadoCircuitoNodos();
            if (typeof window.cargarPedidosPorCliente === 'function') window.cargarPedidosPorCliente();

            if (data.etiqueta) {
                mostrarPreviewEtiquetaZebraSwal(
                    `Etiqueta Zebra Par — Pedido #${data.codigo_pedido} (${data.vecino_nombre})`,
                    data.etiqueta.preview_rollo_base64 || data.etiqueta.preview_data_url,
                    data.etiqueta.zpl || data.etiqueta.zpl_code,
                    volverAlModal ? () => window.abrirModalBolsasCanastoLamda(codigoCanasto) : null,
                    { esSimulacion: String(codigoCanasto || '').startsWith('SIM-') || String(data.codigo_pedido || '').startsWith('SIM-') }
                );
            }
        } catch (err) {
            alert('Error: ' + err.message);
        }
    };

    window.verQrMaestroCanastoDesdeProduccion = async function (canastoId) {
        try {
            const res = await fetch(`/api/produccion/nodos/deposito/canastos/${canastoId}/etiqueta-qr`);
            const data = await res.json();
            if (!res.ok || !data.ok) throw new Error(data.error || 'No se pudo generar QR Maestro');

            mostrarPreviewEtiquetaZebraSwal(
                `Etiqueta QR Maestro — ${data.codigo_canasto || 'Canasto'}`,
                data.preview_rollo_base64 || data.preview_data_url,
                data.zpl || data.zpl_code,
                null,
                { esSimulacion: Boolean(data.es_simulacion) || String(data.codigo_canasto || '').startsWith('SIM-') }
            );
        } catch (err) {
            alert('Error: ' + err.message);
        }
    };

    window.imprimirTodoElCanastoZebraDesdeProduccion = async function (canastoId, codigoCanasto) {
        try {
            const res = await fetch(`/api/produccion/nodos/deposito/canastos/${canastoId}/imprimir-todo-zebra`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({})
            });
            const data = await res.json();
            if (!res.ok || !data.ok) throw new Error(data.error || 'No se pudo imprimir el Canasto completo');

            const modo = data.despacho_zebra?.mode || 'OK';
            Swal.fire({
                icon: modo === 'BLOQUEADA_LABORATORIO' ? 'info' : 'success',
                title: modo === 'BLOQUEADA_LABORATORIO'
                    ? `Simulación Lab — ${codigoCanasto || data.codigo_canasto}`
                    : `🖨️ Canasto ${codigoCanasto || data.codigo_canasto} enviado a Zebra`,
                html: `<div style="text-align:left; font-size:13px;">
                    <div><strong>Manifiesto/QR Maestro:</strong> ${data.total_pares_manifiesto} par(es) (${data.total_pedidos} pedidos)</div>
                    <div><strong>Bolsas cerradas:</strong> ${data.total_pares_bolsas} par(es)</div>
                    <div><strong>Total secuencia rollo doble:</strong> ${data.total_pares_etiquetas} par(es)</div>
                    <div style="margin-top:6px; color:#64748b;">Puente Zebra: <strong>${modo}</strong></div>
                </div>`
            });
        } catch (err) {
            alert('Error imprimiendo todo el Canasto: ' + err.message);
        }
    };

    /**
     * Modal de Entrega por QR Maestro desde las bandejas "Pedido Listo" o "Retira por Depósito"
     */
    window.abrirModalEntregaQrCanastoLamda = async function (codigoCanasto) {
        await cargarEstadoCircuitoNodos();
        const canasto = (estadoCircuitoNodos.canastos || []).find(
            c => c.codigo_canasto === codigoCanasto || String(c.id) === String(codigoCanasto)
        );
        if (!canasto) {
            alert('Canasto no encontrado: ' + codigoCanasto);
            return;
        }

        const { value: formValues } = await Swal.fire({
            title: `📲 Entregar Canasto ${canasto.codigo_canasto} al Gestor`,
            width: '620px',
            html: `
                <div style="text-align: left; font-size: 13.5px;">
                    <div style="background: ${canasto.es_simulacion ? '#fffbeb' : '#f0fdf4'}; border: 1px solid ${canasto.es_simulacion ? '#f59e0b' : '#86efac'}; border-radius: 8px; padding: 12px; margin-bottom: 12px;">
                        <div><strong>Nodo:</strong> ${canasto.nombre_marca} (Gestor: <strong>${canasto.gestor_nombre}</strong>)</div>
                        <div style="margin-top: 4px;"><strong>Contenido:</strong> ${canasto.total_bolsas} pedidos vecinales (${Number(canasto.total_kilos_lote || 0)} kg)</div>
                        ${canasto.es_simulacion
                            ? `<div style="margin-top: 4px; color: #92400e;"><strong>🧪 SIMULACIÓN:</strong> 0% impacto en Stock físico, Cuenta Corriente real ni Zebra.</div>`
                            : `<div style="margin-top: 4px; color: #dc2626;"><strong>Impacto automático en Cuenta Corriente:</strong> Débito por Costo Base LAMDA de <strong>-${fmtMoneda(canasto.total_base_lamda)}</strong></div>`}
                    </div>
                    <label style="font-weight: 700; display: block; margin-bottom: 4px;">Código QR Maestro escaneado:</label>
                    <input id="swal-qr-canasto" class="swal2-input" style="margin: 0 0 12px 0; width: 100%; font-family: monospace; font-size: 13px;" value="${canasto.qr_maestro_payload || canasto.codigo_canasto}" />
                    <label style="font-weight: 700; display: block; margin-bottom: 4px;">Retirado / Recibido por:</label>
                    <input id="swal-retirado-por" class="swal2-input" style="margin: 0; width: 100%; font-size: 13px;" value="${canasto.gestor_nombre}" />
                </div>
            `,
            showCancelButton: true,
            confirmButtonColor: '#16a34a',
            confirmButtonText: '✅ Confirmar Entrega y Registrar Débito en Cta. Cte.',
            cancelButtonText: 'Cancelar',
            preConfirm: () => ({
                qr_escaneado: document.getElementById('swal-qr-canasto').value,
                retirado_por: document.getElementById('swal-retirado-por').value
            })
        });

        if (formValues) {
            await window.cambiarEtapaCanastoLamda(canasto.codigo_canasto, 'ENTREGADO_GESTOR');
        }
    };

    /**
     * Inyecta el Árbol de Vecinos y sus artículos dentro del modal habitual de Chequeo (#modal-armar-pedido)
     * cuando el operario hace clic en "🔍 Verificar" sobre un Canasto de Nodo Barrial.
     */
    window.inyectarResumenVecinosEnModalChequeo = async function (presupuestoId) {
        const modalBody = document.querySelector('#modal-armar-pedido .modal-body');
        if (!modalBody) return;

        let banner = document.getElementById('banner-chequeo-nodo-barrial');
        const idStr = String(presupuestoId || '').trim();
        const esCanasto = idStr.startsWith('CAN-') || idStr.startsWith('SIM-CAN-');
        const esVecino = idStr.startsWith('NB-') || idStr.startsWith('SIM-NB-');
        if (!esCanasto && !esVecino) {
            if (banner) banner.style.display = 'none';
            return;
        }

        if (!banner) {
            banner = document.createElement('div');
            banner.id = 'banner-chequeo-nodo-barrial';
            modalBody.insertBefore(banner, modalBody.firstChild);
        }

        await cargarEstadoCircuitoNodos();

        if (esVecino) {
            let canastoPadre = null;
            let pedidoVecino = null;
            for (const c of (estadoCircuitoNodos.canastos || [])) {
                const pv = (c.pedidos_vecinos || []).find(p => String(p.codigo_pedido || '').trim() === idStr);
                if (pv) {
                    canastoPadre = c;
                    pedidoVecino = pv;
                    break;
                }
            }
            if (!canastoPadre || !pedidoVecino) {
                banner.style.display = 'none';
                return;
            }
            const modEntrega = pedidoVecino.modalidad_entrega === 'ENVIO_BARRIAL'
                ? `🛵 Envío Barrial (${pedidoVecino.direccion_entrega || 'Domicilio'})`
                : `🏪 Retira en ${canastoPadre.nombre_marca}`;
            const lista = Boolean(pedidoVecino.bolsa_lista);
            banner.style.cssText = 'display: block; background: #f0fdf4; border: 1.5px solid #16a34a; border-radius: 8px; padding: 11px 14px; margin-bottom: 14px;';
            banner.innerHTML = `
                <div style="display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 8px;">
                    <div>
                        <div style="font-weight: 800; color: #166534; font-size: 13.5px;">
                            🏘️ ${canastoPadre.nombre_marca} — 👤 ${pedidoVecino.vecino_nombre} (#${pedidoVecino.codigo_pedido})
                        </div>
                        <div style="font-size: 12px; color: #15803d; margin-top: 2px;">
                            ${modEntrega} · Pago: ${pedidoVecino.medio_pago || 'TRANSFERENCIA'} · Canasto ${canastoPadre.codigo_canasto}
                            <span style="margin-left: 6px; font-weight: 700; color: ${lista ? '#166534' : '#92400e'};">
                                ${lista ? '✅ Bolsa etiquetada' : '⏳ Etiqueta Zebra pendiente'}
                            </span>
                        </div>
                    </div>
                    <button type="button" onclick="window.armarYVerEtiquetaVecinoDesdeProduccion(${pedidoVecino.id}, '${canastoPadre.codigo_canasto}', false)"
                        style="background: #16a34a; color: #fff; border: none; border-radius: 6px; padding: 6px 11px; font-size: 12px; font-weight: 700; cursor: pointer;">
                        🏷️ ${lista ? 'Ver / Reimprimir Etiqueta Zebra' : 'Emitir Etiqueta Zebra Vecino'}
                    </button>
                </div>
            `;
            return;
        }

        const canasto = (estadoCircuitoNodos.canastos || []).find(c => c.codigo_canasto === idStr);
        if (!canasto) {
            banner.style.display = 'none';
            return;
        }

        const vecinosTreeHtml = (canasto.pedidos_vecinos || []).map(p => {
            const lista = Boolean(p.bolsa_lista);
            const itemsHtml = (p.items || []).map(it =>
                `<span style="display:inline-block; background:#f8fafc; border:1px solid #cbd5e1; border-radius:4px; padding:1px 6px; margin:2px 4px 2px 0; font-size:11.5px; color:#1e293b;">
                    <strong>${it.cantidad}x</strong> ${it.nombre_publico}${it.presentacion_etiqueta ? ` (${it.presentacion_etiqueta})` : ''}
                </span>`
            ).join('');
            return `
                <div style="background:#ffffff; border:1px solid ${lista ? '#86efac' : '#cbd5e1'}; border-left:4px solid #16a34a; border-radius:6px; padding:7px 10px; margin-top:6px; display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap;">
                    <div style="flex:1; min-width:220px;">
                        <div style="font-size:12.5px; font-weight:700; color:#0f172a;">
                            👤 ${p.vecino_nombre} <span style="color:#15803d;">#${p.codigo_pedido}</span>
                            <span style="font-weight:600; font-size:11px; color:${lista ? '#166534' : '#92400e'}; margin-left:6px;">
                                ${lista ? '✅ Etiquetada' : '⏳ Sin etiqueta'}
                            </span>
                        </div>
                        <div style="margin-top:3px;">${itemsHtml}</div>
                    </div>
                    <button type="button" onclick="window.armarYVerEtiquetaVecinoDesdeProduccion(${p.id}, '${canasto.codigo_canasto}', false)"
                        style="background:#16a34a; color:#fff; border:none; border-radius:5px; padding:5px 9px; font-size:11.5px; font-weight:700; cursor:pointer;">
                        🏷️ Etiqueta Zebra
                    </button>
                </div>
            `;
        }).join('');

        banner.style.cssText = 'display: block; background: #f0fdf4; border: 1.5px solid #16a34a; border-radius: 8px; padding: 12px 14px; margin-bottom: 14px;';
        banner.innerHTML = `
            <div style="display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 8px;">
                <div>
                    <div style="font-weight: 800; color: #166534; font-size: 13.5px;">
                        🏘️ ${canasto.nombre_marca} — Canasto ${canasto.codigo_canasto} (${(canasto.pedidos_vecinos || []).length} vecinos)
                    </div>
                    <div style="font-size: 12px; color: #15803d; margin-top: 2px;">
                        Verificá abajo los artículos totales del Canasto con escáner o botón OK, e imprimí acá mismo las etiquetas Zebra de cada vecino.
                    </div>
                </div>
                <button type="button" onclick="window.verQrMaestroCanastoDesdeProduccion(${canasto.id})"
                    style="background: #0f172a; color: #fff; border: none; border-radius: 6px; padding: 6px 10px; font-size: 12px; font-weight: 700; cursor: pointer;">
                    🖨️ QR Maestro Canasto
                </button>
            </div>
            <div style="margin-top: 6px;">
                ${vecinosTreeHtml}
            </div>
        `;
    };

    document.addEventListener('DOMContentLoaded', () => {
        setTimeout(cargarEstadoCircuitoNodos, 300);
        setTimeout(window.enfocarCanastoDesdeHash, 650);
    });
    window.addEventListener('hashchange', () => {
        window.enfocarCanastoDesdeHash();
    });

    window.recargarCircuitoNodosLamda = cargarEstadoCircuitoNodos;

    window.verYReimprimirEtiquetaAsimetricaNodo = async function (pedidoId, copias = 1, listaParaSelector = null, nombreMarca = '') {
        try {
            const cantPares = Math.min(10, Math.max(1, parseInt(copias, 10) || 1));
            const res = await fetch(`/api/produccion/nodos/pedidos/${encodeURIComponent(pedidoId)}/etiqueta?copias=${cantPares}`);
            const data = await res.json();
            if (!res.ok || !data.ok) throw new Error(data.error || 'No se pudo generar la etiqueta Zebra');
            window.__ultimaEtiquetaPreviewNodo = {
                titulo: `Par Zebra ${data.nombre_marca || nombreMarca} — #${data.pedido_codigo || pedidoId} (${cantPares} ${cantPares === 1 ? 'par' : 'pares'})`,
                previewDataUrl: data.preview_rollo_base64,
                zplCode: data.zpl
            };
            const opcionesPed = Array.isArray(listaParaSelector) && listaParaSelector.length > 1
                ? `<div style="margin-bottom:8px;">
                        <label style="font-size:12px; font-weight:700;">Pedido: </label>
                        <select id="swal-zebra-sel-pedido" style="padding:4px 8px; border-radius:5px; border:1px solid #cbd5e1;"
                            onchange="window.verYReimprimirEtiquetaAsimetricaNodo(this.value, document.getElementById('swal-zebra-sel-copias')?.value || 1, window.__ultimaListaPedidosZebraNodo, '${String(nombreMarca || '').replace(/'/g, '')}')">
                            ${listaParaSelector.map(v => `<option value="${v.pedido_id}" ${Number(v.pedido_id) === Number(pedidoId) ? 'selected' : ''}>#${v.codigo_pedido} — ${v.vecino_nombre}</option>`).join('')}
                        </select>
                   </div>`
                : '';
            if (Array.isArray(listaParaSelector)) {
                window.__ultimaListaPedidosZebraNodo = listaParaSelector;
            }
            const optsCopias = [1, 2, 3, 4, 5, 6, 8, 10].map(n => `<option value="${n}" ${n === cantPares ? 'selected' : ''}>${n} ${n === 1 ? 'par (2 etiquetas)' : `pares (${n * 2} etiquetas)`}</option>`).join('');
            Swal.fire({
                title: `🏷️ Par Zebra — #${data.pedido_codigo || pedidoId}`,
                width: '780px',
                html: `
                    <div style="text-align:center;">
                        <div style="display:flex; justify-content:center; align-items:center; gap:12px; flex-wrap:wrap; margin-bottom:10px;">
                            ${opcionesPed}
                            <div>
                                <label style="font-size:12px; font-weight:700;">Cantidad de bultos / pares: </label>
                                <select id="swal-zebra-sel-copias" style="padding:4px 8px; border-radius:5px; border:1px solid #cbd5e1;"
                                    onchange="window.verYReimprimirEtiquetaAsimetricaNodo(${Number(pedidoId)}, this.value, window.__ultimaListaPedidosZebraNodo, '${String(nombreMarca || '').replace(/'/g, '')}')">
                                    ${optsCopias}
                                </select>
                            </div>
                        </div>
                        <div style="background:#f1f5f9; padding:12px; border-radius:8px; border:1px solid #cbd5e1; margin-bottom:10px;">
                            <img src="${data.preview_rollo_base64}" alt="Preview Par Asimétrico Zebra" style="max-width:100%; height:auto; border-radius:4px; box-shadow:0 2px 8px rgba(0,0,0,0.12);" />
                        </div>
                        <div style="font-size:12px; color:#475569; margin-bottom:10px;">
                            Izquierda: <strong>${data.nombre_marca}</strong> (1-bit) · Derecha: <strong>${data.destinatario_nombre || '-'}</strong>${data.destinatario_telefono ? ` · Tel: ${data.destinatario_telefono}` : ''} (Sin QR)
                        </div>
                        <div style="display:flex; gap:8px; justify-content:center; flex-wrap:wrap;">
                            <button type="button" onclick="window.__imprimirUltimaEtiquetaPreviewNodo()"
                                style="background:#0f172a; color:#fff; border:none; border-radius:6px; padding:8px 16px; font-size:13px; font-weight:700; cursor:pointer;">
                                🖨️ Enviar ${cantPares} ${cantPares === 1 ? 'par' : 'pares'} a Zebra
                            </button>
                            <button type="button" onclick="window.__imprimirImagenRespaldoNavegadorNodo()"
                                style="background:#e2e8f0; color:#334155; border:1px solid #cbd5e1; border-radius:6px; padding:8px 12px; font-size:12px; font-weight:700; cursor:pointer;">
                                🖼️ Imprimir respaldo navegador
                            </button>
                        </div>
                    </div>
                `,
                confirmButtonColor: '#16a34a',
                confirmButtonText: 'Cerrar'
            });
        } catch (err) {
            alert('Error cargando etiqueta Zebra: ' + err.message);
        }
    };

    window.abrirModalReimprimirZebraPedidosNodo = function (nombreMarca, listaVecinos = []) {
        if (!Array.isArray(listaVecinos) || listaVecinos.length === 0) return;
        return window.verYReimprimirEtiquetaAsimetricaNodo(listaVecinos[0].pedido_id, 1, listaVecinos, nombreMarca);
    };
})();
