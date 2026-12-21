import { esMix } from './mix.js';
import { modalIngredienteHTML, inicializarModalIngrediente, abrirModalNuevoIngrediente, cargarCategorias, getCategoriasCatalogo, abrirSubFormularioCategoria, cargarSectores, getSectoresDisponibles } from './components/modalIngrediente.js';
import { inicializarModalesStockDomiciliario, abrirModalGestionStockDomiciliario, abrirModalKardexDomiciliario, abrirModalAsignarIngredienteColaborador } from './components/modalStockDomiciliario.js';

// Variables globales
let ingredienteEditando = null;
let ingredientesOriginales = []; // Para mantener la lista completa
let filtrosActivos = new Set(); // Para rastrear filtros activos por categoría
let filtrosTipoActivos = new Set(); // Para rastrear filtros activos por tipo (Simple/Mix)
let filtrosStockActivos = new Set(); // Para rastrear filtros activos por stock (Con Stock/Sin Stock)
let filtrosSectorActivos = new Set(); // Para rastrear filtros activos por sector
let vistaActual = 'deposito'; // Para identificar la vista actual ('deposito' o 'usuario-X')
let sectoresDisponibles = []; // Para almacenar la lista de sectores
let categoriasCatalogo = []; // Para almacenar las categorias del combobox

// ✅ NUEVAS VARIABLES PARA MANTENER ESTADO DE FILTROS
let estadoFiltrosGuardado = null; // Para guardar temporalmente el estado de filtros

// ✅ FUNCIONES PARA MANTENER ESTADO DE FILTROS
function guardarEstadoFiltros() {
    estadoFiltrosGuardado = {
        categorias: new Set(filtrosActivos),
        tipos: new Set(filtrosTipoActivos),
        stocks: new Set(filtrosStockActivos),
        sectores: new Set(filtrosSectorActivos)
    };
}

function restaurarEstadoFiltros() {
    if (!estadoFiltrosGuardado) {
        return;
    }

    // Restaurar los Sets de filtros
    filtrosActivos = new Set(estadoFiltrosGuardado.categorias);
    filtrosTipoActivos = new Set(estadoFiltrosGuardado.tipos);
    filtrosStockActivos = new Set(estadoFiltrosGuardado.stocks);
    filtrosSectorActivos = new Set(estadoFiltrosGuardado.sectores);

    // Restaurar estado visual de los botones
    restaurarEstadoVisualFiltros();
}

function restaurarEstadoVisualFiltros() {
    // Restaurar botones de categoría
    document.querySelectorAll('.categorias-botones .btn-filtro').forEach(btn => {
        if (filtrosActivos.has(btn.textContent)) {
            btn.classList.add('activo');
        } else {
            btn.classList.remove('activo');
        }
    });

    // Restaurar botones de tipo
    document.querySelectorAll('.tipos-botones .btn-filtro').forEach(btn => {
        const tipo = btn.dataset.tipo;
        if (filtrosTipoActivos.has(tipo)) {
            btn.classList.add('activo');
        } else {
            btn.classList.remove('activo');
        }
    });

    // Restaurar botones de stock
    document.querySelectorAll('.stock-botones .btn-filtro').forEach(btn => {
        const stock = btn.dataset.stock;
        if (filtrosStockActivos.has(stock)) {
            btn.classList.add('activo');
        } else {
            btn.classList.remove('activo');
        }
    });

    // Restaurar botones de sector
    document.querySelectorAll('.sectores-botones .btn-filtro').forEach(btn => {
        const sectorId = btn.dataset.sectorId;
        if (filtrosSectorActivos.has(sectorId)) {
            btn.classList.add('activo');
        } else {
            btn.classList.remove('activo');
        }
    });
}

// GESTIÓN DE FILTROS EN RECARGA
async function recargarDatosMantenendoFiltros() {
    try {
        const response = await fetch('/api/produccion/ingredientes');
        if (!response.ok) throw new Error('Error al obtener los datos');
        const datos = await response.json();
        const ingredientesConEstado = datos.map(d => ({ ...d, esMix: d.es_mix }));
        ingredientesOriginales = ingredientesConEstado;
        if (typeof window.actualizarListaIngredientes === 'function') window.actualizarListaIngredientes(ingredientesConEstado);
        restaurarEstadoFiltros();
        
        // RE-RENDERIZADO DE LA GRILLA EN DEPÓSITO
        if (vistaActual.startsWith('usuario-')) {
            const usuarioId = vistaActual.split('-')[1];
            await cargarIngredientes(usuarioId);
        } else {
            await actualizarTablaFiltrada();
        }
    } catch (error) {
        console.error('Error al recargar datos:', error);
    }
}

// Funciones para gestionar el modal
async function abrirModal(titulo = 'Nuevo Ingrediente / Insumo') {
    if (titulo === 'Nuevo Ingrediente / Insumo' || titulo === 'Nuevo Ingrediente') {
        abrirModalNuevoIngrediente();
    } else {
        const modal = document.getElementById('modal-ingrediente');
        const modalTitulo = document.getElementById('modal-titulo');
        if (modalTitulo) modalTitulo.textContent = titulo;
        if (modal) {
            modal.style.display = 'flex';
            modal.style.alignItems = 'center';
            modal.style.justifyContent = 'center';
            modal.style.zIndex = '10050';
            modal.style.opacity = '1';
            modal.style.visibility = 'visible';
            modal.style.pointerEvents = 'auto';
            modal.style.backgroundColor = 'rgba(0,0,0,0.6)';
        }
    }
}

function cerrarModal() {
    const modal = document.getElementById('modal-ingrediente');
    modal.style.display = 'none';
    document.getElementById('form-ingrediente').reset();
    const hiddenId = document.getElementById('categoria-id');
    const btnEdit = document.getElementById('btn-edit-categoria');
    if (hiddenId) hiddenId.value = '';
    if (btnEdit) btnEdit.style.display = 'none';
    ingredienteEditando = null;
}

// Función para mostrar mensajes
function mostrarMensaje(mensaje, tipo = 'error') {
    const contenedor = document.querySelector('.content-section');
    const mensajeDiv = document.createElement('div');
    mensajeDiv.className = tipo === 'error' ? 'mensaje-error' : 'mensaje-exito';
    mensajeDiv.textContent = mensaje;

    // Remover mensaje anterior si existe
    const mensajeAnterior = document.querySelector('.mensaje-error, .mensaje-exito');
    if (mensajeAnterior) {
        mensajeAnterior.remove();
    }

    contenedor.insertBefore(mensajeDiv, contenedor.firstChild);

    // Remover el mensaje después de 3 segundos
    setTimeout(() => {
        mensajeDiv.remove();
    }, 3000);
}

// Función para inicializar los filtros de categorías, tipo y stock
function inicializarFiltros(ingredientes) {
    // ✅ INICIALIZAR TODOS LOS FILTROS VACÍOS
    filtrosActivos = new Set();
    filtrosTipoActivos = new Set();
    filtrosStockActivos = new Set();
    filtrosSectorActivos = new Set();

    // ===== FILTROS POR CATEGORÍA =====
    const categoriasContainer = document.getElementById('filtros-categorias-container');
    if (categoriasContainer) {
        categoriasContainer.innerHTML = '';

        // Obtener categorías únicas y ordenadas
        const categorias = [...new Set(ingredientes.map(ing => ing.categoria))]
            .filter(Boolean)
            .sort();

        // Crear botones de categoría
        const botonesCategorias = categorias.map(cat => {
            const btn = document.createElement('button');
            btn.textContent = cat;
            btn.className = 'btn-filtro';
            btn.onclick = async () => {
                if (btn.classList.contains('activo')) {
                    btn.classList.remove('activo');
                    filtrosActivos.delete(cat);
                } else {
                    btn.classList.add('activo');
                    filtrosActivos.add(cat);
                }
                await actualizarTablaFiltrada();
            };
            categoriasContainer.appendChild(btn);
            return btn;
        });

        // Botones globales de categorías
        const btnTodasCategorias = document.getElementById('btn-todas-categorias');
        const btnNingunaCategoria = document.getElementById('btn-ninguna-categoria');

        if (btnTodasCategorias) {
            btnTodasCategorias.onclick = async () => {
                filtrosActivos = new Set(categorias);
                botonesCategorias.forEach(btn => btn.classList.add('activo'));
                await actualizarTablaFiltrada();
            };
        }

        if (btnNingunaCategoria) {
            btnNingunaCategoria.onclick = async () => {
                filtrosActivos.clear();
                botonesCategorias.forEach(btn => btn.classList.remove('activo'));
                await actualizarTablaFiltrada();
            };
        }
    }

    // ===== FILTROS POR TIPO =====
    const tipoContainer = document.getElementById('filtros-tipo-container');
    if (tipoContainer) {
        tipoContainer.innerHTML = '';

        const tipos = [
            { id: 'simple', label: 'Ingrediente Simple' },
            { id: 'mix', label: 'Ingrediente Mix' },
            { id: 'insumo', label: 'Insumo / Packaging' }
        ];

        tipos.forEach(tipo => {
            const btn = document.createElement('button');
            btn.textContent = tipo.label;
            btn.className = 'btn-filtro';
            btn.dataset.tipo = tipo.id;
            btn.onclick = async () => {
                if (btn.classList.contains('activo')) {
                    btn.classList.remove('activo');
                    filtrosTipoActivos.delete(tipo.id);
                } else {
                    btn.classList.add('activo');
                    filtrosTipoActivos.add(tipo.id);
                }
                await actualizarTablaFiltrada();
            };
            tipoContainer.appendChild(btn);
        });
    }

    // ===== FILTROS POR STOCK =====
    const stockContainer = document.getElementById('filtros-stock-container');
    if (stockContainer) {
        stockContainer.innerHTML = '';

        const stocks = [
            { id: 'con-stock', label: 'Con Stock' },
            { id: 'sin-stock', label: 'Sin Stock' },
            { id: 'stock-negativo', label: 'Con Stock Negativo' }
        ];

        stocks.forEach(stock => {
            const btn = document.createElement('button');
            btn.textContent = stock.label;
            btn.className = 'btn-filtro';
            btn.dataset.stock = stock.id;
            btn.onclick = async () => {
                if (btn.classList.contains('activo')) {
                    btn.classList.remove('activo');
                    filtrosStockActivos.delete(stock.id);
                } else {
                    btn.classList.add('activo');
                    filtrosStockActivos.add(stock.id);
                }
                await actualizarTablaFiltrada();
            };
            stockContainer.appendChild(btn);
        });
    }

    // ===== FILTROS POR SECTOR DE ALMACENAMIENTO =====
    const sectoresContainer = document.getElementById('filtros-sectores-container');
    if (sectoresContainer) {
        sectoresContainer.innerHTML = '';
        // Revisar dinámicamente si existe algún ingrediente huérfano antes de ofrecer el botón
        const hayIngredientesRotos = ingredientesOriginales.some(ing => !ing.sector_id);

        if (hayIngredientesRotos) {
            // Botón para "Sin sector asignado"
            const btnSinSector = document.createElement('button');
            btnSinSector.textContent = 'Sin Sector';
            btnSinSector.className = 'btn-filtro';
            btnSinSector.dataset.sectorId = 'sin-sector';
            btnSinSector.onclick = async () => {
                if (btnSinSector.classList.contains('activo')) {
                    btnSinSector.classList.remove('activo');
                    filtrosSectorActivos.delete('sin-sector');
                } else {
                    btnSinSector.classList.add('activo');
                    filtrosSectorActivos.add('sin-sector');
                }
                await actualizarTablaFiltrada();
            };
            sectoresContainer.appendChild(btnSinSector);
        }


        // Botones para sectores disponibles ordenados alfabéticamente
        const sectoresOrdenados = [...sectoresDisponibles].sort((a, b) => {
            const labelA = (window.extraerLetraPura(a.descripcion) || a.nombre).toUpperCase();
            const labelB = (window.extraerLetraPura(b.descripcion) || b.nombre).toUpperCase();
            return labelA.localeCompare(labelB);
        });

        sectoresOrdenados.forEach(sector => {
            const btn = document.createElement('button');
            const letraPura = window.extraerLetraPura(sector.descripcion);
            btn.textContent = letraPura ? letraPura : sector.nombre;
            btn.className = 'btn-filtro';
            btn.dataset.sectorId = sector.id.toString();
            btn.onclick = async () => {
                const sectorId = sector.id.toString();
                if (btn.classList.contains('activo')) {
                    btn.classList.remove('activo');
                    filtrosSectorActivos.delete(sectorId);
                } else {
                    btn.classList.add('activo');
                    filtrosSectorActivos.add(sectorId);
                }
                await actualizarTablaFiltrada();
            };
            sectoresContainer.appendChild(btn);
        });
    }
}

// ✅ FUNCIÓN AUXILIAR: Extraer Letra Pura Limpia de un Sector (Ej: 'Sector "J"' -> 'J')
window.extraerLetraPura = function(descripcion) {
    if (!descripcion) return '';
    const texto = descripcion.replace(/["']/g, '').trim();
    if (!texto) return '';

    // Nivel 1: Regex permisivo que soporta errores como "Sectro G"
    const matchSector = texto.match(/Sect[a-z]*\s+([A-Z0-9]{1,2})/i);
    if (matchSector) {
        return matchSector[1].toUpperCase();
    }

    // Nivel 2: Texto de longitud exacta (Ej: "G")
    if (texto.length > 0 && texto.length <= 2) {
        return texto.toUpperCase();
    }

    // Nivel 3: Aislado, una letra o 2 en el contexto de la oracion
    const matchLetra = texto.match(/\b([A-Z0-9]{1,2})\b/i);
    if (matchLetra) {
        return matchLetra[1].toUpperCase();
    }

    // Nivel 4: Ultima instancia, primer character de "Mix Salado" -> "M"
    return texto.charAt(0).toUpperCase();
}

// ✅ FUNCIÓN AUXILIAR: Normalizar texto (eliminar tildes y caracteres especiales)
function normalizarTexto(texto) {
    if (!texto) return '';
    return texto
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '') // Eliminar tildes
        .trim();
}

// ✅ FUNCIÓN AUXILIAR: Determinar color semántico posterior a redondeo matemático
window.obtenerColorStock = function(valor) {
    if (valor === null || valor === undefined || valor === '') return '#3b82f6';
    
    let strVal = String(valor).replace(',', '.');
    let num = parseFloat(strVal);
    
    // Neutralidad por defecto
    if (isNaN(num)) return '#3b82f6';

    // Sincronía estricta con el renderizado visual (Si la pantalla muestra un Cero visual, forzar el Azul)
    let textoRenderizado = window.formatearStock ? window.formatearStock(valor) : num.toFixed(3);
    if (textoRenderizado === "0" || textoRenderizado === "0,000" || textoRenderizado === "-0" || 
        textoRenderizado === "-0,000" || textoRenderizado === "0.000" || textoRenderizado === "-0.000") {
        return '#3b82f6';
    }
    
    // Eliminación del "cero fantasmal": Todo número infinitesimal menor al rango visual de 3 decimales se trata como cero
    if (Math.abs(num) < 0.0005) {
        return '#3b82f6'; // Azul = Neutral / Cero
    }
    
    if (num > 0) return '#16a34a';   // Verde = Positivo
    return '#dc2626';                // Rojo = Negativo / Alerta
};

// ✅ FUNCIÓN AUXILIAR: Formatear stock (máximo 3 decimales, coma estructurada)
function formatearStock(valor) {
    if (valor === null || valor === undefined || valor === '') return "0";
    // Convertir a número y limitar a 3 decimales
    let numero = parseFloat(Number(valor).toFixed(3));
    // Corrección del bug del "cero negativo" proveniente de matemáticas de coma flotante
    if (Object.is(numero, -0)) numero = 0;
    // Retornar en string con coma como separador decimal
    return numero.toString().replace('.', ',');
}
// Exportamos para que los template literals de HTML inyectado puedan usarlo
window.formatearStock = formatearStock;

// Función para actualizar la tabla según los filtros activos combinados
async function actualizarTablaFiltrada() {
    const esVistaUsuario = vistaActual.startsWith('usuario-');
    const sourceList = esVistaUsuario ? (window.ingredientesUsuarioActual || []) : (ingredientesOriginales || []);
    
    const nombreFiltro = document.getElementById('filtro-nombre')?.value.trim() || '';

    // Si no hay filtros activos ni búsqueda, mostrar TODOS los ingredientes correspondientes
    if (
        filtrosActivos.size === 0 &&
        filtrosTipoActivos.size === 0 &&
        filtrosStockActivos.size === 0 &&
        filtrosSectorActivos.size === 0 &&
        !nombreFiltro
    ) {
        await actualizarTablaIngredientes(sourceList, esVistaUsuario);
        return;
    }

    // Aplicar filtros combinados (AND lógico entre tipos de filtros, OR dentro de cada tipo)
    const ingredientesFiltrados = sourceList.filter(ing => {
        // ✅ FILTRO POR NOMBRE / LÉXICO UNIFICADO LAMDA (incluye id, código, categoría, artículo vinculado y fonética)
        let pasaNombre = true;
        if (nombreFiltro) {
            if (window.LamdaBusqueda && typeof window.LamdaBusqueda.cumpleBusquedaIngredienteLamda === 'function') {
                pasaNombre = window.LamdaBusqueda.cumpleBusquedaIngredienteLamda(ing, nombreFiltro);
            } else {
                const terminos = nombreFiltro
                    .split(/\s+/)
                    .filter(t => t.length > 0)
                    .map(t => normalizarTexto(t));

                if (terminos.length > 0) {
                    const nombreItem = `${ing.nombre_ingrediente || ing.nombre || ''} ${ing.codigo || ''} ${ing.id || ''} ${ing.categoria || ''} ${ing.articulo_vinculado_numero || ''}`;
                    const nombreNormalizado = normalizarTexto(nombreItem);
                    pasaNombre = terminos.every(termino => nombreNormalizado.includes(termino));
                }
            }
        }

        // Filtro por categoría (si hay filtros de categoría activos)
        const pasaCategoria = filtrosActivos.size === 0 || filtrosActivos.has(ing.categoria);

        // Filtro por tipo (si hay filtros de tipo activos)
        let pasaTipo = filtrosTipoActivos.size === 0;
        if (filtrosTipoActivos.size > 0) {
            const esMixIngrediente = ing.esMix || ing.tipo === 'Mix' || ing.tipo_origen === 'Mix';
            const esInsumo = ing.es_insumo === true;
            if (filtrosTipoActivos.has('simple') && !esMixIngrediente && !esInsumo) {
                pasaTipo = true;
            }
            if (filtrosTipoActivos.has('mix') && esMixIngrediente && !esInsumo) {
                pasaTipo = true;
            }
            if (filtrosTipoActivos.has('insumo') && esInsumo) {
                pasaTipo = true;
            }
        }

        // Filtro por stock (si hay filtros de stock activos)
        let pasaStock = filtrosStockActivos.size === 0;
        if (filtrosStockActivos.size > 0) {
            const stockVal = esVistaUsuario ? ing.stock_total : ing.stock_actual;
            let colorAsignado = window.obtenerColorStock ? window.obtenerColorStock(stockVal) : '';

            if (filtrosStockActivos.has('con-stock') && colorAsignado === '#16a34a') {
                pasaStock = true;
            }
            if (filtrosStockActivos.has('sin-stock') && colorAsignado === '#3b82f6') {
                pasaStock = true;
            }
            if (filtrosStockActivos.has('stock-negativo') && colorAsignado === '#dc2626') {
                pasaStock = true;
            }
        }

        // Filtro por sector (si hay filtros de sector activos)
        let pasaSector = filtrosSectorActivos.size === 0;
        if (filtrosSectorActivos.size > 0) {
            const sectorId = ing.sector_id ? ing.sector_id.toString() : 'sin-sector';
            if (filtrosSectorActivos.has(sectorId)) {
                pasaSector = true;
            }
        }

        return pasaCategoria && pasaTipo && pasaStock && pasaSector && pasaNombre;
    });

    await actualizarTablaIngredientes(ingredientesFiltrados, esVistaUsuario);
}

// Sincroniza controles exclusivos del Depósito Central vs. Depósito Domiciliario del Colaborador
function sincronizarInterfazModoVista(usuarioId = null) {
    const esUsuario = Boolean(usuarioId);
    if (esUsuario && window.modoAjusteActivo && typeof window.cancelarModoAjuste === 'function') {
        window.cancelarModoAjuste();
    }

    const idsExclusivosPlanta = [
        'btn-gestionar-sectores',
        'btn-gestionar-categorias',
        'btn-nuevo-ingrediente',
        'btn-iniciar-ajuste'
    ];
    idsExclusivosPlanta.forEach(id => {
        const el = document.getElementById(id);
        if (el) el.style.display = esUsuario ? 'none' : '';
    });

    const accSector = document.getElementById('accordion-sector-almacen')?.closest('.config-accordion');
    if (accSector) accSector.style.display = esUsuario ? 'none' : '';

    const btnAsignarUsuario = document.getElementById('btn-asignar-ingrediente-usuario');
    const tituloEl = document.getElementById('titulo-seccion-ingredientes');

    if (esUsuario) {
        const itemUsr = document.querySelector(`.sector-item[data-usuario-id="${usuarioId}"]`);
        const nombreColab = itemUsr ? itemUsr.textContent.replace(/^👤\s*/, '').trim() : `Colaborador #${usuarioId}`;

        if (tituloEl) {
            tituloEl.innerHTML = `🏠 Depósito Domiciliario de <span style="color:#1d4ed8;">${nombreColab}</span> <span style="font-size:0.58em;font-weight:700;background:#dbeafe;color:#1e40af;border:1px solid #93c5fd;padding:3px 9px;border-radius:999px;vertical-align:middle;margin-left:6px;">🔒 Aislado del Depósito Central</span>`;
        }
        if (btnAsignarUsuario) {
            btnAsignarUsuario.style.display = 'inline-flex';
            btnAsignarUsuario.onclick = () => abrirModalAsignarIngredienteColaborador(usuarioId, nombreColab);
        }
    } else {
        if (tituloEl) {
            tituloEl.textContent = 'Lista de Ingredientes';
        }
        if (btnAsignarUsuario) {
            btnAsignarUsuario.style.display = 'none';
        }
    }
}

// Función para cargar los ingredientes según la vista actual
async function cargarIngredientes(usuarioId = null) {
    try {
        let response;

        if (usuarioId) {
            vistaActual = `usuario-${usuarioId}`;
            sincronizarInterfazModoVista(usuarioId);

            // 🛡️ LIMPIEZA DE ESTADO: Limpiar todos los filtros al cambiar a vista usuario
            filtrosActivos.clear();
            filtrosTipoActivos.clear();
            filtrosStockActivos.clear();
            filtrosSectorActivos.clear();

            // 🛡️ LIMPIEZA DE ESTADO: Limpiar campo de búsqueda por nombre
            const inputFiltroNombre = document.getElementById('filtro-nombre');
            if (inputFiltroNombre) {
                inputFiltroNombre.value = '';
            }

            response = await fetch(`/api/produccion/ingredientes/stock-usuario/${usuarioId}`);
        } else {
            vistaActual = 'deposito';
            sincronizarInterfazModoVista(null);
            response = await fetch('/api/produccion/ingredientes');
        }

        if (!response.ok) {
            const errorData = await response.json();
            throw new Error(errorData.error || 'Error al obtener los datos');
        }

        const datos = await response.json();

        if (vistaActual === 'deposito') {
            // ==========================================
            // RAMA 1: VISTA DEPÓSITO (Inventario General)
            // ==========================================

            // Guardar lista completa y actualizar mix.js
            ingredientesOriginales = datos;
            window.actualizarListaIngredientes(datos);

            // Inicializar filtros
            inicializarFiltros(datos);

            // Verificar estado de mix para todos los ingredientes
            // OPTIMIZACIÓN: Backend calc
            const ingredientesConEstado = datos.map(d => ({ ...d, esMix: d.es_mix }));

            ingredientesOriginales = ingredientesConEstado;
            await actualizarTablaFiltrada();
        } else {
            // ==========================================
            // RAMA 2: VISTA USUARIO (Stock Personal)
            // ==========================================

            // Guardar en variable global para que el modal de desglose y otras vistas accedan de forma aislada (Comentarios en español)
            window.ingredientesUsuarioActual = datos;

            // Inicializar filtros con los datos de stock del usuario (Comentarios en español)
            inicializarFiltros(datos);

            // Filtrar y renderizar la tabla aplicando cualquier filtro inicial
            await actualizarTablaFiltrada();
        }

    } catch (error) {
        console.error('❌ Error:', error);
        mostrarMensaje(error.message || 'No se pudieron cargar los datos');
    }
}

// Función para crear selector de sectores inline
function crearSelectorSectorInline(ingredienteId, sectorActualId, sectorActualNombre) {
    const select = document.createElement('select');
    select.className = 'selector-sector-inline';
    select.dataset.ingredienteId = ingredienteId;
    select.dataset.sectorOriginal = sectorActualId || '';

    // Estilos inline para el selector
    select.style.cssText = `
        width: 100%;
        padding: 4px 8px;
        border: 1px solid #ddd;
        border-radius: 4px;
        background-color: #fff;
        font-size: 12px;
        cursor: pointer;
        transition: all 0.2s ease;
    `;

    // Opción por defecto
    const optionDefault = document.createElement('option');
    optionDefault.value = '';
    optionDefault.textContent = 'Sin asignar';
    select.appendChild(optionDefault);

    // Agregar sectores disponibles
    sectoresDisponibles.forEach(sector => {
        const option = document.createElement('option');
        option.value = sector.id;
        option.textContent = sector.nombre;
        select.appendChild(option);
    });

    // Establecer valor actual
    select.value = sectorActualId || '';

    // Evento de cambio para actualización inmediata
    select.addEventListener('change', async (e) => {
        await actualizarSectorIngrediente(ingredienteId, e.target.value, e.target);
    });

    // Efectos visuales
    select.addEventListener('focus', () => {
        select.style.borderColor = '#007bff';
        select.style.boxShadow = '0 0 0 0.2rem rgba(0,123,255,.25)';
    });

    select.addEventListener('blur', () => {
        select.style.borderColor = '#ddd';
        select.style.boxShadow = 'none';
    });

    return select;
}

// Función para actualizar sector de ingrediente con feedback visual
async function actualizarSectorIngrediente(ingredienteId, nuevoSectorId, selectorElement) {
    const sectorOriginal = selectorElement.dataset.sectorOriginal;

    try {
        // Feedback visual: deshabilitar selector y mostrar loading
        selectorElement.disabled = true;
        selectorElement.style.opacity = '0.6';
        selectorElement.style.cursor = 'wait';

        // Crear indicador de carga
        const loadingIndicator = document.createElement('span');
        loadingIndicator.textContent = '⏳';
        loadingIndicator.style.marginLeft = '5px';
        selectorElement.parentNode.appendChild(loadingIndicator);

        // Preparar datos para actualización
        const datos = {
            sector_id: nuevoSectorId || null
        };

        // Realizar petición de actualización
        const response = await fetch(`/api/produccion/ingredientes/${ingredienteId}`, {
            method: 'PUT',
            headers: {
                'Content-Type': 'application/json'
            },
            body: JSON.stringify(datos)
        });

        if (!response.ok) {
            const errorData = await response.json();
            throw new Error(errorData.error || 'Error al actualizar el sector');
        }

        // Éxito: actualizar estado y mostrar feedback
        selectorElement.dataset.sectorOriginal = nuevoSectorId || '';

        // Feedback visual de éxito
        selectorElement.style.borderColor = '#28a745';
        selectorElement.style.backgroundColor = '#f8fff9';

        // Mostrar mensaje de éxito discreto
        mostrarMensajeDiscretoSector('Sector actualizado', 'exito');

    } catch (error) {
        console.error('❌ Error al actualizar sector:', error);

        // Revertir cambio en caso de error
        selectorElement.value = sectorOriginal;

        // Feedback visual de error
        selectorElement.style.borderColor = '#dc3545';
        selectorElement.style.backgroundColor = '#fff5f5';

        // Mostrar mensaje de error
        mostrarMensajeDiscretoSector(error.message || 'Error al actualizar sector', 'error');

    } finally {
        // Restaurar estado del selector
        selectorElement.disabled = false;
        selectorElement.style.opacity = '1';
        selectorElement.style.cursor = 'pointer';

        // Remover indicador de carga
        const loadingIndicator = selectorElement.parentNode.querySelector('span');
        if (loadingIndicator) {
            loadingIndicator.remove();
        }

        // Restaurar estilos después de 2 segundos
        setTimeout(() => {
            selectorElement.style.borderColor = '#ddd';
            selectorElement.style.backgroundColor = '#fff';
        }, 2000);
    }
}

// Función para mostrar mensajes discretos específicos para sectores
function mostrarMensajeDiscretoSector(mensaje, tipo = 'info') {
    // Remover mensaje anterior si existe
    const mensajeAnterior = document.querySelector('.mensaje-sector-discreto');
    if (mensajeAnterior) {
        mensajeAnterior.remove();
    }

    const mensajeDiv = document.createElement('div');
    mensajeDiv.className = 'mensaje-sector-discreto';

    // Estilos según el tipo
    const colores = {
        exito: { bg: '#d4edda', border: '#c3e6cb', text: '#155724' },
        error: { bg: '#f8d7da', border: '#f5c6cb', text: '#721c24' },
        info: { bg: '#d1ecf1', border: '#bee5eb', text: '#0c5460' }
    };

    const color = colores[tipo] || colores.info;

    mensajeDiv.style.cssText = `
        position: fixed;
        top: 20px;
        right: 20px;
        background-color: ${color.bg};
        border: 1px solid ${color.border};
        color: ${color.text};
        padding: 8px 16px;
        border-radius: 4px;
        font-size: 14px;
        z-index: 1050;
        box-shadow: 0 2px 8px rgba(0,0,0,0.1);
        animation: slideInRight 0.3s ease-out;
    `;

    mensajeDiv.textContent = mensaje;
    document.body.appendChild(mensajeDiv);

    // Remover después de 3 segundos
    setTimeout(() => {
        mensajeDiv.style.animation = 'slideOutRight 0.3s ease-in';
        setTimeout(() => mensajeDiv.remove(), 300);
    }, 3000);
}

// Caché de nutrientes cargados
const cacheNutrientes = new Map();

// Función para invalidar caché de nutrientes
function invalidarCacheNutrientes(ingredienteId) {
    cacheNutrientes.delete(ingredienteId);
}

// Función para cargar nutrientes de un ingrediente
async function cargarNutrientes(ingredienteId) {
    // Verificar caché
    if (cacheNutrientes.has(ingredienteId)) {
        return cacheNutrientes.get(ingredienteId);
    }

    // Cargar del servidor
    const response = await fetch(`/api/produccion/ingredientes/${ingredienteId}/nutrientes`);

    if (!response.ok) {
        throw new Error('Error al cargar nutrientes');
    }

    const nutrientes = await response.json();

    // Guardar en caché
    cacheNutrientes.set(ingredienteId, nutrientes);

    return nutrientes;
}

// Función para toggle de expandir/colapsar detalles de nutrientes
async function toggleDetallesNutrientes(ingredienteId, filaActual) {
    const filaDetalles = document.querySelector(`tr[data-detalles-id="${ingredienteId}"]`);
    const btnExpandir = filaActual.querySelector('.btn-expandir');
    const iconoExpandir = btnExpandir.querySelector('.icono-expandir');

    if (filaDetalles) {
        // Ya está expandido, colapsar
        filaDetalles.remove();
        iconoExpandir.textContent = '▶';
        iconoExpandir.style.transform = 'rotate(0deg)';
    } else {
        // Expandir y cargar datos
        iconoExpandir.textContent = '▼';
        iconoExpandir.style.transform = 'rotate(90deg)';

        try {
            // Cargar nutrientes del servidor
            const nutrientes = await cargarNutrientes(ingredienteId);

            // Crear fila de detalles
            const trDetalles = document.createElement('tr');
            trDetalles.dataset.detallesId = ingredienteId;
            trDetalles.className = 'fila-detalles-nutrientes';

            trDetalles.innerHTML = `
                <td colspan="11">
                    <div class="contenedor-detalles-nutrientes">
                        <h4>📦 Artículos que abastecen este ingrediente:</h4>
                        ${renderizarTablaNutrientes(nutrientes, ingredienteId)}
                    </div>
                </td>
            `;

            // Insertar después de la fila actual
            filaActual.after(trDetalles);
        } catch (error) {
            console.error('Error al cargar nutrientes:', error);
            mostrarMensaje('Error al cargar los artículos nutrientes');
            iconoExpandir.textContent = '▶';
            iconoExpandir.style.transform = 'rotate(0deg)';
        }
    }
}

// Función para renderizar tabla de nutrientes (diferencia entre SIMPLE y MIX)
function renderizarTablaNutrientes(respuesta, ingredienteId) {
    if (!respuesta || !respuesta.datos || respuesta.datos.length === 0) {
        return '<p class="sin-nutrientes">No hay datos disponibles para este ingrediente</p>';
    }

    const { tipo, datos } = respuesta;

    if (tipo === 'mix') {
        // Renderizar tabla para ingredientes MIX (componentes)
        return renderizarTablaMix(datos);
    } else {
        // Renderizar tabla para ingredientes SIMPLE (artículos)
        return renderizarTablaSimple(datos, ingredienteId);
    }
}

// Función para renderizar tabla de ingredientes SIMPLE (artículos nutrientes)
function renderizarTablaSimple(nutrientes, ingredienteId) {
    const totalPotencial = nutrientes
        .filter(n => n.activo)
        .reduce((sum, n) => sum + (parseFloat(n.kilos_potenciales) || 0), 0);

    return `
        <table class="tabla-nutrientes">
            <thead>
                <tr>
                    <th>Artículo</th>
                    <th>Stock (Bultos)</th>
                    <th>Kg/Bulto</th>
                    <th>Kilos Potenciales</th>
                    <th>Estado</th>
                    <th>Tipo</th>
                </tr>
            </thead>
            <tbody>
                ${nutrientes.map(n => `
                    <tr class="${!n.activo ? 'vinculo-inactivo' : ''}">
                        <td>${n.articulo_nombre || n.articulo_numero}</td>
                        <td>${formatearStock(n.stock_bultos || 0)}</td>
                        <td>${formatearStock(n.kilos_unidad || 0)}</td>
                        <td><strong>${formatearStock(n.kilos_potenciales || 0)}</strong></td>
                        <td>
                            <label class="switch-vinculo">
                                <input type="checkbox" 
                                       ${n.activo ? 'checked' : ''}
                                       onchange="toggleVinculo(${n.id}, this.checked, ${ingredienteId})">
                                <span class="slider"></span>
                            </label>
                        </td>
                        <td>
                            <span class="badge-tipo ${n.manual ? 'badge-manual' : 'badge-auto'}">
                                ${n.manual ? 'Manual' : 'Auto'}
                            </span>
                        </td>
                    </tr>
                `).join('')}
            </tbody>
            <tfoot>
                <tr class="fila-total-potencial">
                    <td colspan="3"><strong>TOTAL POTENCIAL:</strong></td>
                    <td><strong>${formatearStock(totalPotencial)}</strong></td>
                    <td colspan="2"></td>
                </tr>
            </tfoot>
        </table>
    `;
}

// Función para renderizar tabla de ingredientes MIX (componentes)
function renderizarTablaMix(componentes) {
    // Encontrar el componente limitante (menor kilos_mix_posibles)
    const limitante = componentes.reduce((min, comp) => {
        const kilosPosibles = parseFloat(comp.kilos_mix_posibles) || 0;
        const minKilos = parseFloat(min.kilos_mix_posibles) || 0;
        return kilosPosibles < minKilos ? comp : min;
    }, componentes[0]);

    const stockPotencialMix = parseFloat(limitante?.kilos_mix_posibles) || 0;

    return `
        <div class="info-mix-producibilidad">
            <p class="info-limitante">
                ⚠️ <strong>Factor Limitante:</strong> ${limitante.componente_nombre} 
                (permite producir <strong>${formatearStock(stockPotencialMix)} kg</strong> de mix)
            </p>
        </div>
        <table class="tabla-nutrientes tabla-mix-componentes">
            <thead>
                <tr>
                    <th>Componente</th>
                    <th>Requerido en Receta</th>
                    <th>Stock Disponible</th>
                    <th>Kilos de Mix Posibles</th>
                </tr>
            </thead>
            <tbody>
                ${componentes.map(comp => {
        const esLimitante = comp.componente_id === limitante.componente_id;
        return `
                        <tr class="${esLimitante ? 'componente-limitante' : ''}">
                            <td>
                                ${esLimitante ? '🔴 ' : ''}
                                ${comp.componente_nombre}
                            </td>
                            <td>${formatearStock(comp.cantidad_requerida || 0)}</td>
                            <td>${formatearStock(comp.disponible_componente || 0)}</td>
                            <td>
                                <strong class="${esLimitante ? 'valor-limitante' : ''}">
                                    ${formatearStock(comp.kilos_mix_posibles || 0)}
                                </strong>
                            </td>
                        </tr>
                    `;
    }).join('')}
            </tbody>
            <tfoot>
                <tr class="fila-total-potencial">
                    <td colspan="3"><strong>PRODUCCIÓN MÁXIMA POSIBLE:</strong></td>
                    <td><strong>${formatearStock(stockPotencialMix)}</strong></td>
                </tr>
            </tfoot>
        </table>
    `;
}

// Función para toggle de vínculo activo/inactivo
async function toggleVinculo(vinculoId, nuevoEstado, ingredienteId) {
    try {
        const response = await fetch(
            `/api/produccion/ingredientes/nutrientes/${vinculoId}`,
            {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ activo: nuevoEstado })
            }
        );

        if (!response.ok) {
            throw new Error('Error al actualizar vínculo');
        }

        // Invalidar caché de nutrientes
        invalidarCacheNutrientes(ingredienteId);

        // Recargar datos del ingrediente para actualizar stock potencial
        await recargarDatosMantenendoFiltros();

        // Actualizar la tabla de nutrientes expandida
        const filaActual = document.querySelector(`tr[data-id="${ingredienteId}"]`);
        if (filaActual) {
            // Colapsar y volver a expandir para refrescar datos
            await toggleDetallesNutrientes(ingredienteId, filaActual);
            await toggleDetallesNutrientes(ingredienteId, filaActual);
        }

        mostrarMensaje(
            `Vínculo ${nuevoEstado ? 'activado' : 'desactivado'} correctamente`,
            'exito'
        );
    } catch (error) {
        console.error('❌ [VINCULO] Error al toggle vínculo:', error);
        mostrarMensaje('Error al actualizar el vínculo');
    }
}

// Función para actualizar la tabla con los ingredientes
async function actualizarTablaIngredientes(ingredientes, esVistaUsuario = false) {
    const container = document.getElementById('tabla-ingredientes-body');
    if (!container) return;

    container.innerHTML = '';

    // ✅ VALORIZACIÓN: Calcular e inyectar el capital general en depósito o del operario (Comentarios en español)
    const capitalTotalContainer = document.getElementById('indicador-capital-total');
    const capitalTotalMonto = document.getElementById('capital-total-monto');
    if (capitalTotalContainer && capitalTotalMonto) {
        if (window.mostrarValoresMonetarios) {
            const totalCapital = ingredientes.reduce((acc, ing) => {
                const valTotal = esVistaUsuario 
                    ? (parseFloat(ing.costo_patron || 0) * parseFloat(ing.stock_total || 0)) 
                    : parseFloat(ing.valorizacion_total || 0);
                return acc + valTotal;
            }, 0);
            capitalTotalMonto.textContent = `$ ${totalCapital.toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
            
            const labelCapital = capitalTotalContainer.querySelector('div span');
            if (labelCapital) {
                labelCapital.textContent = esVistaUsuario ? 'Capital del Operario' : 'Capital en Depósito';
            }
            capitalTotalContainer.style.display = 'flex';
        } else {
            capitalTotalContainer.style.display = 'none';
        }
    }

    if (!ingredientes || ingredientes.length === 0) {
        container.innerHTML = '<div style="text-align:center; padding:2rem; color:#6c757d;">No hay ingredientes disponibles</div>';
        return;
    }

    const fragment = document.createDocumentFragment();

    if (esVistaUsuario) {
        const usuarioIdActivo = parseInt(vistaActual.replace('usuario-', ''), 10);
        const groupContent = document.createElement('div');
        groupContent.className = 'sector-group-content';

        ingredientes.forEach(ingrediente => {
            const ingredienteIdReal = ingrediente.ingrediente_id || ingrediente.id;
            const stockEnCasa = parseFloat(ingrediente.stock_en_casa ?? ingrediente.stock_total ?? 0) || 0;
            const comprometido = parseFloat(ingrediente.comprometido_abiertos ?? 0) || 0;
            const carrosCount = parseInt(ingrediente.carros_abiertos_count ?? 0, 10) || 0;
            const proyectado = ingrediente.proyectado_post_coccion !== undefined
                ? (parseFloat(ingrediente.proyectado_post_coccion) || 0)
                : (stockEnCasa - comprometido);
            const unidad = ingrediente.unidad_medida || 'kg';

            const card = document.createElement('div');
            card.className = `tarjeta-ingrediente ${stockEnCasa <= 0 && comprometido <= 0 ? 'con-stock-cero' : ''}`;
            card.dataset.ingredienteId = ingredienteIdReal;

            const fmtCasa = window.formatearStock ? window.formatearStock(stockEnCasa) : stockEnCasa.toFixed(2).replace('.', ',');
            const fmtComp = window.formatearStock ? window.formatearStock(comprometido) : comprometido.toFixed(2).replace('.', ',');
            const fmtProyAbs = window.formatearStock ? window.formatearStock(proyectado) : proyectado.toFixed(2).replace('.', ',');
            const fmtProyConSigno = proyectado > 0.0005 ? `+${fmtProyAbs}` : fmtProyAbs;
            const colorProy = proyectado >= -0.01 ? '#15803d' : '#dc2626';

            card.innerHTML = `
            <div class="tarjeta-cuerpo" style="position: relative; padding: 8px 12px;">
                <div class="tarjeta-header" style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 6px; padding: 0;">
                    <div style="display: flex; align-items: center; gap: 8px; flex: 1; overflow: hidden;">
                        <span style="font-size: 0.72rem; font-weight: 800; background: #eff6ff; color: #1d4ed8; border: 1px solid #bfdbfe; padding: 2px 6px; border-radius: 5px; flex-shrink: 0;">🏠 Domicilio</span>
                        <h3 class="tarjeta-titulo" style="margin: 0; font-size: 1rem; text-align: left; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;" title="${ingrediente.nombre_ingrediente || ingrediente.nombre}">${ingrediente.nombre_ingrediente || ingrediente.nombre}</h3>
                    </div>
                    <span class="tarjeta-codigo" style="margin: 0 0 0 8px; font-size: 0.8rem; flex-shrink: 0;">${ingrediente.codigo || '-'}</span>
                </div>

                <div class="tarjeta-stats" style="display: grid; grid-template-columns: repeat(3, 1fr); gap: 6px; background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px; padding: 7px 9px; margin: 4px 0;">
                    <div>
                        <div style="font-size: 0.65rem; color: #475569; font-weight: 800; text-transform: uppercase;">En Casa</div>
                        <div class="stat-value" style="font-size: 1.15rem; font-weight: 900; color: ${window.obtenerColorStock ? window.obtenerColorStock(stockEnCasa) : '#0f172a'}; line-height: 1.15; margin-top: 2px;">
                            ${fmtCasa} <small style="font-size: 0.72rem; font-weight: 600; color: #64748b;">${unidad}</small>
                        </div>
                    </div>
                    <div style="border-left: 1px solid #cbd5e1; padding-left: 7px;">
                        <div style="font-size: 0.65rem; color: #92400e; font-weight: 800; text-transform: uppercase;">Comprometido (${carrosCount})</div>
                        <div style="font-size: 1.1rem; font-weight: 800; color: ${comprometido > 0 ? '#b45309' : '#64748b'}; line-height: 1.15; margin-top: 2px;">
                            ${fmtComp} <small style="font-size: 0.72rem; font-weight: 600; color: #64748b;">${unidad}</small>
                        </div>
                    </div>
                    <div style="border-left: 1px solid #cbd5e1; padding-left: 7px;">
                        <div style="font-size: 0.65rem; color: ${proyectado >= -0.01 ? '#166534' : '#991b1b'}; font-weight: 800; text-transform: uppercase;">Proyectado</div>
                        <div style="font-size: 1.1rem; font-weight: 900; color: ${colorProy}; line-height: 1.15; margin-top: 2px;">
                            ${fmtProyConSigno} <small style="font-size: 0.72rem; font-weight: 600;">${unidad}</small>
                        </div>
                    </div>
                </div>

                ${window.mostrarValoresMonetarios ? `
                <div style="display: flex; flex-direction: column; padding: 4px 6px; border-top: 1px dashed #cbd5e1; background: #f0fdf4; border-radius: 4px; margin-top: 4px;">
                    <div style="display: flex; justify-content: space-between; align-items: center;">
                        <span style="font-size: 0.65rem; color: #047857; font-weight: 700;">COSTO PATRÓN</span>
                        <span style="font-size: 0.82rem; font-weight: bold; color: #047857;">$${parseFloat(ingrediente.costo_patron || 0).toLocaleString('es-AR', {minimumFractionDigits: 2, maximumFractionDigits: 2})}/${unidad === 'Unidad' ? 'u' : 'kg'}</span>
                    </div>
                    <div style="display: flex; justify-content: space-between; align-items: center; border-top: 1px dotted #bbf7d0; padding-top: 2px;">
                        <span style="font-size: 0.65rem; color: #065f46; font-weight: 700;">VALOR EN CASA</span>
                        <span style="font-size: 0.95rem; font-weight: 900; color: #10b981;">$${(parseFloat(ingrediente.costo_patron || 0) * stockEnCasa).toLocaleString('es-AR', {minimumFractionDigits: 2, maximumFractionDigits: 2})}</span>
                    </div>
                </div>
                ` : ''}
            </div>

            <div class="tarjeta-footer" style="display: flex; gap: 8px; justify-content: flex-end; padding: 8px 12px;">
                <button type="button" class="btn-tarjeta action" style="background: #0284c7; color: white; flex: 1;" onclick="window.abrirModalKardexDomiciliario(${usuarioIdActivo}, ${ingredienteIdReal})" title="Ver Kardex Domiciliario y Carros Abiertos">🔎 Kardex / Desglose</button>
                <button type="button" class="btn-tarjeta adjust" style="background: #2563eb; color: white; flex: 1; font-weight: 700;" onclick="window.abrirModalGestionStockDomiciliario(${usuarioIdActivo}, ${ingredienteIdReal}, 'ajustar')" title="Ajustar en Casa, Compra Externa o Abastecer desde Depósito LAMDA">✏️ Gestionar Stock</button>
            </div>`;
            groupContent.appendChild(card);
        });
        fragment.appendChild(groupContent);
    } else {
        // Vista de depósito: Agrupar por sector
        const grupos = {};
        
        ingredientes.forEach(ingrediente => {
            const nombreSector = ingrediente.sector_nombre || 'Sin asignar';
            if (!grupos[nombreSector]) {
                grupos[nombreSector] = [];
            }
            grupos[nombreSector].push(ingrediente);
        });

        const gruposArray = Object.entries(grupos).map(([nombreSector, items]) => {
            const letraBackend = items[0] && items[0].sector_letra ? items[0].sector_letra : '';
            return { nombreSector, items, sector_letra: letraBackend };
        });
        
        // Ordenar alfabéticamente priorizando la letra pura del sector (A, B, C...)
        gruposArray.sort((a, b) => {
            const letraA = window.extraerLetraPura(a.items[0] && a.items[0].sector_descripcion) || a.nombreSector;
            const letraB = window.extraerLetraPura(b.items[0] && b.items[0].sector_descripcion) || b.nombreSector;
            return letraA.localeCompare(letraB);
        });

        for (const {nombreSector, items, sector_letra} of gruposArray) {
            const groupHeader = document.createElement('div');
            groupHeader.className = 'sector-group-header';
            
            const nombreLimpio = nombreSector.replace(/'/g, "\\'");
            let displayIzquierda = "";
            let displayCentro = "";
            let isLetter = false;

            // Extraer la letra limpita si está presente en la base de datos
            const desc = items[0] ? items[0].sector_descripcion : '';
            const letraPura = window.extraerLetraPura(desc);

            if (letraPura) {
                displayIzquierda = letraPura;
                displayCentro = nombreSector; // título al medio
                isLetter = true;
            } else {
                displayIzquierda = "";  // vacío si no hay letra
                displayCentro = nombreSector; 
            }

            groupHeader.innerHTML = `
                <div class="sector-header-flex" style="display: flex; justify-content: space-between; align-items: center; width: 100%;">
                    <div class="header-izq" style="font-size: 1.8rem; font-weight: 900; color: #0f172a; min-width: 120px; text-align: left;">
                        ${displayIzquierda}
                    </div>
                    <div class="header-centro" style="font-size: 1.4rem; font-weight: 700; color: #334155; text-align: center; flex: 1; text-transform: uppercase;">
                        ${displayCentro}
                    </div>
                    <div class="header-der" style="min-width: 120px; text-align: right;">
                        <button class="btn-imprimir-cartel" onclick="if(window.imprimirCartelSector) window.imprimirCartelSector('${isLetter ? letraPura : ''}', '${nombreLimpio}')">
                            🖨️ Cartel A4
                        </button>
                    </div>
                </div>`;

            fragment.appendChild(groupHeader);

            const groupContent = document.createElement('div');
            groupContent.className = 'sector-group-content';
            
            items.forEach(ingrediente => {
                const ingredienteIdReal = ingrediente.ingrediente_id || ingrediente.id;
                
                const card = document.createElement('div');
                const isChecked = window.ingredientesAjusteSeleccionados && window.ingredientesAjusteSeleccionados.has(ingredienteIdReal);
                card.className = `tarjeta-ingrediente ${(ingrediente.stock_actual <= 0 && ingrediente.stock_potencial <= 0) ? 'con-stock-cero' : ''} ${isChecked ? 'tarjeta-seleccionada' : ''}`;
                
                const esInsumo = ingrediente.es_insumo === true;
                const labelStock = esInsumo ? 'UNIDADES LIBRES (SUELTO)' : 'KILOS LIBRES (SUELTO)';
                
                card.innerHTML = `
                <div class="tarjeta-cuerpo" style="position: relative; padding: 6px 10px;">
                    <div class="tarjeta-header" style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 2px; padding: 0;">
                        <div style="display: flex; align-items: center; gap: 8px; flex: 1; overflow: hidden;">
                            <input type="checkbox" class="checkbox-ajuste" data-id="${ingredienteIdReal}" onchange="window.toggleSeleccionAjuste(this)" ${isChecked ? "checked" : ""}>
                            <h3 class="tarjeta-titulo" style="margin: 0; font-size: 1rem; text-align: left; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;" title="${ingrediente.nombre_ingrediente || ingrediente.nombre}">${ingrediente.nombre_ingrediente || ingrediente.nombre}</h3>
                            ${esInsumo ? `<span class="badge-insumo" style="background-color: #64748b; color: white; font-size: 0.65rem; font-weight: 700; padding: 2px 6px; border-radius: 4px; margin-left: 6px; flex-shrink: 0; text-transform: uppercase;">📦 Insumo</span>` : ''}
                        </div>
                        <span class="tarjeta-codigo" style="margin: 0 0 0 8px; font-size: 0.8rem; flex-shrink: 0;">${ingrediente.codigo || '-'}</span>
                    </div>
                    ${ingrediente.descripcion ? `<p class="tarjeta-descripcion" title="${ingrediente.descripcion}" style="margin-bottom: 4px; font-size: 0.75rem; line-height: 1.1;">${ingrediente.descripcion}</p>` : `<p class="tarjeta-descripcion" style="display: none;">-</p>`}

                    <div class="tarjeta-stats" style="display: flex; flex-direction: column; gap: 0; margin: 0; padding: 0;">
                        <!-- KILOS/UNIDADES LIBRES: Header y Valor Horizontal -->
                        <div class="stat-item ${ingrediente.stock_actual < 0 ? 'stock-cero' : ''}" style="display: flex; flex-direction: row; flex-wrap: nowrap; justify-content: space-between; align-items: baseline; margin-bottom: 0px; padding: 2px 4px;">
                            <span class="stat-label" style="font-size: 0.70rem; color: #64748b; font-weight: 700; letter-spacing: 0.5px; margin: 0; width: auto !important; flex-shrink: 0; display: inline-block;">${labelStock}</span>
                            <span class="stat-value" style="font-size: 1.4rem; font-weight: 900; color: ${window.obtenerColorStock ? window.obtenerColorStock(ingrediente.stock_actual) : '#3b82f6'}; line-height: 1; margin: 0; width: auto !important; text-align: right; display: inline-block; white-space: nowrap;">
                                ${window.formatearStock ? window.formatearStock(ingrediente.stock_actual) : ingrediente.stock_actual} 
                                <small style="font-size: 0.8rem; font-weight: 600; color: #64748b;">${ingrediente.unidad_medida}</small>
                            </span>
                        </div>
                        
                        <!-- CAJAS CERRADAS (SI APLICA) -->
                        ${parseFloat(ingrediente.stock_bultos || 0) > 0 ? `
                        <div style="display: flex; flex-direction: column; padding: 4px; border-top: 1px dashed #cbd5e1; background: #f8fafc; border-radius: 4px; margin-top: 2px; margin-bottom: 2px;">
                            <div style="display: flex; flex-direction: row; justify-content: space-between; align-items: center; cursor: pointer;" onclick="event.stopPropagation(); const el = this.nextElementSibling; el.style.display = el.style.display === 'none' ? 'block' : 'none';">
                                <span style="font-size: 0.70rem; color: #0284c7; font-weight: 700; display: inline-flex; align-items: center; gap: 4px;">
                                    📦 CAJAS CERRADAS <small style="color: #64748b; font-size: 9px; font-weight: normal;">(ver lotes ▼)</small>
                                </span>
                                <span style="font-size: 1.25rem; font-weight: 900; color: #0284c7; line-height: 1;">
                                    ${parseFloat(ingrediente.stock_bultos)} <small style="font-size: 0.75rem; font-weight: 600; color: #64748b;">cj</small>
                                </span>
                            </div>
                            <div class="lotes-cajas-container" style="display: none; margin-top: 4px; border-top: 1px solid #e2e8f0; padding-top: 4px;">
                                ${(ingrediente.lotes_cajas_cerradas || []).map(l => `
                                    <div style="display: flex; justify-content: space-between; align-items: center; padding: 4px 0; border-bottom: 1px dotted #e2e8f0; font-size: 0.75rem; gap: 4px;">
                                        <span style="font-weight: 600; color: #334155; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 90px;" title="Lote: ${l.lote_id_supabase}">
                                            ${l.lote_id_supabase}
                                        </span>
                                        <div style="display: flex; align-items: center; gap: 4px; flex-shrink: 0;">
                                            <span style="color: #475569; font-weight: 600; background: #f1f5f9; padding: 1px 4px; border-radius: 3px; font-size: 0.7rem; white-space: nowrap;" title="Costo por kilo real">
                                                $${parseFloat(l.costo_kilo || 0).toLocaleString('es-AR', {minimumFractionDigits: 2, maximumFractionDigits: 2})}/kg
                                            </span>
                                            <span style="color: #0369a1; font-weight: bold; background: #e0f2fe; padding: 1px 4px; border-radius: 3px; font-size: 0.7rem;" title="${l.kilos_por_caja} kg por caja">
                                                ${l.cajas_disponibles} cj
                                            </span>
                                            <button onclick="event.stopPropagation(); window.abrirCajaDestinoClick('${l.vinculo_id}', '${ingredienteIdReal}', '${l.lote_id_supabase}', '${l.lote_id_supabase.substring(0, 6)}', false, ${l.cajas_disponibles})" 
                                                    style="background: #10b981; color: white; border: none; padding: 2px 5px; border-radius: 3px; font-size: 0.7rem; font-weight: bold; cursor: pointer; display: inline-flex; align-items: center; gap: 2px; transition: background 0.2s;"
                                                    onmouseover="this.style.background='#059669'"
                                                    onmouseout="this.style.background='#10b981'">
                                                📦 Abrir
                                            </button>
                                        </div>
                                    </div>
                                `).join('')}
                            </div>
                        </div>
                        ` : ''}

                        <!-- STOCK POTENCIAL: Texto descriptivo y numérico forzados en una única línea block -->
                        <div style="display: flex; flex-direction: row; flex-wrap: nowrap; justify-content: space-between; align-items: baseline; padding: 2px 4px; border-top: 1px dashed #cbd5e1;">
                            <span style="font-size: 0.65rem; color: #94a3b8; font-weight: 600; margin: 0; width: auto !important; flex-shrink: 0; display: inline-block;">STOCK POTENCIAL</span>
                            <div style="text-align: right; width: auto !important; display: inline-block; white-space: nowrap;">
                                <span style="font-size: 0.85rem; color: #94a3b8; font-weight: 700;">${window.formatearStock ? window.formatearStock(ingrediente.stock_potencial) : ingrediente.stock_potencial}</span>
                                <span style="font-size: 0.70rem; font-weight: 600; color: #94a3b8;">${ingrediente.unidad_medida}</span>
                            </div>
                        </div>

                        <!-- ✅ VALORIZACIÓN: Costo Patrón y Capitalizado del Ingrediente/Insumo (Comentarios en español) -->
                        ${window.mostrarValoresMonetarios ? `
                        <div style="display: flex; flex-direction: column; padding: 4px; border-top: 1px dashed #cbd5e1; background: #f0fdf4; border-radius: 4px; margin-top: 4px; margin-bottom: 2px;">
                            <div style="display: flex; flex-direction: row; justify-content: space-between; align-items: center; margin-bottom: 2px;">
                                <span style="font-size: 0.65rem; color: #047857; font-weight: 700; letter-spacing: 0.5px;">COSTO PATRÓN</span>
                                <span style="font-size: 0.85rem; font-weight: bold; color: #047857;">
                                    $${parseFloat(ingrediente.costo_patron || 0).toLocaleString('es-AR', {minimumFractionDigits: 2, maximumFractionDigits: 2})}/${ingrediente.unidad_medida === 'Unidad' ? 'u' : 'kg'}
                                </span>
                            </div>
                            <div style="display: flex; flex-direction: row; justify-content: space-between; align-items: center; border-top: 1px dotted #bbf7d0; padding-top: 2px;">
                                <span style="font-size: 0.65rem; color: #065f46; font-weight: 700; letter-spacing: 0.5px;">VALOR CAPITAL</span>
                                <span style="font-size: 1.05rem; font-weight: 900; color: #10b981;">
                                    $${parseFloat(ingrediente.valorizacion_total || 0).toLocaleString('es-AR', {minimumFractionDigits: 2, maximumFractionDigits: 2})}
                                </span>
                            </div>
                        </div>
                        ` : ''}
                    </div>
                </div>
                        </div>
                    </div>
                </div>
                
                <div class="tarjeta-footer">
                                        ${(ingrediente.esMix || ingrediente.tipo_origen === 'Mix') ? `<button class="btn-tarjeta primary" onclick="if(window.gestionarComposicionMix) gestionarComposicionMix(${ingredienteIdReal})">📋 Fórmula</button>` : `<button class="btn-tarjeta primary" style="padding: 8px 12px;" onclick="if(window.gestionarComposicionMix) gestionarComposicionMix(${ingredienteIdReal})" title="Crear Fórmula">➕🧪</button>`}
                    <button class="btn-tarjeta-sector" onclick="if(window.abrirModalSector) abrirModalSector(${ingredienteIdReal}, ${ingrediente.sector_id || 'null'})" title="Cambiar Sector">📍</button>
                    <button class="btn-tarjeta action" onclick="if(window.abrirModalImpresionGeneral) abrirModalImpresionGeneral(${ingredienteIdReal}, '${(ingrediente.nombre_ingrediente || ingrediente.nombre).replace(/'/g, "\\'")}')">🖨️ Etiquetas</button>
                    <button class="btn-tarjeta action" style="background: #0284c7; color: white;" onclick="window.abrirModalDesglose(${ingredienteIdReal})" title="Auditar Stock y Lotes">🔎 Desglose</button>
                    <button class="btn-tarjeta action" style="background: #6d28d9; color: white;" onclick="window.abrirModalSustitucionIngrediente && window.abrirModalSustitucionIngrediente(${ingredienteIdReal})" title="Ver en qué mixes/recetas participa y reemplazar por otro">⇄ Uso</button>
                    <button class="btn-tarjeta adjust" onclick="if(window.editarIngrediente) editarIngrediente(${ingredienteIdReal})" title="Editar Detalles y Stock Restante">✏️ Editar</button>
                </div>`;
                groupContent.appendChild(card);
            });
            fragment.appendChild(groupContent);
        }
    }

    container.appendChild(fragment);
}

// Función para crear un nuevo ingrediente
async function crearIngrediente(datos) {
    try {
        const response = await fetch('/api/produccion/ingredientes', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json'
            },
            body: JSON.stringify(datos)
        });

        if (!response.ok) {
            const errorData = await response.json();
            if (errorData.error === 'El ingrediente ya existe') {
                mostrarMensaje('El ingrediente ya existe', 'error');
                return;
            }
            throw new Error(errorData.error || 'Error al crear el ingrediente');
        }

        const nuevoIngrediente = await response.json();
        await cargarIngredientes();
        mostrarMensaje('Ingrediente creado exitosamente', 'exito');

        // Mostrar botón de impresión después de crear
        document.getElementById('codigo').value = nuevoIngrediente.codigo;
        actualizarBotonImpresion();
    } catch (error) {
        console.error('Error:', error);
        mostrarMensaje(error.message || 'No se pudo crear el ingrediente');
    }
}

// Función para actualizar un ingrediente
async function actualizarIngrediente(id, datos) {
    try {
        if (vistaActual.startsWith('usuario-')) {
            throw new Error('Operación bloqueada: no se puede editar el padrón del Depósito Central desde la solapa de un colaborador.');
        }
        guardarEstadoFiltros();
        const response = await fetch(`/api/produccion/ingredientes/${id}`, {
            method: 'PUT',
            headers: {
                'Content-Type': 'application/json',
                'X-Lamda-Vista': vistaActual
            },
            body: JSON.stringify(datos)
        });

        if (!response.ok) {
            const errorData = await response.json();
            throw new Error(errorData.error || 'Error al actualizar el ingrediente');
        }

        await recargarDatosMantenendoFiltros();
        mostrarMensaje('Ingrediente actualizado exitosamente', 'exito');
        cerrarModal();
        restaurarEstadoFiltros();
    } catch (error) {
        console.error('Error:', error);
        mostrarMensaje(error.message || 'No se pudo actualizar el ingrediente');
    }
}

// Función para eliminar un ingrediente
async function eliminarIngrediente(id) {
    if (!confirm('¿Estás seguro de que quieres eliminar este ingrediente?')) {
        return;
    }

    try {
        guardarEstadoFiltros();
        const response = await fetch(`/api/produccion/ingredientes/${id}`, {
            method: 'DELETE'
        });

        if (!response.ok) {
            const errorData = await response.json();
            throw new Error(errorData.error || 'Error al eliminar el ingrediente');
        }

        await recargarDatosMantenendoFiltros();
        mostrarMensaje('Ingrediente eliminado exitosamente', 'exito');
        restaurarEstadoFiltros();
    } catch (error) {
        console.error('Error:', error);
        mostrarMensaje(error.message || 'No se pudo eliminar el ingrediente');
    }
}

// Función para editar un ingrediente
async function editarIngrediente(id) {
    if (vistaActual.startsWith('usuario-')) {
        const uid = parseInt(vistaActual.replace('usuario-', ''), 10);
        return abrirModalGestionStockDomiciliario(uid, id, 'ajustar');
    }
    try {
        const response = await fetch(`/api/produccion/ingredientes/${id}`);
        if (!response.ok) {
            const errorData = await response.json();
            throw new Error(errorData.error || 'Error al obtener el ingrediente');
        }

        const ingrediente = await response.json();
        ingredienteEditando = ingrediente;

        // Llenar el formulario con los datos del ingrediente
        document.getElementById('ingrediente-id').value = ingrediente.id;
        document.getElementById('codigo').value = ingrediente.codigo || '';
        document.getElementById('nombre').value = ingrediente.nombre;
        document.getElementById('unidad-medida').value = ingrediente.unidad_medida;
        const checkInsumo = document.getElementById('es-insumo');
        if (checkInsumo) {
            checkInsumo.checked = !!ingrediente.es_insumo;
        }
        // Soporte para Combobox de categorías
        const catInput = document.getElementById('categoria-input');
        const catId = document.getElementById('categoria-id');
        if (catInput && catId) {
            catInput.value = ingrediente.categoria_nombre || ingrediente.categoria || '';
            catId.value = ingrediente.categoria_id || '';
            const btnEdit = document.getElementById('btn-edit-categoria');
            if (btnEdit && catId.value) btnEdit.style.display = 'block';
        }
        document.getElementById('stock').value = ingrediente.stock_actual;
        document.getElementById('descripcion').value = ingrediente.descripcion || '';

        // Cargar sector si existe
        const selectorSector = document.getElementById('sector');
        if (selectorSector) {
            selectorSector.value = ingrediente.sector_id || '';
        }

        // Mostrar botón de trazabilidad cruzada
        const btnTrazabilidad = document.getElementById('btn-trazabilidad');
        if (btnTrazabilidad) {
            btnTrazabilidad.style.display = 'block';
        }

        abrirModal('Editar Ingrediente / Insumo');
        actualizarBotonImpresion();
    } catch (error) {
        console.error('Error:', error);
        mostrarMensaje(error.message || 'No se pudo cargar el ingrediente para editar');
    }
}

// Función para imprimir etiqueta
async function imprimirEtiqueta(ingrediente) {
    try {
        const payload = {
            nombre: ingrediente.nombre,
            codigo: ingrediente.codigo,
            sector: ingrediente.sector || '', // Enviar la letra del sector procesada
            cantidad: 1
        };

        // Intentar primero por el endpoint local de producción (puerto 3002) y fallback a puerto 3000
        let response = await fetch('/api/produccion/ingredientes/imprimir-etiqueta', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
        }).catch(() => null);

        if (!response || !response.ok) {
            response = await fetch('http://localhost:3000/api/etiquetas/ingrediente', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload)
            });
        }

        if (!response.ok) {
            const errData = await response.json().catch(() => ({}));
            throw new Error(errData.error || errData.details || 'Error al imprimir etiqueta');
        }

        mostrarMensaje('Etiqueta enviada a imprimir', 'exito');
    } catch (error) {
        console.error('Error:', error);
        mostrarMensaje(error.message || 'No se pudo imprimir la etiqueta', 'error');
    }
}

// ✅ IMPLEMENTACIÓN DE ACCESO DIRECTO PARA IMPRESIÓN (UI PRINCIPAL Y MÓDULOS PERSONALES)
window.abrirModalImpresionGeneral = async function(ingredienteId) {
    try {
        const idBuscado = Number(ingredienteId);
        let ingrediente = (Array.isArray(ingredientesOriginales) ? ingredientesOriginales : []).find(
            ing => Number(ing.id) === idBuscado || Number(ing.id_ingrediente) === idBuscado || Number(ing.ingrediente_id) === idBuscado
        );

        if (!ingrediente && Array.isArray(window.ingredientesUsuarioActual)) {
            ingrediente = window.ingredientesUsuarioActual.find(
                ing => Number(ing.ingrediente_id) === idBuscado || Number(ing.id) === idBuscado || Number(ing.id_ingrediente) === idBuscado
            );
        }

        // Fallback a la API si no se encontró en memoria o le faltan datos de sector/código
        if (!ingrediente || !ingrediente.codigo || ingrediente.sector_letra === undefined) {
            try {
                const resp = await fetch(`${API_URL}/ingredientes/${idBuscado}`);
                if (resp.ok) {
                    const dataApi = await resp.json();
                    ingrediente = { ...(ingrediente || {}), ...dataApi };
                }
            } catch (e) {
                console.warn('No se pudo consultar ingrediente por API en abrirModalImpresionGeneral:', e);
            }
        }

        if (!ingrediente) throw new Error('No se encontraron los datos del ingrediente.');

        const codigo = ingrediente.codigo || String(idBuscado);
        const nombre = ingrediente.nombre_ingrediente || ingrediente.nombre || 'Ingrediente';
        // El dato puro ya viene procesado estructuralmente desde el backend a través de la relación de tablas.
        // Solo conservamos el carácter aislado antes del guión para no romper el layout de Zebra
        const sectorLetraCompleta = ingrediente.sector_letra || '';
        const sectorLetra = sectorLetraCompleta.split('-')[0].trim();

        await imprimirEtiqueta({ codigo, nombre, sector: sectorLetra });

    } catch (error) {
        console.error('Error al intentar imprimir directo:', error);
        mostrarMensaje(error.message || 'Error en la orden de impresión rápida.', 'error');
    }
};

// Función para actualizar visibilidad del botón de impresión
function actualizarBotonImpresion() {
    const btnImprimir = document.getElementById('btn-imprimir');
    const codigo = document.getElementById('codigo').value;

    if (btnImprimir) {
        btnImprimir.style.display = codigo ? 'block' : 'none';
    }
}

// Event Listeners

// Lógica del Combobox extraída a modalIngrediente.js
// ==========================================
// GESTIÓN CENTRALIZADA DE CATEGORÍAS
// ==========================================

function abrirModalCategorias() {
    document.getElementById('modal-gestionar-categorias').style.display = 'block';
    renderizarTablaCategorias();
    
    // Buscador
    const buscador = document.getElementById('buscador-categorias-modal');
    if (buscador) {
        buscador.value = '';
        buscador.addEventListener('input', (e) => {
            renderizarTablaCategorias(e.target.value.toLowerCase());
        });
    }
}

function renderizarTablaCategorias(filtro = '') {
    const tbody = document.getElementById('tabla-categorias-body');
    if (!tbody) return;
    tbody.innerHTML = '';
    
    let categoriasAMostrar = getCategoriasCatalogo();
    if (filtro) {
        categoriasAMostrar = categoriasAMostrar.filter(c => c.nombre.toLowerCase().includes(filtro));
    }
    
    if (categoriasAMostrar.length === 0) {
        tbody.innerHTML = '<tr><td colspan="4" style="text-align:center; padding:20px;">No se encontraron categorías</td></tr>';
        return;
    }
    
    categoriasAMostrar.forEach(cat => {
        const tr = document.createElement('tr');
        tr.style.borderBottom = '1px solid #e2e8f0';
        tr.innerHTML = `
            <td style="padding: 10px; color: #64748b; font-size: 0.9em;">#${cat.id}</td>
            <td style="padding: 10px; font-weight: bold; color: #334155;">${cat.nombre}</td>
            <td style="padding: 10px; color: #475569; font-size: 0.9em;">${cat.descripcion || '-'}</td>
            <td style="padding: 10px; text-align: center;">
                <button onclick="editarCategoriaDesdeModal(${cat.id})" style="background: none; border: none; cursor: pointer; color: #3b82f6; margin-right: 10px;" title="Editar">✏️</button>
                <button onclick="borrarCategoria(${cat.id})" style="background: none; border: none; cursor: pointer; color: #ef4444;" title="Eliminar">🗑️</button>
            </td>
        `;
        tbody.appendChild(tr);
    });
}

function editarCategoriaDesdeModal(id) {
    const cat = getCategoriasCatalogo().find(c => c.id == id);
    if (!cat) return;
    
    window.currentEditCategoryId = id;
    abrirSubFormularioCategoria(cat.nombre, true);
}

async function borrarCategoria(id) {
    // Usamos el SweetAlert o un confirm
    const confirmacion = confirm('¿Estás seguro de eliminar esta categoría? Si está en uso por ingredientes, la operación será rechazada.');
    if (!confirmacion) return;
    
    try {
        const response = await fetch(`/api/produccion/categorias/${id}`, { method: 'DELETE' });
        if (!response.ok) {
            const errorData = await response.json();
            throw new Error(errorData.error || 'Error al eliminar la categoría');
        }
        
        mostrarMensaje('Categoría eliminada exitosamente', 'exito');
        await cargarCategorias();
        renderizarTablaCategorias();
        
    } catch (error) {
        mostrarMensaje(error.message, 'error');
    }
}
document.addEventListener('DOMContentLoaded', async () => {
    // Inicializar modales exclusivos de Stock Domiciliario de Colaboradores
    inicializarModalesStockDomiciliario(async (uid) => {
        await cargarIngredientes(uid);
        if (typeof window.inicializarSectoresPanel === 'function') {
            await window.inicializarSectoresPanel(uid);
        }
    });

    // Inyectar modal dinámicamente
    const contenedor = document.getElementById('contenedor-modal-ingrediente');
    if (contenedor) {
        contenedor.innerHTML = modalIngredienteHTML;
        await inicializarModalIngrediente(async () => {
            // Callback exitoso
            mostrarMensaje('Ingrediente guardado exitosamente', 'exito');
            await recargarDatosMantenendoFiltros();
        });
    }


    // Configurar botón de impresión
    const btnImprimir = document.getElementById('btn-imprimir');
    if (btnImprimir) {
        btnImprimir.addEventListener('click', () => {
            const codigo = document.getElementById('codigo').value;
            const nombre = document.getElementById('nombre').value;
            const sectorId = document.getElementById('sector').value;

            // Lógica de extracción de letra AISLADA (réplica estricta de GuardadoIngredientes)
            let sectorLetra = '';

            const listaSectores = getSectoresDisponibles();
            if (sectorId && listaSectores.length > 0) {
                const sectorObj = listaSectores.find(s => s.id == sectorId);
                if (sectorObj) {
                    if (sectorObj.descripcion) {
                        const match = sectorObj.descripcion.match(/"([^"]+)"/);
                        if (match && match[1]) {
                            sectorLetra = match[1].toUpperCase();
                        }
                    }
                    if (!sectorLetra && sectorObj.nombre) {
                        const matchNombre = sectorObj.nombre.match(/Sector\s*["']?([A-Z0-9]{1,2})["']?/i);
                        if (matchNombre && matchNombre[1]) {
                            sectorLetra = matchNombre[1].toUpperCase();
                        } else {
                            const clean = sectorObj.nombre.replace(/Sector\s*/i, '').replace(/["']/g, '').trim();
                            if (clean.length <= 2) {
                                sectorLetra = clean.toUpperCase();
                            }
                        }
                    }
                }
            }

            if (codigo && nombre) {
                imprimirEtiqueta({ codigo, nombre, sector: sectorLetra });
            }
        });
    }

    //Filtro por nombre -Mari
    document.getElementById('filtro-nombre').addEventListener('input', () => {
        actualizarTablaFiltrada();
    });

    // ✅ VALORIZACIÓN: Inicializar switch y estado desde localStorage (Comentarios en español)
    const switchValores = document.getElementById('switch-valores-monetarios');
    window.mostrarValoresMonetarios = localStorage.getItem('mostrarValoresMonetarios') === 'true';
    if (switchValores) {
        switchValores.checked = window.mostrarValoresMonetarios;
        switchValores.addEventListener('change', (e) => {
            window.mostrarValoresMonetarios = e.target.checked;
            localStorage.setItem('mostrarValoresMonetarios', window.mostrarValoresMonetarios);
            
            // Refrescar la solapa actual del operario o la grilla general sin perder el contexto visual (Comentarios en español)
            if (vistaActual.startsWith('usuario-')) {
                const usuarioId = vistaActual.split('-')[1];
                cargarIngredientes(usuarioId);
            } else {
                actualizarTablaFiltrada();
            }
        });
    }

    // Cargar sectores disponibles al inicializar
    await cargarSectores();
    sectoresDisponibles = getSectoresDisponibles();

    // Cargar ingredientes al iniciar
    await cargarIngredientes();

    // Deep-link desde Radar de Costos (?ingrediente_id=...&buscar=...)
    try {
        const paramsUrl = new URLSearchParams(window.location.search);
        const buscarParam = (paramsUrl.get('buscar') || '').trim();
        const ingIdParam = Number(paramsUrl.get('ingrediente_id') || 0);
        const filtroEl = document.getElementById('filtro-nombre');
        if (buscarParam && filtroEl) {
            filtroEl.value = buscarParam;
            actualizarTablaFiltrada();
        }
        if (ingIdParam > 0 && typeof editarIngrediente === 'function') {
            await editarIngrediente(ingIdParam);
        }
    } catch (errDeepLink) {
        console.warn('⚠️ [DeepLink Ingredientes] Error al procesar URL:', errDeepLink);
    }

    // Botón para abrir modal de nuevo ingrediente
    document.getElementById('btn-nuevo-ingrediente').addEventListener('click', () => {
        abrirModalNuevoIngrediente();
    });

    // Hacer los modales arrastrables
    const modales = document.querySelectorAll('.modal-content');
    modales.forEach(modal => {
        let pos1 = 0, pos2 = 0, pos3 = 0, pos4 = 0;
        const header = modal.querySelector('.modal-header');

        if (header) {
            header.onmousedown = dragMouseDown;
        }

        function dragMouseDown(e) {
            e.preventDefault();
            
            // Si el modal está centrado via transform (nuestra config default), 
            // cambiar eso a top/left exacto absoluto ANTES de arrastrar para que NO HAGA UN SALTO (-50% transform elimina la estetica).
            if (modal.style.position !== 'absolute' || modal.style.transform === 'translate(-50%, -50%)') {
                const rect = modal.getBoundingClientRect();
                modal.style.position = 'absolute';
                modal.style.margin = '0';
                modal.style.transform = 'none'; // Aquí la clave: al desactivarlo, top/left asumen control total de la fisica
                // Asignamos la ubicacion exacta que tenia en pantalla visualmente gracias a getBoundingClientRect:
                modal.style.top = rect.top + 'px';
                modal.style.left = rect.left + 'px';
            }
            
            // Obtener la posición del cursor al inicio
            pos3 = e.clientX;
            pos4 = e.clientY;
            document.onmouseup = closeDragElement;
            document.onmousemove = elementDrag;
        }

        function elementDrag(e) {
            e.preventDefault();
            // Calcular la nueva posición via diferencia
            pos1 = pos3 - e.clientX;
            pos2 = pos4 - e.clientY;
            pos3 = e.clientX;
            pos4 = e.clientY;
            
            // Establecer la nueva posición. Usamos offsetTop porque acabamos de volverlo puramente absoluto en el mousedown.
            let nextTop = modal.offsetTop - pos2;
            let nextLeft = modal.offsetLeft - pos1;
            
            // Prevenir pérdida del modal fuera de la pantalla (Left o Top negativos)
            if (nextTop < 0) nextTop = 0;
            if (nextLeft < 0) nextLeft = 0;
            
            modal.style.top = nextTop + "px";
            modal.style.left = nextLeft + "px";
        }

        function closeDragElement() {
            document.onmouseup = null;
            document.onmousemove = null;
        }
    });

    // Configurar cerrado de modales
    const modalesConfig = [
        { id: 'modal-ingrediente', closeHandler: cerrarModal }
        // modal-mix purgado de aquí, su ciclo de vida y eventos de cierre los maneja exclusivamente mix.js
    ];

    modalesConfig.forEach(({ id, closeHandler }) => {
        const modal = document.getElementById(id);
        const closeBtn = modal.querySelector('.close-modal');

        // Botón de cerrar
        closeBtn.addEventListener('click', () => closeHandler(modal));

        // Cerrar al hacer clic fuera
        window.addEventListener('click', (e) => {
            if (e.target === modal) {
                closeHandler(modal);
            }
        });
    });

    // Manejar envío del formulario - REMOVIDO
    // (Esta lógica ahora la gestiona de forma centralizada y segura el componente modalIngrediente.js)
});

// Función para eliminar la composición de un mix
async function eliminarComposicionMix(id) {
    if (!confirm('¿Está seguro de eliminar la composición de este mix? Esta acción no se puede deshacer.')) {
        return;
    }

    try {
        guardarEstadoFiltros();

        // Usar el nuevo endpoint que elimina toda la composición y actualiza receta_base_kg
        const response = await fetch(`/api/produccion/ingredientes/${id}/composicion`, {
            method: 'DELETE'
        });

        if (!response.ok) {
            const error = await response.json();
            throw new Error(error.error || 'Error al eliminar la composición');
        }

        // Recargar la tabla manteniendo filtros
        await recargarDatosMantenendoFiltros();
        mostrarMensaje('Composición eliminada exitosamente', 'exito');
        restaurarEstadoFiltros();
    } catch (error) {
        console.error('Error:', error);
        mostrarMensaje(error.message || 'No se pudo eliminar la composición');
    }
}

async function abrirTrazabilidadDesdeFicha() {
    const id = document.getElementById('ingrediente-id').value;
    if (!id) {
        mostrarMensaje('Debe seleccionar un ingrediente válido', 'error');
        return;
    }
    
    try {
        const nombreIng = document.getElementById('nombre').value;
        document.getElementById('trazabilidad-nombre-ingrediente').textContent = nombreIng;
        const tbody = document.getElementById('trazabilidad-tabla-body');
        tbody.innerHTML = '<tr><td colspan="4" style="text-align: center; padding: 20px;">Cargando vinculaciones...</td></tr>';
        
        const modal = document.getElementById('modal-trazabilidad');
        modal.style.display = 'block';
        
        const response = await fetch(`/api/produccion/ingredientes/${id}/trazabilidad`);
        if (!response.ok) {
            throw new Error('Error al cargar la trazabilidad');
        }
        
        const data = await response.json();
        tbody.innerHTML = '';
        
        if (!data.vinculos || data.vinculos.length === 0) {
            tbody.innerHTML = '<tr><td colspan="4" style="text-align: center; padding: 20px; color: #64748b; font-style: italic;">Este ingrediente no participa de ninguna receta o artículo en el sistema.</td></tr>';
            return;
        }
        
        data.vinculos.forEach(vinculo => {
            const tr = document.createElement('tr');
            tr.style.borderBottom = '1px solid #e2e8f0';
            
            const artNombre = vinculo.articulo_nombre || `<span style="color: #94a3b8; font-style: italic;">Sin nombre en sistema</span>`;
            
            let bunkerIdent = '';
            if (vinculo.bunker_descripcion_generada || vinculo.bunker_descripcion) {
                bunkerIdent = vinculo.bunker_descripcion_generada || vinculo.bunker_descripcion;
            } else {
                bunkerIdent = `<span style="color: #d97706; background-color: #fef3c7; padding: 2px 8px; border-radius: 4px; font-size: 0.8rem; font-weight: 600;">Sin homólogo</span>`;
            }
            
            const cantidadTotalVal = parseFloat(vinculo.cantidad_total_ingrediente);
            const cantidadTotalFormatted = isNaN(cantidadTotalVal) ? vinculo.cantidad_total_ingrediente : cantidadTotalVal.toFixed(3);
            const implicancia = `<strong>${cantidadTotalFormatted}</strong> <span style="color: #64748b; font-size: 0.85em;">${vinculo.unidad_medida}</span>`;
            
            const esDirecto = parseInt(vinculo.nivel_minimo) === 1;
            const badgeVinculo = esDirecto 
                ? `<span style="color: #16a34a; background-color: #dcfce7; padding: 4px 10px; border-radius: 9999px; font-size: 0.75rem; font-weight: 600; text-transform: uppercase;">Directo</span>`
                : `<span style="color: #2563eb; background-color: #dbeafe; padding: 4px 10px; border-radius: 9999px; font-size: 0.75rem; font-weight: 600; text-transform: uppercase;">Indirecto (Nivel ${vinculo.nivel_minimo})</span>`;
            
            tr.innerHTML = `
                <td style="padding: 12px 16px; font-weight: 500; color: #1e293b;">
                    ${artNombre}
                    <small style="color: #64748b; font-family: monospace; display: block; font-size: 0.75rem; margin-top: 2px;">Cód: ${vinculo.articulo_numero}</small>
                </td>
                <td style="padding: 12px 16px; color: #334155; font-weight: 500;">${bunkerIdent}</td>
                <td style="padding: 12px 16px; text-align: right; color: #0f172a;">${implicancia}</td>
                <td style="padding: 12px 16px; text-align: center;">${badgeVinculo}</td>
            `;
            tbody.appendChild(tr);
        });
        
    } catch (error) {
        console.error('Error fetching trazabilidad:', error);
        mostrarMensaje('Error al obtener trazabilidad: ' + error.message, 'error');
        document.getElementById('modal-trazabilidad').style.display = 'none';
    }
}

// Hacer funciones disponibles globalmente
window.editarIngrediente = editarIngrediente;
window.eliminarIngrediente = eliminarIngrediente;
window.gestionarComposicionMix = gestionarComposicionMix;
window.eliminarComposicionMix = eliminarComposicionMix;
window.cargarIngredientes = cargarIngredientes;
window.abrirModalGestionStockDomiciliario = abrirModalGestionStockDomiciliario;
window.abrirModalKardexDomiciliario = abrirModalKardexDomiciliario;
window.abrirModalAsignarIngredienteColaborador = abrirModalAsignarIngredienteColaborador;
window.toggleVinculo = toggleVinculo;
window.abrirTrazabilidadDesdeFicha = abrirTrazabilidadDesdeFicha;
window.cargarSectores = async () => {
    await cargarSectores();
    sectoresDisponibles = getSectoresDisponibles();
};

// Exponer funciones de Categorías al scope global
window.abrirModalCategorias = abrirModalCategorias;
window.abrirSubFormularioCategoria = abrirSubFormularioCategoria;
window.editarCategoriaDesdeModal = editarCategoriaDesdeModal;
window.borrarCategoria = borrarCategoria;

// GESTIÓN ACTIVA DE APERTURA DE CAJAS
window.abrirCajaDestinoClick = async function(vinculoId, destinoId, loteId, idCorto, esDesdeDesglose = false, cantidadDisponible = 1) {
    let cantidadA_Abrir = 1;

    if (cantidadDisponible > 1) {
        const { value: inputCant } = await Swal.fire({
            title: '¿Cuántas cajas deseas abrir?',
            text: `Hay ${cantidadDisponible} cajas cerradas disponibles para este lote (${idCorto}). Se restarán las cajas seleccionadas y se ingresará el equivalente en Kilos Libres al stock de fábrica.`,
            input: 'number',
            inputLabel: 'Cantidad de cajas',
            inputValue: 1,
            inputAttributes: {
                min: 1,
                max: cantidadDisponible,
                step: 1
            },
            showCancelButton: true,
            confirmButtonColor: '#10b981',
            cancelButtonColor: '#64748b',
            confirmButtonText: 'Abrir cajas',
            cancelButtonText: 'Cancelar',
            inputValidator: (value) => {
                if (!value || isNaN(value) || parseInt(value) < 1 || parseInt(value) > cantidadDisponible) {
                    return `Por favor, ingresa un número entre 1 y ${cantidadDisponible}`;
                }
            }
        });

        if (!inputCant) return;
        cantidadA_Abrir = parseInt(inputCant);
    } else {
        const confirm = await Swal.fire({
            title: '¿Abrir caja de ingrediente?',
            text: `Se restará 1 caja del stock cerrado de Ingredientes y se ingresará el equivalente en Kilos Libres al stock de fábrica para el lote ${idCorto}.`,
            icon: 'question',
            showCancelButton: true,
            confirmButtonColor: '#10b981',
            cancelButtonColor: '#64748b',
            confirmButtonText: 'Sí, abrir caja',
            cancelButtonText: 'Cancelar'
        });

        if (!confirm.isConfirmed) return;
    }

    Swal.fire({ 
        title: 'Procesando Apertura...', 
        allowOutsideClick: false, 
        didOpen: () => Swal.showLoading() 
    });

    try {
        const res = await fetch('http://localhost:3005/api/logistica/bunker/lotes_vinculos/abrir_caja', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ vinculo_id: vinculoId, destino_id: destinoId, cantidad: cantidadA_Abrir })
        });
        const result = await res.json();
        
        if (res.ok && result.success) {
            await Swal.fire('Caja Abierta', `Se ha transferido ${cantidadA_Abrir} caja(s) a stock de kilos libres de fábrica.`, 'success');
            
            // Recargar la grilla manteniendo los filtros activos
            guardarEstadoFiltros();
            await recargarDatosMantenendoFiltros();
            restaurarEstadoFiltros();

            if (esDesdeDesglose) {
                // Sincronizar el modal de desglose en vivo con el estado recargado
                window.abrirModalDesglose(destinoId);
            }
        } else {
            throw new Error(result.error || 'Error al procesar apertura');
        }
    } catch(e) {
        console.error('[VIGÍA FRONTEND] -> ERROR APERTURA:', e);
        Swal.fire('Error', e.message || 'Error de conexión', 'error');
    }
};

// Funciones para gestionar el modal de mix
function gestionarComposicionMix(id) {
    if (vistaActual.startsWith('usuario-')) {
        Swal.fire('Vista de Colaborador', 'Las fórmulas maestras solo pueden editarse desde la solapa general "📦 Depósito".', 'info');
        return;
    }
    const modalMix = document.getElementById('modal-mix');
    modalMix.style.display = 'block';

    // Llamar a la función de mix.js para cargar la composición
    window.abrirEdicionMix(id);
}


//Funcion para gestionar la apertura reiterada de ventanas - Mari
// Objeto para guardar referencias a las ventanas abiertas
const ventanasAbiertas = {};



// Función general para abrir o reutilizar ventanas
function abrirVentana(url, nombreVentana) {
    if (ventanasAbiertas[nombreVentana] && !ventanasAbiertas[nombreVentana].closed) {
        // Si ya está abierta y no fue cerrada, simplemente la enfocamos
        ventanasAbiertas[nombreVentana].focus();
    } else {
        // Si no existe o fue cerrada, la abrimos y guardamos la referencia
        ventanasAbiertas[nombreVentana] = window.open(url, nombreVentana);
    }
}
//Hago global la funcion abrirVentana 
window.abrirVentana = abrirVentana;

// ==========================================
// FUNCIÓN GLOBAL: ABRIR MODAL DE AJUSTE (INYECTADA)
// ==========================================
window.abrirModalAjusteDesdeTabla = async function (dummy, nombreIngrediente, stockActual, ingredienteIdReal) {

    let usuarioId = null;

    if (vistaActual.startsWith('usuario-')) {
        usuarioId = parseInt(vistaActual.replace('usuario-', ''));
    } else {
        const sectorActivo = document.querySelector('.sector-item.activo[data-usuario-id]');
        if (sectorActivo) {
            usuarioId = parseInt(sectorActivo.dataset.usuarioId);
        }
    }

    if (!usuarioId) {
        alert('❌ Error: No se pudo detectar el usuario activo.');
        return;
    }

    // 🔧 NUEVO ENFOQUE: Usar data-attributes en el modal en lugar de selector global
    const modalAjuste = document.getElementById('modalAjusteKilos');
    if (modalAjuste) {
        modalAjuste.dataset.usuarioActivo = usuarioId;
        modalAjuste.dataset.origenContexto = 'vista_stock_personal';
    }

    // 🔧 MANTENER COMPATIBILIDAD: Crear selector solo si no existe (para no romper código existente)
    let selectorFiltro = document.getElementById('filtro-usuario');
    if (!selectorFiltro) {
        selectorFiltro = document.createElement('select');
        selectorFiltro.id = 'filtro-usuario';
        selectorFiltro.style.display = 'none';
        selectorFiltro.dataset.origen = 'ingredientes-vista'; // Marcar origen
        document.body.appendChild(selectorFiltro);
    }

    // Solo actualizar si el selector es de esta vista
    if (selectorFiltro.dataset.origen === 'ingredientes-vista' || !selectorFiltro.dataset.origen) {
        let optionExistente = Array.from(selectorFiltro.options).find(opt => opt.value === usuarioId.toString());

        if (!optionExistente) {
            selectorFiltro.innerHTML = '';
            const option = document.createElement('option');
            option.value = usuarioId;
            option.textContent = usuarioId;
            option.selected = true;
            selectorFiltro.appendChild(option);
        } else {
            optionExistente.selected = true;
        }
        selectorFiltro.value = usuarioId;
    }

    if (typeof window.abrirModalAjusteRapido === 'function') {
        window.abrirModalAjusteRapido(ingredienteIdReal, nombreIngrediente, stockActual, null);

        const actualizarOriginal = window.actualizarResumenIngredientes;
        window.actualizarResumenIngredientes = async function () {
            await cargarIngredientes(usuarioId);
            window.actualizarResumenIngredientes = actualizarOriginal;
        };
    } else {
        console.error('❌ window.abrirModalAjusteRapido no está definida.');
        alert('❌ Error: El módulo de ajustes no está cargado correctamente. Recarga la página con Ctrl+F5.');
    }
};

// ==========================================
// FUNCIÓN GLOBAL: TRASLADO MANTENIMIENTO
// ==========================================
window.iniciarTrasladoIngrediente = async function(ingredienteId, nombreIngredienteRaw) {
    const nombre = nombreIngredienteRaw.replace(/\'/g, "'").replace(/'/g, "\'");
    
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
        title: 'Mover Kilos a Cuarentena',
        icon: 'warning',
        html:
            '<p style="margin-bottom: 15px;">¿Cuántos <b>KILOS (⚖️)</b> de <span style="color: #d33;">['+nombre+']</span> declarará en cuarentena?</p>' +
            '<input id="swal-ing-cantidad" type="number" step="0.001" min="0.001" class="swal2-input" placeholder="Cantidad (Kg)" value="">' +
            '<select id="swal-ing-responsable" class="swal2-select" style="display: flex;">' +
            '    <option value="" disabled selected>Seleccione el Responsable...</option>' +
            operariosValidos.map(op => `    <option value="${op.id}">${op.nombre}</option>`).join('') +
            '    <option value="-1">SISTEMA</option>' +
            '</select>' +
            '<input id="swal-ing-motivo" type="text" class="swal2-input" placeholder="Motivo de la cuarentena (Opcional)">',
        focusConfirm: false,
        showCancelButton: true,
        confirmButtonText: 'Trasladar a Mantenimiento',
        cancelButtonText: 'Cancelar',
        didOpen: () => {
            document.getElementById('swal-ing-cantidad').focus();
        },
        preConfirm: () => {
            const cantidad = document.getElementById('swal-ing-cantidad').value;
            const responsable = document.getElementById('swal-ing-responsable').value;
            const motivo = document.getElementById('swal-ing-motivo').value;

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
            const res = await fetch('/api/produccion/mantenimiento/traslado-ingredientes', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ 
                    ingrediente_id: ingredienteId, 
                    cantidad: formValues.cantidad, 
                    motivo: formValues.motivo,
                    responsable: formValues.responsable
                })
            });
            const data = await res.json();
            if (data.success) {
                Swal.fire('¡Éxito!', 'Traslado del granel exitoso.', 'success');
                if (window.cargarIngredientes) {
                    window.cargarIngredientes();
                }
            } else {
                Swal.fire('Error', data.error || 'Falló el traslado', 'error');
            }
        } catch (error) {
            console.error(error);
            Swal.fire('Error', 'Error técnico al comunicar con el servidor', 'error');
        }
    }
};

// ============================================
// FUNCIONES UI DE SECTOR
// ============================================
window.abrirModalSector = async function(ingredienteId, sectorActualId) {
    if (vistaActual.startsWith('usuario-')) {
        Swal.fire('Vista de Colaborador', 'Los sectores físicos pertenecen exclusivamente al Depósito Central LAMDA.', 'info');
        return;
    }
    if (typeof sectoresDisponibles === 'undefined' || sectoresDisponibles.length === 0) {
        Swal.fire('Error', 'No hay sectores cargados. Por favor refresque la página.', 'error');
        return;
    }

    let sectorActualNombre = "Sin asignar";
    if (sectorActualId) {
        const sectorObj = sectoresDisponibles.find(s => s.id == sectorActualId);
        if (sectorObj) sectorActualNombre = sectorObj.nombre;
    }

    let html = `<div style="margin-bottom: 15px; font-weight: bold; color: #555;">Sector actual: <span style="color: #333;">${sectorActualNombre}</span></div>`;
    html += '<select id="swal-sectores" class="swal2-select" style="max-width: 100%;">';
    html += '<option value="">Sin asignar</option>';
    sectoresDisponibles.forEach(s => {
        let sel = s.id == sectorActualId ? 'selected' : '';
        html += `<option value="${s.id}" ${sel}>${s.nombre}${s.descripcion ? ' (' + s.descripcion + ')' : ''}</option>`;
    });
    html += '</select>';

    const res = await Swal.fire({
        title: 'Reasignar Sector',
        html: html,
        showCancelButton: true,
        confirmButtonText: 'Guardar',
        cancelButtonText: 'Cancelar',
        preConfirm: async () => {
            const val = document.getElementById('swal-sectores').value;
            Swal.showLoading();
            try {
                let r = await fetch(`/api/produccion/ingredientes/${ingredienteId}`, {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ sector_id: val || null })
                });
                
                if (!r.ok) {
                    const data = await r.json();
                    throw new Error(data.error || 'Error al guardar sector');
                }
                return true;
            } catch (err) {
                Swal.showValidationMessage(err.message);
                return false;
            }
        }
    });

    if (res.isConfirmed) {
        Swal.fire({
            icon: 'success',
            title: 'Sector actualizado',
            toast: true,
            position: 'top-end',
            showConfirmButton: false,
            timer: 2000
        });
        if (window.actualizarTablaFiltrada) {
            await window.cargarSectores(); // Reload sectors just in case
            await window.cargarIngredientes(); // Need full reload to catch sector_id and object relations mapping
        }
    }
};


// ==========================================
// MÓDULO DE AJUSTE PUNTUAL DE STOCK FÍSICO
// ==========================================

window.modoAjusteActivo = false;
window.usuarioAjusteGlobal = null;
window.ingredientesAjusteSeleccionados = new Map(); // Mapa id => {nombre, stock_actual}

// FASE 1: INICIAR Y ELEGIR USUARIO
window.iniciarFlujoAjuste = async () => {
    if (vistaActual.startsWith('usuario-')) {
        Swal.fire('Vista de Colaborador', 'El Ajuste Puntual masivo es exclusivo del Depósito Central LAMDA. Para un colaborador usá "✏️ Gestionar Stock" en su tarjeta.', 'info');
        return;
    }
    try {
        const response = await fetch('/api/usuarios');
        if (!response.ok) throw new Error('Error al cargar usuarios');
        const usuarios = await response.json();
        
        const select = document.getElementById('ajuste-usuario-select');
        select.innerHTML = '<option value="">-- Seleccione el operario --</option>';
        usuarios.forEach(u => {
            if (u.activo) {
                select.innerHTML += `<option value="${u.id}">${u.nombre_completo} (${u.usuario})</option>`;
            }
        });
        
        document.getElementById('modal-seleccion-usuario').style.display = 'flex';
    } catch (e) {
        Swal.fire('Error', 'No se pudieron cargar los responsables. ' + e.message, 'error');
    }
};

window.confirmarUsuarioYPasarAFase2 = () => {
    const select = document.getElementById('ajuste-usuario-select');
    if (!select.value) {
        Swal.fire('Inválido', 'Debe seleccionar un responsable.', 'warning');
        return;
    }
    
    window.usuarioAjusteGlobal = { id: select.value, nombre: select.options[select.selectedIndex].text };
    document.getElementById('modal-seleccion-usuario').style.display = 'none';
    
    // Activar FASE 2
    window.modoAjusteActivo = true;
    window.ingredientesAjusteSeleccionados.clear();
    
    document.body.classList.add('modo-ajuste-general');
    
    // Mutar el botón principal
    const btn = document.getElementById('btn-iniciar-ajuste');
    if (btn) {
        btn.textContent = '✅ Finalizar Selección (0)';
        btn.style.backgroundColor = '#10b981'; // Verde
        
        // HACK: El css ".modo-ajuste-general .btn-agregar { display: none !important; }" ocultaba permanentemente a btn-iniciar-ajuste. 
        // Le sacamos la clase temporalmente.
        btn.classList.remove('btn-agregar');
        btn.classList.add('btn-sticky-flotante');
        
        // Agregar botón de cancelar si no existe
        if (!document.getElementById('btn-cancelar-ajuste')) {
            // Se inyecta como fixed body-child superior derecho
            document.body.insertAdjacentHTML('beforeend', '<button id="btn-cancelar-ajuste" class="btn-secundario" style="position: fixed; top: 20px; right: 20px; z-index: 2147483647; padding: 12px 20px; border-radius: 8px; font-weight: bold; background-color: white; color: #ef4444; border: 2px solid #ef4444; box-shadow: 0 4px 6px rgba(0,0,0,0.1);" onclick="window.cancelarModoAjuste()">❌ Cancelar Modo Ajuste</button>');
        }
        
        btn.onclick = window.confirmarSeleccionAjuste;
    }
    
    // Resetear estados visuales
    document.querySelectorAll('.tarjeta-ingrediente').forEach(t => t.classList.remove('tarjeta-seleccionada'));
    document.querySelectorAll('.checkbox-ajuste').forEach(cb => cb.checked = false);
};

// FASE 2: SELECCIÓN DE TARJETAS
window.cancelarModoAjuste = () => {
    window.modoAjusteActivo = false;
    window.usuarioAjusteGlobal = null;
    document.body.classList.remove('modo-ajuste-general');
    
    // Restaurar el botón
    const btn = document.getElementById('btn-iniciar-ajuste');
    if (btn) {
        btn.innerHTML = '⚖️ Ajuste Puntual';
        btn.style.backgroundColor = '#6366f1';
        btn.classList.add('btn-agregar'); // Volvemos a colocar su clase natural
        btn.classList.remove('btn-sticky-flotante');
        btn.onclick = window.iniciarFlujoAjuste;
        
        const btnCancel = document.getElementById('btn-cancelar-ajuste');
        if (btnCancel) btnCancel.remove();
    }
    
    document.querySelectorAll('.tarjeta-ingrediente').forEach(t => t.classList.remove('tarjeta-seleccionada'));
    document.querySelectorAll('.checkbox-ajuste').forEach(cb => cb.checked = false);
};

window.toggleSeleccionAjuste = (checkbox) => {
    const ingredienteId = parseInt(checkbox.dataset.id);
    const tarjeta = checkbox.closest('.tarjeta-ingrediente');
    
    if (checkbox.checked) {
        tarjeta.classList.add('tarjeta-seleccionada');
        // Extraer datos visualmente por seguridad ante cambio de contextos
        const tituloEl = tarjeta.querySelector('.tarjeta-titulo');
        const stockEl = tarjeta.querySelector('.stat-value');
        
        const nombreStr = tituloEl ? tituloEl.textContent.trim() : 'Desconocido';
        // El stock físico visual incluye la unidad (ej: "49,880 KG" o "49.880 KG"), capturamos solo el numero
        let stockNum = 0;
        if (stockEl) {
            let numTxt = stockEl.textContent.trim().split(' ')[0];
            // Normalizar coma a punto si la vista usa comas por configuración
            numTxt = numTxt.replace(',', '.');
            stockNum = parseFloat(numTxt) || 0;
        }

        window.ingredientesAjusteSeleccionados.set(ingredienteId, {
            id: ingredienteId,
            nombre: nombreStr,
            stock_actual: stockNum
        });
    } else {
        tarjeta.classList.remove('tarjeta-seleccionada');
        window.ingredientesAjusteSeleccionados.delete(ingredienteId);
    }
    
    // Actualizar el contador en el botón
    const btn = document.getElementById('btn-iniciar-ajuste');
    if (btn && window.modoAjusteActivo) {
        btn.textContent = `✅ Finalizar Selección (${window.ingredientesAjusteSeleccionados.size})`;
    }
};

// FASE 3: VISTA DE EJECUCIÓN (MODAL)
window.confirmarSeleccionAjuste = () => {
    if (window.ingredientesAjusteSeleccionados.size === 0) {
        Swal.fire('Inválido', 'Debe seleccionar al menos un ingrediente.', 'info');
        return;
    }
    
    const tbody = document.getElementById('ajuste-ejecucion-tbody');
    tbody.innerHTML = '';
    
    window.ingredientesAjusteSeleccionados.forEach(ing => {
        const tr = document.createElement('tr');
        tr.style.borderBottom = '1px solid #e2e8f0';
        tr.innerHTML = `
            <td style="padding: 12px; font-weight: 500;">${ing.nombre}</td>
            <td style="padding: 12px; color: #64748b;">${ing.stock_actual.toFixed(3).replace('.', ',')}</td>
            <td style="padding: 12px;">
                <input type="text" class="ajuste-input-nuevo-stock" data-id="${ing.id}" data-stock-actual="${ing.stock_actual}" placeholder="Ej: 5,500" style="width: 100%; padding: 8px; border: 1px solid #94a3b8; border-radius: 4px;" oninput="window.calcularDiferencialAjuste(this)">
            </td>
            <td style="padding: 12px; font-weight: bold;" class="ajuste-diff-cell" id="diff-${ing.id}">-</td>
        `;
        tbody.appendChild(tr);
    });
    
    document.getElementById('ajuste-observacion').value = '';
    document.getElementById('modal-ejecucion-ajuste').style.display = 'flex';
};

window.calcularDiferencialAjuste = (input) => {
    // 1. Sanear visual e intelectualmente la entrada (Prohibir símbolos negativos o caracteres extraños)
    let sanitized = input.value.replace(/[^0-9.,]/g, '');
    if (input.value !== sanitized) {
        input.value = sanitized;
    }
    
    // 2. Reemplazar comas por puntos para parsing matemático
    let valStr = sanitized.replace(',', '.');
    
    const id = input.dataset.id;
    const actual = parseFloat(input.dataset.stockActual);
    const nuevo = parseFloat(valStr);
    const diffCell = document.getElementById('diff-' + id);
    
    if (isNaN(nuevo) || nuevo < 0) {
        diffCell.textContent = '-';
        diffCell.style.color = 'black';
        return;
    }
    
    const diff = nuevo - actual;
    if (diff > 0) {
        diffCell.textContent = '+' + diff.toFixed(3).replace('.', ',');
        diffCell.style.color = '#10b981'; // Verde
    } else if (diff < 0) {
        diffCell.textContent = diff.toFixed(3).replace('.', ',');
        diffCell.style.color = '#ef4444'; // Rojo
    } else {
        diffCell.textContent = '0,000';
        diffCell.style.color = '#3b82f6'; // Azul
    }
};

window.procesarAjustes = async () => {
    const inputs = document.querySelectorAll('.ajuste-input-nuevo-stock');
    const observacion = document.getElementById('ajuste-observacion').value.trim();
    
    // Observacion es OPCIONAL ahora
    // if (!observacion) { ... }
    
    let ajustesValidar = [];
    let errores = false;
    
    inputs.forEach(input => {
        const id = parseInt(input.dataset.id);
        const valStr = input.value.replace(',', '.').replace(/[^0-9.]/g, '');
        const nuevo = parseFloat(valStr);
        if (isNaN(nuevo)) {
            errores = true;
        } else {
            ajustesValidar.push({ ingrediente_id: id, nuevo_stock: nuevo, observacion: observacion });
        }
    });
    
    if (errores || ajustesValidar.length === 0) {
        Swal.fire('Inválido', 'Falta cargar el nuevo stock en uno o más ítems.', 'error');
        return;
    }
    
    const boton = document.getElementById('btn-procesar-ajuste');
    boton.disabled = true;
    boton.textContent = '⏱️ Procesando...';
    
    try {
        const res = await fetch('/api/produccion/ingredientes/ajustar-stock', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'X-Lamda-Vista': vistaActual
            },
            body: JSON.stringify({
                usuario_id: window.usuarioAjusteGlobal.id,
                vista_origen: vistaActual,
                ajustes: ajustesValidar
            })
        });
        
        if (!res.ok) throw new Error((await res.json()).error || 'Error en servidor');
        
        // 1. Ocultar modal de ejecución de inmediato
        document.getElementById('modal-ejecucion-ajuste').style.display = 'none';
        
        // 2. Dar alerta de éxito
        Swal.fire('Éxito', 'Ajustes de inventario impactados correctamente.', 'success');
        
        // 3. Salir del modo y aniquilar memoria
        window.cancelarModoAjuste();
        
        // 4. Refrescar la base local
        document.getElementById('filtro-nombre').value = '';
        await window.cargarIngredientes();
        
    } catch(e) {
        // En caso de error, el modal se debe cerrar y el estado (Fase 2) se resguarda por detrás.
        document.getElementById('modal-ejecucion-ajuste').style.display = 'none';
        Swal.fire('Error Transaccional', e.message, 'error');
    } finally {
        boton.disabled = false;
        boton.textContent = '💾 Impactar Ajuste';
    }
};

window.imprimirCartelSector = (letra, nombre) => {
    const textoPrincipal = letra ? letra : nombre;
    const ventanaImpresion = window.open('', '_blank', 'width=800,height=1000');
    
    if (!ventanaImpresion) {
        Swal.fire({
            title: 'Bloqueado',
            text: 'Por favor, permite las ventanas emergentes (pop-ups) para generar el cartel A4.',
            icon: 'warning'
        });
        return;
    }

    const html = `
        <!DOCTYPE html>
        <html lang="es">
        <head>
            <meta charset="UTF-8">
            <title>Cartel Sector ${textoPrincipal}</title>
            <style>
                @page {
                    size: A4 portrait;
                    margin: 1.5cm;
                }
                * {
                    box-sizing: border-box;
                }
                body, html {
                    margin: 0;
                    padding: 0;
                    width: 100vw;
                    height: 100vh;
                    display: flex;
                    justify-content: center;
                    align-items: center;
                    font-family: system-ui, -apple-system, sans-serif;
                    background: white;
                }
                .cartel-container {
                    text-align: center;
                    width: 95vw;
                    height: 95vh;
                    display: flex;
                    flex-direction: column;
                    justify-content: center;
                    align-items: center;
                    border: 15px solid #0f172a;
                    border-radius: 20px;
                    padding: 2cm;
                }
                .cartel-titulo {
                    font-size: 14rem;
                    font-weight: 900;
                    color: #0f172a;
                    margin: 0;
                    text-transform: uppercase;
                    line-height: 1;
                    word-break: break-word;
                }
                .cartel-subtitulo {
                    font-size: 4rem;
                    font-weight: 800;
                    color: #475569;
                    margin-top: 2rem;
                    text-transform: uppercase;
                }
                @media print {
                    body {
                        -webkit-print-color-adjust: exact;
                        print-color-adjust: exact;
                        background: white !important;
                    }
                    .cartel-container { height: 98vh; width: 98vw; border-width: 10px; }
                }
            </style>
        </head>
        <body>
            <div class="cartel-container">
                <h1 class="cartel-titulo">${textoPrincipal}</h1>
                ${letra && nombre && letra !== nombre ? `<h2 class="cartel-subtitulo">${nombre}</h2>` : ''}
            </div>
            <script>
                window.onload = function() {
                    setTimeout(() => { 
                        window.print(); 
                        setTimeout(() => { window.close(); }, 500);
                    }, 800);
                };
            </script>
        </body>
        </html>
    `;

    ventanaImpresion.document.open();
    ventanaImpresion.document.write(html);
    ventanaImpresion.document.close();
};

// =========================================================================
// VISOR DE DESGLOSE (DRILL-DOWN) E INTEGRIDAD DE STOCK POR LOTE
// =========================================================================

function renderDesgloseOfertasReposicion(ofertas, factor, esMapeado = false) {
    const container = document.getElementById('desglose-ofertas-reposicion-container');
    if (!container) return;

    if (!ofertas || ofertas.length === 0) {
        container.innerHTML = `
            <div style="text-align: center; color: #64748b; font-style: italic; font-size: 0.82em; padding: 15px;">
                Sin ofertas de reposición vigentes
            </div>
        `;
        return;
    }

    const currencyFormatter = new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS' });
    let html = '';
    
    ofertas.forEach(of => {
        const costoKilo = of.precio_unitario || 0;
        const costoBulto = factor > 0 ? (costoKilo * factor) : costoKilo;
        
        const dias = of.dias_antiguedad;
        const badgeText = dias === 0 ? 'Hoy' : `Hace ${dias} día${dias > 1 ? 's' : ''}`;
        
        // Formato de presentación comercial (ej: 1 x 10, 1 x 25, 1 x 18)
        let presentacionBadge = '';
        const bultoVal = of.cant_bult !== undefined && of.cant_bult !== null && of.cant_bult !== '' ? of.cant_bult : 1;
        const valorVal = of.cant_valor !== undefined && of.cant_valor !== null && of.cant_valor !== '' ? of.cant_valor : '';
        if (valorVal) {
            presentacionBadge = `<span style="font-size: 0.76em; background: #f3e8ff; color: #7e22ce; border: 1px solid #d8b4fe; padding: 1px 6px; border-radius: 4px; font-weight: 700; white-space: nowrap;" title="Presentación: ${bultoVal} x ${valorVal}">${bultoVal} x ${valorVal}</span>`;
        }
        
        html += `
            <div style="display: flex; flex-direction: column; gap: 4px; padding: 8px; background: white; border: 1px solid #e9d5ff; border-radius: 6px; font-size: 0.82em; box-shadow: 0 1px 2px rgba(107, 33, 168, 0.05);">
                <div style="display: flex; justify-content: space-between; align-items: center;">
                    <div style="display: flex; align-items: center; gap: 6px; overflow: hidden; flex: 1;">
                        <span style="font-weight: 700; color: #6b21a8; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 140px;" title="${of.nombre_proveedor}">${of.nombre_proveedor}</span>
                        ${presentacionBadge}
                    </div>
                    <div style="display: flex; align-items: center; gap: 6px; flex-shrink: 0;">
                        ${esMapeado ? `
                            <button onclick="window.desvincularOfertaDirecta(event, '${of.proveedor_id}', '${String(of.sku_proveedor || '').replace(/'/g, "\\'")}')" style="background: #ef4444; color: white; border: none; border-radius: 4px; padding: 2px 6px; font-size: 0.72rem; font-weight: bold; cursor: pointer; transition: all 0.2s;" onmouseover="this.style.background='#dc2626';" onmouseout="this.style.background='#ef4444';">
                                🔌 Desvincular
                            </button>
                        ` : ''}
                        <span class="badge" style="font-size: 0.78em; background: #faf5ff; color: #6b21a8; border: 1px solid #e9d5ff; padding: 1px 6px; border-radius: 4px; font-weight: 600;">
                            ${badgeText}
                        </span>
                    </div>
                </div>
                <!-- 📝 Descripción original proveniente de la Tabla Maestra (Comentarios en español) -->
                <div style="font-size: 0.76rem; color: #475569; margin: 2px 0; line-height: 1.25; word-break: break-word; font-style: italic; background: #fdfafb; padding: 4px; border-left: 2px solid #c084fc; border-radius: 2px;" title="${of.descripcion || ''}">
                    📝 ${of.descripcion || 'Sin descripción de origen'}
                </div>
                <div style="display: flex; justify-content: space-between; align-items: center; font-family: monospace; font-size: 1.15em; border-top: 1px dashed rgba(107, 33, 168, 0.15); padding-top: 4px;">
                    <span class="precio-clickeable-repo" data-valor="${costoKilo}" style="color: #64748b; cursor: pointer; text-decoration: underline dashed #cbd5e1;" title="Haz clic para copiar al costo manual">${costoKilo > 0 ? currencyFormatter.format(costoKilo) + '/kg' : 'N/A'}</span>
                    <strong style="color: #6b21a8;">${costoBulto > 0 ? currencyFormatter.format(costoBulto) + '/cj' : 'N/A'}</strong>
                </div>
            </div>
        `;
    });
    
    container.innerHTML = html;
}

window.abrirModalDesglose = async function(ingredienteId) {
    if (vistaActual.startsWith('usuario-')) {
        const uid = parseInt(vistaActual.replace('usuario-', ''), 10);
        return abrirModalKardexDomiciliario(uid, ingredienteId);
    }
    // Buscar ingrediente en la memoria local correspondiente a la vista activa (Comentarios en español)
    let ingrediente = null;
    if (vistaActual.startsWith('usuario-')) {
        ingrediente = window.ingredientesUsuarioActual ? window.ingredientesUsuarioActual.find(ing => (ing.ingrediente_id || ing.id) === ingredienteId) : null;
    }
    if (!ingrediente) {
        ingrediente = ingredientesOriginales.find(ing => (ing.ingrediente_id || ing.id) === ingredienteId);
    }
    if (!ingrediente) {
        console.error("❌ [Drill-Down] Ingrediente no encontrado en la memoria local:", ingredienteId);
        return;
    }

    // Obtener datos frescos del ingrediente desde el backend para asegurar consistencia (especialmente bunker_articulos y costo_patron)
    try {
        const response = await fetch(`/api/produccion/ingredientes/${ingredienteId}`);
        if (response.ok) {
            const freshData = await response.json();
            ingrediente = { ...ingrediente, ...freshData };
        }
    } catch (err) {
        console.error("❌ Error al obtener datos frescos del ingrediente:", err);
    }

    // ✅ [FASE 4 - VINCULACIÓN INGREDIENTES] Preservar contexto global del ingrediente seleccionado
    window.activeIngredienteId = ingredienteId;
    const nombreIngrediente = ingrediente.nombre_ingrediente || ingrediente.nombre || 'Ingrediente';
    window.activeIngredienteNombre = nombreIngrediente;

    // Mostrar el modal
    const modal = document.getElementById('modalDesgloseStock');
    if (modal) {
        modal.style.display = 'block';
    }

    // Cargar textos descriptivos de cabecera
    document.getElementById('desglose-titulo').innerHTML = `🔎 Desglose: ${nombreIngrediente}`;
    document.getElementById('desglose-subtitulo').textContent = `Sector: ${ingrediente.sector_nombre || 'Sin asignar'} | Unidad de Medida: ${ingrediente.unidad_medida}`;

    // Cargar balanzas principales (Filtrado para operarios vs depósito central) (Comentarios en español)
    const kilosLibresVal = vistaActual.startsWith('usuario-') ? ingrediente.stock_total : ingrediente.stock_actual;
    const kilosLibres = window.formatearStock ? window.formatearStock(kilosLibresVal) : parseFloat(kilosLibresVal).toFixed(3);
    document.getElementById('desglose-kilos-libres').textContent = `${kilosLibres} ${ingrediente.unidad_medida}`;
    document.getElementById('desglose-cajas-cerradas').textContent = `${parseFloat(ingrediente.stock_bultos || 0)} cj`;

    // FASE 4: Cargar ofertas de reposición en vivo
    const reposicionContainer = document.getElementById('desglose-ofertas-reposicion-container');
    if (reposicionContainer) {
        reposicionContainer.innerHTML = '<div style="text-align: center; color: #64748b; font-style: italic; font-size: 0.82em; padding: 10px;">Cargando ofertas...</div>';
    }

    // Los operarios no tienen cajas cerradas en su posesión física (Comentarios en español)
    const lotes = vistaActual.startsWith('usuario-') ? [] : (ingrediente.lotes_cajas_cerradas || []);
    window.activeIngredienteLotes = lotes;
    
    // ✅ VALORIZACIÓN: Rellenar la sección de control de costos en el modal desglose (Comentarios en español)
    const seccionCostos = document.getElementById('desglose-seccion-costos');
    const gridCostos = document.getElementById('desglose-costos-grid');

    // Limpiar tarjetas antiguas dinámicas del Búnker
    if (gridCostos) {
        gridCostos.querySelectorAll('.card-costo-bunker-dinamico').forEach(card => card.remove());
    }

    const bunkerArticulos = ingrediente.bunker_articulos || [];
    const mostrarPrecios = window.mostrarValoresMonetarios;

    if (seccionCostos) {
        seccionCostos.style.display = 'block';

        // Tarjetas tradicionales (Lote, Reposición, Costo Manual, Artículo Vinculado)
        const tarjetasTradicionales = gridCostos
            ? gridCostos.querySelectorAll(':scope > div:not(.card-costo-bunker-dinamico):not(#card-costo-formula)')
            : [];
        const cardFormula = document.getElementById('card-costo-formula');
        const bloqueValorizacion = document.getElementById('desglose-bloque-valorizacion');

        if (!mostrarPrecios) {
            tarjetasTradicionales.forEach(t => { t.style.display = 'none'; });
            if (cardFormula) cardFormula.style.display = 'none';
            if (bloqueValorizacion) bloqueValorizacion.style.display = 'none';
            if (gridCostos) gridCostos.style.display = bunkerArticulos.length > 0 ? 'grid' : 'none';
        } else {
            if (gridCostos) gridCostos.style.display = 'grid';
            tarjetasTradicionales.forEach(t => { t.style.display = 'flex'; });
            if (bloqueValorizacion) bloqueValorizacion.style.display = 'flex';
        }

        // Mostrar criterio actual discreto + botón para decidir/cambiar
        const wrapCrit = document.getElementById('desglose-criterio-costo-wrap');
        if (wrapCrit) {
            const ft = String(ingrediente.costo_fuente_tipo || 'BULTO_PRIMARIO').toUpperCase();
            const ftLabel = ft === 'REPOSICION_PROVEEDOR'
                ? 'Reposición'
                : (ft === 'MANUAL_DIRECCION' ? 'Manual' : 'Bulto activo');
            wrapCrit.innerHTML = `
                <span style="font-size: 0.72rem; font-weight: 700; padding: 2px 8px; border-radius: 999px; background: #e0f2fe; color: #0369a1; border: 1px solid #bae6fd;">Criterio: ${ftLabel}</span>
                <button type="button" class="btn-inventario" style="padding: 4px 10px; font-size: 0.74rem; background: #0284c7; color: #fff; margin: 0; height: auto;" onclick="window.abrirModalCriterioCostoIngrediente && window.abrirModalCriterioCostoIngrediente(${Number(ingredienteId)}, { onGuardado: () => window.abrirModalDesglose && window.abrirModalDesglose(${Number(ingredienteId)}) })">⚖️ Criterio de costo</button>
            `;
        }

        // Inyectar tarjetas dinámicas de artículos del Búnker (visibles siempre cuando existen vínculos)
        if (gridCostos) {
            bunkerArticulos.forEach(art => {
                const costo = parseFloat(art.costo_base || 0);
                const stockBulto = parseFloat(art.stock_consolidado ?? 0);
                const stockPillHtml = `<span style="font-size: 0.68rem; font-weight: 700; padding: 1px 7px; border-radius: 999px; margin-top: 2px; ${stockBulto > 0 ? 'background:#dcfce7;color:#166534;border:1px solid #86efac;' : 'background:#f1f5f9;color:#64748b;border:1px solid #cbd5e1;'}">${stockBulto > 0 ? `${stockBulto} ${stockBulto === 1 ? 'bulto' : 'bultos'}` : 'Sin stock'}</span>`;
                const nombreVisible = art.descripcion_generada || art.descripcion || '';
                const etiquetaTarjeta = `[${art.codigo}] ${nombreVisible}`.trim();
                const cardHtml = `
                    <div class="card-costo-bunker-dinamico" style="background: #f0fdf4; border: 1px solid #bbf7d0; border-radius: 6px; padding: 10px; display: flex; flex-direction: column; justify-content: space-between; align-items: center; text-align: center; position: relative;">
                        <span style="font-size: 0.72rem; color: #166534; font-weight: 700; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 100%; display: block;" title="${etiquetaTarjeta.replace(/"/g, '&quot;')}"><b style="font-family: monospace; color: #c2410c;">[${art.codigo}]</b> ${nombreVisible}</span>
                        ${stockPillHtml}
                        ${mostrarPrecios ? `
                            <span class="costo-ref-bunker-clickeable" data-valor="${costo}" style="font-size: 1rem; font-weight: bold; color: #15803d; margin: 4px 0; border-bottom: 1px dashed #15803d; cursor: pointer;" title="Clic para copiar al costo manual">$ ${costo.toLocaleString('es-AR', {minimumFractionDigits: 2, maximumFractionDigits: 2})}/kg</span>
                        ` : ''}
                        <div style="display: flex; gap: 4px; width: 100%; margin-top: 4px;">
                            ${mostrarPrecios ? `
                                <button type="button" class="btn-inventario" style="padding: 4px 8px; font-size: 0.7rem; background-color: #10b981; margin: 0; flex: 1; justify-content: center; height: auto;" onclick="window.fijarCostoPatronValor(${costo})">Fijar</button>
                            ` : ''}
                            <button type="button" class="btn-inventario" style="padding: 4px 8px; font-size: 0.7rem; background-color: #ef4444; margin: 0; ${mostrarPrecios ? '' : 'flex: 1;'} justify-content: center; height: auto;" title="Desvincular" onclick="window.desvincularArticuloBunker('${art.codigo}')">🔌 Desvincular</button>
                        </div>
                    </div>
                `;
                gridCostos.insertAdjacentHTML('beforeend', cardHtml);
            });
        }

        // Actualizar barra "🔄 Vínculo a Artículo Venta" SIEMPRE (incluso sin mostrar precios)
        const cardArtVinculado = document.getElementById('card-costo-articulo-vinculado');
        const labelArtVinculado = document.getElementById('costo-ref-articulo-vinculado');
        const btnFijarArtVinculado = document.getElementById('btn-fijar-articulo-vinculado');
        const labelVinculoArt = document.getElementById('desglose-vinculo-articulo-label');
        const btnDesvincularArt = document.getElementById('btn-desglose-desvincular-art');
        const btnVincularArt = document.getElementById('btn-desglose-vincular-art');

        window.ultimoCostoArticuloVinculadoResolved = null;

        if (ingrediente.articulo_vinculado_numero) {
            const costoBaseArt = parseFloat(ingrediente.costo_articulo_vinculado_base || 0);
            window.ultimoCostoArticuloVinculadoResolved = costoBaseArt;

            if (labelVinculoArt) {
                const descArt = ingrediente.articulo_vinculado_descripcion || '';
                const precioHtml = mostrarPrecios
                    ? ` <span style="font-weight:bold; color: #16a34a; font-family: monospace;">($${costoBaseArt.toLocaleString('es-AR', {minimumFractionDigits: 2, maximumFractionDigits: 2})}/kg)</span>`
                    : '';
                labelVinculoArt.innerHTML = `<b style="color: #c2410c;">[${ingrediente.articulo_vinculado_numero}]</b> ${descArt}${precioHtml}`;
                labelVinculoArt.title = `[${ingrediente.articulo_vinculado_numero}] ${descArt}`;
            }
            if (btnDesvincularArt) btnDesvincularArt.style.display = 'inline-block';
            if (btnVincularArt) btnVincularArt.innerHTML = '🔗 Cambiar';

            if (mostrarPrecios) {
                if (cardArtVinculado) cardArtVinculado.style.display = 'flex';
                if (labelArtVinculado) {
                    labelArtVinculado.textContent = `$ ${costoBaseArt.toLocaleString('es-AR', {minimumFractionDigits: 2, maximumFractionDigits: 2})}/kg`;
                    labelArtVinculado.setAttribute('data-valor', costoBaseArt);
                }
                if (btnFijarArtVinculado) btnFijarArtVinculado.removeAttribute('disabled');
            }
        } else {
            if (cardArtVinculado) cardArtVinculado.style.display = 'none';
            if (labelArtVinculado) {
                labelArtVinculado.textContent = 'N/A';
                labelArtVinculado.removeAttribute('data-valor');
            }
            if (btnFijarArtVinculado) btnFijarArtVinculado.setAttribute('disabled', 'true');

            if (labelVinculoArt) {
                labelVinculoArt.textContent = 'Ningún artículo vinculado';
                labelVinculoArt.title = '';
            }
            if (btnDesvincularArt) btnDesvincularArt.style.display = 'none';
            if (btnVincularArt) btnVincularArt.innerHTML = '🔗 Vincular';
        }

        if (mostrarPrecios) {
            // Referencia A: Último Lote
            const costoUltimoLote = lotes.length > 0 ? parseFloat(lotes[lotes.length - 1].costo_kilo || 0) : null;
            const btnFijarLote = document.getElementById('btn-fijar-lote');
            const labelLote = document.getElementById('costo-ref-lote');
            if (costoUltimoLote !== null) {
                if (labelLote) {
                    labelLote.textContent = `$ ${costoUltimoLote.toLocaleString('es-AR', {minimumFractionDigits: 2, maximumFractionDigits: 2})}/kg`;
                    labelLote.setAttribute('data-valor', costoUltimoLote);
                }
                if (btnFijarLote) btnFijarLote.removeAttribute('disabled');
            } else {
                if (labelLote) {
                    labelLote.textContent = 'N/A';
                    labelLote.removeAttribute('data-valor');
                }
                if (btnFijarLote) btnFijarLote.setAttribute('disabled', 'true');
            }

            // Referencia B: Reposición (se cargará asincrónicamente después)
            const labelRepo = document.getElementById('costo-ref-reposicion');
            if (labelRepo) {
                labelRepo.textContent = 'Cargando...';
                labelRepo.removeAttribute('data-valor');
            }
            const btnFijarRepo = document.getElementById('btn-fijar-reposicion');
            if (btnFijarRepo) btnFijarRepo.setAttribute('disabled', 'true');
            window.ultimoCostoReposicionResolved = null;

            // Referencia D: Costo por Fórmula Activa
            const labelFormula = document.getElementById('costo-ref-formula');
            const btnFijarFormula = document.getElementById('btn-fijar-formula');
            if (cardFormula) cardFormula.style.display = 'none';
            if (labelFormula) {
                labelFormula.textContent = 'Cargando...';
                labelFormula.removeAttribute('data-valor');
            }
            if (btnFijarFormula) btnFijarFormula.setAttribute('disabled', 'true');
            window.ultimoCostoFormulaResolved = null;

            fetch(`/api/produccion/ingredientes/${ingredienteId}/composicion`)
                .then(res => {
                    if (res.ok) return res.json();
                    throw new Error('Sin fórmula activa o error de conexión');
                })
                .then(data => {
                    if (data && data.composicion && data.composicion.length > 0) {
                        if (cardFormula) cardFormula.style.display = 'flex';

                        const costoFormulaUnitario = typeof data.costoFormulaUnitario === 'number'
                            ? data.costoFormulaUnitario
                            : (() => {
                                const recetaBase = parseFloat(data.mix?.receta_base_kg || 1.00) || 1.00;
                                const totalConsolidado = data.composicion.reduce((acc, comp) => {
                                    return acc + (parseFloat(comp.cantidad || 0) * parseFloat(comp.costo_patron || 0));
                                }, 0);
                                return totalConsolidado / recetaBase;
                            })();

                        window.ultimoCostoFormulaResolved = costoFormulaUnitario;

                        if (labelFormula) {
                            labelFormula.textContent = `$ ${costoFormulaUnitario.toLocaleString('es-AR', {minimumFractionDigits: 2, maximumFractionDigits: 2})}/kg`;
                            labelFormula.setAttribute('data-valor', costoFormulaUnitario);
                        }
                        if (btnFijarFormula) btnFijarFormula.removeAttribute('disabled');
                    }
                })
                .catch(err => {
                    console.log("ℹ️ [DESGLOSE-FORMULA] No compuesto o sin fórmula:", err.message);
                });

            // Costo Patrón y Valorización actual
            document.getElementById('desglose-costo-patron-activo').textContent = `$ ${parseFloat(ingrediente.costo_patron || 0).toLocaleString('es-AR', {minimumFractionDigits: 2, maximumFractionDigits: 2})}`;
            document.getElementById('desglose-valorizacion-total').textContent = `$ ${parseFloat(ingrediente.valorizacion_total || 0).toLocaleString('es-AR', {minimumFractionDigits: 2, maximumFractionDigits: 2})}`;

            const inputManual = document.getElementById('input-costo-manual');
            if (inputManual) inputManual.value = '';
        }
    }
    let skuParaReposicion = null;
    let kilosPorCajaFactor = 1.00;
    
    if (lotes.length > 0) {
        kilosPorCajaFactor = parseFloat(lotes[0].kilos_por_caja) || 1.00;
        try {
            const shortId = lotes[0].lote_id_supabase.substring(0, 8);
            const loteRes = await fetch(`/api/supabase/lotes/${shortId}`);
            if (loteRes.ok) {
                const loteData = await loteRes.json();
                if (loteData && loteData.pedidos_b2b_items && loteData.pedidos_b2b_items.producto_codigo) {
                    skuParaReposicion = loteData.pedidos_b2b_items.producto_codigo;
                }
            }
        } catch (err) {
            console.error("Error recuperando SKU del lote para desglose:", err);
        }
    }
    
    if (!skuParaReposicion) {
        skuParaReposicion = ingrediente.codigo || ingrediente.id;
    }

    // ✅ [FASE 4 - VINCULACIÓN INGREDIENTES] Preservar SKU de consulta de cotizaciones
    window.activeIngredienteSku = skuParaReposicion;
    
    if (skuParaReposicion) {
        try {
            let targetIdForMapeo = skuParaReposicion;
            let resolvedEnBunker = false;
            
            // 1. Intentar resolver atómicamente el ID de artículo correspondiente en el Búnker
            try {
                const resolveRes = await fetch(`/api/logistica/bunker/reposicion/resolver-articulo?sku=${encodeURIComponent(skuParaReposicion)}&nombre=${encodeURIComponent(nombreIngrediente)}`);
                if (resolveRes.ok) {
                    const resolveJson = await resolveRes.json();
                    if (resolveJson.success && resolveJson.articulo_id) {
                        targetIdForMapeo = resolveJson.articulo_id;
                        resolvedEnBunker = true;
                    }
                }
            } catch (err) {
                console.warn("⚠️ [DESGLOSE-REPOSICION] Error al resolver identidad en Búnker:", err);
            }

            // ✅ [FASE 4 - VINCULACIÓN INGREDIENTES] Preservar el identificador resuelto para desvinculaciones o mapeos
            window.activeBunkerArticuloId = targetIdForMapeo;

            // 2. Obtener mapeos locales guardados para este identificador (sea Búnker ID o SKU directo)
            let mappings = [];
            try {
                const mapeoRes = await fetch(`/api/logistica/bunker/reposicion/mapeo/${encodeURIComponent(targetIdForMapeo)}`);
                if (mapeoRes.ok) {
                    const mapeoJson = await mapeoRes.json();
                    mappings = mapeoJson.data || [];
                }
            } catch (err) {
                console.warn("⚠️ [DESGLOSE-REPOSICION] Error al recuperar mapeos:", err);
            }

            let mappedOfertas = null;

            if (resolvedEnBunker) {
                // Caso A: Artículo registrado en Búnker -> Obtener cotizaciones integradas por finanzas
                try {
                    const finanzasRes = await fetch(`/api/logistica/bunker/finanzas/${encodeURIComponent(targetIdForMapeo)}`);
                    if (finanzasRes.ok) {
                        const finanzas = await finanzasRes.json();
                        if (finanzas && Array.isArray(finanzas.reposicion_ofertas) && finanzas.reposicion_ofertas.length > 0) {
                            mappedOfertas = finanzas.reposicion_ofertas;
                            console.log(`🎯 [DESGLOSE-REPOSICION] Cargadas ${mappedOfertas.length} ofertas unificadas para ArticuloID=${targetIdForMapeo}`);
                        }
                    }
                } catch (err) {
                    console.error("❌ [DESGLOSE-REPOSICION] Error al consultar finanzas:", err);
                }
            }

            // Caso B: Si hay mapeos activos y no se obtuvieron ofertas (o es mapeo directo independiente de Búnker)
            if (!mappedOfertas && mappings.length > 0) {
                try {
                    const todasRes = await fetch('/api/supabase/reposicion/todas');
                    if (todasRes.ok) {
                        const todas = await todasRes.json();
                        mappedOfertas = todas.filter(o => 
                            mappings.some(m => 
                                String(m.proveedor_id).trim() === String(o.proveedor_id).trim() && 
                                String(m.proveedor_producto_codigo).trim().toLowerCase() === String(o.sku_proveedor).trim().toLowerCase()
                            )
                        );
                        console.log(`🎯 [DESGLOSE-REPOSICION-DIRECTO] Mapeadas ${mappedOfertas.length} ofertas manuales para ID Directo=${targetIdForMapeo}`);
                    }
                } catch (err) {
                    console.error("❌ [DESGLOSE-REPOSICION-DIRECTO] Error al realizar cruce de mapeos locales con Supabase:", err);
                }
            }

            // 3. Renderizar las cotizaciones (con fallback al buscador general si no hay mapeos activos)
            if (mappedOfertas && mappedOfertas.length > 0) {
                renderDesgloseOfertasReposicion(mappedOfertas, kilosPorCajaFactor, true);
                window.ultimoCostoReposicionResolved = parseFloat(mappedOfertas[0].precio_unitario || 0);
            } else {
                console.log(`🔍 [DESGLOSE-REPOSICION] Sin mapeos activos. Ejecutando fallback general para SKU=${skuParaReposicion}`);
                const repoRes = await fetch(`/api/supabase/reposicion/${encodeURIComponent(skuParaReposicion)}`);
                if (repoRes.ok) {
                    const ofertas = await repoRes.json();
                    renderDesgloseOfertasReposicion(ofertas, kilosPorCajaFactor, false);
                    window.ultimoCostoReposicionResolved = ofertas.length > 0 ? parseFloat(ofertas[0].precio_unitario || 0) : null;
                } else {
                    renderDesgloseOfertasReposicion([], kilosPorCajaFactor, false);
                    window.ultimoCostoReposicionResolved = null;
                }
            }
            
            // ✅ VALORIZACIÓN: Actualizar UI del panel comparativo con el costo de reposición resuelto (Comentarios en español)
            if (window.mostrarValoresMonetarios) {
                const labelRepo = document.getElementById('costo-ref-reposicion');
                const btnFijarRepo = document.getElementById('btn-fijar-reposicion');
                if (window.ultimoCostoReposicionResolved !== null) {
                    if (labelRepo) {
                        labelRepo.textContent = `$ ${window.ultimoCostoReposicionResolved.toLocaleString('es-AR', {minimumFractionDigits: 2, maximumFractionDigits: 2})}`;
                        labelRepo.setAttribute('data-valor', window.ultimoCostoReposicionResolved);
                    }
                    if (btnFijarRepo) btnFijarRepo.removeAttribute('disabled');
                } else {
                    if (labelRepo) {
                        labelRepo.textContent = 'N/A';
                        labelRepo.removeAttribute('data-valor');
                    }
                    if (btnFijarRepo) btnFijarRepo.setAttribute('disabled', 'true');
                }
            }
        } catch (err) {
            console.error("❌ Error recuperando ofertas de reposición en desglose:", err);
            renderDesgloseOfertasReposicion([], kilosPorCajaFactor);
        }
    } else {
        renderDesgloseOfertasReposicion([], kilosPorCajaFactor);
    }

    // Renderizar filas de la tabla de lotes
    const tbody = document.getElementById('desglose-tabla-body');
    tbody.innerHTML = '';

    if (lotes.length === 0) {
        tbody.innerHTML = `
            <tr>
                <td colspan="6" style="text-align: center; padding: 20px; color: #64748b; font-style: italic;">
                    No hay lotes con cajas cerradas disponibles para este ingrediente.
                </td>
            </tr>
        `;
    } else {
        lotes.forEach(l => {
            const row = document.createElement('tr');
            row.style.borderBottom = '1px solid #e2e8f0';
            
            // ID único para la celda del proveedor para actualización asincrónica en segundo plano
            const cellProveedorId = `desglose-prov-${l.lote_id_supabase.substring(0, 8)}`;
            
            const kilosEquiv = parseFloat(l.cajas_disponibles) * parseFloat(l.kilos_por_caja);
            const kilosEquivText = window.formatearStock ? window.formatearStock(kilosEquiv) : kilosEquiv.toFixed(3);

            row.innerHTML = `
                <td style="padding: 10px; font-weight: bold; color: #1e293b;">${l.lote_id_supabase}</td>
                <td style="padding: 10px; color: #64748b;" id="${cellProveedorId}">Cargando proveedor...</td>
                <td style="padding: 10px; text-align: center; color: #0369a1; font-weight: bold;">${l.cajas_disponibles} cj</td>
                <td style="padding: 10px; text-align: right; font-weight: 600;">${kilosEquivText} ${ingrediente.unidad_medida}</td>
                <td style="padding: 10px; text-align: right; font-weight: bold; color: #0284c7;">$ ${parseFloat(l.costo_kilo || 0).toLocaleString('es-AR', {minimumFractionDigits: 2, maximumFractionDigits: 2})}/kg</td>
                <td style="padding: 10px; text-align: center;">
                    <button onclick="event.stopPropagation(); window.abrirCajaDestinoClick('${l.vinculo_id}', '${ingredienteId}', '${l.lote_id_supabase}', '${l.lote_id_supabase.substring(0, 6)}', true, ${l.cajas_disponibles})" 
                            style="background: #10b981; color: white; border: none; padding: 6px 12px; border-radius: 4px; font-size: 0.75rem; font-weight: bold; cursor: pointer; transition: background 0.2s;"
                            onmouseover="this.style.background='#059669'"
                            onmouseout="this.style.background='#10b981'">
                        📦 Abrir
                    </button>
                </td>
            `;
            tbody.appendChild(row);

            // Consultar proveedor asincrónicamente
            fetchProveedorLote(l.lote_id_supabase, cellProveedorId);
        });
    }

    // Configurar el botón FIFO
    const btnFifo = document.getElementById('btn-desglose-fifo');
    if (btnFifo) {
        if (lotes.length > 0) {
            btnFifo.style.display = 'inline-flex';
            btnFifo.onclick = () => {
                const oldest = lotes[0];
                window.abrirCajaDestinoClick(oldest.vinculo_id, ingredienteId, oldest.lote_id_supabase, oldest.lote_id_supabase.substring(0, 6), true, oldest.cajas_disponibles);
            };
        } else {
            btnFifo.style.display = 'none';
        }
    }
};

async function fetchProveedorLote(loteId, cellId) {
    const cell = document.getElementById(cellId);
    if (!cell) return;
    
    try {
        const idCorto = loteId.substring(0, 8);
        const data = await window.SupabaseService.fetchTrazabilidadLote(idCorto);
        if (data && data.recepciones_fisicas_cabecera?.pedidos_b2b_cabecera?.proveedores?.nombre) {
            cell.textContent = data.recepciones_fisicas_cabecera.pedidos_b2b_cabecera.proveedores.nombre;
        } else {
            cell.textContent = 'Desconocido/Interno';
            cell.style.color = '#94a3b8';
        }
    } catch (e) {
        console.error("❌ [Drill-Down] Error al obtener proveedor para el lote", loteId, e);
        cell.textContent = 'Error al cargar';
        cell.style.color = '#ef4444';
    }
}

// =========================================================================
// ✅ [FASE 4 - VINCULACIÓN EN INGREDIENTES] VINCULADOR DE OFERTAS (AG-GRID)
// =========================================================================
let currentExternalFilter = 'VIVOS'; // 'VIVOS', 'NUEVOS', 'MODIFICADOS', 'DISCONTINUADOS'
let currentProveedorFilter = 'ALL';
let vr_mapeosActivos = [];
let vr_todasOfertas = [];

// Grilla V4.1 Columns
const columnDefs = [
    {
        headerName: '',
        width: 50,
        pinned: 'left',
        checkboxSelection: true,
        headerCheckboxSelection: true,
        suppressHeaderMenuButton: true,
        suppressMovable: true,
        resizable: false,
        sortable: false
    },
    {
        headerName: 'Código',
        field: 'sku_proveedor',
        colId: 'sku_proveedor',
        width: 120,
        sortable: true,
        resizable: true
    },
    {
        headerName: 'Proveedor',
        field: 'nombre_proveedor',
        colId: 'nombre_proveedor',
        width: 160,
        sortable: true,
        resizable: true
    },
    {
        headerName: 'Descripción',
        field: 'descripcion',
        colId: 'descripcion',
        width: 320,
        sortable: true,
        resizable: true,
        cellRenderer: (params) => {
            if (!params.value) return '';
            const isBaja = params.data && params.data._estado_delta === 'BAJA';
            if (isBaja) {
                return `<span class="badge" style="background: #fee2e2; color: #991b1b; border: 1px solid #fecaca; font-size: 0.75em; padding: 2px 6px; border-radius: 4px; font-weight: bold; margin-right: 8px;">DISCONTINUADO</span>${params.value}`;
            }
            return params.value;
        }
    },
    {
        headerName: 'Rubro',
        field: 'rubro',
        colId: 'rubro',
        width: 130,
        sortable: true,
        resizable: true
    },
    {
        headerName: 'Cant. Bulto',
        field: 'cant_bult',
        colId: 'cant_bult',
        width: 115,
        sortable: true,
        resizable: true
    },
    {
        headerName: 'Cant. Valor',
        field: 'cant_valor',
        colId: 'cant_valor',
        width: 115,
        sortable: true,
        resizable: true
    },
    {
        headerName: 'Costo Kilo',
        field: 'precio_unitario',
        colId: 'precio_unitario',
        width: 125,
        sortable: true,
        resizable: true,
        filter: 'agNumberColumnFilter',
        valueFormatter: (params) => {
            if (params.value == null) return '';
            return new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS' }).format(params.value);
        }
    },
    {
        headerName: 'Antigüedad',
        field: 'dias_antiguedad',
        colId: 'dias_antiguedad',
        width: 115,
        sortable: true,
        resizable: true,
        filter: 'agNumberColumnFilter',
        cellRenderer: (params) => {
            if (params.value == null) return '';
            const dias = params.value;
            let badgeColor = '';
            if (dias === 0) badgeColor = 'background: #dcfce7; color: #166534; border: 1px solid #bbf7d0;';
            else if (dias <= 5) badgeColor = 'background: #fef9c3; color: #713f12; border: 1px solid #fef08a;';
            else badgeColor = 'background: #fee2e2; color: #991b1b; border: 1px solid #fecaca;';
            
            const badgeFmt = dias === 0 ? 'Hoy' : `Hace ${dias} d`;
            return `<span class="badge" style="font-size: 0.85em; padding: 2px 8px; border-radius: 4px; font-weight: bold; ${badgeColor}">${badgeFmt}</span>`;
        }
    },
    {
        headerName: 'Última Actualización',
        field: 'dias_actualizacion',
        colId: 'dias_actualizacion',
        width: 155,
        sortable: true,
        resizable: true,
        filter: 'agNumberColumnFilter',
        cellRenderer: (params) => {
            if (params.value == null) return '';
            const dias = params.value;
            let badgeStyle = 'display: inline-flex; align-items: center; font-size: 0.82em; padding: 4px 10px; border-radius: 6px; font-weight: bold; gap: 6px; border: 1px solid; ';
            let dotHtml = '';
            
            if (dias <= 30) {
                // Rango Verde (0 a 30 días)
                badgeStyle += 'background-color: rgba(16, 185, 129, 0.1); color: #34d399; border-color: rgba(16, 185, 129, 0.3);';
                dotHtml = '<span style="width: 6px; height: 6px; border-radius: 50%; display: inline-block; background-color: #34d399;"></span>';
            } else if (dias <= 45) {
                // Rango Ámbar (31 a 45 días)
                badgeStyle += 'background-color: rgba(245, 158, 11, 0.1); color: #fbbf24; border-color: rgba(245, 158, 11, 0.3);';
                dotHtml = '<span style="width: 6px; height: 6px; border-radius: 50%; display: inline-block; background-color: #fbbf24;"></span>';
            } else {
                // Rango Rojo con Pulso Animado (Mayor a 45 días)
                badgeStyle += 'background-color: rgba(244, 63, 94, 0.1); color: #fb7185; border-color: rgba(244, 63, 94, 0.3); box-shadow: 0 0 8px rgba(239, 68, 68, 0.1);';
                dotHtml = `
                    <span style="position: relative; display: inline-flex; width: 6px; height: 6px; align-items: center;">
                        <span style="animation: ping 1s cubic-bezier(0, 0, 0.2, 1) infinite; position: absolute; display: inline-flex; height: 100%; width: 100%; border-radius: 50%; background-color: #fb7185; opacity: 0.75;"></span>
                        <span style="position: relative; display: inline-flex; border-radius: 50%; height: 6px; width: 6px; background-color: #f43f5e;"></span>
                    </span>
                `;
            }
            
            const text = dias === 0 ? 'Hoy' : (dias === 1 ? 'Ayer' : `${dias} días`);
            return `<span style="${badgeStyle}">${dotHtml} • ${text}</span>`;
        }
    },
    {
        headerName: 'Procedencia',
        field: 'procedencia',
        colId: 'procedencia',
        width: 130,
        sortable: true,
        resizable: true,
        hide: true
    },
    {
        headerName: 'Marca',
        field: 'marca',
        colId: 'marca',
        width: 130,
        sortable: true,
        resizable: true,
        hide: true
    },
    {
        headerName: 'Tipo Envase',
        field: 'tipo_envase',
        colId: 'tipo_envase',
        width: 120,
        sortable: true,
        resizable: true,
        hide: true
    },
    {
        headerName: 'Unidad Medida',
        field: 'unidad_medida',
        colId: 'unidad_medida',
        width: 115,
        sortable: true,
        resizable: true,
        hide: true
    },
    {
        headerName: 'Presentación',
        field: 'presentacion',
        colId: 'presentacion',
        width: 120,
        sortable: true,
        resizable: true,
        hide: true
    },
    {
        headerName: 'IVA',
        field: 'iva',
        colId: 'iva',
        width: 90,
        sortable: true,
        resizable: true,
        hide: true
    },
    {
        headerName: 'Promo',
        field: 'promo',
        colId: 'promo',
        width: 110,
        sortable: true,
        resizable: true,
        hide: true
    },
    {
        headerName: 'Descuento',
        field: 'descuento',
        colId: 'descuento',
        width: 110,
        sortable: true,
        resizable: true,
        hide: true
    },
    {
        headerName: 'EAN Unidad',
        field: 'ean_unidad',
        colId: 'ean_unidad',
        width: 125,
        sortable: true,
        resizable: true,
        hide: true
    },
    {
        headerName: 'DUN Bulto',
        field: 'dun_bulto',
        colId: 'dun_bulto',
        width: 125,
        sortable: true,
        resizable: true,
        hide: true
    },
    {
        headerName: 'Certificado',
        field: 'certificado',
        colId: 'certificado',
        width: 120,
        sortable: true,
        resizable: true,
        hide: true
    }
];

const defaultColDef = {
    flex: 1,
    minWidth: 50,
    filter: 'agTextColumnFilter',
    floatingFilter: true,
    filterParams: {
        debounceMs: 500,
        textFormatter: (r) => {
            if (r == null) return null;
            return String(r).toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
        },
        textMatcher: (params) => {
            const filterOption = params.filterOption || params.type;
            const cleanStr = (s) => {
                if (s == null) return "";
                return String(s).toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
            };
            
            const cellValue = cleanStr(params.value);
            const filterText = cleanStr(params.filterText);
            
            if (!filterText) return true;
            if (!cellValue && !filterText.includes('[vacio]')) return false;
            
            if (filterOption === 'contains') {
                const processedFText = filterText.replace(/#/g, ' #');
                const rawTokens = processedFText.split(/\s+/).filter(t => t.length > 0);
                
                for (const rawToken of rawTokens) {
                    if (rawToken === '#') continue;
                    
                    const isNeg = rawToken.startsWith('#');
                    let effectiveToken = rawToken;
                    if (isNeg) effectiveToken = effectiveToken.substring(1);
                    effectiveToken = effectiveToken.replace(/#/g, '');
                    if (effectiveToken.length === 0) continue;
                    
                    if (effectiveToken === '[vacio]') {
                        if (isNeg) {
                            if (cellValue === "") return false;
                        } else {
                            if (cellValue !== "") return false;
                        }
                    } else {
                        let matchFound = false;
                        if (effectiveToken.includes('%')) {
                            let escapedToken = effectiveToken.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
                            let regexStr = escapedToken.replace(/%/g, '(?:^|\\s|$)');
                            let regex = new RegExp(regexStr);
                            matchFound = regex.test(cellValue);
                        } else {
                            matchFound = cellValue.includes(effectiveToken);
                        }
                        
                        if (isNeg) {
                            if (matchFound) return false;
                        } else {
                            if (!matchFound) return false;
                        }
                    }
                }
                return true;
            }
            if (filterOption === 'equals') return cellValue === filterText;
            if (filterOption === 'notEqual') return cellValue !== filterText;
            if (filterOption === 'startsWith') return cellValue.startsWith(filterText);
            if (filterOption === 'endsWith') return cellValue.endsWith(filterText);
            
            return false;
        }
    }
};

const gridOptions = {
    columnDefs: columnDefs,
    defaultColDef: defaultColDef,
    rowSelection: 'multiple',
    rowMultiSelectWithClick: true,
    suppressRowClickSelection: false,
    getRowStyle: (params) => {
        if (params.data && params.data._estado_delta === 'BAJA') {
            return { opacity: 0.5, 'text-decoration': 'line-through' };
        }
        return null;
    },
    isExternalFilterPresent: () => true,
    doesExternalFilterPass: (node) => {
        if (!node.data) return true;
        
        const estado = node.data._estado_delta || 'INTACTO';
        let passEstado = true;
        if (currentExternalFilter === 'VIVOS') {
            passEstado = (estado !== 'BAJA');
        } else if (currentExternalFilter === 'NUEVOS') {
            passEstado = (estado === 'ALTA');
        } else if (currentExternalFilter === 'MODIFICADOS') {
            passEstado = (estado === 'MODIFICADO');
        } else if (currentExternalFilter === 'DISCONTINUADOS') {
            passEstado = (estado === 'BAJA');
        }
        
        if (!passEstado) return false;
        
        if (currentProveedorFilter && currentProveedorFilter !== 'ALL') {
            const proveedor = node.data._proveedor || node.data.nombre_proveedor || '';
            if (String(proveedor).trim() !== String(currentProveedorFilter).trim()) {
                return false;
            }
        }
        
        return true;
    },
    onColumnResized: () => window.guardarGridState(),
    onColumnMoved: () => window.guardarGridState(),
    onColumnVisible: () => window.guardarGridState(),
    onSortChanged: () => window.guardarGridState(),
    onFilterChanged: () => window.updateFmtStatusBar(),
    onModelUpdated: () => window.updateFmtStatusBar(),
    onSelectionChanged: () => {
        if (window.v4GridApi) {
            const count = window.v4GridApi.getSelectedNodes().length;
            document.getElementById('vr-contador-seleccionados').innerText = count;
        }
    }
};

// 🔮 APERTURA DEL VINCULADOR DESDE INGREDIENTES
window.abrirVinculadorReposicionIngrediente = async function() {
    if (!window.activeIngredienteSku || !window.activeIngredienteNombre) {
        Swal.fire('Error', 'No hay ningún ingrediente seleccionado en el desglose.', 'error');
        return;
    }

    // Swal Loader de resolución
    Swal.fire({
        title: 'Resolviendo identidad...',
        text: 'Traduciendo ingrediente al catálogo Búnker...',
        allowOutsideClick: false,
        didOpen: () => {
            Swal.showLoading();
        }
    });

    try {
        // 1. Resolver atómicamente el ID del artículo correspondiente en el Búnker
        const resolveRes = await fetch(`/api/logistica/bunker/reposicion/resolver-articulo?sku=${encodeURIComponent(window.activeIngredienteSku)}&nombre=${encodeURIComponent(window.activeIngredienteNombre)}`);
        
        let resolvedId = window.activeIngredienteSku;
        let resolvedDescripcion = window.activeIngredienteNombre;
        let esMapeoDirecto = true;
        
        if (resolveRes.ok) {
            const resolveJson = await resolveRes.json();
            if (resolveJson.success && resolveJson.articulo_id) {
                resolvedId = resolveJson.articulo_id;
                resolvedDescripcion = resolveJson.descripcion || window.activeIngredienteNombre;
                esMapeoDirecto = false;
                console.log(`🎯 [VINCULADOR-INICIO] Resuelto a Búnker ArticuloID=${resolvedId}`);
            } else {
                console.log(`⚠️ [VINCULADOR-INICIO] No registrado en Búnker. Usando SKU del ingrediente para mapeo directo: ID=${resolvedId}`);
            }
        } else {
            console.warn(`⚠️ [VINCULADOR-INICIO] Error de respuesta de red. Usando SKU del ingrediente para mapeo directo: ID=${resolvedId}`);
        }

        // Guardar artículo de búnker activo (o SKU de ingrediente directo)
        window.activeBunkerArticuloId = resolvedId;
        
        // Cerrar loader
        Swal.close();

        // Setear títulos en el modal
        document.getElementById('vr-articulo-nombre-titulo').innerText = resolvedDescripcion;
        document.getElementById('vr-articulo-id-titulo').innerText = esMapeoDirecto ? `${resolvedId} (Directo)` : resolvedId;

        // Higiene Obligatoria (Clean Slate)
        localStorage.removeItem('lamda_v4_filter_state');
        currentExternalFilter = 'VIVOS';
        currentProveedorFilter = 'ALL';

        const modalContent = document.getElementById('vr-modal-content');
        const maximizeBtn = document.getElementById('vr-btn-maximize');
        if (modalContent) modalContent.classList.remove('vr-maximized');
        if (maximizeBtn) {
            maximizeBtn.innerHTML = '🗖';
            maximizeBtn.title = 'Maximizar';
        }

        document.querySelectorAll('.vr-pill').forEach(pill => {
            pill.classList.remove('active');
            if (pill.getAttribute('data-filter') === 'VIVOS') {
                pill.classList.add('active');
            }
        });

        // Abrir Modal
        document.getElementById('modal-vinculador-reposicion').style.display = 'flex';

        const gridDiv = document.getElementById('vr-ag-grid');
        gridDiv.innerHTML = '<div style="color: #cbd5e1; text-align: center; padding: 40px; font-style: italic;">Cargando catálogo de ofertas de reposición en vivo...</div>';

        // 2. Cargar mapeos activos y cotizaciones
        const mapeoRes = await fetch(`/api/logistica/bunker/reposicion/mapeo/${encodeURIComponent(window.activeBunkerArticuloId)}`);
        if (!mapeoRes.ok) throw new Error('Error al recuperar mapeos locales');
        const mapeoPayload = await mapeoRes.json();
        vr_mapeosActivos = mapeoPayload.data || [];

        const todasRes = await fetch('/api/supabase/reposicion/todas');
        if (!todasRes.ok) throw new Error('Error al cargar catálogo de ofertas remotas');
        vr_todasOfertas = await todasRes.json();

        console.log("🔍 [VINCULADOR-REPOSICION-V4.1] Ofertas cargadas desde Supabase. Total:", vr_todasOfertas.length, "Muestra primer oferta:", vr_todasOfertas[0]);

        vr_todasOfertas.forEach(o => {
            o.cant_value = o.cant_valor;
        });

        // Combo de proveedores
        const selectProveedor = document.getElementById('vr-filtro-proveedor');
        if (selectProveedor) {
            const proveedoresUnicos = [...new Set(vr_todasOfertas.map(o => o.nombre_proveedor || o._proveedor).filter(Boolean))].sort();
            selectProveedor.innerHTML = '<option value="ALL">-- Todos los Proveedores --</option>';
            proveedoresUnicos.forEach(prov => {
                const opt = document.createElement('option');
                opt.value = prov;
                opt.textContent = prov;
                selectProveedor.appendChild(opt);
            });
            selectProveedor.value = 'ALL';
        }

        // Inicializar grilla
        if (window.v4GridApi) {
            try {
                window.v4GridApi.destroy();
            } catch (e) {
                console.warn("⚠️ [VINCULADOR-GRID] Error destruyendo grilla anterior:", e);
            }
            window.v4GridApi = null;
        }
        gridDiv.innerHTML = '';

        window.v4GridReady = false;
        window.v4GridApi = agGrid.createGrid(gridDiv, gridOptions);
        window.v4GridApi.setGridOption('rowData', vr_todasOfertas);

        try {
            const prefRes = await fetch('/api/logistica/bunker/preferencias-ui', { cache: 'no-store' });
            if (prefRes.ok) {
                const prefJson = await prefRes.json();
                const remoteState = prefJson && prefJson.data && prefJson.data.lamda_v4_grid_state;
                if (remoteState !== undefined && remoteState !== null) {
                    const remoteStr = typeof remoteState === 'string' ? remoteState : JSON.stringify(remoteState);
                    if (localStorage.getItem('lamda_v4_grid_state') !== remoteStr) {
                        localStorage.setItem('lamda_v4_grid_state', remoteStr);
                    }
                }
            }
        } catch (_) {}

        window.cargarGridState();
        window.v4GridReady = true;
        window.v4GridApi.setFilterModel(null);

        // Pre-seleccionar
        window.v4GridApi.forEachNode(node => {
            const of = node.data;
            const estaMapeado = vr_mapeosActivos.some(m => 
                String(m.proveedor_id).trim() === String(of.proveedor_id).trim() && 
                String(m.proveedor_producto_codigo).trim().toLowerCase() === String(of.sku_proveedor).trim().toLowerCase()
            );
            if (estaMapeado) {
                node.setSelected(true);
            }
        });

        sincronizarDropdownCampos();
        window.updateFmtStatusBar();

    } catch (err) {
        console.error("❌ [VINCULADOR-INGREDIENTE] Error inicializando grilla:", err);
        Swal.fire('Error de Conexión', `No se pudo inicializar la grilla del catálogo: ${err.message}`, 'error');
    }
};

window.cerrarVinculadorReposicion = function() {
    localStorage.removeItem('lamda_v4_filter_state');
    if (window.v4GridApi) {
        window.v4GridApi.setFilterModel(null);
    }
    document.getElementById('modal-vinculador-reposicion').style.display = 'none';
};

window.guardarVinculacionReposicion = async function() {
    if (!window.activeBunkerArticuloId) return;

    if (!window.v4GridApi) {
        Swal.fire('Error', 'La grilla no está inicializada.', 'error');
        return;
    }

    const selectedNodes = window.v4GridApi.getSelectedNodes();
    const mapeos = selectedNodes.map(node => ({
        proveedor_id: node.data.proveedor_id,
        proveedor_producto_codigo: node.data.sku_proveedor
    }));

    try {
        const res = await fetch(`/api/logistica/bunker/reposicion/mapeo/${encodeURIComponent(window.activeBunkerArticuloId)}`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({ mapeos })
        });

        if (!res.ok) throw new Error('Error al guardar vinculación en la base de datos');
        const resJson = await res.json();

        if (resJson.success) {
            Swal.fire({
                title: '¡Guardado!',
                text: 'Las equivalencias de reposición se guardaron exitosamente.',
                icon: 'success',
                timer: 1500,
                showConfirmButton: false
            });

            localStorage.removeItem('lamda_v4_filter_state');
            window.v4GridApi.setFilterModel(null);

            window.cerrarVinculadorReposicion();

            // ✅ [FASE 4 - VINCULACIÓN INGREDIENTES] Refrescar de inmediato el desglose modal de origen
            if (window.activeIngredienteId) {
                console.log(`🔄 [VINCULADOR-REFRESCO] Refrescando desglose de ingrediente ID=${window.activeIngredienteId}`);
                window.abrirModalDesglose(window.activeIngredienteId);
            }
        } else {
            throw new Error(resJson.error || 'Error desconocido');
        }

    } catch (err) {
        console.error("❌ Error al guardar vinculación:", err);
        Swal.fire('Error', `No se pudo guardar la vinculación: ${err.message}`, 'error');
    }
};

// PERSISTENCIA DE PREFERENCIAS GEOMÉTRICAS
window.guardarGridState = function() {
    if (!window.v4GridApi || !window.v4GridReady) return;
    const state = window.v4GridApi.getColumnState();
    localStorage.setItem('lamda_v4_grid_state', JSON.stringify(state));
    fetch('/api/logistica/bunker/preferencias-ui', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        keepalive: true,
        body: JSON.stringify({ clave: 'lamda_v4_grid_state', valor: state })
    }).catch(() => {});
    console.log("💾 [VINCULADOR-REPOSICION-V4.1] Guardando estado de columnas en localStorage:", state);
};

window.cargarGridState = function() {
    if (!window.v4GridApi) return;
    const prevReady = window.v4GridReady;
    window.v4GridReady = false;
    const stored = localStorage.getItem('lamda_v4_grid_state');
    if (stored) {
        try {
            const state = JSON.parse(stored);
            window.v4GridApi.applyColumnState({ state: state, applyOrder: true });
            console.log("📂 [VINCULADOR-REPOSICION-V4.1] Estado de columnas restaurado desde localStorage:", state);
        } catch (e) {
            console.error('Error al restaurar firma geométrica de AG Grid:', e);
        }
    }
    window.v4GridReady = prevReady;
};

// CONFIGURADOR EN VIVO DE VISIBILIDAD DE CAMPOS
window.toggleColumnaVinculador = function(colId, isVisible) {
    console.log("⚙️ [VINCULADOR-REPOSICION-V4.1] Toggle visibilidad columna:", colId, "Visible:", isVisible);
    if (window.v4GridApi) {
        window.v4GridApi.setColumnsVisible([colId], isVisible);
        window.guardarGridState();
    }
};

window.resetearVisibilidadColumnas = function() {
    if (window.v4GridApi) {
        const defaultColumns = ['sku_proveedor', 'nombre_proveedor', 'descripcion', 'rubro', 'cant_bult', 'cant_valor', 'precio_unitario', 'dias_antiguedad', 'dias_actualizacion'];
        const secondaryColumns = ['procedencia', 'marca', 'tipo_envase', 'unidad_medida', 'presentacion', 'iva', 'promo', 'descuento', 'ean_unidad', 'dun_bulto', 'certificado'];
        
        window.v4GridApi.setColumnsVisible(defaultColumns, true);
        window.v4GridApi.setColumnsVisible(secondaryColumns, false);
        window.guardarGridState();
        sincronizarDropdownCampos();
    }
};

function sincronizarDropdownCampos() {
    if (!window.v4GridApi) return;
    console.log("🔄 [VINCULADOR-REPOSICION-V4.1] Sincronizando estado de checkboxes de campos...");
    
    const columnToChkMap = {
        'sku_proveedor': 'chk-col-sku',
        'nombre_proveedor': 'chk-col-prov',
        'descripcion': 'chk-col-desc',
        'rubro': 'chk-col-rubro',
        'cant_bult': 'chk-col-cant-bult',
        'cant_valor': 'chk-col-cant-valor',
        'precio_unitario': 'chk-col-costo',
        'dias_antiguedad': 'chk-col-ant',
        'dias_actualizacion': 'chk-col-ultact',
        'procedencia': 'chk-col-procedencia',
        'marca': 'chk-col-marca',
        'tipo_envase': 'chk-col-tipo-envase',
        'unidad_medida': 'chk-col-unidad-medida',
        'presentacion': 'chk-col-presentacion',
        'iva': 'chk-col-iva',
        'promo': 'chk-col-promo',
        'descuento': 'chk-col-descuento',
        'ean_unidad': 'chk-col-ean-unidad',
        'dun_bulto': 'chk-col-dun-bulto',
        'certificado': 'chk-col-certificado'
    };
    
    const state = window.v4GridApi.getColumnState();
    
    Object.entries(columnToChkMap).forEach(([colId, chkId]) => {
        const colState = state.find(s => s.colId === colId);
        const isVisible = colState ? !colState.hide : true;
        
        const chk = document.getElementById(chkId);
        if (chk) {
            chk.checked = isVisible;
        }
    });
}

window.toggleDropdownCampos = function(event) {
    event.stopPropagation();
    const dropdown = document.getElementById('vr-dropdown-campos');
    const isHidden = dropdown.style.display === 'none' || !dropdown.style.display;
    dropdown.style.display = isHidden ? 'flex' : 'none';
};

document.addEventListener('click', function(event) {
    const dropdown = document.getElementById('vr-dropdown-campos');
    if (dropdown && dropdown.style.display === 'flex') {
        const button = event.target.closest('button');
        const container = event.target.closest('#vr-dropdown-campos');
        if (!container && (!button || !button.innerText.includes('Campos'))) {
            dropdown.style.display = 'none';
        }
    }

    // Cerrar menú desplegable de configuración monetaria al hacer clic afuera
    const configDropdown = document.getElementById('dropdown-config-monetario');
    if (configDropdown && configDropdown.style.display === 'block') {
        const gearBtn = event.target.closest('#btn-config-monetario');
        const container = event.target.closest('#dropdown-config-monetario');
        if (!container && !gearBtn) {
            configDropdown.style.display = 'none';
        }
    }
});

window.setExternalFilter = function(filterType) {
    currentExternalFilter = filterType;
    document.querySelectorAll('.vr-pill').forEach(pill => {
        pill.classList.remove('active');
        if (pill.getAttribute('data-filter') === filterType) {
            pill.classList.add('active');
        }
    });
    if (window.v4GridApi) {
        window.v4GridApi.onFilterChanged();
    }
};

window.onProveedorFilterChanged = function() {
    const selectProveedor = document.getElementById('vr-filtro-proveedor');
    if (selectProveedor) {
        currentProveedorFilter = selectProveedor.value;
        if (window.v4GridApi) {
            window.v4GridApi.onFilterChanged();
        }
    }
};

window.toggleMaximizarVinculador = function() {
    const modalContent = document.getElementById('vr-modal-content');
    const maximizeBtn = document.getElementById('vr-btn-maximize');
    if (!modalContent || !maximizeBtn) return;
    
    const isMaximized = modalContent.classList.toggle('vr-maximized');
    if (isMaximized) {
        maximizeBtn.innerHTML = '🗗';
        maximizeBtn.title = 'Restaurar';
    } else {
        maximizeBtn.innerHTML = '🗖';
        maximizeBtn.title = 'Maximizar';
    }
};

window.updateFmtStatusBar = function() {
    if (!window.v4GridApi) return;
    
    const count = window.v4GridApi.getDisplayedRowCount();
    document.getElementById('fmtTotalVisualizados').innerText = count;
    
    let maxTimestamp = 0;
    let providerCount = new Set();
    
    window.v4GridApi.forEachNodeAfterFilterAndSort(node => {
        if (node.data && node.data._timestamp) {
            const ts = new Date(node.data._timestamp).getTime();
            if (ts > maxTimestamp) maxTimestamp = ts;
        }
        if (node.data && node.data._proveedor) {
            providerCount.add(node.data._proveedor);
        }
    });
    
    const txtDate = document.getElementById('fmtUltimaExtraccion');
    if (maxTimestamp > 0) {
        let diffDays = Math.floor((new Date() - maxTimestamp) / (1000 * 60 * 60 * 24));
        const dateStr = new Date(maxTimestamp).toLocaleDateString('es-AR', {
            day: '2-digit', month: '2-digit', year: 'numeric',
            hour: '2-digit', minute: '2-digit'
        });
        const daysStr = diffDays === 0 ? "Hoy" : `Hace ${diffDays} ${diffDays === 1 ? 'día' : 'días'}`;
        
        if (providerCount.size === 1) {
            txtDate.innerHTML = `
                <span class="text-blue-400 font-bold">${Array.from(providerCount)[0]}</span>: 
                <span class="tracking-wide">${dateStr}</span> 
                <span class="text-[9px] text-slate-500 font-normal">(${daysStr})</span> 
                <span class="ml-2 inline-flex items-center gap-1 bg-blue-900/40 text-blue-400 border border-blue-500/30 px-2 py-0.5 rounded text-[9px] font-bold tracking-widest uppercase">
                    ${count} registros
                </span>`;
        } else {
            txtDate.innerHTML = `${dateStr} <span class="text-[9px] text-slate-500 font-normal">(${daysStr})</span>`;
        }
    } else {
        txtDate.innerText = '--';
    }
};

// ✅ COSTO PATRÓN HITL - ACTUALIZACIÓN DE REFERENCIA (Comentarios en español según políticas)
// Esta función gestiona el guardado interactivo (HITL) de los costos de referencia
// seleccionados por el usuario desde las tres opciones paralelas del modal.
window.fijarCostoPatronRef = async function(tipo) {
    const ingredienteId = window.activeIngredienteId;
    if (!ingredienteId) return;

    let nuevoCosto = 0;
    if (tipo === 'lote') {
        const lotes = window.activeIngredienteLotes || [];
        if (lotes.length > 0) {
            nuevoCosto = parseFloat(lotes[lotes.length - 1].costo_kilo || 0);
        } else {
            alert('No hay lotes disponibles para este ingrediente.');
            return;
        }
    } else if (tipo === 'reposicion') {
        if (typeof window.ultimoCostoReposicionResolved === 'number' && window.ultimoCostoReposicionResolved !== null) {
            nuevoCosto = window.ultimoCostoReposicionResolved;
        } else {
            alert('No hay costo de reposición disponible.');
            return;
        }
    } else if (tipo === 'formula') {
        if (typeof window.ultimoCostoFormulaResolved === 'number' && window.ultimoCostoFormulaResolved !== null) {
            nuevoCosto = window.ultimoCostoFormulaResolved;
        } else {
            alert('No hay costo de fórmula disponible para este ingrediente.');
            return;
        }
    } else if (tipo === 'articulo_vinculado') {
        if (typeof window.ultimoCostoArticuloVinculadoResolved === 'number' && window.ultimoCostoArticuloVinculadoResolved !== null) {
            nuevoCosto = window.ultimoCostoArticuloVinculadoResolved;
        } else {
            alert('No hay costo de artículo vinculado disponible.');
            return;
        }
    } else if (tipo === 'manual') {
        const input = document.getElementById('input-costo-manual');
        nuevoCosto = parseFloat(input.value || 0);
        if (isNaN(nuevoCosto) || nuevoCosto < 0) {
            alert('Por favor ingrese un costo manual válido (mayor o igual a 0).');
            return;
        }
    }

    try {
        const response = await fetch(`/api/produccion/ingredientes/${ingredienteId}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ costo_patron: nuevoCosto })
        });

        if (!response.ok) throw new Error('Error al actualizar el costo patrón');

        // Recargar datos para obtener cálculos dinámicos de valorizacion
        await recargarDatosMantenendoFiltros();

        // Encontrar ingrediente en los datos recargados
        const ingredienteActualizado = ingredientesOriginales.find(ing => (ing.ingrediente_id || ing.id) === ingredienteId);
        if (ingredienteActualizado) {
            document.getElementById('desglose-costo-patron-activo').textContent = `$ ${parseFloat(ingredienteActualizado.costo_patron || 0).toLocaleString('es-AR', {minimumFractionDigits: 2, maximumFractionDigits: 2})}`;
            document.getElementById('desglose-valorizacion-total').textContent = `$ ${parseFloat(ingredienteActualizado.valorizacion_total || 0).toLocaleString('es-AR', {minimumFractionDigits: 2, maximumFractionDigits: 2})}`;
        }

        alert('Costo patrón actualizado y valorización recalculada con éxito.');
    } catch (err) {
        console.error('Error actualizando costo patrón:', err);
        alert('No se pudo guardar el costo patrón.');
    }
};

// ⚙️ DESPLEGABLE DE CONFIGURACIÓN FINANCIERA (CONMUTADOR DE PRECIOS Y VALORES)
window.toggleConfigDropdown = function(event) {
    event.stopPropagation();
    const dropdown = document.getElementById('dropdown-config-monetario');
    if (dropdown) {
        const isHidden = dropdown.style.display === 'none' || !dropdown.style.display;
        dropdown.style.display = isHidden ? 'block' : 'none';
    }
};

// 🔌 DESVINCULACIÓN DINÁMICA DE OFERTA EN DESGLOSE (Comentarios en español)
window.desvincularOfertaDirecta = async function(event, proveedorId, skuProveedor) {
    if (event) event.stopPropagation();
    if (!window.activeBunkerArticuloId) {
        Swal.fire('Error', 'No hay un identificador de vinculación activo.', 'error');
        return;
    }

    const confirmResult = await Swal.fire({
        title: '¿Desvincular Oferta?',
        text: 'Se romperá el vínculo lógico con esta cotización de la Tabla Maestra.',
        icon: 'warning',
        showCancelButton: true,
        confirmButtonColor: '#ef4444',
        cancelButtonColor: '#64748b',
        confirmButtonText: 'Sí, desvincular',
        cancelButtonText: 'Cancelar'
    });

    if (!confirmResult.isConfirmed) return;

    try {
        // 1. Obtener mapeos locales guardados para este identificador
        const mapeoRes = await fetch(`/api/logistica/bunker/reposicion/mapeo/${encodeURIComponent(window.activeBunkerArticuloId)}`);
        if (!mapeoRes.ok) throw new Error('Error al recuperar mapeos existentes');
        const mapeoJson = await mapeoRes.json();
        const mappings = mapeoJson.data || [];

        // 2. Filtrar el mapeo específico que se quiere eliminar (comparación exacta case-insensitive)
        const filteredMappings = mappings.filter(m => 
            !(String(m.proveedor_id).trim() === String(proveedorId).trim() && 
              String(m.proveedor_producto_codigo).trim().toLowerCase() === String(skuProveedor).trim().toLowerCase())
        );

        // 3. Enviar de vuelta el array filtrado al servidor
        const res = await fetch(`/api/logistica/bunker/reposicion/mapeo/${encodeURIComponent(window.activeBunkerArticuloId)}`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({ mapeos: filteredMappings })
        });

        if (!res.ok) throw new Error('Error al romper la vinculación en el servidor');
        const resJson = await res.json();

        if (resJson.success) {
            Swal.fire({
                title: 'Desvinculado',
                text: 'La oferta se ha desvinculado con éxito.',
                icon: 'success',
                timer: 1500,
                showConfirmButton: false
            });

            // Refrescar modal de desglose
            if (window.activeIngredienteId) {
                window.abrirModalDesglose(window.activeIngredienteId);
            }
        }
    } catch (err) {
        console.error("❌ [DESVINCULAR-OFERTA] Error:", err);
        Swal.fire('Error', 'No se pudo desvincular la oferta: ' + err.message, 'error');
    }
};

// ⚡ ACELERADOR DE UX: Autofill por Clic (Macros de Carga Rápida)
document.addEventListener('click', function(event) {
    // 1. Clic en costo-ref-lote, costo-ref-reposicion o costo-ref-formula (Comentarios en español)
    const targetRef = event.target.closest('#costo-ref-lote, #costo-ref-reposicion, #costo-ref-formula');
    if (targetRef) {
        const valor = targetRef.getAttribute('data-valor');
        if (valor) {
            const inputManual = document.getElementById('input-costo-manual');
            if (inputManual) {
                inputManual.value = parseFloat(valor).toFixed(2);
                console.log(`⚡ [Autofill] Copiado valor de referencia ${valor} al input-costo-manual`);
            }
        }
    }

    // 2. Clic en precio-clickeable-repo (Ofertas)
    const targetRepo = event.target.closest('.precio-clickeable-repo');
    if (targetRepo) {
        const valor = targetRepo.getAttribute('data-valor');
        if (valor) {
            const inputManual = document.getElementById('input-costo-manual');
            if (inputManual) {
                inputManual.value = parseFloat(valor).toFixed(2);
                console.log(`⚡ [Autofill] Copiado valor de reposición ${valor} al input-costo-manual`);
            }
        }
    }

    // 3. Clic en costo-ref-bunker-clickeable (Tarjetas dinámicas de Búnker)
    const targetBunker = event.target.closest('.costo-ref-bunker-clickeable');
    if (targetBunker) {
        const valor = targetBunker.getAttribute('data-valor');
        if (valor) {
            const inputManual = document.getElementById('input-costo-manual');
            if (inputManual) {
                inputManual.value = parseFloat(valor).toFixed(2);
                console.log(`⚡ [Autofill] Copiado valor de artículo Búnker ${valor} al input-costo-manual`);
            }
        }
    }
});

// ✅ FIJACIÓN DIRECTA DE COSTO PATRÓN (HITL) DESDE TARJETAS BÚNKER
window.fijarCostoPatronValor = async function(valor) {
    const ingredienteId = window.activeIngredienteId;
    if (!ingredienteId) return;

    const nuevoCosto = parseFloat(valor);
    if (isNaN(nuevoCosto) || nuevoCosto < 0) {
        alert('Costo inválido.');
        return;
    }

    try {
        const response = await fetch(`/api/produccion/ingredientes/${ingredienteId}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ costo_patron: nuevoCosto })
        });

        if (!response.ok) throw new Error('Error al actualizar el costo patrón');

        // Recargar datos principales para mantener consistencia en la grilla
        await recargarDatosMantenendoFiltros();

        // Obtener fresh data para actualizar la UI del modal de desglose
        const freshRes = await fetch(`/api/produccion/ingredientes/${ingredienteId}`);
        if (freshRes.ok) {
            const freshData = await freshRes.json();
            document.getElementById('desglose-costo-patron-activo').textContent = `$ ${parseFloat(freshData.costo_patron || 0).toLocaleString('es-AR', {minimumFractionDigits: 2, maximumFractionDigits: 2})}`;
            document.getElementById('desglose-valorizacion-total').textContent = `$ ${parseFloat(freshData.valorizacion_total || 0).toLocaleString('es-AR', {minimumFractionDigits: 2, maximumFractionDigits: 2})}`;
        }

        alert('Costo patrón actualizado y valorización recalculada con éxito.');
    } catch (err) {
        console.error('Error actualizando costo patrón:', err);
        alert('No se pudo guardar el costo patrón.');
    }
};

// ✅ DESVINCULACIÓN INDIVIDUAL DE ARTÍCULO BÚNKER (Relación intermedia)
window.desvincularArticuloBunker = async function(articuloId) {
    const ingredienteId = window.activeIngredienteId;
    if (!ingredienteId || !articuloId) return;

    const confirmResult = await Swal.fire({
        title: '¿Desvincular artículo?',
        text: 'Se romperá la asociación con este artículo del catálogo Búnker.',
        icon: 'warning',
        showCancelButton: true,
        confirmButtonColor: '#ef4444',
        cancelButtonColor: '#64748b',
        confirmButtonText: 'Sí, desvincular',
        cancelButtonText: 'Cancelar'
    });

    if (!confirmResult.isConfirmed) return;

    try {
        const response = await fetch(`/api/produccion/ingredientes/${ingredienteId}/bunker-articulos/${articuloId}`, {
            method: 'DELETE'
        });

        if (!response.ok) throw new Error('Error al desvincular el artículo');

        // Recargar datos y refrescar modal
        await recargarDatosMantenendoFiltros();
        await window.abrirModalDesglose(ingredienteId);

        Swal.fire({
            title: 'Desvinculado',
            text: 'El artículo Búnker se ha desvinculado con éxito.',
            icon: 'success',
            timer: 1500,
            showConfirmButton: false
        });
    } catch (err) {
        console.error('Error al desvincular artículo búnker:', err);
        Swal.fire('Error', 'No se pudo desvincular el artículo: ' + err.message, 'error');
    }
};

// ✅ AUTOCOMPLETE PREDICTIVO EN CALIENTE PARA BÚSQUEDA Y ASOCIACIÓN BÚNKER
document.addEventListener('DOMContentLoaded', () => {
    // Usar delegación o inicialización directa sobre elementos del DOM
    const initAutocomplete = () => {
        const inputBuscar = document.getElementById('buscar-articulo-bunker');
        const listaResultados = document.getElementById('lista-resultados-bunker');

        if (!inputBuscar || !listaResultados) return;

        // Limpiar handlers anteriores si se reinicializa
        const inputClone = inputBuscar.cloneNode(true);
        inputBuscar.parentNode.replaceChild(inputClone, inputBuscar);

        let timeoutBusqueda = null;

        inputClone.addEventListener('input', (e) => {
            const query = e.target.value.trim();

            clearTimeout(timeoutBusqueda);

            if (query.length < 2) {
                listaResultados.style.display = 'none';
                listaResultados.innerHTML = '';
                return;
            }

            timeoutBusqueda = setTimeout(async () => {
                try {
                    const res = await fetch(`/api/produccion/bunker-articulos/buscar?q=${encodeURIComponent(query)}`);
                    if (!res.ok) throw new Error('Error en búsqueda');

                    const articulos = await res.json();
                    
                    if (articulos.length === 0) {
                        listaResultados.innerHTML = `<div style="padding: 10px; color: #64748b; font-style: italic; font-size: 0.88rem;">No se encontraron artículos.</div>`;
                        listaResultados.style.display = 'block';
                        return;
                    }

                    listaResultados.innerHTML = articulos.map(art => {
                        const costo = parseFloat(art.costo_base || 0);
                        const nombreOpt = art.descripcion_generada || art.descripcion || '';
                        return `
                            <div class="opcion-bunker-resultado" data-codigo="${art.codigo}" data-descripcion="${nombreOpt.replace(/"/g, '&quot;')}" style="padding: 8px 12px; border-bottom: 1px solid #f1f5f9; cursor: pointer; transition: background 0.15s; font-size: 0.88rem; display: flex; justify-content: space-between; align-items: center;" onmouseover="this.style.background='#f1f5f9'" onmouseout="this.style.background='white'">
                                <div style="display: flex; flex-direction: column;">
                                    <span style="font-weight: 700; color: #1e293b;">${art.codigo} - ${nombreOpt}</span>
                                </div>
                                <span style="font-weight: bold; color: #166534; font-family: monospace;">$ ${costo.toLocaleString('es-AR', {minimumFractionDigits: 2, maximumFractionDigits: 2})}/kg</span>
                            </div>
                        `;
                    }).join('');

                    listaResultados.style.display = 'block';

                    // Agregar listeners a las opciones
                    listaResultados.querySelectorAll('.opcion-bunker-resultado').forEach(elem => {
                        elem.addEventListener('click', async () => {
                            const codigo = elem.getAttribute('data-codigo');
                            const ingredienteId = window.activeIngredienteId;

                            if (!ingredienteId || !codigo) return;

                            try {
                                const linkRes = await fetch(`/api/produccion/ingredientes/${ingredienteId}/bunker-articulos`, {
                                    method: 'POST',
                                    headers: { 'Content-Type': 'application/json' },
                                    body: JSON.stringify({ bunker_articulo_id: codigo })
                                });

                                if (!linkRes.ok) throw new Error('Error al vincular el artículo');

                                inputClone.value = '';
                                listaResultados.style.display = 'none';
                                listaResultados.innerHTML = '';

                                // Recargar y refrescar
                                await recargarDatosMantenendoFiltros();
                                await window.abrirModalDesglose(ingredienteId);

                                Swal.fire({
                                    title: 'Vinculado',
                                    text: 'Artículo del Búnker vinculado correctamente.',
                                    icon: 'success',
                                    timer: 1500,
                                    showConfirmButton: false
                                });
                            } catch (err) {
                                console.error('Error al vincular artículo búnker:', err);
                                Swal.fire('Error', 'No se pudo vincular el artículo: ' + err.message, 'error');
                            }
                        });
                    });

                } catch (err) {
                    console.error('Error en autocomplete artículos búnker:', err);
                }
            }, 300);
        });

        // Ocultar lista al hacer clic fuera
        document.addEventListener('click', (e) => {
            if (e.target !== inputClone && e.target !== listaResultados && !listaResultados.contains(e.target)) {
                listaResultados.style.display = 'none';
            }
        });
    };

    // Inicializar al cargar la página
    initAutocomplete();

    // Re-inicializar cuando se abra el modal para asegurar que el clon de inputs funcione
    const oldAbrirModalDesglose = window.abrirModalDesglose;
    window.abrirModalDesglose = async function(ingredienteId) {
        await oldAbrirModalDesglose(ingredienteId);
        initAutocomplete();
    };
});

/**
 * 🔗 BUSCADOR E INTERACTIVIDAD DE VINCULACIÓN COMERCIAL (INGREDIENTE -> ARTÍCULO VENTA)
 */
window.abrirBuscadorArticuloDesglose = async function() {
    const ingredienteId = window.activeIngredienteId;
    if (!ingredienteId) return;

    try {
        Swal.fire({
            title: 'Cargando Artículos...',
            text: 'Obteniendo catálogo del Búnker...',
            allowOutsideClick: false,
            didOpen: () => Swal.showLoading()
        });

        // Obtener catálogo de artículos comerciales desde el búnker
        const resSim = await fetch('/api/produccion/simulacion/inicializar');
        const dataSim = await resSim.json();
        
        // El array correcto de artículos según la inicialización de la simulación
        const articulos = dataSim.articulosBunker || dataSim.articulos_bunker || [];
        
        if (articulos.length === 0) {
            Swal.fire('Catálogo Vacío', 'No se encontraron artículos comerciales en el Búnker.', 'warning');
            return;
        }

        // Crear la UI de búsqueda
        let selectedSku = null;
        let selectedDesc = "";
        
        const showSearchModal = () => {
            Swal.fire({
                title: '🔗 Vincular Artículo Comercial',
                html: `
                    <div style="text-align: left; font-size: 0.9em; color: #475569; margin-bottom: 12px; line-height: 1.4;">
                        Seleccione el artículo de venta local del cual este ingrediente simple heredará su costo base de reposición.
                    </div>
                    <input id="swal-buscador-art" type="text" placeholder="🔍 Escriba nombre, variedad o SKU del artículo..." class="swal2-input" style="width: 90%; margin: 8px auto; display: block; font-size: 0.95em; padding: 10px; border-radius: 6px;">
                    <div id="swal-art-resultados" style="max-height: 250px; overflow-y: auto; margin-top: 10px; border: 1px solid #cbd5e1; border-radius: 6px; background: #f8fafc; text-align: left;">
                        <div style="padding: 10px; text-align: center; color: #64748b; font-style: italic; font-size: 0.85em;">Cargando artículos disponibles...</div>
                    </div>
                `,
                showCancelButton: true,
                confirmButtonText: 'Vincular Artículo 🔗',
                cancelButtonText: 'Cancelar ❌',
                confirmButtonColor: '#ff9800',
                cancelButtonColor: '#64748b',
                preConfirm: () => {
                    if (!selectedSku) {
                        Swal.showValidationMessage('Debe seleccionar un artículo de la lista clickeándolo.');
                        return false;
                    }
                    return { sku: selectedSku, desc: selectedDesc };
                },
                didOpen: () => {
                    const inputSearch = document.getElementById('swal-buscador-art');
                    const resultsDiv = document.getElementById('swal-art-resultados');
                    
                    const normalizarBusqArt = (txt) => String(txt || '')
                        .normalize('NFD')
                        .replace(/[\u0300-\u036f]/g, '')
                        .toLowerCase();

                    const resolverCostoKiloArticulo = (art) => {
                        const listasArt = (dataSim.articulosListas || []).filter(l => l.articulo_numero === art.articulo_id);
                        listasArt.sort((x, y) => (Number(Boolean(y.es_patron)) - Number(Boolean(x.es_patron))) || ((x.lista_id || 999) - (y.lista_id || 999)));
                        const laSobrescrito = listasArt.find(l => parseFloat(l.costo_base_sobrescrito || 0) > 0);
                        const laOp = listasArt.find(l => !l.exencion_operativa);
                        const ku = parseFloat(art.kilos_unidad || 1) || 1;
                        const costoBaseKg = laSobrescrito
                            ? parseFloat(laSobrescrito.costo_base_sobrescrito)
                            : (parseFloat(art.costo_base || 0) / ku);
                        const costoOpKg = laOp ? (parseFloat(laOp.costo_tiempo || 0) / ku) : 0;
                        return costoBaseKg + costoOpKg;
                    };

                    const renderFiltered = (query) => {
                        const searchTokens = normalizarBusqArt(query).trim().split(/\s+/).filter(Boolean);

                        let filtered = [];
                        if (searchTokens.length === 0) {
                            filtered = articulos.slice(0, 25);
                        } else {
                            filtered = articulos.filter(a => {
                                const haystack = normalizarBusqArt(
                                    `${a.articulo_id || ''} ${a.descripcion || ''} ${a.descripcion_generada || ''} ${a.nombre_lomasoft || ''}`
                                );
                                return searchTokens.every(token => {
                                    if (token === 'ap') {
                                        return haystack.includes('ap') || haystack.includes('articulo puente');
                                    }
                                    const stem = token.length >= 5 ? token.replace(/(as|os|[ao])$/, '') : token;
                                    const term = stem.length >= 4 ? stem : token;
                                    return haystack.includes(term);
                                });
                            }).slice(0, 50);
                        }
                        
                        if (filtered.length === 0) {
                            resultsDiv.innerHTML = '<div style="padding: 10px; text-align: center; color: #ef4444; font-style: italic; font-size: 0.85em;">No se encontraron artículos coincidentes.</div>';
                            return;
                        }
                        
                        resultsDiv.innerHTML = filtered.map(a => {
                            const isSel = selectedSku === a.articulo_id;
                            const activeBg = isSel ? 'background: #ffedd5; border-left: 4px solid #f97316; font-weight: bold;' : '';
                            const titulo = a.descripcion_generada || a.descripcion || a.nombre_lomasoft || a.articulo_id;
                            const subtitulo = a.descripcion || a.nombre_lomasoft || "";
                            const costoMostrarKg = resolverCostoKiloArticulo(a);
                            const ku = parseFloat(a.kilos_unidad || 1) || 1;
                            
                            return `
                                <div class="swal-art-item" data-sku="${a.articulo_id}" data-desc="${titulo.replace(/"/g, '&quot;')}" style="padding: 10px 12px; border-bottom: 1px solid #e2e8f0; cursor: pointer; transition: background 0.2s; display: flex; justify-content: space-between; align-items: center; ${activeBg}" 
                                     onmouseover="this.style.background='#f1f5f9'" 
                                     onmouseout="this.style.background='${isSel ? '#ffedd5' : 'transparent'}'">
                                    <div style="display: flex; flex-direction: column; gap: 2px; text-align: left;">
                                        <span style="color: #1e293b; font-weight: 600; font-size: 0.92em;">${titulo}</span>
                                        <span style="color: #64748b; font-size: 0.78em; font-weight: 500;">
                                            Código: <b style="color: #c2410c; font-family: monospace;">${a.articulo_id}</b>${ku !== 1 ? ` (${ku}kg)` : ''}
                                            ${subtitulo ? ` | <span style="font-style: italic; color: #475569;">${subtitulo}</span>` : ''}
                                        </span>
                                    </div>
                                    <span style="color: #15803d; font-weight: bold; font-family: monospace; font-size: 0.96em; background: #dcfce7; padding: 2px 6px; border-radius: 4px; flex-shrink: 0;">$ ${costoMostrarKg.toLocaleString('es-AR', {minimumFractionDigits: 2, maximumFractionDigits: 2})}/kg</span>
                                </div>
                            `;
                        }).join('');
                        
                        // Agregar eventos click a los items
                        resultsDiv.querySelectorAll('.swal-art-item').forEach(item => {
                            item.addEventListener('click', () => {
                                selectedSku = item.getAttribute('data-sku');
                                selectedDesc = item.getAttribute('data-desc');
                                
                                // Volver a renderizar para marcar el seleccionado
                                renderFiltered(inputSearch.value);
                            });
                        });
                    };
                    
                    // Renderizar inicial (primeros 25)
                    renderFiltered("");
                    
                    // Buscar al escribir
                    inputSearch.addEventListener('input', (e) => {
                        renderFiltered(e.target.value);
                    });
                    
                    inputSearch.focus();
                }
            }).then(async (result) => {
                if (result.isConfirmed && result.value) {
                    const { sku } = result.value;
                    
                    Swal.fire({
                        title: 'Vinculando...',
                        text: `Guardando relación con artículo comercial ${sku}...`,
                        allowOutsideClick: false,
                        didOpen: () => Swal.showLoading()
                    });
                    
                    try {
                        const response = await fetch(`/api/produccion/ingredientes/${ingredienteId}`, {
                            method: 'PUT',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({ articulo_vinculado_numero: sku })
                        });
                        
                        if (response.ok) {
                            if (typeof window.recargarDatosMantenendoFiltros === 'function') {
                                await window.recargarDatosMantenendoFiltros();
                            }
                            
                            Swal.fire({
                                title: '¡Vínculo Guardado!',
                                text: 'El ingrediente se ha enlazado con el artículo comercial correctamente.',
                                icon: 'success',
                                timer: 1200,
                                showConfirmButton: false
                            });
                            
                            await window.abrirModalDesglose(ingredienteId);
                        } else {
                            const err = await response.json().catch(() => ({}));
                            Swal.fire('Error', err.error || 'No se pudo guardar la vinculación.', 'error');
                        }
                    } catch (putErr) {
                        console.error('Error guardando vinculación de artículo:', putErr);
                        Swal.fire('Error de Conexión', 'No se pudo comunicar con el servidor al guardar la vinculación.', 'error');
                    }
                }
            });
        };
        
        showSearchModal();
    } catch (err) {
        console.error("Error al abrir vinculador de artículos:", err);
        Swal.fire('Error de Conexión', 'No se pudo obtener la lista de artículos del Búnker.', 'error');
    }
};

window.desvincularArticuloDesglose = async function() {
    const ingredienteId = window.activeIngredienteId;
    if (!ingredienteId) return;
    
    const confirm = await Swal.fire({
        title: '¿Desvincular Artículo Comercial?',
        text: 'El ingrediente dejará de heredar el costo de venta de este artículo.',
        icon: 'warning',
        showCancelButton: true,
        confirmButtonText: 'Sí, desvincular ❌',
        cancelButtonText: 'Cancelar',
        confirmButtonColor: '#ef4444',
        cancelButtonColor: '#64748b'
    });
    
    if (confirm.isConfirmed) {
        Swal.fire({
            title: 'Desvinculando...',
            allowOutsideClick: false,
            didOpen: () => Swal.showLoading()
        });
        
        try {
            const response = await fetch(`/api/produccion/ingredientes/${ingredienteId}`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ articulo_vinculado_numero: null })
            });
            
            if (response.ok) {
                // Sincronizar grilla local
                if (typeof window.recargarDatosMantenendoFiltros === 'function') {
                    await window.recargarDatosMantenendoFiltros();
                }
                
                Swal.fire({
                    title: '¡Vínculo Eliminado!',
                    icon: 'success',
                    timer: 1500,
                    showConfirmButton: false
                });
                
                // Refrescar modal desglose
                window.abrirModalDesglose(ingredienteId);
            } else {
                Swal.fire('Error', 'No se pudo remover el vínculo.', 'error');
            }
        } catch (err) {
            console.error("Error desvinculando:", err);
            Swal.fire('Error', 'No se pudo establecer comunicación con el servidor.', 'error');
        }
    }
};



