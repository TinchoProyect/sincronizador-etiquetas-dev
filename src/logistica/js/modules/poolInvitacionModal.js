/**
 * Modal compartido de invitación al Pool Mayorista B2B:
 * - QR grande de mostrador para escaneo presencial
 * - Copia rápida de enlace
 * - Despacho Omnicanal vía backend LAMDA (WhatsApp :3004 + Email SMTP)
 *   PROHIBIDO usar wa.me o mailto: desde pantallas internas/vendedor.
 */
(function () {
    'use strict';

    function escHtml(val) {
        return String(val ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function fmtArs(n) {
        const val = Number(n || 0);
        if (!Number.isFinite(val) || val <= 0) return '';
        return val.toLocaleString('es-AR', { style: 'currency', currency: 'ARS', maximumFractionDigits: 0 });
    }

    function resolverBaseUrl(redInfo) {
        const h = String(window.location.hostname || '').toLowerCase();
        const esLocalhost = h === 'localhost' || h === '127.0.0.1';
        if (redInfo && redInfo.es_laboratorio && esLocalhost && redInfo.host_recomendado_movil && redInfo.host_recomendado_movil !== 'localhost') {
            return `http://${redInfo.host_recomendado_movil}:${redInfo.puerto_logistica || 3005}`;
        }
        return window.location.origin;
    }

    async function fetchJson(url, opts) {
        const res = await fetch(url, opts);
        const json = await res.json().catch(() => ({}));
        if (!res.ok || json.success === false) {
            throw new Error(json.error || `Error HTTP ${res.status}`);
        }
        return json;
    }

    const PoolInvitacionModal = {
        async abrir(opts = {}) {
            const {
                bunkerClienteId = null,
                prospectoId = null,
                campanaIdPreferida = null,
                labelDefault = '',
                waDefault = '',
                emailDefault = '',
                darkTheme = false
            } = opts;

            const bg = darkTheme ? '#1e293b' : '#ffffff';
            const color = darkTheme ? '#f8fafc' : '#0f172a';
            const muted = darkTheme ? '#94a3b8' : '#64748b';
            const boxBg = darkTheme ? '#0f172a' : '#f8fafc';
            const border = darkTheme ? '#334155' : '#cbd5e1';

            if (typeof Swal === 'undefined') {
                alert('SweetAlert2 no está cargado en esta pantalla.');
                return;
            }

            Swal.fire({
                title: 'Preparando Pase Pool...',
                background: bg,
                color,
                allowOutsideClick: false,
                showConfirmButton: false,
                didOpen: () => Swal.showLoading()
            });

            let campanas = [];
            let redInfo = null;
            try {
                const rInv = await fetchJson('/api/logistica/pool/campanas-invitables');
                campanas = rInv.data || [];
                redInfo = rInv.red || null;
            } catch (err) {
                Swal.fire({ icon: 'error', title: 'Error', text: err.message, background: bg, color });
                return;
            }

            if (campanas.length === 0) {
                Swal.fire({
                    icon: 'info',
                    title: 'Sin lotes abiertos en el Pool',
                    text: 'No hay campañas activas publicadas para invitar en este momento.',
                    background: bg,
                    color
                });
                return;
            }

            const campInicial = (campanaIdPreferida && campanas.find(c => Number(c.id) === Number(campanaIdPreferida))) || campanas[0];
            const baseUrlQr = resolverBaseUrl(redInfo);
            let tokenDataActual = null;
            let campActual = campInicial;

            const emitirTokenParaCampana = async (campObj) => {
                const resTok = await fetchJson(`/api/logistica/pool/campanas/${campObj.id}/tokens`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        rol: 'PROSPECTO_INVITACION',
                        bunker_cliente_id: bunkerClienteId ? Number(bunkerClienteId) : undefined,
                        prospecto_id: prospectoId ? Number(prospectoId) : undefined,
                        destinatario_label: labelDefault || undefined,
                        destinatario_contacto: waDefault || undefined,
                        base_url: baseUrlQr
                    })
                });
                return resTok.data;
            };

            try {
                tokenDataActual = await emitirTokenParaCampana(campActual);
            } catch (err) {
                Swal.fire({ icon: 'error', title: 'No se pudo generar el pase', text: err.message, background: bg, color });
                return;
            }

            const construirMensaje = (campObj, tok) => {
                const nombre = tok?.cliente?.cliente_nombre || tok?.prospecto?.nombre_fantasia || labelDefault || '';
                const precioRef = fmtArs(campObj.precio_anticipado_final_caja || campObj.precio_sena_final_caja || campObj.precio_plano_final_caja);
                const saludo = nombre ? `Hola ${nombre}!` : 'Hola!';
                return [
                    `${saludo} Te compartimos acceso directo al *Pool Mayorista LAMDA*:`,
                    `📦 *${campObj.producto_nombre}* (${campObj.productor_marca})`,
                    precioRef ? `💰 Desde *${precioRef}* por caja puesta en La Plata (IVA inc.)` : '',
                    ``,
                    tok?.es_pase_nominal_cliente
                        ? `👉 Entrá directo con tus datos precargados (sin login ni clave):`
                        : `👉 Elegí tus cajas en el pallet y reservá con tu CUIT (sin login previo):`,
                    tok.url_portal
                ].filter(Boolean).join('\n');
            };

            const renderChecklist = (items, cls, field, checkedFirst) => {
                if (!Array.isArray(items) || items.length === 0) return '';
                return items.map((it, idx) => `
                    <label style="display:flex;align-items:center;gap:6px;font-size:0.75rem;margin-bottom:3px;cursor:pointer;color:${color};">
                        <input type="checkbox" class="${cls}" value="${escHtml(it.valor)}" ${checkedFirst && idx === 0 ? 'checked' : ''}>
                        <span style="font-weight:700;">${escHtml(it.valor)}</span>
                        <span style="color:${muted};font-size:0.7rem;">(${escHtml(it.label || field)})</span>
                    </label>
                `).join('');
            };

            const opcionesCamp = campanas.map(c =>
                `<option value="${c.id}" ${Number(c.id) === Number(campActual.id) ? 'selected' : ''}>[${escHtml(c.codigo)}] ${escHtml(c.producto_nombre)} (${escHtml(c.productor_marca)})</option>`
            ).join('');

            const contactosOmni = tokenDataActual.contactos_omnicanal || { telefonos: [], emails: [] };
            const waPre = waDefault || (contactosOmni.telefonos?.[0]?.valor || '');
            const emPre = emailDefault || (contactosOmni.emails?.[0]?.valor || '');
            const badgeHtml = tokenDataActual.es_pase_nominal_cliente
                ? `<span style="display:inline-block;padding:2px 9px;border-radius:999px;background:rgba(16,185,129,0.16);border:1px solid rgba(16,185,129,0.45);color:${darkTheme ? '#6ee7b7' : '#065f46'};font-size:0.73rem;font-weight:800;">🎫 Pase Nominal Cliente Búnker (sin login · precarga ficha)</span>`
                : `<span style="display:inline-block;padding:2px 9px;border-radius:999px;background:rgba(124,58,237,0.16);border:1px solid rgba(167,139,250,0.45);color:${darkTheme ? '#ddd6fe' : '#5b21b6'};font-size:0.73rem;font-weight:800;">🎫 Pase Rápido de Calle / Prospecto</span>`;

            await Swal.fire({
                title: `<div style="font-size:1.08rem;font-weight:900;color:${color};">🤝 Pase Directo · Pool Mayorista</div>`,
                width: 540,
                background: bg,
                color,
                showConfirmButton: true,
                confirmButtonText: 'Cerrar',
                confirmButtonColor: darkTheme ? '#475569' : '#64748b',
                html: `
                    <div style="text-align:left;font-size:0.82rem;display:flex;flex-direction:column;gap:0.65rem;">
                        <div style="text-align:center;">${badgeHtml}</div>

                        <div>
                            <label style="font-size:0.72rem;font-weight:800;color:${muted};display:block;margin-bottom:3px;">Lote activo a compartir</label>
                            <select id="pim-sel-campana" style="width:100%;padding:0.48rem 0.6rem;border-radius:8px;border:1px solid ${border};background:${boxBg};color:${color};font-size:0.82rem;font-weight:700;">
                                ${opcionesCamp}
                            </select>
                        </div>

                        <div style="text-align:center;background:${boxBg};border:1px solid ${border};border-radius:12px;padding:0.7rem;">
                            <div style="font-size:0.72rem;color:${muted};font-weight:700;margin-bottom:0.4rem;">Escaneo inmediato en mostrador</div>
                            <div style="display:inline-block;background:#ffffff;padding:8px;border-radius:10px;border:1px solid #e2e8f0;">
                                <img id="pim-qr-img" src="${tokenDataActual.qr_data_url || ''}" alt="QR Pool" style="width:190px;height:190px;display:block;">
                            </div>
                            <div style="display:flex;gap:6px;margin-top:0.55rem;">
                                <input id="pim-url-input" type="text" readonly value="${escHtml(tokenDataActual.url_portal)}" style="flex:1;padding:0.42rem 0.55rem;border-radius:7px;border:1px solid ${border};background:${bg};color:${color};font-size:0.72rem;font-family:monospace;">
                                <button type="button" id="pim-btn-copy" style="padding:0.42rem 0.7rem;border-radius:7px;border:none;background:#334155;color:#fff;font-weight:800;font-size:0.76rem;cursor:pointer;">📋 Copiar</button>
                            </div>
                        </div>

                        <div style="background:${boxBg};border:1px solid ${border};border-radius:10px;padding:0.65rem;">
                            <div style="font-size:0.76rem;font-weight:800;margin-bottom:0.4rem;">📤 Enviar por Motor Omnicanal LAMDA</div>
                            <div style="display:flex;gap:12px;flex-wrap:wrap;margin-bottom:0.45rem;font-size:0.76rem;font-weight:700;">
                                <label style="color:${darkTheme ? '#6ee7b7' : '#059669'};cursor:pointer;"><input type="checkbox" id="pim-chk-wa" checked> WhatsApp (:3004)</label>
                                <label style="color:${darkTheme ? '#93c5fd' : '#2563eb'};cursor:pointer;"><input type="checkbox" id="pim-chk-em" ${emPre ? 'checked' : ''}> Email SMTP</label>
                                <label style="color:${muted};cursor:pointer;"><input type="checkbox" id="pim-chk-qr-wa" checked> Adjuntar QR</label>
                            </div>

                            <div id="pim-box-wa" style="margin-bottom:0.45rem;">
                                ${renderChecklist(contactosOmni.telefonos, 'pim-tel-pick', 'WhatsApp', true)}
                                <input id="pim-wa-manual" type="tel" value="${contactosOmni.telefonos?.length ? '' : escHtml(waPre)}" placeholder="+ WhatsApp manual (ej: 2215551234)" style="width:100%;box-sizing:border-box;padding:0.4rem 0.55rem;border-radius:7px;border:1px solid ${border};background:${bg};color:${color};font-size:0.78rem;">
                            </div>

                            <div id="pim-box-em" style="margin-bottom:0.45rem;display:${emPre ? 'block' : 'none'};">
                                ${renderChecklist(contactosOmni.emails, 'pim-em-pick', 'Email', true)}
                                <input id="pim-em-manual" type="email" value="${contactosOmni.emails?.length ? '' : escHtml(emPre)}" placeholder="+ Email manual (ej: compras@local.com)" style="width:100%;box-sizing:border-box;padding:0.4rem 0.55rem;border-radius:7px;border:1px solid ${border};background:${bg};color:${color};font-size:0.78rem;margin-bottom:4px;">
                                <input id="pim-asunto" type="text" value="${escHtml(`Pool Mayorista LAMDA · ${campActual.producto_nombre}`)}" placeholder="Asunto email" style="width:100%;box-sizing:border-box;padding:0.4rem 0.55rem;border-radius:7px;border:1px solid ${border};background:${bg};color:${color};font-size:0.78rem;">
                            </div>

                            <textarea id="pim-msg" rows="5" style="width:100%;box-sizing:border-box;padding:0.45rem 0.55rem;border-radius:7px;border:1px solid ${border};background:${bg};color:${color};font-size:0.74rem;line-height:1.35;">${escHtml(construirMensaje(campActual, tokenDataActual))}</textarea>
                            <div id="pim-feedback" style="display:none;margin-top:6px;padding:6px 8px;border-radius:7px;font-size:0.74rem;font-weight:700;"></div>
                            <button type="button" id="pim-btn-send" style="width:100%;margin-top:7px;padding:0.58rem;border-radius:8px;border:none;background:#059669;color:#fff;font-weight:800;font-size:0.84rem;cursor:pointer;">
                                🚀 Enviar Pase Ahora
                            </button>
                        </div>
                    </div>
                `,
                didOpen: () => {
                    const selCamp = document.getElementById('pim-sel-campana');
                    const qrImg = document.getElementById('pim-qr-img');
                    const urlInp = document.getElementById('pim-url-input');
                    const msgArea = document.getElementById('pim-msg');
                    const asuntoInp = document.getElementById('pim-asunto');
                    const btnCopy = document.getElementById('pim-btn-copy');
                    const chkWa = document.getElementById('pim-chk-wa');
                    const chkEm = document.getElementById('pim-chk-em');
                    const boxWa = document.getElementById('pim-box-wa');
                    const boxEm = document.getElementById('pim-box-em');
                    const btnSend = document.getElementById('pim-btn-send');
                    const fbEl = document.getElementById('pim-feedback');

                    const showFb = (ok, txt) => {
                        if (!fbEl) return;
                        fbEl.style.display = 'block';
                        fbEl.style.background = ok ? 'rgba(16,185,129,0.18)' : 'rgba(239,68,68,0.18)';
                        fbEl.style.color = ok ? (darkTheme ? '#6ee7b7' : '#065f46') : (darkTheme ? '#fca5a5' : '#991b1b');
                        fbEl.textContent = txt;
                    };

                    const syncBoxes = () => {
                        if (boxWa) boxWa.style.display = chkWa?.checked ? 'block' : 'none';
                        if (boxEm) boxEm.style.display = chkEm?.checked ? 'block' : 'none';
                    };
                    if (chkWa) chkWa.addEventListener('change', syncBoxes);
                    if (chkEm) chkEm.addEventListener('change', syncBoxes);

                    if (btnCopy) {
                        btnCopy.onclick = () => {
                            navigator.clipboard?.writeText(tokenDataActual.url_portal);
                            btnCopy.textContent = '✅ Copiado';
                            btnCopy.style.background = '#059669';
                            setTimeout(() => {
                                btnCopy.textContent = '📋 Copiar';
                                btnCopy.style.background = '#334155';
                            }, 2000);
                        };
                    }

                    if (selCamp) {
                        selCamp.onchange = async () => {
                            const nextCamp = campanas.find(c => String(c.id) === String(selCamp.value));
                            if (!nextCamp) return;
                            try {
                                selCamp.disabled = true;
                                const nextTok = await emitirTokenParaCampana(nextCamp);
                                campActual = nextCamp;
                                tokenDataActual = nextTok;
                                if (qrImg) qrImg.src = nextTok.qr_data_url || '';
                                if (urlInp) urlInp.value = nextTok.url_portal || '';
                                if (msgArea) msgArea.value = construirMensaje(campActual, nextTok);
                                if (asuntoInp) asuntoInp.value = `Pool Mayorista LAMDA · ${campActual.producto_nombre}`;
                                if (fbEl) fbEl.style.display = 'none';
                            } catch (err) {
                                showFb(false, `❌ ${err.message}`);
                            } finally {
                                selCamp.disabled = false;
                            }
                        };
                    }

                    if (btnSend) {
                        btnSend.onclick = async () => {
                            const usarWa = Boolean(chkWa?.checked);
                            const usarEm = Boolean(chkEm?.checked);
                            const tels = Array.from(new Set([
                                ...Array.from(document.querySelectorAll('.pim-tel-pick:checked')).map(el => el.value.trim()),
                                ...String(document.getElementById('pim-wa-manual')?.value || '').split(',').map(s => s.trim())
                            ].filter(Boolean)));
                            const ems = Array.from(new Set([
                                ...Array.from(document.querySelectorAll('.pim-em-pick:checked')).map(el => el.value.trim()),
                                ...String(document.getElementById('pim-em-manual')?.value || '').split(',').map(s => s.trim())
                            ].filter(Boolean)));

                            if (!usarWa && !usarEm) return showFb(false, 'Activá al menos un canal (WhatsApp o Email).');
                            if (usarWa && tels.length === 0) return showFb(false, 'Seleccioná o ingresá un WhatsApp.');
                            if (usarEm && ems.length === 0) return showFb(false, 'Seleccioná o ingresá un Email.');

                            btnSend.disabled = true;
                            const orig = btnSend.textContent;
                            btnSend.textContent = '⏳ Despachando...';
                            try {
                                const out = await fetchJson(`/api/logistica/pool/campanas/${campActual.id}/despachar-omnicanal`, {
                                    method: 'POST',
                                    headers: { 'Content-Type': 'application/json' },
                                    body: JSON.stringify({
                                        canales: { whatsapp: usarWa, email: usarEm },
                                        destinatarios_whatsapp: tels.join(','),
                                        destinatarios_email: ems.join(','),
                                        asunto_email: asuntoInp?.value || `Pool Mayorista LAMDA · ${campActual.producto_nombre}`,
                                        mensaje_whatsapp: msgArea?.value || tokenDataActual.url_portal,
                                        mensaje_email: msgArea?.value || tokenDataActual.url_portal,
                                        url_enlace: tokenDataActual.url_portal,
                                        adjuntar_qr_wa: document.getElementById('pim-chk-qr-wa')?.checked !== false,
                                        contexto_actor: tokenDataActual.es_pase_nominal_cliente ? 'PASE_NOMINAL_CLIENTE' : 'PASE_CALLE_PROSPECTO'
                                    })
                                });
                                const partes = [];
                                if (out.resultados?.whatsapp) {
                                    partes.push(out.resultados.whatsapp.success
                                        ? `✅ WA OK${out.resultados.whatsapp.simulated ? ' (Simulado Lab)' : ''}`
                                        : `❌ WA: ${out.resultados.whatsapp.error || 'Error'}`);
                                }
                                if (out.resultados?.email) {
                                    partes.push(out.resultados.email.success
                                        ? `✅ Email OK${out.resultados.email.simulated ? ' (Simulado)' : ''}`
                                        : `❌ Email: ${out.resultados.email.error || 'Error'}`);
                                }
                                showFb(true, partes.join(' · ') || 'Despacho procesado.');
                                btnSend.textContent = '✅ Pase enviado';
                                setTimeout(() => { btnSend.disabled = false; btnSend.textContent = orig; }, 2500);
                            } catch (err) {
                                showFb(false, `❌ ${err.message}`);
                                btnSend.disabled = false;
                                btnSend.textContent = orig;
                            }
                        };
                    }
                }
            });
        }
    };

    window.PoolInvitacionModal = PoolInvitacionModal;
})();
