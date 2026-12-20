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
        acordeones: {
            disponibilidades: false,
            clientes: false,
            mercaderia: false,
            pasivos: false
        },
        busquedaClientesCxc: '',
        busquedaProveedoresPasivo: '',
        clientesAFavorDesplegado: false,
        bolsilloFiltro: 'TODOS_SANOS',
        busquedaVivo: '',
        ldn2Desplegado: false,
        saludDesplegado: false,
        fotos: [],
        fotoDetalle: null,
        bloqueFotoFiltro: 'TODOS',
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

    function fmtFechaCorta(iso) {
        if (!iso) return '—';
        const d = new Date(iso);
        if (isNaN(d.getTime())) return String(iso);
        return d.toLocaleDateString('es-AR', {
            year: 'numeric',
            month: '2-digit',
            day: '2-digit'
        });
    }

    function renderResumenPatrimonial(vivo) {
        const rp = vivo.resumen_patrimonial || {};
        const totalPat = rp.total_activos_patrimonial !== undefined ? rp.total_activos_patrimonial : (vivo.totales?.neto_sin_iva || 0);
        const totalFin = rp.total_activos_financiero !== undefined ? rp.total_activos_financiero : (vivo.totales?.total_con_iva || 0);
        const ivaMerc = rp.total_mercaderia_iva !== undefined ? rp.total_mercaderia_iva : (vivo.totales?.iva_total || 0);

        document.getElementById('lbl-ultima-actualizacion').textContent =
            `Activos, Pasivos y Evolución Patrimonial · Último cálculo vivo: ${fmtFechaHora(vivo.fecha_calculo)}`;

        document.getElementById('kpi-total-activos-pat').textContent = fmtMoney(totalPat);
        document.getElementById('kpi-total-activos-fin').textContent = `Vista Financiera (c/Mercadería c/IVA): ${fmtMoney(totalFin)}`;
        document.getElementById('kpi-activos-nota').textContent =
            `Banco y Clientes son valores nominales; Mercadería discrimina ${fmtMoney(ivaMerc)} de IVA crédito.`;

        const pas = vivo.pasivos || {};
        const provMot = pas.proveedores_motorhome || {};
        const antCli = pas.anticipos_clientes || {};
        const pasTiendas = pas.tiendas_nodos || {};
        const totalPas = rp.total_pasivos !== undefined ? Number(rp.total_pasivos) : Number(pas.total || 0);
        const esLive = pas.estado_fuente === 'MOTORHOME_LIVE';

        document.getElementById('kpi-total-pasivos').textContent = fmtMoney(totalPas);
        const provTxt = esLive
            ? fmtMoney(provMot.pasivo_proveedores_deudor || 0)
            : 'SIN CONEXIÓN';
        document.getElementById('kpi-pasivos-desglose').textContent =
            `Proveedores: ${provTxt} · Anticipos clientes: ${fmtMoney(antCli.total || 0)} · Tiendas/Nodos: ${fmtMoney(pasTiendas.total || 0)} (Com.: ${fmtMoney(pasTiendas.comisiones_pendientes || 0)} + Cust.: ${fmtMoney(pasTiendas.custodia_vecinos || 0)})`;

        const badgeKpi = document.getElementById('badge-pasivos-fuente-kpi');
        if (badgeKpi) {
            badgeKpi.className = `badge-motorhome ${esLive ? 'live' : 'offline'}`;
            badgeKpi.textContent = esLive ? 'MOTORHOME LIVE' : 'SIN CONEXIÓN';
        }

        const patNetoPat = rp.patrimonio_neto_patrimonial !== undefined
            ? Number(rp.patrimonio_neto_patrimonial)
            : (Number(totalPat) - totalPas);
        const patNetoFin = rp.patrimonio_neto_financiero !== undefined
            ? Number(rp.patrimonio_neto_financiero)
            : (Number(totalFin) - totalPas);

        document.getElementById('kpi-patrimonio-neto-pat').textContent = fmtMoney(patNetoPat);
        document.getElementById('kpi-patrimonio-neto-fin').textContent = `Vista Financiera (c/Mercadería c/IVA): ${fmtMoney(patNetoFin)}`;
        const cardPat = document.getElementById('card-patrimonio-neto');
        if (cardPat) {
            cardPat.classList.toggle('negativo', patNetoPat < 0);
        }
    }

    function syncAcordeonDom(key) {
        const idMap = {
            disponibilidades: 'acc-disponibilidades',
            clientes: 'acc-clientes',
            mercaderia: 'acc-mercaderia',
            pasivos: 'acc-pasivos'
        };
        const card = document.getElementById(idMap[key]);
        if (!card) return;
        const isOpen = Boolean(state.acordeones[key]);
        card.classList.toggle('open', isOpen);
        const btn = card.querySelector('.acordeon-head');
        if (btn) btn.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
    }

    function renderDisponibilidades(vivo) {
        const disp = vivo.disponibilidades || { total: 0, bancos: { total: 0, items: [] }, cheques_cartera: { total: 0, cantidad: 0, items: [] } };
        const bancos = disp.bancos || { total: 0, items: [] };
        const cheques = disp.cheques_cartera || { total: 0, cantidad: 0, items: [] };

        document.getElementById('acc-disp-total').textContent = fmtMoney(disp.total);
        const fechaIngesta = bancos.ultima_ingesta_creado_en || bancos.ultima_ingesta_fecha;
        document.getElementById('pill-ultima-ingesta-banco').textContent =
            `Últ. ingesta Galicia: ${fechaIngesta ? fmtFechaCorta(fechaIngesta) : 'Sin extractos'}`;
        document.getElementById('lbl-cheques-resumen').textContent =
            `Cheques en cartera (${cheques.cantidad || 0}): ${fmtMoney(cheques.total || 0)}`;

        const listaBancosEl = document.getElementById('lista-cuentas-banco');
        const bancosItems = bancos.items || [];
        if (bancosItems.length === 0) {
            listaBancosEl.innerHTML = '<div style="color:var(--muted);">No hay cuentas bancarias activas registradas.</div>';
        } else {
            listaBancosEl.innerHTML = bancosItems.map((b) => `
                <div style="display:flex; justify-content:space-between; align-items:flex-start; gap:10px; padding:8px 10px; background:#fff; border:1px solid var(--border); border-radius:8px; margin-bottom:6px;">
                    <div>
                        <div style="font-weight:700;">${esc(b.banco)}</div>
                        <div style="font-size:0.76rem; color:var(--muted);">
                            ${esc(b.tipo_cuenta || 'Cuenta')} · Nro ${esc(b.numero_cuenta || '—')}${b.alias ? ` · Alias: ${esc(b.alias)}` : ''}
                        </div>
                        <div style="font-size:0.74rem; color:#475569; margin-top:2px;">
                            Última ingesta: ${fmtFechaHora(b.ultima_ingesta_creado_en || b.actualizado_en)}
                        </div>
                    </div>
                    <div style="font-weight:800; font-size:1rem; white-space:nowrap;">${fmtMoney(b.saldo)}</div>
                </div>
            `).join('');
        }

        const listaChequesEl = document.getElementById('lista-cheques-cartera');
        const chItems = cheques.items || [];
        if (chItems.length === 0) {
            const notaOrigen = cheques.origen === 'SIN_CONFIGURACION' || cheques.origen === 'NO_DISPONIBLE'
                ? ' (consulta externa sin conexión en este entorno)'
                : '';
            listaChequesEl.innerHTML = `
                <div style="display:flex; justify-content:space-between; align-items:center; padding:8px 10px; background:#fff; border:1px solid var(--border); border-radius:8px;">
                    <span style="color:var(--muted);">0 cheques / echeqs disponibles en cartera${esc(notaOrigen)}.</span>
                    <strong>${fmtMoney(0)}</strong>
                </div>`;
        } else {
            listaChequesEl.innerHTML = chItems.map((ch) => `
                <div style="display:flex; justify-content:space-between; align-items:center; gap:10px; padding:7px 10px; background:#fff; border:1px solid var(--border); border-radius:8px; margin-bottom:6px;">
                    <div>
                        <div style="font-weight:700;">Ch. #${esc(ch.numero_cheque)} · ${esc(ch.librador_razon_social || 'Tercero')}</div>
                        <div style="font-size:0.75rem; color:var(--muted);">${esc(ch.banco_emisor || '')} · Pago: ${fmtFechaCorta(ch.fecha_pago)}${ch.cliente_nombre ? ` · ${esc(ch.cliente_nombre)}` : ''}</div>
                    </div>
                    <div style="font-weight:700; white-space:nowrap;">${fmtMoney(ch.importe)}</div>
                </div>
            `).join('');
        }
    }

    function renderClientesCxc(vivo) {
        const cxc = vivo.cuentas_por_cobrar || { total_deudores: 0, cantidad_deudores: 0, total_saldos_a_favor: 0, cantidad_saldos_a_favor: 0, neto_algebraico: 0, clientes_deudores: [], clientes_a_favor: [] };
        document.getElementById('acc-cli-total').textContent = fmtMoney(cxc.total_deudores);
        document.getElementById('pill-clientes-abiertos').textContent = `${cxc.cantidad_deudores || 0} clientes con saldo`;

        const lblAFavorHeader = document.getElementById('lbl-clientes-a-favor-resumen');
        const notaAFavor = document.getElementById('nota-clientes-a-favor');
        const btnAFavor = document.getElementById('btn-toggle-a-favor');
        const boxAFavor = document.getElementById('box-clientes-a-favor');

        if ((cxc.cantidad_saldos_a_favor || 0) > 0) {
            lblAFavorHeader.textContent = `Saldos a favor aparte: ${fmtMoney(cxc.total_saldos_a_favor)} (${cxc.cantidad_saldos_a_favor})`;
            notaAFavor.textContent = `Saldos a favor (anticipos en ${cxc.cantidad_saldos_a_favor} cliente/s): -${fmtMoney(cxc.total_saldos_a_favor)} · Neto algebraico: ${fmtMoney(cxc.neto_algebraico)}.`;
            btnAFavor.style.display = 'inline';
            btnAFavor.textContent = state.clientesAFavorDesplegado ? 'Ocultar saldos a favor' : 'Ver saldos a favor';
            boxAFavor.style.display = state.clientesAFavorDesplegado ? 'block' : 'none';
            boxAFavor.innerHTML = `<strong>Clientes con saldo a favor (no restados del activo deudor):</strong> ` +
                (cxc.clientes_a_favor || []).map((f) => `${esc(f.codigo_bunker_cliente)} ${esc(f.cliente_nombre)} (${fmtMoney(f.saldo)})`).join(' · ');
        } else {
            lblAFavorHeader.textContent = '';
            notaAFavor.textContent = 'Sin saldos a favor pendientes de compensar.';
            btnAFavor.style.display = 'none';
            boxAFavor.style.display = 'none';
        }

        const deudores = (cxc.clientes_deudores || []).filter((d) =>
            matchesTokens(state.busquedaClientesCxc, d.codigo_bunker_cliente, d.cliente_nombre, d.razon_social)
        );
        const tbody = document.getElementById('tbody-clientes-cxc');
        if (deudores.length === 0) {
            tbody.innerHTML = '<tr><td colspan="5" style="text-align:center; padding:18px; color:var(--muted);">No hay clientes con saldo pendiente para el filtro actual.</td></tr>';
            return;
        }
        tbody.innerHTML = deudores.map((d, idx) => `
            <tr>
                <td>${idx + 1}</td>
                <td><strong>${esc(d.codigo_bunker_cliente)}</strong></td>
                <td>${esc(d.cliente_nombre)}${d.razon_social && d.razon_social !== d.cliente_nombre ? ` <span style="color:var(--muted); font-size:0.75rem;">(${esc(d.razon_social)})</span>` : ''}</td>
                <td class="num"><strong>${fmtMoney(d.saldo)}</strong></td>
                <td class="num">${fmtNum(d.porcentaje_cartera, 2)}%</td>
            </tr>
        `).join('');
    }

    function renderKpisVivo(vivo) {
        const t = vivo.totales;
        const s = vivo.salud_contable || {};
        const totalAvisos = Number(s.total_alertas || 0);

        document.getElementById('acc-merc-total').textContent = fmtMoney(t.neto_sin_iva);
        document.getElementById('acc-merc-resumen').textContent =
            `${fmtMoney(t.neto_sin_iva)} Neto s/IVA · ${fmtMoney(t.total_con_iva)} c/IVA · ${fmtNum(t.kilos, 2)} kg`;
        const badgeCompacto = document.getElementById('badge-salud-compacto');
        badgeCompacto.className = `badge-salud ${s.nivel || 'OK'}`;
        badgeCompacto.textContent = totalAvisos === 0 ? 'Todo en orden' : `${totalAvisos} ${totalAvisos === 1 ? 'aviso' : 'avisos'}`;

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

    function renderApartadosVivo(vivo) {
        const m = vivo.mantenimiento;
        const cardMant = document.getElementById('card-mantenimiento');
        cardMant.classList.toggle('active', state.bolsilloFiltro === 'MANTENIMIENTO');
        document.getElementById('mant-items-pill').textContent = `${m.items_count} ítems`;
        document.getElementById('mant-neto').textContent = fmtMoney(m.neto_sin_iva);
        document.getElementById('mant-fiscal').textContent =
            `c/IVA: ${fmtMoney(m.total_con_iva)} · IVA 10,5%: ${fmtMoney(m.iva_105)} · 21%: ${fmtMoney(m.iva_21)} · ${fmtNum(m.kilos, 2)} kg`;

        const s = vivo.salud_contable || {};
        const avisos = Array.isArray(s.avisos_numerados) && s.avisos_numerados.length > 0
            ? s.avisos_numerados
            : [
                ...(s.sin_costo || []),
                ...(s.stocks_negativos || []),
                ...(s.desfasaje_receta || [])
            ].map((x, idx) => ({
                numero: idx + 1,
                texto: x.titulo_humano || `${x.codigo || ''} ${x.descripcion || ''}`.trim(),
                url_accion: x.url_accion,
                label_accion: x.label_accion
            }));

        const totalAvisos = avisos.length;
        const badge = document.getElementById('badge-salud');
        badge.className = `badge-salud ${s.nivel || 'OK'}`;
        if (totalAvisos === 0) {
            badge.textContent = 'Todo en orden';
            document.getElementById('salud-resumen-txt').textContent = 'Sin avisos pendientes en depósito ni costos.';
        } else {
            badge.textContent = `${totalAvisos} ${totalAvisos === 1 ? 'aviso' : 'avisos'} para revisar`;
            document.getElementById('salud-resumen-txt').textContent = `Hay ${totalAvisos} punto${totalAvisos === 1 ? '' : 's'} para revisar en depósito o costos.`;
        }

        const detBox = document.getElementById('salud-detalle-box');
        detBox.style.display = state.saludDesplegado ? 'block' : 'none';
        if (totalAvisos === 0) {
            detBox.innerHTML = '<div style="color:#15803d;">Todo está al día: los costos están actualizados y no hay saldos por corregir.</div>';
        } else {
            detBox.innerHTML = avisos.map((av) => {
                const href = av.url_accion ? resolveAppUrl(av.url_accion) : '';
                const btn = href
                    ? `<a href="${esc(href)}" target="_blank" rel="noopener" class="btn btn-sm" style="white-space:nowrap; flex-shrink:0;">${esc(av.label_accion || 'Abrir')}</a>`
                    : '';
                return `
                    <div style="display:flex; justify-content:space-between; align-items:center; gap:12px; padding:8px 10px; border:1px solid var(--border); border-radius:8px; background:#fff; margin-top:6px;">
                        <div style="font-size:0.82rem; color:var(--text); line-height:1.4;"><strong>${av.numero}.</strong> ${esc(av.texto)}</div>
                        ${btn}
                    </div>`;
            }).join('');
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

    function renderPasivos(vivo) {
        const pas = vivo.pasivos || {};
        const provMot = pas.proveedores_motorhome || {};
        const antCli = pas.anticipos_clientes || { total: 0, cantidad: 0, items: [] };
        const esLive = pas.estado_fuente === 'MOTORHOME_LIVE';

        document.getElementById('acc-pasivos-total').textContent = fmtMoney(pas.total || 0);

        const badgeEstado = document.getElementById('badge-motorhome-estado');
        badgeEstado.className = `badge-motorhome ${esLive ? 'live' : 'offline'}`;
        badgeEstado.textContent = esLive ? 'MOTORHOME LIVE' : 'SIN CONEXIÓN';

        const cantProv = Number(provMot.cantidad_deudores || (provMot.proveedores_deudores || []).length || 0);
        document.getElementById('pill-pasivo-proveedores').textContent = esLive
            ? `Proveedores: ${fmtMoney(provMot.pasivo_proveedores_deudor || 0)} · ${cantProv} con saldo`
            : 'Proveedores: SIN CONEXIÓN';
        document.getElementById('pill-pasivo-anticipos').textContent =
            `Anticipos clientes: ${fmtMoney(antCli.total || 0)} · ${antCli.cantidad || 0}`;
        const pasTiendas = pas.tiendas_nodos || { total: 0, comisiones_pendientes: 0, custodia_vecinos: 0, cantidad: 0, items: [] };
        const pillTiendas = document.getElementById('pill-pasivo-tiendas');
        if (pillTiendas) {
            pillTiendas.textContent = `Tiendas / Nodos: ${fmtMoney(pasTiendas.total || 0)} · ${pasTiendas.cantidad || 0}`;
        }

        const lblFavorProv = document.getElementById('lbl-pasivo-favor-prov');
        const saldoAFavorProv = Number(provMot.saldos_a_favor_proveedores || 0);
        if (esLive && saldoAFavorProv > 0.01) {
            lblFavorProv.style.display = 'inline';
            lblFavorProv.textContent = `Anticipos a prov.: ${fmtMoney(saldoAFavorProv)} · Deuda neta UI: ${fmtMoney(provMot.deuda_neta_ui || 0)}`;
        } else {
            lblFavorProv.style.display = 'none';
            lblFavorProv.textContent = '';
        }

        const bannerOffline = document.getElementById('banner-motorhome-offline');
        if (!esLive) {
            bannerOffline.style.display = 'block';
            bannerOffline.textContent = `⚠️ Motorhome (Supabase Proveedores) figura SIN CONEXIÓN: ${provMot.motivo_error || 'No se pudo obtener respuesta en vivo'}. El subtotal actual contempla solo Anticipos de Clientes Búnker.`;
        } else {
            bannerOffline.style.display = 'none';
            bannerOffline.textContent = '';
        }

        const metaEl = document.getElementById('lbl-motorhome-meta');
        if (esLive) {
            const favorTxt = saldoAFavorProv > 0.01
                ? ` · Saldos a favor en proveedores: ${fmtMoney(saldoAFavorProv)} (Deuda neta UI: ${fmtMoney(provMot.deuda_neta_ui || 0)})`
                : ` · Deuda neta UI: ${fmtMoney(provMot.deuda_neta_ui || 0)}`;
            metaEl.textContent = `100% ARS · ${provMot.filas_leidas || 0} mov. leídos en ${provMot.latencia_ms || 0} ms · E-cheqs endosados ya descontados${favorTxt}`;
        } else {
            metaEl.textContent = 'Sin respuesta en vivo desde Motorhome. Reintentá con 🔄 Actualizar.';
        }

        const provFiltrados = (provMot.proveedores_deudores || []).filter((p) =>
            matchesTokens(state.busquedaProveedoresPasivo, p.nombre, p.razon_social, p.cuit, p.categoria)
        );
        document.getElementById('lbl-conteo-proveedores-pasivo').textContent = `${provFiltrados.length} proveedor(es)`;

        const tbodyProv = document.getElementById('tbody-proveedores-pasivo');
        if (!esLive) {
            tbodyProv.innerHTML = '<tr><td colspan="6" style="text-align:center; padding:18px; color:var(--danger);">Motorhome sin conexión en vivo. No se pudieron leer saldos de proveedores.</td></tr>';
        } else if (provFiltrados.length === 0) {
            tbodyProv.innerHTML = '<tr><td colspan="6" style="text-align:center; padding:18px; color:var(--muted);">No hay proveedores con saldo acreedor para el filtro actual.</td></tr>';
        } else {
            tbodyProv.innerHTML = provFiltrados.map((p, idx) => `
                <tr>
                    <td>${idx + 1}</td>
                    <td><strong>${esc(p.nombre)}</strong></td>
                    <td>${esc(p.razon_social || '—')}${p.cuit ? ` <span style="color:var(--muted); font-size:0.75rem;">(${esc(p.cuit)})</span>` : ''}</td>
                    <td>${p.categoria ? `<span class="tag-subtipo">${esc(p.categoria)}</span>` : '<span style="color:var(--muted);">—</span>'}</td>
                    <td class="num"><strong>${fmtMoney(p.monto)}</strong></td>
                    <td class="num">${fmtNum(p.porcentaje_pasivo || 0, 2)}%</td>
                </tr>
            `).join('');
        }

        const antItems = antCli.items || [];
        document.getElementById('pill-anticipos-clientes-box').textContent = `${antItems.length} cliente(s) · ${fmtMoney(antCli.total || 0)}`;
        const tbodyAnt = document.getElementById('tbody-anticipos-clientes');
        if (antItems.length === 0) {
            tbodyAnt.innerHTML = '<tr><td colspan="5" style="text-align:center; padding:14px; color:var(--muted);">Sin clientes con saldo a favor pendiente de aplicar.</td></tr>';
        } else {
            tbodyAnt.innerHTML = antItems.map((c, idx) => `
                <tr>
                    <td>${idx + 1}</td>
                    <td><strong>${esc(c.codigo_bunker_cliente)}</strong></td>
                    <td>${esc(c.cliente_nombre)}${c.razon_social && c.razon_social !== c.cliente_nombre ? ` <span style="color:var(--muted); font-size:0.75rem;">(${esc(c.razon_social)})</span>` : ''}</td>
                    <td class="num"><strong>${fmtMoney(c.monto_pasivo)}</strong></td>
                    <td class="num">${fmtNum(c.porcentaje_pasivo || 0, 2)}%</td>
                </tr>
            `).join('');
        }

        const pillTiendasBox = document.getElementById('pill-pasivo-tiendas-box');
        const itemsTiendas = pasTiendas.items || [];
        if (pillTiendasBox) {
            pillTiendasBox.textContent = `${itemsTiendas.length} tienda(s) · Com.: ${fmtMoney(pasTiendas.comisiones_pendientes || 0)} + Cust.: ${fmtMoney(pasTiendas.custodia_vecinos || 0)} = ${fmtMoney(pasTiendas.total || 0)}`;
        }
        const tbodyTiendas = document.getElementById('tbody-pasivo-tiendas-nodos');
        if (tbodyTiendas) {
            if (itemsTiendas.length === 0) {
                tbodyTiendas.innerHTML = '<tr><td colspan="7" style="text-align:center; padding:14px; color:var(--muted);">Sin saldos pendientes en tiendas/nodos.</td></tr>';
            } else {
                tbodyTiendas.innerHTML = itemsTiendas.map((t, idx) => `
                    <tr>
                        <td>${idx + 1}</td>
                        <td><strong>${esc(t.nombre_marca)}</strong>${t.codigo_bunker_cliente_madre ? ` <span style="color:var(--muted); font-size:0.75rem;">(Titular: ${esc(t.codigo_bunker_cliente_madre)})</span>` : ''}</td>
                        <td><code>${esc(t.codigo_bunker_cliente)}</code></td>
                        <td class="num" style="color:#047857; font-weight:700;">${fmtMoney(t.comisiones_pendientes || 0)}</td>
                        <td class="num" style="color:#b45309; font-weight:700;">${fmtMoney(t.custodia_vecinos || 0)}</td>
                        <td class="num"><strong>${fmtMoney(t.monto_pasivo || 0)}</strong></td>
                        <td class="num">${fmtNum(t.porcentaje_pasivo || 0, 2)}%</td>
                    </tr>
                `).join('');
            }
        }
    }

    async function cargarMonitorVivo() {
        const btn = document.getElementById('btn-actualizar-vivo');
        const banner = document.getElementById('banner-estado-vivo');
        btn.disabled = true;
        banner.style.display = 'none';
        try {
            const data = await fetchJson(`${API_BASE}/vivo`);
            state.vivo = data;
            renderResumenPatrimonial(data);
            renderDisponibilidades(data);
            renderClientesCxc(data);
            renderKpisVivo(data);
            renderBolsillosVivo(data);
            renderApartadosVivo(data);
            renderTablaItemsVivo();
            renderPasivos(data);
        } catch (err) {
            banner.style.display = 'block';
            banner.style.borderColor = '#fecaca';
            banner.style.background = '#fef2f2';
            banner.style.color = '#991b1b';
            banner.textContent = `Error al cargar Monitor Patrimonial: ${err.message}`;
        } finally {
            btn.disabled = false;
        }
    }

    function renderTablaFotos() {
        const tbody = document.getElementById('tbody-fotos');
        if (!state.fotos || state.fotos.length === 0) {
            tbody.innerHTML = '<tr><td colspan="14" style="text-align:center; padding:24px; color:var(--muted);">No hay fotos patrimoniales guardadas todavía. Usá "📸 Capturar Foto Patrimonial" para generar la primera.</td></tr>';
            return;
        }

        tbody.innerHTML = state.fotos.map((f) => {
            const usdCol = f.cotizacion_usd_referencia
                ? `${fmtNum(f.cotizacion_usd_referencia, 2)}<div style="font-size:0.74rem; color:#475569;">USD ${fmtNum(f.total_usd_patrimonio_neto ?? f.total_usd_patrimonial ?? f.total_usd_neto, 2)}</div>`
                : '<span style="color:#94a3b8;">—</span>';

            let deltaPatCol = '<span class="delta-neu">Base inicial</span>';
            if (f.delta_patrimonio !== null && f.delta_patrimonio !== undefined) {
                const clsPat = f.delta_patrimonio > 0 ? 'delta-pos' : (f.delta_patrimonio < 0 ? 'delta-neg' : 'delta-neu');
                const pctPatTxt = f.delta_patrimonio_pct !== null ? ` (${f.delta_patrimonio_pct > 0 ? '+' : ''}${fmtNum(f.delta_patrimonio_pct, 2)}%)` : '';
                deltaPatCol = `<span class="${clsPat}">${fmtSignedMoney(f.delta_patrimonio)}${pctPatTxt}</span>`;
            }

            let deltaActCol = '<span class="delta-neu">—</span>';
            if (f.delta_activos !== null && f.delta_activos !== undefined) {
                const cls = f.delta_activos > 0 ? 'delta-pos' : (f.delta_activos < 0 ? 'delta-neg' : 'delta-neu');
                const pctTxt = f.delta_activos_pct !== null ? ` (${f.delta_activos_pct > 0 ? '+' : ''}${fmtNum(f.delta_activos_pct, 2)}%)` : '';
                deltaActCol = `<span class="${cls}">${fmtSignedMoney(f.delta_activos)}${pctTxt}</span>`;
            }

            const patNeto = f.patrimonio_neto_estimado !== undefined && f.patrimonio_neto_estimado !== null
                ? Number(f.patrimonio_neto_estimado)
                : (Number(f.total_activos_patrimonial || f.total_neto_sin_iva) - Number(f.total_pasivos || 0));

            return `
                <tr>
                    <td>#${f.id}</td>
                    <td>${fmtFechaHora(f.fecha_captura)}</td>
                    <td><strong>${esc(f.periodo_etiqueta)}</strong>${f.nota ? `<div style="font-size:0.74rem; color:#64748b;">${esc(f.nota)}</div>` : ''}</td>
                    <td><span class="tag-subtipo">${esc(f.tipo_captura)}</span></td>
                    <td class="num">${fmtMoney(f.total_disponibilidades || 0)}</td>
                    <td class="num">${fmtMoney(f.total_cuentas_por_cobrar || 0)}</td>
                    <td class="num">${fmtMoney(f.total_neto_sin_iva)}<div style="font-size:0.74rem; color:#64748b;">${fmtNum(f.total_kilos, 2)} kg</div></td>
                    <td class="num">${fmtMoney(f.total_activos_patrimonial || f.total_neto_sin_iva)}</td>
                    <td class="num" style="color:${Number(f.total_pasivos || 0) > 0 ? '#b91c1c' : 'var(--muted)'};">${fmtMoney(f.total_pasivos || 0)}</td>
                    <td class="num"><strong>${fmtMoney(patNeto)}</strong></td>
                    <td class="num">${usdCol}</td>
                    <td class="num">${deltaPatCol}</td>
                    <td class="num">${deltaActCol}</td>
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
                `<tr><td colspan="14" style="color:#b91c1c; padding:18px;">Error cargando fotos: ${esc(err.message)}</td></tr>`;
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
        const actPat = Number(cab.total_activos_patrimonial || 0) > 0 ? Number(cab.total_activos_patrimonial) : Number(cab.total_neto_sin_iva || 0);
        const totPas = Number(cab.total_pasivos || 0);
        const patNeto = cab.patrimonio_neto_estimado !== null && cab.patrimonio_neto_estimado !== undefined
            ? Number(cab.patrimonio_neto_estimado)
            : (actPat - totPas);
        document.getElementById('detalle-foto-titulo').textContent = `Foto #${cab.id} — ${cab.periodo_etiqueta} (${cab.tipo_captura})`;
        document.getElementById('detalle-foto-sub').textContent =
            `Capturada el ${fmtFechaHora(cab.fecha_captura)} por ${cab.creado_por || 'Sistema'} · Activos: ${fmtMoney(actPat)} (Disp.: ${fmtMoney(cab.total_disponibilidades || 0)} · Clientes: ${fmtMoney(cab.total_cuentas_por_cobrar || 0)} · Mercadería Neta: ${fmtMoney(cab.total_neto_sin_iva)}) · Pasivos: ${fmtMoney(totPas)} · Patrimonio Neto: ${fmtMoney(patNeto)}`;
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
            const bloqueItem = d.bloque || 'MERCADERIA';
            if (state.bloqueFotoFiltro !== 'TODOS' && bloqueItem !== state.bloqueFotoFiltro) return false;
            if (state.bolsilloFotoFiltro !== 'TODOS' && d.bolsillo !== state.bolsilloFotoFiltro) return false;
            return matchesTokens(state.busquedaFotoDetalle, d.codigo_o_id, d.descripcion, d.ldn_o_subtipo, d.bolsillo, bloqueItem);
        });
        document.getElementById('lbl-conteo-foto-detalle').textContent = `${detalles.length} ítem(s)`;

        const tbody = document.getElementById('tbody-foto-detalle');
        tbody.innerHTML = detalles.map((d) => `
            <tr>
                <td><span class="tag-subtipo">${esc(d.bloque || 'MERCADERIA')} · ${esc(d.bolsillo)}</span></td>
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
            state.bloqueFotoFiltro = 'TODOS';
            state.bolsilloFotoFiltro = 'TODOS';
            state.busquedaFotoDetalle = '';
            document.getElementById('select-bloque-foto').value = 'TODOS';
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
        const chkForzar = document.getElementById('chk-forzar-sin-motorhome');
        if (chkForzar) chkForzar.checked = false;
        const boxAlertaMot = document.getElementById('box-alerta-motorhome-modal');
        if (boxAlertaMot) {
            const offline = state.vivo && state.vivo.pasivos && state.vivo.pasivos.estado_fuente !== 'MOTORHOME_LIVE';
            boxAlertaMot.style.display = offline ? 'block' : 'none';
        }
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
        const linkBanco = document.getElementById('link-gestion-bancaria');
        if (linkBanco) linkBanco.href = resolveAppUrl('http://localhost:3004/pages/cuentas-bancarias.html');
        const linkCheques = document.getElementById('link-gestion-cheques');
        if (linkCheques) linkCheques.href = resolveAppUrl('http://localhost:3004/pages/cuentas-bancarias.html');
        const linkClientes = document.getElementById('link-clientes-bunker');
        if (linkClientes) linkClientes.href = resolveAppUrl('http://localhost:3005/pages/listado-clientes.html');

        document.querySelectorAll('.acordeon-head[data-acc]').forEach((btn) => {
            btn.addEventListener('click', () => {
                const key = btn.dataset.acc;
                state.acordeones[key] = !state.acordeones[key];
                syncAcordeonDom(key);
            });
        });

        document.getElementById('input-buscar-clientes-cxc').addEventListener('input', (e) => {
            state.busquedaClientesCxc = e.target.value || '';
            if (state.vivo) renderClientesCxc(state.vivo);
        });

        const inpProv = document.getElementById('input-buscar-proveedores-pasivo');
        if (inpProv) {
            inpProv.addEventListener('input', (e) => {
                state.busquedaProveedoresPasivo = e.target.value || '';
                if (state.vivo) renderPasivos(state.vivo);
            });
        }

        document.getElementById('btn-toggle-a-favor').addEventListener('click', () => {
            state.clientesAFavorDesplegado = !state.clientesAFavorDesplegado;
            if (state.vivo) renderClientesCxc(state.vivo);
        });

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

        document.getElementById('select-bloque-foto').addEventListener('change', (e) => {
            state.bloqueFotoFiltro = e.target.value;
            renderDetalleFoto();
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
                const chkForzar = document.getElementById('chk-forzar-sin-motorhome');
                const payload = {
                    tipo_captura: document.getElementById('inp-tipo-captura').value,
                    periodo_etiqueta: document.getElementById('inp-periodo-etiqueta').value,
                    cotizacion_usd_referencia: document.getElementById('inp-cotizacion-usd').value || null,
                    creado_por: document.getElementById('inp-creado-por').value,
                    nota: document.getElementById('inp-nota-foto').value,
                    forzar_sin_motorhome: Boolean(chkForzar && chkForzar.checked)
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
                if (String(err.message || '').includes('SIN CONEXIÓN')) {
                    const boxAlertaMot = document.getElementById('box-alerta-motorhome-modal');
                    if (boxAlertaMot) boxAlertaMot.style.display = 'block';
                }
                errBox.textContent = err.message;
                errBox.style.display = 'block';
            } finally {
                submitBtn.disabled = false;
            }
        });

        cargarMonitorVivo();
    });
})();
