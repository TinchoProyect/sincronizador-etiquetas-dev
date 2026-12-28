'use strict';

/**
 * Lanzador "Modo Espejo / Demo en Vivo (Pool Mayorista)" para la Pizarra Principal (:3000).
 * Diseñado para compartir pantalla con un productor sin exponer comisiones, niveles internos
 * ni información de otros productores. Todo envío sale exclusivamente por backend omnicanal.
 */
(function () {
    const STORAGE_PROD_KEY = 'lamda_espejo_pool_prod_id';
    const STORAGE_CLI_KEY = 'lamda_espejo_pool_cli_cod';

    function esc(s) {
        return String(s ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function resolverBaseLogistica() {
        const proto = window.location.protocol === 'https:' ? 'https:' : 'http:';
        const host = window.location.hostname || 'localhost';
        if (typeof window.LAMDA_RESOLVE_URL === 'function') {
            return String(window.LAMDA_RESOLVE_URL('http://localhost:3005')).replace(/\/+$/, '');
        }
        if (host === 'localhost' || host === '127.0.0.1' || /^192\.168\.|^10\.|^100\./.test(host)) {
            return `${proto}//${host}:3005`;
        }
        return window.location.origin.replace(/\/+$/, '');
    }

    async function apiPool(path, opts = {}) {
        const res = await fetch(`/api/logistica/pool${path}`, opts);
        const json = await res.json().catch(() => ({}));
        if (!res.ok || json.success === false) {
            throw new Error(json.error || `Error HTTP ${res.status}`);
        }
        return json;
    }

    async function obtenerTokenProductorEstable(prodId, regenerar = false) {
        const baseUrl = resolverBaseLogistica();
        const r = await apiPool(`/productores/${Number(prodId)}/portal-token`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ base_url: baseUrl, regenerar: Boolean(regenerar) })
        });
        return r.data;
    }

    async function copiarAlPortapapeles(texto) {
        if (navigator.clipboard && window.isSecureContext) {
            await navigator.clipboard.writeText(texto);
            return;
        }
        const ta = document.createElement('textarea');
        ta.value = texto;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.focus();
        ta.select();
        document.execCommand('copy');
        ta.remove();
    }

    async function abrirModalEnvioProductor(prod, tokenData) {
        const url = tokenData.url_portal || '';
        const qr = tokenData.qr_data_url || '';
        const waDef = prod.telefono_whatsapp || '';
        const emDef = prod.email || '';
        const nombreSaludo = prod.contacto_nombre || prod.nombre_marca || '';
        const msgDef = `Hola ${nombreSaludo}! Te compartimos el acceso directo a tu espacio de Productor en el Pool Mayorista de LAMDA:\n${url}`;
        const asuntoDef = `Tu acceso al Pool Mayorista LAMDA · ${prod.nombre_marca || prod.razon_social}`;

        const r = await Swal.fire({
            title: `📲 Enviar acceso a ${prod.nombre_marca || prod.razon_social}`,
            width: 560,
            html: `
                <div style="text-align:left; font-size:0.84rem; font-family:system-ui,-apple-system,sans-serif;">
                    ${qr ? `<div style="text-align:center; margin-bottom:10px;"><img src="${qr}" alt="QR" style="width:136px;height:136px;border:1px solid #cbd5e1;border-radius:10px;"></div>` : ''}
                    <div style="display:flex; gap:6px; margin-bottom:10px;">
                        <input id="mep-om-url" type="text" readonly value="${esc(url)}" style="flex:1; padding:7px 9px; border:1px solid #cbd5e1; border-radius:7px; font-size:0.78rem; font-family:monospace;">
                        <button type="button" id="mep-om-copy" style="padding:7px 10px; border-radius:7px; border:1px solid #cbd5e1; background:#f8fafc; font-weight:700; cursor:pointer; font-size:0.78rem;">📋 Copiar</button>
                    </div>
                    <div style="display:flex; gap:16px; margin-bottom:8px;">
                        <label style="font-weight:700; color:#059669; cursor:pointer;"><input type="checkbox" id="mep-om-chk-wa" checked> WhatsApp (:3004)</label>
                        <label style="font-weight:700; color:#2563eb; cursor:pointer;"><input type="checkbox" id="mep-om-chk-em" ${emDef ? 'checked' : ''}> Email SMTP</label>
                    </div>
                    <label style="font-size:0.74rem; font-weight:700; color:#475569; display:block;">WhatsApp destino (separados por coma si hay varios)</label>
                    <input id="mep-om-wa" type="text" value="${esc(waDef)}" placeholder="Ej: 5493446000001" style="width:100%; box-sizing:border-box; padding:7px 9px; border:1px solid #cbd5e1; border-radius:7px; margin:3px 0 8px;">
                    <label style="font-size:0.74rem; font-weight:700; color:#475569; display:block;">Email destino</label>
                    <input id="mep-om-em" type="text" value="${esc(emDef)}" placeholder="correo@productor.com" style="width:100%; box-sizing:border-box; padding:7px 9px; border:1px solid #cbd5e1; border-radius:7px; margin:3px 0 8px;">
                    <label style="font-size:0.74rem; font-weight:700; color:#475569; display:block;">Asunto Email</label>
                    <input id="mep-om-asunto" type="text" value="${esc(asuntoDef)}" style="width:100%; box-sizing:border-box; padding:7px 9px; border:1px solid #cbd5e1; border-radius:7px; margin:3px 0 8px;">
                    <label style="font-size:0.74rem; font-weight:700; color:#475569; display:block;">Mensaje</label>
                    <textarea id="mep-om-msg" rows="4" style="width:100%; box-sizing:border-box; padding:7px 9px; border:1px solid #cbd5e1; border-radius:7px; margin:3px 0 0; font-family:inherit; font-size:0.82rem;">${esc(msgDef)}</textarea>
                </div>
            `,
            showCancelButton: true,
            cancelButtonText: 'Volver',
            confirmButtonText: '📤 Enviar ahora',
            confirmButtonColor: '#047857',
            didOpen: () => {
                const btnCopy = document.getElementById('mep-om-copy');
                if (btnCopy) {
                    btnCopy.onclick = async () => {
                        await copiarAlPortapapeles(url).catch(() => {});
                        btnCopy.textContent = '✓ Copiado';
                        setTimeout(() => { btnCopy.textContent = '📋 Copiar'; }, 1600);
                    };
                }
            },
            preConfirm: () => ({
                canales: {
                    whatsapp: Boolean(document.getElementById('mep-om-chk-wa')?.checked),
                    email: Boolean(document.getElementById('mep-om-chk-em')?.checked)
                },
                destinatarios_whatsapp: document.getElementById('mep-om-wa')?.value || '',
                destinatarios_email: document.getElementById('mep-om-em')?.value || '',
                asunto_email: document.getElementById('mep-om-asunto')?.value || asuntoDef,
                mensaje_whatsapp: document.getElementById('mep-om-msg')?.value || msgDef,
                mensaje_email: document.getElementById('mep-om-msg')?.value || msgDef,
                url_enlace: url,
                contexto_actor: 'PRODUCTOR_PORTAL'
            })
        });
        if (!r.isConfirmed || !r.value) return;
        try {
            const out = await apiPool('/despachar-omnicanal', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(r.value)
            });
            const waTxt = out.resultados?.whatsapp
                ? (out.resultados.whatsapp.success ? `WhatsApp OK${out.resultados.whatsapp.simulated ? ' (Simulado Lab)' : ''}` : `WhatsApp Error: ${out.resultados.whatsapp.error || ''}`)
                : '';
            const emTxt = out.resultados?.email
                ? (out.resultados.email.success ? `Email OK${out.resultados.email.simulated ? ' (Simulado)' : ''}` : `Email Error: ${out.resultados.email.error || ''}`)
                : '';
            await Swal.fire('Despacho completado', [waTxt, emTxt].filter(Boolean).join(' · ') || 'OK', 'success');
        } catch (err) {
            await Swal.fire('No se pudo enviar', err.message, 'error');
        }
    }

    window.abrirModoEspejoPool = async function () {
        if (typeof Swal === 'undefined') {
            alert('SweetAlert2 no está cargado en esta pantalla.');
            return;
        }
        try {
            Swal.fire({
                title: 'Abriendo Modo Espejo...',
                allowOutsideClick: false,
                didOpen: () => Swal.showLoading()
            });

            const [rProd, rCfg, rLab, rCampInv] = await Promise.all([
                apiPool('/productores'),
                apiPool('/configuracion').catch(() => ({ data: {} })),
                apiPool('/lab-network-info').catch(() => ({ data: { es_laboratorio: false } })),
                apiPool('/campanas-invitables?incluir_ensayo=0').catch(() => ({ data: [] }))
            ]);

            const productores = rProd.data || [];
            const cfg = rCfg.data || {};
            const labInfo = rLab.data || {};
            const esLab = Boolean(labInfo.es_laboratorio || cfg.es_laboratorio);
            const campanasInv = rCampInv.data || [];
            const clientesPreview = labInfo.clientes_b2b_preview || [];
            const baseLog = resolverBaseLogistica();

            const savedProdId = localStorage.getItem(STORAGE_PROD_KEY);
            const prodDefault = productores.find(p => String(p.id) === String(savedProdId))
                || productores.find(p => String(p.codigo || '').toUpperCase() === 'PROD-HELNUTS')
                || productores[0]
                || null;

            const savedCliCod = localStorage.getItem(STORAGE_CLI_KEY);
            const cliDefault = clientesPreview.find(c => c.codigo_bunker_cliente === savedCliCod)
                || clientesPreview.find(c => c.codigo_bunker_cliente === 'CB-0001')
                || clientesPreview[0]
                || null;

            const prodOpts = productores.map(p => {
                const sub = [p.razon_social, p.localidad].filter(Boolean).join(' · ');
                return `<option value="${p.id}" ${prodDefault && Number(p.id) === Number(prodDefault.id) ? 'selected' : ''}>${esc(p.nombre_marca || p.razon_social)}${sub ? ` (${esc(sub)})` : ''}</option>`;
            }).join('');

            const cliOpts = clientesPreview.map(c =>
                `<option value="${esc(c.codigo_bunker_cliente)}" ${cliDefault && c.codigo_bunker_cliente === cliDefault.codigo_bunker_cliente ? 'selected' : ''}>${esc(c.codigo_bunker_cliente)} · ${esc(c.razon_social || c.cliente_nombre)}</option>`
            ).join('');

            const campInvOpts = campanasInv.map(c =>
                `<option value="${c.id}">[${esc(c.codigo)}] ${esc(c.producto_nombre)}</option>`
            ).join('');

            Swal.fire({
                title: '🪞 Modo Espejo · Pool Mayorista',
                width: 600,
                showConfirmButton: false,
                showCloseButton: true,
                html: `
                    <div style="text-align:left; font-family:system-ui,-apple-system,sans-serif; color:#0f172a; display:flex; flex-direction:column; gap:12px;">
                        <div style="font-size:0.8rem; color:#475569;">
                            Elegí qué experiencia querés mostrar en vivo o compartir. Esta ventana no expone márgenes, comisiones ni datos internos.
                        </div>

                        <!-- Bloque 1: Portal del Productor -->
                        <div style="background:#f0fdf4; border:1px solid #bbf7d0; border-radius:12px; padding:12px;">
                            <div style="font-size:0.82rem; font-weight:800; color:#14532d; margin-bottom:6px;">
                                🏭 Vista del Productor
                            </div>
                            ${productores.length === 0 ? `
                                <div style="font-size:0.8rem; color:#475569;">Todavía no hay productores cargados.</div>
                            ` : `
                                <select id="mep-sel-prod" style="width:100%; padding:8px 10px; border:1px solid #86efac; border-radius:8px; background:#fff; font-size:0.84rem; font-weight:700; margin-bottom:8px;">
                                    ${prodOpts}
                                </select>
                                <div style="display:flex; gap:6px; flex-wrap:wrap;">
                                    <button type="button" id="mep-btn-open-prod" style="flex:1; min-width:165px; padding:9px 12px; border:none; border-radius:8px; background:#047857; color:#fff; font-weight:800; font-size:0.82rem; cursor:pointer;">
                                        ↗ Abrir Portal del Productor
                                    </button>
                                    <button type="button" id="mep-btn-copy-prod" style="padding:9px 12px; border:1px solid #86efac; border-radius:8px; background:#fff; color:#065f46; font-weight:700; font-size:0.82rem; cursor:pointer;">
                                        📋 Copiar link
                                    </button>
                                    <button type="button" id="mep-btn-send-prod" style="padding:9px 12px; border:1px solid #86efac; border-radius:8px; background:#fff; color:#065f46; font-weight:700; font-size:0.82rem; cursor:pointer;">
                                        📲 Enviar WA / Email
                                    </button>
                                    <button type="button" id="mep-btn-clean-ensayos" title="Archiva borradores y ensayos privados sin pagos reales preservando Vidriera, CBU, ARCA y link estable" style="padding:9px 10px; border:1px solid #cbd5e1; border-radius:8px; background:#fff; color:#334155; font-weight:700; font-size:0.78rem; cursor:pointer;">
                                        🧹 Limpiar Ensayos
                                    </button>
                                    ${esLab ? `
                                    <button type="button" id="mep-btn-reset-prod" title="Solo Lab: elimina lotes de prueba en etiquetas_pruebas preservando su presentación de planta y su link" style="padding:9px 10px; border:1px solid #fecdd3; border-radius:8px; background:#fff1f2; color:#be123c; font-weight:700; font-size:0.78rem; cursor:pointer;">
                                        🧹 Estado Cero (Lab)
                                    </button>` : ''}
                                </div>
                                <div id="mep-prod-feedback" style="font-size:0.74rem; color:#065f46; margin-top:6px; min-height:14px;"></div>
                            `}
                        </div>

                        <!-- Bloque 2: Comprador B2B y Pase de Calle -->
                        <div style="background:#f8fafc; border:1px solid #e2e8f0; border-radius:12px; padding:12px;">
                            <div style="font-size:0.82rem; font-weight:800; color:#1e293b; margin-bottom:6px;">
                                🏪 Vista Comprador B2B y Pase de Calle
                            </div>
                            ${esLab && clientesPreview.length > 0 ? `
                                <select id="mep-sel-cli" style="width:100%; padding:7px 10px; border:1px solid #cbd5e1; border-radius:8px; background:#fff; font-size:0.82rem; margin-bottom:8px;">
                                    ${cliOpts}
                                </select>
                                <div style="display:flex; gap:6px; flex-wrap:wrap; margin-bottom:${campanasInv.length > 0 ? '10px' : '0'};">
                                    <button type="button" id="mep-btn-open-cli" style="flex:1; min-width:155px; padding:8px 12px; border:none; border-radius:8px; background:#1e293b; color:#fff; font-weight:700; font-size:0.8rem; cursor:pointer;">
                                        🏪 Ver como Cliente Piloto
                                    </button>
                                    <button type="button" id="mep-btn-open-soon" style="padding:8px 12px; border:1px solid #fde68a; border-radius:8px; background:#fffbeb; color:#92400e; font-weight:700; font-size:0.8rem; cursor:pointer;">
                                        🟡 Vista "Próximamente"
                                    </button>
                                </div>
                            ` : `
                                <div style="margin-bottom:${campanasInv.length > 0 ? '10px' : '0'};">
                                    <button type="button" id="mep-btn-open-b2b-prod" style="padding:8px 12px; border:1px solid #cbd5e1; border-radius:8px; background:#fff; color:#1e293b; font-weight:700; font-size:0.8rem; cursor:pointer;">
                                        ↗ Abrir Accesos Clientes B2B
                                    </button>
                                </div>
                            `}
                            ${campanasInv.length > 0 ? `
                                <div style="border-top:1px solid #e2e8f0; padding-top:8px; display:flex; gap:6px; flex-wrap:wrap; align-items:center;">
                                    <select id="mep-sel-camp" style="flex:1; min-width:180px; padding:7px 9px; border:1px solid #cbd5e1; border-radius:8px; background:#fff; font-size:0.78rem;">
                                        ${campInvOpts}
                                    </select>
                                    <button type="button" id="mep-btn-open-pase" style="padding:8px 11px; border:1px solid #c4b5fd; border-radius:8px; background:#f5f3ff; color:#5b21b6; font-weight:700; font-size:0.78rem; cursor:pointer;">
                                        🆕 Abrir Pase de Calle
                                    </button>
                                    ${esLab ? `
                                    <button type="button" id="mep-btn-demo-sim" title="Solo Lab: completa cupo con 3 clientes de etiquetas_pruebas y preaudita señas" style="padding:8px 10px; border:1px solid #99f6e4; border-radius:8px; background:#f0fdfa; color:#0f766e; font-weight:700; font-size:0.76rem; cursor:pointer;">
                                        🧪 Simular
                                    </button>
                                    <button type="button" id="mep-btn-demo-xls" title="Solo Lab: descarga extracto bancario .xlsx de muestra para este lote" style="padding:8px 10px; border:1px solid #cbd5e1; border-radius:8px; background:#fff; color:#334155; font-weight:700; font-size:0.76rem; cursor:pointer;">
                                        📥 Extracto .xlsx
                                    </button>` : ''}
                                </div>
                            ` : ''}
                        </div>

                        <!-- Pie discreto hacia Torre interna -->
                        <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px; border-top:1px solid #e2e8f0; padding-top:10px;">
                            <span style="font-size:0.73rem; color:#64748b;">
                                Estado Portal: <strong>${esc(cfg.modo_operacion || 'ACTIVO')}</strong>
                            </span>
                            <button type="button" id="mep-btn-torre" style="padding:6px 10px; border:1px solid #cbd5e1; border-radius:7px; background:#fff; color:#475569; font-weight:700; font-size:0.76rem; cursor:pointer;">
                                🛠️ Ir a Torre de Control Interna →
                            </button>
                        </div>
                    </div>
                `,
                didOpen: () => {
                    const selProd = document.getElementById('mep-sel-prod');
                    const selCli = document.getElementById('mep-sel-cli');
                    const selCamp = document.getElementById('mep-sel-camp');
                    const fb = document.getElementById('mep-prod-feedback');

                    const getProd = () => productores.find(p => Number(p.id) === Number(selProd?.value)) || null;
                    if (selProd) {
                        selProd.onchange = () => localStorage.setItem(STORAGE_PROD_KEY, String(selProd.value));
                    }
                    if (selCli) {
                        selCli.onchange = () => localStorage.setItem(STORAGE_CLI_KEY, String(selCli.value));
                    }

                    const btnOpenProd = document.getElementById('mep-btn-open-prod');
                    if (btnOpenProd) {
                        btnOpenProd.onclick = async () => {
                            const p = getProd();
                            if (!p) return;
                            try {
                                if (fb) fb.textContent = 'Abriendo enlace vigente...';
                                const d = await obtenerTokenProductorEstable(p.id, false);
                                window.open(d.token.url_portal, '_blank', 'noopener');
                                if (fb) fb.textContent = d.token.reutilizado ? '✓ Portal abierto (link estable vigente).' : '✓ Portal abierto.';
                            } catch (err) {
                                if (fb) fb.textContent = `Error: ${err.message}`;
                            }
                        };
                    }

                    const btnCopyProd = document.getElementById('mep-btn-copy-prod');
                    if (btnCopyProd) {
                        btnCopyProd.onclick = async () => {
                            const p = getProd();
                            if (!p) return;
                            try {
                                const d = await obtenerTokenProductorEstable(p.id, false);
                                await copiarAlPortapapeles(d.token.url_portal);
                                if (fb) fb.textContent = `✓ Link copiado: ${d.token.url_portal}`;
                            } catch (err) {
                                if (fb) fb.textContent = `Error: ${err.message}`;
                            }
                        };
                    }

                    const btnSendProd = document.getElementById('mep-btn-send-prod');
                    if (btnSendProd) {
                        btnSendProd.onclick = async () => {
                            const p = getProd();
                            if (!p) return;
                            try {
                                const d = await obtenerTokenProductorEstable(p.id, false);
                                await abrirModalEnvioProductor(d.productor || p, d.token);
                            } catch (err) {
                                Swal.fire('Error', err.message, 'error');
                            }
                        };
                    }

                    const btnCleanEnsayos = document.getElementById('mep-btn-clean-ensayos');
                    if (btnCleanEnsayos) {
                        btnCleanEnsayos.onclick = async () => {
                            const p = getProd();
                            if (!p) return;
                            const conf = await Swal.fire({
                                title: `🧹 ¿Limpiar ensayos privados de "${p.nombre_marca || p.razon_social}"?`,
                                text: 'Archiva solo borradores y ensayos privados sin pagos acreditados ni facturas ARCA reales. Preserva Vidriera, CBU, ARCA y el link estable.',
                                icon: 'question',
                                showCancelButton: true,
                                confirmButtonText: 'Sí, limpiar ensayos',
                                cancelButtonText: 'Cancelar',
                                confirmButtonColor: '#047857'
                            });
                            if (!conf.isConfirmed) return;
                            try {
                                const out = await apiPool(`/productores/${p.id}/limpiar-ensayos`, { method: 'POST' });
                                await Swal.fire({
                                    icon: 'success',
                                    title: 'Ensayos privados limpiados',
                                    text: `Ensayos: ${out.data?.ensayos_limpiados || 0} · Lotes comerciales protegidos: ${out.data?.campanas_reales_protegidas || 0}.`,
                                    timer: 2400,
                                    showConfirmButton: false
                                });
                                window.abrirModoEspejoPool();
                            } catch (err) {
                                Swal.fire('No se pudo limpiar ensayos', err.message, 'error');
                            }
                        };
                    }

                    const btnResetProd = document.getElementById('mep-btn-reset-prod');
                    if (btnResetProd) {
                        btnResetProd.onclick = async () => {
                            const p = getProd();
                            if (!p) return;
                            const conf = await Swal.fire({
                                title: `🧹 ¿Dejar "${p.nombre_marca || p.razon_social}" en Estado Cero?`,
                                text: 'Se eliminan sus lotes de prueba en etiquetas_pruebas. Su presentación de planta y su link quedan intactos.',
                                icon: 'warning',
                                showCancelButton: true,
                                confirmButtonText: 'Sí, dejar en cero',
                                cancelButtonText: 'Cancelar',
                                confirmButtonColor: '#be123c'
                            });
                            if (!conf.isConfirmed) return;
                            try {
                                const out = await apiPool(`/productores/${p.id}/reset-estado-cero-lab`, { method: 'POST' });
                                await Swal.fire({
                                    icon: 'success',
                                    title: 'Productor en Estado Cero',
                                    text: `Se limpiaron ${out.data?.campanas_eliminadas || 0} lote(s). Presentación y link preservados.`,
                                    timer: 2000,
                                    showConfirmButton: false
                                });
                                window.abrirModoEspejoPool();
                            } catch (err) {
                                Swal.fire('No se pudo resetear', err.message, 'error');
                            }
                        };
                    }

                    const btnOpenCli = document.getElementById('mep-btn-open-cli');
                    if (btnOpenCli) {
                        btnOpenCli.onclick = () => {
                            const cod = selCli?.value || 'CB-0001';
                            localStorage.setItem(STORAGE_CLI_KEY, cod);
                            window.open(`${baseLog}/portal-lab?lab_tab=pool_mayorista&lab_cliente=${encodeURIComponent(cod)}`, '_blank', 'noopener');
                        };
                    }

                    const btnOpenSoon = document.getElementById('mep-btn-open-soon');
                    if (btnOpenSoon) {
                        btnOpenSoon.onclick = () => {
                            const cod = selCli?.value || 'CB-0001';
                            localStorage.setItem(STORAGE_CLI_KEY, cod);
                            window.open(`${baseLog}/portal-lab?lab_tab=pool_mayorista&lab_cliente=${encodeURIComponent(cod)}&lab_pool_preview=proximamente`, '_blank', 'noopener');
                        };
                    }

                    const btnOpenB2bProd = document.getElementById('mep-btn-open-b2b-prod');
                    if (btnOpenB2bProd) {
                        btnOpenB2bProd.onclick = () => {
                            if (typeof window.abrirPortalB2B === 'function') window.abrirPortalB2B();
                        };
                    }

                    const btnOpenPase = document.getElementById('mep-btn-open-pase');
                    if (btnOpenPase) {
                        btnOpenPase.onclick = async () => {
                            const cid = Number(selCamp?.value || 0);
                            if (!cid) return;
                            try {
                                const r = await apiPool(`/campanas/${cid}/tokens`, {
                                    method: 'POST',
                                    headers: { 'Content-Type': 'application/json' },
                                    body: JSON.stringify({
                                        rol: 'PROSPECTO_INVITACION',
                                        base_url: esLab ? baseLog : '',
                                        destinatario_label: 'Demo Modo Espejo'
                                    })
                                });
                                if (r.data?.url_portal) {
                                    window.open(r.data.url_portal, '_blank', 'noopener');
                                }
                            } catch (err) {
                                Swal.fire('Error', err.message, 'error');
                            }
                        };
                    }

                    const btnDemoSim = document.getElementById('mep-btn-demo-sim');
                    if (btnDemoSim) {
                        btnDemoSim.onclick = async () => {
                            const cid = Number(selCamp?.value || 0);
                            if (!cid) return;
                            try {
                                const r = await apiPool(`/campanas/${cid}/simular-demo-lab`, { method: 'POST' });
                                const d = r.data || {};
                                Swal.fire('Kit Demo Lab listo', `Órdenes: ${d.ordenes_creadas || 0} · Señas preauditadas: ${d.hitos_preauditados || 0}.`, 'success');
                            } catch (err) {
                                Swal.fire('Error', err.message, 'error');
                            }
                        };
                    }

                    const btnDemoXls = document.getElementById('mep-btn-demo-xls');
                    if (btnDemoXls) {
                        btnDemoXls.onclick = () => {
                            const cid = Number(selCamp?.value || 0);
                            if (!cid) return;
                            window.open(`${baseLog}/api/logistica/pool/campanas/${cid}/extracto-muestra-lab`, '_blank', 'noopener');
                        };
                    }

                    const btnTorre = document.getElementById('mep-btn-torre');
                    if (btnTorre) {
                        btnTorre.onclick = () => {
                            window.open(`${baseLog}/pages/pool-mayorista.html`, '_blank', 'noopener');
                        };
                    }
                }
            });
        } catch (err) {
            Swal.fire('Error abriendo Modo Espejo', err.message, 'error');
        }
    };

    document.addEventListener('DOMContentLoaded', () => {
        try {
            const params = new URLSearchParams(window.location.search);
            if (params.get('open_espejo_pool') === '1') {
                params.delete('open_espejo_pool');
                const qs = params.toString();
                window.history.replaceState({}, '', `${window.location.pathname}${qs ? `?${qs}` : ''}${window.location.hash || ''}`);
                setTimeout(() => {
                    if (typeof window.abrirModoEspejoPool === 'function') {
                        window.abrirModoEspejoPool();
                    }
                }, 400);
            }
        } catch (_) {}
    });
})();
