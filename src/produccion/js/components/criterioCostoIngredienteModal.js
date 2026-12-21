(function () {
    'use strict';

    const MODAL_ID = 'modal-criterio-costo-ingrediente';
    const MODAL_LISTA_ID = 'modal-criterios-activos-lista';

    function esc(v) {
        return String(v ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function fmtMoney(n, dec = 2) {
        const val = Number(n);
        if (!Number.isFinite(val)) return '0,00';
        return val.toLocaleString('es-AR', { minimumFractionDigits: dec, maximumFractionDigits: dec });
    }

    function fmtFechaCorta(iso) {
        if (!iso) return '—';
        try {
            const d = new Date(iso);
            if (!Number.isFinite(d.getTime())) return '—';
            return d.toLocaleDateString('es-AR', { day: '2-digit', month: '2-digit', year: '2-digit' });
        } catch (_) {
            return '—';
        }
    }

    function etiquetaFuente(tipo) {
        const t = String(tipo || 'BULTO_PRIMARIO').toUpperCase();
        if (t === 'REPOSICION_PROVEEDOR') return 'Reposición';
        if (t === 'MANUAL_DIRECCION') return 'Manual';
        return 'Bulto activo';
    }

    function inyectarEstilos() {
        if (document.getElementById('estilos-criterio-costo-ing')) return;
        const st = document.createElement('style');
        st.id = 'estilos-criterio-costo-ing';
        st.textContent = `
            .cci-overlay {
                position: fixed;
                inset: 0;
                background: rgba(15, 23, 42, 0.72);
                backdrop-filter: blur(2px);
                z-index: 26000;
                display: flex;
                align-items: center;
                justify-content: center;
                padding: 16px;
            }
            .cci-card {
                background: #0f172a;
                color: #f1f5f9;
                border: 1px solid #334155;
                border-radius: 14px;
                width: 100%;
                max-width: 600px;
                max-height: 90vh;
                display: flex;
                flex-direction: column;
                box-shadow: 0 24px 60px rgba(0, 0, 0, 0.55);
                overflow: hidden;
                font-family: system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif;
            }
            .cci-card-wide {
                max-width: 860px;
            }
            .cci-header {
                padding: 14px 18px;
                border-bottom: 1px solid #1e293b;
                display: flex;
                align-items: center;
                justify-content: space-between;
                gap: 12px;
            }
            .cci-title {
                margin: 0;
                font-size: 1rem;
                font-weight: 700;
                color: #f8fafc;
            }
            .cci-sub {
                font-size: 0.79rem;
                color: #94a3b8;
                margin-top: 2px;
            }
            .cci-close {
                background: transparent;
                border: 1px solid transparent;
                color: #94a3b8;
                font-size: 1.35rem;
                line-height: 1;
                padding: 2px 8px;
                border-radius: 6px;
                cursor: pointer;
            }
            .cci-close:hover {
                color: #f8fafc;
                background: #1e293b;
            }
            .cci-body {
                padding: 16px 18px;
                overflow-y: auto;
                display: flex;
                flex-direction: column;
                gap: 12px;
            }
            .cci-footer {
                padding: 12px 18px;
                border-top: 1px solid #1e293b;
                display: flex;
                align-items: center;
                justify-content: flex-end;
                gap: 8px;
                flex-wrap: wrap;
                background: #0b1220;
            }
            .cci-banner-revisar {
                background: rgba(245, 158, 11, 0.12);
                border: 1px solid rgba(245, 158, 11, 0.42);
                border-radius: 9px;
                padding: 9px 12px;
                font-size: 0.81rem;
                color: #fde68a;
                display: flex;
                align-items: center;
                justify-content: space-between;
                gap: 10px;
                flex-wrap: wrap;
            }
            .cci-opcion {
                border: 1px solid #293548;
                border-radius: 10px;
                background: #151f32;
                transition: border-color 0.15s, background 0.15s;
            }
            .cci-opcion.activa {
                border-color: #38bdf8;
                background: rgba(56, 189, 248, 0.06);
            }
            .cci-opcion-head {
                display: flex;
                align-items: center;
                gap: 10px;
                padding: 11px 13px;
                cursor: pointer;
                font-size: 0.88rem;
                font-weight: 600;
                color: #e2e8f0;
                user-select: none;
            }
            .cci-opcion-body {
                padding: 0 13px 12px 35px;
                display: none;
                flex-direction: column;
                gap: 8px;
            }
            .cci-opcion.activa .cci-opcion-body {
                display: flex;
            }
            .cci-bulto-row {
                display: flex;
                align-items: center;
                justify-content: space-between;
                gap: 10px;
                padding: 8px 10px;
                border-radius: 8px;
                border: 1px solid #293548;
                background: #0f172a;
                cursor: pointer;
                font-size: 0.82rem;
            }
            .cci-bulto-row.sel {
                border-color: #38bdf8;
                background: rgba(56, 189, 248, 0.10);
            }
            .cci-pill-stock {
                font-size: 0.72rem;
                font-weight: 700;
                padding: 2px 7px;
                border-radius: 999px;
                white-space: nowrap;
            }
            .cci-pill-stock.ok {
                background: rgba(16, 185, 129, 0.18);
                color: #6ee7b7;
                border: 1px solid rgba(16, 185, 129, 0.35);
            }
            .cci-pill-stock.cero {
                background: rgba(148, 163, 184, 0.14);
                color: #94a3b8;
                border: 1px solid rgba(148, 163, 184, 0.28);
            }
            .cci-details {
                border: 1px solid #243044;
                border-radius: 9px;
                padding: 8px 12px;
                background: rgba(15, 23, 42, 0.6);
                font-size: 0.80rem;
                color: #cbd5e1;
            }
            .cci-details summary {
                cursor: pointer;
                color: #94a3b8;
                font-weight: 600;
                outline: none;
            }
            .cci-details[open] summary {
                margin-bottom: 10px;
                color: #cbd5e1;
            }
            .cci-preview {
                border-top: 1px dashed #293548;
                padding-top: 10px;
                font-size: 0.80rem;
                color: #cbd5e1;
                line-height: 1.45;
            }
            .cci-btn {
                border: 1px solid #334155;
                background: #1e293b;
                color: #e2e8f0;
                padding: 7px 13px;
                border-radius: 8px;
                font-size: 0.82rem;
                font-weight: 600;
                cursor: pointer;
            }
            .cci-btn:hover:not(:disabled) {
                background: #273449;
            }
            .cci-btn:disabled {
                opacity: 0.5;
                cursor: not-allowed;
            }
            .cci-btn-primary {
                background: #0284c7;
                border-color: #38bdf8;
                color: #ffffff;
            }
            .cci-btn-primary:hover:not(:disabled) {
                background: #0369a1;
            }
            .cci-btn-ghost-amber {
                background: rgba(245, 158, 11, 0.16);
                border-color: rgba(245, 158, 11, 0.45);
                color: #fde68a;
            }
            .cci-input {
                background: #0f172a;
                border: 1px solid #334155;
                color: #f8fafc;
                border-radius: 7px;
                padding: 7px 10px;
                font-size: 0.84rem;
                width: 100%;
                box-sizing: border-box;
            }
            .cci-input:focus {
                outline: none;
                border-color: #38bdf8;
            }
            .cci-tabla {
                width: 100%;
                border-collapse: collapse;
                font-size: 0.82rem;
            }
            .cci-tabla th {
                text-align: left;
                padding: 8px 10px;
                color: #94a3b8;
                font-weight: 600;
                font-size: 0.74rem;
                text-transform: uppercase;
                letter-spacing: 0.03em;
                border-bottom: 1px solid #293548;
            }
            .cci-tabla td {
                padding: 9px 10px;
                border-bottom: 1px solid #1e293b;
                vertical-align: middle;
                color: #e2e8f0;
            }
            .cci-tabla tr.cci-row-main:hover td {
                background: rgba(56, 189, 248, 0.04);
            }
            .cci-tabla tr.cci-row-exp td {
                background: #0b1220;
                padding: 10px 14px 12px 32px;
                font-size: 0.78rem;
                color: #cbd5e1;
            }
            .cci-badge-estado {
                display: inline-flex;
                align-items: center;
                gap: 4px;
                padding: 2px 8px;
                border-radius: 999px;
                font-size: 0.73rem;
                font-weight: 700;
                white-space: nowrap;
            }
            .cci-badge-estado.revisar {
                background: rgba(245, 158, 11, 0.16);
                color: #fde68a;
                border: 1px solid rgba(245, 158, 11, 0.45);
            }
            .cci-badge-estado.vigente {
                background: rgba(16, 185, 129, 0.15);
                color: #6ee7b7;
                border: 1px solid rgba(16, 185, 129, 0.35);
            }
            .cci-filter-pill {
                background: #151f32;
                border: 1px solid #293548;
                color: #cbd5e1;
                padding: 5px 11px;
                border-radius: 999px;
                font-size: 0.78rem;
                font-weight: 600;
                cursor: pointer;
            }
            .cci-filter-pill.active {
                background: rgba(56, 189, 248, 0.16);
                border-color: #38bdf8;
                color: #e0f2fe;
            }
        `;
        document.head.appendChild(st);
    }

    function avisar(icon, title, text) {
        if (typeof window.Swal !== 'undefined' && window.Swal.fire) {
            return window.Swal.fire({
                icon,
                title,
                text,
                background: '#0f172a',
                color: '#f1f5f9',
                timer: icon === 'success' ? 2200 : undefined,
                showConfirmButton: icon !== 'success',
                didOpen: (popup) => {
                    const c = popup?.closest?.('.swal2-container');
                    if (c) c.style.zIndex = '30000';
                }
            });
        }
        window.alert(`${title}: ${text}`);
        return Promise.resolve();
    }

    async function abrirModalCriterioCostoIngrediente(ingredienteId, opts = {}) {
        inyectarEstilos();
        const prev = document.getElementById(MODAL_ID);
        if (prev) prev.remove();

        const overlay = document.createElement('div');
        overlay.id = MODAL_ID;
        overlay.className = 'cci-overlay';
        overlay.innerHTML = `
            <div class="cci-card" role="dialog" aria-modal="true">
                <div class="cci-header">
                    <div>
                        <h3 class="cci-title">Criterio de costo</h3>
                        <div class="cci-sub">Cargando ingrediente #${esc(ingredienteId)}…</div>
                    </div>
                    <button type="button" class="cci-close" data-cci-close>×</button>
                </div>
                <div class="cci-body" style="color:#94a3b8; font-size:0.85rem;">Consultando bultos, stock y referencias…</div>
            </div>
        `;
        document.body.appendChild(overlay);
        overlay.addEventListener('click', (e) => {
            if (e.target === overlay) overlay.remove();
        });
        overlay.querySelector('[data-cci-close]').addEventListener('click', () => overlay.remove());

        let ctx;
        try {
            const resp = await fetch(`/api/produccion/costos-grafo/ingredientes/${encodeURIComponent(ingredienteId)}/contexto-criterio`);
            const data = await resp.json();
            if (!resp.ok || !data.ok) throw new Error(data.error || 'No se pudo cargar el contexto del ingrediente.');
            ctx = data;
        } catch (err) {
            overlay.remove();
            avisar('error', 'Error', err.message);
            return;
        }

        const ing = ctx.ingrediente;
        const crit = ctx.criterio_actual;
        const bultos = Array.isArray(ctx.bultos) ? ctx.bultos : [];
        const bultoPrimActual = bultos.find(b => b.es_primario) || bultos[0] || null;
        const fuenteActual = String(ing.costo_fuente_tipo || 'BULTO_PRIMARIO').toUpperCase();

        const estado = {
            modo: bultos.length > 0 && fuenteActual === 'BULTO_PRIMARIO'
                ? 'BULTO_PRIMARIO'
                : (fuenteActual === 'REPOSICION_PROVEEDOR' ? 'REPOSICION_PROVEEDOR' : (fuenteActual === 'MANUAL_DIRECCION' ? 'MANUAL_DIRECCION' : (bultos.length > 0 ? 'BULTO_PRIMARIO' : 'MANUAL_DIRECCION'))),
            bultoSku: bultoPrimActual ? bultoPrimActual.sku : '',
            repoCostoKilo: fuenteActual === 'REPOSICION_PROVEEDOR' ? Number(ing.costo_patron_actual || 0) : (ctx.ultima_conciliacion?.costo_kilo || ctx.ultimo_lote?.costo_kilo || 0),
            repoMeta: {
                proveedor_nombre: ing.costo_fuente_snapshot_json?.proveedor_nombre || ctx.ultima_conciliacion?.proveedor_nombre || ctx.ultimo_lote?.proveedor_nombre || null,
                codigo_proveedor: ing.costo_fuente_snapshot_json?.codigo_proveedor || ctx.ultima_conciliacion?.codigo_proveedor || null,
                descripcion_proveedor: ing.costo_fuente_snapshot_json?.descripcion_proveedor || ctx.ultima_conciliacion?.descripcion_proveedor || null,
                origen_label: ing.costo_fuente_snapshot_json?.origen_label || null,
                fecha_referencia: ing.costo_fuente_snapshot_json?.fecha_referencia || ctx.ultima_conciliacion?.fecha_conciliacion || ctx.ultimo_lote?.fecha_vinculacion || null
            },
            manualCostoKilo: Number(ing.costo_patron_actual || 0),
            detalle: ing.costo_fuente_detalle || '',
            revisionDias: ing.costo_fuente_revision_dias !== null && ing.costo_fuente_revision_dias !== undefined
                ? Number(ing.costo_fuente_revision_dias)
                : 30,
            guardando: false,
            previewTimer: null
        };

        const tieneConciliador = typeof window.abrirModuloConciliacionIA === 'function';
        const skuRepo = ctx.sku_principal_reposicion || `ING-${ing.id}`;

        const renderBannerRevisar = () => {
            if (!crit || crit.estado_salud !== 'REVISAR' || !Array.isArray(crit.motivos_revision) || crit.motivos_revision.length === 0) {
                return '';
            }
            const texto = crit.motivos_revision.map(m => esc(m.mensaje)).join(' · ');
            return `
                <div class="cci-banner-revisar">
                    <div style="flex:1; min-width:200px;">🟡 <strong>Para revisar:</strong> ${texto}</div>
                    <button type="button" class="cci-btn cci-btn-ghost-amber" data-cci-renovar style="padding:4px 10px; font-size:0.76rem; white-space:nowrap;">
                        ✓ Confirmar que sigue vigente
                    </button>
                </div>
            `;
        };

        const renderBultosHtml = () => {
            if (bultos.length === 0) {
                return `<div style="font-size:0.79rem; color:#94a3b8;">Este ingrediente no tiene bultos comerciales vinculados.</div>`;
            }
            return bultos.map(b => {
                const sel = estado.bultoSku === b.sku;
                const stock = Number(b.stock_bultos || 0);
                const stockTxt = stock > 0 ? `${stock} ${stock === 1 ? 'bulto' : 'bultos'}` : 'Sin stock';
                return `
                    <label class="cci-bulto-row ${sel ? 'sel' : ''}">
                        <div style="display:flex; align-items:center; gap:8px; min-width:0;">
                            <input type="radio" name="cci-bulto-sku" value="${esc(b.sku)}" ${sel ? 'checked' : ''} style="accent-color:#38bdf8;">
                            <div style="min-width:0;">
                                <div style="font-weight:700; color:#f1f5f9;">${esc(b.sku)}${b.es_primario ? ' <span style="color:#94a3b8; font-weight:500; font-size:0.73rem;">(actual)</span>' : ''}</div>
                                <div style="font-size:0.74rem; color:#94a3b8; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; max-width:280px;">${esc(b.nombre)}</div>
                            </div>
                        </div>
                        <div style="display:flex; align-items:center; gap:8px; flex-shrink:0;">
                            <span class="cci-pill-stock ${stock > 0 ? 'ok' : 'cero'}">${esc(stockTxt)}</span>
                            <strong style="color:#e2e8f0; min-width:86px; text-align:right;">$${fmtMoney(b.costo_kg)}/kg</strong>
                        </div>
                    </label>
                `;
            }).join('');
        };

        const renderResumenRefRepo = () => {
            const parts = [];
            if (ctx.ultimo_lote && ctx.ultimo_lote.costo_kilo > 0) {
                parts.push(`<button type="button" class="cci-btn" data-cci-usar-lote style="padding:4px 9px; font-size:0.75rem;">Último lote: $${fmtMoney(ctx.ultimo_lote.costo_kilo)}/kg (${esc(ctx.ultimo_lote.proveedor_nombre || 'Depósito')})</button>`);
            }
            if (ctx.ultima_conciliacion && ctx.ultima_conciliacion.costo_kilo > 0) {
                parts.push(`<button type="button" class="cci-btn" data-cci-usar-concil style="padding:4px 9px; font-size:0.75rem;">Última lista: $${fmtMoney(ctx.ultima_conciliacion.costo_kilo)}/kg (${esc(ctx.ultima_conciliacion.proveedor_nombre || 'Proveedor')})</button>`);
            }
            return parts.length > 0 ? `<div style="display:flex; gap:6px; flex-wrap:wrap;">${parts.join('')}</div>` : '';
        };

        const renderModal = () => {
            const card = overlay.querySelector('.cci-card');
            card.innerHTML = `
                <div class="cci-header">
                    <div>
                        <h3 class="cci-title">#${esc(ing.id)} ${esc(ing.nombre)}</h3>
                        <div class="cci-sub">Patrón actual: <strong style="color:#e2e8f0;">$${fmtMoney(ing.costo_patron_actual)}/kg</strong>${ctx.mixes_afectados?.length ? ` · ${ctx.mixes_afectados.length} ${ctx.mixes_afectados.length === 1 ? 'mix/receta' : 'mixes/recetas'}` : ''}</div>
                    </div>
                    <button type="button" class="cci-close" data-cci-close>×</button>
                </div>
                <div class="cci-body">
                    ${renderBannerRevisar()}

                    <div class="cci-opcion ${estado.modo === 'BULTO_PRIMARIO' ? 'activa' : ''}" data-cci-op="BULTO_PRIMARIO">
                        <label class="cci-opcion-head">
                            <input type="radio" name="cci-modo" value="BULTO_PRIMARIO" ${estado.modo === 'BULTO_PRIMARIO' ? 'checked' : ''} ${bultos.length === 0 ? 'disabled' : ''} style="accent-color:#38bdf8;">
                            <span>Usar bulto activo en depósito</span>
                        </label>
                        <div class="cci-opcion-body">
                            ${renderBultosHtml()}
                        </div>
                    </div>

                    <div class="cci-opcion ${estado.modo === 'REPOSICION_PROVEEDOR' ? 'activa' : ''}" data-cci-op="REPOSICION_PROVEEDOR">
                        <label class="cci-opcion-head">
                            <input type="radio" name="cci-modo" value="REPOSICION_PROVEEDOR" ${estado.modo === 'REPOSICION_PROVEEDOR' ? 'checked' : ''} style="accent-color:#38bdf8;">
                            <span>Tomar costo de reposición</span>
                        </label>
                        <div class="cci-opcion-body">
                            ${renderResumenRefRepo()}
                            <div style="display:flex; gap:8px; align-items:center; flex-wrap:wrap;">
                                <input type="number" step="0.01" min="0" class="cci-input" data-cci-repo-input value="${estado.repoCostoKilo > 0 ? estado.repoCostoKilo : ''}" placeholder="Costo por kilo ($)" style="max-width:170px;">
                                ${tieneConciliador ? `<button type="button" class="cci-btn" data-cci-abrir-concil>🔎 Buscar en proveedores / lotes…</button>` : ''}
                            </div>
                            ${estado.repoMeta.proveedor_nombre ? `<div style="font-size:0.74rem; color:#94a3b8;">Referencia: ${esc(estado.repoMeta.origen_label || estado.repoMeta.proveedor_nombre)}${estado.repoMeta.fecha_referencia ? ` (${fmtFechaCorta(estado.repoMeta.fecha_referencia)})` : ''}</div>` : ''}
                        </div>
                    </div>

                    <div class="cci-opcion ${estado.modo === 'MANUAL_DIRECCION' ? 'activa' : ''}" data-cci-op="MANUAL_DIRECCION">
                        <label class="cci-opcion-head">
                            <input type="radio" name="cci-modo" value="MANUAL_DIRECCION" ${estado.modo === 'MANUAL_DIRECCION' ? 'checked' : ''} style="accent-color:#38bdf8;">
                            <span>Fijar costo manual de dirección</span>
                        </label>
                        <div class="cci-opcion-body">
                            <div style="display:flex; align-items:center; gap:8px;">
                                <span style="color:#94a3b8; font-size:0.84rem;">$</span>
                                <input type="number" step="0.01" min="0" class="cci-input" data-cci-manual-input value="${estado.manualCostoKilo > 0 ? estado.manualCostoKilo : ''}" placeholder="Costo por kilo" style="max-width:180px;">
                                <span style="color:#94a3b8; font-size:0.80rem;">/ kg</span>
                            </div>
                        </div>
                    </div>

                    <details class="cci-details">
                        <summary>Nota opcional y plazo de revisión</summary>
                        <div style="display:flex; flex-direction:column; gap:9px;">
                            <div>
                                <div style="font-size:0.74rem; color:#94a3b8; margin-bottom:4px;">Nota interna</div>
                                <input type="text" class="cci-input" data-cci-detalle value="${esc(estado.detalle)}" placeholder="Ej.: Defendemos stock de 15+ hasta que entre 13-15">
                            </div>
                            <div data-cci-revision-row style="display:${estado.modo === 'BULTO_PRIMARIO' ? 'none' : 'flex'}; align-items:center; gap:10px; flex-wrap:wrap;">
                                <span style="font-size:0.74rem; color:#94a3b8;">Recordar revisar en:</span>
                                <select class="cci-input" data-cci-revision-dias style="width:auto; padding:5px 9px; font-size:0.79rem;">
                                    <option value="30" ${Number(estado.revisionDias) === 30 ? 'selected' : ''}>30 días (sugerido)</option>
                                    <option value="15" ${Number(estado.revisionDias) === 15 ? 'selected' : ''}>15 días</option>
                                    <option value="0" ${Number(estado.revisionDias) === 0 ? 'selected' : ''}>Sin vencimiento</option>
                                </select>
                            </div>
                            <div data-cci-revision-auto-msg style="display:${estado.modo === 'BULTO_PRIMARIO' ? 'block' : 'none'}; font-size:0.74rem; color:#94a3b8;">
                                Los bultos activos se vigilan automáticamente por stock y costo de entrada.
                            </div>
                        </div>
                    </details>

                    <div class="cci-preview" data-cci-preview>Calculando vista previa…</div>
                </div>
                <div class="cci-footer">
                    <button type="button" class="cci-btn" data-cci-close>Cancelar</button>
                    <button type="button" class="cci-btn" data-cci-guardar-simular style="display:none;">Guardar y simular impacto →</button>
                    <button type="button" class="cci-btn cci-btn-primary" data-cci-guardar>Guardar criterio</button>
                </div>
            `;

            card.querySelectorAll('[data-cci-close]').forEach(btn => btn.addEventListener('click', () => overlay.remove()));

            card.querySelectorAll('input[name="cci-modo"]').forEach(r => {
                r.addEventListener('change', () => {
                    estado.modo = r.value;
                    card.querySelectorAll('.cci-opcion').forEach(el => {
                        el.classList.toggle('activa', el.getAttribute('data-cci-op') === estado.modo);
                    });
                    const revRow = card.querySelector('[data-cci-revision-row]');
                    const revAutoMsg = card.querySelector('[data-cci-revision-auto-msg]');
                    if (revRow) revRow.style.display = estado.modo === 'BULTO_PRIMARIO' ? 'none' : 'flex';
                    if (revAutoMsg) revAutoMsg.style.display = estado.modo === 'BULTO_PRIMARIO' ? 'block' : 'none';
                    programarPreview();
                });
            });

            card.querySelectorAll('input[name="cci-bulto-sku"]').forEach(r => {
                r.addEventListener('change', () => {
                    estado.bultoSku = r.value;
                    card.querySelectorAll('.cci-bulto-row').forEach(el => {
                        el.classList.toggle('sel', el.querySelector('input')?.value === estado.bultoSku);
                    });
                    programarPreview();
                });
            });

            const repoInput = card.querySelector('[data-cci-repo-input]');
            if (repoInput) {
                repoInput.addEventListener('input', () => {
                    estado.repoCostoKilo = Number(repoInput.value || 0);
                    programarPreview();
                });
            }

            const manualInput = card.querySelector('[data-cci-manual-input]');
            if (manualInput) {
                manualInput.addEventListener('input', () => {
                    estado.manualCostoKilo = Number(manualInput.value || 0);
                    programarPreview();
                });
            }

            const detInput = card.querySelector('[data-cci-detalle]');
            if (detInput) {
                detInput.addEventListener('input', () => {
                    estado.detalle = detInput.value;
                });
            }

            const revSel = card.querySelector('[data-cci-revision-dias]');
            if (revSel) {
                revSel.addEventListener('change', () => {
                    estado.revisionDias = Number(revSel.value);
                });
            }

            const btnLote = card.querySelector('[data-cci-usar-lote]');
            if (btnLote) {
                btnLote.addEventListener('click', () => {
                    estado.repoCostoKilo = Number(ctx.ultimo_lote.costo_kilo || 0);
                    estado.repoMeta = {
                        proveedor_nombre: ctx.ultimo_lote.proveedor_nombre || 'Lote depósito',
                        codigo_proveedor: ctx.ultimo_lote.lote_codigo_corto || null,
                        descripcion_proveedor: null,
                        origen_label: `Lote depósito · ${ctx.ultimo_lote.proveedor_nombre || 'N/D'}`,
                        fecha_referencia: ctx.ultimo_lote.fecha_vinculacion || null
                    };
                    renderModal();
                });
            }

            const btnConcilRef = card.querySelector('[data-cci-usar-concil]');
            if (btnConcilRef) {
                btnConcilRef.addEventListener('click', () => {
                    estado.repoCostoKilo = Number(ctx.ultima_conciliacion.costo_kilo || 0);
                    estado.repoMeta = {
                        proveedor_nombre: ctx.ultima_conciliacion.proveedor_nombre || 'Proveedor',
                        codigo_proveedor: ctx.ultima_conciliacion.codigo_proveedor || null,
                        descripcion_proveedor: ctx.ultima_conciliacion.descripcion_proveedor || null,
                        origen_label: `Lista proveedor · ${ctx.ultima_conciliacion.proveedor_nombre || 'N/D'}`,
                        fecha_referencia: ctx.ultima_conciliacion.fecha_conciliacion || null
                    };
                    renderModal();
                });
            }

            const btnAbrirConcil = card.querySelector('[data-cci-abrir-concil]');
            if (btnAbrirConcil && tieneConciliador) {
                btnAbrirConcil.addEventListener('click', () => {
                    window.abrirModuloConciliacionIA(skuRepo, null, {
                        modo_selector_retorno: true,
                        on_seleccionar_costo: (sel) => {
                            if (!sel || !(Number(sel.costo_kilo) > 0)) return;
                            estado.modo = 'REPOSICION_PROVEEDOR';
                            estado.repoCostoKilo = Number(sel.costo_kilo);
                            estado.repoMeta = {
                                proveedor_nombre: sel.proveedor_nombre || null,
                                codigo_proveedor: sel.codigo_proveedor || null,
                                descripcion_proveedor: sel.descripcion_proveedor || null,
                                origen_label: sel.origen_label || null,
                                fecha_referencia: sel.fecha_referencia || null
                            };
                            renderModal();
                        }
                    });
                });
            }

            const btnRenovar = card.querySelector('[data-cci-renovar]');
            if (btnRenovar) {
                btnRenovar.addEventListener('click', () => ejecutarGuardar('RENOVAR_VIGENCIA', false));
            }

            const btnGuardar = card.querySelector('[data-cci-guardar]');
            if (btnGuardar) {
                btnGuardar.addEventListener('click', () => ejecutarGuardar(estado.modo, false));
            }

            const btnGuardarSim = card.querySelector('[data-cci-guardar-simular]');
            if (btnGuardarSim) {
                btnGuardarSim.addEventListener('click', () => ejecutarGuardar(estado.modo, true));
            }

            programarPreview();
        };

        const construirPayload = (modoForzado) => {
            const m = modoForzado || estado.modo;
            const base = {
                modo: m,
                detalle: estado.detalle || null,
                revision_dias: m === 'BULTO_PRIMARIO' ? null : Number(estado.revisionDias ?? 30)
            };
            if (m === 'BULTO_PRIMARIO') {
                base.bunker_articulo_id = estado.bultoSku;
            } else if (m === 'REPOSICION_PROVEEDOR') {
                base.costo_kilo = Number(estado.repoCostoKilo || 0);
                base.proveedor_nombre = estado.repoMeta.proveedor_nombre || null;
                base.codigo_proveedor = estado.repoMeta.codigo_proveedor || null;
                base.descripcion_proveedor = estado.repoMeta.descripcion_proveedor || null;
                base.origen_label = estado.repoMeta.origen_label || null;
                base.fecha_referencia = estado.repoMeta.fecha_referencia || null;
            } else if (m === 'MANUAL_DIRECCION') {
                base.costo_kilo = Number(estado.manualCostoKilo || 0);
            }
            return base;
        };

        const programarPreview = () => {
            if (estado.previewTimer) clearTimeout(estado.previewTimer);
            estado.previewTimer = setTimeout(async () => {
                const prevEl = overlay.querySelector('[data-cci-preview]');
                const btnSim = overlay.querySelector('[data-cci-guardar-simular]');
                if (!prevEl) return;

                const payload = construirPayload(estado.modo);
                if (estado.modo === 'BULTO_PRIMARIO' && !payload.bunker_articulo_id) {
                    prevEl.innerHTML = 'Elegí un bulto de referencia para ver el impacto.';
                    if (btnSim) btnSim.style.display = 'none';
                    return;
                }
                if ((estado.modo === 'REPOSICION_PROVEEDOR' || estado.modo === 'MANUAL_DIRECCION') && !(payload.costo_kilo > 0)) {
                    prevEl.innerHTML = 'Ingresá un costo por kilo mayor a $0 para ver el impacto.';
                    if (btnSim) btnSim.style.display = 'none';
                    return;
                }

                try {
                    const resp = await fetch(`/api/produccion/costos-grafo/ingredientes/${encodeURIComponent(ing.id)}/decidir-costo`, {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ ...payload, solo_simular: true })
                    });
                    const d = await resp.json();
                    if (!resp.ok || !d.ok) {
                        prevEl.innerHTML = `<span style="color:#fca5a5;">${esc(d.error || 'No se pudo simular.')}</span>`;
                        return;
                    }
                    const pendMay = Number(d.skus_mayoristas_con_pendiente || 0);
                    const pendNod = Number(d.nodos_ofertas_pendientes || 0);
                    const alDia = Number(d.skus_que_quedan_al_dia || 0);
                    const diffTxt = Math.abs(Number(d.diff_kg || 0)) > 0.01
                        ? ` · Patrón: $${fmtMoney(d.costo_patron_anterior)} → <strong style="color:#f8fafc;">$${fmtMoney(d.costo_patron_nuevo)}/kg</strong>`
                        : ` · Patrón: <strong style="color:#f8fafc;">$${fmtMoney(d.costo_patron_nuevo)}/kg</strong>`;
                    prevEl.innerHTML = `
                        <div>Al guardar: <strong style="color:#6ee7b7;">${alDia} ${alDia === 1 ? 'artículo queda al día' : 'artículos quedan al día'}</strong>${diffTxt}</div>
                        <div style="color:${pendMay > 0 || pendNod > 0 ? '#fde68a' : '#94a3b8'}; margin-top:2px;">
                            ${pendMay} ${pendMay === 1 ? 'SKU mayorista pendiente' : 'SKUs mayoristas pendientes'} · ${pendNod} ${pendNod === 1 ? 'oferta de nodo pendiente' : 'ofertas de nodos pendientes'} · <em>0 precios comerciales cambian al guardar.</em>
                        </div>
                    `;
                    if (btnSim) {
                        btnSim.style.display = (pendMay > 0 && typeof opts.onGuardadoSimular === 'function') ? 'inline-flex' : 'none';
                    }
                } catch (_) {
                    prevEl.innerHTML = '<span style="color:#94a3b8;">Vista previa no disponible.</span>';
                }
            }, 160);
        };

        const ejecutarGuardar = async (modoForzado, irASimular) => {
            if (estado.guardando) return;
            const payload = construirPayload(modoForzado);
            if (modoForzado === 'BULTO_PRIMARIO' && !payload.bunker_articulo_id) {
                avisar('warning', 'Atención', 'Seleccioná un bulto de referencia.');
                return;
            }
            if ((modoForzado === 'REPOSICION_PROVEEDOR' || modoForzado === 'MANUAL_DIRECCION') && !(payload.costo_kilo > 0)) {
                avisar('warning', 'Atención', 'Ingresá un costo por kilo mayor a $0.');
                return;
            }

            estado.guardando = true;
            try {
                const resp = await fetch(`/api/produccion/costos-grafo/ingredientes/${encodeURIComponent(ing.id)}/decidir-costo`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(payload)
                });
                const d = await resp.json();
                if (!resp.ok || !d.ok) throw new Error(d.error || 'No se pudo guardar el criterio.');
                overlay.remove();
                avisar('success', 'Criterio guardado', `Se registró la decisión para #${ing.id} ${ing.nombre}. Ningún precio comercial fue modificado.`);
                if (irASimular && typeof opts.onGuardadoSimular === 'function') {
                    await opts.onGuardadoSimular(d);
                } else if (typeof opts.onGuardado === 'function') {
                    await opts.onGuardado(d);
                }
            } catch (err) {
                estado.guardando = false;
                avisar('error', 'Error', err.message);
            }
        };

        renderModal();
    }

    function renderVistaCriteriosActivosHtml(criterios = [], opciones = {}) {
        const lista = Array.isArray(criterios) ? criterios : [];
        const filtro = String(opciones.filtro || 'TODOS').toUpperCase();
        const busqueda = String(opciones.busqueda || '').trim().toLowerCase();
        const expandidos = opciones.expandidos instanceof Set ? opciones.expandidos : new Set();
        const prefix = String(opciones.prefix || 'cci');

        const revCount = lista.filter(x => x.estado_salud === 'REVISAR').length;
        const vigCount = lista.length - revCount;

        const filtrados = lista.filter(x => {
            if (filtro === 'REVISAR' && x.estado_salud !== 'REVISAR') return false;
            if (filtro === 'VIGENTE' && x.estado_salud !== 'VIGENTE') return false;
            if (busqueda) {
                const txt = `${x.ingrediente_id} ${x.nombre || ''} ${x.origen_label || ''} ${x.bulto_primario_sku || ''}`.toLowerCase();
                const terms = busqueda.split(/\s+/).filter(Boolean);
                if (!terms.every(t => txt.includes(t))) return false;
            }
            return true;
        });

        const filasHtml = filtrados.length === 0
            ? `<tr><td colspan="4" style="text-align:center; padding:24px; color:#94a3b8;">No hay criterios para mostrar con este filtro.</td></tr>`
            : filtrados.map(item => {
                const exp = expandidos.has(Number(item.ingrediente_id));
                const esRev = item.estado_salud === 'REVISAR';
                const tooltipMotivo = esRev
                    ? item.motivos_revision.map(m => m.mensaje).join(' · ')
                    : 'Todo coincide con la decisión vigente';
                const plazoTxt = item.costo_fuente_revision_dias === 0
                    ? 'Sin vencimiento'
                    : (item.costo_fuente_revision_dias ? `Cada ${item.costo_fuente_revision_dias} días` : 'Automático');
                const bultosTxt = Array.isArray(item.bultos) && item.bultos.length > 0
                    ? item.bultos.map(b => `${esc(b.sku)}${b.es_primario ? ' ★' : ''}: $${fmtMoney(b.costo_kg)}/kg · ${b.stock_bultos > 0 ? `${b.stock_bultos} bultos` : 'Sin stock'}`).join('<br>')
                    : 'Sin bultos vinculados';
                return `
                    <tr class="cci-row-main">
                        <td>
                            <button type="button" data-${prefix}-toggle="${esc(item.ingrediente_id)}" style="background:none; border:none; color:#94a3b8; cursor:pointer; padding:0 4px 0 0; font-size:0.85rem;">${exp ? '▾' : '▸'}</button>
                            <strong style="color:#f8fafc;">#${esc(item.ingrediente_id)}</strong> ${esc(item.nombre)}
                            <div style="font-size:0.74rem; color:#94a3b8; padding-left:16px;">$${fmtMoney(item.costo_patron_actual)}/kg${item.skus_activos_count ? ` · ${item.skus_activos_count} SKUs activos` : ''}</div>
                        </td>
                        <td>
                            <div style="font-weight:600; color:#e2e8f0;">${esc(etiquetaFuente(item.costo_fuente_tipo))}</div>
                            <div style="font-size:0.74rem; color:#94a3b8;">${esc(item.origen_label || '—')}</div>
                        </td>
                        <td>
                            <span class="cci-badge-estado ${esRev ? 'revisar' : 'vigente'}" title="${esc(tooltipMotivo)}">
                                ${esRev ? '🟡 Revisar' : '🟢 Vigente'}
                            </span>
                            ${esRev && item.motivos_revision?.[0]?.etiqueta ? `<div style="font-size:0.71rem; color:#fde68a; margin-top:3px;">${esc(item.motivos_revision[0].etiqueta)}</div>` : ''}
                        </td>
                        <td style="text-align:right; white-space:nowrap;">
                            <button type="button" class="cci-btn" data-${prefix}-decidir="${esc(item.ingrediente_id)}" style="padding:5px 10px; font-size:0.77rem;">
                                ${esRev ? 'Revisar' : 'Cambiar'}
                            </button>
                        </td>
                    </tr>
                    ${exp ? `
                    <tr class="cci-row-exp">
                        <td colspan="4">
                            <div style="display:flex; gap:20px; flex-wrap:wrap; justify-content:space-between;">
                                <div style="flex:1; min-width:220px;">
                                    ${esRev ? `<div style="color:#fde68a; margin-bottom:6px;"><strong>Motivo:</strong> ${esc(tooltipMotivo)}</div>` : ''}
                                    ${item.costo_fuente_detalle ? `<div style="margin-bottom:5px;"><strong>Nota:</strong> ${esc(item.costo_fuente_detalle)}</div>` : ''}
                                    <div style="color:#94a3b8;">
                                        <strong>Última decisión:</strong> ${item.costo_fuente_actualizado_en ? `${fmtFechaCorta(item.costo_fuente_actualizado_en)} (${esc(item.costo_fuente_usuario || '—')})` : 'Aún sin decisión manual'}
                                        · <strong>Plazo:</strong> ${esc(plazoTxt)}
                                    </div>
                                </div>
                                <div style="min-width:220px;">
                                    <div style="font-weight:600; color:#cbd5e1; margin-bottom:3px;">Bultos vinculados</div>
                                    <div style="line-height:1.5; color:#94a3b8;">${bultosTxt}</div>
                                </div>
                            </div>
                            ${item.costo_fuente_tipo !== 'BULTO_PRIMARIO' || item.costo_fuente_actualizado_en ? `
                            <div style="margin-top:8px; display:flex; justify-content:flex-end; gap:8px;">
                                ${esRev ? `<button type="button" class="cci-btn cci-btn-ghost-amber" data-${prefix}-renovar="${esc(item.ingrediente_id)}" style="padding:4px 9px; font-size:0.75rem;">✓ Confirmar que sigue vigente</button>` : ''}
                                <button type="button" class="cci-btn" data-${prefix}-auto="${esc(item.ingrediente_id)}" style="padding:4px 9px; font-size:0.75rem;">↩ Volver a automático</button>
                            </div>` : ''}
                        </td>
                    </tr>` : ''}
                `;
            }).join('');

        return `
            <div style="display:flex; flex-direction:column; gap:10px;">
                <div style="display:flex; align-items:center; justify-content:space-between; gap:10px; flex-wrap:wrap;">
                    <div style="display:flex; gap:6px; flex-wrap:wrap;">
                        <button type="button" class="cci-filter-pill ${filtro === 'TODOS' ? 'active' : ''}" data-${prefix}-filtro="TODOS">Todos (${lista.length})</button>
                        <button type="button" class="cci-filter-pill ${filtro === 'REVISAR' ? 'active' : ''}" data-${prefix}-filtro="REVISAR">🟡 Revisar (${revCount})</button>
                        <button type="button" class="cci-filter-pill ${filtro === 'VIGENTE' ? 'active' : ''}" data-${prefix}-filtro="VIGENTE">🟢 Vigentes (${vigCount})</button>
                    </div>
                    <input type="text" class="cci-input" data-${prefix}-search value="${esc(opciones.busqueda || '')}" placeholder="Buscar ingrediente o SKU…" style="max-width:240px; padding:5px 10px; font-size:0.79rem;">
                </div>
                <div style="overflow-x:auto; border:1px solid #1e293b; border-radius:10px;">
                    <table class="cci-tabla">
                        <thead>
                            <tr>
                                <th>Ingrediente</th>
                                <th>Criterio actual</th>
                                <th>Estado</th>
                                <th style="text-align:right;">Acción</th>
                            </tr>
                        </thead>
                        <tbody>${filasHtml}</tbody>
                    </table>
                </div>
            </div>
        `;
    }

    async function ejecutarAccionRapidaCriterio(ingredienteId, modo, onDone) {
        try {
            const resp = await fetch(`/api/produccion/costos-grafo/ingredientes/${encodeURIComponent(ingredienteId)}/decidir-costo`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ modo })
            });
            const d = await resp.json();
            if (!resp.ok || !d.ok) throw new Error(d.error || 'No se pudo actualizar el criterio.');
            avisar('success', 'Actualizado', modo === 'VOLVER_AUTOMATICO'
                ? 'Volvió a seguir al bulto automático.'
                : 'Se renovó la vigencia de la decisión.');
            if (typeof onDone === 'function') await onDone(d);
        } catch (err) {
            avisar('error', 'Error', err.message);
        }
    }

    async function abrirModalCriteriosActivos(opts = {}) {
        inyectarEstilos();
        const prev = document.getElementById(MODAL_LISTA_ID);
        if (prev) prev.remove();

        const overlay = document.createElement('div');
        overlay.id = MODAL_LISTA_ID;
        overlay.className = 'cci-overlay';
        overlay.innerHTML = `
            <div class="cci-card cci-card-wide" role="dialog" aria-modal="true">
                <div class="cci-header">
                    <div>
                        <h3 class="cci-title">🧭 Criterios activos</h3>
                        <div class="cci-sub">Ingredientes multi-calibre o con decisión comercial explícita</div>
                    </div>
                    <button type="button" class="cci-close" data-ccil-close>×</button>
                </div>
                <div class="cci-body" data-ccil-body style="color:#94a3b8; font-size:0.85rem;">Cargando criterios…</div>
            </div>
        `;
        document.body.appendChild(overlay);
        overlay.addEventListener('click', (e) => {
            if (e.target === overlay) overlay.remove();
        });
        overlay.querySelector('[data-ccil-close]').addEventListener('click', () => overlay.remove());

        const state = {
            lista: [],
            filtro: opts.filtroInicial || 'TODOS',
            busqueda: '',
            expandidos: new Set()
        };

        const recargar = async () => {
            try {
                const resp = await fetch('/api/produccion/costos-grafo/criterios-activos');
                const data = await resp.json();
                if (!resp.ok || !data.ok) throw new Error(data.error || 'Error cargando criterios.');
                state.lista = data.criterios || [];
                pintar();
            } catch (err) {
                const body = overlay.querySelector('[data-ccil-body]');
                if (body) body.innerHTML = `<div style="color:#fca5a5;">${esc(err.message)}</div>`;
            }
        };

        const pintar = () => {
            const body = overlay.querySelector('[data-ccil-body]');
            if (!body) return;
            body.innerHTML = renderVistaCriteriosActivosHtml(state.lista, {
                filtro: state.filtro,
                busqueda: state.busqueda,
                expandidos: state.expandidos,
                prefix: 'ccil'
            });
            body.querySelectorAll('[data-ccil-filtro]').forEach(btn => {
                btn.addEventListener('click', () => {
                    state.filtro = btn.getAttribute('data-ccil-filtro');
                    pintar();
                });
            });
            const inp = body.querySelector('[data-ccil-search]');
            if (inp) {
                inp.addEventListener('input', () => {
                    state.busqueda = inp.value;
                    pintar();
                    const inp2 = body.querySelector('[data-ccil-search]');
                    if (inp2) {
                        inp2.focus();
                        inp2.setSelectionRange(inp2.value.length, inp2.value.length);
                    }
                });
            }
            body.querySelectorAll('[data-ccil-toggle]').forEach(btn => {
                btn.addEventListener('click', () => {
                    const id = Number(btn.getAttribute('data-ccil-toggle'));
                    if (state.expandidos.has(id)) state.expandidos.delete(id);
                    else state.expandidos.add(id);
                    pintar();
                });
            });
            body.querySelectorAll('[data-ccil-decidir]').forEach(btn => {
                btn.addEventListener('click', () => {
                    const id = Number(btn.getAttribute('data-ccil-decidir'));
                    abrirModalCriterioCostoIngrediente(id, {
                        onGuardado: async () => {
                            await recargar();
                            if (typeof opts.onCambio === 'function') await opts.onCambio();
                        }
                    });
                });
            });
            body.querySelectorAll('[data-ccil-renovar]').forEach(btn => {
                btn.addEventListener('click', () => {
                    const id = Number(btn.getAttribute('data-ccil-renovar'));
                    ejecutarAccionRapidaCriterio(id, 'RENOVAR_VIGENCIA', async () => {
                        await recargar();
                        if (typeof opts.onCambio === 'function') await opts.onCambio();
                    });
                });
            });
            body.querySelectorAll('[data-ccil-auto]').forEach(btn => {
                btn.addEventListener('click', () => {
                    const id = Number(btn.getAttribute('data-ccil-auto'));
                    ejecutarAccionRapidaCriterio(id, 'VOLVER_AUTOMATICO', async () => {
                        await recargar();
                        if (typeof opts.onCambio === 'function') await opts.onCambio();
                    });
                });
            });
        };

        await recargar();
    }

    window.abrirModalCriterioCostoIngrediente = abrirModalCriterioCostoIngrediente;
    window.renderVistaCriteriosActivosHtml = renderVistaCriteriosActivosHtml;
    window.ejecutarAccionRapidaCriterioIngrediente = ejecutarAccionRapidaCriterio;
    window.abrirModalCriteriosActivos = abrirModalCriteriosActivos;
})();
