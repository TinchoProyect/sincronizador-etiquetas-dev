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
let alertasMonitoreoGlobal = [];
let configModoPool = null;
let termometroInteresData = null;
let filtroInteresActivo = 'TODOS';
let busquedaInteres = '';
let tabAutoSeleccionadaAlInicio = false;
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
    if (['PUBLICADA', 'PUBLICADA_PREVENTA', 'CUPO_ALCANZADO_ABIERTA', 'PAGO_LIBERADO', 'APROBADA', 'ENTREGADA', 'CONTROLADO_OK', 'CERRADA_LIQUIDADA', 'ACREDITADO', 'CTA_CTE_AUTORIZADA'].includes(e)) {
        return `<span class="pm-badge pm-badge-ok">${esc(e)}</span>`;
    }
    if (['EN_DECISION_CORTE', 'COMPROBANTE_EN_REVISION', 'COMPROBANTE_SUBIDO', 'CONFIRMADA_EN_COBRO', 'EN_TRANSITO', 'EN_TRANSITO_ORIGEN', 'PENDIENTE_SENA', 'PENDIENTE_PAGO_AL_ARRIBO', 'ENTREGADA_PARCIAL', 'CONTROLADO_CON_NOVEDADES', 'PAUSADA_POR_LAMDA'].includes(e)) {
        return `<span class="pm-badge pm-badge-warn">${esc(e)}</span>`;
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
    const esProx = Boolean(configModoPool?.es_proximamente);
    const modoLabel = esProx ? '🟡 Modo Portal: PRÓXIMAMENTE' : '🟢 Modo Portal: ACTIVO';
    const modoTarget = esProx ? 'ACTIVO' : 'PROXIMAMENTE';
    const modoBtnTexto = esProx ? '🟢 Pasar Lab a ACTIVO' : '🟡 Pasar Lab a PRÓXIMAMENTE';

    const viteBadge = labNetworkInfo.vite_activo
        ? `<span class="pm-lab-pill is-ok">⚡ Vite :5173 activo (PC usando :${modoActual})</span>`
        : `<span class="pm-lab-pill is-ok" title="Portal B2B embebido directamente en :${puertoLog} sin consolas extra">✅ Portal embebido en :${puertoLog} · Vite :5173 apagado</span>`;

    bar.innerHTML = `
        <div class="pm-lab-bar-row" style="margin-bottom:8px;">
            <div class="pm-lab-bar-group">
                <span class="pm-lab-pill">🧪 Ver como Actor (Laboratorio)</span>
                ${viteBadge}
                <span class="pm-lab-pill ${esProx ? 'is-warn' : 'is-ok'}">${modoLabel}</span>
                <button type="button" class="pm-btn pm-btn-sm ${esProx ? 'pm-btn-ok' : 'pm-btn-warn'}" onclick="cambiarModoOperacionPool('${modoTarget}')">${modoBtnTexto}</button>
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
        <div class="pm-lab-bar-row">
            <div class="pm-lab-bar-group">
                <label style="font-size:0.76rem; font-weight:700; color:#334155;">Cliente B2B:</label>
                <select id="lab-cliente-select" class="pm-select" style="width:auto; max-width:250px; padding:5px 8px; font-size:0.8rem;" onchange="onLabClienteChange(this.value)">
                    ${clis.map(c => `<option value="${esc(c.codigo_bunker_cliente)}" ${c.codigo_bunker_cliente === labClienteCodigoSeleccionado ? 'selected' : ''}>${esc(c.codigo_bunker_cliente)} · ${esc(c.razon_social || c.cliente_nombre)}${c.participo_pool ? ' ★' : ''}</option>`).join('')}
                </select>
                <button type="button" class="pm-btn pm-btn-sm pm-btn-primary" onclick="abrirVistaComoActor('CLIENTE_B2B')">🏪 Ver como Cliente B2B</button>
                <button type="button" class="pm-btn pm-btn-sm pm-btn-warn" onclick="abrirVistaComoActor('CLIENTE_B2B_PROXIMAMENTE')" title="Previsualiza la pantalla Próximamente y permite votar con el cliente seleccionado">🟡 Preview "Próximamente"</button>
                <button type="button" class="pm-btn pm-btn-sm" ${hayCampana ? '' : 'disabled'} onclick="abrirVistaComoActor('PROSPECTO_INVITACION')">🆕 Ver como Prospecto</button>
                <button type="button" class="pm-btn pm-btn-sm" ${hayCampana ? '' : 'disabled'} onclick="abrirVistaComoActor('PRODUCTOR_PORTAL')">🏭 Ver Portal Productor</button>
                <button type="button" class="pm-btn pm-btn-sm" ${hayCampana ? '' : 'disabled'} onclick="abrirVistaComoActor('TRANSPORTE_COTIZACION')">🚛 Ver como Transporte</button>
            </div>
            <div class="pm-lab-bar-group">
                <button type="button" class="pm-btn pm-btn-sm" onclick="abrirVistaPreviaCelularPc('CLIENTE_B2B')" title="Previsualizar en esta PC con ancho móvil">📱 Vista Celular (390×844)</button>
                <button type="button" class="pm-btn pm-btn-sm pm-btn-ok" ${hayCampana ? '' : 'disabled'} onclick="abrirModalQrCelularLab()">📱 QR Celular (LAN / Tailscale)</button>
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
    const c = detalleActual?.campana;
    if (!c) throw new Error('Seleccioná una campaña para abrir esta vista.');
    const base = opts.destino === 'QR'
        ? obtenerBasePortalQr(opts.hostOverride)
        : obtenerBasePortalPc();

    if (rol === 'PRODUCTOR_PORTAL') {
        const cacheKeyProd = `PROD:${c.productor_id}`;
        let cachedProd = labTokensCache.get(cacheKeyProd);
        if (!cachedProd) {
            const res = await apiPool(`/productores/${c.productor_id}/portal-token`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({})
            });
            cachedProd = { token: res.data.token.token };
            labTokensCache.set(cacheKeyProd, cachedProd);
        }
        return `${base}/pool/productor/${cachedProd.token}`;
    }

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
                    <option value="CLIENTE_B2B">🏪 Cliente B2B logueado</option>
                    <option value="CLIENTE_B2B_PROXIMAMENTE">🟡 Cliente B2B · Preview "Próximamente"</option>
                    ${hayCampana ? `
                        <option value="PROSPECTO_INVITACION">🆕 Comercio Prospecto</option>
                        <option value="PRODUCTOR_PORTAL">🏭 Productor</option>
                        <option value="TRANSPORTE_COTIZACION">🚛 Transporte</option>
                    ` : ''}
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
    const selCli = document.getElementById('pm-phone-cli');
    const iframe = document.getElementById('pm-phone-iframe');
    const bezel = document.getElementById('pm-phone-bezel');
    selRol.value = rolInicial || 'CLIENTE_B2B';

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
        try {
            currentUrl = await obtenerUrlActorLab(rol, { destino: 'PC' });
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
    if (c.estado === 'CUPO_ALCANZADO_ABIERTA') {
        alerts.push(`<span class="pm-alert-pill pm-alert-ok">🎯 Cupo mínimo alcanzado (${resv}/${min}). Podés cerrar anticipadamente a cobro o seguir hasta ${max || 'corte'}.</span>`);
    }
    if (c.estado === 'EN_DECISION_CORTE') {
        alerts.push(`<span class="pm-alert-pill pm-alert-danger">⏰ Fecha de corte vencida sin cupo mínimo (${resv}/${min}). Elegí Prorrogar, Cierre Excepcional o Cancelar.</span>`);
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
                    <strong>🔒 Snapshot Congelado</strong>
                    <div style="font-size:0.78rem; color:var(--muted);">SHA-256: <code>${esc((c.snapshot_sha256 || '').slice(0, 20))}...</code> · Precio y ficha bloqueados ante alteraciones.</div>
                </div>
                <div style="display:flex; gap:8px; flex-wrap:wrap;">
                    <button type="button" class="pm-btn" onclick="abrirModalInvitarComprador()">📲 Enviar Link Invitación (Modal Omnicanal)</button>
                    ${btns}
                </div>
            </div>
        `;
    } else {
        cicloBox.style.display = 'none';
    }

    const paso1Ok = Boolean(c.productor_cbu || c.productor_alias) && Number(c.precio_productor_neto_caja || 0) > 0 && fotos.length > 0;
    const paso2Ok = Boolean(c.cotizacion_flete_aprobada_id);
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
    const fleteBaseNeto = Number(cotAprobada?.monto_neto || 0);

    document.getElementById('steps-publicacion-grid').innerHTML = `
        <!-- PASO 1: PRODUCTOR Y FICHA -->
        <div class="pm-step-card ${stepClass(1, paso1Ok)}">
            <div class="pm-step-head">
                <div class="pm-step-title"><span class="pm-step-num">1</span> Productor, Ficha Técnica y Fotos</div>
                ${paso1Ok ? '<span class="pm-badge pm-badge-ok">Completo</span>' : '<span class="pm-badge pm-badge-warn">Pendiente</span>'}
            </div>
            <div style="font-size:0.83rem; line-height:1.5;">
                <div><strong>${esc(c.productor_marca)}</strong> (${esc(c.productor_razon_social)}) · CUIT ${esc(c.productor_cuit)}</div>
                <div>Producto: <strong>${esc(c.producto_nombre)}</strong> · ${esc(c.calibre_categoria || '-')}</div>
                <div>Envase: ${esc(c.tipo_envase)} (${Number(c.peso_neto_caja_kg)} kg) · Base planta: <strong>${fmtArs(c.precio_productor_neto_caja || 0)}/caja</strong></div>
                <div>Fotos cargadas: <strong>${fotos.length}</strong> · CBU/Alias: <strong>${esc(c.productor_alias || c.productor_cbu || 'Falta')}</strong></div>
            </div>
            ${fotos.length > 0 ? `<div style="display:flex; gap:8px; margin-top:8px; flex-wrap:wrap;">${fotos.map(f => `<img src="${esc(f.url_publica)}" alt="Lote" style="width:76px;height:56px;object-fit:cover;border-radius:6px;border:1px solid var(--border);">`).join('')}</div>` : ''}
            <div style="display:flex; gap:8px; flex-wrap:wrap; margin-top:10px;">
                <button type="button" class="pm-btn pm-btn-sm pm-btn-primary" onclick="enviarOabrirAccesoProductor(${c.productor_id}, true)">📲 Enviar Portal Productor</button>
                <button type="button" class="pm-btn pm-btn-sm" onclick="enviarOabrirAccesoProductor(${c.productor_id}, false)">👁️ Abrir Portal Productor</button>
                <button type="button" class="pm-btn pm-btn-sm" ${congelada ? 'disabled' : ''} onclick="abrirModalEditarFichaAsistida()">✏️ Editar Ficha Asistida</button>
                <button type="button" class="pm-btn pm-btn-sm" ${congelada ? 'disabled' : ''} onclick="subirFotoAdminModal()">📷 Subir Foto Lote</button>
            </div>
        </div>

        <!-- PASO 2: COTIZACIONES FLETE -->
        <div class="pm-step-card ${stepClass(2, paso2Ok)}">
            <div class="pm-step-head">
                <div class="pm-step-title"><span class="pm-step-num">2</span> Cotizaciones de Flete (Link o Manual)</div>
                ${!paso1Ok && !congelada ? '<span class="pm-step-lock-msg">Completá el paso anterior</span>' : (paso2Ok ? '<span class="pm-badge pm-badge-ok">Aprobado</span>' : '<span class="pm-badge pm-badge-warn">Pendiente</span>')}
            </div>
            <div style="display:flex; gap:8px; flex-wrap:wrap; margin-bottom:10px;">
                <button type="button" class="pm-btn pm-btn-sm pm-btn-primary" ${(!paso1Ok || congelada) ? 'disabled' : ''} onclick="abrirModalSolicitarFleteLink()">🔗 Solicitar por Link a Transporte</button>
                <button type="button" class="pm-btn pm-btn-sm" ${(!paso1Ok || congelada) ? 'disabled' : ''} onclick="abrirModalFleteManual()">📞 Cargar Cotización Manual Asistida</button>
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

        <!-- PASO 3: ESTRUCTURA DE 3 ESCALONES -->
        <div class="pm-step-card ${stepClass(3, paso3Ok)}">
            <div class="pm-step-head">
                <div class="pm-step-title"><span class="pm-step-num">3</span> Estructura de 3 Escalones La Plata</div>
                ${!paso2Ok && !congelada ? '<span class="pm-step-lock-msg">Completá el paso anterior</span>' : (paso3Ok ? '<span class="pm-badge pm-badge-ok">Configurado</span>' : '')}
            </div>
            ${c.precio_anticipado_final_caja ? `
                <div style="display:grid; grid-template-columns:repeat(3,1fr); gap:8px; margin-bottom:10px; font-size:0.8rem;">
                    <div style="background:#f8fafc; border:1px solid var(--border); border-radius:8px; padding:8px;">
                        <div style="color:var(--muted); font-weight:700;">1. Anticipado 100%</div>
                        <div style="font-size:0.98rem; font-weight:800; color:#047857;">${fmtArs(c.precio_anticipado_final_caja)}</div>
                        <div style="font-size:0.72rem; color:var(--muted);">Prod neto: ${fmtArs(c.precio_prod_anticipado_neto)} · Com: ${fmtArs(c.comision_anticipado_neta_caja)}</div>
                    </div>
                    <div style="background:#f8fafc; border:1px solid var(--border); border-radius:8px; padding:8px;">
                        <div style="color:var(--muted); font-weight:700;">2. Reserva Seña ${Number(c.porcentaje_sena || 30)}%</div>
                        <div style="font-size:0.98rem; font-weight:800;">${fmtArs(c.precio_sena_final_caja)}</div>
                        <div style="font-size:0.72rem; color:var(--muted);">Prod neto: ${fmtArs(c.precio_prod_sena_neto)} · Com: ${fmtArs(c.comision_sena_neta_caja)}</div>
                    </div>
                    <div style="background:#f8fafc; border:1px solid var(--border); border-radius:8px; padding:8px;">
                        <div style="color:var(--muted); font-weight:700;">3. Pago al Arribo</div>
                        <div style="font-size:0.98rem; font-weight:800;">${fmtArs(c.precio_arribo_final_caja)}</div>
                        <div style="font-size:0.72rem; color:var(--muted);">Prod neto: ${fmtArs(c.precio_prod_arribo_neto)} · Com: ${fmtArs(c.comision_arribo_neta_caja)}</div>
                    </div>
                </div>
            ` : ''}
            <form id="form-constructor-pp" onsubmit="guardarPrecioPlanoSubmit(event)">
                <div class="pm-form-grid">
                    <div class="pm-field">
                        <label>Base Productor Neto / Caja ($)</label>
                        <input type="number" step="0.01" id="pp-base-caja" class="pm-input" value="${Number(c.precio_productor_neto_caja || 0)}" ${(!paso2Ok || congelada) ? 'disabled' : ''} oninput="recalcularPreviewPrecioPlano()">
                    </div>
                    <div class="pm-field">
                        <label>Alícuota IVA Producto</label>
                        <select id="pp-iva" class="pm-select" ${(!paso2Ok || congelada) ? 'disabled' : ''} onchange="recalcularPreviewPrecioPlano()">
                            <option value="21" ${Number(c.alicuota_iva_producto) === 21 ? 'selected' : ''}>21% (General)</option>
                            <option value="10.5" ${Number(c.alicuota_iva_producto) === 10.5 ? 'selected' : ''}>10,5% (Diferencial)</option>
                            <option value="0" ${Number(c.alicuota_iva_producto) === 0 ? 'selected' : ''}>0% (Exento)</option>
                        </select>
                    </div>
                    <div class="pm-field">
                        <label>Pagador del Flete Troncal</label>
                        <select id="pp-pagador-flete" class="pm-select" ${(!paso2Ok || congelada) ? 'disabled' : ''} onchange="recalcularPreviewPrecioPlano()">
                            <option value="PRODUCTOR" ${c.pagador_flete === 'PRODUCTOR' ? 'selected' : ''}>PRODUCTOR (Default · Paga directo)</option>
                            <option value="LAMDA_CON_RECUPERO" ${c.pagador_flete === 'LAMDA_CON_RECUPERO' ? 'selected' : ''}>LAMDA_CON_RECUPERO</option>
                        </select>
                    </div>
                    <div class="pm-field">
                        <label>Tipo de Comisión LAMDA</label>
                        <select id="pp-com-tipo" class="pm-select" ${(!paso2Ok || congelada) ? 'disabled' : ''} onchange="recalcularPreviewPrecioPlano()">
                            <option value="PORCENTAJE" ${c.comision_tipo === 'PORCENTAJE' ? 'selected' : ''}>% sobre base productor</option>
                            <option value="MONTO_POR_CAJA" ${c.comision_tipo === 'MONTO_POR_CAJA' ? 'selected' : ''}>$ fijo por caja</option>
                            <option value="MONTO_POR_KG" ${c.comision_tipo === 'MONTO_POR_KG' ? 'selected' : ''}>$ fijo por kg</option>
                        </select>
                    </div>
                    <div class="pm-field">
                        <label>Valor Comisión</label>
                        <input type="number" step="0.01" id="pp-com-valor" class="pm-input" value="${Number(c.comision_valor || 8)}" ${(!paso2Ok || congelada) ? 'disabled' : ''} oninput="recalcularPreviewPrecioPlano()">
                    </div>
                    <div class="pm-field">
                        <label>Cupo Comprometido del Viaje (Mín / Total cajas)</label>
                        <div style="display:flex; gap:6px;">
                            <input type="number" min="1" id="pp-cupo-min" class="pm-input" value="${Number(c.cupo_minimo_cajas || 10)}" ${(!paso2Ok || congelada) ? 'disabled' : ''} oninput="recalcularPreviewPrecioPlano()">
                            <input type="number" min="1" id="pp-cupo-max" class="pm-input" value="${c.cupo_maximo_cajas || ''}" placeholder="Máx" ${(!paso2Ok || congelada) ? 'disabled' : ''} oninput="recalcularPreviewPrecioPlano()">
                        </div>
                    </div>
                </div>
                <input type="hidden" id="pp-flete-neto-hidden" value="${fleteBaseNeto}">
                <input type="hidden" id="pp-peso-kg-hidden" value="${Number(c.peso_neto_caja_kg || 10)}">

                <div class="pm-precio-preview" id="pp-preview-box"></div>

                <div style="margin-top:10px; display:flex; gap:8px;">
                    <button type="submit" class="pm-btn pm-btn-primary" ${(!paso2Ok || congelada) ? 'disabled' : ''}>💾 Guardar Precios La Plata</button>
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
                Al publicar, PostgreSQL congela el snapshot técnico y económico de la campaña (SHA-256) para que ningún actor pueda alterar precio, fotos ni condiciones durante la preventa. Los datos bancarios del productor permanecen ocultos hasta confirmar el pool.
            </p>
            <div style="display:flex; gap:8px; flex-wrap:wrap;">
                <button type="button" class="pm-btn pm-btn-ok" ${(!paso3Ok || congelada) ? 'disabled' : ''} onclick="publicarYCongelar()">🚀 Publicar Ronda y Congelar Snapshot</button>
            </div>
        </div>
    `;

    recalcularPreviewPrecioPlano();
}

function recalcularPreviewPrecioPlano() {
    const box = document.getElementById('pp-preview-box');
    if (!box) return;
    const baseCaja = Number(document.getElementById('pp-base-caja')?.value || 0);
    const ivaPct = Number(document.getElementById('pp-iva')?.value || 21);
    const comTipo = document.getElementById('pp-com-tipo')?.value || 'PORCENTAJE';
    const comVal = Number(document.getElementById('pp-com-valor')?.value || 0);
    const cupoMin = Math.max(1, parseInt(document.getElementById('pp-cupo-min')?.value || '10', 10));
    const fleteNeto = Number(document.getElementById('pp-flete-neto-hidden')?.value || 0);
    const pesoKg = Math.max(0.1, Number(document.getElementById('pp-peso-kg-hidden')?.value || 10));

    const r2 = (n) => Math.round((n + Number.EPSILON) * 100) / 100;
    const fleteCaja = r2(fleteNeto / cupoMin);
    let comCaja = 0;
    if (comTipo === 'PORCENTAJE') comCaja = r2(baseCaja * comVal / 100);
    else if (comTipo === 'MONTO_POR_CAJA') comCaja = r2(comVal);
    else comCaja = r2(comVal * pesoKg);

    const planoNetoCaja = r2(baseCaja + fleteCaja + comCaja);
    const planoNetoKg = r2(planoNetoCaja / pesoKg);
    const planoFinalCaja = r2(planoNetoCaja * (1 + ivaPct / 100));

    box.innerHTML = `
        <div style="font-size:0.75rem; opacity:0.8; margin-bottom:4px;">
            Flete prorrateado: ${fmtArs(fleteCaja)}/caja · Comisión LAMDA: ${fmtArs(comCaja)}/caja (Total margen mín: ${fmtArs(comCaja * cupoMin)})
        </div>
        <div class="pm-precio-preview-main">
            Precio Neto: ${fmtArs(planoNetoKg)}/kg · ${fmtArs(planoNetoCaja)}/caja + IVA ${ivaPct}%
        </div>
        <div class="pm-precio-preview-final">
            Total Final (IVA incl.): ${fmtArs(planoFinalCaja)} / caja
        </div>
    `;
}

async function guardarPrecioPlanoSubmit(e) {
    e.preventDefault();
    try {
        await apiPool(`/campanas/${campanaActivaId}/precio-plano`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                precio_productor_neto_caja: Number(document.getElementById('pp-base-caja').value),
                alicuota_iva_producto: Number(document.getElementById('pp-iva').value),
                pagador_flete: document.getElementById('pp-pagador-flete').value,
                comision_tipo: document.getElementById('pp-com-tipo').value,
                comision_valor: Number(document.getElementById('pp-com-valor').value),
                cupo_minimo_cajas: Number(document.getElementById('pp-cupo-min').value),
                cupo_maximo_cajas: document.getElementById('pp-cupo-max').value ? Number(document.getElementById('pp-cupo-max').value) : null
            })
        });
        Swal.fire({ icon: 'success', title: 'Precios guardados', timer: 1600, showConfirmButton: false });
        await seleccionarCampana(campanaActivaId);
    } catch (err) {
        Swal.fire('Error', err.message, 'error');
    }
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

function renderTabOrdenes() {
    const ordenes = detalleActual.ordenes || [];
    const wrap = document.getElementById('ordenes-tabla-wrap');
    if (ordenes.length === 0) {
        wrap.innerHTML = `<p style="color:var(--muted);">Todavía no hay reservas registradas en esta campaña.</p>`;
        return;
    }

    wrap.innerHTML = `
        <table class="pm-table">
            <thead>
                <tr>
                    <th>Orden</th>
                    <th>Comprador / Entrega</th>
                    <th>Volumen / Total</th>
                    <th>Estado</th>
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
                    return `
                        <tr>
                            <td><strong>${esc(o.codigo_orden)}</strong><div style="font-size:0.72rem;color:var(--muted);">${esc(o.tipo_comprador)}</div></td>
                            <td>
                                <strong>${esc(o.comprador_nombre_fantasia || o.comprador_razon_social)}</strong>
                                <div style="font-size:0.74rem;color:var(--muted);">CUIT ${esc(o.comprador_cuit)} · ${esc(o.entrega_direccion)} (${esc(o.entrega_localidad)})</div>
                            </td>
                            <td>
                                <strong>${o.cantidad_cajas} caja(s)</strong> (${Number(o.kilos_totales)} kg)
                                <div style="font-size:0.75rem;color:var(--muted);">${fmtArs(o.total_final)}</div>
                            </td>
                            <td>
                                ${badgeEstadoHtml(o.estado)}
                                <div style="font-size:0.71rem; color:var(--muted); margin-top:3px;">${esc(o.modalidad_pago || 'PAGO_ANTICIPADO_TOTAL')}</div>
                                ${(o.hitos_pago || []).length > 0 ? `<div style="font-size:0.7rem; margin-top:3px;">${o.hitos_pago.map(h => `<span>• ${esc(h.tipo_hito)}: <b>${esc(h.estado)}</b></span>`).join('<br>')}</div>` : ''}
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
                                ${(!candadoOk && !o.estado.startsWith('CANCELADA'))
                                    ? `<button type="button" class="pm-btn pm-btn-sm pm-btn-warn" onclick="abrirModalLiberarAsistido(${o.id}, '${esc(o.codigo_orden)}')">🔓 Liberación Asistida LAMDA</button>
                                       <button type="button" class="pm-btn pm-btn-sm pm-btn-danger" onclick="abrirModalCancelarFaltaPago(${o.id}, '${esc(o.codigo_orden)}', ${Number(o.cantidad_cajas || 0)})">❌ Caer por Falta de Pago</button>`
                                    : ''}
                                <button type="button" class="pm-btn pm-btn-sm pm-btn-ok" ${puedeEntregar ? '' : 'disabled'} onclick="confirmarEntregaMvpModal(${o.id}, ${aprobPend}, '${esc(o.codigo_orden)}')">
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

async function abrirModalOmnicanalPool({ titulo, urlEnlace, qrDataUrl, waDefault = '', emailDefault = '', mensajeDefault = '', asuntoDefault = '', contextoActor = 'ACTOR' }) {
    const res = await Swal.fire({
        title: titulo,
        width: 560,
        html: `
            <div style="text-align:left; font-size:0.84rem;">
                ${qrDataUrl ? `<div style="text-align:center; margin-bottom:8px;"><img src="${qrDataUrl}" style="width:140px;height:140px;border:1px solid #cbd5e1;border-radius:8px;"></div>` : ''}
                <div style="display:flex; gap:6px; margin-bottom:10px;">
                    <input id="om-url" type="text" readonly class="pm-input" value="${esc(urlEnlace)}">
                    <button type="button" class="pm-btn pm-btn-sm" onclick="navigator.clipboard.writeText('${esc(urlEnlace)}')">📋 Copiar</button>
                </div>
                <div style="display:flex; gap:14px; margin-bottom:8px;">
                    <label style="font-weight:700; color:#059669;"><input type="checkbox" id="om-chk-wa" ${waDefault ? 'checked' : 'checked'}> WhatsApp (:3004)</label>
                    <label style="font-weight:700; color:#2563eb;"><input type="checkbox" id="om-chk-em" ${emailDefault ? 'checked' : ''}> Email SMTP</label>
                </div>
                <label style="font-size:0.75rem; font-weight:700;">Destinatario WhatsApp</label>
                <input id="om-wa" type="text" class="pm-input" value="${esc(waDefault)}" placeholder="Ej: 2216615746" style="margin-bottom:6px;">
                <label style="font-size:0.75rem; font-weight:700;">Destinatario Email</label>
                <input id="om-em" type="text" class="pm-input" value="${esc(emailDefault)}" placeholder="correo@empresa.com" style="margin-bottom:6px;">
                <label style="font-size:0.75rem; font-weight:700;">Asunto Email</label>
                <input id="om-asunto" type="text" class="pm-input" value="${esc(asuntoDefault)}" style="margin-bottom:6px;">
                <label style="font-size:0.75rem; font-weight:700;">Mensaje</label>
                <textarea id="om-msg" rows="4" class="pm-textarea">${esc(mensajeDefault)}</textarea>
            </div>
        `,
        showCancelButton: true,
        confirmButtonText: '📤 Despachar vía Backend LAMDA',
        preConfirm: () => ({
            canales: {
                whatsapp: document.getElementById('om-chk-wa').checked,
                email: document.getElementById('om-chk-em').checked
            },
            destinatarios_whatsapp: document.getElementById('om-wa').value,
            destinatarios_email: document.getElementById('om-em').value,
            asunto_email: document.getElementById('om-asunto').value,
            mensaje_whatsapp: document.getElementById('om-msg').value,
            mensaje_email: document.getElementById('om-msg').value,
            url_enlace: urlEnlace,
            contexto_actor: contextoActor
        })
    });
    if (!res.isConfirmed || !res.value) return;
    try {
        const out = await apiPool(`/campanas/${campanaActivaId}/despachar-omnicanal`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(res.value)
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
                base_url: (labNetworkInfo && labNetworkInfo.es_laboratorio) ? obtenerPortalBaseSeleccionado() : '',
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

async function abrirModalInvitarComprador(labelSugerido = '') {
    const c = detalleActual.campana;
    try {
        const res = await apiPool(`/campanas/${campanaActivaId}/tokens`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                rol: 'PROSPECTO_INVITACION',
                base_url: (labNetworkInfo && labNetworkInfo.es_laboratorio) ? obtenerPortalBaseSeleccionado() : '',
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
                base_url: (labNetworkInfo && labNetworkInfo.es_laboratorio) ? obtenerPortalBaseSeleccionado() : ''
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

async function abrirModalNuevoProductor() {
    const { value: form } = await Swal.fire({
        title: '🏭 Nuevo Productor Pool',
        html: `
            <input id="np-razon" class="swal2-input" placeholder="Razón Social (ej: JAHN S.A.S.)">
            <input id="np-marca" class="swal2-input" placeholder="Nombre Marca (ej: Helnut's)">
            <input id="np-cuit" class="swal2-input" placeholder="CUIT 11 dígitos">
            <input id="np-loc" class="swal2-input" placeholder="Localidad, Provincia">
            <input id="np-cbu" class="swal2-input" placeholder="CBU o Alias bancario">
            <input id="np-wa" class="swal2-input" placeholder="WhatsApp">
        `,
        showCancelButton: true,
        preConfirm: () => ({
            razon_social: document.getElementById('np-razon').value,
            nombre_marca: document.getElementById('np-marca').value,
            cuit: document.getElementById('np-cuit').value,
            localidad: document.getElementById('np-loc').value,
            cbu: document.getElementById('np-cbu').value,
            telefono_whatsapp: document.getElementById('np-wa').value
        })
    });
    if (!form || !form.cuit) return;
    try {
        await apiPool('/productores', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(form) });
        await recargarTodo();
    } catch (err) {
        Swal.fire('Error', err.message, 'error');
    }
}

async function abrirModalNuevoTransporte() {
    const { value: form } = await Swal.fire({
        title: '🚛 Nuevo Transporte / Expreso',
        html: `
            <input id="nt-nom" class="swal2-input" placeholder="Nombre comercial (ej: Transporte Mostto)">
            <input id="nt-wa" class="swal2-input" placeholder="WhatsApp">
            <input id="nt-zonas" class="swal2-input" placeholder="Zonas de cobertura">
        `,
        showCancelButton: true,
        preConfirm: () => ({
            nombre_comercial: document.getElementById('nt-nom').value,
            telefono_whatsapp: document.getElementById('nt-wa').value,
            zonas_cobertura: document.getElementById('nt-zonas').value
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
                </td>
                <td>
                    <div style="display:flex; gap:5px; flex-wrap:wrap;">
                        <button type="button" class="pm-btn pm-btn-sm" onclick="Swal.close(); abrirModalEditarAcuerdoProductor(${p.id});">⚙️ Acuerdo Marco</button>
                        <button type="button" class="pm-btn pm-btn-sm pm-btn-primary" onclick="Swal.close(); enviarOabrirAccesoProductor(${p.id}, true);">📲 Enviar Acceso</button>
                        <button type="button" class="pm-btn pm-btn-sm pm-btn-ok" onclick="enviarOabrirAccesoProductor(${p.id}, false);">👁️ Abrir Portal</button>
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
            body: JSON.stringify({})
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

async function cambiarModoOperacionPool(nuevoModo) {
    const modoNorm = String(nuevoModo || '').toUpperCase();
    if (!['PROXIMAMENTE', 'ACTIVO'].includes(modoNorm)) return;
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
        const titulo = modoNorm === 'PROXIMAMENTE'
            ? '¿Cambiar Pool Mayorista a modo "Próximamente"?'
            : '¿Cambiar Pool Mayorista a modo "ACTIVO"?';
        const texto = modoNorm === 'PROXIMAMENTE'
            ? 'El Portal B2B mostrará la pantalla "Próximamente" con los 2 botones de interés y bloqueará las rutas operativas/públicas.'
            : 'Se habilita la cartelera completa y los endpoints de todos los actores.';
        const conf = await Swal.fire({
            icon: 'question',
            title: titulo,
            text: texto,
            showCancelButton: true,
            confirmButtonText: modoNorm === 'PROXIMAMENTE' ? 'Sí, poner en Próximamente' : 'Sí, poner en ACTIVO',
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
    const esProx = Boolean(cfg.es_proximamente);
    const k = termometroInteresData?.kpis || {
        total_visitantes: 0,
        total_interesados: 0,
        pct_interesados: 0,
        total_con_comentario: 0,
        pct_con_comentario: 0,
        total_sin_votar: 0,
        pct_sin_votar: 0,
        total_visitas_acumuladas: 0
    };
    const clientes = termometroInteresData?.clientes || [];

    bannerEl.innerHTML = `
        <div class="pm-modo-banner ${esProx ? 'is-proximamente' : 'is-activo'}">
            <div>
                <div style="font-weight:800; font-size:0.95rem; color:#0f172a;">
                    ${esProx
                        ? '🟡 MODO PRÓXIMAMENTE ACTIVO · Captura de Interés B2B'
                        : '🟢 MODO OPERATIVO ACTIVO · Circuito Multi-Actor Habilitado'}
                </div>
                <div style="font-size:0.8rem; color:#334155; margin-top:3px;">
                    ${esProx
                        ? 'Los clientes ven la portada "Próximamente", el concepto cooperativo, el botón "Me interesa" y el comentario opcional. Las rutas operativas están bloqueadas.'
                        : 'Los clientes ven la cartelera completa y operan reservas normalmente. En Producción iniciará bloqueado en PRÓXIMAMENTE.'}
                    ${cfg.updated_at ? ` · Último cambio: ${esc(fmtFechaCorta(cfg.updated_at))} (${esc(cfg.updated_by_nombre || 'Sistema')})` : ''}
                </div>
            </div>
            <div style="display:flex; gap:8px; flex-wrap:wrap; align-items:center;">
                ${esProx
                    ? `<button type="button" class="pm-btn pm-btn-ok" onclick="cambiarModoOperacionPool('ACTIVO')">🟢 Activar Pool Mayorista</button>`
                    : `<button type="button" class="pm-btn pm-btn-warn" onclick="cambiarModoOperacionPool('PROXIMAMENTE')">🟡 Cambiar a Modo Próximamente</button>`}
            </div>
        </div>
    `;

    kpisEl.innerHTML = `
        <div class="pm-kpi">
            <div class="pm-kpi-label">Clientes únicos que entraron</div>
            <div class="pm-kpi-val">${k.total_visitantes}</div>
            <div class="pm-kpi-sub">${k.total_visitas_acumuladas} ingreso(s) totales</div>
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
                    <th>Comentario / Sugerencia</th>
                    <th style="text-align:center;">Ingresos</th>
                    <th>Última visita</th>
                    <th>Fecha voto</th>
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
                        <td style="max-width:300px; white-space:normal; font-size:0.82rem; line-height:1.35;">
                            ${c.comentario
                                ? `<div style="color:#0f172a;">${esc(c.comentario)}</div>`
                                : '<span style="color:var(--muted);">—</span>'}
                        </td>
                        <td style="text-align:center; font-weight:700;">${Number(c.cantidad_visitas || 1)}</td>
                        <td style="font-size:0.8rem;">${esc(fmtFechaCorta(c.ultima_vista_at))}</td>
                        <td style="font-size:0.8rem;">${esc(fmtFechaCorta(c.voto_updated_at || c.voto_at))}</td>
                        <td><span class="pm-badge pm-badge-info">${c.origen_dispositivo === 'MOVIL' ? '📱 Móvil' : (c.origen_dispositivo === 'PC' ? '💻 PC' : '—')}</span></td>
                    </tr>
                `).join('')}
            </tbody>
        </table>
    `;
}
