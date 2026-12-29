/**
 * Notificador rápido y compacto de Consultas Web (lamdaser.com) y Altas Portal B2B
 * para la Pizarra Principal de LAMDA (`src/app-etiquetas/index.html`).
 *
 * Rol estricto:
 * - Acordeón PLEGADO por defecto (~38px de altura, 1 sola línea con nombres resumidos).
 * - Si hay 0 pendientes sin despejar, desaparece de la Pizarra (cero ruido).
 * - El botón `✓` solo despeja la alerta de la Pizarra (`despejado_pizarra = true`),
 *   dejando el mensaje intacto en `Recibidos` dentro de `/pages/consultas-web.html`.
 * - Cero enlaces externos de despacho. Toda gestión pesada vive en la Bandeja dedicada.
 */
(function () {
    'use strict';

    const SOUND_KEY = 'lamda_pizarra_web_sound';
    const BTN_HEADER_KEY = 'lamda_pizarra_btn_consultas_web';
    const BASE_TITLE = 'Gestiones Lamda';

    function aplicarVisibilidadBotonCabecera(mostrar) {
        const flag = Boolean(mostrar);
        try {
            localStorage.setItem(BTN_HEADER_KEY, flag ? '1' : '0');
        } catch (_) {}
        const btn = document.getElementById('btn-nav-consultas-web');
        if (btn) {
            btn.style.display = flag ? 'inline-flex' : 'none';
        }
    }

    try {
        window.addEventListener('storage', (ev) => {
            if (ev.key === BTN_HEADER_KEY) {
                const btn = document.getElementById('btn-nav-consultas-web');
                if (btn) btn.style.display = ev.newValue === '1' ? 'inline-flex' : 'none';
            }
        });
    } catch (_) {}

    const state = {
        inicializado: false,
        idsVistos: new Set(),
        expandido: false, // Plegado por defecto
        cacheDatos: {
            contadores: { total_pendientes: 0, web_pendientes: 0, portal_b2b_pendientes: 0, recibidos_bandeja_total: 0, no_leidos_bandeja: 0 },
            consultas_pendientes: [],
            portal_b2b_pendientes: []
        },
        estilosInyectados: false
    };

    function esc(str) {
        return String(str === undefined || str === null ? '' : str)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function urlBandeja(params) {
        const base = 'pages/consultas-web.html';
        if (!params) return base;
        const qs = new URLSearchParams(params).toString();
        return qs ? `${base}?${qs}` : base;
    }

    function sonidoHabilitado() {
        try {
            return localStorage.getItem(SOUND_KEY) !== '0';
        } catch (_) {
            return true;
        }
    }

    function reproducirAvisoSuave() {
        if (!sonidoHabilitado()) return;
        try {
            const Ctx = window.AudioContext || window.webkitAudioContext;
            if (!Ctx) return;
            const ctx = new Ctx();
            const now = ctx.currentTime;
            const osc = ctx.createOscillator();
            const gain = ctx.createGain();
            osc.type = 'sine';
            osc.frequency.setValueAtTime(660, now);
            osc.frequency.exponentialRampToValueAtTime(880, now + 0.14);
            gain.gain.setValueAtTime(0.001, now);
            gain.gain.exponentialRampToValueAtTime(0.075, now + 0.03);
            gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.34);
            osc.connect(gain);
            gain.connect(ctx.destination);
            osc.start(now);
            osc.stop(now + 0.35);
            setTimeout(() => { try { ctx.close(); } catch (_) {} }, 500);
        } catch (_) {}
    }

    function formatearTiempoRelativo(fechaIso) {
        if (!fechaIso) return '';
        const ts = new Date(fechaIso).getTime();
        if (!Number.isFinite(ts)) return '';
        const diffSec = Math.max(0, Math.round((Date.now() - ts) / 1000));
        if (diffSec < 60) return 'ahora';
        const diffMin = Math.round(diffSec / 60);
        if (diffMin < 60) return `${diffMin}m`;
        const diffH = Math.round(diffMin / 60);
        if (diffH < 24) return `${diffH}h`;
        const diffD = Math.round(diffH / 24);
        return `${diffD}d`;
    }

    function previewUnaLinea(txt) {
        const s = String(txt || '').replace(/\s+/g, ' ').trim();
        return s.length > 90 ? `${s.slice(0, 88)}…` : s;
    }

    function etiquetaMiniOrigen(perfil, paginaOrigen, subgrupoComercial) {
        const sg = String(subgrupoComercial || '').trim().toUpperCase();
        if (sg === 'EMPRENDER_NODO') return '🚀 Emprendedor';
        if (sg === 'PRODUCTOR_PROVEEDOR') return '🌾 Productor';
        if (sg === 'CONSUMIDOR_FINAL') return '🛍️ Cons. Final';
        if (sg === 'CONSULTA_GENERAL') return '💬 General';
        if (sg === 'NO_CALIFICA') return '🚫 Fuera de foco';
        if (sg === 'MAYORISTA_B2B') return '🏪 Mayorista';
        const k = String(perfil || '').toLowerCase();
        if (k === 'emprender') return '🚀 /emprender';
        if (k === 'productores') return '🌾 /productores';
        if (k === 'minorista') return '🛍️ /comprar';
        return paginaOrigen && paginaOrigen !== '/' ? `🏪 ${paginaOrigen}` : '🏪 /';
    }

    function inyectarEstilos() {
        if (state.estilosInyectados || document.getElementById('lamda-pizarra-consultas-web-css')) {
            state.estilosInyectados = true;
            return;
        }
        const style = document.createElement('style');
        style.id = 'lamda-pizarra-consultas-web-css';
        style.textContent = `
            .pwa-box {
                background: #faf5ff;
                border: 1px solid #d8b4fe;
                border-left: 4px solid #82467E;
                border-radius: 10px;
                margin-bottom: 10px;
                overflow: hidden;
            }
            .pwa-header {
                display: flex;
                align-items: center;
                justify-content: space-between;
                gap: 8px;
                padding: 7px 12px;
                background: #f3e8ff;
                cursor: pointer;
                min-height: 36px;
                box-sizing: border-box;
            }
            .pwa-header-left {
                display: flex;
                align-items: center;
                gap: 7px;
                min-width: 0;
                flex: 1;
                overflow: hidden;
            }
            .pwa-pulse {
                width: 8px;
                height: 8px;
                border-radius: 50%;
                background: #82467E;
                box-shadow: 0 0 0 0 rgba(130, 70, 126, 0.55);
                animation: pwaPulse 2s infinite;
                flex-shrink: 0;
            }
            @keyframes pwaPulse {
                0% { box-shadow: 0 0 0 0 rgba(130, 70, 126, 0.55); }
                70% { box-shadow: 0 0 0 7px rgba(130, 70, 126, 0); }
                100% { box-shadow: 0 0 0 0 rgba(130, 70, 126, 0); }
            }
            .pwa-title {
                font-size: 0.86rem;
                font-weight: 800;
                color: #581c87;
                white-space: nowrap;
                flex-shrink: 0;
            }
            .pwa-count {
                background: #82467E;
                color: #fff;
                font-size: 0.72rem;
                font-weight: 800;
                padding: 1px 7px;
                border-radius: 999px;
                flex-shrink: 0;
            }
            .pwa-summary {
                font-size: 0.8rem;
                color: #6b21a8;
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
                min-width: 0;
            }
            .pwa-header-right {
                display: flex;
                align-items: center;
                gap: 6px;
                flex-shrink: 0;
            }
            .pwa-btn-bandeja {
                background: #82467E;
                color: #fff;
                text-decoration: none;
                border-radius: 6px;
                padding: 3px 9px;
                font-size: 0.74rem;
                font-weight: 700;
                white-space: nowrap;
                display: inline-flex;
                align-items: center;
                gap: 4px;
            }
            .pwa-btn-bandeja:hover { filter: brightness(1.08); }
            .pwa-sound {
                border: 1px solid #d8b4fe;
                background: #fff;
                border-radius: 6px;
                padding: 2px 6px;
                font-size: 0.76rem;
                cursor: pointer;
                line-height: 1.2;
            }
            .pwa-body {
                background: #fff;
                border-top: 1px solid #e9d5ff;
            }
            .pwa-row {
                display: flex;
                align-items: center;
                justify-content: space-between;
                gap: 8px;
                padding: 6px 12px;
                border-bottom: 1px solid #f3e8ff;
                font-size: 0.83rem;
            }
            .pwa-row:last-child { border-bottom: none; }
            .pwa-row-main {
                flex: 1;
                min-width: 0;
                overflow: hidden;
                white-space: nowrap;
                text-overflow: ellipsis;
                color: #1e293b;
            }
            .pwa-chip {
                display: inline-block;
                font-size: 0.69rem;
                font-weight: 700;
                padding: 1px 6px;
                border-radius: 999px;
                margin-right: 5px;
                vertical-align: middle;
            }
            .pwa-chip-web { background: #f3e8ff; color: #6b21a8; }
            .pwa-chip-b2b { background: #e0f2fe; color: #0369a1; }
            .pwa-chip-ok { background: #dcfce7; color: #166534; }
            .pwa-row-time {
                font-size: 0.72rem;
                color: #7e22ce;
                font-weight: 700;
                margin: 0 5px;
            }
            .pwa-row-preview {
                color: #64748b;
                font-size: 0.8rem;
            }
            .pwa-row-actions {
                display: flex;
                align-items: center;
                gap: 4px;
                flex-shrink: 0;
            }
            .pwa-act-open {
                background: #f3e8ff;
                color: #581c87;
                border: 1px solid #d8b4fe;
                border-radius: 6px;
                padding: 2px 8px;
                font-size: 0.72rem;
                font-weight: 700;
                text-decoration: none;
                cursor: pointer;
                white-space: nowrap;
            }
            .pwa-act-wa {
                background: #16a34a;
                color: #fff;
                border: 1px solid #15803d;
                border-radius: 6px;
                padding: 2px 8px;
                font-size: 0.72rem;
                font-weight: 700;
                cursor: pointer;
                white-space: nowrap;
            }
            .pwa-act-wa:hover { background: #15803d; }
            .pwa-act-clear {
                background: #f1f5f9;
                color: #334155;
                border: 1px solid #cbd5e1;
                border-radius: 6px;
                padding: 2px 7px;
                font-size: 0.74rem;
                font-weight: 800;
                cursor: pointer;
            }
            .pwa-act-clear:hover { background: #dcfce7; color: #166534; border-color: #86efac; }
        `;
        document.head.appendChild(style);
        state.estilosInyectados = true;
    }

    function actualizarBadgeYTitulo(totalPendientes) {
        const n = Math.max(0, parseInt(totalPendientes || 0, 10) || 0);
        const badge = document.getElementById('nav-consultas-web-badge');
        if (badge) {
            if (n > 0) {
                badge.textContent = String(n);
                badge.style.display = 'inline-flex';
            } else {
                badge.style.display = 'none';
            }
        }
        document.title = n > 0 ? `(${n}) ${BASE_TITLE}` : BASE_TITLE;
    }

    function notificarNuevasEntradas(nuevos) {
        if (!Array.isArray(nuevos) || nuevos.length === 0) return;
        reproducirAvisoSuave();
        if (typeof Swal === 'undefined') return;
        const primero = nuevos[0];
        const texto = nuevos.length === 1 ? primero.titulo : `${nuevos.length} nuevas (${primero.titulo} y más)`;
        Swal.fire({
            toast: true,
            position: 'top-end',
            icon: 'info',
            title: '🌐 Nueva consulta web',
            text: texto,
            showConfirmButton: true,
            confirmButtonText: 'Abrir Bandeja',
            confirmButtonColor: '#82467E',
            timer: 6500,
            timerProgressBar: true
        }).then((r) => {
            if (r.isConfirmed) {
                window.location.href = primero.href || urlBandeja();
            }
        });
    }

    window.consultarConsultasWebPizarra = async function () {
        inyectarEstilos();
        try {
            const res = await fetch('/api/pizarra/consultas-web');
            if (!res.ok) return state.cacheDatos;
            const data = await res.json();
            if (!data || !data.success) return state.cacheDatos;

            if (data.preferencias_ui && typeof data.preferencias_ui === 'object') {
                aplicarVisibilidadBotonCabecera(Boolean(data.preferencias_ui.mostrar_boton_cabecera_pizarra));
            }

            const webPend = Array.isArray(data.consultas_pendientes) ? data.consultas_pendientes : [];
            const b2bPend = Array.isArray(data.portal_b2b_pendientes) ? data.portal_b2b_pendientes : [];
            const nuevos = [];
            const currentIds = new Set();

            webPend.forEach((it) => {
                const key = `web:${it.id}`;
                currentIds.add(key);
                if (state.inicializado && !state.idsVistos.has(key)) {
                    nuevos.push({
                        key,
                        titulo: `${it.nombre} (${etiquetaMiniOrigen(it.perfil, it.pagina_origen, it.subgrupo_comercial)})`,
                        href: urlBandeja({ id: it.id })
                    });
                }
            });
            b2bPend.forEach((p) => {
                const key = `b2b:${p.id}`;
                currentIds.add(key);
                if (state.inicializado && !state.idsVistos.has(key)) {
                    nuevos.push({
                        key,
                        titulo: `${p.nombre_fantasia || p.contacto_nombre} (🔑 Alta B2B)`,
                        href: urlBandeja({ tab: 'PORTAL_B2B', b2b_id: p.id })
                    });
                }
            });

            state.idsVistos = currentIds;
            state.cacheDatos = data;
            if (!state.inicializado) {
                state.inicializado = true;
            } else if (nuevos.length > 0) {
                notificarNuevasEntradas(nuevos);
            }

            const total = Number(data.contadores?.total_pendientes || (webPend.length + b2bPend.length));
            actualizarBadgeYTitulo(total);
            return data;
        } catch (err) {
            console.warn('Error consultando alertas web Pizarra:', err);
            return state.cacheDatos;
        }
    };

    window.construirHtmlConsultasWebPizarra = function (datos) {
        inyectarEstilos();
        const d = datos || state.cacheDatos || {};
        const webPend = Array.isArray(d.consultas_pendientes) ? d.consultas_pendientes : [];
        const b2bPend = Array.isArray(d.portal_b2b_pendientes) ? d.portal_b2b_pendientes : [];
        const total = webPend.length + b2bPend.length;

        // Si no hay alertas sin despejar, desaparece completamente de la Pizarra
        if (total === 0) return '';

        const mezclados = [
            ...webPend.map((x) => ({ tipo: 'web', ts: new Date(x.created_at).getTime() || 0, item: x })),
            ...b2bPend.map((x) => ({ tipo: 'b2b', ts: new Date(x.created_at).getTime() || 0, item: x }))
        ].sort((a, b) => b.ts - a.ts);

        const primerosNombres = mezclados.slice(0, 3).map((e) => {
            const raw = e.tipo === 'web'
                ? (e.item.nombre || '')
                : (e.item.nombre_fantasia || e.item.contacto_nombre || '');
            return esc(String(raw).trim().split(/\s+/).slice(0, 2).join(' '));
        }).join(', ');
        const resto = total - 3;
        const resumen = resto > 0 ? `${primerosNombres} (+${resto})` : primerosNombres;
        const soundOn = sonidoHabilitado();

        const rowsHtml = mezclados.map((e) => {
            if (e.tipo === 'web') {
                const it = e.item;
                const canalTxt = it.canal_preferido === 'email' ? '✉ Email' : '✅ WA';
                const href = urlBandeja({ id: it.id });
                const tieneWaChat = Number(it.chat_pk || 0) > 0;
                const catHint = String(it.chat_categoria_contacto || 'PROSPECTO').toUpperCase();
                return `
                    <div class="pwa-row">
                        <div class="pwa-row-main">
                            <span class="pwa-chip pwa-chip-web">${esc(etiquetaMiniOrigen(it.perfil, it.pagina_origen, it.subgrupo_comercial))}</span>
                            <span class="pwa-chip pwa-chip-ok">${canalTxt}</span>
                            <strong>${esc(it.nombre)}</strong>
                            <span class="pwa-row-time">${esc(formatearTiempoRelativo(it.created_at))}</span>
                            <span class="pwa-row-preview">— “${esc(previewUnaLinea(it.mensaje))}”</span>
                        </div>
                        <div class="pwa-row-actions">
                            ${tieneWaChat
                                ? `<button type="button" class="pwa-act-wa" onclick="window.abrirConsultaWebEnConsolaWa(${Number(it.chat_pk)}, '${esc(catHint)}', ${Number(it.id)})" title="Abrir este chat directo en Consola WhatsApp con Asistente">💬 Atender en WA</button>
                                   <a href="${esc(href)}" class="pwa-act-open" title="Ver ficha en Bandeja Web">📄</a>`
                                : `<a href="${esc(href)}" class="pwa-act-open">Abrir ↗</a>`
                            }
                            <button type="button" class="pwa-act-clear" onclick="window.despejarAlertaWebPizarra('web', ${Number(it.id)})" title="Despejar de la Pizarra (sigue en Recibidos de la Bandeja)">✓</button>
                        </div>
                    </div>
                `;
            }
            const p = e.item;
            const href = urlBandeja({ tab: 'PORTAL_B2B', b2b_id: p.id });
            const sub = [p.rubro, p.localidad].filter(Boolean).join(' · ') || 'Alta mayorista';
            return `
                <div class="pwa-row">
                    <div class="pwa-row-main">
                        <span class="pwa-chip pwa-chip-b2b">🔑 Alta B2B</span>
                        <strong>${esc(p.nombre_fantasia || p.contacto_nombre || 'Comercio')}</strong>
                        <span class="pwa-row-time" style="color:#0369a1;">${esc(formatearTiempoRelativo(p.created_at))}</span>
                        <span class="pwa-row-preview">— ${esc(sub)}</span>
                    </div>
                    <div class="pwa-row-actions">
                        <a href="${esc(href)}" class="pwa-act-open">Abrir ↗</a>
                        <button type="button" class="pwa-act-clear" onclick="window.despejarAlertaWebPizarra('b2b', ${Number(p.id)})" title="Despejar de la Pizarra (el prospecto sigue intacto en Bandeja y Prospectos)">✓</button>
                    </div>
                </div>
            `;
        }).join('');

        return `
            <div id="pizarra-consultas-web-box" class="pwa-box">
                <div class="pwa-header" onclick="window.toggleAcordeonConsultasWebPizarra()" title="Click para desplegar o plegar avisos web">
                    <div class="pwa-header-left">
                        <span id="pwa-chev" style="font-size:0.75rem;color:#6b21a8;width:11px;flex-shrink:0;">${state.expandido ? '▼' : '▶'}</span>
                        <span class="pwa-pulse"></span>
                        <span class="pwa-title">🌐 Consultas Web</span>
                        <span class="pwa-count">${total}</span>
                        <span class="pwa-summary">— ${resumen}</span>
                    </div>
                    <div class="pwa-header-right" onclick="event.stopPropagation()">
                        <button type="button" class="pwa-sound" onclick="window.toggleSonidoConsultasWebPizarra()" title="${soundOn ? 'Silenciar sonido' : 'Activar sonido'}">${soundOn ? '🔔' : '🔕'}</button>
                        <a href="${esc(urlBandeja())}" class="pwa-btn-bandeja">📥 Bandeja ↗</a>
                    </div>
                </div>
                <div id="pwa-body" class="pwa-body" style="display:${state.expandido ? 'block' : 'none'};">
                    ${rowsHtml}
                </div>
            </div>
        `;
    };

    window.toggleAcordeonConsultasWebPizarra = function () {
        state.expandido = !state.expandido;
        const body = document.getElementById('pwa-body');
        const chev = document.getElementById('pwa-chev');
        if (body) body.style.display = state.expandido ? 'block' : 'none';
        if (chev) chev.textContent = state.expandido ? '▼' : '▶';
    };

    window.toggleSonidoConsultasWebPizarra = function () {
        try {
            localStorage.setItem(SOUND_KEY, sonidoHabilitado() ? '0' : '1');
        } catch (_) {}
        if (typeof window.actualizarAlertasPizarra === 'function') {
            window.actualizarAlertasPizarra({ force: false });
        }
    };

    window.enfocarConsultasWebPizarra = function () {
        const total = Number(state.cacheDatos.contadores?.total_pendientes || 0);
        if (total === 0) {
            window.location.href = urlBandeja();
            return;
        }
        state.expandido = true;
        const box = document.getElementById('pizarra-consultas-web-box');
        const body = document.getElementById('pwa-body');
        const chev = document.getElementById('pwa-chev');
        if (body) body.style.display = 'block';
        if (chev) chev.textContent = '▼';
        if (box && typeof box.scrollIntoView === 'function') {
            box.scrollIntoView({ behavior: 'smooth', block: 'center' });
        } else if (typeof window.actualizarAlertasPizarra === 'function') {
            window.actualizarAlertasPizarra({ force: false });
        }
    };

    window.abrirConsultaWebEnConsolaWa = function (chatPk, categoriaHint, consultaWebId) {
        const idNum = Number(chatPk || 0);
        if (idNum > 0 && typeof window.abrirConsolaWhatsappLamda === 'function') {
            window.abrirConsolaWhatsappLamda(idNum, { categoriaHint: String(categoriaHint || 'PROSPECTO').toUpperCase() });
            return;
        }
        window.location.href = urlBandeja(consultaWebId ? { id: consultaWebId } : null);
    };

    /**
     * Despeja la alerta SOLO de la Pizarra (`despejado_pizarra = true`).
     * No archiva, no elimina ni descarta el registro comercial.
     */
    window.despejarAlertaWebPizarra = async function (tipo, id) {
        const url = tipo === 'b2b'
            ? `/api/pizarra/consultas-web/portal-b2b/${Number(id)}/despejar-pizarra`
            : `/api/pizarra/consultas-web/${Number(id)}/despejar-pizarra`;
        try {
            const res = await fetch(url, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ despejado: true })
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok || !data.success) {
                if (typeof Swal !== 'undefined') Swal.fire('Error', data.error || 'No se pudo despejar.', 'error');
                return;
            }
            if (typeof Swal !== 'undefined') {
                Swal.fire({
                    toast: true,
                    position: 'top-end',
                    icon: 'success',
                    title: 'Despejada de la Pizarra (sigue en la Bandeja)',
                    showConfirmButton: false,
                    timer: 2400
                });
            }
            if (typeof window.actualizarAlertasPizarra === 'function') {
                window.actualizarAlertasPizarra({ force: false });
            }
        } catch (err) {
            if (typeof Swal !== 'undefined') Swal.fire('Error', err.message, 'error');
        }
    };
})();
