(function () {
    'use strict';

    const MOTIVOS_INFO = {
        MARGEN_CERO: {
            codigo: 'MARGEN_CERO',
            corto: 'Margen 0%',
            titulo: 'Margen en 0% o negativo',
            detalle: 'Está activo en la lista con margen <= 0% (vende al costo). Cargá un % de margen > 0, destildá disponibilidad o aprobá Exención en Finanzas Búnker.'
        },
        PERDIDA_NETA: {
            codigo: 'PERDIDA_NETA',
            corto: 'Venta a pérdida',
            titulo: 'Ganancia real <= $0 (venta a pérdida)',
            detalle: 'Al descontar costo vivo, mano de obra, IIBB (4%) e IVA a rendir deja pérdida neta. Subí el margen/precio o actualizá el costo en Finanzas Búnker.'
        },
        PRECIO_CERO: {
            codigo: 'PRECIO_CERO',
            corto: 'Precio $0',
            titulo: 'Precio $0,00 o inválido',
            detalle: 'El precio final en esta lista es $0,00 o inválido. Cargá un costo y margen válidos en Finanzas Búnker (no admite exención).'
        },
        EN_SUSPENSO: {
            codigo: 'EN_SUSPENSO',
            corto: 'Revisar margen',
            titulo: 'Rentabilidad inválida',
            detalle: 'Requiere regularizar margen/costo en Finanzas Búnker o cargar precio manual.'
        }
    };

    function escHtml(str) {
        return String(str ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function obtenerInfoMotivoSuspenso(motivoRaw) {
        const key = String(motivoRaw || '').trim().toUpperCase();
        return MOTIVOS_INFO[key] || MOTIVOS_INFO.EN_SUSPENSO;
    }

    function obtenerContextoLista(articuloOpcional) {
        const meta = window.__clienteBunkerMeta || {};
        const badgeEl = document.getElementById('bunker-lista-badge');
        const badgeNombre = badgeEl?.dataset?.listaNombre
            || String(badgeEl?.textContent || '').replace(/^📋\s*Lista:\s*/i, '').trim()
            || '';

        const rawId = (articuloOpcional && (articuloOpcional.lista_id ?? articuloOpcional.listaId))
            ?? meta.bunker_lista_id
            ?? null;
        const parsedId = Number(rawId);
        const listaId = (Number.isFinite(parsedId) && parsedId > 0) ? parsedId : null;

        const rawNombre = (articuloOpcional && (articuloOpcional.lista_nombre ?? articuloOpcional.listaNombre))
            || meta.bunker_lista_nombre
            || badgeNombre
            || '';
        const listaNombre = String(rawNombre || '').trim();

        return { listaId, listaNombre };
    }

    function construirUrlRegularizar(sku, listaIdOverride) {
        const skuClean = String(sku || '').trim();
        const lidNum = Number(listaIdOverride ?? obtenerContextoLista(null).listaId);
        const lid = (Number.isFinite(lidNum) && lidNum > 0) ? lidNum : null;
        const params = new URLSearchParams();
        if (skuClean) params.set('sku', skuClean);
        params.set('abrir', 'precios');
        if (lid) params.set('lista_id', String(lid));
        const rawUrl = `http://localhost:3005/pages/listado-bunker.html?${params.toString()}`;
        return (typeof window.LAMDA_RESOLVE_URL === 'function')
            ? window.LAMDA_RESOLVE_URL(rawUrl)
            : rawUrl;
    }

    function mostrarToast(mensaje, tipo = 'warning') {
        if (window.Swal && typeof window.Swal.fire === 'function') {
            window.Swal.fire({
                toast: true,
                position: 'top-end',
                icon: tipo === 'error' ? 'error' : (tipo === 'success' ? 'success' : 'warning'),
                title: String(mensaje || ''),
                showConfirmButton: false,
                timer: 4200
            });
            return;
        }

        let stack = document.getElementById('lamda-suspenso-toast-stack');
        if (!stack) {
            stack = document.createElement('div');
            stack.id = 'lamda-suspenso-toast-stack';
            stack.style.cssText = 'position:fixed;top:16px;right:16px;z-index:99999;display:flex;flex-direction:column;gap:8px;max-width:390px;pointer-events:none;';
            document.body.appendChild(stack);
        }

        const palette = tipo === 'success'
            ? { bg: '#ecfdf5', bd: '#86efac', fg: '#166534', ico: '✅' }
            : (tipo === 'error'
                ? { bg: '#fef2f2', bd: '#fca5a5', fg: '#991b1b', ico: '❌' }
                : { bg: '#fffbeb', bd: '#fcd34d', fg: '#92400e', ico: '⚠️' });

        const toast = document.createElement('div');
        toast.style.cssText = `background:${palette.bg};border:1px solid ${palette.bd};color:${palette.fg};padding:10px 13px;border-radius:8px;box-shadow:0 8px 20px rgba(0,0,0,0.14);font-size:0.84rem;font-weight:600;line-height:1.35;pointer-events:auto;display:flex;align-items:flex-start;gap:8px;`;
        toast.innerHTML = `<span style="flex-shrink:0;">${palette.ico}</span><span style="flex:1;">${escHtml(mensaje)}</span>`;
        stack.appendChild(toast);

        setTimeout(() => {
            toast.style.opacity = '0';
            toast.style.transition = 'opacity 0.25s ease';
            setTimeout(() => toast.remove(), 260);
        }, 3800);
    }

    function marcarRegularizacionAbierta(sku, listaId) {
        const prev = window.__lamdaSuspensoPendiente || { openedAt: 0, skus: new Set(), listaId: null };
        const skus = prev.skus instanceof Set ? prev.skus : new Set();
        const skuNorm = String(sku || '').trim().toUpperCase();
        if (skuNorm) skus.add(skuNorm);
        window.__lamdaSuspensoPendiente = {
            openedAt: Date.now(),
            skus,
            listaId: listaId || prev.listaId || null
        };
    }

    function renderBadgeSugerenciaSuspenso(articulo) {
        const info = obtenerInfoMotivoSuspenso(articulo?.motivo_suspenso);
        const ctx = obtenerContextoLista(articulo);
        const sku = String(articulo?.articulo_numero || articulo?.codigo_barras || '').trim();
        const skuAttr = escHtml(sku);
        const listaTexto = ctx.listaNombre ? ` · ${ctx.listaNombre}` : '';
        const url = construirUrlRegularizar(sku, ctx.listaId);
        const tooltip = `${info.titulo}${ctx.listaNombre ? ` en ${ctx.listaNombre}` : ''}: ${info.detalle}`;

        const badgeHtml = `<span class="badge-suspenso-sugerencia" title="${escHtml(tooltip)}" style="background:#fef2f2;color:#b91c1c;border:1px solid #fecaca;padding:2px 7px;border-radius:8px;font-weight:700;font-size:0.72rem;display:inline-flex;align-items:center;gap:3px;">⚠️ En Suspenso (${escHtml(info.corto)}${escHtml(listaTexto)})</span>`;

        const linkHtml = sku
            ? `<a class="btn-regularizar-suspenso" href="${escHtml(url)}" target="_blank" rel="noopener"
                  title="${escHtml(`Abrir Finanzas Búnker para regularizar ${sku}${ctx.listaNombre ? ` en ${ctx.listaNombre}` : ''} en pestaña nueva`)}"
                  onmousedown="event.stopPropagation();"
                  onclick="event.stopPropagation(); window.LamdaSuspensoUI.marcarRegularizacionAbierta('${skuAttr}', ${ctx.listaId ? Number(ctx.listaId) : 'null'});"
                  style="display:inline-flex;align-items:center;gap:3px;padding:2px 7px;border-radius:6px;background:#ffffff;border:1px solid #dc2626;color:#b91c1c;font-size:0.71rem;font-weight:700;text-decoration:none;white-space:nowrap;cursor:pointer;">🔧 Regularizar ↗</a>`
            : '';

        return `<span style="display:inline-flex;align-items:center;flex-wrap:wrap;gap:4px;margin-left:6px;">${badgeHtml}${linkHtml}</span>`;
    }

    function getClienteActivoSeguro() {
        if (typeof window.getClienteIdActivo === 'function') {
            return String(window.getClienteIdActivo() || '0').trim() || '0';
        }
        const meta = window.__clienteBunkerMeta;
        if (meta?.id_cliente) return String(meta.id_cliente);
        if (meta?.codigo_bunker_cliente) return String(meta.codigo_bunker_cliente).trim().toUpperCase();
        return String(document.getElementById('id_cliente')?.value || '0').trim() || '0';
    }

    function obtenerDetalleIdDeFila(row) {
        if (!row) return null;
        const mId = String(row.id || '').match(/detalle-(\d+)/);
        if (mId) return parseInt(mId[1], 10);
        const inp = row.querySelector('input[name*="detalles["]');
        const mInp = String(inp?.name || '').match(/\[(\d+)\]\[/);
        return mInp ? parseInt(mInp[1], 10) : null;
    }

    function aplicarNumericInput(input, val, dec = 2, fallback = 0) {
        if (!input) return;
        const n = Number(val);
        const clean = Number.isFinite(n) ? n : fallback;
        input.value = clean.toFixed(dec);
    }

    function recalcularFilaYTotales(detalleId) {
        if (detalleId != null) {
            if (window.Detalles && typeof window.Detalles.calcularPrecio === 'function') {
                window.Detalles.calcularPrecio(detalleId);
            } else if (typeof window.calcularPrecio === 'function') {
                window.calcularPrecio(detalleId);
            }
            if (typeof window.renderPriceBadge === 'function') {
                window.renderPriceBadge(detalleId);
            }
        }
        if (window.Detalles && typeof window.Detalles.recalcTotales === 'function') {
            window.Detalles.recalcTotales();
        } else if (typeof window.recalcTotales === 'function') {
            window.recalcTotales();
        }
    }

    function limpiarAvisoFilaSuspenso(row) {
        if (!row) return;
        const aviso = row.querySelector('.suspenso-fila-aviso');
        if (aviso) aviso.remove();
        delete row.dataset.enSuspenso;
        delete row.dataset.motivoSuspenso;
        delete row.dataset.suspensoSku;
        delete row.dataset.suspensoCodigoBarras;
        delete row.dataset.suspensoDescripcion;
        delete row.dataset.suspensoListaId;
        delete row.dataset.suspensoListaNombre;
        delete row.dataset.precioManualIngresado;
    }

    function renderAvisoFilaSuspenso(row, opts = {}) {
        if (!row) return;
        const td = row.querySelector('td');
        if (!td) return;

        const artInput = row.querySelector('input[name*="[articulo]"]');
        const valor1Input = opts.valor1Input || row.querySelector('input[name*="[valor1]"]');

        const sku = String(opts.sku || row.dataset.suspensoSku || artInput?.dataset?.articuloNumero || '').trim();
        const codigoBarras = String(opts.codigoBarras || row.dataset.suspensoCodigoBarras || artInput?.dataset?.codigoBarras || '').trim();
        const descripcion = String(opts.descripcion || row.dataset.suspensoDescripcion || artInput?.value || '').trim();
        const info = obtenerInfoMotivoSuspenso(opts.motivo || row.dataset.motivoSuspenso);
        const ctx = obtenerContextoLista({
            lista_id: opts.listaId ?? row.dataset.suspensoListaId,
            lista_nombre: opts.listaNombre ?? row.dataset.suspensoListaNombre
        });

        row.dataset.enSuspenso = 'true';
        row.dataset.motivoSuspenso = info.codigo;
        row.dataset.suspensoSku = sku;
        row.dataset.suspensoCodigoBarras = codigoBarras;
        row.dataset.suspensoDescripcion = descripcion;
        row.dataset.suspensoListaId = ctx.listaId ? String(ctx.listaId) : '';
        row.dataset.suspensoListaNombre = ctx.listaNombre || '';
        if (row.dataset.precioManualIngresado !== 'true') {
            const valActual = parseFloat(valor1Input?.value || '0');
            row.dataset.precioManualIngresado = (Number.isFinite(valActual) && valActual > 0) ? 'true' : 'false';
        }

        if (valor1Input && valor1Input.dataset.suspensoManualBound !== 'true') {
            valor1Input.dataset.suspensoManualBound = 'true';
            valor1Input.addEventListener('input', () => {
                const tr = valor1Input.closest('tr');
                if (!tr || tr.dataset.enSuspenso !== 'true') return;
                const v = parseFloat(valor1Input.value);
                tr.dataset.precioManualIngresado = (Number.isFinite(v) && v > 0) ? 'true' : 'false';
            });
        }

        let aviso = td.querySelector('.suspenso-fila-aviso');
        if (!aviso) {
            aviso = document.createElement('div');
            aviso.className = 'suspenso-fila-aviso';
            td.appendChild(aviso);
        }

        const listaTexto = ctx.listaNombre ? ` · ${ctx.listaNombre}` : '';
        const url = construirUrlRegularizar(sku || codigoBarras, ctx.listaId);
        const skuEsc = escHtml(sku || codigoBarras);
        const tooltip = `${info.titulo}${ctx.listaNombre ? ` en ${ctx.listaNombre}` : ''}: ${info.detalle}`;

        aviso.style.cssText = 'margin-top:6px;padding:6px 8px;border-radius:6px;background:#fef2f2;border:1px solid #fecaca;color:#991b1b;font-size:0.75rem;line-height:1.35;display:flex;flex-direction:column;gap:5px;';
        aviso.innerHTML = `
            <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;flex-wrap:wrap;" title="${escHtml(tooltip)}">
                <span><strong>⚠️ En Suspenso (${escHtml(info.corto)}${escHtml(listaTexto)})</strong> — Cargá precio manual o regularizá:</span>
            </div>
            <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                <a class="btn-regularizar-suspenso" href="${escHtml(url)}" target="_blank" rel="noopener"
                   title="${escHtml(`Abrir Finanzas Búnker para regularizar ${sku || codigoBarras}${ctx.listaNombre ? ` en ${ctx.listaNombre}` : ''} en pestaña nueva`)}"
                   onclick="window.LamdaSuspensoUI.marcarRegularizacionAbierta('${skuEsc}', ${ctx.listaId ? Number(ctx.listaId) : 'null'});"
                   style="display:inline-flex;align-items:center;gap:3px;padding:3px 8px;border-radius:5px;background:#ffffff;border:1px solid #dc2626;color:#b91c1c;font-size:0.72rem;font-weight:700;text-decoration:none;white-space:nowrap;">
                   🔧 Regularizar ↗
                </a>
                <button type="button" class="btn-refrescar-precio-suspenso"
                   style="display:inline-flex;align-items:center;gap:3px;padding:3px 8px;border-radius:5px;background:#ffffff;border:1px solid #0284c7;color:#0369a1;font-size:0.72rem;font-weight:700;cursor:pointer;white-space:nowrap;">
                   🔄 Traer precio actualizado
                </button>
                <span class="suspenso-fila-status" style="font-size:0.71rem;color:#7f1d1d;"></span>
            </div>
        `;

        const btnRefrescar = aviso.querySelector('.btn-refrescar-precio-suspenso');
        if (btnRefrescar) {
            btnRefrescar.addEventListener('click', (ev) => {
                ev.preventDefault();
                ev.stopPropagation();
                refrescarFilaSuspenso(row, { forzarSobreManual: true, silencioso: false });
            });
        }
    }

    async function refrescarFilaSuspenso(row, { forzarSobreManual = false, silencioso = false } = {}) {
        if (!row || row.dataset.enSuspenso !== 'true') return false;

        const artInput = row.querySelector('input[name*="[articulo]"]');
        const valor1Input = row.querySelector('input[name*="[valor1]"]');
        const iva1Input = row.querySelector('input[name*="[iva1]"]');
        const statusEl = row.querySelector('.suspenso-fila-status');

        const sku = String(row.dataset.suspensoSku || artInput?.dataset?.articuloNumero || '').trim();
        const codigoBarras = String(row.dataset.suspensoCodigoBarras || artInput?.dataset?.codigoBarras || '').trim();
        const descripcion = String(row.dataset.suspensoDescripcion || artInput?.value || '').trim();
        if (!sku && !codigoBarras && !descripcion) return false;

        const clienteId = getClienteActivoSeguro();
        const usarPreciosBunker = document.getElementById('usar_precios_bunker')?.checked || false;
        const params = new URLSearchParams({
            cliente_id: clienteId,
            usar_precios_bunker: usarPreciosBunker ? 'true' : 'false',
            _t: String(Date.now())
        });
        if (sku) params.set('articulo_numero', sku);
        if (codigoBarras) params.set('codigo_barras', codigoBarras);
        if (descripcion) params.set('descripcion', descripcion);

        if (statusEl && !silencioso) {
            statusEl.textContent = 'Consultando...';
        }

        try {
            const resp = await fetch(`/api/presupuestos/precios?${params.toString()}`, { cache: 'no-store' });
            if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
            const body = await resp.json();
            const d = body?.data;
            if (!d) return false;

            const nuevoValor = Number(d.valor1);
            const nuevoIva = Number(d.iva);
            const sigueEnSuspenso = d.en_suspenso === true;

            if (!sigueEnSuspenso && Number.isFinite(nuevoValor) && nuevoValor > 0) {
                const valActual = parseFloat(valor1Input?.value || '0');
                const tieneManual = row.dataset.precioManualIngresado === 'true' && Number.isFinite(valActual) && valActual > 0;

                if (!forzarSobreManual && tieneManual) {
                    const aviso = row.querySelector('.suspenso-fila-aviso');
                    if (aviso) {
                        aviso.style.background = '#f0fdf4';
                        aviso.style.borderColor = '#86efac';
                        aviso.style.color = '#166534';
                    }
                    if (statusEl) {
                        statusEl.style.color = '#15803d';
                        statusEl.textContent = `✅ Regularizado en Búnker (Neto $${nuevoValor.toFixed(2)}) — Conservamos tu precio manual; tocá 🔄 para aplicarlo.`;
                    }
                    return false;
                }

                if (valor1Input) {
                    aplicarNumericInput(valor1Input, nuevoValor, 2, 0);
                }
                if (iva1Input && Number.isFinite(nuevoIva)) {
                    iva1Input.dataset.ivaBase = String(nuevoIva);
                    const tipoSel = document.getElementById('tipo_comprobante');
                    const visibleIva = (tipoSel && tipoSel.value === 'Remito-Efectivo') ? (nuevoIva / 2) : nuevoIva;
                    aplicarNumericInput(iva1Input, visibleIva, 2, 21);
                }

                if (usarPreciosBunker) {
                    row.dataset.priceBunker = String(nuevoValor);
                    row.dataset.ivaBunker = String(Number.isFinite(nuevoIva) ? nuevoIva : 21);
                    row.dataset.gananciaBunker = String(d.ganancia_real || 0);
                    const cBulto = d.costo_bulto !== undefined ? d.costo_bulto : (d.costo_operativo || 0);
                    const cTiempo = d.costo_tiempo !== undefined ? d.costo_tiempo : 0;
                    row.dataset.costoBunker = String(cBulto);
                    row.dataset.costoTiempoBunker = String(cTiempo);
                    row.dataset.priceSource = 'bunker';
                } else {
                    row.dataset.priceLegacy = String(nuevoValor);
                    row.dataset.ivaLegacy = String(Number.isFinite(nuevoIva) ? nuevoIva : 21);
                    row.dataset.priceSource = 'legacy';
                }

                limpiarAvisoFilaSuspenso(row);
                const detalleId = obtenerDetalleIdDeFila(row);
                recalcularFilaYTotales(detalleId);

                mostrarToast(`Precio actualizado desde Búnker para [${sku || codigoBarras}]: Neto $${nuevoValor.toFixed(2)}`, 'success');
                return true;
            }

            // Sigue en suspenso (o precio 0)
            const motivoActualizado = d.motivo_suspenso || row.dataset.motivoSuspenso;
            const infoAct = obtenerInfoMotivoSuspenso(motivoActualizado);
            if (motivoActualizado && motivoActualizado !== row.dataset.motivoSuspenso) {
                renderAvisoFilaSuspenso(row, {
                    sku,
                    codigoBarras,
                    descripcion,
                    motivo: motivoActualizado,
                    listaId: d.lista_id ?? row.dataset.suspensoListaId,
                    listaNombre: d.lista_nombre ?? row.dataset.suspensoListaNombre,
                    valor1Input
                });
            }
            const statusFinal = row.querySelector('.suspenso-fila-status');
            if (!silencioso) {
                const msg = `Sigue En Suspenso (${infoAct.corto}). Guardá los cambios en Finanzas Búnker y volvé a intentar.`;
                if (statusFinal) statusFinal.textContent = msg;
                mostrarToast(msg, 'warning');
            } else if (statusFinal) {
                statusFinal.textContent = '';
            }
            return false;
        } catch (err) {
            console.warn('⚠️ [SUSPENSO-HELPER] Error refrescando fila:', err);
            if (!silencioso) {
                if (statusEl) statusEl.textContent = 'Error al consultar precio.';
                mostrarToast('No se pudo consultar el precio actualizado.', 'error');
            }
            return false;
        }
    }

    async function invalidarCachesCatalogo({ recargar = true } = {}) {
        window.__articulosSearchCache = {};
        window.__articulosCache = [];
        window.__articulosCacheLoaded = false;
        window.__catalogoArticulosCtx = { key: null, items: [], loaded: false, loadingPromise: null };

        if (recargar && typeof window.__lamdaPrecargarCatalogoFresco === 'function') {
            try {
                await window.__lamdaPrecargarCatalogoFresco();
            } catch (e) {
                console.warn('⚠️ [SUSPENSO-HELPER] Error recargando catálogo fresco:', e);
            }
        }

        // Si el usuario dejó un buscador abierto o enfocado con texto parcial (>=2 chars), refrescar sugerencias en vivo
        const sugContainer = document.querySelector('.articulo-sugerencias');
        const dropdownVisible = Boolean(sugContainer && sugContainer.style.display === 'block');
        const focusedInput = document.querySelector('input[name*="[articulo]"]:focus');
        let targetInput = focusedInput;

        if (!targetInput && dropdownVisible) {
            const inputs = document.querySelectorAll('input[name*="[articulo]"]');
            for (let i = inputs.length - 1; i >= 0; i--) {
                const val = String(inputs[i].value || '').trim();
                if (val.length >= 2 && !inputs[i].dataset.articuloNumero) {
                    targetInput = inputs[i];
                    break;
                }
            }
        }

        if (targetInput && String(targetInput.value || '').trim().length >= 2) {
            const yaSeleccionadoExacto = Boolean(targetInput.dataset.articuloNumero && targetInput.closest('tr')?.dataset?.enSuspenso !== 'true');
            if (dropdownVisible || !yaSeleccionadoExacto) {
                targetInput.dispatchEvent(new Event('input', { bubbles: true }));
            }
        }
    }

    let ultimoRetornoProcesadoTs = 0;

    async function procesarRetornoDesdeBunker({ forzar = false } = {}) {
        const ahora = Date.now();
        if (!forzar && (ahora - ultimoRetornoProcesadoTs) < 1200) return;

        const filasSuspenso = Array.from(document.querySelectorAll('#detalles-tbody tr[data-en-suspenso="true"]'));
        const hayPendiente = Boolean(window.__lamdaSuspensoPendiente);
        if (!forzar && !hayPendiente && filasSuspenso.length === 0) return;

        ultimoRetornoProcesadoTs = ahora;
        window.__lamdaSuspensoPendiente = null;

        await invalidarCachesCatalogo({ recargar: true });

        if (filasSuspenso.length > 0) {
            await Promise.all(
                filasSuspenso.map(r => refrescarFilaSuspenso(r, { forzarSobreManual: false, silencioso: true }))
            );
        }
    }

    function iniciarListenerRetornoBunker() {
        if (window.__lamdaSuspensoListenersInited) return;
        window.__lamdaSuspensoListenersInited = true;

        document.addEventListener('visibilitychange', () => {
            if (document.visibilityState === 'visible') {
                procesarRetornoDesdeBunker({ forzar: false });
            }
        });

        window.addEventListener('storage', (ev) => {
            if (ev && ev.key === 'lamda_bunker_precio_actualizado') {
                procesarRetornoDesdeBunker({ forzar: true });
            }
        });
    }

    iniciarListenerRetornoBunker();

    window.LamdaSuspensoUI = {
        obtenerInfoMotivoSuspenso,
        obtenerContextoLista,
        construirUrlRegularizar,
        mostrarToast,
        marcarRegularizacionAbierta,
        renderBadgeSugerenciaSuspenso,
        renderAvisoFilaSuspenso,
        limpiarAvisoFilaSuspenso,
        refrescarFilaSuspenso,
        invalidarCachesCatalogo,
        procesarRetornoDesdeBunker,
        iniciarListenerRetornoBunker
    };
})();
