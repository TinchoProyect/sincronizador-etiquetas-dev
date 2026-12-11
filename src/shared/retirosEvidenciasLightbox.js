(function () {
    'use strict';

    const CSS_ID = 'lamda-retiros-ev-lightbox-css';
    const BACKDROP_ID = 'lamda-retiros-ev-lightbox-backdrop';

    const CATEGORIA_LABELS = {
        defecto: 'Defecto / Producto',
        etiqueta_lote: 'Etiqueta / Lote',
        envase: 'Envase / Bulto',
        planta_mantenimiento: 'Inspección Planta'
    };

    function esc(s) {
        return String(s ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function fmtBytes(b) {
        const n = Number(b || 0);
        if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
        return `${Math.max(1, Math.round(n / 1024))} KB`;
    }

    function asegurarEstilos() {
        if (document.getElementById(CSS_ID)) return;
        const style = document.createElement('style');
        style.id = CSS_ID;
        style.textContent = `
            #${BACKDROP_ID} {
                position: fixed; inset: 0; z-index: 99990;
                background: rgba(15, 23, 42, 0.82); backdrop-filter: blur(5px);
                display: flex; align-items: center; justify-content: center;
                padding: 16px; font-family: system-ui, -apple-system, sans-serif;
            }
            .rev-lb-dialog {
                width: 100%; max-width: 880px; max-height: 92vh;
                background: #0f172a; color: #f8fafc;
                border: 1px solid #334155; border-radius: 16px;
                display: flex; flex-direction: column; overflow: hidden;
                box-shadow: 0 25px 50px -12px rgba(0,0,0,0.65);
            }
            .rev-lb-head {
                display: flex; align-items: center; justify-content: space-between; gap: 12px;
                padding: 14px 18px; border-bottom: 1px solid #1e293b; background: #1e293b;
            }
            .rev-lb-title { font-size: 1rem; font-weight: 800; color: #f8fafc; margin: 0; }
            .rev-lb-sub { font-size: 0.78rem; color: #94a3b8; margin-top: 2px; }
            .rev-lb-close {
                width: 34px; height: 34px; border-radius: 999px; border: 1px solid #475569;
                background: #0f172a; color: #e2e8f0; font-size: 1.1rem; cursor: pointer;
                display: inline-flex; align-items: center; justify-content: center; flex-shrink: 0;
            }
            .rev-lb-body {
                padding: 16px 18px; overflow-y: auto; display: flex; flex-direction: column; gap: 14px;
            }
            .rev-lb-stage {
                background: #020617; border: 1px solid #1e293b; border-radius: 12px;
                min-height: 200px; display: flex; align-items: center; justify-content: center;
                padding: 10px; position: relative; flex-shrink: 0;
            }
            .rev-lb-stage img {
                max-width: 100%; max-height: 320px; border-radius: 8px; object-fit: contain;
            }
            .rev-lb-stage video {
                width: 100%; max-height: 320px; border-radius: 8px; background: #000;
            }
            .rev-lb-info-bar {
                background: #1e293b; border: 1px solid #334155; border-radius: 10px;
                padding: 12px; display: flex; flex-wrap: wrap; align-items: center;
                justify-content: space-between; gap: 10px; flex-shrink: 0;
            }
            .rev-lb-chips { display: flex; flex-wrap: wrap; gap: 6px; font-size: 0.76rem; }
            .rev-lb-chip {
                background: #0f172a; border: 1px solid #334155; color: #cbd5e1;
                padding: 3px 8px; border-radius: 999px; font-weight: 600;
            }
            .rev-lb-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
            .rev-lb-btn-anon {
                background: linear-gradient(135deg, #059669, #047857); color: #fff;
                border: none; border-radius: 8px; padding: 8px 12px;
                font-size: 0.82rem; font-weight: 700; cursor: pointer; text-decoration: none;
                display: inline-flex; align-items: center; gap: 6px;
            }
            .rev-lb-btn-del {
                background: rgba(239, 68, 68, 0.14); color: #fca5a5;
                border: 1px solid rgba(239, 68, 68, 0.35); border-radius: 8px;
                padding: 7px 10px; font-size: 0.8rem; font-weight: 700; cursor: pointer;
            }
            .rev-lb-toggle {
                display: inline-flex; align-items: center; gap: 6px; cursor: pointer;
                background: #0f172a; border: 1px solid #334155; border-radius: 8px;
                padding: 6px 10px; font-size: 0.8rem; font-weight: 700; color: #e2e8f0;
            }
            .rev-lb-thumbs {
                display: grid; grid-template-columns: repeat(auto-fill, minmax(112px, 1fr)); gap: 10px; flex-shrink: 0;
            }
            .rev-lb-thumb {
                border: 2px solid #334155; border-radius: 10px; background: #1e293b;
                padding: 4px; cursor: pointer; text-align: left; color: #e2e8f0;
                display: flex; flex-direction: column; gap: 4px; position: relative;
            }
            .rev-lb-thumb.active { border-color: #38bdf8; box-shadow: 0 0 0 2px rgba(56,189,248,0.28); }
            .rev-lb-thumb img {
                width: 100%; height: 76px; object-fit: cover; border-radius: 6px; background: #020617;
            }
            .rev-lb-thumb-meta { font-size: 0.7rem; color: #cbd5e1; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
            .rev-lb-upload-bar {
                background: #1e293b; border: 1px dashed #475569; border-radius: 10px;
                padding: 12px; display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 10px; flex-shrink: 0;
            }
            .rev-lb-upload-btn {
                background: #2563eb; color: #fff; border: none; border-radius: 8px;
                padding: 8px 12px; font-size: 0.82rem; font-weight: 700; cursor: pointer;
                display: inline-flex; align-items: center; gap: 6px;
            }
            .rev-lb-upload-btn.vid { background: #7c3aed; }
        `;
        document.head.appendChild(style);
    }

    function construirRutasApi(modo) {
        if (modo === 'mantenimiento') {
            return {
                listar: (id) => `/api/produccion/mantenimiento/retiro/${id}/evidencias`,
                subir: (id) => `/api/produccion/mantenimiento/retiro/${id}/evidencias`,
                item: (uid) => `/api/produccion/mantenimiento/evidencias/${encodeURIComponent(uid)}`
            };
        }
        return {
            listar: (id) => `/api/logistica/tratamientos/${id}/evidencias`,
            subir: (id) => `/api/logistica/tratamientos/${id}/evidencias`,
            item: (uid) => `/api/logistica/tratamientos/evidencias/${encodeURIComponent(uid)}`
        };
    }

    window.RetirosEvidenciasLightbox = {
        abrir: async function ({ ordenId, titulo = '', modo = 'logistica', permitirSubirPlanta = false, onChange = null } = {}) {
            if (!ordenId) return;
            asegurarEstilos();

            const prev = document.getElementById(BACKDROP_ID);
            if (prev) prev.remove();

            const rutas = construirRutasApi(modo);
            const state = {
                items: [],
                activeUid: null,
                uploading: false,
                statusMsg: ''
            };

            const backdrop = document.createElement('div');
            backdrop.id = BACKDROP_ID;
            backdrop.innerHTML = `
                <div class="rev-lb-dialog" role="dialog" aria-modal="true">
                    <div class="rev-lb-head">
                        <div>
                            <h2 class="rev-lb-title">📷 Evidencia Multimedia · #RT-${esc(ordenId)}</h2>
                            <div class="rev-lb-sub">${esc(titulo || 'Fotos y video de respaldo · Listo para legajo anónimo de proveedor')}</div>
                        </div>
                        <button type="button" class="rev-lb-close" id="rev-lb-close-btn" aria-label="Cerrar">&times;</button>
                    </div>
                    <div class="rev-lb-body" id="rev-lb-body">
                        <div style="padding: 36px; text-align:center; color:#94a3b8;">Cargando evidencias...</div>
                    </div>
                </div>
            `;
            document.body.appendChild(backdrop);

            const cerrar = () => {
                backdrop.remove();
            };
            backdrop.addEventListener('click', (e) => { if (e.target === backdrop) cerrar(); });
            backdrop.querySelector('#rev-lb-close-btn').addEventListener('click', cerrar);

            async function recargar() {
                try {
                    const res = await fetch(rutas.listar(ordenId));
                    const json = await res.json();
                    if (!res.ok || !json.success) throw new Error(json.error || 'Error cargando evidencias');
                    state.items = Array.isArray(json.items) ? json.items : [];
                    if (!state.activeUid || !state.items.some(i => i.evidencia_uid === state.activeUid)) {
                        state.activeUid = state.items[0]?.evidencia_uid || null;
                    }
                    render();
                } catch (err) {
                    const body = backdrop.querySelector('#rev-lb-body');
                    if (body) {
                        body.innerHTML = `<div style="padding:24px; text-align:center; color:#fca5a5;">${esc(err.message)}</div>`;
                    }
                }
            }

            async function subirArchivo(file, categoriaDefault) {
                if (!file || state.uploading) return;
                state.uploading = true;
                state.statusMsg = `Subiendo y procesando ${file.name}...`;
                render();

                try {
                    const fd = new FormData();
                    fd.append('archivo', file);
                    fd.append('categoria', categoriaDefault || 'planta_mantenimiento');
                    const res = await fetch(rutas.subir(ordenId), { method: 'POST', body: fd });
                    const json = await res.json();
                    if (!res.ok || !json.success) {
                        throw new Error(json.error || 'No se pudo subir el archivo.');
                    }
                    state.statusMsg = '';
                    state.activeUid = json.evidencia?.evidencia_uid || null;
                    await recargar();
                    if (typeof onChange === 'function') onChange(state.items);
                } catch (err) {
                    state.statusMsg = `Error: ${err.message}`;
                } finally {
                    state.uploading = false;
                    render();
                }
            }

            function render() {
                const body = backdrop.querySelector('#rev-lb-body');
                if (!body) return;

                const active = state.items.find(i => i.evidencia_uid === state.activeUid) || state.items[0] || null;
                let html = '';

                if (state.items.length === 0) {
                    html += `
                        <div style="padding: 30px; text-align: center; background: #1e293b; border-radius: 10px; border: 1px dashed #475569; color: #cbd5e1;">
                            No hay fotos ni video adjuntos en este retiro todavía.
                        </div>
                    `;
                } else if (active) {
                    const baseItemUrl = rutas.item(active.evidencia_uid);
                    const fileUrl = `${baseItemUrl}/archivo`;
                    const posterUrl = `${baseItemUrl}/poster`;
                    const anonUrl = `${baseItemUrl}/descarga-anonima`;

                    html += `<div class="rev-lb-stage">`;
                    if (active.tipo_media === 'video') {
                        html += `<video controls playsinline preload="metadata" poster="${esc(posterUrl)}" src="${esc(fileUrl)}"></video>`;
                    } else {
                        html += `<img src="${esc(fileUrl)}" alt="Evidencia de retiro">`;
                    }
                    html += `</div>`;

                    html += `
                        <div class="rev-lb-info-bar">
                            <div class="rev-lb-chips">
                                <span class="rev-lb-chip">${active.tipo_media === 'video' ? '🎥 Video MP4' : '📷 Foto WebP'}</span>
                                <span class="rev-lb-chip">${esc(CATEGORIA_LABELS[active.categoria] || active.categoria)}</span>
                                <span class="rev-lb-chip">${esc(fmtBytes(active.bytes))}</span>
                                ${active.duration_sec ? `<span class="rev-lb-chip">⏱️ ${esc(active.duration_sec)}s${active.recortado_max_sec ? ' (recortado)' : ''}</span>` : ''}
                                ${active.tipo_media === 'video' ? `<span class="rev-lb-chip">${active.tiene_audio ? '🔊 Con audio interno' : '🔇 Sin audio'}</span>` : ''}
                                <span class="rev-lb-chip">SKU: ${esc(active.articulo_numero || 'Pendiente')}</span>
                                <span class="rev-lb-chip">Lote: ${esc(active.numero_lote || 'S/D')}</span>
                                <span class="rev-lb-chip">Origen: ${esc(active.origen_carga)}</span>
                                <span class="rev-lb-chip" title="Huella SHA-256: ${esc(active.sha256)}">SHA: ${esc(String(active.sha256 || '').slice(0, 8))}</span>
                            </div>
                            <div class="rev-lb-actions">
                                <label class="rev-lb-toggle" title="Incluir esta evidencia al armar un reclamo anónimo al proveedor">
                                    <input type="checkbox" id="rev-lb-apto-chk" ${active.apto_proveedor ? 'checked' : ''}>
                                    Apto p/ reclamo proveedor
                                </label>
                                <a href="${esc(anonUrl)}" class="rev-lb-btn-anon" title="Descarga con nombre neutro, sin EXIF y sin audio de voz en videos">
                                    ⬇️ Descargar copia anónima (para proveedor)
                                </a>
                                <button type="button" id="rev-lb-del-btn" class="rev-lb-btn-del" title="Eliminar evidencia">
                                    🗑️ Eliminar
                                </button>
                            </div>
                        </div>
                    `;

                    html += `<div class="rev-lb-thumbs">`;
                    for (const ev of state.items) {
                        const thumbUrl = ev.tipo_media === 'video' ? `${rutas.item(ev.evidencia_uid)}/poster` : `${rutas.item(ev.evidencia_uid)}/archivo`;
                        const isAct = ev.evidencia_uid === active.evidencia_uid;
                        html += `
                            <button type="button" class="rev-lb-thumb ${isAct ? 'active' : ''}" data-uid="${esc(ev.evidencia_uid)}">
                                <img src="${esc(thumbUrl)}" alt="${esc(ev.tipo_media)}">
                                <div class="rev-lb-thumb-meta">${ev.tipo_media === 'video' ? `🎥 ${ev.duration_sec || ''}s` : '📷 Foto'} · ${ev.apto_proveedor ? '✅' : '⛔'}</div>
                            </button>
                        `;
                    }
                    html += `</div>`;
                }

                if (permitirSubirPlanta) {
                    const cantFotos = state.items.filter(i => i.tipo_media === 'foto').length;
                    const cantVid = state.items.filter(i => i.tipo_media === 'video').length;
                    html += `
                        <div class="rev-lb-upload-bar">
                            <div style="font-size:0.8rem; color:#cbd5e1;">
                                <strong>Inspección en planta (opcional):</strong> Fotos (${cantFotos}/4) · Video máx. 15s (${cantVid}/1)
                                ${state.statusMsg ? `<div style="color:#38bdf8; margin-top:4px; font-weight:700;">${esc(state.statusMsg)}</div>` : ''}
                            </div>
                            <div style="display:flex; gap:8px; flex-wrap:wrap;">
                                <label class="rev-lb-upload-btn" style="opacity:${(cantFotos >= 4 || state.uploading) ? 0.45 : 1};">
                                    📷 Subir Foto
                                    <input type="file" id="rev-lb-inp-foto" accept="image/*" style="display:none;" ${(cantFotos >= 4 || state.uploading) ? 'disabled' : ''}>
                                </label>
                                <label class="rev-lb-upload-btn vid" style="opacity:${(cantVid >= 1 || state.uploading) ? 0.45 : 1};">
                                    🎥 Subir Video 15s
                                    <input type="file" id="rev-lb-inp-video" accept="video/*" style="display:none;" ${(cantVid >= 1 || state.uploading) ? 'disabled' : ''}>
                                </label>
                            </div>
                        </div>
                    `;
                }

                body.innerHTML = html;

                body.querySelectorAll('.rev-lb-thumb').forEach(btn => {
                    btn.addEventListener('click', () => {
                        state.activeUid = btn.getAttribute('data-uid');
                        render();
                    });
                });

                const chkApto = body.querySelector('#rev-lb-apto-chk');
                if (chkApto && active) {
                    chkApto.addEventListener('change', async () => {
                        try {
                            const res = await fetch(rutas.item(active.evidencia_uid), {
                                method: 'PATCH',
                                headers: { 'Content-Type': 'application/json' },
                                body: JSON.stringify({ apto_proveedor: chkApto.checked })
                            });
                            const json = await res.json();
                            if (res.ok && json.success) {
                                active.apto_proveedor = Boolean(json.evidencia?.apto_proveedor);
                                render();
                                if (typeof onChange === 'function') onChange(state.items);
                            }
                        } catch (_) {}
                    });
                }

                const delBtn = body.querySelector('#rev-lb-del-btn');
                if (delBtn && active) {
                    delBtn.addEventListener('click', async () => {
                        if (!confirm('¿Eliminar esta evidencia de forma permanente?')) return;
                        try {
                            const res = await fetch(rutas.item(active.evidencia_uid), { method: 'DELETE' });
                            const json = await res.json();
                            if (!res.ok || !json.success) throw new Error(json.error || 'No se pudo eliminar');
                            await recargar();
                            if (typeof onChange === 'function') onChange(state.items);
                        } catch (err) {
                            alert(err.message);
                        }
                    });
                }

                const inpFoto = body.querySelector('#rev-lb-inp-foto');
                if (inpFoto) {
                    inpFoto.addEventListener('change', () => {
                        const f = inpFoto.files?.[0];
                        if (f) subirArchivo(f, 'planta_mantenimiento');
                    });
                }
                const inpVideo = body.querySelector('#rev-lb-inp-video');
                if (inpVideo) {
                    inpVideo.addEventListener('change', () => {
                        const f = inpVideo.files?.[0];
                        if (f) subirArchivo(f, 'planta_mantenimiento');
                    });
                }
            }

            await recargar();
        }
    };
})();
