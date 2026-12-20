/**
 * Widget dinámico de Consultas Web (lamdaser.com) y Solicitudes de Alta Portal B2B
 * para la Pizarra Principal de LAMDA (`src/app-etiquetas/index.html`).
 *
 * Política estricta de comunicaciones administrativas:
 * - Cero enlaces externos de despacho (todo responde directo por backend `:3004` y/o SMTP).
 * - Modal omnicanal previo editable antes de enviar cualquier respuesta.
 */
(function () {
    'use strict';

    const SOUND_KEY = 'lamda_pizarra_web_sound';
    const BASE_TITLE = 'Gestiones Lamda';

    const state = {
        inicializado: false,
        idsVistos: new Set(),
        cacheDatos: {
            contadores: { total_pendientes: 0, web_pendientes: 0, portal_b2b_pendientes: 0, historial_count: 0 },
            consultas_pendientes: [],
            portal_b2b_pendientes: [],
            historial_web: [],
            historial_portal_b2b: []
        },
        tabActiva: 'pendientes', // 'pendientes' | 'historial'
        expandido: true,
        mostrarHistorialSinPendientes: false,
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
            gain.gain.exponentialRampToValueAtTime(0.08, now + 0.03);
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
        if (diffSec < 60) return 'ahora mismo';
        const diffMin = Math.round(diffSec / 60);
        if (diffMin < 60) return `hace ${diffMin} min`;
        const diffH = Math.round(diffMin / 60);
        if (diffH < 24) return `hace ${diffH} h`;
        const diffD = Math.round(diffH / 24);
        return diffD === 1 ? 'hace 1 día' : `hace ${diffD} días`;
    }

    function formatearCuitDisplay(cuitRaw) {
        const d = String(cuitRaw || '').replace(/\D/g, '');
        if (d.length !== 11) return String(cuitRaw || '');
        return `${d.slice(0, 2)}-${d.slice(2, 10)}-${d.slice(10)}`;
    }

    function formatearTelAR(telRaw) {
        const d = String(telRaw || '').replace(/\D/g, '');
        if (d.length < 10) return String(telRaw || '');
        const loc = d.slice(-10);
        if (loc.startsWith('11')) {
            return `+54 9 11 ${loc.slice(2, 6)}-${loc.slice(6)}`;
        }
        return `+54 9 ${loc.slice(0, 3)} ${loc.slice(3, 6)}-${loc.slice(6)}`;
    }

    function etiquetaPerfilWeb(perfil, paginaOrigen) {
        const key = String(perfil || '').toLowerCase();
        const ruta = String(paginaOrigen || '').trim();
        if (key === 'emprender') return { icon: '🚀', label: `Emprender${ruta ? ` · ${ruta}` : ''}`, cls: 'pw-tag-emprender' };
        if (key === 'productores') return { icon: '🌾', label: `Productor${ruta ? ` · ${ruta}` : ''}`, cls: 'pw-tag-productor' };
        if (key === 'minorista') return { icon: '🛍️', label: `Minorista${ruta ? ` · ${ruta}` : ''}`, cls: 'pw-tag-minorista' };
        return { icon: '🏪', label: `Mayorista${ruta ? ` · ${ruta}` : ' · /'}`, cls: 'pw-tag-mayorista' };
    }

    function urlProspectosB2B() {
        if (typeof window.resolverUrlModuloLamda === 'function') {
            return window.resolverUrlModuloLamda(3005, '/pages/prospectos.html');
        }
        const host = String(window.location.hostname || '').toLowerCase();
        const isCloud = host !== 'localhost' && host !== '127.0.0.1' && !host.startsWith('192.168.') && !host.startsWith('10.');
        return isCloud ? `${window.location.origin}/pages/prospectos.html` : 'http://localhost:3005/pages/prospectos.html';
    }

    function inyectarEstilos() {
        if (state.estilosInyectados || document.getElementById('lamda-pizarra-consultas-web-css')) {
            state.estilosInyectados = true;
            return;
        }
        const style = document.createElement('style');
        style.id = 'lamda-pizarra-consultas-web-css';
        style.textContent = `
            .pw-box {
                background: #faf5ff;
                border: 1.5px solid #c084fc;
                border-left: 5px solid #82467E;
                border-radius: 12px;
                margin-bottom: 12px;
                overflow: hidden;
                box-shadow: 0 2px 10px rgba(130, 70, 126, 0.08);
            }
            .pw-header {
                display: flex;
                align-items: center;
                justify-content: space-between;
                gap: 10px;
                flex-wrap: wrap;
                padding: 9px 14px;
                background: linear-gradient(90deg, #f3e8ff 0%, #faf5ff 100%);
                border-bottom: 1px solid #e9d5ff;
                cursor: pointer;
            }
            .pw-header-left {
                display: flex;
                align-items: center;
                gap: 8px;
                flex-wrap: wrap;
                min-width: 0;
            }
            .pw-pulse-dot {
                width: 9px;
                height: 9px;
                border-radius: 50%;
                background: #82467E;
                box-shadow: 0 0 0 0 rgba(130, 70, 126, 0.55);
                animation: pwPulse 2s infinite;
                flex-shrink: 0;
            }
            @keyframes pwPulse {
                0% { box-shadow: 0 0 0 0 rgba(130, 70, 126, 0.55); }
                70% { box-shadow: 0 0 0 8px rgba(130, 70, 126, 0); }
                100% { box-shadow: 0 0 0 0 rgba(130, 70, 126, 0); }
            }
            .pw-title {
                font-size: 0.94rem;
                font-weight: 800;
                color: #581c87;
                white-space: nowrap;
            }
            .pw-badge-count {
                background: #82467E;
                color: #ffffff;
                font-size: 0.74rem;
                font-weight: 800;
                padding: 1px 8px;
                border-radius: 999px;
            }
            .pw-header-right {
                display: flex;
                align-items: center;
                gap: 6px;
                flex-wrap: wrap;
            }
            .pw-tab-btn {
                border: 1px solid #d8b4fe;
                background: #ffffff;
                color: #6b21a8;
                font-size: 0.74rem;
                font-weight: 700;
                padding: 3px 9px;
                border-radius: 999px;
                cursor: pointer;
                transition: all .14s;
            }
            .pw-tab-btn.active {
                background: #82467E;
                color: #ffffff;
                border-color: #82467E;
            }
            .pw-sound-btn {
                border: 1px solid #d8b4fe;
                background: #ffffff;
                color: #581c87;
                font-size: 0.8rem;
                padding: 2px 7px;
                border-radius: 999px;
                cursor: pointer;
            }
            .pw-body {
                padding: 8px 12px 10px;
                display: flex;
                flex-direction: column;
                gap: 8px;
            }
            .pw-item {
                background: #ffffff;
                border: 1px solid #e9d5ff;
                border-radius: 10px;
                padding: 10px 12px;
                display: flex;
                flex-direction: column;
                gap: 6px;
            }
            .pw-item.pw-item-b2b {
                border-color: #bae6fd;
                border-left: 4px solid #0284c7;
                background: #f8fcff;
            }
            .pw-item.pw-item-hist {
                background: #f8fafc;
                border-color: #e2e8f0;
                opacity: 0.92;
            }
            .pw-item-top {
                display: flex;
                align-items: center;
                justify-content: space-between;
                gap: 8px;
                flex-wrap: wrap;
            }
            .pw-tags {
                display: flex;
                align-items: center;
                gap: 5px;
                flex-wrap: wrap;
            }
            .pw-tag {
                display: inline-flex;
                align-items: center;
                gap: 3px;
                font-size: 0.72rem;
                font-weight: 700;
                padding: 2px 7px;
                border-radius: 999px;
                border: 1px solid transparent;
            }
            .pw-tag-mayorista { background: #f3e8ff; color: #6b21a8; border-color: #d8b4fe; }
            .pw-tag-emprender { background: #ecfdf5; color: #065f46; border-color: #a7f3d0; }
            .pw-tag-productor { background: #fef3c7; color: #92400e; border-color: #fde68a; }
            .pw-tag-minorista { background: #e0f2fe; color: #075985; border-color: #bae6fd; }
            .pw-tag-b2b { background: #e0f2fe; color: #0369a1; border-color: #7dd3fc; }
            .pw-tag-verif-wa { background: #dcfce7; color: #166534; border-color: #86efac; }
            .pw-tag-email { background: #ede9fe; color: #5b21b6; border-color: #c4b5fd; }
            .pw-tag-art { background: #f1f5f9; color: #334155; border-color: #cbd5e1; }
            .pw-tag-lista { background: #f0fdfa; color: #0f766e; border-color: #99f6e4; }
            .pw-meta-time {
                font-size: 0.73rem;
                font-weight: 700;
                color: #7e22ce;
                white-space: nowrap;
            }
            .pw-sender {
                font-size: 0.88rem;
                color: #0f172a;
                display: flex;
                align-items: center;
                gap: 8px;
                flex-wrap: wrap;
            }
            .pw-contact-detail {
                font-size: 0.8rem;
                color: #475569;
                font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
            }
            .pw-msg {
                font-size: 0.87rem;
                color: #1e293b;
                line-height: 1.48;
                background: #faf5ff;
                border-radius: 7px;
                padding: 7px 10px;
                white-space: pre-wrap;
                word-break: break-word;
                border: 1px solid #f3e8ff;
            }
            .pw-item-b2b .pw-msg {
                background: #f0f9ff;
                border-color: #e0f2fe;
            }
            .pw-actions {
                display: flex;
                align-items: center;
                gap: 6px;
                flex-wrap: wrap;
                margin-top: 2px;
            }
            .pw-btn {
                border: 1px solid transparent;
                border-radius: 7px;
                padding: 5px 10px;
                font-size: 0.76rem;
                font-weight: 700;
                cursor: pointer;
                display: inline-flex;
                align-items: center;
                gap: 4px;
                text-decoration: none;
                transition: filter .12s;
            }
            .pw-btn:hover { filter: brightness(0.95); }
            .pw-btn-wa { background: #16a34a; color: #ffffff; }
            .pw-btn-quick { background: #0284c7; color: #ffffff; }
            .pw-btn-email { background: #82467E; color: #ffffff; }
            .pw-btn-ok { background: #f1f5f9; color: #334155; border-color: #cbd5e1; }
            .pw-btn-del { background: #fff1f2; color: #be123c; border-color: #fecdd3; }
            .pw-empty {
                text-align: center;
                padding: 14px 10px;
                font-size: 0.84rem;
                color: #64748b;
            }
            .pw-omni-form {
                text-align: left;
                font-size: 0.88rem;
                color: #1e293b;
            }
            .pw-omni-quote {
                background: #f8fafc;
                border-left: 3px solid #82467E;
                border-radius: 6px;
                padding: 8px 10px;
                margin-bottom: 12px;
                font-size: 0.82rem;
                color: #334155;
                white-space: pre-wrap;
                max-height: 110px;
                overflow-y: auto;
            }
            .pw-omni-channels {
                display: flex;
                gap: 12px;
                flex-wrap: wrap;
                margin-bottom: 10px;
                padding: 8px 10px;
                background: #faf5ff;
                border: 1px solid #e9d5ff;
                border-radius: 8px;
            }
            .pw-omni-channels label {
                display: inline-flex;
                align-items: center;
                gap: 6px;
                font-weight: 700;
                cursor: pointer;
                font-size: 0.84rem;
                color: #3b0764;
            }
            .pw-omni-grid {
                display: grid;
                grid-template-columns: 1fr 1fr;
                gap: 8px;
                margin-bottom: 10px;
            }
            @media (max-width: 600px) {
                .pw-omni-grid { grid-template-columns: 1fr; }
            }
            .pw-omni-field label {
                display: block;
                font-size: 0.78rem;
                font-weight: 700;
                color: #475569;
                margin-bottom: 3px;
            }
            .pw-omni-field input, .pw-omni-field textarea {
                width: 100%;
                box-sizing: border-box;
                border: 1px solid #cbd5e1;
                border-radius: 7px;
                padding: 7px 9px;
                font-size: 0.86rem;
                font-family: inherit;
            }
            .pw-omni-field textarea {
                min-height: 105px;
                resize: vertical;
            }
            .pw-nav-pill {
                background: #f3e8ff;
                color: #581c87;
                border: 1px solid #c084fc;
                font-size: 0.82rem;
                font-weight: 800;
                cursor: pointer;
                display: inline-flex;
                align-items: center;
                gap: 5px;
                padding: 5px 12px;
                border-radius: 16px;
                transition: all .15s;
            }
            .pw-nav-pill:hover {
                background: #e9d5ff;
            }
            .pw-nav-badge {
                display: none;
                background: #dc2626;
                color: #ffffff;
                border-radius: 10px;
                padding: 1px 6px;
                font-size: 0.72rem;
                font-weight: 800;
            }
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
        const texto = nuevos.length === 1
            ? `${primero.titulo}`
            : `${nuevos.length} nuevas entradas (${primero.titulo} y más)`;
        Swal.fire({
            toast: true,
            position: 'top-end',
            icon: 'info',
            title: '🌐 Nueva entrada web',
            text: texto,
            showConfirmButton: true,
            confirmButtonText: 'Ver',
            confirmButtonColor: '#82467E',
            timer: 6500,
            timerProgressBar: true
        }).then((r) => {
            if (r.isConfirmed) window.enfocarConsultasWebPizarra();
        });
    }

    function buscarConsultaEnCache(id) {
        const num = parseInt(id, 10);
        const pools = [
            state.cacheDatos.consultas_pendientes || [],
            state.cacheDatos.historial_web || []
        ];
        for (const arr of pools) {
            const found = arr.find((x) => Number(x.id) === num);
            if (found) return found;
        }
        return null;
    }

    function rerenderPizarraLocal() {
        if (typeof window.actualizarAlertasPizarra === 'function') {
            window.actualizarAlertasPizarra({ force: false });
        }
    }

    function renderizarItemWeb(it, esHistorial) {
        const perf = etiquetaPerfilWeb(it.perfil, it.pagina_origen);
        const esWa = it.canal_preferido === 'whatsapp';
        const canalBadge = esWa
            ? `<span class="pw-tag pw-tag-verif-wa">✅ WA verificado</span>`
            : `<span class="pw-tag pw-tag-email">✉ Email</span>`;
        const artBadge = it.articulo_referencia
            ? `<span class="pw-tag pw-tag-art">📦 ${esc(it.articulo_referencia)}</span>`
            : '';
        const refTag = `<span style="font-size:0.71rem;color:#64748b;font-family:monospace;">${esc(it.codigo_consulta)}</span>`;
        const contactoLine = esWa
            ? (it.telefono_canonico ? `<span class="pw-contact-detail">${esc(formatearTelAR(it.telefono_canonico))}</span>` : '')
            : (it.email ? `<span class="pw-contact-detail">${esc(it.email)}</span>` : '');
        const haceTxt = formatearTiempoRelativo(it.created_at);

        let accionesHtml = '';
        if (!esHistorial) {
            if (esWa && it.chat_pk) {
                accionesHtml += `<button type="button" class="pw-btn pw-btn-wa" onclick="window.abrirConsolaWhatsappLamda && window.abrirConsolaWhatsappLamda(${Number(it.chat_pk)})">💬 Abrir Chat</button>`;
            }
            if (esWa) {
                accionesHtml += `<button type="button" class="pw-btn pw-btn-quick" onclick="window.abrirModalRespuestaConsultaWeb(${Number(it.id)}, 'whatsapp')">⚡ Responder</button>`;
            } else {
                accionesHtml += `<button type="button" class="pw-btn pw-btn-email" onclick="window.abrirModalRespuestaConsultaWeb(${Number(it.id)}, 'email')">✉ Responder por Email</button>`;
            }
            accionesHtml += `<button type="button" class="pw-btn pw-btn-ok" onclick="window.cambiarEstadoConsultaWebPizarra(${Number(it.id)}, 'ATENDIDO', ${esWa ? 'true' : 'false'})">✓ Marcar atendido</button>`;
            accionesHtml += `<button type="button" class="pw-btn pw-btn-del" onclick="window.cambiarEstadoConsultaWebPizarra(${Number(it.id)}, 'DESCARTADO', false)">🗑️ Descartar</button>`;
        } else {
            const estBadge = it.estado_gestion === 'DESCARTADO'
                ? `<span class="pw-tag" style="background:#fee2e2;color:#991b1b;border-color:#fca5a5;">Descartado</span>`
                : `<span class="pw-tag pw-tag-verif-wa">Atendido${it.ultima_respuesta_canal ? ` · ${esc(it.ultima_respuesta_canal)}` : ''}</span>`;
            accionesHtml += estBadge;
            accionesHtml += `<button type="button" class="pw-btn pw-btn-ok" onclick="window.cambiarEstadoConsultaWebPizarra(${Number(it.id)}, 'PENDIENTE', false)">↩ Reabrir</button>`;
        }

        return `
            <div class="pw-item ${esHistorial ? 'pw-item-hist' : ''}" data-pw-id="${Number(it.id)}">
                <div class="pw-item-top">
                    <div class="pw-tags">
                        <span class="pw-tag ${perf.cls}">${perf.icon} ${esc(perf.label)}</span>
                        ${canalBadge}
                        ${artBadge}
                        ${refTag}
                    </div>
                    <span class="pw-meta-time">${esc(haceTxt)}</span>
                </div>
                <div class="pw-sender">
                    <strong>${esc(it.nombre)}</strong>
                    ${contactoLine}
                </div>
                <div class="pw-msg">${esc(it.mensaje)}</div>
                <div class="pw-actions">${accionesHtml}</div>
            </div>
        `;
    }

    function renderizarItemPortalB2B(p, esHistorial) {
        const haceTxt = formatearTiempoRelativo(p.created_at);
        const cuitFmt = formatearCuitDisplay(p.cuit_cuil);
        const telFmt = p.telefono_whatsapp ? formatearTelAR(p.telefono_whatsapp) : '';
        const prospUrl = urlProspectosB2B();
        const listaNum = p.lista_precios_sugerida_id || 5;

        let accionesHtml = '';
        if (!esHistorial) {
            accionesHtml += `<a href="${esc(prospUrl)}" target="_blank" rel="noopener" class="pw-btn pw-btn-quick">Revisar / Aprobar ↗</a>`;
            accionesHtml += `<button type="button" class="pw-btn pw-btn-del" onclick="window.descartarSolicitudB2BPizarra(${Number(p.id)}, '${esc(p.nombre_fantasia || p.codigo_prospecto)}')">🗑️ Descartar</button>`;
        } else {
            const est = String(p.estado || '').toUpperCase();
            accionesHtml += est === 'CONVERTIDO'
                ? `<span class="pw-tag pw-tag-verif-wa">✅ Aprobado / Cliente B2B</span>`
                : `<span class="pw-tag" style="background:#fee2e2;color:#991b1b;border-color:#fca5a5;">Descartado</span>`;
            accionesHtml += `<a href="${esc(prospUrl)}" target="_blank" rel="noopener" class="pw-btn pw-btn-ok">Ver en Prospectos ↗</a>`;
        }

        const detalles = [
            cuitFmt ? `CUIT: ${cuitFmt}` : null,
            p.razon_social ? `Razón Social: ${p.razon_social}` : null,
            p.condicion_iva ? `IVA: ${p.condicion_iva}` : null,
            p.rubro ? `Rubro: ${p.rubro}` : null,
            p.localidad ? `Localidad: ${p.localidad}` : null
        ].filter(Boolean).join(' · ');

        return `
            <div class="pw-item pw-item-b2b ${esHistorial ? 'pw-item-hist' : ''}" data-pw-b2b-id="${Number(p.id)}">
                <div class="pw-item-top">
                    <div class="pw-tags">
                        <span class="pw-tag pw-tag-b2b">🔑 Solicitud Alta Portal B2B</span>
                        <span class="pw-tag pw-tag-lista">Lista sugerida: Lista ${esc(listaNum)}</span>
                        <span style="font-size:0.71rem;color:#64748b;font-family:monospace;">${esc(p.codigo_prospecto)}</span>
                    </div>
                    <span class="pw-meta-time" style="color:#0369a1;">${esc(haceTxt)}</span>
                </div>
                <div class="pw-sender">
                    <strong>${esc(p.nombre_fantasia || p.razon_social || 'Comercio')}</strong>
                    ${p.contacto_nombre ? `<span style="font-size:0.82rem;color:#334155;">(${esc(p.contacto_nombre)})</span>` : ''}
                    ${telFmt ? `<span class="pw-contact-detail">${esc(telFmt)}</span>` : ''}
                    ${p.email ? `<span class="pw-contact-detail">${esc(p.email)}</span>` : ''}
                </div>
                <div class="pw-msg">${esc(detalles || 'Solicitud de alta mayorista registrada desde portal.lamdaser.com')}</div>
                <div class="pw-actions">${accionesHtml}</div>
            </div>
        `;
    }

    window.consultarConsultasWebPizarra = async function () {
        inyectarEstilos();
        try {
            const res = await fetch('/api/pizarra/consultas-web');
            if (!res.ok) return state.cacheDatos;
            const data = await res.json();
            if (!data || !data.success) return state.cacheDatos;

            const webPend = Array.isArray(data.consultas_pendientes) ? data.consultas_pendientes : [];
            const b2bPend = Array.isArray(data.portal_b2b_pendientes) ? data.portal_b2b_pendientes : [];
            const nuevos = [];
            const currentIds = new Set();

            webPend.forEach((it) => {
                const key = `web:${it.id}`;
                currentIds.add(key);
                if (state.inicializado && !state.idsVistos.has(key)) {
                    const p = etiquetaPerfilWeb(it.perfil, it.pagina_origen);
                    nuevos.push({ key, titulo: `${it.nombre} (${p.icon} ${p.label})` });
                }
            });
            b2bPend.forEach((p) => {
                const key = `b2b:${p.id}`;
                currentIds.add(key);
                if (state.inicializado && !state.idsVistos.has(key)) {
                    nuevos.push({ key, titulo: `${p.nombre_fantasia || p.contacto_nombre} (🔑 Alta Portal B2B)` });
                }
            });

            state.idsVistos = currentIds;
            state.cacheDatos = data;
            if (!state.inicializado) {
                state.inicializado = true;
            } else if (nuevos.length > 0) {
                state.expandido = true;
                state.tabActiva = 'pendientes';
                notificarNuevasEntradas(nuevos);
            }

            const total = Number(data.contadores?.total_pendientes || (webPend.length + b2bPend.length));
            actualizarBadgeYTitulo(total);
            return data;
        } catch (err) {
            console.warn('Error consultando consultas web en Pizarra:', err);
            return state.cacheDatos;
        }
    };

    window.construirHtmlConsultasWebPizarra = function (datos) {
        inyectarEstilos();
        const d = datos || state.cacheDatos || {};
        const webPend = Array.isArray(d.consultas_pendientes) ? d.consultas_pendientes : [];
        const b2bPend = Array.isArray(d.portal_b2b_pendientes) ? d.portal_b2b_pendientes : [];
        const histWeb = Array.isArray(d.historial_web) ? d.historial_web : [];
        const histB2B = Array.isArray(d.historial_portal_b2b) ? d.historial_portal_b2b : [];

        const totalPend = webPend.length + b2bPend.length;
        const totalHist = histWeb.length + histB2B.length;

        if (totalPend === 0 && !state.mostrarHistorialSinPendientes) return '';

        const tab = (totalPend === 0 && state.mostrarHistorialSinPendientes) ? 'historial' : state.tabActiva;
        const soundOn = sonidoHabilitado();

        let bodyContent = '';
        if (tab === 'pendientes') {
            if (totalPend === 0) {
                bodyContent = `<div class="pw-empty">No hay consultas web ni solicitudes del Portal B2B pendientes.</div>`;
            } else {
                const itemsMezclados = [
                    ...webPend.map((x) => ({ tipo: 'web', ts: new Date(x.created_at).getTime() || 0, item: x })),
                    ...b2bPend.map((x) => ({ tipo: 'b2b', ts: new Date(x.created_at).getTime() || 0, item: x }))
                ].sort((a, b) => b.ts - a.ts);
                bodyContent = itemsMezclados
                    .map((e) => e.tipo === 'web' ? renderizarItemWeb(e.item, false) : renderizarItemPortalB2B(e.item, false))
                    .join('');
            }
        } else {
            if (totalHist === 0) {
                bodyContent = `<div class="pw-empty">Sin movimientos resueltos en los últimos 7 días.</div>`;
            } else {
                const histMezclado = [
                    ...histWeb.map((x) => ({ tipo: 'web', ts: new Date(x.atendido_at || x.created_at).getTime() || 0, item: x })),
                    ...histB2B.map((x) => ({ tipo: 'b2b', ts: new Date(x.updated_at || x.created_at).getTime() || 0, item: x }))
                ].sort((a, b) => b.ts - a.ts);
                bodyContent = histMezclado
                    .map((e) => e.tipo === 'web' ? renderizarItemWeb(e.item, true) : renderizarItemPortalB2B(e.item, true))
                    .join('');
            }
        }

        const chev = state.expandido ? '▼' : '▶';
        return `
            <div id="pizarra-consultas-web-box" class="pw-box">
                <div class="pw-header" onclick="window.toggleAcordeonConsultasWebPizarra()">
                    <div class="pw-header-left">
                        <span id="pw-chevron" style="font-size:0.78rem;color:#6b21a8;width:12px;display:inline-block;">${chev}</span>
                        ${totalPend > 0 ? '<span class="pw-pulse-dot"></span>' : ''}
                        <span class="pw-title">🌐 Consultas Web & Altas Portal B2B</span>
                        <span class="pw-badge-count">${totalPend}</span>
                    </div>
                    <div class="pw-header-right" onclick="event.stopPropagation()">
                        <button type="button" class="pw-tab-btn ${tab === 'pendientes' ? 'active' : ''}" onclick="window.cambiarTabConsultasWebPizarra('pendientes')">Pendientes (${totalPend})</button>
                        <button type="button" class="pw-tab-btn ${tab === 'historial' ? 'active' : ''}" onclick="window.cambiarTabConsultasWebPizarra('historial')">Historial reciente (${totalHist})</button>
                        <button type="button" class="pw-sound-btn" onclick="window.toggleSonidoConsultasWebPizarra()" title="${soundOn ? 'Silenciar aviso sonoro' : 'Activar aviso sonoro'}">${soundOn ? '🔔' : '🔕'}</button>
                    </div>
                </div>
                <div id="pw-body" class="pw-body" style="display:${state.expandido ? 'flex' : 'none'};">
                    ${bodyContent}
                </div>
            </div>
        `;
    };

    window.toggleAcordeonConsultasWebPizarra = function () {
        state.expandido = !state.expandido;
        const body = document.getElementById('pw-body');
        const chev = document.getElementById('pw-chevron');
        if (body) body.style.display = state.expandido ? 'flex' : 'none';
        if (chev) chev.textContent = state.expandido ? '▼' : '▶';
    };

    window.cambiarTabConsultasWebPizarra = function (tab) {
        state.tabActiva = tab === 'historial' ? 'historial' : 'pendientes';
        state.expandido = true;
        if (state.tabActiva === 'historial') {
            state.mostrarHistorialSinPendientes = true;
        } else if ((state.cacheDatos.contadores?.total_pendientes || 0) === 0) {
            state.mostrarHistorialSinPendientes = false;
        }
        rerenderPizarraLocal();
    };

    window.toggleSonidoConsultasWebPizarra = function () {
        try {
            localStorage.setItem(SOUND_KEY, sonidoHabilitado() ? '0' : '1');
        } catch (_) {}
        rerenderPizarraLocal();
    };

    window.enfocarConsultasWebPizarra = function () {
        const totalPend = Number(state.cacheDatos.contadores?.total_pendientes || 0);
        if (totalPend > 0) {
            state.tabActiva = 'pendientes';
            state.expandido = true;
        } else {
            state.mostrarHistorialSinPendientes = !state.mostrarHistorialSinPendientes;
            state.tabActiva = 'historial';
            state.expandido = true;
        }
        rerenderPizarraLocal();
        setTimeout(() => {
            const box = document.getElementById('pizarra-consultas-web-box');
            if (box && typeof box.scrollIntoView === 'function') {
                box.scrollIntoView({ behavior: 'smooth', block: 'center' });
            }
        }, 120);
    };

    window.cambiarEstadoConsultaWebPizarra = async function (id, nuevoEstado, marcarChatLeido) {
        try {
            const res = await fetch(`/api/pizarra/consultas-web/${Number(id)}/estado`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    estado_gestion: nuevoEstado,
                    marcar_chat_leido: Boolean(marcarChatLeido)
                })
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok || !data.success) {
                if (typeof Swal !== 'undefined') Swal.fire('Error', data.error || 'No se pudo actualizar el estado.', 'error');
                return;
            }
            if (typeof Swal !== 'undefined') {
                const lbl = nuevoEstado === 'ATENDIDO' ? 'Marcada como atendida' : (nuevoEstado === 'DESCARTADO' ? 'Descartada' : 'Reabierta');
                Swal.fire({ toast: true, position: 'top-end', icon: 'success', title: lbl, showConfirmButton: false, timer: 2200 });
            }
            rerenderPizarraLocal();
        } catch (err) {
            if (typeof Swal !== 'undefined') Swal.fire('Error', err.message, 'error');
        }
    };

    window.descartarSolicitudB2BPizarra = async function (prospectoId, nombre) {
        if (typeof Swal !== 'undefined') {
            const conf = await Swal.fire({
                title: '¿Descartar solicitud?',
                text: `Se marcará "${nombre}" como descartada (podés verla en Historial reciente).`,
                icon: 'warning',
                showCancelButton: true,
                confirmButtonColor: '#be123c',
                confirmButtonText: 'Sí, descartar',
                cancelButtonText: 'Cancelar'
            });
            if (!conf.isConfirmed) return;
        }
        try {
            const res = await fetch(`/api/pizarra/consultas-web/portal-b2b/${Number(prospectoId)}/descartar`, {
                method: 'POST'
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok || !data.success) {
                if (typeof Swal !== 'undefined') Swal.fire('Error', data.error || 'No se pudo descartar.', 'error');
                return;
            }
            if (typeof Swal !== 'undefined') {
                Swal.fire({ toast: true, position: 'top-end', icon: 'success', title: 'Solicitud descartada', showConfirmButton: false, timer: 2200 });
            }
            rerenderPizarraLocal();
        } catch (err) {
            if (typeof Swal !== 'undefined') Swal.fire('Error', err.message, 'error');
        }
    };

    /**
     * Modal omnicanal previo obligatorio (WhatsApp :3004 + Email SMTP).
     */
    window.abrirModalRespuestaConsultaWeb = async function (id, canalInicial) {
        const it = buscarConsultaEnCache(id);
        if (!it || typeof Swal === 'undefined') return;

        const prefWa = canalInicial === 'whatsapp' || (!canalInicial && it.canal_preferido === 'whatsapp');
        const prefEmail = canalInicial === 'email' || (!canalInicial && it.canal_preferido === 'email');
        const defaultSubject = `Respuesta a tu consulta en LAMDA (Ref. ${it.codigo_consulta})`;
        const saludo = `Hola ${it.nombre || ''}, gracias por escribirnos desde lamdaser.com.\n\n`;

        const result = await Swal.fire({
            title: `Responder a ${it.nombre}`,
            width: 600,
            html: `
                <div class="pw-omni-form">
                    <div class="pw-omni-quote"><strong>Consulta original (${esc(it.codigo_consulta)}):</strong>\n${esc(it.mensaje)}</div>
                    <div class="pw-omni-channels">
                        <label><input type="checkbox" id="pw-chk-wa" ${prefWa ? 'checked' : ''}> 💬 WhatsApp (:3004)</label>
                        <label><input type="checkbox" id="pw-chk-email" ${prefEmail ? 'checked' : ''}> ✉ Email SMTP</label>
                    </div>
                    <div class="pw-omni-grid">
                        <div class="pw-omni-field">
                            <label for="pw-input-tel">Teléfono WhatsApp destino</label>
                            <input type="text" id="pw-input-tel" value="${esc(it.telefono_canonico || it.telefono_raw || '')}" placeholder="Ej: 5492215551234">
                        </div>
                        <div class="pw-omni-field">
                            <label for="pw-input-email">Email destino</label>
                            <input type="email" id="pw-input-email" value="${esc(it.email || '')}" placeholder="correo@cliente.com">
                        </div>
                    </div>
                    <div class="pw-omni-field" id="pw-grp-asunto" style="margin-bottom:10px;${prefEmail ? '' : 'display:none;'}">
                        <label for="pw-input-asunto">Asunto del correo</label>
                        <input type="text" id="pw-input-asunto" value="${esc(defaultSubject)}">
                    </div>
                    <div class="pw-omni-field">
                        <label for="pw-input-mensaje">Mensaje de respuesta</label>
                        <textarea id="pw-input-mensaje">${esc(saludo)}</textarea>
                    </div>
                </div>
            `,
            showCancelButton: true,
            confirmButtonText: 'Enviar respuesta',
            cancelButtonText: 'Cancelar',
            confirmButtonColor: '#82467E',
            focusConfirm: false,
            didOpen: () => {
                const chkEmail = document.getElementById('pw-chk-email');
                const grpAsunto = document.getElementById('pw-grp-asunto');
                if (chkEmail && grpAsunto) {
                    chkEmail.addEventListener('change', () => {
                        grpAsunto.style.display = chkEmail.checked ? '' : 'none';
                    });
                }
                const ta = document.getElementById('pw-input-mensaje');
                if (ta) {
                    ta.focus();
                    ta.setSelectionRange(ta.value.length, ta.value.length);
                }
            },
            preConfirm: () => {
                const usarWa = Boolean(document.getElementById('pw-chk-wa')?.checked);
                const usarEmail = Boolean(document.getElementById('pw-chk-email')?.checked);
                const tel = String(document.getElementById('pw-input-tel')?.value || '').trim();
                const email = String(document.getElementById('pw-input-email')?.value || '').trim();
                const asunto = String(document.getElementById('pw-input-asunto')?.value || '').trim();
                const mensaje = String(document.getElementById('pw-input-mensaje')?.value || '').trim();

                if (!usarWa && !usarEmail) {
                    Swal.showValidationMessage('Seleccioná al menos un canal (WhatsApp o Email).');
                    return false;
                }
                if (usarWa && tel.replace(/\D/g, '').length < 10) {
                    Swal.showValidationMessage('Ingresá un número de WhatsApp válido.');
                    return false;
                }
                if (usarEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
                    Swal.showValidationMessage('Ingresá una dirección de Email válida.');
                    return false;
                }
                if (mensaje.length < 2) {
                    Swal.showValidationMessage('Escribí el mensaje de respuesta.');
                    return false;
                }
                return { canales: { whatsapp: usarWa, email: usarEmail }, telefono_override: tel, email_override: email, asunto, mensaje_texto: mensaje, marcar_atendido: true };
            }
        });

        if (!result.isConfirmed || !result.value) return;

        Swal.fire({ title: 'Enviando respuesta...', allowOutsideClick: false, didOpen: () => Swal.showLoading() });
        try {
            const res = await fetch(`/api/pizarra/consultas-web/${Number(it.id)}/responder`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(result.value)
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok || !data.success) {
                Swal.fire('Error', data.error || 'No se pudo enviar la respuesta.', 'error');
                return;
            }
            const detalles = [];
            if (data.resultados?.whatsapp) {
                const r = data.resultados.whatsapp;
                detalles.push(r.ok
                    ? `• WhatsApp (${esc(r.destino)}): ${r.simulated ? 'Simulado en Laboratorio' : 'Enviado ✓'}`
                    : `• WhatsApp (${esc(r.destino)}): Error — ${esc(r.error || '')}`);
            }
            if (data.resultados?.email) {
                const r = data.resultados.email;
                detalles.push(r.ok
                    ? `• Email (${esc(r.destino)}): ${r.simulated ? 'Simulado en Laboratorio' : 'Enviado ✓'}`
                    : `• Email (${esc(r.destino)}): Error — ${esc(r.error || '')}`);
            }
            await Swal.fire({
                icon: 'success',
                title: data.simulated ? 'Respuesta registrada (Laboratorio)' : '¡Respuesta enviada!',
                html: `<div style="text-align:left;font-size:0.9rem;line-height:1.6;">${detalles.join('<br>')}</div>`,
                confirmButtonColor: '#82467E'
            });
            rerenderPizarraLocal();
        } catch (err) {
            Swal.fire('Error', err.message, 'error');
        }
    };
})();
