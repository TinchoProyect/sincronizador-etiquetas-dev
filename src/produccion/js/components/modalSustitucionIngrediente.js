/**
 * Modal Guiado en 3 Pasos: Dónde Participa y Sustitución Controlada de Ingredientes
 * ----------------------------------------------------------------------------------
 * Estándar operativo LAMDA (Desbloqueo Progresivo Atenuado):
 *   Paso 1: Inspección y selección de Mixes (LDN 3), Recetas Búnker/AP/UP y Nodos directos.
 *   Paso 2: Selección de Ingrediente Reemplazante con Motor Léxico Único (LamdaBusqueda).
 *   Paso 3: Previsualización en RAM sobre el Grafo (colisiones, deltas técnicos y alcance B2B/Nodos)
 *           + confirmación explícita + enlace directo al Radar prefiltrado (0 cambios automáticos en precios).
 */
(function () {
    'use strict';

    const STATE = {
        origenId: null,
        participacion: null,
        ingredientesCatalogo: [],
        selMixIds: new Set(),
        selRecetaIngIds: new Set(),
        selUpDirectasIds: new Set(),
        selNodosCatalogoIds: new Set(),
        selNodosPropuestasIds: new Set(),
        sincronizarUpCustom: true,
        destinoId: null,
        modoColision: 'SUMAR',
        motivo: '',
        busquedaDestino: '',
        preview: null,
        previewError: null,
        cargandoInicial: false,
        cargandoPreview: false,
        aplicando: false,
        resultadoAplicado: null
    };

    function esc(s) {
        return String(s ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;');
    }

    function fmtMoney(n) {
        return '$' + Number(n || 0).toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    }

    function asegurarModalDom() {
        let modal = document.getElementById('modal-sustitucion-receta-ing');
        if (modal) return modal;
        modal = document.createElement('div');
        modal.id = 'modal-sustitucion-receta-ing';
        modal.style.cssText = [
            'display:none', 'position:fixed', 'inset:0', 'z-index:10090',
            'background:rgba(2,6,23,0.86)', 'backdrop-filter:blur(4px)',
            'padding:18px', 'overflow-y:auto', 'font-family:inherit'
        ].join(';');
        modal.innerHTML = `
          <div style="max-width:980px;margin:0 auto;background:#0f172a;border:1px solid #334155;border-radius:14px;color:#f8fafc;box-shadow:0 24px 60px rgba(0,0,0,0.65);overflow:hidden;">
            <div style="display:flex;justify-content:space-between;align-items:center;padding:14px 20px;background:#1e293b;border-bottom:1px solid #334155;gap:12px;flex-wrap:wrap;">
              <div>
                <h2 style="margin:0;font-size:1.08rem;display:flex;align-items:center;gap:8px;">
                  <span>⇄ Dónde Participa y Reemplazo Controlado de Ingrediente</span>
                </h2>
                <div id="sust-rec-subtitle" style="font-size:0.78rem;color:#94a3b8;margin-top:2px;">
                  Auditoría estructural de recetas + simulación en cascada sin alterar precios de venta
                </div>
              </div>
              <button type="button" onclick="window.cerrarModalSustitucionIngrediente()" style="background:#334155;color:#f8fafc;border:none;border-radius:8px;padding:7px 14px;cursor:pointer;font-weight:700;">✕ Cerrar</button>
            </div>
            <div id="sust-rec-body" style="padding:16px 20px;"></div>
          </div>
        `;
        document.body.appendChild(modal);
        return modal;
    }

    function totalSeleccionadoCount() {
        return STATE.selMixIds.size
            + STATE.selRecetaIngIds.size
            + STATE.selUpDirectasIds.size
            + STATE.selNodosCatalogoIds.size
            + STATE.selNodosPropuestasIds.size;
    }

    async function cargarCatalogoIngredientes() {
        const master = window.pizarraSimulacionMaster;
        if (master && Array.isArray(master.ingredientes) && master.ingredientes.length > 0) {
            STATE.ingredientesCatalogo = master.ingredientes;
            return;
        }
        if (Array.isArray(window.ingredientesOriginales) && window.ingredientesOriginales.length > 0) {
            STATE.ingredientesCatalogo = window.ingredientesOriginales;
            return;
        }
        const resp = await fetch('/api/produccion/ingredientes');
        if (resp.ok) {
            STATE.ingredientesCatalogo = await resp.json();
        }
    }

    function renderPaso1Html() {
        const p = STATE.participacion;
        if (!p) return '';
        const ing = p.ingrediente;
        const totalItems = (p.mixes?.length || 0) + (p.recetas_bunker?.length || 0) + (p.ups_directas?.length || 0)
            + (p.nodos_catalogo?.length || 0) + (p.nodos_propuestas?.length || 0);
        const selCount = totalSeleccionadoCount();
        const pasoActivo = selCount === 0 && !STATE.resultadoAplicado;

        const boxStyle = `padding:14px;border-radius:10px;margin-bottom:12px;background:#1e293b;border:2px solid ${pasoActivo ? '#a855f7' : '#334155'};`;

        const mixesHtml = (p.mixes || []).map(m => {
            const chk = STATE.selMixIds.has(Number(m.mix_id)) ? 'checked' : '';
            return `
              <label style="display:flex;justify-content:space-between;align-items:center;gap:8px;padding:7px 10px;border-bottom:1px solid #334155;cursor:pointer;font-size:0.80rem;">
                <span style="display:flex;align-items:center;gap:8px;">
                  <input type="checkbox" ${chk} onchange="window._sustIngToggle('mix', ${m.mix_id}, this.checked)" style="width:15px;height:15px;accent-color:#a855f7;cursor:pointer;" />
                  <span><strong style="color:#e9d5ff;">[#${m.mix_id}] ${esc(m.mix_nombre)}</strong> <span style="color:#94a3b8;">(Batch ${Number(m.total_kg_mix || 0).toFixed(2)} kg)</span></span>
                </span>
                <span style="font-family:monospace;color:#6ee7b7;font-weight:700;white-space:nowrap;">${Number(m.cantidad).toFixed(2)} ${esc(m.mix_unidad_medida)} (${m.porcentaje}%) · ${fmtMoney(m.mix_costo_patron)}/kg</span>
              </label>
            `;
        }).join('');

        const recetasHtml = (p.recetas_bunker || []).map(r => {
            const chk = STATE.selRecetaIngIds.has(Number(r.receta_ingrediente_id)) ? 'checked' : '';
            const badgeUp = r.up_sync
                ? `<span style="background:rgba(14,165,233,0.2);color:#7dd3fc;border:1px solid rgba(14,165,233,0.45);padding:1px 6px;border-radius:4px;font-size:0.68rem;font-weight:700;">🔗 Vinculada a UP #${r.up_sync.up_relacion_id} (${esc(r.up_sync.ingrediente_espejo_nombre || r.up_sync.articulo_produccion_codigo)} · ${esc(r.up_sync.articulo_produccion_codigo)})</span>`
                : '';
            return `
              <label style="display:flex;justify-content:space-between;align-items:center;gap:8px;padding:7px 10px;border-bottom:1px solid #334155;cursor:pointer;font-size:0.80rem;">
                <span style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                  <input type="checkbox" ${chk} onchange="window._sustIngToggle('rec', ${r.receta_ingrediente_id}, this.checked)" style="width:15px;height:15px;accent-color:#38bdf8;cursor:pointer;" />
                  <span style="background:#0f172a;color:#93c5fd;border:1px solid #3b82f6;padding:1px 6px;border-radius:4px;font-size:0.68rem;font-weight:800;">${esc(r.ldn_tag)}</span>
                  <strong>[${esc(r.articulo_numero)}] ${esc(r.descripcion_generada)}</strong>
                  ${badgeUp}
                </span>
                <span style="font-family:monospace;color:#7dd3fc;font-weight:700;white-space:nowrap;">${Number(r.cantidad).toFixed(3)} ${esc(ing.unidad_medida || 'kg')} (${esc(r.fase_produccion)})</span>
              </label>
            `;
        }).join('');

        const upsDirHtml = (p.ups_directas || []).map(u => {
            const chk = STATE.selUpDirectasIds.has(Number(u.up_relacion_id)) ? 'checked' : '';
            const nombreUp = u.ingrediente_espejo_nombre || u.nombre_legible || u.articulo_kilo_codigo || u.articulo_produccion_codigo;
            const codigoAp = u.articulo_kilo_codigo || u.articulo_produccion_codigo;
            const descAp = u.descripcion_generada || u.descripcion_articulo_up || nombreUp;
            const itemsCant = [
                ...(u.en_ingredientes_custom || []).map(x => `${Number(x.cantidad || 0).toFixed(3)} ${esc(x.unidad_medida || 'kg')} (${esc(x.fase_produccion || 'interna')})`),
                ...(u.en_insumos_fase_externa || []).map(x => `${Number(x.cantidad || 0).toFixed(3)} ${esc(x.unidad_medida || 'kg')} (${esc(x.fase_produccion || 'externa')})`)
            ];
            return `
              <label style="display:flex;justify-content:space-between;align-items:center;gap:8px;padding:7px 10px;border-bottom:1px solid #334155;cursor:pointer;font-size:0.80rem;">
                <span style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                  <input type="checkbox" ${chk} onchange="window._sustIngToggle('up', ${u.up_relacion_id}, this.checked)" style="width:15px;height:15px;accent-color:#f59e0b;cursor:pointer;" />
                  <span style="background:#451a03;color:#fde68a;border:1px solid #d97706;padding:1px 6px;border-radius:4px;font-size:0.68rem;font-weight:800;">LDN ${u.linea_negocio} · ${esc(nombreUp)}</span>
                  <strong>[${esc(codigoAp)}] ${esc(descAp)}</strong>
                  <span style="color:#94a3b8;font-size:0.72rem;">(UP #${u.up_relacion_id} · ${esc(u.articulo_produccion_codigo)})</span>
                </span>
                <span style="font-family:monospace;font-size:0.75rem;color:#fde68a;font-weight:700;white-space:nowrap;">${itemsCant.join(' · ') || `LDN ${u.linea_negocio}`}</span>
              </label>
            `;
        }).join('');

        const nodosHtml = [
            ...(p.nodos_catalogo || []).map(n => {
                const chk = STATE.selNodosCatalogoIds.has(Number(n.id)) ? 'checked' : '';
                return `
                  <label style="display:flex;justify-content:space-between;align-items:center;gap:8px;padding:7px 10px;border-bottom:1px solid #334155;cursor:pointer;font-size:0.80rem;">
                    <span style="display:flex;align-items:center;gap:8px;">
                      <input type="checkbox" ${chk} onchange="window._sustIngToggle('nodo_cat', ${n.id}, this.checked)" style="width:15px;height:15px;accent-color:#10b981;cursor:pointer;" />
                      <span>🏘️ Catálogo Nodos: <strong>[${esc(n.sku_nodo)}] ${esc(n.descripcion_generada || '')}</strong></span>
                    </span>
                    <span style="font-size:0.72rem;color:#6ee7b7;">${esc(n.rol_en_nodo)}</span>
                  </label>
                `;
            }),
            ...(p.nodos_propuestas || []).map(pr => {
                const chk = STATE.selNodosPropuestasIds.has(Number(pr.id)) ? 'checked' : '';
                return `
                  <label style="display:flex;justify-content:space-between;align-items:center;gap:8px;padding:7px 10px;border-bottom:1px solid #334155;cursor:pointer;font-size:0.80rem;">
                    <span style="display:flex;align-items:center;gap:8px;">
                      <input type="checkbox" ${chk} onchange="window._sustIngToggle('nodo_prop', ${pr.id}, this.checked)" style="width:15px;height:15px;accent-color:#10b981;cursor:pointer;" />
                      <span>📝 Propuesta Nodo #${pr.id}: ${esc(pr.descripcion_propuesta || '')}</span>
                    </span>
                    <span style="font-size:0.72rem;color:#fde68a;">${esc(pr.estado)}</span>
                  </label>
                `;
            })
        ].join('');

        return `
          <div style="${boxStyle}">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:10px;">
              <div>
                <div style="font-size:0.92rem;font-weight:800;color:#f3e8ff;">
                  Paso 1 · Dónde participa <span style="color:#c084fc;">[#${ing.id}] ${esc(ing.nombre)}</span>
                </div>
                <div style="font-size:0.76rem;color:#94a3b8;margin-top:2px;">
                  Costo Patrón: <strong style="color:#fbbf24;">${fmtMoney(ing.costo_patron)}/${esc(ing.unidad_medida || 'kg')}</strong> ·
                  Stock Fábrica: <strong style="color:${ing.stock_actual > 0 ? '#34d399' : '#f87171'};">${Number(ing.stock_actual || 0).toFixed(2)} ${esc(ing.unidad_medida || 'kg')}</strong> ·
                  ${ing.articulo_vinculado_numero ? `Vínculo: <code>${esc(ing.articulo_vinculado_numero)}</code>` : 'Huérfano sin vínculo Búnker'}
                </div>
              </div>
              ${totalItems > 0 ? `
                <div style="display:flex;gap:6px;align-items:center;">
                  <span style="font-size:0.74rem;color:#cbd5e1;font-weight:700;">${selCount} / ${totalItems} sel.</span>
                  <button type="button" onclick="window._sustIngSelTodo(true)" style="padding:4px 9px;border-radius:6px;border:1px solid #475569;background:#0f172a;color:#6ee7b7;font-size:0.72rem;font-weight:700;cursor:pointer;">✓ Todos</button>
                  <button type="button" onclick="window._sustIngSelTodo(false)" style="padding:4px 9px;border-radius:6px;border:1px solid #475569;background:#0f172a;color:#fda4af;font-size:0.72rem;font-weight:700;cursor:pointer;">✕ Ninguno</button>
                </div>
              ` : ''}
            </div>
            ${totalItems === 0 ? `
              <div style="padding:14px;text-align:center;border-radius:8px;background:#0f172a;border:1px dashed #475569;color:#94a3b8;font-size:0.82rem;">
                Este ingrediente no participa actualmente en ningún Mix, receta Búnker ni oferta directa de Nodos.
              </div>
            ` : `
              <div style="max-height:220px;overflow-y:auto;border:1px solid #334155;border-radius:8px;background:#0f172a;">
                ${mixesHtml ? `<div style="padding:5px 10px;background:#1e1b4b;color:#ddd6fe;font-size:0.72rem;font-weight:800;">🧪 Mixes [LDN 3] (${p.mixes.length})</div>${mixesHtml}` : ''}
                ${recetasHtml ? `<div style="padding:5px 10px;background:#0c4a6e;color:#bae6fd;font-size:0.72rem;font-weight:800;">⚙️ Recetas Búnker / AP / UP (${p.recetas_bunker.length})</div>${recetasHtml}` : ''}
                ${upsDirHtml ? `<div style="padding:5px 10px;background:#451a03;color:#fde68a;font-size:0.72rem;font-weight:800;">🏭 Unidades Productivas Externas (${p.ups_directas.length})</div>${upsDirHtml}` : ''}
                ${nodosHtml ? `<div style="padding:5px 10px;background:#064e3b;color:#a7f3d0;font-size:0.72rem;font-weight:800;">🏘️ Nodos Directos</div>${nodosHtml}` : ''}
              </div>
            `}
          </div>
        `;
    }

    function renderPaso2Html() {
        const selCount = totalSeleccionadoCount();
        const habilitado = selCount > 0;
        const pasoActivo = habilitado && !STATE.destinoId && !STATE.resultadoAplicado;
        const origen = STATE.participacion?.ingrediente;

        const cands = (STATE.ingredientesCatalogo || []).filter(i => {
            if (!origen || Number(i.id) === Number(origen.id)) return false;
            if (Boolean(i.es_mix || i.esMix) || String(i.rol_ingrediente || '').toUpperCase() === 'FORMULA_INTERNA') return false;
            if (!STATE.busquedaDestino.trim()) return true;
            if (window.LamdaBusqueda && typeof window.LamdaBusqueda.cumpleBusquedaIngredienteLamda === 'function') {
                return window.LamdaBusqueda.cumpleBusquedaIngredienteLamda(i, STATE.busquedaDestino);
            }
            const t = `${i.nombre || ''} ${i.codigo || ''} ${i.id}`.toLowerCase();
            return STATE.busquedaDestino.toLowerCase().split(/\s+/).filter(Boolean).every(k => t.includes(k));
        }).slice(0, 50);

        const listHtml = cands.map(c => {
            const sel = Number(STATE.destinoId) === Number(c.id);
            const diff = Number(c.costo_patron || 0) - Number(origen?.costo_patron || 0);
            const diffColor = diff > 0.01 ? '#fca5a5' : (diff < -0.01 ? '#6ee7b7' : '#94a3b8');
            return `
              <div onclick="${habilitado ? `window._sustIngElegirDestino(${c.id})` : ''}" style="display:flex;justify-content:space-between;align-items:center;gap:8px;padding:7px 10px;border-bottom:1px solid #1e293b;cursor:${habilitado ? 'pointer' : 'not-allowed'};font-size:0.80rem;background:${sel ? 'rgba(168,85,247,0.24)' : 'transparent'};">
                <span>
                  <strong style="color:${sel ? '#f3e8ff' : '#e2e8f0'};">[#${c.id}] ${esc(c.nombre)}</strong>
                  ${c.articulo_vinculado_numero ? `<span style="font-size:0.70rem;color:#38bdf8;margin-left:6px;">[${esc(c.articulo_vinculado_numero)}]</span>` : ''}
                  ${sel ? `<span style="margin-left:6px;background:#a855f7;color:#fff;padding:1px 6px;border-radius:4px;font-size:0.68rem;font-weight:800;">SELECCIONADO</span>` : ''}
                </span>
                <span style="font-family:monospace;font-size:0.76rem;white-space:nowrap;">
                  Stock: <strong style="color:${Number(c.stock_actual || 0) > 0 ? '#34d399' : '#94a3b8'};">${Number(c.stock_actual || 0).toFixed(2)} kg</strong> ·
                  <strong>${fmtMoney(c.costo_patron)}/kg</strong>
                  <span style="color:${diffColor};font-weight:700;">(${diff >= 0 ? '+' : ''}${fmtMoney(diff)})</span>
                </span>
              </div>
            `;
        }).join('');

        return `
          <div style="padding:14px;border-radius:10px;margin-bottom:12px;background:#1e293b;border:2px solid ${pasoActivo ? '#a855f7' : '#334155'};${habilitado ? '' : 'opacity:0.42;pointer-events:none;'}">
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;gap:8px;">
              <div style="font-size:0.92rem;font-weight:800;color:#f3e8ff;">
                Paso 2 · Elegir Ingrediente Reemplazante
              </div>
              ${!habilitado ? `<span style="font-size:0.74rem;color:#fbbf24;">Completá el paso anterior</span>` : ''}
            </div>
            <input id="sust-rec-buscar-destino" type="text" ${habilitado ? '' : 'disabled'} value="${esc(STATE.busquedaDestino)}" oninput="window._sustIngBuscarDestino(this.value)" placeholder="Buscar reemplazo (ej: pasa rubia, damasco, #35)..." style="width:100%;padding:8px 11px;border-radius:8px;border:1px solid #475569;background:#0f172a;color:#f8fafc;font-size:0.84rem;box-sizing:border-box;margin-bottom:8px;" />
            <div style="max-height:175px;overflow-y:auto;border:1px solid #334155;border-radius:8px;background:#0f172a;">
              ${listHtml || `<div style="padding:12px;text-align:center;color:#94a3b8;font-size:0.80rem;">Sin coincidencias para "${esc(STATE.busquedaDestino)}".</div>`}
            </div>
          </div>
        `;
    }

    function renderPaso3Html() {
        const habilitado = totalSeleccionadoCount() > 0 && Boolean(STATE.destinoId);
        const pasoActivo = habilitado && !STATE.resultadoAplicado;

        let contenido = '';
        if (!habilitado) {
            contenido = `<div style="font-size:0.78rem;color:#94a3b8;">Completá el paso anterior seleccionando el ingrediente reemplazante.</div>`;
        } else if (STATE.cargandoPreview) {
            contenido = `<div style="padding:14px;text-align:center;color:#c084fc;font-weight:700;">⏳ Simulando impacto en Mixes, Puentes y cascada Búnker/Nodos...</div>`;
        } else if (STATE.previewError) {
            contenido = `<div style="padding:12px;border-radius:8px;background:rgba(239,68,68,0.16);border:1px solid rgba(239,68,68,0.45);color:#fecaca;font-size:0.82rem;">❌ ${esc(STATE.previewError)}</div>`;
        } else if (STATE.resultadoAplicado) {
            const r = STATE.resultadoAplicado;
            const skus = r.skus_comerciales_afectados || [];
            const circ = r.circuitos_pizarra || {};
            const mixesCirc = Array.isArray(circ.mixes) ? circ.mixes : [];
            const ldnP = Number(circ.ldn_principal || 0);
            const nodosImp = circ.nodos_impactados || {};
            const hayPizarra = typeof window.abrirMixEspecificoEnLdn3 === 'function' || typeof window.cambiarContextoLDN === 'function';

            let labelBtnPizarra = '⚡ Ir al Circuito en Pizarra';
            if (mixesCirc.length === 1) {
                labelBtnPizarra = `⚡ Ir a [LDN 3] Mix #${mixesCirc[0].mix_id} — ${mixesCirc[0].mix_nombre}`;
            } else if (mixesCirc.length > 1) {
                labelBtnPizarra = `⚡ Ir a [LDN 3] Mixes Pendientes (${mixesCirc.length} mixes)`;
            } else if (ldnP > 0) {
                labelBtnPizarra = `⚡ Ir a [LDN ${ldnP}] Circuito Afectado`;
            }

            const notaNodosHtml = Number(nodosImp.base_count || 0) > 0 ? `
                <div style="margin-top:8px;padding:7px 10px;border-radius:6px;background:rgba(14,165,233,0.12);border:1px solid rgba(56,189,248,0.35);color:#bae6fd;font-size:0.78rem;">
                  🏘️ <strong>Canal Nodos alcanzado:</strong> ${nodosImp.base_count} Base(s) Nodos (${(nodosImp.skus || []).map(s => esc(s)).join(', ')}) · ${nodosImp.ofertas_count || 0} oferta(s) en tiendas. La sincronización de Nodos requerirá confirmación explícita.
                </div>
            ` : '';

            contenido = `
              <div style="padding:14px;border-radius:10px;background:rgba(16,185,129,0.12);border:1px solid rgba(16,185,129,0.45);color:#d1fae5;">
                <div style="font-weight:800;font-size:0.95rem;margin-bottom:6px;">✅ Reemplazo aplicado en PostgreSQL (Log #${r.log_id || '-'})</div>
                <div style="font-size:0.82rem;line-height:1.45;">
                  Se actualizaron <strong>${r.formulas_modificadas_count}</strong> fórmula(s) de <strong>[${r.origen.id}] ${esc(r.origen.nombre)}</strong> ➔ <strong>[${r.destino.id}] ${esc(r.destino.nombre)}</strong>.<br>
                  Los precios de venta B2B y Nodos <strong>NO fueron modificados</strong>. Podés actualizar las presentaciones directamente desde su circuito en Pizarra.
                </div>
                ${notaNodosHtml}
                <div style="display:flex;gap:10px;flex-wrap:wrap;align-items:center;margin-top:12px;">
                  ${hayPizarra && (mixesCirc.length > 0 || ldnP > 0) ? `
                    <button type="button" onclick="window._sustIngIrACircuitoPizarra()" style="padding:9px 15px;border-radius:8px;border:none;background:linear-gradient(135deg,#f59e0b,#d97706);color:#0f172a;font-weight:800;font-size:0.83rem;cursor:pointer;box-shadow:0 4px 12px rgba(245,158,11,0.35);">
                      ${esc(labelBtnPizarra)}
                    </button>
                  ` : ''}
                  <button type="button" onclick="window.cerrarModalSustitucionIngrediente()" style="padding:8px 14px;border-radius:8px;border:1px solid #475569;background:#1e293b;color:#f8fafc;font-weight:700;font-size:0.82rem;cursor:pointer;">
                    Cerrar
                  </button>
                  ${skus.length > 0 && typeof window.abrirConsolaImpactoCascada === 'function' ? `
                    <button type="button" onclick="window._sustIngAbrirRadarAfectados()" style="margin-left:auto;padding:5px 10px;border-radius:6px;border:1px solid rgba(148,163,184,0.35);background:transparent;color:#94a3b8;font-weight:600;font-size:0.74rem;cursor:pointer;text-decoration:underline;">
                      Ver en Radar enfocado (${skus.length} SKUs)
                    </button>
                  ` : ''}
                </div>
              </div>
            `;
        } else if (STATE.preview) {
            const pv = STATE.preview;
            const colisionesHtml = (pv.colisiones || []).length > 0 ? `
              <div style="padding:10px 12px;border-radius:8px;background:rgba(245,158,11,0.14);border:1px solid rgba(245,158,11,0.5);color:#fde68a;margin-bottom:10px;font-size:0.80rem;">
                <div style="font-weight:800;margin-bottom:6px;">⚠️ Colisión detectada en ${pv.colisiones.length} receta(s): el destino [#${pv.destino.id}] ${esc(pv.destino.nombre)} ya existe</div>
                <div style="margin-bottom:6px;">
                  ${pv.colisiones.map(c => `• ${esc(c.etiqueta)}: origen ${c.cantidad_origen} + destino actual ${c.cantidad_destino_actual} = <strong>${c.cantidad_resultante_sumar}</strong> ${esc(c.unidad_medida)}`).join('<br>')}
                </div>
                <div style="display:flex;gap:14px;flex-wrap:wrap;font-weight:700;">
                  <label style="cursor:pointer;"><input type="radio" name="sust_modo_colision" value="SUMAR" ${STATE.modoColision === 'SUMAR' ? 'checked' : ''} onchange="window._sustIngCambiarColision('SUMAR')" /> Sumar cantidades</label>
                  <label style="cursor:pointer;"><input type="radio" name="sust_modo_colision" value="CONSERVAR_DESTINO" ${STATE.modoColision === 'CONSERVAR_DESTINO' ? 'checked' : ''} onchange="window._sustIngCambiarColision('CONSERVAR_DESTINO')" /> Conservar cantidad del destino y quitar origen</label>
                </div>
              </div>
            ` : '';

            const advHtml = (pv.advertencias || []).length > 0 ? `
              <div style="padding:8px 12px;border-radius:8px;background:rgba(239,68,68,0.14);border:1px solid rgba(239,68,68,0.45);color:#fecaca;margin-bottom:10px;font-size:0.78rem;">
                ${pv.advertencias.map(a => `⚠️ ${esc(a.mensaje)}`).join('<br>')}
              </div>
            ` : '';

            const deltasTecnicos = pv.cambios_tecnicos?.ingredientes || [];
            const tablaCostosHtml = deltasTecnicos.length > 0 ? `
              <div style="max-height:165px;overflow-y:auto;border:1px solid #334155;border-radius:8px;background:#0f172a;margin-bottom:10px;">
                <table style="width:100%;border-collapse:collapse;font-size:0.78rem;">
                  <thead>
                    <tr style="background:#1e293b;color:#cbd5e1;text-align:left;">
                      <th style="padding:6px 10px;">Mix / Puente Recalculado</th>
                      <th style="padding:6px 10px;text-align:right;">Actual</th>
                      <th style="padding:6px 10px;text-align:right;">Nuevo</th>
                      <th style="padding:6px 10px;text-align:right;">Dif/kg</th>
                    </tr>
                  </thead>
                  <tbody>
                    ${deltasTecnicos.map(c => `
                      <tr style="border-top:1px solid #1e293b;">
                        <td style="padding:6px 10px;"><strong style="color:#e9d5ff;">[#${c.ingrediente_id}] ${esc(c.nombre)}</strong> <span style="color:#94a3b8;font-size:0.70rem;">(${esc(c.rol_ingrediente)})</span></td>
                        <td style="padding:6px 10px;text-align:right;font-family:monospace;color:#94a3b8;">${fmtMoney(c.costo_actual)}</td>
                        <td style="padding:6px 10px;text-align:right;font-family:monospace;color:#fbbf24;font-weight:700;">${fmtMoney(c.costo_nuevo)}</td>
                        <td style="padding:6px 10px;text-align:right;font-family:monospace;color:${c.diff >= 0 ? '#fca5a5' : '#6ee7b7'};font-weight:700;">${c.diff >= 0 ? '+' : ''}${fmtMoney(c.diff)}</td>
                      </tr>
                    `).join('')}
                  </tbody>
                </table>
              </div>
            ` : '';

            const imp = pv.impacto_comercial_solo_lectura || {};
            contenido = `
              ${advHtml}
              ${colisionesHtml}
              ${tablaCostosHtml}
              <div style="padding:9px 12px;border-radius:8px;background:#0f172a;border:1px solid #334155;font-size:0.78rem;color:#cbd5e1;margin-bottom:10px;display:flex;justify-content:space-between;flex-wrap:wrap;gap:8px;">
                <span>📦 Alcance aguas abajo: <strong>${imp.articulos_comerciales_count || 0}</strong> SKUs Búnker · <strong>${imp.listas_b2b_activas_count || 0}</strong> filas B2B activas · <strong>${imp.catalogo_nodos_count || 0}</strong> Base Nodos · <strong>${imp.ofertas_nodos_count || 0}</strong> ofertas tiendas</span>
                <span style="color:#6ee7b7;font-weight:700;">🛡️ Precios de venta intactos (revisión manual posterior)</span>
              </div>
              <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;justify-content:space-between;">
                <input type="text" value="${esc(STATE.motivo)}" oninput="window._sustIngSetMotivo(this.value)" placeholder="Motivo opcional (ej: Sin stock de Pasa Rubia 2)" style="flex:1;min-width:220px;padding:7px 10px;border-radius:7px;border:1px solid #475569;background:#0f172a;color:#f8fafc;font-size:0.80rem;" />
                <button type="button" ${STATE.aplicando ? 'disabled' : ''} onclick="window._sustIngAplicar()" style="padding:9px 16px;border-radius:8px;border:none;background:linear-gradient(135deg,#9333ea,#6d28d9);color:#fff;font-weight:800;font-size:0.84rem;cursor:pointer;">
                  ${STATE.aplicando ? '⏳ Guardando...' : '💾 Confirmar Reemplazo en Recetas'}
                </button>
              </div>
            `;
        }

        return `
          <div style="padding:14px;border-radius:10px;background:#1e293b;border:2px solid ${pasoActivo ? '#a855f7' : '#334155'};${habilitado ? '' : 'opacity:0.42;pointer-events:none;'}">
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
              <div style="font-size:0.92rem;font-weight:800;color:#f3e8ff;">
                Paso 3 · Previsualización de Costos y Confirmación
              </div>
              ${!habilitado ? `<span style="font-size:0.74rem;color:#fbbf24;">Completá el paso anterior</span>` : ''}
            </div>
            ${contenido}
          </div>
        `;
    }

    function renderModal() {
        const body = document.getElementById('sust-rec-body');
        if (!body) return;
        if (STATE.cargandoInicial) {
            body.innerHTML = `<div style="padding:28px;text-align:center;color:#c084fc;font-weight:700;">⏳ Relevando participación de ingrediente y composiciones...</div>`;
            return;
        }
        if (!STATE.participacion) {
            body.innerHTML = `<div style="padding:20px;color:#fecaca;">No se pudo cargar la ficha de participación.</div>`;
            return;
        }
        const focusId = document.activeElement?.id;
        const focusPos = document.activeElement?.selectionStart;
        body.innerHTML = renderPaso1Html() + renderPaso2Html() + renderPaso3Html();
        if (focusId) {
            const el = document.getElementById(focusId);
            if (el && typeof el.focus === 'function') {
                el.focus();
                if (typeof focusPos === 'number' && typeof el.setSelectionRange === 'function') {
                    el.setSelectionRange(focusPos, focusPos);
                }
            }
        }
    }

    async function refrescarPreview() {
        if (totalSeleccionadoCount() === 0 || !STATE.destinoId) {
            STATE.preview = null;
            STATE.previewError = null;
            renderModal();
            return;
        }
        STATE.cargandoPreview = true;
        STATE.previewError = null;
        renderModal();
        try {
            const resp = await fetch('/api/produccion/ingredientes/sustituir/previsualizar', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    origen_ingrediente_id: STATE.origenId,
                    destino_ingrediente_id: STATE.destinoId,
                    selecciones: {
                        mix_ids: Array.from(STATE.selMixIds),
                        receta_ingredientes_ids: Array.from(STATE.selRecetaIngIds),
                        up_relacion_ids: Array.from(STATE.selUpDirectasIds),
                        nodos_catalogo_ids: Array.from(STATE.selNodosCatalogoIds),
                        nodos_propuestas_ids: Array.from(STATE.selNodosPropuestasIds),
                        sincronizar_up_custom: STATE.sincronizarUpCustom
                    },
                    modo_colision: STATE.modoColision
                })
            });
            const data = await resp.json();
            if (!resp.ok || !data.ok) throw new Error(data.error || `HTTP ${resp.status}`);
            STATE.preview = data;
        } catch (err) {
            STATE.preview = null;
            STATE.previewError = err.message;
        } finally {
            STATE.cargandoPreview = false;
            renderModal();
        }
    }

    window.abrirModalSustitucionIngrediente = async function (ingredienteId, opciones = {}) {
        const modal = asegurarModalDom();
        modal.style.display = 'block';

        Object.assign(STATE, {
            origenId: Number(ingredienteId),
            participacion: null,
            selMixIds: new Set(),
            selRecetaIngIds: new Set(),
            selUpDirectasIds: new Set(),
            selNodosCatalogoIds: new Set(),
            selNodosPropuestasIds: new Set(),
            destinoId: null,
            modoColision: 'SUMAR',
            motivo: '',
            busquedaDestino: '',
            preview: null,
            previewError: null,
            cargandoInicial: true,
            cargandoPreview: false,
            aplicando: false,
            resultadoAplicado: null
        });
        renderModal();

        try {
            const [partResp] = await Promise.all([
                fetch(`/api/produccion/ingredientes/${Number(ingredienteId)}/donde-participa`).then(r => r.json()),
                cargarCatalogoIngredientes()
            ]);
            if (!partResp || !partResp.ok) throw new Error(partResp?.error || 'Error cargando participaciones');
            STATE.participacion = partResp;

            const mixPresel = Number(opciones?.mixIdPreseleccionado || 0);
            if (mixPresel > 0 && (partResp.mixes || []).some(m => Number(m.mix_id) === mixPresel)) {
                STATE.selMixIds.add(mixPresel);
            } else {
                (partResp.mixes || []).forEach(m => STATE.selMixIds.add(Number(m.mix_id)));
                (partResp.recetas_bunker || []).forEach(r => STATE.selRecetaIngIds.add(Number(r.receta_ingrediente_id)));
                (partResp.ups_directas || []).forEach(u => STATE.selUpDirectasIds.add(Number(u.up_relacion_id)));
            }
        } catch (err) {
            STATE.previewError = err.message;
        } finally {
            STATE.cargandoInicial = false;
            renderModal();
        }
    };

    window.cerrarModalSustitucionIngrediente = function () {
        const modal = document.getElementById('modal-sustitucion-receta-ing');
        if (modal) modal.style.display = 'none';
    };

    window._sustIngToggle = function (tipo, id, checked) {
        const map = {
            mix: STATE.selMixIds,
            rec: STATE.selRecetaIngIds,
            up: STATE.selUpDirectasIds,
            nodo_cat: STATE.selNodosCatalogoIds,
            nodo_prop: STATE.selNodosPropuestasIds
        };
        const set = map[tipo];
        if (!set) return;
        if (checked) set.add(Number(id));
        else set.delete(Number(id));
        STATE.resultadoAplicado = null;
        if (totalSeleccionadoCount() === 0) {
            STATE.preview = null;
            renderModal();
        } else if (STATE.destinoId) {
            refrescarPreview();
        } else {
            renderModal();
        }
    };

    window._sustIngSelTodo = function (marcar) {
        STATE.selMixIds.clear();
        STATE.selRecetaIngIds.clear();
        STATE.selUpDirectasIds.clear();
        STATE.selNodosCatalogoIds.clear();
        STATE.selNodosPropuestasIds.clear();
        if (marcar && STATE.participacion) {
            (STATE.participacion.mixes || []).forEach(m => STATE.selMixIds.add(Number(m.mix_id)));
            (STATE.participacion.recetas_bunker || []).forEach(r => STATE.selRecetaIngIds.add(Number(r.receta_ingrediente_id)));
            (STATE.participacion.ups_directas || []).forEach(u => STATE.selUpDirectasIds.add(Number(u.up_relacion_id)));
        }
        STATE.resultadoAplicado = null;
        if (STATE.destinoId && marcar) refrescarPreview();
        else {
            STATE.preview = null;
            renderModal();
        }
    };

    window._sustIngBuscarDestino = function (val) {
        STATE.busquedaDestino = val || '';
        renderModal();
    };

    window._sustIngElegirDestino = function (id) {
        STATE.destinoId = Number(id);
        STATE.resultadoAplicado = null;
        refrescarPreview();
    };

    window._sustIngCambiarColision = function (modo) {
        STATE.modoColision = modo === 'CONSERVAR_DESTINO' ? 'CONSERVAR_DESTINO' : 'SUMAR';
        refrescarPreview();
    };

    window._sustIngSetMotivo = function (val) {
        STATE.motivo = val || '';
    };

    window._sustIngAplicar = async function () {
        if (STATE.aplicando) return;
        STATE.aplicando = true;
        renderModal();
        try {
            const resp = await fetch('/api/produccion/ingredientes/sustituir/aplicar', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    origen_ingrediente_id: STATE.origenId,
                    destino_ingrediente_id: STATE.destinoId,
                    selecciones: {
                        mix_ids: Array.from(STATE.selMixIds),
                        receta_ingredientes_ids: Array.from(STATE.selRecetaIngIds),
                        up_relacion_ids: Array.from(STATE.selUpDirectasIds),
                        nodos_catalogo_ids: Array.from(STATE.selNodosCatalogoIds),
                        nodos_propuestas_ids: Array.from(STATE.selNodosPropuestasIds),
                        sincronizar_up_custom: STATE.sincronizarUpCustom
                    },
                    modo_colision: STATE.modoColision,
                    motivo: STATE.motivo || null
                })
            });
            const data = await resp.json();
            if (!resp.ok || !data.ok) throw new Error(data.error || `HTTP ${resp.status}`);
            STATE.resultadoAplicado = data;

            if (typeof window.inicializarPizarra === 'function') {
                await window.inicializarPizarra(true);
            } else if (typeof window.inicializarSimulacion === 'function') {
                await window.inicializarSimulacion();
            } else if (typeof window.cargarIngredientes === 'function') {
                await window.cargarIngredientes();
            }
            if (typeof window.refrescarRadarCostos === 'function') {
                window.refrescarRadarCostos();
            }
        } catch (err) {
            STATE.previewError = err.message;
        } finally {
            STATE.aplicando = false;
            renderModal();
        }
    };

    window._sustIngIrACircuitoPizarra = function () {
        const r = STATE.resultadoAplicado;
        if (!r) return;
        const circ = r.circuitos_pizarra || {};
        const mixes = Array.isArray(circ.mixes) ? circ.mixes : [];
        const ldnPrincipal = Number(circ.ldn_principal || 0);
        window.cerrarModalSustitucionIngrediente();
        if (mixes.length > 0 && typeof window.abrirMixEspecificoEnLdn3 === 'function') {
            window.abrirMixEspecificoEnLdn3(mixes[0].mix_id);
        } else if (ldnPrincipal > 0 && typeof window.cambiarContextoLDN === 'function') {
            window.cambiarContextoLDN(ldnPrincipal);
        }
    };

    window._sustIngAbrirRadarAfectados = function () {
        const r = STATE.resultadoAplicado;
        if (!r || typeof window.abrirConsolaImpactoCascada !== 'function') return;
        window.cerrarModalSustitucionIngrediente();
        window.abrirConsolaImpactoCascada({
            skusEnfocados: r.skus_comerciales_afectados || [],
            etiquetaFiltro: `Reemplazo [#${r.origen?.id}] ${r.origen?.nombre} ➔ [#${r.destino?.id}] ${r.destino?.nombre}`
        });
    };
})();
