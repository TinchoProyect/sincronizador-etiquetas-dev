(function () {
    'use strict';

    const API_BASE = (typeof window !== 'undefined' && window.LAMDA_RESOLVE_URL)
        ? window.LAMDA_RESOLVE_URL('http://localhost:3004/facturacion/capital-mercaderia')
        : 'http://localhost:3004/facturacion/capital-mercaderia';

    const BOLSILLOS_ORDEN = [
        'LDN1_COMPRA_DIRECTA',
        'LDN2_PRODUCCION_PROPIA',
        'INGREDIENTES_PLANTA',
        'WIP_EXTERNO_SATELITE',
        'EN_TRANSITO'
    ];

    const state = {
        vivo: null,
        bolsilloFiltro: 'TODOS_SANOS',
        busquedaVivo: '',
        ldn2Desplegado: false,
        saludDesplegado: false,
        fotos: [],
        fotoDetalle: null,
        bolsilloFotoFiltro: 'TODOS',
        busquedaFotoDetalle: ''
    };

    const moneyFmt = new Intl.NumberFormat('es-AR', {
        style: 'currency',
        currency: 'ARS',
        minimumFractionDigits: 2,
        maximumFractionDigits: 2
    });

    function fmtMoney(n) {
        return moneyFmt.format(Number(n) || 0);
    }

    function fmtSignedMoney(n) {
        const val = Number(n) || 0;
        if (val > 0) return '+' + fmtMoney(val);
        return fmtMoney(val);
    }

    function fmtNum(n, dec = 2) {
        return (Number(n) || 0).toLocaleString('es-AR', {
            minimumFractionDigits: dec,
            maximumFractionDigits: dec
        });
    }

    function fmtFechaHora(iso) {
        if (!iso) return '—';
        const d = new Date(iso);
        if (isNaN(d.getTime())) return String(iso);
        return d.toLocaleString('es-AR', {
            year: 'numeric',
            month: '2-digit',
            day: '2-digit',
            hour: '2-digit',
            minute: '2-digit'
        });
    }

    function esc(s) {
        return String(s === null || s === undefined ? '' : s)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function matchesTokens(searchRaw, ...fields) {
        const clean = String(searchRaw || '').trim().toLowerCase();
        if (!clean) return true;
        const tokens = clean.split(/\s+/).filter(Boolean);
        if (tokens.length === 0) return true;
        const haystack = fields.map((f) => String(f || '').toLowerCase()).join(' ');
        return tokens.every((t) => haystack.includes(t));
    }

    async function fetchJson(url, options) {
        const res = await fetch(url, options);
        const data = await res.json().catch(() => ({}));
        if (!res.ok || data.ok === false) {
            throw new Error(data.error || `Error HTTP ${res.status}`);
        }
        return data;
    }

    function obtenerEtiquetaSugerida(tipo) {
        const now = new Date();
        const yyyy = now.getFullYear();
        const mm = String(now.getMonth() + 1).padStart(2, '0');
        if (tipo === 'CIERRE_MENSUAL') {
            const mesNombre = now.toLocaleString('es-AR', { month: 'long' });
            const mesCap = mesNombre.charAt(0).toUpperCase() + mesNombre.slice(1);
            return `Cierre ${mesCap} ${yyyy}`;
        }
        return `${yyyy}-${mm}-${String(now.getDate()).padStart(2, '0')}`;
    }

    function renderKpisVivo(vivo) {
        const t = vivo.totales;
        document.getElementById('lbl-ultima-actualizacion').textContent =
            `Último cálculo vivo: ${fmtFechaHora(vivo.fecha_calculo)} · Base costo vigente s/IVA + IVA discriminado`;

        document.getElementById('kpi-neto').textContent = fmtMoney(t.neto_sin_iva);
        document.getElementById('kpi-neto-meta').textContent = `${t.items_count} ítems en 5 bolsillos sanos (0% doble conteo)`;

        document.getElementById('kpi-iva-total').textContent = fmtMoney(t.iva_total);
        document.getElementById('kpi-iva-meta').textContent = `10,5%: ${fmtMoney(t.iva_105)} · 21%: ${fmtMoney(t.iva_21)}`;

        document.getElementById('kpi-con-iva').textContent = fmtMoney(t.total_con_iva);
        document.getElementById('kpi-items-meta').textContent = `Incluye IVA contenido real por alícuota`;

        document.getElementById('kpi-kilos').textContent = `${fmtNum(t.kilos, 2)} kg`;
        document.getElementById('kpi-insumos-meta').textContent = `Envases / insumos: ${fmtNum(t.unidades_insumos, 0)} u.`;
    }

    function renderBolsillosVivo(vivo) {
        const grid = document.getElementById('bolsillos-grid');
        grid.innerHTML = '';

        for (const key of BOLSILLOS_ORDEN) {
            const b = vivo.bolsillos[key];
            if (!b) continue;
            const active = state.bolsilloFiltro === key ? 'active' : '';
            const volTxt = key === 'INGREDIENTES_PLANTA'
                ? `${fmtNum(b.kilos, 2)} kg · ${fmtNum(b.unidades_insumos, 0)} u.`
                : `${fmtNum(b.kilos, 2)} kg`;

            let extraHtml = '';
            if (key === 'LDN1_COMPRA_DIRECTA' && b.nota_reservas_sin_facturar) {
                const res = b.nota_reservas_sin_facturar;
                extraHtml = res.cantidad_pedidos > 0
                    ? `
                    <div class="bolsillo-extra">
                        <strong>Pendientes de armar s/facturar:</strong> ${res.cantidad_pedidos} ped. por
                        <strong>${fmtMoney(res.total_neto)}</strong> neto
                        <span style="color:#64748b;">(aún en estantería libre)</span>
                    </div>`
                    : `
                    <div class="bolsillo-extra">
                        <span style="color:#64748b;">Estantería libre (descuenta pedidos ya separados).</span>
                    </div>`;
            } else if (key === 'LDN2_PRODUCCION_PROPIA') {
                const lineas = Object.values(b.desglose_lineas || {});
                const rowsLineas = lineas
                    .map((l) => `<div style="display:flex; justify-content:space-between; margin-top:3px;"><span>${esc(l.nombre)} (${l.items_count})</span><strong>${fmtMoney(l.neto_sin_iva)}</strong></div>`)
                    .join('');
                extraHtml = `
                    <div class="bolsillo-extra">
                        <button type="button" class="btn-link-inline" data-action="toggle-ldn2">
                            ${state.ldn2Desplegado ? '▲ Ocultar desglose LDN 2..6' : `▼ Desglose por línea (${lineas.length})`}
                        </button>
                        <div style="display:${state.ldn2Desplegado ? 'block' : 'none'}; margin-top:4px;">${rowsLineas || 'Sin ítems'}</div>
                    </div>`;
            } else if (key === 'INGREDIENTES_PLANTA') {
                const mp = b.materia_prima || { neto_sin_iva: 0, kilos: 0 };
                const ins = b.insumos_envases || { neto_sin_iva: 0, unidades_insumos: 0 };
                extraHtml = `
                    <div class="bolsillo-extra">
                        <div style="display:flex; justify-content:space-between;"><span>MP (${fmtNum(mp.kilos, 1)} kg):</span><strong>${fmtMoney(mp.neto_sin_iva)}</strong></div>
                        <div style="display:flex; justify-content:space-between;"><span>Envases (${fmtNum(ins.unidades_insumos, 0)} u.):</span><strong>${fmtMoney(ins.neto_sin_iva)}</strong></div>
                    </div>`;
            } else if (key === 'WIP_EXTERNO_SATELITE') {
                const wip = b.wip_carros || { neto_sin_iva: 0, items_count: 0 };
                const sat = b.satelite_usuarios || { neto_sin_iva: 0, items_count: 0 };
                extraHtml = `
                    <div class="bolsillo-extra">
                        <div style="display:flex; justify-content:space-between;"><span>WIP Carros (${wip.items_count}):</span><strong>${fmtMoney(wip.neto_sin_iva)}</strong></div>
                        <div style="display:flex; justify-content:space-between;"><span>Satélite (${sat.items_count}):</span><strong>${fmtMoney(sat.neto_sin_iva)}</strong></div>
                    </div>`;
            } else if (key === 'EN_TRANSITO') {
                const facNod = b.facturado_o_nodos || { neto_sin_iva: 0, items_count: 0 };
                const sep = b.separado_sin_facturar || { neto_sin_iva: 0, items_count: 0 };
                extraHtml = `
                    <div class="bolsillo-extra">
                        <div style="display:flex; justify-content:space-between;"><span>Facturado / Nodos (${facNod.items_count}):</span><strong>${fmtMoney(facNod.neto_sin_iva)}</strong></div>
                        <div style="display:flex; justify-content:space-between;"><span>Separados s/facturar (${sep.items_count}):</span><strong>${fmtMoney(sep.neto_sin_iva)}</strong></div>
                    </div>`;
            }

            const card = document.createElement('div');
            card.className = `bolsillo-card ${active}`;
            card.dataset.bolsillo = key;
            card.innerHTML = `
                <div class="bolsillo-head">
                    <div class="bolsillo-title">${b.orden}. ${esc(b.nombre_corto)}</div>
                    <span class="bolsillo-pill">${b.items_count} ítems</span>
                </div>
                <div class="bolsillo-neto">${fmtMoney(b.neto_sin_iva)}</div>
                <div class="bolsillo-fiscal">
                    <span>c/IVA: <strong>${fmtMoney(b.total_con_iva)}</strong></span>
                    <span>IVA 10,5%: ${fmtMoney(b.iva_105)} · 21%: ${fmtMoney(b.iva_21)}</span>
                    <span>Volumen: ${esc(volTxt)}</span>
                </div>
                ${extraHtml}
            `;

            card.addEventListener('click', (e) => {
                if (e.target && e.target.dataset && e.target.dataset.action === 'toggle-ldn2') {
                    e.stopPropagation();
                    state.ldn2Desplegado = !state.ldn2Desplegado;
                    renderBolsillosVivo(state.vivo);
                    return;
                }
                state.bolsilloFiltro = state.bolsilloFiltro === key ? 'TODOS_SANOS' : key;
                document.getElementById('select-bolsillo').value = state.bolsilloFiltro;
                renderBolsillosVivo(state.vivo);
                renderApartadosVivo(state.vivo);
                renderTablaItemsVivo();
            });

            grid.appendChild(card);
        }
    }

    function resolveAppUrl(rawUrl) {
        if (!rawUrl) return '#';
        if (typeof window !== 'undefined' && typeof window.LAMDA_RESOLVE_URL === 'function') {
            return window.LAMDA_RESOLVE_URL(rawUrl);
        }
        return rawUrl;
    }

    function renderAlertasSaludGrupo(tituloGrupo, items, colorAcento, bgCard, borderCard) {
        if (!items || items.length === 0) return '';
        const cards = items.map((x) => {
            const titulo = x.titulo_humano || `${x.codigo || ''} ${x.descripcion || ''}`.trim();
            const expl = x.explicacion_humana || '';
            const linkHref = x.url_accion ? resolveAppUrl(x.url_accion) : '';
            const btnHtml = linkHref
                ? `<a href="${esc(linkHref)}" target="_blank" class="btn btn-sm" style="margin-top:6px; display:inline-flex; background:#fff; border-color:${borderCard}; color:${colorAcento};">${esc(x.label_accion || 'Abrir módulo')} ↗</a>`
                : '';
            return `
                <div style="background:${bgCard}; border:1px solid ${borderCard}; border-radius:8px; padding:8px 10px; margin-top:6px;">
                    <div style="font-weight:700; color:${colorAcento};">${esc(titulo)}</div>
                    ${expl ? `<div style="font-size:0.77rem; color:#334155; margin-top:3px;">${esc(expl)}</div>` : ''}
                    ${btnHtml}
                </div>`;
        }).join('');
        return `<div><strong style="color:${colorAcento};">${esc(tituloGrupo)} (${items.length})</strong>${cards}</div>`;
    }

    function renderApartadosVivo(vivo) {
        const m = vivo.mantenimiento;
        const cardMant = document.getElementById('card-mantenimiento');
        cardMant.classList.toggle('active', state.bolsilloFiltro === 'MANTENIMIENTO');
        document.getElementById('mant-items-pill').textContent = `${m.items_count} ítems`;
        document.getElementById('mant-neto').textContent = fmtMoney(m.neto_sin_iva);
        document.getElementById('mant-fiscal').textContent =
            `c/IVA: ${fmtMoney(m.total_con_iva)} · IVA 10,5%: ${fmtMoney(m.iva_105)} · 21%: ${fmtMoney(m.iva_21)} · ${fmtNum(m.kilos, 2)} kg`;

        const s = vivo.salud_contable;
        const badge = document.getElementById('badge-salud');
        badge.className = `badge-salud ${s.nivel}`;
        badge.textContent = `${s.nivel} · ${s.total_alertas} alerta(s)`;
        document.getElementById('salud-resumen-txt').textContent =
            `Sin costo: ${s.sin_costo.length} · Negativos: ${s.stocks_negativos.length} · Diferencia costo vs receta: ${s.desfasaje_receta.length}`;

        const detBox = document.getElementById('salud-detalle-box');
        detBox.style.display = state.saludDesplegado ? 'block' : 'none';
        if (s.total_alertas === 0) {
            detBox.innerHTML = '<div style="color:#15803d;">Todas las fichas activas tienen costo vigente, stock no negativo y recetas alineadas.</div>';
        } else {
            const bloques = [
                renderAlertasSaludGrupo('Stock con costo faltante ($0)', s.sin_costo, '#b91c1c', '#fef2f2', '#fecaca'),
                renderAlertasSaludGrupo('Faltantes / saldos negativos en sistema', s.stocks_negativos, '#9a3412', '#fff7ed', '#fed7aa'),
                renderAlertasSaludGrupo('Diferencia entre costo Búnker y receta (>25%)', s.desfasaje_receta, '#92400e', '#fffbeb', '#fde68a')
            ].filter(Boolean);
            detBox.innerHTML = bloques.join('<div style="margin-top:10px;"></div>');
        }
    }

    function obtenerItemsFiltradosVivo() {
        if (!state.vivo) return [];
        let pool = [];
        if (state.bolsilloFiltro === 'TODOS_SANOS') {
            for (const key of BOLSILLOS_ORDEN) {
                pool = pool.concat(state.vivo.items_por_bolsillo[key] || []);
            }
            pool.sort((a, b) => b.subtotal_neto - a.subtotal_neto);
        } else {
            pool = (state.vivo.items_por_bolsillo[state.bolsilloFiltro] || []).slice();
        }
        return pool.filter((it) => matchesTokens(state.busquedaVivo, it.codigo_o_id, it.descripcion, it.ldn_o_subtipo, it.bolsillo));
    }

    function renderTablaItemsVivo() {
        const items = obtenerItemsFiltradosVivo();
        const tbody = document.getElementById('tbody-items-vivo');
        document.getElementById('lbl-conteo-tabla').textContent = `${items.length} registro(s)`;

        if (items.length === 0) {
            tbody.innerHTML = '<tr><td colspan="9" style="text-align:center; padding:24px; color:var(--muted);">No hay ítems para el filtro actual.</td></tr>';
            return;
        }

        tbody.innerHTML = items.map((it) => {
            const stockTxt = it.unidad === 'kg'
                ? `${fmtNum(it.cantidad, 3)} kg`
                : `${fmtNum(it.cantidad, 2)} ${esc(it.unidad)}${it.kilos_equivalentes > 0 ? ` <span style="color:#64748b;font-size:0.75rem;">(${fmtNum(it.kilos_equivalentes, 2)} kg)</span>` : ''}`;
            return `
                <tr>
                    <td><strong>${esc(it.codigo_o_id)}</strong></td>
                    <td>${esc(it.descripcion)}</td>
                    <td><span class="tag-subtipo">${esc(it.ldn_o_subtipo || it.bolsillo)}</span></td>
                    <td class="num">${stockTxt}</td>
                    <td class="num">${fmtMoney(it.costo_unitario_neto)}</td>
                    <td class="num"><strong>${fmtMoney(it.subtotal_neto)}</strong></td>
                    <td class="num">${fmtMoney(it.subtotal_iva)} <span style="color:#64748b;font-size:0.74rem;">(${fmtNum(it.alicuota_iva, 1)}%)</span></td>
                    <td class="num">${fmtMoney(it.subtotal_con_iva)}</td>
                    <td class="num">${it.bolsillo === 'MANTENIMIENTO' ? '—' : `${fmtNum(it.porcentaje_total, 2)}%`}</td>
                </tr>
            `;
        }).join('');
    }

    async function cargarMonitorVivo() {
        const btn = document.getElementById('btn-actualizar-vivo');
        const banner = document.getElementById('banner-estado-vivo');
        btn.disabled = true;
        banner.style.display = 'none';
        try {
            const data = await fetchJson(`${API_BASE}/vivo`);
            state.vivo = data;
            renderKpisVivo(data);
            renderBolsillosVivo(data);
            renderApartadosVivo(data);
            renderTablaItemsVivo();
        } catch (err) {
            banner.style.display = 'block';
            banner.style.borderColor = '#fecaca';
            banner.style.background = '#fef2f2';
            banner.style.color = '#991b1b';
            banner.textContent = `Error al cargar Monitor Vivo: ${err.message}`;
        } finally {
            btn.disabled = false;
        }
    }

    function renderTablaFotos() {
        const tbody = document.getElementById('tbody-fotos');
        if (!state.fotos || state.fotos.length === 0) {
            tbody.innerHTML = '<tr><td colspan="12" style="text-align:center; padding:24px; color:var(--muted);">No hay fotos patrimoniales guardadas todavía. Usá "📸 Capturar Foto Patrimonial" para generar la primera.</td></tr>';
            return;
        }

        tbody.innerHTML = state.fotos.map((f) => {
            const ivaTotal = Number(f.total_iva_105 || 0) + Number(f.total_iva_21 || 0);
            const usdCol = f.cotizacion_usd_referencia
                ? `${fmtNum(f.cotizacion_usd_referencia, 2)}<div style="font-size:0.74rem; color:#475569;">USD ${fmtNum(f.total_usd_neto, 2)}</div>`
                : '<span style="color:#94a3b8;">—</span>';

            let deltaNetoCol = '<span class="delta-neu">Base inicial</span>';
            if (f.delta_neto !== null && f.delta_neto !== undefined) {
                const cls = f.delta_neto > 0 ? 'delta-pos' : (f.delta_neto < 0 ? 'delta-neg' : 'delta-neu');
                const pctTxt = f.delta_neto_pct !== null ? ` (${f.delta_neto_pct > 0 ? '+' : ''}${fmtNum(f.delta_neto_pct, 2)}%)` : '';
                deltaNetoCol = `<span class="${cls}">${fmtSignedMoney(f.delta_neto)}${pctTxt}</span>`;
            }

            let deltaKgCol = '<span class="delta-neu">—</span>';
            if (f.delta_kilos !== null && f.delta_kilos !== undefined) {
                const clsKg = f.delta_kilos > 0 ? 'delta-pos' : (f.delta_kilos < 0 ? 'delta-neg' : 'delta-neu');
                deltaKgCol = `<span class="${clsKg}">${f.delta_kilos > 0 ? '+' : ''}${fmtNum(f.delta_kilos, 2)} kg</span>`;
            }

            return `
                <tr>
                    <td>#${f.id}</td>
                    <td>${fmtFechaHora(f.fecha_captura)}</td>
                    <td><strong>${esc(f.periodo_etiqueta)}</strong>${f.nota ? `<div style="font-size:0.74rem; color:#64748b;">${esc(f.nota)}</div>` : ''}</td>
                    <td><span class="tag-subtipo">${esc(f.tipo_captura)}</span></td>
                    <td class="num"><strong>${fmtMoney(f.total_neto_sin_iva)}</strong></td>
                    <td class="num">${fmtMoney(ivaTotal)}</td>
                    <td class="num">${fmtMoney(f.total_con_iva)}</td>
                    <td class="num">${fmtNum(f.total_kilos, 2)} kg</td>
                    <td class="num">${usdCol}</td>
                    <td class="num">${deltaNetoCol}</td>
                    <td class="num">${deltaKgCol}</td>
                    <td style="white-space:nowrap;">
                        <button type="button" class="btn btn-sm" data-ver-foto="${f.id}">👁️ Ver</button>
                        <a class="btn btn-sm" href="${API_BASE}/fotos/${f.id}/csv">⬇️ CSV</a>
                    </td>
                </tr>
            `;
        }).join('');

        tbody.querySelectorAll('[data-ver-foto]').forEach((btn) => {
            btn.addEventListener('click', () => cargarDetalleFoto(btn.dataset.verFoto));
        });
    }

    async function cargarFotos() {
        try {
            const data = await fetchJson(`${API_BASE}/fotos`);
            state.fotos = data.fotos || [];
            renderTablaFotos();
        } catch (err) {
            document.getElementById('tbody-fotos').innerHTML =
                `<tr><td colspan="12" style="color:#b91c1c; padding:18px;">Error cargando fotos: ${esc(err.message)}</td></tr>`;
        }
    }

    function renderDetalleFoto() {
        const foto = state.fotoDetalle;
        const panel = document.getElementById('panel-detalle-foto');
        if (!foto) {
            panel.style.display = 'none';
            return;
        }
        panel.style.display = 'block';
        const cab = foto.cabecera;
        document.getElementById('detalle-foto-titulo').textContent = `Foto #${cab.id} — ${cab.periodo_etiqueta} (${cab.tipo_captura})`;
        document.getElementById('detalle-foto-sub').textContent =
            `Capturada el ${fmtFechaHora(cab.fecha_captura)} por ${cab.creado_por || 'Sistema'} · Neto: ${fmtMoney(cab.total_neto_sin_iva)} · Total c/IVA: ${fmtMoney(cab.total_con_iva)}`;
        document.getElementById('btn-descargar-csv-detalle').href = `${API_BASE}/fotos/${cab.id}/csv`;

        const resumenJson = (cab.resumen_bolsillos_json && cab.resumen_bolsillos_json.bolsillos) || {};
        const grid = document.getElementById('detalle-foto-bolsillos');
        grid.innerHTML = BOLSILLOS_ORDEN.map((key) => {
            const b = resumenJson[key];
            if (!b) return '';
            return `
                <div class="bolsillo-card" style="cursor:default;">
                    <div class="bolsillo-head">
                        <div class="bolsillo-title">${b.orden || ''}. ${esc(b.nombre_corto || key)}</div>
                        <span class="bolsillo-pill">${b.items_count || 0}</span>
                    </div>
                    <div class="bolsillo-neto">${fmtMoney(b.neto_sin_iva)}</div>
                    <div class="bolsillo-fiscal">
                        <span>c/IVA: ${fmtMoney(b.total_con_iva)}</span>
                        <span>${fmtNum(b.kilos, 2)} kg</span>
                    </div>
                </div>`;
        }).join('');

        const detalles = (foto.detalles || []).filter((d) => {
            if (state.bolsilloFotoFiltro !== 'TODOS' && d.bolsillo !== state.bolsilloFotoFiltro) return false;
            return matchesTokens(state.busquedaFotoDetalle, d.codigo_o_id, d.descripcion, d.ldn_o_subtipo, d.bolsillo);
        });
        document.getElementById('lbl-conteo-foto-detalle').textContent = `${detalles.length} ítem(s)`;

        const tbody = document.getElementById('tbody-foto-detalle');
        tbody.innerHTML = detalles.map((d) => `
            <tr>
                <td><span class="tag-subtipo">${esc(d.bolsillo)}</span></td>
                <td><strong>${esc(d.codigo_o_id)}</strong></td>
                <td>${esc(d.descripcion)}</td>
                <td>${esc(d.ldn_o_subtipo || '')}</td>
                <td class="num">${fmtNum(d.cantidad, 3)} ${esc(d.unidad)}</td>
                <td class="num">${fmtNum(d.kilos_equivalentes, 2)} kg</td>
                <td class="num">${fmtMoney(d.costo_unitario_neto)}</td>
                <td class="num"><strong>${fmtMoney(d.subtotal_neto)}</strong></td>
                <td class="num">${fmtMoney(d.subtotal_iva)} (${fmtNum(d.alicuota_iva, 1)}%)</td>
                <td class="num">${fmtMoney(d.subtotal_con_iva)}</td>
            </tr>
        `).join('') || '<tr><td colspan="10" style="text-align:center; padding:18px; color:var(--muted);">Sin ítems para este filtro.</td></tr>';
    }

    async function cargarDetalleFoto(id) {
        try {
            const data = await fetchJson(`${API_BASE}/fotos/${id}`);
            state.fotoDetalle = data;
            state.bolsilloFotoFiltro = 'TODOS';
            state.busquedaFotoDetalle = '';
            document.getElementById('select-bolsillo-foto').value = 'TODOS';
            document.getElementById('input-buscar-foto-detalle').value = '';
            renderDetalleFoto();
            document.getElementById('panel-detalle-foto').scrollIntoView({ behavior: 'smooth', block: 'start' });
        } catch (err) {
            alert(`No se pudo cargar la foto #${id}: ${err.message}`);
        }
    }

    function abrirModalFoto() {
        const tipoSel = document.getElementById('inp-tipo-captura');
        const perInp = document.getElementById('inp-periodo-etiqueta');
        document.getElementById('modal-foto-error').style.display = 'none';
        perInp.value = obtenerEtiquetaSugerida(tipoSel.value);
        document.getElementById('modal-foto').classList.add('open');
        perInp.focus();
    }

    function cerrarModalFoto() {
        document.getElementById('modal-foto').classList.remove('open');
    }

    function cambiarTab(tabName) {
        document.querySelectorAll('.tab-btn').forEach((b) => b.classList.toggle('active', b.dataset.tab === tabName));
        document.getElementById('tab-vivo').style.display = tabName === 'vivo' ? 'block' : 'none';
        document.getElementById('tab-fotos').style.display = tabName === 'fotos' ? 'block' : 'none';
        if (tabName === 'fotos') {
            cargarFotos();
        }
    }

    document.addEventListener('DOMContentLoaded', () => {
        const btnVolver = document.getElementById('btn-volver-gestiones');
        if (btnVolver && window.LAMDA_RESOLVE_URL) {
            btnVolver.href = window.LAMDA_RESOLVE_URL('http://localhost:3000/');
        }
        const linkMant = document.getElementById('link-gestor-mantenimiento');
        if (linkMant) {
            linkMant.href = resolveAppUrl('http://localhost:3002/pages/gestion-mantenimiento.html');
            linkMant.addEventListener('click', (e) => e.stopPropagation());
        }

        document.querySelectorAll('.tab-btn').forEach((b) => {
            b.addEventListener('click', () => cambiarTab(b.dataset.tab));
        });

        document.getElementById('btn-actualizar-vivo').addEventListener('click', cargarMonitorVivo);
        document.getElementById('btn-refrescar-fotos').addEventListener('click', cargarFotos);

        document.getElementById('select-bolsillo').addEventListener('change', (e) => {
            state.bolsilloFiltro = e.target.value;
            if (state.vivo) {
                renderBolsillosVivo(state.vivo);
                renderApartadosVivo(state.vivo);
                renderTablaItemsVivo();
            }
        });

        document.getElementById('input-buscar-items').addEventListener('input', (e) => {
            state.busquedaVivo = e.target.value || '';
            renderTablaItemsVivo();
        });

        document.getElementById('card-mantenimiento').addEventListener('click', () => {
            state.bolsilloFiltro = state.bolsilloFiltro === 'MANTENIMIENTO' ? 'TODOS_SANOS' : 'MANTENIMIENTO';
            document.getElementById('select-bolsillo').value = state.bolsilloFiltro;
            if (state.vivo) {
                renderBolsillosVivo(state.vivo);
                renderApartadosVivo(state.vivo);
                renderTablaItemsVivo();
            }
        });

        document.getElementById('btn-toggle-salud').addEventListener('click', () => {
            state.saludDesplegado = !state.saludDesplegado;
            if (state.vivo) renderApartadosVivo(state.vivo);
        });

        document.getElementById('select-bolsillo-foto').addEventListener('change', (e) => {
            state.bolsilloFotoFiltro = e.target.value;
            renderDetalleFoto();
        });

        document.getElementById('input-buscar-foto-detalle').addEventListener('input', (e) => {
            state.busquedaFotoDetalle = e.target.value || '';
            renderDetalleFoto();
        });

        document.getElementById('btn-cerrar-detalle-foto').addEventListener('click', () => {
            state.fotoDetalle = null;
            renderDetalleFoto();
        });

        document.getElementById('btn-abrir-modal-foto').addEventListener('click', abrirModalFoto);
        document.getElementById('btn-cerrar-modal-foto').addEventListener('click', cerrarModalFoto);
        document.getElementById('btn-cancelar-modal-foto').addEventListener('click', cerrarModalFoto);

        document.getElementById('inp-tipo-captura').addEventListener('change', (e) => {
            document.getElementById('inp-periodo-etiqueta').value = obtenerEtiquetaSugerida(e.target.value);
        });

        document.getElementById('form-capturar-foto').addEventListener('submit', async (e) => {
            e.preventDefault();
            const errBox = document.getElementById('modal-foto-error');
            const submitBtn = document.getElementById('btn-confirmar-modal-foto');
            errBox.style.display = 'none';
            submitBtn.disabled = true;

            try {
                const payload = {
                    tipo_captura: document.getElementById('inp-tipo-captura').value,
                    periodo_etiqueta: document.getElementById('inp-periodo-etiqueta').value,
                    cotizacion_usd_referencia: document.getElementById('inp-cotizacion-usd').value || null,
                    creado_por: document.getElementById('inp-creado-por').value,
                    nota: document.getElementById('inp-nota-foto').value
                };
                const res = await fetchJson(`${API_BASE}/fotos`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(payload)
                });
                cerrarModalFoto();
                cambiarTab('fotos');
                if (res.cabecera && res.cabecera.id) {
                    await cargarDetalleFoto(res.cabecera.id);
                }
            } catch (err) {
                errBox.textContent = err.message;
                errBox.style.display = 'block';
            } finally {
                submitBtn.disabled = false;
            }
        });

        cargarMonitorVivo();
    });
})();
