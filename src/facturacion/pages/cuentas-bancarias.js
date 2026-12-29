const API_BASE_URL = (typeof window !== 'undefined' && window.LAMDA_RESOLVE_URL) ? window.LAMDA_RESOLVE_URL('http://localhost:3004/facturacion/cuentas-bancarias') : 'http://localhost:3004/facturacion/cuentas-bancarias';
const LOGISTICA_API_BASE = (typeof window !== 'undefined' && window.location && window.location.port === '3004') ? 'http://localhost:3005' : '';
let currentAccountId = null;
let debounceTimer = null;
let debounceChequeTimer = null;
let clientesBunker = [];
let rawMovements = [];
let rawCheques = [];
let _cacheOpcionesNodosBanco = null;
let currentChequesEstado = 'EN_CARTERA';
let chequesRequestSeq = 0;
let rawTotalCount = 0;
let filtroSentido = 'TODOS'; // 'TODOS', 'DEBITO', 'CREDITO'
let sortField = 'none'; // 'fecha', 'debito', 'credito', 'none'
let sortOrder = 'none'; // 'asc', 'desc', 'none'

// Formateador de moneda argentina
const currencyFormatter = new Intl.NumberFormat('es-AR', {
    style: 'currency',
    currency: 'ARS',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
});

// Formateador de fecha
function formatFecha(fechaStr) {
    if (!fechaStr) return '';
    const date = new Date(fechaStr);
    if (isNaN(date.getTime())) return fechaStr;
    const d = String(date.getDate()).padStart(2, '0');
    const m = String(date.getMonth() + 1).padStart(2, '0');
    const y = date.getFullYear();
    return `${d}/${m}/${y}`;
}

// Cargar datos al iniciar
document.addEventListener('DOMContentLoaded', () => {
    inicializarDashboard();
    configurarDragAndDrop();
    configurarFiltros();
    configurarSidebarToggle();
    inicializarResizableColumns();
    cargarClientesBunker();
    configurarSolapas();
    verificarSaludIAFrontend();
});

/**
 * Configura los eventos del sistema de solapas (Tabs)
 */
function configurarSolapas() {
    const tabMovimientos = document.getElementById('tab-movimientos');
    const tabCheques = document.getElementById('tab-cheques');
    
    const viewBancario = document.getElementById('bancario-view-container');
    const viewCheques = document.getElementById('cheques-view-container');
    
    const sidebarBancario = document.getElementById('sidebar-seccion-bancaria');
    const sidebarCheques = document.getElementById('sidebar-seccion-cheques');
    
    if (!tabMovimientos || !tabCheques) return;
    
    tabMovimientos.addEventListener('click', () => {
        tabMovimientos.classList.add('active');
        tabCheques.classList.remove('active');
        
        viewBancario.style.display = 'flex';
        viewCheques.style.display = 'none';
        
        sidebarBancario.style.display = 'flex';
        sidebarCheques.style.display = 'none';
    });
    
    tabCheques.addEventListener('click', () => {
        tabCheques.classList.add('active');
        tabMovimientos.classList.remove('active');
        
        viewBancario.style.display = 'none';
        viewCheques.style.display = 'flex';
        
        sidebarBancario.style.display = 'none';
        sidebarCheques.style.display = 'flex';
        
        cargarCheques();
    });

    // Configurar Sub-Solapas de Cheques
    const subTabCartera = document.getElementById('sub-tab-cartera');
    const subTabEndosados = document.getElementById('sub-tab-endosados');
    const subTabHistorico = document.getElementById('sub-tab-historico');
    const subTabs = [subTabCartera, subTabEndosados, subTabHistorico];

    subTabs.forEach(tab => {
        if (!tab) return;
        tab.addEventListener('click', () => {
            subTabs.forEach(t => t.classList.remove('active'));
            tab.classList.add('active');
            currentChequesEstado = tab.getAttribute('data-estado');
            cargarCheques();
        });
    });
}

/**
 * Consulta y actualiza el semáforo visual de salud de IA
 */
async function verificarSaludIAFrontend() {
    const pill = document.getElementById('ia-status-indicator');
    const txt = document.getElementById('ia-status-text');
    if (!pill || !txt) return;

    try {
        const res = await fetch(`${API_BASE_URL}/ia-status`);
        const json = await res.json();
        if (json.success && json.data && json.data.activa) {
            pill.className = 'ia-health-pill online';
            txt.innerHTML = `<i class="fa-solid fa-brain" style="margin-right: 4px;"></i> IA Online (${json.data.modelo})`;
            pill.title = 'Servicio Gemini activo y en línea';
        } else {
            pill.className = 'ia-health-pill offline';
            pill.style.background = 'rgba(239, 68, 68, 0.18)';
            pill.style.borderColor = '#ef4444';
            pill.style.color = '#fca5a5';
            txt.innerHTML = `<i class="fa-solid fa-triangle-exclamation" style="margin-right: 4px; color: #ef4444;"></i> 🚨 IA Gemini Sin Servicio`;
            pill.title = `Error crítico de IA (${json.data?.razon || 'Sin conexión'}). El servicio Gemini no está respondiendo.`;
        }
    } catch (e) {
        pill.className = 'ia-health-pill offline';
        pill.style.background = 'rgba(239, 68, 68, 0.18)';
        pill.style.borderColor = '#ef4444';
        pill.style.color = '#fca5a5';
        txt.innerHTML = `<i class="fa-solid fa-triangle-exclamation" style="margin-right: 4px; color: #ef4444;"></i> 🚨 Error Conexión IA`;
    }
}


/**
 * Inicializa el panel cargando las cuentas de base de datos
 */
async function inicializarDashboard() {
    try {
        mostrarLoading(true, 'Cargando datos de la cuenta...');
        const response = await fetch(API_BASE_URL);
        if (!response.ok) {
            throw new Error(`Error ${response.status} al obtener cuentas`);
        }
        
        const result = await response.json();
        
        if (result.success && result.data && result.data.length > 0) {
            const account = result.data[0]; // Tomamos la cuenta Galicia por defecto
            currentAccountId = account.id;
            
            // Rellenar ficha detallada de cuenta
            document.getElementById('card-banco-nombre').textContent = account.banco;
            document.getElementById('card-titular-nombre').textContent = `Titular: ${account.titular}`;
            document.getElementById('card-tipo-cuenta').textContent = account.tipo_cuenta;
            document.getElementById('card-nro-cuenta').textContent = formatNroCuenta(account.numero_cuenta);
            document.getElementById('card-cbu').textContent = account.cbu;
            document.getElementById('card-alias').textContent = account.alias;
            
            // Actualizar Saldo Consolidado
            actualizarSaldoUI(account.saldo, account.actualizado_en);
            
            // Cargar movimientos
            await cargarMovimientos();
        } else {
            Swal.fire({
                icon: 'error',
                title: 'Error',
                text: 'No se encontró ninguna cuenta bancaria inicializada.'
            });
        }
    } catch (error) {
        console.error('Error al inicializar dashboard:', error);
        Swal.fire({
            icon: 'error',
            title: 'Error de Conexión',
            text: 'No se pudo establecer conexión con el backend de facturación.'
        });
    } finally {
        mostrarLoading(false);
    }
}

/**
 * Formatea el número de cuenta para visualización prolija
 */
function formatNroCuenta(nro) {
    if (!nro) return '';
    // Formatear 400784413734 a 4007844-1 373-4 si es Galicia
    const s = String(nro);
    if (s.length === 12) {
        return `${s.substring(0, 7)}-${s.substring(7, 8)} ${s.substring(8, 11)}-${s.substring(11)}`;
    }
    return nro;
}

/**
 * Actualiza el bloque de saldo en la UI
 */
function actualizarSaldoUI(saldo, actualizadoEn) {
    const balanceElem = document.getElementById('balance-amount');
    balanceElem.textContent = currencyFormatter.format(saldo);
    
    const dateText = actualizadoEn 
        ? `Actualizado: ${new Date(actualizadoEn).toLocaleString('es-AR')}`
        : 'Actualizado: --/--/---- --:--';
    document.getElementById('balance-updated-at').textContent = dateText;
}

/**
 * Obtiene y renderiza los movimientos de la cuenta según filtros aplicados
 */
async function cargarMovimientos() {
    if (!currentAccountId) return;
    
    try {
        const busqueda = document.getElementById('filtro-busqueda').value;
        const tipo = document.getElementById('filtro-tipo').value;
        
        const params = new URLSearchParams();
        if (busqueda) params.append('busqueda', busqueda);
        if (tipo) params.append('tipo', tipo);
        
        const url = `${API_BASE_URL}/${currentAccountId}/movimientos?${params.toString()}`;
        const response = await fetch(url);
        
        if (!response.ok) {
            throw new Error(`Error ${response.status} al cargar movimientos`);
        }
        
        const result = await response.json();
        
        if (result.success) {
            rawMovements = result.data;
            rawTotalCount = result.totalCount;
            aplicarFiltrosYRenderizar();
        }
    } catch (error) {
        console.error('Error cargando movimientos:', error);
    }
}

/**
 * Aplica los filtros de sentido en el cliente y renderiza los datos
 */
function aplicarFiltrosYRenderizar() {
    let movimientosFiltrados = [...rawMovements];
    
    // 1. Filtrar por Sentido Financiero
    if (filtroSentido === 'DEBITO') {
        movimientosFiltrados = movimientosFiltrados.filter(m => parseFloat(m.debito) > 0);
    } else if (filtroSentido === 'CREDITO') {
        movimientosFiltrados = movimientosFiltrados.filter(m => parseFloat(m.credito) > 0);
    }
    
    // 2. Filtrar por Monto Específico
    const filtroMontoStr = document.getElementById('filtro-monto')?.value.trim();
    if (filtroMontoStr) {
        const targetMonto = parseFloat(filtroMontoStr);
        if (!isNaN(targetMonto)) {
            movimientosFiltrados = movimientosFiltrados.filter(m => {
                const debitoVal = parseFloat(m.debito) || 0;
                const creditoVal = parseFloat(m.credito) || 0;
                return Math.abs(debitoVal - targetMonto) < 0.01 || Math.abs(creditoVal - targetMonto) < 0.01;
            });
        }
    }
    
    // 3. Filtrar por Cliente o Tienda Nodo
    const filtroCliente = document.getElementById('filtro-cliente')?.value.toLowerCase().trim();
    if (filtroCliente) {
        movimientosFiltrados = movimientosFiltrados.filter(m => {
            const razonSocial = (m.cliente_razon_social || '').toLowerCase();
            const sugRazonSocial = (m.sugerencia_cliente?.razon_social || '').toLowerCase();
            const nodoVinculoTxt = m.vinculo_nodo
                ? [m.vinculo_nodo.nodo_marca, m.vinculo_nodo.vecino_nombre, m.vinculo_nodo.codigo_pedido, m.vinculo_nodo.codigo_vecino].filter(Boolean).join(' ').toLowerCase()
                : '';
            const nodoSugTxt = m.sugerencia_nodo
                ? [m.sugerencia_nodo.nodo_marca, m.sugerencia_nodo.vecino_nombre, m.sugerencia_nodo.codigo_pedido].filter(Boolean).join(' ').toLowerCase()
                : '';
            const cuitExtraido = (m.cuit_extraido || '').replace(/\D/g, '');
            const sugCuit = (m.sugerencia_cliente?.cuit || '').replace(/\D/g, '');
            const searchDigits = filtroCliente.replace(/\D/g, '');
            
            // Si el término de búsqueda parece un CUIT (dígitos), buscar en CUITs
            if (searchDigits && /^\d+$/.test(filtroCliente.replace(/[-\s]/g, ''))) {
                const searchDigitsClean = filtroCliente.replace(/[-\s]/g, '');
                return cuitExtraido.includes(searchDigitsClean) || sugCuit.includes(searchDigitsClean);
            }
            
            // De lo contrario, buscar por texto
            return razonSocial.includes(filtroCliente) || 
                   sugRazonSocial.includes(filtroCliente) ||
                   nodoVinculoTxt.includes(filtroCliente) ||
                   nodoSugTxt.includes(filtroCliente) ||
                   cuitExtraido.includes(filtroCliente) ||
                   sugCuit.includes(filtroCliente);
        });
    }
    
    // 4. Aplicar Ordenamiento Dinámico
    if (sortField && sortField !== 'none' && sortOrder && sortOrder !== 'none') {
        movimientosFiltrados.sort((a, b) => {
            let valA, valB;
            if (sortField === 'fecha') {
                valA = new Date(a.fecha_movimiento).getTime();
                valB = new Date(b.fecha_movimiento).getTime();
            } else if (sortField === 'debito') {
                valA = parseFloat(a.debito) || 0;
                valB = parseFloat(b.debito) || 0;
            } else if (sortField === 'credito') {
                valA = parseFloat(a.credito) || 0;
                valB = parseFloat(b.credito) || 0;
            }
            
            if (valA < valB) return sortOrder === 'asc' ? -1 : 1;
            if (valA > valB) return sortOrder === 'asc' ? 1 : -1;
            // Fallback estable por ID descendiente (orden cronológico por defecto en base de datos)
            return b.id - a.id;
        });
    }
    
    renderMovimientos(movimientosFiltrados, rawTotalCount);
}

/**
 * Renderiza la grilla de movimientos bancarios
 */
function renderMovimientos(movimientos, totalCount) {
    const tbody = document.getElementById('movements-tbody');
    const emptyState = document.getElementById('empty-state');
    const countElem = document.getElementById('movements-count');
    
    tbody.innerHTML = '';
    
    // Check if filters are active
    const busqueda = document.getElementById('filtro-busqueda').value;
    const tipo = document.getElementById('filtro-tipo').value;
    const tieneFiltros = (busqueda && busqueda.trim() !== '') || (tipo && tipo !== 'TODOS') || (filtroSentido !== 'TODOS');
    
    const total = typeof totalCount === 'number' ? totalCount : movimientos.length;
    
    if (tieneFiltros) {
        countElem.textContent = `Mostrando ${movimientos.length} de ${total} registro${total === 1 ? '' : 's'}`;
    } else {
        countElem.textContent = `${total} registro${total === 1 ? '' : 's'}`;
    }
    
    if (movimientos.length === 0) {
        emptyState.style.display = 'flex';
        return;
    }
    
    emptyState.style.display = 'none';
    
    movimientos.forEach(mov => {
        const tr = document.createElement('tr');
        
        // Formatear columnas
        const fechaStr = formatFecha(mov.fecha_movimiento);
        
        // Badge de tipo
        let badgeClass = 'badge-otros';
        if (mov.tipo_operacion === 'Transferencia') badgeClass = 'badge-transferencia';
        else if (mov.tipo_operacion === 'Depósito') badgeClass = 'badge-deposito';
        else if (mov.tipo_operacion === 'Impuestos') badgeClass = 'badge-impuestos';
        else if (mov.tipo_operacion === 'Gasto Comisión') badgeClass = 'badge-comision';
        else if (mov.tipo_operacion === 'Pago Cliente') badgeClass = 'badge-deposito';
        else if (mov.tipo_operacion === 'Pago Proveedor') badgeClass = 'badge-transferencia';
        else if (mov.tipo_operacion === 'Rendimiento') badgeClass = 'badge-transferencia';
        
        const badgeHtml = `<span class="badge ${badgeClass}">${getIconoTipo(mov.tipo_operacion)} ${mov.tipo_operacion}</span>`;
        
        // Badge de IA / Regla
        let iaBadgeClass = 'ia-auto';
        let iaBadgeText = 'REGLA';
        let iaTitle = 'Clasificado determinísticamente por regla directa blindada';
        if (mov.estado_clasificacion === 'IA_COMPLETO') {
            iaBadgeClass = 'ia-complete';
            iaBadgeText = 'IA OK';
            iaTitle = 'Clasificado y enriquecido por IA Gemini';
        } else if (mov.estado_clasificacion === 'IA_DUDOSO') {
            iaBadgeClass = 'ia-dudoso';
            iaBadgeText = 'IA ?';
            iaTitle = 'Clasificación IA con baja confianza';
        }
        const iaBadgeHtml = `<span class="ia-status-badge ${iaBadgeClass}" title="${iaTitle}">${iaBadgeText}</span>`;
        
        // Columna de vinculación de cliente (Human-in-the-Loop) + canal Tiendas Nodos
        let clientHtml = '';
        if (mov.cobro_anticipado) {
            const ca = mov.cobro_anticipado;
            const estBadge = ca.estado_liberacion_credito === 'LIBERADO_ANTICIPADO' ? 'Liberado' : 'Anticipo parcial';
            clientHtml = `
                <div style="display: inline-flex; align-items: center; gap: 6px; flex-wrap: wrap;">
                    <span class="btn-link-action linked" style="background: rgba(14, 165, 233, 0.18); color: #38bdf8; border: 1px solid rgba(56, 189, 248, 0.45);" title="Pago anticipado aislado de Cuenta Corriente (${estBadge})">
                        <i class="fa-solid fa-lock-open"></i> Pago Anticipado #${ca.presupuesto_id} (${estBadge}) · ${mov.cliente_razon_social || ''}
                    </span>
                    <button class="btn-link-action" onclick="desvincularAnticipadoConfirmado(${mov.id}, ${ca.presupuesto_id})" title="${ca.puede_desvincular === false ? 'No puede desvincularse porque ya fue facturado o entregado' : 'Desvincular cobro anticipado'}" style="background: rgba(239, 68, 68, 0.15); color: #ef4444; border: 1px solid rgba(239, 68, 68, 0.3); padding: 5px 8px;">
                        <i class="fa-solid fa-unlink"></i> Desvincular
                    </button>
                </div>
            `;
        } else if (mov.cliente_id) {
            // Ya está vinculado B2B - Mostrar badge verde, botón de reenvío de Recibo/Políticas y botón de desvinculación
            const safeRazonLink = (mov.cliente_razon_social || '').replace(/'/g, "\\'");
            clientHtml = `
                <div style="display: inline-flex; align-items: center; gap: 6px; flex-wrap: wrap;">
                    <span class="btn-link-action linked" title="Cliente B2B vinculado"><i class="fa-solid fa-circle-check"></i> ${mov.cliente_razon_social}</span>
                    <button class="btn-link-action" onclick="reenviarComprobanteBancario(${mov.id})" title="Enviar o Reenviar Recibo y PDF de Políticas por WhatsApp / Email" style="background: rgba(34, 197, 94, 0.16); color: #4ade80; border: 1px solid rgba(34, 197, 94, 0.4); padding: 5px 8px; font-weight: 700;"><i class="fa-brands fa-whatsapp"></i> Recibo</button>
                    <button class="btn-link-action" onclick="desvincularClienteConfirmado(${mov.id}, '${safeRazonLink}')" title="Desvincular Movimiento" style="background: rgba(239, 68, 68, 0.15); color: #ef4444; border: 1px solid rgba(239, 68, 68, 0.3); padding: 5px 8px;"><i class="fa-solid fa-unlink"></i> Desvincular</button>
                </div>
            `;
        } else if (mov.vinculo_nodo) {
            const vn = mov.vinculo_nodo;
            const etiquetaDetalle = vn.tipo === 'REINTEGRO_VECINO'
                ? `Reintegro ${vn.codigo_solicitud || ''} (${vn.vecino_nombre || ''})`
                : (vn.tipo === 'SALDO_FAVOR'
                    ? `Saldo a favor (${vn.vecino_nombre || ''})`
                    : `#${vn.codigo_pedido || ''} (${vn.vecino_nombre || ''})`);
            const ctaMadreTxt = vn.cuenta_madre_codigo ? ` → ${vn.cuenta_madre_codigo}` : '';
            const safeDescNodo = `${vn.nodo_marca} · ${etiquetaDetalle}`.replace(/'/g, "\\'");
            clientHtml = `
                <div data-testid="vinculo-nodo-badge-${mov.id}" style="display: inline-flex; align-items: center; gap: 6px; flex-wrap: wrap;">
                    <span class="btn-link-action linked" style="background: rgba(16, 185, 129, 0.18); color: #34d399; border: 1px solid rgba(16, 185, 129, 0.45);" title="Conciliado con Tienda Nodo${ctaMadreTxt}">
                        🏪 ${vn.nodo_marca} · ${etiquetaDetalle}${ctaMadreTxt ? ` <small style="opacity:0.85;">(${vn.cuenta_madre_codigo})</small>` : ''}
                    </span>
                    <button class="btn-link-action" data-testid="btn-desvincular-nodo-${mov.id}" onclick="desvincularNodoConfirmado(${mov.id}, '${safeDescNodo}')" title="${vn.puede_desvincular === false ? 'No puede desvincularse porque ya fue aplicado o despachado' : 'Desvincular movimiento de Tienda Nodo'}" style="background: rgba(239, 68, 68, 0.15); color: #ef4444; border: 1px solid rgba(239, 68, 68, 0.3); padding: 5px 8px;">
                        <i class="fa-solid fa-unlink"></i> Desvincular
                    </button>
                </div>
            `;
        } else if (mov.sugerencia_cliente || mov.sugerencia_nodo) {
            const partes = [];
            if (mov.sugerencia_cliente) {
                const sug = mov.sugerencia_cliente;
                const sugClass = sug.tipo === 'cuit' ? 'sug-cuit' : (sug.tipo === 'aprendido' ? 'sug-aprendido' : 'sug-nombre');
                const icon = sug.tipo === 'aprendido' ? 'fa-brain' : (sug.tipo === 'cuit' ? 'fa-magic' : 'fa-lightbulb');
                const displayMotivo = sug.motivo || 'Haga clic para validar y vincular';
                const displayTitle = `${displayMotivo}. Haga clic para validar y vincular.`;
                const nombreMostrar = sug.cliente_nombre ? `${sug.razon_social} (${sug.cliente_nombre})` : sug.razon_social;
                const prefix = sug.tipo === 'aprendido' ? '🧠 Sugerido' : '✨ Sugerido';
                const safeRazonSocial = (sug.razon_social || '').replace(/'/g, "\\'");
                partes.push(`
                    <button class="btn-link-action sug-badge ${sugClass}" onclick="vincularClienteConfirmado(${mov.id}, ${sug.id}, '${safeRazonSocial}')" title="${displayTitle}">
                        <i class="fa-solid ${icon}"></i> ${prefix}: ${nombreMostrar}
                    </button>
                `);
            }
            if (mov.sugerencia_nodo) {
                const sn = mov.sugerencia_nodo;
                const txtNodo = sn.modo === 'REINTEGRO_VECINO'
                    ? `Reintegro ${sn.codigo_solicitud} (${sn.vecino_nombre})`
                    : (sn.modo === 'SALDO_FAVOR'
                        ? `Saldo a favor ${sn.vecino_nombre}`
                        : `#${sn.codigo_pedido} (${sn.vecino_nombre})`);
                partes.push(`
                    <button class="btn-link-action sug-badge" data-testid="btn-sug-nodo-${mov.id}" onclick="abrirBuscadorClientes(${mov.id}, 'nodo')"
                        style="background: rgba(13, 148, 136, 0.22); color: #2dd4bf; border: 1px solid rgba(45, 212, 191, 0.5);"
                        title="${sn.motivo || 'Coincidencia con Tienda Nodo'}">
                        🏪 Sugerido Nodo: ${sn.nodo_marca} · ${txtNodo}
                    </button>
                `);
            }
            partes.push(`<button class="btn-link-action" data-testid="btn-vincular-buscar-${mov.id}" onclick="abrirBuscadorClientes(${mov.id})" title="Buscar cliente B2B o Tienda Nodo"><i class="fa-solid fa-search"></i></button>`);
            clientHtml = `<div style="display:inline-flex; align-items:center; gap:6px; flex-wrap:wrap;">${partes.join('')}</div>`;
        } else {
            // Sin vinculación ni sugerencia
            clientHtml = `<button class="btn-link-action" data-testid="btn-vincular-${mov.id}" onclick="abrirBuscadorClientes(${mov.id})"><i class="fa-solid fa-link"></i> Vincular Cliente</button>`;
        }

        // Importes
        const debitoVal = parseFloat(mov.debito);
        const creditoVal = parseFloat(mov.credito);
        
        const debitoHtml = debitoVal > 0 
            ? `<span class="debit-value">- ${currencyFormatter.format(debitoVal)}</span>`
            : '';
            
        const creditoHtml = creditoVal > 0 
            ? `<span class="credit-value">+ ${currencyFormatter.format(creditoVal)}</span>`
            : '';
            
        const refHtml = mov.referencia 
            ? `<span style="font-family: monospace; font-size: 13px;">${mov.referencia}</span>`
            : '<span style="color: var(--text-muted); opacity: 0.5;">-</span>';
            
        const conceptoLimpio = mov.concepto.replace(/\r?\n/g, ' ');
        tr.innerHTML = `
            <td style="white-space: nowrap; font-weight: 500;">${fechaStr}</td>
            <td style="font-weight: 500; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;" title="${mov.concepto}">${conceptoLimpio}</td>
            <td>${badgeHtml}${iaBadgeHtml}</td>
            <td style="text-align: right;">${debitoHtml}</td>
            <td style="text-align: right;">${creditoHtml}</td>
            <td>${refHtml}</td>
            <td>${clientHtml}</td>
            <td style="text-align: right;" class="balance-value">${currencyFormatter.format(mov.saldo_resultante)}</td>
        `;
        
        tbody.appendChild(tr);
    });
}

function getIconoTipo(tipo) {
    switch (tipo) {
        case 'Transferencia': return '<i class="fa-solid fa-arrow-right-arrow-left"></i>';
        case 'Depósito': return '<i class="fa-solid fa-money-bill-trend-up"></i>';
        case 'Impuestos': return '<i class="fa-solid fa-percent"></i>';
        case 'Gasto Comisión': return '<i class="fa-solid fa-hand-holding-dollar"></i>';
        default: return '<i class="fa-solid fa-circle-question"></i>';
    }
}

/**
 * Configura los eventos del componente Drag & Drop
 */
function configurarDragAndDrop() {
    const zone = document.getElementById('drag-drop-zone');
    const fileInput = document.getElementById('file-input');
    
    // Al hacer clic, simular clic en input file
    zone.addEventListener('click', () => {
        fileInput.click();
    });
    
    fileInput.addEventListener('change', (e) => {
        if (e.target.files.length > 0) {
            subirArchivo(e.target.files[0]);
        }
    });
    
    // Eventos drag
    ['dragenter', 'dragover'].forEach(eventName => {
        zone.addEventListener(eventName, (e) => {
            e.preventDefault();
            e.stopPropagation();
            zone.classList.add('dragover');
        }, false);
    });
    
    ['dragleave', 'drop'].forEach(eventName => {
        zone.addEventListener(eventName, (e) => {
            e.preventDefault();
            e.stopPropagation();
            zone.classList.remove('dragover');
        }, false);
    });
    
    zone.addEventListener('drop', (e) => {
        const dt = e.dataTransfer;
        const files = dt.files;
        if (files.length > 0) {
            subirArchivo(files[0]);
        }
    }, false);
}

/**
 * Sube el archivo Excel al backend
 */
async function subirArchivo(file) {
    if (!currentAccountId) {
        Swal.fire({
            icon: 'error',
            title: 'Error',
            text: 'No hay ninguna cuenta bancaria activa seleccionada.'
        });
        return;
    }
    
    // Validar extensión
    const extension = file.name.split('.').pop().toLowerCase();
    if (extension !== 'xlsx' && extension !== 'xls') {
        Swal.fire({
            icon: 'error',
            title: 'Formato Inválido',
            text: 'Únicamente se soportan archivos Excel (.xlsx, .xls).'
        });
        return;
    }
    
    const formData = new FormData();
    formData.append('archivo', file);
    
    try {
        Swal.fire({
            title: 'Procesando extracto',
            html: '<p style="margin-bottom: 10px;">Filtrando duplicados, cruzando CUIT/CBU de clientes y clasificando movimientos nuevos...</p>',
            allowOutsideClick: false,
            allowEscapeKey: false,
            showConfirmButton: false,
            didOpen: () => {
                Swal.showLoading();
            }
        });
        
        const response = await fetch(`${API_BASE_URL}/${currentAccountId}/ingesta`, {
            method: 'POST',
            body: formData
        });
        
        const result = await response.json();
        
        Swal.close();
        
        if (result.success) {
            const iaConecto = result.data.estadoIA === 'ONLINE';
            let iaStatusHtml = '';
            if (iaConecto) {
                iaStatusHtml = `
                    <li style="color: #38bdf8;"><i class="fa-solid fa-bolt"></i> Resueltos por Reglas / CUIT directo: <strong>${result.data.clasificadosRegla || 0}</strong></li>
                    <li style="color: #a78bfa;"><i class="fa-solid fa-brain"></i> Clasificados por IA (Gemini): <strong>${result.data.clasificadosIA || 0}</strong></li>
                `;
            } else {
                iaStatusHtml = `
                    <li style="color: #ef4444; font-weight: 700;">
                        <i class="fa-solid fa-triangle-exclamation"></i> 🚨 <strong>ALERTA CRÍTICA: El servicio Gemini NO se conectó (${result.data.estadoIA || 'SIN_SERVICIO'}).</strong>
                        Los movimientos se importaron solo con reglas fijas de contingencia (0 clasificados por IA).
                    </li>
                `;
            }

            Swal.fire({
                icon: iaConecto ? 'success' : 'warning',
                title: iaConecto ? 'Ingesta Procesada con Éxito' : '⚠️ Atención: Ingesta sin Servicio de IA (Gemini Falló)',
                html: `
                    <div style="text-align: left; padding: 10px;">
                        <p style="margin-bottom: 8px;"><strong>Detalle de la importación:</strong></p>
                        <ul style="line-height: 1.6;">
                            <li>Total leídos en Excel: <strong>${result.data.total}</strong></li>
                            <li style="color: var(--success);">Nuevos insertados: <strong>${result.data.insertados}</strong></li>
                            <li style="color: var(--warning);">Duplicados omitidos instantáneamente: <strong>${result.data.duplicados}</strong></li>
                            ${iaStatusHtml}
                        </ul>
                    </div>
                `,
                confirmButtonColor: iaConecto ? '#8b5cf6' : '#dc2626'
            });
            
            // Recargar datos para refrescar grilla e inicializar saldo consolidado
            inicializarDashboard();
        } else {
            Swal.fire({
                icon: 'error',
                title: 'Error en Ingesta',
                text: result.message || 'Ocurrió un error al procesar el extracto.'
            });
        }
    } catch (error) {
        console.error('Error al subir archivo:', error);
        Swal.fire({
            icon: 'error',
            title: 'Error del Servidor',
            text: 'Hubo una falla al conectar con el servidor para procesar el archivo.'
        });
    } finally {
        // Limpiar input file para permitir volver a cargar el mismo archivo
        document.getElementById('file-input').value = '';
    }
}

/**
 * Configura los filtros de búsqueda y de sentido transaccional
 */
function configurarFiltros() {
    const busquedaInput = document.getElementById('filtro-busqueda');
    const tipoSelect = document.getElementById('filtro-tipo');
    const resetBtn = document.getElementById('btn-limpiar-filtros');
    const clienteInput = document.getElementById('filtro-cliente');
    const montoInput = document.getElementById('filtro-monto');
    
    busquedaInput.addEventListener('input', () => {
        clearTimeout(debounceTimer);
        debounceTimer = setTimeout(() => {
            cargarMovimientos();
        }, 300);
    });
    
    tipoSelect.addEventListener('change', () => {
        cargarMovimientos();
    });
    
    if (clienteInput) {
        clienteInput.addEventListener('input', () => {
            clearTimeout(debounceTimer);
            debounceTimer = setTimeout(() => {
                aplicarFiltrosYRenderizar();
            }, 300);
        });
    }
    
    if (montoInput) {
        montoInput.addEventListener('input', () => {
            clearTimeout(debounceTimer);
            debounceTimer = setTimeout(() => {
                aplicarFiltrosYRenderizar();
            }, 300);
        });
    }
    
    resetBtn.addEventListener('click', () => {
        busquedaInput.value = '';
        tipoSelect.value = 'TODOS';
        if (clienteInput) clienteInput.value = '';
        if (montoInput) montoInput.value = '';
        actualizarSegmentedControlUI('TODOS');
        sortField = 'none';
        sortOrder = 'none';
        actualizarSortUI();
        cargarMovimientos();
    });

    // Eventos del Segmented Control
    const segmentButtons = document.querySelectorAll('#control-sentido .btn-segment');
    segmentButtons.forEach(btn => {
        btn.addEventListener('click', () => {
            const value = btn.getAttribute('data-value');
            actualizarSegmentedControlUI(value);
            aplicarFiltrosYRenderizar();
        });
    });

    // Eventos de click en las cabeceras de columna (Ordenamiento dinámico)
    const thFecha = document.getElementById('th-fecha');
    const thDebito = document.getElementById('th-debito');
    const thCredito = document.getElementById('th-credito');
    
    if (thFecha) {
        thFecha.addEventListener('click', (e) => {
            if (e.target.classList.contains('resizer')) return;
            toggleSort('fecha');
        });
    }
    
    if (thDebito) {
        thDebito.addEventListener('click', (e) => {
            if (e.target.classList.contains('resizer')) return;
            toggleSort('debito');
        });
    }
    
    if (thCredito) {
        thCredito.addEventListener('click', (e) => {
            if (e.target.classList.contains('resizer')) return;
            toggleSort('credito');
        });
    }

    // Filtros de Cheques
    const chequeBusquedaInput = document.getElementById('filtro-cheque-busqueda');
    const chequeEstadoSelect = document.getElementById('filtro-cheque-estado');
    const chequeResetBtn = document.getElementById('btn-limpiar-filtros-cheques');
    
    if (chequeBusquedaInput) {
        chequeBusquedaInput.addEventListener('input', () => {
            clearTimeout(debounceChequeTimer);
            debounceChequeTimer = setTimeout(() => {
                aplicarFiltrosYRenderizarCheques();
            }, 300);
        });
    }
    
    if (chequeEstadoSelect) {
        chequeEstadoSelect.addEventListener('change', () => {
            aplicarFiltrosYRenderizarCheques();
        });
    }
    
    if (chequeResetBtn) {
        chequeResetBtn.addEventListener('click', () => {
            chequeBusquedaInput.value = '';
            chequeEstadoSelect.value = 'TODOS';
            aplicarFiltrosYRenderizarCheques();
        });
    }

    const btnReintentarCache = document.getElementById('btn-reintentar-cheques-cache');
    if (btnReintentarCache) {
        btnReintentarCache.addEventListener('click', () => {
            cargarCheques();
        });
    }

    const btnReintentarError = document.getElementById('btn-reintentar-cheques-error');
    if (btnReintentarError) {
        btnReintentarError.addEventListener('click', () => {
            cargarCheques();
        });
    }
}

/**
 * Actualiza visualmente el estado activo del control segmentado y cabeceras
 */
function actualizarSegmentedControlUI(value) {
    filtroSentido = value;
    
    // Segmented buttons
    const buttons = document.querySelectorAll('#control-sentido .btn-segment');
    buttons.forEach(btn => {
        if (btn.getAttribute('data-value') === value) {
            btn.classList.add('active');
        } else {
            btn.classList.remove('active');
        }
    });
}

/**
 * Alterna el estado de ordenamiento para un campo dado
 */
function toggleSort(field) {
    if (sortField !== field) {
        sortField = field;
        sortOrder = 'asc';
    } else {
        if (sortOrder === 'asc') {
            sortOrder = 'desc';
        } else if (sortOrder === 'desc') {
            sortOrder = 'none';
            sortField = 'none';
        } else {
            sortOrder = 'asc';
        }
    }
    
    actualizarSortUI();
    aplicarFiltrosYRenderizar();
}

/**
 * Actualiza visualmente los indicadores de ordenamiento en los encabezados
 */
function actualizarSortUI() {
    const headers = {
        'fecha': document.getElementById('th-fecha'),
        'debito': document.getElementById('th-debito'),
        'credito': document.getElementById('th-credito')
    };
    
    Object.keys(headers).forEach(field => {
        const th = headers[field];
        if (!th) return;
        
        const indicator = th.querySelector('.sort-indicator');
        if (!indicator) return;
        
        if (sortField === field && sortOrder !== 'none') {
            th.classList.add('sorted');
            indicator.style.opacity = '1';
            if (sortOrder === 'asc') {
                indicator.innerHTML = '<i class="fa-solid fa-sort-up"></i>';
            } else {
                indicator.innerHTML = '<i class="fa-solid fa-sort-down"></i>';
            }
        } else {
            th.classList.remove('sorted');
            indicator.style.opacity = '0.3';
            indicator.innerHTML = '<i class="fa-solid fa-sort"></i>';
        }
    });
}

/**
 * Controla la visualización del overlay de carga
 */
function mostrarLoading(show, text = 'Procesando...') {
    const overlay = document.getElementById('loader-overlay');
    const textElem = document.getElementById('loader-text');
    
    if (show) {
        textElem.textContent = text;
        overlay.style.display = 'flex';
    } else {
        overlay.style.display = 'none';
    }
}

/**
 * Configura la acción para colapsar y expandir el panel lateral
 */
function configurarSidebarToggle() {
    const toggleBtn = document.getElementById('btn-toggle-sidebar');
    const container = document.querySelector('main.container');
    
    if (!toggleBtn || !container) return;
    
    // Sincronizar el estado inicial al cargar
    if (container.classList.contains('sidebar-collapsed')) {
        toggleBtn.innerHTML = '<i class="fa-solid fa-columns"></i> <span>Mostrar Panel Lateral</span>';
    } else {
        toggleBtn.innerHTML = '<i class="fa-solid fa-columns"></i> <span>Ocultar Panel Lateral</span>';
    }
    
    toggleBtn.addEventListener('click', () => {
        container.classList.toggle('sidebar-collapsed');
        
        if (container.classList.contains('sidebar-collapsed')) {
            toggleBtn.innerHTML = '<i class="fa-solid fa-columns"></i> <span>Mostrar Panel Lateral</span>';
        } else {
            toggleBtn.innerHTML = '<i class="fa-solid fa-columns"></i> <span>Ocultar Panel Lateral</span>';
        }
    });
}

/**
 * Inicializa el redimensionamiento manual de las columnas de la tabla de movimientos
 * con lógica tipo Excel (anclaje izquierdo y absorción de la columna de la derecha)
 */
function inicializarResizableColumns() {
    const table = document.getElementById('movements-table');
    if (!table) return;

    const ths = table.querySelectorAll('th');
    
    // Función para calcular y aplicar el ancho total de la tabla en base a sus columnas
    const ajustarAnchoTabla = () => {
        let totalWidth = 0;
        ths.forEach(th => {
            const wStr = th.style.width;
            let w = th.offsetWidth;
            if (wStr && wStr.endsWith('px')) {
                w = parseFloat(wStr);
            }
            totalWidth += w;
        });
        table.style.width = `${totalWidth}px`;
    };

    // 1. Cargar anchos desde localStorage si existen o inicializar todos en píxeles
    const storedWidths = localStorage.getItem('lamda_banco_column_widths');
    if (storedWidths) {
        try {
            const widths = JSON.parse(storedWidths);
            ths.forEach((th, idx) => {
                if (widths[idx]) {
                    th.style.width = widths[idx];
                }
            });
            ajustarAnchoTabla();
        } catch (e) {
            console.error('Error al parsear anchos guardados:', e);
        }
    } else {
        // Inicializar todas las columnas con su ancho offsetWidth en píxeles
        // para garantizar que la grilla tenga anchos fijos y se comporte de forma predecible
        ths.forEach((th) => {
            th.style.width = `${th.offsetWidth}px`;
        });
        ajustarAnchoTabla();
    }

    // 2. Configurar eventos de mouse para cada resizer
    ths.forEach((th, idx) => {
        const resizer = th.querySelector('.resizer');
        if (!resizer) return;

        resizer.addEventListener('mousedown', (e) => {
            e.preventDefault();
            const startX = e.clientX;
            const startWidth = th.offsetWidth;
            
            resizer.classList.add('resizing');
            
            const onMouseMove = (moveEvent) => {
                const dX = moveEvent.clientX - startX;
                // Solo modificamos el ancho de la columna actual, previniendo que encoja por debajo de 60px
                th.style.width = `${Math.max(60, startWidth + dX)}px`;
                // Ajustar dinámicamente el ancho de la tabla para acompañar el arrastre
                ajustarAnchoTabla();
            };
            
            const onMouseUp = () => {
                document.removeEventListener('mousemove', onMouseMove);
                document.removeEventListener('mouseup', onMouseUp);
                resizer.classList.remove('resizing');
                
                // Guardar los nuevos anchos en localStorage
                const currentWidths = Array.from(ths).map(t => `${t.offsetWidth}px`);
                localStorage.setItem('lamda_banco_column_widths', JSON.stringify(currentWidths));
            };
            
            document.addEventListener('mousemove', onMouseMove);
            document.addEventListener('mouseup', onMouseUp);
        });
    });
}

/**
 * Obtiene y cachea el listado completo de clientes en Búnker
 */
async function cargarClientesBunker() {
    try {
        const response = await fetch('/facturacion/cuentas-bancarias/bunker-clientes');
        if (!response.ok) {
            throw new Error(`Error ${response.status} al cargar clientes`);
        }
        const result = await response.json();
        if (result.success) {
            clientesBunker = result.data || [];
            console.log(`✅ [BANCARIO-FRONT] Se cargaron ${clientesBunker.length} clientes de Búnker.`);
        }
    } catch (e) {
        console.error('❌ [BANCARIO-FRONT] Error cargando clientes de Búnker:', e);
    }
}

/**
 * Extrae YYYY-MM-DD en huso horario Argentina sin corrimiento UTC-3.
 */
function extraerFechaCorteYmd(fechaRaw) {
    if (!fechaRaw) return null;
    if (typeof fechaRaw === 'string') {
        const s = fechaRaw.trim();
        const mPure = s.match(/^(\d{4}-\d{2}-\d{2})(?:[T ](?:00|03):00:00(?:\.0+)?(?:Z)?)?$/i);
        if (mPure) return mPure[1];
    }
    const d = new Date(fechaRaw);
    if (isNaN(d.getTime())) return null;
    return d.toLocaleDateString('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' });
}

function formatearYmdALatam(ymd) {
    if (!ymd || !/^\d{4}-\d{2}-\d{2}$/.test(String(ymd))) return '';
    const [y, m, d] = String(ymd).split('-');
    return `${d}/${m}/${y}`;
}

/**
 * Consulta en tiempo real la simulación de financiación y composición de saldo de una cuenta corriente
 */
async function consultarSimulacionFinanciacionBancaria(codigoBunker, cuentaIdHint, montoMov, fechaCorte = null) {
    if (!codigoBunker && !cuentaIdHint) return null;
    try {
        let ccId = cuentaIdHint || null;
        if (!ccId && codigoBunker) {
            const rCtas = await fetch(`${LOGISTICA_API_BASE}/api/logistica/bunker/cuentas-corrientes?cliente=${encodeURIComponent(codigoBunker)}`).then(r => r.json()).catch(() => null);
            const listaCtas = Array.isArray(rCtas?.data) ? rCtas.data : (rCtas?.data?.id ? [rCtas.data] : []);
            const ctaPrincipal = listaCtas.find(x => x.nombre_cuenta === 'Cuenta Principal') || listaCtas[0];
            if (ctaPrincipal && (ctaPrincipal.cuenta_corriente_id || ctaPrincipal.id)) {
                ccId = ctaPrincipal.cuenta_corriente_id || ctaPrincipal.id;
            }
        }
        if (!ccId) return null;

        const fechaCorteYmd = fechaCorte ? (extraerFechaCorteYmd(fechaCorte) || String(fechaCorte)) : '';
        const qsCorte = fechaCorteYmd ? `&fecha_corte=${encodeURIComponent(fechaCorteYmd)}` : '';
        const qsCorteOnly = fechaCorteYmd ? `?fecha_corte=${encodeURIComponent(fechaCorteYmd)}` : '';

        const [rComp, rSalv] = await Promise.all([
            fetch(`${LOGISTICA_API_BASE}/api/logistica/bunker/cuentas-corrientes/${ccId}/composicion-saldo?simular_monto=${encodeURIComponent(montoMov || 0)}${qsCorte}`).then(r => r.json()).catch(() => null),
            fetch(`${LOGISTICA_API_BASE}/api/logistica/bunker/cuentas-corrientes/${ccId}/salvavidas-simulacion${qsCorteOnly}`).then(r => r.json()).catch(() => null)
        ]);
        const comp = rComp?.data || null;
        const salv = rSalv?.data || null;
        const sim = comp?.simulacion_pago || null;
        return { ccId, comp, salv, sim, fechaCorteYmd };
    } catch (err) {
        console.warn('⚠️ [BANCARIO-FRONT] No se pudo consultar simulación de financiación:', err);
        return null;
    }
}

/**
 * Resuelve de forma determinista la opción preseleccionada de financiación en modales bancarios:
 * - Si `salvavidas_modo === 'ACTIVO'` y hay financiación exigible > 0: prohibido `BONIFICAR` por defecto;
 *   elige `DESGLOSAR_ARCA` si hay comprobantes fiscales ARCA (o preferencia ARCA), si no `DESGLOSAR_INTERNA`.
 * - En cualquier otro modo (`HEREDAR_LISTA`, `SOMBRA`, `EXCLUIDO`), mantiene `BONIFICAR`.
 */
function resolverPoliticaFinanciacionModalBanco(infoFin, clientObj, finActivaConIva) {
    const polBackend = infoFin?.sim?.politica_imputacion_default
        || infoFin?.comp?.politica_imputacion_default
        || infoFin?.salv?.politica_imputacion_default
        || null;
    if (polBackend && polBackend.modo_banco) {
        return polBackend;
    }

    const salvModo = String(
        infoFin?.salv?.reglas_aplicadas?.salvavidas_modo
        || infoFin?.comp?.salvavidas_modo
        || clientObj?.salvavidas_modo
        || 'HEREDAR_LISTA'
    ).trim().toUpperCase();
    const esActivo = (salvModo === 'ACTIVO' || salvModo === 'HABILITADO');
    const finNum = Number(finActivaConIva || 0);

    if (!esActivo || finNum <= 0.005) {
        return {
            salvavidas_modo: salvModo,
            debe_cobrar_financiacion: false,
            destino_fiscal: null,
            modo_banco: 'BONIFICAR',
            motivo: !esActivo ? 'SALVAVIDAS_NO_ACTIVO' : 'SIN_FINANCIACION_EXIGIBLE'
        };
    }

    const capas = Array.isArray(infoFin?.comp?.capas)
        ? infoFin.comp.capas
        : (Array.isArray(infoFin?.salv?.capas_simuladas) ? infoFin.salv.capas_simuladas : []);
    const flags = capas.map(c => {
        if (c.es_fiscal_arca === true || c.es_fiscal_arca === false) return c.es_fiscal_arca;
        const desc = String(c.descripcion || c.comprobante_descripcion || '');
        if (/\b(CAE:|Factura\s+[ABC]\s+0032|0032-\d)/i.test(desc)) return true;
        if (/\b(X0090|Fac\s+X|Rem\s+X|Interna)/i.test(desc)) return false;
        return null;
    });
    const tieneArca = flags.some(v => v === true);
    const todasInternas = flags.length > 0 && flags.every(v => v === false);
    const pref = String(
        infoFin?.comp?.preferencia_facturacion
        || clientObj?.preferencia_facturacion
        || 'PREGUNTAR'
    ).trim().toUpperCase();

    let destino = 'INTERNA';
    if (tieneArca) destino = 'ARCA';
    else if (todasInternas) destino = 'INTERNA';
    else if (pref === 'ARCA') destino = 'ARCA';

    return {
        salvavidas_modo: salvModo,
        debe_cobrar_financiacion: true,
        destino_fiscal: destino,
        modo_banco: destino === 'ARCA' ? 'DESGLOSAR_ARCA' : 'DESGLOSAR_INTERNA',
        motivo: tieneArca ? 'DEUDA_CON_COMPROBANTES_ARCA' : (todasInternas ? 'DEUDA_100_INTERNA' : 'PREFERENCIA_CLIENTE_O_INTERNA')
    };
}

/**
 * Calcula de forma pura la proyección de saldo de capital y habilitación del ajuste automático
 * según la opción de financiación seleccionada en el modal bancario.
 */
function calcularProyeccionModalBanco({ saldo = 0, montoMov = 0, esDebito = false, sim = null, finActivaConIva = 0, modoSeleccionado = 'BONIFICAR' } = {}) {
    const modo = String(modoSeleccionado || 'BONIFICAR').trim().toUpperCase();
    const saldoNum = parseFloat(saldo) || 0;
    const montoNum = parseFloat(montoMov) || 0;
    const finNum = Number(finActivaConIva || 0);
    const antiCascadaActiva = Boolean(!esDebito && (sim?.anti_cascada_activa || sim?.politica_imputacion_default?.anti_cascada_activa));
    const motivoAntiCascada = sim?.motivo_anti_cascada || sim?.politica_imputacion_default?.motivo || null;
    const finOmitidaAntiCascada = Number(sim?.financiacion_omitida_anti_cascada_con_iva ?? sim?.politica_imputacion_default?.financiacion_omitida_con_iva ?? 0);
    const esDesglose = Boolean(!esDebito && (modo === 'DESGLOSAR_INTERNA' || modo === 'DESGLOSAR_ARCA') && finNum > 0.005 && sim);

    let diagnosticoPago = null;
    if (!esDebito && saldoNum > 0.005 && montoNum > 0.005) {
        const totalExigible = parseFloat((saldoNum + finNum).toFixed(2));
        if (finNum > 0.005 && Math.abs(montoNum - totalExigible) <= 5.00) {
            diagnosticoPago = {
                codigo: 'INCLUYE_FINANCIACION',
                badge: '✓ Incluye financiación exacta',
                detalle: 'Cubre capital + financiación',
                color: '#4ade80',
                bg: 'rgba(34, 197, 94, 0.16)',
                border: 'rgba(34, 197, 94, 0.45)'
            };
        } else if (Math.abs(montoNum - saldoNum) <= 5.00) {
            diagnosticoPago = {
                codigo: 'SOLO_CAPITAL',
                badge: finNum > 0.005 ? 'Pagó solo el capital' : '✓ Cubre el saldo exacto',
                detalle: finNum > 0.005 ? 'Sin la financiación devengada' : 'Sin financiación pendiente',
                color: finNum > 0.005 ? '#38bdf8' : '#4ade80',
                bg: finNum > 0.005 ? 'rgba(56, 189, 248, 0.16)' : 'rgba(34, 197, 94, 0.16)',
                border: finNum > 0.005 ? 'rgba(56, 189, 248, 0.45)' : 'rgba(34, 197, 94, 0.45)'
            };
        } else if (montoNum < saldoNum - 5.00) {
            diagnosticoPago = {
                codigo: 'PARCIAL',
                badge: 'Pago parcial',
                detalle: 'Cubre parte del capital',
                color: '#fbbf24',
                bg: 'rgba(245, 158, 11, 0.16)',
                border: 'rgba(245, 158, 11, 0.45)'
            };
        } else if (montoNum > totalExigible + 5.00) {
            diagnosticoPago = {
                codigo: 'EXCEDENTE',
                badge: 'Excede total exigible',
                detalle: 'Generará saldo a favor',
                color: '#c084fc',
                bg: 'rgba(192, 132, 252, 0.16)',
                border: 'rgba(192, 132, 252, 0.45)'
            };
        } else if (finNum > 0.005 && montoNum > saldoNum + 5.00) {
            diagnosticoPago = {
                codigo: 'PARCIAL',
                badge: 'Pago parcial de financiación',
                detalle: 'Supera capital pero no cubre el total c/fin.',
                color: '#fbbf24',
                bg: 'rgba(245, 158, 11, 0.16)',
                border: 'rgba(245, 158, 11, 0.45)'
            };
        }
    }

    let capCancelado = montoNum;
    let intConIva = 0;
    let saldoProyectado = 0;
    let permitirAjusteAuto = false;

    if (esDesglose) {
        capCancelado = Number(sim.capital_cancelado_total || 0);
        intConIva = Number(sim.financiacion_con_iva_cancelada || 0);
        saldoProyectado = parseFloat((saldoNum - capCancelado).toFixed(2));
        // Resguardo: en desglose con financiación cobrada nunca ofrecer ajuste automático que condone el remanente
        permitirAjusteAuto = false;
    } else {
        saldoProyectado = parseFloat((esDebito ? (saldoNum + montoNum) : (saldoNum - montoNum)).toFixed(2));
        const diferenciaTemp = parseFloat(Math.abs(saldoProyectado).toFixed(2));
        // Blindaje: jamás ofrecer ajuste automático de redondeo cuando es excedente por bonificar financiación o supera $100
        const esExcedenteBonifFin = Boolean(!esDebito && modo === 'BONIFICAR' && finNum > 0.005 && saldoProyectado < -0.005);
        permitirAjusteAuto = !esExcedenteBonifFin && diferenciaTemp > 0.001 && diferenciaTemp <= 100.00;
    }

    const diferenciaAbs = parseFloat(Math.abs(saldoProyectado).toFixed(2));
    const preTildarAjusteAuto = Boolean(!esDebito && antiCascadaActiva && !esDesglose && permitirAjusteAuto && diferenciaAbs > 0.001 && diferenciaAbs <= 5.00);
    const fmtAbs = currencyFormatter.format(diferenciaAbs);
    let label = '$0.00 (Al Día)';
    let color = '#4ade80';
    let chipLabel = 'Saldo: $0,00';
    if (saldoProyectado > 0.001) {
        label = `DEBE ${fmtAbs}`;
        color = '#fca5a5';
        chipLabel = `Debe: ${fmtAbs}`;
    } else if (saldoProyectado < -0.001) {
        label = `A FAVOR ${fmtAbs}`;
        color = '#86efac';
        chipLabel = `A favor: ${fmtAbs}`;
    }

    return {
        modo,
        esDesglose,
        antiCascadaActiva,
        motivoAntiCascada,
        finOmitidaAntiCascada,
        saldoProyectado,
        diferenciaAbs,
        label,
        chipLabel,
        color,
        capCancelado,
        intConIva,
        permitirAjusteAuto,
        preTildarAjusteAuto,
        diagnosticoPago
    };
}

/**
 * Actualiza dinámicamente el Saldo de Capital Resultante, el banner inferior / ajuste automático
 * y el resaltado visual del radio activo en los modales bancarios.
 */
function aplicarProyeccionEnDomModalBanco({
    radioName,
    saldoElId,
    subtituloElId,
    bannerElId,
    chkAjusteId,
    saldo,
    montoMov,
    esDebito = false,
    sim = null,
    finActivaConIva = 0,
    modoSeleccionado = 'BONIFICAR',
    esUniversal = false
}) {
    const proy = calcularProyeccionModalBanco({ saldo, montoMov, esDebito, sim, finActivaConIva, modoSeleccionado });
    const saldoEl = saldoElId ? document.getElementById(saldoElId) : null;
    const subEl = subtituloElId ? document.getElementById(subtituloElId) : null;
    const bannerEl = bannerElId ? document.getElementById(bannerElId) : null;

    if (saldoEl) {
        saldoEl.textContent = proy.label;
        saldoEl.style.color = proy.color;
    }

    if (subEl) {
        if (proy.esDesglose) {
            subEl.textContent = `Imputa ${currencyFormatter.format(proy.capCancelado)} a capital + ${currencyFormatter.format(proy.intConIva)} a financiación`;
            subEl.style.display = 'block';
        } else {
            subEl.textContent = '';
            subEl.style.display = 'none';
        }
    }

    if (bannerEl) {
        if (proy.esDesglose) {
            const esArca = proy.modo === 'DESGLOSAR_ARCA';
            const destinoTexto = esArca
                ? 'Se generará un borrador en Facturación ARCA (Pto. Vta. 0032) para revisión y emisión manual posterior.'
                : 'Se generará un borrador en Aprobación Interna (Pto. Vta. 0090 — Sin ARCA) para revisión posterior.';
            if (proy.saldoProyectado > 0.001) {
                bannerEl.innerHTML = `
                    <div style="margin-top: 8px; padding: 8px 12px; background: rgba(245, 158, 11, 0.12); border: 1px solid rgba(245, 158, 11, 0.4); border-radius: 8px; font-size: 11.5px; color: #fde68a; line-height: 1.35;">
                        <i class="fa-solid fa-circle-info" style="color: #fbbf24;"></i> Con esta imputación se cobrará financiación y quedará un <strong>saldo de capital pendiente de ${currencyFormatter.format(proy.saldoProyectado)}</strong> sobre el comprobante (no queda en $0,00). ${destinoTexto}
                    </div>
                `;
            } else if (proy.saldoProyectado < -0.001) {
                bannerEl.innerHTML = `
                    <div style="margin-top: 8px; padding: 8px 12px; background: rgba(34, 197, 94, 0.12); border: 1px solid rgba(34, 197, 94, 0.35); border-radius: 8px; font-size: 11.5px; color: #86efac; line-height: 1.35;">
                        <i class="fa-solid fa-circle-check"></i> Se cancelará el capital y la financiación, quedando un saldo a favor de <strong>${currencyFormatter.format(proy.diferenciaAbs)}</strong>. ${destinoTexto}
                    </div>
                `;
            } else {
                bannerEl.innerHTML = `
                    <div style="margin-top: 8px; padding: 8px 12px; background: rgba(34, 197, 94, 0.12); border: 1px solid rgba(34, 197, 94, 0.35); border-radius: 8px; font-size: 11.5px; color: #4ade80; line-height: 1.35;">
                        <i class="fa-solid fa-circle-check"></i> Con este cobro se cancela el 100% del capital y la financiación, quedando la cuenta en <strong>$0.00 (Al Día)</strong>. ${destinoTexto}
                    </div>
                `;
            }
        } else if (proy.diferenciaAbs > 0.001 && proy.permitirAjusteAuto) {
            const antiBannerHtml = proy.antiCascadaActiva ? `
                <div style="margin-top: 8px; padding: 7px 10px; background: rgba(16, 185, 129, 0.14); border: 1px solid rgba(16, 185, 129, 0.4); border-radius: 8px; font-size: 11px; color: #a7f3d0; line-height: 1.35;">
                    🛡️ <strong>Regla Anti-Cascada:</strong> la financiación residual (${currencyFormatter.format(proy.finOmitidaAntiCascada)}) se bonifica automáticamente (${proy.motivoAntiCascada === 'CIERRE_REMANENTE_POST_DESGLOSE' ? 'cierre ≤ 4 días post-desglose' : 'bajo umbral $ 500'}).
                </div>
            ` : '';
            bannerEl.innerHTML = `
                ${antiBannerHtml}
                <div style="margin-top: 8px; padding: 9px 11px; background: rgba(139, 92, 246, 0.12); border: 1px solid rgba(139, 92, 246, 0.35); border-radius: 8px;">
                    <label style="display: flex; align-items: flex-start; gap: 9px; cursor: pointer; margin: 0;">
                        <input type="checkbox" id="${chkAjusteId}" ${proy.preTildarAjusteAuto ? 'checked' : ''} style="width: 17px; height: 17px; margin-top: 2px; accent-color: #8b5cf6; cursor: pointer;">
                        <div style="flex: 1;">
                            <div style="font-size: 11.8px; font-weight: 700; color: #c084fc;">Aplicar ajuste de redondeo (${currencyFormatter.format(proy.diferenciaAbs)})</div>
                            <div style="font-size: 10.8px; color: #cbd5e1; line-height: 1.3; margin-top: 1px;">
                                Deja la cuenta corriente en <strong style="color: #4ade80;">$0,00 (Al Día)</strong>.
                            </div>
                        </div>
                    </label>
                </div>
            `;
        } else if (proy.diferenciaAbs > 0.001) {
            const esFavor = proy.saldoProyectado < -0.001;
            const bgInfo = esFavor ? 'rgba(34, 197, 94, 0.12)' : 'rgba(245, 158, 11, 0.12)';
            const bdInfo = esFavor ? 'rgba(34, 197, 94, 0.35)' : 'rgba(245, 158, 11, 0.35)';
            const txInfo = esFavor ? '#86efac' : '#fde68a';
            const msgInfo = esFavor
                ? `Al bonificar la financiación, el excedente real quedará como <strong>saldo a favor de ${currencyFormatter.format(proy.diferenciaAbs)}</strong> (ajuste de redondeo deshabilitado).`
                : `Quedará un <strong>saldo pendiente de ${currencyFormatter.format(proy.diferenciaAbs)}</strong> en la cuenta corriente.`;
            bannerEl.innerHTML = `
                <div style="margin-top: 8px; padding: 8px 11px; background: ${bgInfo}; border: 1px solid ${bdInfo}; border-radius: 8px; font-size: 11.3px; color: ${txInfo}; line-height: 1.35;">
                    <i class="fa-solid fa-circle-info"></i> ${msgInfo}
                </div>
            `;
        } else {
            const antiBannerZero = proy.antiCascadaActiva ? `
                <div style="margin-top: 8px; padding: 8px 10px; background: rgba(16, 185, 129, 0.14); border: 1px solid rgba(16, 185, 129, 0.4); border-radius: 8px; font-size: 11px; color: #a7f3d0; line-height: 1.35;">
                    🛡️ <strong>Regla Anti-Cascada activa:</strong> financiación residual (${currencyFormatter.format(proy.finOmitidaAntiCascada)}) bonificada automáticamente para cerrar en cero.
                </div>
            ` : '';
            bannerEl.innerHTML = `
                ${antiBannerZero}
                <div style="margin-top: 8px; padding: 8px 12px; background: rgba(34, 197, 94, 0.12); border: 1px solid rgba(34, 197, 94, 0.3); border-radius: 8px; font-size: 12px; color: #4ade80; text-align: center;">
                    <i class="fa-solid fa-circle-check"></i> Con este movimiento, el capital ${esUniversal ? 'en' : 'de la'} cuenta corriente quedará exactamente en <strong>$0.00 (Al Día)</strong>.
                </div>
            `;
        }
    }

    if (radioName) {
        const bgInactive = esUniversal ? 'rgba(30, 41, 59, 0.85)' : 'rgba(15, 23, 42, 0.75)';
        document.querySelectorAll(`input[name="${radioName}"]`).forEach(radio => {
            const lbl = radio.closest('label');
            if (!lbl) return;
            if (!radio.checked) {
                lbl.style.background = bgInactive;
                lbl.style.border = '1px solid #475569';
                return;
            }
            if (radio.value === 'BONIFICAR') {
                lbl.style.background = 'rgba(34, 197, 94, 0.15)';
                lbl.style.border = '2px solid #22c55e';
            } else if (radio.value === 'DESGLOSAR_INTERNA') {
                lbl.style.background = 'rgba(245, 158, 11, 0.2)';
                lbl.style.border = '2px solid #f59e0b';
            } else if (radio.value === 'DESGLOSAR_ARCA') {
                lbl.style.background = 'rgba(56, 189, 248, 0.2)';
                lbl.style.border = '2px solid #38bdf8';
            }
        });
    }

    return proy;
}

/**
 * Helper único visual ("cero tablero de avión") para renderizar el selector de imputación
 * de financiación en ambos modales bancarios (sugerido y buscador universal).
 */
function renderizarAvisoDevolucionesPendientesBanco(infoFin) {
    if (!infoFin) return '';
    const devPend = infoFin?.salv?.devoluciones_pendientes_nc || infoFin?.comp?.devoluciones_pendientes_nc || null;
    if (!devPend || !devPend.tiene_pendientes || !Array.isArray(devPend.items) || devPend.items.length === 0) {
        return '';
    }
    const itemsHtml = devPend.items.map(it => {
        const fRet = it.fecha_retiro ? new Date(it.fecha_retiro).toLocaleDateString('es-AR', { timeZone: 'America/Argentina/Buenos_Aires', day: '2-digit', month: '2-digit', year: 'numeric' }) : '-';
        const skuTxt = it.articulo_numero ? `[${it.articulo_numero}] ` : '';
        const estTxt = (it.monto_estimado_con_iva !== null && Number(it.monto_estimado_con_iva) > 0)
            ? ` (~${currencyFormatter.format(Number(it.monto_estimado_con_iva))})`
            : '';
        return `<div style="font-size: 10.6px; color: #fde68a; line-height: 1.3;">• <strong>${skuTxt}${it.descripcion || 'Mercadería'}</strong> × ${it.cantidad} u. · Retiro: ${fRet}${estTxt}</div>`;
    }).join('');
    const totEst = Number(devPend.monto_estimado_total_con_iva || 0) > 0
        ? ` · NC est.: ${currencyFormatter.format(Number(devPend.monto_estimado_total_con_iva))}`
        : '';
    return `
        <div style="margin-top: 8px; padding: 8px 10px; background: rgba(245, 158, 11, 0.14); border: 1px solid rgba(245, 158, 11, 0.55); border-radius: 7px; text-align: left;">
            <div style="font-size: 11px; font-weight: 800; color: #fbbf24; margin-bottom: 3px;">
                📦 Devolución retirada en Hoja de Ruta pendiente de NC${totEst}
            </div>
            ${itemsHtml}
            <div style="font-size: 10.1px; color: #fde68a; margin-top: 3px;">
                Emití la Nota de Crédito en Mantenimiento antes de desglosar financiación.
            </div>
        </div>
    `;
}

function renderizarBloqueFinanciacionModalBanco({
    radioName,
    saldo,
    montoMov,
    esDebito = false,
    infoFin = null,
    clientObj = null,
    finActivaConIva = 0,
    finActivaNeta = 0,
    finActivaIva = 0,
    finHistBonif = 0,
    diasMaxMora = 0,
    polFin = null,
    defaultModo = 'BONIFICAR',
    esUniversal = false
}) {
    if (esDebito) return '';
    const avisoDevHtml = renderizarAvisoDevolucionesPendientesBanco(infoFin);
    if (finActivaConIva <= 0.005 || !infoFin?.sim) return avisoDevHtml;

    const sim = infoFin.sim;
    const salv = infoFin.salv;
    const reglas = salv?.reglas_aplicadas || {};
    const modoSwitch = String(reglas.modo_switch || polFin?.salvavidas_modo || 'HEREDAR_LISTA').toUpperCase();
    const esModoActivo = Boolean(polFin?.debe_cobrar_financiacion || modoSwitch === 'ACTIVO' || modoSwitch === 'HABILITADO');
    const esModoSombra = modoSwitch === 'SOMBRA' || modoSwitch === 'HEREDAR_LISTA';
    const cupoCom = sim.comodines_cupo_anual ?? reglas.cupo_cortesias_anual ?? 3;
    const dispCom = sim.comodines_disponibles_anio ?? reglas.cortesias_disponibles_anio ?? cupoCom;
    const capas = Array.isArray(salv?.capas_simuladas) ? salv.capas_simuladas : (Array.isArray(infoFin?.comp?.capas) ? infoFin.comp.capas : []);
    const urlPreviewPol = infoFin?.ccId
        ? `${LOGISTICA_API_BASE}/api/logistica/bunker/cuentas-corrientes/${infoFin.ccId}/reporte-pdf?tipo_doc=politicas_financiacion&inline=1`
        : '';

    const proyArca = calcularProyeccionModalBanco({ saldo, montoMov, esDebito, sim, finActivaConIva, modoSeleccionado: 'DESGLOSAR_ARCA' });
    const proyInt = calcularProyeccionModalBanco({ saldo, montoMov, esDebito, sim, finActivaConIva, modoSeleccionado: 'DESGLOSAR_INTERNA' });
    const proyBon = calcularProyeccionModalBanco({ saldo, montoMov, esDebito, sim, finActivaConIva, modoSeleccionado: 'BONIFICAR' });

    const badgeChip = (proy) => {
        const bg = proy.saldoProyectado > 0.001
            ? 'rgba(245,158,11,0.18)'
            : (proy.saldoProyectado < -0.001 ? 'rgba(56,189,248,0.18)' : 'rgba(34,197,94,0.18)');
        const bd = proy.saldoProyectado > 0.001
            ? 'rgba(245,158,11,0.45)'
            : (proy.saldoProyectado < -0.001 ? 'rgba(56,189,248,0.45)' : 'rgba(34,197,94,0.45)');
        const tx = proy.saldoProyectado > 0.001
            ? '#fde68a'
            : (proy.saldoProyectado < -0.001 ? '#7dd3fc' : '#4ade80');
        return `<span style="font-size: 10.5px; font-weight: 800; color: ${tx}; background: ${bg}; border: 1px solid ${bd}; padding: 2px 7px; border-radius: 999px; white-space: nowrap;">${proy.chipLabel}</span>`;
    };

    const opcionesDef = {
        DESGLOSAR_ARCA: {
            value: 'DESGLOSAR_ARCA',
            titleColor: '#38bdf8',
            accent: '#38bdf8',
            titulo: 'Cobrar financiación → Borrador ARCA (Pto. 32)',
            sub: `Imputa ${currencyFormatter.format(proyArca.capCancelado)} capital + ${currencyFormatter.format(proyArca.intConIva)} interés (sin emitir CAE)`,
            proy: proyArca,
            activeBg: 'rgba(56, 189, 248, 0.18)',
            activeBd: '2px solid #38bdf8'
        },
        DESGLOSAR_INTERNA: {
            value: 'DESGLOSAR_INTERNA',
            titleColor: '#fbbf24',
            accent: '#f59e0b',
            titulo: 'Cobrar financiación → Borrador Interno (Pto. 90)',
            sub: `Mismo desglose sin ARCA (comprobante X0090 en aprobación)`,
            proy: proyInt,
            activeBg: 'rgba(245, 158, 11, 0.18)',
            activeBd: '2px solid #f59e0b'
        },
        BONIFICAR: {
            value: 'BONIFICAR',
            titleColor: '#4ade80',
            accent: '#22c55e',
            titulo: 'Bonificar financiación (100% a capital)',
            sub: proyBon.saldoProyectado < -0.001
                ? 'Sin comprobante; el excedente queda a favor del cliente'
                : 'Sin comprobante; imputa el 100% a capital y ofrece PDF de Políticas',
            proy: proyBon,
            activeBg: 'rgba(34, 197, 94, 0.15)',
            activeBd: '2px solid #22c55e'
        }
    };

    let orden;
    if (polFin?.debe_cobrar_financiacion) {
        orden = defaultModo === 'DESGLOSAR_INTERNA'
            ? ['DESGLOSAR_INTERNA', 'DESGLOSAR_ARCA', 'BONIFICAR']
            : ['DESGLOSAR_ARCA', 'DESGLOSAR_INTERNA', 'BONIFICAR'];
    } else {
        orden = ['BONIFICAR', 'DESGLOSAR_ARCA', 'DESGLOSAR_INTERNA'];
    }

    const bgInactive = esUniversal ? 'rgba(30, 41, 59, 0.85)' : 'rgba(15, 23, 42, 0.75)';
    const radiosHtml = orden.map((key) => {
        const op = opcionesDef[key];
        const checked = defaultModo === op.value;
        return `
            <label style="display: flex; align-items: flex-start; gap: 8px; padding: 7px 9px; background: ${checked ? op.activeBg : bgInactive}; border: ${checked ? op.activeBd : '1px solid #475569'}; border-radius: 7px; cursor: pointer; margin: 0;">
                <input type="radio" name="${radioName}" value="${op.value}" ${checked ? 'checked' : ''} style="margin-top: 3px; accent-color: ${op.accent};">
                <div style="flex: 1; min-width: 0;">
                    <div style="display: flex; justify-content: space-between; align-items: center; gap: 6px;">
                        <strong style="font-size: 11.4px; color: ${op.titleColor}; line-height: 1.25;">${op.titulo}</strong>
                        ${badgeChip(op.proy)}
                    </div>
                    <div style="font-size: 10.4px; color: #cbd5e1; line-height: 1.25; margin-top: 2px;">${op.sub}</div>
                </div>
            </label>
        `;
    }).join('');

    const estadoPoliticaPill = esModoActivo
        ? `<span style="font-size: 10px; font-weight: 700; color: #38bdf8; background: rgba(56,189,248,0.14); border: 1px solid rgba(56,189,248,0.4); padding: 2px 7px; border-radius: 999px;">Cobro automático: ACTIVO · Comodines: ${dispCom}/${cupoCom}</span>`
        : `<span style="font-size: 10px; font-weight: 700; color: #cbd5e1; background: rgba(148,163,184,0.14); border: 1px solid rgba(148,163,184,0.35); padding: 2px 7px; border-radius: 999px;">${esModoSombra ? 'Solo informativo (Sombra)' : 'Exento'} · Comodines: ${dispCom}/${cupoCom}</span>`;

    const detalleCapasHtml = capas.map(c => {
        const nom = (c.descripcion || 'Comprobante').split('(')[0].trim();
        const cap = Number(c.capital_pendiente ?? c.monto_pendiente ?? 0);
        const finC = Number(c.interes_financiacion_con_iva ?? 0);
        const finN = Number(c.interes_financiacion ?? 0);
        const finI = Number(c.iva_financiacion ?? 0);
        const dias = Number(c.antiguedad_dias ?? 0);
        let motivoStr = 'En plazo ($ 0,00)';
        if (finC > 0.005) {
            motivoStr = c.motivo_financiacion === 'SIN_COMODINES_11_14D'
                ? `Día ${dias} · sin comodines (${dispCom}/${cupoCom}) → +${currencyFormatter.format(finC)} (${currencyFormatter.format(finN)} + IVA ${currencyFormatter.format(finI)})`
                : `Día ${dias} · superó 14d → +${currencyFormatter.format(finC)} (${currencyFormatter.format(finN)} + IVA ${currencyFormatter.format(finI)})`;
        } else if (c.ventana_codigo === 'ASISTENCIA_CORTESIA') {
            motivoStr = `Día ${dias}/14 · Comodín de cortesía ($ 0,00)`;
        } else if (c.ventana_codigo === 'GRACIA_NATURAL') {
            motivoStr = `Día ${dias}/10 · Días de gracia ($ 0,00)`;
        }
        return `<div style="display: flex; justify-content: space-between; gap: 8px; padding: 3px 0; border-bottom: 1px dashed rgba(71,85,105,0.45); font-size: 10.6px;">
            <span style="color: #e2e8f0;"><strong>${nom}</strong> (${currencyFormatter.format(cap)})</span>
            <span style="color: ${finC > 0.005 ? '#fbbf24' : '#86efac'}; text-align: right;">${motivoStr}</span>
        </div>`;
    }).join('');

    return `
        ${avisoDevHtml}
        <div style="margin-top: 10px;">
            <div style="display: flex; justify-content: space-between; align-items: center; gap: 6px; margin-bottom: 6px; flex-wrap: wrap;">
                <span style="font-size: 11.4px; font-weight: 800; color: #f8fafc;">¿Cómo imputar este cobro?</span>
                ${estadoPoliticaPill}
            </div>
            <div style="display: flex; flex-direction: column; gap: 5px;">
                ${radiosHtml}
            </div>
            <details style="margin-top: 8px; background: rgba(15,23,42,0.55); border: 1px solid #334155; border-radius: 7px; padding: 6px 9px;">
                <summary style="cursor: pointer; font-size: 10.8px; font-weight: 700; color: #94a3b8; user-select: none;">
                    ▸ Ver detalle por factura y políticas (${capas.length} ${capas.length === 1 ? 'comprobante' : 'comprobantes'} · Comodines ${dispCom}/${cupoCom})
                </summary>
                <div style="margin-top: 6px;">
                    ${detalleCapasHtml || '<div style="font-size: 10.5px; color: #94a3b8;">Sin detalle adicional.</div>'}
                    <div style="display: flex; justify-content: space-between; align-items: center; gap: 8px; margin-top: 6px; flex-wrap: wrap; font-size: 10.3px; color: #94a3b8;">
                        <span>Financiación total: ${currencyFormatter.format(finActivaNeta)} neto + ${currencyFormatter.format(finActivaIva)} IVA${finHistBonif > 0 ? ` · Previa bonificada: ${currencyFormatter.format(finHistBonif)}` : ''}</span>
                        ${urlPreviewPol ? `<a href="${urlPreviewPol}" target="_blank" style="color: #38bdf8; text-decoration: none; font-weight: 700;">Ver PDF Políticas ↗</a>` : ''}
                    </div>
                </div>
            </details>
        </div>
    `;
}

/**
 * Muestra el diálogo modal para confirmar la vinculación sugerida.
 * Si el cliente posee un CUIT compartido con otros perfiles, le permite al usuario
 * seleccionar manualmente a cuál de las cuentas corrientes asociar el movimiento.
 */
async function vincularClienteConfirmado(movimientoId, clienteId, razonSocial) {
    if (clientesBunker.length === 0) {
        await cargarClientesBunker();
    }

    const clientObj = clientesBunker.find(c => c.id == clienteId);
    const movObj = (typeof rawMovements !== 'undefined' && Array.isArray(rawMovements))
        ? rawMovements.find(m => m.id == movimientoId)
        : null;
    
    // Extracción precisa de importes evitando que '0.00' actúe como truthy en JS
    const creditoVal = movObj ? (parseFloat(movObj.credito) || 0) : 0;
    const debitoVal = movObj ? (parseFloat(movObj.debito) || 0) : 0;
    const esDebito = debitoVal > 0 && creditoVal === 0;
    const montoMov = creditoVal > 0 ? creditoVal : debitoVal;

    const cleanCuit = (clientObj && clientObj.cuit) ? String(clientObj.cuit).replace(/\D/g, '') : null;
    const duplicateCuitClients = cleanCuit 
        ? clientesBunker.filter(c => c.cuit && String(c.cuit).replace(/\D/g, '') === cleanCuit) 
        : [];

    let targetClienteId = parseInt(clienteId, 10);
    let targetClientObj = clientObj;
    let targetRazonSocial = razonSocial;
    let vinoDeCuitDuplicado = false;

    if (duplicateCuitClients.length > 1) {
        // Paso 1: Generar opciones del selector para CUITs compartidos incluyendo saldo actual de cada cuenta
        let optionsHtml = '';
        duplicateCuitClients.forEach(c => {
            const bunkerCode = c.codigo_bunker || 'Sin Cód.';
            const oldCode = c.lomas_soft_id || 'Sin Cód. Viejo';
            const name = c.cliente_nombre ? `${c.razon_social} (${c.cliente_nombre})` : c.razon_social;
            const sVal = parseFloat(c.saldo_cuenta_corriente) || 0;
            const sFmt = currencyFormatter.format(Math.abs(sVal));
            const sLabel = sVal > 0.005 ? `DEBE ${sFmt}` : (sVal < -0.005 ? `A FAVOR ${sFmt}` : 'AL DÍA $0,00');
            const selectedAttr = c.id == clienteId ? 'selected' : '';
            optionsHtml += `<option value="${c.id}" ${selectedAttr}>${name} [Búnker: ${bunkerCode}] [Histórico: ${oldCode}] — ${sLabel}</option>`;
        });

        const { value: selectedId, isDenied, isConfirmed } = await Swal.fire({
            title: 'CUIT Duplicado - Seleccionar Cuenta',
            html: `
                <p style="text-align: left; margin-bottom: 12px; font-size: 14px; color: #cbd5e1;">
                    El CUIT <strong>${clientObj.cuit}</strong> está registrado para múltiples clientes. Seleccione la cuenta corriente de destino — en el siguiente paso verá el desglose de saldo antes de asentar el movimiento:
                </p>
                <div style="text-align: left;">
                    <select id="swal-cc-select" class="swal2-select" style="width: 100%; background: #1e293b; color: #f8fafc; border: 1px solid #475569; border-radius: 8px; padding: 10px; height: 45px; display: block; box-sizing: border-box;">
                        ${optionsHtml}
                    </select>
                </div>
                <div style="margin-top: 14px; text-align: center;">
                    <button type="button" id="btn-swal-buscar-otro-cuit" style="background: rgba(56, 189, 248, 0.12); border: 1px solid rgba(56, 189, 248, 0.4); color: #38bdf8; font-weight: 600; font-size: 12px; padding: 8px 14px; border-radius: 8px; cursor: pointer; transition: all 0.2s ease; display: inline-flex; align-items: center; gap: 6px;">
                        <i class="fa-solid fa-magnifying-glass"></i> Buscar cliente con otro CUIT...
                    </button>
                </div>
            `,
            icon: 'question',
            showCancelButton: true,
            showDenyButton: true,
            confirmButtonColor: '#8b5cf6',
            denyButtonColor: '#0284c7',
            cancelButtonColor: '#475569',
            confirmButtonText: 'Continuar a Confirmación →',
            denyButtonText: '🔍 Seleccionar Otro Cliente',
            cancelButtonText: 'Cancelar',
            didOpen: () => {
                const btnOtro = document.getElementById('btn-swal-buscar-otro-cuit');
                if (btnOtro) {
                    btnOtro.addEventListener('click', () => {
                        Swal.close();
                        abrirBuscadorClientes(movimientoId);
                    });
                }
            },
            preConfirm: () => {
                return document.getElementById('swal-cc-select').value;
            }
        });

        if (isDenied) {
            abrirBuscadorClientes(movimientoId);
            return;
        }
        if (!isConfirmed || !selectedId) {
            return;
        }
        targetClienteId = parseInt(selectedId, 10);
        targetClientObj = clientesBunker.find(c => String(c.id) === String(targetClienteId)) || clientObj;
        targetRazonSocial = targetClientObj ? targetClientObj.razon_social : razonSocial;
        vinoDeCuitDuplicado = true;
    }

    // Paso 2 (OBLIGATORIO): Consultar en tiempo real si el cliente tiene Servicio de Financiación activo (> 14 días) contra la fecha real del movimiento bancario
    const fechaCorteBancoYmd = (!esDebito && movObj?.fecha_movimiento) ? extraerFechaCorteYmd(movObj.fecha_movimiento) : null;
    let infoFin = null;
    if (!esDebito && montoMov > 0 && targetClientObj) {
        infoFin = await consultarSimulacionFinanciacionBancaria(targetClientObj.codigo_bunker, targetClientObj.cuenta_corriente_id, montoMov, fechaCorteBancoYmd);
    }

    const sim = infoFin?.sim || null;
    const salv = infoFin?.salv || null;
    const comp = infoFin?.comp || null;
    const finActivaConIva = parseFloat(sim?.financiacion_activa_con_iva ?? comp?.financiacion_activa_con_iva ?? comp?.totales?.financiacion_activa_con_iva ?? salv?.financiacion_total_con_iva ?? 0) || 0;
    const finActivaNeta = parseFloat(sim?.financiacion_activa_neta ?? comp?.financiacion_activa_neta ?? comp?.totales?.financiacion_activa_neta ?? salv?.financiacion_total ?? 0) || 0;
    const finActivaIva = parseFloat(sim?.financiacion_activa_iva ?? comp?.financiacion_activa_iva ?? comp?.totales?.financiacion_activa_iva ?? salv?.financiacion_iva ?? 0) || 0;
    const finHistBonif = parseFloat(sim?.financiacion_historica_bonificada_total ?? comp?.financiacion_historica_bonificada_total ?? comp?.totales?.financiacion_historica_bonificada_total ?? 0) || 0;
    const listaCompAbiertos = Array.isArray(comp?.comprobantes) ? comp.comprobantes : (comp?.movimientos || []);
    const diasMaxMora = Math.max(
        parseInt(comp?.antiguedad_maxima_dias || 0, 10),
        ...listaCompAbiertos.filter(m => Number(m.pendiente_actual ?? m.pendiente ?? 1) > 0.01).map(m => parseInt(m.antiguedad_dias ?? m.dias_antiguedad ?? 0, 10))
    );

    // Flujo de confirmación con Desglose Financiero, Servicio de Financiación y Ajuste Automático opcional
    const saldo = parseFloat(sim?.saldo_capital_actual ?? (targetClientObj ? targetClientObj.saldo_cuenta_corriente : 0)) || 0;
    const saldoTotalConFin = (!esDebito && finActivaConIva > 0) ? parseFloat((saldo + finActivaConIva).toFixed(2)) : saldo;
    const saldoFmt = currencyFormatter.format(Math.abs(saldo));
    const saldoTotalConFinFmt = currencyFormatter.format(Math.abs(saldoTotalConFin));
    
    // En Cuenta Corriente:
    // - CRÉDITO bancario (cobro a cliente) RESTA saldo deudor: saldo - montoMov
    // - DÉBITO bancario (pago emitido a cliente/colaborador) SUMA al saldo (cancela saldo a favor o suma deuda): saldo + montoMov
    const saldoEst = esDebito ? (saldo + montoMov) : (saldo - montoMov);
    const diferenciaAbs = parseFloat(Math.abs(saldoEst).toFixed(2));

    let saldoBg = 'rgba(148, 163, 184, 0.15)';
    let saldoBorder = 'rgba(148, 163, 184, 0.3)';
    let saldoColor = '#cbd5e1';
    let statusBadge = '<span style="font-size: 11px; background: #64748b; color: #ffffff; padding: 2px 8px; border-radius: 4px; font-weight: 600;">CUENTA AL DÍA</span>';
    let saldoLabel = '$0.00';

    if (saldo > 0) {
        saldoBg = 'rgba(239, 68, 68, 0.15)';
        saldoBorder = 'rgba(239, 68, 68, 0.4)';
        saldoColor = '#fca5a5';
        statusBadge = finActivaConIva > 0
            ? `<span style="font-size: 11px; background: #d97706; color: #ffffff; padding: 2px 8px; border-radius: 4px; font-weight: 700;">FINANCIACIÓN ACTIVA (${diasMaxMora}d)</span>`
            : '<span style="font-size: 11px; background: #ef4444; color: #ffffff; padding: 2px 8px; border-radius: 4px; font-weight: 700;">DEUDA PENDIENTE</span>';
        saldoLabel = finActivaConIva > 0
            ? `TOTAL ${saldoTotalConFinFmt}`
            : `DEBE ${saldoFmt}`;
    } else if (saldo < 0) {
        saldoBg = 'rgba(34, 197, 94, 0.15)';
        saldoBorder = 'rgba(34, 197, 94, 0.4)';
        saldoColor = '#86efac';
        statusBadge = '<span style="font-size: 11px; background: #22c55e; color: #ffffff; padding: 2px 8px; border-radius: 4px; font-weight: 700;">SALDO A FAVOR</span>';
        saldoLabel = `A FAVOR ${saldoFmt}`;
    }

    // Saldo proyectado tras imputar el movimiento
    const saldoEstFmt = currencyFormatter.format(Math.abs(saldoEst));
    let saldoEstLabel = '$0.00 (Al Día)';
    let saldoEstColor = '#4ade80';
    if (saldoEst > 0.001) {
        saldoEstLabel = `DEBE ${saldoEstFmt}`;
        saldoEstColor = '#fca5a5';
    } else if (saldoEst < -0.001) {
        saldoEstLabel = `A FAVOR ${saldoEstFmt}`;
        saldoEstColor = '#86efac';
    }

    const cbCode = targetClientObj ? (targetClientObj.codigo_bunker || 'Sin Cód.') : 'Sin Cód.';
    const oldCode = targetClientObj ? (targetClientObj.lomas_soft_id || 'Sin Cód.') : 'Sin Cód.';
    const cuitStr = targetClientObj ? (targetClientObj.cuit || 'Sin CUIT') : 'Sin CUIT';

    const modalTitle = esDebito ? '¿Vincular Pago Emitido a Cliente?' : '¿Vincular Cobro a Cliente?';
    const modalSub = esDebito 
        ? '¿Desea registrar esta transferencia enviada (débito bancario) como pago en la Cuenta Corriente de este cliente/colaborador?'
        : '¿Desea vincular formalmente este cobro recibido con la Cuenta Corriente del siguiente cliente?';

    const badgeSentido = esDebito 
        ? `<span style="font-size: 10px; background: rgba(239, 68, 68, 0.2); color: #f87171; border: 1px solid rgba(239, 68, 68, 0.4); padding: 2px 8px; border-radius: 4px; font-weight: 700;"><i class="fa-solid fa-arrow-up-right-from-square"></i> PAGO EMITIDO (DÉBITO BANCARIO)</span>`
        : `<span style="font-size: 10px; background: rgba(34, 197, 94, 0.2); color: #4ade80; border: 1px solid rgba(34, 197, 94, 0.4); padding: 2px 8px; border-radius: 4px; font-weight: 700;"><i class="fa-solid fa-arrow-down-left-and-up-right-to-ceiling"></i> COBRO RECIBIDO (CRÉDITO)</span>`;

    const badgeCuitDuplicadoHtml = vinoDeCuitDuplicado
        ? `<div style="margin-bottom: 10px; padding: 7px 10px; background: rgba(139, 92, 246, 0.14); border: 1px solid rgba(139, 92, 246, 0.45); border-radius: 6px; font-size: 11px; color: #ddd6fe; display: flex; align-items: center; gap: 7px;">
            <span>ℹ️</span>
            <span>Cuenta elegida entre <strong>${duplicateCuitClients.length}</strong> perfiles con el mismo CUIT (<strong>${cuitStr}</strong>). Verificá el saldo resultante antes de confirmar.</span>
           </div>`
        : '';

    const explicacionImpacto = esDebito
        ? (saldo < 0
            ? `<div style="font-size: 11px; color: #86efac; margin-top: 6px;"><i class="fa-solid fa-circle-info"></i> Esta transferencia cancelará/reducirá el saldo a favor acumulado por trabajo/producción.</div>`
            : `<div style="font-size: 11px; color: #cbd5e1; margin-top: 6px;"><i class="fa-solid fa-circle-info"></i> Esta salida bancaria sumará un débito a cargo del cliente en su cuenta corriente.</div>`)
        : (saldo > 0
            ? `<div style="font-size: 11px; color: #86efac; margin-top: 6px;"><i class="fa-solid fa-circle-info"></i> Este cobro cancelará o reducirá la deuda pendiente del cliente.</div>`
            : `<div style="font-size: 11px; color: #cbd5e1; margin-top: 6px;"><i class="fa-solid fa-circle-info"></i> El cobro ingresará como saldo a favor en la cuenta del cliente.</div>`);

    const sugInfoHtml = (movObj && movObj.sugerencia_cliente && movObj.sugerencia_cliente.tipo === 'aprendido')
        ? `<div style="margin-bottom: 10px; padding: 7px 10px; background: rgba(56, 189, 248, 0.12); border: 1px solid rgba(56, 189, 248, 0.35); border-radius: 6px; font-size: 11px; color: #38bdf8; display: flex; align-items: center; gap: 7px;">
            <i class="fa-solid fa-brain" style="font-size: 13px;"></i>
            <span><strong>Vínculo Aprendido:</strong> ${movObj.sugerencia_cliente.motivo} ${movObj.sugerencia_cliente.titular_detectado ? `· Titular detectado: <strong>${movObj.sugerencia_cliente.titular_detectado}</strong>` : ''}</span>
           </div>`
        : '';

    // Bloque unificado (3 bloques limpios + <details> colapsado)
    const polFinModal1 = resolverPoliticaFinanciacionModalBanco(infoFin, targetClientObj, finActivaConIva);
    const defaultModoFinModal1 = polFinModal1.modo_banco || 'BONIFICAR';
    const proyDiagModal1 = calcularProyeccionModalBanco({ saldo, montoMov, esDebito, sim, finActivaConIva, modoSeleccionado: defaultModoFinModal1 });
    const diagPillModal1 = proyDiagModal1.diagnosticoPago
        ? `<div style="margin-top: 5px; display: inline-flex; align-items: center; gap: 4px; font-size: 10.2px; font-weight: 800; color: ${proyDiagModal1.diagnosticoPago.color}; background: ${proyDiagModal1.diagnosticoPago.bg}; border: 1px solid ${proyDiagModal1.diagnosticoPago.border}; padding: 2px 7px; border-radius: 999px;">${proyDiagModal1.diagnosticoPago.badge}</div>
           <div style="font-size: 10px; color: #94a3b8; margin-top: 2px;">${proyDiagModal1.diagnosticoPago.detalle}</div>`
        : '';
    const bloqueFinanciacionHtml = renderizarBloqueFinanciacionModalBanco({
        radioName: 'swal-modo-fin-banco',
        saldo,
        montoMov,
        esDebito,
        infoFin,
        clientObj: targetClientObj,
        finActivaConIva,
        finActivaNeta,
        finActivaIva,
        finHistBonif,
        diasMaxMora,
        polFin: polFinModal1,
        defaultModo: defaultModoFinModal1,
        esUniversal: false
    });

    const result = await Swal.fire({
        title: modalTitle,
        width: (!esDebito && finActivaConIva > 0) ? 620 : 520,
        html: `
            <p style="font-size: 13px; color: #94a3b8; margin-bottom: 10px;">${modalSub}</p>
            ${badgeCuitDuplicadoHtml}
            ${sugInfoHtml}
            <div style="text-align: left; padding: 14px 16px; background: #0f172a; border: 1px solid #334155; border-radius: 10px; margin-top: 4px;">
                <div style="display: flex; justify-content: space-between; align-items: flex-start; margin-bottom: 6px;">
                    <div>
                        <div style="font-size: 15px; font-weight: 700; color: #a78bfa;">${targetClientObj ? targetClientObj.razon_social : targetRazonSocial}</div>
                        ${targetClientObj && targetClientObj.cliente_nombre ? `<div style="font-size: 12px; color: #cbd5e1;">Fantasía: ${targetClientObj.cliente_nombre}</div>` : ''}
                    </div>
                    <div style="display: flex; flex-direction: column; align-items: flex-end; gap: 4px;">
                        ${statusBadge}
                        ${badgeSentido}
                    </div>
                </div>
                <div style="font-size: 11px; color: #94a3b8; margin-bottom: 12px;">
                    <span>Cód. Búnker: <strong style="color: #c084fc;">${cbCode}</strong></span> | 
                    <span>Histórico: <strong style="color: #38bdf8;">${oldCode}</strong></span> | 
                    <span>CUIT: <strong>${cuitStr}</strong></span>
                    ${fechaCorteBancoYmd ? `<br><span style="color:#38bdf8;">📅 Corte evaluado por fecha bancaria: <strong>${formatearYmdALatam(fechaCorteBancoYmd)}</strong></span>` : ''}
                </div>

                <!-- Desglose Financiero (2 columnas claras: Deuda al corte vs Transferencia) -->
                <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 8px; margin-bottom: 10px; font-size: 12px;">
                    <div style="padding: 9px 11px; background: #1e293b; border: 1px solid #334155; border-radius: 7px;">
                        <div style="color: #94a3b8; font-size: 10px; text-transform: uppercase; font-weight: 700;">${(!esDebito && finActivaConIva > 0) ? `Deuda al corte${fechaCorteBancoYmd ? ` (${formatearYmdALatam(fechaCorteBancoYmd).slice(0, 5)})` : ''}` : 'Saldo actual CC'}</div>
                        ${(!esDebito && finActivaConIva > 0) ? `
                            <div style="display: flex; justify-content: space-between; font-size: 11px; color: #cbd5e1; margin-top: 4px;"><span>Capital facturas:</span><strong>${saldoFmt}</strong></div>
                            <div style="display: flex; justify-content: space-between; font-size: 11px; color: #fbbf24; margin-top: 2px;"><span>Financiación (${diasMaxMora}d):</span><strong>+ ${currencyFormatter.format(finActivaConIva)}</strong></div>
                            <div style="border-top: 1px solid #334155; margin: 5px 0 4px;"></div>
                            <div style="display: flex; justify-content: space-between; font-size: 12.5px; font-weight: 800; color: #f8fafc;"><span>Total exigible:</span><span>${saldoTotalConFinFmt}</span></div>
                        ` : `
                            <div style="font-size: 14px; font-weight: 700; color: ${saldoColor}; margin-top: 3px;">${saldoLabel}</div>
                        `}
                    </div>
                    <div style="padding: 9px 11px; background: #1e293b; border: 1px solid #334155; border-radius: 7px; display: flex; flex-direction: column; justify-content: center;">
                        <div style="color: ${esDebito ? '#f87171' : '#94a3b8'}; font-size: 10px; text-transform: uppercase; font-weight: 700;">${esDebito ? 'Pago emitido' : 'Transferencia recibida'}</div>
                        <div style="font-size: 15px; font-weight: 800; color: ${esDebito ? '#f87171' : '#38bdf8'}; margin-top: 3px;">${esDebito ? '- ' : '+ '}${currencyFormatter.format(montoMov)}</div>
                        ${diagPillModal1}
                    </div>
                </div>

                <!-- Proyección de Saldo Resultante -->
                <div style="margin-top: 4px; padding: 8px 10px; background: rgba(15, 23, 42, 0.7); border: 1px solid #334155; border-radius: 6px; font-size: 12px;">
                    <div style="display: flex; justify-content: space-between; align-items: center;">
                        <span style="color: #94a3b8;">Saldo de Capital Resultante:</span>
                        <strong id="swal-modal1-saldo-resultante" style="color: ${saldoEstColor}; font-size: 13px;">${saldoEstLabel}</strong>
                    </div>
                    <div id="swal-modal1-saldo-sub" style="display: none; font-size: 10.5px; color: #fbbf24; margin-top: 3px; text-align: right;"></div>
                </div>
                ${explicacionImpacto}
                ${bloqueFinanciacionHtml}

                <!-- Ajuste Automático Opcional / Banner de Capital Resultante -->
                <div id="swal-modal1-banner-ajuste">
                ${diferenciaAbs > 0.001 ? `
                <div style="margin-top: 10px; padding: 10px 12px; background: rgba(139, 92, 246, 0.12); border: 1px solid rgba(139, 92, 246, 0.35); border-radius: 8px;">
                    <label style="display: flex; align-items: flex-start; gap: 10px; cursor: pointer; margin: 0;">
                        <input type="checkbox" id="swal-chk-ajuste-auto" style="width: 18px; height: 18px; margin-top: 2px; accent-color: #8b5cf6; cursor: pointer;">
                        <div style="flex: 1;">
                            <div style="font-size: 12px; font-weight: 700; color: #c084fc;">⚡ Aplicar Ajuste Automático de Saldo</div>
                            <div style="font-size: 11px; color: #cbd5e1; line-height: 1.3; margin-top: 2px;">
                                Generar un ajuste contable por <strong style="color: #f8fafc;">${currencyFormatter.format(diferenciaAbs)}</strong> para netear la cuenta corriente en <strong style="color: #4ade80;">$0.00 (en cero definitivo)</strong>.
                            </div>
                        </div>
                    </label>
                </div>
                ` : `
                <div style="margin-top: 8px; padding: 8px 12px; background: rgba(34, 197, 94, 0.12); border: 1px solid rgba(34, 197, 94, 0.3); border-radius: 8px; font-size: 12px; color: #4ade80; text-align: center;">
                    <i class="fa-solid fa-circle-check"></i> Con este movimiento, el capital de la cuenta corriente quedará exactamente en <strong>$0.00 (Al Día)</strong>.
                </div>
                `}
                </div>
            </div>

            <!-- Botón secundario en el cuerpo del modal para seleccionar otro cliente -->
            <div style="margin-top: 14px; text-align: center;">
                <button type="button" id="btn-swal-buscar-otro" style="background: rgba(56, 189, 248, 0.12); border: 1px solid rgba(56, 189, 248, 0.35); color: #38bdf8; font-weight: 600; font-size: 12px; padding: 8px 16px; border-radius: 8px; cursor: pointer; transition: all 0.2s ease; display: inline-flex; align-items: center; gap: 6px;">
                    <i class="fa-solid fa-magnifying-glass"></i> ¿No es este cliente? Seleccionar otro cliente...
                </button>
            </div>
        `,
        icon: 'question',
        showCancelButton: true,
        showDenyButton: true,
        confirmButtonColor: '#8b5cf6',
        denyButtonColor: '#0284c7',
        cancelButtonColor: '#475569',
        confirmButtonText: 'Sí, Vincular',
        denyButtonText: '🔍 Seleccionar Otro Cliente',
        cancelButtonText: 'Cancelar',
        didOpen: () => {
            const syncModal1Proy = (modoSel) => {
                aplicarProyeccionEnDomModalBanco({
                    radioName: 'swal-modo-fin-banco',
                    saldoElId: 'swal-modal1-saldo-resultante',
                    subtituloElId: 'swal-modal1-saldo-sub',
                    bannerElId: 'swal-modal1-banner-ajuste',
                    chkAjusteId: 'swal-chk-ajuste-auto',
                    saldo,
                    montoMov,
                    esDebito,
                    sim,
                    finActivaConIva,
                    modoSeleccionado: modoSel,
                    esUniversal: false
                });
            };
            syncModal1Proy(defaultModoFinModal1);
            document.querySelectorAll('input[name="swal-modo-fin-banco"]').forEach(radio => {
                radio.addEventListener('change', () => syncModal1Proy(radio.value));
            });

            const btnOtro = document.getElementById('btn-swal-buscar-otro');
            if (btnOtro) {
                btnOtro.addEventListener('click', () => {
                    Swal.close();
                    abrirBuscadorClientes(movimientoId);
                });
            }
        },
        preConfirm: () => {
            const chk = document.getElementById('swal-chk-ajuste-auto');
            const radioFin = document.querySelector('input[name="swal-modo-fin-banco"]:checked');
            const modoFin = radioFin ? radioFin.value : defaultModoFinModal1;
            const proyFinal = calcularProyeccionModalBanco({
                saldo,
                montoMov,
                esDebito,
                sim,
                finActivaConIva,
                modoSeleccionado: modoFin
            });
            return {
                aplicarAjuste: proyFinal.permitirAjusteAuto && Boolean(chk && chk.checked),
                montoAjuste: proyFinal.permitirAjusteAuto ? proyFinal.diferenciaAbs : 0,
                modoFinanciacion: modoFin,
                ccId: infoFin?.ccId || null,
                finActivaConIva,
                finHistBonif,
                diasMaxMora,
                bonificado: Boolean(finActivaConIva > 0 && modoFin === 'BONIFICAR')
            };
        }
    });
    
    if (result.isConfirmed) {
        ejecutarVinculacion(movimientoId, targetClienteId, result.value);
    } else if (result.isDenied) {
        abrirBuscadorClientes(movimientoId);
    }
}

/**
 * Muestra el diálogo modal para desvincular un cliente previamente asociado
 */
async function desvincularClienteConfirmado(movimientoId, razonSocial) {
    const result = await Swal.fire({
        title: '¿Desvincular Cliente?',
        html: `<p>¿Desea remover la vinculación con el cliente:</p><p style="margin-top: 8px; font-weight: 700; color: #ef4444; font-size: 16px;">${razonSocial}</p>`,
        icon: 'warning',
        showCancelButton: true,
        confirmButtonColor: '#ef4444',
        cancelButtonColor: '#475569',
        confirmButtonText: 'Sí, Desvincular',
        cancelButtonText: 'Cancelar'
    });
    
    if (result.isConfirmed) {
        ejecutarVinculacion(movimientoId, null);
    }
}

async function desvincularNodoConfirmado(movimientoId, descripcionNodo) {
    const result = await Swal.fire({
        title: '¿Desvincular de Tienda Nodo?',
        html: `
            <p style="font-size:13px; color:#cbd5e1;">Se revertirá la acreditación contable en la Cuenta Madre y el vínculo con:</p>
            <p style="margin-top: 8px; font-weight: 700; color: #2dd4bf; font-size: 15px;">${descripcionNodo}</p>
            <p style="margin-top: 6px; font-size: 11.5px; color: #94a3b8;">Si es Saldo a Favor ya consumido en compras, el sistema bloqueará la desvinculación.</p>
        `,
        icon: 'warning',
        showCancelButton: true,
        confirmButtonColor: '#ef4444',
        cancelButtonColor: '#475569',
        confirmButtonText: 'Sí, Desvincular de Nodo',
        cancelButtonText: 'Cancelar'
    });
    if (!result.isConfirmed) return;
    try {
        mostrarLoading(true, 'Revirtiendo vínculo con Tienda Nodo...');
        const resp = await fetch(`${API_BASE_URL}/movimientos/${movimientoId}/vincular-nodo`, {
            method: 'DELETE'
        });
        const json = await resp.json();
        mostrarLoading(false);
        if (!resp.ok || !json.success) {
            Swal.fire({
                icon: 'error',
                title: resp.status === 409 ? 'Desvinculación Bloqueada' : 'Error',
                text: json.error || 'No se pudo desvincular el movimiento del Nodo.'
            });
            return;
        }
        await cargarMovimientos();
        Swal.fire({
            icon: 'success',
            title: 'Desvinculado',
            text: 'El movimiento quedó disponible nuevamente para conciliar.',
            timer: 1600,
            showConfirmButton: false
        });
    } catch (err) {
        mostrarLoading(false);
        Swal.fire({ icon: 'error', title: 'Error de Red', text: err.message });
    }
}

async function cargarOpcionesNodosBanco(force = false) {
    if (!force && _cacheOpcionesNodosBanco) return _cacheOpcionesNodosBanco;
    const resp = await fetch(`${API_BASE_URL}/nodos-opciones`);
    const json = await resp.json();
    if (!resp.ok || !json.success) {
        throw new Error(json.error || 'No se pudieron cargar las opciones de Tiendas Nodos.');
    }
    _cacheOpcionesNodosBanco = json.data;
    return _cacheOpcionesNodosBanco;
}

/**
 * Buscador Universal de Clientes LAMDA (Regla #3) con Solapa 2 ("Compra de Tienda Nodo") para créditos
 */
async function abrirBuscadorClientesUniversal({ titulo, subtitulo, montoPago = 0, esDebito = false, fechaCorte = null, movimientoId = null, sugerenciaNodo = null, tabInicial = 'b2b', onConfirm, onConfirmNodo }) {
    if (clientesBunker.length === 0) {
        mostrarLoading(true, 'Cargando listado de clientes y saldos...');
        await cargarClientesBunker();
        mostrarLoading(false);
    }
    
    if (clientesBunker.length === 0) {
        Swal.fire({
            icon: 'error',
            title: 'Error',
            text: 'No se pudo obtener el catálogo de clientes de Búnker.'
        });
        return;
    }

    const soportaTabNodo = Boolean(movimientoId && typeof onConfirmNodo === 'function');
    let opcionesNodos = null;
    if (soportaTabNodo) {
        try {
            opcionesNodos = await cargarOpcionesNodosBanco(true);
        } catch (errOpc) {
            console.warn('⚠️ [BANCARIO-FRONT] Error cargando opciones Nodos:', errOpc.message);
            opcionesNodos = { nodos: [], pedidos_pendientes: [], vecinos: [], reintegros_pendientes: [] };
        }
    }

    const tabActivoInicial = (soportaTabNodo && (tabInicial === 'nodo' || (sugerenciaNodo && tabInicial !== 'b2b')))
        ? 'nodo'
        : 'b2b';

    const { value: resObj } = await Swal.fire({
        title: titulo || (esDebito ? 'Vincular Pago Emitido a Cliente' : 'Vincular Cobro Bancario'),
        width: soportaTabNodo ? 660 : 580,
        html: `
            <div style="text-align: left; margin-bottom: 10px;">
                ${subtitulo ? `<p style="font-size: 13px; color: #94a3b8; margin-bottom: 10px;">${subtitulo}</p>` : ''}
                ${soportaTabNodo ? `
                  <div style="display:flex; gap:8px; margin-bottom:14px; border-bottom:1px solid #334155; padding-bottom:10px;">
                    <button type="button" id="tab-vincular-b2b" data-testid="tab-vincular-b2b"
                      style="flex:1; padding:9px 10px; border-radius:8px; font-weight:700; font-size:12.5px; cursor:pointer; border:1px solid #475569; background:${tabActivoInicial === 'b2b' ? '#7c3aed' : '#1e293b'}; color:#f8fafc;">
                      🏢 Cliente B2B (Búnker)
                    </button>
                    <button type="button" id="tab-vincular-nodo" data-testid="tab-vincular-nodo"
                      style="flex:1; padding:9px 10px; border-radius:8px; font-weight:700; font-size:12.5px; cursor:pointer; border:1px solid #14b8a6; background:${tabActivoInicial === 'nodo' ? '#0f766e' : '#1e293b'}; color:#f8fafc;">
                      ${esDebito ? '↩️ Reintegro Tienda Nodo' : '🏪 Compra de Tienda Nodo'}
                    </button>
                  </div>
                ` : ''}

                <div id="panel-vincular-b2b" style="display:${tabActivoInicial === 'b2b' ? 'block' : 'none'};">
                  <label for="swal-search-input" style="font-weight: 600; font-size: 11px; color: #94a3b8; text-transform: uppercase; letter-spacing: 0.5px;">🔍 Buscador Universal LAMDA (Razón Social / Comercial / CUIT / Cód. Búnker)</label>
                  <input type="text" id="swal-search-input" class="swal2-input" placeholder="Escriba términos separados por espacios..." style="width: 100%; margin: 6px 0 14px 0; background: #0f172a; color: #f8fafc; border: 1px solid #475569; border-radius: 8px; padding: 10px; box-sizing: border-box; font-size: 13px;">
                  
                  <label for="swal-client-select" style="font-weight: 600; font-size: 11px; color: #94a3b8; text-transform: uppercase; letter-spacing: 0.5px;">Seleccione el Cliente</label>
                  <select id="swal-client-select" class="swal2-select" style="width: 100%; margin: 6px 0 0 0; background: #1e293b; color: #f8fafc; border: 1px solid #475569; border-radius: 8px; padding: 10px; height: 45px; display: block; box-sizing: border-box; font-size: 13px;">
                  </select>

                  <!-- Panel de Detalles y Saldo de Cuenta Corriente en Tiempo Real -->
                  <div id="swal-client-details-card" style="margin-top: 15px; padding: 12px 16px; background: #0f172a; border: 1px solid #334155; border-radius: 10px; display: none;">
                  </div>
                </div>

                ${soportaTabNodo ? `
                  <div id="panel-vincular-nodo" style="display:${tabActivoInicial === 'nodo' ? 'block' : 'none'};">
                    <label style="font-weight: 600; font-size: 11px; color: #5eead4; text-transform: uppercase;">1. Tienda Nodo</label>
                    <select id="sel-nodo-vincular" data-testid="sel-nodo-vincular" class="swal2-select" style="width:100%; margin:6px 0 12px 0; background:#1e293b; color:#f8fafc; border:1px solid #475569; border-radius:8px; padding:9px; height:42px; display:block; font-size:13px;"></select>

                    <div id="wrap-nodo-modos-credito" style="display:${esDebito ? 'none' : 'block'};">
                      <label style="font-weight: 600; font-size: 11px; color: #5eead4; text-transform: uppercase;">2. Destino de la Transferencia (${currencyFormatter.format(montoPago)})</label>
                      <div style="display:flex; gap:8px; margin:6px 0 12px 0;">
                        <label style="flex:1; display:flex; align-items:center; gap:7px; padding:9px 10px; border-radius:8px; border:1px solid #475569; background:#0f172a; cursor:pointer; font-size:12px; color:#f8fafc;">
                          <input type="radio" name="swal-nodo-modo" id="radio-nodo-modo-pedido" data-testid="radio-nodo-modo-pedido" value="PEDIDO" ${(sugerenciaNodo?.modo === 'SALDO_FAVOR') ? '' : 'checked'}>
                          <span>📦 Pedido real (#NB-...)</span>
                        </label>
                        <label style="flex:1; display:flex; align-items:center; gap:7px; padding:9px 10px; border-radius:8px; border:1px solid #14b8a6; background:#0f172a; cursor:pointer; font-size:12px; color:#f8fafc;">
                          <input type="radio" name="swal-nodo-modo" id="radio-nodo-modo-saldo" data-testid="radio-nodo-modo-saldo" value="SALDO_FAVOR" ${(sugerenciaNodo?.modo === 'SALDO_FAVOR') ? 'checked' : ''}>
                          <span>💰 Saldo Real a Favor</span>
                        </label>
                      </div>

                      <div id="wrap-nodo-pedido" style="display:${sugerenciaNodo?.modo === 'SALDO_FAVOR' ? 'none' : 'block'};">
                        <label style="font-weight: 600; font-size: 11px; color: #94a3b8; text-transform: uppercase;">Seleccione Pedido Real Pendiente</label>
                        <select id="sel-nodo-pedido" data-testid="sel-nodo-pedido" class="swal2-select" style="width:100%; margin:6px 0 0 0; background:#1e293b; color:#f8fafc; border:1px solid #475569; border-radius:8px; padding:9px; height:42px; display:block; font-size:12.5px;"></select>
                      </div>

                      <div id="wrap-nodo-saldo" style="display:${sugerenciaNodo?.modo === 'SALDO_FAVOR' ? 'block' : 'none'};">
                        <label style="font-weight: 600; font-size: 11px; color: #94a3b8; text-transform: uppercase;">🔍 Buscar Cliente Final del Nodo (Nombre, WhatsApp, DNI o Cód.)</label>
                        <input type="text" id="inp-nodo-vecino-search" data-testid="inp-nodo-vecino-search" class="swal2-input" placeholder="Escriba nombre o teléfono..." style="width:100%; margin:6px 0 10px 0; background:#0f172a; color:#f8fafc; border:1px solid #475569; border-radius:8px; padding:9px; box-sizing:border-box; font-size:13px;">
                        <select id="sel-nodo-vecino" data-testid="sel-nodo-vecino" class="swal2-select" style="width:100%; margin:0; background:#1e293b; color:#f8fafc; border:1px solid #475569; border-radius:8px; padding:9px; height:42px; display:block; font-size:12.5px;"></select>
                      </div>
                    </div>

                    <div id="wrap-nodo-reintegro" style="display:${esDebito ? 'block' : 'none'};">
                      <label style="font-weight: 600; font-size: 11px; color: #5eead4; text-transform: uppercase;">2. Solicitud de Reintegro Pendiente (${currencyFormatter.format(montoPago)})</label>
                      <select id="sel-nodo-reintegro" data-testid="sel-nodo-reintegro" class="swal2-select" style="width:100%; margin:6px 0 0 0; background:#1e293b; color:#f8fafc; border:1px solid #475569; border-radius:8px; padding:9px; height:42px; display:block; font-size:12.5px;"></select>
                    </div>

                    <div id="swal-nodo-impact-card" style="margin-top:12px; padding:11px 14px; background:#042f2e; border:1px solid #14b8a6; border-radius:9px; font-size:12px; color:#ccfbf1; line-height:1.45;">
                    </div>
                  </div>
                ` : ''}
            </div>
        `,
        focusConfirm: false,
        showCancelButton: true,
        confirmButtonColor: tabActivoInicial === 'nodo' ? '#0d9488' : '#8b5cf6',
        cancelButtonColor: '#475569',
        confirmButtonText: tabActivoInicial === 'nodo' ? '🏪 Vincular a Tienda Nodo' : 'Vincular Cliente',
        cancelButtonText: 'Cancelar',
        didOpen: () => {
            const searchInput = document.getElementById('swal-search-input');
            const clientSelect = document.getElementById('swal-client-select');
            const detailsCard = document.getElementById('swal-client-details-card');

            function updateDetailsCard(clientId) {
                if (!clientId) {
                    detailsCard.style.display = 'none';
                    return;
                }
                const client = clientesBunker.find(c => String(c.id) === String(clientId));
                if (!client) {
                    detailsCard.style.display = 'none';
                    return;
                }

                const saldo = parseFloat(client.saldo_cuenta_corriente) || 0;
                const saldoFmt = currencyFormatter.format(Math.abs(saldo));
                const montoP = parseFloat(montoPago) || 0;
                // En CC: Débito suma al saldo (cancela saldo a favor o suma deuda), Crédito resta
                const saldoEst = esDebito ? (saldo + montoP) : (saldo - montoP);
                const diferenciaAbs = parseFloat(Math.abs(saldoEst).toFixed(2));
                
                let saldoBg = '#1e293b';
                let saldoBorder = '#475569';
                let saldoColor = '#f8fafc';
                let statusBadge = '';

                if (saldo > 0) {
                    saldoBg = 'rgba(239, 68, 68, 0.15)';
                    saldoBorder = 'rgba(239, 68, 68, 0.4)';
                    saldoColor = '#fca5a5';
                    statusBadge = `<span style="font-size: 11px; background: #ef4444; color: #ffffff; padding: 2px 8px; border-radius: 4px; font-weight: 700;">DEUDA PENDIENTE</span>`;
                } else if (saldo < 0) {
                    saldoBg = 'rgba(34, 197, 94, 0.15)';
                    saldoBorder = 'rgba(34, 197, 94, 0.4)';
                    saldoColor = '#86efac';
                    statusBadge = `<span style="font-size: 11px; background: #22c55e; color: #ffffff; padding: 2px 8px; border-radius: 4px; font-weight: 700;">SALDO A FAVOR</span>`;
                } else {
                    saldoBg = 'rgba(148, 163, 184, 0.15)';
                    saldoBorder = 'rgba(148, 163, 184, 0.3)';
                    saldoColor = '#cbd5e1';
                    statusBadge = `<span style="font-size: 11px; background: #64748b; color: #ffffff; padding: 2px 8px; border-radius: 4px; font-weight: 600;">CUENTA AL DÍA</span>`;
                }

                // Saldo proyectado
                const saldoEstFmt = currencyFormatter.format(Math.abs(saldoEst));
                let saldoEstLabel = '$0.00 (Al Día)';
                let saldoEstColor = '#4ade80';
                if (saldoEst > 0.001) {
                    saldoEstLabel = `DEBE ${saldoEstFmt}`;
                    saldoEstColor = '#fca5a5';
                } else if (saldoEst < -0.001) {
                    saldoEstLabel = `A FAVOR ${saldoEstFmt}`;
                    saldoEstColor = '#86efac';
                }

                const cbCode = client.codigo_bunker || 'Sin Cód.';
                const oldCode = client.lomas_soft_id || 'Sin Cód.';
                const cuitStr = client.cuit || 'Sin CUIT';

                const badgeSentido = esDebito 
                    ? `<span style="font-size: 10px; background: rgba(239, 68, 68, 0.2); color: #f87171; border: 1px solid rgba(239, 68, 68, 0.4); padding: 2px 8px; border-radius: 4px; font-weight: 700;"><i class="fa-solid fa-arrow-up-right-from-square"></i> PAGO EMITIDO (DÉBITO)</span>`
                    : `<span style="font-size: 10px; background: rgba(34, 197, 94, 0.2); color: #4ade80; border: 1px solid rgba(34, 197, 94, 0.4); padding: 2px 8px; border-radius: 4px; font-weight: 700;"><i class="fa-solid fa-arrow-down-left-and-up-right-to-ceiling"></i> COBRO RECIBIDO</span>`;

                detailsCard.innerHTML = `
                    <div style="display: flex; justify-content: space-between; align-items: flex-start; margin-bottom: 6px;">
                        <div>
                            <div style="font-size: 14px; font-weight: 700; color: #f8fafc;">${client.razon_social}</div>
                            ${client.cliente_nombre ? `<div style="font-size: 12px; color: #cbd5e1;">Fantasía: ${client.cliente_nombre}</div>` : ''}
                        </div>
                        <div style="display: flex; flex-direction: column; align-items: flex-end; gap: 4px;">
                            ${statusBadge}
                            ${badgeSentido}
                        </div>
                    </div>
                    <div style="font-size: 11px; color: #94a3b8; margin-bottom: 10px;">
                        <span>Cód. Búnker: <strong style="color: #c084fc;">${cbCode}</strong></span> | 
                        <span>Histórico: <strong style="color: #38bdf8;">${oldCode}</strong></span> | 
                        <span>CUIT: <strong>${cuitStr}</strong></span>
                        ${(!esDebito && fechaCorte) ? `<br><span style="color:#38bdf8;">📅 Corte evaluado por fecha bancaria: <strong>${formatearYmdALatam(extraerFechaCorteYmd(fechaCorte))}</strong></span>` : ''}
                    </div>

                    <!-- Desglose de Montos en Modal -->
                    <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 8px; margin-bottom: 10px; font-size: 12px;">
                        <div style="padding: 8px 10px; background: #1e293b; border: 1px solid #334155; border-radius: 6px;">
                            <div style="color: #94a3b8; font-size: 10px; text-transform: uppercase;">Saldo Actual CC</div>
                            <div style="font-size: 14px; font-weight: 700; color: ${saldoColor};">${saldo > 0 ? `DEBE ${saldoFmt}` : (saldo < 0 ? `A FAVOR ${saldoFmt}` : '$0.00')}</div>
                        </div>
                        <div style="padding: 8px 10px; background: #1e293b; border: 1px solid #334155; border-radius: 6px;">
                            <div style="color: ${esDebito ? '#f87171' : '#94a3b8'}; font-size: 10px; text-transform: uppercase;">${esDebito ? 'Monto Pago Enviado' : 'Monto Cobro Recibido'}</div>
                            <div style="font-size: 14px; font-weight: 700; color: ${esDebito ? '#f87171' : '#38bdf8'};">${esDebito ? '- ' : '+ '}${currencyFormatter.format(montoP)}</div>
                        </div>
                    </div>

                    <!-- Proyección de Saldo Resultante -->
                    <div style="margin-top: 4px; padding: 8px 10px; background: rgba(15, 23, 42, 0.7); border: 1px solid #334155; border-radius: 6px; font-size: 12px;">
                        <div style="display: flex; justify-content: space-between; align-items: center;">
                            <span style="color: #94a3b8;">Saldo de Capital Resultante:</span>
                            <strong id="swal-univ-saldo-resultante" style="color: ${saldoEstColor}; font-size: 13px;">${saldoEstLabel}</strong>
                        </div>
                        <div id="swal-univ-saldo-sub" style="display: none; font-size: 10.5px; color: #fbbf24; margin-top: 3px; text-align: right;"></div>
                    </div>

                    <!-- Opción de Ajuste Automático / Banner de Capital Resultante -->
                    <div id="swal-univ-banner-ajuste">
                    ${diferenciaAbs > 0.001 ? `
                    <div style="margin-top: 10px; padding: 10px 12px; background: rgba(139, 92, 246, 0.12); border: 1px solid rgba(139, 92, 246, 0.35); border-radius: 8px;">
                        <label style="display: flex; align-items: flex-start; gap: 10px; cursor: pointer; margin: 0;">
                            <input type="checkbox" id="swal-chk-ajuste-auto-univ" style="width: 18px; height: 18px; margin-top: 2px; accent-color: #8b5cf6; cursor: pointer;">
                            <div style="flex: 1;">
                                <div style="font-size: 12px; font-weight: 700; color: #c084fc;">⚡ Aplicar Ajuste Automático de Saldo</div>
                                <div style="font-size: 11px; color: #cbd5e1; line-height: 1.3; margin-top: 2px;">
                                    Generar un ajuste contable por <strong style="color: #f8fafc;">${currencyFormatter.format(diferenciaAbs)}</strong> para netear la cuenta corriente en <strong style="color: #4ade80;">$0.00 (en cero definitivo)</strong>.
                                </div>
                            </div>
                        </label>
                    </div>
                    ` : `
                    <div style="margin-top: 8px; padding: 8px 12px; background: rgba(34, 197, 94, 0.12); border: 1px solid rgba(34, 197, 94, 0.3); border-radius: 8px; font-size: 12px; color: #4ade80; text-align: center;">
                        <i class="fa-solid fa-circle-check"></i> Con este movimiento, el capital en cuenta corriente quedará exactamente en <strong>$0.00 (Al Día)</strong>.
                    </div>
                    `}
                    </div>
                    <div id="swal-univ-financiacion-slot"></div>
                    <div id="swal-univ-anticipado-slot"></div>
                `;
                detailsCard.style.display = 'block';

                if (!esDebito && client.codigo_bunker && montoP > 0) {
                    fetch(`${API_BASE_URL}/pedidos-pendientes-liberacion`).then(r => r.json()).then(jsonPend => {
                        const slotAnt = document.getElementById('swal-univ-anticipado-slot');
                        if (!slotAnt || !jsonPend?.success || !Array.isArray(jsonPend.data)) return;
                        const pedidosCli = jsonPend.data.filter(p => String(p.codigo_bunker_cliente || '') === String(client.codigo_bunker || '') || String(p.bunker_cliente_id || '') === String(client.id || ''));
                        if (pedidosCli.length === 0) {
                            slotAnt.innerHTML = '';
                            return;
                        }
                        const sugeridoExacto = pedidosCli.find(p => {
                            const objetivoDesc = Number(p.faltante_anticipado_efectivo ?? p.total_con_descuento ?? 0);
                            const objetivoNorm = Number(p.faltante_anticipado ?? p.total_presupuesto ?? 0);
                            return (objetivoDesc > 0 && Math.abs(montoP - objetivoDesc) <= 500)
                                || (objetivoNorm > 0 && Math.abs(montoP - objetivoNorm) <= 500);
                        }) || null;
                        const optsHtml = pedidosCli.map(p => {
                            const selAttr = (sugeridoExacto && sugeridoExacto.presupuesto_id === p.presupuesto_id) ? 'selected' : '';
                            const etiquetaDesc = p.califica_descuento_anticipado
                                ? ` · c/${p.porcentaje_pago_anticipado}% OFF: ${currencyFormatter.format(p.faltante_anticipado_efectivo ?? p.total_con_descuento)} (Normal: ${currencyFormatter.format(p.total_presupuesto)})`
                                : ` · Total ${currencyFormatter.format(p.total_presupuesto)} · Resta ${currencyFormatter.format(p.faltante_anticipado)}`;
                            return `<option value="${p.presupuesto_id}" ${selAttr}>#${p.presupuesto_id}${etiquetaDesc} (Mín. CC: ${currencyFormatter.format(p.minimo_encuadre_cc || 0)})</option>`;
                        }).join('');
                        slotAnt.innerHTML = `
                            <div style="margin-top:10px; padding:10px 12px; background:rgba(14,165,233,0.1); border:1px solid rgba(56,189,248,0.4); border-radius:8px; font-size:12px;">
                                <div style="font-weight:700; color:#38bdf8; margin-bottom:6px;">🔐 Este cliente tiene ${pedidosCli.length} pedido(s) esperando liberación</div>
                                <label style="display:flex; align-items:center; gap:7px; cursor:pointer; margin-bottom:5px; color:#e2e8f0;">
                                    <input type="radio" name="swal-destino-b2b" value="CTA_CTE" ${sugeridoExacto ? '' : 'checked'}>
                                    <span><strong>Imputar a Cuenta Corriente</strong> (re-evalúa y libera si cubre el mínimo)</span>
                                </label>
                                <label style="display:flex; align-items:center; gap:7px; cursor:pointer; color:#e2e8f0;">
                                    <input type="radio" name="swal-destino-b2b" value="PAGO_ANTICIPADO" ${sugeridoExacto ? 'checked' : ''}>
                                    <span><strong>Aplicar como Pago Anticipado</strong> (aislado del FIFO de Cta. Cte.)</span>
                                </label>
                                <select id="swal-sel-pedido-anticipado" class="swal2-select" style="width:100%; margin:6px 0 0 0; background:#0f172a; color:#f8fafc; border:1px solid #38bdf8; border-radius:6px; padding:6px 8px; height:36px; font-size:11.5px; display:${sugeridoExacto ? 'block' : 'none'};">${optsHtml}</select>
                            </div>
                        `;
                        slotAnt.querySelectorAll('input[name="swal-destino-b2b"]').forEach(rd => {
                            rd.addEventListener('change', () => {
                                const selEl = document.getElementById('swal-sel-pedido-anticipado');
                                if (selEl) selEl.style.display = rd.value === 'PAGO_ANTICIPADO' && rd.checked ? 'block' : 'none';
                            });
                        });
                    }).catch(() => {});
                }

                window.__lastUnivInfoFin = null;
                if (!esDebito && client.codigo_bunker && montoP > 0) {
                    const slotEl = document.getElementById('swal-univ-financiacion-slot');
                    if (slotEl) {
                        slotEl.innerHTML = `<div style="margin-top:8px; font-size:11px; color:#94a3b8; text-align:center;"><i class="fa-solid fa-spinner fa-spin"></i> Verificando estado de financiación de la cuenta...</div>`;
                    }
                    consultarSimulacionFinanciacionBancaria(client.codigo_bunker, client.cuenta_corriente_id, montoP, fechaCorte).then(infoFin => {
                        window.__lastUnivInfoFin = infoFin;
                        const currentSlot = document.getElementById('swal-univ-financiacion-slot');
                        if (!currentSlot) return;
                        const compU = infoFin?.comp || null;
                        const simFin = infoFin?.sim || null;
                        const salvU = infoFin?.salv || null;
                        const finActivaConIva = Number(simFin?.financiacion_activa_con_iva ?? compU?.financiacion_activa_con_iva ?? compU?.totales?.financiacion_activa_con_iva ?? salvU?.financiacion_total_con_iva ?? 0);
                        const finActivaNeta = Number(simFin?.financiacion_activa_neta ?? compU?.financiacion_activa_neta ?? salvU?.financiacion_total ?? 0);
                        const finActivaIva = Number(simFin?.financiacion_activa_iva ?? compU?.financiacion_activa_iva ?? salvU?.financiacion_iva ?? 0);
                        const finHistBonif = Number(simFin?.financiacion_historica_bonificada_total ?? compU?.financiacion_historica_bonificada_total ?? compU?.totales?.financiacion_historica_bonificada_total ?? 0);
                        const listaCompU = Array.isArray(compU?.comprobantes) ? compU.comprobantes : (compU?.movimientos || []);
                        const diasMaxMora = Math.max(
                            parseInt(compU?.antiguedad_maxima_dias || 0, 10),
                            ...listaCompU.filter(m => Number(m.pendiente_actual ?? m.pendiente ?? 1) > 0.01).map(m => parseInt(m.antiguedad_dias ?? m.dias_antiguedad ?? 0, 10))
                        );
                        if (finActivaConIva > 0.005 && simFin) {
                            const polFinU = resolverPoliticaFinanciacionModalBanco(infoFin, client, finActivaConIva);
                            const defaultModoU = polFinU.modo_banco || 'BONIFICAR';
                            currentSlot.innerHTML = renderizarBloqueFinanciacionModalBanco({
                                radioName: 'swal-modo-fin-banco-univ',
                                saldo,
                                montoMov: montoP,
                                esDebito,
                                infoFin,
                                clientObj: client,
                                finActivaConIva,
                                finActivaNeta,
                                finActivaIva,
                                finHistBonif,
                                diasMaxMora,
                                polFin: polFinU,
                                defaultModo: defaultModoU,
                                esUniversal: true
                            });
                            const syncUnivProy = (modoSel) => {
                                aplicarProyeccionEnDomModalBanco({
                                    radioName: 'swal-modo-fin-banco-univ',
                                    saldoElId: 'swal-univ-saldo-resultante',
                                    subtituloElId: 'swal-univ-saldo-sub',
                                    bannerElId: 'swal-univ-banner-ajuste',
                                    chkAjusteId: 'swal-chk-ajuste-auto-univ',
                                    saldo,
                                    montoMov: montoP,
                                    esDebito,
                                    sim: simFin,
                                    finActivaConIva,
                                    modoSeleccionado: modoSel,
                                    esUniversal: true
                                });
                            };
                            syncUnivProy(defaultModoU);
                            document.querySelectorAll('input[name="swal-modo-fin-banco-univ"]').forEach(radio => {
                                radio.addEventListener('change', () => syncUnivProy(radio.value));
                            });
                        } else {
                            currentSlot.innerHTML = renderizarAvisoDevolucionesPendientesBanco(infoFin);
                            aplicarProyeccionEnDomModalBanco({
                                radioName: 'swal-modo-fin-banco-univ',
                                saldoElId: 'swal-univ-saldo-resultante',
                                subtituloElId: 'swal-univ-saldo-sub',
                                bannerElId: 'swal-univ-banner-ajuste',
                                chkAjusteId: 'swal-chk-ajuste-auto-univ',
                                saldo,
                                montoMov: montoP,
                                esDebito,
                                sim: simFin,
                                finActivaConIva,
                                modoSeleccionado: 'BONIFICAR',
                                esUniversal: true
                            });
                        }
                    });
                }
            }

            function populateSelect(list) {
                clientSelect.innerHTML = '';
                if (list.length === 0) {
                    const opt = document.createElement('option');
                    opt.value = '';
                    opt.textContent = 'No se encontraron clientes coincidentes';
                    clientSelect.appendChild(opt);
                    updateDetailsCard(null);
                    return;
                }
                list.forEach(c => {
                    const opt = document.createElement('option');
                    opt.value = c.id;
                    
                    const cbCode = c.codigo_bunker || 'Sin Cód.';
                    const cuit = c.cuit ? `CUIT: ${c.cuit}` : 'Sin CUIT';
                    const name = c.cliente_nombre ? `${c.razon_social} (${c.cliente_nombre})` : c.razon_social;
                    const saldoVal = parseFloat(c.saldo_cuenta_corriente) || 0;
                    const saldoFmt = currencyFormatter.format(Math.abs(saldoVal));
                    let saldoStr = '';
                    if (saldoVal > 0) saldoStr = ` | 🔴 DEBE: ${saldoFmt}`;
                    else if (saldoVal < 0) saldoStr = ` | 🟢 A FAVOR: ${saldoFmt}`;
                    else saldoStr = ` | ⚪ AL DÍA ($0.00)`;

                    opt.textContent = `${name} [Búnker: ${cbCode}] - ${cuit}${saldoStr}`;
                    clientSelect.appendChild(opt);
                });

                if (list.length > 0) {
                    updateDetailsCard(list[0].id);
                }
            }
            
            populateSelect(clientesBunker);
            searchInput.focus();

            clientSelect.addEventListener('change', () => {
                updateDetailsCard(clientSelect.value);
            });
            
            searchInput.addEventListener('input', () => {
                const terms = searchInput.value.toLowerCase().trim().split(/\s+/).filter(Boolean);
                if (terms.length === 0) {
                    populateSelect(clientesBunker);
                    return;
                }
                
                // Regla #3: Filtrado acumulativo (Espacios = AND) sobre Single Source of Truth
                const filtered = clientesBunker.filter(c => {
                    const searchableText = [
                        c.razon_social,
                        c.cliente_nombre,
                        c.lomas_soft_id,
                        c.codigo_bunker,
                        c.cuit
                    ].filter(Boolean).join(' ').toLowerCase();

                    return terms.every(term => searchableText.includes(term));
                });
                
                populateSelect(filtered);
            });

            window.__activeVincularTab = tabActivoInicial;
            if (soportaTabNodo && opcionesNodos) {
                const tabB2bBtn = document.getElementById('tab-vincular-b2b');
                const tabNodoBtn = document.getElementById('tab-vincular-nodo');
                const panelB2b = document.getElementById('panel-vincular-b2b');
                const panelNodo = document.getElementById('panel-vincular-nodo');
                const selNodo = document.getElementById('sel-nodo-vincular');
                const radioPed = document.getElementById('radio-nodo-modo-pedido');
                const radioSal = document.getElementById('radio-nodo-modo-saldo');
                const wrapPed = document.getElementById('wrap-nodo-pedido');
                const wrapSal = document.getElementById('wrap-nodo-saldo');
                const selPed = document.getElementById('sel-nodo-pedido');
                const selReint = document.getElementById('sel-nodo-reintegro');
                const inpVecSearch = document.getElementById('inp-nodo-vecino-search');
                const selVec = document.getElementById('sel-nodo-vecino');
                const impactCard = document.getElementById('swal-nodo-impact-card');
                const confirmBtn = Swal.getConfirmButton();

                const switchTab = (tab) => {
                    window.__activeVincularTab = tab;
                    if (panelB2b) panelB2b.style.display = tab === 'b2b' ? 'block' : 'none';
                    if (panelNodo) panelNodo.style.display = tab === 'nodo' ? 'block' : 'none';
                    if (tabB2bBtn) tabB2bBtn.style.background = tab === 'b2b' ? '#7c3aed' : '#1e293b';
                    if (tabNodoBtn) tabNodoBtn.style.background = tab === 'nodo' ? '#0f766e' : '#1e293b';
                    if (confirmBtn) {
                        confirmBtn.textContent = tab === 'nodo'
                            ? (esDebito ? '↩️ Conciliar Reintegro Nodo' : '🏪 Vincular a Tienda Nodo')
                            : 'Vincular Cliente';
                        confirmBtn.style.backgroundColor = tab === 'nodo' ? '#0d9488' : '#8b5cf6';
                    }
                };
                if (tabB2bBtn) tabB2bBtn.addEventListener('click', () => switchTab('b2b'));
                if (tabNodoBtn) tabNodoBtn.addEventListener('click', () => switchTab('nodo'));

                const nodosLista = Array.isArray(opcionesNodos.nodos) ? opcionesNodos.nodos : [];
                const pedidosLista = Array.isArray(opcionesNodos.pedidos_pendientes) ? opcionesNodos.pedidos_pendientes : [];
                const vecinosLista = Array.isArray(opcionesNodos.vecinos) ? opcionesNodos.vecinos : [];
                const reintegrosLista = Array.isArray(opcionesNodos.reintegros_pendientes) ? opcionesNodos.reintegros_pendientes : [];

                const optAll = document.createElement('option');
                optAll.value = '';
                optAll.textContent = 'Todos los Nodos activos';
                selNodo.appendChild(optAll);
                nodosLista.forEach(n => {
                    const o = document.createElement('option');
                    o.value = String(n.id);
                    o.textContent = `${n.nombre_marca}${n.modo_prueba ? ' [🧪 MODO PRUEBA]' : ''} (${n.cuenta_madre_codigo || n.codigo_bunker_cliente || ''})`;
                    selNodo.appendChild(o);
                });
                if (sugerenciaNodo?.nodo_id) {
                    selNodo.value = String(sugerenciaNodo.nodo_id);
                } else if (!esDebito && nodosLista.length > 0 && pedidosLista.length === 0) {
                    selNodo.value = String(nodosLista[0].id);
                }

                const actualizarImpactoNodo = () => {
                    if (esDebito) {
                        const rSel = reintegrosLista.find(r => String(r.reintegro_id) === String(selReint?.value));
                        if (rSel) {
                            const coincideMonto = Math.abs(Number(montoPago || 0) - Number(rSel.monto_solicitado || 0)) <= 0.50;
                            impactCard.innerHTML = `
                                <strong>Impacto Contable (Reintegro ${rSel.codigo_solicitud}):</strong> Se debitarán <strong>${currencyFormatter.format(rSel.monto_solicitado)}</strong> en la Cuenta Madre <strong>${rSel.cuenta_madre_codigo || rSel.nodo_marca}</strong> (neteando el crédito original a <strong>$0,00</strong>), confirmando la devolución a <strong>${rSel.vecino_nombre}</strong> (Titular: ${rSel.titular_cuenta_destino}${rSel.cbu_cvu_destino ? ` · CBU ${rSel.cbu_cvu_destino}` : (rSel.alias_destino ? ` · Alias ${rSel.alias_destino}` : '')}).<br>
                                ${!rSel.coincide_cuenta_origen ? '<span style="color:#fde68a;">⚠️ La cuenta destino declarada difiere o no coincide automáticamente con el CUIT/CBU origen aprendido.</span><br>' : ''}
                                ${!coincideMonto ? `<span style="color:#fca5a5;">❌ El débito bancario (${currencyFormatter.format(montoPago)}) no coincide 1:1 con el monto solicitado (${currencyFormatter.format(rSel.monto_solicitado)}).</span>` : '✅ Importe exacto 1:1 verificado.'}
                            `;
                        } else {
                            impactCard.innerHTML = 'No hay solicitudes de reintegro pendientes para conciliar con este débito bancario.';
                        }
                        return;
                    }
                    const modoN = radioSal.checked ? 'SALDO_FAVOR' : 'PEDIDO';
                    if (wrapPed) wrapPed.style.display = modoN === 'PEDIDO' ? 'block' : 'none';
                    if (wrapSal) wrapSal.style.display = modoN === 'SALDO_FAVOR' ? 'block' : 'none';
                    if (modoN === 'PEDIDO') {
                        const pedSel = pedidosLista.find(p => String(p.id) === String(selPed.value));
                        impactCard.innerHTML = pedSel
                            ? `<strong>Impacto Contable (Pedido):</strong> Se conciliará el pedido <strong>#${pedSel.codigo_pedido}</strong> de <strong>${pedSel.nodo_marca}</strong> (${pedSel.vecino_nombre}), acreditando <strong>${currencyFormatter.format(Math.min(Number(montoPago || 0), pedSel.saldo_pendiente))}</strong> en la Cuenta Madre <strong>${pedSel.cuenta_madre_codigo || 'del Nodo'}</strong>, habilitando preparación en Depósito y memorizando CUIT/CBU.`
                            : `Seleccioná un pedido real pendiente o cambiá a <strong>💰 Saldo Real a Favor</strong> si el nodo aún está en Modo Prueba.`;
                    } else {
                        const vecSel = vecinosLista.find(v => String(v.vecino_id) === String(selVec.value));
                        if (vecSel) {
                            const nuevoSaldoFav = Number(vecSel.saldo_custodia_lamda || 0) + Number(montoPago || 0);
                            impactCard.innerHTML = `
                                <strong>Impacto Contable (Saldo Real a Favor):</strong> Se acreditarán <strong>${currencyFormatter.format(montoPago)}</strong> en custodia real a favor de <strong>${vecSel.nombre_completo}</strong> (${vecSel.nodo_marca}, nuevo saldo a favor: <strong>${currencyFormatter.format(nuevoSaldoFav)}</strong>) y en la Cuenta Madre <strong>${vecSel.cuenta_madre_codigo || 'del Nodo'}</strong>.<br>
                                ${vecSel.nodo_modo_prueba ? '<span style="color:#fde68a;">🛡️ El nodo está en MODO PRUEBA: el saldo quedará protegido sin consumirse en simulaciones y sobrevivirá al pase a ACTIVO.</span>' : '✅ El cliente verá el saldo disponible de inmediato en la tienda para aplicarlo en su próxima compra.'}
                            `;
                        } else {
                            impactCard.innerHTML = 'Seleccioná un cliente final verificado para acreditar su Saldo Real a Favor.';
                        }
                    }
                };

                const poblarPedidosYVecinos = () => {
                    const nid = selNodo.value ? Number(selNodo.value) : 0;
                    if (esDebito && selReint) {
                        const rFilt = nid ? reintegrosLista.filter(r => r.nodo_id === nid) : reintegrosLista;
                        selReint.innerHTML = '';
                        if (rFilt.length === 0) {
                            const o = document.createElement('option');
                            o.value = '';
                            o.textContent = '— Sin solicitudes de reintegro pendientes —';
                            selReint.appendChild(o);
                        } else {
                            rFilt.forEach(r => {
                                const o = document.createElement('option');
                                o.value = String(r.reintegro_id);
                                const exacto = Math.abs(r.monto_solicitado - Number(montoPago || 0)) <= 0.50 ? '⭐ ' : '';
                                const alertaOrigen = r.coincide_cuenta_origen ? '' : ' ⚠️';
                                o.textContent = `${exacto}[${r.nodo_marca}] ${r.codigo_solicitud} · ${r.vecino_nombre} · ${currencyFormatter.format(r.monto_solicitado)}${alertaOrigen}`;
                                selReint.appendChild(o);
                            });
                            if (sugerenciaNodo?.reintegro_id && rFilt.some(r => r.reintegro_id === Number(sugerenciaNodo.reintegro_id))) {
                                selReint.value = String(sugerenciaNodo.reintegro_id);
                            } else {
                                const exactR = rFilt.find(r => Math.abs(r.monto_solicitado - Number(montoPago || 0)) <= 0.50);
                                if (exactR) selReint.value = String(exactR.reintegro_id);
                            }
                        }
                        actualizarImpactoNodo();
                        return;
                    }
                    const pedsFilt = nid ? pedidosLista.filter(p => p.nodo_id === nid) : pedidosLista;
                    selPed.innerHTML = '';
                    if (pedsFilt.length === 0) {
                        const o = document.createElement('option');
                        o.value = '';
                        o.textContent = '— Sin pedidos reales pendientes en este Nodo —';
                        selPed.appendChild(o);
                    } else {
                        pedsFilt.forEach(p => {
                            const o = document.createElement('option');
                            o.value = String(p.id);
                            const exacto = Math.abs(p.saldo_pendiente - Number(montoPago || 0)) <= 1 ? '⭐ ' : '';
                            o.textContent = `${exacto}[${p.nodo_marca}] #${p.codigo_pedido} · ${p.vecino_nombre} · Pend: ${currencyFormatter.format(p.saldo_pendiente)}`;
                            selPed.appendChild(o);
                        });
                        if (sugerenciaNodo?.pedido_id && pedsFilt.some(p => p.id === Number(sugerenciaNodo.pedido_id))) {
                            selPed.value = String(sugerenciaNodo.pedido_id);
                        }
                    }

                    const termsV = String(inpVecSearch.value || '').toLowerCase().trim().split(/\s+/).filter(Boolean);
                    const vecsFilt = vecinosLista.filter(v => {
                        if (nid && v.nodo_id !== nid) return false;
                        if (termsV.length === 0) return true;
                        const bag = [v.nombre_completo, v.telefono_whatsapp, v.dni_cuil, v.codigo_vecino, v.nodo_marca].filter(Boolean).join(' ').toLowerCase();
                        return termsV.every(t => bag.includes(t));
                    });
                    selVec.innerHTML = '';
                    if (vecsFilt.length === 0) {
                        const o = document.createElement('option');
                        o.value = '';
                        o.textContent = '— Sin clientes finales coincidentes —';
                        selVec.appendChild(o);
                    } else {
                        vecsFilt.forEach(v => {
                            const o = document.createElement('option');
                            o.value = String(v.vecino_id);
                            const favTxt = v.saldo_custodia_lamda > 0 ? ` · 💰 A favor ${currencyFormatter.format(v.saldo_custodia_lamda)}` : '';
                            const pruebaTxt = v.nodo_modo_prueba ? ' · 🧪 Prueba' : '';
                            o.textContent = `${v.nombre_completo} (${v.telefono_whatsapp || v.codigo_vecino}) [${v.nodo_marca}${pruebaTxt}]${favTxt}`;
                            selVec.appendChild(o);
                        });
                        if (sugerenciaNodo?.vecino_id && vecsFilt.some(v => v.vecino_id === Number(sugerenciaNodo.vecino_id))) {
                            selVec.value = String(sugerenciaNodo.vecino_id);
                        }
                    }
                    actualizarImpactoNodo();
                };

                selNodo.addEventListener('change', poblarPedidosYVecinos);
                radioPed.addEventListener('change', actualizarImpactoNodo);
                radioSal.addEventListener('change', actualizarImpactoNodo);
                selPed.addEventListener('change', actualizarImpactoNodo);
                if (selReint) selReint.addEventListener('change', actualizarImpactoNodo);
                selVec.addEventListener('change', actualizarImpactoNodo);
                inpVecSearch.addEventListener('input', poblarPedidosYVecinos);
                poblarPedidosYVecinos();
                if (confirmBtn && tabActivoInicial === 'nodo') {
                    confirmBtn.textContent = esDebito ? '↩️ Conciliar Reintegro Nodo' : '🏪 Vincular a Tienda Nodo';
                }
            }
        },
        preConfirm: () => {
            if (soportaTabNodo && window.__activeVincularTab === 'nodo') {
                if (esDebito) {
                    const rid = document.getElementById('sel-nodo-reintegro')?.value;
                    if (!rid) {
                        Swal.showValidationMessage('Seleccioná una solicitud de reintegro pendiente para conciliar este débito.');
                        return false;
                    }
                    return { __esNodo: true, modo: 'REINTEGRO_VECINO', reintegro_id: parseInt(rid, 10) };
                }
                const radioSal = document.getElementById('radio-nodo-modo-saldo');
                const modoN = radioSal && radioSal.checked ? 'SALDO_FAVOR' : 'PEDIDO';
                if (modoN === 'PEDIDO') {
                    const pid = document.getElementById('sel-nodo-pedido')?.value;
                    if (!pid) {
                        Swal.showValidationMessage('Seleccioná un pedido real pendiente o elegí "Saldo Real a Favor".');
                        return false;
                    }
                    return { __esNodo: true, modo: 'PEDIDO', pedido_id: parseInt(pid, 10) };
                } else {
                    const vid = document.getElementById('sel-nodo-vecino')?.value;
                    if (!vid) {
                        Swal.showValidationMessage('Seleccioná el cliente final del Nodo a acreditar.');
                        return false;
                    }
                    return { __esNodo: true, modo: 'SALDO_FAVOR', vecino_id: parseInt(vid, 10) };
                }
            }

            const selectVal = document.getElementById('swal-client-select').value;
            if (!selectVal) {
                Swal.showValidationMessage('Debe seleccionar un cliente.');
                return false;
            }
            const client = clientesBunker.find(c => String(c.id) === String(selectVal));
            const saldo = parseFloat(client ? client.saldo_cuenta_corriente : 0) || 0;
            const montoP = parseFloat(montoPago) || 0;
            const saldoEst = esDebito ? (saldo + montoP) : (saldo - montoP);
            const difAbs = parseFloat(Math.abs(saldoEst).toFixed(2));
            const chk = document.getElementById('swal-chk-ajuste-auto-univ');
            const radioFin = document.querySelector('input[name="swal-modo-fin-banco-univ"]:checked');
            const infoFin = window.__lastUnivInfoFin || null;
            const compU = infoFin?.comp || null;
            const simFin = infoFin?.sim || null;
            const salvU = infoFin?.salv || null;
            const finActivaConIva = Number(simFin?.financiacion_activa_con_iva ?? compU?.financiacion_activa_con_iva ?? compU?.totales?.financiacion_activa_con_iva ?? salvU?.financiacion_total_con_iva ?? 0);
            const polFinU = resolverPoliticaFinanciacionModalBanco(infoFin, client, finActivaConIva);
            const modoFin = radioFin ? radioFin.value : (polFinU.modo_banco || 'BONIFICAR');
            const proyFinalU = calcularProyeccionModalBanco({
                saldo,
                montoMov: montoP,
                esDebito,
                sim: simFin,
                finActivaConIva,
                modoSeleccionado: modoFin
            });
            const finHistBonif = Number(simFin?.financiacion_historica_bonificada_total ?? compU?.financiacion_historica_bonificada_total ?? compU?.totales?.financiacion_historica_bonificada_total ?? 0);
            const listaCompU = Array.isArray(compU?.comprobantes) ? compU.comprobantes : (compU?.movimientos || []);
            const diasMaxMora = Math.max(
                parseInt(compU?.antiguedad_maxima_dias || 0, 10),
                ...listaCompU.filter(m => Number(m.pendiente_actual ?? m.pendiente ?? 1) > 0.01).map(m => parseInt(m.antiguedad_dias ?? m.dias_antiguedad ?? 0, 10))
            );

            const destinoB2b = document.querySelector('input[name="swal-destino-b2b"]:checked')?.value || 'CTA_CTE';
            if (!esDebito && destinoB2b === 'PAGO_ANTICIPADO') {
                const pidAnt = document.getElementById('swal-sel-pedido-anticipado')?.value;
                if (!pidAnt) {
                    Swal.showValidationMessage('Seleccioná el presupuesto al que querés aplicar el Pago Anticipado.');
                    return false;
                }
                return {
                    __esAnticipado: true,
                    presupuesto_id: parseInt(pidAnt, 10),
                    clienteId: selectVal
                };
            }

            return {
                clienteId: selectVal,
                aplicarAjuste: proyFinalU.permitirAjusteAuto && Boolean(chk && chk.checked),
                montoAjuste: proyFinalU.permitirAjusteAuto ? proyFinalU.diferenciaAbs : 0,
                modoFinanciacion: modoFin,
                ccId: infoFin?.ccId || client?.cuenta_corriente_id || null,
                finActivaConIva,
                finHistBonif,
                diasMaxMora,
                bonificado: Boolean(finActivaConIva > 0 && modoFin === 'BONIFICAR')
            };
        }
    });

    if (resObj && resObj.__esAnticipado) {
        const enviarVinculoAnticipado = async (modoDescuento = 'AUTO') => {
            mostrarLoading(true, 'Aplicando Pago Anticipado...');
            const respA = await fetch(`${API_BASE_URL}/movimientos/${movimientoId}/vincular-pedido-anticipado`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    presupuesto_id: resObj.presupuesto_id,
                    modo_descuento_anticipado: modoDescuento
                })
            });
            const jsonA = await respA.json();
            mostrarLoading(false);
            return { respA, jsonA };
        };
        try {
            let { respA, jsonA } = await enviarVinculoAnticipado('AUTO');
            if (respA.status === 409 && jsonA?.code === 'EXCEDENTE_DESCUENTO_ANTICIPADO' && jsonA?.details) {
                const det = jsonA.details;
                const eleccion = await Swal.fire({
                    icon: 'question',
                    title: `Excedente detectado (${det.porcentaje}% OFF disponible)`,
                    html: `
                        <div style="text-align:left; font-size:13px; line-height:1.5; color:#1e293b;">
                            Este pedido <strong>#${det.presupuesto_id}</strong> califica al <strong>${det.porcentaje}% OFF</strong> por Pago Anticipado:<br>
                            • Importe normal: <strong>${currencyFormatter.format(det.total_normal)}</strong><br>
                            • Importe con ${det.porcentaje}% OFF: <strong style="color:#15803d;">${currencyFormatter.format(det.total_con_descuento)}</strong> (ahorro ${currencyFormatter.format(det.ahorro_total)})<br>
                            • Transferencia recibida: <strong>${currencyFormatter.format(det.total_acumulado)}</strong><br>
                            • Diferencia a favor: <strong style="color:#0284c7;">${currencyFormatter.format(det.excedente_a_favor)}</strong>
                        </div>
                    `,
                    showDenyButton: true,
                    showCancelButton: true,
                    confirmButtonText: `Aplicar ${det.porcentaje}% OFF + crédito en Cta. Cte.`,
                    denyButtonText: 'Conciliar a precio regular (sin 5%)',
                    cancelButtonText: 'Cancelar',
                    confirmButtonColor: '#16a34a',
                    denyButtonColor: '#475569'
                });
                if (eleccion.isConfirmed) {
                    ({ respA, jsonA } = await enviarVinculoAnticipado('APLICAR_CON_EXCEDENTE_CC'));
                } else if (eleccion.isDenied) {
                    ({ respA, jsonA } = await enviarVinculoAnticipado('SIN_DESCUENTO'));
                } else {
                    return;
                }
            }
            if (!respA.ok || !jsonA.success) {
                Swal.fire({ icon: 'error', title: 'No se pudo aplicar', text: jsonA.error || 'Error aplicando Pago Anticipado.' });
                return;
            }
            await cargarMovimientos();
            Swal.fire({
                icon: 'success',
                title: jsonA.data?.liberado ? 'Pedido Liberado por Pago Anticipado' : 'Anticipo Parcial Aplicado',
                text: jsonA.message,
                confirmButtonColor: '#0284c7'
            });
        } catch (errA) {
            mostrarLoading(false);
            Swal.fire({ icon: 'error', title: 'Error de Red', text: errA.message });
        }
        return;
    }

    if (resObj && resObj.__esNodo && onConfirmNodo) {
        await onConfirmNodo(resObj);
        return;
    }

    if (resObj && resObj.clienteId && onConfirm) {
        onConfirm(parseInt(resObj.clienteId, 10), resObj);
    }
}

async function abrirBuscadorClientes(movimientoId, tabInicial = 'b2b') {
    const movObj = (typeof rawMovements !== 'undefined' && Array.isArray(rawMovements))
        ? rawMovements.find(m => m.id == movimientoId)
        : null;
    const creditoVal = movObj ? (parseFloat(movObj.credito) || 0) : 0;
    const debitoVal = movObj ? (parseFloat(movObj.debito) || 0) : 0;
    const esDebito = debitoVal > 0 && creditoVal === 0;
    const montoMov = creditoVal > 0 ? creditoVal : debitoVal;

    await abrirBuscadorClientesUniversal({
        titulo: esDebito ? 'Vincular Pago Emitido a Cliente' : 'Vincular Cobro Bancario',
        subtitulo: esDebito 
            ? 'Seleccioná el cliente/colaborador B2B o conciliá este débito contra un Reintegro de Saldo a Favor de Tienda Nodo.'
            : 'Elegí un cliente B2B de Búnker o vinculá la transferencia a un Pedido / Cliente Final de Tienda Nodo.',
        montoPago: montoMov,
        esDebito: esDebito,
        fechaCorte: (!esDebito && movObj?.fecha_movimiento) ? extraerFechaCorteYmd(movObj.fecha_movimiento) : null,
        movimientoId: movimientoId,
        sugerenciaNodo: movObj?.sugerencia_nodo || null,
        tabInicial: tabInicial,
        onConfirm: (clienteId, opcionesAjuste) => {
            ejecutarVinculacion(movimientoId, clienteId, opcionesAjuste);
        },
        onConfirmNodo: async (payloadNodo) => {
            try {
                mostrarLoading(true, 'Vinculando movimiento a Tienda Nodo...');
                const resp = await fetch(`${API_BASE_URL}/movimientos/${movimientoId}/vincular-nodo`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(payloadNodo)
                });
                const json = await resp.json();
                mostrarLoading(false);
                if (!resp.ok || !json.success) {
                    Swal.fire({
                        icon: 'error',
                        title: 'No se pudo vincular',
                        text: json.error || 'Error al vincular con Tienda Nodo.'
                    });
                    return;
                }
                await cargarMovimientos();
                Swal.fire({
                    icon: 'success',
                    title: payloadNodo.modo === 'REINTEGRO_VECINO'
                        ? 'Reintegro Bancario Conciliado'
                        : (payloadNodo.modo === 'SALDO_FAVOR' ? 'Saldo a Favor Acreditado' : 'Pedido de Nodo Conciliado'),
                    text: payloadNodo.modo === 'REINTEGRO_VECINO'
                        ? `Se cerró el reintegro pendiente y se neteó la Cuenta Madre del Nodo.`
                        : (payloadNodo.modo === 'SALDO_FAVOR'
                            ? `Se acreditó el saldo real a favor del cliente y la Cuenta Madre del Nodo.`
                            : `Se concilió el pedido y se acreditó la Cuenta Madre del Nodo.`),
                    timer: 1800,
                    showConfirmButton: false
                });
            } catch (err) {
                mostrarLoading(false);
                Swal.fire({ icon: 'error', title: 'Error de Red', text: err.message });
            }
        }
    });
}

/**
 * Ejecuta la llamada API de vinculación/desvinculación y actualiza la grilla
 */
async function ejecutarVinculacion(movimientoId, clienteId, opcionesAjuste = {}) {
    try {
        mostrarLoading(true, clienteId ? 'Guardando vinculación...' : 'Removiendo vinculación...');
        const response = await fetch(`${API_BASE_URL}/movimientos/${movimientoId}/vincular-cliente`, {
            method: 'PUT',
            headers: {
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({ 
                clienteId,
                aplicarAjuste: opcionesAjuste.aplicarAjuste || false,
                montoAjuste: opcionesAjuste.montoAjuste || 0,
                modoFinanciacion: opcionesAjuste.modoFinanciacion || 'BONIFICAR'
            })
        });
        
        const result = await response.json();
        if (result.success) {
            if (result.data && result.data.desglose_financiacion) {
                opcionesAjuste.desgloseFacturado = result.data.desglose_financiacion;
            } else if (
                clienteId &&
                result.data &&
                result.data.movimiento_cc &&
                (opcionesAjuste.modoFinanciacion === 'DESGLOSAR_INTERNA' || opcionesAjuste.modoFinanciacion === 'DESGLOSAR_ARCA')
            ) {
                const ccIdTarget = opcionesAjuste.ccId || result.data.movimiento_cc.cuenta_corriente_id;
                if (ccIdTarget) {
                    try {
                        const modoFact = opcionesAjuste.modoFinanciacion === 'DESGLOSAR_ARCA' ? 'APROBACION_ARCA' : 'APROBACION_INTERNA';
                        const respFin = await fetch(`${LOGISTICA_API_BASE}/api/logistica/bunker/cuentas-corrientes/${ccIdTarget}/facturar-interes-pago`, {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({
                                pago_mov_id: result.data.movimiento_cc.id,
                                modo_facturacion: modoFact
                            })
                        });
                        const dataFin = await respFin.json();
                        if (dataFin && dataFin.success && dataFin.saldo_capital_actual !== undefined) {
                            result.data.saldo_cuenta_corriente = dataFin.saldo_capital_actual;
                            opcionesAjuste.desgloseFacturado = dataFin.data || dataFin;
                        }
                    } catch (errFin) {
                        console.warn('⚠️ [BANCARIO-FRONT] Error aplicando desglose de financiación:', errFin);
                    }
                }
            }

            // 1. Actualizar inmediatamente en memoria y re-renderizar la fila sin esperar el recálculo pesado
            if (Array.isArray(rawMovements)) {
                const idx = rawMovements.findIndex(m => m.id == movimientoId);
                if (idx !== -1) {
                    if (clienteId && result.data && result.data.cliente) {
                        rawMovements[idx].cliente_id = clienteId;
                        rawMovements[idx].cliente_razon_social = result.data.cliente.razon_social;
                        rawMovements[idx].cliente_nombre = result.data.cliente.cliente_nombre;
                        rawMovements[idx].cliente_codigo_bunker = result.data.cliente.codigo_bunker_cliente;
                    } else if (!clienteId) {
                        rawMovements[idx].cliente_id = null;
                        rawMovements[idx].cliente_razon_social = null;
                        rawMovements[idx].cliente_nombre = null;
                        rawMovements[idx].cliente_codigo_bunker = null;
                    }
                }
                aplicarFiltrosYRenderizar();
            }

            mostrarLoading(false);

            // Recargar movimientos completos en segundo plano sin bloquear la apertura de la ventana de WhatsApp
            cargarMovimientos().catch(err => console.warn('⚠️ [BANCARIO-FRONT] Error refrescando movimientos en 2do plano:', err));

            // 2. Si se vinculó a un cliente y se generó un comprobante en Cuenta Corriente,
            // abrir en el acto el modal oficial de despacho por WhatsApp
            if (clienteId && Array.isArray(result.data?.pedidos_liberados_auto) && result.data.pedidos_liberados_auto.length > 0) {
                const idsLib = result.data.pedidos_liberados_auto.map(p => '#' + p.presupuesto_id).join(', ');
                await Swal.fire({
                    icon: 'success',
                    title: 'Pedido liberado automáticamente',
                    text: `El cobro encuadró la cuenta corriente y liberó ${idsLib} para entrega.`,
                    confirmButtonColor: '#10b981',
                    timer: 3200
                });
            }
            if (clienteId && result.data && result.data.movimiento_cc) {
                await abrirModalEnvioComprobanteBancario({
                    movCC: result.data.movimiento_cc,
                    cliente: result.data.cliente,
                    saldoActual: result.data.saldo_cuenta_corriente,
                    esDebito: !result.data.es_cobro,
                    opcionesFinanciacion: opcionesAjuste
                });
            } else {
                Swal.fire({
                    icon: 'success',
                    title: clienteId ? 'Vinculación Exitosa' : 'Desvinculación Exitosa',
                    text: result.message,
                    confirmButtonColor: '#8b5cf6',
                    timer: 1500
                });
            }
        } else {
            Swal.fire({
                icon: 'error',
                title: 'Error de Servidor',
                text: result.error || 'Ocurrió un fallo al actualizar el movimiento.'
            });
        }
    } catch (e) {
        console.error('❌ [BANCARIO-FRONT] Error al vincular/desvincular cliente:', e);
        Swal.fire({
            icon: 'error',
            title: 'Error de Red',
            text: 'No se pudo establecer conexión con el servidor.'
        });
    } finally {
        mostrarLoading(false);
    }
}

/**
 * Permite abrir el modal de envío de Recibo + PDF de Políticas para un movimiento bancario ya vinculado
 */
async function reenviarComprobanteBancario(movimientoId) {
    try {
        if (clientesBunker.length === 0) {
            await cargarClientesBunker();
        }
        const movObj = (Array.isArray(rawMovements) ? rawMovements.find(m => m.id == movimientoId) : null);
        if (!movObj || !movObj.cliente_id) {
            Swal.fire({ icon: 'warning', title: 'Sin cliente vinculado', text: 'Este movimiento aún no tiene un cliente vinculado.' });
            return;
        }
        const clientObj = clientesBunker.find(c => String(c.id) === String(movObj.cliente_id));
        const codigoBunker = movObj.cliente_codigo_bunker || clientObj?.codigo_bunker;
        if (!codigoBunker) {
            Swal.fire({ icon: 'error', title: 'Error', text: 'No se encontró el código Búnker del cliente.' });
            return;
        }

        mostrarLoading(true, 'Cargando comprobante y datos de la cuenta...');
        const respCtas = await fetch(`${LOGISTICA_API_BASE}/api/logistica/bunker/cuentas-corrientes?cliente=${encodeURIComponent(codigoBunker)}`).then(r => r.json());
        const cuentas = Array.isArray(respCtas?.data) ? respCtas.data : [];
        const ctaPrincipal = cuentas.find(c => c.nombre_cuenta === 'Cuenta Principal') || cuentas[0];
        const clienteFull = respCtas?.cliente || {
            id: movObj.cliente_id,
            razon_social: movObj.cliente_razon_social || clientObj?.razon_social,
            cliente_nombre: movObj.cliente_nombre || clientObj?.cliente_nombre,
            codigo_bunker_cliente: codigoBunker
        };

        if (!ctaPrincipal || !ctaPrincipal.id) {
            mostrarLoading(false);
            Swal.fire({ icon: 'error', title: 'Error', text: 'No se encontró la Cuenta Corriente del cliente.' });
            return;
        }

        const respMovs = await fetch(`${LOGISTICA_API_BASE}/api/logistica/bunker/cuentas-corrientes/${ctaPrincipal.id}/movimientos`).then(r => r.json());
        const listaMovs = Array.isArray(respMovs?.data) ? respMovs.data : [];
        const tagMov = `[Mov: ${movimientoId}]`;
        let movCC = listaMovs.find(m => (m.descripcion || '').includes(tagMov));
        if (!movCC) {
            const montoBuscado = parseFloat(movObj.credito) > 0 ? parseFloat(movObj.credito) : parseFloat(movObj.debito);
            movCC = listaMovs.find(m => Math.abs((parseFloat(m.monto) || 0) - montoBuscado) < 0.01);
        }
        mostrarLoading(false);

        if (!movCC) {
            Swal.fire({ icon: 'warning', title: 'Comprobante no hallado', text: 'No se encontró el asiento correspondiente en la Cuenta Corriente.' });
            return;
        }

        const esDebito = (parseFloat(movObj.debito) || 0) > 0 && (parseFloat(movObj.credito) || 0) === 0;
        await abrirModalEnvioComprobanteBancario({
            movCC: { ...movCC, cuenta_corriente_id: ctaPrincipal.id },
            cliente: clienteFull,
            saldoActual: parseFloat(ctaPrincipal.saldo) || 0,
            esDebito
        });
    } catch (err) {
        mostrarLoading(false);
        console.error('❌ [BANCARIO-FRONT] Error abriendo modal de reenvío:', err);
        Swal.fire({ icon: 'error', title: 'Error', text: 'No se pudo cargar el comprobante de la cuenta corriente.' });
    }
}

/**
 * Abre el modal interactivo de envío de comprobante por WhatsApp/Email
 * idéntico al de la Cuenta Corriente pero integrado fluidamente tras vincular en Cuentas Bancarias.
 */
async function abrirModalEnvioComprobanteBancario({ movCC, cliente, saldoActual, esDebito = false, opcionesFinanciacion = null }) {
    if (!cliente || !movCC) return;

    const configKey = `cc_envio_comprobante_config_${cliente.codigo_bunker_cliente}`;
    let savedConfig = null;
    try {
        const raw = localStorage.getItem(configKey);
        if (raw) savedConfig = JSON.parse(raw);
    } catch(e) {}

    // Resolver ID de cuenta corriente y composición post-pago para informar saldo consolidado real y políticas de financiación
    let ccId = opcionesFinanciacion?.ccId || movCC.cuenta_corriente_id || null;
    let compPost = null;
    let salvPost = null;
    try {
        if (!ccId && cliente.codigo_bunker_cliente) {
            const respBuscar = await fetch(`${LOGISTICA_API_BASE}/api/logistica/bunker/cuentas-corrientes?cliente=${encodeURIComponent(cliente.codigo_bunker_cliente)}`);
            const dataBuscar = await respBuscar.json();
            const match = (dataBuscar.data || []).find(item => item.codigo_bunker_cliente === cliente.codigo_bunker_cliente);
            if (match && (match.cuenta_corriente_id || match.id)) ccId = match.cuenta_corriente_id || match.id;
        }
        if (ccId) {
            const [dataComp, dataSalv] = await Promise.all([
                fetch(`${LOGISTICA_API_BASE}/api/logistica/bunker/cuentas-corrientes/${ccId}/composicion-saldo`).then(r => r.json()).catch(() => null),
                fetch(`${LOGISTICA_API_BASE}/api/logistica/bunker/cuentas-corrientes/${ccId}/salvavidas-simulacion`).then(r => r.json()).catch(() => null)
            ]);
            if (dataComp && dataComp.success) {
                compPost = dataComp.data;
            }
            if (dataSalv && dataSalv.success) {
                salvPost = dataSalv.data;
            }
        }
    } catch (errComp) {
        console.warn('⚠️ [BANCARIO-FRONT] No se pudo consultar composición post-pago:', errComp);
    }

    // Recuperar y parsear contactos de WhatsApp
    let contacts = [];
    const rawWp = (cliente.whatsapp_facturas || '').trim();
    if (rawWp.startsWith('[')) {
        try {
            contacts = JSON.parse(rawWp);
        } catch(e) {}
    }
    if (!Array.isArray(contacts) || contacts.length === 0) {
        const rawPhone = (!rawWp.startsWith('[') ? rawWp : '') || cliente.celular || cliente.telefono || '';
        contacts = rawPhone.split(',').map(num => ({
            numero: num.trim(),
            nombre: '',
            cargo: '',
            default_resumen: true
        })).filter(c => c.numero);
    }
    contacts = contacts.map(c => {
        const sil = c.silenciado_global === true;
        const defRecibo = !sil && (c.default_recibo !== undefined
            ? c.default_recibo === true
            : (c.default_efectivo !== undefined ? c.default_efectivo === true : (c.default_resumen === true || c.default === true)));
        return {
            ...c,
            numero: c.numero ? c.numero.replace(/\D/g, '') : '',
            nombre: c.nombre || '',
            cargo: c.cargo || '',
            silenciado_global: sil,
            default_recibo: defRecibo,
            default_resumen: sil ? false : (c.default_resumen === true || c.default === true)
        };
    }).filter(c => c.numero.length > 0);

    // Recuperar y parsear contactos de Email
    let emails = [];
    const rawEmail = (cliente.email_facturas || '').trim();
    if (rawEmail.startsWith('[')) {
        try {
            emails = JSON.parse(rawEmail);
        } catch(e) {}
    }
    if (!Array.isArray(emails) || emails.length === 0) {
        const rawEmailVal = (!rawEmail.startsWith('[') ? rawEmail : '');
        if (rawEmailVal) {
            emails = rawEmailVal.split(',').map(e => ({
                email: e.trim(),
                nombre: '',
                cargo: '',
                default_factura: true
            })).filter(e => e.email);
        }
    }
    emails = emails.map(e => {
        const sil = e.silenciado_global === true;
        const defRecibo = !sil && (e.default_recibo !== undefined
            ? e.default_recibo === true
            : (e.default_efectivo !== undefined ? e.default_efectivo === true : (e.default_factura === true)));
        return {
            ...e,
            email: e.email ? e.email.trim() : '',
            nombre: e.nombre || '',
            cargo: e.cargo || '',
            silenciado_global: sil,
            default_recibo: defRecibo,
            default_factura: sil ? false : (e.default_factura !== false)
        };
    }).filter(e => e.email.length > 0);

    // Saldo consolidado (incluyendo financiación activa si quedara saldo pendiente, alineado con el cuadro del Recibo PDF)
    const currentAccountBalance = compPost?.saldo_actual !== undefined
        ? parseFloat(compPost.saldo_actual)
        : (compPost?.totales?.saldo_actual !== undefined
            ? parseFloat(compPost.totales.saldo_actual)
            : (saldoActual !== undefined ? parseFloat(saldoActual) : (parseFloat(movCC.saldo_resultante) || 0)));
    const tieneSalvHabilitadoPost = Boolean(salvPost?.reglas_aplicadas?.habilitado);
    const finActivaPost = salvPost
        ? (tieneSalvHabilitadoPost ? Number(salvPost.financiacion_total_con_iva || 0) : 0)
        : Number(compPost?.financiacion_activa_con_iva ?? compPost?.totales?.financiacion_activa_con_iva ?? 0);
    const totalProyectadoPost = (tieneSalvHabilitadoPost && finActivaPost > 0 && salvPost?.saldo_total_proyectado_con_iva !== undefined)
        ? Number(salvPost.saldo_total_proyectado_con_iva)
        : parseFloat((currentAccountBalance + finActivaPost).toFixed(2));
    const impMovActual = (compPost?.imputaciones_por_movimiento && movCC?.id)
        ? compPost.imputaciones_por_movimiento[String(movCC.id)]
        : null;
    const fueCobroConFinanciacion = Boolean(
        opcionesFinanciacion?.desgloseFacturado ||
        impMovActual?.tiene_financiacion_imputada ||
        (opcionesFinanciacion?.modoFinanciacion && opcionesFinanciacion.modoFinanciacion !== 'BONIFICAR')
    );
    const finBonificadaReciente = fueCobroConFinanciacion
        ? 0
        : Number(
            (opcionesFinanciacion?.bonificado ? opcionesFinanciacion?.finActivaConIva : 0) ||
            impMovActual?.financiacion_bonificada_con_iva ||
            compPost?.financiacion_bonificada_con_iva ||
            compPost?.totales?.financiacion_bonificada_con_iva ||
            0
        );
    const autoCheckPoliticas = fueCobroConFinanciacion
        ? false
        : Boolean(opcionesFinanciacion?.bonificado || (finBonificadaReciente > 0 && Math.abs(currentAccountBalance) <= 0.01));

    let saldoStatusText = '';
    if (currentAccountBalance >= -0.01 && currentAccountBalance <= 0.01) {
        saldoStatusText = 'Su cuenta corriente se encuentra al día ($0,00).';
    } else if (currentAccountBalance < -0.01) {
        const absSaldo = Math.abs(currentAccountBalance);
        const formattedSaldo = currencyFormatter.format(absSaldo);
        saldoStatusText = `Ha quedado un saldo a favor de ${formattedSaldo}`;
    } else {
        const formattedCap = currencyFormatter.format(currentAccountBalance);
        if (finActivaPost > 0) {
            const formattedTot = currencyFormatter.format(totalProyectadoPost);
            const formattedFin = currencyFormatter.format(finActivaPost);
            saldoStatusText = `Saldo total pendiente en cuenta corriente: ${formattedTot} (Capital: ${formattedCap} + Servicio de Financiación c/IVA: ${formattedFin}).`;
        } else {
            saldoStatusText = `Saldo pendiente en cuenta corriente: ${formattedCap}`;
        }
    }

    const nroCompStr = movCC.numero_comprobante || (esDebito ? `PAGO-TRANSF-${String(movCC.id).padStart(8, '0')}` : `REC-PAGO-${String(movCC.id).padStart(8, '0')}`);

    const construirMensajeDinamico = (incluirPoliticas = false) => {
        if (esDebito) {
            return `Adjuntamos comprobante de transferencia ${nroCompStr}.\nMuchas gracias.`;
        }
        if (incluirPoliticas) {
            return `Adjuntamos Recibo de pago ${nroCompStr} y Políticas de Financiación.\nMuchas gracias.`;
        }
        return `Adjuntamos Recibo de pago ${nroCompStr}.\nMuchas gracias.`;
    };

    const defaultMessage = construirMensajeDinamico(autoCheckPoliticas);
    const desgFin = opcionesFinanciacion?.desgloseFacturado || null;
    const bloqueDesgloseAplicadoHtml = desgFin ? `
            <div style="padding: 10px 12px; background: #fffbeb; border: 1px solid #fcd34d; border-radius: 8px; display: flex; justify-content: space-between; align-items: center; gap: 10px;">
                <div style="font-size: 11.5px; color: #78350f; line-height: 1.35;">
                    <div style="font-weight: 800; color: #b45309; margin-bottom: 2px;">🏛️ Desglose Capital + Interés Aplicado y Enviado a Facturación</div>
                    <div>Capital cancelado: <strong>${currencyFormatter.format(desgFin.capital_cancelado || 0)}</strong> · Interés Financiación c/IVA: <strong>${currencyFormatter.format(desgFin.financiacion_con_iva || 0)}</strong></div>
                    <div style="font-size: 11px; color: #92400e; margin-top: 2px;">Comprobante en Facturación: <strong>${desgFin.etiqueta_comprobante || `Factura #${desgFin.factura_id}`}</strong></div>
                </div>
                <a href="index.html" target="_blank" style="font-size: 11px; background: #0284c7; color: #ffffff; padding: 6px 10px; border-radius: 6px; text-decoration: none; font-weight: 700; white-space: nowrap;">
                    🧾 Ir a Facturación
                </a>
            </div>
    ` : '';

    // Armar HTML del modal con estilos limpios
    let htmlContent = `
        <div style="text-align: left; font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; display: flex; flex-direction: column; gap: 12px;">
            <div style="padding: 10px 12px; background: rgba(34, 197, 94, 0.1); border: 1px solid rgba(34, 197, 94, 0.3); border-radius: 8px; display: flex; justify-content: space-between; align-items: center;">
                <div>
                    <div style="font-size: 13px; font-weight: 700; color: #16a34a;"><i class="fa-solid fa-circle-check"></i> Vinculación Registrada en Cuenta Corriente</div>
                    <div style="font-size: 12px; color: #475569; margin-top: 2px;">${cliente.razon_social} ${cliente.cliente_nombre ? `(${cliente.cliente_nombre})` : ''} · <strong>${nroCompStr}</strong></div>
                </div>
                <a href="${LOGISTICA_API_BASE}/api/logistica/bunker/cuentas-corrientes/movimientos/${movCC.id}/pdf" target="_blank" style="font-size: 11px; background: #ffffff; color: #dc2626; border: 1px solid #fca5a5; padding: 5px 9px; border-radius: 6px; text-decoration: none; font-weight: 600; display: inline-flex; align-items: center; gap: 5px; box-shadow: 0 1px 2px rgba(0,0,0,0.05);" title="Ver comprobante generado en PDF">
                    <i class="fa-solid fa-file-pdf"></i> Ver Recibo PDF
                </a>
            </div>
            ${bloqueDesgloseAplicadoHtml}

            ${!esDebito && ccId ? `
            <!-- Documentos PDF Adjuntos (Recibo + Políticas y Beneficio de Financiación LAMDA) -->
            <div style="border: 1px solid #bae6fd; border-radius: 8px; padding: 10px 12px; background: #f0f9ff;">
                <div style="font-size: 12px; font-weight: 700; color: #0369a1; margin-bottom: 6px; display: flex; align-items: center; justify-content: space-between;">
                    <span>📎 Documentos PDF a Enviar al Cliente</span>
                    <a href="${LOGISTICA_API_BASE}/api/logistica/bunker/cuentas-corrientes/${ccId}/reporte-pdf?tipo_doc=politicas_financiacion&movimiento_id=${movCC.id}&inline=1" target="_blank"
                       style="font-size: 10.5px; background: #ffffff; color: #0284c7; border: 1px solid #7dd3fc; padding: 3px 8px; border-radius: 5px; text-decoration: none; font-weight: 700; display: inline-flex; align-items: center; gap: 4px;">
                       👁️ Ver PDF Políticas
                    </a>
                </div>
                <label style="display: flex; align-items: flex-start; gap: 8px; padding: 7px 8px; background: #ffffff; border: 1px solid ${autoCheckPoliticas ? '#34d399' : '#bae6fd'}; border-radius: 6px; cursor: pointer; margin: 0;">
                    <input type="checkbox" id="swal-chk-adjuntar-politicas-pdf" ${autoCheckPoliticas ? 'checked' : ''} style="margin-top: 2px; width: 15px; height: 15px; accent-color: #0284c7; cursor: pointer;">
                    <div style="flex: 1; font-size: 11px; line-height: 1.35;">
                        <div style="font-weight: 700; color: #0f172a;">
                            📘 Adjuntar PDF: "Políticas y Beneficio de Financiación LAMDA" (con ejemplo práctico de su cuenta)
                        </div>
                        <div style="color: #475569; margin-top: 2px;">
                            ${finBonificadaReciente > 0
                                ? `Explica las 4 etapas (0% hasta 7 días, +3 días gracia, comodines hasta 14 días, eCheq sin costo) e informa que hoy se bonificó el 100% (${currencyFormatter.format(finBonificadaReciente)}) ${currentAccountBalance < -0.01 ? `dejando un saldo a favor de ${currencyFormatter.format(Math.abs(currentAccountBalance))}` : 'dejando la cuenta en $0,00'} para aplicarse desde próximas órdenes.`
                                : `Explica las 4 etapas de financiación (0% hasta 7 días, +3 días gracia, comodines hasta 14 días, eCheq sin costo) y el ejemplo práctico de la cuenta.`}
                        </div>
                    </div>
                </label>
            </div>
            ` : ''}

            <!-- Sección WhatsApp -->
            <div style="border: 1px solid #e2e8f0; border-radius: 8px; padding: 12px; background: #f9fafb;">
                <h4 style="margin: 0 0 8px 0; font-size: 13px; color: #16a34a; display: flex; align-items: center; gap: 6px; font-weight: 600;">
                    📱 Enviar por WhatsApp
                </h4>
    `;

    if (contacts.length === 0) {
        htmlContent += `
            <p style="font-size: 11px; color: #94a3b8; margin: 0 0 6px 0;">No hay contactos de WhatsApp preconfigurados en la ficha.</p>
        `;
    } else {
        htmlContent += `
            <div style="display: flex; flex-direction: column; gap: 6px; max-height: 110px; overflow-y: auto; padding: 2px; border: 1px solid #e2e8f0; border-radius: 6px; margin-bottom: 8px; background: white;">
        `;

        contacts.forEach((c, index) => {
            const silenciado = c.silenciado_global === true;
            let isChecked = false;
            if (!silenciado) {
                if (savedConfig && savedConfig.selectedWps) {
                    isChecked = savedConfig.selectedWps.includes(c.numero);
                } else {
                    isChecked = c.default_recibo === true;
                }
            }

            const formattedNum = c.numero.replace(/\D/g, '');
            let displayNum = c.numero;
            if (formattedNum.length === 10) {
                displayNum = `(${formattedNum.substring(0,3)}) ${formattedNum.substring(3,6)}-${formattedNum.substring(6,10)}`;
            } else if (formattedNum.length === 13 && formattedNum.startsWith('549')) {
                displayNum = `+54 9 (${formattedNum.substring(3,6)}) ${formattedNum.substring(6,9)}-${formattedNum.substring(9,13)}`;
            } else if (formattedNum.length === 11 && formattedNum.startsWith('54')) {
                displayNum = `+54 (${formattedNum.substring(2,5)}) ${formattedNum.substring(5,8)}-${formattedNum.substring(8,11)}`;
            }

            const labelText = c.nombre 
                ? `<strong>${c.nombre}</strong>${c.cargo ? ` <span style="font-size: 9px; background: #e0f2fe; color: #0369a1; padding: 1px 4px; border-radius: 3px; font-weight: 600; text-transform: uppercase; margin-left: 4px;">${c.cargo}</span>` : ''}`
                : `Contacto #${index + 1}`;
            const badgeSil = silenciado
                ? ` <span style="font-size: 9px; background: #fef3c7; color: #92400e; border: 1px solid #f59e0b; padding: 1px 4px; border-radius: 3px; font-weight: 800; margin-left: 4px;">🔇 Sin automáticos</span>`
                : '';

            htmlContent += `
                <label style="display: flex; align-items: flex-start; gap: 8px; padding: 6px; border: 1px solid ${silenciado ? '#fed7aa' : '#f1f5f9'}; border-radius: 4px; background: ${silenciado ? '#fff7ed' : '#fafafa'}; cursor: ${silenciado ? 'not-allowed' : 'pointer'}; opacity: ${silenciado ? '0.68' : '1'}; transition: background 0.2s; margin-bottom: 0;">
                    <input type="checkbox" class="swal-comp-contacto-wp-chk" value="${c.numero}" ${isChecked ? 'checked' : ''} ${silenciado ? 'disabled' : ''} style="margin-top: 2px; cursor: ${silenciado ? 'not-allowed' : 'pointer'}; width: 14px; height: 14px; accent-color: #25d366;">
                    <div style="flex: 1; font-size: 11px;">
                        <div style="color: #1f2937; margin-bottom: 1px;">${labelText}${badgeSil}</div>
                        <div style="color: #6b7280;">📞 ${displayNum}</div>
                    </div>
                </label>
            `;
        });

        htmlContent += `</div>`;
    }

    const savedCustomPhone = (savedConfig && savedConfig.customPhone) ? savedConfig.customPhone : '';

    htmlContent += `
                <div>
                    <label style="display: block; font-size: 11px; font-weight: 600; color: #6b7280; margin-bottom: 3px;">Otro número de WhatsApp:</label>
                    <input type="text" id="swal-comp-custom-phone" placeholder="Ej: 2216615746" value="${savedCustomPhone}" style="width: 100%; padding: 6px; border: 1px solid #d1d5db; border-radius: 4px; font-size: 11px; box-sizing: border-box;">
                </div>
            </div>

            <!-- Sección Correo Electrónico (Opcional) -->
            ${emails.length > 0 ? `
            <div style="border: 1px solid #e2e8f0; border-radius: 8px; padding: 12px; background: #f9fafb;">
                <h4 style="margin: 0 0 8px 0; font-size: 13px; color: #2563eb; display: flex; align-items: center; gap: 6px; font-weight: 600;">
                    ✉️ Enviar por Correo Electrónico (Opcional)
                </h4>
                <div style="display: flex; flex-direction: column; gap: 6px; max-height: 90px; overflow-y: auto; padding: 2px; border: 1px solid #e2e8f0; border-radius: 6px; margin-bottom: 8px; background: white;">
                    ${emails.map((e, index) => {
                        const silenciado = e.silenciado_global === true;
                        let isChecked = false;
                        if (!silenciado) {
                            if (savedConfig && savedConfig.selectedEmails) {
                                isChecked = savedConfig.selectedEmails.includes(e.email);
                            } else {
                                isChecked = e.default_recibo === true;
                            }
                        }
                        const labelText = e.nombre ? `<strong>${e.nombre}</strong>` : `Email #${index + 1}`;
                        const badgeSil = silenciado
                            ? ` <span style="font-size: 9px; background: #fef3c7; color: #92400e; border: 1px solid #f59e0b; padding: 1px 4px; border-radius: 3px; font-weight: 800; margin-left: 4px;">🔇 Sin automáticos</span>`
                            : '';
                        return `
                            <label style="display: flex; align-items: flex-start; gap: 8px; padding: 6px; border: 1px solid ${silenciado ? '#fed7aa' : '#f1f5f9'}; border-radius: 4px; background: ${silenciado ? '#fff7ed' : '#fafafa'}; cursor: ${silenciado ? 'not-allowed' : 'pointer'}; opacity: ${silenciado ? '0.68' : '1'}; margin-bottom: 0;">
                                <input type="checkbox" class="swal-comp-contacto-email-chk" value="${e.email}" ${isChecked ? 'checked' : ''} ${silenciado ? 'disabled' : ''} style="margin-top: 2px; cursor: ${silenciado ? 'not-allowed' : 'pointer'}; width: 14px; height: 14px; accent-color: #2563eb;">
                                <div style="flex: 1; font-size: 11px;">
                                    <div style="color: #1f2937; margin-bottom: 1px;">${labelText}${badgeSil}</div>
                                    <div style="color: #6b7280; word-break: break-all;">@ ${e.email}</div>
                                </div>
                            </label>
                        `;
                    }).join('')}
                </div>
            </div>
            ` : ''}

            <!-- Cuerpo del mensaje -->
            <div>
                <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 5px;">
                    <label style="font-size: 11.5px; font-weight: 600; color: #374151;">Cuerpo del Mensaje (Editable):</label>
                    <button type="button" id="btn-reset-cc-mensaje" style="background: none; border: none; color: #4f46e5; font-size: 10.5px; font-weight: 600; cursor: pointer; text-decoration: underline;">
                        🔄 Regenerar Mensaje Dinámico
                    </button>
                </div>
                <textarea id="swal-comp-mensaje" style="width: 100%; height: 85px; padding: 6px; border: 1px solid #d1d5db; border-radius: 6px; font-size: 11.5px; box-sizing: border-box; resize: vertical; font-family: inherit; line-height: 1.4;"></textarea>
            </div>

            <!-- Botón de guardar configuración -->
            <button type="button" id="btn-save-cc-config" style="width: 100%; background: #f3e8ff; color: #6b21a8; border: 1px solid #d8b4fe; border-radius: 6px; padding: 7px 12px; font-size: 11.5px; font-weight: 600; cursor: pointer; transition: all 0.2s; display: flex; align-items: center; justify-content: center; gap: 5px;">
                💾 Guardar Preferencias de Contacto
            </button>
        </div>
    `;

    const { value: modalResult } = await Swal.fire({
        title: 'Enviar Comprobante',
        html: htmlContent,
        icon: 'question',
        showCancelButton: true,
        confirmButtonText: '📤 Enviar por WhatsApp',
        cancelButtonText: 'Omitir / Listo',
        confirmButtonColor: '#16a34a',
        cancelButtonColor: '#6b7280',
        didOpen: () => {
            const textarea = document.getElementById('swal-comp-mensaje');
            const chkPoliticas = document.getElementById('swal-chk-adjuntar-politicas-pdf');
            if (textarea) textarea.value = defaultMessage;

            if (chkPoliticas && textarea) {
                chkPoliticas.addEventListener('change', () => {
                    textarea.value = construirMensajeDinamico(chkPoliticas.checked);
                });
            }

            const btnReset = document.getElementById('btn-reset-cc-mensaje');
            if (btnReset && textarea) {
                btnReset.addEventListener('click', () => {
                    const incPol = chkPoliticas ? chkPoliticas.checked : false;
                    textarea.value = construirMensajeDinamico(incPol);
                });
            }

            const btnSave = document.getElementById('btn-save-cc-config');
            if (btnSave) {
                btnSave.addEventListener('click', async () => {
                    const selectedWps = Array.from(document.querySelectorAll('.swal-comp-contacto-wp-chk:checked')).map(el => el.value);
                    const selectedEmails = Array.from(document.querySelectorAll('.swal-comp-contacto-email-chk:checked')).map(el => el.value);
                    const customPhone = document.getElementById('swal-comp-custom-phone').value.trim();

                    const config = {
                        selectedWps,
                        selectedEmails,
                        customPhone
                    };

                    localStorage.setItem(configKey, JSON.stringify(config));

                    // Persistir también default_recibo en la ficha Búnker sin pisar default_resumen (Saldos CC)
                    const bunkerId = cliente.bunker_cliente_id || cliente.id;
                    if (bunkerId && rawWp.startsWith('[')) {
                        try {
                            const updatedWps = contacts.map(c => ({
                                ...c,
                                default_recibo: c.silenciado_global === true ? false : selectedWps.includes(c.numero),
                                default_efectivo: c.silenciado_global === true ? false : selectedWps.includes(c.numero)
                            }));
                            const updatedEms = emails.map(e => ({
                                ...e,
                                default_recibo: e.silenciado_global === true ? false : selectedEmails.includes(e.email),
                                default_efectivo: e.silenciado_global === true ? false : selectedEmails.includes(e.email)
                            }));
                            await fetch(`${LOGISTICA_API_BASE}/api/logistica/bunker/clientes/${bunkerId}/whatsapp-contacts`, {
                                method: 'PATCH',
                                headers: { 'Content-Type': 'application/json' },
                                body: JSON.stringify({
                                    whatsapp_facturas: JSON.stringify(updatedWps),
                                    ...(rawEmail.startsWith('[') ? { email_facturas: JSON.stringify(updatedEms) } : {})
                                })
                            });
                        } catch (_) {}
                    }

                    const originalText = btnSave.innerHTML;
                    btnSave.innerHTML = '✓ ¡Preferencias guardadas!';
                    btnSave.style.backgroundColor = '#dcfce7';
                    btnSave.style.color = '#15803d';
                    btnSave.style.borderColor = '#86efac';

                    setTimeout(() => {
                        btnSave.innerHTML = originalText;
                        btnSave.style.backgroundColor = '';
                        btnSave.style.color = '';
                        btnSave.style.borderColor = '';
                    }, 2500);
                });
            }
        },
        preConfirm: () => {
            const selectedWps = Array.from(document.querySelectorAll('.swal-comp-contacto-wp-chk:checked')).map(el => el.value);
            const selectedEmails = Array.from(document.querySelectorAll('.swal-comp-contacto-email-chk:checked')).map(el => el.value);
            const customPhone = document.getElementById('swal-comp-custom-phone').value.trim();
            const mensajeTexto = document.getElementById('swal-comp-mensaje').value;
            const chkPoliticas = document.getElementById('swal-chk-adjuntar-politicas-pdf');
            const adjuntarPoliticas = chkPoliticas ? chkPoliticas.checked : false;

            const wps = [...selectedWps];
            if (customPhone) {
                customPhone.split(',').forEach(p => {
                    const clean = p.replace(/[^\d]/g, '');
                    if (clean) wps.push(clean);
                });
            }

            const mails = [...selectedEmails];

            if (wps.length === 0 && mails.length === 0) {
                Swal.showValidationMessage('Debe seleccionar o ingresar al menos un número de WhatsApp o Email.');
                return false;
            }

            return { wps, mails, mensajeTexto, adjuntarPoliticas };
        }
    });

    if (modalResult) {
        const { wps, mails, mensajeTexto, adjuntarPoliticas } = modalResult;
        const documentosAdjuntos = adjuntarPoliticas ? ['recibo', 'politicas_financiacion'] : ['recibo'];
        const promises = [];

        const parseSafeBancario = async (resp) => {
            if (typeof window.parsearRespuestaApiSegura === 'function') {
                return window.parsearRespuestaApiSegura(resp);
            }
            const raw = await resp.text().catch(() => '');
            const t = String(raw || '').trim();
            if (t && !/^<!doctype|^<html/i.test(t)) {
                try {
                    const parsed = JSON.parse(t);
                    const ok = resp.ok && Boolean(parsed && (parsed.success === true || parsed.ok === true));
                    return { ok, data: parsed, message: parsed?.message || parsed?.error || `HTTP ${resp.status}` };
                } catch (_) {}
            }
            return {
                ok: false,
                incierto: true,
                data: null,
                message: `Entrega incierta (HTTP ${resp.status || 0}) — verificar en CRM WhatsApp antes de reenviar.`
            };
        };

        if (wps.length > 0) {
            promises.push(
                fetch(`${LOGISTICA_API_BASE}/api/logistica/bunker/cuentas-corrientes/movimientos/${movCC.id}/whatsapp`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        destinatarios: wps.join(', '),
                        mensajeTexto: mensajeTexto,
                        documentos_adjuntos: documentosAdjuntos,
                        adjuntarPoliticasPdf: adjuntarPoliticas
                    })
                }).then(async r => {
                    const parsed = await parseSafeBancario(r);
                    if (!parsed.ok || !parsed.data?.success) {
                        throw new Error(parsed.message || 'Error al enviar por WhatsApp');
                    }
                    return parsed.data;
                })
            );
        }

        if (mails.length > 0) {
            promises.push(
                fetch(`${LOGISTICA_API_BASE}/api/logistica/bunker/cuentas-corrientes/movimientos/${movCC.id}/email`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        destinatarios: mails.join(', '),
                        mensajeTexto: mensajeTexto,
                        documentos_adjuntos: documentosAdjuntos,
                        adjuntarPoliticasPdf: adjuntarPoliticas
                    })
                }).then(async r => {
                    const parsed = await parseSafeBancario(r);
                    if (!parsed.ok || !parsed.data?.success) {
                        throw new Error(parsed.message || 'Error al enviar por Email');
                    }
                    return parsed.data;
                })
            );
        }

        if (promises.length > 0) {
            Swal.fire({
                title: 'Enviando Comprobante...',
                text: 'Por favor, espere mientras se despacha el documento.',
                allowOutsideClick: false,
                allowEscapeKey: false,
                showConfirmButton: false,
                didOpen: () => {
                    Swal.showLoading();
                }
            });

            try {
                await Promise.all(promises);
                Swal.fire({
                    icon: 'success',
                    title: '¡Enviado con Éxito!',
                    text: adjuntarPoliticas
                        ? 'El comprobante y el PDF de Políticas y Beneficios de Financiación han sido enviados correctamente.'
                        : 'El comprobante ha sido enviado correctamente.',
                    confirmButtonColor: '#16a34a'
                });
            } catch (err) {
                console.error('❌ [BANCARIO-FRONT] Error al despachar comprobante:', err);
                Swal.fire({
                    icon: 'error',
                    title: 'Fallo al Enviar',
                    text: err.message || 'No se pudo enviar el comprobante.',
                    confirmButtonColor: '#ef4444'
                });
            }
        }
    }
}

// Exponer funciones al contexto global de window para eventos inline HTML (onclick)
window.desvincularAnticipadoConfirmado = async function(movimientoId, presupuestoId) {
    const conf = await Swal.fire({
        icon: 'warning',
        title: `¿Desvincular Pago Anticipado #${presupuestoId}?`,
        text: 'El movimiento bancario volverá a quedar libre y el presupuesto regresará a espera si no cubre el total.',
        showCancelButton: true,
        confirmButtonColor: '#ef4444',
        confirmButtonText: 'Sí, desvincular',
        cancelButtonText: 'Cancelar'
    });
    if (!conf.isConfirmed) return;
    try {
        mostrarLoading(true, 'Desvinculando cobro anticipado...');
        const resp = await fetch(`${API_BASE_URL}/movimientos/${movimientoId}/vincular-pedido-anticipado`, { method: 'DELETE' });
        const json = await resp.json();
        mostrarLoading(false);
        if (!resp.ok || !json.success) {
            Swal.fire({ icon: 'error', title: 'No se pudo desvincular', text: json.error || 'Error al desvincular.' });
            return;
        }
        await cargarMovimientos();
        Swal.fire({ icon: 'success', title: 'Desvinculado', text: json.message, timer: 1800, showConfirmButton: false });
    } catch (err) {
        mostrarLoading(false);
        Swal.fire({ icon: 'error', title: 'Error de Red', text: err.message });
    }
};

window.vincularClienteConfirmado = vincularClienteConfirmado;
window.desvincularClienteConfirmado = desvincularClienteConfirmado;
window.desvincularNodoConfirmado = desvincularNodoConfirmado;
window.abrirBuscadorClientes = abrirBuscadorClientes;

/**
 * Formatea la fecha y antigüedad legible de una copia en caché de contingencia
 */
function formatearAntiguedadCache(isoDate) {
    if (!isoDate) return 'fecha desconocida';
    const d = new Date(isoDate);
    if (isNaN(d.getTime())) return String(isoDate);
    const fechaFmt = d.toLocaleString('es-AR');
    const diffMs = Math.max(0, Date.now() - d.getTime());
    const diffMin = Math.floor(diffMs / 60000);
    let ago = '';
    if (diffMin < 1) ago = 'hace instantes';
    else if (diffMin < 60) ago = `hace ${diffMin} min`;
    else if (diffMin < 1440) {
        const horas = Math.floor(diffMin / 60);
        ago = `hace ${horas} h`;
    } else {
        const dias = Math.floor(diffMin / 1440);
        ago = `hace ${dias} día${dias === 1 ? '' : 's'}`;
    }
    return `${fechaFmt} (${ago})`;
}

/**
 * Muestra u oculta el banner de contingencia cuando el backend responde desde caché local
 */
function actualizarBannerContingenciaCheques(meta) {
    const banner = document.getElementById('cheques-cache-warning-banner');
    const textElem = document.getElementById('cheques-cache-warning-text');
    const dateElem = document.getElementById('cheques-cache-warning-date');
    const titleElem = document.getElementById('cheques-origen-titulo');

    if (meta && meta.desde_cache) {
        if (banner) banner.style.display = 'flex';
        if (textElem) {
            textElem.textContent = '⚠️ Mostrando datos de contingencia (caché local offline por caída temporal de Supabase)';
        }
        if (dateElem) {
            const fechaTexto = formatearAntiguedadCache(meta.cache_actualizado_en);
            const motivo = meta.motivo_contingencia ? ` · Motivo: ${meta.motivo_contingencia}` : '';
            dateElem.textContent = `Última actualización en caché: ${fechaTexto}${motivo}`;
        }
        if (titleElem) {
            titleElem.textContent = '📂 Cheques en Cartera (⚠️ Caché de Contingencia)';
        }
    } else {
        if (banner) banner.style.display = 'none';
        if (titleElem) {
            titleElem.textContent = '📂 Cheques en Cartera (Online Supabase)';
        }
    }
}

/**
 * Limpia la vista actual de cheques para evitar mostrar registros residuales de otra solapa
 */
function limpiarVistaChequesPorEstado({ esError = false, titulo = '', detalle = '' } = {}) {
    rawCheques = [];
    const tbody = document.getElementById('cheques-tbody');
    if (tbody) tbody.innerHTML = '';

    const countElem = document.getElementById('cheques-count');
    if (countElem) {
        countElem.textContent = esError ? 'Error al sincronizar' : 'Sincronizando...';
    }

    const labelTotal = currentChequesEstado === 'ENDOSADO'
        ? 'Total Endosado'
        : (currentChequesEstado === 'TODOS' ? 'Total Histórico' : 'Total en Cartera');
    const sidebarTitle = document.querySelector('#sidebar-seccion-cheques .balance-card h4');
    if (sidebarTitle) sidebarTitle.textContent = labelTotal;

    const totalAmountElem = document.getElementById('cheques-total-amount');
    if (totalAmountElem) totalAmountElem.textContent = currencyFormatter.format(0);

    const totalCountElem = document.getElementById('cheques-total-count');
    if (totalCountElem) {
        totalCountElem.textContent = esError ? 'Sin datos sincronizados' : 'Sincronizando...';
    }

    const banner = document.getElementById('cheques-cache-warning-banner');
    if (banner) banner.style.display = 'none';

    const titleElem = document.getElementById('cheques-origen-titulo');
    if (titleElem) {
        titleElem.textContent = esError
            ? '📂 Cheques en Cartera (Error de Sincronización)'
            : '📂 Cheques en Cartera (Online Supabase)';
    }

    const emptyState = document.getElementById('empty-state-cheques');
    const emptyIcon = document.getElementById('empty-state-cheques-icon');
    const emptyTitle = document.getElementById('empty-state-cheques-title');
    const emptyDesc = document.getElementById('empty-state-cheques-desc');
    const retryBtn = document.getElementById('btn-reintentar-cheques-error');

    if (esError && emptyState) {
        if (emptyIcon) {
            emptyIcon.className = 'fa-solid fa-triangle-exclamation empty-state-icon';
            emptyIcon.style.color = 'var(--error)';
            emptyIcon.style.opacity = '0.9';
        }
        if (emptyTitle) emptyTitle.textContent = titulo || 'No se pudieron sincronizar los cheques';
        if (emptyDesc) emptyDesc.textContent = detalle || 'Ocurrió un error al consultar el servidor.';
        if (retryBtn) retryBtn.style.display = 'inline-flex';
        emptyState.style.display = 'flex';
    } else if (emptyState) {
        if (retryBtn) retryBtn.style.display = 'none';
        emptyState.style.display = 'none';
    }
}

/**
 * Obtiene el listado de cheques desde el backend
 */
async function cargarCheques() {
    const reqSeq = ++chequesRequestSeq;
    limpiarVistaChequesPorEstado({ esError: false });

    try {
        mostrarLoading(true, 'Sincronizando cartera con Supabase...');
        let response;
        try {
            response = await fetch(`${API_BASE_URL}/cheques?estado=${currentChequesEstado}`);
        } catch (networkError) {
            if (reqSeq !== chequesRequestSeq) return;
            console.error('Error de red al sincronizar cheques:', networkError);
            const titulo = 'Error de Conexión (Red)';
            const detalle = 'No se pudo establecer conexión de red con el servidor de Facturación para sincronizar cheques.';
            limpiarVistaChequesPorEstado({ esError: true, titulo, detalle });
            Swal.fire({
                icon: 'error',
                title: titulo,
                text: detalle
            });
            return;
        }

        if (reqSeq !== chequesRequestSeq) return;

        let result = null;
        try {
            result = await response.json();
        } catch (parseErr) {
            result = null;
        }

        if (reqSeq !== chequesRequestSeq) return;

        if (!response.ok) {
            let titulo = (result && result.error) ? result.error : `Error del Servidor (HTTP ${response.status})`;
            let detalle = (result && (result.message || result.error))
                ? (result.message || result.error)
                : `El servidor respondió con estado HTTP ${response.status} al sincronizar cheques.`;

            if (result && result.code === 'SUPABASE_AUTH_ERROR') {
                titulo = 'Error de Autenticación con Supabase';
            } else if (result && result.code === 'SUPABASE_UNAVAILABLE') {
                titulo = 'Supabase No Disponible';
            }

            limpiarVistaChequesPorEstado({ esError: true, titulo, detalle });
            Swal.fire({
                icon: 'error',
                title: titulo,
                text: detalle
            });
            return;
        }

        if (result && result.success) {
            rawCheques = result.data || [];
            actualizarBannerContingenciaCheques(result.meta || null);
            aplicarFiltrosYRenderizarCheques();
        } else {
            const titulo = (result && result.error) ? result.error : 'Error al Sincronizar';
            const detalle = (result && (result.message || result.error))
                ? (result.message || result.error)
                : 'No se pudieron recuperar los cheques.';
            limpiarVistaChequesPorEstado({ esError: true, titulo, detalle });
            Swal.fire({
                icon: 'error',
                title: titulo,
                text: detalle
            });
        }
    } finally {
        if (reqSeq === chequesRequestSeq) {
            mostrarLoading(false);
        }
    }
}

/**
 * Filtra los cheques en base a la búsqueda y el estado, y actualiza la UI
 */
function aplicarFiltrosYRenderizarCheques() {
    const busqueda = document.getElementById('filtro-cheque-busqueda').value.toLowerCase().trim();
    const estado = document.getElementById('filtro-cheque-estado').value;
    
    let filtered = [...rawCheques];
    
    // 1. Filtrar por búsqueda
    if (busqueda) {
        filtered = filtered.filter(ch => {
            const num = String(ch.numero_cheque || '').toLowerCase();
            const banco = String(ch.banco_emisor || '').toLowerCase();
            const librador = String(ch.librador_razon_social || '').toLowerCase();
            return num.includes(busqueda) || banco.includes(busqueda) || librador.includes(busqueda);
        });
    }
    
    // 2. Filtrar por estado de vinculación
    if (estado === 'DISPONIBLES') {
        filtered = filtered.filter(ch => !ch.cliente_id);
    } else if (estado === 'VINCULADOS') {
        filtered = filtered.filter(ch => ch.cliente_id);
    }

    // 2.5 Ordenar siempre por fecha del cheque (fecha_pago) descendente: más recientes arriba y más antiguos al final
    filtered.sort((a, b) => {
        const timeA = a.fecha_pago ? new Date(a.fecha_pago).getTime() : -Infinity;
        const timeB = b.fecha_pago ? new Date(b.fecha_pago).getTime() : -Infinity;
        const validA = Number.isFinite(timeA) ? timeA : -Infinity;
        const validB = Number.isFinite(timeB) ? timeB : -Infinity;
        if (validB !== validA) return validB - validA;
        return String(b.numero_cheque || '').localeCompare(String(a.numero_cheque || ''));
    });
    
    // 3. Calcular sumas para el Sidebar de Cheques
    const totalAmount = rawCheques.reduce((sum, ch) => sum + (parseFloat(ch.importe) || 0), 0);
    const totalCount = rawCheques.length;
    
    const labelTotal = currentChequesEstado === 'ENDOSADO' ? 'Total Endosado' : (currentChequesEstado === 'TODOS' ? 'Total Histórico' : 'Total en Cartera');
    const labelCount = currentChequesEstado === 'ENDOSADO' ? 'endosados' : (currentChequesEstado === 'TODOS' ? 'totales' : 'activos');
    
    const sidebarTitle = document.querySelector('#sidebar-seccion-cheques .balance-card h4');
    if (sidebarTitle) sidebarTitle.textContent = labelTotal;
    
    document.getElementById('cheques-total-amount').textContent = currencyFormatter.format(totalAmount);
    document.getElementById('cheques-total-count').textContent = `${totalCount} cheque${totalCount === 1 ? '' : 's'} ${labelCount}`;
    
    renderCheques(filtered);
}

/**
 * Renderiza la grilla de cheques en el DOM
 */
function renderCheques(cheques) {
    const tbody = document.getElementById('cheques-tbody');
    const emptyState = document.getElementById('empty-state-cheques');
    const countElem = document.getElementById('cheques-count');
    
    tbody.innerHTML = '';
    
    const countText = `${cheques.length} cheque${cheques.length === 1 ? '' : 's'} encontrado${cheques.length === 1 ? '' : 's'}`;
    countElem.textContent = countText;
    
    if (cheques.length === 0) {
        const emptyIcon = document.getElementById('empty-state-cheques-icon');
        const emptyTitle = document.getElementById('empty-state-cheques-title');
        const emptyDesc = document.getElementById('empty-state-cheques-desc');
        const retryBtn = document.getElementById('btn-reintentar-cheques-error');
        if (emptyIcon) {
            emptyIcon.className = 'fa-solid fa-money-check empty-state-icon';
            emptyIcon.style.color = '';
            emptyIcon.style.opacity = '';
        }
        if (emptyTitle) emptyTitle.textContent = 'Sin cheques en cartera';
        if (emptyDesc) emptyDesc.textContent = 'No se encontraron cheques registrados en cartera que coincidan con los filtros.';
        if (retryBtn) retryBtn.style.display = 'none';
        emptyState.style.display = 'flex';
        return;
    }
    
    emptyState.style.display = 'none';
    
    cheques.forEach(ch => {
        const tr = document.createElement('tr');
        
        // Coalescencia y fallbacks explícitos para registros históricos con valores nulos
        const bancoStr = ch.banco_emisor || "Histórico / No Registrado";
        const libradorStr = ch.librador_razon_social || "Librador Desconocido";
        const fechaPagoStr = ch.fecha_pago ? formatFecha(ch.fecha_pago) : "N/A (Histórico)";
        const importeStr = currencyFormatter.format(ch.importe);
        
        // Renderizar badge de estado
        let estadoHtml = '';
        const est = String(ch.estado_interno || '').toUpperCase();
        if (est === 'EN_CARTERA') {
            estadoHtml = `<span class="badge badge-estado-cartera">En Cartera</span>`;
        } else if (est === 'ENDOSADO') {
            estadoHtml = `<span class="badge badge-estado-endosado">Endosado</span>`;
        } else if (est === 'ACREDITADO') {
            estadoHtml = `<span class="badge badge-estado-acreditado">Acreditado</span>`;
        } else if (est === 'DEVUELTO') {
            estadoHtml = `<span class="badge badge-estado-devuelto">Devuelto</span>`;
        } else {
            estadoHtml = `<span class="badge badge-otros">${ch.estado_interno || 'N/A'}</span>`;
        }
        
        // Columna de destino / endosado
        let destinoHtml = '-';
        if (ch.proveedor_nombre_comercial) {
            destinoHtml = `<span class="badge badge-proveedor"><i class="fa-solid fa-truck-ramp-box"></i> ${ch.proveedor_nombre_comercial}</span>`;
        }
        
        let clientHtml = '';
        if (ch.cliente_id) {
            const shieldBadge = ch.reconciliado_por_numero 
                ? `<span class="badge" style="background: rgba(139, 92, 246, 0.2); color: #c084fc; border: 1px solid rgba(139, 92, 246, 0.4); font-size: 10px;" title="Conciliación automática granítica por Nro de Cheque único (${ch.numero_cheque})"><i class="fa-solid fa-shield-halved"></i> Conciliado Único</span>`
                : '';

            clientHtml = `
                <div style="display: inline-flex; align-items: center; gap: 8px; flex-wrap: wrap;">
                    <span class="btn-link-action linked" title="Cliente vinculado"><i class="fa-solid fa-circle-check"></i> ${ch.cliente_razon_social}</span>
                    ${shieldBadge}
                    <button class="btn-link-action" onclick="desvincularChequeConfirmado('${ch.id}', '${ch.numero_cheque}', '${ch.cliente_razon_social}')" title="Desvincular Cheque" style="background: rgba(239, 68, 68, 0.15); color: #ef4444; border: 1px solid rgba(239, 68, 68, 0.3); padding: 5px 8px;"><i class="fa-solid fa-unlink"></i> Desvincular</button>
                </div>
            `;
        } else if (ch.estado_interno === 'EN_CARTERA' || ch.estado_interno === 'ENDOSADO') {
            clientHtml = `<button class="btn-link-action" onclick="abrirBuscadorClientesParaCheque('${ch.id}', '${ch.numero_cheque}')"><i class="fa-solid fa-link"></i> Vincular Cliente</button>`;
        } else {
            clientHtml = `<span style="font-size: 0.85em; color: var(--text-muted); font-style: italic; padding-left: 10px;">No vinculable (${ch.estado_interno || 'N/A'})</span>`;
        }
        
        tr.innerHTML = `
            <td style="white-space: nowrap; font-weight: 500;">${fechaPagoStr}</td>
            <td style="font-family: monospace; font-weight: 600;">${ch.numero_cheque}</td>
            <td>${estadoHtml}</td>
            <td>${bancoStr}</td>
            <td style="text-align: right; font-weight: 600;" class="credit-value">${importeStr}</td>
            <td style="white-space: nowrap; overflow: hidden; text-overflow: ellipsis;" title="${libradorStr}">${libradorStr}</td>
            <td>${destinoHtml}</td>
            <td>${clientHtml}</td>
        `;
        
        tbody.appendChild(tr);
    });
}

/**
 * Abre el buscador de clientes para vincular un cheque
 */
async function abrirBuscadorClientesParaCheque(chequeId, numeroCheque) {
    const ch = (typeof rawCheques !== 'undefined' && Array.isArray(rawCheques))
        ? rawCheques.find(c => String(c.id) === String(chequeId))
        : null;
    const montoCheque = ch ? parseFloat(ch.importe || 0) : 0;

    await abrirBuscadorClientesUniversal({
        titulo: 'Vincular Cheque a Cliente',
        subtitulo: `Vinculando Cheque Nro: <strong>${numeroCheque}</strong>. Se generará de forma automática un crédito a favor en su Cuenta Corriente.`,
        montoPago: montoCheque,
        onConfirm: (clienteId, opcionesAjuste) => {
            vincularChequeConfirmado(chequeId, clienteId, opcionesAjuste);
        }
    });
}

/**
 * Realiza la llamada de vinculación de cheque en el backend
 */
async function vincularChequeConfirmado(chequeId, clienteId, opcionesAjuste = {}) {
    try {
        mostrarLoading(true, 'Guardando vinculación contable...');
        let response;
        try {
            response = await fetch(`${API_BASE_URL}/cheques/${chequeId}/vincular`, {
                method: 'PUT',
                headers: {
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify({ 
                    clienteId,
                    aplicarAjuste: opcionesAjuste.aplicarAjuste || false,
                    montoAjuste: opcionesAjuste.montoAjuste || 0
                })
            });
        } catch (networkErr) {
            console.error('Error de red al vincular cheque:', networkErr);
            Swal.fire({
                icon: 'error',
                title: 'Error de Conexión (Red)',
                text: 'No se pudo establecer conexión de red con el servidor para vincular el cheque.'
            });
            return;
        }
        
        const result = await response.json().catch(() => null);
        if (response.ok && result && result.success) {
            Swal.fire({
                icon: 'success',
                title: 'Vínculo Registrado',
                text: result.message,
                confirmButtonColor: '#8b5cf6',
                timer: 2000
            });
            await cargarCheques();
        } else {
            Swal.fire({
                icon: 'error',
                title: (result && result.error) || `Error del Servidor (HTTP ${response.status})`,
                text: (result && (result.message || result.error)) || 'Ocurrió un fallo al vincular el cheque.'
            });
        }
    } catch (e) {
        console.error('Error al vincular cheque:', e);
        Swal.fire({
            icon: 'error',
            title: 'Error de Vinculación',
            text: e.message || 'Ocurrió un fallo inesperado al vincular el cheque.'
        });
    } finally {
        mostrarLoading(false);
    }
}

/**
 * Muestra el diálogo modal para desvincular un cheque
 */
async function desvincularChequeConfirmado(chequeId, numeroCheque, razonSocial) {
    const result = await Swal.fire({
        title: '¿Desvincular Cheque?',
        html: `<p>¿Desea remover la asignación del cheque Nro <strong>${numeroCheque}</strong> asociado al cliente:</p><p style="margin-top: 8px; font-weight: 700; color: #ef4444; font-size: 16px;">${razonSocial}</p><p style="margin-top: 8px; font-size: 12px; color: var(--text-muted);">Esta acción eliminará el crédito de la cuenta corriente del cliente.</p>`,
        icon: 'warning',
        showCancelButton: true,
        confirmButtonColor: '#ef4444',
        cancelButtonColor: '#475569',
        confirmButtonText: 'Sí, Desvincular',
        cancelButtonText: 'Cancelar'
    });
    
    if (result.isConfirmed) {
        try {
            mostrarLoading(true, 'Removiendo crédito contable...');
            let response;
            try {
                response = await fetch(`${API_BASE_URL}/cheques/${chequeId}/desvincular`, {
                    method: 'PUT'
                });
            } catch (networkErr) {
                console.error('Error de red al desvincular cheque:', networkErr);
                Swal.fire({
                    icon: 'error',
                    title: 'Error de Conexión (Red)',
                    text: 'No se pudo establecer conexión de red con el servidor.'
                });
                return;
            }
            
            const resJson = await response.json().catch(() => null);
            if (response.ok && resJson && resJson.success) {
                Swal.fire({
                    icon: 'success',
                    title: 'Desvinculación Completa',
                    text: resJson.message,
                    confirmButtonColor: '#8b5cf6',
                    timer: 2000
                });
                await cargarCheques();
            } else {
                Swal.fire({
                    icon: 'error',
                    title: (resJson && resJson.error) || `Error al Desvincular (HTTP ${response.status})`,
                    text: (resJson && (resJson.message || resJson.error)) || 'Ocurrió un fallo al desasociar el cheque.'
                });
            }
        } catch (e) {
            console.error('Error al desvincular cheque:', e);
            Swal.fire({
                icon: 'error',
                title: 'Error al Desvincular',
                text: e.message || 'Ocurrió un error inesperado al desasociar el cheque.'
            });
        } finally {
            mostrarLoading(false);
        }
    }
}

// Exponer funciones al contexto global de window para eventos inline HTML (onclick)
window.vincularClienteConfirmado = vincularClienteConfirmado;
window.desvincularClienteConfirmado = desvincularClienteConfirmado;
window.desvincularNodoConfirmado = desvincularNodoConfirmado;
window.abrirBuscadorClientes = abrirBuscadorClientes;
window.vincularChequeConfirmado = vincularChequeConfirmado;
window.desvincularChequeConfirmado = desvincularChequeConfirmado;
window.abrirBuscadorClientesParaCheque = abrirBuscadorClientesParaCheque;
