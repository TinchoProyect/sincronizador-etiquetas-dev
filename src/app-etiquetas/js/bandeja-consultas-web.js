/**
 * Controlador de la Bandeja dedicada de 3 columnas (`pages/consultas-web.html`).
 * Cero enlaces externos de despacho: toda respuesta sale por backend (`:3004` y/o SMTP).
 */
(function () {
    'use strict';

    const BTN_HEADER_KEY = 'lamda_pizarra_btn_consultas_web';

    const SUBGRUPOS_META = {
        MAYORISTA_B2B: { key: 'MAYORISTA_B2B', icon: '🏪', short: 'Mayorista', label: 'Mayorista / Comercio', cls: 'bw-badge-web' },
        EMPRENDER_NODO: { key: 'EMPRENDER_NODO', icon: '🚀', short: 'Emprendedor', label: 'Emprendedor / Tienda Propia', cls: 'bw-badge-emp' },
        CONSUMIDOR_FINAL: { key: 'CONSUMIDOR_FINAL', icon: '🛍️', short: 'Consumidor Final', label: 'Consumidor Final', cls: 'bw-badge-min' },
        PRODUCTOR_PROVEEDOR: { key: 'PRODUCTOR_PROVEEDOR', icon: '🌾', short: 'Productor / Pool', label: 'Productor / Proveedor / Pool', cls: 'bw-badge-prod' },
        CONSULTA_GENERAL: { key: 'CONSULTA_GENERAL', icon: '💬', short: 'General', label: 'Consulta General / Otro', cls: 'bw-badge-gen' },
        NO_CALIFICA: { key: 'NO_CALIFICA', icon: '🚫', short: 'Fuera de foco', label: 'Fuera de foco / Spam', cls: 'bw-badge-noc' }
    };
    const SUBGRUPOS_ORDEN = [
        'MAYORISTA_B2B',
        'EMPRENDER_NODO',
        'CONSUMIDOR_FINAL',
        'PRODUCTOR_PROVEEDOR',
        'CONSULTA_GENERAL',
        'NO_CALIFICA'
    ];

    const state = {
        carpeta: 'RECIBIDOS',
        subgrupo: '',
        canal: '',
        q: '',
        searchTimer: null,
        selectedId: null,
        selectedB2BId: null,
        consultas: [],
        portalB2B: [],
        contadores: {},
        preferenciasUi: { mostrar_boton_cabecera_pizarra: false }
    };

    function esc(s) {
        return String(s === undefined || s === null ? '' : s)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function fmtRel(iso) {
        if (!iso) return '';
        const ts = new Date(iso).getTime();
        if (!Number.isFinite(ts)) return '';
        const diffSec = Math.max(0, Math.round((Date.now() - ts) / 1000));
        if (diffSec < 60) return 'ahora';
        const m = Math.round(diffSec / 60);
        if (m < 60) return `hace ${m} min`;
        const h = Math.round(m / 60);
        if (h < 24) return `hace ${h} h`;
        const d = Math.round(h / 24);
        return d === 1 ? 'hace 1 día' : `hace ${d} días`;
    }

    function fmtFechaHora(iso) {
        if (!iso) return '';
        const d = new Date(iso);
        if (!Number.isFinite(d.getTime())) return '';
        return d.toLocaleString('es-AR', { dateStyle: 'short', timeStyle: 'short' });
    }

    function fmtCuit(raw) {
        const d = String(raw || '').replace(/\D/g, '');
        if (d.length !== 11) return String(raw || '');
        return `${d.slice(0, 2)}-${d.slice(2, 10)}-${d.slice(10)}`;
    }

    function fmtTelAR(raw) {
        const d = String(raw || '').replace(/\D/g, '');
        if (d.length < 10) return String(raw || '');
        const loc = d.slice(-10);
        if (loc.startsWith('11')) return `+54 9 11 ${loc.slice(2, 6)}-${loc.slice(6)}`;
        return `+54 9 ${loc.slice(0, 3)} ${loc.slice(3, 6)}-${loc.slice(6)}`;
    }

    function subgrupoDefault(perfil) {
        const k = String(perfil || '').toLowerCase();
        if (k === 'emprender') return 'EMPRENDER_NODO';
        if (k === 'productores') return 'PRODUCTOR_PROVEEDOR';
        if (k === 'minorista') return 'CONSUMIDOR_FINAL';
        return 'MAYORISTA_B2B';
    }

    function metaSubgrupo(subgrupo, perfil) {
        const key = String(subgrupo || subgrupoDefault(perfil)).toUpperCase();
        return SUBGRUPOS_META[key] || SUBGRUPOS_META.MAYORISTA_B2B;
    }

    function aplicarTogglePreferenciaUi(mostrar) {
        const flag = Boolean(mostrar);
        state.preferenciasUi.mostrar_boton_cabecera_pizarra = flag;
        try {
            localStorage.setItem(BTN_HEADER_KEY, flag ? '1' : '0');
        } catch (_) {}
        const chk = document.getElementById('bw-toggle-btn-pizarra');
        if (chk) chk.checked = flag;
    }

    function resolverUrlModulo(puerto, ruta) {
        if (typeof window.LAMDA_RESOLVE_URL === 'function') {
            return window.LAMDA_RESOLVE_URL(`http://localhost:${puerto}${ruta}`);
        }
        const host = String(window.location.hostname || '').toLowerCase();
        const isCloud = host !== 'localhost' && host !== '127.0.0.1' && !host.startsWith('192.168.') && !host.startsWith('10.');
        if (isCloud) {
            return puerto === 3005 ? `${window.location.origin}${ruta}` : `${window.location.origin}/gw/${puerto}${ruta}`;
        }
        return `http://${host || 'localhost'}:${puerto}${ruta}`;
    }

    function toast(icon, title) {
        if (typeof Swal === 'undefined') return;
        Swal.fire({ toast: true, position: 'top-end', icon, title, showConfirmButton: false, timer: 2300 });
    }

    function actualizarContadores() {
        const c = state.contadores || {};
        const set = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = String(v || 0); };
        set('cnt-recibidos', c.recibidos);
        set('cnt-destacados', c.destacados);
        set('cnt-seguimiento', c.seguimiento);
        set('cnt-portal-b2b', c.portal_b2b);
        set('cnt-archivados', c.archivados);
        set('cnt-papelera', c.papelera);

        const sgs = c.subgrupos || {};
        let totalSg = 0;
        SUBGRUPOS_ORDEN.forEach((sgKey) => {
            const val = Number(sgs[sgKey] || 0);
            totalSg += val;
            set(`cnt-sg-${sgKey}`, val);
        });
        set('cnt-sg-all', totalSg);

        document.querySelectorAll('#bw-folders-panel .bw-folder-btn').forEach((b) => {
            b.classList.toggle('active', b.getAttribute('data-folder') === state.carpeta);
        });
        document.querySelectorAll('#bw-subgrupo-chips .bw-sg-btn').forEach((b) => {
            b.classList.toggle('active', (b.getAttribute('data-subgrupo') || '') === state.subgrupo);
        });
        document.querySelectorAll('#bw-canal-chips .bw-filter-chip').forEach((b) => {
            b.classList.toggle('active', b.getAttribute('data-canal') === state.canal);
        });
    }

    function renderLista() {
        const box = document.getElementById('bw-list-container');
        if (!box) return;

        if (state.carpeta === 'PORTAL_B2B') {
            if (state.portalB2B.length === 0) {
                box.innerHTML = `<div class="bw-empty">No hay solicitudes de Portal B2B con ese filtro.</div>`;
                return;
            }
            box.innerHTML = state.portalB2B.map((p) => {
                const active = Number(state.selectedB2BId) === Number(p.id);
                const est = String(p.estado || 'CONTACTO_INICIAL').toUpperCase();
                const estBadge = est === 'CONVERTIDO'
                    ? `<span class="bw-badge bw-badge-ok">Aprobado</span>`
                    : (est === 'DESCARTADO' ? `<span class="bw-badge" style="background:#fee2e2;color:#991b1b;">Descartado</span>` : `<span class="bw-badge bw-badge-b2b">Pendiente</span>`);
                const enPiz = (!p.despejado_pizarra && !['CONVERTIDO', 'DESCARTADO', 'RECHAZADO'].includes(est))
                    ? `<span class="bw-badge bw-badge-piz">En Pizarra</span>` : '';
                return `
                    <div class="bw-list-item ${active ? 'active' : ''}" onclick="window.BandejaWeb.seleccionarB2B(${Number(p.id)})">
                        <div class="bw-item-row1">
                            <div class="bw-item-left">
                                <span class="bw-item-name">${esc(p.nombre_fantasia || p.razon_social || 'Comercio')}</span>
                            </div>
                            <span class="bw-item-time">${esc(fmtRel(p.created_at))}</span>
                        </div>
                        <div class="bw-item-badges">
                            <span class="bw-badge bw-badge-b2b">🔑 Alta B2B</span>
                            ${estBadge}
                            ${enPiz}
                        </div>
                        <div class="bw-item-snippet">${esc([fmtCuit(p.cuit_cuil), p.rubro, p.localidad].filter(Boolean).join(' · '))}</div>
                    </div>
                `;
            }).join('');
            return;
        }

        if (state.consultas.length === 0) {
            box.innerHTML = `<div class="bw-empty">Sin consultas en esta carpeta.</div>`;
            return;
        }

        box.innerHTML = state.consultas.map((it) => {
            const active = Number(state.selectedId) === Number(it.id);
            const sgKey = String(it.subgrupo_comercial || subgrupoDefault(it.perfil)).toUpperCase();
            const sg = metaSubgrupo(sgKey, it.perfil);
            const fueRecal = Boolean(it.calificado_manual) && sgKey !== subgrupoDefault(it.perfil);
            const esWa = it.canal_preferido === 'whatsapp';
            const enPiz = (!it.despejado_pizarra && it.carpeta === 'RECIBIDOS' && !['ATENDIDO', 'DESCARTADO'].includes(it.estado_gestion));
            return `
                <div class="bw-list-item ${active ? 'active' : ''} ${!it.leido ? 'unread' : ''}" onclick="window.BandejaWeb.seleccionarWeb(${Number(it.id)})">
                    <div class="bw-item-row1">
                        <div class="bw-item-left">
                            <button type="button" class="bw-star-btn ${it.destacado ? 'on' : ''}" onclick="event.stopPropagation(); window.BandejaWeb.toggleDestacado(${Number(it.id)}, ${!it.destacado})" title="${it.destacado ? 'Quitar destacado' : 'Destacar'}">${it.destacado ? '★' : '☆'}</button>
                            ${!it.leido ? '<span class="bw-unread-dot" title="No leída"></span>' : ''}
                            <span class="bw-item-name">${esc(it.nombre)}</span>
                        </div>
                        <span class="bw-item-time">${esc(fmtRel(it.created_at))}</span>
                    </div>
                    <div class="bw-item-badges">
                        <span class="bw-badge ${sg.cls}">${esc(sg.icon)} ${esc(sg.short)}${fueRecal ? ' ✎' : ''}</span>
                        <span class="bw-badge ${esWa ? 'bw-badge-ok' : 'bw-badge-web'}">${esWa ? '✅ WA' : '✉ Email'}</span>
                        ${it.fecha_seguimiento ? `<span class="bw-badge bw-badge-seg">📌 Seg.</span>` : ''}
                        ${enPiz ? `<span class="bw-badge bw-badge-piz">En Pizarra</span>` : ''}
                    </div>
                    <div class="bw-item-snippet">${esc(it.mensaje)}</div>
                </div>
            `;
        }).join('');
    }

    function renderDetalleWeb(it) {
        const box = document.getElementById('bw-detail-container');
        if (!box) return;
        const sgKey = String(it.subgrupo_comercial || subgrupoDefault(it.perfil)).toUpperCase();
        const sg = metaSubgrupo(sgKey, it.perfil);
        const fueRecal = Boolean(it.calificado_manual) && sgKey !== subgrupoDefault(it.perfil);
        const esClienteBunker = String(it.chat_categoria_contacto || '').toUpperCase() === 'CLIENTE_BUNKER' || it.chat_bunker_cliente_id != null;
        const esWa = it.canal_preferido === 'whatsapp';
        const contactoTxt = esWa
            ? (it.telefono_canonico ? fmtTelAR(it.telefono_canonico) : '')
            : (it.email || '');
        const hist = Array.isArray(it.historial_respuestas_json) ? it.historial_respuestas_json : [];
        const segVal = it.fecha_seguimiento ? new Date(it.fecha_seguimiento).toISOString().slice(0, 10) : '';
        const enPiz = (!it.despejado_pizarra && it.carpeta === 'RECIBIDOS' && !['ATENDIDO', 'DESCARTADO'].includes(it.estado_gestion));
        const defaultSubject = `Respuesta a tu consulta en LAMDA (Ref. ${it.codigo_consulta})`;

        const crmNoteTxt = esClienteBunker
            ? '🔒 Cliente Búnker protegido en CRM'
            : (it.chat_pk
                ? '🔗 Sincroniza categoría en CRM WhatsApp (excepto Fuera de foco)'
                : 'ℹ️ Sin chat CRM asociado');

        const qualPillsHtml = SUBGRUPOS_ORDEN.map((key) => {
            const m = SUBGRUPOS_META[key];
            const isAct = key === sgKey;
            return `<button type="button" class="bw-qual-pill ${isAct ? 'active' : ''}" data-sg="${key}" onclick="window.BandejaWeb.recalificarSubgrupo(${Number(it.id)}, '${key}')">${esc(m.icon)} ${esc(m.short)}</button>`;
        }).join('');

        let atajoSubgrupoHtml = '';
        if (sgKey === 'MAYORISTA_B2B') {
            if (it.prospecto_match_id) {
                atajoSubgrupoHtml = `<a href="${esc(resolverUrlModulo(3005, '/pages/prospectos.html'))}" target="_blank" rel="noopener" class="bw-btn bw-btn-blue">🎯 En Prospectos (${esc(it.prospecto_match_codigo || `#${it.prospecto_match_id}`)}) ↗</a>`;
            } else if (esClienteBunker) {
                atajoSubgrupoHtml = `<span class="bw-badge bw-badge-ok" style="padding:4px 9px;">🏢 Cliente Búnker</span>`;
            } else {
                atajoSubgrupoHtml = `<button type="button" class="bw-btn bw-btn-blue" onclick="window.BandejaWeb.crearProspecto(${Number(it.id)})">+ Pasar a Preventa / Prospectos</button>`;
            }
        } else if (sgKey === 'EMPRENDER_NODO') {
            atajoSubgrupoHtml = `<a href="${esc(resolverUrlModulo(3005, '/centro-nodos?tab=radar'))}" target="_blank" rel="noopener" class="bw-btn bw-btn-blue">🏘️ Centro Nodos ↗</a>`;
        }

        const histHtml = hist.length === 0
            ? `<div style="font-size:0.84rem;color:#64748b;">Todavía no enviaste respuestas desde esta Bandeja.</div>`
            : hist.map((r) => `
                <div class="bw-reply-hist-item">
                    <div class="bw-reply-hist-meta">
                        <span><strong>${esc(r.por || 'Operador')}</strong> · Canal: ${esc((r.canales || []).join(' + '))}${r.simulated ? ' (Simulado Lab)' : ''}</span>
                        <span>${esc(fmtFechaHora(r.at))}</span>
                    </div>
                    ${r.asunto ? `<div style="font-size:0.78rem;color:#475569;margin-bottom:4px;"><strong>Asunto:</strong> ${esc(r.asunto)}</div>` : ''}
                    <div style="white-space:pre-wrap;">${esc(r.mensaje)}</div>
                </div>
            `).join('');

        box.innerHTML = `
            <div class="bw-card">
                <div class="bw-detail-head">
                    <div>
                        <h2 class="bw-detail-title">${esc(it.nombre)}</h2>
                        <div class="bw-detail-meta">
                            <span class="bw-badge ${sg.cls}">${esc(sg.icon)} ${esc(sg.label)}</span>
                            ${fueRecal ? `<span class="bw-badge bw-badge-origin-muted">Entró por ${esc(it.pagina_origen || '/')} · Recalificado</span>` : `<span class="bw-badge bw-badge-origin-muted">Origen: ${esc(it.pagina_origen || '/')}</span>`}
                            <span class="bw-badge ${esWa ? 'bw-badge-ok' : 'bw-badge-web'}">${esWa ? '✅ WhatsApp verificado OTP' : (it.estado_verificacion === 'VERIFICADO' ? '✅ Email verificado OTP' : '✉ Email')}</span>
                            ${it.articulo_referencia ? `<span class="bw-badge bw-badge-seg">📦 ${esc(it.articulo_referencia)}</span>` : ''}
                            <span style="font-family:monospace;">${esc(it.codigo_consulta)}</span>
                            <span>${esc(contactoTxt)}</span>
                            <span>${esc(fmtFechaHora(it.created_at))}</span>
                            ${enPiz ? `<span class="bw-badge bw-badge-piz">🔔 Visible en Pizarra</span>` : ''}
                        </div>
                    </div>
                </div>
                <div class="bw-toolbar">
                    <button type="button" class="bw-btn bw-btn-star ${it.destacado ? 'active' : ''}" onclick="window.BandejaWeb.toggleDestacado(${Number(it.id)}, ${!it.destacado})">${it.destacado ? '★ Destacado' : '☆ Destacar'}</button>
                    <button type="button" class="bw-btn" onclick="window.BandejaWeb.patch(${Number(it.id)}, { leido: ${!it.leido} })">${it.leido ? '📩 Marcar no leído' : '✅ Marcar leído'}</button>
                    ${it.carpeta === 'RECIBIDOS'
                        ? `<button type="button" class="bw-btn" onclick="window.BandejaWeb.patch(${Number(it.id)}, { carpeta: 'ARCHIVADOS' }, 'Archivada')">📦 Archivar</button>`
                        : `<button type="button" class="bw-btn" onclick="window.BandejaWeb.patch(${Number(it.id)}, { carpeta: 'RECIBIDOS' }, 'Movida a Recibidos')">📥 Mover a Recibidos</button>`
                    }
                    ${it.despejado_pizarra
                        ? `<button type="button" class="bw-btn" onclick="window.BandejaWeb.togglePizarraWeb(${Number(it.id)}, false)">📌 Volver a mostrar en Pizarra</button>`
                        : `<button type="button" class="bw-btn" onclick="window.BandejaWeb.togglePizarraWeb(${Number(it.id)}, true)">✓ Despejar de Pizarra</button>`
                    }
                    ${atajoSubgrupoHtml}
                    ${it.chat_pk
                        ? `<a href="${esc(resolverUrlModulo(3000, '/'))}" target="_blank" class="bw-btn bw-btn-green" title="Abrir Pizarra para gestionar el chat en Consola WhatsApp">💬 Consola WhatsApp ↗</a>`
                        : ''
                    }
                    ${it.carpeta === 'PAPELERA'
                        ? `<button type="button" class="bw-btn" onclick="window.BandejaWeb.patch(${Number(it.id)}, { carpeta: 'RECIBIDOS' }, 'Restaurada a Recibidos')">↩ Restaurar</button>`
                        : `<button type="button" class="bw-btn bw-btn-danger" onclick="window.BandejaWeb.patch(${Number(it.id)}, { carpeta: 'PAPELERA' }, 'Enviada a Papelera')">🗑️ Papelera</button>`
                    }
                </div>
                <div class="bw-qual-box">
                    <div class="bw-qual-head">
                        <span>🎯 Subgrupo comercial (recalificación en 1 clic)</span>
                        <span class="bw-qual-crm-note">${esc(crmNoteTxt)}</span>
                    </div>
                    <div class="bw-qual-pills">
                        ${qualPillsHtml}
                    </div>
                </div>
                <div class="bw-msg-box">${esc(it.mensaje)}</div>
            </div>

            <div class="bw-card">
                <h3 class="bw-section-title">Seguimiento y notas internas</h3>
                <div class="bw-composer-grid" style="align-items:end;">
                    <div class="bw-field" style="margin-bottom:0;">
                        <label for="bw-seg-fecha">Fecha objetivo de seguimiento</label>
                        <input type="date" id="bw-seg-fecha" value="${esc(segVal)}">
                    </div>
                    <div style="display:flex;gap:6px;flex-wrap:wrap;">
                        <button type="button" class="bw-btn bw-btn-plum" onclick="window.BandejaWeb.guardarSeguimiento(${Number(it.id)})">📌 Guardar seguimiento</button>
                        ${segVal ? `<button type="button" class="bw-btn" onclick="window.BandejaWeb.patch(${Number(it.id)}, { fecha_seguimiento: null }, 'Seguimiento quitado')">Quitar fecha</button>` : ''}
                    </div>
                </div>
                <div class="bw-field" style="margin-top:10px;margin-bottom:6px;">
                    <label for="bw-notas-input">Notas internas (solo visibles en LAMDA)</label>
                    <textarea id="bw-notas-input" style="min-height:64px;" placeholder="Anotá acuerdos, horarios, presupuesto enviado...">${esc(it.notas_internas || '')}</textarea>
                </div>
                <button type="button" class="bw-btn" onclick="window.BandejaWeb.guardarNotas(${Number(it.id)})">💾 Guardar notas</button>
                <div class="bw-task-hook">
                    <span>🗂️ <strong>Vínculo con Tareas LAMDA:</strong> ${it.tarea_vinculada_id ? `Tarea vinculada #${esc(it.tarea_vinculada_id)}` : 'Estructura lista para vincular/crear tareas en un próximo paso.'}</span>
                    <button type="button" class="bw-btn" onclick="window.BandejaWeb.marcarTareaFutura()">+ Preparar tarea (próximamente)</button>
                </div>
            </div>

            <div class="bw-card">
                <h3 class="bw-section-title">Responder directamente (100% interno)</h3>
                <div class="bw-channels">
                    <label><input type="checkbox" id="bw-chk-wa" ${esWa ? 'checked' : ''}> 💬 WhatsApp (:3004)</label>
                    <label><input type="checkbox" id="bw-chk-email" ${!esWa ? 'checked' : ''} onchange="document.getElementById('bw-grp-asunto').style.display=this.checked?'':'none'"> ✉ Email SMTP</label>
                </div>
                <div class="bw-composer-grid">
                    <div class="bw-field">
                        <label for="bw-tel">Teléfono WhatsApp destino</label>
                        <input type="text" id="bw-tel" value="${esc(it.telefono_canonico || it.telefono_raw || '')}" placeholder="5492215551234">
                    </div>
                    <div class="bw-field">
                        <label for="bw-email">Email destino</label>
                        <input type="email" id="bw-email" value="${esc(it.email || '')}" placeholder="correo@cliente.com">
                    </div>
                </div>
                <div class="bw-field" id="bw-grp-asunto" style="${!esWa ? '' : 'display:none;'}">
                    <label for="bw-asunto">Asunto del correo</label>
                    <input type="text" id="bw-asunto" value="${esc(defaultSubject)}">
                </div>
                <div class="bw-field">
                    <label for="bw-msg-reply">Mensaje</label>
                    <textarea id="bw-msg-reply" placeholder="Escribí tu respuesta acá...">Hola ${esc(it.nombre)}, gracias por escribirnos desde lamdaser.com.

</textarea>
                </div>
                <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
                    <label style="font-size:0.8rem;color:#475569;display:inline-flex;align-items:center;gap:5px;">
                        <input type="checkbox" id="bw-chk-atendido" checked> Marcar como atendida al enviar
                    </label>
                    <button type="button" class="bw-btn bw-btn-plum" onclick="window.BandejaWeb.enviarRespuesta(${Number(it.id)})">Enviar respuesta</button>
                </div>
            </div>

            <div class="bw-card">
                <h3 class="bw-section-title">Historial de respuestas (${hist.length})</h3>
                ${histHtml}
            </div>
        `;
    }

    function renderDetalleB2B(p) {
        const box = document.getElementById('bw-detail-container');
        if (!box) return;
        const est = String(p.estado || 'CONTACTO_INICIAL').toUpperCase();
        const esFinal = ['CONVERTIDO', 'DESCARTADO', 'RECHAZADO'].includes(est);
        const prospUrl = resolverUrlModulo(3005, '/pages/prospectos.html');
        box.innerHTML = `
            <div class="bw-card">
                <div class="bw-detail-head">
                    <div>
                        <h2 class="bw-detail-title">${esc(p.nombre_fantasia || p.razon_social || 'Comercio')}</h2>
                        <div class="bw-detail-meta">
                            <span class="bw-badge bw-badge-b2b">🔑 Solicitud Alta Portal B2B</span>
                            <span class="bw-badge bw-badge-ok">Lista sugerida interna: Lista ${esc(p.lista_precios_sugerida_id || 5)}</span>
                            <span style="font-family:monospace;">${esc(p.codigo_prospecto)}</span>
                            <span>${esc(fmtFechaHora(p.created_at))}</span>
                        </div>
                    </div>
                </div>
                <div class="bw-toolbar">
                    <a href="${esc(prospUrl)}" target="_blank" rel="noopener" class="bw-btn bw-btn-blue">Revisar / Aprobar en Prospectos ↗</a>
                    ${!esFinal ? (p.despejado_pizarra
                        ? `<button type="button" class="bw-btn" onclick="window.BandejaWeb.togglePizarraB2B(${Number(p.id)}, false)">📌 Volver a mostrar en Pizarra</button>`
                        : `<button type="button" class="bw-btn" onclick="window.BandejaWeb.togglePizarraB2B(${Number(p.id)}, true)">✓ Despejar de Pizarra</button>`
                    ) : ''}
                    ${!esFinal ? `<button type="button" class="bw-btn bw-btn-danger" onclick="window.BandejaWeb.descartarB2B(${Number(p.id)}, '${esc(p.nombre_fantasia || p.codigo_prospecto)}')">🗑️ Descartar solicitud</button>` : ''}
                </div>
                <div class="bw-msg-box" style="background:#f0f9ff;border-color:#bae6fd;border-left-color:#0284c7;white-space:normal;line-height:1.7;">
                    <strong>Contacto:</strong> ${esc(p.contacto_nombre || '-')}<br>
                    <strong>CUIT:</strong> ${esc(fmtCuit(p.cuit_cuil))}<br>
                    <strong>Razón Social:</strong> ${esc(p.razon_social || '-')}<br>
                    <strong>Condición IVA:</strong> ${esc(p.condicion_iva || '-')}<br>
                    <strong>Rubro:</strong> ${esc(p.rubro || '-')}<br>
                    <strong>Localidad:</strong> ${esc(p.localidad || '-')}<br>
                    <strong>WhatsApp:</strong> ${esc(p.telefono_whatsapp ? fmtTelAR(p.telefono_whatsapp) : '-')}<br>
                    <strong>Email:</strong> ${esc(p.email || '-')}
                </div>
            </div>
        `;
    }

    function renderDetalleActual() {
        if (state.carpeta === 'PORTAL_B2B') {
            const p = state.portalB2B.find((x) => Number(x.id) === Number(state.selectedB2BId));
            if (p) renderDetalleB2B(p);
            else document.getElementById('bw-detail-container').innerHTML = `<div class="bw-empty">Seleccioná una solicitud de alta B2B.</div>`;
            return;
        }
        const it = state.consultas.find((x) => Number(x.id) === Number(state.selectedId));
        if (it) renderDetalleWeb(it);
        else document.getElementById('bw-detail-container').innerHTML = `<div class="bw-empty"><div style="font-size:2rem;margin-bottom:8px;">📥</div>Seleccioná una consulta de la lista para leerla, responderla o gestionarla.</div>`;
    }

    async function cargar(opts = {}) {
        const qs = new URLSearchParams({ carpeta: state.carpeta });
        if (state.subgrupo) qs.set('subgrupo', state.subgrupo);
        if (state.canal) qs.set('canal', state.canal);
        if (state.q) qs.set('q', state.q);
        try {
            const res = await fetch(`/api/bandeja-web/consultas?${qs.toString()}`);
            const data = await res.json();
            if (!res.ok || !data.success) return;
            if (data.preferencias_ui && typeof data.preferencias_ui === 'object') {
                aplicarTogglePreferenciaUi(Boolean(data.preferencias_ui.mostrar_boton_cabecera_pizarra));
            }
            state.contadores = data.contadores || {};
            state.consultas = Array.isArray(data.consultas) ? data.consultas : [];
            state.portalB2B = Array.isArray(data.portal_b2b) ? data.portal_b2b : [];

            if (opts.autoSelectFirst) {
                if (state.carpeta === 'PORTAL_B2B' && !state.selectedB2BId && state.portalB2B[0]) {
                    state.selectedB2BId = state.portalB2B[0].id;
                } else if (state.carpeta !== 'PORTAL_B2B' && !state.selectedId && state.consultas[0]) {
                    state.selectedId = state.consultas[0].id;
                }
            }
            actualizarContadores();
            renderLista();
            renderDetalleActual();
        } catch (err) {
            console.warn('Error cargando Bandeja Web:', err);
        }
    }

    async function patch(id, payload, msgOk) {
        try {
            const res = await fetch(`/api/bandeja-web/consultas/${Number(id)}`, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload)
            });
            const data = await res.json();
            if (!res.ok || !data.success) {
                toast('error', data.error || 'No se pudo actualizar.');
                return;
            }
            if (msgOk) toast('success', msgOk);
            await cargar();
        } catch (err) {
            toast('error', err.message);
        }
    }

    window.BandejaWeb = {
        recargar: () => cargar(),
        cambiarCarpeta: (carpeta) => {
            state.carpeta = carpeta;
            state.selectedId = null;
            state.selectedB2BId = null;
            cargar({ autoSelectFirst: true });
        },
        filtrarSubgrupo: (sg) => {
            state.subgrupo = String(sg || '').trim().toUpperCase();
            state.selectedId = null;
            cargar({ autoSelectFirst: true });
        },
        filtrarCanal: (c) => { state.canal = c; cargar({ autoSelectFirst: true }); },
        toggleBotonCabeceraPizarra: async (activo) => {
            const flag = Boolean(activo);
            try {
                const res = await fetch('/api/bandeja-web/preferencias', {
                    method: 'PATCH',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ mostrar_boton_cabecera_pizarra: flag })
                });
                const data = await res.json().catch(() => ({}));
                if (!res.ok || !data.success) {
                    aplicarTogglePreferenciaUi(!flag);
                    toast('error', data.error || 'No se pudo guardar la preferencia.');
                    return;
                }
                aplicarTogglePreferenciaUi(Boolean(data.preferencias_ui?.mostrar_boton_cabecera_pizarra));
                toast('success', flag ? 'Botón rápido activado en cabecera de Pizarra' : 'Botón rápido oculto (acordeón automático activo)');
            } catch (err) {
                aplicarTogglePreferenciaUi(!flag);
                toast('error', err.message);
            }
        },
        recalificarSubgrupo: async (id, subgrupo) => {
            try {
                const res = await fetch(`/api/bandeja-web/consultas/${Number(id)}`, {
                    method: 'PATCH',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ subgrupo_comercial: subgrupo })
                });
                const data = await res.json().catch(() => ({}));
                if (!res.ok || !data.success) {
                    toast('error', data.error || 'No se pudo recalificar.');
                    return;
                }
                const meta = SUBGRUPOS_META[subgrupo] || { short: subgrupo };
                let msg = `Recalificado a ${meta.short}`;
                if (data.crm_sync?.synced) {
                    msg += ` · CRM → ${data.crm_sync.categoria_nueva}`;
                } else if (data.crm_sync?.motivo === 'CLIENTE_BUNKER_PROTEGIDO') {
                    msg += ' · Cliente Búnker intacto en CRM';
                } else if (data.crm_sync?.motivo === 'NO_CALIFICA_NO_OCULTA_CRM') {
                    msg += ' · Chat CRM no ocultado';
                }
                toast('success', msg);
                await cargar();
            } catch (err) {
                toast('error', err.message);
            }
        },
        crearProspecto: async (id) => {
            const it = state.consultas.find((x) => Number(x.id) === Number(id));
            const nombreDef = it?.nombre || 'Comercio Web';
            let payload = { nombre_fantasia: nombreDef, rubro: 'Dietética / Comercio' };
            if (typeof Swal !== 'undefined') {
                const mod = await Swal.fire({
                    title: 'Pasar a Preventa / Prospectos',
                    html: `
                        <div style="text-align:left;font-size:0.86rem;">
                            <label style="display:block;font-weight:700;margin-bottom:3px;">Nombre comercial o referencia</label>
                            <input id="swal-prosp-nombre" class="swal2-input" style="margin:0 0 10px;width:100%;" value="${esc(nombreDef)}">
                            <label style="display:block;font-weight:700;margin-bottom:3px;">Rubro</label>
                            <input id="swal-prosp-rubro" class="swal2-input" style="margin:0 0 10px;width:100%;" value="Dietética / Comercio">
                            <label style="display:block;font-weight:700;margin-bottom:3px;">Localidad (opcional)</label>
                            <input id="swal-prosp-loc" class="swal2-input" style="margin:0;width:100%;" placeholder="Ej: La Plata">
                        </div>
                    `,
                    showCancelButton: true,
                    confirmButtonColor: '#0284c7',
                    confirmButtonText: 'Crear prospecto',
                    cancelButtonText: 'Cancelar',
                    preConfirm: () => ({
                        nombre_fantasia: document.getElementById('swal-prosp-nombre')?.value?.trim() || nombreDef,
                        rubro: document.getElementById('swal-prosp-rubro')?.value?.trim() || 'Dietética / Comercio',
                        localidad: document.getElementById('swal-prosp-loc')?.value?.trim() || ''
                    })
                });
                if (!mod.isConfirmed) return;
                payload = mod.value || payload;
            }
            try {
                const res = await fetch(`/api/bandeja-web/consultas/${Number(id)}/crear-prospecto`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(payload)
                });
                const data = await res.json().catch(() => ({}));
                if (!res.ok || !data.success) {
                    if (typeof Swal !== 'undefined') Swal.fire('Aviso', data.error || 'No se pudo crear el prospecto.', 'warning');
                    return;
                }
                const cod = data.prospecto?.codigo_prospecto || '';
                toast('success', data.ya_existia ? `Ya existía en Prospectos (${cod})` : `Creado en Prospectos (${cod})`);
                await cargar();
            } catch (err) {
                toast('error', err.message);
            }
        },
        buscar: (val) => {
            clearTimeout(state.searchTimer);
            state.searchTimer = setTimeout(() => { state.q = String(val || '').trim(); cargar({ autoSelectFirst: true }); }, 180);
        },
        seleccionarWeb: async (id) => {
            state.selectedId = Number(id);
            const it = state.consultas.find((x) => Number(x.id) === Number(id));
            if (it && !it.leido) {
                it.leido = true;
                await patch(id, { leido: true });
                return;
            }
            renderLista();
            renderDetalleActual();
        },
        seleccionarB2B: (id) => {
            state.selectedB2BId = Number(id);
            renderLista();
            renderDetalleActual();
        },
        toggleDestacado: (id, valor) => patch(id, { destacado: valor }, valor ? 'Marcada como destacada' : 'Destacado quitado'),
        togglePizarraWeb: async (id, despejado) => {
            const res = await fetch(`/api/pizarra/consultas-web/${Number(id)}/despejar-pizarra`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ despejado })
            });
            const data = await res.json().catch(() => ({}));
            if (res.ok && data.success) {
                toast('success', despejado ? 'Despejada de la Pizarra' : 'Volvió a mostrarse en la Pizarra');
                cargar();
            }
        },
        togglePizarraB2B: async (id, despejado) => {
            const res = await fetch(`/api/pizarra/consultas-web/portal-b2b/${Number(id)}/despejar-pizarra`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ despejado })
            });
            const data = await res.json().catch(() => ({}));
            if (res.ok && data.success) {
                toast('success', despejado ? 'Despejada de la Pizarra' : 'Volvió a mostrarse en la Pizarra');
                cargar();
            }
        },
        guardarSeguimiento: (id) => {
            const val = document.getElementById('bw-seg-fecha')?.value || '';
            if (!val) {
                toast('warning', 'Elegí una fecha para el seguimiento.');
                return;
            }
            patch(id, { fecha_seguimiento: `${val}T12:00:00-03:00`, estado_gestion: 'SEGUIMIENTO' }, 'Seguimiento guardado');
        },
        guardarNotas: (id) => {
            const val = document.getElementById('bw-notas-input')?.value || '';
            patch(id, { notas_internas: val }, 'Notas guardadas');
        },
        marcarTareaFutura: () => {
            if (typeof Swal !== 'undefined') {
                Swal.fire({
                    icon: 'info',
                    title: 'Vínculo con Tareas LAMDA',
                    text: 'La columna tarea_vinculada_id ya está preparada en base de datos para conectar este mensaje con el futuro módulo de Tareas sin migraciones adicionales.',
                    confirmButtonColor: '#82467E'
                });
            }
        },
        patch,
        enviarRespuesta: async (id) => {
            const usarWa = Boolean(document.getElementById('bw-chk-wa')?.checked);
            const usarEmail = Boolean(document.getElementById('bw-chk-email')?.checked);
            const tel = String(document.getElementById('bw-tel')?.value || '').trim();
            const email = String(document.getElementById('bw-email')?.value || '').trim();
            const asunto = String(document.getElementById('bw-asunto')?.value || '').trim();
            const msg = String(document.getElementById('bw-msg-reply')?.value || '').trim();
            const marcarAtendido = Boolean(document.getElementById('bw-chk-atendido')?.checked);

            if (!usarWa && !usarEmail) return toast('warning', 'Seleccioná al menos un canal.');
            if (msg.length < 2) return toast('warning', 'Escribí el mensaje de respuesta.');

            if (typeof Swal !== 'undefined') Swal.fire({ title: 'Enviando...', allowOutsideClick: false, didOpen: () => Swal.showLoading() });
            try {
                const res = await fetch(`/api/pizarra/consultas-web/${Number(id)}/responder`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        canales: { whatsapp: usarWa, email: usarEmail },
                        telefono_override: tel,
                        email_override: email,
                        asunto,
                        mensaje_texto: msg,
                        marcar_atendido: marcarAtendido
                    })
                });
                const data = await res.json();
                if (!res.ok || !data.success) {
                    if (typeof Swal !== 'undefined') Swal.fire('Error', data.error || 'No se pudo enviar.', 'error');
                    return;
                }
                const lines = [];
                if (data.resultados?.whatsapp) {
                    const r = data.resultados.whatsapp;
                    lines.push(`• WhatsApp (${esc(r.destino)}): ${r.ok ? (r.simulated ? 'Simulado Lab' : 'Enviado ✓') : `Error: ${esc(r.error)}`}`);
                }
                if (data.resultados?.email) {
                    const r = data.resultados.email;
                    lines.push(`• Email (${esc(r.destino)}): ${r.ok ? (r.simulated ? 'Simulado Lab' : 'Enviado ✓') : `Error: ${esc(r.error)}`}`);
                }
                if (typeof Swal !== 'undefined') {
                    await Swal.fire({
                        icon: 'success',
                        title: data.simulated ? 'Respuesta guardada (Laboratorio)' : '¡Respuesta enviada!',
                        html: `<div style="text-align:left;font-size:0.9rem;">${lines.join('<br>')}</div>`,
                        confirmButtonColor: '#82467E'
                    });
                }
                await cargar();
            } catch (err) {
                if (typeof Swal !== 'undefined') Swal.fire('Error', err.message, 'error');
            }
        },
        descartarB2B: async (id, nombre) => {
            if (typeof Swal !== 'undefined') {
                const c = await Swal.fire({
                    title: '¿Descartar solicitud?',
                    text: `Se marcará "${nombre}" como descartada en Prospectos.`,
                    icon: 'warning',
                    showCancelButton: true,
                    confirmButtonColor: '#be123c',
                    confirmButtonText: 'Sí, descartar',
                    cancelButtonText: 'Cancelar'
                });
                if (!c.isConfirmed) return;
            }
            const res = await fetch(`/api/pizarra/consultas-web/portal-b2b/${Number(id)}/descartar`, { method: 'POST' });
            const data = await res.json().catch(() => ({}));
            if (res.ok && data.success) {
                toast('success', 'Solicitud descartada');
                cargar();
            }
        }
    };

    document.addEventListener('DOMContentLoaded', () => {
        try {
            aplicarTogglePreferenciaUi(localStorage.getItem(BTN_HEADER_KEY) === '1');
        } catch (_) {}
        const params = new URLSearchParams(window.location.search);
        const tab = String(params.get('tab') || '').toUpperCase();
        const qId = parseInt(params.get('id') || '0', 10);
        const b2bId = parseInt(params.get('b2b_id') || '0', 10);
        if (tab === 'PORTAL_B2B') {
            state.carpeta = 'PORTAL_B2B';
            if (b2bId > 0) state.selectedB2BId = b2bId;
        } else if (qId > 0) {
            state.selectedId = qId;
        }
        cargar({ autoSelectFirst: true });
    });
})();
