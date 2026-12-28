'use strict';

let campanasList = [];
let productoresList = [];
let transportistasList = [];
let campanaActivaId = null;
let detalleActual = null;
let tabActiva = 'publicacion';
let labNetworkInfo = null;
let labHostSeleccionado = 'localhost';
let labModoPortalSeleccionado = 'AUTO'; // '5173' | '3005' | 'AUTO'
let labClienteCodigoSeleccionado = '';
let labProductorIdSeleccionado = null;
let alertasMonitoreoGlobal = [];
let configModoPool = null;
let termometroInteresData = null;
let filtroInteresActivo = 'TODOS';
let busquedaInteres = '';
let tabAutoSeleccionadaAlInicio = false;
let tramosDraft = [];
let escalaVolumenDraft = [];
let escalaComisionLamdaDraft = [];
let atencionProdVolDraft = [];
let simOla1Timer = null;
const ESCALA_COMISION_SUGERIDA = [
    { min_cajas: 1, max_cajas: 2, comision_pct: 10 },
    { min_cajas: 3, max_cajas: 5, comision_pct: 8 },
    { min_cajas: 6, max_cajas: null, comision_pct: 6 }
];
const labTokensCache = new Map(); // `${campId}:${rol}` -> { token, cotizacion_id }

const fmtArs = (n) => {
    const val = Number(n || 0);
    return val.toLocaleString('es-AR', { style: 'currency', currency: 'ARS', maximumFractionDigits: 2 });
};

const esc = (s) => String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

async function apiPool(path, opts = {}) {
    const res = await fetch(`/api/logistica/pool${path}`, opts);
    const json = await res.json().catch(() => ({}));
    if (!res.ok || json.success === false) {
        throw new Error(json.error || `Error HTTP ${res.status}`);
    }
    return json;
}

document.addEventListener('DOMContentLoaded', async () => {
    await recargarTodo();
});

async function recargarTodo() {
    try {
        const [rCamp, rProd, rTr, rLabNet, rAlertas, rCfg, rTerm] = await Promise.all([
            apiPool('/campanas'),
            apiPool('/productores'),
            apiPool('/transportistas'),
            apiPool('/lab-network-info').catch(() => ({ data: null })),
            apiPool('/monitoreo/alertas').catch(() => ({ data: [] })),
            apiPool('/configuracion').catch(() => ({ data: null })),
            cargarTermometroInteresDataOnly().catch(() => null)
        ]);
        campanasList = rCamp.data || [];
        productoresList = rProd.data || [];
        transportistasList = rTr.data || [];
        actualizarBadgeRadarTransportes();
        labNetworkInfo = rLabNet?.data || null;
        alertasMonitoreoGlobal = rAlertas?.data || [];
        configModoPool = rCfg?.data || null;
        if (rTerm) termometroInteresData = rTerm;
        inicializarEstadoRedLab();

        const sel = document.getElementById('select-campana');
        if (campanasList.length === 0) {
            sel.innerHTML = `<option value="">Sin envíos cargados todavía</option>`;
            detalleActual = null;
            renderBarraLabActores();
            renderTabTermometroInteres();
            if (!tabAutoSeleccionadaAlInicio && configModoPool?.es_proximamente) {
                tabAutoSeleccionadaAlInicio = true;
                cambiarTabPool('interes');
            }
            return;
        }

        if (!campanaActivaId || !campanasList.some(c => Number(c.id) === Number(campanaActivaId))) {
            campanaActivaId = campanasList[0].id;
        }

        sel.innerHTML = campanasList.map(c =>
            `<option value="${c.id}" ${Number(c.id) === Number(campanaActivaId) ? 'selected' : ''}>[${esc(c.codigo)}] ${esc(c.titulo_comercial)} (${esc(c.estado)})</option>`
        ).join('');

        await seleccionarCampana(campanaActivaId);
        renderTabTermometroInteres();
        if (!tabAutoSeleccionadaAlInicio && configModoPool?.es_proximamente && !labNetworkInfo?.es_laboratorio) {
            tabAutoSeleccionadaAlInicio = true;
            cambiarTabPool('interes');
        }
    } catch (err) {
        Swal.fire('Error cargando Pool Mayorista', err.message, 'error');
    }
}

async function seleccionarCampana(id) {
    if (!id) return;
    campanaActivaId = Number(id);
    try {
        const res = await apiPool(`/campanas/${campanaActivaId}`);
        detalleActual = res.data;
        renderizarTodo();
    } catch (err) {
        Swal.fire('Error', err.message, 'error');
    }
}

function cambiarTabPool(tab) {
    tabActiva = tab;
    document.querySelectorAll('.pm-tab-btn').forEach(b => {
        b.classList.toggle('active', b.dataset.tab === tab);
    });
    document.querySelectorAll('.pm-tab-panel').forEach(p => {
        p.classList.toggle('active', p.id === `tab-${tab}`);
    });
}

function badgeEstadoHtml(estado) {
    const e = String(estado || '');
    if (['PUBLICADA', 'PUBLICADA_PREVENTA', 'CUPO_ALCANZADO_ABIERTA', 'DESPACHO_GARANTIZADO_AUTORIZADO', 'PAGO_LIBERADO', 'APROBADA', 'ENTREGADA', 'CONTROLADO_OK', 'CERRADA_LIQUIDADA', 'ACREDITADO', 'CTA_CTE_AUTORIZADA', 'COMPLETADO'].includes(e)) {
        return `<span class="pm-badge pm-badge-ok">${esc(e)}</span>`;
    }
    if (['CUPO_CONFIRMADO_INTEGRANDO_SENAS', 'PREAUDITADO_LAMDA', 'EN_DECISION_CORTE', 'COMPROBANTE_EN_REVISION', 'COMPROBANTE_SUBIDO', 'CONFIRMADA_EN_COBRO', 'EN_TRANSITO', 'EN_TRANSITO_ORIGEN', 'PENDIENTE_SENA', 'PENDIENTE_PAGO_AL_ARRIBO', 'ENTREGADA_PARCIAL', 'CONTROLADO_CON_NOVEDADES', 'PAUSADA_POR_LAMDA'].includes(e)) {
        return `<span class="pm-badge pm-badge-warn">${esc(e)}</span>`;
    }
    if (e === 'BLOQUEADO_ESPERANDO_CUPO' || e === 'ESPERANDO_HABILITACION_PAGO' || e === 'SOLO_PILOTO' || e === 'PILOTO_CONTROLADO') {
        return `<span class="pm-badge pm-badge-piloto">${esc(e)}</span>`;
    }
    if (e.includes('CANCELADA') || e.includes('CUARENTENA') || e === 'RECHAZADO') {
        return `<span class="pm-badge pm-badge-danger">${esc(e)}</span>`;
    }
    return `<span class="pm-badge pm-badge-info">${esc(e)}</span>`;
}

function renderizarTodo() {
    if (!detalleActual) return;
    renderCabeceraKpis();
    renderBarraLabActores();
    renderTabPublicacion();
    renderTabOrdenes();
    renderTabDeposito();
    renderTabLiquidacion();
    renderTabAuditoria();
}

function inicializarEstadoRedLab() {
    if (!labNetworkInfo || !labNetworkInfo.es_laboratorio) return;
    const savedHost = localStorage.getItem('pm_lab_host_sel');
    const hostsDisponibles = (labNetworkInfo.hosts || []).map(h => h.ip);
    if (savedHost && hostsDisponibles.includes(savedHost)) {
        labHostSeleccionado = savedHost;
    } else {
        labHostSeleccionado = labNetworkInfo.host_recomendado_movil || 'localhost';
    }
    const savedModo = localStorage.getItem('pm_lab_portal_modo');
    // Por defecto en PC usamos :3005 integrado (window.location.origin); :5173 solo si está explícitamente elegido y activo.
    if (savedModo === '5173' && labNetworkInfo.vite_activo) {
        labModoPortalSeleccionado = '5173';
    } else {
        labModoPortalSeleccionado = labNetworkInfo.dist_disponible ? '3005' : (labNetworkInfo.vite_activo ? '5173' : '3005');
    }
    const clis = labNetworkInfo.clientes_b2b_preview || [];
    const savedCli = localStorage.getItem('pm_lab_cliente_sel');
    if (savedCli && clis.some(c => c.codigo_bunker_cliente === savedCli)) {
        labClienteCodigoSeleccionado = savedCli;
    } else if (clis.length > 0) {
        labClienteCodigoSeleccionado = clis[0].codigo_bunker_cliente;
    }
    const savedProd = localStorage.getItem('pm_lab_prod_id');
    if (savedProd && productoresList.some(p => Number(p.id) === Number(savedProd))) {
        labProductorIdSeleccionado = Number(savedProd);
    } else {
        const helnuts = productoresList.find(p => String(p.codigo || '').toUpperCase() === 'PROD-HELNUTS');
        labProductorIdSeleccionado = helnuts ? Number(helnuts.id) : (productoresList[0] ? Number(productoresList[0].id) : null);
    }
}

function obtenerBasePortalPc() {
    if (!labNetworkInfo || !labNetworkInfo.es_laboratorio) {
        return window.location.origin;
    }
    const usarVite = labModoPortalSeleccionado === '5173' && Boolean(labNetworkInfo.vite_activo);
    if (usarVite) {
        const hostPc = window.location.hostname || 'localhost';
        const puertoVite = labNetworkInfo.puerto_vite || 5173;
        return `${window.location.protocol || 'http:'}//${hostPc}:${puertoVite}`;
    }
    return window.location.origin;
}

function obtenerBasePortalQr(hostOverride = null) {
    const puertoLog = Number(labNetworkInfo?.puerto_logistica || window.location.port || 3005);
    const host = String(hostOverride || labHostSeleccionado || labNetworkInfo?.host_recomendado_movil || 'localhost').trim();
    return `http://${host}:${puertoLog}`;
}

function normalizarOpcionesUrlLab(opciones) {
    if (typeof opciones === 'string') {
        return { destino: 'QR', hostOverride: opciones };
    }
    return {
        destino: opciones?.destino === 'QR' ? 'QR' : 'PC',
        hostOverride: opciones?.hostOverride || null
    };
}

function construirUrlClienteB2bLab(opciones = {}) {
    const { destino, hostOverride, previewProximamente } = {
        ...normalizarOpcionesUrlLab(opciones),
        previewProximamente: Boolean(opciones?.previewProximamente)
    };
    const base = destino === 'QR' ? obtenerBasePortalQr(hostOverride) : obtenerBasePortalPc();
    const cliObj = (labNetworkInfo?.clientes_b2b_preview || []).find(c => c.codigo_bunker_cliente === labClienteCodigoSeleccionado);
    const cod = labClienteCodigoSeleccionado || 'CB-0001';
    const nom = cliObj ? (cliObj.razon_social || cliObj.cliente_nombre || cod) : cod;
    const puertoVite = Number(labNetworkInfo?.puerto_vite || 5173);
    const isVite = base.endsWith(`:${puertoVite}`);
    const prefix = isVite ? '/' : '/portal-lab';
    const qp = new URLSearchParams({
        lab_tab: 'pool_mayorista',
        lab_cliente: cod,
        lab_cliente_nombre: nom
    });
    if (previewProximamente) {
        qp.set('pool_preview', 'proximamente');
    }
    return `${base}${prefix}?${qp.toString()}`;
}

function onLabHostChange(val) {
    labHostSeleccionado = val;
    localStorage.setItem('pm_lab_host_sel', val);
}

function onLabModoPortalChange(val) {
    if (val === '5173' && !labNetworkInfo?.vite_activo) {
        labModoPortalSeleccionado = '3005';
    } else {
        labModoPortalSeleccionado = val === '5173' ? '5173' : '3005';
    }
    localStorage.setItem('pm_lab_portal_modo', labModoPortalSeleccionado);
    renderBarraLabActores();
}

function onLabClienteChange(val) {
    labClienteCodigoSeleccionado = val;
    localStorage.setItem('pm_lab_cliente_sel', val);
}

function onLabProductorChange(val) {
    labProductorIdSeleccionado = val ? Number(val) : null;
    if (labProductorIdSeleccionado) {
        localStorage.setItem('pm_lab_prod_id', String(labProductorIdSeleccionado));
    }
}

async function copiarLinkPortalProductor(productorId) {
    const pid = Number(productorId || labProductorIdSeleccionado || detalleActual?.campana?.productor_id || 0);
    if (!pid) return Swal.fire('Seleccioná un productor', '', 'info');
    try {
        const res = await apiPool(`/productores/${pid}/portal-token`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ base_url: obtenerBasePortalPc(), regenerar: false })
        });
        const url = res.data?.token?.url_portal;
        if (!url) throw new Error('No se pudo obtener el enlace del productor.');
        if (navigator.clipboard && window.isSecureContext) {
            await navigator.clipboard.writeText(url);
        }
        Swal.fire({
            icon: 'success',
            title: res.data?.token?.reutilizado ? 'Link estable copiado' : 'Link copiado',
            text: url,
            timer: 2200,
            showConfirmButton: false
        });
    } catch (err) {
        Swal.fire('Error', err.message, 'error');
    }
}

async function regenerarTokenProductorPrompt(productorId) {
    const p = productoresList.find(x => Number(x.id) === Number(productorId));
    const conf = await Swal.fire({
        title: `🔄 ¿Regenerar link de ${p?.nombre_marca || 'Productor'}?`,
        text: 'El enlace anterior dejará de funcionar inmediatamente y se generará uno nuevo.',
        icon: 'warning',
        showCancelButton: true,
        confirmButtonText: 'Sí, regenerar',
        confirmButtonColor: '#be123c'
    });
    if (!conf.isConfirmed) return;
    try {
        const res = await apiPool(`/productores/${productorId}/portal-token`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                base_url: (labNetworkInfo && labNetworkInfo.es_laboratorio) ? obtenerBasePortalPc() : '',
                regenerar: true
            })
        });
        labTokensCache.delete(`PROD:${productorId}`);
        const url = res.data?.token?.url_portal;
        await Swal.fire({
            icon: 'success',
            title: 'Nuevo enlace generado',
            text: url || 'Listo',
            confirmButtonText: 'OK'
        });
    } catch (err) {
        Swal.fire('Error', err.message, 'error');
    }
}

function renderBarraLabActores() {
    const bar = document.getElementById('pm-lab-actor-bar');
    if (!bar) return;
    if (!labNetworkInfo || !labNetworkInfo.es_laboratorio) {
        bar.style.display = 'none';
        return;
    }
    bar.style.display = 'block';
    const hosts = labNetworkInfo.hosts || [];
    const clis = labNetworkInfo.clientes_b2b_preview || [];
    const modoActual = (labModoPortalSeleccionado === '5173' && labNetworkInfo.vite_activo) ? '5173' : '3005';
    const puertoLog = labNetworkInfo.puerto_logistica || 3005;
    const hayCampana = Boolean(detalleActual?.campana?.id);
    const modoActualCfg = String(configModoPool?.modo_operacion || (configModoPool?.es_proximamente ? 'PROXIMAMENTE' : 'ACTIVO')).toUpperCase();
    const modoPillCls = modoActualCfg === 'PROXIMAMENTE' ? 'is-warn' : (modoActualCfg === 'PILOTO_CONTROLADO' ? 'is-piloto' : 'is-ok');
    const modoLabel = modoActualCfg === 'PROXIMAMENTE'
        ? '🟡 Modo Portal: PRÓXIMAMENTE'
        : (modoActualCfg === 'PILOTO_CONTROLADO' ? '🟣 Modo Portal: PILOTO CONTROLADO' : '🟢 Modo Portal: ACTIVO');

    const viteBadge = labNetworkInfo.vite_activo
        ? `<span class="pm-lab-pill is-ok">⚡ Vite :5173 activo (PC usando :${modoActual})</span>`
        : `<span class="pm-lab-pill is-ok" title="Portal B2B embebido directamente en :${puertoLog} sin consolas extra">✅ Portal embebido en :${puertoLog} · Vite :5173 apagado</span>`;

    bar.innerHTML = `
        <div class="pm-lab-bar-row" style="margin-bottom:8px;">
            <div class="pm-lab-bar-group">
                <span class="pm-lab-pill">🧪 Ver como Actor (Laboratorio)</span>
                ${viteBadge}
                <span class="pm-lab-pill ${modoPillCls}">${modoLabel}</span>
                <div class="pm-btn-group">
                    <button type="button" class="pm-btn pm-btn-sm ${modoActualCfg === 'PROXIMAMENTE' ? 'pm-btn-warn' : ''}" onclick="cambiarModoOperacionPool('PROXIMAMENTE')">🟡 Próx.</button>
                    <button type="button" class="pm-btn pm-btn-sm ${modoActualCfg === 'PILOTO_CONTROLADO' ? 'pm-btn-piloto' : ''}" onclick="cambiarModoOperacionPool('PILOTO_CONTROLADO')">🟣 Piloto</button>
                    <button type="button" class="pm-btn pm-btn-sm ${modoActualCfg === 'ACTIVO' ? 'pm-btn-ok' : ''}" onclick="cambiarModoOperacionPool('ACTIVO')">🟢 Activo</button>
                </div>
            </div>
            <div class="pm-lab-bar-group" style="font-size:0.78rem;">
                <label style="font-weight:700; color:#4c1d95;">IP para QR Celular (:${puertoLog}):</label>
                <select id="lab-host-select" class="pm-select" style="width:auto; padding:4px 8px; font-size:0.78rem;" onchange="onLabHostChange(this.value)">
                    ${hosts.map(h => `<option value="${esc(h.ip)}" ${h.ip === labHostSeleccionado ? 'selected' : ''}>${esc(h.label)}</option>`).join('')}
                </select>
                <select id="lab-modo-portal-select" class="pm-select" style="width:auto; padding:4px 8px; font-size:0.78rem;" onchange="onLabModoPortalChange(this.value)" title="Puerto para abrir vistas desde esta PC">
                    <option value="3005" ${modoActual === '3005' ? 'selected' : ''}>PC: :${puertoLog} integrado (recomendado)</option>
                    <option value="5173" ${modoActual === '5173' ? 'selected' : ''} ${labNetworkInfo.vite_activo ? '' : 'disabled'}>PC: :5173 Vite dev ${labNetworkInfo.vite_activo ? '(online)' : '(apagado)'}</option>
                </select>
            </div>
        </div>
        <div class="pm-lab-bar-row" style="margin-bottom:6px;">
            <div class="pm-lab-bar-group">
                <label style="font-size:0.76rem; font-weight:700; color:#065f46;">Productor:</label>
                <select id="lab-productor-select" class="pm-select" style="width:auto; max-width:240px; padding:5px 8px; font-size:0.8rem;" onchange="onLabProductorChange(this.value)" ${productoresList.length === 0 ? 'disabled' : ''}>
                    ${productoresList.length === 0
                        ? '<option value="">Sin productores</option>'
                        : productoresList.map(p => `<option value="${p.id}" ${Number(p.id) === Number(labProductorIdSeleccionado) ? 'selected' : ''}>${esc(p.nombre_marca || p.razon_social)}${p.localidad ? ` · ${esc(p.localidad)}` : ''}</option>`).join('')}
                </select>
                <button type="button" class="pm-btn pm-btn-sm pm-btn-ok" ${productoresList.length === 0 ? 'disabled' : ''} onclick="enviarOabrirAccesoProductor(labProductorIdSeleccionado, false)">🏭 Abrir Portal</button>
                <button type="button" class="pm-btn pm-btn-sm" ${productoresList.length === 0 ? 'disabled' : ''} onclick="copiarLinkPortalProductor(labProductorIdSeleccionado)">📋 Copiar Link</button>
                <button type="button" class="pm-btn pm-btn-sm" ${productoresList.length === 0 ? 'disabled' : ''} onclick="enviarOabrirAccesoProductor(labProductorIdSeleccionado, true)">📲 Compartir</button>
                <button type="button" class="pm-btn pm-btn-sm pm-btn-danger" ${productoresList.length === 0 ? 'disabled' : ''} onclick="resetearProductorEstadoCeroLabPrompt(labProductorIdSeleccionado)" title="Elimina campañas de prueba del productor en etiquetas_pruebas preservando su Vidriera y link de portal">🧹 Estado Cero</button>
            </div>
            <div class="pm-lab-bar-group">
                <button type="button" class="pm-btn pm-btn-sm" onclick="abrirVistaPreviaCelularPc('PRODUCTOR_PORTAL')" title="Previsualizar en esta PC con ancho móvil (390×844)">📱 Vista Celular (390×844)</button>
                <button type="button" class="pm-btn pm-btn-sm pm-btn-ok" ${hayCampana ? '' : 'disabled'} onclick="abrirModalQrCelularLab()">📱 QR Celular (LAN / Tailscale)</button>
            </div>
        </div>
        <div class="pm-lab-bar-row">
            <div class="pm-lab-bar-group">
                <label style="font-size:0.76rem; font-weight:700; color:#334155;">Cliente B2B:</label>
                <select id="lab-cliente-select" class="pm-select" style="width:auto; max-width:250px; padding:5px 8px; font-size:0.8rem;" onchange="onLabClienteChange(this.value)">
                    ${clis.map(c => `<option value="${esc(c.codigo_bunker_cliente)}" ${c.codigo_bunker_cliente === labClienteCodigoSeleccionado ? 'selected' : ''}>${esc(c.codigo_bunker_cliente)} · ${esc(c.razon_social || c.cliente_nombre)}${c.participo_pool ? ' ★' : ''}</option>`).join('')}
                </select>
                <button type="button" class="pm-btn pm-btn-sm pm-btn-primary" onclick="abrirVistaComoActor('CLIENTE_B2B')">🏪 Ver como Cliente B2B</button>
                <button type="button" class="pm-btn pm-btn-sm pm-btn-warn" onclick="abrirVistaComoActor('CLIENTE_B2B_PROXIMAMENTE')" title="Previsualiza la pantalla Próximamente y permite votar con el cliente seleccionado">🟡 Preview "Próximamente"</button>
                <button type="button" class="pm-btn pm-btn-sm" ${hayCampana ? '' : 'disabled'} onclick="abrirVistaComoActor('PROSPECTO_INVITACION')">🆕 Ver como Prospecto</button>
                <button type="button" class="pm-btn pm-btn-sm" ${hayCampana ? '' : 'disabled'} onclick="abrirVistaComoActor('TRANSPORTE_COTIZACION')">🚛 Ver como Transporte</button>
                <button type="button" class="pm-btn pm-btn-sm pm-btn-piloto" ${hayCampana ? '' : 'disabled'} onclick="simularDemoLabPrompt()" title="Solo Lab: completa cupo con 3 clientes B2B de etiquetas_pruebas y preaudita señas">🧪 Simular 3 reservas (Lab)</button>
                <button type="button" class="pm-btn pm-btn-sm" ${hayCampana ? '' : 'disabled'} onclick="descargarExtractoMuestraLab()" title="Solo Lab: genera .xlsx de Home Banking que calza 100% con los hitos del lote activo">📥 Extracto muestra .xlsx</button>
            </div>
        </div>
    `;
}

async function verificarViteVivoAntesDeAbrirPc() {
    if (labModoPortalSeleccionado !== '5173') return;
    try {
        const res = await apiPool('/lab-network-info');
        if (res?.data) {
            labNetworkInfo = res.data;
        }
    } catch (_) {
        if (labNetworkInfo) labNetworkInfo.vite_activo = false;
    }
    if (!labNetworkInfo?.vite_activo) {
        labModoPortalSeleccionado = '3005';
        localStorage.setItem('pm_lab_portal_modo', '3005');
        renderBarraLabActores();
    }
}

async function obtenerUrlActorLab(rol, opciones = {}) {
    const opts = normalizarOpcionesUrlLab(opciones);
    if (opts.destino === 'PC' && labModoPortalSeleccionado === '5173') {
        await verificarViteVivoAntesDeAbrirPc();
    }
    if (rol === 'CLIENTE_B2B') {
        return construirUrlClienteB2bLab(opts);
    }
    if (rol === 'CLIENTE_B2B_PROXIMAMENTE') {
        return construirUrlClienteB2bLab({ ...opts, previewProximamente: true });
    }
    const base = opts.destino === 'QR'
        ? obtenerBasePortalQr(opts.hostOverride)
        : obtenerBasePortalPc();

    if (rol === 'PRODUCTOR_PORTAL') {
        const prodId = Number(opts.productorIdOverride || labProductorIdSeleccionado || detalleActual?.campana?.productor_id || productoresList[0]?.id || 0);
        if (!prodId) throw new Error('Seleccioná un productor para abrir su portal.');
        const cacheKeyProd = `PROD:${prodId}`;
        let cachedProd = labTokensCache.get(cacheKeyProd);
        if (!cachedProd) {
            const res = await apiPool(`/productores/${prodId}/portal-token`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ base_url: base, regenerar: false })
            });
            cachedProd = { token: res.data.token.token };
            labTokensCache.set(cacheKeyProd, cachedProd);
        }
        return `${base}/pool/productor/${cachedProd.token}`;
    }
    const c = detalleActual?.campana;
    if (!c) throw new Error('Seleccioná una campaña para abrir esta vista.');

    const cacheKey = `${c.id}:${rol}`;
    let cached = labTokensCache.get(cacheKey);
    if (!cached) {
        const cotActiva = (detalleActual.cotizaciones_flete || [])[0] || null;
        const res = await apiPool(`/campanas/${c.id}/tokens`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                rol,
                cotizacion_id: rol === 'TRANSPORTE_COTIZACION' ? (cotActiva?.id || null) : null,
                base_url: base,
                destinatario_label: `Preview Lab (${rol})`
            })
        });
        cached = { token: res.data.token };
        labTokensCache.set(cacheKey, cached);
    }
    switch (rol) {
        case 'PRODUCTOR_CAMPANA':
            return `${base}/pool/productor/${cached.token}`;
        case 'TRANSPORTE_COTIZACION':
            return `${base}/pool/transporte/${cached.token}`;
        case 'PROSPECTO_INVITACION':
            return `${base}/pool/campana/${encodeURIComponent(c.slug)}?inv=${cached.token}`;
        default:
            return base;
    }
}

async function abrirVistaComoActor(rol) {
    try {
        const url = await obtenerUrlActorLab(rol, { destino: 'PC' });
        window.open(url, '_blank', 'noopener');
    } catch (err) {
        Swal.fire('No se pudo abrir vista de actor', err.message, 'error');
    }
}

async function abrirVistaPreviaCelularPc(rolInicial = 'CLIENTE_B2B') {
    if (!detalleActual && rolInicial !== 'CLIENTE_B2B' && rolInicial !== 'CLIENTE_B2B_PROXIMAMENTE') return;
    let overlay = document.getElementById('pm-phone-preview-overlay');
    if (overlay) overlay.remove();

    const hayCampana = Boolean(detalleActual?.campana?.id);
    const clis = labNetworkInfo?.clientes_b2b_preview || [];
    overlay = document.createElement('div');
    overlay.id = 'pm-phone-preview-overlay';
    overlay.className = 'pm-phone-overlay';
    overlay.innerHTML = `
        <div class="pm-phone-toolbar">
            <div class="pm-lab-bar-group">
                <strong style="color:#fff; font-size:0.88rem;">📱 Vista Previa Celular (390×844)</strong>
                <select id="pm-phone-rol" class="pm-select" style="width:auto; padding:5px 8px; font-size:0.8rem;">
                    <option value="PRODUCTOR_PORTAL">🏭 Productor</option>
                    <option value="CLIENTE_B2B">🏪 Cliente B2B logueado</option>
                    <option value="CLIENTE_B2B_PROXIMAMENTE">🟡 Cliente B2B · Preview "Próximamente"</option>
                    ${hayCampana ? `
                        <option value="PROSPECTO_INVITACION">🆕 Comercio Prospecto</option>
                        <option value="TRANSPORTE_COTIZACION">🚛 Transporte</option>
                    ` : ''}
                </select>
                <select id="pm-phone-prod" class="pm-select" style="width:auto; max-width:230px; padding:5px 8px; font-size:0.8rem;">
                    ${productoresList.map(p => `<option value="${p.id}" ${Number(p.id) === Number(labProductorIdSeleccionado) ? 'selected' : ''}>${esc(p.nombre_marca || p.razon_social)}</option>`).join('')}
                </select>
                <select id="pm-phone-cli" class="pm-select" style="width:auto; max-width:230px; padding:5px 8px; font-size:0.8rem;">
                    ${clis.map(c => `<option value="${esc(c.codigo_bunker_cliente)}" ${c.codigo_bunker_cliente === labClienteCodigoSeleccionado ? 'selected' : ''}>${esc(c.codigo_bunker_cliente)} · ${esc(c.razon_social || c.cliente_nombre)}</option>`).join('')}
                </select>
            </div>
            <div class="pm-lab-bar-group">
                <button type="button" id="pm-phone-reload" class="pm-btn pm-btn-sm">🔄 Recargar</button>
                <button type="button" id="pm-phone-open-tab" class="pm-btn pm-btn-sm pm-btn-primary">↗ Pestaña nueva</button>
                <button type="button" id="pm-phone-close" class="pm-btn pm-btn-sm">✕ Cerrar</button>
            </div>
        </div>
        <div class="pm-phone-stage">
            <div id="pm-phone-bezel" class="pm-phone-bezel">
                <div class="pm-phone-notch"><span>LAMDA · 390×844 (:3005)</span></div>
                <iframe id="pm-phone-iframe" class="pm-phone-iframe" title="Vista previa celular Pool Mayorista"></iframe>
            </div>
        </div>
    `;
    document.body.appendChild(overlay);

    const selRol = document.getElementById('pm-phone-rol');
    const selProd = document.getElementById('pm-phone-prod');
    const selCli = document.getElementById('pm-phone-cli');
    const iframe = document.getElementById('pm-phone-iframe');
    const bezel = document.getElementById('pm-phone-bezel');
    selRol.value = rolInicial || 'PRODUCTOR_PORTAL';

    const ajustarEscala = () => {
        const altoDisp = Math.max(420, window.innerHeight - 92);
        const escala = Math.min(1, altoDisp / 872);
        bezel.style.transform = `scale(${escala.toFixed(3)})`;
    };
    ajustarEscala();

    let currentUrl = '';
    const cargarVista = async () => {
        const rol = selRol.value;
        selCli.style.display = (rol === 'CLIENTE_B2B' || rol === 'CLIENTE_B2B_PROXIMAMENTE') ? 'inline-block' : 'none';
        selProd.style.display = rol === 'PRODUCTOR_PORTAL' ? 'inline-block' : 'none';
        try {
            currentUrl = await obtenerUrlActorLab(rol, { destino: 'PC', productorIdOverride: selProd.value });
            iframe.src = currentUrl;
        } catch (err) {
            Swal.fire('Error cargando vista celular', err.message, 'error');
        }
    };

    const cerrar = () => {
        window.removeEventListener('resize', ajustarEscala);
        window.removeEventListener('keydown', onEsc);
        overlay.remove();
    };
    const onEsc = (e) => {
        if (e.key === 'Escape') cerrar();
    };

    window.addEventListener('resize', ajustarEscala);
    window.addEventListener('keydown', onEsc);
    overlay.addEventListener('click', (e) => {
        if (e.target === overlay || e.target.classList.contains('pm-phone-stage')) cerrar();
    });
    document.getElementById('pm-phone-close').onclick = cerrar;
    document.getElementById('pm-phone-reload').onclick = () => cargarVista();
    document.getElementById('pm-phone-open-tab').onclick = () => {
        if (currentUrl) window.open(currentUrl, '_blank', 'noopener');
    };
    selRol.onchange = cargarVista;
    selProd.onchange = () => {
        onLabProductorChange(selProd.value);
        const barProdSel = document.getElementById('lab-productor-select');
        if (barProdSel) barProdSel.value = selProd.value;
        cargarVista();
    };
    selCli.onchange = () => {
        onLabClienteChange(selCli.value);
        const barSel = document.getElementById('lab-cliente-select');
        if (barSel) barSel.value = selCli.value;
        cargarVista();
    };

    await cargarVista();
}

async function abrirModalQrCelularLab() {
    if (!detalleActual || !labNetworkInfo) return;
    const hosts = labNetworkInfo.hosts || [];
    const puertoLog = labNetworkInfo.puerto_logistica || 3005;
    let rolQr = 'CLIENTE_B2B';
    let hostQr = labHostSeleccionado || labNetworkInfo.host_recomendado_movil || 'localhost';

    await Swal.fire({
        title: '📱 Escanear QR desde tu Celular (Laboratorio)',
        width: 560,
        html: `
            <div style="text-align:left; font-size:0.84rem;">
                <div style="display:grid; grid-template-columns:1fr 1fr; gap:8px; margin-bottom:10px;">
                    <div>
                        <label style="font-size:0.74rem; font-weight:700; display:block; margin-bottom:3px;">Actor a probar</label>
                        <select id="qr-lab-rol" class="pm-select" style="padding:6px;">
                            <option value="CLIENTE_B2B">🏪 Cliente B2B logueado</option>
                            <option value="PROSPECTO_INVITACION">🆕 Comercio Prospecto</option>
                            <option value="PRODUCTOR_CAMPANA">🏭 Productor</option>
                            <option value="TRANSPORTE_COTIZACION">🚛 Transporte</option>
                        </select>
                    </div>
                    <div>
                        <label style="font-size:0.74rem; font-weight:700; display:block; margin-bottom:3px;">IP de red de esta PC</label>
                        <select id="qr-lab-host" class="pm-select" style="padding:6px;">
                            ${hosts.map(h => `<option value="${esc(h.ip)}" ${h.ip === hostQr ? 'selected' : ''}>${esc(h.label)}</option>`).join('')}
                        </select>
                    </div>
                </div>
                <div id="qr-lab-canvas-wrap" style="display:flex; justify-content:center; padding:12px; background:#fff; border:1px solid #e2e8f0; border-radius:10px; min-height:220px; align-items:center;">
                    <span>Generando QR...</span>
                </div>
                <div style="display:flex; gap:6px; margin-top:10px;">
                    <input id="qr-lab-url" type="text" readonly class="pm-input" style="font-size:0.78rem;">
                    <button type="button" class="pm-btn pm-btn-sm" onclick="navigator.clipboard.writeText(document.getElementById('qr-lab-url').value)">📋 Copiar</button>
                </div>
                <div id="qr-lab-hint" style="font-size:0.74rem; color:#64748b; margin-top:6px;">
                    Apunta directo a <code>http://${esc(hostQr)}:${puertoLog}</code>. Si la red Wi-Fi está en Perfil Público o el router aísla clientes, cambiá el selector a <strong>Tailscale</strong>.
                </div>
            </div>
        `,
        confirmButtonText: 'Cerrar',
        didOpen: async () => {
            const selRol = document.getElementById('qr-lab-rol');
            const selHost = document.getElementById('qr-lab-host');
            const wrap = document.getElementById('qr-lab-canvas-wrap');
            const urlInput = document.getElementById('qr-lab-url');
            const hint = document.getElementById('qr-lab-hint');

            const renderQr = async () => {
                rolQr = selRol.value;
                hostQr = selHost.value;
                wrap.innerHTML = '<span>Generando QR...</span>';
                try {
                    const url = await obtenerUrlActorLab(rolQr, { destino: 'QR', hostOverride: hostQr });
                    urlInput.value = url;
                    if (hint) {
                        hint.innerHTML = `Apunta directo a <code>http://${esc(hostQr)}:${puertoLog}</code>. Si la red Wi-Fi está en Perfil Público o el router aísla clientes, cambiá el selector a <strong>Tailscale</strong>.`;
                    }
                    wrap.innerHTML = '';
                    new QRCode(wrap, {
                        text: url,
                        width: 210,
                        height: 210,
                        correctLevel: QRCode.CorrectLevel.M
                    });
                } catch (e) {
                    wrap.innerHTML = `<span style="color:#dc2626;">Error: ${esc(e.message)}</span>`;
                }
            };

            selRol.onchange = renderQr;
            selHost.onchange = renderQr;
            await renderQr();
        }
    });
}

function renderCabeceraKpis() {
    const c = detalleActual.campana;
    document.getElementById('badge-estado-campana').outerHTML = `<span id="badge-estado-campana">${badgeEstadoHtml(c.estado)}</span>`;
    document.getElementById('campana-meta-sub').innerHTML =
        `Productor: <strong>${esc(c.productor_marca)}</strong> (${esc(c.productor_razon_social)}) · ${esc(c.origen_texto || '')} · Envase: ${esc(c.tipo_envase)}`;

    const resv = Number(c.cajas_reservadas_activas || 0);
    const totalViaje = Number(c.cupo_maximo_cajas || c.cupo_minimo_cajas || 1);
    const pct = Math.min(100, Math.round((resv / totalViaje) * 100));
    document.getElementById('kpi-cupo').textContent = `${resv} / ${totalViaje} cajas`;
    document.getElementById('kpi-cupo-bar').style.width = `${pct}%`;

    if (c.precio_anticipado_final_caja) {
        document.getElementById('kpi-precio').textContent = `Ant: ${fmtArs(c.precio_anticipado_final_caja)}`;
        document.getElementById('kpi-precio-sub').textContent = `Seña: ${fmtArs(c.precio_sena_final_caja)} · Arribo: ${fmtArs(c.precio_arribo_final_caja)}`;
    } else if (c.precio_plano_final_caja) {
        document.getElementById('kpi-precio').textContent = `${fmtArs(c.precio_plano_final_caja)}/caja`;
        document.getElementById('kpi-precio-sub').textContent = `Neto ${fmtArs(c.precio_plano_neto_kg)}/kg + IVA ${Number(c.alicuota_iva_producto)}%`;
    } else {
        document.getElementById('kpi-precio').textContent = 'Sin definir';
        document.getElementById('kpi-precio-sub').textContent = 'Configurá precios / Paso 3';
    }

    const llegadaTxt = (c.fecha_llegada_estimada || c.fecha_corte_efectiva)
        ? new Date(c.fecha_llegada_estimada || c.fecha_corte_efectiva).toLocaleDateString('es-AR')
        : '-';
    const ordenesAct = (detalleActual.ordenes || []).filter(o => !o.estado.startsWith('CANCELADA'));
    const libCount = ordenesAct.filter(o => o.liberado_para_despacho).length;
    const revCount = ordenesAct.filter(o => o.estado === 'COMPROBANTE_EN_REVISION').length;
    document.getElementById('kpi-corte').textContent = `Arribo ${llegadaTxt}`;
    document.getElementById('kpi-pagos-sub').textContent = `${libCount}/${ordenesAct.length} acreditadas · ${revCount} en revisión`;

    const nivLabel = c.nivel_confianza_cobro === 'NIVEL_2_INMEDIATO' ? 'Nivel 2 · Directo' : 'Nivel 1 · Contra guía';
    document.getElementById('kpi-snapshot').textContent = c.snapshot_congelado_at ? `🔒 ${nivLabel}` : '🔓 Borrador';
    const vistasNoRes = (detalleActual.vistas_radar || []).filter(v => !v.reservo).length;
    document.getElementById('kpi-radar-sub').textContent = `${vistasNoRes} interesados mirando`;

    // Alertas accionables
    const alerts = [];
    const minCupo = Number(c.cupo_minimo_cajas || 1);
    const maxCupo = c.cupo_maximo_cajas ? Number(c.cupo_maximo_cajas) : null;
    if (c.estado === 'CUPO_ALCANZADO_ABIERTA') {
        alerts.push(`<span class="pm-alert-pill pm-alert-ok">🎯 Cupo mínimo alcanzado (${resv}/${minCupo}). Podés activar ventana de señas o seguir hasta ${maxCupo || 'corte'}.</span>`);
    }
    if (c.estado === 'CUPO_CONFIRMADO_INTEGRANDO_SENAS') {
        alerts.push(`<span class="pm-alert-pill pm-alert-warn">🛡️ Integrando señas del cupo confirmado (${resv}/${minCupo}). Pre-auditá comprobantes en Pestaña 2 para emitir Luz Verde.</span>`);
    }
    if (c.estado === 'DESPACHO_GARANTIZADO_AUTORIZADO') {
        alerts.push(`<span class="pm-alert-pill pm-alert-ok">🟢 Despacho Garantizado autorizado al productor (100% señas conciliadas).</span>`);
    }
    if (c.estado === 'EN_DECISION_CORTE') {
        alerts.push(`<span class="pm-alert-pill pm-alert-danger">⏰ Fecha de corte vencida sin cupo mínimo (${resv}/${minCupo}). Elegí Prorrogar, Absorción LAMDA o Cancelar.</span>`);
    }
    if (revCount > 0) {
        alerts.push(`<span class="pm-alert-pill pm-alert-warn">🧾 ${revCount} comprobante(s) esperando validación de pago</span>`);
    }
    const cuarTotal = ordenesAct.reduce((s, o) => s + Number(o.cajas_cuarentena_qc || 0), 0);
    if (cuarTotal > 0) {
        alerts.push(`<span class="pm-alert-pill pm-alert-danger">⚠️ ${cuarTotal} caja(s) retenidas en cuarentena en depósito</span>`);
    }
    if (Number(c.cajas_sobrantes_detectadas || 0) > 0 && !c.remanente_derivado_compras) {
        alerts.push(`<button type="button" onclick="cambiarTabPool('deposito')" class="pm-alert-pill pm-alert-warn" style="cursor:pointer;">📦 ${c.cajas_sobrantes_detectadas} caja(s) sobrante(s) sin derivar a Compras LAMDA</button>`);
    }
    for (const al of (alertasMonitoreoGlobal || [])) {
        if (Number(al.campana_id) === Number(c.id)) continue;
        const cls = al.severidad === 'ALTA' ? 'pm-alert-danger' : 'pm-alert-warn';
        alerts.push(`<button type="button" onclick="seleccionarCampana(${al.campana_id})" class="pm-alert-pill ${cls}" style="cursor:pointer;">🔔 ${esc(al.mensaje)}</button>`);
    }
    document.getElementById('pm-alerts').innerHTML = alerts.join('');
}

function renderTabPublicacion() {
    const c = detalleActual.campana;
    const cots = detalleActual.cotizaciones_flete || [];
    const fotos = (detalleActual.archivos || []).filter(a => ['FOTO_LOTE', 'CERTIFICADO_LOTE'].includes(a.categoria));
    const congelada = Boolean(c.snapshot_congelado_at);

    // Acciones de ciclo de vida sobre campaña publicada / abierta / decisión corte
    const cicloBox = document.getElementById('acciones-ciclo-vida');
    if (congelada) {
        cicloBox.style.display = 'block';
        let btns = '';
        if (c.visibilidad_campana === 'ENSAYO_PRIVADO') {
            btns += `<button type="button" class="pm-btn pm-btn-piloto" onclick="reabrirEnsayoPrivadoPrompt()">🔓 Reabrir a edición</button>`;
            btns += `<button type="button" class="pm-btn pm-btn-ok" onclick="cambiarVisibilidadCongeladaPrompt('SOLO_PILOTO')">🧪 Pasar a SOLO_PILOTO</button>`;
            btns += `<button type="button" class="pm-btn pm-btn-danger" onclick="descartarCampanaEnsayoPrompt()">🗑️ Descartar prueba</button>`;
        } else if (Number(c.cajas_reservadas_activas || 0) === 0) {
            btns += `<button type="button" class="pm-btn pm-btn-danger" onclick="descartarCampanaEnsayoPrompt()">🗑️ Descartar prueba</button>`;
        }
        if (c.estado === 'CUPO_ALCANZADO_ABIERTA' || (c.estado === 'PUBLICADA' && Number(c.cajas_reservadas_activas) >= Number(c.cupo_minimo_cajas))) {
            btns += `<button type="button" class="pm-btn pm-btn-ok" onclick="cerrarRondaAnticipada()">✅ Cerrar ronda anticipadamente y pasar a cobro</button>`;
        }
        if (c.estado === 'EN_DECISION_CORTE') {
            btns += `
                <button type="button" class="pm-btn pm-btn-primary" onclick="prorrogarCampanaPrompt()">📅 Prorrogar fecha de corte</button>
                <button type="button" class="pm-btn pm-btn-warn" onclick="cerrarRondaExcepcional()">⚡ Cierre excepcional a cobro</button>
                <button type="button" class="pm-btn pm-btn-danger" onclick="cancelarCampanaSinCupo()">🛑 Cancelar sin cupo (sin cargo)</button>
            `;
        } else if (['PUBLICADA', 'PUBLICADA_PREVENTA', 'CUPO_ALCANZADO_ABIERTA'].includes(c.estado)) {
            btns += `<button type="button" class="pm-btn" onclick="prorrogarCampanaPrompt()">📅 Prorrogar corte</button>`;
        }
        btns += `<button type="button" class="pm-btn" onclick="ampliarCupoAdminPrompt()">➕ Ampliar cupo / 2do pallet</button>`;
        if (c.pausada_por_lamda || c.estado === 'PAUSADA_POR_LAMDA') {
            btns += `<button type="button" class="pm-btn pm-btn-ok" onclick="toggleKillSwitchCampana(false)">▶️ Reanudar publicación</button>`;
        } else {
            btns += `<button type="button" class="pm-btn pm-btn-danger" onclick="toggleKillSwitchCampana(true)">⏸️ Pausar publicación</button>`;
        }
        cicloBox.innerHTML = `
            <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:10px;">
                <div>
                    <strong>${c.visibilidad_campana === 'ENSAYO_PRIVADO' ? '🧪 Ensayo Privado Congelado' : '🔒 Snapshot Congelado'}</strong>
                    <div style="font-size:0.78rem; color:var(--muted);">SHA-256: <code>${esc((c.snapshot_sha256 || '').slice(0, 20))}...</code> · ${c.visibilidad_campana === 'ENSAYO_PRIVADO' ? 'Solo visible para Torre y Productor (reabrible para ensayo).' : 'Precio y ficha bloqueados ante alteraciones.'}</div>
                </div>
                <div style="display:flex; gap:8px; flex-wrap:wrap;">
                    <button type="button" class="pm-btn" onclick="abrirModalInvitarComprador()">📲 Enviar Link Invitación (Modal Omnicanal)</button>
                    ${btns}
                </div>
            </div>
        `;
    } else {
        cicloBox.style.display = 'block';
        cicloBox.innerHTML = `
            <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:10px;">
                <div>
                    <strong>📝 Borrador / Propuesta en armado (${esc(c.visibilidad_campana || 'GENERAL')})</strong>
                    <div style="font-size:0.78rem; color:var(--muted);">Podés cerrar flete y esquema fiscal (Modo A o B) o descartar este borrador de prueba sin dejar residuos.</div>
                </div>
                <div style="display:flex; gap:8px; flex-wrap:wrap;">
                    <button type="button" class="pm-btn pm-btn-danger" onclick="descartarCampanaEnsayoPrompt()">🗑️ Descartar borrador / prueba</button>
                </div>
            </div>
        `;
    }

    const paso1Ok = Boolean(c.productor_cbu || c.productor_alias) && Number(c.precio_productor_neto_caja || 0) > 0;
    const faltaFotoAviso = fotos.length === 0
        ? '<div style="margin-top:6px; font-size:0.76rem; color:#b45309; background:#fffbeb; border:1px solid #fde68a; padding:5px 8px; border-radius:7px;">📷 Podés cotizar y publicar en <b>ENSAYO_PRIVADO</b> sin fotos, pero subí al menos 1 foto real antes de pasar a <b>SOLO_PILOTO</b> o <b>GENERAL</b>.</div>'
        : '';
    const notaTranspHtml = c.notas_transporte_productor
        ? `<div style="margin-top:4px; font-size:0.78rem; color:#0369a1;"><strong>Nota transporte del productor:</strong> ${esc(c.notas_transporte_productor)}</div>`
        : '';
    const paso2Ok = Boolean(c.cotizacion_flete_aprobada_id)
        || (detalleActual.flete_tramos || []).some(t => Number(t.monto_neto || 0) > 0)
        || c.modo_contratacion_logistica === 'ASUME_PRODUCTOR_PUESTO_LAMDA';
    const paso3Ok = Number(c.precio_plano_final_caja || 0) > 0;

    const activeStep = congelada ? 4 : (!paso1Ok ? 1 : (!paso2Ok ? 2 : (!paso3Ok ? 3 : 4)));

    const stepClass = (n, done) => {
        if (congelada) return 'is-done';
        if (n < activeStep && done) return 'is-done';
        if (n === activeStep) return 'is-active';
        if (n > activeStep && !done) return 'is-locked';
        return '';
    };

    const cotAprobada = cots.find(x => Number(x.id) === Number(c.cotizacion_flete_aprobada_id));
    const fleteBaseNeto = Number(c.flete_multitramo_neto_total || cotAprobada?.monto_neto || 0);

    tramosDraft = (detalleActual.flete_tramos || []).map(t => ({ ...t }));
    escalaVolumenDraft = Array.isArray(c.escala_volumen_json) ? c.escala_volumen_json.map(x => ({ ...x })) : [];
    const escDefCfg = Array.isArray(configModoPool?.escala_comision_lamda_default) && configModoPool.escala_comision_lamda_default.length > 0
        ? configModoPool.escala_comision_lamda_default
        : ESCALA_COMISION_SUGERIDA;
    escalaComisionLamdaDraft = Array.isArray(c.escala_comision_lamda_json) && c.escala_comision_lamda_json.length > 0
        ? c.escala_comision_lamda_json.map(x => ({ ...x }))
        : escDefCfg.map(x => ({ ...x }));
    atencionProdVolDraft = Array.isArray(c.atencion_prod_volumen_json)
        ? c.atencion_prod_volumen_json.map(x => ({ ...x }))
        : [];
    const usaEscalaLamdaInit = c.usar_escala_comision_lamda === true || (!c.snapshot_congelado_at && !(Array.isArray(c.escala_volumen_json) && c.escala_volumen_json.length > 0));
    const visBadge = c.visibilidad_campana === 'ENSAYO_PRIVADO'
        ? '<span class="pm-badge pm-badge-danger">🔒 ENSAYO PRIVADO</span>'
        : (c.visibilidad_campana === 'SOLO_PILOTO'
            ? '<span class="pm-badge pm-badge-piloto">🧪 SOLO PILOTO</span>'
            : '<span class="pm-badge pm-badge-ok">🌐 GENERAL</span>');
    const confProdBadge = c.conformidad_lote_productor_at
        ? `<span class="pm-badge pm-badge-ok">✅ Conformidad productor: ${esc(fmtFechaCorta(c.conformidad_lote_productor_at))}</span>`
        : `<span class="pm-badge pm-badge-muted">⏳ Sin conformidad lote del productor aún</span>`;

    document.getElementById('steps-publicacion-grid').innerHTML = `
        <!-- PASO 1: PRODUCTOR Y FICHA -->
        <div class="pm-step-card ${stepClass(1, paso1Ok)}">
            <div class="pm-step-head">
                <div class="pm-step-title"><span class="pm-step-num">1</span> Productor, Ficha Técnica y Fotos</div>
                <div style="display:flex; gap:4px; align-items:center; flex-wrap:wrap;">
                    ${visBadge}
                    ${paso1Ok ? '<span class="pm-badge pm-badge-ok">Completo</span>' : '<span class="pm-badge pm-badge-warn">Pendiente</span>'}
                </div>
            </div>
            <div style="font-size:0.83rem; line-height:1.5;">
                <div><strong>${esc(c.productor_marca)}</strong> (${esc(c.productor_razon_social)}) · CUIT ${esc(c.productor_cuit)}</div>
                <div>Producto: <strong>${esc(c.producto_nombre)}</strong> · ${esc(c.calibre_categoria || '-')}</div>
                <div>Envase: ${esc(c.tipo_envase)} (${Number(c.peso_neto_caja_kg)} kg) · Base planta: <strong>${fmtArs(c.precio_productor_neto_caja || 0)}/caja</strong></div>
                <div>Fotos cargadas: <strong>${fotos.length}</strong> · CBU/Alias: <strong>${esc(c.productor_alias || c.productor_cbu || 'Falta')}</strong></div>
                ${notaTranspHtml}
                ${faltaFotoAviso}
                <div style="margin-top:4px;">${confProdBadge}</div>
            </div>
            ${fotos.length > 0 ? `<div style="display:flex; gap:8px; margin-top:8px; flex-wrap:wrap;">${fotos.map(f => `<img src="${esc(f.url_publica)}" alt="Lote" style="width:76px;height:56px;object-fit:cover;border-radius:6px;border:1px solid var(--border);">`).join('')}</div>` : ''}
            <div style="display:flex; gap:8px; flex-wrap:wrap; margin-top:10px;">
                <button type="button" class="pm-btn pm-btn-sm pm-btn-primary" onclick="enviarOabrirAccesoProductor(${c.productor_id}, true)">📲 Enviar Portal Productor</button>
                <button type="button" class="pm-btn pm-btn-sm" onclick="enviarOabrirAccesoProductor(${c.productor_id}, false)">👁️ Abrir Portal Productor</button>
                <button type="button" class="pm-btn pm-btn-sm pm-btn-piloto" onclick="abrirModalVidrieraProductor(${c.productor_id})">🏛️ Vidriera Institucional</button>
                <button type="button" class="pm-btn pm-btn-sm" ${congelada ? 'disabled' : ''} onclick="abrirModalEditarFichaAsistida()">✏️ Editar Ficha Asistida</button>
                <button type="button" class="pm-btn pm-btn-sm" ${congelada ? 'disabled' : ''} onclick="subirFotoAdminModal()">📷 Subir Foto Lote</button>
            </div>
        </div>

        <!-- PASO 2: COTIZACIONES FLETE + MULTI-TRAMO -->
        <div class="pm-step-card ${stepClass(2, paso2Ok)}">
            <div class="pm-step-head">
                <div class="pm-step-title"><span class="pm-step-num">2</span> Logística Multi-Tramo y Cotizaciones</div>
                ${!paso1Ok && !congelada ? '<span class="pm-step-lock-msg">Completá el paso anterior</span>' : (paso2Ok ? '<span class="pm-badge pm-badge-ok">Aprobado</span>' : '<span class="pm-badge pm-badge-warn">Pendiente</span>')}
            </div>

            <div style="background:#f8fafc; border:1px solid #cbd5e1; border-radius:10px; padding:10px; margin-bottom:10px;">
                <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:6px; margin-bottom:6px;">
                    <strong style="font-size:0.82rem;">🛣️ Cadena Multi-Tramo (ej. Origen → CABA → Depósito La Plata)</strong>
                    <div style="display:flex; gap:6px;">
                        ${!congelada ? `<button type="button" class="pm-btn pm-btn-sm" onclick="agregarTramoFleteDraft()">+ Agregar tramo</button>` : ''}
                        <button type="button" class="pm-btn pm-btn-sm pm-btn-primary" onclick="guardarTramosFleteSubmit()">💾 ${congelada ? 'Guardar Seguimiento' : 'Guardar Tramos y Consolidar'}</button>
                    </div>
                </div>
                <div id="tramos-flete-editor"></div>
                <div id="tramos-flete-resumen" style="font-size:0.76rem; color:#475569; margin-top:4px;"></div>
            </div>

            <div style="display:flex; gap:6px; flex-wrap:wrap; align-items:center; margin-bottom:8px;">
                <span class="pm-badge pm-badge-info">${esc(labelModoLogistica(c.modo_contratacion_logistica))}</span>
                <span class="pm-badge pm-badge-muted">${c.modalidad_abastecimiento_lote === 'STOCK_PULMON_EN_LAMDA' ? '🏬 Stock pulmón LAMDA' : (c.modalidad_abastecimiento_lote === 'MIXTO_PULMON_Y_REPOSICION' ? '🔄 Pulmón + reposición' : '📦 Despacho desde origen')}</span>
                ${detalleActual.compulsa_flete?.compulsa ? `<span class="pm-badge ${detalleActual.compulsa_flete.compulsa.estado === 'ADJUDICADA' ? 'pm-badge-ok' : 'pm-badge-warn'}">Compulsa ${esc(detalleActual.compulsa_flete.compulsa.codigo)} · ${detalleActual.compulsa_flete.resumen_estados?.cotizadas || 0} oferta(s)</span>` : ''}
            </div>

            <div style="display:flex; gap:8px; flex-wrap:wrap; margin-bottom:8px;">
                <button type="button" class="pm-btn pm-btn-sm pm-btn-primary" ${!paso1Ok ? 'disabled' : ''} onclick="abrirModalCompulsaCampana(${c.id})">⚖️ Abrir / Comparar Compulsa Multi-Transporte</button>
                <button type="button" class="pm-btn pm-btn-sm" ${(!paso1Ok || congelada) ? 'disabled' : ''} onclick="abrirModalSolicitarFleteLink()">🔗 Pedir Cotización por Link</button>
                <button type="button" class="pm-btn pm-btn-sm" ${(!paso1Ok || congelada) ? 'disabled' : ''} onclick="abrirModalFleteManual()">📞 Cotización Manual Asistida</button>
            </div>
            <div class="pm-table-wrap">
                <table class="pm-table">
                    <thead><tr><th>Transporte</th><th>Origen carga</th><th>Neto</th><th>Plazo</th><th>Estado</th><th></th></tr></thead>
                    <tbody>
                        ${cots.length === 0 ? '<tr><td colspan="6" style="color:var(--muted);">Sin cotizaciones aún.</td></tr>' : cots.map(fc => `
                            <tr>
                                <td><strong>${esc(fc.nombre_transporte_snapshot)}</strong>${fc.nota_asistida ? `<div style="font-size:0.72rem;color:var(--muted);">${esc(fc.nota_asistida)}</div>` : ''}</td>
                                <td><span class="pm-badge pm-badge-muted">${fc.origen_carga === 'MANUAL_ASISTIDA_LAMDA' ? 'Manual LAMDA' : 'Link Transporte'}</span></td>
                                <td>${fc.monto_neto ? fmtArs(fc.monto_neto) : '-'}</td>
                                <td>${fc.plazo_transito_dias ? `${fc.plazo_transito_dias}d` : '-'}</td>
                                <td>${badgeEstadoHtml(fc.estado)}</td>
                                <td>
                                    ${(!congelada && fc.estado === 'COTIZADA') ? `<button type="button" class="pm-btn pm-btn-sm pm-btn-ok" onclick="aprobarCotizacion(${fc.id})">Aprobar</button>` : ''}
                                    ${fc.evidencia_archivo_uid ? `<a class="pm-btn pm-btn-sm" href="/api/public/pool/media/${esc(fc.evidencia_archivo_uid)}" target="_blank">📎</a>` : ''}
                                </td>
                            </tr>
                        `).join('')}
                    </tbody>
                </table>
            </div>
        </div>

        <!-- PASO 3: CONFIGURADOR ECONOMICO Y FISCAL DUAL OLA 1 -->
        <div class="pm-step-card ${stepClass(3, paso3Ok)}">
            <div class="pm-step-head">
                <div class="pm-step-title"><span class="pm-step-num">3</span> Configurador Económico, Fiscal y Beneficios (Ola 1)</div>
                ${!paso2Ok && !congelada ? '<span class="pm-step-lock-msg">Completá el paso anterior</span>' : (paso3Ok ? '<span class="pm-badge pm-badge-ok">Configurado</span>' : '')}
            </div>
            <form id="form-economia-ola1" onsubmit="guardarEconomiaOla1Submit(event)">
                <div class="pm-form-grid">
                    <div class="pm-field">
                        <label>Visibilidad del Lote (3 Anillos)</label>
                        <select id="o1-visibilidad" class="pm-select" ${congelada ? 'disabled' : ''}>
                            <option value="ENSAYO_PRIVADO" ${c.visibilidad_campana === 'ENSAYO_PRIVADO' ? 'selected' : ''}>🔒 ENSAYO_PRIVADO (Solo Torre + Link Productor)</option>
                            <option value="SOLO_PILOTO" ${c.visibilidad_campana === 'SOLO_PILOTO' ? 'selected' : ''}>🧪 SOLO_PILOTO (Clientes habilitados)</option>
                            <option value="GENERAL" ${(!c.visibilidad_campana || c.visibilidad_campana === 'GENERAL') ? 'selected' : ''}>🌐 GENERAL (Toda la cartera activa)</option>
                        </select>
                    </div>
                    <div class="pm-field">
                        <label>Modalidad Fiscal de Facturación</label>
                        <select id="o1-modo-fiscal" class="pm-select" ${(!paso2Ok || congelada) ? 'disabled' : ''} onchange="agendarSimulacionOla1()">
                            <option value="MODO_A_FACTURA_UNICA_PRODUCTOR" ${c.modo_facturacion_pool !== 'MODO_B_DESDOBLADA_PRODUCTOR_LAMDA' ? 'selected' : ''}>Modo A · Factura Única Productor (100%)</option>
                            <option value="MODO_B_DESDOBLADA_PRODUCTOR_LAMDA" ${c.modo_facturacion_pool === 'MODO_B_DESDOBLADA_PRODUCTOR_LAMDA' ? 'selected' : ''}>Modo B · Desdoblada (Productor + LAMDA 21%)</option>
                        </select>
                    </div>
                    <div class="pm-field">
                        <label>Regla de Activación de Seña / Garantía</label>
                        <select id="o1-regla-sena" class="pm-select" ${(!paso2Ok || congelada) ? 'disabled' : ''}>
                            <option value="AL_COMPLETAR_CUPO" ${(!c.regla_activacion_sena || c.regla_activacion_sena === 'AL_COMPLETAR_CUPO') ? 'selected' : ''}>Al completar cupo mínimo (Recomendado Ola 1)</option>
                            <option value="CONTRA_GUIA_TRANSPORTE" ${c.regla_activacion_sena === 'CONTRA_GUIA_TRANSPORTE' ? 'selected' : ''}>Contra guía de transporte (Nivel 1)</option>
                            <option value="INMEDIATA_NIVEL_2" ${c.regla_activacion_sena === 'INMEDIATA_NIVEL_2' ? 'selected' : ''}>Inmediata al reservar (Nivel 2)</option>
                        </select>
                    </div>
                    <div class="pm-field">
                        <label>% Seña Obligatoria / Horas Ventana Pago</label>
                        <div style="display:flex; gap:6px;">
                            <input type="number" min="5" max="95" step="1" id="o1-pct-sena" class="pm-input" value="${Number(c.porcentaje_sena || 50)}" ${(!paso2Ok || congelada) ? 'disabled' : ''} title="% de seña">
                            <input type="number" min="6" max="168" step="1" id="o1-horas-sena" class="pm-input" value="${Number(c.plazo_horas_subir_comprobante || 48)}" ${(!paso2Ok || congelada) ? 'disabled' : ''} title="Horas para transferir seña">
                        </div>
                    </div>
                    <div class="pm-field">
                        <label>Base Productor Neto / Caja ($) (Escalón base)</label>
                        <input type="number" step="0.01" id="o1-base-caja" class="pm-input" value="${Number(c.precio_prod_anticipado_neto || c.precio_productor_neto_caja || 0)}" ${(!paso2Ok || congelada) ? 'disabled' : ''} oninput="agendarSimulacionOla1()">
                    </div>
                    <div class="pm-field">
                        <label>Alícuota IVA Producto</label>
                        <select id="o1-iva" class="pm-select" ${(!paso2Ok || congelada) ? 'disabled' : ''} onchange="agendarSimulacionOla1()">
                            <option value="10.5" ${Number(c.alicuota_iva_producto) === 10.5 ? 'selected' : ''}>10,5% (Agro / Frutos secos)</option>
                            <option value="21" ${Number(c.alicuota_iva_producto) === 21 ? 'selected' : ''}>21% (General)</option>
                            <option value="0" ${Number(c.alicuota_iva_producto) === 0 ? 'selected' : ''}>0% (Exento)</option>
                        </select>
                    </div>
                    <div class="pm-field">
                        <label>Comisión LAMDA (% / Piso $/caja)</label>
                        <div style="display:flex; gap:6px;">
                            <input type="number" step="0.1" min="0" id="o1-com-pct" class="pm-input" value="${Number(c.comision_valor || 8)}" ${(!paso2Ok || congelada) ? 'disabled' : ''} oninput="agendarSimulacionOla1()">
                            <input type="number" step="100" min="0" id="o1-com-min" class="pm-input" value="${Number(c.comision_minima_por_caja || 0)}" placeholder="Piso $" ${(!paso2Ok || congelada) ? 'disabled' : ''} oninput="agendarSimulacionOla1()">
                        </div>
                    </div>
                    <div class="pm-field">
                        <label>Cupo del Lote (Mín / Máx cajas)</label>
                        <div style="display:flex; gap:6px;">
                            <input type="number" min="1" id="o1-cupo-min" class="pm-input" value="${Number(c.cupo_minimo_cajas || 10)}" ${(!paso2Ok || congelada) ? 'disabled' : ''} oninput="agendarSimulacionOla1()">
                            <input type="number" min="1" id="o1-cupo-max" class="pm-input" value="${c.cupo_maximo_cajas || ''}" placeholder="Máx" ${(!paso2Ok || congelada) ? 'disabled' : ''} oninput="agendarSimulacionOla1()">
                        </div>
                    </div>
                    <div class="pm-field" style="grid-column:1 / -1;">
                        <label>Escalones de Pago Habilitados para el Comprador</label>
                        <div style="display:flex; gap:14px; flex-wrap:wrap; font-size:0.8rem; margin-top:2px;">
                            <label><input type="checkbox" id="o1-hab-ant" ${c.habilitar_escalon_anticipo !== false ? 'checked' : ''} ${(!paso2Ok || congelada) ? 'disabled' : ''}> Anticipado 100%</label>
                            <label><input type="checkbox" id="o1-hab-sena" ${c.habilitar_escalon_sena !== false ? 'checked' : ''} ${(!paso2Ok || congelada) ? 'disabled' : ''}> Reserva con Seña (${Number(c.porcentaje_sena || 50)}%)</label>
                            <label><input type="checkbox" id="o1-hab-arr" ${c.habilitar_escalon_arribo !== false ? 'checked' : ''} ${(!paso2Ok || congelada) ? 'disabled' : ''}> Pago al Arribo</label>
                        </div>
                    </div>
                    <div class="pm-field" style="grid-column:1 / -1; background:#f0fdf4; border:1px solid #bbf7d0; border-radius:8px; padding:8px;">
                        <label style="color:#065f46;">🤝 Bolsillo 1 · Atenciones voluntarias del Productor (solo sobre su neto)</label>
                        <div style="display:flex; gap:10px; align-items:center; flex-wrap:wrap; margin-bottom:6px;">
                            <span style="font-size:0.74rem; color:#166534;">Atención pago 100% anticipado (% neto):</span>
                            <input type="number" min="0" max="35" step="0.5" id="o1-prod-ant-pct" class="pm-input" style="width:90px; padding:4px 6px;" value="${Number(c.atencion_prod_anticipado_pct || 0)}" ${(!paso2Ok || congelada) ? 'disabled' : ''} oninput="agendarSimulacionOla1()">
                            ${(!congelada && paso2Ok) ? `<button type="button" class="pm-btn pm-btn-sm" onclick="agregarAtencionProdVolDraft()">+ Atención vol. productor</button>` : ''}
                        </div>
                        <div id="o1-prod-vol-editor"></div>
                    </div>

                    <div class="pm-field" style="grid-column:1 / -1; background:#eff6ff; border:1px solid #bfdbfe; border-radius:8px; padding:8px;">
                        <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:6px; margin-bottom:6px;">
                            <label style="color:#1e3a8a; margin:0; cursor:pointer;">
                                <input type="checkbox" id="o1-usar-escala-lamda" ${usaEscalaLamdaInit ? 'checked' : ''} ${(!paso2Ok || congelada) ? 'disabled' : ''} onchange="renderEscalaComisionLamdaEditor(${!paso2Ok || congelada}); agendarSimulacionOla1();">
                                ⚖️ Bolsillo 2 · Escala de Gestión LAMDA por Volumen (no afecta el neto del productor)
                            </label>
                            ${(!congelada && paso2Ok) ? `
                                <div style="display:flex; gap:4px;">
                                    <button type="button" class="pm-btn pm-btn-sm" onclick="restaurarEscalaLamdaSugerida()">Restaurar 10% / 8% / 6%</button>
                                    <button type="button" class="pm-btn pm-btn-sm" onclick="agregarEscalaComisionLamdaDraft()">+ Tramo</button>
                                </div>` : ''}
                        </div>
                        <div id="o1-escala-lamda-editor"></div>
                    </div>

                    <div class="pm-field" style="grid-column:1 / -1; background:#f8fafc; border:1px solid #cbd5e1; border-radius:8px; padding:8px;">
                        <label style="color:#4c1d95;">🚀 Preventa ("Primeras cajas") y Descuento Global Legacy</label>
                        <div style="display:grid; grid-template-columns:1fr 1fr; gap:8px; margin-bottom:6px;">
                            <div>
                                <span style="font-size:0.72rem; color:var(--muted);">Primeras X cajas con preventa</span>
                                <input type="number" min="0" id="o1-prev-cupo" class="pm-input" value="${Number(c.preventa_primeras_cajas_cupo || 0)}" ${(!paso2Ok || congelada) ? 'disabled' : ''}>
                            </div>
                            <div>
                                <span style="font-size:0.72rem; color:var(--muted);">% Dto. preventa (absorbido por gestión LAMDA)</span>
                                <input type="number" min="0" max="40" step="0.5" id="o1-prev-dto" class="pm-input" value="${Number(c.preventa_primeras_cajas_descuento_pct || 0)}" ${(!paso2Ok || congelada) ? 'disabled' : ''}>
                            </div>
                        </div>
                        <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:4px;">
                            <span style="font-size:0.72rem; font-weight:700; color:#475569;">Escala legacy opcional (solo si Bolsillo 2 está desactivado)</span>
                            ${(!congelada && paso2Ok) ? `<button type="button" class="pm-btn pm-btn-sm" onclick="agregarEscalaVolumenDraft()">+ Tramo vol.</button>` : ''}
                        </div>
                        <div id="o1-escala-vol-editor"></div>
                    </div>
                </div>
                <input type="hidden" id="pp-flete-neto-hidden" value="${fleteBaseNeto}">
                <input type="hidden" id="pp-peso-kg-hidden" value="${Number(c.peso_neto_caja_kg || 10)}">

                <div class="pm-precio-preview" id="o1-preview-box">Calculando simulación fiscal Ola 1...</div>

                <div style="margin-top:10px; display:flex; gap:8px; flex-wrap:wrap;">
                    <button type="submit" class="pm-btn pm-btn-primary" ${(!paso2Ok || congelada) ? 'disabled' : ''}>💾 Guardar Configuración Económica Ola 1</button>
                </div>
            </form>
        </div>

        <!-- PASO 4: PUBLICAR Y CONGELAR -->
        <div class="pm-step-card ${stepClass(4, congelada)}">
            <div class="pm-step-head">
                <div class="pm-step-title"><span class="pm-step-num">4</span> Publicación y Congelamiento de Snapshot</div>
                ${!paso3Ok && !congelada ? '<span class="pm-step-lock-msg">Completá el paso anterior</span>' : (congelada ? '<span class="pm-badge pm-badge-ok">Publicada</span>' : '')}
            </div>
            <p style="font-size:0.83rem; color:var(--muted); margin-top:0;">
                Al publicar, PostgreSQL congela el snapshot técnico y económico de la campaña (SHA-256) para que ningún actor pueda alterar precio, fotos ni condiciones. En modo <code>AL_COMPLETAR_CUPO</code>, los datos bancarios del productor siguen ocultos hasta completar el cupo mínimo.
            </p>
            <div style="display:flex; gap:8px; flex-wrap:wrap;">
                <button type="button" class="pm-btn pm-btn-ok" ${(!paso3Ok || congelada) ? 'disabled' : ''} onclick="publicarYCongelar()">🚀 Publicar Ronda y Congelar Snapshot</button>
            </div>
        </div>
    `;

    renderTramosFleteEditor(congelada);
    renderEscalaVolumenEditor(!paso2Ok || congelada);
    renderAtencionProdVolEditor(!paso2Ok || congelada);
    renderEscalaComisionLamdaEditor(!paso2Ok || congelada);
    ejecutarSimulacionOla1();
}

function renderTramosFleteEditor(congelada) {
    const wrap = document.getElementById('tramos-flete-editor');
    const sumEl = document.getElementById('tramos-flete-resumen');
    if (!wrap) return;
    if (tramosDraft.length === 0) {
        wrap.innerHTML = `<div style="font-size:0.78rem; color:var(--muted); padding:4px 0;">Sin tramos cargados. Agregá Tramo 1 (Origen → Cabecera CABA) y Tramo 2 (CABA → Depósito La Plata).</div>`;
    } else {
        wrap.innerHTML = tramosDraft.map((t, i) => `
            <div class="pm-tramo-card">
                <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:5px; gap:6px;">
                    <strong style="font-size:0.78rem;">Tramo #${i + 1}</strong>
                    <div style="display:flex; gap:4px; align-items:center;">
                        <select class="pm-select" style="width:auto; padding:3px 6px; font-size:0.74rem;" onchange="tramosDraft[${i}].estado_tramo=this.value">
                            <option value="PLANIFICADO" ${t.estado_tramo === 'PLANIFICADO' || !t.estado_tramo ? 'selected' : ''}>PLANIFICADO</option>
                            <option value="EN_TRANSITO" ${t.estado_tramo === 'EN_TRANSITO' ? 'selected' : ''}>EN_TRANSITO</option>
                            <option value="EN_CABECERA" ${t.estado_tramo === 'EN_CABECERA' ? 'selected' : ''}>EN_CABECERA</option>
                            <option value="COMPLETADO" ${t.estado_tramo === 'COMPLETADO' ? 'selected' : ''}>COMPLETADO</option>
                        </select>
                        ${!congelada ? `<button type="button" class="pm-btn pm-btn-sm pm-btn-danger" style="padding:2px 6px;" onclick="quitarTramoFleteDraft(${i})">✕</button>` : ''}
                    </div>
                </div>
                <div class="pm-tramo-grid">
                    <input class="pm-input" style="padding:5px 7px; font-size:0.76rem;" placeholder="Nombre tramo (ej. Origen -> Soldati)" value="${esc(t.nombre_tramo || '')}" ${congelada ? 'disabled' : ''} oninput="tramosDraft[${i}].nombre_tramo=this.value">
                    <select class="pm-select" style="padding:5px 7px; font-size:0.76rem;" ${congelada ? 'disabled' : ''} onchange="tramosDraft[${i}].modalidad_operativa=this.value">
                        <option value="EXPRESO_TERCERO" ${t.modalidad_operativa === 'EXPRESO_TERCERO' || !t.modalidad_operativa ? 'selected' : ''}>Expreso tercero</option>
                        <option value="COMISIONISTA" ${t.modalidad_operativa === 'COMISIONISTA' ? 'selected' : ''}>Comisionista</option>
                        <option value="FLOTA_PROPIA_LAMDA" ${t.modalidad_operativa === 'FLOTA_PROPIA_LAMDA' ? 'selected' : ''}>Flota propia LAMDA</option>
                    </select>
                    <input class="pm-input" style="padding:5px 7px; font-size:0.76rem;" placeholder="Transporte (ej. Mostto)" value="${esc(t.nombre_transporte || '')}" ${congelada ? 'disabled' : ''} oninput="tramosDraft[${i}].nombre_transporte=this.value">
                    <input class="pm-input" style="padding:5px 7px; font-size:0.76rem;" placeholder="Origen" value="${esc(t.origen_texto || '')}" ${congelada ? 'disabled' : ''} oninput="tramosDraft[${i}].origen_texto=this.value">
                    <input class="pm-input" style="padding:5px 7px; font-size:0.76rem;" placeholder="Destino" value="${esc(t.destino_texto || '')}" ${congelada ? 'disabled' : ''} oninput="tramosDraft[${i}].destino_texto=this.value">
                    <select class="pm-select" style="padding:5px 7px; font-size:0.76rem;" ${congelada ? 'disabled' : ''} onchange="tramosDraft[${i}].contratante_pagador=this.value">
                        <option value="PRODUCTOR" ${t.contratante_pagador === 'PRODUCTOR' || !t.contratante_pagador ? 'selected' : ''}>Paga: Productor</option>
                        <option value="LAMDA_CON_RECUPERO" ${t.contratante_pagador === 'LAMDA_CON_RECUPERO' ? 'selected' : ''}>Paga: LAMDA (recupero)</option>
                        <option value="LAMDA_SERVICIO_PROPIO" ${t.contratante_pagador === 'LAMDA_SERVICIO_PROPIO' ? 'selected' : ''}>Paga: LAMDA (propio)</option>
                    </select>
                    <input type="number" step="0.01" min="0" class="pm-input" style="padding:5px 7px; font-size:0.76rem;" placeholder="Neto $" value="${Number(t.monto_neto || 0)}" ${congelada ? 'disabled' : ''} oninput="tramosDraft[${i}].monto_neto=Number(this.value||0); actualizarResumenTramosDraft();">
                    <div style="display:flex; gap:4px;">
                        <select class="pm-select" style="padding:5px 4px; font-size:0.74rem;" ${congelada ? 'disabled' : ''} onchange="tramosDraft[${i}].alicuota_iva=Number(this.value); actualizarResumenTramosDraft();">
                            <option value="21" ${Number(t.alicuota_iva ?? 21) === 21 ? 'selected' : ''}>IVA 21%</option>
                            <option value="10.5" ${Number(t.alicuota_iva) === 10.5 ? 'selected' : ''}>10,5%</option>
                            <option value="0" ${Number(t.alicuota_iva) === 0 ? 'selected' : ''}>0%</option>
                        </select>
                        <input type="number" step="0.01" min="0" class="pm-input" style="padding:5px 6px; font-size:0.74rem;" placeholder="Seg $" value="${Number(t.seguro_valor_declarado_neto || 0)}" title="Seguro valor declarado neto" ${congelada ? 'disabled' : ''} oninput="tramosDraft[${i}].seguro_valor_declarado_neto=Number(this.value||0); actualizarResumenTramosDraft();">
                    </div>
                    <input class="pm-input" style="padding:5px 7px; font-size:0.76rem;" placeholder="N° Guía / Remito" value="${esc(t.numero_guia_remito || '')}" oninput="tramosDraft[${i}].numero_guia_remito=this.value">
                </div>
            </div>
        `).join('');
    }
    if (sumEl) actualizarResumenTramosDraft();
}

function actualizarResumenTramosDraft() {
    const sumEl = document.getElementById('tramos-flete-resumen');
    if (!sumEl) return;
    let neto = 0, iva = 0, seg = 0;
    for (const t of tramosDraft) {
        const b = Number(t.monto_neto || 0);
        const s = Number(t.seguro_valor_declarado_neto || 0);
        const sub = b + s;
        const a = [0, 10.5, 21].includes(Number(t.alicuota_iva ?? 21)) ? Number(t.alicuota_iva ?? 21) : 21;
        neto += sub;
        iva += sub * (a / 100);
        seg += s;
    }
    sumEl.innerHTML = `Total cadena (${tramosDraft.length} tramo/s): <strong>Neto ${fmtArs(neto)}</strong> + IVA ${fmtArs(iva)} = <strong>${fmtArs(neto + iva)}</strong>${seg > 0 ? ` (incl. seguro ${fmtArs(seg)})` : ''}`;
}

function agregarTramoFleteDraft() {
    const idx = tramosDraft.length + 1;
    tramosDraft.push({
        orden_tramo: idx,
        nombre_tramo: idx === 1 ? 'Origen → Cabecera CABA' : 'CABA → Depósito LAMDA La Plata',
        modalidad_operativa: idx === 1 ? 'EXPRESO_TERCERO' : 'COMISIONISTA',
        nombre_transporte: idx === 1 ? 'Transporte Mostto' : 'Expreso Local / Flota LAMDA',
        origen_texto: idx === 1 ? (detalleActual?.campana?.origen_texto || '') : 'Villa Soldati, CABA',
        destino_texto: idx === 1 ? 'Villa Soldati, CABA' : 'Depósito LAMDA La Plata',
        contratante_pagador: idx === 1 ? 'PRODUCTOR' : 'LAMDA_CON_RECUPERO',
        monto_neto: 0,
        alicuota_iva: 21,
        seguro_valor_declarado_neto: 0,
        numero_guia_remito: '',
        estado_tramo: 'PLANIFICADO'
    });
    renderTramosFleteEditor(Boolean(detalleActual?.campana?.snapshot_congelado_at));
}

function quitarTramoFleteDraft(idx) {
    tramosDraft.splice(idx, 1);
    renderTramosFleteEditor(Boolean(detalleActual?.campana?.snapshot_congelado_at));
}

async function guardarTramosFleteSubmit() {
    try {
        await apiPool(`/campanas/${campanaActivaId}/flete-tramos`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ tramos: tramosDraft.map((t, i) => ({ ...t, orden_tramo: i + 1 })) })
        });
        Swal.fire({ icon: 'success', title: 'Tramos de flete guardados', timer: 1600, showConfirmButton: false });
        await seleccionarCampana(campanaActivaId);
    } catch (err) {
        Swal.fire('Error guardando tramos', err.message, 'error');
    }
}

function renderEscalaVolumenEditor(disabled) {
    const el = document.getElementById('o1-escala-vol-editor');
    if (!el) return;
    if (escalaVolumenDraft.length === 0) {
        el.innerHTML = `<div style="font-size:0.74rem; color:var(--muted);">Sin escala por volumen configurada.</div>`;
        return;
    }
    el.innerHTML = escalaVolumenDraft.map((r, i) => `
        <div style="display:flex; gap:6px; align-items:center; margin-bottom:4px;">
            <span style="font-size:0.74rem;">Desde</span>
            <input type="number" min="2" class="pm-input" style="width:74px; padding:4px 6px; font-size:0.76rem;" value="${Number(r.min_cajas || 3)}" ${disabled ? 'disabled' : ''} oninput="escalaVolumenDraft[${i}].min_cajas=Number(this.value||2)">
            <span style="font-size:0.74rem;">cajas →</span>
            <input type="number" min="0.5" max="40" step="0.5" class="pm-input" style="width:74px; padding:4px 6px; font-size:0.76rem;" value="${Number(r.descuento_pct || 3)}" ${disabled ? 'disabled' : ''} oninput="escalaVolumenDraft[${i}].descuento_pct=Number(this.value||0)">
            <span style="font-size:0.74rem;">% dto</span>
            ${!disabled ? `<button type="button" class="pm-btn pm-btn-sm pm-btn-danger" style="padding:2px 6px;" onclick="escalaVolumenDraft.splice(${i},1); renderEscalaVolumenEditor(false);">✕</button>` : ''}
        </div>
    `).join('');
}

function agregarEscalaVolumenDraft() {
    const nextMin = escalaVolumenDraft.length > 0 ? Math.max(...escalaVolumenDraft.map(x => Number(x.min_cajas || 2))) + 2 : 3;
    escalaVolumenDraft.push({ min_cajas: nextMin, descuento_pct: 3 });
    renderEscalaVolumenEditor(false);
}

function renderAtencionProdVolEditor(disabled) {
    const el = document.getElementById('o1-prod-vol-editor');
    if (!el) return;
    if (atencionProdVolDraft.length === 0) {
        el.innerHTML = `<div style="font-size:0.73rem; color:#166534;">Sin bonificación por volumen del productor (su neto se mantiene fijo).</div>`;
        return;
    }
    el.innerHTML = atencionProdVolDraft.map((r, i) => `
        <div style="display:flex; gap:6px; align-items:center; margin-bottom:4px; font-size:0.74rem;">
            <span>Desde</span>
            <input type="number" min="2" class="pm-input" style="width:70px; padding:3px 6px;" value="${Number(r.min_cajas || 6)}" ${disabled ? 'disabled' : ''} oninput="atencionProdVolDraft[${i}].min_cajas=Number(this.value||2); agendarSimulacionOla1();">
            <span>cajas →</span>
            <input type="number" min="0.5" max="35" step="0.5" class="pm-input" style="width:70px; padding:3px 6px;" value="${Number(r.descuento_neto_pct || 2)}" ${disabled ? 'disabled' : ''} oninput="atencionProdVolDraft[${i}].descuento_neto_pct=Number(this.value||0); agendarSimulacionOla1();">
            <span>% sobre neto productor</span>
            ${!disabled ? `<button type="button" class="pm-btn pm-btn-sm pm-btn-danger" style="padding:2px 6px;" onclick="atencionProdVolDraft.splice(${i},1); renderAtencionProdVolEditor(false); agendarSimulacionOla1();">✕</button>` : ''}
        </div>
    `).join('');
}

function agregarAtencionProdVolDraft() {
    const nextMin = atencionProdVolDraft.length > 0 ? Math.max(...atencionProdVolDraft.map(x => Number(x.min_cajas || 2))) + 4 : 6;
    atencionProdVolDraft.push({ min_cajas: nextMin, descuento_neto_pct: 2 });
    renderAtencionProdVolEditor(false);
    agendarSimulacionOla1();
}

function renderEscalaComisionLamdaEditor(disabled) {
    const el = document.getElementById('o1-escala-lamda-editor');
    if (!el) return;
    const active = Boolean(document.getElementById('o1-usar-escala-lamda')?.checked);
    if (!active) {
        el.innerHTML = `<div style="font-size:0.73rem; color:#475569;">Usando comisión plana única del campo "Comisión LAMDA".</div>`;
        return;
    }
    el.innerHTML = escalaComisionLamdaDraft.map((r, i) => `
        <div style="display:flex; gap:6px; align-items:center; margin-bottom:4px; font-size:0.74rem; flex-wrap:wrap;">
            <span>De</span>
            <input type="number" min="1" class="pm-input" style="width:60px; padding:3px 5px;" value="${Number(r.min_cajas || 1)}" ${disabled ? 'disabled' : ''} oninput="escalaComisionLamdaDraft[${i}].min_cajas=Number(this.value||1); agendarSimulacionOla1();">
            <span>a</span>
            <input type="number" min="1" placeholder="∞" class="pm-input" style="width:60px; padding:3px 5px;" value="${r.max_cajas !== null && r.max_cajas !== undefined ? Number(r.max_cajas) : ''}" ${disabled ? 'disabled' : ''} oninput="escalaComisionLamdaDraft[${i}].max_cajas=this.value?Number(this.value):null; agendarSimulacionOla1();">
            <span>cj → Gestión LAMDA</span>
            <input type="number" min="0" max="40" step="0.5" class="pm-input" style="width:68px; padding:3px 5px; font-weight:700;" value="${Number(r.comision_pct ?? 8)}" ${disabled ? 'disabled' : ''} oninput="escalaComisionLamdaDraft[${i}].comision_pct=Number(this.value||0); agendarSimulacionOla1();">
            <span>%</span>
            ${!disabled && escalaComisionLamdaDraft.length > 1 ? `<button type="button" class="pm-btn pm-btn-sm pm-btn-danger" style="padding:2px 6px;" onclick="escalaComisionLamdaDraft.splice(${i},1); renderEscalaComisionLamdaEditor(false); agendarSimulacionOla1();">✕</button>` : ''}
        </div>
    `).join('');
}

function agregarEscalaComisionLamdaDraft() {
    const last = escalaComisionLamdaDraft[escalaComisionLamdaDraft.length - 1];
    const nextMin = last ? (Number(last.max_cajas || last.min_cajas) + 2) : 1;
    escalaComisionLamdaDraft.push({ min_cajas: nextMin, max_cajas: null, comision_pct: 5 });
    renderEscalaComisionLamdaEditor(false);
    agendarSimulacionOla1();
}

function restaurarEscalaLamdaSugerida() {
    escalaComisionLamdaDraft = ESCALA_COMISION_SUGERIDA.map(x => ({ ...x }));
    const chk = document.getElementById('o1-usar-escala-lamda');
    if (chk) chk.checked = true;
    renderEscalaComisionLamdaEditor(false);
    agendarSimulacionOla1();
}

function agendarSimulacionOla1() {
    if (simOla1Timer) clearTimeout(simOla1Timer);
    simOla1Timer = setTimeout(() => ejecutarSimulacionOla1(), 220);
}

async function ejecutarSimulacionOla1() {
    const box = document.getElementById('o1-preview-box');
    if (!box || !detalleActual?.campana) return;
    const baseCaja = Number(document.getElementById('o1-base-caja')?.value || 0);
    if (baseCaja <= 0) {
        box.innerHTML = `<div style="font-size:0.8rem;">Ingresá un precio base neto del productor mayor a $0 para simular.</div>`;
        return;
    }
    try {
        const res = await apiPool(`/campanas/${campanaActivaId}/economia-ola1/simular`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                precio_prod_anticipado_neto: baseCaja,
                alicuota_iva_producto: Number(document.getElementById('o1-iva')?.value || 10.5),
                comision_porcentaje: Number(document.getElementById('o1-com-pct')?.value || 8),
                comision_minima_por_caja: Number(document.getElementById('o1-com-min')?.value || 0),
                cupo_base_prorrateo_cajas: Number(document.getElementById('o1-cupo-min')?.value || 10),
                modo_facturacion_pool: document.getElementById('o1-modo-fiscal')?.value || 'MODO_A_FACTURA_UNICA_PRODUCTOR',
                flete_total_neto: Number(document.getElementById('pp-flete-neto-hidden')?.value || 0),
                usar_escala_comision_lamda: Boolean(document.getElementById('o1-usar-escala-lamda')?.checked),
                escala_comision_lamda_json: escalaComisionLamdaDraft,
                atencion_prod_anticipado_pct: Number(document.getElementById('o1-prod-ant-pct')?.value || 0),
                atencion_prod_volumen_json: atencionProdVolDraft
            })
        });
        const d = res.data;
        const esSena = d.escalon_sena;
        const esAnt = d.escalon_anticipado;
        const esArr = d.escalon_arribo;
        const modoTxt = d.modo_facturacion_pool === 'MODO_B_DESDOBLADA_PRODUCTOR_LAMDA'
            ? `Modo B Desdoblada → Factura Prod: ${fmtArs(esSena.factura_productor_final_caja)} (${d.alicuota_iva_producto}% IVA) + Factura LAMDA: ${fmtArs(esSena.factura_lamda_comprador_final_caja)} (21% IVA)`
            : `Modo A Factura Única → Productor factura 100%: ${fmtArs(esSena.factura_productor_final_caja)}`;
        const tramosHtml = Array.isArray(d.tabla_precios_por_tramo) && d.tabla_precios_por_tramo.length > 0
            ? `<div style="margin-top:6px; border-top:1px solid rgba(255,255,255,0.2); padding-top:5px; font-size:0.72rem;">
                <strong>Precios consolidados por cantidad (Seña · Neto Productor protegido):</strong>
                <div style="display:flex; gap:8px; flex-wrap:wrap; margin-top:3px;">
                    ${d.tabla_precios_por_tramo.map(t => `<span style="background:rgba(255,255,255,0.12); padding:3px 7px; border-radius:6px;">${esc(t.label)}: <strong>${fmtArs(t.cliente_final_caja_sena)}</strong> (LAMDA ${t.comision_lamda_pct}%${t.descuento_prod_neto_pct > 0 ? ` · Prod -${t.descuento_prod_neto_pct}%` : ''})</span>`).join('')}
                </div>
               </div>`
            : '';
        box.innerHTML = `
            <div style="font-size:0.74rem; opacity:0.86; margin-bottom:4px;">
                Flete prorrateado: ${fmtArs(esSena.flete_neto_caja)} neto + ${fmtArs(esSena.flete_iva_caja)} IVA · Comisión LAMDA: ${fmtArs(esSena.comision_neta_caja)} neto + ${fmtArs(esSena.comision_iva_caja)} IVA
            </div>
            <div class="pm-precio-preview-main">
                Ant: ${fmtArs(esAnt.cliente_final_caja)} · Seña: ${fmtArs(esSena.cliente_final_caja)} · Arribo: ${fmtArs(esArr.cliente_final_caja)} / caja
            </div>
            <div class="pm-precio-preview-final">
                Precio Consolidado La Plata (Seña): ${fmtArs(esSena.cliente_final_caja)} / caja (${fmtArs(esSena.cliente_final_kg)}/kg)
            </div>
            <div style="font-size:0.73rem; color:#fde68a; margin-top:4px;">
                ${esc(modoTxt)}
                ${Number(d.diferencial_fiscal_iva_caja) > 0 ? ` · 🛡️ Diferencial IVA 10,5%/21% protegido: +${fmtArs(d.diferencial_fiscal_iva_caja)}/caja` : ''}
            </div>
            ${tramosHtml}
        `;
    } catch (err) {
        box.innerHTML = `<div style="font-size:0.78rem; color:#fca5a5;">${esc(err.message)}</div>`;
    }
}

async function guardarEconomiaOla1Submit(e) {
    e.preventDefault();
    try {
        await apiPool(`/campanas/${campanaActivaId}/economia-ola1`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                visibilidad_campana: document.getElementById('o1-visibilidad').value,
                modo_facturacion_pool: document.getElementById('o1-modo-fiscal').value,
                regla_activacion_sena: document.getElementById('o1-regla-sena').value,
                porcentaje_sena: Number(document.getElementById('o1-pct-sena').value || 50),
                plazo_horas_subir_comprobante: Number(document.getElementById('o1-horas-sena').value || 48),
                precio_prod_anticipado_neto: Number(document.getElementById('o1-base-caja').value),
                alicuota_iva_producto: Number(document.getElementById('o1-iva').value),
                comision_porcentaje: Number(document.getElementById('o1-com-pct').value),
                comision_minima_por_caja: Number(document.getElementById('o1-com-min').value || 0),
                cupo_minimo_cajas: Number(document.getElementById('o1-cupo-min').value),
                cupo_maximo_cajas: document.getElementById('o1-cupo-max').value ? Number(document.getElementById('o1-cupo-max').value) : null,
                habilitar_escalon_anticipo: document.getElementById('o1-hab-ant').checked,
                habilitar_escalon_sena: document.getElementById('o1-hab-sena').checked,
                habilitar_escalon_arribo: document.getElementById('o1-hab-arr').checked,
                preventa_primeras_cajas_cupo: Number(document.getElementById('o1-prev-cupo').value || 0),
                preventa_primeras_cajas_descuento_pct: Number(document.getElementById('o1-prev-dto').value || 0),
                escala_volumen_json: escalaVolumenDraft,
                usar_escala_comision_lamda: Boolean(document.getElementById('o1-usar-escala-lamda')?.checked),
                escala_comision_lamda_json: escalaComisionLamdaDraft,
                atencion_prod_anticipado_pct: Number(document.getElementById('o1-prod-ant-pct')?.value || 0),
                atencion_prod_volumen_json: atencionProdVolDraft,
                flete_total_neto: Number(document.getElementById('pp-flete-neto-hidden').value || 0)
            })
        });
        Swal.fire({ icon: 'success', title: 'Configuración Ola 1 guardada', timer: 1600, showConfirmButton: false });
        await seleccionarCampana(campanaActivaId);
    } catch (err) {
        Swal.fire('Error guardando configuración', err.message, 'error');
    }
}

async function recalcularPreviewPrecioPlano() {
    return ejecutarSimulacionOla1();
}

async function guardarPrecioPlanoSubmit(e) {
    return guardarEconomiaOla1Submit(e);
}

async function aprobarCotizacion(cotId) {
    try {
        await apiPool(`/campanas/${campanaActivaId}/cotizaciones/${cotId}/aprobar`, { method: 'POST' });
        await seleccionarCampana(campanaActivaId);
    } catch (err) {
        Swal.fire('Error', err.message, 'error');
    }
}

async function publicarYCongelar() {
    const conf = await Swal.fire({
        title: '¿Publicar y Congelar Snapshot?',
        text: 'Una vez publicada la ronda, el precio, fotos y especificaciones quedan inmutables.',
        icon: 'question',
        showCancelButton: true,
        confirmButtonText: 'Publicar ahora'
    });
    if (!conf.isConfirmed) return;
    try {
        await apiPool(`/campanas/${campanaActivaId}/publicar`, { method: 'POST' });
        Swal.fire('¡Campaña Publicada!', 'Snapshot congelado y listo para recibir reservas.', 'success');
        await recargarTodo();
    } catch (err) {
        Swal.fire('No se pudo publicar', err.message, 'error');
    }
}

async function cerrarRondaAnticipada() {
    const conf = await Swal.fire({
        title: '¿Cerrar ronda y pasar a cobro?',
        text: 'Se habilitarán los datos bancarios del productor a los compradores para que transfieran y suban comprobantes.',
        icon: 'question',
        showCancelButton: true,
        confirmButtonText: 'Pasar a cobro'
    });
    if (!conf.isConfirmed) return;
    try {
        await apiPool(`/campanas/${campanaActivaId}/cerrar-a-cobro`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
        await recargarTodo();
    } catch (err) {
        Swal.fire('Error', err.message, 'error');
    }
}

async function cerrarRondaExcepcional() {
    const { value: motivo } = await Swal.fire({
        title: 'Cierre excepcional sin cupo mínimo',
        input: 'text',
        inputLabel: 'Motivo acordado con el productor',
        inputPlaceholder: 'Ej: Productor acepta despachar con 8 cajas',
        showCancelButton: true
    });
    if (!motivo) return;
    try {
        await apiPool(`/campanas/${campanaActivaId}/cerrar-a-cobro`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ motivo_excepcion: motivo })
        });
        await recargarTodo();
    } catch (err) {
        Swal.fire('Error', err.message, 'error');
    }
}

async function prorrogarCampanaPrompt() {
    const c = detalleActual.campana;
    const defaultDate = new Date(Date.now() + 3 * 86400000).toISOString().slice(0, 10);
    const { value: form } = await Swal.fire({
        title: '📅 Prorrogar Fecha de Corte',
        width: 520,
        html: `
            <div style="text-align:left; font-size:0.84rem;">
                <label style="font-weight:700; display:block; margin-bottom:4px;">Nueva fecha de corte</label>
                <input id="sw-prorr-fecha" type="date" class="pm-input" value="${defaultDate}" style="margin-bottom:8px;">
                <label style="font-weight:700; display:block; margin-bottom:4px;">Motivo de la prórroga</label>
                <input id="sw-prorr-motivo" type="text" class="pm-input" placeholder="Ej: Extensión 72 hs para completar últimas 3 cajas" style="margin-bottom:10px;">
                <div style="background:#f8fafc; border:1px solid #e2e8f0; border-radius:8px; padding:10px;">
                    <label style="font-weight:700; display:flex; align-items:center; gap:6px; margin-bottom:6px;">
                        <input type="checkbox" id="sw-prorr-noti" checked> Avisar a reservantes vía backend LAMDA
                    </label>
                    <div style="display:flex; gap:12px; margin-bottom:6px; font-size:0.78rem;">
                        <label><input type="checkbox" id="sw-prorr-wa" checked> WhatsApp (:3004)</label>
                        <label><input type="checkbox" id="sw-prorr-em" checked> Email SMTP</label>
                    </div>
                    <textarea id="sw-prorr-msg" rows="3" class="pm-textarea" placeholder="Mensaje opcional">Hola! Extendimos la fecha de corte de "${esc(c.titulo_comercial)}" (${esc(c.codigo)}) hasta el ${new Date(defaultDate + 'T12:00:00').toLocaleDateString('es-AR')}. Tu reserva sigue activa sin cambios.</textarea>
                </div>
            </div>
        `,
        showCancelButton: true,
        confirmButtonText: 'Confirmar Prórroga',
        preConfirm: () => ({
            nueva_fecha_corte: document.getElementById('sw-prorr-fecha').value,
            motivo: document.getElementById('sw-prorr-motivo').value,
            notificar_reservantes: document.getElementById('sw-prorr-noti').checked,
            canales: {
                whatsapp: document.getElementById('sw-prorr-wa').checked,
                email: document.getElementById('sw-prorr-em').checked
            },
            mensaje_personalizado: document.getElementById('sw-prorr-msg').value.trim()
        })
    });
    if (!form || !form.nueva_fecha_corte) return;
    try {
        const res = await apiPool(`/campanas/${campanaActivaId}/prorrogar`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                nueva_fecha_corte: `${form.nueva_fecha_corte}T23:59:00-03:00`,
                motivo: form.motivo,
                notificar_reservantes: form.notificar_reservantes,
                canales: form.canales,
                mensaje_personalizado: form.mensaje_personalizado
            })
        });
        const waInfo = res.aviso_omnicanal?.whatsapp ? (res.aviso_omnicanal.whatsapp.success ? ' · Aviso WA OK' : '') : '';
        Swal.fire('Prórroga aplicada', `Nueva fecha de corte guardada${waInfo}.`, 'success');
        await recargarTodo();
    } catch (err) {
        Swal.fire('Error', err.message, 'error');
    }
}

async function cancelarCampanaSinCupo() {
    const c = detalleActual.campana;
    const { value: form } = await Swal.fire({
        title: '🛑 Cancelar Campaña sin Cupo',
        width: 520,
        html: `
            <div style="text-align:left; font-size:0.84rem;">
                <label style="font-weight:700; display:block; margin-bottom:4px;">Motivo del cierre sin cupo</label>
                <input id="sw-can-motivo" type="text" class="pm-input" value="No se alcanzó el cupo mínimo al vencimiento del corte" style="margin-bottom:10px;">
                <div style="background:#fef2f2; border:1px solid #fecaca; border-radius:8px; padding:10px;">
                    <label style="font-weight:700; display:flex; align-items:center; gap:6px; margin-bottom:6px; color:#991b1b;">
                        <input type="checkbox" id="sw-can-noti" checked> Notificar anulación sin cargo a reservantes
                    </label>
                    <div style="display:flex; gap:12px; margin-bottom:6px; font-size:0.78rem;">
                        <label><input type="checkbox" id="sw-can-wa" checked> WhatsApp (:3004)</label>
                        <label><input type="checkbox" id="sw-can-em" checked> Email SMTP</label>
                    </div>
                    <textarea id="sw-can-msg" rows="3" class="pm-textarea">Hola! La ronda del Pool Mayorista "${esc(c.titulo_comercial)}" (${esc(c.codigo)}) cerró sin alcanzar el cupo mínimo. Tu reserva quedó anulada sin ningún compromiso de pago.</textarea>
                </div>
            </div>
        `,
        showCancelButton: true,
        confirmButtonText: 'Confirmar Cancelación Limpia',
        confirmButtonColor: '#dc2626',
        preConfirm: () => {
            const motivo = document.getElementById('sw-can-motivo').value.trim();
            if (!motivo) {
                Swal.showValidationMessage('Ingresá un motivo');
                return false;
            }
            return {
                motivo,
                tipo: 'CANCELADA_SIN_CUPO',
                notificar_reservantes: document.getElementById('sw-can-noti').checked,
                canales: {
                    whatsapp: document.getElementById('sw-can-wa').checked,
                    email: document.getElementById('sw-can-em').checked
                },
                mensaje_personalizado: document.getElementById('sw-can-msg').value.trim()
            };
        }
    });
    if (!form) return;
    try {
        await apiPool(`/campanas/${campanaActivaId}/cancelar`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(form)
        });
        Swal.fire('Campaña cancelada', 'Se anularon reservas activas sin cargo y se registraron auditorías.', 'success');
        await recargarTodo();
    } catch (err) {
        Swal.fire('Error', err.message, 'error');
    }
}

// ---------------------------------------------------------------------------
// TAB 2: ORDENES, LIBERACION ASISTIDA Y ENTREGA MVP
// ---------------------------------------------------------------------------

function renderMapaPalletEjecutivoTorre(c, ordenes) {
    const cupoMin = Math.max(1, Number(c.cupo_minimo_cajas || 1));
    const resv = Math.max(0, Number(c.cajas_reservadas_activas || 0));
    const absorcion = Math.max(0, Number(c.cajas_garantizadas_absorcion_lamda || 0));
    const totalSlots = Math.max(cupoMin, Number(c.cupo_maximo_cajas || cupoMin || 10), resv + absorcion);
    const activas = (ordenes || []).filter(o => !String(o.estado || '').startsWith('CANCELADA')).slice().sort((a, b) => Number(a.id || 0) - Number(b.id || 0));

    const slots = [];
    const counts = { ok: 0, pre: 0, cuit: 0, lamda: 0, libre: 0 };
    for (const o of activas) {
        const qty = Math.max(1, Number(o.cantidad_cajas || 1));
        const hitos = o.hitos_pago || [];
        const hInit = hitos.find(h => h.tipo_hito === 'SENA' || h.tipo_hito === 'ANTICIPADO_100');
        const esOk = Boolean(o.liberado_para_despacho)
            || (hInit && ['ACREDITADO', 'CTA_CTE_AUTORIZADA'].includes(hInit.estado))
            || ['PAGO_LIBERADO', 'PAGO_TOTAL_ACREDITADO', 'SENA_ACREDITADA_PENDIENTE_SALDO', 'ENTREGADA'].includes(o.estado);
        const esPre = !esOk && (hitos.some(h => ['PREAUDITADO_LAMDA', 'COMPROBANTE_SUBIDO'].includes(h.estado)) || o.estado === 'COMPROBANTE_EN_REVISION');
        const cls = esOk ? 'ok' : (esPre ? 'pre' : 'cuit');
        const estLbl = esOk ? 'Seña/Pago OK' : (esPre ? 'Pre-auditada / Comprobante' : 'Reserva firme c/ CUIT');
        const rz = String(o.comprador_razon_social || '').trim();
        const nf = String(o.comprador_nombre_fantasia || '').trim();
        const nom = rz && nf && rz.toLowerCase() !== nf.toLowerCase() ? `${rz} (${nf})` : (rz || nf || 'Comprador');
        for (let i = 0; i < qty; i++) {
            counts[cls]++;
            slots.push({
                idx: slots.length + 1,
                cls,
                tag: esOk ? 'OK' : (esPre ? 'PRE' : 'CUIT'),
                tip: `Caja #${slots.length + 1} · ${o.codigo_orden} · ${nom} (CUIT ${o.comprador_cuit || '-'}) · ${estLbl}`
            });
        }
    }
    for (let i = 0; i < absorcion; i++) {
        counts.lamda++;
        slots.push({
            idx: slots.length + 1,
            cls: 'lamda',
            tag: 'LAM',
            tip: `Caja #${slots.length + 1} · Absorción garantizada LAMDA (0% comisión)`
        });
    }
    while (slots.length < totalSlots) {
        counts.libre++;
        slots.push({
            idx: slots.length + 1,
            cls: 'libre',
            tag: 'Libre',
            tip: `Caja #${slots.length + 1} · Disponible`
        });
    }

    const isMosaic = totalSlots > 40;
    const showGoal = cupoMin > 1 && cupoMin < totalSlots;
    return `
        <div class="pm-pallet-box">
            <div class="pm-pallet-head">
                <div><strong>Mapa 2D del Pallet (${resv}/${totalSlots} cajas)</strong>${cupoMin > 1 ? ` · <span style="color:#6d28d9;font-weight:700;">Meta mín.: #${cupoMin}</span>` : ''}</div>
                <div class="pm-pallet-legend">
                    <span style="color:#047857;">🟢 OK (${counts.ok})</span>
                    <span style="color:#6d28d9;">🟣 Pre-aud. (${counts.pre})</span>
                    <span style="color:#b45309;">🟡 CUIT (${counts.cuit})</span>
                    ${counts.lamda > 0 ? `<span style="color:#1d4ed8;">🛡️ LAMDA (${counts.lamda})</span>` : ''}
                    <span style="color:#64748b;">⚪ Libre (${counts.libre})</span>
                </div>
            </div>
            <div class="${isMosaic ? 'pm-pallet-mosaic' : 'pm-pallet-grid'}">
                ${slots.map(s => {
                    const isGoal = showGoal && s.idx === cupoMin;
                    return `<div class="pm-pallet-cell is-${s.cls}${isGoal ? ' is-min-goal' : ''}" title="${esc(s.tip)}">
                        <span>#${s.idx}</span>
                        ${!isMosaic ? `<span style="font-size:0.58rem;opacity:0.85;">${s.tag}</span>` : ''}
                        ${isGoal && !isMosaic ? `<span class="pm-pallet-goal-tag">Mín</span>` : ''}
                    </div>`;
                }).join('')}
            </div>
        </div>
    `;
}

function renderTabOrdenes() {
    const c = detalleActual?.campana || {};
    const ordenes = detalleActual.ordenes || [];
    const wrap = document.getElementById('ordenes-tabla-wrap');
    const barraGarantias = `
        <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px; background:#f8fafc; border:1px solid #cbd5e1; border-radius:10px; padding:10px; margin-bottom:10px;">
            <div style="font-size:0.8rem;">
                <strong>Garantía Simétrica del Lote:</strong> ${badgeEstadoHtml(c.estado)}
                · Cupo: <strong>${Number(c.cajas_reservadas_activas || 0)}/${Number(c.cupo_minimo_cajas || 1)} cj</strong>
                ${Number(c.cajas_garantizadas_absorcion_lamda || 0) > 0 ? `<span class="pm-badge pm-badge-piloto">Absorción LAMDA: ${c.cajas_garantizadas_absorcion_lamda} cj (0% com.)</span>` : ''}
                ${c.despacho_garantizado_autorizado_at ? `<span class="pm-badge pm-badge-ok">🟢 Luz Verde emitida: ${esc(fmtFechaCorta(c.despacho_garantizado_autorizado_at))}</span>` : ''}
            </div>
            <div style="display:flex; gap:6px; flex-wrap:wrap;">
                <button type="button" class="pm-btn pm-btn-sm pm-btn-piloto" onclick="abrirModalActivarVentanaSenas()">🛡️ Activar Ventana de Señas / Absorción LAMDA</button>
                <button type="button" class="pm-btn pm-btn-sm pm-btn-ok" onclick="autorizarDespachoGarantizadoPrompt()">🟢 Autorizar Despacho Garantizado</button>
            </div>
        </div>
    `;
    const mapaPalletHtml = renderMapaPalletEjecutivoTorre(c, ordenes);
    if (ordenes.length === 0) {
        wrap.innerHTML = `${barraGarantias}${mapaPalletHtml}<p style="color:var(--muted);">Todavía no hay reservas registradas en esta campaña.</p>`;
        return;
    }

    wrap.innerHTML = `${barraGarantias}${mapaPalletHtml}
        <table class="pm-table">
            <thead>
                <tr>
                    <th>Orden</th>
                    <th>Comprador / Entrega</th>
                    <th>Volumen / Total / Fiscal</th>
                    <th>Estado & Hitos (Pre-Auditoría)</th>
                    <th>Comprobante & Liberación</th>
                    <th>QC / Entrega</th>
                    <th>Acciones</th>
                </tr>
            </thead>
            <tbody>
                ${ordenes.map(o => {
                    const candadoOk = Boolean(o.liberado_para_despacho);
                    const aprobPend = Math.max(0, Number(o.cajas_aprobadas_qc || 0) - Number(o.cajas_entregadas || 0));
                    const puedeEntregar = candadoOk && aprobPend > 0;
                    const hitosHtml = (o.hitos_pago || []).map(h => `
                        <div style="font-size:0.71rem; margin-top:4px; padding:4px 6px; background:#f8fafc; border:1px solid #e2e8f0; border-radius:6px;">
                            <div><b>${esc(h.tipo_hito)}</b> (${fmtArs(h.monto_final)}) · ${badgeEstadoHtml(h.estado)}</div>
                            ${h.comprobante_archivo_uid ? `<a href="/api/public/pool/media/${esc(h.comprobante_archivo_uid)}" target="_blank" style="font-size:0.69rem;">🧾 Comprobante</a>` : ''}
                            ${['COMPROBANTE_SUBIDO', 'EXIGIBLE', 'RECHAZADO'].includes(h.estado)
                                ? `<button type="button" class="pm-btn pm-btn-sm pm-btn-piloto" style="padding:1px 6px; font-size:0.68rem; margin-left:4px;" onclick="preauditarHitoLamdaPrompt(${h.id}, '${esc(o.codigo_orden)}', '${esc(h.tipo_hito)}')">✅ Pre-Auditar LAMDA</button>`
                                : (h.preauditado_lamda ? `<span style="color:#059669; font-weight:700;"> · Pre-aud. OK</span>` : '')}
                        </div>
                    `).join('');
                    const rzOrd = String(o.comprador_razon_social || '').trim();
                    const nfOrd = String(o.comprador_nombre_fantasia || '').trim();
                    const nomOrdFiscal = rzOrd && nfOrd && rzOrd.toLowerCase() !== nfOrd.toLowerCase()
                        ? `${esc(rzOrd)} <span style="font-weight:500;color:var(--muted);">(${esc(nfOrd)})</span>`
                        : esc(rzOrd || nfOrd || 'Comprador');
                    const pendienteAltaBunker = !o.bunker_cliente_id && !String(o.estado || '').startsWith('CANCELADA');
                    const puedeEntregarFinal = candadoOk && aprobPend > 0 && Boolean(o.bunker_cliente_id);
                    const esModoB = o.modo_facturacion_aplicado === 'MODO_B_DESDOBLADA_PRODUCTOR_LAMDA';
                    return `
                        <tr>
                            <td>
                                <strong>${esc(o.codigo_orden)}</strong>
                                <div style="font-size:0.72rem;color:var(--muted);">${esc(o.tipo_comprador)}</div>
                                ${pendienteAltaBunker ? `<div style="margin-top:3px;"><span class="pm-badge pm-badge-warn" style="font-size:0.65rem;">🆕 Pendiente Alta Búnker</span></div>` : ''}
                            </td>
                            <td>
                                <strong>${nomOrdFiscal}</strong>
                                <div style="font-size:0.74rem;color:var(--muted);">CUIT ${esc(o.comprador_cuit)} · ${esc(o.entrega_direccion)} (${esc(o.entrega_localidad)})</div>
                            </td>
                            <td>
                                <strong>${o.cantidad_cajas} caja(s)</strong> (${Number(o.kilos_totales)} kg)
                                <div style="font-size:0.78rem; font-weight:700;">${fmtArs(o.total_final)}</div>
                                ${Number(o.ahorro_beneficios_total || 0) > 0 ? `<div style="font-size:0.69rem; color:#059669;">Ahorro benef.: -${fmtArs(o.ahorro_beneficios_total)}</div>` : ''}
                                ${esModoB
                                    ? `<div style="font-size:0.68rem; color:#475569;">Modo B: Prod ${fmtArs(o.monto_facturable_productor_final)} · LAMDA ${fmtArs(o.monto_facturable_lamda_final)}</div>
                                       ${o.factura_lamda_comprador_id ? `<div style="font-size:0.68rem; color:#059669; font-weight:700;">🧾 Borrador Modo B #${esc(o.factura_lamda_comprador_id)}</div>` : ''}`
                                    : `<div style="font-size:0.68rem; color:#475569;">Modo A: Prod ${fmtArs(o.monto_facturable_productor_final || o.total_final)}</div>`}
                            </td>
                            <td>
                                ${badgeEstadoHtml(o.estado)}
                                <div style="font-size:0.71rem; color:var(--muted); margin-top:3px;">${esc(o.modalidad_pago || 'PAGO_ANTICIPADO_TOTAL')}</div>
                                ${hitosHtml}
                            </td>
                            <td>
                                ${candadoOk
                                    ? `<span class="pm-badge pm-badge-ok">🔓 Liberada (${esc(o.liberado_por_actor || 'PRODUCTOR')})</span>`
                                    : `<span class="pm-badge pm-badge-danger">🔒 Bloqueada sin liberación</span>`}
                                ${o.comprobante_archivo_uid ? `<div style="margin-top:4px;"><a class="pm-btn pm-btn-sm" href="/api/public/pool/media/${esc(o.comprobante_archivo_uid)}" target="_blank">🧾 Ver comprobante</a></div>` : ''}
                                ${o.liberado_motivo ? `<div style="font-size:0.72rem;color:var(--muted);margin-top:2px;">${esc(o.liberado_motivo)}</div>` : ''}
                            </td>
                            <td>
                                <div>Aprob: <strong>${o.cajas_aprobadas_qc}</strong> · Cuar: <strong>${o.cajas_cuarentena_qc}</strong> · Entreg: <strong>${o.cajas_entregadas}</strong></div>
                            </td>
                            <td style="display:flex; flex-direction:column; gap:5px;">
                                ${pendienteAltaBunker ? `<button type="button" class="pm-btn pm-btn-sm pm-btn-piloto" onclick="formalizarOrdenBunkerPrompt(${o.id}, '${esc(o.codigo_orden)}', '${esc(o.comprador_razon_social || '')}', '${esc(o.comprador_cuit || '')}')">⚡ Formalizar en Búnker (1 clic)</button>` : ''}
                                ${esModoB && !o.estado.startsWith('CANCELADA') && !o.factura_lamda_comprador_id
                                    ? `<button type="button" class="pm-btn pm-btn-sm" ${o.bunker_cliente_id ? '' : 'disabled title="Formalizá primero al cliente en Búnker"'} onclick="generarFacturaModoBPrompt(${o.id}, '${esc(o.codigo_orden)}')">🧾 Factura LAMDA (Modo B)</button>`
                                    : ''}
                                ${o.bunker_cliente_id ? `<button type="button" class="pm-btn pm-btn-sm" onclick="abrirModalOmnicanalClienteOrden(${o.bunker_cliente_id}, '${esc(o.codigo_orden)}', '${esc(o.comprador_razon_social || '')}')">📩 Avisar Cliente</button>` : ''}
                                ${(!candadoOk && !o.estado.startsWith('CANCELADA'))
                                    ? `<button type="button" class="pm-btn pm-btn-sm pm-btn-warn" onclick="abrirModalLiberarAsistido(${o.id}, '${esc(o.codigo_orden)}')">🔓 Liberación Asistida LAMDA</button>
                                       <button type="button" class="pm-btn pm-btn-sm pm-btn-danger" onclick="abrirModalCancelarFaltaPago(${o.id}, '${esc(o.codigo_orden)}', ${Number(o.cantidad_cajas || 0)})">❌ Caer por Falta de Pago</button>`
                                    : ''}
                                <button type="button" class="pm-btn pm-btn-sm pm-btn-ok" ${puedeEntregarFinal ? '' : 'disabled'} ${pendienteAltaBunker ? 'title="Requiere formalizar alta en Búnker (1 clic) antes del reparto"' : ''} onclick="confirmarEntregaMvpModal(${o.id}, ${aprobPend}, '${esc(o.codigo_orden)}')">
                                    🚚 Entregar (${aprobPend} disp.)
                                </button>
                            </td>
                        </tr>
                    `;
                }).join('')}
            </tbody>
        </table>
    `;
}

async function abrirModalActivarVentanaSenas() {
    const c = detalleActual?.campana;
    if (!c) return;
    const faltantes = Math.max(0, Number(c.cupo_minimo_cajas || 1) - Number(c.cajas_reservadas_activas || 0));
    const { value: form } = await Swal.fire({
        title: '🛡️ Activar Ventana de Señas',
        width: 500,
        html: `
            <div style="text-align:left; font-size:0.84rem;">
                <p style="margin-top:0;">Reservas actuales: <strong>${Number(c.cajas_reservadas_activas || 0)}/${Number(c.cupo_minimo_cajas || 1)}</strong> cajas.</p>
                ${faltantes > 0 ? `
                    <label style="display:flex; gap:6px; align-items:center; background:#f3e8ff; border:1px solid #d8b4fe; padding:8px; border-radius:8px; margin-bottom:8px;">
                        <input type="checkbox" id="sw-abs-chk" checked>
                        <span>Absorber <strong>${faltantes} caja(s)</strong> faltantes como stock propio LAMDA (0% comisión) para habilitar señas ya</span>
                    </label>
                ` : '<input type="hidden" id="sw-abs-chk" value="">'}
                <label style="font-weight:700; display:block; margin-bottom:4px;">Nota operativa (opcional)</label>
                <input id="sw-abs-nota" class="pm-input" placeholder="Ej: Cupo confirmado, se habilitan 48 hs para señas">
            </div>
        `,
        showCancelButton: true,
        confirmButtonText: 'Abrir Ventana de Señas',
        preConfirm: () => {
            const chk = document.getElementById('sw-abs-chk');
            return {
                absorber_cajas_faltantes: Boolean(chk && chk.type === 'checkbox' && chk.checked),
                nota: document.getElementById('sw-abs-nota').value.trim()
            };
        }
    });
    if (!form) return;
    try {
        const res = await apiPool(`/campanas/${campanaActivaId}/activar-ventana-senas`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(form)
        });
        Swal.fire('Ventana de señas habilitada', `Se desbloquearon ${res.data?.hitos_desbloqueados || 0} hito(s).`, 'success');
        await recargarTodo();
    } catch (err) {
        Swal.fire('No se pudo activar', err.message, 'error');
    }
}

async function preauditarHitoLamdaPrompt(hitoId, codigoOrden, tipoHito) {
    const { value: form } = await Swal.fire({
        title: `✅ Pre-Auditar ${tipoHito} · ${codigoOrden}`,
        html: `
            <div style="text-align:left; font-size:0.84rem;">
                <p style="margin-top:0; color:#475569;">Al pre-auditar, el comprobante aparece en la planilla consolidada del productor para aprobación en 1 clic.</p>
                <label style="font-weight:700; display:block; margin-bottom:4px;">Nota de auditoría</label>
                <input id="sw-pa-nota" class="pm-input" value="Monto, CUIT y referencia verificados por LAMDA" style="margin-bottom:8px;">
                <label style="display:flex; gap:6px; align-items:center;">
                    <input type="checkbox" id="sw-pa-dir"> Marcar directamente como ACREDITADO (si el productor ya confirmó por otra vía)
                </label>
            </div>
        `,
        showCancelButton: true,
        confirmButtonText: 'Confirmar Pre-Auditoría',
        preConfirm: () => ({
            nota: document.getElementById('sw-pa-nota').value.trim(),
            acreditar_directo: document.getElementById('sw-pa-dir').checked
        })
    });
    if (!form) return;
    try {
        await apiPool(`/hitos/${hitoId}/preauditar`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(form)
        });
        Swal.fire('Pre-auditoría registrada', '', 'success');
        await seleccionarCampana(campanaActivaId);
    } catch (err) {
        Swal.fire('Error', err.message, 'error');
    }
}

async function autorizarDespachoGarantizadoPrompt() {
    const c = detalleActual?.campana || {};
    const fechaSug = c.fecha_salida_comprometida ? String(c.fecha_salida_comprometida).slice(0, 10) : new Date(Date.now() + 2 * 86400000).toISOString().slice(0, 10);
    const { value: form, isConfirmed } = await Swal.fire({
        title: '🟢 Emitir Luz Verde · Despacho Garantizado',
        html: `
            <p style="font-size:0.8rem;color:#475569;text-align:left;margin-top:0;">
                Se verificará que el 100% de las señas estén pre-auditadas o acreditadas y se sellará la fecha/franja confirmada de retiro visible para Productor, Transporte y Depósito.
            </p>
            <div style="text-align:left;display:grid;gap:8px;font-size:0.82rem;">
                <label>Fecha confirmada de retiro
                    <input id="lv-fecha" type="date" class="pm-input" value="${esc(fechaSug)}">
                </label>
                <label>Franja horaria de retiro
                    <input id="lv-franja" type="text" class="pm-input" value="${esc(c.franja_retiro_confirmada || '08:00 a 15:00 hs')}" placeholder="Ej: 08:00 a 15:00 hs">
                </label>
                <label>Nota operativa (opcional)
                    <input id="lv-nota" type="text" class="pm-input" placeholder="Ej: 100% señas verificadas, coordinar retiro Mostto">
                </label>
            </div>
        `,
        showCancelButton: true,
        confirmButtonText: 'Emitir Luz Verde',
        confirmButtonColor: '#059669',
        preConfirm: () => ({
            fecha_retiro_confirmada: document.getElementById('lv-fecha').value || null,
            franja_retiro_confirmada: document.getElementById('lv-franja').value || '',
            nota: document.getElementById('lv-nota').value || ''
        })
    });
    if (!isConfirmed || !form) return;
    try {
        await apiPool(`/campanas/${campanaActivaId}/autorizar-despacho-garantizado`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(form)
        });
        Swal.fire('Luz Verde emitida', 'El productor ya tiene autorizado el despacho garantizado con fecha de retiro sellada.', 'success');
        await recargarTodo();
    } catch (err) {
        Swal.fire('Bloqueado', err.message, 'error');
    }
}

async function abrirModalOmnicanalClienteOrden(bunkerClienteId, codigoOrden, razonSocial) {
    const c = detalleActual?.campana || {};
    await abrirModalOmnicanalPool({
        titulo: `📩 Aviso a ${razonSocial || 'Cliente'} (${codigoOrden})`,
        urlEnlace: window.location.origin,
        bunkerClienteId,
        asuntoDefault: `Pool Mayorista LAMDA · Actualización orden ${codigoOrden}`,
        mensajeDefault: `Hola ${razonSocial || ''}! Te escribimos por tu reserva ${codigoOrden} en el Pool "${c.titulo_comercial || ''}".`,
        contextoActor: 'CLIENTE_B2B'
    });
}

async function abrirModalLiberarAsistido(ordenId, codigoOrden) {
    const { value: form } = await Swal.fire({
        title: `🔓 Liberación Asistida · ${codigoOrden}`,
        html: `
            <p style="font-size:0.82rem;color:#64748b;text-align:left;margin-top:0;">
                Solo usar si el productor confirmó acreditación por otra vía (WhatsApp/llamada). Queda auditado como <b>LAMDA_ASISTIDO</b>.
            </p>
            <div style="text-align:left;margin-bottom:8px;">
                <label style="font-size:0.78rem;font-weight:700;">Tipo de confirmación</label>
                <select id="sw-lib-tipo" class="swal2-select" style="width:100%;margin:4px 0 0;">
                    <option value="PAGO_ACREDITADO">Pago acreditado confirmado por productor</option>
                    <option value="CUENTA_CORRIENTE_PRODUCTOR">Cuenta corriente autorizada por productor</option>
                </select>
            </div>
            <div style="text-align:left;margin-bottom:8px;">
                <label style="font-size:0.78rem;font-weight:700;">Motivo obligatorio (mín. 8 caracteres)</label>
                <textarea id="sw-lib-motivo" class="swal2-textarea" style="width:100%;margin:4px 0 0;" placeholder="Ej: Productor confirmó transferencia por WhatsApp a las 14:20"></textarea>
            </div>
            <div style="text-align:left;">
                <label style="font-size:0.78rem;font-weight:700;">Adjunto respaldo opcional (captura / PDF)</label>
                <input id="sw-lib-file" type="file" accept="image/*,application/pdf" style="width:100%;margin-top:4px;">
            </div>
        `,
        showCancelButton: true,
        confirmButtonText: 'Confirmar Liberación Asistida',
        preConfirm: () => {
            const motivo = document.getElementById('sw-lib-motivo').value.trim();
            if (motivo.length < 8) {
                Swal.showValidationMessage('Ingresá un motivo detallado de al menos 8 caracteres.');
                return false;
            }
            return {
                tipo: document.getElementById('sw-lib-tipo').value,
                motivo,
                file: document.getElementById('sw-lib-file').files[0] || null
            };
        }
    });
    if (!form) return;

    try {
        const fd = new FormData();
        fd.append('tipo_confirmacion', form.tipo);
        fd.append('motivo', form.motivo);
        if (form.file) fd.append('archivo', form.file);
        await apiPool(`/ordenes/${ordenId}/liberar-asistido`, { method: 'POST', body: fd });
        Swal.fire('Orden liberada', 'Se registró la liberación asistida en el Event Log.', 'success');
        await seleccionarCampana(campanaActivaId);
    } catch (err) {
        Swal.fire('Error', err.message, 'error');
    }
}

async function abrirModalCancelarFaltaPago(ordenId, codigoOrden, cantidadCajas) {
    const c = detalleActual.campana;
    const puedeReabrir = c.estado === 'CONFIRMADA_EN_COBRO';
    const { value: form } = await Swal.fire({
        title: `❌ Caer Reserva por Falta de Pago · ${codigoOrden}`,
        width: 500,
        html: `
            <div style="text-align:left; font-size:0.84rem;">
                <p style="color:#64748b; margin-top:0;">
                    Libera las <strong>${cantidadCajas} caja(s)</strong> de esta orden no acreditada antes del despacho.
                </p>
                <label style="font-weight:700; display:block; margin-bottom:4px;">Motivo obligatorio (mín. 5 caracteres)</label>
                <input id="sw-fp-motivo" type="text" class="pm-input" value="Vencido plazo de transferencia sin acreditación" style="margin-bottom:10px;">
                ${puedeReabrir ? `
                    <label style="display:flex; align-items:center; gap:6px; font-weight:700; color:#4f46e5;">
                        <input type="checkbox" id="sw-fp-reabrir" checked> Reabrir cupo de la ronda para reasignar estas ${cantidadCajas} caja(s)
                    </label>
                ` : '<input type="hidden" id="sw-fp-reabrir" value="">'}
            </div>
        `,
        showCancelButton: true,
        confirmButtonText: 'Confirmar Baja por Falta de Pago',
        confirmButtonColor: '#dc2626',
        preConfirm: () => {
            const motivo = document.getElementById('sw-fp-motivo').value.trim();
            if (motivo.length < 5) {
                Swal.showValidationMessage('Ingresá un motivo de al menos 5 caracteres.');
                return false;
            }
            const reabEl = document.getElementById('sw-fp-reabrir');
            return {
                motivo,
                reabrir_cupo: Boolean(reabEl && reabEl.type === 'checkbox' && reabEl.checked)
            };
        }
    });
    if (!form) return;
    try {
        await apiPool(`/ordenes/${ordenId}/cancelar-falta-pago`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(form)
        });
        Swal.fire('Orden cancelada', `Se liberaron ${cantidadCajas} caja(s) en el cupo del pool.`, 'success');
        await recargarTodo();
    } catch (err) {
        Swal.fire('No se pudo cancelar', err.message, 'error');
    }
}

async function confirmarEntregaMvpModal(ordenId, maxCajas, codigoOrden) {
    const { value: form } = await Swal.fire({
        title: `🚚 Confirmar Entrega Local · ${codigoOrden}`,
        html: `
            <div style="text-align:left;">
                <label style="font-size:0.78rem;font-weight:700;">Cajas aprobadas a entregar (máx ${maxCajas})</label>
                <input id="sw-ent-qty" type="number" min="1" max="${maxCajas}" value="${maxCajas}" class="swal2-input" style="width:100%;margin:4px 0 8px;">
                <label style="font-size:0.78rem;font-weight:700;">Receptor en local</label>
                <input id="sw-ent-rec" type="text" class="swal2-input" placeholder="Nombre y apellido" style="width:100%;margin:4px 0 8px;">
                <label style="font-size:0.78rem;font-weight:700;">Observaciones</label>
                <input id="sw-ent-obs" type="text" class="swal2-input" placeholder="Opcional" style="width:100%;margin:4px 0 0;">
            </div>
        `,
        showCancelButton: true,
        confirmButtonText: 'Registrar Entrega',
        preConfirm: () => ({
            cajas_a_entregar: Number(document.getElementById('sw-ent-qty').value),
            receptor_nombre: document.getElementById('sw-ent-rec').value.trim(),
            observaciones: document.getElementById('sw-ent-obs').value.trim()
        })
    });
    if (!form) return;
    try {
        await apiPool(`/ordenes/${ordenId}/confirmar-entrega-mvp`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(form)
        });
        Swal.fire('Entrega confirmada', 'El tracking del cliente se actualizó al Paso 7.', 'success');
        await seleccionarCampana(campanaActivaId);
    } catch (err) {
        Swal.fire('Bloqueado', err.message, 'error');
    }
}

// ---------------------------------------------------------------------------
// TAB 3: RECEPCION GALPON, QC PARCIAL Y ZEBRA 203 DPI
// ---------------------------------------------------------------------------

function renderTabDeposito() {
    const c = detalleActual.campana;
    const env = detalleActual.envio_troncal;
    const ordenes = (detalleActual.ordenes || []).filter(o => !o.estado.startsWith('CANCELADA'));

    document.getElementById('rec-cajas').value = env?.cajas_recibidas_deposito || c.cajas_reservadas_activas || c.cupo_minimo_cajas;
    if (env?.monto_flete_real_final) {
        document.getElementById('rec-flete-real').value = env.monto_flete_real_final;
    }

    document.getElementById('envio-troncal-resumen').innerHTML = env
        ? `Estado envío troncal: ${badgeEstadoHtml(env.estado)} · Guía: <strong>${esc(env.numero_guia_remito || 'Pendiente')}</strong> · Patente: ${esc(env.patente_vehiculo || '-')}`
        : `El envío troncal se habilita cuando la campaña pasa a cobro.`;

    const totAprob = ordenes.reduce((s, o) => s + Number(o.cajas_aprobadas_qc || 0), 0);
    const totCuar = ordenes.reduce((s, o) => s + Number(o.cajas_cuarentena_qc || 0), 0);
    const totEntr = ordenes.reduce((s, o) => s + Number(o.cajas_entregadas || 0), 0);
    document.getElementById('qc-resumen-box').innerHTML = `
        <div class="pm-kpis" style="grid-template-columns:repeat(3,1fr);">
            <div class="pm-kpi"><div class="pm-kpi-label">Aprobadas QC</div><div class="pm-kpi-val" style="color:var(--ok);">${totAprob}</div></div>
            <div class="pm-kpi"><div class="pm-kpi-label">Cuarentena</div><div class="pm-kpi-val" style="color:var(--danger);">${totCuar}</div></div>
            <div class="pm-kpi"><div class="pm-kpi-label">Entregadas</div><div class="pm-kpi-val">${totEntr}</div></div>
        </div>
    `;

    const remPanel = document.getElementById('remanente-compras-panel');
    if (remPanel) {
        const vendidasPool = ordenes.reduce((s, o) => s + Number(o.cantidad_cajas || 0), 0);
        const recibidasGalpon = Number(c.cajas_recibidas_lamda || env?.cajas_recibidas_deposito || 0);
        const sobrantesDet = Number(c.cajas_sobrantes_detectadas || Math.max(0, recibidasGalpon - vendidasPool));
        const rem = detalleActual.remanente_derivacion;
        remPanel.innerHTML = `
            <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:10px;">
                <div>
                    <h3 style="margin:0 0 4px;">Separación Pool vs. Sobrante para Compras LAMDA (0% comisión Pool)</h3>
                    <div style="font-size:0.82rem; color:var(--muted);">
                        Vendidas en Pool: <strong>${vendidasPool} cj</strong> ·
                        Recibidas en galpón: <strong>${recibidasGalpon} cj</strong> ·
                        Sobrante detectado: <strong style="color:${sobrantesDet > 0 ? '#b45309' : 'var(--ok)'};">${sobrantesDet} cj</strong>
                    </div>
                </div>
                <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
                    ${rem ? `
                        <span class="pm-badge ${rem.estado_puente === 'SIMULADO_LAB' ? 'pm-badge-warn' : 'pm-badge-ok'}">
                            ${esc(rem.estado_puente)} · ${esc(rem.codigo_derivacion)} (Pedido #${esc(rem.supabase_pedido_id)} / Rec #${esc(rem.supabase_recepcion_id)})
                        </span>
                    ` : (sobrantesDet > 0 ? `
                        <button type="button" class="pm-btn pm-btn-primary" onclick="derivarSobranteACompras()">
                            📦 Derivar ${sobrantesDet} caja(s) sobrantes a Compras LAMDA
                        </button>
                    ` : `<span class="pm-badge pm-badge-ok">Sin sobrante no vendido</span>`)}
                </div>
            </div>
        `;
    }

    const listEl = document.getElementById('qc-ordenes-list');
    if (ordenes.length === 0) {
        listEl.innerHTML = `<p style="color:var(--muted);">Sin órdenes activas.</p>`;
        return;
    }

    listEl.innerHTML = ordenes.map(o => {
        const cajas = o.cajas_rotulos || [];
        return `
            <div style="border:1px solid var(--border); border-radius:10px; padding:12px; margin-bottom:10px;">
                <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px; margin-bottom:8px;">
                    <div>
                        <strong>${esc(o.codigo_orden)}</strong> · ${esc(o.comprador_nombre_fantasia || o.comprador_razon_social)} (${o.cantidad_cajas} cajas)
                        ${badgeEstadoHtml(o.estado_calidad_deposito)}
                    </div>
                    <div style="display:flex; gap:6px; flex-wrap:wrap;">
                        <button type="button" class="pm-btn pm-btn-sm pm-btn-ok" onclick="aprobarTodasCajasOrden(${o.id}, ${o.cantidad_cajas})">✅ Aprobar todas</button>
                        <button type="button" class="pm-btn pm-btn-sm" ${cajas.length === 0 ? 'disabled' : ''} onclick="abrirModalZebraOrden(${o.id})">🏷️ Rótulos Zebra 203 dpi</button>
                        <a class="pm-btn pm-btn-sm" ${cajas.length === 0 ? 'style="pointer-events:none;opacity:0.45;"' : ''} href="/api/logistica/pool/ordenes/${o.id}/rotulos-pdf" target="_blank">📄 PDF Rótulos</a>
                    </div>
                </div>
                <div>
                    ${cajas.length === 0
                        ? `<span style="font-size:0.78rem; color:var(--muted);">Registrá la recepción física arriba para generar los códigos de caja individuales.</span>`
                        : cajas.map(cx => {
                            const cls = cx.estado_qc === 'APROBADA' ? 'is-aprobada' : (cx.estado_qc === 'CUARENTENA' ? 'is-cuarentena' : (cx.estado_qc === 'ENTREGADA' ? 'is-entregada' : ''));
                            return `
                                <span class="pm-caja-chip ${cls}">
                                    <span>${esc(cx.codigo_rotulo)} · <strong>${esc(cx.estado_qc)}</strong></span>
                                    ${cx.estado_qc !== 'ENTREGADA' ? `
                                        <button type="button" class="pm-btn pm-btn-sm" style="padding:2px 6px;" onclick="setQcCaja(${o.id}, ${cx.numero_caja_en_orden}, 'APROBADA')">✔</button>
                                        <button type="button" class="pm-btn pm-btn-sm pm-btn-danger" style="padding:2px 6px;" onclick="setQcCajaCuarentena(${o.id}, ${cx.numero_caja_en_orden})">✖</button>
                                    ` : ''}
                                </span>
                            `;
                        }).join('')}
                </div>
            </div>
        `;
    }).join('');
}

async function guardarRecepcionGalpon(e) {
    e.preventDefault();
    try {
        const fd = new FormData();
        fd.append('cajas_recibidas', document.getElementById('rec-cajas').value);
        const fReal = document.getElementById('rec-flete-real').value;
        if (fReal) fd.append('monto_flete_real_final', fReal);
        fd.append('observaciones', document.getElementById('rec-obs').value);
        const fileEl = document.getElementById('rec-foto');
        if (fileEl.files && fileEl.files[0]) fd.append('archivo', fileEl.files[0]);

        await apiPool(`/campanas/${campanaActivaId}/recepcion`, { method: 'POST', body: fd });
        Swal.fire('Recepción registrada', 'Se generaron los rótulos individuales de caja para QC e impresión Zebra.', 'success');
        await seleccionarCampana(campanaActivaId);
    } catch (err) {
        Swal.fire('Error', err.message, 'error');
    }
}

async function aprobarTodasCajasOrden(ordenId, total) {
    const cajas = Array.from({ length: total }, (_, i) => ({ numero_caja_en_orden: i + 1, estado_qc: 'APROBADA' }));
    try {
        await apiPool(`/ordenes/${ordenId}/qc-cajas`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ cajas })
        });
        await seleccionarCampana(campanaActivaId);
    } catch (err) {
        Swal.fire('Error', err.message, 'error');
    }
}

async function setQcCaja(ordenId, numCaja, estadoQc) {
    try {
        await apiPool(`/ordenes/${ordenId}/qc-cajas`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ cajas: [{ numero_caja_en_orden: numCaja, estado_qc: estadoQc }] })
        });
        await seleccionarCampana(campanaActivaId);
    } catch (err) {
        Swal.fire('Error', err.message, 'error');
    }
}

async function setQcCajaCuarentena(ordenId, numCaja) {
    const { value: motivo } = await Swal.fire({
        title: `Enviar Caja #${numCaja} a Cuarentena`,
        input: 'text',
        inputPlaceholder: 'Ej: Bolsa pinchada / pérdida de vacío / caja golpeada',
        showCancelButton: true
    });
    if (!motivo) return;
    try {
        await apiPool(`/ordenes/${ordenId}/qc-cajas`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ cajas: [{ numero_caja_en_orden: numCaja, estado_qc: 'CUARENTENA', motivo_cuarentena: motivo }] })
        });
        await seleccionarCampana(campanaActivaId);
    } catch (err) {
        Swal.fire('Error', err.message, 'error');
    }
}

async function abrirModalZebraOrden(ordenId) {
    try {
        const res = await apiPool(`/ordenes/${ordenId}/rotulos-zebra`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ solo_preview: true })
        });
        const d = res.data;
        const svgsHtml = (d.preview_filas || []).map(f => `<div style="margin-bottom:8px;">${f.svg}</div>`).join('');

        const conf = await Swal.fire({
            title: `🏷️ Rótulos Zebra 203 dpi · ${esc(d.codigo_orden)}`,
            width: 700,
            html: `
                <div style="font-size:0.82rem; color:#475569; margin-bottom:10px;">
                    ${d.total_etiquetas} etiqueta(s) en ${d.filas} fila(s) doble columna (50×25 mm · <code>^PW830^LL280</code>)
                </div>
                <div style="max-height:380px; overflow-y:auto; background:#f8fafc; padding:10px; border-radius:8px;">
                    ${svgsHtml}
                </div>
            `,
            showCancelButton: true,
            confirmButtonText: '🖨️ Enviar a Cola Zebra',
            cancelButtonText: 'Cerrar'
        });

        if (conf.isConfirmed) {
            const imp = await apiPool(`/ordenes/${ordenId}/rotulos-zebra`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ solo_preview: false })
            });
            Swal.fire('Despacho Zebra', `Estado: ${imp.data?.despacho_zebra?.mode || imp.data?.despacho_zebra?.status || 'ENCOLADO'} (Cola #${imp.data?.despacho_zebra?.queueId || '-'})`, 'success');
        }
    } catch (err) {
        Swal.fire('Error Zebra', err.message, 'error');
    }
}

// ---------------------------------------------------------------------------
// TAB 4: LIQUIDACION Y CONCILIACION FLETE REAL
// ---------------------------------------------------------------------------

function renderTabLiquidacion() {
    const el = document.getElementById('liquidacion-panel');
    const liq = detalleActual.liquidacion;
    const c = detalleActual.campana;
    const tieneFactura = Boolean(liq && liq.factura_lamda_id);
    el.innerHTML = `
        <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px; margin-bottom:12px;">
            <div>
                <h3 style="margin:0;">Liquidación de Comisión y Conciliación de Flete Real</h3>
                <div style="font-size:0.78rem; color:var(--muted);">
                    Pagador de flete configurado: <strong>${esc(c.pagador_flete)}</strong>
                    ${tieneFactura ? ` · <span class="pm-badge pm-badge-ok">🧾 Borrador ARCA #${esc(liq.factura_lamda_id)} (${esc(liq.estado)})</span>` : ''}
                </div>
            </div>
            <div style="display:flex; gap:8px; flex-wrap:wrap;">
                <button type="button" class="pm-btn pm-btn-primary" onclick="recalcularLiquidacion()">🧮 Calcular / Actualizar Liquidación</button>
                <a class="pm-btn" href="/api/logistica/pool/campanas/${c.id}/liquidacion/pdf" target="_blank">📄 Descargar PDF Resumen</a>
                ${tieneFactura
                    ? `<a class="pm-btn pm-btn-ok" href="/gw/3004/pages/facturas.html" target="_blank">🧾 Ver Borrador #${esc(liq.factura_lamda_id)} en Facturación</a>`
                    : `<button type="button" class="pm-btn pm-btn-ok" ${(!liq || Number(liq.comision_neta_lamda || 0) <= 0) ? 'disabled' : ''} onclick="generarFacturaComisionBorrador()">🧾 Generar Borrador Factura Comisión (ARCA)</button>`}
            </div>
        </div>
        ${!liq ? `<p style="color:var(--muted);">Hacé clic en "Calcular / Actualizar Liquidación" para proyectar comisión y conciliación de flete.</p>` : `
            <div class="pm-kpis" style="margin-bottom:14px;">
                <div class="pm-kpi"><div class="pm-kpi-label">Cajas Liquidadas</div><div class="pm-kpi-val">${liq.cajas_vendidas_liquidadas}</div><div class="pm-kpi-sub">Entregadas: ${liq.cajas_entregadas} · Cuar: ${liq.cajas_cuarentena_excluidas} · Sobrante 0%: ${liq.cajas_sobrantes_sin_comision || 0}</div></div>
                <div class="pm-kpi"><div class="pm-kpi-label">Flete Prorrateado Recaudado</div><div class="pm-kpi-val">${fmtArs(liq.flete_prorrateado_recaudado)}</div><div class="pm-kpi-sub">Cotizado: ${fmtArs(liq.monto_flete_cotizado_aprobado)}</div></div>
                <div class="pm-kpi"><div class="pm-kpi-label">Diferencia Flete (Rec. - Real)</div><div class="pm-kpi-val" style="color:${Number(liq.diferencia_flete) >= 0 ? 'var(--ok)' : 'var(--danger)'};">${fmtArs(liq.diferencia_flete)}</div><div class="pm-kpi-sub">Real guía: ${fmtArs(liq.monto_flete_real_final ?? liq.monto_flete_cotizado_aprobado)}</div></div>
                <div class="pm-kpi"><div class="pm-kpi-label">Total a Facturar al Productor</div><div class="pm-kpi-val" style="color:var(--brand);">${fmtArs(liq.total_a_facturar_productor)}</div><div class="pm-kpi-sub">Ant ${fmtArs(liq.comision_anticipado_total || 0)} · Seña ${fmtArs(liq.comision_sena_total || 0)} · Arr ${fmtArs(liq.comision_arribo_total || 0)}</div></div>
            </div>
            <form onsubmit="guardarConciliacionLiquidacion(event)" class="pm-form-grid">
                <div class="pm-field">
                    <label>Monto flete real final ($ neto de guía)</label>
                    <input type="number" step="0.01" id="liq-flete-real" class="pm-input" value="${liq.monto_flete_real_final ?? liq.monto_flete_cotizado_aprobado}">
                </div>
                <div class="pm-field">
                    <label>Destino de la diferencia de flete</label>
                    <select id="liq-destino-dif" class="pm-select">
                        <option value="PRODUCTOR" ${liq.destino_diferencia_flete === 'PRODUCTOR' ? 'selected' : ''}>PRODUCTOR (queda en saldo del productor)</option>
                        <option value="LAMDA" ${liq.destino_diferencia_flete === 'LAMDA' ? 'selected' : ''}>LAMDA (ajusta factura comisión)</option>
                        <option value="COMPARTIDO_50_50" ${liq.destino_diferencia_flete === 'COMPARTIDO_50_50' ? 'selected' : ''}>COMPARTIDO 50/50</option>
                    </select>
                </div>
                <div class="pm-field" style="grid-column:1 / -1;">
                    <label>Observaciones de conciliación</label>
                    <input type="text" id="liq-obs" class="pm-input" value="${esc(liq.observaciones || '')}">
                </div>
                <div><button type="submit" class="pm-btn pm-btn-ok">💾 Guardar Conciliación</button></div>
            </form>
        `}
    `;
}

async function recalcularLiquidacion() {
    try {
        await apiPool(`/campanas/${campanaActivaId}/liquidacion`);
        await seleccionarCampana(campanaActivaId);
    } catch (err) {
        Swal.fire('Error', err.message, 'error');
    }
}

async function guardarConciliacionLiquidacion(e) {
    e.preventDefault();
    try {
        await apiPool(`/campanas/${campanaActivaId}/liquidacion`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                monto_flete_real_final: Number(document.getElementById('liq-flete-real').value),
                destino_diferencia_flete: document.getElementById('liq-destino-dif').value,
                observaciones: document.getElementById('liq-obs').value
            })
        });
        Swal.fire('Conciliación guardada', '', 'success');
        await seleccionarCampana(campanaActivaId);
    } catch (err) {
        Swal.fire('Error', err.message, 'error');
    }
}

async function generarFacturaComisionBorrador() {
    const liq = detalleActual?.liquidacion;
    const conf = await Swal.fire({
        title: '🧾 Generar Borrador Factura de Comisión (ARCA)',
        html: `
            <div style="text-align:left; font-size:0.86rem;">
                <p style="margin-top:0;">Se generará un borrador en <strong>Facturación (:3004)</strong> a nombre del productor (Concepto Servicios, IVA 21%).</p>
                <div style="background:#f8fafc; border:1px solid #cbd5e1; padding:8px 10px; border-radius:8px;">
                    <div>Comisión neta: <strong>${fmtArs(liq?.comision_neta_lamda || 0)}</strong></div>
                    <div>IVA 21%: <strong>${fmtArs(liq?.iva_comision_lamda || 0)}</strong></div>
                    <div>Total liquidación: <strong>${fmtArs(liq?.total_a_facturar_productor || 0)}</strong></div>
                </div>
            </div>
        `,
        icon: 'question',
        showCancelButton: true,
        confirmButtonText: 'Generar Borrador ARCA',
        confirmButtonColor: '#059669'
    });
    if (!conf.isConfirmed) return;
    try {
        const res = await apiPool(`/campanas/${campanaActivaId}/liquidacion/generar-factura-borrador`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({})
        });
        const f = res.data?.factura;
        const nroStr = f ? `${String(f.pto_vta).padStart(5, '0')}-${String(f.cbte_nro || 0).padStart(8, '0')}` : '';
        Swal.fire('Borrador generado', `Factura ${f?.tipo_cbte_nombre || ''} ${nroStr} (ID #${f?.id || '-'}) lista en Facturación.${res.data?.entorno_laboratorio ? ' [Entorno HOMO Laboratorio]' : ''}`, 'success');
        await seleccionarCampana(campanaActivaId);
    } catch (err) {
        Swal.fire('Error generando borrador', err.message, 'error');
    }
}

// ---------------------------------------------------------------------------
// TAB 5: AUDITORIA 360 Y RADAR
// ---------------------------------------------------------------------------

function renderTabAuditoria() {
    renderListaEventos(detalleActual.eventos || []);
    const vistas = detalleActual.vistas_radar || [];
    const radarEl = document.getElementById('radar-vistas-list');
    if (vistas.length === 0) {
        radarEl.innerHTML = `<p style="color:var(--muted);">Sin vistas registradas aún.</p>`;
    } else {
        radarEl.innerHTML = vistas.map(v => `
            <div style="display:flex; justify-content:space-between; align-items:center; padding:8px 0; border-bottom:1px solid var(--border); gap:8px;">
                <div>
                    <strong>${esc(v.label_visitante || 'Visitante')}</strong>
                    <div style="font-size:0.74rem; color:var(--muted);">${esc(v.tipo_visitante)} · ${v.cantidad_vistas} visita(s) · Última: ${new Date(v.ultima_vista_at).toLocaleString('es-AR')}</div>
                </div>
                <div>
                    ${v.reservo ? '<span class="pm-badge pm-badge-ok">Ya reservó</span>' : `<button type="button" class="pm-btn pm-btn-sm" onclick="abrirModalInvitarComprador('${esc(v.label_visitante || '')}')">📲 Contactar</button>`}
                </div>
            </div>
        `).join('');
    }

    const qEl = document.getElementById('consultas-moderacion-list');
    if (qEl) {
        const qs = detalleActual.consultas || [];
        if (qs.length === 0) {
            qEl.innerHTML = `<p style="color:var(--muted);">Sin consultas públicas todavía.</p>`;
        } else {
            qEl.innerHTML = qs.map(q => `
                <div style="border:1px solid var(--border); border-radius:8px; padding:10px; margin-bottom:8px; opacity:${q.visible_publico ? 1 : 0.55};">
                    <div style="display:flex; justify-content:space-between; gap:8px; align-items:flex-start;">
                        <div>
                            <div style="font-size:0.72rem; color:var(--muted);">${esc(q.autor_publico_alias)} ${q.fijada ? '· 📌 Fijada' : ''} ${!q.visible_publico ? '· 🚫 Oculta' : ''}</div>
                            <div style="font-size:0.84rem; font-weight:700; margin-top:2px;">${esc(q.pregunta_texto)}</div>
                        </div>
                        <div style="display:flex; gap:4px; shrink:0;">
                            <button type="button" class="pm-btn pm-btn-sm" onclick="responderConsultaLamda(${q.id})">💬 Responder</button>
                            <button type="button" class="pm-btn pm-btn-sm ${q.visible_publico ? 'pm-btn-danger' : 'pm-btn-ok'}" onclick="moderarConsultaToggle(${q.id}, ${!q.visible_publico})">${q.visible_publico ? 'Ocultar' : 'Mostrar'}</button>
                        </div>
                    </div>
                    ${(q.respuestas || []).map(r => `<div style="margin-top:6px; padding:6px 8px; background:#f8fafc; border-radius:6px; font-size:0.78rem;"><b>${esc(r.autor_label)}:</b> ${esc(r.texto_respuesta || '(Adjunto multimedia)')}</div>`).join('')}
                </div>
            `).join('');
        }
    }
}

function renderListaEventos(eventos) {
    const el = document.getElementById('eventos-timeline-list');
    if (!eventos || eventos.length === 0) {
        el.innerHTML = `<p style="color:var(--muted);">Sin eventos.</p>`;
        return;
    }
    el.innerHTML = eventos.map(ev => `
        <div class="pm-event-item">
            <div class="pm-event-time">${new Date(ev.created_at).toLocaleString('es-AR')}</div>
            <div style="flex:1;">
                <div><span class="pm-badge pm-badge-info">${esc(ev.actor_tipo)}</span> <strong>${esc(ev.actor_nombre)}</strong> · <code>${esc(ev.tipo_evento)}</code></div>
                ${ev.titulo_visible_cliente ? `<div style="font-size:0.78rem; color:var(--ok); margin-top:2px;">${esc(ev.titulo_visible_cliente)}</div>` : ''}
                ${ev.archivo_uid ? `<a href="/api/public/pool/media/${esc(ev.archivo_uid)}" target="_blank" style="font-size:0.75rem;">📎 Ver adjunto</a>` : ''}
            </div>
        </div>
    `).join('');
}

async function cargarEventosFiltrados() {
    const actor = document.getElementById('filtro-evento-actor').value;
    try {
        const res = await apiPool(`/campanas/${campanaActivaId}/eventos${actor ? `?actor=${encodeURIComponent(actor)}` : ''}`);
        renderListaEventos(res.data || []);
    } catch (err) {
        Swal.fire('Error', err.message, 'error');
    }
}

// ---------------------------------------------------------------------------
// MODALES OMNICANAL INTERNOS (Motor WhatsApp :3004 + Email SMTP) Y ALTAS
// ---------------------------------------------------------------------------

async function abrirModalOmnicanalPool({ titulo, urlEnlace, qrDataUrl, waDefault = '', emailDefault = '', mensajeDefault = '', asuntoDefault = '', contextoActor = 'ACTOR', bunkerClienteId = null }) {
    let contactos = { telefonos: [], emails: [] };
    if (bunkerClienteId) {
        try {
            const cRes = await apiPool(`/clientes/${bunkerClienteId}/contactos-omnicanal`);
            if (cRes?.data) contactos = cRes.data;
        } catch (_) {}
    }
    const telsHtml = (contactos.telefonos || []).length > 0
        ? `<div style="margin-bottom:6px; font-size:0.75rem;">${contactos.telefonos.map((t, idx) => `<label style="margin-right:10px;"><input type="checkbox" class="om-tel-pick" value="${esc(t.valor)}" ${idx === 0 ? 'checked' : ''}> ${esc(t.valor)} <span style="color:#64748b;">(${esc(t.label)})</span></label>`).join('')}</div>`
        : '';
    const emsHtml = (contactos.emails || []).length > 0
        ? `<div style="margin-bottom:6px; font-size:0.75rem;">${contactos.emails.map((em, idx) => `<label style="margin-right:10px;"><input type="checkbox" class="om-em-pick" value="${esc(em.valor)}" ${idx === 0 ? 'checked' : ''}> ${esc(em.valor)} <span style="color:#64748b;">(${esc(em.label)})</span></label>`).join('')}</div>`
        : '';

    const waInit = waDefault || (contactos.telefonos?.[0]?.valor || '');
    const emInit = emailDefault || (contactos.emails?.[0]?.valor || '');

    const res = await Swal.fire({
        title: titulo,
        width: 580,
        html: `
            <div style="text-align:left; font-size:0.84rem;">
                ${qrDataUrl ? `<div style="text-align:center; margin-bottom:8px;"><img src="${qrDataUrl}" style="width:140px;height:140px;border:1px solid #cbd5e1;border-radius:8px;"></div>` : ''}
                ${urlEnlace ? `<div style="display:flex; gap:6px; margin-bottom:10px;">
                    <input id="om-url" type="text" readonly class="pm-input" value="${esc(urlEnlace)}">
                    <button type="button" class="pm-btn pm-btn-sm" onclick="navigator.clipboard.writeText('${esc(urlEnlace)}')">📋 Copiar</button>
                </div>` : ''}
                <div style="display:flex; gap:14px; margin-bottom:8px;">
                    <label style="font-weight:700; color:#059669;"><input type="checkbox" id="om-chk-wa" checked> WhatsApp (:3004)</label>
                    <label style="font-weight:700; color:#2563eb;"><input type="checkbox" id="om-chk-em" ${emInit ? 'checked' : ''}> Email SMTP</label>
                </div>
                ${telsHtml}
                <label style="font-size:0.75rem; font-weight:700;">Destinatario(s) WhatsApp manuales (separados por coma)</label>
                <input id="om-wa" type="text" class="pm-input" value="${esc(waInit)}" placeholder="Ej: 2216615746" style="margin-bottom:6px;">
                ${emsHtml}
                <label style="font-size:0.75rem; font-weight:700;">Destinatario(s) Email manuales (separados por coma)</label>
                <input id="om-em" type="text" class="pm-input" value="${esc(emInit)}" placeholder="correo@empresa.com" style="margin-bottom:6px;">
                <label style="font-size:0.75rem; font-weight:700;">Asunto Email</label>
                <input id="om-asunto" type="text" class="pm-input" value="${esc(asuntoDefault)}" style="margin-bottom:6px;">
                <label style="font-size:0.75rem; font-weight:700;">Mensaje</label>
                <textarea id="om-msg" rows="4" class="pm-textarea">${esc(mensajeDefault)}</textarea>
            </div>
        `,
        showCancelButton: true,
        confirmButtonText: '📤 Despachar vía Backend LAMDA',
        preConfirm: () => {
            const pickedTels = Array.from(document.querySelectorAll('.om-tel-pick:checked')).map(el => el.value);
            const manualTels = document.getElementById('om-wa').value.split(',').map(x => x.trim()).filter(Boolean);
            const pickedEms = Array.from(document.querySelectorAll('.om-em-pick:checked')).map(el => el.value);
            const manualEms = document.getElementById('om-em').value.split(',').map(x => x.trim()).filter(Boolean);
            const tels = Array.from(new Set([...pickedTels, ...manualTels])).join(',');
            const ems = Array.from(new Set([...pickedEms, ...manualEms])).join(',');
            return {
                canales: {
                    whatsapp: document.getElementById('om-chk-wa').checked,
                    email: document.getElementById('om-chk-em').checked
                },
                destinatarios_whatsapp: tels,
                destinatarios_email: ems,
                asunto_email: document.getElementById('om-asunto').value,
                mensaje_whatsapp: document.getElementById('om-msg').value,
                mensaje_email: document.getElementById('om-msg').value,
                url_enlace: urlEnlace,
                contexto_actor: contextoActor
            };
        }
    });
    if (!res.isConfirmed || !res.value) return;
    try {
        const out = await apiPool('/despachar-omnicanal', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ...res.value, campana_id: campanaActivaId || null })
        });
        const waOk = out.resultados?.whatsapp ? (out.resultados.whatsapp.success ? `WA OK${out.resultados.whatsapp.simulated ? ' (Simulado Lab)' : ''}` : `WA Error`) : '';
        const emOk = out.resultados?.email ? (out.resultados.email.success ? `Email OK${out.resultados.email.simulated ? ' (Simulado)' : ''}` : `Email Error`) : '';
        Swal.fire('Despacho completado', [waOk, emOk].filter(Boolean).join(' · '), 'success');
    } catch (err) {
        Swal.fire('Error al enviar', err.message, 'error');
    }
}

async function generarYEnviarLinkActor(rol) {
    const c = detalleActual.campana;
    try {
        const res = await apiPool(`/campanas/${campanaActivaId}/tokens`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                rol,
                base_url: (labNetworkInfo && labNetworkInfo.es_laboratorio) ? obtenerBasePortalPc() : '',
                destinatario_label: rol === 'PRODUCTOR_CAMPANA' ? c.productor_marca : 'Invitación Pool',
                destinatario_contacto: rol === 'PRODUCTOR_CAMPANA' ? (c.productor_whatsapp || '') : ''
            })
        });
        const tok = res.data;
        await abrirModalOmnicanalPool({
            titulo: rol === 'PRODUCTOR_CAMPANA' ? '📲 Link Panel Productor' : '📲 Invitación al Pool Mayorista',
            urlEnlace: tok.url_portal,
            qrDataUrl: tok.qr_data_url,
            waDefault: c.productor_whatsapp || '',
            emailDefault: c.productor_email || '',
            asuntoDefault: `Pool Mayorista LAMDA · ${c.titulo_comercial}`,
            mensajeDefault: `Hola! Te compartimos el acceso directo al Pool Mayorista "${c.titulo_comercial}":\n👉 ${tok.url_portal}`,
            contextoActor: rol
        });
    } catch (err) {
        Swal.fire('Error', err.message, 'error');
    }
}

async function formalizarOrdenBunkerPrompt(ordenId, codigoOrden, razonSocial, cuit) {
    const conf = await Swal.fire({
        title: `⚡ Formalizar en Búnker · ${codigoOrden}`,
        html: `
            <div style="text-align:left; font-size:0.84rem; line-height:1.45;">
                <p style="margin-top:0;">Comprador: <strong>${esc(razonSocial)}</strong> (CUIT ${esc(cuit)})</p>
                <p style="color:#475569;">Si el CUIT ya existe en <code>bunker_clientes</code>, se vinculará sin duplicar. Si es un comercio nuevo, se creará su ficha formal (Lista 5 Dietética por defecto), domicilio y acceso piloto al Pool retro-vinculando esta orden.</p>
            </div>
        `,
        icon: 'question',
        showCancelButton: true,
        confirmButtonText: '⚡ Formalizar ahora',
        confirmButtonColor: '#6d28d9'
    });
    if (!conf.isConfirmed) return;
    try {
        const res = await apiPool(`/ordenes/${ordenId}/formalizar-bunker`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ lista_precio_id: 5 })
        });
        const d = res.data || {};
        const cli = d.cliente || {};
        const msg = d.accion === 'VINCULADO_EXISTENTE'
            ? `Vinculado al cliente existente ${cli.codigo_bunker_cliente} (${cli.razon_social || cli.cliente_nombre}).`
            : `Cliente ${cli.codigo_bunker_cliente || ''} creado y vinculado (${d.ordenes_vinculadas || 1} orden/es).`;
        await seleccionarCampana(campanaActivaId);
        Swal.fire('Alta / Vinculación completada', msg, 'success');
    } catch (err) {
        Swal.fire('No se pudo formalizar', err.message, 'error');
    }
}

async function generarFacturaModoBPrompt(ordenId, codigoOrden) {
    const conf = await Swal.fire({
        title: `🧾 Emitir Borrador Modo B · ${codigoOrden}`,
        text: 'Se creará un borrador en Facturación (:3004) por el componente local de servicio/logística LAMDA (IVA 21%).',
        icon: 'question',
        showCancelButton: true,
        confirmButtonText: 'Generar Borrador',
        confirmButtonColor: '#059669'
    });
    if (!conf.isConfirmed) return;
    try {
        const res = await apiPool(`/ordenes/${ordenId}/generar-factura-modo-b`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: '{}'
        });
        const f = res.data?.factura;
        Swal.fire('Borrador Modo B generado', `Factura ID #${f?.id || '-'} lista en Facturación.${res.data?.entorno_laboratorio ? ' [HOMO Lab]' : ''}`, 'success');
        await seleccionarCampana(campanaActivaId);
    } catch (err) {
        Swal.fire('Bloqueado / Error', err.message, 'error');
    }
}

async function abrirModalInvitarComprador(labelSugerido = '') {
    if (window.PoolInvitacionModal && campanaActivaId) {
        const clisRes = await apiPool('/clientes-bunker-resumen').catch(() => ({ data: [] }));
        const clis = clisRes.data || [];
        const opts = clis.slice(0, 60).map(cl => `<option value="${cl.id}">${esc(cl.codigo_bunker_cliente)} · ${esc(cl.cliente_nombre || cl.razon_social)}${cl.cuit_cuil ? ` (${esc(cl.cuit_cuil)})` : ''}</option>`).join('');
        const { value: pick, isConfirmed } = await Swal.fire({
            title: '🤝 Invitar al Pool Mayorista',
            html: `
                <div style="text-align:left; font-size:0.84rem;">
                    <label style="font-weight:700; display:block; margin-bottom:4px;">Elegir cliente existente de Búnker (Pase Nominal sin login)</label>
                    <select id="sw-inv-bunker-id" class="pm-select" style="margin-bottom:8px;">
                        <option value="">-- Comercio nuevo / Prospecto en calle --</option>
                        ${opts}
                    </select>
                    <div style="font-size:0.75rem; color:#64748b;">Si elegís un cliente existente, el QR/link precargará su Razón Social, CUIT y domicilio habitual.</div>
                </div>
            `,
            showCancelButton: true,
            confirmButtonText: 'Generar QR / Pase',
            preConfirm: () => document.getElementById('sw-inv-bunker-id').value || ''
        });
        if (!isConfirmed) return;
        const cid = pick ? Number(pick) : null;
        const cliObj = cid ? clis.find(x => Number(x.id) === cid) : null;
        return window.PoolInvitacionModal.abrir({
            bunkerClienteId: cid,
            campanaIdPreferida: campanaActivaId,
            labelDefault: cliObj ? (cliObj.cliente_nombre || cliObj.razon_social) : (labelSugerido || 'Comercio invitado'),
            darkTheme: false
        });
    }
    const c = detalleActual.campana;
    try {
        const res = await apiPool(`/campanas/${campanaActivaId}/tokens`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                rol: 'PROSPECTO_INVITACION',
                base_url: (labNetworkInfo && labNetworkInfo.es_laboratorio) ? obtenerBasePortalPc() : '',
                destinatario_label: labelSugerido || 'Comercio invitado'
            })
        });
        const tok = res.data;
        await abrirModalOmnicanalPool({
            titulo: '📲 Invitar Comercio / Prospecto al Pool',
            urlEnlace: tok.url_portal,
            qrDataUrl: tok.qr_data_url,
            asuntoDefault: `Oportunidad Pool Mayorista · ${c.titulo_comercial}`,
            mensajeDefault: `Hola ${labelSugerido || ''}! Te invitamos a sumarte al Pool Mayorista de ${c.producto_nombre} (${c.productor_marca}) puesto en tu local de La Plata:\n👉 ${tok.url_portal}`,
            contextoActor: 'PROSPECTO_INVITACION'
        });
    } catch (err) {
        Swal.fire('Error', err.message, 'error');
    }
}

async function abrirModalSolicitarFleteLink() {
    const opts = transportistasList.map(t => `<option value="${t.id}">${esc(t.nombre_comercial)}</option>`).join('');
    const { value: form } = await Swal.fire({
        title: '🔗 Solicitar Cotización por Link al Transporte',
        html: `
            <select id="sw-tr-id" class="swal2-select" style="width:100%;margin-bottom:8px;">
                <option value="">-- Otro transporte (escribir abajo) --</option>
                ${opts}
            </select>
            <input id="sw-tr-nom" class="swal2-input" placeholder="Nombre del transporte (si no está en lista)">
            <input id="sw-tr-dest" class="swal2-input" value="Depósito LAMDA La Plata, Buenos Aires">
            <input id="sw-tr-notas" class="swal2-input" placeholder="Notas técnicas (opcional)">
        `,
        showCancelButton: true,
        preConfirm: () => ({
            transportista_id: document.getElementById('sw-tr-id').value || null,
            nombre_transporte: document.getElementById('sw-tr-nom').value,
            destino_direccion: document.getElementById('sw-tr-dest').value,
            notas: document.getElementById('sw-tr-notas').value
        })
    });
    if (!form) return;
    try {
        const res = await apiPool(`/campanas/${campanaActivaId}/cotizaciones/solicitar`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                ...form,
                base_url: (labNetworkInfo && labNetworkInfo.es_laboratorio) ? obtenerBasePortalPc() : ''
            })
        });
        const tok = res.data.acceso_transporte;
        await seleccionarCampana(campanaActivaId);
        await abrirModalOmnicanalPool({
            titulo: '📲 Enviar Link de Cotización al Transporte',
            urlEnlace: tok.url_portal,
            qrDataUrl: tok.qr_data_url,
            waDefault: tok.destinatario_contacto || '',
            asuntoDefault: `Solicitud de flete Pool ${detalleActual.campana.codigo}`,
            mensajeDefault: `Hola! Necesitamos cotización puerta a puerta para retiro en ${detalleActual.campana.origen_texto} hacia La Plata. Podés cargar tu tarifa directo sin clave acá:\n👉 ${tok.url_portal}`,
            contextoActor: 'TRANSPORTE_COTIZACION'
        });
    } catch (err) {
        Swal.fire('Error', err.message, 'error');
    }
}

async function abrirModalFleteManual() {
    const opts = transportistasList.map(t => `<option value="${t.id}">${esc(t.nombre_comercial)}</option>`).join('');
    const { value: form } = await Swal.fire({
        title: '📞 Carga Manual Asistida de Flete',
        html: `
            <select id="sw-fm-id" class="swal2-select" style="width:100%;margin-bottom:6px;">
                <option value="">-- Transporte manual --</option>
                ${opts}
            </select>
            <input id="sw-fm-nom" class="swal2-input" placeholder="Nombre del transporte">
            <input id="sw-fm-neto" type="number" step="0.01" class="swal2-input" placeholder="Monto neto ($) ej: 85000">
            <input id="sw-fm-plazo" type="number" class="swal2-input" placeholder="Plazo tránsito (días) ej: 2">
            <input id="sw-fm-nota" class="swal2-input" placeholder="Nota llamado telefónico / WhatsApp">
            <input id="sw-fm-file" type="file" accept="image/*,application/pdf" style="width:100%;margin-top:8px;">
        `,
        showCancelButton: true,
        preConfirm: () => ({
            transportista_id: document.getElementById('sw-fm-id').value,
            nombre_transporte: document.getElementById('sw-fm-nom').value,
            monto_neto: document.getElementById('sw-fm-neto').value,
            plazo_transito_dias: document.getElementById('sw-fm-plazo').value,
            nota_asistida: document.getElementById('sw-fm-nota').value,
            file: document.getElementById('sw-fm-file').files[0] || null
        })
    });
    if (!form || !form.monto_neto) return;
    try {
        const fd = new FormData();
        if (form.transportista_id) fd.append('transportista_id', form.transportista_id);
        if (form.nombre_transporte) fd.append('nombre_transporte', form.nombre_transporte);
        fd.append('monto_neto', form.monto_neto);
        if (form.plazo_transito_dias) fd.append('plazo_transito_dias', form.plazo_transito_dias);
        if (form.nota_asistida) fd.append('nota_asistida', form.nota_asistida);
        if (form.file) fd.append('archivo', form.file);
        await apiPool(`/campanas/${campanaActivaId}/cotizaciones/manual`, { method: 'POST', body: fd });
        await seleccionarCampana(campanaActivaId);
    } catch (err) {
        Swal.fire('Error', err.message, 'error');
    }
}

async function abrirModalEditarFichaAsistida() {
    const c = detalleActual.campana;
    const { value: form } = await Swal.fire({
        title: '✏️ Edición Asistida de Ficha',
        html: `
            <input id="sw-fa-tit" class="swal2-input" value="${esc(c.titulo_comercial)}" placeholder="Título comercial">
            <input id="sw-fa-prod" class="swal2-input" value="${esc(c.producto_nombre)}" placeholder="Producto">
            <input id="sw-fa-env" class="swal2-input" value="${esc(c.tipo_envase)}" placeholder="Tipo de envase">
            <input id="sw-fa-base" type="number" step="0.01" class="swal2-input" value="${Number(c.precio_productor_neto_caja || 0)}" placeholder="Precio base neto/caja">
        `,
        showCancelButton: true,
        preConfirm: () => ({
            titulo_comercial: document.getElementById('sw-fa-tit').value,
            producto_nombre: document.getElementById('sw-fa-prod').value,
            tipo_envase: document.getElementById('sw-fa-env').value,
            precio_productor_neto_caja: document.getElementById('sw-fa-base').value
        })
    });
    if (!form) return;
    try {
        await apiPool(`/campanas/${campanaActivaId}/ficha-asistida`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(form)
        });
        await seleccionarCampana(campanaActivaId);
    } catch (err) {
        Swal.fire('Error', err.message, 'error');
    }
}

async function subirFotoAdminModal() {
    const { value: file } = await Swal.fire({
        title: '📷 Subir Foto Real del Lote',
        input: 'file',
        inputAttributes: { accept: 'image/*' },
        showCancelButton: true
    });
    if (!file) return;
    try {
        const fd = new FormData();
        fd.append('archivo', file);
        fd.append('categoria', 'FOTO_LOTE');
        await apiPool(`/campanas/${campanaActivaId}/archivos`, { method: 'POST', body: fd });
        await seleccionarCampana(campanaActivaId);
    } catch (err) {
        Swal.fire('Error', err.message, 'error');
    }
}

const PROVINCIAS_AR_POOL = [
    'Buenos Aires', 'CABA', 'Catamarca', 'Chaco', 'Chubut', 'Córdoba', 'Corrientes',
    'Entre Ríos', 'Formosa', 'Jujuy', 'La Pampa', 'La Rioja', 'Mendoza', 'Misiones',
    'Neuquén', 'Río Negro', 'Salta', 'San Juan', 'San Luis', 'Santa Cruz', 'Santa Fe',
    'Santiago del Estero', 'Tierra del Fuego', 'Tucumán'
];

async function abrirModalNuevoProductor() {
    const provOpts = PROVINCIAS_AR_POOL.map(pr => `<option value="${esc(pr)}">${esc(pr)}</option>`).join('');
    let geoCoords = { lat: null, lng: null };
    const { value: form } = await Swal.fire({
        title: '🏭 Alta y Previa de Productor',
        width: 680,
        html: `
            <div style="text-align:left; font-size:0.8rem; display:grid; gap:8px; max-height:72vh; overflow-y:auto; padding-right:4px;">
                <div style="display:flex; gap:6px; align-items:flex-end;">
                    <label style="flex:1;"><b>CUIT (11 dígitos) *</b>
                        <input id="np-cuit" class="swal2-input" style="width:100%;margin:3px 0 0;height:36px;font-size:0.84rem;" placeholder="Ej: 30716984520">
                    </label>
                    <button type="button" id="np-btn-arca" class="pm-btn pm-btn-sm pm-btn-primary" style="height:36px;white-space:nowrap;">🔍 Traer de ARCA</button>
                </div>
                <div id="np-arca-msg" style="font-size:0.73rem;color:#64748b;min-height:14px;"></div>

                <div style="display:grid; grid-template-columns:1fr 1fr; gap:8px;">
                    <label><b>Razón Social *</b>
                        <input id="np-razon" class="swal2-input" style="width:100%;margin:3px 0 0;height:36px;font-size:0.84rem;" placeholder="Ej: JAHN S.A.S.">
                    </label>
                    <label><b>Nombre Marca *</b>
                        <input id="np-marca" class="swal2-input" style="width:100%;margin:3px 0 0;height:36px;font-size:0.84rem;" placeholder="Ej: Helnut's Pecan">
                    </label>
                </div>

                <div style="display:grid; grid-template-columns:1fr 1fr; gap:8px;">
                    <label><b>Localidad</b>
                        <input id="np-loc" class="swal2-input" style="width:100%;margin:3px 0 0;height:36px;font-size:0.84rem;" placeholder="Ej: Gualeguaychú">
                    </label>
                    <label><b>Provincia (para corredor logístico)</b>
                        <select id="np-prov" class="swal2-select" style="width:100%;margin:3px 0 0;height:36px;font-size:0.82rem;">
                            <option value="">Seleccionar provincia...</option>
                            ${provOpts}
                        </select>
                    </label>
                </div>

                <div style="display:flex; gap:6px; align-items:flex-end;">
                    <label style="flex:1;"><b>Dirección de planta / retiro</b>
                        <input id="np-dir" class="swal2-input" style="width:100%;margin:3px 0 0;height:36px;font-size:0.84rem;" placeholder="Ruta / Calle y altura">
                    </label>
                    <button type="button" id="np-btn-geo" class="pm-btn pm-btn-sm" style="height:36px;white-space:nowrap;">📍 Geocodificar</button>
                </div>
                <div id="np-geo-msg" style="font-size:0.73rem;color:#64748b;min-height:14px;"></div>

                <div style="display:grid; grid-template-columns:1fr 1fr 1fr; gap:8px;">
                    <label><b>Contacto</b>
                        <input id="np-contacto" class="swal2-input" style="width:100%;margin:3px 0 0;height:36px;font-size:0.82rem;" placeholder="Nombre">
                    </label>
                    <label><b>WhatsApp</b>
                        <input id="np-wa" class="swal2-input" style="width:100%;margin:3px 0 0;height:36px;font-size:0.82rem;" placeholder="5493446...">
                    </label>
                    <label><b>Email</b>
                        <input id="np-email" class="swal2-input" style="width:100%;margin:3px 0 0;height:36px;font-size:0.82rem;" placeholder="correo@empresa.com">
                    </label>
                </div>

                <details style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;padding:8px 10px;">
                    <summary style="cursor:pointer;font-weight:700;color:#334155;">Acuerdo Marco, CBU y Vidriera inicial (opcional)</summary>
                    <div style="display:grid; grid-template-columns:1fr 1fr; gap:8px; margin-top:8px;">
                        <label><b>Comisión % s/ neto</b>
                            <input id="np-com" type="number" step="0.5" value="8" class="swal2-input" style="width:100%;margin:3px 0 0;height:34px;font-size:0.82rem;">
                        </label>
                        <label><b>Nivel de confianza</b>
                            <select id="np-nivel" class="swal2-select" style="width:100%;margin:3px 0 0;height:34px;font-size:0.8rem;">
                                <option value="NIVEL_1_CONTRA_GUIA">Nivel 1 · Contra guía</option>
                                <option value="NIVEL_2_INMEDIATO">Nivel 2 · Inmediato</option>
                            </select>
                        </label>
                        <label><b>Banco</b>
                            <input id="np-banco" class="swal2-input" style="width:100%;margin:3px 0 0;height:34px;font-size:0.82rem;" placeholder="Ej: Banco Entre Ríos">
                        </label>
                        <label><b>CBU o Alias bancario</b>
                            <input id="np-cbu" class="swal2-input" style="width:100%;margin:3px 0 0;height:34px;font-size:0.82rem;" placeholder="22 dígitos o alias">
                        </label>
                        <label><b>RNE N°</b>
                            <input id="np-rne" class="swal2-input" style="width:100%;margin:3px 0 0;height:34px;font-size:0.82rem;" placeholder="Ej: 08-004125">
                        </label>
                        <label><b>Sellos (separados por coma)</b>
                            <input id="np-sellos" class="swal2-input" style="width:100%;margin:3px 0 0;height:34px;font-size:0.82rem;" placeholder="Sin TACC, RNE Vigente">
                        </label>
                    </div>
                    <label style="display:block;margin-top:8px;"><b>Presentación breve de planta</b>
                        <textarea id="np-desc" rows="2" class="swal2-textarea" style="width:100%;margin:3px 0 0;font-size:0.8rem;" placeholder="Quiénes son, ubicación, capacidad y forma de trabajo..."></textarea>
                    </label>
                </details>
                <input id="np-cond-iva" type="hidden" value="Responsable Inscripto">
            </div>
        `,
        showCancelButton: true,
        confirmButtonText: 'Crear y abrir Checklist Pre-Reunión →',
        cancelButtonText: 'Cancelar',
        didOpen: () => {
            const btnArca = document.getElementById('np-btn-arca');
            const msgArca = document.getElementById('np-arca-msg');
            if (btnArca) {
                btnArca.onclick = async () => {
                    const cuit = String(document.getElementById('np-cuit')?.value || '').replace(/\D+/g, '');
                    if (cuit.length !== 11) {
                        msgArca.textContent = 'Ingresá 11 dígitos válidos antes de consultar ARCA.';
                        msgArca.style.color = '#b91c1c';
                        return;
                    }
                    btnArca.disabled = true;
                    msgArca.textContent = 'Consultando padrón ARCA...';
                    msgArca.style.color = '#475569';
                    try {
                        const r = await apiPool(`/arca-cuit/${cuit}`);
                        const a = r.data?.arca || r.arca || r.data || {};
                        const rs = a.razon_social || a.razonSocial || a.nombre || '';
                        const cond = a.condicion_iva || a.condicionIva || '';
                        if (rs) {
                            document.getElementById('np-razon').value = rs;
                            if (!document.getElementById('np-marca').value) document.getElementById('np-marca').value = rs;
                            if (cond) document.getElementById('np-cond-iva').value = cond;
                            msgArca.textContent = `✓ ARCA: ${rs}${cond ? ` (${cond})` : ''}`;
                            msgArca.style.color = '#047857';
                        } else {
                            msgArca.textContent = a.error ? `Aviso ARCA: ${a.error}` : 'Sin datos en padrón; completá manualmente.';
                            msgArca.style.color = '#92400e';
                        }
                    } catch (err) {
                        msgArca.textContent = `Aviso: ${err.message}`;
                        msgArca.style.color = '#92400e';
                    } finally {
                        btnArca.disabled = false;
                    }
                };
            }

            const btnGeo = document.getElementById('np-btn-geo');
            const msgGeo = document.getElementById('np-geo-msg');
            if (btnGeo) {
                btnGeo.onclick = async () => {
                    const q = [
                        document.getElementById('np-dir')?.value,
                        document.getElementById('np-loc')?.value,
                        document.getElementById('np-prov')?.value,
                        'Argentina'
                    ].filter(Boolean).join(', ');
                    if (q.length < 8) {
                        msgGeo.textContent = 'Completá dirección o localidad antes de geocodificar.';
                        return;
                    }
                    btnGeo.disabled = true;
                    msgGeo.textContent = 'Buscando coordenadas...';
                    try {
                        const gr = await fetch(`/api/public/pool/prospecto/geocodificar?q=${encodeURIComponent(q)}`);
                        const gj = await gr.json().catch(() => ({}));
                        const first = gj.data?.[0] || gj.results?.[0] || gj.data || null;
                        const lat = Number(first?.lat);
                        const lng = Number(first?.lon ?? first?.lng);
                        if (Number.isFinite(lat) && Number.isFinite(lng)) {
                            geoCoords = { lat, lng };
                            msgGeo.textContent = `✓ Ubicación fijada (${lat.toFixed(5)}, ${lng.toFixed(5)})`;
                            msgGeo.style.color = '#047857';
                        } else {
                            msgGeo.textContent = 'No se encontraron coordenadas exactas; podés fijarlas luego en Mi Planta.';
                            msgGeo.style.color = '#92400e';
                        }
                    } catch (err) {
                        msgGeo.textContent = `Error geocodificando: ${err.message}`;
                        msgGeo.style.color = '#92400e';
                    } finally {
                        btnGeo.disabled = false;
                    }
                };
            }
        },
        preConfirm: () => {
            const cbuRaw = String(document.getElementById('np-cbu')?.value || '').trim();
            const isCbuNum = cbuRaw.replace(/\s+/g, '').match(/^\d{22}$/);
            const cuit = String(document.getElementById('np-cuit')?.value || '').replace(/\D+/g, '');
            const razon = String(document.getElementById('np-razon')?.value || '').trim();
            const marca = String(document.getElementById('np-marca')?.value || '').trim();
            if (cuit.length !== 11 || !razon || !marca) {
                Swal.showValidationMessage('Completá CUIT (11 dígitos), Razón Social y Nombre Marca.');
                return false;
            }
            return {
                cuit,
                razon_social: razon,
                nombre_marca: marca,
                condicion_iva: document.getElementById('np-cond-iva')?.value || 'Responsable Inscripto',
                localidad: document.getElementById('np-loc')?.value || '',
                provincia: document.getElementById('np-prov')?.value || '',
                direccion_planta: document.getElementById('np-dir')?.value || '',
                contacto_nombre: document.getElementById('np-contacto')?.value || '',
                telefono_whatsapp: document.getElementById('np-wa')?.value || '',
                email: document.getElementById('np-email')?.value || '',
                banco_nombre: document.getElementById('np-banco')?.value || '',
                cbu: isCbuNum ? cbuRaw.replace(/\s+/g, '') : '',
                alias_bancario: (!isCbuNum && cbuRaw) ? cbuRaw : '',
                planta_lat: geoCoords.lat,
                planta_lng: geoCoords.lng,
                _acuerdo: {
                    comision_default_porcentaje: Number(document.getElementById('np-com')?.value || 8),
                    nivel_confianza_cobro: document.getElementById('np-nivel')?.value || 'NIVEL_1_CONTRA_GUIA'
                },
                _vidriera: {
                    rne_numero: String(document.getElementById('np-rne')?.value || '').trim(),
                    sellos: String(document.getElementById('np-sellos')?.value || '').split(',').map(s => s.trim()).filter(Boolean),
                    presentacion: String(document.getElementById('np-desc')?.value || '').trim()
                }
            };
        }
    });
    if (!form) return;
    try {
        const acuerdo = form._acuerdo;
        const vidriera = form._vidriera;
        delete form._acuerdo;
        delete form._vidriera;
        const res = await apiPool('/productores', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(form) });
        const created = res.data;
        if (created?.id) {
            if (acuerdo) {
                await apiPool(`/productores/${created.id}/acuerdo-marco`, {
                    method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(acuerdo)
                }).catch(() => {});
            }
            if (vidriera && (vidriera.rne_numero || vidriera.sellos.length > 0 || vidriera.presentacion)) {
                await apiPool(`/productores/${created.id}/vidriera`, {
                    method: 'PATCH',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        rne_numero: vidriera.rne_numero || undefined,
                        sellos_certificaciones_json: vidriera.sellos.length > 0 ? vidriera.sellos : undefined,
                        descripcion_historia: vidriera.presentacion || undefined
                    })
                }).catch(() => {});
            }
        }
        await recargarTodo();
        if (created?.id) {
            await abrirChecklistPreviaProductor(created.id);
        }
    } catch (err) {
        Swal.fire('Error', err.message, 'error');
    }
}

async function abrirChecklistPreviaProductor(productorId) {
    const p = productoresList.find(x => Number(x.id) === Number(productorId));
    if (!p) return Swal.fire('Productor no encontrado', '', 'warning');
    const ubicTxt = [p.localidad, p.provincia].filter(Boolean).join(', ') || 'su zona';
    const r = await Swal.fire({
        title: `📋 Checklist Pre-Reunión · ${esc(p.nombre_marca)}`,
        width: 560,
        showConfirmButton: true,
        confirmButtonText: 'Listo',
        html: `
            <div style="text-align:left; font-size:0.82rem; display:flex; flex-direction:column; gap:8px;">
                <p style="margin:0 0 4px; color:#475569;">
                    Dejá todo preparado antes de compartir pantalla o enviarle el link en <b>Estado Cero</b>:
                </p>
                <button type="button" id="cp-step-radar" class="pm-btn" style="justify-content:flex-start;padding:10px 12px;text-align:left;">
                    <span><strong>1.</strong> 🔎 Relevar expresos públicos de <strong>${esc(ubicTxt)}</strong></span>
                </button>
                <button type="button" id="cp-step-vid" class="pm-btn" style="justify-content:flex-start;padding:10px 12px;text-align:left;">
                    <span><strong>2.</strong> 🏛️ Subir logo, fotos o video en <strong>Vidriera</strong></span>
                </button>
                <button type="button" id="cp-step-link" class="pm-btn pm-btn-ok" style="justify-content:flex-start;padding:10px 12px;text-align:left;">
                    <span><strong>3.</strong> 📲 Copiar / Enviar <strong>Link Estable en Estado Cero</strong></span>
                </button>
                <button type="button" id="cp-step-vidcfg" class="pm-btn pm-btn-piloto" style="justify-content:flex-start;padding:10px 12px;text-align:left;">
                    <span><strong>4.</strong> 🎬 Descargar plantilla <strong>JSON para Video</strong> personalizado</span>
                </button>
            </div>
        `,
        didOpen: () => {
            document.getElementById('cp-step-radar').onclick = () => {
                Swal.close();
                abrirModalRadarTransportes({ localidad: p.localidad || '', provincia: p.provincia || '' });
            };
            document.getElementById('cp-step-vid').onclick = () => {
                Swal.close();
                abrirModalVidrieraProductor(p.id);
            };
            document.getElementById('cp-step-link').onclick = () => {
                Swal.close();
                enviarOabrirAccesoProductor(p.id, true);
            };
            document.getElementById('cp-step-vidcfg').onclick = () => {
                window.open(`/api/logistica/pool/productores/${p.id}/video-config?download=1`, '_blank', 'noopener');
            };
        }
    });
    return r;
}

async function limpiarEnsayosPrivadosPrompt(prodIdParam) {
    const prod = productoresList.find(x => Number(x.id) === Number(prodIdParam));
    const conf = await Swal.fire({
        title: `🧹 ¿Limpiar ensayos privados de "${prod?.nombre_marca || 'Productor'}"?`,
        html: `<div style="text-align:left;font-size:0.84rem;color:#334155;">
            Se archivan únicamente <b>borradores sin congelar</b> y lotes en <b>Modo Prueba Privado (ENSAYO_PRIVADO)</b> que no tengan pagos acreditados ni facturas ARCA reales.<br><br>
            <span style="color:#047857;font-weight:700;">✓ Se preservan intactos:</span> Vidriera/Mi Planta, CBU/Alias, delegación ARCA, link estable y cualquier lote comercial real.
        </div>`,
        icon: 'question',
        showCancelButton: true,
        confirmButtonText: 'Sí, limpiar ensayos',
        cancelButtonText: 'Cancelar',
        confirmButtonColor: '#047857'
    });
    if (!conf.isConfirmed) return;
    try {
        const res = await apiPool(`/productores/${prodIdParam}/limpiar-ensayos`, { method: 'POST' });
        const d = res.data || {};
        campanaActivaId = null;
        await recargarTodo();
        Swal.fire({
            icon: 'success',
            title: 'Ensayos privados limpiados',
            text: `Ensayos archivados: ${d.ensayos_limpiados || 0} · Compulsas cerradas: ${d.compulsas_cerradas || 0} · Lotes comerciales protegidos: ${d.campanas_reales_protegidas || 0}.`,
            timer: 3200
        });
    } catch (err) {
        Swal.fire('No se pudo limpiar ensayos', err.message, 'error');
    }
}

async function simularDemoLabPrompt() {
    if (!labNetworkInfo?.es_laboratorio || !detalleActual?.campana?.id) return;
    const cid = detalleActual.campana.id;
    try {
        const res = await apiPool(`/campanas/${cid}/simular-demo-lab`, { method: 'POST' });
        const d = res.data || {};
        await recargarTodo();
        Swal.fire({
            icon: 'success',
            title: 'Kit Demo Lab cargado',
            text: `Órdenes creadas: ${d.ordenes_creadas || 0} · Ventana señas activada: ${d.ventana_senas_activada ? 'Sí' : 'No'} · Hitos preauditados: ${d.hitos_preauditados || 0}.`,
            timer: 3000
        });
    } catch (err) {
        Swal.fire('Error en Kit Demo Lab', err.message, 'error');
    }
}

function descargarExtractoMuestraLab() {
    if (!labNetworkInfo?.es_laboratorio || !detalleActual?.campana?.id) return;
    window.open(`/api/logistica/pool/campanas/${detalleActual.campana.id}/extracto-muestra-lab`, '_blank', 'noopener');
}

async function abrirModalNuevoTransporte() {
    const { value: form } = await Swal.fire({
        title: '🚛 Nuevo Transporte / Expreso',
        html: `
            <input id="nt-nom" class="swal2-input" placeholder="Nombre comercial (ej: MOSTTO Logística)">
            <input id="nt-wa" class="swal2-input" placeholder="WhatsApp">
            <input id="nt-fijo" class="swal2-input" placeholder="Teléfono fijo comercial (opcional)">
            <input id="nt-zonas" class="swal2-input" placeholder="Zonas de cobertura (ej: Gualeguaychú ↔ La Plata)">
            <input id="nt-web" class="swal2-input" placeholder="Sitio web oficial (opcional)">
            <select id="nt-rol" class="swal2-select" style="width:84%;">
                <option value="POR_CONFIRMAR">Ruta a confirmar</option>
                <option value="DIRECTO_A_LA_PLATA">📍 Directo a La Plata</option>
                <option value="TRONCAL_HASTA_CABECERA_CABA">🔀 Hasta cabecera CABA (requiere Tramo 2)</option>
                <option value="ULTIMA_MILLA_CABA_LP">🔁 Última milla CABA → La Plata</option>
                <option value="MULTIRUTA_NACIONAL">🌐 Multiruta nacional</option>
            </select>
        `,
        showCancelButton: true,
        preConfirm: () => ({
            nombre_comercial: document.getElementById('nt-nom').value,
            telefono_whatsapp: document.getElementById('nt-wa').value,
            telefono_fijo_comercial: document.getElementById('nt-fijo').value,
            zonas_cobertura: document.getElementById('nt-zonas').value,
            sitio_web: document.getElementById('nt-web').value,
            rol_ruta: document.getElementById('nt-rol').value,
            llega_puerta_la_plata: ['DIRECTO_A_LA_PLATA', 'ULTIMA_MILLA_CABA_LP', 'MULTIRUTA_NACIONAL'].includes(document.getElementById('nt-rol').value)
        })
    });
    if (!form || !form.nombre_comercial) return;
    try {
        await apiPool('/transportistas', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(form) });
        await recargarTodo();
    } catch (err) {
        Swal.fire('Error', err.message, 'error');
    }
}

function actualizarBadgeRadarTransportes() {
    const btn = document.getElementById('btn-radar-transportes');
    if (!btn) return;
    const pend = (transportistasList || []).filter(t => t.tiene_aporte_pendiente).length;
    btn.innerHTML = pend > 0
        ? `🔎 Radar Transportes <span style="background:#f59e0b;color:#fff;border-radius:999px;padding:1px 6px;font-size:0.7rem;margin-left:3px;">${pend}</span>`
        : '🔎 Radar Transportes';
}

function badgeRolRutaTorre(t) {
    const r = String(t?.rol_ruta || '').toUpperCase();
    if (r === 'DIRECTO_A_LA_PLATA') return `<span class="pm-badge pm-badge-ok">📍 Directo LP</span>`;
    if (r === 'MULTIRUTA_NACIONAL') return `<span class="pm-badge pm-badge-info">🌐 Nacional → LP</span>`;
    if (r === 'TRONCAL_HASTA_CABECERA_CABA') return `<span class="pm-badge" style="background:#fef3c7;color:#92400e;">🔀 Cabecera CABA</span>`;
    if (r === 'ULTIMA_MILLA_CABA_LP') return `<span class="pm-badge" style="background:#ede9fe;color:#5b21b6;">🔁 CABA → LP</span>`;
    return `<span class="pm-badge pm-badge-muted">Por confirmar</span>`;
}

async function abrirModalRadarTransportes(preset = {}) {
    try {
        const trRes = await apiPool('/transportistas');
        transportistasList = trRes.data || [];
        actualizarBadgeRadarTransportes();
    } catch (_) {}

    const pendientes = (transportistasList || []).filter(t => t.tiene_aporte_pendiente);
    let ultimosCandidatos = [];

    const renderHtml = () => {
        const pendHtml = pendientes.length > 0 ? `
            <div style="background:#fffbeb; border:1px solid #fde68a; border-radius:8px; padding:8px 10px; margin-bottom:10px;">
                <strong style="color:#92400e; display:block; margin-bottom:5px;">📩 Contactos aportados por productores pendientes de validar (${pendientes.length})</strong>
                ${pendientes.map(t => {
                    const ap = t.contacto_aportado_productor_json || {};
                    return `
                        <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap; border-top:1px solid #fde68a; padding:5px 0; font-size:0.76rem;">
                            <div>
                                <strong>${esc(t.nombre_comercial)}</strong>
                                <div style="color:#78350f;">
                                    Oficial actual: WA ${esc(t.telefono_whatsapp || '-')} · Email ${esc(t.email || '-')}
                                </div>
                                <div style="color:#065f46; font-weight:700;">
                                    Propuesto por ${esc(ap.productor_nombre || 'Productor')}: WA ${esc(ap.telefono_whatsapp || '-')} · Email ${esc(ap.email || '-')}
                                </div>
                            </div>
                            <div style="display:flex; gap:5px;">
                                <button type="button" class="pm-btn pm-btn-sm pm-btn-ok radar-val-btn" data-id="${t.id}" data-acc="APROBAR">✓ Validar</button>
                                <button type="button" class="pm-btn pm-btn-sm radar-val-btn" data-id="${t.id}" data-acc="DESCARTAR">✕ Descartar</button>
                            </div>
                        </div>
                    `;
                }).join('')}
            </div>
        ` : '';

        const padronRows = (transportistasList || []).map(t => `
            <tr>
                <td><strong>${esc(t.nombre_comercial)}</strong><div style="font-size:0.69rem;color:var(--muted);">${esc(t.corredor_codigo || '-')} · ${esc(t.origen_dato || 'MANUAL_LAMDA')}</div></td>
                <td>${badgeRolRutaTorre(t)}</td>
                <td style="font-size:0.72rem;">
                    ${t.telefono_whatsapp ? `WA: ${esc(t.telefono_whatsapp)}` : ''}${t.telefono_fijo_comercial ? `<div>Fijo: ${esc(t.telefono_fijo_comercial)}</div>` : ''}${t.email ? `<div>${esc(t.email)}</div>` : ''}
                    ${t.tiene_aporte_pendiente ? `<span class="pm-badge" style="background:#fef3c7;color:#92400e;">📩 Aporte productor</span>` : ''}
                </td>
                <td style="font-size:0.71rem;">${esc(t.deposito_origen_direccion || t.zonas_cobertura || '-')}</td>
            </tr>
        `).join('');

        return `
            <div style="text-align:left; font-size:0.8rem; max-height:72vh; overflow-y:auto; padding-right:4px;">
                ${pendHtml}
                <div style="background:#f0f9ff; border:1px solid #bae6fd; border-radius:8px; padding:9px; margin-bottom:10px;">
                    <strong style="display:block; margin-bottom:6px;">🔎 Relevar expresos públicos por corredor (aprobación humana previa)</strong>
                    <div style="display:grid; grid-template-columns:1fr 1fr 1.15fr auto; gap:6px; align-items:end;">
                        <div>
                            <label style="font-size:0.7rem;font-weight:700;">Localidad origen</label>
                            <input id="rad-loc" class="pm-input" style="padding:5px 7px; font-size:0.78rem;" value="${esc(preset.localidad || 'Gualeguaychú')}" placeholder="Ej: Gualeguaychú">
                        </div>
                        <div>
                            <label style="font-size:0.7rem;font-weight:700;">Provincia</label>
                            <input id="rad-prov" class="pm-input" style="padding:5px 7px; font-size:0.78rem;" value="${esc(preset.provincia || 'Entre Ríos')}" placeholder="Ej: Entre Ríos">
                        </div>
                        <div>
                            <label style="font-size:0.7rem;font-weight:700;">Alcance</label>
                            <select id="rad-tipo" class="pm-select" style="padding:5px 7px; font-size:0.78rem;">
                                <option value="CORREDOR_ORIGEN" ${preset.tipo_busqueda !== 'TRAMO_2_CABA_LP' ? 'selected' : ''}>Corredor Origen → CABA / LP</option>
                                <option value="TRAMO_2_CABA_LP" ${preset.tipo_busqueda === 'TRAMO_2_CABA_LP' ? 'selected' : ''}>Tramo 2 (CTC Soldati / CABA → LP)</option>
                            </select>
                        </div>
                        <button type="button" class="pm-btn pm-btn-sm pm-btn-primary" id="rad-buscar-btn">🔎 Buscar</button>
                    </div>
                    <div id="rad-resultados" style="margin-top:8px;"></div>
                </div>

                <strong style="display:block; margin-bottom:4px;">Padrón Activo por Corredor (${transportistasList.length})</strong>
                <div class="pm-table-wrap">
                    <table class="pm-table" style="font-size:0.75rem;">
                        <thead><tr><th>Transporte</th><th>Rol ruta</th><th>Contactos públicos</th><th>Depósito / Cobertura</th></tr></thead>
                        <tbody>${padronRows || '<tr><td colspan="4" style="color:var(--muted);">Sin transportistas cargados.</td></tr>'}</tbody>
                    </table>
                </div>
            </div>
        `;
    };

    await Swal.fire({
        title: '🔎 Radar y Directorio de Transportes',
        width: 920,
        html: renderHtml(),
        confirmButtonText: 'Cerrar',
        didOpen: () => {
            document.querySelectorAll('.radar-val-btn').forEach(btn => {
                btn.addEventListener('click', async () => {
                    try {
                        await apiPool(`/transportistas/${btn.dataset.id}/validar-aporte`, {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({ accion: btn.dataset.acc })
                        });
                        await recargarTodo();
                        await abrirModalRadarTransportes(preset);
                    } catch (e) {
                        Swal.showValidationMessage(e.message);
                    }
                });
            });

            document.getElementById('rad-buscar-btn')?.addEventListener('click', async () => {
                const resDiv = document.getElementById('rad-resultados');
                resDiv.innerHTML = `<div style="font-size:0.76rem;color:#0369a1;">⏳ Consultando Gemini Grounding + OpenStreetMap + respaldo regional...</div>`;
                try {
                    const r = await apiPool('/transportistas/radar-publico', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({
                            localidad: document.getElementById('rad-loc').value,
                            provincia: document.getElementById('rad-prov').value,
                            tipo_busqueda: document.getElementById('rad-tipo').value
                        })
                    });
                    ultimosCandidatos = r.data?.candidatos || [];
                    const fc = r.data?.fuentes_consultadas || {};
                    if (ultimosCandidatos.length === 0) {
                        resDiv.innerHTML = `<div style="font-size:0.76rem;color:var(--muted);">No se encontraron nuevos candidatos públicos.</div>`;
                        return;
                    }
                    resDiv.innerHTML = `
                        <div style="font-size:0.7rem;color:#475569;margin-bottom:5px;">
                            Fuentes: Gemini Grounding (${fc.gemini_grounding ? '✅' : esc(fc.gemini_motivo || 'off')}) · OSM (${fc.nominatim_count || 0}) · Curado (${fc.respaldo_count || 0})
                        </div>
                        <div style="display:flex;flex-direction:column;gap:4px;max-height:190px;overflow-y:auto;margin-bottom:6px;">
                            ${ultimosCandidatos.map((c, idx) => `
                                <label style="display:flex;align-items:flex-start;gap:7px;background:#fff;border:1px solid #cbd5e1;border-radius:7px;padding:6px 8px;cursor:pointer;font-size:0.74rem;">
                                    <input type="checkbox" class="rad-cand-chk" value="${idx}" ${c.ya_existe ? '' : 'checked'}>
                                    <div style="flex:1;">
                                        <strong>${esc(c.nombre_comercial)}</strong>
                                        ${c.ya_existe ? `<span class="pm-badge pm-badge-muted">Ya existe → Enriquecer vacíos</span>` : `<span class="pm-badge pm-badge-ok">Nuevo</span>`}
                                        <span class="pm-badge pm-badge-info">${esc(c.fuente_radar || '')}</span>
                                        <div style="color:#475569;font-size:0.7rem;">
                                            ${esc(c.rol_ruta || '')}${c.deposito_origen_direccion ? ` · ${esc(c.deposito_origen_direccion)}` : ''}${c.telefono_fijo_comercial ? ` · Tel ${esc(c.telefono_fijo_comercial)}` : ''}${c.telefono_whatsapp ? ` · WA ${esc(c.telefono_whatsapp)}` : ''}
                                        </div>
                                    </div>
                                </label>
                            `).join('')}
                        </div>
                        <button type="button" class="pm-btn pm-btn-sm pm-btn-ok" id="rad-inc-btn">✅ Incorporar seleccionados al padrón</button>
                    `;
                    document.getElementById('rad-inc-btn')?.addEventListener('click', async () => {
                        const sel = Array.from(document.querySelectorAll('.rad-cand-chk:checked')).map(el => ultimosCandidatos[Number(el.value)]).filter(Boolean);
                        if (sel.length === 0) return;
                        try {
                            const incR = await apiPool('/transportistas/incorporar-radar', {
                                method: 'POST',
                                headers: { 'Content-Type': 'application/json' },
                                body: JSON.stringify({ candidatos: sel })
                            });
                            await recargarTodo();
                            Swal.fire({
                                icon: 'success',
                                title: 'Padrón actualizado',
                                text: `Incorporados: ${incR.data?.incorporados?.length || 0} · Enriquecidos: ${incR.data?.enriquecidos?.length || 0}`,
                                timer: 2000,
                                showConfirmButton: false
                            });
                            if (typeof preset.onAfterIncorporate === 'function') {
                                await preset.onAfterIncorporate();
                            }
                        } catch (e) {
                            Swal.showValidationMessage(e.message);
                        }
                    });
                } catch (e) {
                    resDiv.innerHTML = `<div style="color:#b91c1c;font-size:0.75rem;">${esc(e.message)}</div>`;
                }
            });
        }
    });
}

async function abrirModalNuevaCampana() {
    if (productoresList.length === 0) {
        return Swal.fire('Primero cargá un Productor', '', 'info');
    }
    const prodOpts = productoresList.map(p => `<option value="${p.id}">${esc(p.nombre_marca)} (${esc(p.razon_social)})</option>`).join('');
    const { value: form } = await Swal.fire({
        title: '+ Nueva Campaña Pool Mayorista',
        html: `
            <select id="nc-prod" class="swal2-select" style="width:100%;margin-bottom:6px;">${prodOpts}</select>
            <input id="nc-tit" class="swal2-input" placeholder="Título comercial">
            <input id="nc-prod-nom" class="swal2-input" placeholder="Producto (ej: Nuez Pecán Pelada)">
            <input id="nc-env" class="swal2-input" value="Caja lisa 10 kg netos (2x5 kg al vacío)">
            <input id="nc-min" type="number" class="swal2-input" value="1" placeholder="Mínimo inicial (1 en V2)">
            <input id="nc-max" type="number" class="swal2-input" value="20" placeholder="Total cajas comprometidas del viaje">
        `,
        showCancelButton: true,
        preConfirm: () => ({
            productor_id: Number(document.getElementById('nc-prod').value),
            titulo_comercial: document.getElementById('nc-tit').value,
            producto_nombre: document.getElementById('nc-prod-nom').value,
            tipo_envase: document.getElementById('nc-env').value,
            cupo_minimo_cajas: Number(document.getElementById('nc-min').value),
            cupo_maximo_cajas: Number(document.getElementById('nc-max').value) || null
        })
    });
    if (!form || !form.titulo_comercial) return;
    try {
        const res = await apiPool('/campanas', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(form) });
        campanaActivaId = res.data.id;
        await recargarTodo();
    } catch (err) {
        Swal.fire('Error', err.message, 'error');
    }
}

// ---------------------------------------------------------------------------
// V2 HANDLERS: ACUERDO MARCO, PORTAL PRODUCTOR, KILL-SWITCH, AMPLIACION, REMANENTE, MODERACION
// ---------------------------------------------------------------------------

async function abrirModalProductoresYAccesos() {
    if (productoresList.length === 0) {
        return Swal.fire('Sin productores', 'Primero cargá un productor con + Productor.', 'info');
    }
    const rowsHtml = productoresList.map(p => {
        const nivelTxt = p.nivel_confianza_cobro === 'NIVEL_2_INMEDIATO' ? 'Nivel 2 · Inmediato' : 'Nivel 1 · Contra guía';
        const autoTxt = p.puede_publicar_autonomo !== false ? 'Autónomo' : 'Con revisión';
        return `
            <tr>
                <td>
                    <strong>${esc(p.nombre_marca)}</strong>
                    <div style="font-size:0.72rem; color:#64748b;">${esc(p.razon_social)} · CUIT ${esc(p.cuit)}</div>
                </td>
                <td style="font-size:0.76rem;">
                    <div><strong>${nivelTxt}</strong></div>
                    <div style="color:#64748b;">Com. ${Number(p.comision_default_porcentaje ?? 8)}% · ${autoTxt}</div>
                    <div style="margin-top:3px;display:flex;gap:4px;flex-wrap:wrap;">
                        ${p.arca_delegacion_estado === 'ACTIVA' ? `<span class="pm-badge pm-badge-ok">✅ ARCA PV ${String(p.arca_pto_vta_ws || 0).padStart(4, '0')}</span>` : `<span class="pm-badge pm-badge-muted">ARCA sin delegar</span>`}
                        ${p.cbu || p.alias_bancario ? `<span class="pm-badge pm-badge-info">🏦 CBU/Alias</span>` : `<span class="pm-badge" style="background:#fef3c7;color:#92400e;">Sin CBU</span>`}
                    </div>
                </td>
                <td>
                    <div style="display:flex; gap:5px; flex-wrap:wrap;">
                        <button type="button" class="pm-btn pm-btn-sm pm-btn-piloto" onclick="Swal.close(); abrirChecklistPreviaProductor(${p.id});">📋 Previa</button>
                        <button type="button" class="pm-btn pm-btn-sm pm-btn-piloto" onclick="Swal.close(); abrirModalVidrieraProductor(${p.id});">🏛️ Vidriera</button>
                        <button type="button" class="pm-btn pm-btn-sm" onclick="Swal.close(); abrirModalEditarAcuerdoProductor(${p.id});">⚙️ Acuerdo Marco</button>
                        <button type="button" class="pm-btn pm-btn-sm pm-btn-primary" onclick="Swal.close(); enviarOabrirAccesoProductor(${p.id}, true);">📲 Enviar Acceso</button>
                        <button type="button" class="pm-btn pm-btn-sm pm-btn-ok" onclick="enviarOabrirAccesoProductor(${p.id}, false);">👁️ Abrir Portal</button>
                        <button type="button" class="pm-btn pm-btn-sm" onclick="Swal.close(); regenerarTokenProductorPrompt(${p.id});" title="Revoca el link anterior y genera uno nuevo">🔄 Regenerar Link</button>
                        <button type="button" class="pm-btn pm-btn-sm" onclick="Swal.close(); limpiarEnsayosPrivadosPrompt(${p.id});" title="Archiva borradores y ensayos privados sin pagos reales preservando Vidriera, CBU, ARCA y link estable">🧹 Limpiar Ensayos</button>
                        ${labNetworkInfo?.es_laboratorio ? `<button type="button" class="pm-btn pm-btn-sm pm-btn-danger" onclick="Swal.close(); resetearProductorEstadoCeroLabPrompt(${p.id});">🧹 Estado Cero (Lab)</button>` : ''}
                    </div>
                </td>
            </tr>
        `;
    }).join('');

    await Swal.fire({
        title: '🏭 Productores y Accesos Independientes',
        width: 820,
        html: `
            <p style="font-size:0.8rem; color:#64748b; text-align:left; margin-top:0;">
                Cada productor opera en su <b>Portal Multi-Viaje aislado</b> (<code>/pool/productor/...</code>), completamente independiente del portal B2B de clientes.
            </p>
            <div style="max-height:380px; overflow-y:auto; text-align:left;">
                <table class="pm-table" style="width:100%;">
                    <thead><tr><th>Productor</th><th>Acuerdo Marco</th><th>Portal Independiente</th></tr></thead>
                    <tbody>${rowsHtml}</tbody>
                </table>
            </div>
        `,
        showConfirmButton: true,
        confirmButtonText: 'Cerrar'
    });
}

async function enviarOabrirAccesoProductor(productorId, abrirModalEnvio = true) {
    try {
        const res = await apiPool(`/productores/${productorId}/portal-token`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                base_url: (labNetworkInfo && labNetworkInfo.es_laboratorio) ? obtenerBasePortalPc() : '',
                regenerar: false
            })
        });
        const tok = res.data?.token;
        const p = res.data?.productor || productoresList.find(x => Number(x.id) === Number(productorId)) || {};
        if (!tok?.url_portal) throw new Error('No se pudo generar el enlace del productor.');

        if (!abrirModalEnvio) {
            window.open(tok.url_portal, '_blank', 'noopener');
            return;
        }
        await abrirModalOmnicanalPool({
            titulo: `Portal Único del Productor · ${p.nombre_marca || ''}`,
            urlEnlace: tok.url_portal,
            qrDataUrl: tok.qr_data_url,
            waDefault: p.telefono_whatsapp || '',
            emailDefault: p.email || '',
            asuntoDefault: `Acceso a tu Portal de Productor — Pool Mayorista LAMDA`,
            mensajeDefault: `Hola ${p.contacto_nombre || p.nombre_marca || ''}, desde este enlace único e independiente podés publicar envíos, responder consultas y acreditar transferencias:\n${tok.url_portal}`,
            contextoActor: 'PRODUCTOR'
        });
    } catch (err) {
        Swal.fire('Error', err.message, 'error');
    }
}

async function abrirModalEditarAcuerdoProductor(productorId = null) {
    if (productoresList.length === 0) {
        return Swal.fire('Sin productores', 'Primero cargá un productor.', 'info');
    }
    const selProd = productoresList.find(p => Number(p.id) === Number(productorId || detalleActual?.campana?.productor_id)) || productoresList[0];
    const prodOpts = productoresList.map(p => `<option value="${p.id}" ${Number(p.id) === Number(selProd.id) ? 'selected' : ''}>${esc(p.nombre_marca)} (${esc(p.cuit)})</option>`).join('');

    const swalRes = await Swal.fire({
        title: '⚙️ Acuerdo Marco & Portal Productor',
        html: `
            <div style="text-align:left; font-size:0.82rem; display:grid; gap:8px;">
                <label><b>Productor</b><select id="am-prod" class="swal2-select" style="width:100%; margin:4px 0;">${prodOpts}</select></label>
                <label><b>Nivel de Confianza de Cobro</b>
                    <select id="am-nivel" class="swal2-select" style="width:100%; margin:4px 0;">
                        <option value="NIVEL_1_CONTRA_GUIA" ${selProd.nivel_confianza_cobro !== 'NIVEL_2_INMEDIATO' ? 'selected' : ''}>Nivel 1 · Cobro recién contra guía confirmada</option>
                        <option value="NIVEL_2_INMEDIATO" ${selProd.nivel_confianza_cobro === 'NIVEL_2_INMEDIATO' ? 'selected' : ''}>Nivel 2 · Cobro inmediato al reservar</option>
                    </select>
                </label>
                <div style="display:grid; grid-template-columns:1fr 1fr; gap:6px;">
                    <label><b>Comisión % s/ neto</b><input id="am-com" type="number" step="0.5" class="swal2-input" style="width:100%;margin:4px 0;" value="${Number(selProd.comision_default_porcentaje ?? 8)}"></label>
                    <label><b>Piso $/caja</b><input id="am-min" type="number" step="100" class="swal2-input" style="width:100%;margin:4px 0;" value="${Number(selProd.comision_minima_por_caja ?? 0)}"></label>
                </div>
                <div style="display:grid; grid-template-columns:1fr 1fr; gap:6px;">
                    <label><b>Cupo máx. inicial (cajas)</b><input id="am-cupo" type="number" class="swal2-input" style="width:100%;margin:4px 0;" value="${Number(selProd.cupo_max_cajas_por_viaje ?? 500)}"></label>
                    <label><b>% Seña por defecto</b><input id="am-sena" type="number" class="swal2-input" style="width:100%;margin:4px 0;" value="${Number(selProd.porcentaje_sena_default ?? 30)}"></label>
                </div>
                <label style="display:flex; align-items:center; gap:6px;">
                    <input id="am-auto" type="checkbox" ${selProd.puede_publicar_autonomo !== false ? 'checked' : ''}>
                    Habilitar publicación autónoma sin revisión previa de LAMDA
                </label>
                <label style="display:flex; align-items:center; gap:6px;">
                    <input id="am-vig" type="checkbox" ${selProd.acuerdo_marco_vigente !== false ? 'checked' : ''}>
                    Acuerdo Marco vigente
                </label>
                <label><b>ID Proveedor en Compras (UUID opcional)</b>
                    <input id="am-sup" class="swal2-input" style="width:100%;margin:4px 0;" value="${esc(selProd.proveedor_supabase_id || '')}" placeholder="UUID Supabase sistema-gestion-proveedores-2">
                </label>
            </div>
        `,
        showCancelButton: true,
        showDenyButton: true,
        confirmButtonText: '💾 Guardar Acuerdo',
        denyButtonText: '🔗 Emitir Link Portal Productor',
        preConfirm: () => ({
            productor_id: Number(document.getElementById('am-prod').value),
            nivel_confianza_cobro: document.getElementById('am-nivel').value,
            comision_default_porcentaje: Number(document.getElementById('am-com').value),
            comision_minima_por_caja: Number(document.getElementById('am-min').value),
            cupo_max_cajas_por_viaje: Number(document.getElementById('am-cupo').value),
            porcentaje_sena_default: Number(document.getElementById('am-sena').value),
            puede_publicar_autonomo: document.getElementById('am-auto').checked,
            acuerdo_marco_vigente: document.getElementById('am-vig').checked,
            proveedor_supabase_id: document.getElementById('am-sup').value.trim() || null
        })
    });

    if (swalRes.isConfirmed && swalRes.value) {
        const form = swalRes.value;
        try {
            await apiPool(`/productores/${form.productor_id}/acuerdo-marco`, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(form)
            });
            Swal.fire('Acuerdo Marco guardado', '', 'success');
            await recargarTodo();
        } catch (err) {
            Swal.fire('Error', err.message, 'error');
        }
        return;
    }

    if (!swalRes.isDenied) return;
    const prodSelId = selProd.id;
    try {
        const res = await apiPool(`/productores/${prodSelId}/portal-token`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({})
        });
        const tok = res.data?.token;
        const p = res.data?.productor || selProd;
        if (tok?.url_portal) {
            await abrirModalOmnicanalPool({
                titulo: `Portal Único del Productor · ${p.nombre_marca}`,
                urlEnlace: tok.url_portal,
                qrDataUrl: tok.qr_data_url,
                waDefault: p.telefono_whatsapp || '',
                emailDefault: p.email || '',
                asuntoDefault: `Acceso a tu Portal de Productor — Pool Mayorista LAMDA`,
                mensajeDefault: `Hola ${p.contacto_nombre || p.nombre_marca}, desde este enlace único podés publicar tus envíos, responder consultas y acreditar transferencias:\n${tok.url_portal}`,
                contextoActor: 'PRODUCTOR'
            });
        }
    } catch (_) {}
}

async function toggleKillSwitchCampana(pausar) {
    let motivo = '';
    if (pausar) {
        const r = await Swal.fire({
            title: '⏸️ Pausar publicación preventivamente',
            input: 'text',
            inputPlaceholder: 'Motivo de pausa operativa (visible en alerta)...',
            showCancelButton: true,
            confirmButtonText: 'Pausar ahora',
            confirmButtonColor: '#dc2626'
        });
        if (!r.isConfirmed || !r.value || String(r.value).trim().length < 5) return;
        motivo = r.value.trim();
    }
    try {
        await apiPool(`/campanas/${campanaActivaId}/pausar`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ pausar, motivo })
        });
        await recargarTodo();
    } catch (err) {
        Swal.fire('Error', err.message, 'error');
    }
}

async function descartarCampanaEnsayoPrompt() {
    const c = detalleActual?.campana;
    if (!c) return;
    const r = await Swal.fire({
        title: `🗑️ Descartar "${c.codigo}"`,
        text: 'Se ocultará del Portal del Productor y de la lista activa de la Torre. Solo aplica si no hay pagos acreditados.',
        input: 'text',
        inputValue: 'Prueba / ensayo descartado',
        showCancelButton: true,
        confirmButtonText: 'Descartar ahora',
        confirmButtonColor: '#dc2626'
    });
    if (!r.isConfirmed) return;
    try {
        await apiPool(`/campanas/${campanaActivaId}/descartar-ensayo`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ motivo: r.value || 'Descartado desde Torre' })
        });
        campanaActivaId = null;
        await recargarTodo();
        Swal.fire({ icon: 'success', title: 'Borrador / prueba descartado', timer: 1800, showConfirmButton: false });
    } catch (err) {
        Swal.fire('No se pudo descartar', err.message, 'error');
    }
}

async function reabrirEnsayoPrivadoPrompt() {
    const c = detalleActual?.campana;
    if (!c) return;
    const r = await Swal.fire({
        title: `🔓 Reabrir ensayo "${c.codigo}"`,
        text: 'Descongela el lote para editar precios, cajas o flete nuevamente (solo permitido en ENSAYO_PRIVADO sin pagos acreditados).',
        icon: 'question',
        showCancelButton: true,
        confirmButtonText: 'Reabrir a edición'
    });
    if (!r.isConfirmed) return;
    try {
        await apiPool(`/campanas/${campanaActivaId}/reabrir-ensayo`, { method: 'POST' });
        await recargarTodo();
        Swal.fire({ icon: 'success', title: 'Ensayo reabierto', text: 'Ya podés modificar flete, precios o cajas.', timer: 2000, showConfirmButton: false });
    } catch (err) {
        Swal.fire('No se pudo reabrir', err.message, 'error');
    }
}

async function cambiarVisibilidadCongeladaPrompt(nuevaVis) {
    const c = detalleActual?.campana;
    if (!c) return;
    const r = await Swal.fire({
        title: `Cambiar visibilidad a ${nuevaVis}`,
        text: nuevaVis === 'SOLO_PILOTO'
            ? 'El lote pasará a ser visible únicamente para clientes B2B habilitados en el anillo piloto.'
            : `Nueva visibilidad: ${nuevaVis}`,
        icon: 'question',
        showCancelButton: true,
        confirmButtonText: 'Confirmar'
    });
    if (!r.isConfirmed) return;
    try {
        await apiPool(`/campanas/${campanaActivaId}/visibilidad`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ visibilidad_campana: nuevaVis })
        });
        await recargarTodo();
        Swal.fire({ icon: 'success', title: `Visibilidad actualizada a ${nuevaVis}`, timer: 1800, showConfirmButton: false });
    } catch (err) {
        Swal.fire('No se pudo cambiar visibilidad', err.message, 'error');
    }
}

async function resetearProductorEstadoCeroLabPrompt(prodIdParam = null) {
    if (!labNetworkInfo?.es_laboratorio) return;
    if (productoresList.length === 0) {
        return Swal.fire('Sin productores', '', 'info');
    }
    let prodId = prodIdParam ? Number(prodIdParam) : null;
    if (!prodId) {
        const opts = productoresList.map(p => `<option value="${p.id}">${esc(p.nombre_marca)} (${esc(p.razon_social)})</option>`).join('');
        const sel = await Swal.fire({
            title: '🧹 Dejar productor en Estado Cero (Lab)',
            html: `<p style="font-size:0.82rem;color:#475569;">Elimina todos los lotes y pruebas del productor en <b>etiquetas_pruebas</b>, preservando su Presentación de Planta y link de portal.</p><select id="sw-rz-prod" class="swal2-select" style="width:100%;">${opts}</select>`,
            showCancelButton: true,
            confirmButtonText: 'Continuar',
            preConfirm: () => Number(document.getElementById('sw-rz-prod').value)
        });
        if (!sel.isConfirmed || !sel.value) return;
        prodId = sel.value;
    }
    const prod = productoresList.find(x => Number(x.id) === Number(prodId));
    const conf = await Swal.fire({
        title: `🧹 ¿Resetear "${prod?.nombre_marca || 'Productor'}" a Estado Cero?`,
        text: 'Se eliminarán sus lotes de prueba en etiquetas_pruebas. Su Vidriera Institucional y link del portal quedan intactos.',
        icon: 'warning',
        showCancelButton: true,
        confirmButtonText: 'Sí, dejar en Estado Cero',
        confirmButtonColor: '#dc2626'
    });
    if (!conf.isConfirmed) return;
    try {
        const res = await apiPool(`/productores/${prodId}/reset-estado-cero-lab`, { method: 'POST' });
        campanaActivaId = null;
        await recargarTodo();
        Swal.fire({
            icon: 'success',
            title: 'Productor en Estado Cero',
            text: `Se limpiaron ${res.data?.campanas_eliminadas || 0} lote(s). Presentación de Planta y link preservados.`,
            timer: 2600
        });
    } catch (err) {
        Swal.fire('No se pudo resetear', err.message, 'error');
    }
}

async function ampliarCupoAdminPrompt() {
    const r = await Swal.fire({
        title: '➕ Ampliar cupo / 2do pallet del viaje',
        input: 'number',
        inputValue: 10,
        inputAttributes: { min: 1 },
        showCancelButton: true,
        confirmButtonText: 'Sumar cajas'
    });
    if (!r.isConfirmed || !Number(r.value)) return;
    try {
        await apiPool(`/campanas/${campanaActivaId}/ampliar-cupo`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ cantidad_cajas_adicionales: Number(r.value) })
        });
        await recargarTodo();
        Swal.fire('Cupo ampliado', `Se sumaron ${r.value} cajas al viaje.`, 'success');
    } catch (err) {
        Swal.fire('Error', err.message, 'error');
    }
}

async function derivarSobranteACompras() {
    const c = detalleActual?.campana;
    if (!c) return;
    const { value: form } = await Swal.fire({
        title: `📦 Derivar sobrante de ${c.codigo} a Compras LAMDA`,
        html: `
            <div style="text-align:left; font-size:0.84rem;">
                <p style="margin-top:0;">Las cajas no vendidas en el Pool pasan al circuito tradicional de Proveedores con <b>0% comisión Pool</b>.</p>
                <label><b>Cajas sobrantes</b><input id="rem-cajas" type="number" min="1" class="swal2-input" style="width:100%;" value="${Number(c.cajas_sobrantes_detectadas || 1)}"></label>
                <label><b>Costo unitario neto acordado ($/caja)</b><input id="rem-costo" type="number" step="0.01" class="swal2-input" style="width:100%;" value="${Number(c.precio_prod_arribo_neto || c.precio_productor_neto_caja || 0)}"></label>
                <label><b>Modalidad acordada</b>
                    <select id="rem-mod" class="swal2-select" style="width:100%;">
                        <option value="CONSIGNACION_A_ROTACION">Consignación · Pago a medida que rota</option>
                        <option value="COMPRA_TRADICIONAL_PLAZO">Compra tradicional · Cuenta Corriente</option>
                    </select>
                </label>
            </div>
        `,
        showCancelButton: true,
        confirmButtonText: 'Derivar a Compras LAMDA',
        preConfirm: () => ({
            cajas_sobrantes: Number(document.getElementById('rem-cajas').value),
            costo_unitario_neto: Number(document.getElementById('rem-costo').value),
            modalidad_pago: document.getElementById('rem-mod').value
        })
    });
    if (!form) return;
    try {
        const res = await apiPool(`/campanas/${campanaActivaId}/derivar-remanente`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(form)
        });
        const der = res.data?.derivacion;
        await seleccionarCampana(campanaActivaId);
        Swal.fire(
            'Remanente derivado',
            `${der?.codigo_derivacion || ''} · Estado: ${der?.estado_puente || 'OK'} (Pedido #${der?.supabase_pedido_id || '-'} / Recepción #${der?.supabase_recepcion_id || '-'}).`,
            'success'
        );
    } catch (err) {
        Swal.fire('Error', err.message, 'error');
    }
}

async function moderarConsultaToggle(consultaId, visiblePublico) {
    let motivo = '';
    if (!visiblePublico) {
        const r = await Swal.fire({
            title: 'Ocultar consulta del muro público',
            input: 'text',
            inputPlaceholder: 'Motivo de moderación (opcional)...',
            showCancelButton: true,
            confirmButtonText: 'Ocultar'
        });
        if (!r.isConfirmed) return;
        motivo = r.value || '';
    }
    try {
        await apiPool(`/consultas/${consultaId}/moderar`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ visible_publico: visiblePublico, motivo })
        });
        await seleccionarCampana(campanaActivaId);
    } catch (err) {
        Swal.fire('Error', err.message, 'error');
    }
}

async function responderConsultaLamda(consultaId) {
    const r = await Swal.fire({
        title: 'Responder en el muro como Equipo LAMDA',
        input: 'textarea',
        inputPlaceholder: 'Aclaración operativa o logística visible para compradores...',
        showCancelButton: true,
        confirmButtonText: 'Publicar respuesta'
    });
    if (!r.isConfirmed || !String(r.value || '').trim()) return;
    try {
        await apiPool(`/consultas/${consultaId}/responder`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ texto_respuesta: String(r.value).trim() })
        });
        await seleccionarCampana(campanaActivaId);
    } catch (err) {
        Swal.fire('Error', err.message, 'error');
    }
}

// ---------------------------------------------------------------------------
// 6. TERMÓMETRO DE INTERÉS Y MODO OPERATIVO (PROXIMAMENTE | ACTIVO)
// ---------------------------------------------------------------------------

async function cargarTermometroInteresDataOnly() {
    const qp = new URLSearchParams();
    if (filtroInteresActivo && filtroInteresActivo !== 'TODOS') qp.set('filtro', filtroInteresActivo);
    if (busquedaInteres) qp.set('q', busquedaInteres);
    const res = await apiPool(`/termometro-interes?${qp.toString()}`);
    termometroInteresData = res.data || null;
    if (termometroInteresData?.configuracion) {
        configModoPool = termometroInteresData.configuracion;
    }
    return termometroInteresData;
}

async function cargarTermometroInteres() {
    try {
        await cargarTermometroInteresDataOnly();
        renderBarraLabActores();
        renderTabTermometroInteres();
    } catch (err) {
        Swal.fire('Error cargando Termómetro de Interés', err.message, 'error');
    }
}

function setFiltroInteres(filtro) {
    filtroInteresActivo = filtro || 'TODOS';
    document.querySelectorAll('#interes-filtros-group button[data-filtro]').forEach(btn => {
        const activo = btn.dataset.filtro === filtroInteresActivo;
        btn.classList.toggle('pm-btn-primary', activo);
    });
    cargarTermometroInteres();
}

let timerBusquedaInteres = null;
function onBuscarInteres(val) {
    busquedaInteres = String(val || '').trim();
    if (timerBusquedaInteres) clearTimeout(timerBusquedaInteres);
    timerBusquedaInteres = setTimeout(() => {
        cargarTermometroInteres();
    }, 220);
}

async function abrirModalVidrieraProductor(productorId) {
    const prod = productoresList.find(p => Number(p.id) === Number(productorId)) || detalleActual?.campana && {
        id: detalleActual.campana.productor_id,
        nombre_marca: detalleActual.campana.productor_marca,
        ...(detalleActual.vidriera_productor || {})
    };
    if (!prod) return Swal.fire('Productor no encontrado', '', 'error');
    const vid = (Number(detalleActual?.campana?.productor_id) === Number(productorId) && detalleActual?.vidriera_productor)
        ? detalleActual.vidriera_productor
        : prod;
    const badgesStr = Array.isArray(vid.certificaciones_badges) ? vid.certificaciones_badges.join(', ') : '';

    const swalRes = await Swal.fire({
        title: `🏛️ Vidriera Institucional · ${esc(prod.nombre_marca || '')}`,
        width: 660,
        html: `
            <div style="text-align:left; font-size:0.82rem; display:grid; gap:8px;">
                <label><b>Historia / Presentación institucional</b>
                    <textarea id="vp-desc" rows="3" class="pm-textarea">${esc(vid.descripcion_institucional || '')}</textarea>
                </label>
                <label><b>Planta, maquinaria y proceso productivo</b>
                    <textarea id="vp-proc" rows="2" class="pm-textarea">${esc(vid.planta_proceso_resumen || '')}</textarea>
                </label>
                <div style="display:grid; grid-template-columns:1fr 1fr 1fr; gap:6px;">
                    <label><b>RNE N°</b><input id="vp-rne" class="pm-input" value="${esc(vid.rne_numero || '')}"></label>
                    <label><b>RNPA resumen</b><input id="vp-rnpa" class="pm-input" value="${esc(vid.rnpa_resumen || '')}"></label>
                    <label><b>Años trayect.</b><input id="vp-anos" type="number" min="0" class="pm-input" value="${esc(vid.anos_trayectoria || '')}"></label>
                </div>
                <label><b>Sellos / Certificaciones (separados por coma)</b>
                    <input id="vp-badges" class="pm-input" value="${esc(badgesStr)}" placeholder="Ej: Sin TACC, RNE Vigente, Exportación, Buenas Prácticas">
                </label>
                <div style="display:grid; grid-template-columns:1fr 1fr; gap:6px;">
                    <label><b>URL Video institucional (YouTube/Vimeo/MP4)</b><input id="vp-vid" class="pm-input" value="${esc(vid.video_institucional_url || '')}"></label>
                    <label><b>Web / Instagram</b><input id="vp-web" class="pm-input" value="${esc(vid.sitio_web_instagram || '')}"></label>
                </div>
                <div style="background:#f8fafc; border:1px solid #cbd5e1; border-radius:8px; padding:8px;">
                    <div style="font-weight:700; margin-bottom:4px;">Subir archivo institucional (opcional)</div>
                    <div style="display:flex; gap:6px; flex-wrap:wrap; align-items:center;">
                        <select id="vp-file-cat" class="pm-select" style="width:auto; padding:4px 8px; font-size:0.78rem;">
                            <option value="FOTO_PLANTA_PRODUCTOR">📷 Foto Planta</option>
                            <option value="VIDEO_PLANTA_PRODUCTOR">🎬 Video Planta</option>
                            <option value="CERTIFICADO_PRODUCTOR">📄 Certificado (RNE/RNPA/Sin TACC)</option>
                            <option value="LOGO_PRODUCTOR">🏷️ Logo Marca</option>
                        </select>
                        <input id="vp-file" type="file" accept="image/*,video/*,application/pdf" style="font-size:0.78rem;">
                    </div>
                </div>
            </div>
        `,
        showCancelButton: true,
        confirmButtonText: '💾 Guardar Vidriera',
        preConfirm: () => ({
            descripcion_institucional: document.getElementById('vp-desc').value.trim(),
            planta_proceso_resumen: document.getElementById('vp-proc').value.trim(),
            rne_numero: document.getElementById('vp-rne').value.trim(),
            rnpa_resumen: document.getElementById('vp-rnpa').value.trim(),
            anos_trayectoria: document.getElementById('vp-anos').value.trim(),
            certificaciones_badges: document.getElementById('vp-badges').value,
            video_institucional_url: document.getElementById('vp-vid').value.trim(),
            sitio_web_instagram: document.getElementById('vp-web').value.trim(),
            file_cat: document.getElementById('vp-file-cat').value,
            file: document.getElementById('vp-file').files[0] || null
        })
    });
    if (!swalRes.isConfirmed || !swalRes.value) return;
    try {
        const f = swalRes.value;
        await apiPool(`/productores/${productorId}/vidriera`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                descripcion_institucional: f.descripcion_institucional,
                planta_proceso_resumen: f.planta_proceso_resumen,
                rne_numero: f.rne_numero,
                rnpa_resumen: f.rnpa_resumen,
                anos_trayectoria: f.anos_trayectoria || null,
                certificaciones_badges: f.certificaciones_badges,
                video_institucional_url: f.video_institucional_url,
                sitio_web_instagram: f.sitio_web_instagram
            })
        });
        if (f.file) {
            const fd = new FormData();
            fd.append('archivo', f.file);
            fd.append('categoria', f.file_cat);
            await apiPool(`/productores/${productorId}/archivos`, { method: 'POST', body: fd });
        }
        Swal.fire('Vidriera actualizada', 'Los datos institucionales quedaron persistidos para todos los lotes del productor.', 'success');
        await recargarTodo();
    } catch (err) {
        Swal.fire('Error guardando vidriera', err.message, 'error');
    }
}

async function abrirModalConfigOperativaPool() {
    const dep = configModoPool?.deposito_lamda || {
        direccion: 'Av. 19 N° 406, La Plata, Buenos Aires',
        lat: -34.9185940,
        lng: -57.9717865,
        horario_recepcion: 'Lunes a Viernes de 08:00 a 15:00 hs',
        referencia_acceso: 'Depósito central LAMDA · Av. 19 entre 40 y 41 (descarga directa en portón)'
    };
    const escDef = Array.isArray(configModoPool?.escala_comision_lamda_default) && configModoPool.escala_comision_lamda_default.length > 0
        ? configModoPool.escala_comision_lamda_default
        : ESCALA_COMISION_SUGERIDA;

    const r = await Swal.fire({
        title: '⚙️ Depósito LAMDA y Escala Default',
        width: 560,
        html: `
            <div style="text-align:left; font-size:0.82rem; display:flex; flex-direction:column; gap:8px;">
                <label style="font-weight:700;">Dirección oficial de descarga LAMDA
                    <input id="cfgop-dir" class="swal2-input" style="width:100%; margin:4px 0 0; font-size:0.85rem;" value="${esc(dep.direccion)}">
                </label>
                <div style="display:grid; grid-template-columns:1fr 1fr; gap:8px;">
                    <label style="font-weight:700;">Latitud
                        <input id="cfgop-lat" type="number" step="0.000001" class="swal2-input" style="width:100%; margin:4px 0 0; font-size:0.85rem;" value="${dep.lat}">
                    </label>
                    <label style="font-weight:700;">Longitud
                        <input id="cfgop-lng" type="number" step="0.000001" class="swal2-input" style="width:100%; margin:4px 0 0; font-size:0.85rem;" value="${dep.lng}">
                    </label>
                </div>
                <label style="font-weight:700;">Franja horaria habitual de recepción
                    <input id="cfgop-hor" class="swal2-input" style="width:100%; margin:4px 0 0; font-size:0.85rem;" value="${esc(dep.horario_recepcion)}">
                </label>
                <label style="font-weight:700;">Referencia de acceso
                    <input id="cfgop-ref" class="swal2-input" style="width:100%; margin:4px 0 0; font-size:0.85rem;" value="${esc(dep.referencia_acceso || '')}">
                </label>
                <label style="font-weight:700;">Escala predeterminada de Gestión LAMDA (JSON)
                    <textarea id="cfgop-escala" rows="3" class="swal2-textarea" style="width:100%; margin:4px 0 0; font-family:monospace; font-size:0.78rem;">${esc(JSON.stringify(escDef))}</textarea>
                </label>
            </div>
        `,
        showCancelButton: true,
        confirmButtonText: 'Guardar configuración',
        cancelButtonText: 'Cancelar',
        preConfirm: () => {
            let parsedEscala = null;
            try {
                parsedEscala = JSON.parse(document.getElementById('cfgop-escala').value || '[]');
            } catch (_) {
                Swal.showValidationMessage('JSON inválido en escala de gestión LAMDA.');
                return false;
            }
            return {
                deposito_lamda_direccion: document.getElementById('cfgop-dir').value,
                deposito_lamda_lat: document.getElementById('cfgop-lat').value,
                deposito_lamda_lng: document.getElementById('cfgop-lng').value,
                deposito_lamda_horario_recepcion: document.getElementById('cfgop-hor').value,
                deposito_lamda_referencia_acceso: document.getElementById('cfgop-ref').value,
                escala_comision_lamda_default: parsedEscala
            };
        }
    });
    if (!r.isConfirmed || !r.value) return;
    try {
        const res = await apiPool('/configuracion-operativa', {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(r.value)
        });
        configModoPool = res.data;
        Swal.fire({ icon: 'success', title: 'Configuración guardada', timer: 1500, showConfirmButton: false });
        renderTermometroInteres();
    } catch (err) {
        Swal.fire('Error', err.message, 'error');
    }
}

async function cambiarModoOperacionPool(nuevoModo) {
    const modoNorm = String(nuevoModo || '').toUpperCase();
    if (!['PROXIMAMENTE', 'PILOTO_CONTROLADO', 'ACTIVO'].includes(modoNorm)) return;
    const esLab = Boolean(configModoPool?.es_laboratorio ?? labNetworkInfo?.es_laboratorio);

    if (!esLab && modoNorm === 'ACTIVO') {
        const confProd = await Swal.fire({
            icon: 'warning',
            title: '¿Activar Pool Mayorista en Producción?',
            html: 'Los clientes B2B dejarán de ver la pantalla <strong>"Próximamente"</strong> y se habilitarán las rutas operativas y publicaciones activas.<br><br>Escribí <code>ACTIVAR</code> para confirmar.',
            input: 'text',
            inputPlaceholder: 'Escribí ACTIVAR',
            showCancelButton: true,
            confirmButtonText: 'Confirmar activación',
            cancelButtonText: 'Cancelar',
            preConfirm: (val) => {
                if (String(val || '').trim().toUpperCase() !== 'ACTIVAR') {
                    Swal.showValidationMessage('Debés escribir exactamente ACTIVAR');
                    return false;
                }
                return true;
            }
        });
        if (!confProd.isConfirmed) return;
    } else {
        const labels = {
            PROXIMAMENTE: {
                t: '¿Cambiar Pool Mayorista a modo "Próximamente"?',
                x: 'Todo el Portal B2B verá la pantalla "Próximamente" con el termómetro de interés.',
                b: 'Sí, poner en Próximamente'
            },
            PILOTO_CONTROLADO: {
                t: '¿Cambiar a "Piloto Controlado" (3 Anillos)?',
                x: 'Se habilitan los links de Productor/Transporte y únicamente los clientes B2B marcados como Piloto. El resto de la cartera sigue viendo "Próximamente".',
                b: 'Sí, activar Piloto Controlado'
            },
            ACTIVO: {
                t: '¿Cambiar Pool Mayorista a modo "ACTIVO"?',
                x: 'Se habilita la cartelera general para todos los clientes B2B.',
                b: 'Sí, poner en ACTIVO'
            }
        };
        const cfgL = labels[modoNorm];
        const conf = await Swal.fire({
            icon: 'question',
            title: cfgL.t,
            text: cfgL.x,
            showCancelButton: true,
            confirmButtonText: cfgL.b,
            cancelButtonText: 'Cancelar'
        });
        if (!conf.isConfirmed) return;
    }

    try {
        const res = await apiPool('/configuracion/modo', {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                modo_operacion: modoNorm,
                nota: `Cambio manual desde Torre de Control (${esLab ? 'Laboratorio' : 'Producción'})`
            })
        });
        configModoPool = res.data;
        await cargarTermometroInteres();
        Swal.fire({
            toast: true,
            position: 'top-end',
            icon: 'success',
            title: `Modo actualizado a ${modoNorm}`,
            showConfirmButton: false,
            timer: 2600
        });
    } catch (err) {
        Swal.fire('No se pudo cambiar el modo', err.message, 'error');
    }
}

let timerBuscarBunkerPiloto = null;
function buscarClientesBunkerPiloto(q) {
    if (timerBuscarBunkerPiloto) clearTimeout(timerBuscarBunkerPiloto);
    timerBuscarBunkerPiloto = setTimeout(async () => {
        const wrap = document.getElementById('piloto-bunker-resultados');
        if (!wrap) return;
        const term = String(q || '').trim();
        if (term.length < 2) {
            wrap.innerHTML = '';
            return;
        }
        try {
            const res = await apiPool(`/clientes-bunker-resumen?q=${encodeURIComponent(term)}`);
            const rows = res.data || [];
            if (rows.length === 0) {
                wrap.innerHTML = `<div style="font-size:0.78rem; color:var(--muted);">Sin resultados en Búnker para "${esc(term)}".</div>`;
                return;
            }
            const pilotoIds = new Set((termometroInteresData?.clientes_piloto || []).filter(x => x.habilitado).map(x => Number(x.bunker_cliente_id)));
            wrap.innerHTML = `
                <div style="background:#f8fafc; border:1px solid #cbd5e1; border-radius:8px; padding:8px; display:flex; flex-direction:column; gap:5px;">
                    ${rows.slice(0, 8).map(cli => {
                        const ya = pilotoIds.has(Number(cli.id));
                        return `
                            <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; font-size:0.8rem;">
                                <div><strong>${esc(cli.codigo_bunker_cliente)}</strong> · ${esc(cli.razon_social || cli.cliente_nombre)} <span style="color:var(--muted);">${esc(cli.cuit_cuil || '')}</span></div>
                                <button type="button" class="pm-btn pm-btn-sm ${ya ? 'pm-btn-danger' : 'pm-btn-piloto'}" onclick="toggleClientePilotoDesdeTorre(${cli.id}, ${!ya}, 'BUSCADOR_BUNKER')">
                                    ${ya ? 'Quitar Piloto' : '🧪 Habilitar Piloto'}
                                </button>
                            </div>
                        `;
                    }).join('')}
                </div>
            `;
        } catch (err) {
            wrap.innerHTML = `<div style="font-size:0.78rem; color:#dc2626;">${esc(err.message)}</div>`;
        }
    }, 250);
}

async function toggleClientePilotoDesdeTorre(bunkerClienteId, habilitar, origen = 'TERMOMETRO') {
    try {
        await apiPool('/clientes-piloto/toggle', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                bunker_cliente_id: Number(bunkerClienteId),
                habilitado: Boolean(habilitar),
                origen
            })
        });
        await cargarTermometroInteres();
        const srch = document.getElementById('piloto-bunker-search');
        if (srch && srch.value.trim().length >= 2) {
            buscarClientesBunkerPiloto(srch.value);
        }
    } catch (err) {
        Swal.fire('Error actualizando piloto', err.message, 'error');
    }
}

function fmtFechaCorta(iso) {
    if (!iso) return '—';
    try {
        return new Date(iso).toLocaleString('es-AR', {
            day: '2-digit',
            month: '2-digit',
            year: '2-digit',
            hour: '2-digit',
            minute: '2-digit'
        });
    } catch (_) {
        return String(iso);
    }
}

function badgeVotoInteres(voto) {
    if (voto === 'INTERESADO') {
        return '<span class="pm-badge pm-badge-ok">👍 Me interesa</span>';
    }
    if (voto === 'NO_INTERESADO') {
        return '<span class="pm-badge pm-badge-danger">👎 No me interesa</span>';
    }
    return '<span class="pm-badge pm-badge-warn">👀 Miró sin marcar</span>';
}

function renderTabTermometroInteres() {
    const bannerEl = document.getElementById('interes-modo-banner');
    const kpisEl = document.getElementById('interes-kpis-grid');
    const tablaEl = document.getElementById('interes-tabla-wrap');
    if (!bannerEl || !kpisEl || !tablaEl) return;

    const cfg = termometroInteresData?.configuracion || configModoPool || { modo_operacion: 'ACTIVO', es_proximamente: false };
    const modoCfg = String(cfg.modo_operacion || (cfg.es_proximamente ? 'PROXIMAMENTE' : 'ACTIVO')).toUpperCase();
    const bannerCls = modoCfg === 'PROXIMAMENTE' ? 'is-proximamente' : (modoCfg === 'PILOTO_CONTROLADO' ? 'is-piloto' : 'is-activo');
    const bannerTitle = modoCfg === 'PROXIMAMENTE'
        ? '🟡 MODO PRÓXIMAMENTE · Captura de Interés B2B'
        : (modoCfg === 'PILOTO_CONTROLADO'
            ? '🟣 PILOTO CONTROLADO (3 Anillos) · Ensayo con Productor y Clientes Invitados'
            : '🟢 MODO ACTIVO GENERAL · Circuito Multi-Actor Habilitado');
    const bannerDesc = modoCfg === 'PROXIMAMENTE'
        ? 'Todos los clientes ven la portada "Próximamente". Las rutas operativas están bloqueadas.'
        : (modoCfg === 'PILOTO_CONTROLADO'
            ? 'Links tokenizados de Productor/Transporte activos y solo los clientes B2B con Piloto habilitado ven el Pool. El resto sigue viendo "Próximamente".'
            : 'Toda la cartera B2B ve la cartelera general y opera reservas normalmente.');

    const k = termometroInteresData?.kpis || {
        total_visitantes: 0,
        total_interesados: 0,
        pct_interesados: 0,
        total_con_comentario: 0,
        pct_con_comentario: 0,
        total_sin_votar: 0,
        pct_sin_votar: 0,
        total_visitas_acumuladas: 0,
        total_clientes_piloto_activos: 0
    };
    const clientes = termometroInteresData?.clientes || [];
    const pilotosActivos = (termometroInteresData?.clientes_piloto || []).filter(x => x.habilitado);

    bannerEl.innerHTML = `
        <div class="pm-modo-banner ${bannerCls}">
            <div>
                <div style="font-weight:800; font-size:0.95rem; color:#0f172a;">${bannerTitle}</div>
                <div style="font-size:0.8rem; color:#334155; margin-top:3px;">
                    ${bannerDesc}
                    ${cfg.updated_at ? ` · Último cambio: ${esc(fmtFechaCorta(cfg.updated_at))} (${esc(cfg.updated_by_nombre || 'Sistema')})` : ''}
                </div>
            </div>
            <div style="display:flex; gap:6px; flex-wrap:wrap; align-items:center;">
                <button type="button" class="pm-btn pm-btn-sm ${modoCfg === 'PROXIMAMENTE' ? 'pm-btn-warn' : ''}" onclick="cambiarModoOperacionPool('PROXIMAMENTE')">🟡 Próximamente</button>
                <button type="button" class="pm-btn pm-btn-sm ${modoCfg === 'PILOTO_CONTROLADO' ? 'pm-btn-piloto' : ''}" onclick="cambiarModoOperacionPool('PILOTO_CONTROLADO')">🟣 Piloto Controlado</button>
                <button type="button" class="pm-btn pm-btn-sm ${modoCfg === 'ACTIVO' ? 'pm-btn-ok' : ''}" onclick="cambiarModoOperacionPool('ACTIVO')">🟢 Activo General</button>
                <button type="button" class="pm-btn pm-btn-sm" onclick="abrirModalConfigOperativaPool()">⚙️ Depósito y Escala</button>
            </div>
        </div>
    `;

    const pilotosWrap = document.getElementById('piloto-clientes-activos-wrap');
    if (pilotosWrap) {
        pilotosWrap.innerHTML = pilotosActivos.length === 0
            ? `<div style="font-size:0.78rem; color:var(--muted);">Ningún cliente B2B habilitado en el anillo piloto todavía.</div>`
            : `<div>${pilotosActivos.map(p => `
                <span class="pm-piloto-chip">
                    🧪 ${esc(p.codigo_bunker_cliente)} · ${esc(p.razon_social || p.cliente_nombre || '')}
                    <button type="button" title="Quitar de piloto" onclick="toggleClientePilotoDesdeTorre(${p.bunker_cliente_id}, false, 'CHIP')">✕</button>
                </span>
            `).join('')}</div>`;
    }

    kpisEl.innerHTML = `
        <div class="pm-kpi">
            <div class="pm-kpi-label">Clientes únicos que entraron</div>
            <div class="pm-kpi-val">${k.total_visitantes}</div>
            <div class="pm-kpi-sub">${k.total_visitas_acumuladas} ingreso(s) totales</div>
        </div>
        <div class="pm-kpi">
            <div class="pm-kpi-label">🧪 Clientes Piloto activos</div>
            <div class="pm-kpi-val" style="color:#7c3aed;">${k.total_clientes_piloto_activos || pilotosActivos.length}</div>
            <div class="pm-kpi-sub">Con acceso en Piloto Controlado</div>
        </div>
        <div class="pm-kpi">
            <div class="pm-kpi-label">👍 Marcaron "Me interesa"</div>
            <div class="pm-kpi-val" style="color:var(--ok);">${k.total_interesados}</div>
            <div class="pm-kpi-sub">${k.pct_interesados}% de los visitantes</div>
        </div>
        <div class="pm-kpi">
            <div class="pm-kpi-label">💬 Con comentario / sugerencia</div>
            <div class="pm-kpi-val" style="color:#7c3aed;">${k.total_con_comentario || 0}</div>
            <div class="pm-kpi-sub">${k.pct_con_comentario || 0}% de los visitantes</div>
        </div>
        <div class="pm-kpi">
            <div class="pm-kpi-label">👀 Miraron sin marcar</div>
            <div class="pm-kpi-val" style="color:var(--warn);">${k.total_sin_votar}</div>
            <div class="pm-kpi-sub">${k.pct_sin_votar}% pendiente</div>
        </div>
    `;

    if (clientes.length === 0) {
        tablaEl.innerHTML = `
            <div style="padding:26px; text-align:center; color:var(--muted); font-size:0.86rem;">
                Todavía no hay visitas o respuestas registradas con el filtro actual.
            </div>
        `;
        return;
    }

    tablaEl.innerHTML = `
        <table class="pm-table">
            <thead>
                <tr>
                    <th>Código</th>
                    <th>Cliente / Razón Social</th>
                    <th>Estado</th>
                    <th>Acceso Piloto</th>
                    <th>Comentario / Sugerencia</th>
                    <th style="text-align:center;">Ingresos</th>
                    <th>Última visita</th>
                    <th>Dispositivo</th>
                </tr>
            </thead>
            <tbody>
                ${clientes.map(c => `
                    <tr>
                        <td><strong>${esc(c.codigo_bunker_cliente)}</strong></td>
                        <td>
                            <div style="font-weight:700;">${esc(c.razon_social || 'Sin razón social')}</div>
                            ${c.email_usuario_portal ? `<div style="font-size:0.75rem; color:var(--muted);">${esc(c.email_usuario_portal)}</div>` : ''}
                        </td>
                        <td>${badgeVotoInteres(c.voto)}</td>
                        <td>
                            <button type="button" class="pm-switch-piloto ${c.es_cliente_piloto ? 'is-on' : ''}" onclick="toggleClientePilotoDesdeTorre(${c.bunker_cliente_id}, ${!c.es_cliente_piloto}, 'TERMOMETRO')">
                                ${c.es_cliente_piloto ? '🧪 Piloto ON' : '○ Habilitar'}
                            </button>
                        </td>
                        <td style="max-width:300px; white-space:normal; font-size:0.82rem; line-height:1.35;">
                            ${c.comentario
                                ? `<div style="color:#0f172a;">${esc(c.comentario)}</div>`
                                : '<span style="color:var(--muted);">—</span>'}
                        </td>
                        <td style="text-align:center; font-weight:700;">${Number(c.cantidad_visitas || 1)}</td>
                        <td style="font-size:0.8rem;">${esc(fmtFechaCorta(c.ultima_vista_at))}</td>
                        <td><span class="pm-badge pm-badge-info">${c.origen_dispositivo === 'MOVIL' ? '📱 Móvil' : (c.origen_dispositivo === 'PC' ? '💻 PC' : '—')}</span></td>
                    </tr>
                `).join('')}
            </tbody>
        </table>
    `;
}

// ---------------------------------------------------------------------------
// Ola 2 Logística: Compulsa Multi-Transporte & Compulsas Independientes (Pulmón)
// ---------------------------------------------------------------------------

function labelModoLogistica(modo) {
    switch (modo) {
        case 'ASUME_PRODUCTOR_PUESTO_LAMDA': return '🏭 Asume Productor (Puesto LAMDA)';
        case 'CONTRATA_PRODUCTOR_CON_COMPULSA': return '🤝 Contrata Productor c/ Compulsa';
        case 'MIXTO_POR_TRAMOS': return '🔀 Combinado Multi-Tramo';
        default: return '🚛 Contrata LAMDA Integral';
    }
}

async function abrirModalCompulsaCampana(campanaId) {
    const c = detalleActual?.campana;
    if (!c || Number(c.id) !== Number(campanaId)) return;
    try {
        let compId = detalleActual?.compulsa_flete?.compulsa?.id || c.compulsa_flete_activa_id;
        if (!compId) {
            const created = await apiPool('/compulsas', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    campana_id: c.id,
                    modo_contratacion_logistica: c.modo_contratacion_logistica || 'CONTRATA_LAMDA_INTEGRAL',
                    esquema_ruta: 'DIRECTO_O_COMBINADO',
                    valor_declarado_mercaderia: Number(c.valor_declarado_lote || 0) || Math.round(Number(c.cupo_maximo_cajas || c.cupo_minimo_cajas || 10) * Number(c.precio_productor_neto_caja || 0))
                })
            });
            compId = created.data?.compulsa?.id;
        }
        await abrirModalDetalleCompulsa(compId, { refrescarCampana: true });
    } catch (err) {
        Swal.fire('Error abriendo compulsa', err.message, 'error');
    }
}

async function abrirModalCompulsasIndependientes() {
    try {
        const res = await apiPool('/compulsas');
        const list = res.data || [];
        const productoresOpts = (productoresList || []).map(p => `<option value="${p.id}">${esc(p.nombre_marca)} (${esc(p.localidad || '')})</option>`).join('');

        await Swal.fire({
            title: '⚖️ Compulsas de Transporte (Lotes y Futuro Pulmón)',
            width: 780,
            html: `
                <div style="text-align:left; font-size:0.82rem;">
                    <div style="background:#f8fafc; border:1px solid #cbd5e1; border-radius:10px; padding:10px; margin-bottom:10px;">
                        <strong style="display:block; margin-bottom:6px;">+ Nueva Compulsa Anticipada (Reposición Pulmón / Guarda en Depósito LAMDA)</strong>
                        <div style="display:grid; grid-template-columns:1.3fr 1fr 1fr; gap:6px; margin-bottom:6px;">
                            <select id="cmp-new-prod" class="pm-select" style="padding:5px;">${productoresOpts}</select>
                            <select id="cmp-new-prop" class="pm-select" style="padding:5px;">
                                <option value="REPOSICION_PULMON_LAMDA">🔄 Reposición Pulmón LAMDA</option>
                                <option value="ENVIO_GUARDA_CONSIGNACION">🏬 Envío a Guarda / Consignación</option>
                                <option value="LOTE_POOL_VENTA">📦 Lote Pool Venta (sin campaña aún)</option>
                            </select>
                            <input id="cmp-new-cajas" type="number" min="1" value="54" class="pm-input" placeholder="Cajas">
                        </div>
                        <div style="display:grid; grid-template-columns:1.5fr 1fr 1fr auto; gap:6px;">
                            <input id="cmp-new-desc" class="pm-input" placeholder="Producto (ej. Nuez Pecán Pallet x 54 caj)">
                            <input id="cmp-new-peso" type="number" step="0.1" value="10.6" class="pm-input" placeholder="Kg bruto/cj">
                            <input id="cmp-new-val" type="number" step="100" value="0" class="pm-input" placeholder="Valor decl. $">
                            <button type="button" class="pm-btn pm-btn-primary pm-btn-sm" id="cmp-new-btn">Abrir</button>
                        </div>
                    </div>
                    <div class="pm-table-wrap">
                        <table class="pm-table">
                            <thead><tr><th>Código</th><th>Productor / Propósito</th><th>Carga</th><th>Ofertas</th><th>Estado</th><th></th></tr></thead>
                            <tbody>
                                ${list.length === 0 ? '<tr><td colspan="6" style="color:var(--muted);">Sin compulsas registradas aún.</td></tr>' : list.map(cm => `
                                    <tr>
                                        <td><strong>${esc(cm.codigo)}</strong></td>
                                        <td>${esc(cm.productor_marca)}<div style="font-size:0.71rem; color:var(--muted);">${esc(cm.proposito_traslado)}${cm.campana_codigo ? ` · ${esc(cm.campana_codigo)}` : ' · Desacoplada'}</div></td>
                                        <td>${cm.cajas_estimadas} cj (${cm.kilos_totales_estimados} kg)</td>
                                        <td>${cm.total_ofertas}/${cm.total_invitaciones}</td>
                                        <td>${badgeEstadoHtml(cm.estado)}</td>
                                        <td><button type="button" class="pm-btn pm-btn-sm" onclick="Swal.close(); abrirModalDetalleCompulsa(${cm.id}, { refrescarCampana: ${Boolean(cm.campana_id)} });">Abrir</button></td>
                                    </tr>
                                `).join('')}
                            </tbody>
                        </table>
                    </div>
                </div>
            `,
            confirmButtonText: 'Cerrar',
            didOpen: () => {
                document.getElementById('cmp-new-btn')?.addEventListener('click', async () => {
                    try {
                        const r = await apiPool('/compulsas', {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({
                                productor_id: Number(document.getElementById('cmp-new-prod').value),
                                proposito_traslado: document.getElementById('cmp-new-prop').value,
                                cajas_estimadas: Number(document.getElementById('cmp-new-cajas').value || 10),
                                producto_descripcion: document.getElementById('cmp-new-desc').value || 'Carga alimentaria palletizada',
                                peso_bruto_caja_kg: Number(document.getElementById('cmp-new-peso').value || 10.6),
                                valor_declarado_mercaderia: Number(document.getElementById('cmp-new-val').value || 0),
                                reutilizar_abierta: false
                            })
                        });
                        Swal.close();
                        await abrirModalDetalleCompulsa(r.data.compulsa.id, { refrescarCampana: false });
                    } catch (e) {
                        Swal.showValidationMessage(e.message);
                    }
                });
            }
        });
    } catch (err) {
        Swal.fire('Error', err.message, 'error');
    }
}

async function abrirModalDetalleCompulsa(compulsaId, { refrescarCampana = true } = {}) {
    try {
        const [detRes, trRes] = await Promise.all([
            apiPool(`/compulsas/${compulsaId}`),
            apiPool('/transportistas')
        ]);
        const det = detRes.data;
        const comp = det.compulsa;
        const cots = det.cotizaciones || [];
        const opciones = det.opciones_comparadas || [];
        const transportistas = trRes.data || [];
        const bloqueada = Boolean(comp.campana_congelada_at);

        const checkboxesTransp = transportistas.map(t => `
            <label style="display:flex; align-items:center; gap:6px; padding:4px 6px; border:1px solid #e2e8f0; border-radius:6px; background:#fff; cursor:pointer; font-size:0.78rem;">
                <input type="checkbox" class="cmp-inv-chk" value="${t.id}">
                <span><strong>${esc(t.nombre_comercial)}</strong></span>
                <span style="margin-left:auto; font-size:0.71rem; color:#475569;">${esc(t.confiabilidad?.badge_texto || '')}</span>
            </label>
        `).join('');

        await Swal.fire({
            title: `⚖️ ${esc(comp.codigo)} · Compulsa Multi-Transporte`,
            width: 920,
            html: `
                <div style="text-align:left; font-size:0.81rem; max-height:70vh; overflow-y:auto; padding-right:4px;">
                    <div style="background:#f0f9ff; border:1px solid #bae6fd; border-radius:8px; padding:8px 10px; margin-bottom:10px; display:flex; justify-content:space-between; flex-wrap:wrap; gap:6px;">
                        <div>
                            <strong>${esc(comp.producto_descripcion)}</strong> · ${comp.cajas_estimadas} cajas (${comp.kilos_totales_estimados} kg)
                            <div style="font-size:0.74rem; color:#0369a1;">${esc(comp.origen_direccion)} → ${esc(comp.destino_direccion)} · Valor decl.: ${fmtArs(comp.valor_declarado_mercaderia)}</div>
                        </div>
                        <div style="display:flex; gap:5px; align-items:center;">
                            <span class="pm-badge pm-badge-info">${esc(comp.proposito_traslado)}</span>
                            ${badgeEstadoHtml(comp.estado)}
                        </div>
                    </div>

                    ${!bloqueada ? `
                    <div style="display:grid; grid-template-columns:1fr 1fr; gap:10px; margin-bottom:10px;">
                        <div style="background:#f8fafc; border:1px solid #cbd5e1; border-radius:8px; padding:8px;">
                            <div style="display:flex; justify-content:space-between; align-items:center; gap:5px; margin-bottom:5px; flex-wrap:wrap;">
                                <strong>1. Invitar Transportistas (Links + Confiabilidad)</strong>
                                <button type="button" class="pm-btn pm-btn-sm" id="cmp-radar-ruta" style="font-size:0.7rem; padding:2px 6px;">🔎 Relevar expresos públicos de esta ruta</button>
                            </div>
                            <div style="display:flex; flex-direction:column; gap:4px; max-height:110px; overflow-y:auto; margin-bottom:6px;">${checkboxesTransp || '<span style="color:var(--muted);">Agregá transportes desde "+ Transporte".</span>'}</div>
                            <div style="display:flex; gap:5px; align-items:center;">
                                <select id="cmp-inv-tramo" class="pm-select" style="padding:4px 6px; font-size:0.75rem; flex:1;">
                                    <option value="RUTA_COMPLETA">Ruta completa / A confirmar</option>
                                    <option value="TRAMO_1_ORIGEN_CABECERA">Solo Tramo 1 (Origen → Cabecera)</option>
                                    <option value="TRAMO_2_CABECERA_DESTINO">Solo Tramo 2 (Cabecera → La Plata)</option>
                                </select>
                                <button type="button" class="pm-btn pm-btn-sm pm-btn-primary" id="cmp-inv-send">Invitar</button>
                            </div>
                        </div>
                        <div style="background:#f8fafc; border:1px solid #cbd5e1; border-radius:8px; padding:8px;">
                            <strong style="display:block; margin-bottom:5px;">2. + Oferta Manual / Tramo 2 Flota Propia LAMDA</strong>
                            <div style="display:grid; grid-template-columns:1.2fr 1fr; gap:5px; margin-bottom:5px;">
                                <input id="cmp-man-nombre" class="pm-input" style="padding:5px; font-size:0.75rem;" placeholder="Transporte (ej. Flota LAMDA)">
                                <select id="cmp-man-origen" class="pm-select" style="padding:5px; font-size:0.75rem;">
                                    <option value="MANUAL_ASISTIDA_LAMDA">Manual Asistida</option>
                                    <option value="FLOTA_PROPIA_LAMDA">Flota Propia LAMDA</option>
                                </select>
                            </div>
                            <div style="display:grid; grid-template-columns:1fr 1fr 0.7fr; gap:5px; margin-bottom:5px;">
                                <select id="cmp-man-tramo" class="pm-select" style="padding:5px; font-size:0.74rem;">
                                    <option value="TRAMO_2_CABECERA_DESTINO">Tramo 2 (Cab. → LP)</option>
                                    <option value="TRAMO_1_ORIGEN_CABECERA">Tramo 1 (Orig. → Cab.)</option>
                                    <option value="RUTA_COMPLETA">Directo Completo</option>
                                </select>
                                <input id="cmp-man-neto" type="number" step="0.01" min="0" class="pm-input" style="padding:5px; font-size:0.75rem;" placeholder="Neto $">
                                <input id="cmp-man-dias" type="number" min="0" value="1" class="pm-input" style="padding:5px; font-size:0.75rem;" placeholder="Días">
                            </div>
                            <div style="display:flex; justify-content:space-between; gap:5px;">
                                <input id="cmp-man-seg" type="number" step="0.01" min="0" value="0" class="pm-input" style="padding:5px; font-size:0.74rem; width:120px;" placeholder="Seguro adic. $">
                                <button type="button" class="pm-btn pm-btn-sm" id="cmp-man-add">+ Agregar oferta</button>
                            </div>
                        </div>
                    </div>` : ''}

                    <div style="margin-bottom:10px;">
                        <strong style="display:block; margin-bottom:4px;">Ofertas Recibidas (${cots.length})</strong>
                        <div class="pm-table-wrap">
                            <table class="pm-table" style="font-size:0.76rem;">
                                <thead><tr><th>Transporte</th><th>Tramo / Condiciones</th><th>Neto (Base+Seg)</th><th>IVA / Factura</th><th>Confiab.</th><th>Estado</th></tr></thead>
                                <tbody>
                                    ${cots.length === 0 ? '<tr><td colspan="6" style="color:var(--muted);">Aún no hay invitaciones ni ofertas.</td></tr>' : cots.map(fc => `
                                        <tr>
                                            <td><strong>${esc(fc.nombre_transporte_snapshot)}</strong><div style="font-size:0.7rem; color:var(--muted);">${esc(fc.plazo_transito_dias ? `${fc.plazo_transito_dias}d` : '-')}${fc.frecuencia_salidas_texto ? ` · ${esc(fc.frecuencia_salidas_texto)}` : ''}</div></td>
                                            <td>
                                                <span class="pm-badge pm-badge-muted">${esc(fc.tramo_cotizado)}</span>
                                                ${(fc.alertas_operativas || []).map(a => `<div style="font-size:0.69rem; color:${a.nivel === 'danger' ? '#b91c1c' : '#92400e'};">• ${esc(a.texto)}</div>`).join('')}
                                            </td>
                                            <td>${fc.monto_neto > 0 ? `<strong>${fmtArs(fc.monto_neto)}</strong>${fc.seguro_monto_neto > 0 ? `<div style="font-size:0.69rem; color:var(--muted);">Base ${fmtArs(fc.tarifa_base_neta)} + Seg ${fmtArs(fc.seguro_monto_neto)}</div>` : ''}` : '-'}</td>
                                            <td>${Number(fc.alicuota_iva)}% · ${esc(fc.factura_a_nombre_de)}</td>
                                            <td>${esc(fc.confiabilidad?.badge_texto || '-')}</td>
                                            <td>${badgeEstadoHtml(fc.estado)}</td>
                                        </tr>
                                    `).join('')}
                                </tbody>
                            </table>
                        </div>
                    </div>

                    <div>
                        <strong style="display:block; margin-bottom:4px;">🏆 Ranking Comparativo (Directo vs Empalme Tramo 1 + Tramo 2)</strong>
                        ${opciones.length === 0
                            ? `<div style="color:var(--muted); padding:6px; background:#f8fafc; border-radius:6px;">${(det.tramo1_sin_tramo2 || []).length > 0 ? '⚠️ Hay ofertas que descargan en cabecera intermedia. Cargá un Tramo 2 (Expreso local o Flota Propia LAMDA) para comparar la ruta completa.' : 'Sin combinaciones evaluables aún.'}</div>`
                            : opciones.map((op, i) => `
                                <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap; border:${op.es_adjudicada ? '2px solid #059669' : (i === 0 ? '1px solid #0284c7' : '1px solid #cbd5e1')}; background:${op.es_adjudicada ? '#ecfdf5' : '#fff'}; border-radius:8px; padding:7px 10px; margin-bottom:5px;">
                                    <div>
                                        <strong>${i === 0 ? '🥇 ' : ''}${esc(op.label)}</strong>
                                        <span class="pm-badge pm-badge-info" style="margin-left:4px;">${op.tipo === 'COMBINADA_2_TRAMOS' ? '2 Tramos' : 'Directo'}</span>
                                        <div style="font-size:0.72rem; color:#475569;">Neto total: <strong>${fmtArs(op.neto_total)}</strong> (${fmtArs(op.costo_neto_por_caja)}/cj) · Plazo: ${op.plazo_total_dias || '-'}d · Confiabilidad: ${op.score_confiabilidad}/100</div>
                                    </div>
                                    ${!bloqueada && !op.es_adjudicada ? `<button type="button" class="pm-btn pm-btn-sm pm-btn-ok cmp-adj-btn" data-tipo="${op.tipo}" data-t1="${op.cotizacion_tramo1_id}" data-t2="${op.cotizacion_tramo2_id || ''}">🏆 Adjudicar y volcar a costeo</button>` : (op.es_adjudicada ? '<span class="pm-badge pm-badge-ok">✅ Adjudicada</span>' : '')}
                                </div>
                            `).join('')}
                        ${!bloqueada ? `<button type="button" class="pm-btn pm-btn-sm" id="cmp-adj-prod" style="margin-top:4px;">🏭 Marcar "Asume Productor (Puesto en LAMDA)"</button>` : ''}
                    </div>
                </div>
            `,
            confirmButtonText: 'Cerrar',
            didOpen: () => {
                document.getElementById('cmp-radar-ruta')?.addEventListener('click', () => {
                    const necesitaT2 = (det.tramo1_sin_tramo2 || []).length > 0;
                    abrirModalRadarTransportes({
                        localidad: necesitaT2 ? 'Villa Soldati' : (comp.origen_localidad || ''),
                        provincia: necesitaT2 ? 'CABA' : (comp.origen_provincia || ''),
                        tipo_busqueda: necesitaT2 ? 'TRAMO_2_CABA_LP' : 'CORREDOR_ORIGEN',
                        onAfterIncorporate: () => abrirModalDetalleCompulsa(comp.id, { refrescarCampana })
                    });
                });

                document.getElementById('cmp-inv-send')?.addEventListener('click', async () => {
                    const ids = Array.from(document.querySelectorAll('.cmp-inv-chk:checked')).map(el => ({ transportista_id: Number(el.value) }));
                    if (ids.length === 0) {
                        Swal.showValidationMessage('Tildá al menos un transportista.');
                        return;
                    }
                    try {
                        const r = await apiPool(`/compulsas/${comp.id}/invitar`, {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({
                                transportistas: ids,
                                tramo_cotizado: document.getElementById('cmp-inv-tramo').value
                            })
                        });
                        const linksHtml = (r.data?.invitaciones || []).map(i => `<div style="margin-bottom:4px;"><strong>${esc(i.cotizacion.nombre_transporte_snapshot)}:</strong> <code style="word-break:break-all;">${esc(i.acceso_transporte.url_portal)}</code></div>`).join('');
                        await Swal.fire({ title: 'Links generados', html: `<div style="text-align:left;font-size:0.78rem;">${linksHtml}</div>`, icon: 'success' });
                        if (refrescarCampana && comp.campana_id) await recargarTodo();
                        await abrirModalDetalleCompulsa(comp.id, { refrescarCampana });
                    } catch (e) {
                        Swal.showValidationMessage(e.message);
                    }
                });

                document.getElementById('cmp-man-add')?.addEventListener('click', async () => {
                    try {
                        await apiPool(`/compulsas/${comp.id}/ofertas-manual`, {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({
                                nombre_transporte: document.getElementById('cmp-man-nombre').value || 'Flota Propia LAMDA',
                                origen_carga: document.getElementById('cmp-man-origen').value,
                                tramo_cotizado: document.getElementById('cmp-man-tramo').value,
                                tarifa_base_neta: Number(document.getElementById('cmp-man-neto').value || 0),
                                seguro_modo: Number(document.getElementById('cmp-man-seg').value || 0) > 0 ? 'ADICIONAL_VALOR_DECLARADO' : 'INCLUIDO_EN_TARIFA',
                                seguro_monto_neto: Number(document.getElementById('cmp-man-seg').value || 0),
                                plazo_transito_dias: Number(document.getElementById('cmp-man-dias').value || 1)
                            })
                        });
                        await abrirModalDetalleCompulsa(comp.id, { refrescarCampana });
                    } catch (e) {
                        Swal.showValidationMessage(e.message);
                    }
                });

                document.querySelectorAll('.cmp-adj-btn').forEach(btn => {
                    btn.addEventListener('click', async () => {
                        try {
                            await apiPool(`/compulsas/${comp.id}/adjudicar`, {
                                method: 'POST',
                                headers: { 'Content-Type': 'application/json' },
                                body: JSON.stringify({
                                    tipo_adjudicacion: btn.dataset.tipo,
                                    cotizacion_tramo1_id: Number(btn.dataset.t1),
                                    cotizacion_tramo2_id: btn.dataset.t2 ? Number(btn.dataset.t2) : null
                                })
                            });
                            Swal.fire({ icon: 'success', title: 'Compulsa adjudicada', text: 'Tramos volcados automáticamente al costeo.', timer: 2000, showConfirmButton: false });
                            if (refrescarCampana && comp.campana_id) await recargarTodo();
                            else await abrirModalDetalleCompulsa(comp.id, { refrescarCampana });
                        } catch (e) {
                            Swal.showValidationMessage(e.message);
                        }
                    });
                });

                document.getElementById('cmp-adj-prod')?.addEventListener('click', async () => {
                    try {
                        await apiPool(`/compulsas/${comp.id}/adjudicar`, {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({
                                tipo_adjudicacion: 'ASUMIDA_POR_PRODUCTOR',
                                flete_incluido_neto: 0,
                                nombre_transporte: 'Entrega propia del productor'
                            })
                        });
                        Swal.fire({ icon: 'success', title: 'Registrado', text: 'El productor asume el flete puesto en LAMDA.', timer: 1800, showConfirmButton: false });
                        if (refrescarCampana && comp.campana_id) await recargarTodo();
                    } catch (e) {
                        Swal.showValidationMessage(e.message);
                    }
                });
            }
        });
    } catch (err) {
        Swal.fire('Error', err.message, 'error');
    }
}
