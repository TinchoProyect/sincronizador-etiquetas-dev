/**
 * Módulo para gestionar la absorción de remanentes y sustitución de ingredientes
 * en carros de producción interna (en_preparacion y preparado).
 */

const estadoSustitucion = {
    ingredienteDestino: null,
    ingredienteOrigen: null,
    cantidadFaltante: 0,
    requeridoCarro: 0,
    yaSustituido: 0,
    cupoRestante: 0,
    estadoCarro: 'en_preparacion',
    ingredientesDisponibles: [],
    carroId: null,
    usuarioId: null
};

const EPSILON_NUM = 0.0001;
const round4 = (n) => Number((Number(n || 0)).toFixed(4));

function normalizeUnit(u) {
    const val = (u || '').toString().trim().toLowerCase();
    if (val === 'kg' || val === 'kilos' || val === 'kilo') return 'kilo';
    if (val === 'g' || val === 'gr' || val === 'gramo' || val === 'gramos') return 'gramos';
    if (val === 'u' || val === 'un' || val === 'unidad' || val === 'unidades') return 'unidad';
    return val;
}

function normalizeText(text) {
    return String(text || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase();
}

function escaparHtml(str) {
    return String(str || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

function actualizarCabeceraDestinoUI() {
    const elNombre = document.getElementById('sustitucion-ingrediente-destino-nombre');
    const elReq = document.getElementById('sustitucion-requerido-carro');
    const elYa = document.getElementById('sustitucion-ya-sustituido');
    const elCupo = document.getElementById('sustitucion-cupo-restante');
    const elMaxCupo = document.getElementById('sustitucion-max-cupo');
    const elFaltWrap = document.getElementById('sustitucion-faltante-wrap');
    const elFaltVal = document.getElementById('sustitucion-cantidad-faltante');
    const elUnidadDest = document.getElementById('sustitucion-unidad-destino');
    const elEstadoBadge = document.getElementById('sustitucion-estado-badge');

    const unidad = estadoSustitucion.ingredienteDestino?.unidad || 'kg';
    if (elNombre) elNombre.textContent = estadoSustitucion.ingredienteDestino?.nombre || '';
    if (elReq) elReq.textContent = Number(estadoSustitucion.requeridoCarro || 0).toFixed(2);
    if (elYa) elYa.textContent = Number(estadoSustitucion.yaSustituido || 0).toFixed(2);
    if (elCupo) elCupo.textContent = Number(estadoSustitucion.cupoRestante || 0).toFixed(2);
    if (elMaxCupo) elMaxCupo.textContent = Number(estadoSustitucion.cupoRestante || 0).toFixed(2);

    document.querySelectorAll('.sustitucion-unidad-ref').forEach(el => {
        el.textContent = unidad;
    });

    if (elFaltWrap && elFaltVal && elUnidadDest) {
        if (estadoSustitucion.cantidadFaltante > 0.005) {
            elFaltWrap.style.display = 'block';
            elFaltVal.textContent = Number(estadoSustitucion.cantidadFaltante).toFixed(2);
            elUnidadDest.textContent = unidad;
        } else {
            elFaltWrap.style.display = 'none';
        }
    }

    if (elEstadoBadge) {
        if (estadoSustitucion.estadoCarro === 'preparado') {
            elEstadoBadge.style.display = 'inline-block';
            elEstadoBadge.textContent = '⚡ En caliente (carro preparado)';
        } else {
            elEstadoBadge.style.display = 'none';
            elEstadoBadge.textContent = '';
        }
    }
}

/**
 * Abre el modal de absorción de remanentes / sustitución de ingredientes
 * @param {number} ingredienteDestinoId
 * @param {number} cantidadFaltante
 * @param {string} nombreDestino
 * @param {string} unidadDestino
 * @param {number|null} cantidadRequerida
 */
export async function abrirModalSustitucion(ingredienteDestinoId, cantidadFaltante = 0, nombreDestino = '', unidadDestino = 'Kilo', cantidadRequerida = null) {
    try {
        const carroId = document.getElementById('workspace-container')?.dataset?.carroId || sessionStorage.getItem('carroActivo');
        const colaboradorData = localStorage.getItem('colaboradorActivo');

        if (!carroId || !colaboradorData) {
            mostrarError('No hay carro activo o usuario seleccionado');
            return;
        }

        const colaborador = JSON.parse(colaboradorData);
        const faltanteNum = Math.max(0, parseFloat(cantidadFaltante) || 0);
        const reqNum = (cantidadRequerida !== null && cantidadRequerida !== undefined && !isNaN(parseFloat(cantidadRequerida)))
            ? Math.max(0, parseFloat(cantidadRequerida))
            : faltanteNum;

        estadoSustitucion.ingredienteDestino = {
            id: Number(ingredienteDestinoId),
            nombre: nombreDestino,
            unidad: unidadDestino || 'Kilo'
        };
        estadoSustitucion.cantidadFaltante = faltanteNum;
        estadoSustitucion.requeridoCarro = reqNum;
        estadoSustitucion.yaSustituido = 0;
        estadoSustitucion.cupoRestante = reqNum;
        estadoSustitucion.estadoCarro = window._carroActivoInfo?.estado || 'en_preparacion';
        estadoSustitucion.carroId = Number(carroId);
        estadoSustitucion.usuarioId = Number(colaborador.id);
        estadoSustitucion.ingredienteOrigen = null;

        // Reset UI
        const buscarInput = document.getElementById('sustitucion-buscar-origen');
        const contCant = document.getElementById('sustitucion-cantidad-container');
        const btnConfirmar = document.getElementById('sustitucion-btn-confirmar');
        const previewBox = document.getElementById('sustitucion-preview-balanza');
        const restBox = document.getElementById('sustitucion-faltante-restante');
        if (buscarInput) buscarInput.value = '';
        if (contCant) contCant.style.display = 'none';
        if (btnConfirmar) btnConfirmar.disabled = true;
        if (previewBox) { previewBox.style.display = 'none'; previewBox.innerHTML = ''; }
        if (restBox) restBox.style.display = 'none';
        limpiarMensajeValidacion();
        actualizarCabeceraDestinoUI();

        // Mostrar modal y cargar datos reales del backend en paralelo
        const modal = document.getElementById('modal-sustitucion-ingredientes');
        modal.classList.add('show');
        document.body.style.overflow = 'hidden';

        await cargarDatosSustitucion();
    } catch (error) {
        console.error('Error al abrir modal de sustitución:', error);
        mostrarError('No se pudo abrir el modal de sustitución');
    }
}

function cerrarModalSustitucion() {
    const modal = document.getElementById('modal-sustitucion-ingredientes');
    if (modal) modal.classList.remove('show');
    document.body.style.overflow = '';

    estadoSustitucion.ingredienteDestino = null;
    estadoSustitucion.ingredienteOrigen = null;
    estadoSustitucion.cantidadFaltante = 0;
    estadoSustitucion.requeridoCarro = 0;
    estadoSustitucion.yaSustituido = 0;
    estadoSustitucion.cupoRestante = 0;
    estadoSustitucion.ingredientesDisponibles = [];

    const buscarInput = document.getElementById('sustitucion-buscar-origen');
    const cantInput = document.getElementById('sustitucion-cantidad-input');
    const contCant = document.getElementById('sustitucion-cantidad-container');
    const previewBox = document.getElementById('sustitucion-preview-balanza');
    if (buscarInput) buscarInput.value = '';
    if (cantInput) cantInput.value = '';
    if (contCant) contCant.style.display = 'none';
    if (previewBox) { previewBox.style.display = 'none'; previewBox.innerHTML = ''; }
    limpiarMensajeValidacion();
}

async function cargarDatosSustitucion() {
    try {
        const [respIng, respSust] = await Promise.all([
            fetch(`/api/produccion/ingredientes-con-stock?carroId=${estadoSustitucion.carroId}`),
            fetch(`/api/produccion/carro/${estadoSustitucion.carroId}/sustituciones`)
        ]);

        if (!respIng.ok) {
            throw new Error('Error al obtener ingredientes con stock');
        }

        if (respSust.ok) {
            const dataSust = await respSust.json();
            if (dataSust.estado_carro) estadoSustitucion.estadoCarro = dataSust.estado_carro;
            const infoDest = dataSust.resumen_por_destino?.[estadoSustitucion.ingredienteDestino.id];
            if (infoDest) {
                estadoSustitucion.requeridoCarro = round4(infoDest.requerido);
                estadoSustitucion.yaSustituido = round4(infoDest.sustituido_total);
                estadoSustitucion.cupoRestante = round4(infoDest.cupo_restante);
            }
        }

        actualizarCabeceraDestinoUI();

        const ingredientes = await respIng.json();
        const destUnit = normalizeUnit(estadoSustitucion.ingredienteDestino.unidad);

        estadoSustitucion.ingredientesDisponibles = (Array.isArray(ingredientes) ? ingredientes : []).filter(ing => {
            if (Number(ing.id) === Number(estadoSustitucion.ingredienteDestino.id)) return false;
            if (ing.es_insumo === true) return false;
            if (normalizeUnit(ing.unidad_medida) !== destUnit) return false;
            if (parseFloat(ing.stock_actual) < 0.005) return false;
            const nombreNormalizado = String(ing.nombre || '').toLowerCase();
            if (nombreNormalizado.includes('(mix)')) return false;
            return true;
        });

        filtrarIngredientes();

        if (estadoSustitucion.cupoRestante <= EPSILON_NUM) {
            mostrarMensajeValidacion(
                `El requerimiento de "${estadoSustitucion.ingredienteDestino.nombre}" en este carro (${estadoSustitucion.requeridoCarro.toFixed(2)} ${estadoSustitucion.ingredienteDestino.unidad}) ya está cubierto al 100% con sustituciones/remanentes.`,
                'warning'
            );
        }
    } catch (error) {
        console.error('Error al cargar datos de sustitución:', error);
        mostrarError('No se pudieron cargar los ingredientes disponibles');
    }
}

function renderizarListaIngredientes(ingredientes) {
    const contenedor = document.getElementById('sustitucion-lista-ingredientes');
    if (!contenedor) return;

    if (!ingredientes || ingredientes.length === 0) {
        contenedor.innerHTML = `
            <div class="no-ingredientes-disponibles">
                <div class="icono">📦</div>
                <p>No hay ingredientes alimenticios disponibles con la misma unidad de medida (${escaparHtml(estadoSustitucion.ingredienteDestino?.unidad || '')})</p>
            </div>
        `;
        return;
    }

    const cupo = Number(estadoSustitucion.cupoRestante || 0);
    let html = '';
    ingredientes.forEach(ing => {
        const stockActual = parseFloat(ing.stock_actual) || 0;
        const sectorTxt = ing.sector_codigo
            ? `Sector ${ing.sector_codigo}`
            : (ing.sector_letra || 'Sin sector');
        const badgeCero = (cupo > 0 && stockActual <= cupo + EPSILON_NUM)
            ? `<span class="badge-remanente-cero" title="Todo el saldo cabe en este carro">⚡ Barrer a 0</span>`
            : '';

        html += `
            <div class="ingrediente-origen-item" data-ingrediente-id="${ing.id}" onclick="seleccionarIngredienteOrigen(${ing.id})">
                <div>
                    <div class="nombre">
                        ${escaparHtml(ing.nombre)}
                        <span class="sector-badge-sust">${escaparHtml(sectorTxt)}</span>
                        ${badgeCero}
                    </div>
                </div>
                <div style="white-space: nowrap;">
                    <span class="stock">${stockActual.toFixed(2)}</span>
                    <span class="unidad">${escaparHtml(ing.unidad_medida)}</span>
                </div>
            </div>
        `;
    });

    contenedor.innerHTML = html;
}

window.seleccionarIngredienteOrigen = function (ingredienteId) {
    const ingrediente = estadoSustitucion.ingredientesDisponibles.find(ing => Number(ing.id) === Number(ingredienteId));
    if (!ingrediente) return;

    const stockActual = round4(parseFloat(ingrediente.stock_actual) || 0);
    estadoSustitucion.ingredienteOrigen = {
        ...ingrediente,
        stock_actual: stockActual
    };

    document.querySelectorAll('.ingrediente-origen-item').forEach(item => {
        item.classList.remove('selected');
    });
    const elItem = document.querySelector(`[data-ingrediente-id="${ingredienteId}"]`);
    if (elItem) elItem.classList.add('selected');

    const contenedorCantidad = document.getElementById('sustitucion-cantidad-container');
    if (contenedorCantidad) contenedorCantidad.style.display = 'block';

    document.getElementById('sustitucion-max-disponible').textContent = stockActual.toFixed(2);
    document.getElementById('sustitucion-unidad-max').textContent = ingrediente.unidad_medida;
    document.getElementById('sustitucion-unidad-input').textContent = ingrediente.unidad_medida;
    const elMaxCupo = document.getElementById('sustitucion-max-cupo');
    if (elMaxCupo) elMaxCupo.textContent = `${estadoSustitucion.cupoRestante.toFixed(2)} ${estadoSustitucion.ingredienteDestino.unidad}`;

    // Sugerir inteligentemente: si hay faltante, cubrir faltante; si no hay faltante (caso barrido de remanente), sugerir todo el saldo del origen topeado al cupo del carro
    const baseSugerida = estadoSustitucion.cantidadFaltante > 0.005
        ? estadoSustitucion.cantidadFaltante
        : stockActual;
    const cantidadSugerida = Math.max(0, round4(Math.min(baseSugerida, stockActual, estadoSustitucion.cupoRestante)));

    const inputCant = document.getElementById('sustitucion-cantidad-input');
    inputCant.value = cantidadSugerida > 0 ? cantidadSugerida.toFixed(2) : '';
    inputCant.max = Math.min(stockActual, estadoSustitucion.cupoRestante);

    validarCantidad();
};

function actualizarPreviewBalanza(cantidad) {
    const previewBox = document.getElementById('sustitucion-preview-balanza');
    if (!previewBox) return;

    const origen = estadoSustitucion.ingredienteOrigen;
    const destino = estadoSustitucion.ingredienteDestino;
    if (!origen || !destino || !cantidad || cantidad <= 0) {
        previewBox.style.display = 'none';
        previewBox.innerHTML = '';
        return;
    }

    const stockDespues = Math.max(0, round4(origen.stock_actual - cantidad));
    const totalSustituido = round4(estadoSustitucion.yaSustituido + cantidad);
    const netoPrincipal = Math.max(0, round4(estadoSustitucion.requeridoCarro - totalSustituido));
    const unidad = origen.unidad_medida || destino.unidad || 'kg';
    const marcaCero = stockDespues <= 0.005 ? ' <strong>(queda en cero ✓)</strong>' : '';

    previewBox.style.display = 'block';
    previewBox.innerHTML = `
        <div>📦 <strong>${escaparHtml(origen.nombre)}:</strong> ${origen.stock_actual.toFixed(2)} → ${stockDespues.toFixed(2)} ${escaparHtml(unidad)}${marcaCero}</div>
        <div>⚖️ <strong>Balanza para este carro:</strong> ${netoPrincipal.toFixed(2)} ${escaparHtml(unidad)} <strong>${escaparHtml(destino.nombre)}</strong> + ${totalSustituido.toFixed(2)} ${escaparHtml(unidad)} sustituido/remanente = ${estadoSustitucion.requeridoCarro.toFixed(2)} ${escaparHtml(unidad)}</div>
    `;
}

function validarCantidad() {
    const input = document.getElementById('sustitucion-cantidad-input');
    const cantidad = parseFloat(String(input.value || '').replace(',', '.'));
    const btnConfirmar = document.getElementById('sustitucion-btn-confirmar');
    const origen = estadoSustitucion.ingredienteOrigen;

    limpiarMensajeValidacion();
    input.style.borderColor = '';

    if (!origen) {
        btnConfirmar.disabled = true;
        actualizarPreviewBalanza(0);
        actualizarCupoRestanteUI(0);
        return false;
    }

    if (estadoSustitucion.cupoRestante <= EPSILON_NUM) {
        mostrarMensajeValidacion('El cupo de este ingrediente en el carro ya está cubierto por completo.', 'error');
        btnConfirmar.disabled = true;
        actualizarPreviewBalanza(0);
        actualizarCupoRestanteUI(0);
        return false;
    }

    if (!cantidad || isNaN(cantidad) || cantidad <= 0) {
        mostrarMensajeValidacion('Debe ingresar una cantidad mayor a 0', 'error');
        input.style.borderColor = '#dc3545';
        btnConfirmar.disabled = true;
        actualizarPreviewBalanza(0);
        actualizarCupoRestanteUI(0);
        return false;
    }

    if (cantidad > origen.stock_actual + EPSILON_NUM) {
        mostrarMensajeValidacion(
            `❌ La cantidad no puede exceder el saldo disponible (${origen.stock_actual.toFixed(2)} ${origen.unidad_medida})`,
            'error'
        );
        input.style.borderColor = '#dc3545';
        btnConfirmar.disabled = true;
        actualizarPreviewBalanza(0);
        actualizarCupoRestanteUI(0);
        return false;
    }

    if (cantidad > estadoSustitucion.cupoRestante + EPSILON_NUM) {
        mostrarMensajeValidacion(
            `❌ La cantidad (${cantidad.toFixed(2)}) supera el cupo restante requerido por el carro (${estadoSustitucion.cupoRestante.toFixed(2)} ${estadoSustitucion.ingredienteDestino.unidad}).`,
            'error'
        );
        input.style.borderColor = '#dc3545';
        btnConfirmar.disabled = true;
        actualizarPreviewBalanza(0);
        actualizarCupoRestanteUI(0);
        return false;
    }

    actualizarPreviewBalanza(cantidad);
    actualizarCupoRestanteUI(cantidad);
    btnConfirmar.disabled = false;
    return true;
}

function actualizarCupoRestanteUI(cantidadAsignada) {
    const contenedor = document.getElementById('sustitucion-faltante-restante');
    const valorSpan = document.getElementById('sustitucion-faltante-restante-valor');
    const unidadSpan = document.getElementById('sustitucion-faltante-restante-unidad');
    if (!contenedor || !valorSpan || !unidadSpan) return;

    const netoPrincipal = Math.max(0, round4(estadoSustitucion.cupoRestante - cantidadAsignada));
    valorSpan.textContent = netoPrincipal.toFixed(2);
    unidadSpan.textContent = estadoSustitucion.ingredienteDestino?.unidad || 'kg';

    if (cantidadAsignada > 0) {
        contenedor.style.display = 'flex';
        if (netoPrincipal <= 0.01) {
            contenedor.classList.add('completo');
            valorSpan.textContent = '0.00';
        } else {
            contenedor.classList.remove('completo');
        }
    } else {
        contenedor.style.display = 'none';
    }
}

function mostrarMensajeValidacion(mensaje, tipo) {
    const contenedor = document.getElementById('sustitucion-mensaje-validacion');
    if (!contenedor) return;
    contenedor.textContent = mensaje;
    contenedor.className = `mensaje-validacion ${tipo}`;
}

function limpiarMensajeValidacion() {
    const contenedor = document.getElementById('sustitucion-mensaje-validacion');
    if (!contenedor) return;
    contenedor.textContent = '';
    contenedor.className = 'mensaje-validacion';
}

async function confirmarSustitucion() {
    const btnConfirmar = document.getElementById('sustitucion-btn-confirmar');
    const loader = document.getElementById('sustitucion-loading');

    try {
        if (!validarCantidad()) return;

        const valorInput = document.getElementById('sustitucion-cantidad-input').value;
        const cantidad = parseFloat(String(valorInput || '').replace(',', '.'));
        const origen = estadoSustitucion.ingredienteOrigen;
        const destino = estadoSustitucion.ingredienteDestino;

        loader.classList.add('show');
        btnConfirmar.disabled = true;

        const response = await fetch('/api/produccion/sustituir-ingrediente', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                ingredienteOrigenId: origen.id,
                ingredienteDestinoId: destino.id,
                cantidad,
                carroId: estadoSustitucion.carroId,
                usuarioId: estadoSustitucion.usuarioId
            })
        });

        const data = await response.json().catch(() => ({}));
        if (!response.ok) {
            throw new Error(data.error || data.detalle || 'Error al realizar la sustitución');
        }

        mostrarNotificacionModalExito(`✅ ${data.mensaje || 'Remanente aplicado correctamente'}`);

        // Actualizar estado interno desde respuesta real del servidor
        if (data.destino) {
            estadoSustitucion.requeridoCarro = round4(data.destino.requerido);
            estadoSustitucion.yaSustituido = round4(data.destino.sustituido_total);
            estadoSustitucion.cupoRestante = round4(data.destino.cupo_restante);
        }
        estadoSustitucion.cantidadFaltante = Math.max(0, round4(estadoSustitucion.cantidadFaltante - cantidad));
        actualizarCabeceraDestinoUI();

        // Actualizar saldo de origen en la lista local
        const ingLista = estadoSustitucion.ingredientesDisponibles.find(i => Number(i.id) === Number(origen.id));
        if (ingLista && data.origen) {
            ingLista.stock_actual = Number(data.origen.stock_despues);
        }
        estadoSustitucion.ingredientesDisponibles = estadoSustitucion.ingredientesDisponibles.filter(i => parseFloat(i.stock_actual) >= 0.005);
        filtrarIngredientes();

        // Limpiar selección actual manteniendo buscador
        estadoSustitucion.ingredienteOrigen = null;
        document.getElementById('sustitucion-cantidad-container').style.display = 'none';
        document.getElementById('sustitucion-cantidad-input').value = '';
        document.getElementById('sustitucion-faltante-restante').style.display = 'none';
        const previewBox = document.getElementById('sustitucion-preview-balanza');
        if (previewBox) { previewBox.style.display = 'none'; previewBox.innerHTML = ''; }
        limpiarMensajeValidacion();

        // Refrescar panel de ingredientes e ingresos manuales inmediatamente (transacción ya committed)
        const carroId = estadoSustitucion.carroId;
        const colaboradorData = localStorage.getItem('colaboradorActivo');
        if (carroId && colaboradorData) {
            const colaborador = JSON.parse(colaboradorData);
            if (typeof window.obtenerResumenIngredientesCarro === 'function' &&
                typeof window.mostrarResumenIngredientes === 'function') {
                const ingredientes = await window.obtenerResumenIngredientesCarro(carroId, colaborador.id);
                await window.mostrarResumenIngredientes(ingredientes);
            }
        }
        if (typeof window.actualizarInformeIngresosManuales === 'function') {
            await window.actualizarInformeIngresosManuales();
        }
    } catch (error) {
        console.error('Error al confirmar sustitución:', error);
        mostrarMensajeValidacion(error.message, 'error');
        btnConfirmar.disabled = false;
    } finally {
        loader.classList.remove('show');
    }
}

function mostrarNotificacionModalExito(mensaje) {
    const modalBody = document.querySelector('.modal-sustitucion-body');
    if (!modalBody) return;

    const notification = document.createElement('div');
    notification.textContent = mensaje;
    notification.style.cssText = `
        position: absolute;
        top: 10px;
        left: 50%;
        transform: translateX(-50%);
        background-color: #28a745;
        color: white;
        padding: 10px 18px;
        border-radius: 4px;
        z-index: 1000;
        box-shadow: 0 2px 8px rgba(0,0,0,0.2);
        font-size: 13px;
        font-weight: 600;
        max-width: 90%;
        text-align: center;
    `;

    modalBody.style.position = 'relative';
    modalBody.appendChild(notification);

    setTimeout(() => {
        if (notification.parentNode) notification.parentNode.removeChild(notification);
    }, 3000);
}

function filtrarIngredientes() {
    const input = document.getElementById('sustitucion-buscar-origen');
    if (!input) return;

    const terminoRaw = input.value.trim();
    if (!terminoRaw) {
        renderizarListaIngredientes(estadoSustitucion.ingredientesDisponibles);
        return;
    }

    const tokens = normalizeText(terminoRaw).split(/\s+/).filter(Boolean);
    const filtrados = estadoSustitucion.ingredientesDisponibles.filter(ing => {
        const bolsa = normalizeText(`${ing.nombre || ''} ${ing.sector_letra || ''} ${ing.sector_codigo ? 'sector ' + ing.sector_codigo : ''}`);
        return tokens.every(t => bolsa.includes(t));
    });

    renderizarListaIngredientes(filtrados);
}

function mostrarError(mensaje) {
    const notification = document.createElement('div');
    notification.textContent = mensaje;
    notification.style.cssText = `
        position: fixed;
        top: 20px;
        right: 20px;
        background-color: #dc3545;
        color: white;
        padding: 15px 20px;
        border-radius: 4px;
        z-index: 100050;
        max-width: 400px;
        box-shadow: 0 4px 12px rgba(0,0,0,0.15);
        font-size: 14px;
    `;
    document.body.appendChild(notification);
    setTimeout(() => {
        if (notification.parentNode) notification.parentNode.removeChild(notification);
    }, 3500);
}

function hacerModalDraggable() {
    const modal = document.querySelector('.modal-sustitucion-content');
    const header = document.querySelector('.modal-sustitucion-header');
    if (!modal || !header) return;

    let isDragging = false;
    let currentX;
    let currentY;
    let initialX;
    let initialY;
    let xOffset = 0;
    let yOffset = 0;

    header.addEventListener('mousedown', (e) => {
        if (e.target.classList.contains('close-modal') || e.target.closest('.close-modal')) return;
        initialX = e.clientX - xOffset;
        initialY = e.clientY - yOffset;
        isDragging = true;
    });
    document.addEventListener('mousemove', (e) => {
        if (!isDragging) return;
        e.preventDefault();
        currentX = e.clientX - initialX;
        currentY = e.clientY - initialY;
        xOffset = currentX;
        yOffset = currentY;
        modal.style.transform = `translate(${currentX}px, ${currentY}px)`;
    });
    document.addEventListener('mouseup', () => {
        initialX = currentX;
        initialY = currentY;
        isDragging = false;
    });
}

function usarMaximo() {
    if (!estadoSustitucion.ingredienteOrigen) return;
    const stockActual = round4(estadoSustitucion.ingredienteOrigen.stock_actual);
    const cupo = round4(estadoSustitucion.cupoRestante);
    const val = Math.min(stockActual, cupo);
    const input = document.getElementById('sustitucion-cantidad-input');
    input.value = val > 0 ? val.toFixed(2) : '';
    const valido = validarCantidad();
    if (valido && stockActual > cupo + EPSILON_NUM) {
        mostrarMensajeValidacion(
            `Se topeó al cupo restante del carro (${cupo.toFixed(2)} ${estadoSustitucion.ingredienteDestino.unidad}). El saldo restante de origen quedará disponible.`,
            'warning'
        );
    }
}

document.addEventListener('DOMContentLoaded', () => {
    const btnConfirmar = document.getElementById('sustitucion-btn-confirmar');
    if (btnConfirmar) btnConfirmar.addEventListener('click', confirmarSustitucion);

    const modal = document.getElementById('modal-sustitucion-ingredientes');
    if (modal) {
        modal.querySelectorAll('.close-modal').forEach(btn => {
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                cerrarModalSustitucion();
            });
        });
    }

    const inputBusqueda = document.getElementById('sustitucion-buscar-origen');
    if (inputBusqueda) inputBusqueda.addEventListener('input', filtrarIngredientes);

    const inputCantidad = document.getElementById('sustitucion-cantidad-input');
    if (inputCantidad) {
        inputCantidad.addEventListener('input', validarCantidad);
        inputCantidad.addEventListener('change', validarCantidad);
    }

    setTimeout(hacerModalDraggable, 100);
});

window.abrirModalSustitucion = abrirModalSustitucion;
window.usarMaximo = usarMaximo;
window.seleccionarIngredienteOrigen = seleccionarIngredienteOrigen;
