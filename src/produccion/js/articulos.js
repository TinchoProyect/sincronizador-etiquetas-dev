
/**
 * Escapa texto plano para insertarlo de forma segura dentro de atributos HTML.
 */
function escaparAtributoHtml(valor) {
    return String(valor ?? '')
        .replace(/&/g, '&amp;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
}

/**
 * Refresca la tabla del modal de artículos solo si el modal está abierto y tiene datos cargados.
 */
async function refrescarTablaArticulosSiModalAbierto() {
    const modalArticulos = document.getElementById('modal-articulos');
    const modalVisible = modalArticulos
        && getComputedStyle(modalArticulos).display !== 'none'
        && Array.isArray(state.articulosFiltrados)
        && state.articulosFiltrados.length > 0;
    if (!modalVisible) return;
    try {
        await actualizarTablaArticulos(state.articulosFiltrados);
    } catch (refreshError) {
        console.warn('⚠️ [MODAL-ARTICULOS] No se pudo refrescar la tabla tras actualizar receta:', refreshError);
    }
}

/**
 * Clasificador Canónico de Línea Productiva para Producción Externa
 * Línea 4: Tostadero (Almendras, Castañas, Maní UP Simple)
 * Línea 5: Barritas (BFXP / Barritas UP)
 * Línea 6: Granolas (GFGN, GSGN / Granolas UP)
 */
function clasificarLineaNegocioArticulo(numero, nombre, articuloObj = null) {
    const num = String(numero || articuloObj?.numero || '').trim().toUpperCase();
    const nom = String(nombre || articuloObj?.descripcion_generada || articuloObj?.nombre || '').trim().toUpperCase();
    const baseCod = String(articuloObj?.articulo_base_codigo || '').trim().toUpperCase();

    // Línea 6: Granolas (GFGN, GSGN, premezclas MPGDF/MPGDS, o descripciones de Granola/Grana)
    if (
        num === 'GFGN' ||
        num === 'GSGN' ||
        num.startsWith('GFGN') ||
        num.startsWith('GSGN') ||
        (num.startsWith('G') && num.includes('GN')) ||
        num.startsWith('GRA') ||
        baseCod.startsWith('MPGD') ||
        nom.includes('GRANA') ||
        nom.includes('GRANOLA')
    ) {
        return 6;
    }
    // Línea 5: Barritas (BFXP / Barritas UP)
    if (num.startsWith('BF') || baseCod === 'MPB' || nom.includes('BARRA')) {
        return 5;
    }
    // Línea 4: Tostaderos
    return 4;
}

/**
 * Clasificador Determinístico de Línea de Negocio 3 (Artículos Puente Internos / Mezclas a Granel x Kilo)
 * vs Línea de Negocio 2 (Fracciones Comerciales)
 */
export function esArticuloLinea3PuenteMix(art) {
    if (!art || art.solo_produccion_externa) return false;
    if (art.es_articulo_sugerido === true || art.tiene_ingrediente_compuesto === true) return true;
    const desc = (art.descripcion_generada || art.nombre || '').toUpperCase();
    if (desc.includes('PROD AP INTERNO') || desc.startsWith('MEZCLA ')) return true;
    if (Number(art.familia_id) === 42 && !desc.includes('PROD AP EXT')) return true;
    return false;
}
window.esArticuloLinea3PuenteMix = esArticuloLinea3PuenteMix;

// Motor Universal de Búsqueda LAMDA (Single Source of Truth)
window.obtenerTextoBusquedaArticulo = function(art) {
    if (!art) return '';
    if (window.LamdaBusqueda && typeof window.LamdaBusqueda.construirTextoBusquedaArticulo === 'function') {
        return window.LamdaBusqueda.construirTextoBusquedaArticulo(art);
    }

    const tokens = [
        art.numero,
        art.articulo_id,
        art.codigo_barras,
        art.nombre,
        art.nombre_legacy,
        art.descripcion_generada,
        art.articulo_principal_texto,
        art.subcategoria,
        art.familia_nombre,
        art.familia_abreviatura,
        art.marca,
        art.unidad_medida
    ].filter(Boolean);

    if (art.kilos_unidad !== null && art.kilos_unidad !== undefined) {
        const k = parseFloat(art.kilos_unidad);
        if (!isNaN(k) && k > 0) {
            tokens.push(`${k}kg`, `${k} kg`, String(k));
        }
    }

    let pd = art.propiedades_dinamicas;
    if (typeof pd === 'string') {
        try { pd = JSON.parse(pd); } catch (_) { pd = null; }
    }
    if (pd && typeof pd === 'object') {
        if (pd.articulo_principal) tokens.push(pd.articulo_principal);
        if (pd.familia_nombre) tokens.push(pd.familia_nombre);
        if (pd.abreviatura_familia) tokens.push(pd.abreviatura_familia);
        if (pd.posiciones && typeof pd.posiciones === 'object') {
            Object.values(pd.posiciones).forEach(pos => {
                if (pos && typeof pos === 'object') {
                    if (pos.valor) tokens.push(pos.valor);
                    if (pos.abreviatura) tokens.push(pos.abreviatura);
                } else if (typeof pos === 'string' && pos.trim() !== '') {
                    tokens.push(pos);
                }
            });
        }
    }

    return tokens.join(' ').toLowerCase();
};

import { mostrarError } from './utils.js';
import { mostrarArticulosDelCarro, obtenerResumenIngredientesCarro, mostrarResumenIngredientes, obtenerResumenMixesCarro, mostrarResumenMixes, obtenerResumenArticulosCarro, mostrarResumenArticulos } from './carro.js';
import { modalIngredienteHTML, inicializarModalIngrediente, abrirModalNuevoIngrediente } from './components/modalIngrediente.js';

// Estado del módulo
const state = {
    todosLosArticulos: [],
    articulosFiltrados: [],
    ingredientesCargados: [],
    articulosReceta: [],
    ultimoArticuloEditado: null,
    existeReceta: false,
    tipoCarro: 'interna',
    lineaNegocio: null,
    forzarVerTodosLineaInterna: false,
    // Mejora solicitada por Martín - selección persistente en modal de artículos
    selectedArticles: new Map() // Map<numero_articulo, {nombre, cantidad, esIntegra}>
};

function renderizarBannerFiltroLineaModal() {
    const banner = document.getElementById('banner-filtro-linea-modal');
    if (!banner) return;

    if (state.tipoCarro === 'interna' && Number(state.lineaNegocio) === 3) {
        banner.style.display = 'block';
        const totalPuente = (state.todosLosArticulos || []).filter(a => !a.no_producido_por_lambda && esArticuloLinea3PuenteMix(a)).length;
        banner.innerHTML = `
            <div style="background: ${state.forzarVerTodosLineaInterna ? '#fffbeb' : '#f0fdf4'}; border: 1.5px solid ${state.forzarVerTodosLineaInterna ? '#fde68a' : '#86efac'}; border-radius: 8px; padding: 10px 14px; display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap;">
                <div style="display: flex; align-items: center; gap: 10px; text-align: left;">
                    <span style="font-size: 22px;">🥣</span>
                    <div>
                        <div style="font-weight: 700; font-size: 13px; color: #166534;">
                            ${state.forzarVerTodosLineaInterna
                                ? '⚠️ Mostrando catálogo completo (incluye fracciones de Línea 2)'
                                : `Línea de Negocio 3 Activa — Mostrando solo Artículos Puente / Mixes x Kilo (${totalPuente} disponibles)`}
                        </div>
                        <div style="font-size: 11.5px; color: #15803d; margin-top: 2px;">
                            <strong>1° Etapa:</strong> Acá seleccionás el Mix a granel por kilo que vas a elaborar (se ocultan las fracciones comerciales ej: x 2kg para evitar errores).
                        </div>
                    </div>
                </div>
                <button type="button" onclick="window.alternarFiltroLineaInternaModal()" style="background: #ffffff; color: #166534; border: 1px solid #86efac; padding: 5px 10px; border-radius: 6px; font-size: 11.5px; font-weight: 700; cursor: pointer; white-space: nowrap;">
                    ${state.forzarVerTodosLineaInterna ? '🔒 Volver a solo Artículos Puente (Línea 3)' : '👁️ Ver todos los artículos'}
                </button>
            </div>
        `;
    } else if (state.tipoCarro === 'interna' && Number(state.lineaNegocio) === 2) {
        banner.style.display = 'block';
        banner.innerHTML = `
            <div style="background: ${state.forzarVerTodosLineaInterna ? '#fffbeb' : '#f0f9ff'}; border: 1.5px solid ${state.forzarVerTodosLineaInterna ? '#fde68a' : '#7dd3fc'}; border-radius: 8px; padding: 10px 14px; display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap;">
                <div style="display: flex; align-items: center; gap: 10px; text-align: left;">
                    <span style="font-size: 22px;">📦</span>
                    <div>
                        <div style="font-weight: 700; font-size: 13px; color: #075985;">
                            ${state.forzarVerTodosLineaInterna
                                ? '⚠️ Mostrando catálogo completo (incluye Artículos Puente de Línea 3)'
                                : 'Línea de Negocio 2 Activa — Mostrando solo Fracciones Comerciales (2° Etapa)'}
                        </div>
                        <div style="font-size: 11.5px; color: #0369a1; margin-top: 2px;">
                            <strong>2° Etapa:</strong> Acá seleccionás las fracciones comerciales (ej: x 2kg, x 5kg) que se nutren del ingrediente simple + envase.
                        </div>
                    </div>
                </div>
                <button type="button" onclick="window.alternarFiltroLineaInternaModal()" style="background: #ffffff; color: #075985; border: 1px solid #7dd3fc; padding: 5px 10px; border-radius: 6px; font-size: 11.5px; font-weight: 700; cursor: pointer; white-space: nowrap;">
                    ${state.forzarVerTodosLineaInterna ? '🔒 Volver a solo Fracciones (Línea 2)' : '👁️ Ver también Artículos Puente'}
                </button>
            </div>
        `;
    } else {
        banner.style.display = 'none';
        banner.innerHTML = '';
    }
}

window.alternarFiltroLineaInternaModal = function() {
    state.forzarVerTodosLineaInterna = !state.forzarVerTodosLineaInterna;
    renderizarBannerFiltroLineaModal();
    aplicarFiltros(0);
};

let ingredientesDisponibles = [];

/**
 * Formatea un número de stock para mostrar de forma legible
 * - Redondea a 2 decimales máximo
 * - Elimina decimales innecesarios (.00)
 * - Maneja valores muy pequeños como 0
 * @param {number} valor - El valor numérico a formatear
 * @returns {string} - El valor formateado como string
 */
function formatearStock(valor) {
    if (valor === null || valor === undefined || isNaN(valor)) {
        return '0';
    }

    const numero = Number(valor);

    // Si el valor es prácticamente cero (debido a precisión de punto flotante)
    if (Math.abs(numero) < 0.001) {
        return '0';
    }

    // Redondear a 2 decimales y eliminar ceros innecesarios
    return numero.toFixed(2).replace(/\.?0+$/, '');
}

// Función para actualizar el título de la página
export function actualizarTituloPagina() {
    try {
        const colaboradorData = localStorage.getItem('colaboradorActivo');
        if (colaboradorData) {
            const colaborador = JSON.parse(colaboradorData);
            document.title = `${colaborador.nombre} - Espacio de trabajo`;
        }
    } catch (error) {
        console.error('Error al actualizar el título:', error);
    }
}

// Función para abrir el modal de artículos
export async function abrirModalArticulos() {
    try {
        const modal = document.getElementById('modal-articulos');
        modal.style.display = 'block';
        setTimeout(() => {
            modal.classList.add('show');
        }, 10);

        const filtroProduccionSwitch = document.getElementById('filtroProduccionSwitch');
        if (filtroProduccionSwitch) {
            filtroProduccionSwitch.checked = true;
        }

        let tipoCarro = 'interna';
        let lineaNegocio = null;
        const carroId = document.getElementById('workspace-container')?.dataset?.carroId || sessionStorage.getItem('carroActivo');

        let carroInfo = window._carroActivoInfo || null;
        if (carroId) {
            try {
                const carroResponse = await fetch(`http://localhost:3002/api/produccion/carro/${carroId}/estado`);
                if (carroResponse.ok) {
                    carroInfo = await carroResponse.json();
                    window._carroActivoInfo = carroInfo;
                    tipoCarro = carroInfo.tipo_carro || 'interna';
                    lineaNegocio = carroInfo.linea_negocio || null;
                }
            } catch (error) {
                console.warn('Error al obtener tipo de carro:', error);
            }
        }

        state.tipoCarro = tipoCarro;
        state.lineaNegocio = lineaNegocio;
        state.forzarVerTodosLineaInterna = false;

        const cacheKey = `articulos_${tipoCarro}`;
        if (!state[cacheKey] || state[cacheKey].length === 0) {
            const url = tipoCarro === 'externa'
                ? 'http://localhost:3002/api/produccion/articulos?tipo_carro=externa'
                : 'http://localhost:3002/api/produccion/articulos';

            const response = await fetch(url);

            if (!response.ok) {
                const errorData = await response.json();
                throw new Error(errorData.error || 'Error al obtener artículos');
            }

            const responseData = await response.json();
            // ✅ CORRECCIÓN: Manejar nuevo formato de respuesta { success, data, total }
            const articulos = responseData.data || responseData;

            if (articulos.length === 0) {
                const mensaje = tipoCarro === 'externa'
                    ? 'No se encontraron artículos de producción externa disponibles'
                    : 'No se encontraron artículos disponibles';
                mostrarError(mensaje);
                return;
            }

            // 🔍 FASE 1: Filtrar artículos ya agregados al carro (solo producción interna)
            let articulosDisponibles = articulos;
            if (tipoCarro === 'interna' && carroId) {
                articulosDisponibles = await filtrarArticulosYaAgregados(articulos, carroId);
                console.log(`🔍 [FASE 1] Filtro aplicado - Artículos totales: ${articulos.length}, Disponibles: ${articulosDisponibles.length}`);
            }

            state[cacheKey] = articulosDisponibles;
            state.todosLosArticulos = articulosDisponibles;
            state.articulosFiltrados = [...articulosDisponibles];
            renderizarBannerFiltroLineaModal();
            aplicarFiltros(0);
        } else {
            // 🔍 FASE 1: Aplicar filtro también al usar caché (solo producción interna)
            let articulosDisponibles = state[cacheKey];
            if (tipoCarro === 'interna' && carroId) {
                // Re-obtener artículos originales para aplicar filtro actualizado
                const url = 'http://localhost:3002/api/produccion/articulos';
                const response = await fetch(url);
                if (response.ok) {
                    const responseData = await response.json();
                    // ✅ CORRECCIÓN: Manejar nuevo formato de respuesta { success, data, total }
                    const articulosOriginales = responseData.data || responseData;
                    articulosDisponibles = await filtrarArticulosYaAgregados(articulosOriginales, carroId);
                    console.log(`🔍 [FASE 1] Filtro aplicado (caché) - Artículos totales: ${articulosOriginales.length}, Disponibles: ${articulosDisponibles.length}`);

                    // Actualizar caché con artículos filtrados
                    state[cacheKey] = articulosDisponibles;
                }
            }

            state.todosLosArticulos = articulosDisponibles;
            state.articulosFiltrados = [...articulosDisponibles];
            renderizarBannerFiltroLineaModal();
            aplicarFiltros(0);
        }

        const modalTitle = modal.querySelector('h2');
        const inputBusqueda = document.getElementById('busqueda-inteligente');
        if (modalTitle) {
            if (tipoCarro === 'externa') {
                const lNom = carroInfo?.nombre_linea_negocio || 'Producción Externa';
                const lIco = carroInfo?.icono_linea_negocio || '🥜';
                const lNum = carroInfo?.linea_negocio ? ` (Línea ${carroInfo.linea_negocio})` : '';
                modalTitle.innerHTML = `<span style="font-size: 20px; margin-right: 6px;">${lIco}</span>Seleccionar Artículo — <span style="color: #2563eb;">${lNom}${lNum}</span>`;
            } else if (Number(lineaNegocio) === 3) {
                modalTitle.innerHTML = `🥣 Seleccionar Artículo Puente / Mix x Kilo — <span style="color: #166534;">Línea de Negocio 3 (1° Etapa)</span>`;
                if (inputBusqueda) inputBusqueda.placeholder = 'Buscar Artículo Puente / Mix por kilo (ej: color tropical, energetico)...';
            } else if (Number(lineaNegocio) === 2) {
                modalTitle.innerHTML = `📦 Seleccionar Fracción Comercial — <span style="color: #075985;">Línea de Negocio 2 (2° Etapa)</span>`;
                if (inputBusqueda) inputBusqueda.placeholder = 'Buscar fracción comercial a envasar (ej: mix tropical 2kg)...';
            } else {
                modalTitle.textContent = '🏭 Seleccionar Artículo — Producción Interna';
                if (inputBusqueda) inputBusqueda.placeholder = 'Buscar artículo (ej: mix fruto seco)...';
            }
        }

        // 🎯 AJUSTE UI: Ocultar botón "Agregar al carro" para Producción Externa
        // En carros externos, los artículos se seleccionan desde las tarjetas individuales
        const btnAgregarMultiples = document.getElementById('btn-agregar-multiples');
        if (btnAgregarMultiples) {
            if (tipoCarro === 'externa') {
                btnAgregarMultiples.style.display = 'none';
                console.log('🎨 [UI-LIMPIA] Botón "Agregar al carro" ocultado para Producción Externa');
            } else {
                // Para producción interna, la visibilidad se maneja en actualizarVisibilidadBotonMultiple()
                console.log('🎨 [UI-LIMPIA] Botón "Agregar al carro" disponible para Producción Interna');
            }
        }

    } catch (error) {
        console.error('Error al abrir modal de artículos:', error);
        mostrarError(error.message);
        const modal = document.getElementById('modal-articulos');
        modal.style.display = 'none';
    }
}

/**
 * 🔍 FASE 1: Filtra artículos que ya están agregados al carro actual
 * Solo se ejecuta para carros de producción interna
 * @param {Array} articulos - Lista completa de artículos disponibles
 * @param {string} carroId - ID del carro activo
 * @returns {Array} Artículos filtrados (sin los ya agregados al carro)
 */
async function filtrarArticulosYaAgregados(articulos, carroId) {
    try {
        const colaboradorData = localStorage.getItem('colaboradorActivo');
        if (!colaboradorData) {
            console.warn('🔍 [FASE 1] No hay colaborador activo, no se puede filtrar');
            return articulos;
        }

        const colaborador = JSON.parse(colaboradorData);

        // Obtener artículos ya agregados al carro
        const response = await fetch(`http://localhost:3002/api/produccion/carro/${carroId}/articulos?usuarioId=${colaborador.id}`);

        if (!response.ok) {
            console.warn('🔍 [FASE 1] Error al obtener artículos del carro, no se aplicará filtro');
            return articulos;
        }

        const articulosEnCarro = await response.json();
        const numerosEnCarro = articulosEnCarro.map(art => art.numero);

        console.log(`🔍 [FASE 1] Artículos en carro: ${numerosEnCarro.length} (${numerosEnCarro.slice(0, 3).join(', ')}${numerosEnCarro.length > 3 ? '...' : ''})`);

        // Filtrar artículos que no están en el carro
        const articulosFiltrados = articulos.filter(art => !numerosEnCarro.includes(art.numero));

        return articulosFiltrados;

    } catch (error) {
        console.error('🔍 [FASE 1] Error al filtrar artículos ya agregados:', error);
        return articulos; // En caso de error, devolver todos los artículos
    }
}

// Función para cerrar el modal
export function cerrarModalArticulos() {
    const modal = document.getElementById('modal-articulos');
    modal.classList.remove('show');
    setTimeout(() => {
        modal.style.display = 'none';
    }, 300);

    // Limpiar campo de búsqueda inteligente
    const busquedaInteligente = document.getElementById('busqueda-inteligente');
    if (busquedaInteligente) {
        busquedaInteligente.value = '';
    }

    // Limpiar código de barras
    const codigoBarras = document.getElementById('codigo-barras');
    if (codigoBarras) {
        codigoBarras.value = '';
    }

    // Mejora solicitada por Martín - limpiar selecciones persistentes al cerrar modal
    state.selectedArticles.clear();
    actualizarResumenSeleccionados();
    console.log('🔍 [SELECCIÓN PERSISTENTE] Selecciones limpiadas al cerrar modal');
}

// Función para actualizar la tabla de artículos
export async function actualizarTablaArticulos(articulos) {
    const tbody = document.getElementById('tabla-articulos-body');
    tbody.innerHTML = '';

    if (!articulos || articulos.length === 0) {
        tbody.innerHTML = '<tr><td colspan="5" class="text-center">No hay artículos disponibles</td></tr>';
        return;
    }

    try {
        // 🔍 [FASE 2] Detectar tipo de carro para habilitar selección múltiple
        let tipoCarro = 'interna';
        const carroId = document.getElementById('workspace-container')?.dataset?.carroId || sessionStorage.getItem('carroActivo');

        if (carroId) {
            try {
                const carroResponse = await fetch(`http://localhost:3002/api/produccion/carro/${carroId}/estado`);
                if (carroResponse.ok) {
                    const carroData = await carroResponse.json();
                    tipoCarro = carroData.tipo_carro || 'interna';
                }
            } catch (error) {
                console.warn('Error al obtener tipo de carro para tabla:', error);
            }
        }

        console.log('🔍 [FASE 2] Renderizando tabla para tipo de carro:', tipoCarro);

        const articulosNumeros = articulos.map(art => art.numero);

        const [estadoResponse, integridadResponse] = await Promise.all([
            fetch('http://localhost:3002/api/produccion/articulos/estado-recetas', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ articulos: articulosNumeros })
            }),
            fetch('http://localhost:3002/api/produccion/articulos/integridad-recetas', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ articulos: articulosNumeros })
            })
        ]);

        if (!estadoResponse.ok || !integridadResponse.ok) {
            throw new Error('Error al obtener estado de recetas');
        }

        const estadoRecetas = await estadoResponse.json();
        const integridadRecetas = await integridadResponse.json();

        const produccion = articulos.filter(art => art.no_producido_por_lambda === false);
        const resto = articulos.filter(art => art.no_producido_por_lambda === true);

        produccion.sort((a, b) => a.nombre.localeCompare(b.nombre));
        resto.sort((a, b) => a.nombre.localeCompare(b.nombre));

        // 🔍 [FASE 2] Actualizar encabezado de tabla según tipo de carro
        const tableHeader = document.getElementById('tabla-articulos-header');

        // 🎨 REDISEÑO UX: Para carros externos, usar vista de tarjetas en lugar de tabla
        if (tipoCarro === 'externa') {
            // Ocultar tabla y mostrar contenedor de tarjetas
            const tablaArticulos = document.querySelector('.tabla-articulos');
            if (tablaArticulos) {
                tablaArticulos.style.display = 'none';
            }

            // Crear o mostrar contenedor de tarjetas
            let contenedorTarjetas = document.getElementById('contenedor-tarjetas-articulos');
            if (!contenedorTarjetas) {
                contenedorTarjetas = document.createElement('div');
                contenedorTarjetas.id = 'contenedor-tarjetas-articulos';
                contenedorTarjetas.className = 'contenedor-tarjetas-articulos';
                tbody.parentElement.parentElement.appendChild(contenedorTarjetas);
            }
            contenedorTarjetas.style.display = 'grid';
            contenedorTarjetas.innerHTML = ''; // Limpiar contenido previo

            // Renderizar tarjetas para producción externa
            await renderizarTarjetasProduccionExterna(produccion, contenedorTarjetas, estadoRecetas, integridadRecetas);

            return; // Salir temprano para carros externos
        } else {
            // Para carros internos, ocultar tarjetas y mostrar tabla
            const contenedorTarjetas = document.getElementById('contenedor-tarjetas-articulos');
            if (contenedorTarjetas) {
                contenedorTarjetas.style.display = 'none';
            }
            const tablaArticulos = document.querySelector('.tabla-articulos');
            if (tablaArticulos) {
                tablaArticulos.style.display = 'table';
            }
        }

        if (tableHeader) {
            if (tipoCarro === 'interna') {
                tableHeader.innerHTML = `
                    <th style="width: 50px; text-align: center;">Sel.</th>
                    <th>Código</th>
                    <th>Descripción</th>
                    <th>Stock</th>
                    <th>Acciones</th>
                `;
            } else {
                tableHeader.innerHTML = `
                    <th>Código</th>
                    <th>Descripción</th>
                    <th>Stock</th>
                    <th>Acciones</th>
                `;
            }
        }

        function renderGroup(title, group) {
            const headerRow = document.createElement('tr');
            const headerCell = document.createElement('td');
            headerCell.colSpan = tipoCarro === 'interna' ? 5 : 4; // 🔍 [FASE 2] Ajustar colspan según tipo
            headerCell.style.fontWeight = 'bold';
            headerCell.style.backgroundColor = '#f0f0f0';
            headerCell.style.padding = '8px';
            headerCell.textContent = title;
            headerRow.appendChild(headerCell);
            tbody.appendChild(headerRow);

            group.forEach(articulo => {
                const tr = document.createElement('tr');
                const tieneReceta = estadoRecetas[articulo.numero];
                const esIntegra = integridadRecetas[articulo.numero];

                tr.setAttribute('data-numero', articulo.numero);
                if (articulo.numero === state.ultimoArticuloEditado) {
                    tr.classList.add('resaltado-articulo');
                }

                let btnAgregarEstilo = '';
                let btnAgregarTitulo = 'Agregar al carro';
                let btnAgregarClase = 'btn-agregar icon-cart';

                if (tieneReceta && !esIntegra) {
                    btnAgregarEstilo = 'background-color: #dc3545; color: white; border: 1px solid #dc3545;';
                    btnAgregarTitulo = 'Advertencia: Esta receta tiene ingredientes que ya no existen en el sistema';
                    btnAgregarClase = 'btn-agregar btn-warning-integridad icon-cart';
                }

                // 🔍 [FASE 2] Generar HTML diferente según tipo de carro
                if (tipoCarro === 'interna') {
                    const esPuenteL3 = esArticuloLinea3PuenteMix(articulo);
                    const badgeEtapaFila = esPuenteL3
                        ? `<span style="background: #dcfce7; color: #166534; font-size: 10.5px; font-weight: 700; padding: 2px 6px; border-radius: 4px; margin-left: 6px; border: 1px solid #86efac; white-space: nowrap;">🥣 Art. Puente / Mix x Kilo (L3)</span>`
                        : `<span style="background: #e0f2fe; color: #075985; font-size: 10.5px; font-weight: 600; padding: 2px 6px; border-radius: 4px; margin-left: 6px; border: 1px solid #bae6fd; white-space: nowrap;">📦 Fracción (L2)</span>`;
                    // PRODUCCIÓN INTERNA: Checkbox + cantidad editable + botones de receta
                    tr.innerHTML = `
                        <td style="text-align: center;">
                            ${tieneReceta ? `<input type="checkbox" class="seleccionar-articulo modal-articulos-interna-multiple" data-numero="${escaparAtributoHtml(articulo.numero)}" data-nombre="${escaparAtributoHtml(articulo.nombre)}" data-integra="${esIntegra}">` : ''}
                        </td>
                        <td>${articulo.numero}</td>
                        <td>${articulo.nombre.replace(/'/g, "\\'")} ${badgeEtapaFila}</td>
                        <td style="text-align: center; font-weight: bold; color: ${articulo.stock_consolidado > 0 ? '#28a745' : '#dc3545'};">
                            ${formatearStock(articulo.stock_consolidado || 0)}
                        </td>
                        <td>
                            ${tieneReceta ? `
                                <input type="number" class="cantidad-multiple modal-articulos-interna-multiple" min="1" value="1" style="width: 60px; margin-right: 6px;" data-numero="${escaparAtributoHtml(articulo.numero)}">
                                <button class="btn-editar-receta icon-edit"
                                        data-numero="${escaparAtributoHtml(articulo.numero)}"
                                        data-modo="editar"
                                        data-nombre="${escaparAtributoHtml(articulo.nombre)}"
                                        title="Editar receta">
                                    Editar
                                </button>
                                <button class="btn-desvincular-receta icon-trash"
                                        data-numero="${escaparAtributoHtml(articulo.numero)}"
                                        data-nombre="${escaparAtributoHtml(articulo.nombre)}"
                                        title="Quitar receta">
                                    Quitar
                                </button>
` : `
                                <button class="btn-editar-receta"
                                        style="background-color: #6c757d; color: white; border: none; padding: 6px 12px; border-radius: 4px;"
                                        data-numero="${escaparAtributoHtml(articulo.numero)}"
                                        data-modo="crear"
                                        data-nombre="${escaparAtributoHtml(articulo.nombre)}">
                                    Vincular receta
                                </button>
`}
                        </td>
                    `;
                } else {
                    // PRODUCCIÓN EXTERNA: Comportamiento original
                    tr.innerHTML = `
                        <td>${articulo.numero}</td>
                        <td>${articulo.nombre.replace(/'/g, "\\'")}</td>
                        <td style="text-align: center; font-weight: bold; color: ${articulo.stock_consolidado > 0 ? '#28a745' : '#dc3545'};">
                            ${formatearStock(articulo.stock_consolidado || 0)}
                        </td>
                        <td>
                            ${tieneReceta ? `
                                <input type="number" class="cantidad-input" min="1" value="1" style="width: 50px; margin-right: 6px;">
                                <button class="${btnAgregarClase}" 
                                        data-numero="${escaparAtributoHtml(articulo.numero)}" 
                                        data-nombre="${escaparAtributoHtml(articulo.nombre)}"
                                        data-integra="${esIntegra}"
                                        style="${btnAgregarEstilo}"
                                        title="${btnAgregarTitulo}">
                                    Ag. carro
                                </button>
                                <button class="btn-editar-receta icon-edit"
                                        data-numero="${escaparAtributoHtml(articulo.numero)}"
                                        data-modo="editar"
                                        data-nombre="${escaparAtributoHtml(articulo.nombre)}"
                                        title="Editar receta">
                                    Editar
                                </button>
                                <button class="btn-desvincular-receta icon-trash"
                                        data-numero="${escaparAtributoHtml(articulo.numero)}"
                                        data-nombre="${escaparAtributoHtml(articulo.nombre)}"
                                        title="Quitar receta">
                                    Quitar
                                </button>
` : `
                                <button class="btn-editar-receta"
                                        style="background-color: #6c757d; color: white; border: none; padding: 6px 12px; border-radius: 4px;"
                                        data-numero="${escaparAtributoHtml(articulo.numero)}"
                                        data-modo="crear"
                                        data-nombre="${escaparAtributoHtml(articulo.nombre)}">
                                    Vincular receta
                                </button>
`}
                        </td>
                    `;
                }
                tbody.appendChild(tr);
            });
        }

        const filtroProduccionSwitch = document.getElementById('filtroProduccionSwitch');
        const mostrarSoloProduccion = filtroProduccionSwitch ? filtroProduccionSwitch.checked : false;

        const tituloGrupoProduccion = (tipoCarro === 'interna' && !state.forzarVerTodosLineaInterna)
            ? (Number(state.lineaNegocio) === 3
                ? '🥣 Artículos Puente / Mixes a Granel x Kilo (Línea 3 — 1° Etapa)'
                : (Number(state.lineaNegocio) === 2
                    ? '📦 Fracciones Comerciales a Envasar (Línea 2 — 2° Etapa)'
                    : 'Artículos de producción'))
            : 'Artículos de producción';

        if (mostrarSoloProduccion) {
            if (produccion.length === 0) {
                const colspanValue = tipoCarro === 'interna' ? 5 : 4;
                tbody.innerHTML = `<tr><td colspan="${colspanValue}" class="text-center">No hay artículos de producción disponibles para este filtro</td></tr>`;
            } else {
                renderGroup(tituloGrupoProduccion, produccion);
            }
        } else {
            if (produccion.length > 0) {
                renderGroup(tituloGrupoProduccion, produccion);
            }
            if (resto.length > 0) {
                renderGroup('Resto de los artículos', resto);
            }
            if (produccion.length === 0 && resto.length === 0) {
                const colspanValue = tipoCarro === 'interna' ? 5 : 4;
                tbody.innerHTML = `<tr><td colspan="${colspanValue}" class="text-center">No hay artículos disponibles</td></tr>`;
            }
        }

        // 🔍 [FASE 2] Actualizar visibilidad del botón de agregar múltiples
        actualizarVisibilidadBotonMultiple();

        // 🔍 [OPTIMIZACIÓN] Agregar event listeners para auto-selección al modificar cantidad
        if (tipoCarro === 'interna') {
            agregarEventListenersAutoSeleccion();
        }

        // Mejora solicitada por Martín - restaurar selecciones después de actualizar tabla
        if (tipoCarro === 'interna') {
            restaurarSeleccionesPreservadas();
        }

    } catch (error) {
        console.error('Error al actualizar tabla:', error);
        const colspanValue = 4; // Valor por defecto en caso de error
        tbody.innerHTML = `<tr><td colspan="${colspanValue}" class="text-center">Error al cargar artículos</td></tr>`;
    }
}

/**
 * Normaliza un texto para búsqueda: minúsculas y sin acentos
 * @param {string} texto - Texto a normalizar
 * @returns {string} Texto normalizado
 */
function normalizarTexto(texto) {
    if (!texto) return '';
    return texto
        .toLowerCase()
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "");
}

/**
 * Función para aplicar filtros con búsqueda inteligente multi-término
 * Permite buscar por múltiples palabras separadas por espacios
 * Los artículos deben contener TODOS los términos (sin importar el orden)
 */
export function aplicarFiltros(filtroIndex) {
    // Mejora solicitada por Martín - preservar selecciones antes de filtrar
    preservarSeleccionesActuales();

    // Obtener valor del campo de búsqueda inteligente
    const busquedaInteligente = document.getElementById('busqueda-inteligente');
    const textoBusqueda = busquedaInteligente ? busquedaInteligente.value.trim() : '';

    const filtroProduccionSwitch = document.getElementById('filtroProduccionSwitch');
    const mostrarSoloProduccion = filtroProduccionSwitch ? filtroProduccionSwitch.checked : false;

    let resultados = state.todosLosArticulos;

    // 🎯 FILTRO POR LÍNEA DE NEGOCIO INTERNA (Línea 3: Artículos Puente / Mixes vs Línea 2: Fracciones)
    if (state.tipoCarro === 'interna' && !state.forzarVerTodosLineaInterna) {
        if (Number(state.lineaNegocio) === 3) {
            resultados = resultados.filter(art => esArticuloLinea3PuenteMix(art));
        } else if (Number(state.lineaNegocio) === 2) {
            resultados = resultados.filter(art => !esArticuloLinea3PuenteMix(art));
        }
    }

    // Aplicar búsqueda inteligente multi-término (Motor Universal LAMDA)
    if (textoBusqueda) {
        if (window.LamdaBusqueda && typeof window.LamdaBusqueda.cumpleBusquedaLamda === 'function') {
            resultados = resultados.filter(art => window.LamdaBusqueda.cumpleBusquedaLamda(art, textoBusqueda));
            console.log(`🔍 [BÚSQUEDA INTELIGENTE] Resultados encontrados (LamdaBusqueda): ${resultados.length}`);
        } else {
            const textoNormalizado = normalizarTexto(textoBusqueda);
            const terminos = textoNormalizado.split(/\s+/).filter(t => t.length > 0);

            console.log(`🔍 [BÚSQUEDA INTELIGENTE] Buscando con ${terminos.length} término(s):`, terminos);

            if (terminos.length > 0) {
                resultados = resultados.filter(art => {
                    const bolsaBusqueda = normalizarTexto(window.obtenerTextoBusquedaArticulo(art));
                    return terminos.every(termino => bolsaBusqueda.includes(termino));
                });

                console.log(`🔍 [BÚSQUEDA INTELIGENTE] Resultados encontrados: ${resultados.length}`);
            }
        }
    }

    // Aplicar filtro de producción
    if (mostrarSoloProduccion) {
        resultados = resultados.filter(art => art.no_producido_por_lambda === false);
    }

    // Mejora solicitada por Martín - incluir artículos seleccionados aunque no coincidan con filtro
    const articulosSeleccionados = Array.from(state.selectedArticles.keys());
    const articulosSeleccionadosData = state.todosLosArticulos.filter(art =>
        articulosSeleccionados.includes(art.numero) && !resultados.some(r => r.numero === art.numero)
    );

    if (articulosSeleccionadosData.length > 0) {
        console.log(`🔍 [SELECCIÓN PERSISTENTE] Agregando ${articulosSeleccionadosData.length} artículos seleccionados que no coinciden con filtro`);
        resultados = [...articulosSeleccionadosData, ...resultados];
    }

    // Ordenar resultados
    resultados.sort((a, b) => {
        if (a.no_producido_por_lambda === b.no_producido_por_lambda) {
            return a.nombre.localeCompare(b.nombre);
        }
        return a.no_producido_por_lambda ? 1 : -1;
    });

    state.articulosFiltrados = resultados;
    actualizarTablaArticulos(resultados);
}

// Función para buscar por código de barras
export function buscarPorCodigoBarras(codigo) {
    const articulo = state.todosLosArticulos.find(art => art.codigo_barras === codigo);
    if (articulo) {
        state.articulosFiltrados = [articulo];
        actualizarTablaArticulos(state.articulosFiltrados);
    }
}

// Helpers de alerta inline dentro del modal de receta
function limpiarAlertaModalReceta() {
    const alerta = document.getElementById('modal-receta-alerta');
    if (alerta) {
        alerta.style.display = 'none';
        alerta.textContent = '';
    }
}

function mostrarAlertaModalReceta(mensaje, tipo = 'error') {
    const alerta = document.getElementById('modal-receta-alerta');
    if (!alerta) return;
    const estilos = {
        error: { bg: '#fef2f2', border: '#fecaca', color: '#991b1b' },
        warning: { bg: '#fffbeb', border: '#fde68a', color: '#92400e' },
        info: { bg: '#eff6ff', border: '#bfdbfe', color: '#1e40af' }
    };
    const st = estilos[tipo] || estilos.error;
    alerta.style.backgroundColor = st.bg;
    alerta.style.border = `1px solid ${st.border}`;
    alerta.style.color = st.color;
    alerta.style.whiteSpace = 'pre-line';
    alerta.textContent = String(mensaje || '');
    alerta.style.display = 'block';
    alerta.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
}

function actualizarEncabezadoModalReceta(existeReceta) {
    const titulo = document.getElementById('modal-receta-titulo') || document.querySelector('#modal-receta h2');
    if (titulo) {
        titulo.textContent = existeReceta ? '✏️ Editar Receta' : '➕ Nueva Receta';
    }
    const btnGuardar = document.getElementById('btn-guardar-receta');
    if (btnGuardar) {
        btnGuardar.textContent = existeReceta ? '💾 Guardar Cambios' : '💾 Crear Receta';
    }
}

// Función para cerrar el modal de receta
export function cerrarModalReceta() {
    const modal = document.getElementById('modal-receta');
    limpiarAlertaModalReceta();
    const buscarIng = document.getElementById('buscar-ingrediente-receta');
    if (buscarIng) buscarIng.value = '';
    const alcanceBox = document.getElementById('modal-receta-alcance-box');
    if (alcanceBox) alcanceBox.style.display = 'none';
    const motivoInput = document.getElementById('modal-receta-motivo');
    if (motivoInput) motivoInput.value = '';
    const radioMaestra = document.getElementById('modal-receta-alcance-maestra');
    if (radioMaestra) radioMaestra.checked = true;
    state.contextoCarroReceta = null;
    const cntContainer = document.getElementById('cantidad-container');
    if (cntContainer) cntContainer.style.display = 'none';

    const buscarArt = document.getElementById('buscar-articulo-receta');
    if (buscarArt) buscarArt.value = '';
    const cntArtContainer = document.getElementById('cantidad-articulo-container');
    if (cntArtContainer) cntArtContainer.style.display = 'none';
    if (modal) {
        modal.classList.remove('show');
        setTimeout(() => {
            modal.style.display = 'none';
            document.getElementById('articulo_numero').value = '';
            document.getElementById('articulo_descripcion').value = '';
            document.getElementById('descripcion_receta').value = '';
            document.getElementById('selector-ingrediente').value = '';
            document.getElementById('input-cantidad-ingrediente').value = '';

            const selectorArticulo = document.getElementById('selector-articulo');
            if (selectorArticulo) {
                selectorArticulo.value = '';
            }
            const inputCantidadArticulo = document.getElementById('input-cantidad-articulo');
            if (inputCantidadArticulo) {
                inputCantidadArticulo.value = '';
            }

            state.ingredientesCargados = [];
            state.articulosReceta = [];

            const tbody = document.querySelector('#tabla-ingredientes tbody');
            if (tbody) {
                tbody.innerHTML = '';
            }

            const tbodyArticulos = document.querySelector('#tabla-articulos-receta tbody');
            if (tbodyArticulos) {
                tbodyArticulos.innerHTML = '';
            }

            const seccionArticulos = document.getElementById('seccion-articulos-receta');
            if (seccionArticulos) {
                seccionArticulos.style.display = 'none';
            }

            const contenedorArticulos = document.getElementById('contenedor-articulos');
            if (contenedorArticulos) {
                contenedorArticulos.style.display = 'none';
            }

            const formActionsArticulos = document.getElementById('form-actions-articulos');
            if (formActionsArticulos) {
                formActionsArticulos.style.display = 'none';
            }
        }, 300);
    }
}

// Función para agregar artículo al carro
export async function agregarAlCarro(articulo_numero, descripcion, btnElement) {
    if (btnElement.classList.contains('btn-danger')) {
        mostrarModalReceta(articulo_numero, descripcion || '', 'crear');
        return;
    }

    const esIntegra = btnElement.dataset.integra === 'true';
    if (btnElement.classList.contains('btn-warning-integridad') || !esIntegra) {
        const confirmar = confirm(
            `ADVERTENCIA: Esta receta contiene ingredientes que ya no existen en el sistema.\n\n` +
            `Esto puede causar errores en el cálculo de ingredientes necesarios.\n\n` +
            `¿Desea continuar agregando este artículo al carro?`
        );

        if (!confirmar) {
            return;
        }
    }

    try {
        const carroId = document.getElementById('workspace-container')?.dataset?.carroId || sessionStorage.getItem('carroActivo');
        if (!carroId) {
            throw new Error('No hay un carro de producción activo');
        }

        const colaboradorData = localStorage.getItem('colaboradorActivo');
        if (!colaboradorData) {
            throw new Error('No hay colaborador seleccionado');
        }

        const colaborador = JSON.parse(colaboradorData);
        const cantidadInput = btnElement.previousElementSibling;
        const cantidad = parseFloat(cantidadInput.value);

        if (isNaN(cantidad) || cantidad <= 0) {
            throw new Error('La cantidad debe ser un número positivo');
        }

        btnElement.disabled = true;
        btnElement.textContent = 'Agregando...';

        const response = await fetch(`http://localhost:3002/api/produccion/carro/${carroId}/articulo`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({
                articulo_numero,
                descripcion,
                cantidad,
                usuarioId: colaborador.id
            })
        });

        if (!response.ok) {
            const errorData = await response.json();

            // Verificar si es el error específico de artículo duplicado
            if (errorData.error === 'Este artículo ya fue agregado al carro') {
                // Mostrar mensaje específico con estilo de alerta
                const alertDiv = document.createElement('div');
                alertDiv.className = 'alert-message';
                alertDiv.textContent = errorData.error;
                alertDiv.style.cssText = `
                    position: fixed;
                    top: 20px;
                    right: 20px;
                    background-color: #dc3545;
                    color: white;
                    padding: 15px 20px;
                    border-radius: 4px;
                    z-index: 10000;
                    font-weight: bold;
                    box-shadow: 0 4px 6px rgba(0, 0, 0, 0.1);
                    animation: slideIn 0.3s ease-out;
                `;
                document.body.appendChild(alertDiv);

                setTimeout(() => {
                    alertDiv.remove();
                }, 4000);

                btnElement.disabled = false;
                btnElement.textContent = 'Ag. carro';
                return;
            }

            throw new Error(errorData.error || 'Error al agregar el artículo al carro');
        }

        btnElement.disabled = false;
        btnElement.textContent = 'Ag. carro';

        const successDiv = document.createElement('div');
        successDiv.className = 'success-message';

        if (!esIntegra) {
            successDiv.textContent = 'Artículo agregado con advertencias de integridad';
            successDiv.style.backgroundColor = '#ffc107';
            successDiv.style.color = '#212529';
        } else {
            successDiv.textContent = 'Artículo agregado correctamente';
            successDiv.style.backgroundColor = '#28a745';
            successDiv.style.color = 'white';
        }

        successDiv.style.cssText += `
            position: fixed;
            top: 20px;
            right: 20px;
            padding: 10px 20px;
            border-radius: 4px;
            z-index: 10000;
            animation: slideIn 0.3s ease-out;
        `;
        document.body.appendChild(successDiv);

        setTimeout(() => {
            successDiv.remove();
        }, 3000);

        cerrarModalArticulos();

        // 🔄 ACTUALIZAR RESUMEN AUTOMÁTICAMENTE DESPUÉS DE AGREGAR ARTÍCULO
        try {
            console.log('🔄 [AGREGAR] Iniciando actualización completa del resumen...');

            // 🎯 DELAY ESTRATÉGICO: Esperar a que el backend procese completamente
            await new Promise(resolve => setTimeout(resolve, 300));

            // 1. Actualizar lista de artículos del carro
            await mostrarArticulosDelCarro();
            console.log('✅ [AGREGAR] Lista de artículos actualizada');

            // 2. FORZAR recarga de ingredientes
            const ingredientes = await obtenerResumenIngredientesCarro(carroId, colaborador.id);
            await mostrarResumenIngredientes(ingredientes);
            console.log('✅ [AGREGAR] Resumen de ingredientes actualizado');

            // 3. FORZAR recarga de mixes solo en carros externos
            if (window._carroActivoInfo?.tipo_carro === 'externa') {
                const mixes = await obtenerResumenMixesCarro(carroId, colaborador.id);
                mostrarResumenMixes(mixes);
                console.log('✅ [AGREGAR] Resumen de mixes actualizado');
            } else {
                const seccionMixes = document.getElementById('resumen-mixes');
                if (seccionMixes) seccionMixes.style.display = 'none';
            }

            // 4. 🎯 FORZAR ACTUALIZACIÓN DE ARTÍCULOS EXTERNOS (CRÍTICO)
            const articulos = await obtenerResumenArticulosCarro(carroId, colaborador.id);
            const seccionArticulos = document.getElementById('resumen-articulos');

            console.log(`🔍 [AGREGAR-ARTÍCULOS] Artículos obtenidos: ${articulos?.length || 0}`);

            if (articulos && articulos.length > 0) {
                // FORZAR visualización de la sección
                if (seccionArticulos) {
                    seccionArticulos.style.display = 'block';
                    // Forzar reflow para asegurar que el cambio se aplique
                    seccionArticulos.offsetHeight;
                    console.log('✅ [AGREGAR-ARTÍCULOS] Sección mostrada y forzado reflow');
                }

                // FORZAR actualización de la tabla
                mostrarResumenArticulos(articulos);
                console.log('✅ [AGREGAR-ARTÍCULOS] Tabla actualizada con datos');
            } else {
                // Si no hay artículos, ocultar sección
                if (seccionArticulos) {
                    seccionArticulos.style.display = 'none';
                    console.log('ℹ️ [AGREGAR-ARTÍCULOS] No hay artículos, sección oculta');
                }
            }

            console.log('✅ [AGREGAR] Resumen completo actualizado correctamente');
        } catch (updateError) {
            console.error('⚠️ [AGREGAR] Error al actualizar resumen:', updateError);
            // No mostrar error al usuario, solo log para debug
        }

    } catch (error) {
        console.error('Error:', error);
        mostrarError(error.message);
        btnElement.disabled = false;
        btnElement.textContent = 'Ag. carro';
    }
}

// Funciones para manejo de artículos en recetas
export async function cargarArticulosDisponibles() {
    try {
        // Para el desplegable de artículos en recetas, cargar TODOS los artículos
        // No aplicar filtro de tipo_carro para permitir insumos como "mezcla para grana de sol"
        const response = await fetch('http://localhost:3002/api/produccion/articulos');
        if (!response.ok) {
            throw new Error('Error al cargar artículos disponibles');
        }
        const responseData = await response.json();
        // ✅ CORRECCIÓN: Manejar nuevo formato de respuesta { success, data, total }
        const articulos = responseData.data || responseData;
        state.articulosDisponibles = articulos;
        actualizarSelectorArticulos();
    } catch (error) {
        mostrarError(error.message);
        console.error(error);
    }
}

export function actualizarSelectorArticulos() {
    const inputBuscar = document.getElementById('buscar-articulo-receta');
    const inputOculto = document.getElementById('selector-articulo');
    if (inputBuscar) inputBuscar.value = '';
    if (inputOculto) inputOculto.value = '';
}

export function toggleCantidadArticuloField() {
    const selector = document.getElementById('selector-articulo');
    const cantidadContainer = document.getElementById('cantidad-articulo-container');
    if (!selector || !cantidadContainer) return;

    if (selector.value) {
        cantidadContainer.style.display = 'block';
    } else {
        cantidadContainer.style.display = 'none';
        const inputCantidad = document.getElementById('input-cantidad-articulo');
        if (inputCantidad) inputCantidad.value = '';
    }
}

export function agregarArticuloATabla(articulo, index) {
    const tbody = document.querySelector('#tabla-articulos-receta tbody');
    if (!tbody) return;

    // Buscar la información completa del artículo en state.articulosDisponibles
    const articuloCompleto = state.articulosDisponibles.find(art => art.numero === articulo.articulo_numero);

    // Obtener descripción y código de barras
    const descripcion = articuloCompleto ? articuloCompleto.nombre : 'Descripción no disponible';
    const codigoBarras = articuloCompleto ? (articuloCompleto.codigo_barras || 'Sin código') : 'Sin código';

    const tr = document.createElement('tr');
    tr.innerHTML = `
        <td>${articulo.articulo_numero}</td>
        <td title="${descripcion}">${descripcion}</td>
        <td>${codigoBarras}</td>
        <td>${Number(articulo.cantidad).toFixed(2)}</td>
        <td>
            <button class="btn-eliminar-articulo-receta" data-index="${index}" style="background-color: #dc3545; color: white; border: none; padding: 4px 8px; border-radius: 4px;">
                Eliminar
            </button>
        </td>
    `;
    tbody.appendChild(tr);
}

export function agregarArticuloDesdeSelector() {
    try {
        const selector = document.getElementById('selector-articulo');
        const cantidadInput = document.getElementById('input-cantidad-articulo');
        const buscarArt = document.getElementById('buscar-articulo-receta');
        if (buscarArt) buscarArt.value = '';
        const cntArtContainer = document.getElementById('cantidad-articulo-container');
        if (cntArtContainer) cntArtContainer.style.display = 'none';
        const articuloNumero = selector.value;
        const cantidad = Number(cantidadInput.value.replace(',', '.'));

        if (!articuloNumero) {
            throw new Error('Debe seleccionar un artículo');
        }

        if (isNaN(cantidad) || cantidad <= 0) {
            throw new Error('La cantidad debe ser un número mayor a 0');
        }

        const articuloSeleccionado = state.articulosDisponibles.find(a => a.numero === articuloNumero);

        const articulo = {
            articulo_numero: articuloSeleccionado.numero,
            cantidad: cantidad
        };

        state.articulosReceta.push(articulo);
        agregarArticuloATabla(articulo, state.articulosReceta.length - 1);

        selector.value = '';
        cantidadInput.value = '';

    } catch (error) {
        mostrarError(error.message);
    }
}

export function eliminarArticuloDeTabla(index) {
    if (index >= 0 && index < state.articulosReceta.length) {
        state.articulosReceta.splice(index, 1);
        const tbody = document.querySelector('#tabla-articulos-receta tbody');
        if (!tbody) return;
        tbody.innerHTML = '';
        state.articulosReceta.forEach((art, idx) => {
            agregarArticuloATabla(art, idx);
        });
    }
}

// Función para mostrar modal de receta
export async function mostrarModalReceta(articulo_numero, articulo_nombre, modo = 'auto', opciones = {}) {
    const modal = document.getElementById('modal-receta');
    if (modal) {
        try {
            if (modo === 'crear') {
                state.existeReceta = false;
            } else if (modo === 'editar') {
                state.existeReceta = true;
            }
            limpiarAlertaModalReceta();

            document.getElementById('articulo_numero').value = articulo_numero;
            document.getElementById('articulo_descripcion').value = articulo_nombre || '';

            // Detectar tipo y estado de carro para mostrar/ocultar sección de artículos y selector de alcance
            const carroId = document.getElementById('workspace-container')?.dataset?.carroId || sessionStorage.getItem('carroActivo');
            const desdeCarro = Boolean(opciones && opciones.desdeCarro && carroId);
            const enCalienteSolicitado = Boolean(opciones && opciones.enCaliente);
            let tipoCarro = 'interna';
            let estadoCarro = 'en_preparacion';

            if (carroId) {
                try {
                    const carroResponse = await fetch(`/api/produccion/carro/${carroId}/estado`);
                    if (carroResponse.ok) {
                        const carroData = await carroResponse.json();
                        tipoCarro = carroData.tipo_carro || 'interna';
                        estadoCarro = carroData.estado || 'en_preparacion';
                    }
                } catch (error) {
                    console.warn('Error al obtener tipo de carro:', error);
                }
            }

            const usarFlujoCarroInterno = Boolean(desdeCarro && tipoCarro === 'interna' && estadoCarro !== 'confirmado');
            state.contextoCarroReceta = usarFlujoCarroInterno
                ? { carroId: parseInt(carroId, 10), estadoCarro, tipoCarro, enCaliente: estadoCarro === 'preparado' || enCalienteSolicitado, desdeCarro: true }
                : null;

            // Mostrar/ocultar sección de artículos según tipo de carro
            const seccionArticulos = document.getElementById('seccion-articulos-receta');
            const contenedorArticulos = document.getElementById('contenedor-articulos');
            const formActionsArticulos = document.getElementById('form-actions-articulos');

            if (tipoCarro === 'externa') {
                if (seccionArticulos) seccionArticulos.style.display = 'block';
                if (contenedorArticulos) contenedorArticulos.style.display = 'block';
                if (formActionsArticulos) formActionsArticulos.style.display = 'block';

                // Cargar artículos disponibles
                await cargarArticulosDisponibles();
            } else {
                if (seccionArticulos) seccionArticulos.style.display = 'none';
                if (contenedorArticulos) contenedorArticulos.style.display = 'none';
                if (formActionsArticulos) formActionsArticulos.style.display = 'none';
            }

            // Cargar ingredientes disponibles
            await cargarIngredientesDisponibles();

            // Intentar obtener la receta existente (con ?carroId= si estamos en contexto de carro interno)
            let esOverrideCarroActivo = false;
            let overrideMotivo = '';
            if (modo !== 'crear') {
                try {
                    const carroParam = usarFlujoCarroInterno ? `&carroId=${encodeURIComponent(carroId)}` : '';
                    const response = await fetch(`/api/produccion/receta-detalle?codigo=${encodeURIComponent(articulo_numero)}${carroParam}`);

                    if (response.ok) {
                        const receta = await response.json();
                        document.getElementById('descripcion_receta').value = receta.descripcion || '';
                        state.ingredientesCargados = receta.ingredientes || [];
                        state.articulosReceta = receta.articulos || [];
                        state.existeReceta = true;
                        esOverrideCarroActivo = Boolean(receta.es_override_carro);
                        overrideMotivo = receta.override_motivo || '';
                    } else if (response.status === 404) {
                        document.getElementById('descripcion_receta').value = '';
                        state.ingredientesCargados = [];
                        state.articulosReceta = [];
                        state.existeReceta = false;
                    }
                } catch (error) {
                    console.error('Error al cargar la receta:', error);
                    document.getElementById('descripcion_receta').value = '';
                    state.ingredientesCargados = [];
                    state.articulosReceta = [];
                }
            } else {
                document.getElementById('descripcion_receta').value = '';
                state.ingredientesCargados = [];
                state.articulosReceta = [];
            }

            // Actualizar tablas, encabezado contextual y selector de alcance
            actualizarEncabezadoModalReceta(state.existeReceta);

            const alcanceBox = document.getElementById('modal-receta-alcance-box');
            const radioMaestra = document.getElementById('modal-receta-alcance-maestra');
            const radioCarro = document.getElementById('modal-receta-alcance-carro');
            const motivoInput = document.getElementById('modal-receta-motivo');
            if (alcanceBox) {
                if (usarFlujoCarroInterno) {
                    alcanceBox.style.display = 'block';
                    if (esOverrideCarroActivo && radioCarro) {
                        radioCarro.checked = true;
                    } else if (radioMaestra) {
                        radioMaestra.checked = true;
                    }
                    if (motivoInput) motivoInput.value = overrideMotivo || '';
                } else {
                    alcanceBox.style.display = 'none';
                    if (radioMaestra) radioMaestra.checked = true;
                    if (motivoInput) motivoInput.value = '';
                }
            }

            if (usarFlujoCarroInterno && estadoCarro === 'preparado') {
                const titulo = document.getElementById('modal-receta-titulo') || document.querySelector('#modal-receta h2');
                if (titulo) titulo.textContent = '🔧 Ajustar Insumo / Receta en Caliente';
                const btnGuardar = document.getElementById('btn-guardar-receta');
                if (btnGuardar) btnGuardar.textContent = '🔍 Previsualizar y Aplicar Ajuste';
                mostrarAlertaModalReceta(
                    '⚡ Este carro ya está en producción (insumos descontados). Antes de confirmar verás exactamente qué insumos se devuelven o descuentan del stock. Tu cronómetro no se detiene.',
                    'warning'
                );
            } else if (usarFlujoCarroInterno && esOverrideCarroActivo) {
                mostrarAlertaModalReceta(
                    '⚡ Este artículo tiene un reemplazo puntual activo solo para este carro.',
                    'info'
                );
            } else if (estadoCarro === 'confirmado') {
                mostrarAlertaModalReceta(
                    'ℹ️ Este carro ya fue asentado. Los cambios que guardes actualizarán la receta maestra para futuros carros sin modificar este carro cerrado.',
                    'info'
                );
            }

            const tbody = document.querySelector('#tabla-ingredientes tbody');
            if (tbody) {
                tbody.innerHTML = '';
                state.ingredientesCargados.forEach((ingrediente, index) => {
                    agregarIngredienteATabla(ingrediente, index);
                });
            }

            const tbodyArticulos = document.querySelector('#tabla-articulos-receta tbody');
            if (tbodyArticulos) {
                tbodyArticulos.innerHTML = '';
                state.articulosReceta.forEach((articulo, index) => {
                    agregarArticuloATabla(articulo, index);
                });
            }

            modal.style.display = 'block';
            setTimeout(() => {
                modal.classList.add('show');
            }, 10);

        } catch (error) {
            console.error('Error al preparar el modal de receta:', error);
            mostrarError('Error al preparar el formulario de receta');
            modal.style.display = 'none';
        }
    }
}

// Funciones auxiliares para ingredientes
async function cargarIngredientesDisponibles() {
    try {
        const response = await fetch('/api/produccion/ingredientes');
        if (!response.ok) {
            throw new Error('Error al cargar ingredientes');
        }
        ingredientesDisponibles = await response.json();
        actualizarSelectorIngredientes();
    } catch (error) {
        mostrarError('No se pudieron cargar los ingredientes');
        console.error(error);
    }
}

function actualizarSelectorIngredientes() {
    const inputBuscar = document.getElementById('buscar-ingrediente-receta');
    const inputOculto = document.getElementById('selector-ingrediente');
    if (inputBuscar) inputBuscar.value = '';
    if (inputOculto) inputOculto.value = '';
}

function agregarIngredienteATabla(ingrediente, index) {
    const tbody = document.querySelector('#tabla-ingredientes tbody');
    if (!tbody) return;

    const esInsumo = ingrediente.unidad_medida === 'unidades' || ingrediente.unidad_medida === 'u' || 
                     (ingrediente.ingrediente_id && (ingredientesDisponibles || []).some(i => i.id === ingrediente.ingrediente_id && i.es_insumo));

    const unidadMedida = esInsumo ? 'unidades' : ingrediente.unidad_medida;
    const cantidadFormateada = esInsumo
        ? Math.round(ingrediente.cantidad).toString()
        : parseFloat(Number(ingrediente.cantidad).toFixed(6)).toString();

    const tr = document.createElement('tr');
    tr.innerHTML = `
        <td>${ingrediente.nombre_ingrediente}</td>
        <td>${unidadMedida}</td>
        <td>${cantidadFormateada}</td>
        <td>
            <button class="btn-eliminar-ingrediente" data-index="${index ?? state.ingredientesCargados.length - 1}"
                    style="background-color: #dc3545; color: white; border: none; 
                           padding: 4px 8px; border-radius: 4px;">
                Eliminar
            </button>
        </td>
    `;
    tbody.appendChild(tr);
}

// --- LÓGICA DE BÚSQUEDA INTELIGENTE PARA MODAL RECETA ---
function manejarBusquedaIngredienteReceta(e) {
    const input = e.target;
    const listaResultados = document.getElementById('lista-resultados-ingrediente-receta');
    const hiddenInput = document.getElementById('selector-ingrediente');
    const query = input.value.trim();

    if (query === '') {
        hiddenInput.value = '';
        listaResultados.style.display = 'none';
        const cantidadContainer = document.getElementById('cantidad-container');
        if (cantidadContainer) cantidadContainer.style.display = 'none';
        return;
    }

    const tokens = normalizarTexto(query).split(/\s+/).filter(t => t.length > 0);

    const resultados = ingredientesDisponibles.filter(ing => {
        const nombreNormalizado = normalizarTexto(ing.nombre);
        return tokens.every(token => nombreNormalizado.includes(token)); // Lógica AND
    });

    listaResultados.innerHTML = '';
    if (resultados.length > 0) {
        resultados.slice(0, 50).forEach(ing => {
            const li = document.createElement('li');
            const badgeInsumo = ing.es_insumo ? `<span style="background-color: #64748b; color: white; padding: 2px 6px; border-radius: 4px; font-size: 0.8em; margin-right: 5px; font-weight: bold;">Insumo</span>` : '';
            const sectorDisplay = ing.sector_letra ? ` [Sector ${ing.sector_letra}]` : '';
            
            const stockActual = parseFloat(ing.stock_actual || 0);
            const colorStock = stockActual <= 0 ? '#dc3545' : '#6c757d';
            const stockDisplay = `<span style="float: right; color: ${colorStock}; font-weight: bold;">[Stock: ${stockActual}]</span>`;
            
            li.innerHTML = `<span>${badgeInsumo}${ing.nombre} (${ing.unidad_medida})${sectorDisplay}</span> ${stockDisplay}`;

            li.addEventListener('click', () => {
                hiddenInput.value = ing.id;
                input.value = ing.nombre;
                listaResultados.innerHTML = '';
                listaResultados.style.display = 'none';

                // Mostrar campo de cantidad y hacerle focus
                const cantidadContainer = document.getElementById('cantidad-container');
                if (cantidadContainer) {
                    cantidadContainer.style.display = 'block';
                    document.getElementById('input-cantidad-ingrediente').focus();
                }
            });
            listaResultados.appendChild(li);
        });
        listaResultados.style.display = 'block';
    } else {
        listaResultados.innerHTML = '<li style="padding: 8px 12px; color: #dc3545; cursor: default;">No se encontraron ingredientes</li>';
        listaResultados.style.display = 'block';
    }
}

function manejarBusquedaArticuloReceta(e) {
    const input = e.target;
    const listaResultados = document.getElementById('lista-resultados-articulo-receta');
    const hiddenInput = document.getElementById('selector-articulo');
    const query = input.value.trim();

    if (query === '') {
        hiddenInput.value = '';
        listaResultados.style.display = 'none';
        const cantidadContainer = document.getElementById('cantidad-articulo-container');
        if (cantidadContainer) cantidadContainer.style.display = 'none';
        return;
    }

    const tokens = normalizarTexto(query).split(/\s+/).filter(t => t.length > 0);

    const resultados = (state.articulosDisponibles || []).filter(art => {
        const nombreNormalizado = normalizarTexto(art.nombre);
        const numeroNormalizado = normalizarTexto(art.numero ? art.numero.toString() : '');
        return tokens.every(token => nombreNormalizado.includes(token) || numeroNormalizado.includes(token));
    });

    listaResultados.innerHTML = '';
    if (resultados.length > 0) {
        resultados.slice(0, 50).forEach(art => {
            const li = document.createElement('li');
            const stockFormateado = formatearStock(art.stock_consolidado);
            const sectorDisplay = art.sector_letra ? ` [Sector ${art.sector_letra}]` : '';
            li.innerHTML = `
                <div style="display: flex; justify-content: space-between; width: 100%;">
                    <span>${art.numero} - ${art.nombre}${sectorDisplay}</span>
                    <span style="color: #6c757d; font-size: 0.9em; font-weight: bold;">(Stock: ${stockFormateado})</span>
                </div>
            `;

            li.addEventListener('click', () => {
                hiddenInput.value = art.numero;
                input.value = art.nombre;
                listaResultados.innerHTML = '';
                listaResultados.style.display = 'none';

                // Mostrar campo de cantidad y hacerle focus
                const cantidadContainer = document.getElementById('cantidad-articulo-container');
                if (cantidadContainer) {
                    cantidadContainer.style.display = 'block';
                    document.getElementById('input-cantidad-articulo').focus();
                }
            });
            listaResultados.appendChild(li);
        });
        listaResultados.style.display = 'block';
    } else {
        listaResultados.innerHTML = '<li style="padding: 8px 12px; color: #dc3545; cursor: default;">No se encontraron artículos</li>';
        listaResultados.style.display = 'block';
    }
}

// Event listeners
document.addEventListener('DOMContentLoaded', () => {
    const formReceta = document.getElementById('form-receta');
    if (formReceta) {
        formReceta.addEventListener('submit', (e) => {
            e.preventDefault();
        });
    }

    // Activar buscadores inteligentes de la receta
    const inputBuscarIngrediente = document.getElementById('buscar-ingrediente-receta');
    if (inputBuscarIngrediente) {
        inputBuscarIngrediente.addEventListener('input', manejarBusquedaIngredienteReceta);
        inputBuscarIngrediente.addEventListener('focus', manejarBusquedaIngredienteReceta);
    }

    const inputBuscarArticulo = document.getElementById('buscar-articulo-receta');
    if (inputBuscarArticulo) {
        inputBuscarArticulo.addEventListener('input', manejarBusquedaArticuloReceta);
        inputBuscarArticulo.addEventListener('focus', manejarBusquedaArticuloReceta);
    }

    // Ocultar listas al hacer clic fuera
    document.addEventListener('click', (e) => {
        if (inputBuscarIngrediente && e.target !== inputBuscarIngrediente) {
            const listaIng = document.getElementById('lista-resultados-ingrediente-receta');
            if (listaIng && !listaIng.contains(e.target)) listaIng.style.display = 'none';
        }
        if (inputBuscarArticulo && e.target !== inputBuscarArticulo) {
            const listaArt = document.getElementById('lista-resultados-articulo-receta');
            if (listaArt && !listaArt.contains(e.target)) listaArt.style.display = 'none';
        }
    });

    // Event listeners para el modal de receta
    const btnGuardarReceta = document.getElementById('btn-guardar-receta');
    if (btnGuardarReceta) {
        const fmtPeso = (val) => Number(val || 0).toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

        const manejarErroresGuardrail409 = async (response, errorData, errMsg, articulo_numero, reintentarFn) => {
            if (response.status === 409 && errorData && errorData.codigo === 'DESCALCE_KILOS_RECETA_VS_FICHA') {
                const kilosReceta = Number(errorData.kilos_receta_mp || 0).toFixed(2);
                const kilosFicha = Number(errorData.kilos_ficha || 0).toFixed(2);
                if (typeof Swal !== 'undefined') {
                    const conf = await Swal.fire({
                        icon: 'warning',
                        title: '⚠️ Diferencia de kilos en la receta',
                        html: `
                            <div style="text-align:left;font-size:13.5px;line-height:1.5;">
                                <p style="margin-bottom:8px;">La materia prima alimenticia de esta receta suma <strong>${escaparAtributoHtml(kilosReceta)} kg</strong>, pero la ficha del artículo <strong>${escaparAtributoHtml(errorData.articulo_numero || articulo_numero)}</strong> declara <strong>${escaparAtributoHtml(kilosFicha)} kg</strong>.</p>
                                <p style="margin:0;color:#475569;">Podés volver a corregir las cantidades o guardar igualmente si esta diferencia es intencional.</p>
                            </div>
                        `,
                        showCancelButton: true,
                        confirmButtonText: '⚠️ Guardar igual',
                        cancelButtonText: '🔍 Corregir cantidades',
                        confirmButtonColor: '#d97706',
                        cancelButtonColor: '#2563eb',
                        reverseButtons: true,
                        focusCancel: true
                    });
                    if (conf.isConfirmed) {
                        return await reintentarFn({ forzar_descalce_kilos: true });
                    }
                    mostrarAlertaModalReceta(errMsg, 'warning');
                    return { cancelado: true };
                }
                mostrarAlertaModalReceta(errMsg, 'warning');
                return { cancelado: true };
            }

            if (response.status === 409 && errorData && errorData.codigo === 'BULTO_PRIMARIO_REQUIERE_CONFIRMACION_HIBRIDA') {
                const ingNombre = errorData.ingrediente_vinculado?.nombre || 'materia prima';
                if (typeof Swal !== 'undefined') {
                    const conf = await Swal.fire({
                        icon: 'warning',
                        title: '⚠️ Bulto primario de compra directa',
                        html: `
                            <div style="text-align:left;font-size:13.5px;line-height:1.5;">
                                <p style="margin-bottom:8px;">El artículo <strong>${escaparAtributoHtml(errorData.articulo_numero || articulo_numero)}</strong> es un bulto primario de compra directa vinculado al costo de <strong>${escaparAtributoHtml(ingNombre)}</strong>.</p>
                                <p style="margin:0;color:#475569;">¿Confirmás que deseás habilitarlo como formato híbrido y crear esta receta?</p>
                            </div>
                        `,
                        showCancelButton: true,
                        confirmButtonText: 'Sí, habilitar formato híbrido',
                        cancelButtonText: 'Cancelar',
                        confirmButtonColor: '#d97706',
                        cancelButtonColor: '#64748b',
                        reverseButtons: true,
                        focusCancel: true
                    });
                    if (conf.isConfirmed) {
                        return await reintentarFn({ confirmar_formato_hibrido: true });
                    }
                    mostrarAlertaModalReceta(errMsg, 'warning');
                    return { cancelado: true };
                }
                mostrarAlertaModalReceta(errMsg, 'warning');
                return { cancelado: true };
            }

            return null;
        };

        const parsearRespuestaError = async (response, fallbackMsg) => {
            const rawErr = await response.text();
            let errorData = null;
            let errMsg = fallbackMsg;
            try {
                errorData = JSON.parse(rawErr);
                errMsg = errorData.error || errorData.detalle || errMsg;
            } catch (_) {
                if (rawErr && rawErr.trim() && !rawErr.trim().startsWith('<')) {
                    errMsg = rawErr.trim();
                }
            }
            return { errorData, errMsg };
        };

        const enviarAjusteCarroInterno = async (ctxCarro, flagsOverride = {}) => {
            const articulo_numero = document.getElementById('articulo_numero').value.trim();
            const descripcion = document.getElementById('descripcion_receta').value;
            const alcanceSel = document.querySelector('input[name="modal_receta_alcance"]:checked')?.value || 'RECETA_MAESTRA';
            const motivo = (document.getElementById('modal-receta-motivo')?.value || '').trim();
            const colaboradorData = localStorage.getItem('colaboradorActivo');
            const colaborador = colaboradorData ? JSON.parse(colaboradorData) : null;

            if (!colaborador?.id) {
                throw new Error('No hay colaborador activo seleccionado.');
            }
            if (!articulo_numero) {
                throw new Error('El código de artículo es requerido');
            }
            if (state.ingredientesCargados.length === 0) {
                throw new Error('Debe incluir al menos un ingrediente o insumo.');
            }

            const basePayload = {
                usuarioId: colaborador.id,
                articulo_numero,
                descripcion,
                alcance: alcanceSel,
                motivo: motivo || null,
                ingredientes: state.ingredientesCargados.map(ing => ({
                    ingrediente_id: ing.ingrediente_id,
                    nombre_ingrediente: ing.nombre_ingrediente,
                    unidad_medida: ing.unidad_medida,
                    cantidad: Number(ing.cantidad)
                })),
                ...flagsOverride
            };

            if (ctxCarro.estadoCarro === 'preparado') {
                // Paso 1: Previsualizar impacto de stock en modo solo lectura
                const prevRes = await fetch(`/api/produccion/carro/${ctxCarro.carroId}/ajustar-receta/previsualizar`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(basePayload)
                });
                if (!prevRes.ok) {
                    const { errorData, errMsg } = await parsearRespuestaError(prevRes, `Error HTTP ${prevRes.status} al previsualizar ajuste`);
                    const manejado = await manejarErroresGuardrail409(prevRes, errorData, errMsg, articulo_numero, (extra) => enviarAjusteCarroInterno(ctxCarro, { ...flagsOverride, ...extra }));
                    if (manejado) return manejado;
                    throw new Error(errMsg);
                }

                const prevData = await prevRes.json();
                const deltas = Array.isArray(prevData.deltas_stock) ? prevData.deltas_stock : [];
                const alertasNeg = Array.isArray(prevData.alertas_stock_negativo) ? prevData.alertas_stock_negativo : [];
                const advs = Array.isArray(prevData.advertencias) ? prevData.advertencias : [];

                if (deltas.length === 0 && alcanceSel === 'SOLO_ESTE_CARRO') {
                    mostrarAlertaModalReceta('ℹ️ No hay diferencias de consumo respecto de lo ya descontado en este carro.', 'info');
                    return { cancelado: true };
                }

                const filasDeltasHtml = deltas.length > 0
                    ? deltas.map(d => {
                        const esDevolucion = Number(d.delta_stock_sistema) > 0;
                        const color = esDevolucion ? '#15803d' : '#b91c1c';
                        const badge = esDevolucion
                            ? `<span style="background:#dcfce7;color:#15803d;padding:1px 6px;border-radius:4px;font-weight:700;">+${Number(d.delta_stock_sistema)} ${escaparAtributoHtml(d.unidad_medida)} (devuelve)</span>`
                            : `<span style="background:#fee2e2;color:#b91c1c;padding:1px 6px;border-radius:4px;font-weight:700;">${Number(d.delta_stock_sistema)} ${escaparAtributoHtml(d.unidad_medida)} (descuenta)</span>`;
                        return `
                            <li style="margin-bottom:6px;">
                                <strong>${escaparAtributoHtml(d.nombre)}</strong>: ${badge}
                                <div style="font-size:11.5px;color:#475569;">
                                    Carro: ${Number(d.descontado_actual)} → ${Number(d.nuevo_requerido)} ${escaparAtributoHtml(d.unidad_medida)}
                                    · Stock: ${Number(d.stock_actual)} → <strong style="color:${Number(d.stock_proyectado) < 0 ? '#dc2626' : color};">${Number(d.stock_proyectado)}</strong>
                                </div>
                            </li>
                        `;
                    }).join('')
                    : '<li style="color:#475569;">Sin cambios de stock en este carro (solo actualiza receta/costo técnico).</li>';

                const costoPrev = prevData.costo_tecnico_preview;
                const costoHtml = alcanceSel === 'RECETA_MAESTRA' && costoPrev
                    ? `<div style="background:#eff6ff;border:1px solid #bfdbfe;border-radius:6px;padding:8px 10px;margin-top:8px;font-size:12.5px;color:#1e40af;">
                         📌 <strong>Receta definitiva:</strong> actualiza costo técnico de <strong>${escaparAtributoHtml(costoPrev.articulo_id)}</strong>:
                         $${fmtPeso(costoPrev.costo_base_anterior)} → <strong>$${fmtPeso(costoPrev.costo_base_nuevo)}</strong>
                         (precios comerciales sin cambios).
                       </div>`
                    : `<div style="background:#fef3c7;border:1px solid #fde68a;border-radius:6px;padding:8px 10px;margin-top:8px;font-size:12.5px;color:#92400e;">
                         ⚡ <strong>Reemplazo puntual:</strong> solo aplica a este carro. Sin cambios en receta maestra ni costos.
                       </div>`;

                const negHtml = alertasNeg.length > 0
                    ? `<div style="background:#fef2f2;border:1px solid #fecaca;border-radius:6px;padding:8px 10px;margin-top:8px;font-size:12px;color:#991b1b;">
                         ⚠️ <strong>Atención stock negativo:</strong> ${alertasNeg.map(a => `${escaparAtributoHtml(a.nombre)} quedará en ${Number(a.stock_proyectado)} ${escaparAtributoHtml(a.unidad_medida)}`).join(' · ')}. Podés registrar un ingreso manual luego si corresponde.
                       </div>`
                    : '';

                const advHtml = advs.length > 0
                    ? `<div style="background:#fffbeb;border:1px solid #fde68a;border-radius:6px;padding:8px 10px;margin-top:8px;font-size:12px;color:#92400e;">
                         ${advs.map(a => `<div>• ${escaparAtributoHtml(a.mensaje)}</div>`).join('')}
                       </div>`
                    : '';

                if (typeof Swal !== 'undefined') {
                    const conf = await Swal.fire({
                        title: '🔧 Confirmar ajuste en caliente',
                        html: `
                            <div style="text-align:left;font-size:13px;line-height:1.45;">
                                <div style="margin-bottom:6px;">Artículo: <strong>${escaparAtributoHtml(prevData.articulo_numero)}</strong> (${Number(prevData.cantidad_articulo_en_carro)} u en carro #${prevData.carro_id})</div>
                                <ul style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:6px;padding:10px 12px 10px 24px;margin:0;max-height:220px;overflow-y:auto;">
                                    ${filasDeltasHtml}
                                </ul>
                                ${costoHtml}
                                ${negHtml}
                                ${advHtml}
                            </div>
                        `,
                        showCancelButton: true,
                        confirmButtonText: alertasNeg.length > 0 ? '✅ Aplicar igual' : '✅ Confirmar y ajustar stock',
                        cancelButtonText: 'Volver a editar',
                        confirmButtonColor: '#d97706',
                        cancelButtonColor: '#64748b',
                        reverseButtons: true,
                        width: '560px'
                    });
                    if (!conf.isConfirmed) return { cancelado: true };
                }
            }

            // Paso 2: Aplicar ajuste atómico
            const aplRes = await fetch(`/api/produccion/carro/${ctxCarro.carroId}/ajustar-receta/aplicar`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(basePayload)
            });
            if (!aplRes.ok) {
                const { errorData, errMsg } = await parsearRespuestaError(aplRes, `Error HTTP ${aplRes.status} al aplicar ajuste`);
                const manejado = await manejarErroresGuardrail409(aplRes, errorData, errMsg, articulo_numero, (extra) => enviarAjusteCarroInterno(ctxCarro, { ...flagsOverride, ...extra }));
                if (manejado) return manejado;
                throw new Error(errMsg);
            }

            const respData = await aplRes.json().catch(() => ({}));
            return { ok: true, articulo_numero, respData, desdeAjusteCarro: true };
        };

        const enviarGuardadoReceta = async (flagsOverride = {}) => {
            if (state.contextoCarroReceta && state.contextoCarroReceta.desdeCarro && state.contextoCarroReceta.tipoCarro === 'interna' && state.contextoCarroReceta.estadoCarro !== 'confirmado') {
                return await enviarAjusteCarroInterno(state.contextoCarroReceta, flagsOverride);
            }

            const articulo_numero = document.getElementById('articulo_numero').value.trim();
            const descripcion = document.getElementById('descripcion_receta').value;

            if (!articulo_numero) {
                throw new Error('El código de artículo es requerido');
            }

            if (state.ingredientesCargados.length === 0 && state.articulosReceta.length === 0) {
                throw new Error('Debe agregar al menos un ingrediente o artículo a la receta');
            }

            // Detectar si es un carro de producción externa para permitir recetas sin ingredientes
            const carroId = document.getElementById('workspace-container')?.dataset?.carroId || sessionStorage.getItem('carroActivo');
            let tipoCarroActual = 'interna';
            let esProduccionExternaConArticuloPrincipal = false;

            if (carroId) {
                try {
                    const carroResponse = await fetch(`/api/produccion/carro/${carroId}/estado`);
                    if (carroResponse.ok) {
                        const carroData = await carroResponse.json();
                        tipoCarroActual = carroData.tipo_carro || 'interna';
                        esProduccionExternaConArticuloPrincipal = (
                            tipoCarroActual === 'externa' &&
                            state.articulosReceta.length > 0 &&
                            state.ingredientesCargados.length === 0
                        );
                    }
                } catch (error) {
                    console.warn('Error al obtener tipo de carro:', error);
                }
            }

            const datos = {
                articulo_numero,
                descripcion,
                reemplazar_ingredientes: true,
                reemplazar_articulos: tipoCarroActual === 'externa',
                ingredientes: state.ingredientesCargados.map(ing => ({
                    ingrediente_id: ing.ingrediente_id,
                    nombre_ingrediente: ing.nombre_ingrediente,
                    unidad_medida: ing.unidad_medida,
                    cantidad: Number(ing.cantidad)
                })),
                articulos: state.articulosReceta.map(art => ({
                    articulo_numero: art.articulo_numero,
                    cantidad: Number(art.cantidad)
                })),
                esProduccionExternaConArticuloPrincipal: esProduccionExternaConArticuloPrincipal,
                ...flagsOverride
            };

            const url = state.existeReceta
                ? `/api/produccion/receta-detalle?codigo=${encodeURIComponent(articulo_numero)}`
                : '/api/produccion/recetas';
            const method = state.existeReceta ? 'PUT' : 'POST';

            const response = await fetch(url, {
                method,
                headers: {
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify(datos)
            });

            if (!response.ok) {
                const { errorData, errMsg } = await parsearRespuestaError(response, `Error HTTP ${response.status} al guardar la receta`);
                const manejado = await manejarErroresGuardrail409(response, errorData, errMsg, articulo_numero, (extra) => enviarGuardadoReceta({ ...flagsOverride, ...extra }));
                if (manejado) return manejado;
                throw new Error(errMsg);
            }

            const respData = await response.json().catch(() => ({}));
            return { ok: true, articulo_numero, respData };
        };

        btnGuardarReceta.addEventListener('click', async () => {
            limpiarAlertaModalReceta();
            const textoOriginal = btnGuardarReceta.textContent || 'Guardar Receta';
            btnGuardarReceta.disabled = true;
            btnGuardarReceta.textContent = '⏳ Guardando...';

            try {
                const res = await enviarGuardadoReceta();
                if (!res || res.cancelado) return;

                const { articulo_numero, respData } = res;
                state.ultimoArticuloEditado = articulo_numero;

                // 🔄 EMITIR EVENTO DE ACTUALIZACIÓN para sincronizar modales y carro
                console.log('🔔 [EVENTO] Emitiendo evento recetaActualizada...');
                document.dispatchEvent(new CustomEvent('recetaActualizada', {
                    detail: { articulo_numero }
                }));

                await refrescarTablaArticulosSiModalAbierto();
                cerrarModalReceta();

                const artPrincipal = respData?.costo_tecnico?.articulo_principal;
                const deltasStock = Array.isArray(respData?.deltas_stock) ? respData.deltas_stock : [];
                let msgExito = respData?.alcance === 'SOLO_ESTE_CARRO'
                    ? '⚡ Reemplazo puntual guardado solo para este carro (receta maestra intacta).'
                    : '✅ Receta guardada correctamente.';
                let duracionToast = 4500;
                if (deltasStock.length > 0) {
                    const resumenDeltas = deltasStock.map(d => `${d.nombre}: ${Number(d.delta_stock_sistema) > 0 ? '+' : ''}${Number(d.delta_stock_sistema)} ${d.unidad_medida}`).join(' · ');
                    msgExito += `\nStock ajustado: ${resumenDeltas}`;
                    duracionToast = 6500;
                }
                if (artPrincipal && Number.isFinite(Number(artPrincipal.costo_base_nuevo))) {
                    msgExito += `\nCosto técnico: $${fmtPeso(artPrincipal.costo_base_anterior)} → $${fmtPeso(artPrincipal.costo_base_nuevo)} (precios comerciales sin cambios).`;
                    duracionToast = 6500;
                }

                const successDiv = document.createElement('div');
                successDiv.className = 'success-message';
                successDiv.textContent = msgExito;
                successDiv.style.cssText = `
                    position: fixed;
                    top: 20px;
                    right: 20px;
                    background-color: #16a34a;
                    color: white;
                    padding: 12px 18px;
                    border-radius: 8px;
                    box-shadow: 0 8px 24px rgba(0,0,0,0.22);
                    font-size: 13.5px;
                    font-weight: 600;
                    line-height: 1.4;
                    max-width: 500px;
                    white-space: pre-line;
                    z-index: 100050;
                `;
                document.body.appendChild(successDiv);

                setTimeout(() => {
                    successDiv.remove();
                }, duracionToast);

            } catch (error) {
                mostrarAlertaModalReceta(error.message, 'error');
                mostrarError(error.message);
            } finally {
                btnGuardarReceta.disabled = false;
                if (btnGuardarReceta.textContent === '⏳ Guardando...') {
                    btnGuardarReceta.textContent = textoOriginal;
                }
            }
        });
    }

    // Event listeners para agregar ingredientes
    const btnAgregarIngrediente = document.getElementById('btn-agregar-ingrediente');
    if (btnAgregarIngrediente) {
        btnAgregarIngrediente.addEventListener('click', () => {
            try {
                const selector = document.getElementById('selector-ingrediente');
                const cantidadInput = document.getElementById('input-cantidad-ingrediente');

                const ingredienteId = selector.value;
                const cantidad = Number(cantidadInput.value.replace(',', '.'));
                const buscarIng = document.getElementById('buscar-ingrediente-receta');
                if (buscarIng) buscarIng.value = '';
                const cntContainer = document.getElementById('cantidad-container');
                if (cntContainer) cntContainer.style.display = 'none';
                if (!ingredienteId) {
                    throw new Error('Debe seleccionar un ingrediente');
                }

                if (isNaN(cantidad) || cantidad <= 0) {
                    throw new Error('La cantidad debe ser un número mayor a 0');
                }

                const ingredienteSeleccionado = ingredientesDisponibles.find(i => i.id === parseInt(ingredienteId));
                let cantidadFinal = cantidad;
                let unidadMedidaFinal = ingredienteSeleccionado.unidad_medida;

                if (ingredienteSeleccionado.es_insumo) {
                    cantidadFinal = Math.round(cantidad);
                    unidadMedidaFinal = 'unidades';
                }

                const ingrediente = {
                    ingrediente_id: ingredienteSeleccionado.id,
                    nombre_ingrediente: ingredienteSeleccionado.nombre,
                    unidad_medida: unidadMedidaFinal,
                    cantidad: cantidadFinal
                };

                state.ingredientesCargados.push(ingrediente);
                agregarIngredienteATabla(ingrediente);

                selector.value = '';
                cantidadInput.value = '';

            } catch (error) {
                mostrarError(error.message);
            }
        });
    }

    // Event listeners para agregar artículos
    const btnAgregarArticulo = document.getElementById('btn-agregar-articulo');
    if (btnAgregarArticulo) {
        btnAgregarArticulo.addEventListener('click', agregarArticuloDesdeSelector);
    }

    // Event listeners para selectores
    const selectorIngrediente = document.getElementById('selector-ingrediente');
    if (selectorIngrediente) {

    }

    const selectorArticulo = document.getElementById('selector-articulo');
    if (selectorArticulo) {
        selectorArticulo.addEventListener('change', toggleCantidadArticuloField);
    }

    // Event listeners para eliminar elementos
    document.addEventListener('click', async (e) => {
        if (e.target.classList.contains('btn-eliminar-ingrediente')) {
            const index = parseInt(e.target.dataset.index);
            if (!isNaN(index) && index >= 0 && index < state.ingredientesCargados.length) {
                state.ingredientesCargados.splice(index, 1);
                e.target.closest('tr').remove();
                const tbody = document.querySelector('#tabla-ingredientes tbody');
                tbody.querySelectorAll('.btn-eliminar-ingrediente').forEach((btn, i) => {
                    btn.dataset.index = i;
                });
            }
        }

        if (e.target.classList.contains('btn-eliminar-articulo-receta')) {
            const index = parseInt(e.target.dataset.index);
            eliminarArticuloDeTabla(index);
        }

        const btnAgregar = e.target.closest('.btn-agregar');
        if (btnAgregar) {
            const articulo_numero = btnAgregar.dataset.numero;
            const descripcion = btnAgregar.dataset.nombre || '';
            agregarAlCarro(articulo_numero, descripcion, btnAgregar);
        }

        const btnEditarReceta = e.target.closest('.btn-editar-receta');
        if (btnEditarReceta) {
            if (btnEditarReceta.dataset.bloqueadoPreparado === 'true') {
                e.preventDefault();
                e.stopPropagation();
                if (typeof Swal !== 'undefined') {
                    const resBloq = await Swal.fire({
                        icon: 'warning',
                        title: '🔒 Carro en producción (insumos descontados)',
                        html: `
                            <div style="text-align:left;font-size:13.5px;line-height:1.5;">
                                <p style="margin-bottom:8px;">Este carro ya descontó sus insumos del stock al pasar a <strong>Listo para producir</strong>. Editar la receta ahora dejaría desfasado el stock descontado respecto de la receta.</p>
                                <p style="margin:0;color:#475569;">Para corregir un insumo en este carro, primero devolvelo a edición con <strong>"Revertir a edición"</strong> (se devuelven los insumos descontados y se conservan tus ingresos manuales) y luego editá la receta.</p>
                            </div>
                        `,
                        showCancelButton: true,
                        confirmButtonText: '↩ Revertir a edición ahora',
                        cancelButtonText: 'Entendido',
                        confirmButtonColor: '#d97706',
                        cancelButtonColor: '#64748b',
                        reverseButtons: true,
                        focusCancel: true
                    });
                    if (resBloq.isConfirmed && typeof window.revertirCarroPreparado === 'function') {
                        await window.revertirCarroPreparado();
                    }
                } else {
                    mostrarError('Este carro ya descontó sus insumos. Primero usá "Revertir a edición" para editar la receta sin desfasar el stock.');
                }
                return;
            }
            const articulo_numero = btnEditarReceta.dataset.numero;
            const articulo_nombre = btnEditarReceta.dataset.nombre || '';
            const modo = btnEditarReceta.dataset.modo;
            const desdeCarro = btnEditarReceta.dataset.desdeCarro === 'true';
            const enCaliente = btnEditarReceta.dataset.modoEnCaliente === 'true';
            mostrarModalReceta(articulo_numero, articulo_nombre, modo, { desdeCarro, enCaliente });
        }

        const btnDesvincularReceta = e.target.closest('.btn-desvincular-receta');
        if (btnDesvincularReceta) {
            const articulo_numero = btnDesvincularReceta.dataset.numero;
            const articulo_nombre = btnDesvincularReceta.dataset.nombre || '';
            desvincularReceta(articulo_numero, articulo_nombre);
        }
    });

    // Event listeners para cerrar modales
    const modalReceta = document.getElementById('modal-receta');
    if (modalReceta) {
        const btnCerrar = modalReceta.querySelector('.close-modal');
        if (btnCerrar) {
            btnCerrar.addEventListener('click', cerrarModalReceta);
        }

        modalReceta.addEventListener('click', (e) => {
            if (e.target === modalReceta) {
                cerrarModalReceta();
            }
        });
    }

    const modalArticulos = document.getElementById('modal-articulos');
    if (modalArticulos) {
        const btnCerrar = modalArticulos.querySelector('.close-modal');
        if (btnCerrar) {
            btnCerrar.addEventListener('click', cerrarModalArticulos);
        }

        // ELIMINADO: Click fuera del modal ya NO cierra (backdrop estático)
        // El modal solo se cierra con el botón X o botón Cerrar
    }

    // Mejora solicitada por Martín - Event listeners para checkboxes de selección múltiple
    document.addEventListener('change', (e) => {
        if (e.target.classList.contains('seleccionar-articulo')) {
            const checkbox = e.target;
            const numeroArticulo = checkbox.dataset.numero;
            const nombreArticulo = checkbox.dataset.nombre;
            const esIntegra = checkbox.dataset.integra === 'true';

            // Buscar input de cantidad correspondiente
            const inputCantidad = document.querySelector(`.cantidad-multiple[data-numero="${numeroArticulo}"]`);
            const cantidad = inputCantidad ? parseFloat(inputCantidad.value) || 1 : 1;

            if (checkbox.checked) {
                // Agregar a selección persistente
                actualizarSeleccionEnTiempoReal(numeroArticulo, nombreArticulo, esIntegra, cantidad);

                // Agregar clase visual
                const fila = checkbox.closest('tr');
                if (fila) {
                    fila.classList.add('selected-row');
                }

                console.log(`🔍 [CHECKBOX] Seleccionado: ${nombreArticulo} (${cantidad})`);
            } else {
                // Remover de selección persistente
                removerSeleccionEnTiempoReal(numeroArticulo);

                // Remover clase visual
                const fila = checkbox.closest('tr');
                if (fila) {
                    fila.classList.remove('selected-row');
                }

                console.log(`🔍 [CHECKBOX] Deseleccionado: ${nombreArticulo}`);
            }
        }
    });
});

// Función para desvincular receta
async function desvincularReceta(articulo_numero, articulo_nombre) {
    try {
        if (!confirm(`¿Está seguro que desea desvincular la receta del artículo ${articulo_nombre}?`)) {
            return;
        }

        const deleteResponse = await fetch(`/api/produccion/receta-detalle?codigo=${encodeURIComponent(articulo_numero)}`, {
            method: 'DELETE'
        });

        if (!deleteResponse.ok) {
            const errorData = await deleteResponse.json();
            throw new Error(errorData.error || 'Error al desvincular la receta');
        }

        await refrescarTablaArticulosSiModalAbierto();

        const successDiv = document.createElement('div');
        successDiv.className = 'success-message';
        successDiv.textContent = 'Receta desvinculada correctamente';
        successDiv.style.cssText = `
            position: fixed;
            top: 20px;
            right: 20px;
            background-color: #28a745;
            color: white;
            padding: 10px 20px;
            border-radius: 4px;
            z-index: 10000;
        `;
        document.body.appendChild(successDiv);

        setTimeout(() => {
            successDiv.remove();
        }, 3000);

    } catch (error) {
        console.error('Error:', error);
        mostrarError(error.message);
    }
}

// 🔍 [FASE 2] FUNCIONES PARA SELECCIÓN MÚLTIPLE (SOLO PRODUCCIÓN INTERNA)

/**
 * Actualiza la visibilidad del botón de agregar múltiples artículos
 * Solo se muestra para carros de producción interna
 */
export function actualizarVisibilidadBotonMultiple() {
    const btnAgregarMultiples = document.getElementById('btn-agregar-multiples');
    if (!btnAgregarMultiples) return;

    // Detectar si hay checkboxes de selección múltiple en la tabla
    const checkboxes = document.querySelectorAll('.seleccionar-articulo');

    if (checkboxes.length > 0) {
        btnAgregarMultiples.style.display = 'inline-block';
        console.log('🔍 [FASE 2] Botón múltiple habilitado - checkboxes encontrados:', checkboxes.length);
    } else {
        btnAgregarMultiples.style.display = 'none';
        console.log('🔍 [FASE 2] Botón múltiple oculto - no hay checkboxes');
    }
}

/**
 * Función principal para agregar múltiples artículos al carro
 * Solo funciona para carros de producción interna
 */
export async function agregarMultiplesAlCarroInterno() {
    try {
        console.log('🔍 [FASE 2] Iniciando agregado múltiple...');

        // Verificar que es un carro de producción interna
        const carroId = document.getElementById('workspace-container')?.dataset?.carroId || sessionStorage.getItem('carroActivo');
        if (!carroId) {
            throw new Error('No hay un carro de producción activo');
        }

        let tipoCarro = 'interna';
        try {
            const carroResponse = await fetch(`http://localhost:3002/api/produccion/carro/${carroId}/estado`);
            if (carroResponse.ok) {
                const carroData = await carroResponse.json();
                tipoCarro = carroData.tipo_carro || 'interna';
            }
        } catch (error) {
            console.warn('Error al verificar tipo de carro:', error);
        }

        if (tipoCarro !== 'interna') {
            throw new Error('La selección múltiple solo está disponible para producción interna');
        }

        // Obtener artículos seleccionados
        const checkboxesSeleccionados = document.querySelectorAll('.seleccionar-articulo:checked');

        if (checkboxesSeleccionados.length === 0) {
            throw new Error('Debe seleccionar al menos un artículo');
        }

        console.log(`🔍 [FASE 2] Artículos seleccionados: ${checkboxesSeleccionados.length}`);

        // Validar cantidades y preparar datos
        const articulosParaAgregar = [];
        let hayErrores = false;
        let articulosConAdvertencias = [];

        checkboxesSeleccionados.forEach(checkbox => {
            const numeroArticulo = checkbox.dataset.numero;
            const nombreArticulo = checkbox.dataset.nombre;
            const esIntegra = checkbox.dataset.integra === 'true';

            // Buscar el input de cantidad correspondiente
            const inputCantidad = document.querySelector(`.cantidad-multiple[data-numero="${numeroArticulo}"]`);

            if (!inputCantidad) {
                console.error(`No se encontró input de cantidad para artículo ${numeroArticulo}`);
                hayErrores = true;
                return;
            }

            const cantidad = parseFloat(inputCantidad.value);

            if (isNaN(cantidad) || cantidad <= 0) {
                console.error(`Cantidad inválida para artículo ${numeroArticulo}: ${inputCantidad.value}`);
                hayErrores = true;
                return;
            }

            // Verificar integridad de receta
            if (!esIntegra) {
                articulosConAdvertencias.push(nombreArticulo);
            }

            articulosParaAgregar.push({
                numero: numeroArticulo,
                nombre: nombreArticulo,
                cantidad: cantidad,
                esIntegra: esIntegra
            });
        });

        if (hayErrores) {
            throw new Error('Hay errores en las cantidades. Verifique que todas sean números positivos.');
        }

        // Mostrar advertencia si hay artículos con problemas de integridad
        if (articulosConAdvertencias.length > 0) {
            const mensaje = `ADVERTENCIA: Los siguientes artículos tienen recetas con ingredientes que ya no existen:\n\n` +
                `${articulosConAdvertencias.join('\n')}\n\n` +
                `Esto puede causar errores en el cálculo de ingredientes necesarios.\n\n` +
                `¿Desea continuar agregando estos artículos al carro?`;

            if (!confirm(mensaje)) {
                return;
            }
        }

        // Obtener datos del colaborador
        const colaboradorData = localStorage.getItem('colaboradorActivo');
        if (!colaboradorData) {
            throw new Error('No hay colaborador seleccionado');
        }
        const colaborador = JSON.parse(colaboradorData);

        // Deshabilitar botón durante el proceso
        const btnAgregarMultiples = document.getElementById('btn-agregar-multiples');
        if (btnAgregarMultiples) {
            btnAgregarMultiples.disabled = true;
            btnAgregarMultiples.textContent = 'Agregando...';
        }

        // Procesar cada artículo
        let articulosAgregados = 0;
        let articulosConError = [];

        for (const articulo of articulosParaAgregar) {
            try {
                console.log(`🔍 [FASE 2] Agregando: ${articulo.nombre} (${articulo.cantidad})`);

                const response = await fetch(`http://localhost:3002/api/produccion/carro/${carroId}/articulo`, {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json'
                    },
                    body: JSON.stringify({
                        articulo_numero: articulo.numero,
                        descripcion: articulo.nombre,
                        cantidad: articulo.cantidad,
                        usuarioId: colaborador.id
                    })
                });

                if (!response.ok) {
                    const errorData = await response.json();

                    // Si el artículo ya existe, no es un error crítico
                    if (errorData.error === 'Este artículo ya fue agregado al carro') {
                        console.warn(`🔍 [FASE 2] Artículo ya existe: ${articulo.nombre}`);
                        articulosConError.push(`${articulo.nombre} (ya existe en el carro)`);
                    } else {
                        throw new Error(errorData.error || 'Error desconocido');
                    }
                } else {
                    articulosAgregados++;
                    console.log(`🔍 [FASE 2] ✅ Agregado: ${articulo.nombre}`);
                }

            } catch (error) {
                console.error(`🔍 [FASE 2] Error al agregar ${articulo.nombre}:`, error);
                articulosConError.push(`${articulo.nombre} (${error.message})`);
            }
        }

        // Restaurar botón
        if (btnAgregarMultiples) {
            btnAgregarMultiples.disabled = false;
            btnAgregarMultiples.textContent = '➕ Agregar seleccionados al carro';
        }

        // Mostrar resultado
        let mensaje = '';
        if (articulosAgregados > 0) {
            mensaje += `✅ ${articulosAgregados} artículo${articulosAgregados > 1 ? 's' : ''} agregado${articulosAgregados > 1 ? 's' : ''} correctamente`;
        }

        if (articulosConError.length > 0) {
            if (mensaje) mensaje += '\n\n';
            mensaje += `⚠️ Problemas con ${articulosConError.length} artículo${articulosConError.length > 1 ? 's' : ''}:\n${articulosConError.join('\n')}`;
        }

        // Mostrar notificación
        const notificationDiv = document.createElement('div');
        notificationDiv.className = 'success-message';
        notificationDiv.style.cssText = `
            position: fixed;
            top: 20px;
            right: 20px;
            background-color: ${articulosAgregados > 0 ? '#28a745' : '#ffc107'};
            color: ${articulosAgregados > 0 ? 'white' : '#212529'};
            padding: 15px 20px;
            border-radius: 4px;
            z-index: 10000;
            max-width: 400px;
            white-space: pre-line;
            font-weight: bold;
            box-shadow: 0 4px 6px rgba(0, 0, 0, 0.1);
        `;
        notificationDiv.textContent = mensaje;
        document.body.appendChild(notificationDiv);

        setTimeout(() => {
            notificationDiv.remove();
        }, 6000);

        // Si se agregó al menos un artículo, cerrar modal y actualizar
        if (articulosAgregados > 0) {
            cerrarModalArticulos();

            // Actualizar resumen automáticamente
            try {
                console.log('🔍 [FASE 2] Actualizando resumen después de agregado múltiple...');

                await mostrarArticulosDelCarro();

                const ingredientes = await obtenerResumenIngredientesCarro(carroId, colaborador.id);
                await mostrarResumenIngredientes(ingredientes);

                if (window._carroActivoInfo?.tipo_carro === 'externa') {
                    const mixes = await obtenerResumenMixesCarro(carroId, colaborador.id);
                    mostrarResumenMixes(mixes);
                } else {
                    const seccionMixes = document.getElementById('resumen-mixes');
                    if (seccionMixes) seccionMixes.style.display = 'none';
                }

                const articulos = await obtenerResumenArticulosCarro(carroId, colaborador.id);
                if (articulos && articulos.length > 0) {
                    mostrarResumenArticulos(articulos);
                    const seccionArticulos = document.getElementById('resumen-articulos');
                    if (seccionArticulos) {
                        seccionArticulos.style.display = 'block';
                    }
                }

                console.log('🔍 [FASE 2] ✅ Resumen actualizado correctamente');
            } catch (updateError) {
                console.error('🔍 [FASE 2] ⚠️ Error al actualizar resumen:', updateError);
            }
        }

    } catch (error) {
        console.error('🔍 [FASE 2] Error en agregado múltiple:', error);
        mostrarError(error.message);

        // Restaurar botón en caso de error
        const btnAgregarMultiples = document.getElementById('btn-agregar-multiples');
        if (btnAgregarMultiples) {
            btnAgregarMultiples.disabled = false;
            btnAgregarMultiples.textContent = '➕ Agregar seleccionados al carro';
        }
    }
}

/**
 * 🔍 [OPTIMIZACIÓN] Agregar event listeners para auto-selección al modificar cantidad
 * Solo para producción interna - cuando el usuario modifica la cantidad, se marca automáticamente el checkbox
 */
function agregarEventListenersAutoSeleccion() {
    // Obtener todos los inputs de cantidad múltiple
    const inputsCantidad = document.querySelectorAll('.cantidad-multiple.modal-articulos-interna-multiple');

    inputsCantidad.forEach(input => {
        // Remover listeners previos para evitar duplicados
        input.removeEventListener('input', manejarCambioEnCantidad);
        input.removeEventListener('change', manejarCambioEnCantidad);

        // Agregar nuevos listeners
        input.addEventListener('input', manejarCambioEnCantidad);
        input.addEventListener('change', manejarCambioEnCantidad);
    });

    console.log(`🔍 [OPTIMIZACIÓN] Event listeners agregados a ${inputsCantidad.length} inputs de cantidad`);
}

/**
 * 🔍 [OPTIMIZACIÓN] Maneja el cambio en el campo de cantidad
 * Activa automáticamente el checkbox correspondiente cuando se modifica la cantidad
 */
function manejarCambioEnCantidad(event) {
    const input = event.target;
    const numeroArticulo = input.dataset.numero;

    if (!numeroArticulo) {
        console.warn('🔍 [OPTIMIZACIÓN] Input sin data-numero:', input);
        return;
    }

    // Buscar el checkbox correspondiente
    const checkbox = document.querySelector(`.seleccionar-articulo[data-numero="${numeroArticulo}"]`);

    if (!checkbox) {
        console.warn(`🔍 [OPTIMIZACIÓN] No se encontró checkbox para artículo ${numeroArticulo}`);
        return;
    }

    // Verificar si el valor es válido (mayor a 0)
    const cantidad = parseFloat(input.value);

    if (!isNaN(cantidad) && cantidad > 0) {
        // Solo marcar si no está ya marcado (evitar loops)
        if (!checkbox.checked) {
            checkbox.checked = true;
            console.log(`🔍 [OPTIMIZACIÓN] Auto-seleccionado artículo ${numeroArticulo} (cantidad: ${cantidad})`);

            // Agregar clase visual para indicar selección automática
            const fila = checkbox.closest('tr');
            if (fila) {
                fila.classList.add('selected-row');
            }
        }

        // Mejora solicitada por Martín - actualizar resumen en tiempo real
        actualizarSeleccionEnTiempoReal(numeroArticulo, checkbox.dataset.nombre, checkbox.dataset.integra === 'true', cantidad);

    } else if (cantidad === 0 || input.value === '') {
        // Si la cantidad es 0 o está vacía, desmarcar el checkbox
        if (checkbox.checked) {
            checkbox.checked = false;
            console.log(`🔍 [OPTIMIZACIÓN] Auto-desmarcado artículo ${numeroArticulo} (cantidad vacía/cero)`);

            // Remover clase visual
            const fila = checkbox.closest('tr');
            if (fila) {
                fila.classList.remove('selected-row');
            }
        }

        // Mejora solicitada por Martín - remover del resumen en tiempo real
        removerSeleccionEnTiempoReal(numeroArticulo);
    }
}

// Mejora solicitada por Martín - FUNCIONES PARA SELECCIÓN PERSISTENTE

/**
 * Preserva las selecciones actuales antes de aplicar filtros
 * Guarda el estado de checkboxes y cantidades en el Map persistente
 */
function preservarSeleccionesActuales() {
    try {
        // Solo para producción interna
        const carroId = document.getElementById('workspace-container')?.dataset?.carroId || sessionStorage.getItem('carroActivo');
        if (!carroId) return;

        // Obtener todos los checkboxes seleccionados
        const checkboxesSeleccionados = document.querySelectorAll('.seleccionar-articulo:checked');

        checkboxesSeleccionados.forEach(checkbox => {
            const numeroArticulo = checkbox.dataset.numero;
            const nombreArticulo = checkbox.dataset.nombre;
            const esIntegra = checkbox.dataset.integra === 'true';

            // Buscar la cantidad correspondiente
            const inputCantidad = document.querySelector(`.cantidad-multiple[data-numero="${numeroArticulo}"]`);
            const cantidad = inputCantidad ? parseFloat(inputCantidad.value) || 1 : 1;

            // Guardar en el Map persistente
            state.selectedArticles.set(numeroArticulo, {
                nombre: nombreArticulo,
                cantidad: cantidad,
                esIntegra: esIntegra
            });

            console.log(`🔍 [SELECCIÓN PERSISTENTE] Preservado: ${nombreArticulo} (${cantidad})`);
        });

        // Actualizar resumen visual
        actualizarResumenSeleccionados();

        console.log(`🔍 [SELECCIÓN PERSISTENTE] Total preservado: ${state.selectedArticles.size} artículos`);

    } catch (error) {
        console.error('🔍 [SELECCIÓN PERSISTENTE] Error al preservar selecciones:', error);
    }
}

/**
 * Restaura las selecciones después de regenerar la tabla
 * Marca checkboxes y restaura cantidades desde el Map persistente
 */
function restaurarSeleccionesPreservadas() {
    try {
        if (state.selectedArticles.size === 0) return;

        console.log(`🔍 [SELECCIÓN PERSISTENTE] Restaurando ${state.selectedArticles.size} selecciones...`);

        state.selectedArticles.forEach((datos, numeroArticulo) => {
            // Buscar checkbox correspondiente
            const checkbox = document.querySelector(`.seleccionar-articulo[data-numero="${numeroArticulo}"]`);
            if (checkbox) {
                checkbox.checked = true;

                // Agregar clase visual
                const fila = checkbox.closest('tr');
                if (fila) {
                    fila.classList.add('selected-row');
                }
            }

            // Buscar input de cantidad correspondiente
            const inputCantidad = document.querySelector(`.cantidad-multiple[data-numero="${numeroArticulo}"]`);
            if (inputCantidad) {
                inputCantidad.value = datos.cantidad;
            }

            console.log(`🔍 [SELECCIÓN PERSISTENTE] Restaurado: ${datos.nombre} (${datos.cantidad})`);
        });

    } catch (error) {
        console.error('🔍 [SELECCIÓN PERSISTENTE] Error al restaurar selecciones:', error);
    }
}

/**
 * Actualiza el resumen visual de artículos seleccionados en el encabezado del modal
 */
// Delegación Global de Eventos para Badges (LAMDA Policy) - Fase de Captura Activa
document.addEventListener('click', function(event) {
    const btnQuitar = event.target.closest('.btn-quitar-badge');
    if (btnQuitar) {
        event.preventDefault(); // Prevenir cualquier comportamiento por defecto
        const idArticulo = btnQuitar.getAttribute('data-numero'); 
        if (idArticulo && typeof eliminarSeleccion === 'function') {
            eliminarSeleccion(idArticulo);
        }
    }
}, true);

function actualizarResumenSeleccionados() {
    try {
        let contenedorResumen = document.getElementById('resumen-seleccionados');
        if (!contenedorResumen) {
            contenedorResumen = document.createElement('div');
            contenedorResumen.id = 'resumen-seleccionados';
            contenedorResumen.className = 'resumen-seleccionados-container';
            // 80% ancho sin estrangular la X. Flex:1 empuja el contenedor a ocupar el centro inteligentemente.
            contenedorResumen.style.cssText = 'flex: 1; margin: 0 20px; min-width: 0;';
            const modalContent = document.querySelector('#modal-articulos .modal-content');
            const titulo = modalContent.querySelector('h2');
            if (titulo && modalContent) {
                titulo.insertAdjacentElement('afterend', contenedorResumen);
            }
        }

        // Limpiar el contenido (seguro, ya que usamos Event Delegation en el padre)
        contenedorResumen.innerHTML = '';
        if (state.selectedArticles.size === 0) {
            contenedorResumen.style.display = 'none';
            return;
        }
        
        contenedorResumen.style.display = 'flex';
        contenedorResumen.style.flexDirection = 'column';
        contenedorResumen.style.justifyContent = 'center';

        const titulo = document.createElement('span');
        titulo.textContent = `📋 Artículos Seleccionados (${state.selectedArticles.size})`;
        titulo.style.cssText = 'color: #3b82f6; font-size: 12px; font-weight: bold; margin-bottom: 4px;';
        contenedorResumen.appendChild(titulo);

        const lista = document.createElement('div');
        lista.className = 'lista-seleccionados';
        // Diseño de Cinta Horizontal en lugar de Cajas Verticales Pesadas
        lista.style.cssText = 'display: flex; flex-wrap: wrap; gap: 8px; max-height: 80px; overflow-y: auto; padding: 2px;';

        state.selectedArticles.forEach((datos, numeroArticulo) => {
            const item = document.createElement('div');
            item.className = 'item-seleccionado';
            // Estilo "Pill" (Insignia) Lineal de Alto Contraste (#f1f5f9 con borde)
            item.style.cssText = `
                display: inline-flex;
                align-items: center;
                background-color: #f1f5f9;
                border: 1px solid #cbd5e1;
                border-left: 3px solid ${datos.esIntegra ? '#28a745' : '#ffc107'};
                border-radius: 16px;
                padding: 4px 10px;
                font-size: 12px;
                gap: 6px;
            `;

            // Contraste Absoluto forzado en la descripción
            const info = document.createElement('span');
            info.textContent = datos.nombre;
            info.style.cssText = 'color: #0f172a !important; font-weight: 600; white-space: nowrap; max-width: 200px; overflow: hidden; text-overflow: ellipsis;';
            info.title = datos.nombre;

            // Insignia de Cantidad blanca sobre la pastilla gris
            const cantidad = document.createElement('span');
            cantidad.textContent = `Cant: ${datos.cantidad}`;
            cantidad.style.cssText = 'color: #2563eb; font-weight: bold; background: white; padding: 2px 6px; border-radius: 10px; font-size: 11px; margin-left: 4px;';

            // Botón sutil de eliminar con dataset para Event Delegation
            const btnEliminar = document.createElement('button');
            btnEliminar.className = 'btn-quitar-badge';
            btnEliminar.dataset.numero = numeroArticulo;
            btnEliminar.textContent = '✕';
            btnEliminar.style.cssText = 'background: transparent; color: #ef4444; border: none; font-size: 12px; cursor: pointer; padding: 0 4px; font-weight: bold; margin-left: 4px;';
            btnEliminar.title = 'Quitar de selección';
            // SIN ONCLICK DIRECTO AQUÍ. Event Delegation en el contenedorResumen lo maneja.

            item.appendChild(info);
            item.appendChild(cantidad);
            item.appendChild(btnEliminar);
            lista.appendChild(item);
        });
        contenedorResumen.appendChild(lista);
    } catch (error) {
        console.error('Error al actualizar resumen:', error);
    }
}

/**
 * Elimina un artículo de la selección persistente
 */
function eliminarSeleccion(numeroArticulo) {
    try {
        const datos = state.selectedArticles.get(numeroArticulo);
        if (datos) {
            state.selectedArticles.delete(numeroArticulo);
            console.log(`🔍 [SELECCIÓN PERSISTENTE] Eliminado: ${datos.nombre}`);

            // Desmarcar checkbox si está visible
            const checkbox = document.querySelector(`.seleccionar-articulo[data-numero="${numeroArticulo}"]`);
            if (checkbox) {
                checkbox.checked = false;
                const fila = checkbox.closest('tr');
                if (fila) {
                    fila.classList.remove('selected-row');
                }
            }

            // Actualizar resumen
            actualizarResumenSeleccionados();
        }
    } catch (error) {
        console.error('🔍 [SELECCIÓN PERSISTENTE] Error al eliminar selección:', error);
    }
}

// Mejora solicitada por Martín - FUNCIONES PARA ACTUALIZACIÓN EN TIEMPO REAL

/**
 * Actualiza la selección en tiempo real cuando se marca un checkbox o se modifica una cantidad
 * @param {string} numeroArticulo - Número del artículo
 * @param {string} nombreArticulo - Nombre del artículo
 * @param {boolean} esIntegra - Si la receta es íntegra
 * @param {number} cantidad - Cantidad seleccionada
 */
function actualizarSeleccionEnTiempoReal(numeroArticulo, nombreArticulo, esIntegra, cantidad) {
    try {
        // Agregar o actualizar en el Map persistente
        state.selectedArticles.set(numeroArticulo, {
            nombre: nombreArticulo,
            cantidad: cantidad,
            esIntegra: esIntegra
        });

        // Actualizar resumen visual inmediatamente
        actualizarResumenSeleccionados();

        console.log(`🔍 [TIEMPO REAL] Actualizado: ${nombreArticulo} (${cantidad})`);

    } catch (error) {
        console.error('🔍 [TIEMPO REAL] Error al actualizar selección:', error);
    }
}

/**
 * Remueve una selección en tiempo real cuando se desmarca o se vacía la cantidad
 * @param {string} numeroArticulo - Número del artículo a remover
 */
function removerSeleccionEnTiempoReal(numeroArticulo) {
    try {
        const datos = state.selectedArticles.get(numeroArticulo);
        if (datos) {
            state.selectedArticles.delete(numeroArticulo);

            // Actualizar resumen visual inmediatamente
            actualizarResumenSeleccionados();

            console.log(`🔍 [TIEMPO REAL] Removido: ${datos.nombre}`);
        }

    } catch (error) {
        console.error('🔍 [TIEMPO REAL] Error al remover selección:', error);
    }
}

// 🎨 REDISEÑO UX: FUNCIÓN PARA RENDERIZAR TARJETAS DE PRODUCCIÓN EXTERNA

/**
 * Renderiza tarjetas informativas para artículos de producción externa
 * @param {Array} articulos - Lista de artículos a renderizar
 * @param {HTMLElement} contenedor - Contenedor donde se renderizarán las tarjetas
 * @param {Object} estadoRecetas - Estado de recetas por artículo
 * @param {Object} integridadRecetas - Integridad de recetas por artículo
 */
async function renderizarTarjetasProduccionExterna(articulos, contenedor, estadoRecetas, integridadRecetas) {
    try {
        console.log('🎨 [TARJETAS] Renderizando tarjetas para producción externa...');

        if (!articulos || articulos.length === 0) {
            contenedor.innerHTML = '<p class="no-articulos-mensaje">No hay artículos de producción externa disponibles</p>';
            return;
        }

        const carroInfo = window._carroActivoInfo || null;
        const lineaActiva = carroInfo?.linea_negocio ? parseInt(carroInfo.linea_negocio, 10) : null;
        const nomLineaActiva = carroInfo?.nombre_linea_negocio || 'Producción Externa';
        const icoLineaActiva = carroInfo?.icono_linea_negocio || '🥜';

        // Clasificar artículos entre los de la línea activa y los de otras líneas
        const articulosLinea = [];
        const articulosOtras = [];

        for (const art of articulos) {
            const lineaArt = clasificarLineaNegocioArticulo(art.numero, art.nombre, art);
            if (!lineaActiva || lineaArt === lineaActiva) {
                articulosLinea.push({ ...art, lineaPertenece: lineaArt });
            } else {
                articulosOtras.push({ ...art, lineaPertenece: lineaArt });
            }
        }

        // Si no hay línea bloqueada, ordenar agrupando explícitamente Línea 4, luego Línea 5, luego Línea 6
        if (!lineaActiva) {
            articulosLinea.sort((a, b) => {
                if (a.lineaPertenece !== b.lineaPertenece) return a.lineaPertenece - b.lineaPertenece;
                return String(a.nombre || '').localeCompare(String(b.nombre || ''));
            });
        }

        // Obtener recetas completas en paralelo (con caché en memoria) para mostrar insumos base sin demoras
        if (!state.recetasExternasCache) state.recetasExternasCache = {};
        await Promise.all(articulos.map(async (articulo) => {
            if (state.recetasExternasCache[articulo.numero] !== undefined) return;
            try {
                const recetaResponse = await fetch(`/api/produccion/recetas/${encodeURIComponent(articulo.numero)}`);
                if (recetaResponse.ok) {
                    state.recetasExternasCache[articulo.numero] = await recetaResponse.json();
                } else {
                    state.recetasExternasCache[articulo.numero] = null;
                }
            } catch (error) {
                console.warn(`⚠️ No se pudo obtener receta para ${articulo.numero}`);
            }
        }));
        const recetasPorArticulo = state.recetasExternasCache;

        // Limpiar contenedor
        contenedor.innerHTML = '';

        // Inyectar Barra Informativa y de Control si hay línea activa
        if (lineaActiva) {
            const barraControl = document.createElement('div');
            barraControl.id = 'barra-linea-externa-filtro';
            barraControl.style.cssText = 'grid-column: 1 / -1; background: #f8fafc; border: 1.5px solid #cbd5e1; border-radius: 8px; padding: 12px 16px; margin-bottom: 8px; display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 12px;';
            barraControl.innerHTML = `
                <div style="display: flex; align-items: center; gap: 10px;">
                    <span style="font-size: 24px;">${icoLineaActiva}</span>
                    <div>
                        <strong style="color: #1e293b; font-size: 14px;">Línea Productiva: ${nomLineaActiva} (Línea ${lineaActiva})</strong>
                        <div style="font-size: 12px; color: #64748b; margin-top: 1px;">
                            Mostrando ${articulosLinea.length} Unidad${articulosLinea.length !== 1 ? 'es' : ''} Productiva${articulosLinea.length !== 1 ? 's' : ''} correspondiente${articulosLinea.length !== 1 ? 's' : ''} a este flujo.
                        </div>
                    </div>
                </div>
                ${articulosOtras.length > 0 ? `
                    <button id="btn-toggle-otras-lineas" type="button" class="btn btn-sm" style="font-size: 12px; font-weight: 600; padding: 6px 14px; border-radius: 6px; border: 1.5px solid #94a3b8; background: #ffffff; cursor: pointer; color: #334155; display: flex; align-items: center; gap: 6px; transition: all 0.2s;">
                        <span id="icono-toggle-otras">👁️</span> 
                        <span id="texto-toggle-otras">Mostrar otras líneas (${articulosOtras.length})</span>
                    </button>
                ` : ''}
            `;
            contenedor.appendChild(barraControl);
        }

        // Renderizar lista combinada: primero los de la línea activa, luego los de otras líneas
        const listaRender = [...articulosLinea, ...articulosOtras];
        let ultimaLineaSeccionRenderizada = null;

        for (const articulo of listaRender) {
            const tieneReceta = estadoRecetas[articulo.numero];
            const esIntegra = integridadRecetas[articulo.numero];
            const receta = recetasPorArticulo[articulo.numero] || null;
            const lineaArticulo = clasificarLineaNegocioArticulo(articulo.numero, articulo.nombre, articulo);
            const esDeOtraLinea = lineaActiva && (lineaArticulo !== lineaActiva);

            // Si no hay línea bloqueada, separar explícitamente Línea 4, Línea 5 y Línea 6 con encabezados de sección
            if (!lineaActiva && ultimaLineaSeccionRenderizada !== lineaArticulo) {
                ultimaLineaSeccionRenderizada = lineaArticulo;
                const titulosSeccion = {
                    4: { ico: '🥜', nom: 'Línea 4 — Producción de Tostaderos (Almendras y Castañas)', col: '#b45309', bg: '#fffbeb', bd: '#fde68a' },
                    5: { ico: '🍫', nom: 'Línea 5 — Producción Externa de Barritas', col: '#1e40af', bg: '#eff6ff', bd: '#bfdbfe' },
                    6: { ico: '🥣', nom: 'Línea 6 — Producción Externa de Granolas (GFGN / GSGN)', col: '#166534', bg: '#f0fdf4', bd: '#86efac' }
                };
                const metaSec = titulosSeccion[lineaArticulo] || titulosSeccion[4];
                const sep = document.createElement('div');
                sep.className = 'separador-linea-externa';
                sep.dataset.lineaSeccion = lineaArticulo;
                sep.style.cssText = `grid-column: 1 / -1; background: ${metaSec.bg}; border: 1.5px solid ${metaSec.bd}; border-radius: 8px; padding: 8px 14px; margin-top: 6px; font-weight: 800; font-size: 13px; color: ${metaSec.col}; display: flex; align-items: center; gap: 8px;`;
                sep.innerHTML = `<span style="font-size:18px;">${metaSec.ico}</span><span>${metaSec.nom}</span>`;
                contenedor.appendChild(sep);
            }

            // Crear tarjeta
            const tarjeta = document.createElement('div');
            tarjeta.className = 'tarjeta-articulo-externo' + (esDeOtraLinea ? ' tarjeta-otra-linea' : '');
            tarjeta.dataset.numero = articulo.numero;
            tarjeta.dataset.linea = lineaArticulo;

            if (esDeOtraLinea) {
                tarjeta.style.display = 'none'; // Oculto por defecto
                tarjeta.style.opacity = '0.55';
                tarjeta.style.border = '2px dashed #cbd5e1';
                tarjeta.style.backgroundColor = '#f8fafc';
                tarjeta.style.transition = 'all 0.2s';
                tarjeta.addEventListener('mouseenter', () => { tarjeta.style.opacity = '0.9'; });
                tarjeta.addEventListener('mouseleave', () => { tarjeta.style.opacity = '0.55'; });
            }

            let nombreLineaArt = 'Tostadero (L4)';
            if (lineaArticulo === 5) nombreLineaArt = 'Barritas (L5)';
            else if (lineaArticulo === 6) nombreLineaArt = 'Granolas (L6)';

            const bannerOtraLinea = esDeOtraLinea ? `
                <div style="background: #fff7ed; border-bottom: 1.5px solid #fed7aa; padding: 6px 12px; font-size: 11.5px; font-weight: 700; color: #c2410c; display: flex; align-items: center; justify-content: space-between;">
                    <span>⚠️ Otra Línea Productiva</span>
                    <span style="background: #ffedd5; padding: 1px 6px; border-radius: 4px;">${nombreLineaArt}</span>
                </div>
            ` : '';

            const descBunkerUp = articulo.descripcion_generada || articulo.nombre || articulo.numero;

            // Cabecera de la tarjeta: [SKU UP] Descripción Búnker
            const cabecera = `
                ${bannerOtraLinea}
                <div class="tarjeta-cabecera">
                    <h3 class="tarjeta-titulo">[${escaparAtributoHtml(articulo.numero)}] ${escaparAtributoHtml(descBunkerUp)}</h3>
                    <span class="tarjeta-codigo">${escaparAtributoHtml(nombreLineaArt)}</span>
                </div>
            `;

            // Información del ARTÍCULO BASE / BULTO CRUDO (insumo que compone la UP)
            let infoInsumoBase = '';
            if (articulo.articulo_base_codigo) {
                const stockInsumo = parseFloat(articulo.articulo_base_stock) || 0;
                const kilosPorBulto = parseFloat(articulo.articulo_base_kilos_unidad) || 1;
                const stockKilos = stockInsumo * kilosPorBulto;
                const sinStock = stockInsumo <= 0;
                const colorStock = !sinStock ? '#15803d' : '#dc2626';
                const nombreBase = articulo.articulo_base_nombre || articulo.articulo_base_codigo;
                const etiquetaInsumo = lineaArticulo === 4 ? 'Bulto Crudo:' : 'Artículo Base:';
                const badgeSinStock = sinStock
                    ? `<span style="background:#fee2e2; color:#b91c1c; border:1px solid #fca5a5; border-radius:4px; padding:1px 6px; font-size:10.5px; font-weight:800; margin-left:6px;">⚠️ SIN STOCK</span>`
                    : '';

                infoInsumoBase = `
                    <div class="tarjeta-info-item">
                        <span class="info-icono">📦</span>
                        <span class="info-label">${etiquetaInsumo}</span>
                        <span class="info-valor"><strong>[${escaparAtributoHtml(articulo.articulo_base_codigo)}]</strong> ${escaparAtributoHtml(nombreBase)}</span>
                    </div>
                    <div class="tarjeta-info-item">
                        <span class="info-icono">📊</span>
                        <span class="info-label">Stock crudo:</span>
                        <span class="info-valor" style="color: ${colorStock}; font-weight: bold;">
                            ${formatearStock(stockInsumo)} bultos (${formatearStock(stockKilos)} kg)${badgeSinStock}
                        </span>
                    </div>
                `;
            } else {
                infoInsumoBase = `
                    <div class="tarjeta-info-item">
                        <span class="info-icono">⚠️</span>
                        <span class="info-label">Bulto Crudo:</span>
                        <span class="info-valor texto-advertencia">Sin configurar</span>
                    </div>
                `;
            }

            // Información determinista del Artículo Puente (AP) destino
            const infoApDestinoHTML = articulo.articulo_puente_codigo
                ? `
                    <div class="tarjeta-info-item">
                        <span class="info-icono">🌉</span>
                        <span class="info-label">AP Destino:</span>
                        <span class="info-valor" style="color:#0f766e; font-weight:700;">
                            [${escaparAtributoHtml(articulo.articulo_puente_codigo)}] ${escaparAtributoHtml(articulo.articulo_puente_nombre || articulo.articulo_puente_codigo)}
                        </span>
                    </div>
                `
                : `
                    <div class="tarjeta-info-item">
                        <span class="info-icono">⚠️</span>
                        <span class="info-label">AP Destino:</span>
                        <span class="info-valor texto-advertencia">Sin Artículo Puente vinculado</span>
                    </div>
                `;

            // Información de ingredientes adicionales (miel, aceite, etc.)
            let infoIngredientesHTML = '';
            if (receta && receta.ingredientes && receta.ingredientes.length > 0) {
                const nombresIngredientes = receta.ingredientes.map(ing => ing.nombre_ingrediente).join(', ');
                infoIngredientesHTML = `
                    <div class="tarjeta-info-item">
                        <span class="info-icono">🥄</span>
                        <span class="info-label">Ingredientes extra:</span>
                        <span class="info-valor">${escaparAtributoHtml(nombresIngredientes)}</span>
                    </div>
                `;
            } else if (lineaArticulo !== 4) {
                infoIngredientesHTML = `
                    <div class="tarjeta-info-item">
                        <span class="info-icono">🥄</span>
                        <span class="info-label">Ingredientes extra:</span>
                        <span class="info-valor" style="color: #6c757d;">Sin ingredientes extra</span>
                    </div>
                `;
            }

            // Texto de ayuda determinista UP -> AP
            const textoAyuda = articulo.articulo_base_codigo
                ? `Consume <strong>[${escaparAtributoHtml(articulo.articulo_base_codigo)}] ${escaparAtributoHtml(articulo.articulo_base_nombre || articulo.articulo_base_codigo)}</strong> y asienta kilos producidos en <strong>${articulo.articulo_puente_codigo ? `[${escaparAtributoHtml(articulo.articulo_puente_codigo)}] ${escaparAtributoHtml(articulo.articulo_puente_nombre || '')}` : escaparAtributoHtml(descBunkerUp)}</strong>.`
                : 'Configure la receta para definir el bulto crudo y el Artículo Puente destino.';

            // Botones de acción
            let botonesHTML = '';
            if (tieneReceta) {
                botonesHTML = `
                    <button class="btn-seleccionar-tarjeta" 
                            data-numero="${escaparAtributoHtml(articulo.numero)}" 
                            data-nombre="${escaparAtributoHtml(descBunkerUp)}"
                            data-integra="${esIntegra}">
                        ✅ Seleccionar / Asignar
                    </button>
                    <button class="btn-editar-receta-tarjeta" 
                            data-numero="${escaparAtributoHtml(articulo.numero)}" 
                            data-nombre="${escaparAtributoHtml(descBunkerUp)}"
                            onclick="window.abrirEditorUpDirecto ? window.abrirEditorUpDirecto('${articulo.numero.replace(/'/g, "\\'")}') : mostrarModalReceta('${articulo.numero.replace(/'/g, "\\'")}', '${descBunkerUp.replace(/'/g, "\\'")}', 'editar')">
                        ⚙️ Editar Configuración UP
                    </button>
                `;
            } else {
                botonesHTML = `
                    <button class="btn-configurar-receta" 
                            data-numero="${escaparAtributoHtml(articulo.numero)}" 
                            data-nombre="${escaparAtributoHtml(descBunkerUp)}"
                            onclick="window.abrirEditorUpDirecto ? window.abrirEditorUpDirecto('${articulo.numero.replace(/'/g, "\\'")}') : mostrarModalReceta('${articulo.numero.replace(/'/g, "\\'")}', '${descBunkerUp.replace(/'/g, "\\'")}', 'crear')">
                        ⚙️ Configurar Receta / UP
                    </button>
                `;
            }

            // Ensamblar tarjeta completa
            tarjeta.innerHTML = `
                ${cabecera}
                <div class="tarjeta-cuerpo">
                    ${infoInsumoBase}
                    ${infoApDestinoHTML}
                    ${infoIngredientesHTML}
                    <div class="tarjeta-ayuda">
                        <span class="ayuda-icono">💡</span>
                        <p class="ayuda-texto">${textoAyuda}</p>
                    </div>
                </div>
                <div class="tarjeta-pie">
                    ${botonesHTML}
                </div>
            `;

            contenedor.appendChild(tarjeta);
        }

        // Listener para alternar artículos de otras líneas
        const btnToggleOtras = contenedor.querySelector('#btn-toggle-otras-lineas');
        if (btnToggleOtras) {
            let mostrandoOtras = false;
            btnToggleOtras.addEventListener('click', () => {
                mostrandoOtras = !mostrandoOtras;
                const tarjetasOtras = contenedor.querySelectorAll('.tarjeta-otra-linea');
                tarjetasOtras.forEach(t => {
                    t.style.display = mostrandoOtras ? 'grid' : 'none';
                });
                const iconoToggle = document.getElementById('icono-toggle-otras');
                const textoToggle = document.getElementById('texto-toggle-otras');
                if (iconoToggle) iconoToggle.textContent = mostrandoOtras ? '🙈' : '👁️';
                if (textoToggle) textoToggle.textContent = mostrandoOtras 
                    ? `Ocultar otras líneas (${articulosOtras.length})` 
                    : `Mostrar otras líneas (${articulosOtras.length})`;
                btnToggleOtras.style.background = mostrandoOtras ? '#e2e8f0' : '#ffffff';
            });
        }

        // Agregar event listeners para botones de selección
        contenedor.querySelectorAll('.btn-seleccionar-tarjeta').forEach(btn => {
            btn.addEventListener('click', async () => {
                const numero = btn.dataset.numero;
                const nombre = btn.dataset.nombre;
                const esIntegra = btn.dataset.integra === 'true';

                await agregarArticuloExternoAlCarro(numero, nombre, esIntegra, btn);
            });
        });

        console.log(`🎨 [TARJETAS] ${listaRender.length} tarjetas procesadas (${articulosLinea.length} activas, ${articulosOtras.length} otras líneas)`);

    } catch (error) {
        console.error('🎨 [TARJETAS] Error al renderizar tarjetas:', error);
        contenedor.innerHTML = '<p class="error-mensaje">Error al cargar artículos</p>';
    }
}

/**
 * Agrega un artículo de producción externa al carro
 * @param {string} numero - Número del artículo
 * @param {string} nombre - Nombre del artículo
 * @param {boolean} esIntegra - Si la receta es íntegra
 * @param {HTMLElement} btnElement - Botón que disparó la acción
 */
async function agregarArticuloExternoAlCarro(numero, nombre, esIntegra, btnElement) {
    try {
        const carroId = document.getElementById('workspace-container')?.dataset?.carroId || sessionStorage.getItem('carroActivo');
        if (!carroId) {
            throw new Error('No hay un carro de producción activo');
        }

        const colaboradorData = localStorage.getItem('colaboradorActivo');
        if (!colaboradorData) {
            throw new Error('No hay colaborador seleccionado');
        }

        const colaborador = JSON.parse(colaboradorData);

        // Para producción externa, cantidad por defecto es 1
        const cantidad = 1;

        btnElement.disabled = true;
        btnElement.textContent = '⏳ Agregando...';

        const response = await fetch(`http://localhost:3002/api/produccion/carro/${carroId}/articulo`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({
                articulo_numero: numero,
                descripcion: nombre,
                cantidad: cantidad,
                usuarioId: colaborador.id
            })
        });

        if (!response.ok) {
            const errorData = await response.json();
            throw new Error(errorData.error || 'Error al agregar el artículo al carro');
        }

        btnElement.disabled = false;
        btnElement.textContent = '✅ Seleccionar / Asignar';

        const successDiv = document.createElement('div');
        successDiv.className = 'success-message';
        successDiv.textContent = 'Artículo agregado correctamente';
        successDiv.style.cssText = `
            position: fixed;
            top: 20px;
            right: 20px;
            background-color: #28a745;
            color: white;
            padding: 10px 20px;
            border-radius: 4px;
            z-index: 10000;
            animation: slideIn 0.3s ease-out;
        `;
        document.body.appendChild(successDiv);

        setTimeout(() => {
            successDiv.remove();
        }, 3000);

        cerrarModalArticulos();

        // 🔄 ACTUALIZAR RESUMEN AUTOMÁTICAMENTE (PRODUCCIÓN EXTERNA)
        try {
            console.log('🔄 [EXTERNO] Iniciando actualización completa del resumen...');

            // 🎯 DELAY ESTRATÉGICO: Esperar a que el backend procese completamente
            await new Promise(resolve => setTimeout(resolve, 300));

            // 1. Actualizar lista de artículos del carro
            await mostrarArticulosDelCarro();
            console.log('✅ [EXTERNO] Lista de artículos actualizada');

            // 2. FORZAR recarga de ingredientes
            const ingredientes = await obtenerResumenIngredientesCarro(carroId, colaborador.id);
            await mostrarResumenIngredientes(ingredientes);
            console.log('✅ [EXTERNO] Resumen de ingredientes actualizado');

            // 3. FORZAR recarga de mixes
            const mixes = await obtenerResumenMixesCarro(carroId, colaborador.id);
            mostrarResumenMixes(mixes);
            console.log('✅ [EXTERNO] Resumen de mixes actualizado');

            // 4. 🎯 FORZAR ACTUALIZACIÓN DE ARTÍCULOS EXTERNOS (CRÍTICO)
            const articulos = await obtenerResumenArticulosCarro(carroId, colaborador.id);
            const seccionArticulos = document.getElementById('resumen-articulos');

            console.log(`🔍 [EXTERNO-ARTÍCULOS] Artículos obtenidos: ${articulos?.length || 0}`);

            if (articulos && articulos.length > 0) {
                // FORZAR visualización de la sección
                if (seccionArticulos) {
                    seccionArticulos.style.display = 'block';
                    // Forzar reflow para asegurar que el cambio se aplique
                    seccionArticulos.offsetHeight;
                    console.log('✅ [EXTERNO-ARTÍCULOS] Sección mostrada y forzado reflow');
                }

                // FORZAR actualización de la tabla
                mostrarResumenArticulos(articulos);
                console.log('✅ [EXTERNO-ARTÍCULOS] Tabla actualizada con datos');
            } else {
                if (seccionArticulos) {
                    seccionArticulos.style.display = 'none';
                    console.log('ℹ️ [EXTERNO-ARTÍCULOS] No hay artículos, sección oculta');
                }
            }

            if (typeof window.actualizarEstadoCarro === 'function') {
                await window.actualizarEstadoCarro();
            }
            if (typeof window.actualizarVisibilidadBotones === 'function') {
                await window.actualizarVisibilidadBotones();
            }

            console.log('✅ [EXTERNO] Resumen completo actualizado correctamente');
        } catch (updateError) {
            console.error('⚠️ [EXTERNO] Error al actualizar resumen:', updateError);
        }

    } catch (error) {
        console.error('Error:', error);
        mostrarError(error.message);
        btnElement.disabled = false;
        btnElement.textContent = '✅ Seleccionar / Asignar';
    }
}

// 🔄 AUTO-REFRESH: Listener para actualizar tarjetas cuando se guarda una receta
document.addEventListener('recetaActualizada', async (event) => {
    try {
        console.log('🔔 [AUTO-REFRESH] Evento recetaActualizada recibido:', event.detail);

        // Verificar si el modal de artículos está abierto
        const modalArticulos = document.getElementById('modal-articulos');
        if (!modalArticulos || modalArticulos.style.display === 'none') {
            console.log('🔔 [AUTO-REFRESH] Modal de artículos no está abierto, omitiendo actualización');
            return;
        }

        // Verificar si es un carro externo
        const carroId = document.getElementById('workspace-container')?.dataset?.carroId || sessionStorage.getItem('carroActivo');
        if (!carroId) {
            console.log('🔔 [AUTO-REFRESH] No hay carro activo, omitiendo actualización');
            return;
        }

        let tipoCarro = 'interna';
        try {
            const carroResponse = await fetch(`http://localhost:3002/api/produccion/carro/${carroId}/estado`);
            if (carroResponse.ok) {
                const carroData = await carroResponse.json();
                tipoCarro = carroData.tipo_carro || 'interna';
            }
        } catch (error) {
            console.warn('🔔 [AUTO-REFRESH] Error al obtener tipo de carro:', error);
        }

        if (tipoCarro !== 'externa') {
            console.log('🔔 [AUTO-REFRESH] No es carro externo, omitiendo actualización de tarjetas');
            return;
        }

        console.log('🔄 [AUTO-REFRESH] Esperando 500ms para que el backend procese los cambios...');

        // 🎯 RETRASO ESTRATÉGICO: Esperar a que el backend termine de procesar
        await new Promise(resolve => setTimeout(resolve, 500));

        console.log('🔄 [AUTO-REFRESH] Recargando artículos con cache-busting...');

        // Limpiar caché para forzar recarga desde backend
        const cacheKey = `articulos_${tipoCarro}`;
        delete state[cacheKey];

        // 🎯 CACHE-BUSTING: Agregar timestamp para forzar datos frescos
        const timestamp = Date.now();
        const url = `http://localhost:3002/api/produccion/articulos?tipo_carro=externa&_t=${timestamp}`;
        const response = await fetch(url);

        if (!response.ok) {
            throw new Error('Error al recargar artículos');
        }

        const responseData = await response.json();
        const articulos = responseData.data || responseData;

        console.log(`🔄 [AUTO-REFRESH] Artículos recibidos del backend: ${articulos.length}`);

        // Actualizar state
        state[cacheKey] = articulos;
        state.todosLosArticulos = articulos;
        state.articulosFiltrados = [...articulos];

        // Aplicar filtros actuales para regenerar las tarjetas
        aplicarFiltros(0);

        console.log('✅ [AUTO-REFRESH] Tarjetas actualizadas con datos frescos del backend');

        // Efecto visual de actualización
        const contenedorTarjetas = document.getElementById('contenedor-tarjetas-articulos');
        if (contenedorTarjetas) {
            contenedorTarjetas.style.opacity = '0.5';
            setTimeout(() => {
                contenedorTarjetas.style.opacity = '1';
                contenedorTarjetas.style.transition = 'opacity 0.3s ease';
            }, 100);
        }

    } catch (error) {
        console.error('🔔 [AUTO-REFRESH] Error al actualizar tarjetas:', error);
    }
});

// Hacer la función disponible globalmente para el HTML
window.agregarMultiplesAlCarroInterno = agregarMultiplesAlCarroInterno;
window.mostrarModalReceta = mostrarModalReceta;


window.iniciarTrasladoVentas = async function(articuloNumero, nombre) {
    let operariosValidos = [];
    try {
        Swal.fire({ title: 'Cargando datos...', allowOutsideClick: false, didOpen: () => Swal.showLoading() });
        const resOps = await fetch('/api/produccion/operarios');
        const ops = await resOps.json();
        operariosValidos = ops.data || ops;
        Swal.close();
    } catch(e) {
        operariosValidos = []; // Fallback silencioso en caso de error
    }

    const { value: formValues } = await Swal.fire({
        title: 'Enviar a Cuarentena',
        html:
            '<p style="margin-bottom: 15px;">¿Cuántas <b>UNIDADES (📦)</b> de <span style="color: #d33;">['+nombre+']</span> ingresarán en cuarentena?</p>' +
            '<input id="swal-input-cantidad" type="number" step="1" min="1" class="swal2-input" placeholder="Cantidad">' +
            '<select id="swal-responsable" class="swal2-select" style="display: flex;">' +
            '    <option value="" disabled selected>Seleccione el Responsable...</option>' +
            operariosValidos.map(op => `    <option value="${op.id}">${op.nombre}</option>`).join('') +
            '    <option value="-1">SISTEMA</option>' +
            '</select>' +
            '<input id="swal-input-motivo" type="text" class="swal2-input" placeholder="Motivo del traslado (Opcional)">',
        focusConfirm: false,
        showCancelButton: true,
        confirmButtonText: 'Trasladar a Mantenimiento',
        cancelButtonText: 'Cancelar',
        preConfirm: () => {
            const cantidad = document.getElementById('swal-input-cantidad').value;
            const responsable = document.getElementById('swal-responsable').value;
            const motivo = document.getElementById('swal-input-motivo').value;

            if (!cantidad || isNaN(cantidad) || Number(cantidad) <= 0) {
                Swal.showValidationMessage('Debe ingresar una cantidad válida mayor a 0');
                return false;
            }
            if (!responsable) {
                Swal.showValidationMessage('Debe seleccionar un responsable para el movimiento');
                return false;
            }
            
            return { cantidad: parseFloat(cantidad), motivo: motivo, responsable: responsable };
        }
    });

    if (formValues) {
        try {
            const res = await fetch('/api/produccion/mantenimiento/traslado-ventas', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ 
                    articulo: articuloNumero, 
                    cantidad: formValues.cantidad, 
                    motivo: formValues.motivo,
                    responsable: formValues.responsable 
                })
            });
            const data = await res.json();
            if (data.success) {
                Swal.fire('¡Éxito!', 'Stock trasladado con éxito a Mantenimiento.', 'success');
                // trigger search refresh
                const event = new Event('input', { bubbles: true });
                const search = document.getElementById('busqueda-inteligente');
                if(search) search.dispatchEvent(event);
            } else {
                Swal.fire('Error', data.error || 'Falló el traslado', 'error');
            }
        } catch (error) {
            console.error(error);
            Swal.fire('Error', 'Error técnico al comunicar con el servidor', 'error');
        }
    }
};

// ==========================================
// TICKET #017 / #018 / #020: ALTA IN-PLACE DE NUEVO INGREDIENTE DESDE RECETAS
// ==========================================
let modalIngredienteInicializado = false;

document.addEventListener('click', async (e) => {
    // Botón "Nuevo" (Abrir modal)
    const btnNuevoIngrediente = e.target.closest('#btn-nuevo-ingrediente');
    
    // Verificamos que estamos en el contexto del modal de recetas
    if (btnNuevoIngrediente && btnNuevoIngrediente.closest('#modal-receta')) {
        const contenedor = document.getElementById('contenedor-modal-ingrediente');
        
        if (contenedor && !modalIngredienteInicializado) {
            try {
                contenedor.innerHTML = modalIngredienteHTML;
                await inicializarModalIngrediente(async (nuevoIngrediente) => {
                    // Callback de guardado exitoso
                    
                    // Recargar ingredientes en memoria global para el buscador
                    if (typeof window.cargarIngredientesDisponibles === 'function') {
                        await window.cargarIngredientesDisponibles();
                    } else if (typeof cargarIngredientesDisponibles === 'function') {
                        await cargarIngredientesDisponibles();
                    }

                    // Auto-seleccionar en el buscador del modal de receta subyacente
                    const inputBuscar = document.getElementById('buscar-ingrediente-receta');
                    const hiddenInput = document.getElementById('selector-ingrediente');
                    const cantidadContainer = document.getElementById('cantidad-container');

                    if (inputBuscar && hiddenInput) {
                        hiddenInput.value = nuevoIngrediente.id;
                        inputBuscar.value = nuevoIngrediente.nombre;
                        const listaResultados = document.getElementById('lista-resultados-ingrediente-receta');
                        if (listaResultados) listaResultados.style.display = 'none';

                        if (cantidadContainer) {
                            cantidadContainer.style.display = 'block';
                            const inputCant = document.getElementById('input-cantidad-ingrediente');
                            if (inputCant) inputCant.focus();
                        }
                    }
                });
                modalIngredienteInicializado = true;
            } catch (error) {
                console.error('❌ Error crítico al inicializar el modal de ingredientes:', error);
                alert('Hubo un problema al cargar el formulario de ingredientes. Intente recargar la página.');
                return; // Cortar la ejecución si falla la inicialización
            }
        }
        
        // Abrir modal con la API de modalIngrediente.js (solo si se inicializó correctamente)
        if (modalIngredienteInicializado) {
            abrirModalNuevoIngrediente();
        }
        return;
    }
});
