/**
 * Controlador de la Bandeja dedicada de 3 columnas (`pages/consultas-web.html`).
 * Diseño respirable: Quién -> Qué dijo -> Responder en el primer pantallazo.
 * Deep-link real hacia Consola WhatsApp (`/?abrir_wa=1&wa_chat=<id>&wa_cat=<cat>`)
 * reutilizando la pestaña abierta vía BroadcastChannel('lamda_wa_nav').
 * Cero enlaces externos de despacho (todo sale por backend interno).
 */
(function () {
    'use strict';

    const BTN_HEADER_KEY = 'lamda_pizarra_btn_consultas_web';

    const SUBGRUPOS_META = {
        MAYORISTA_B2B: { key: 'MAYORISTA_B2B', icon: '🏪', short: 'Mayorista', label: 'Mayorista / Comercio', cls: 'bw-badge-web' },
        EMPRENDER_NODO: { key: 'EMPRENDER_NODO', icon: '🚀', short: 'Emprendedor', label: 'Emprendedor / Tienda Propia', cls: 'bw-badge-emp' },
        CONSUMIDOR_FINAL: { key: 'CONSUMIDOR_FINAL', icon: '🛍️', short: 'Consumidor Final', label: 'Consumidor Final', cls: 'bw-badge-min' },
        PRODUCTOR_PROVEEDOR: { key: 'PRODUCTOR_PROVEEDOR', icon: '🌾', short: 'Productor / Pool', label: 'Productor / Proveedor / Pool', cls: 'bw-badge-prod' },
        CONSULTA_GENERAL: { key: 'CONSULTA_GENERAL', icon: '💬', short: 'Consulta General', label: 'Consulta General / Otro', cls: 'bw-badge-gen' },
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
        preferenciasUi: { mostrar_boton_cabecera_pizarra: false },
        editarDestinoOpen: false,
        asistenteCache: {},
        asistenteCargandoId: null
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
        if (m < 60) return `${m}m`;
        const h = Math.round(m / 60);
        if (h < 24) return `${h}h`;
        const d = Math.round(h / 24);
        return `${d}d`;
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

    function construirDeepLinkConsolaWa(chatPk, categoria) {
        const qs = new URLSearchParams({
            abrir_wa: '1',
            wa_chat: String(Number(chatPk))
        });
        if (categoria) qs.set('wa_cat', String(categoria).toUpperCase());
        return resolverUrlModulo(3000, `/?${qs.toString()}`);
    }

    function toast(icon, title) {
        if (typeof Swal === 'undefined') return;
        Swal.fire({ toast: true, position: 'top-end', icon, title, showConfirmButton: false, timer: 2300 });
    }

    function cerrarMenusMas() {
        document.querySelectorAll('.bw-more-menu.open').forEach((el) => el.classList.remove('open'));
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

        document.querySelectorAll('#bw-folders-panel .bw-folder-btn').forEach((b) => {
            b.classList.toggle('active', b.getAttribute('data-folder') === state.carpeta);
        });

        const sgs = c.subgrupos || {};
        let totalSg = 0;
        SUBGRUPOS_ORDEN.forEach((k) => { totalSg += Number(sgs[k] || 0); });

        const selSg = document.getElementById('bw-filter-subgrupo');
        if (selSg) {
            const optsHtml = [
                `<option value="">Todos los subgrupos (${totalSg})</option>`,
                ...SUBGRUPOS_ORDEN.map((k) => {
                    const m = SUBGRUPOS_META[k];
                    const n = Number(sgs[k] || 0);
                    return `<option value="${k}">${esc(m.icon)} ${esc(m.short)} (${n})</option>`;
                })
            ].join('');
            selSg.innerHTML = optsHtml;
            selSg.value = state.subgrupo || '';
        }

        const selCanal = document.getElementById('bw-filter-canal');
        if (selCanal) selCanal.value = state.canal || '';

        const wrapFiltros = document.getElementById('bw-compact-filters');
        if (wrapFiltros) {
            wrapFiltros.style.display = state.carpeta === 'PORTAL_B2B' ? 'none' : 'grid';
        }
    }

    function renderLista() {
        const box = document.getElementById('bw-list-container');
        if (!box) return;

        if (state.carpeta === 'PORTAL_B2B') {
            if (state.portalB2B.length === 0) {
                box.innerHTML = `<div class="bw-empty">No hay solicitudes de Portal B2B.</div>`;
                return;
            }
            box.innerHTML = state.portalB2B.map((p) => {
                const active = Number(state.selectedB2BId) === Number(p.id);
                const est = String(p.estado || 'CONTACTO_INICIAL').toUpperCase();
                const estBadge = est === 'CONVERTIDO'
                    ? `<span class="bw-badge bw-badge-ok">Aprobado</span>`
                    : (est === 'DESCARTADO' ? `<span class="bw-badge bw-badge-noc">Descartado</span>` : `<span class="bw-badge bw-badge-b2b">🔑 Alta B2B</span>`);
                return `
                    <div class="bw-list-item ${active ? 'active' : ''}" onclick="window.BandejaWeb.seleccionarB2B(${Number(p.id)})">
                        <div class="bw-item-row1">
                            <div class="bw-item-left">
                                <span class="bw-item-name">${esc(p.nombre_fantasia || p.razon_social || 'Comercio')}</span>
                            </div>
                            <span class="bw-item-right">${esc(fmtRel(p.created_at))}</span>
                        </div>
                        <div class="bw-item-row2">
                            ${estBadge}
                            <span class="bw-item-snippet">${esc([fmtCuit(p.cuit_cuil), p.rubro, p.localidad].filter(Boolean).join(' · '))}</span>
                        </div>
                    </div>
                `;
            }).join('');
            return;
        }

        if (state.consultas.length === 0) {
            box.innerHTML = `<div class="bw-empty">Sin consultas en esta vista.</div>`;
            return;
        }

        box.innerHTML = state.consultas.map((it) => {
            const active = Number(state.selectedId) === Number(it.id);
            const sgKey = String(it.subgrupo_comercial || subgrupoDefault(it.perfil)).toUpperCase();
            const sg = metaSubgrupo(sgKey, it.perfil);
            const fueRecal = Boolean(it.calificado_manual) && sgKey !== subgrupoDefault(it.perfil);
            const iconoCanal = it.canal_preferido === 'email' ? '✉' : '💬';
            const tituloCanal = it.canal_preferido === 'email' ? 'Email' : 'WhatsApp';
            return `
                <div class="bw-list-item ${active ? 'active' : ''} ${!it.leido ? 'unread' : ''}" onclick="window.BandejaWeb.seleccionarWeb(${Number(it.id)})">
                    <div class="bw-item-row1">
                        <div class="bw-item-left">
                            <button type="button" class="bw-star-btn ${it.destacado ? 'on' : ''}" onclick="event.stopPropagation(); window.BandejaWeb.toggleDestacado(${Number(it.id)}, ${!it.destacado})" title="${it.destacado ? 'Quitar destacado' : 'Destacar'}">${it.destacado ? '★' : '☆'}</button>
                            ${!it.leido ? '<span class="bw-unread-dot" title="No leída"></span>' : ''}
                            <span class="bw-item-name">${esc(it.nombre)}</span>
                        </div>
                        <span class="bw-item-right" title="${tituloCanal}">${iconoCanal} ${esc(fmtRel(it.created_at))}</span>
                    </div>
                    <div class="bw-item-row2">
                        <span class="bw-badge ${sg.cls}">${esc(sg.icon)} ${esc(sg.short)}${fueRecal ? ' ✎' : ''}</span>
                        <span class="bw-item-snippet">${esc(it.mensaje)}</span>
                    </div>
                </div>
            `;
        }).join('');
    }

    function inferirRubroModal(mensaje) {
        const t = String(mensaje || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
        if (/\b(panaderia|pasteleria|reposteria)\b/.test(t)) return 'Panadería / Pastelería';
        if (/\b(heladeria)\b/.test(t)) return 'Heladería';
        if (/\b(gastronomia|restaurante|restaurant|resto|bar|cafeteria|cafe|catering|hotel|pizzeria|cocina|rotiseria|bodegon|hamburgueseria|parrilla|cantina|brunch)\b/.test(t)) return 'Gastronomía';
        if (/\b(elaborador|fabrica|produccion\s+de\s+alimentos)\b/.test(t)) return 'Elaborador';
        if (/\b(dietetica|dieteticas|herboristeria|almacen\s+natural|tienda\s+natural)\b/.test(t)) return 'Dietética';
        if (/\b(autoservicio|supermercado|minimercado|despensa|kiosco|maxikiosco|almacen|mercado)\b/.test(t)) return 'Autoservicio / Supermercado';
        return 'Dietética';
    }

    function renderBloqueAsistenteHtml(it) {
        const idNum = Number(it.id);
        const cache = state.asistenteCache[idNum] || null;
        const cargando = Number(state.asistenteCargandoId) === idNum;
        const vc = cache?.verificacion_catalogo || null;
        const sug = cache?.sugerencia || null;
        const pre = cache?.pre_alta || null;

        let badgeCatHtml = '';
        if (vc && vc.badge_ui) {
            const esPiv = vc.estado_catalogo === 'NO_EN_CATALOGO_PIVOTE' || vc.estado_catalogo === 'MIXTO_PARCIAL';
            const esOk = vc.estado_catalogo === 'EN_CATALOGO_CONFIRMADO';
            const bg = esPiv ? '#fffbeb' : (esOk ? '#ecfdf5' : '#f1f5f9');
            const bd = esPiv ? '#fcd34d' : (esOk ? '#6ee7b7' : '#cbd5e1');
            const fg = esPiv ? '#92400e' : (esOk ? '#065f46' : '#334155');
            badgeCatHtml = `<div style="background:${bg};border:1px solid ${bd};color:${fg};border-radius:7px;padding:5px 9px;font-size:0.76rem;font-weight:700;margin-top:8px;">${esc(vc.badge_ui)}</div>`;
        }

        let opcionesHtml = '';
        if (cargando) {
            opcionesHtml = `<div style="font-size:0.8rem;color:#64748b;padding:8px 0;">Analizando consulta y verificando catálogo real…</div>`;
        } else if (sug && Array.isArray(sug.opciones_respuesta) && sug.opciones_respuesta.length > 0) {
            opcionesHtml = `<div style="display:flex;flex-direction:column;gap:7px;margin-top:8px;">
                ${sug.opciones_respuesta.map((op, i) => `
                    <div style="border:1px solid ${op.recomendada ? '#c084fc' : '#e2e8f0'};background:${op.recomendada ? '#faf5ff' : '#fff'};border-radius:8px;padding:8px 10px;">
                        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:4px;">
                            <span style="font-size:0.75rem;font-weight:800;color:${op.recomendada ? '#581c87' : '#334155'};">${op.recomendada ? '★ ' : ''}${esc(op.etiqueta_corta || `Opción ${i + 1}`)}</span>
                            <button type="button" class="bw-btn bw-btn-plum" style="padding:3px 9px;font-size:0.72rem;" onclick="window.BandejaWeb.aplicarSugerencia(${idNum}, ${i})">✓ Al cuadro</button>
                        </div>
                        <div style="font-size:0.82rem;color:#1e293b;white-space:pre-wrap;line-height:1.45;">${esc(op.texto)}</div>
                    </div>
                `).join('')}
            </div>`;
        }

        const btnLinkAltaHtml = (pre && pre.url_alta)
            ? `<button type="button" class="bw-btn" style="font-size:0.75rem;padding:4px 9px;" onclick="window.BandejaWeb.insertarLinkAlta(${idNum})">📝 Insertar Link de Alta (${esc(pre.rubro || 'B2B')})</button>`
            : '';

        return `
            <div style="border:1px solid #e9d5ff;background:#fcfaff;border-radius:9px;padding:10px 12px;margin-bottom:10px;">
                <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
                    <span style="font-size:0.82rem;font-weight:800;color:#581c87;">✨ Asistente Comercial LAMDA</span>
                    <div style="display:flex;gap:6px;flex-wrap:wrap;">
                        ${btnLinkAltaHtml}
                        <button type="button" class="bw-btn bw-btn-plum" style="padding:4px 10px;font-size:0.76rem;" onclick="window.BandejaWeb.sugerirRespuesta(${idNum}, true)" ${cargando ? 'disabled' : ''}>${cargando ? 'Generando…' : (sug ? '↻ Regenerar' : '✨ Sugerir respuesta')}</button>
                    </div>
                </div>
                <div style="display:flex;gap:6px;margin-top:7px;">
                    <input type="text" id="bw-asist-inst" style="flex:1;border:1px solid #cbd5e1;border-radius:7px;padding:5px 9px;font-size:0.79rem;background:#fff;" placeholder="Instrucción opcional (ej: ofrecele lista y pedile WhatsApp)...">
                </div>
                ${badgeCatHtml}
                ${opcionesHtml}
            </div>
        `;
    }

    function renderCompositorHtml(it, { esWa, telFmt, defaultSubject }) {
        return `
            ${renderBloqueAsistenteHtml(it)}
            <div class="bw-reply-head">
                <h3 class="bw-reply-title">Responder</h3>
                <div class="bw-reply-controls">
                    <label><input type="checkbox" id="bw-chk-wa" ${esWa ? 'checked' : ''}> 💬 WhatsApp</label>
                    <label><input type="checkbox" id="bw-chk-email" ${!esWa ? 'checked' : ''} onchange="document.getElementById('bw-grp-asunto').style.display=this.checked?'':'none'"> ✉ Email</label>
                </div>
            </div>
            <div class="bw-dest-summary">
                <span>Para: <strong>${esc([
                    esWa ? (telFmt ? `WA ${telFmt}` : '') : (it.email ? `Email ${it.email}` : ''),
                    esWa && it.email ? `Email ${it.email}` : (!esWa && telFmt ? `WA ${telFmt}` : '')
                ].filter(Boolean).join(' · ') || 'Sin destino cargado')}</strong></span>
                <button type="button" class="bw-link-btn" onclick="window.BandejaWeb.toggleEditarDestino()">✏️ Editar destino</button>
            </div>
            <div id="bw-dest-inputs" class="bw-composer-grid" style="display:${state.editarDestinoOpen ? 'grid' : 'none'};">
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
                <textarea id="bw-msg-reply" placeholder="Usá una sugerencia del asistente arriba o escribí tu respuesta acá..."></textarea>
            </div>
            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
                <label style="font-size:0.79rem;color:#475569;display:inline-flex;align-items:center;gap:5px;cursor:pointer;">
                    <input type="checkbox" id="bw-chk-atendido" checked> Marcar como atendida
                </label>
                <button type="button" class="bw-btn bw-btn-plum" onclick="window.BandejaWeb.enviarRespuesta(${Number(it.id)})">Enviar respuesta</button>
            </div>
        `;
    }

    function renderDetalleWeb(it) {
        const box = document.getElementById('bw-detail-container');
        if (!box) return;
        const sgKey = String(it.subgrupo_comercial || subgrupoDefault(it.perfil)).toUpperCase();
        const fueRecal = Boolean(it.calificado_manual) && sgKey !== subgrupoDefault(it.perfil);
        const esClienteBunker = String(it.chat_categoria_contacto || '').toUpperCase() === 'CLIENTE_BUNKER' || it.chat_bunker_cliente_id != null;
        const esWa = it.canal_preferido === 'whatsapp';
        const telFmt = it.telefono_canonico ? fmtTelAR(it.telefono_canonico) : (it.telefono_raw || '');
        const contactoTxt = esWa ? telFmt : (it.email || '');
        const hist = Array.isArray(it.historial_respuestas_json) ? it.historial_respuestas_json : [];
        const segVal = it.fecha_seguimiento ? new Date(it.fecha_seguimiento).toISOString().slice(0, 10) : '';
        const notasVal = String(it.notas_internas || '').trim();
        const abrirNotas = Boolean(segVal || notasVal);
        const defaultSubject = `Respuesta a tu consulta en LAMDA (Ref. ${it.codigo_consulta})`;

        const crmHint = esClienteBunker
            ? 'Cliente Búnker protegido en CRM'
            : (it.chat_pk
                ? 'Al cambiar, sincroniza categoría en CRM WhatsApp (excepto Fuera de foco)'
                : 'Sin chat CRM asociado');

        const sgOptionsHtml = SUBGRUPOS_ORDEN.map((key) => {
            const m = SUBGRUPOS_META[key];
            return `<option value="${key}" ${key === sgKey ? 'selected' : ''}>${esc(m.icon)} ${esc(m.short)}</option>`;
        }).join('');

        const metaPartes = [
            contactoTxt,
            fmtFechaHora(it.created_at),
            it.codigo_consulta
        ].filter(Boolean);
        if (fueRecal) {
            metaPartes.push(`Entró por ${it.pagina_origen || '/'}`);
        }

        const waDeepLink = it.chat_pk ? construirDeepLinkConsolaWa(it.chat_pk, it.chat_categoria_contacto || '') : '';

        // Opciones secundarias en menú "⋯"
        const menuItems = [];
        menuItems.push(`<button type="button" class="bw-more-item" onclick="window.BandejaWeb.patch(${Number(it.id)}, { leido: ${!it.leido} })">${it.leido ? '📩 Marcar como no leído' : '✅ Marcar como leído'}</button>`);
        menuItems.push(it.despejado_pizarra
            ? `<button type="button" class="bw-more-item" onclick="window.BandejaWeb.togglePizarraWeb(${Number(it.id)}, false)">📌 Volver a mostrar en Pizarra</button>`
            : `<button type="button" class="bw-more-item" onclick="window.BandejaWeb.togglePizarraWeb(${Number(it.id)}, true)">✓ Despejar de Pizarra</button>`
        );
        if (sgKey === 'MAYORISTA_B2B') {
            menuItems.push(`<div class="bw-more-sep"></div>`);
            if (it.prospecto_match_id) {
                menuItems.push(`<a href="${esc(resolverUrlModulo(3005, '/pages/prospectos.html'))}" target="_blank" rel="noopener" class="bw-more-item">🎯 Ver en Prospectos (${esc(it.prospecto_match_codigo || `#${it.prospecto_match_id}`)}) ↗</a>`);
            } else if (esClienteBunker) {
                menuItems.push(`<div class="bw-more-static">🏢 Ya es Cliente Búnker</div>`);
            } else {
                menuItems.push(`<button type="button" class="bw-more-item" onclick="window.BandejaWeb.crearProspecto(${Number(it.id)})">+ Pasar a Preventa / Prospectos</button>`);
            }
        } else if (sgKey === 'EMPRENDER_NODO') {
            menuItems.push(`<div class="bw-more-sep"></div>`);
            menuItems.push(`<a href="${esc(resolverUrlModulo(3005, '/centro-nodos?tab=radar'))}" target="_blank" rel="noopener" class="bw-more-item">🏘️ Abrir Centro Nodos ↗</a>`);
        }
        menuItems.push(`<div class="bw-more-sep"></div>`);
        menuItems.push(it.carpeta === 'PAPELERA'
            ? `<button type="button" class="bw-more-item" onclick="window.BandejaWeb.patch(${Number(it.id)}, { carpeta: 'RECIBIDOS' }, 'Restaurada a Recibidos')">↩ Restaurar a Recibidos</button>`
            : `<button type="button" class="bw-more-item danger" onclick="window.BandejaWeb.patch(${Number(it.id)}, { carpeta: 'PAPELERA' }, 'Enviada a Papelera')">🗑️ Enviar a Papelera</button>`
        );

        const histCardHtml = hist.length > 0 ? `
            <div class="bw-card">
                <h3 class="bw-section-title">Historial de respuestas (${hist.length})</h3>
                ${hist.map((r) => `
                    <div class="bw-reply-hist-item">
                        <div class="bw-reply-hist-meta">
                            <span><strong>${esc(r.por || 'Operador')}</strong> · ${esc((r.canales || []).join(' + '))}${r.simulated ? ' (Simulado Lab)' : ''}</span>
                            <span>${esc(fmtFechaHora(r.at))}</span>
                        </div>
                        ${r.asunto ? `<div style="font-size:0.78rem;color:#475569;margin-bottom:4px;"><strong>Asunto:</strong> ${esc(r.asunto)}</div>` : ''}
                        <div style="white-space:pre-wrap;">${esc(r.mensaje)}</div>
                    </div>
                `).join('')}
            </div>
        ` : '';

        const destResumen = [
            esWa ? (telFmt ? `WA ${telFmt}` : '') : (it.email ? `Email ${it.email}` : ''),
            esWa && it.email ? `Email ${it.email}` : (!esWa && telFmt ? `WA ${telFmt}` : '')
        ].filter(Boolean).join(' · ');

        const bloqueRespuestaHtml = it.chat_pk
            ? `
            <div class="bw-card" style="background:#f0fdf4;border-color:#86efac;border-left:4px solid #16a34a;">
                <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;">
                    <div style="min-width:0;flex:1;">
                        <div style="font-size:0.9rem;font-weight:800;color:#166534;margin-bottom:3px;">💬 Este contacto ya está activo en Consola WhatsApp</div>
                        <div style="font-size:0.8rem;color:#15803d;line-height:1.4;">Atendelo allá con el Asistente Híbrido (verificación real de catálogo, pivote comercial, +Link de Alta y PDFs). Al responder por WhatsApp, esta consulta se marca como atendida automáticamente.</div>
                    </div>
                    <a href="${esc(waDeepLink)}" target="lamda_pizarra_principal" class="bw-btn bw-btn-green" style="padding:9px 14px;font-size:0.84rem;" onclick="return window.BandejaWeb.abrirEnConsolaWa(event, ${Number(it.chat_pk)}, '${esc(it.chat_categoria_contacto || '')}', '${esc(waDeepLink)}')">💬 Atender con Asistente en WhatsApp ↗</a>
                </div>
            </div>
            <details class="bw-card bw-notes-acc">
                <summary>
                    <span>Modo alternativo: responder desde esta Bandeja Web</span>
                    <span style="font-size:0.72rem;color:#94a3b8;font-weight:600;">Email / respaldo</span>
                </summary>
                <div class="bw-notes-body">
                    ${renderCompositorHtml(it, { esWa, telFmt, defaultSubject })}
                </div>
            </details>
            `
            : `
            <div class="bw-card">
                ${renderCompositorHtml(it, { esWa, telFmt, defaultSubject })}
            </div>
            `;

        box.innerHTML = `
            <div class="bw-card">
                <div class="bw-detail-head">
                    <div class="bw-detail-ident">
                        <h2 class="bw-detail-title">${esc(it.nombre)}</h2>
                        <div class="bw-detail-sub">${metaPartes.map((p) => `<span>${esc(p)}</span>`).join('<span style="color:#cbd5e1;">·</span>')}${it.articulo_referencia ? `<span style="color:#cbd5e1;">·</span><span>📦 ${esc(it.articulo_referencia)}</span>` : ''}</div>
                    </div>
                    <div class="bw-head-actions">
                        <select class="bw-sg-select" title="${esc(crmHint)}" onchange="window.BandejaWeb.recalificarSubgrupo(${Number(it.id)}, this.value)">
                            ${sgOptionsHtml}
                        </select>
                        <button type="button" class="bw-btn bw-btn-icon bw-btn-star ${it.destacado ? 'active' : ''}" onclick="window.BandejaWeb.toggleDestacado(${Number(it.id)}, ${!it.destacado})" title="${it.destacado ? 'Quitar destacado' : 'Destacar'}">${it.destacado ? '★' : '☆'}</button>
                        ${it.carpeta === 'RECIBIDOS'
                            ? `<button type="button" class="bw-btn" onclick="window.BandejaWeb.patch(${Number(it.id)}, { carpeta: 'ARCHIVADOS' }, 'Archivada')">📦 Archivar</button>`
                            : `<button type="button" class="bw-btn" onclick="window.BandejaWeb.patch(${Number(it.id)}, { carpeta: 'RECIBIDOS' }, 'Movida a Recibidos')">📥 Recibidos</button>`
                        }
                        ${it.chat_pk
                            ? `<a href="${esc(waDeepLink)}" target="lamda_pizarra_principal" class="bw-btn bw-btn-green" onclick="return window.BandejaWeb.abrirEnConsolaWa(event, ${Number(it.chat_pk)}, '${esc(it.chat_categoria_contacto || '')}', '${esc(waDeepLink)}')" title="Abrir este chat en Consola WhatsApp">💬 Consola WA ↗</a>`
                            : ''
                        }
                        <div class="bw-more-wrap">
                            <button type="button" class="bw-btn bw-btn-icon" onclick="event.stopPropagation(); window.BandejaWeb.toggleMenuMas(this)" title="Más acciones">⋯</button>
                            <div class="bw-more-menu" onclick="event.stopPropagation()">${menuItems.join('')}</div>
                        </div>
                    </div>
                </div>
                <div class="bw-msg-box">${esc(it.mensaje)}</div>
            </div>

            ${bloqueRespuestaHtml}

            ${histCardHtml}

            <details class="bw-card bw-notes-acc" ${abrirNotas ? 'open' : ''}>
                <summary>
                    <span>Seguimiento y notas internas${segVal ? ` · ${esc(segVal)}` : ''}</span>
                    <span style="font-size:0.72rem;color:#94a3b8;font-weight:600;">${notasVal ? 'Con notas' : 'Opcional'}</span>
                </summary>
                <div class="bw-notes-body">
                    <div class="bw-composer-grid" style="align-items:end;margin-bottom:10px;">
                        <div class="bw-field" style="margin-bottom:0;">
                            <label for="bw-seg-fecha">Fecha objetivo de seguimiento</label>
                            <input type="date" id="bw-seg-fecha" value="${esc(segVal)}">
                        </div>
                        <div style="display:flex;gap:6px;flex-wrap:wrap;">
                            <button type="button" class="bw-btn bw-btn-plum" onclick="window.BandejaWeb.guardarSeguimiento(${Number(it.id)})">📌 Guardar fecha</button>
                            ${segVal ? `<button type="button" class="bw-btn" onclick="window.BandejaWeb.patch(${Number(it.id)}, { fecha_seguimiento: null }, 'Seguimiento quitado')">Quitar</button>` : ''}
                        </div>
                    </div>
                    <div class="bw-field" style="margin-bottom:7px;">
                        <label for="bw-notas-input">Notas internas (solo visibles en LAMDA)</label>
                        <textarea id="bw-notas-input" style="min-height:64px;" placeholder="Anotá acuerdos, horarios, presupuesto enviado...">${esc(it.notas_internas || '')}</textarea>
                    </div>
                    <button type="button" class="bw-btn" onclick="window.BandejaWeb.guardarNotas(${Number(it.id)})">💾 Guardar notas</button>
                </div>
            </details>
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
                    <div class="bw-detail-ident">
                        <h2 class="bw-detail-title">${esc(p.nombre_fantasia || p.razon_social || 'Comercio')}</h2>
                        <div class="bw-detail-sub">
                            <span class="bw-badge bw-badge-b2b">🔑 Alta Portal B2B</span>
                            <span>${esc(p.codigo_prospecto)}</span>
                            <span>${esc(fmtFechaHora(p.created_at))}</span>
                            <span style="color:#166534;font-weight:700;">Lista sugerida: ${esc(p.lista_precios_sugerida_id || 5)}</span>
                        </div>
                    </div>
                    <div class="bw-head-actions">
                        <a href="${esc(prospUrl)}" target="_blank" rel="noopener" class="bw-btn bw-btn-blue">Revisar / Aprobar ↗</a>
                        ${!esFinal ? (p.despejado_pizarra
                            ? `<button type="button" class="bw-btn" onclick="window.BandejaWeb.togglePizarraB2B(${Number(p.id)}, false)">📌 Mostrar en Pizarra</button>`
                            : `<button type="button" class="bw-btn" onclick="window.BandejaWeb.togglePizarraB2B(${Number(p.id)}, true)">✓ Despejar</button>`
                        ) : ''}
                        ${!esFinal ? `<button type="button" class="bw-btn" style="color:#be123c;border-color:#fecdd3;" onclick="window.BandejaWeb.descartarB2B(${Number(p.id)}, '${esc(p.nombre_fantasia || p.codigo_prospecto)}')">🗑️ Descartar</button>` : ''}
                    </div>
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
        if (it) {
            renderDetalleWeb(it);
            // Auto-sugerencia suave para consultas solo-Email pendientes sin caché todavía
            if (!it.chat_pk && it.canal_preferido === 'email' && String(it.estado_gestion || 'PENDIENTE') === 'PENDIENTE' && !state.asistenteCache[Number(it.id)] && Number(state.asistenteCargandoId) !== Number(it.id)) {
                window.BandejaWeb.sugerirRespuesta(Number(it.id), false);
            }
        }
        else document.getElementById('bw-detail-container').innerHTML = `<div class="bw-empty"><div style="font-size:2rem;margin-bottom:8px;">📥</div>Seleccioná una consulta de la lista para leerla y responder.</div>`;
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
        cerrarMenusMas();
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
            state.editarDestinoOpen = false;
            cargar({ autoSelectFirst: true });
        },
        filtrarSubgrupo: (sg) => {
            state.subgrupo = String(sg || '').trim().toUpperCase();
            state.selectedId = null;
            cargar({ autoSelectFirst: true });
        },
        filtrarCanal: (c) => {
            state.canal = String(c || '').trim().toLowerCase();
            state.selectedId = null;
            cargar({ autoSelectFirst: true });
        },
        buscar: (val) => {
            clearTimeout(state.searchTimer);
            state.searchTimer = setTimeout(() => { state.q = String(val || '').trim(); cargar({ autoSelectFirst: true }); }, 180);
        },
        toggleMenuMas: (btn) => {
            const menu = btn?.parentElement?.querySelector('.bw-more-menu');
            const estaba = menu?.classList.contains('open');
            cerrarMenusMas();
            if (menu && !estaba) menu.classList.add('open');
        },
        toggleEditarDestino: () => {
            state.editarDestinoOpen = !state.editarDestinoOpen;
            const el = document.getElementById('bw-dest-inputs');
            if (el) el.style.display = state.editarDestinoOpen ? 'grid' : 'none';
        },
        abrirEnConsolaWa: (ev, chatPk, categoria, fallbackUrl) => {
            // Reutiliza la pestaña de Pizarra ya abierta mediante BroadcastChannel si responde en 180ms;
            // si no hay otra pestaña abierta, permite la navegación natural del <a target="lamda_pizarra_principal">.
            if (typeof BroadcastChannel === 'undefined') {
                return true;
            }
            if (ev) ev.preventDefault();
            const reqId = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
            let ackRecibido = false;
            let ch;
            try {
                ch = new BroadcastChannel('lamda_wa_nav');
                ch.onmessage = (m) => {
                    if (m?.data?.type === 'OPEN_WA_CHAT_ACK' && m.data.reqId === reqId) {
                        ackRecibido = true;
                        toast('success', 'Chat abierto en la pestaña de Pizarra');
                        try { ch.close(); } catch (_) {}
                    }
                };
                ch.postMessage({
                    type: 'OPEN_WA_CHAT',
                    reqId,
                    chatId: Number(chatPk),
                    categoria: String(categoria || '').toUpperCase()
                });
            } catch (_) {
                window.open(fallbackUrl, 'lamda_pizarra_principal');
                return false;
            }
            setTimeout(() => {
                if (!ackRecibido) {
                    try { ch.close(); } catch (_) {}
                    window.open(fallbackUrl, 'lamda_pizarra_principal');
                }
            }, 180);
            return false;
        },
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
                toast('success', flag ? 'Botón rápido activado en Pizarra' : 'Botón rápido oculto (acordeón automático activo)');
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
                    msg += ' · Cliente Búnker intacto';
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
            cerrarMenusMas();
            const it = state.consultas.find((x) => Number(x.id) === Number(id));
            const nombreDef = it?.nombre || 'Comercio Web';
            const rubroDef = inferirRubroModal(it?.mensaje || '');
            let payload = { nombre_fantasia: nombreDef, rubro: rubroDef };
            if (typeof Swal !== 'undefined') {
                const mod = await Swal.fire({
                    title: 'Pasar a Preventa / Prospectos',
                    html: `
                        <div style="text-align:left;font-size:0.86rem;">
                            <label style="display:block;font-weight:700;margin-bottom:3px;">Nombre comercial o referencia</label>
                            <input id="swal-prosp-nombre" class="swal2-input" style="margin:0 0 10px;width:100%;" value="${esc(nombreDef)}">
                            <label style="display:block;font-weight:700;margin-bottom:3px;">Rubro</label>
                            <input id="swal-prosp-rubro" class="swal2-input" style="margin:0 0 10px;width:100%;" value="${esc(rubroDef)}">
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
                        rubro: document.getElementById('swal-prosp-rubro')?.value?.trim() || rubroDef,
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
        seleccionarWeb: async (id) => {
            state.selectedId = Number(id);
            state.editarDestinoOpen = false;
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
            cerrarMenusMas();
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
        sugerirRespuesta: async (id, forzar) => {
            const idNum = Number(id);
            const inst = String(document.getElementById('bw-asist-inst')?.value || '').trim();
            state.asistenteCargandoId = idNum;
            const it = state.consultas.find((x) => Number(x.id) === idNum);
            const estDetails = document.querySelector('#bw-detail-container details.bw-notes-acc');
            const estabaAbiertoAlt = estDetails ? estDetails.open : false;
            if (it) renderDetalleWeb(it);
            if (estabaAbiertoAlt) {
                const detNew = document.querySelector('#bw-detail-container details.bw-notes-acc');
                if (detNew) detNew.open = true;
            }
            try {
                const res = await fetch(`/api/bandeja-web/consultas/${idNum}/asistente-sugerir`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ instruccion_operador: inst, forzar_recalculo: Boolean(forzar) })
                });
                const data = await res.json().catch(() => ({}));
                if (res.ok && data.success) {
                    state.asistenteCache[idNum] = data;
                } else {
                    toast('error', data.error || 'No se pudo generar sugerencia.');
                }
            } catch (err) {
                toast('error', err.message);
            } finally {
                if (Number(state.asistenteCargandoId) === idNum) state.asistenteCargandoId = null;
                if (Number(state.selectedId) === idNum && it) {
                    renderDetalleWeb(it);
                    if (estabaAbiertoAlt) {
                        const detAfter = document.querySelector('#bw-detail-container details.bw-notes-acc');
                        if (detAfter) detAfter.open = true;
                    }
                    const instEl = document.getElementById('bw-asist-inst');
                    if (instEl && inst) instEl.value = inst;
                }
            }
        },
        aplicarSugerencia: (id, idx) => {
            const cache = state.asistenteCache[Number(id)];
            const op = cache?.sugerencia?.opciones_respuesta?.[Number(idx)];
            if (!op) return;
            const txt = document.getElementById('bw-msg-reply');
            if (txt) {
                txt.value = op.texto || '';
                txt.focus();
            }
            const asu = document.getElementById('bw-asunto');
            if (asu && cache?.sugerencia?.asunto_sugerido) {
                asu.value = cache.sugerencia.asunto_sugerido;
            }
            toast('success', 'Sugerencia copiada al cuadro');
        },
        insertarLinkAlta: (id) => {
            const url = state.asistenteCache[Number(id)]?.pre_alta?.url_alta;
            if (!url) return;
            const txt = document.getElementById('bw-msg-reply');
            if (!txt) return;
            const frase = `Podés completar tu alta mayorista (CUIT, CUIL o DNI) en ${url} y te habilito la lista.`;
            txt.value = txt.value.trim() ? `${txt.value.trim()}\n\n${frase}` : frase;
            txt.focus();
        },
        guardarNotas: (id) => {
            const val = document.getElementById('bw-notas-input')?.value || '';
            patch(id, { notas_internas: val }, 'Notas guardadas');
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

    document.addEventListener('click', () => cerrarMenusMas());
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
