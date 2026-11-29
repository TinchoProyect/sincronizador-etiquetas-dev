/**
 * Funciones para gestionar la composición de ingredientes (mixes)
 */

let ingredientesLista = [];
let ingredienteSeleccionadoId = null; // Variable para guardar el ID del ingrediente seleccionado en el modal
let mixActual = null;

// Helper para normalizar texto (ignora acentos y mayúsculas)
function normalizar(texto) {
    if (!texto) return '';
    return texto
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .toLowerCase();
}

export function actualizarListaIngredientes(lista) {
    ingredientesLista = lista;
}

export async function esMix(ingredienteId) {
    try {
        const response = await fetch(`/api/produccion/ingredientes/${ingredienteId}/composicion`);
        if (response.status === 404) return false;
        if (!response.ok) throw new Error('Error al verificar composición');
        const data = await response.json();
        const ingredienteResponse = await fetch(`/api/produccion/ingredientes/${ingredienteId}`);
        if (!ingredienteResponse.ok) throw new Error('Error al obtener ingrediente');
        const ingrediente = await ingredienteResponse.json();
        return (data.composicion && data.composicion.length > 0) && !ingrediente.padre_id;
    } catch (error) {
        console.error('❌ Error al verificar si es mix:', error);
        return false;
    }
}

export async function actualizarEstadoMix(ingredienteId) {
    const tr = document.querySelector(`tr[data-id="${ingredienteId}"]`);
    if (!tr) return;

    const esMixStatus = tr.querySelector('.es-mix-status');
    const btnGestionar = tr.querySelector('.btn-gestionar-composicion');

    try {
        const tieneMix = await esMix(ingredienteId);
        const ingrediente = ingredientesLista.find(i => i.id === parseInt(ingredienteId));

        if (esMixStatus) esMixStatus.textContent = tieneMix ? 'Sí' : 'No (aún)';
        if (btnGestionar && ingrediente) {
            btnGestionar.style.display = (!ingrediente.padre_id) ? 'inline-block' : 'none';
        }
    } catch (error) {
        console.error('Error al actualizar estado mix:', error);
        if (esMixStatus) esMixStatus.textContent = 'Error';
    }
}

/**
 * Maneja el filtrado y la visualización de resultados de búsqueda de ingredientes en el modal de edición de mix.
 */
function manejarBusquedaMix() {
    const input = document.getElementById('buscar-ingrediente-mix');
    const listaResultados = document.getElementById('lista-resultados-mix');
    const query = input.value.trim();

    if (query.length < 1) {
        listaResultados.innerHTML = '';
        listaResultados.style.display = 'none';
        return;
    }

    const resultados = ingredientesLista.filter(ing => {
        if (Boolean(ing.es_mix || ing.esMix) || Number(ing.id) === Number(mixActual)) return false;
        if (window.LamdaBusqueda && typeof window.LamdaBusqueda.cumpleBusquedaIngredienteLamda === 'function') {
            return window.LamdaBusqueda.cumpleBusquedaIngredienteLamda(ing, query);
        }
        const tokens = normalizar(query).split(/\s+/).filter(Boolean);
        const corpus = normalizar(`${ing.nombre || ''} ${ing.codigo || ''} ${ing.id || ''} ${ing.articulo_vinculado_numero || ''}`);
        return tokens.every(token => corpus.includes(token));
    });

    listaResultados.innerHTML = '';
    if (resultados.length > 0) {
        resultados.forEach(ing => {
            const li = document.createElement('li');
            const stock = parseFloat(ing.stock_actual || 0).toFixed(2);
            const sectorDisplay = ing.sector_letra ? ` [Sector ${ing.sector_letra}]` : '';
            li.textContent = `${ing.nombre} - Stock: ${stock}${sectorDisplay}`;
            li.style.padding = '10px 15px';
            li.style.borderBottom = '1px solid #f1f5f9';
            li.style.cursor = 'pointer';
            li.style.borderRadius = '6px';
            li.style.transition = 'background 0.2s';
            li.onmouseover = () => { li.style.background = '#f8fafc'; li.style.color = '#2563eb'; li.style.fontWeight = '600'; };
            li.onmouseout = () => { li.style.background = 'transparent'; li.style.color = '#1e293b'; li.style.fontWeight = '400'; };

            li.addEventListener('click', () => {
                ingredienteSeleccionadoId = ing.id;
                input.value = ing.nombre;
                listaResultados.innerHTML = '';
                listaResultados.style.display = 'none';
            });

            listaResultados.appendChild(li);
        });
        listaResultados.style.display = 'block';
    } else {
        listaResultados.innerHTML = '<li style="padding: 10px 15px; color: #94a3b8; font-style: italic; text-align: center;">No se encontraron ingredientes</li>';
        listaResultados.style.display = 'block';
    }
}

/**
 * Calcula y actualiza el total de kilos en el modal
 */
function calcularYMostrarTotal() {
    const tbody = document.querySelector('#tabla-mix-ingredientes-body');
    if (!tbody) return;

    let total = 0;
    const filas = tbody.querySelectorAll('tr');

    filas.forEach(fila => {
        const celdaCantidad = fila.querySelector('td:nth-child(2)');
        if (celdaCantidad) {
            const textoCompleto = celdaCantidad.textContent.trim();
            // Extraer solo el número (ej: "2.5 Kilo" -> 2.5)
            const cantidad = parseFloat(textoCompleto.split(' ')[0]);
            if (!isNaN(cantidad)) {
                total += cantidad;
            }
        }
    });

    const elementoTotal = document.getElementById('total-kilos-mix');
    if (elementoTotal) {
        elementoTotal.textContent = `${total.toFixed(2)} Kilo`;
    }
}

// ==========================================
// STATE MANAGEMENT Y BUFFERING (UX FIX)
// ==========================================
let composicionVisual = [];
let pendientesApi = [];

function renderizarTablaMix(mixId) {
    const modal = document.getElementById('modal-mix');
    const thead = modal.querySelector('.tabla-mix-ingredientes thead');
    const tbody = modal.querySelector('#tabla-mix-ingredientes-body');
    const tfoot = modal.querySelector('.tabla-mix-ingredientes tfoot');
    if (!tbody || !thead || !tfoot) return;

    // Determinar si los precios y valores están habilitados en el sistema (Capa Visual Condicional)
    const mostrarValores = window.mostrarValoresMonetarios || localStorage.getItem('mostrarValoresMonetarios') === 'true';

    // 1. Renderizar cabecera de la tabla dinámicamente
    if (mostrarValores) {
        thead.innerHTML = `
            <tr>
                <th style="padding: 12px; text-align: left; color: #64748b; font-weight: 600;">Ingrediente</th>
                <th style="padding: 12px; text-align: left; color: #64748b; font-weight: 600;">Cantidad</th>
                <th style="padding: 12px; text-align: right; color: #64748b; font-weight: 600;">Costo Unitario</th>
                <th style="padding: 12px; text-align: right; color: #64748b; font-weight: 600;">Subtotal</th>
                <th></th>
            </tr>
        `;
    } else {
        thead.innerHTML = `
            <tr>
                <th style="padding: 12px; text-align: left; color: #64748b; font-weight: 600;">Ingrediente</th>
                <th style="padding: 12px; text-align: left; color: #64748b; font-weight: 600;">Cantidad</th>
                <th></th>
            </tr>
        `;
    }

    // 2. Renderizar cuerpo de la tabla y calcular subtotales dinámicos
    const currencyFormatter = new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS' });
    let totalKilos = 0;
    let totalCosto = 0;

    tbody.innerHTML = composicionVisual.map(item => {
        const cantidad = parseFloat(item.cantidad) || 0;
        totalKilos += cantidad;

        if (mostrarValores) {
            const costoUnitario = parseFloat(item.costo_patron) || 0;
            const subtotal = cantidad * costoUnitario;
            totalCosto += subtotal;

            const unitLabel = item.unidad_medida ? `/${item.unidad_medida}` : '';
            return `
                <tr>
                    <td style="padding: 12px; font-weight: 500;">${item.nombre_ingrediente}</td>
                    <td style="padding: 12px;">${item.cantidad} ${item.unidad_medida || ''}</td>
                    <td style="padding: 12px; text-align: right; font-family: monospace;">${currencyFormatter.format(costoUnitario)}${unitLabel}</td>
                    <td style="padding: 12px; text-align: right; font-family: monospace; font-weight: bold; color: #166534;">${currencyFormatter.format(subtotal)}</td>
                    <td style="text-align: right; padding: 12px; white-space: nowrap;">
                        <button
                            type="button"
                            onclick="window.cambiarIngredienteInPlaceMix(${mixId}, ${item.ingrediente_id}, ${cantidad})"
                            title="Cambiar este ingrediente conservando intactos los ${cantidad} ${item.unidad_medida || 'Kilo'}"
                            style="background: #ede9fe; border: 1px solid #c4b5fd; color: #5b21b6; font-size: 0.78rem; font-weight: 700; cursor: pointer; padding: 4px 8px; border-radius: 6px; margin-right: 6px;"
                        >⇄ Cambiar</button>
                        <button 
                            onclick="window.eliminarIngredienteDeMix(${mixId}, ${item.ingrediente_id})" 
                            class="btn-eliminar-ingrediente"
                            title="Eliminar ingrediente"
                            style="background: transparent; border: none; font-size: 1.2rem; cursor: pointer; transition: transform 0.2s;"
                            onmouseover="this.style.transform='scale(1.2)'"
                            onmouseout="this.style.transform='scale(1)'"
                        >❌</button>
                    </td>
                </tr>
            `;
        } else {
            return `
                <tr>
                    <td style="padding: 12px; font-weight: 500;">${item.nombre_ingrediente}</td>
                    <td style="padding: 12px;">${item.cantidad} ${item.unidad_medida || ''}</td>
                    <td style="text-align: right; padding: 12px; white-space: nowrap;">
                        <button
                            type="button"
                            onclick="window.cambiarIngredienteInPlaceMix(${mixId}, ${item.ingrediente_id}, ${cantidad})"
                            title="Cambiar este ingrediente conservando intactos los ${cantidad} ${item.unidad_medida || 'Kilo'}"
                            style="background: #ede9fe; border: 1px solid #c4b5fd; color: #5b21b6; font-size: 0.78rem; font-weight: 700; cursor: pointer; padding: 4px 8px; border-radius: 6px; margin-right: 6px;"
                        >⇄ Cambiar</button>
                        <button 
                            onclick="window.eliminarIngredienteDeMix(${mixId}, ${item.ingrediente_id})" 
                            class="btn-eliminar-ingrediente"
                            title="Eliminar ingrediente"
                            style="background: transparent; border: none; font-size: 1.2rem; cursor: pointer; transition: transform 0.2s;"
                            onmouseover="this.style.transform='scale(1.2)'"
                            onmouseout="this.style.transform='scale(1)'"
                        >❌</button>
                    </td>
                </tr>
            `;
        }
    }).join('');

    // 3. Renderizar pie de la tabla con consolidaciones acumuladas
    if (mostrarValores) {
        tfoot.innerHTML = `
            <tr class="fila-total" style="background: #f1f5f9; border-top: 2px solid #e2e8f0;">
                <td style="padding: 12px;"><strong>TOTALES</strong></td>
                <td style="padding: 12px;"><strong id="total-kilos-mix" style="color: #3b82f6;">${totalKilos.toFixed(2)} Kilo</strong></td>
                <td style="padding: 12px; text-align: right;"><span style="font-size: 0.72rem; color: #64748b; font-weight: 600; text-transform: uppercase;">Costo Total Mix:</span></td>
                <td style="padding: 12px; text-align: right;"><strong id="total-costo-mix" style="color: #15803d; font-family: monospace; font-size: 1.05rem;">${currencyFormatter.format(totalCosto)}</strong></td>
                <td></td>
            </tr>
        `;
    } else {
        tfoot.innerHTML = `
            <tr class="fila-total" style="background: #f1f5f9; border-top: 2px solid #e2e8f0;">
                <td style="padding: 12px;"><strong>TOTAL</strong></td>
                <td style="padding: 12px;"><strong id="total-kilos-mix" style="color: #3b82f6;">${totalKilos.toFixed(2)} Kilo</strong></td>
                <td></td>
            </tr>
        `;
    }

    const btnEliminarFormula = modal.querySelector('#btn-eliminar-formula');
    if (btnEliminarFormula) {
        btnEliminarFormula.style.display = (composicionVisual && composicionVisual.length > 0) ? 'inline-block' : 'none';
    }
}

// Sobrescribimos el abrirEdicionMix original para usar el Buffer
const oldAbrir = window.abrirEdicionMix;
export async function abrirEdicionMix(mixId) {
    const modal = document.getElementById('modal-mix');
    if (!modal) return;

    // Factory default reset
    const modalContent = modal.querySelector('.modal-content');
    if (modalContent) {
        modalContent.style.position = 'absolute';
        modalContent.style.top = '50%';
        modalContent.style.left = '50%';
        modalContent.style.transform = 'translate(-50%, -50%)';
        modalContent.style.margin = '0';
    }

    mixActual = mixId;
    ingredienteSeleccionadoId = null;
    pendientesApi = []; // RESET BUFFER
    composicionVisual = [];

    const cerrarModal = () => {
        const confirmacion = pendientesApi.length > 0 ? confirm('¿Descartar cambios no guardados?') : true;
        if (confirmacion) {
            modal.classList.remove('show');
            modal.style.display = 'none';
            modal.style.opacity = '0';
            modal.style.visibility = 'hidden';
            pendientesApi = []; // Wipe Buffer
        }
    };

    try {
        if (ingredientesLista.length === 0) {
            const response = await fetch('/api/produccion/ingredientes');
            if (response.ok) ingredientesLista = await response.json();
        }

        const compResponse = await fetch(`/api/produccion/ingredientes/${mixId}/composicion`);
        if (compResponse.ok) {
            const data = await compResponse.json();
            composicionVisual = Array.isArray(data.composicion) ? data.composicion : [];
            
            const titulo = modal.querySelector('#modal-mix-titulo') || modal.querySelector('h5');
            if (titulo) titulo.textContent = `Composición de: ${data.mix?.nombre || 'Mix'}`;
        }

        renderizarTablaMix(mixId);

        const inputBusqueda = document.getElementById('buscar-ingrediente-mix');
        if (inputBusqueda) {
            inputBusqueda.value = '';
            inputBusqueda.removeEventListener('input', manejarBusquedaMix);
            inputBusqueda.addEventListener('input', manejarBusquedaMix);
        }

        const btnAgregar = modal.querySelector('#btn-agregar-a-mix');
        if (btnAgregar) {
            btnAgregar.onclick = () => agregarIngredienteAMixTemp(mixId);
        }

        const btnGuardarMix = modal.querySelector('#btn-guardar-mix');
        if (btnGuardarMix) {
            btnGuardarMix.onclick = () => procesarGuardadoFinal(mixId);
        }

        const btnEliminarFormula = modal.querySelector('#btn-eliminar-formula');
        if (btnEliminarFormula) {
            btnEliminarFormula.onclick = async () => {
                const confirmed = confirm('¿Eliminar Fórmula? Se borrará por completo la receta de este ingrediente y pasará a ser un insumo simple.');
                if (confirmed) {
                    try {
                        if (window.eliminarComposicionMix) {
                            cerrarModal();
                            await window.eliminarComposicionMix(mixId);
                        } else {
                            const response = await fetch(`/api/produccion/ingredientes/${mixId}/composicion`, { method: 'DELETE' });
                            if (!response.ok) throw new Error('Error eliminando formula');
                            await fetch(`/api/produccion/ingredientes/${mixId}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ padre_id: null }) });
                            modal.classList.remove('show');
                            modal.style.display = 'none';
                            modal.style.opacity = '0';
                            modal.style.visibility = 'hidden';
                            pendientesApi = [];
                            alert('Fórmula eliminada');
                            if (typeof window.actualizarResumenIngredientes === 'function') {
                                await window.actualizarResumenIngredientes();
                            } else if (typeof window.cargarIngredientes === 'function') {
                                await window.cargarIngredientes();
                            } else {
                                location.reload();
                            }
                        }
                    } catch (error) { alert(error.message); }
                }
            };
        }

        modal.classList.add('show');
        modal.style.display = 'flex';
        modal.style.justifyContent = 'center';
        modal.style.alignItems = 'flex-start';
        modal.style.opacity = '1';
        modal.style.visibility = 'visible';

        // Cierre con Cancelar o X (Destruye temporal)
        const closeBtns = modal.querySelectorAll('.close-modal, .close-modal-btn');
        closeBtns.forEach((b) => {
            b.onclick = cerrarModal;
        });

        // Cierre al hacer click fuera del contenido (backdrop)
        modal.onclick = (e) => {
            if (e.target === modal) {
                cerrarModal();
            }
        };

    } catch (error) {
        console.error('Error al abrir edición:', error);
    }
}

// Agregar temporalmente (No toca la base de datos)
function agregarIngredienteAMixTemp(mixId) {
    const cantidadInput = document.getElementById('cantidad-ingrediente-mix');
    const cantidad = parseFloat(cantidadInput.value.replace(',', '.'));

    if (!ingredienteSeleccionadoId) {
        alert('Seleccione un ingrediente de la lista de búsqueda.');
        return;
    }
    if (!cantidad || cantidad <= 0) {
        alert('Ingrese una cantidad válida.');
        return;
    }
    
    if (composicionVisual.some(c => c.ingrediente_id === ingredienteSeleccionadoId)) {
        alert('El ingrediente ya se encuentra en la receta.');
        return;
    }

    const ingDB = ingredientesLista.find(i => i.id === ingredienteSeleccionadoId);
    if (!ingDB) return;

    // Agregar a visual (preservando el costo_patron para cálculos dinámicos)
    composicionVisual.push({
        ingrediente_id: ingredienteSeleccionadoId,
        nombre_ingrediente: ingDB.nombre,
        cantidad: cantidad,
        unidad_medida: ingDB.unidad_medida || 'Kilo',
        costo_patron: parseFloat(ingDB.costo_patron || 0.00)
    });

    // Agregar a buffer API
    pendientesApi.push({ type: 'POST', ingredienteId: ingredienteSeleccionadoId, cantidad: cantidad });

    renderizarTablaMix(mixId);

    // Clean inputs
    cantidadInput.value = '';
    document.getElementById('buscar-ingrediente-mix').value = '';
    ingredienteSeleccionadoId = null;
}

// Eliminar temporalmente (No toca la base de datos aun)
window.eliminarIngredienteDeMix = (mixId, ingredienteId) => {
    // Remover de visual
    composicionVisual = composicionVisual.filter(c => c.ingrediente_id !== ingredienteId);

    // Modificar buffer API
    const postIndex = pendientesApi.findIndex(p => p.type === 'POST' && p.ingredienteId === ingredienteId);
    if (postIndex !== -1) {
        // Era un agregado nuevo temporal, simplemente lo deshacemos
        pendientesApi.splice(postIndex, 1);
    } else {
        // Era un ingrediente ya existente en la BD, lo encolamos para eliminación oficial
        pendientesApi.push({ type: 'DELETE', ingredienteId: ingredienteId });
    }

    renderizarTablaMix(mixId);
};

// ==========================================
// PROCESAMIENTO FINAL LOTEADO (AL GUARDAR)
// ==========================================
async function procesarGuardadoFinal(mixId) {
    const modal = document.getElementById('modal-mix');
    const btnGuardarMix = modal.querySelector('#btn-guardar-mix');
    
    const forzarCierre = () => {
        modal.classList.remove('show');
        modal.style.display = 'none';
        modal.style.opacity = '0';
        modal.style.visibility = 'hidden';
        pendientesApi = [];
    };

    if (pendientesApi.length === 0) {
        // Nada que guardar, cerramos
        forzarCierre();
        return;
    }

    btnGuardarMix.disabled = true;
    btnGuardarMix.textContent = 'Procesando...';

    try {
        for (let task of pendientesApi) {
            if (task.type === 'POST') {
                const response = await fetch(`/api/produccion/ingredientes/${mixId}/composicion`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ ingrediente_id: task.ingredienteId, cantidad: task.cantidad })
                });
                if (response.ok) {
                    await fetch(`/api/produccion/ingredientes/${task.ingredienteId}`, {
                        method: 'PUT',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ padre_id: mixId })
                    });
                }
            } else if (task.type === 'DELETE') {
                const response = await fetch(`/api/produccion/ingredientes/${mixId}/composicion/${task.ingredienteId}`, { 
                    method: 'DELETE' 
                });
                if (response.ok) {
                    await fetch(`/api/produccion/ingredientes/${task.ingredienteId}`, {
                        method: 'PUT',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ padre_id: null })
                    });
                }
            }
        }
        
        // Finalizamos
        forzarCierre();
        
        if (window.actualizarResumenIngredientes) {
            await window.actualizarResumenIngredientes();
        } else if (window.cargarIngredientes) {
            await window.cargarIngredientes();
        }

    } catch (error) {
        console.error("Error validando guardado:", error);
        alert("Ocurrió un error al guardar la composición: " + error.message);
    } finally {
        btnGuardarMix.disabled = false;
        btnGuardarMix.textContent = 'Guardar Receta';
    }
}

window.cambiarIngredienteInPlaceMix = async function (mixId, origenIngredienteId, cantidadActual) {
    if (pendientesApi.length > 0) {
        alert('Guardá o descartá primero los cambios pendientes del modal antes de ejecutar un reemplazo in-place.');
        return;
    }
    const origenObj = composicionVisual.find(c => Number(c.ingrediente_id) === Number(origenIngredienteId))
        || ingredientesLista.find(i => Number(i.id) === Number(origenIngredienteId));
    const origenNombre = origenObj?.nombre_ingrediente || origenObj?.nombre || `#${origenIngredienteId}`;
    const unidad = origenObj?.unidad_medida || 'Kilo';
    const cantFmt = Number(cantidadActual || 0).toFixed(2);

    const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    const candidatos = (ingredientesLista || []).filter(i =>
        Number(i.id) !== Number(origenIngredienteId) &&
        Number(i.id) !== Number(mixId) &&
        !Boolean(i.es_mix || i.esMix)
    );

    if (typeof Swal === 'undefined') {
        alert('SweetAlert2 no disponible');
        return;
    }

    let destinoSelId = null;
    let modoColisionSel = 'SUMAR';

    const { isConfirmed } = await Swal.fire({
        title: `⇄ Cambiar ingrediente en este Mix`,
        width: 620,
        html: `
            <div style="text-align:left;font-size:0.86rem;">
                <div style="padding:10px 12px;border-radius:8px;background:#f5f3ff;border:1px solid #c4b5fd;color:#3b0764;margin-bottom:10px;">
                    <div><strong>Origen:</strong> [#${origenIngredienteId}] ${esc(origenNombre)}</div>
                    <div style="margin-top:3px;"><strong>Cantidad preservada:</strong> <strong>${cantFmt} ${esc(unidad)}</strong></div>
                </div>
                <input type="text" id="swal-mix-reemp-buscar" class="swal2-input" placeholder="Buscar reemplazo (ej: pasa rubia, damasco, #35)..." style="margin:0 0 8px 0;width:100%;box-sizing:border-box;">
                <div id="swal-mix-reemp-lista" style="max-height:210px;overflow-y:auto;border:1px solid #e2e8f0;border-radius:8px;"></div>
                <div id="swal-mix-reemp-colision" style="display:none;margin-top:10px;padding:10px;border-radius:8px;background:#fffbeb;border:1px solid #fcd34d;color:#78350f;font-size:0.82rem;"></div>
            </div>
        `,
        showCancelButton: true,
        confirmButtonText: '⇄ Confirmar cambio y recalcular Mix',
        cancelButtonText: 'Cancelar',
        confirmButtonColor: '#6d28d9',
        didOpen: () => {
            const inp = document.getElementById('swal-mix-reemp-buscar');
            const listEl = document.getElementById('swal-mix-reemp-lista');
            const colEl = document.getElementById('swal-mix-reemp-colision');

            const renderCands = () => {
                const q = (inp.value || '').trim();
                const matches = candidatos.filter(i => {
                    if (!q) return true;
                    if (window.LamdaBusqueda && typeof window.LamdaBusqueda.cumpleBusquedaIngredienteLamda === 'function') {
                        return window.LamdaBusqueda.cumpleBusquedaIngredienteLamda(i, q);
                    }
                    const hay = normalizar(`${i.nombre || ''} ${i.codigo || ''} ${i.id || ''}`);
                    return normalizar(q).split(/\s+/).filter(Boolean).every(t => hay.includes(t));
                }).slice(0, 40);

                if (matches.length === 0) {
                    listEl.innerHTML = `<div style="padding:12px;text-align:center;color:#94a3b8;">Sin coincidencias</div>`;
                    return;
                }
                listEl.innerHTML = matches.map(c => {
                    const sel = Number(destinoSelId) === Number(c.id);
                    const enMix = composicionVisual.find(x => Number(x.ingrediente_id) === Number(c.id));
                    return `
                        <div class="swal-mix-cand" data-id="${c.id}" style="padding:8px 10px;border-bottom:1px solid #f1f5f9;cursor:pointer;display:flex;justify-content:space-between;align-items:center;gap:8px;background:${sel ? '#ede9fe' : '#fff'};">
                            <div>
                                <strong style="color:#1e293b;">[#${c.id}] ${esc(c.nombre)}</strong>
                                ${enMix ? `<span style="margin-left:6px;font-size:0.72rem;background:#fef3c7;color:#92400e;padding:1px 6px;border-radius:4px;font-weight:700;">Ya está (${Number(enMix.cantidad).toFixed(2)} ${esc(unidad)})</span>` : ''}
                            </div>
                            <span style="font-size:0.78rem;color:#475569;font-family:monospace;white-space:nowrap;">Stock: ${Number(c.stock_actual || 0).toFixed(2)} · $${Number(c.costo_patron || 0).toLocaleString('es-AR', { minimumFractionDigits: 2 })}</span>
                        </div>
                    `;
                }).join('');

                listEl.querySelectorAll('.swal-mix-cand').forEach(row => {
                    row.onclick = () => {
                        destinoSelId = Number(row.getAttribute('data-id'));
                        const colItem = composicionVisual.find(x => Number(x.ingrediente_id) === destinoSelId);
                        if (colItem) {
                            const suma = (Number(colItem.cantidad || 0) + Number(cantidadActual || 0)).toFixed(2);
                            colEl.style.display = 'block';
                            colEl.innerHTML = `
                                <div style="font-weight:700;margin-bottom:6px;">⚠️ Colisión detectada: [${esc(colItem.nombre_ingrediente)}] ya está en este Mix con ${Number(colItem.cantidad).toFixed(2)} ${esc(unidad)}.</div>
                                <label style="display:block;margin-bottom:4px;cursor:pointer;">
                                    <input type="radio" name="swal_mix_col_mode" value="SUMAR" ${modoColisionSel === 'SUMAR' ? 'checked' : ''}> Sumar cantidades (${Number(colItem.cantidad).toFixed(2)} + ${cantFmt} = <strong>${suma} ${esc(unidad)}</strong>)
                                </label>
                                <label style="display:block;cursor:pointer;">
                                    <input type="radio" name="swal_mix_col_mode" value="CONSERVAR_DESTINO" ${modoColisionSel === 'CONSERVAR_DESTINO' ? 'checked' : ''}> Conservar cantidad actual del destino (${Number(colItem.cantidad).toFixed(2)} ${esc(unidad)}) y quitar origen
                                </label>
                            `;
                            colEl.querySelectorAll('input[name="swal_mix_col_mode"]').forEach(r => {
                                r.onchange = () => { modoColisionSel = r.value; };
                            });
                        } else {
                            colEl.style.display = 'none';
                            colEl.innerHTML = '';
                        }
                        renderCands();
                    };
                });
            };
            inp.addEventListener('input', renderCands);
            renderCands();
        },
        preConfirm: () => {
            if (!destinoSelId) {
                Swal.showValidationMessage('Seleccioná un ingrediente de reemplazo.');
                return false;
            }
            return true;
        }
    });

    if (!isConfirmed || !destinoSelId) return;

    Swal.fire({ title: 'Aplicando reemplazo...', allowOutsideClick: false, didOpen: () => Swal.showLoading() });
    try {
        const resp = await fetch('/api/produccion/ingredientes/sustituir/aplicar', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                origen_ingrediente_id: Number(origenIngredienteId),
                destino_ingrediente_id: Number(destinoSelId),
                selecciones: {
                    mix_ids: [Number(mixId)],
                    receta_ingredientes_ids: [],
                    sincronizar_up_custom: true
                },
                modo_colision: modoColisionSel,
                motivo: `Reemplazo in-place desde Composición Mix #${mixId}`
            })
        });
        const data = await resp.json();
        if (!resp.ok || !data.ok) throw new Error(data.error || data.message || `HTTP ${resp.status}`);

        // Refrescar composición del modal y grilla principal
        const compResponse = await fetch(`/api/produccion/ingredientes/${mixId}/composicion`);
        if (compResponse.ok) {
            const cData = await compResponse.json();
            composicionVisual = Array.isArray(cData.composicion) ? cData.composicion : [];
            renderizarTablaMix(mixId);
        }
        if (window.actualizarResumenIngredientes) await window.actualizarResumenIngredientes();
        else if (window.cargarIngredientes) await window.cargarIngredientes();

        const skusCount = (data.skus_comerciales_afectados || []).length;
        const mixDelta = (data.costos_actualizados?.mixes || []).find(m => Number(m.ingrediente_id) === Number(mixId));
        const resSw = await Swal.fire({
            icon: 'success',
            title: 'Ingrediente reemplazado',
            html: `<div style="font-size:0.9rem;">
                <p>Fórmula actualizada conservando kilajes.</p>
                ${mixDelta ? `<p style="margin-top:6px;">Nuevo costo Mix: <strong>$${Number(mixDelta.costo_actual).toLocaleString('es-AR', { minimumFractionDigits: 2 })} → $${Number(mixDelta.costo_nuevo).toLocaleString('es-AR', { minimumFractionDigits: 2 })}/kg</strong></p>` : ''}
                ${skusCount > 0 ? `<p style="margin-top:6px;color:#475569;font-size:0.82rem;">Impacta en <strong>${skusCount}</strong> artículo(s) Búnker (precios de venta no modificados).</p>` : ''}
            </div>`,
            showCancelButton: skusCount > 0,
            confirmButtonText: 'Aceptar',
            cancelButtonText: '🕸️ Revisar en Pizarra / Radar'
        });
        if (resSw.dismiss === Swal.DismissReason.cancel && skusCount > 0) {
            const urlPizarra = `/pages/pizarra-simulacion.html?sustituir_ingrediente_id=${Number(destinoSelId)}`;
            window.open(urlPizarra, '_blank');
        }
    } catch (err) {
        Swal.fire('Error al reemplazar', err.message, 'error');
    }
};

window.abrirEdicionMix = abrirEdicionMix;
window.actualizarEstadoMix = actualizarEstadoMix;
window.actualizarListaIngredientes = actualizarListaIngredientes;
