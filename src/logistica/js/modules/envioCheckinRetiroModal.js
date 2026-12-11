/**
 * Modal Omnicanal Reutilizable para Envío de Link de Check-in / Pre-retiro (PC y App Móvil)
 * Política estricta cero wa.me / mailto: en vistas administrativas e internas:
 * todo despacho se ejecuta vía backend interno (Motor WhatsApp :3004 + Email SMTP).
 */
(function (global) {
    'use strict';

    function escapeHtml(val) {
        return String(val ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function obtenerHeadersAuth(extra = {}) {
        const headers = { ...extra };
        try {
            const rawSes = localStorage.getItem('sesion_chofer');
            if (rawSes) {
                const ses = JSON.parse(rawSes);
                if (ses && ses.token && !headers.Authorization) {
                    headers.Authorization = `Bearer ${ses.token}`;
                }
            }
        } catch (_) {}
        return headers;
    }

    function construirBaseApi(apiBaseUrl) {
        return String(apiBaseUrl || global.API_BASE_URL || '').replace(/\/+$/, '');
    }

    async function mostrarModalOmnicanal({ info, apiBaseUrl = '', mostrarBotonDejarEnPool = false, onDone = null }) {
        const { orden, cliente, url_publica: urlPublica, qr_data_url: qrDataUrl } = info;
        const nombreCli = cliente?.cliente_nombre || `Cliente #${orden.id_cliente}`;
        const contactosWa = Array.isArray(cliente?.contactos_whatsapp) ? cliente.contactos_whatsapp : [];
        const contactosEmail = Array.isArray(cliente?.contactos_email) ? cliente.contactos_email : [];

        const waCheckboxesHtml = contactosWa.length > 0
            ? contactosWa.map((w, idx) => `
                <label style="display:flex; align-items:center; gap:0.45rem; padding:0.42rem 0.55rem; background:#ffffff; border:1px solid #cbd5e1; border-radius:0.5rem; margin-bottom:0.3rem; cursor:pointer; font-size:0.8rem;">
                    <input type="checkbox" class="ret-chk-wa" value="${escapeHtml(w.numero)}" ${idx === 0 ? 'checked' : ''} style="width:1rem; height:1rem; accent-color:#10b981;">
                    <span style="color:#0f172a; font-weight:700;">${escapeHtml(w.numero)}</span>
                    ${(w.nombre || w.cargo) ? `<span style="color:#64748b; font-size:0.74rem;">(${escapeHtml([w.nombre, w.cargo].filter(Boolean).join(' · '))})</span>` : ''}
                </label>
            `).join('')
            : `<div style="font-size:0.76rem; color:#64748b; margin-bottom:0.35rem;">Sin WhatsApp cargado en ficha. Ingresá un celular abajo para enviarlo y guardarlo.</div>`;

        const emailCheckboxesHtml = contactosEmail.length > 0
            ? contactosEmail.map((em, idx) => `
                <label style="display:flex; align-items:center; gap:0.45rem; padding:0.42rem 0.55rem; background:#ffffff; border:1px solid #cbd5e1; border-radius:0.5rem; margin-bottom:0.3rem; cursor:pointer; font-size:0.8rem;">
                    <input type="checkbox" class="ret-chk-email" value="${escapeHtml(em.email)}" ${idx === 0 ? 'checked' : ''} style="width:1rem; height:1rem; accent-color:#3b82f6;">
                    <span style="color:#0f172a; font-weight:700; word-break:break-all;">${escapeHtml(em.email)}</span>
                    ${(em.nombre || em.cargo) ? `<span style="color:#64748b; font-size:0.74rem;">(${escapeHtml([em.nombre, em.cargo].filter(Boolean).join(' · '))})</span>` : ''}
                </label>
            `).join('')
            : `<div style="font-size:0.76rem; color:#64748b; margin-bottom:0.35rem;">Sin correos en ficha. Podés ingresar uno manual abajo.</div>`;

        const mensajeDefault =
            `📦 *AVISO DE RETIRO DE MERCADERÍA - LAMDA*\n` +
            `Hola *${nombreCli}*! Generamos el ticket de retiro *#RT-${orden.id}*.\n\n` +
            `Para agilizar cuando pase nuestro chofer, completá en 1 minuto qué mercadería retiramos y quién la entrega desde este enlace directo (sin usuario ni contraseña):\n` +
            `👉 ${urlPublica}`;

        const asuntoDefault = `📦 Completá los datos de tu retiro en LAMDA (#RT-${orden.id} · ${nombreCli})`;
        const defaultCheckWa = contactosWa.length > 0;
        const defaultCheckEmail = !defaultCheckWa && contactosEmail.length > 0;
        const ultimoEnvioTxt = orden.ultimo_envio_checkin_at
            ? `Último envío: ${new Date(orden.ultimo_envio_checkin_at).toLocaleString('es-AR', { dateStyle: 'short', timeStyle: 'short' })}`
            : 'Todavía no enviado al cliente';

        await Swal.fire({
            title: `<div style="color:#9a3412; font-size:1.1rem; font-weight:800;">📲 Enviar Link de Pre-retiro</div>`,
            width: '550px',
            html: `
                <div style="text-align:center; font-size:0.84rem; color:#0f172a;">
                    <div style="margin-bottom:0.55rem;">
                        <strong>${escapeHtml(nombreCli)}</strong>
                        <span style="display:inline-block; margin-left:6px; background:#fff7ed; color:#c2410c; border:1px solid #fed7aa; padding:2px 9px; border-radius:999px; font-weight:800; font-size:0.74rem;">
                            Ticket #RT-${orden.id}
                        </span>
                    </div>
                    <div style="font-size:0.74rem; color:#64748b; margin-bottom:0.6rem;">${escapeHtml(ultimoEnvioTxt)}</div>

                    ${qrDataUrl ? `
                    <div style="display:inline-block; background:#ffffff; padding:0.45rem; border-radius:0.75rem; border:1px solid #cbd5e1; margin-bottom:0.5rem;">
                        <img src="${qrDataUrl}" alt="QR Retiro" style="width:128px; height:128px; display:block;" />
                    </div>` : ''}

                    <div style="display:flex; gap:0.45rem; margin-bottom:0.75rem;">
                        <button type="button" id="btn-ret-copy-link" style="flex:1; background:#e2e8f0; color:#1e293b; padding:0.55rem 0.7rem; border-radius:0.6rem; font-weight:700; border:none; cursor:pointer; font-size:0.8rem;">
                            📋 Copiar Enlace
                        </button>
                        <a href="${escapeHtml(urlPublica)}" target="_blank" style="flex:1; background:#f8fafc; border:1px solid #cbd5e1; color:#0f172a; padding:0.55rem 0.7rem; border-radius:0.6rem; font-weight:700; text-decoration:none; font-size:0.8rem; display:flex; align-items:center; justify-content:center;">
                            🌐 Probar Asistente
                        </a>
                    </div>

                    <div style="text-align:left; background:#f8fafc; border:1px solid #cbd5e1; border-radius:0.75rem; padding:0.75rem;">
                        <div style="font-size:0.8rem; font-weight:800; margin-bottom:0.5rem;">
                            📤 Despacho Omnicanal Interno (Motor LAMDA)
                        </div>

                        <div style="display:flex; gap:0.75rem; flex-wrap:wrap; margin-bottom:0.6rem;">
                            <label style="display:flex; align-items:center; gap:0.35rem; font-size:0.8rem; font-weight:700; color:#10b981; cursor:pointer;">
                                <input type="checkbox" id="ret-canal-wa" ${defaultCheckWa ? 'checked' : ''} style="width:1rem; height:1rem; accent-color:#10b981;">
                                WhatsApp (:3004)
                            </label>
                            <label style="display:flex; align-items:center; gap:0.35rem; font-size:0.8rem; font-weight:700; color:#3b82f6; cursor:pointer;">
                                <input type="checkbox" id="ret-canal-email" ${defaultCheckEmail ? 'checked' : ''} style="width:1rem; height:1rem; accent-color:#3b82f6;">
                                Email SMTP
                            </label>
                            <label style="display:flex; align-items:center; gap:0.35rem; font-size:0.75rem; color:#64748b; cursor:pointer;">
                                <input type="checkbox" id="ret-qr-wa" style="width:0.95rem; height:0.95rem; accent-color:#ea580c;">
                                Adjuntar QR PNG
                            </label>
                        </div>

                        <div id="ret-box-wa" style="margin-bottom:0.55rem; display:${defaultCheckWa ? 'block' : 'none'};">
                            <div style="font-size:0.74rem; font-weight:700; color:#64748b; margin-bottom:0.25rem;">Destinatarios WhatsApp:</div>
                            ${waCheckboxesHtml}
                            <div style="display:grid; grid-template-columns: 1.2fr 1fr; gap:6px; margin-top:4px;">
                                <input type="tel" id="ret-wa-manual" placeholder="+ Otro WhatsApp (ej: 2215551234)" style="width:100%; box-sizing:border-box; padding:0.46rem 0.6rem; border:1px solid #cbd5e1; border-radius:0.5rem; background:#ffffff; color:#0f172a; font-size:0.78rem;">
                                <input type="text" id="ret-wa-manual-cargo" placeholder="Nombre / Cargo (opcional)" style="width:100%; box-sizing:border-box; padding:0.46rem 0.6rem; border:1px solid #cbd5e1; border-radius:0.5rem; background:#ffffff; color:#0f172a; font-size:0.78rem;">
                            </div>
                            <label style="display:flex; align-items:center; gap:0.35rem; font-size:0.74rem; color:#64748b; margin-top:0.3rem; cursor:pointer;">
                                <input type="checkbox" id="ret-guardar-wa" checked style="accent-color:#10b981;">
                                💾 Guardar número manual en ficha de contactos del cliente
                            </label>
                        </div>

                        <div id="ret-box-email" style="margin-bottom:0.55rem; display:${defaultCheckEmail ? 'block' : 'none'};">
                            <div style="font-size:0.74rem; font-weight:700; color:#64748b; margin-bottom:0.25rem;">Destinatarios Email:</div>
                            ${emailCheckboxesHtml}
                            <input type="email" id="ret-email-manual" placeholder="+ Otro Email manual" style="width:100%; margin-top:0.25rem; margin-bottom:0.35rem; box-sizing:border-box; padding:0.46rem 0.6rem; border:1px solid #cbd5e1; border-radius:0.5rem; background:#ffffff; color:#0f172a; font-size:0.78rem;">
                            <input type="text" id="ret-asunto-email" value="${escapeHtml(asuntoDefault)}" style="width:100%; box-sizing:border-box; padding:0.46rem 0.6rem; border:1px solid #cbd5e1; border-radius:0.5rem; background:#ffffff; color:#0f172a; font-size:0.78rem;">
                        </div>

                        <label style="display:block; font-size:0.74rem; font-weight:700; color:#64748b; margin-bottom:0.25rem;">Vista previa editable del mensaje:</label>
                        <textarea id="ret-msg-preview" rows="5" style="width:100%; box-sizing:border-box; background:#ffffff; color:#0f172a; border:1px solid #cbd5e1; border-radius:0.55rem; padding:0.5rem; font-size:0.78rem; line-height:1.38; font-family:inherit;">${escapeHtml(mensajeDefault)}</textarea>

                        <div id="ret-send-feedback" style="display:none; margin-top:0.55rem; padding:0.5rem 0.65rem; border-radius:0.5rem; font-size:0.78rem; font-weight:700;"></div>

                        <div style="display:flex; gap:0.45rem; margin-top:0.65rem; flex-wrap:wrap;">
                            <button type="button" id="btn-ret-enviar-ahora" style="flex:1; min-width:190px; background:#059669; color:#ffffff; border:none; border-radius:0.6rem; padding:0.68rem 1rem; font-weight:800; font-size:0.86rem; cursor:pointer;">
                                🚀 Enviar Link por WhatsApp / Email
                            </button>
                        </div>
                    </div>
                </div>
            `,
            showConfirmButton: true,
            confirmButtonText: mostrarBotonDejarEnPool ? 'Dejar en Pool sin enviar ahora' : 'Cerrar',
            confirmButtonColor: '#475569',
            didOpen: () => {
                const btnCopy = document.getElementById('btn-ret-copy-link');
                if (btnCopy) {
                    btnCopy.onclick = () => {
                        navigator.clipboard?.writeText(urlPublica);
                        btnCopy.innerText = '✅ ¡Enlace Copiado!';
                        btnCopy.style.background = '#059669';
                        btnCopy.style.color = '#ffffff';
                        setTimeout(() => {
                            btnCopy.innerText = '📋 Copiar Enlace';
                            btnCopy.style.background = '#e2e8f0';
                            btnCopy.style.color = '#1e293b';
                        }, 2200);
                    };
                }

                const chkWa = document.getElementById('ret-canal-wa');
                const chkEm = document.getElementById('ret-canal-email');
                const boxWa = document.getElementById('ret-box-wa');
                const boxEm = document.getElementById('ret-box-email');
                if (chkWa && boxWa) chkWa.onchange = () => { boxWa.style.display = chkWa.checked ? 'block' : 'none'; };
                if (chkEm && boxEm) chkEm.onchange = () => { boxEm.style.display = chkEm.checked ? 'block' : 'none'; };

                const btnEnviar = document.getElementById('btn-ret-enviar-ahora');
                const fb = document.getElementById('ret-send-feedback');

                if (btnEnviar) {
                    btnEnviar.onclick = async () => {
                        const usarWa = Boolean(chkWa?.checked);
                        const usarEmail = Boolean(chkEm?.checked);
                        const waSel = Array.from(document.querySelectorAll('.ret-chk-wa:checked')).map(i => i.value.trim()).filter(Boolean);
                        const waManual = (document.getElementById('ret-wa-manual')?.value || '').trim();
                        const waManualExtra = (document.getElementById('ret-wa-manual-cargo')?.value || '').trim();
                        if (waManual) waSel.push(waManual);

                        const emSel = Array.from(document.querySelectorAll('.ret-chk-email:checked')).map(i => i.value.trim()).filter(Boolean);
                        const emManual = (document.getElementById('ret-email-manual')?.value || '').trim();
                        if (emManual) emSel.push(emManual);

                        const msgTxt = (document.getElementById('ret-msg-preview')?.value || '').trim();
                        const asuntoTxt = (document.getElementById('ret-asunto-email')?.value || '').trim();
                        const adjQr = Boolean(document.getElementById('ret-qr-wa')?.checked);
                        const guardarManual = Boolean(document.getElementById('ret-guardar-wa')?.checked);

                        if (!usarWa && !usarEmail) {
                            fb.style.display = 'block';
                            fb.style.background = '#fef2f2';
                            fb.style.color = '#991b1b';
                            fb.textContent = '⚠️ Seleccioná al menos un canal (WhatsApp o Email).';
                            return;
                        }

                        btnEnviar.disabled = true;
                        const origTxt = btnEnviar.textContent;
                        btnEnviar.textContent = '⏳ Despachando...';
                        fb.style.display = 'none';

                        try {
                            const base = construirBaseApi(apiBaseUrl);
                            const res = await fetch(`${base}/api/logistica/tratamientos/${orden.id}/enviar-link-checkin`, {
                                method: 'POST',
                                headers: obtenerHeadersAuth({ 'Content-Type': 'application/json' }),
                                body: JSON.stringify({
                                    canales: { whatsapp: usarWa, email: usarEmail },
                                    destinatarios_whatsapp: waSel,
                                    destinatarios_email: emSel,
                                    asunto_email: asuntoTxt,
                                    mensaje_whatsapp: msgTxt,
                                    mensaje_email: msgTxt,
                                    adjuntar_qr_wa: adjQr,
                                    qr_data_url: qrDataUrl,
                                    guardar_wa_manual_numero: (usarWa && guardarManual && waManual) ? waManual : '',
                                    guardar_wa_manual_nombre: waManualExtra || nombreCli,
                                    guardar_wa_manual_cargo: waManualExtra ? 'Retiro' : 'Entrega / Retiro'
                                })
                            });
                            const data = await res.json();
                            if (!res.ok && !data.parcial) {
                                throw new Error(data.error || 'No se pudo enviar el enlace.');
                            }

                            const partes = [];
                            if (data.resultados?.whatsapp) {
                                const w = data.resultados.whatsapp;
                                partes.push(w.success
                                    ? `✅ WhatsApp ${w.simulated ? '(Simulado Lab) ' : ''}enviado a ${w.destinatarios.join(', ')}`
                                    : `❌ WhatsApp: ${w.error}`);
                            }
                            if (data.resultados?.email) {
                                const em = data.resultados.email;
                                partes.push(em.success
                                    ? `✅ Email ${em.simulated ? '(Simulado) ' : ''}enviado a ${em.destinatarios.join(', ')}`
                                    : `❌ Email: ${em.error}`);
                            }
                            if (data.wa_manual_guardado) {
                                partes.push('💾 Contacto guardado en ficha.');
                            }

                            fb.style.display = 'block';
                            fb.style.background = data.success ? '#ecfdf5' : '#fffbeb';
                            fb.style.color = data.success ? '#065f46' : '#92400e';
                            fb.innerHTML = partes.map(escapeHtml).join('<br>');

                            btnEnviar.textContent = data.success ? '✅ ¡Enviado!' : '⚠️ Reintentar envío';
                            btnEnviar.disabled = false;
                            if (typeof onDone === 'function') onDone(data);
                        } catch (err) {
                            fb.style.display = 'block';
                            fb.style.background = '#fef2f2';
                            fb.style.color = '#991b1b';
                            fb.textContent = '❌ ' + err.message;
                            btnEnviar.textContent = origTxt;
                            btnEnviar.disabled = false;
                        }
                    };
                }
            }
        });
    }

    async function abrirParaOrden(idOrden, opts = {}) {
        const cleanId = String(idOrden || '').replace(/^RT-/i, '').trim();
        if (!cleanId) return;
        const base = construirBaseApi(opts.apiBaseUrl);

        if (typeof Swal !== 'undefined') {
            Swal.fire({ title: 'Cargando contactos y enlace...', allowOutsideClick: false, didOpen: () => Swal.showLoading() });
        }

        try {
            const res = await fetch(`${base}/api/logistica/tratamientos/${encodeURIComponent(cleanId)}/info-envio`, {
                headers: obtenerHeadersAuth()
            });
            const data = await res.json();
            if (!res.ok || !data.success) {
                throw new Error(data.error || 'No se pudo obtener la información de envío.');
            }
            if (typeof Swal !== 'undefined') Swal.close();
            await mostrarModalOmnicanal({
                info: data,
                apiBaseUrl: opts.apiBaseUrl || '',
                mostrarBotonDejarEnPool: Boolean(opts.mostrarBotonDejarEnPool),
                onDone: opts.onDone || null
            });
        } catch (err) {
            if (typeof Swal !== 'undefined') {
                Swal.fire('Error', err.message, 'error');
            } else {
                alert(err.message);
            }
        }
    }

    global.EnvioCheckinRetiroModal = {
        abrirParaOrden,
        mostrarModalOmnicanal
    };
})(window);
