/**
 * Tablero Central de Permisos de Notificaciones (WhatsApp y Email)
 * Se integra en Gestión de Clientes Búnker para administrar de forma visual
 * las 5 categorías + el candado maestro ("No enviar automáticos") sin editar ficha por ficha.
 */
(function (global) {
    'use strict';

    const state = {
        abierto: false,
        cargando: false,
        tabActiva: 'whatsapp', // 'whatsapp' | 'email'
        filtroRapido: 'todos', // 'todos' | 'silenciados' | 'multi' | 'solo_comercial' | 'con_facturas' | 'sin_permisos'
        busqueda: '',
        datos: {
            whatsapp: [],
            emails: [],
            resumen: {}
        },
        guardandoKeys: new Set(),
        onClienteActualizado: null,
        onAbrirFichaCliente: null
    };

    function esc(str) {
        return String(str == null ? '' : str)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function formatearTelDisplay(raw) {
        const d = String(raw || '').replace(/\D/g, '');
        if (d.length === 13 && d.startsWith('549')) {
            return `+54 9 (${d.slice(3, 6)}) ${d.slice(6, 9)}-${d.slice(9, 13)}`;
        }
        if (d.length === 12 && d.startsWith('54')) {
            return `+54 (${d.slice(2, 5)}) ${d.slice(5, 8)}-${d.slice(8, 12)}`;
        }
        if (d.length === 10) {
            return `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6, 10)}`;
        }
        return raw || '-';
    }

    function rowKey(item) {
        return `${item.canal}:${item.cliente_id}:${item.identificador}`;
    }

    function construirBolsaBusqueda(item) {
        const rawIdent = String(item.identificador || '').toLowerCase();
        const digits = rawIdent.replace(/\D/g, '');
        const sin549 = digits.startsWith('549') ? digits.slice(3) : digits;
        const tail8 = digits.length >= 8 ? digits.slice(-8) : digits;
        return [
            item.cliente_nombre,
            item.razon_social,
            item.codigo_bunker_cliente,
            item.lomas_soft_id,
            item.nombre,
            item.cargo,
            rawIdent,
            digits,
            sin549,
            tail8
        ].filter(Boolean).join(' ').toLowerCase();
    }

    function filtrarFilas(lista) {
        const terms = state.busqueda.trim().toLowerCase().split(/\s+/).filter(Boolean);
        return (lista || []).filter(item => {
            const p = item.permisos || {};
            if (state.filtroRapido === 'silenciados' && !p.silenciado_global) return false;
            if (state.filtroRapido === 'multi' && Number(item.cantidad_contactos_cliente || 0) <= 1) return false;
            if (state.filtroRapido === 'solo_comercial') {
                if (p.silenciado_global || !p.comercial || p.facturas || p.recibos || p.saldos) return false;
            }
            if (state.filtroRapido === 'con_facturas' && (!p.facturas || p.silenciado_global)) return false;
            if (state.filtroRapido === 'sin_permisos') {
                if (p.silenciado_global || p.facturas || p.recibos || p.saldos || p.comercial || p.logistica) return false;
            }

            if (terms.length > 0) {
                const bolsa = construirBolsaBusqueda(item);
                const digitsQueryMatch = terms.every(t => {
                    const tDigits = t.replace(/\D/g, '');
                    if (tDigits.length >= 4 && !/[a-záéíóúñ@.]/i.test(t)) {
                        return bolsa.includes(t) || bolsa.includes(tDigits);
                    }
                    return bolsa.includes(t);
                });
                if (!digitsQueryMatch) return false;
            }
            return true;
        });
    }

    function mostrarEstadoToast(msg, esError = false) {
        const el = document.getElementById('permisos-notif-toast');
        if (!el) return;
        el.textContent = msg;
        el.style.background = esError ? '#fef2f2' : '#ecfdf5';
        el.style.color = esError ? '#b91c1c' : '#065f46';
        el.style.borderColor = esError ? '#fca5a5' : '#6ee7b7';
        el.style.opacity = '1';
        clearTimeout(mostrarEstadoToast._timer);
        mostrarEstadoToast._timer = setTimeout(() => {
            el.style.opacity = '0';
        }, 2600);
    }

    function renderizarResumen() {
        const cont = document.getElementById('permisos-notif-resumen-pills');
        if (!cont) return;
        const r = state.datos.resumen || {};
        cont.innerHTML = `
            <span style="background:rgba(255,255,255,0.14); color:#fff; padding:3px 9px; border-radius:999px; font-size:11.5px; font-weight:700;">
                📱 ${r.total_wp || 0} teléfonos (${r.clientes_multi_wp || 0} clientes multicontacto)
            </span>
            <span style="background:${(r.total_silenciados_wp || 0) > 0 ? '#fef3c7' : 'rgba(255,255,255,0.14)'}; color:${(r.total_silenciados_wp || 0) > 0 ? '#92400e' : '#fff'}; padding:3px 9px; border-radius:999px; font-size:11.5px; font-weight:800;">
                🔇 ${r.total_silenciados_wp || 0} sin automáticos
            </span>
            <span style="background:rgba(255,255,255,0.14); color:#fff; padding:3px 9px; border-radius:999px; font-size:11.5px; font-weight:700;">
                📧 ${r.total_emails || 0} correos
            </span>
        `;

        const tabWa = document.getElementById('tab-permisos-wa');
        const tabEm = document.getElementById('tab-permisos-email');
        if (tabWa) {
            tabWa.innerHTML = `📱 WhatsApp <span style="background:#e2e8f0; color:#1e293b; border-radius:999px; padding:1px 7px; font-size:11px; margin-left:4px;">${state.datos.whatsapp.length}</span>`;
        }
        if (tabEm) {
            tabEm.innerHTML = `📧 Correos Electrónicos <span style="background:#e2e8f0; color:#1e293b; border-radius:999px; padding:1px 7px; font-size:11px; margin-left:4px;">${state.datos.emails.length}</span>`;
        }
    }

    function renderizarFiltrosRapidos() {
        const cont = document.getElementById('permisos-notif-filtros-rapidos');
        if (!cont) return;
        const listaBase = state.tabActiva === 'whatsapp' ? state.datos.whatsapp : state.datos.emails;
        const countSil = listaBase.filter(i => i.permisos?.silenciado_global).length;
        const countMulti = listaBase.filter(i => Number(i.cantidad_contactos_cliente || 0) > 1).length;
        const countCom = listaBase.filter(i => !i.permisos?.silenciado_global && i.permisos?.comercial && !i.permisos?.facturas && !i.permisos?.recibos && !i.permisos?.saldos).length;
        const countSin = listaBase.filter(i => !i.permisos?.silenciado_global && !i.permisos?.facturas && !i.permisos?.recibos && !i.permisos?.saldos && !i.permisos?.comercial && !i.permisos?.logistica).length;

        const defs = [
            { id: 'todos', label: `Todos (${listaBase.length})` },
            { id: 'silenciados', label: `🔇 Silenciados (${countSil})` },
            { id: 'multi', label: `👥 +1 contacto (${countMulti})` },
            { id: 'solo_comercial', label: `🏷️ Solo Comercial (${countCom})` },
            { id: 'con_facturas', label: `🧾 Con Facturas` },
            { id: 'sin_permisos', label: `⚪ Sin permisos (${countSin})` }
        ];

        cont.innerHTML = defs.map(d => {
            const act = state.filtroRapido === d.id;
            return `<button type="button" data-filtro="${d.id}" style="border:1px solid ${act ? '#6b21a8' : '#cbd5e1'}; background:${act ? '#6b21a8' : '#ffffff'}; color:${act ? '#ffffff' : '#334155'}; border-radius:999px; padding:4px 11px; font-size:11.5px; font-weight:700; cursor:pointer; transition:all 0.15s; white-space:nowrap;">${esc(d.label)}</button>`;
        }).join('');

        cont.querySelectorAll('button[data-filtro]').forEach(btn => {
            btn.addEventListener('click', () => {
                state.filtroRapido = btn.getAttribute('data-filtro');
                renderizarFiltrosRapidos();
                renderizarTabla();
            });
        });
    }

    function botonToggleCategoria(item, keyCat, labelOn, tituloTip) {
        const p = item.permisos || {};
        const sil = Boolean(p.silenciado_global);
        const activo = !sil && Boolean(p[keyCat]);
        const disabled = sil || state.guardandoKeys.has(rowKey(item));
        const bg = sil ? '#f1f5f9' : (activo ? '#dcfce7' : '#f8fafc');
        const color = sil ? '#94a3b8' : (activo ? '#166534' : '#64748b');
        const border = sil ? '#e2e8f0' : (activo ? '#86efac' : '#cbd5e1');
        return `
            <button type="button"
                class="btn-perm-toggle-cat"
                data-key="${esc(rowKey(item))}"
                data-cat="${esc(keyCat)}"
                ${disabled ? 'disabled' : ''}
                title="${sil ? 'Desactivá primero "No enviar automáticos" para habilitar permisos' : esc(tituloTip)}"
                style="min-width:68px; padding:4px 8px; border-radius:999px; border:1px solid ${border}; background:${bg}; color:${color}; font-size:11px; font-weight:800; cursor:${disabled ? 'not-allowed' : 'pointer'}; opacity:${sil ? '0.48' : '1'}; transition:all 0.15s;">
                ${activo ? `✓ ${labelOn}` : '— Apagado'}
            </button>
        `;
    }

    function renderizarTabla() {
        const tbody = document.getElementById('permisos-notif-tbody');
        const contCount = document.getElementById('permisos-notif-mostrando');
        if (!tbody) return;

        if (state.cargando) {
            tbody.innerHTML = `<tr><td colspan="9" style="padding:36px; text-align:center; color:#64748b; font-size:13px;">⏳ Cargando directorio de teléfonos y correos...</td></tr>`;
            return;
        }

        const listaBase = state.tabActiva === 'whatsapp' ? state.datos.whatsapp : state.datos.emails;
        const filtrados = filtrarFilas(listaBase);
        if (contCount) {
            contCount.textContent = `Mostrando ${filtrados.length} de ${listaBase.length} ${state.tabActiva === 'whatsapp' ? 'teléfonos' : 'correos'}`;
        }

        if (filtrados.length === 0) {
            tbody.innerHTML = `<tr><td colspan="9" style="padding:32px; text-align:center; color:#64748b; font-size:13px;">No se encontraron contactos con ese filtro o búsqueda.</td></tr>`;
            return;
        }

        tbody.innerHTML = filtrados.map(item => {
            const p = item.permisos || {};
            const sil = Boolean(p.silenciado_global);
            const busy = state.guardandoKeys.has(rowKey(item));
            const identVisual = item.canal === 'whatsapp'
                ? formatearTelDisplay(item.identificador)
                : item.identificador;
            const badgeMulti = Number(item.cantidad_contactos_cliente || 0) > 1
                ? `<span style="font-size:10px; background:#eff6ff; color:#1d4ed8; border:1px solid #bfdbfe; border-radius:999px; padding:0px 5px; font-weight:700; margin-left:4px;">${item.cantidad_contactos_cliente} tel</span>`
                : '';

            return `
                <tr data-row-key="${esc(rowKey(item))}" style="border-bottom:1px solid #e2e8f0; background:${sil ? '#fff7ed' : '#ffffff'}; transition:background 0.15s;">
                    <td style="padding:8px 10px; vertical-align:middle;">
                        <div style="display:flex; align-items:center; gap:5px;">
                            <span style="font-weight:800; color:#0f172a; font-size:12.5px;">${esc(item.cliente_nombre)}</span>
                            <button type="button" class="btn-perm-abrir-ficha" data-cliente-id="${item.cliente_id}" title="Abrir ficha de ${esc(item.cliente_nombre)}" style="border:none; background:#f1f5f9; color:#475569; border-radius:4px; padding:1px 5px; font-size:10px; cursor:pointer;">✏️</button>
                        </div>
                        <div style="font-size:10.5px; color:#64748b;">
                            ${esc(item.codigo_bunker_cliente)}${item.lomas_soft_id ? ` · ID ${esc(item.lomas_soft_id)}` : ''}${badgeMulti}
                        </div>
                    </td>
                    <td style="padding:8px 8px; vertical-align:middle;">
                        <div style="font-weight:700; color:#1e293b; font-size:12px;">${esc(item.nombre || 'Sin nombre')}</div>
                        ${item.cargo ? `<div style="font-size:10.5px; color:#64748b;">${esc(item.cargo)}</div>` : ''}
                    </td>
                    <td style="padding:8px 8px; vertical-align:middle; font-family:ui-monospace, SFMono-Regular, Menlo, monospace; font-size:11.5px; color:${sil ? '#9a3412' : '#0f172a'}; font-weight:700;">
                        <div>${item.canal === 'whatsapp' ? '📱' : '📧'} ${esc(identVisual)}</div>
                        ${sil ? `<div style="font-family:inherit; font-size:10px; color:#b45309; font-weight:700; margin-top:2px;">🔇 No enviar automáticos</div>` : ''}
                    </td>
                    <td style="padding:6px 4px; text-align:center; vertical-align:middle;">
                        ${botonToggleCategoria(item, 'facturas', 'Sí', 'Facturas oficiales / internas y Notas de Crédito')}
                    </td>
                    <td style="padding:6px 4px; text-align:center; vertical-align:middle;">
                        ${botonToggleCategoria(item, 'recibos', 'Sí', 'Recibos de pago por transferencia o efectivo')}
                    </td>
                    <td style="padding:6px 4px; text-align:center; vertical-align:middle;">
                        ${botonToggleCategoria(item, 'saldos', 'Sí', 'Reportes de Saldo de Cuenta Corriente (individual y lote masivo)')}
                    </td>
                    <td style="padding:6px 4px; text-align:center; vertical-align:middle;">
                        ${botonToggleCategoria(item, 'comercial', 'Sí', 'Listas de precios, presupuestos, ofertas y avisos de stock')}
                    </td>
                    <td style="padding:6px 4px; text-align:center; vertical-align:middle;">
                        ${botonToggleCategoria(item, 'logistica', 'Sí', 'Alertas de reparto en camino y entrega con remito')}
                    </td>
                    <td style="padding:6px 10px; text-align:center; vertical-align:middle; border-left:1px dashed #e2e8f0;">
                        <button type="button"
                            class="btn-perm-toggle-master"
                            data-key="${esc(rowKey(item))}"
                            ${busy ? 'disabled' : ''}
                            title="${sil ? 'Clic para reactivar permisos de este contacto' : 'Silenciar completamente: bloquea cualquier envío automático en todo el sistema'}"
                            style="padding:5px 10px; border-radius:999px; border:1px solid ${sil ? '#dc2626' : '#cbd5e1'}; background:${sil ? '#dc2626' : '#ffffff'}; color:${sil ? '#ffffff' : '#475569'}; font-size:11px; font-weight:800; cursor:pointer; white-space:nowrap; transition:all 0.15s;">
                            ${sil ? '🔇 Silenciado' : '⚪ Permitido'}
                        </button>
                    </td>
                </tr>
            `;
        }).join('');

        tbody.querySelectorAll('.btn-perm-toggle-cat').forEach(btn => {
            btn.addEventListener('click', () => {
                const key = btn.getAttribute('data-key');
                const cat = btn.getAttribute('data-cat');
                alternarPermiso(key, cat);
            });
        });

        tbody.querySelectorAll('.btn-perm-toggle-master').forEach(btn => {
            btn.addEventListener('click', () => {
                const key = btn.getAttribute('data-key');
                alternarSilenciadoMaestro(key);
            });
        });

        tbody.querySelectorAll('.btn-perm-abrir-ficha').forEach(btn => {
            btn.addEventListener('click', () => {
                const cid = Number(btn.getAttribute('data-cliente-id'));
                cerrarModal();
                if (typeof state.onAbrirFichaCliente === 'function') {
                    state.onAbrirFichaCliente(cid);
                }
            });
        });
    }

    function encontrarItemPorKey(key) {
        return state.datos.whatsapp.find(i => rowKey(i) === key)
            || state.datos.emails.find(i => rowKey(i) === key)
            || null;
    }

    async function persistirPermisosItem(item, nuevosPermisos) {
        const key = rowKey(item);
        const prevPermisos = { ...item.permisos };
        state.guardandoKeys.add(key);
        item.permisos = { ...nuevosPermisos };
        recalcularContadoresResumen();
        renderizarResumen();
        renderizarFiltrosRapidos();
        renderizarTabla();

        try {
            const resp = await fetch(`/api/logistica/bunker/clientes/${item.cliente_id}/permisos-contacto`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    canal: item.canal,
                    contact_id: item.contact_id,
                    identificador: item.identificador,
                    permisos: nuevosPermisos
                })
            });
            const json = await resp.json();
            if (!resp.ok || !json.success) {
                throw new Error(json.error || 'No se pudo guardar el permiso');
            }
            if (json.item && json.item.permisos) {
                item.permisos = json.item.permisos;
            }
            recalcularContadoresResumen();
            if (typeof state.onClienteActualizado === 'function' && json.cliente) {
                state.onClienteActualizado(json.cliente);
            }
            const etiquetaTxt = item.permisos.silenciado_global
                ? `🔇 ${item.nombre || item.identificador} silenciado para envíos automáticos`
                : `✓ Guardado: ${item.nombre || item.identificador} (${item.cliente_nombre})`;
            mostrarEstadoToast(etiquetaTxt, false);
        } catch (err) {
            item.permisos = prevPermisos;
            recalcularContadoresResumen();
            mostrarEstadoToast(`Error al guardar: ${err.message}`, true);
        } finally {
            state.guardandoKeys.delete(key);
            renderizarResumen();
            renderizarFiltrosRapidos();
            renderizarTabla();
        }
    }

    function alternarPermiso(key, cat) {
        const item = encontrarItemPorKey(key);
        if (!item || item.permisos?.silenciado_global) return;
        const next = {
            ...item.permisos,
            [cat]: !item.permisos[cat]
        };
        persistirPermisosItem(item, next);
    }

    function alternarSilenciadoMaestro(key) {
        const item = encontrarItemPorKey(key);
        if (!item) return;
        const activarSilencio = !item.permisos?.silenciado_global;
        const next = activarSilencio
            ? {
                facturas: false,
                recibos: false,
                saldos: false,
                comercial: false,
                logistica: false,
                silenciado_global: true
            }
            : {
                facturas: false,
                recibos: false,
                saldos: false,
                comercial: false,
                logistica: false,
                silenciado_global: false
            };
        persistirPermisosItem(item, next);
    }

    function recalcularContadoresResumen() {
        state.datos.resumen = {
            ...(state.datos.resumen || {}),
            total_wp: state.datos.whatsapp.length,
            total_silenciados_wp: state.datos.whatsapp.filter(i => i.permisos?.silenciado_global).length,
            total_emails: state.datos.emails.length,
            total_silenciados_email: state.datos.emails.filter(i => i.permisos?.silenciado_global).length
        };
    }

    async function cargarDatosDirectorio() {
        state.cargando = true;
        renderizarTabla();
        try {
            const resp = await fetch('/api/logistica/bunker/clientes/permisos-notificaciones');
            const json = await resp.json();
            if (!resp.ok || !json.success) {
                throw new Error(json.error || 'Error cargando permisos');
            }
            state.datos = {
                whatsapp: Array.isArray(json.whatsapp) ? json.whatsapp : [],
                emails: Array.isArray(json.emails) ? json.emails : [],
                resumen: json.resumen || {}
            };
        } catch (err) {
            mostrarEstadoToast(`Error cargando directorio: ${err.message}`, true);
        } finally {
            state.cargando = false;
            renderizarResumen();
            renderizarFiltrosRapidos();
            renderizarTabla();
        }
    }

    function bindEventosSiFaltan() {
        const overlay = document.getElementById('modal-permisos-notificaciones');
        if (!overlay || overlay.dataset.bound === '1') return;
        overlay.dataset.bound = '1';

        const tabWa = document.getElementById('tab-permisos-wa');
        const tabEm = document.getElementById('tab-permisos-email');
        const inputBuscar = document.getElementById('txt-buscar-permisos-notif');

        const actualizarEstiloTabs = () => {
            if (tabWa) {
                const act = state.tabActiva === 'whatsapp';
                tabWa.style.background = act ? '#ffffff' : 'transparent';
                tabWa.style.color = act ? '#0f172a' : '#64748b';
                tabWa.style.borderBottom = act ? '3px solid #16a34a' : '3px solid transparent';
            }
            if (tabEm) {
                const act = state.tabActiva === 'email';
                tabEm.style.background = act ? '#ffffff' : 'transparent';
                tabEm.style.color = act ? '#0f172a' : '#64748b';
                tabEm.style.borderBottom = act ? '3px solid #2563eb' : '3px solid transparent';
            }
        };

        if (tabWa) {
            tabWa.addEventListener('click', () => {
                state.tabActiva = 'whatsapp';
                actualizarEstiloTabs();
                renderizarFiltrosRapidos();
                renderizarTabla();
            });
        }
        if (tabEm) {
            tabEm.addEventListener('click', () => {
                state.tabActiva = 'email';
                actualizarEstiloTabs();
                renderizarFiltrosRapidos();
                renderizarTabla();
            });
        }
        if (inputBuscar) {
            inputBuscar.addEventListener('input', (e) => {
                state.busqueda = e.target.value || '';
                renderizarTabla();
            });
        }
        overlay.addEventListener('click', (e) => {
            if (e.target === overlay) cerrarModal();
        });
        actualizarEstiloTabs();
    }

    function abrirModal(opciones = {}) {
        state.onClienteActualizado = opciones.onClienteActualizado || state.onClienteActualizado;
        state.onAbrirFichaCliente = opciones.onAbrirFichaCliente || state.onAbrirFichaCliente;
        if (opciones.busquedaInicial !== undefined) {
            state.busqueda = String(opciones.busquedaInicial || '');
            const inp = document.getElementById('txt-buscar-permisos-notif');
            if (inp) inp.value = state.busqueda;
        }
        bindEventosSiFaltan();
        const overlay = document.getElementById('modal-permisos-notificaciones');
        if (!overlay) return;
        overlay.style.display = 'flex';
        state.abierto = true;
        cargarDatosDirectorio();
        setTimeout(() => {
            const inp = document.getElementById('txt-buscar-permisos-notif');
            if (inp) inp.focus();
        }, 80);
    }

    function cerrarModal() {
        const overlay = document.getElementById('modal-permisos-notificaciones');
        if (overlay) overlay.style.display = 'none';
        state.abierto = false;
    }

    global.PermisosNotificacionesModal = {
        abrir: abrirModal,
        cerrar: cerrarModal,
        recargar: cargarDatosDirectorio
    };
})(window);
