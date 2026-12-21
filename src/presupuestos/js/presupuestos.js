/**
 * MÓDULO DE PRESUPUESTOS - FRONTEND COMPLETO
 * Gestiones Lamda - v2.0 con Google Sheets
 * 
 * Maneja la lógica del frontend para el módulo de presupuestos
 */

console.log('🔍 [PRESUPUESTOS-JS] Inicializando módulo frontend completo...');

// Autocarga inicial de la grilla al abrir la pantalla
const AUTOLOAD_ON_START = true;
function autoCargarAlAbrir() {
    if (window.__presupuestosAutocargados) return;
    window.__presupuestosAutocargados = true;
    console.log('[PRESUPUESTOS-JS] Autocarga inicial → cargando datos con filtros restaurados');
    // Pequeño defer para asegurar que los listeners ya están bindeados
    // Si hay filtros guardados, cargar con maintainFilters=true para aplicarlos
    const hayFiltrosGuardados = sessionStorage.getItem('presupuestos_filtros_activos');
    setTimeout(() => {
        handleCargarDatos(1, hayFiltrosGuardados ? true : false);
    }, 100);
}

// Configuración global
const CONFIG = {
    API_BASE_URL: '/api/presupuestos',
    MESSAGES_TIMEOUT: 5000,
    RETRY_ATTEMPTS: 3,
    RETRY_DELAY: 1000
};

// ===== ENDPOINTS SEGUROS (NO TOCAR ORDEN) =====
try { window.CONFIG = window.CONFIG || {}; } catch (_) { /* ignore en no-browser */ }

const API_BASE = (
    (typeof window !== 'undefined' &&
        window.CONFIG &&
        typeof window.CONFIG.API_BASE_URL === 'string' &&
        window.CONFIG.API_BASE_URL.trim())
        ? window.CONFIG.API_BASE_URL
        : (typeof CONFIG !== 'undefined' &&
            typeof CONFIG.API_BASE_URL === 'string' &&
            CONFIG.API_BASE_URL.trim()
            ? CONFIG.API_BASE_URL
            : '/api/presupuestos')
).replace(/\/+$/, '');

const URLS = {
    HEALTH: API_BASE + '/health',
    AUTH_STATUS: API_BASE + '/sync/auth/status',
    ESTADISTICAS: API_BASE + '/estadisticas',
    ESTADOS: API_BASE + '/estados',
    CORREGIR_FECHAS: API_BASE + '/sync/corregir-fechas',
    PUSH_ALTAS: API_BASE + '/sync/push-altas',
    SYNC_BIDIRECCIONAL: API_BASE + '/sync/bidireccional-safe',  // NUEVO: endpoint tolerante a cuotas
    LIST: (qs) => API_BASE + '/?' + (qs || ''),
    DETALLES: (id) => API_BASE + '/' + id + '/detalles',
    PRESUPUESTO: (id) => API_BASE + '/' + id,
    CLIENTES_SUG: (q) => API_BASE + '/clientes/sugerencias?q=' + encodeURIComponent(q || '')
};

console.log('[PRESUPUESTOS-JS] API_BASE →', API_BASE);
console.log('[PRESUPUESTOS-JS] URL corregir-fechas →', URLS.CORREGIR_FECHAS);



// Estado global de la aplicación - Orden por fecha DESC + paginación + Estado – 2024-12-19
// Estado global de la aplicación
const PRESET_FILTROS_EMPTY = {
    categoria: '',
    concepto: '',
    clienteId: '',
    clienteName: '',
    presupuestoId: '',
    articulo: '',
    canal_origen: '',
    canal_facturacion: '',
    estado: []
};

let appState = {
    presupuestos: [],
    categorias: [],
    estados: [],
    estadisticas: null,

    // Estado de Tabs
    activeTab: 'ventas', // 'ventas' | 'retiros'

    // Filtros activos (se sobrescriben al cambiar de tab)
    filtros: { ...PRESET_FILTROS_EMPTY },

    // Persistencia de filtros por tab
    tabStates: {
        ventas: {
            filtros: { ...PRESET_FILTROS_EMPTY }
        },
        retiros: {
            filtros: { ...PRESET_FILTROS_EMPTY }
        }
    },

    nodosOrigenes: [],
    agruparPorNodo: false,
    gruposColapsados: {},
    consolidadoSeleccion: {
        nodoId: null,
        nodoMarca: '',
        nodoColor: '#4f46e5',
        ids: []
    },
    detallesCachePorId: {},
    nodoDetalleTabPorId: {},
    nodoDiscriminarIvaPorId: {},

    pagination: {
        currentPage: 1,
        pageSize: 100,
        totalPages: 0,
        totalRecords: 0,
        hasNext: false,
        hasPrev: false
    },
    sorting: {
        sortBy: 'fecha',
        order: 'desc'
    },
    loading: false,
    syncInProgress: false,
    authStatus: null,
    autoUpdatePolling: {
        intervalId: null,
        isActive: false,
        lastSyncTimestamp: null,
        pollIntervalSeconds: 30
    }
};

/**
 * Inicialización de la aplicación
 */
// Exponer función switchTab globalmente
window.switchTab = switchTab;

document.addEventListener('DOMContentLoaded', function () {
    console.log('🚀 [PRESUPUESTOS-JS] DOM cargado, inicializando aplicación...');

    initializeApp();
    setupEventListeners();
    checkModuleHealth();
    checkAuthStatus();
    loadEstados();
    cargarNodosOrigenes();
});

/**
 * Cambiar de solapa (Ventas <-> Retiros)
 */
function switchTab(tabName) {
    if (appState.activeTab === tabName) return;

    console.log(`🔄 [TABS] Cambiando a solapa: ${tabName}`);

    // 1. Guardar estado actual
    appState.tabStates[appState.activeTab].filtros = { ...appState.filtros };

    // 2. Cambiar tab activo
    appState.activeTab = tabName;

    // 3. Restaurar estado del nuevo tab
    appState.filtros = { ...appState.tabStates[tabName].filtros };

    // 4. Actualizar UI de tabs
    document.querySelectorAll('.tab-button').forEach(btn => {
        btn.classList.remove('active');
        if (btn.id === `tab-${tabName}`) {
            btn.classList.add('active');
        }
    });

    // 5. Actualizar UI de filtros (restaurar inputs visuales)
    restoreFilterControls({ 
        ...appState.filtros, 
        buscarClienteText: appState.filtros.clienteName || appState.filtros.clienteId || appState.filtros.presupuestoId || '',
        buscarArticuloText: appState.filtros.articulo || ''
    });

    // Regenerar select de tipos de comprobante y botones de estado según contexto
    updateCategoriasFilter();
    updateEstadosFilter();

    // 6. Recargar datos
    handleCargarDatos(1);

    // 7. Guardar preferencia en sessionStorage (opcional, para persistir tab)
    sessionStorage.setItem('active_tab_presupuestos', tabName);
}

/**
 * Inicializar la aplicación
 */
function initializeApp() {
    console.log('🔍 [PRESUPUESTOS-JS] Configurando aplicación...');

    // Restaurar tab activo
    const savedTab = sessionStorage.getItem('active_tab_presupuestos');
    if (savedTab && ['ventas', 'retiros'].includes(savedTab)) {
        appState.activeTab = savedTab;
        console.log(`📑 [TABS] Tab restaurado: ${savedTab}`);
    }

    // Actualizar UI de tabs inicial
    document.querySelectorAll('.tab-button').forEach(btn => {
        btn.classList.remove('active');
        if (btn.id === `tab-${appState.activeTab}`) {
            btn.classList.add('active');
        }
    });

    // Actualizar indicador de estado
    updateStatusIndicator('loading', 'Inicializando módulo...');

    // Restaurar filtros guardados si existen
    restoreFiltersFromStorage();

    // Permitir salto directo desde /clientes-nodos con ?presupuestoId=...
    const urlParamsInit = new URLSearchParams(window.location.search);
    const pidUrl = urlParamsInit.get('presupuestoId');
    if (pidUrl && /^\d+$/.test(pidUrl.trim())) {
        appState.filtros.presupuestoId = pidUrl.trim();
        const inputBuscar = document.getElementById('buscar-cliente');
        if (inputBuscar) inputBuscar.value = pidUrl.trim();
        saveFiltersToStorage();
    }

    // Cargar estadísticas iniciales
    loadEstadisticas();

    console.log('✅ [PRESUPUESTOS-JS] Aplicación inicializada');
}

/**
 * Configurar event listeners
 */
function setupEventListeners() {
    console.log('🔍 [PRESUPUESTOS-JS] Configurando event listeners...');

    // Botones principales
    const btnCargarDatos = document.getElementById('btn-cargar-datos');
    const btnSincronizar = document.getElementById('btn-sincronizar');
    const btnConfiguracion = document.getElementById('btn-configuracion');
    const btnNuevoPresupuesto = document.getElementById('btn-nuevo-presupuesto');

    if (btnCargarDatos) {
        btnCargarDatos.addEventListener('click', () => handleCargarDatos(1));
        console.log('✅ [PRESUPUESTOS-JS] Event listener agregado: btn-cargar-datos');
    }

    if (btnSincronizar) {
        btnSincronizar.addEventListener('click', handleSincronizar);
        console.log('✅ [PRESUPUESTOS-JS] Event listener agregado: btn-sincronizar');
    }

    if (btnNuevoPresupuesto) {
        btnNuevoPresupuesto.addEventListener('click', handleNuevoPresupuesto);
        console.log('✅ [PRESUPUESTOS-JS] Event listener agregado: btn-nuevo-presupuesto');
    }

    // Configuración: usar el modal de sync_config_modal.js
    if (btnConfiguracion) {
        // El event listener se bindea en bindSyncConfigUI() del modal
        console.log('✅ [PRESUPUESTOS-JS] Botón configuración encontrado - será bindeado por sync_config_modal.js');
    }

    // Bindear eventos del modal de configuración
    if (typeof bindSyncConfigUI === 'function') {
        bindSyncConfigUI();
        console.log('✅ [PRESUPUESTOS-JS] Modal de configuración bindeado');
    } else {
        console.log('⚠️ [PRESUPUESTOS-JS] bindSyncConfigUI no disponible - modal no bindeado');
    }

    // Filtros
    const filtroCategoria = document.getElementById('filtro-categoria');
    const filtroCanalOrigen = document.getElementById('filtro-canal-origen');
    const filtroCanalFacturacion = document.getElementById('filtro-canal-facturacion');
    const buscarCliente = document.getElementById('buscar-cliente');
    const buscarArticulo = document.getElementById('buscar-articulo');
    const btnLimpiarFiltros = document.getElementById('btn-limpiar-filtros');

    if (filtroCategoria) {
        filtroCategoria.addEventListener('change', handleFiltroCategoria);
        console.log('✅ [PRESUPUESTOS-JS] Event listener agregado: filtro-categoria');
    }

    if (filtroCanalOrigen) {
        filtroCanalOrigen.addEventListener('change', handleFiltroCanalOrigen);
        console.log('✅ [PRESUPUESTOS-JS] Event listener agregado: filtro-canal-origen');
    }

    if (filtroCanalFacturacion) {
        filtroCanalFacturacion.addEventListener('change', handleFiltroCanalFacturacion);
        console.log('✅ [PRESUPUESTOS-JS] Event listener agregado: filtro-canal-facturacion');
    }

    if (btnLimpiarFiltros) {
        btnLimpiarFiltros.addEventListener('click', handleLimpiarFiltros);
        console.log('✅ [PRESUPUESTOS-JS] Event listener agregado: btn-limpiar-filtros');
    }

    if (buscarCliente) {
        buscarCliente.addEventListener('input', debounce(handleBuscarCliente, 300));
        console.log('✅ [PRESUPUESTOS-JS] Event listener agregado: buscar-cliente');
    }

    if (buscarArticulo) {
        buscarArticulo.addEventListener('input', debounce(handleBuscarArticulo, 300));
        console.log('✅ [PRESUPUESTOS-JS] Event listener agregado: buscar-articulo');
    }

    // Inicializar selectores y botones contextuales a la solapa
    updateCategoriasFilter();
    updateEstadosFilter();

    console.log('✅ [PRESUPUESTOS-JS] Event listeners configurados');
    if (AUTOLOAD_ON_START) autoCargarAlAbrir();
}

/**
 * Verificar salud del módulo
 */
async function checkModuleHealth() {
    console.log('🔍 [PRESUPUESTOS-JS] Verificando salud del módulo...');

    try {
        const response = await fetch(URLS.HEALTH);
        const data = await response.json();

        if (data.success) {
            console.log('✅ [PRESUPUESTOS-JS] Módulo funcionando correctamente');
            updateStatusIndicator('active', 'Módulo activo y funcionando');
        } else {
            throw new Error('Health check falló');
        }
    } catch (error) {
        console.error('❌ [PRESUPUESTOS-JS] Error en health check:', error);
        updateStatusIndicator('error', 'Error de conexión con el módulo');
        showMessage('Error de conexión con el servidor', 'error');
    }
}

/**
 * Verificar estado de autenticación con Google (Retirado en Micro-Etapa 6: 100% Local-First)
 */
async function checkAuthStatus() {
    appState.authStatus = { authenticated: false, legacyRetired: true };
    updateSyncButtonState({ authenticated: false });
}

/**
 * Actualizar estado del botón de sincronización
 */
function updateSyncButtonState(authStatus) {
    const btnSincronizar = document.getElementById('btn-sincronizar');
    if (!btnSincronizar) return;

    if (authStatus.error) {
        btnSincronizar.textContent = '❌ Error de conexión';
        btnSincronizar.disabled = true;
        btnSincronizar.className = 'btn btn-secondary';
    } else if (authStatus.authenticated) {
        btnSincronizar.textContent = '🔄 SINCRONIZAR CON SHEET';
        btnSincronizar.disabled = false;
        btnSincronizar.className = 'btn-warning btn-sync';
    } else {
        btnSincronizar.textContent = '🔄 SINCRONIZAR CON SHEET';
        btnSincronizar.disabled = false;
        btnSincronizar.className = 'btn-warning btn-sync';
    }
}

/**
 * Cargar estadísticas
 */
async function loadEstadisticas() {
    console.log('🔍 [PRESUPUESTOS-JS] Cargando estadísticas...');

    try {
        const response = await fetchWithRetry(URLS.ESTADISTICAS);
        const data = await response.json();

        if (data.success) {
            appState.estadisticas = data.estadisticas;
            updateStatsDisplay(data.estadisticas);
            console.log('✅ [PRESUPUESTOS-JS] Estadísticas cargadas:', data.estadisticas);
        } else {
            throw new Error(data.message || 'Error al cargar estadísticas');
        }
    } catch (error) {
        console.error('❌ [PRESUPUESTOS-JS] Error al cargar estadísticas:', error);
        showMessage('Error al cargar estadísticas', 'error');
    }
}

/**
 * Cargar estados distintos - Filtro por Estado – 2024-12-19
 */
async function loadEstados() {
    console.log('🔍 [PRESUPUESTOS-JS] Cargando estados distintos...');

    try {
        const response = await fetchWithRetry(URLS.ESTADOS);
        const data = await response.json();

        if (data.success) {
            appState.estados = data.estados || [];
            updateEstadosFilter(appState.estados);
            console.log(`✅ [PRESUPUESTOS-JS] Estados cargados: ${appState.estados.length} estados`);
            console.log('🔍 [PRESUPUESTOS-JS] Actualizando filtro de estados:', appState.estados.length, 'estados');
        } else {
            throw new Error(data.message || 'Error al cargar estados');
        }
    } catch (error) {
        console.error('❌ [PRESUPUESTOS-JS] Error al cargar estados:', error);
        // No mostrar mensaje de error para no molestar al usuario
        appState.estados = [];
        updateEstadosFilter([]);
    }
}

/**
 * Actualizar display de estadísticas (línea compacta)
 */
function updateStatsDisplay(stats) {
    console.log('🔍 [PRESUPUESTOS-JS] Actualizando display de estadísticas...');
    console.log('[PRESUP/KPIS] stats=', stats);

    // Solo actualizar los dos valores que se muestran en la línea compacta
    const elements = {
        'total-registros': stats.total_registros || 0,
        'ultima-sync': stats.ultima_sincronizacion ?
            formatDate(stats.ultima_sincronizacion) : 'Nunca'
    };

    Object.entries(elements).forEach(([id, value]) => {
        const element = document.getElementById(id);
        if (element) {
            element.textContent = value;
            element.classList.add('fade-in');
        }
    });

    console.log('✅ [PRESUPUESTOS-JS] Display de estadísticas actualizado (línea compacta)');
}

/**
 * Handler: Cargar datos con paginación - Orden por fecha DESC + paginación – 2024-12-19
 */
async function handleCargarDatos(page = 1, maintainFilters = false) {
    console.log(`🔍 [PRESUPUESTOS-JS] Iniciando carga de datos - Página: ${page}...`);

    // Sincronizar en segundo plano con el B2B de Supabase de forma pasiva y refrescar si entraron novedades
    if (page === 1 && !window.__skipPassiveB2BSyncOnce) {
        fetch(`${CONFIG.API_BASE_URL}/sync/b2b-force`, { method: 'POST' })
            .then(res => res.json())
            .then(data => {
                console.log('[SYNC-B2B-PASSIVE] Sincronización en segundo plano completada:', data);
                if (data && Number(data.totalNovedades || 0) > 0) {
                    window.__skipPassiveB2BSyncOnce = true;
                    handleCargarDatos(1, true).finally(() => {
                        window.__skipPassiveB2BSyncOnce = false;
                    });
                }
            })
            .catch(err => {
                console.warn('[SYNC-B2B-PASSIVE] Falló la sincronización pasiva:', err);
            });
    }

    // Si vino por autocarga, permitimos que el usuario vuelva a recargar manualmente
    window.__presupuestosAutocargados = false;

    if (appState.loading) {
        console.log('⚠️ [PRESUPUESTOS-JS] Ya hay una operación en curso');
        return;
    }

    setLoading(true);

    try {
        // Construir parámetros de consulta con paginación y ordenamiento
        const queryParams = new URLSearchParams({
            page: page,
            pageSize: appState.pagination.pageSize,
            sortBy: appState.sorting.sortBy,
            order: appState.sorting.order
        });

        // Agregar filtros si están activos y se deben mantener
        if (maintainFilters || page > 1) {
            if (appState.filtros.categoria) {
                queryParams.append('categoria', appState.filtros.categoria);
            }
            if (appState.filtros.clienteId) {
                queryParams.append('clienteId', appState.filtros.clienteId);
            } else if (appState.filtros.presupuestoId) {
                queryParams.append('presupuestoId', appState.filtros.presupuestoId);
            } else if (appState.filtros.clienteName) {
                queryParams.append('clienteName', appState.filtros.clienteName);
            } else if (appState.filtros.concepto) {
                queryParams.append('concepto', appState.filtros.concepto);
            }
            if (appState.filtros.articulo) {
                queryParams.append('articulo', appState.filtros.articulo);
            }
            if (appState.filtros.canal_origen) {
                queryParams.append('canal_origen', appState.filtros.canal_origen);
            }
            if (appState.filtros.canal_facturacion) {
                queryParams.append('canal_facturacion', appState.filtros.canal_facturacion);
            }
            // Agregar filtro por estado - Filtro por Estado – 2024-12-19
            if (appState.filtros.estado && appState.filtros.estado.length > 0) {
                appState.filtros.estado.forEach(estado => {
                    queryParams.append('estado', estado);
                });
                console.log(`🔍 [PRESUPUESTOS-JS] Aplicando filtros: { estado: [${appState.filtros.estado.join(', ')}] }`);
            }
        }

        // --- LÓGICA DE SOLAPAS (TABS) ---
        if (appState.activeTab === 'ventas') {
            // En Ventas, excluimos la categoría 'Orden de Retiro'
            queryParams.append('categoria_exclude', 'Orden de Retiro');
        } else if (appState.activeTab === 'retiros') {
            // En Retiros, solo pedimos 'Orden de Retiro'
            queryParams.append('categoria', 'Orden de Retiro');
        }

        // AUDITORÍA DE FECHAS - Activar logs si está habilitado
        const auditoriaDeFechas = localStorage.getItem('DEBUG_FECHAS') === 'true' ||
            new URLSearchParams(window.location.search).get('debug_fechas') === 'true';

        if (auditoriaDeFechas) {
            queryParams.append('debug_fechas', 'true');
        }

        const response = await fetchWithRetry(URLS.LIST(queryParams.toString()));
        const data = await response.json();

        // AUDITORÍA DE FECHAS - PASO 4: Recepción en el frontend
        if (auditoriaDeFechas && data.success && data.data && data.data.length > 0) {
            const requestId = data.auditRequestId || 'NO-ID';
            console.log(`\n🔍 [AUDITORÍA-FECHAS] ===== PASO 4: RECEPCIÓN EN FRONTEND (${requestId}) =====`);

            // Analizar fechas recibidas desde la API (muestra máximo 10 registros)
            const fechasRecibidas = data.data.filter(item => item.fecha_registro);
            const muestraRecepcion = fechasRecibidas.slice(0, 10);

            if (fechasRecibidas.length > 0) {
                const fechasOrdenadas = fechasRecibidas
                    .map(item => ({ ...item, fechaObj: new Date(item.fecha_registro) }))
                    .sort((a, b) => a.fechaObj - b.fechaObj);

                const fechaMinima = fechasOrdenadas[0];
                const fechaMaxima = fechasOrdenadas[fechasOrdenadas.length - 1];

                // Detectar tipos y formatos recibidos en el navegador
                const tiposRecibidos = new Set();
                const formatosRecibidos = new Set();
                const fechasFuturasRecibidas = [];
                const ahora = new Date();
                const unAñoFuturo = new Date(ahora.getFullYear() + 1, ahora.getMonth(), ahora.getDate());

                fechasRecibidas.forEach(item => {
                    const fechaValue = item.fecha_registro;
                    const tipoDetectado = typeof fechaValue;
                    tiposRecibidos.add(tipoDetectado);

                    // Detectar formato específico en recepción
                    if (fechaValue instanceof Date) {
                        formatosRecibidos.add('Date object');
                    } else if (typeof fechaValue === 'string') {
                        if (fechaValue.includes('T') && fechaValue.includes('Z')) {
                            formatosRecibidos.add('ISO UTC (YYYY-MM-DDTHH:mm:ss.sssZ)');
                        } else if (fechaValue.includes('T')) {
                            formatosRecibidos.add('ISO con hora (YYYY-MM-DDTHH:mm:ss)');
                        } else if (fechaValue.match(/^\d{4}-\d{2}-\d{2}$/)) {
                            formatosRecibidos.add('YYYY-MM-DD (solo fecha)');
                        } else if (fechaValue.match(/^\d{2}\/\d{2}\/\d{4}$/)) {
                            formatosRecibidos.add('DD/MM/YYYY');
                        } else {
                            formatosRecibidos.add('Otro formato string');
                        }
                    } else if (typeof fechaValue === 'number') {
                        formatosRecibidos.add('Timestamp numérico');
                    }

                    // Detectar fechas futuras en recepción
                    const fechaObj = new Date(fechaValue);
                    if (fechaObj > unAñoFuturo) {
                        fechasFuturasRecibidas.push({ id: item.id, fecha: fechaValue, fechaObj });
                    }
                });

                // PASO 4: RESUMEN DE RECEPCIÓN EN FRONTEND
                console.log(`[AUDITORÍA-FECHAS] 📥 RESUMEN PASO 4 - RECEPCIÓN FRONTEND (${requestId}):`);
                console.log(`[AUDITORÍA-FECHAS] - Total registros recibidos: ${data.data.length}`);
                console.log(`[AUDITORÍA-FECHAS] - Fecha mínima recibida: ${fechaMinima.fecha_registro} (ID: ${fechaMinima.id})`);
                console.log(`[AUDITORÍA-FECHAS] - Fecha máxima recibida: ${fechaMaxima.fecha_registro} (ID: ${fechaMaxima.id})`);
                console.log(`[AUDITORÍA-FECHAS] - Tipos recibidos en navegador: ${Array.from(tiposRecibidos).join(', ')}`);
                console.log(`[AUDITORÍA-FECHAS] - Formatos recibidos en navegador: ${Array.from(formatosRecibidos).join(', ')}`);
                console.log(`[AUDITORÍA-FECHAS] - Fechas futuras recibidas: ${fechasFuturasRecibidas.length}`);

                // Ejemplos de fechas futuras recibidas (máximo 5)
                if (fechasFuturasRecibidas.length > 0) {
                    console.log(`[AUDITORÍA-FECHAS] ⚠️ EJEMPLOS DE FECHAS FUTURAS RECIBIDAS (hasta 5):`);
                    fechasFuturasRecibidas.slice(0, 5).forEach((item, idx) => {
                        console.log(`[AUDITORÍA-FECHAS] ${idx + 1}. ID=${item.id}, fecha_futura_recibida="${item.fecha}", año=${item.fechaObj.getFullYear()}`);
                    });
                }

                // Ejemplos de lo que se recibió (máximo 10)
                console.log(`[AUDITORÍA-FECHAS] 📥 EJEMPLOS PASO 4 - VALORES RECIBIDOS (hasta 10):`);
                muestraRecepcion.forEach((item, idx) => {
                    const fechaValue = item.fecha_registro;
                    console.log(`[AUDITORÍA-FECHAS] ${idx + 1}. ID=${item.id}, valor_recibido="${fechaValue}", tipo=${typeof fechaValue}, formato_detectado=${fechaValue instanceof Date ? 'Date object' :
                        typeof fechaValue === 'string' && fechaValue.includes('T') ? 'ISO con hora' :
                            typeof fechaValue === 'string' && fechaValue.match(/^\d{4}-\d{2}-\d{2}$/) ? 'YYYY-MM-DD' :
                                'Otro'
                        }`);
                });

                // Guardar datos para análisis de pasos posteriores
                window.auditFechasData = {
                    requestId,
                    paso4: {
                        totalRecibidos: data.data.length,
                        fechaMinima: fechaMinima.fecha_registro,
                        fechaMaxima: fechaMaxima.fecha_registro,
                        tiposRecibidos: Array.from(tiposRecibidos),
                        formatosRecibidos: Array.from(formatosRecibidos),
                        fechasFuturasRecibidas: fechasFuturasRecibidas.length,
                        ejemplosFechasFuturas: fechasFuturasRecibidas.slice(0, 5),
                        muestraRecibida: muestraRecepcion.slice(0, 10)
                    }
                };
            }
        }

        if (data.success) {
            appState.presupuestos = data.data || data.items || [];
            appState.categorias = data.categorias || [];

            // Fix fechas: diagnóstico + parse seguro + ORDER BY en BD – YYYY-MM-DD
            // Diagnóstico estricto - loguear primeros 5 items del frontend
            if (appState.presupuestos.length > 0) {
                console.log('[DEBUG-FECHA-FE] Diagnóstico de fechas en primeros 5 registros del frontend:');
                appState.presupuestos.slice(0, 5).forEach(item => {
                    console.log('[DEBUG-FECHA-FE]', {
                        id: item.id,
                        fechaRaw: item.fecha_registro,
                        typeof: typeof item.fecha_registro
                    });
                });
            }

            // Actualizar estado de paginación - Orden por fecha DESC + paginación – 2024-12-19
            appState.pagination = {
                currentPage: data.page || page,
                pageSize: data.pageSize || appState.pagination.pageSize,
                totalPages: data.pagination?.pages || Math.ceil((data.total || 0) / (data.pageSize || appState.pagination.pageSize)),
                totalRecords: data.total || 0,
                hasNext: data.pagination?.hasNext || false,
                hasPrev: data.pagination?.hasPrev || false
            };

            // AUDITORÍA DE FECHAS - PASO 5: Transformaciones en frontend (si las hay)
            if (auditoriaDeFechas && appState.presupuestos.length > 0) {
                const requestId = window.auditFechasData?.requestId || 'NO-ID';
                console.log(`\n🔍 [AUDITORÍA-FECHAS] ===== PASO 5: TRANSFORMACIONES EN FRONTEND (${requestId}) =====`);

                // En este punto, verificamos si hay transformaciones entre la recepción y el procesamiento
                // Como estamos usando los datos tal como llegan del backend sin transformaciones adicionales,
                // documentamos que no hay transformaciones en el frontend
                console.log(`[AUDITORÍA-FECHAS] 📋 ANÁLISIS PASO 5 - TRANSFORMACIONES FRONTEND (${requestId}):`);
                console.log(`[AUDITORÍA-FECHAS] - Motivo: Sin transformaciones - datos procesados tal como se reciben`);
                console.log(`[AUDITORÍA-FECHAS] - Proceso: Los valores de fecha se mantienen en su formato original`);
                console.log(`[AUDITORÍA-FECHAS] - Parseo: Sin parseo adicional de fechas aplicado`);
                console.log(`[AUDITORÍA-FECHAS] - Conversión: Sin conversión de zona horaria`);
                console.log(`[AUDITORÍA-FECHAS] ✅ No se detectaron transformaciones en el procesamiento frontend`);

                // Actualizar datos de auditoría
                if (window.auditFechasData) {
                    window.auditFechasData.paso5 = {
                        transformacionesDetectadas: false,
                        motivo: 'Sin transformaciones - datos procesados tal como se reciben',
                        procesoAplicado: 'Ninguno',
                        parseoAplicado: 'Ninguno',
                        conversionAplicada: 'Ninguna'
                    };
                }
            }

            // AUDITORÍA DE FECHAS - PASO 6: Ordenamiento en frontend (si ordena)
            if (auditoriaDeFechas && appState.presupuestos.length > 0) {
                const requestId = window.auditFechasData?.requestId || 'NO-ID';
                console.log(`\n🔍 [AUDITORÍA-FECHAS] ===== PASO 6: ORDENAMIENTO EN FRONTEND (${requestId}) =====`);

                // Analizar el ordenamiento aplicado
                const sortBy = appState.sorting.sortBy;
                const order = appState.sorting.order;

                console.log(`[AUDITORÍA-FECHAS] 📋 ANÁLISIS PASO 6 - ORDENAMIENTO FRONTEND (${requestId}):`);
                console.log(`[AUDITORÍA-FECHAS] - Campo de ordenamiento: ${sortBy}`);
                console.log(`[AUDITORÍA-FECHAS] - Dirección de ordenamiento: ${order}`);
                console.log(`[AUDITORÍA-FECHAS] - Método de ordenamiento: Realizado en el servidor (ORDER BY en SQL)`);
                console.log(`[AUDITORÍA-FECHAS] - Comparación en frontend: No se realiza - datos ya ordenados por el servidor`);
                console.log(`[AUDITORÍA-FECHAS] - Criterio de comparación: ${sortBy === 'fecha' ? 'Fecha como DATE en PostgreSQL' : 'Otro campo'}`);

                if (sortBy === 'fecha' || sortBy === 'fecha_registro') {
                    // Verificar que los datos estén efectivamente ordenados
                    const fechasConDatos = appState.presupuestos.filter(item => item.fecha_registro);
                    if (fechasConDatos.length > 1) {
                        const primeraFecha = new Date(fechasConDatos[0].fecha_registro);
                        const ultimaFecha = new Date(fechasConDatos[fechasConDatos.length - 1].fecha_registro);

                        const ordenCorrecto = order === 'desc' ?
                            primeraFecha >= ultimaFecha :
                            primeraFecha <= ultimaFecha;

                        console.log(`[AUDITORÍA-FECHAS] - Verificación de orden: ${ordenCorrecto ? '✅ Correcto' : '❌ Incorrecto'}`);
                        console.log(`[AUDITORÍA-FECHAS] - Primera fecha mostrada: ${fechasConDatos[0].fecha_registro} (ID: ${fechasConDatos[0].id})`);
                        console.log(`[AUDITORÍA-FECHAS] - Última fecha mostrada: ${fechasConDatos[fechasConDatos.length - 1].fecha_registro} (ID: ${fechasConDatos[fechasConDatos.length - 1].id})`);

                        // Actualizar datos de auditoría
                        if (window.auditFechasData) {
                            window.auditFechasData.paso6 = {
                                campoOrdenamiento: sortBy,
                                direccionOrdenamiento: order,
                                metodoOrdenamiento: 'Servidor (ORDER BY SQL)',
                                ordenCorrecto: ordenCorrecto,
                                primeraFecha: fechasConDatos[0].fecha_registro,
                                ultimaFecha: fechasConDatos[fechasConDatos.length - 1].fecha_registro
                            };
                        }
                    }
                } else {
                    console.log(`[AUDITORÍA-FECHAS] - Ordenamiento por campo no-fecha: ${sortBy}`);
                    console.log(`[AUDITORÍA-FECHAS] ✅ Ordenamiento no afecta las fechas directamente`);
                }
            }

            // AUDITORÍA DE FECHAS - PASO 7: Previo a renderizar en la grilla
            if (auditoriaDeFechas && appState.presupuestos.length > 0) {
                const requestId = window.auditFechasData?.requestId || 'NO-ID';
                console.log(`\n🔍 [AUDITORÍA-FECHAS] ===== PASO 7: PREVIO A RENDERIZAR EN LA GRILLA (${requestId}) =====`);
                let transformacionDetectada = false;
                // Analizar fechas que se van a mostrar (muestra máximo 10 registros)
                const fechasParaMostrar = appState.presupuestos.filter(item => item.fecha_registro);
                const muestraRender = fechasParaMostrar.slice(0, 10);

                if (fechasParaMostrar.length > 0) {
                    const fechasOrdenadas = fechasParaMostrar
                        .map(item => ({ ...item, fechaObj: new Date(item.fecha_registro) }))
                        .sort((a, b) => a.fechaObj - b.fechaObj);

                    const fechaMinima = fechasOrdenadas[0];
                    const fechaMaxima = fechasOrdenadas[fechasOrdenadas.length - 1];

                    // Detectar tipos y formatos previo al render
                    const tiposParaMostrar = new Set();
                    const formatosParaMostrar = new Set();
                    const fechasFuturasParaMostrar = [];
                    const ahora = new Date();
                    const unAñoFuturo = new Date(ahora.getFullYear() + 1, ahora.getMonth(), ahora.getDate());

                    fechasParaMostrar.forEach(item => {
                        const fechaValue = item.fecha_registro;
                        const tipoDetectado = typeof fechaValue;
                        tiposParaMostrar.add(tipoDetectado);

                        // Detectar formato específico previo al render
                        if (fechaValue instanceof Date) {
                            formatosParaMostrar.add('Date object');
                        } else if (typeof fechaValue === 'string') {
                            if (fechaValue.includes('T') && fechaValue.includes('Z')) {
                                formatosParaMostrar.add('ISO UTC (YYYY-MM-DDTHH:mm:ss.sssZ)');
                            } else if (fechaValue.includes('T')) {
                                formatosParaMostrar.add('ISO con hora (YYYY-MM-DDTHH:mm:ss)');
                            } else if (fechaValue.match(/^\d{4}-\d{2}-\d{2}$/)) {
                                formatosParaMostrar.add('YYYY-MM-DD (solo fecha)');
                            } else if (fechaValue.match(/^\d{2}\/\d{2}\/\d{4}$/)) {
                                formatosParaMostrar.add('DD/MM/YYYY');
                            } else {
                                formatosParaMostrar.add('Otro formato string');
                            }
                        } else if (typeof fechaValue === 'number') {
                            formatosParaMostrar.add('Timestamp numérico');
                        }

                        // Detectar fechas futuras previo al render
                        const fechaObj = new Date(fechaValue);
                        if (fechaObj > unAñoFuturo) {
                            fechasFuturasParaMostrar.push({ id: item.id, fecha: fechaValue, fechaObj });
                        }
                    });

                    // PASO 7: RESUMEN PREVIO AL RENDER
                    console.log(`[AUDITORÍA-FECHAS] 🎨 RESUMEN PASO 7 - PREVIO AL RENDER (${requestId}):`);
                    console.log(`[AUDITORÍA-FECHAS] - Total registros a mostrar: ${appState.presupuestos.length}`);
                    console.log(`[AUDITORÍA-FECHAS] - Fecha mínima a mostrar: ${fechaMinima.fecha_registro} (ID: ${fechaMinima.id})`);
                    console.log(`[AUDITORÍA-FECHAS] - Fecha máxima a mostrar: ${fechaMaxima.fecha_registro} (ID: ${fechaMaxima.id})`);
                    console.log(`[AUDITORÍA-FECHAS] - Tipos previo al render: ${Array.from(tiposParaMostrar).join(', ')}`);
                    console.log(`[AUDITORÍA-FECHAS] - Formatos previo al render: ${Array.from(formatosParaMostrar).join(', ')}`);
                    console.log(`[AUDITORÍA-FECHAS] - Fechas futuras previo al render: ${fechasFuturasParaMostrar.length}`);

                    // Ejemplos de fechas futuras previo al render (máximo 5)
                    if (fechasFuturasParaMostrar.length > 0) {
                        console.log(`[AUDITORÍA-FECHAS] ⚠️ EJEMPLOS DE FECHAS FUTURAS PREVIO AL RENDER (hasta 5):`);
                        fechasFuturasParaMostrar.slice(0, 5).forEach((item, idx) => {
                            console.log(`[AUDITORÍA-FECHAS] ${idx + 1}. ID=${item.id}, fecha_futura_render="${item.fecha}", año=${item.fechaObj.getFullYear()}`);
                        });
                    }

                    // Ejemplos de lo que se va a mostrar con formateo (máximo 10)
                    console.log(`[AUDITORÍA-FECHAS] 🎨 EJEMPLOS PASO 7 - VALORES FINALES A MOSTRAR (hasta 10):`);
                    muestraRender.forEach((item, idx) => {
                        const fechaOriginal = item.fecha_registro;
                        const fechaFormateada = formatDateDDMMYYYY(fechaOriginal);
                        console.log(`[AUDITORÍA-FECHAS] ${idx + 1}. ID=${item.id}, valor_original="${fechaOriginal}", valor_final_mostrado="${fechaFormateada}", transformacion=${fechaOriginal === fechaFormateada ? 'Sin cambios' : 'Formateado para UI'
                            }`);
                    });

                    // Comparar con pasos anteriores para detectar transformaciones
                    const datosRecepcion = window.auditFechasData?.paso4;
                    if (datosRecepcion) {
                        transformacionDetectada = (
                            tiposParaMostrar.size !== datosRecepcion.tiposRecibidos.length ||
                            formatosParaMostrar.size !== datosRecepcion.formatosRecibidos.length ||
                            fechasFuturasParaMostrar.length !== datosRecepcion.fechasFuturasRecibidas
                        );

                        if (transformacionDetectada) {
                            console.log(`[AUDITORÍA-FECHAS] ⚠️ TRANSFORMACIÓN DETECTADA ENTRE PASO 4 Y PASO 7:`);
                            console.log(`[AUDITORÍA-FECHAS] - Cambio en tipos: ${datosRecepcion.tiposRecibidos.join(', ')} → ${Array.from(tiposParaMostrar).join(', ')}`);
                            console.log(`[AUDITORÍA-FECHAS] - Cambio en formatos: ${datosRecepcion.formatosRecibidos.join(', ')} → ${Array.from(formatosParaMostrar).join(', ')}`);
                            console.log(`[AUDITORÍA-FECHAS] - Cambio en fechas futuras: ${datosRecepcion.fechasFuturasRecibidas} → ${fechasFuturasParaMostrar.length}`);
                        } else {
                            console.log(`[AUDITORÍA-FECHAS] ✅ No se detectaron transformaciones entre Paso 4 y Paso 7`);
                        }
                    }

                    // Actualizar datos de auditoría para el paso 7
                    if (window.auditFechasData) {
                        window.auditFechasData.paso7 = {
                            totalRegistrosMostrar: appState.presupuestos.length,
                            fechaMinima: fechaMinima.fecha_registro,
                            fechaMaxima: fechaMaxima.fecha_registro,
                            tiposPrevioRender: Array.from(tiposParaMostrar),
                            formatosPrevioRender: Array.from(formatosParaMostrar),
                            fechasFuturasPrevioRender: fechasFuturasParaMostrar.length,
                            ejemplosFechasFuturas: fechasFuturasParaMostrar.slice(0, 5),
                            muestraFinal: muestraRender.slice(0, 10)
                        };
                    }

                    // RESUMEN FINAL DE TODA LA AUDITORÍA
                    console.log(`\n🔍 [AUDITORÍA-FECHAS] ===== RESUMEN FINAL DE AUDITORÍA (${requestId}) =====`);
                    console.log(`[AUDITORÍA-FECHAS] 📊 RESUMEN COMPLETO DE TRAZABILIDAD:`);
                    console.log(`[AUDITORÍA-FECHAS] - Request ID: ${requestId}`);
                    console.log(`[AUDITORÍA-FECHAS] - Pasos completados: 7 (BD → Transformaciones Backend → Serialización → Recepción → Transformaciones Frontend → Ordenamiento → Render)`);
                    console.log(`[AUDITORÍA-FECHAS] - Registros procesados: ${appState.presupuestos.length}`);
                    console.log(`[AUDITORÍA-FECHAS] - Fechas futuras detectadas: ${fechasFuturasParaMostrar.length > 0 ? 'SÍ (' + fechasFuturasParaMostrar.length + ')' : 'NO'}`);
                    console.log(`[AUDITORÍA-FECHAS] - Transformaciones detectadas: ${transformacionDetectada ? 'SÍ' : 'NO'}`);
                    console.log(`[AUDITORÍA-FECHAS] - Formato final mostrado: DD/MM/YYYY (formatDateDDMMYYYY)`);
                    console.log(`[AUDITORÍA-FECHAS] - Ordenamiento efectivo: ${appState.sorting.sortBy} ${appState.sorting.order.toUpperCase()}`);
                    console.log(`[AUDITORÍA-FECHAS] ✅ Auditoría completa de extremo a extremo finalizada`);
                }
            }

            updatePresupuestosTable(appState.presupuestos);
            updateCategoriasFilter(appState.categorias);
            updatePaginationControls(); // Nueva función para controles de paginación
            updateStandByAccordion(); // Actualizar acordeón de presupuestos sin confirmar

            if (page === 1) {
                loadEstadisticas(); // Solo actualizar estadísticas en la primera página
            }

            showMessage(`Datos cargados: ${appState.presupuestos.length} de ${appState.pagination.totalRecords} registros (Página ${appState.pagination.currentPage} de ${appState.pagination.totalPages})`, 'success');
            console.log(`✅ [PRESUPUESTOS-JS] Datos cargados: ${appState.presupuestos.length} registros - Página ${appState.pagination.currentPage}/${appState.pagination.totalPages}`);
        } else {
            throw new Error(data.message || 'Error al cargar datos');
        }
    } catch (error) {
        console.error('❌ [PRESUPUESTOS-JS] Error al cargar datos:', error);
        showMessage('Error al cargar los datos', 'error');
    } finally {
        setLoading(false);
    }
}

/**
 * Handler: Sincronizar con Google Sheets
 */
async function handleSincronizar() {
    console.log('🔍 [PRESUPUESTOS-JS] Iniciando proceso de sincronización...');

    if (appState.syncInProgress) {
        console.log('⚠️ [PRESUPUESTOS-JS] Sincronización ya en progreso');
        return;
    }

    // El sistema usa Service Account por defecto - ejecutar sincronización directamente
    console.log('🔍 [PRESUPUESTOS-JS] Sistema configurado con Service Account - ejecutando sincronización directamente');
    await executeSyncronization();
}


async function executeSyncronization() {
    console.log('[SYNC-BIDI] Ejecutando sincronización bidireccional...');

    try {
        setSyncLoading(true, 'Sincronizando con Google Sheets (push + pull)...');
        console.log(`[SYNC-BIDI][FRONT] endpoint=${URLS.SYNC_BIDIRECCIONAL}`);

        // USAR EL ENDPOINT BIDIRECCIONAL
        const response = await fetch(URLS.SYNC_BIDIRECCIONAL, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' }
        });

        const data = await response.json();
        console.log('[SYNC-BIDI][FRONT][RESP]', data);

        // Forzar sincronización B2B adicionalmente
        console.log('🔄 Sincronizando con Supabase B2B en paralelo...');
        try {
            await fetch(`${CONFIG.API_BASE_URL}/sync/b2b-force`, {
                method: 'POST'
            });
        } catch (e) {
            console.error('Error al forzar sync B2B:', e);
        }

        if (response.ok && data.success) {
            const pushEnviados = data.push?.enviados ?? 0;
            const pullRecibidos = data.pull?.recibidos ?? 0;
            const pullActualizados = data.pull?.actualizados ?? 0;
            const pullOmitidos = data.pull?.omitidos ?? 0;

            console.log('[SYNC-BIDI] ✅ Sincronización bidireccional completada:', data);
            console.log(`[SYNC-BIDI] 📤 Push: ${pushEnviados} enviados`);
            console.log(`[SYNC-BIDI] 📥 Pull: ${pullRecibidos} recibidos, ${pullActualizados} actualizados, ${pullOmitidos} omitidos`);

            const totalCambios = pushEnviados + pullRecibidos + pullActualizados;
            if (totalCambios > 0) {
                showMessage(`✅ Sincronización completada: ${pushEnviados} enviados, ${pullRecibidos} nuevos, ${pullActualizados} actualizados`, 'success');
            } else {
                showMessage('✅ Sincronización completada: No hay cambios para sincronizar', 'success');
            }

            // Recargar métricas y datos
            await loadEstadisticas();
            await loadEstados();
            await handleCargarDatos(1);

        } else {
            console.error('[SYNC-BIDI] ❌ Error del servidor:', data);
            if (data.code === 'CONFIG_MISSING') {
                showMessage(`⚠️ Configuración faltante: ${data.message}`, 'warning');
            } else if (data.code === 'SYNC_BIDI_ERROR') {
                showMessage(`❌ Error de sincronización: ${data.message}`, 'error');
            } else {
                showMessage(`❌ Error: ${data.message || 'Error desconocido'}`, 'error');
            }
        }
    } catch (error) {
        console.error('[SYNC-BIDI] ❌ Error en sincronización bidireccional:', error);
        if (error.name === 'TypeError' && error.message.includes('fetch')) {
            showMessage('❌ Error de conexión con el servidor', 'error');
        } else {
            showMessage(`❌ Error durante la sincronización: ${error.message}`, 'error');
        }
    } finally {
        setSyncLoading(false);
    }
}

/**
 * Controlar estado de loading de sincronización
 */
function setSyncLoading(loading, message = '') {
    appState.syncInProgress = loading;

    const btnSincronizar = document.getElementById('btn-sincronizar');
    if (btnSincronizar) {
        btnSincronizar.disabled = loading;
        if (loading) {
            btnSincronizar.textContent = `⏳ ${message}`;
            btnSincronizar.className = 'btn btn-secondary';
        } else {
            updateSyncButtonState(appState.authStatus);
        }
    }

    console.log(`🔍 [PRESUPUESTOS-JS] Sync loading state: ${loading} - ${message}`);
}

/**
 * Handler: Configuración
 */
function handleConfiguracion() {
    console.log('🔍 [PRESUPUESTOS-JS] Abriendo configuración...');

    showMessage('Panel de configuración en desarrollo', 'info');
}

/**
 * Handler: Filtro por categoría
 */
function handleFiltroCategoria(event) {
    const categoria = event.target.value;
    console.log(`🔍 [PRESUPUESTOS-JS] Filtrando por categoría: ${categoria || 'todas'}`);

    appState.filtros.categoria = categoria;
    saveFiltersToStorage();
    applyFilters();
}

/**
 * Handler: Filtro por Canal / Origen (Portal B2B, Local, Directos LAMDA, Nodos)
 */
function handleFiltroCanalOrigen(event) {
    const origen = event.target.value;
    console.log(`🔍 [PRESUPUESTOS-JS] Filtrando por origen/canal: ${origen || 'todos'}`);
    appState.filtros.canal_origen = origen;
    if (origen === 'nodos') {
        appState.agruparPorNodo = true;
        const chkGrp = document.getElementById('chk-agrupar-por-nodo');
        if (chkGrp) chkGrp.checked = true;
    }
    actualizarChipsOrigenUI();
    saveFiltersToStorage();
    applyFilters();
}

async function cargarNodosOrigenes() {
    try {
        const res = await fetchWithRetry(`${API_BASE}/nodos/origenes`);
        const json = await res.json();
        if (!json.success || !Array.isArray(json.data)) return;
        appState.nodosOrigenes = json.data;

        const chipsContainer = document.getElementById('chips-nodos-dinamicos');
        if (chipsContainer) {
            const conActividad = json.data.filter(n => Number(n.cant_total || 0) > 0);
            chipsContainer.innerHTML = conActividad.map(n => {
                const color = escapeHtml(n.color_primario || '#4f46e5');
                const val = `nodo:${Number(n.id)}`;
                return `
                    <button type="button" class="origen-chip" data-origen="${val}" onclick="seleccionarChipOrigen('${val}')">
                        <span class="origen-chip-dot" style="background:${color};"></span>
                        <span>${escapeHtml(n.nombre_marca)}</span>
                        <span style="opacity:0.75;font-size:0.75rem;">(${Number(n.cant_total || 0)})</span>
                    </button>
                `;
            }).join('');
        }

        const optgroup = document.getElementById('optgroup-nodos-canal');
        if (optgroup) {
            optgroup.innerHTML = json.data.map(n =>
                `<option value="nodo:${Number(n.id)}">🛍️ ${escapeHtml(n.nombre_marca)}${Number(n.cant_total || 0) > 0 ? ` (${Number(n.cant_total)})` : ''}</option>`
            ).join('');
            const selectOrigen = document.getElementById('filtro-canal-origen');
            if (selectOrigen && appState.filtros.canal_origen) {
                selectOrigen.value = appState.filtros.canal_origen;
            }
        }
        actualizarChipsOrigenUI();
    } catch (err) {
        console.warn('⚠️ [PRESUPUESTOS-JS] No se pudo cargar catálogo de Nodos:', err.message);
    }
}

function actualizarChipsOrigenUI() {
    const actual = String(appState.filtros.canal_origen || '');
    document.querySelectorAll('.origen-chip').forEach(btn => {
        btn.classList.toggle('active', String(btn.dataset.origen || '') === actual);
    });
}

function seleccionarChipOrigen(origen) {
    appState.filtros.canal_origen = origen || '';
    const selectOrigen = document.getElementById('filtro-canal-origen');
    if (selectOrigen) selectOrigen.value = appState.filtros.canal_origen;

    if (origen === 'nodos') {
        appState.agruparPorNodo = true;
    } else if (origen === 'directos_lamda') {
        appState.agruparPorNodo = false;
    }
    const chkGrp = document.getElementById('chk-agrupar-por-nodo');
    if (chkGrp) chkGrp.checked = Boolean(appState.agruparPorNodo);

    actualizarChipsOrigenUI();
    saveFiltersToStorage();
    applyFilters();
}
window.seleccionarChipOrigen = seleccionarChipOrigen;

function toggleAgruparPorNodo(activo) {
    appState.agruparPorNodo = Boolean(activo);
    updatePresupuestosTable(appState.presupuestos || []);
}
window.toggleAgruparPorNodo = toggleAgruparPorNodo;

function toggleColapsarGrupoNodo(groupKey) {
    appState.gruposColapsados[groupKey] = !appState.gruposColapsados[groupKey];
    updatePresupuestosTable(appState.presupuestos || []);
}
window.toggleColapsarGrupoNodo = toggleColapsarGrupoNodo;

function actualizarBarraConsolidadoUI() {
    const barra = document.getElementById('barra-consolidado-nodo');
    if (!barra) return;
    const sel = appState.consolidadoSeleccion;
    if (!sel.nodoId || !sel.ids || sel.ids.length === 0) {
        barra.style.display = 'none';
        return;
    }
    barra.style.display = 'flex';
    const badge = document.getElementById('consolidado-nodo-badge');
    const resumen = document.getElementById('consolidado-seleccion-resumen');
    if (badge) {
        badge.textContent = `🛍️ ${sel.nodoMarca || 'Nodo'}`;
        badge.style.background = sel.nodoColor || '#4f46e5';
    }
    if (resumen) {
        resumen.textContent = `${sel.ids.length} presupuesto${sel.ids.length !== 1 ? 's' : ''} seleccionado${sel.ids.length !== 1 ? 's' : ''} (IDs: ${sel.ids.map(x => '#' + x).join(', ')})`;
    }
}

function toggleSeleccionConsolidado(presupuestoId, nodoId, nodoMarca, nodoColor, checked) {
    const pid = Number(presupuestoId);
    const nid = Number(nodoId);
    const sel = appState.consolidadoSeleccion;

    if (checked) {
        if (sel.nodoId && Number(sel.nodoId) !== nid && sel.ids.length > 0) {
            const chk = document.querySelector(`.chk-consolidado-nodo[data-presupuesto-id="${pid}"]`);
            if (chk) chk.checked = false;
            showMessage(`El consolidado agrupa presupuestos de un mismo Nodo (ya seleccionaste ${sel.nodoMarca}).`, 'warning');
            return;
        }
        sel.nodoId = nid;
        sel.nodoMarca = nodoMarca || 'Nodo';
        sel.nodoColor = nodoColor || '#4f46e5';
        if (!sel.ids.includes(pid)) sel.ids.push(pid);
    } else {
        sel.ids = sel.ids.filter(id => id !== pid);
        if (sel.ids.length === 0) {
            sel.nodoId = null;
            sel.nodoMarca = '';
        }
    }
    actualizarBarraConsolidadoUI();
}
window.toggleSeleccionConsolidado = toggleSeleccionConsolidado;

function seleccionarGrupoNodoParaConsolidado(nodoId, nodoMarca, nodoColor, idsCsv) {
    const ids = String(idsCsv || '').split(',').map(x => parseInt(x, 10)).filter(n => Number.isFinite(n) && n > 0);
    if (ids.length === 0) return;
    appState.consolidadoSeleccion = {
        nodoId: Number(nodoId),
        nodoMarca: nodoMarca || 'Nodo',
        nodoColor: nodoColor || '#4f46e5',
        ids
    };
    document.querySelectorAll('.chk-consolidado-nodo').forEach(chk => {
        const pid = Number(chk.dataset.presupuestoId || 0);
        chk.checked = ids.includes(pid);
    });
    actualizarBarraConsolidadoUI();
}
window.seleccionarGrupoNodoParaConsolidado = seleccionarGrupoNodoParaConsolidado;

function limpiarSeleccionConsolidado() {
    appState.consolidadoSeleccion = { nodoId: null, nodoMarca: '', nodoColor: '#4f46e5', ids: [] };
    document.querySelectorAll('.chk-consolidado-nodo').forEach(chk => { chk.checked = false; });
    actualizarBarraConsolidadoUI();
}
window.limpiarSeleccionConsolidado = limpiarSeleccionConsolidado;

function abrirConsolidadoPorIds(nodoId, ids, abrirEnvio = false) {
    if (!Array.isArray(ids) || ids.length === 0) return;
    const url = `/pages/imprimir-presupuesto.html?vista=consolidado_nodo&ids=${encodeURIComponent(ids.join(','))}&nodo_id=${encodeURIComponent(String(nodoId || ''))}${abrirEnvio ? '&abrir_envio=1' : ''}`;
    window.location.href = url;
}
window.abrirConsolidadoPorIds = abrirConsolidadoPorIds;

function abrirConsolidadoSeleccionado(abrirEnvio = false) {
    const sel = appState.consolidadoSeleccion;
    if (!sel.ids || sel.ids.length === 0) return;
    abrirConsolidadoPorIds(sel.nodoId, sel.ids, abrirEnvio);
}
window.abrirConsolidadoSeleccionado = abrirConsolidadoSeleccionado;

/**
 * Handler: Filtro por Canal de Facturación (ARCA, Local, Pendiente, Lomasoft)
 */
function handleFiltroCanalFacturacion(event) {
    const facturacion = event.target.value;
    console.log(`🔍 [PRESUPUESTOS-JS] Filtrando por facturación: ${facturacion || 'todas'}`);
    appState.filtros.canal_facturacion = facturacion;
    saveFiltersToStorage();
    applyFilters();
}

/**
 * Handler: Limpiar y reiniciar todos los filtros
 */
function handleLimpiarFiltros() {
    console.log('🔄 [PRESUPUESTOS-JS] Restableciendo todos los filtros...');

    // Restablecer appState
    appState.filtros = { ...PRESET_FILTROS_EMPTY };
    if (appState.tabStates && appState.tabStates[appState.activeTab]) {
        appState.tabStates[appState.activeTab].filtros = { ...PRESET_FILTROS_EMPTY };
    }

    // Restablecer controles visuales
    const inputCliente = document.getElementById('buscar-cliente');
    if (inputCliente) inputCliente.value = '';

    const inputArticulo = document.getElementById('buscar-articulo');
    if (inputArticulo) inputArticulo.value = '';

    const selectCategoria = document.getElementById('filtro-categoria');
    if (selectCategoria) selectCategoria.value = '';

    const selectOrigen = document.getElementById('filtro-canal-origen');
    if (selectOrigen) selectOrigen.value = '';
    actualizarChipsOrigenUI();

    const selectFacturacion = document.getElementById('filtro-canal-facturacion');
    if (selectFacturacion) selectFacturacion.value = '';

    // Desactivar botones de estado
    document.querySelectorAll('.btn-estado').forEach(btn => btn.classList.remove('active'));

    hideSugerenciasClientes();
    clearSavedFilters();
    applyFilters();
}


/**
 * Handler: Buscar cliente con typeahead - Filtro cliente + Typeahead + Fechas – 2024-12-19
 */
function handleBuscarCliente(event) {
    const query = event.target.value;
    console.log(`🔍 [PRESUPUESTOS-JS] Buscando cliente: ${query}`);

    // Limpiar filtros de cliente/presupuesto anteriores
    appState.filtros.clienteId = '';
    appState.filtros.clienteName = '';
    appState.filtros.concepto = '';
    appState.filtros.presupuestoId = '';

    if (query.trim() === '') {
        hideSugerenciasClientes();
        saveFiltersToStorage();
        applyFilters();
        return;
    }

    // Si el texto cumple /^\d{1,3}$/ → filtrar por cliente_id exacto (1 a 3 dígitos)
    if (/^\d{1,3}$/.test(query.trim())) {
        appState.filtros.clienteId = query.trim();
        hideSugerenciasClientes();
        saveFiltersToStorage();
        applyFilters();
    } 
    // Si el texto cumple /^\d{4,8}$/ → filtrar por ID Numérico de Presupuesto (Primary Key)
    else if (/^\d{4,8}$/.test(query.trim())) {
        appState.filtros.presupuestoId = query.trim();
        hideSugerenciasClientes();
        saveFiltersToStorage();
        applyFilters();
    } 
    else {
        // Si es texto → filtrar por nombre y mostrar sugerencias
        appState.filtros.clienteName = query.trim();
        showSugerenciasClientes(query.trim());
        saveFiltersToStorage();
        applyFilters();
    }
}

/**
 * Mostrar sugerencias de clientes
 */
async function showSugerenciasClientes(query) {
    if (query.length < 2) {
        hideSugerenciasClientes();
        return;
    }

    try {
        const response = await fetchWithRetry(URLS.CLIENTES_SUG(query));
        const data = await response.json();

        if (data.success && data.data.length > 0) {
            renderSugerenciasClientes(data.data);
        } else {
            hideSugerenciasClientes();
        }
    } catch (error) {
        console.error('❌ [PRESUPUESTOS-JS] Error al obtener sugerencias:', error);
        hideSugerenciasClientes();
    }
}

/**
 * Renderizar sugerencias de clientes
 */
function renderSugerenciasClientes(sugerencias) {
    let container = document.getElementById('sugerencias-clientes');

    if (!container) {
        container = document.createElement('div');
        container.id = 'sugerencias-clientes';
        container.className = 'sugerencias-container';

        const input = document.getElementById('buscar-cliente');
        if (input && input.parentNode) {
            input.parentNode.appendChild(container);
        }
    }

    container.innerHTML = sugerencias.map(cliente => `
        <div class="sugerencia-item" data-cliente-id="${cliente.id}" data-cliente-text="${escapeHtml(cliente.text)}">
            <span class="cliente-id">${cliente.id.toString().padStart(3, '0')}</span>
            <span class="cliente-nombre">${escapeHtml(cliente.nombre || '')} ${escapeHtml(cliente.apellido || '')}</span>
            <span class="cliente-presupuestos">${cliente.total_presupuestos} presupuestos</span>
        </div>
    `).join('');

    container.style.display = 'block';

    // Agregar event listeners
    container.querySelectorAll('.sugerencia-item').forEach(item => {
        item.addEventListener('click', () => {
            const clienteId = item.dataset.clienteId;
            const clienteText = item.dataset.clienteText;

            // Actualizar input y filtros
            const input = document.getElementById('buscar-cliente');
            if (input) {
                input.value = clienteText;
            }

            appState.filtros.clienteId = clienteId;
            appState.filtros.presupuestoId = '';
            appState.filtros.clienteName = '';
            appState.filtros.concepto = '';

            hideSugerenciasClientes();
            applyFilters();
        });
    });
}

/**
 * Ocultar sugerencias de clientes
 */
function hideSugerenciasClientes() {
    const container = document.getElementById('sugerencias-clientes');
    if (container) {
        container.style.display = 'none';
    }
}

/**
 * Handler: Buscar concepto (legacy)
 */
function handleBuscarConcepto(event) {
    const concepto = event.target.value;
    console.log(`🔍 [PRESUPUESTOS-JS] Buscando concepto: ${concepto}`);

    // Limpiar filtros de cliente
    appState.filtros.clienteId = '';
    appState.filtros.presupuestoId = '';
    appState.filtros.clienteName = '';
    appState.filtros.concepto = concepto;
    applyFilters();
}

/**
 * Handler: Filtrar por artículo (Universal Search LAMDA)
 */
function handleBuscarArticulo(event) {
    const articulo = event.target.value;
    console.log(`🔍 [PRESUPUESTOS-JS] Filtrando por artículo: ${articulo}`);
    appState.filtros.articulo = articulo.trim();
    saveFiltersToStorage();
    applyFilters();
}

/**
 * Aplicar filtros con paginación - Orden por fecha DESC + paginación + Estado – 2024-12-19
 */
function applyFilters() {
    console.log('🔍 [PRESUPUESTOS-JS] Aplicando filtros:', appState.filtros);

    // Resetear a la primera página cuando se aplican filtros
    appState.pagination.currentPage = 1;

    // Recargar datos con filtros desde el servidor
    handleCargarDatos(1, true);

    console.log(`✅ [PRESUPUESTOS-JS] Filtros aplicados - recargando desde servidor`);
}

function renderFilaPresupuestoHTML(item, opciones = {}) {
    const esStandbyContext = Boolean(opciones.esStandbyContext);
    const esPedidoVecino = item.nodo_origen_tipo === 'PEDIDO_VECINO';
    const esMayoristaNodo = item.nodo_origen_tipo === 'MAYORISTA_DIRECTO';
    const esNodoCualquiera = esPedidoVecino || esMayoristaNodo;
    const nodoColor = item.nodo_color_primario || '#4f46e5';
    const nodoMarca = item.nodo_marca || 'Nodo';

    let categoriaDisplay = escapeHtml(item.categoria || 'Sin tipo');
    if (categoriaDisplay.toLowerCase() === 'factura') {
        categoriaDisplay += (item.condicion_iva === 'Responsable Inscripto') ? ' A' : ' B';
    }

    let origenCellHTML = categoriaDisplay;
    if (esPedidoVecino) {
        origenCellHTML = `
            <div style="display:flex; flex-direction:column; gap:3px;">
                <span class="badge-origen-nodo" style="background:${escapeHtml(nodoColor)}18; color:${escapeHtml(nodoColor)}; border:1px solid ${escapeHtml(nodoColor)}44;">
                    🛍️ Pedido Vecino · ${escapeHtml(nodoMarca)}
                </span>
                <span style="font-size:0.78rem; color:#475569; font-weight:700;">
                    ${escapeHtml(item.nodo_codigo_pedido || ('#' + item.id))} <small style="color:#94a3b8; font-weight:500;">(Pres. #${item.id})</small>
                </span>
            </div>
        `;
    } else if (esMayoristaNodo) {
        origenCellHTML = `
            <div style="display:flex; flex-direction:column; gap:3px;">
                <span>${categoriaDisplay}</span>
                <span class="badge-origen-nodo" style="background:${escapeHtml(nodoColor)}14; color:${escapeHtml(nodoColor)}; border:1px solid ${escapeHtml(nodoColor)}40;">
                    📦 Mayorista Directo · ${escapeHtml(nodoMarca)}
                </span>
            </div>
        `;
    }

    let clienteCellHTML = `${escapeHtml(item.concepto || 'Sin cliente')} ${item.cliente_id ? `- ${escapeHtml(String(item.cliente_id))}` : ''}`;
    if (esPedidoVecino) {
        const vecinoLimpio = (item.nodo_vecino_nombre || 'Consumidor Final').replace(/lamda/gi, '').trim() || 'Consumidor Final';
        clienteCellHTML = `
            <div style="display:flex; flex-direction:column; gap:2px;">
                <strong style="color:#0f172a;">${escapeHtml(nodoMarca)}</strong>
                <span style="font-size:0.8rem; color:#475569;">Cliente final: <strong>${escapeHtml(vecinoLimpio)}</strong></span>
            </div>
        `;
    }

    let totalCellHTML = `<strong>$${formatNumber(item.total_final !== undefined ? item.total_final : (item.monto || 0))}</strong>`;
    if (esPedidoVecino) {
        const esCortesia = Boolean(item.nodo_es_cortesia);
        const cargoNodo = item.nodo_cargo_lamda_real !== undefined ? Number(item.nodo_cargo_lamda_real) : Number(item.total_final || 0);
        const pvpRef = Number(item.nodo_total_vecino || 0);
        if (esCortesia) {
            totalCellHTML = `
                <div>
                    <strong style="color:#9d174d;">$0,00</strong>
                    <span class="badge-cortesia-presu">🎁 Cortesía</span>
                </div>
                <div style="font-size:0.74rem; color:#64748b; margin-top:2px;">Ref. PVP: $${formatNumber(pvpRef)}</div>
            `;
        } else {
            totalCellHTML = `
                <div>
                    <strong>$${formatNumber(cargoNodo)}</strong>
                    <span style="font-size:0.72rem; color:#64748b; font-weight:600;">Cargo Nodo</span>
                </div>
                <div style="font-size:0.74rem; color:#64748b; margin-top:2px;">PVP: $${formatNumber(pvpRef)}</div>
            `;
        }
    }

    const esAnuladoCliente = item.estado === 'Anulado por el Cliente';
    const esStandby = item.estado === 'Sin Confirmar' || item.estado === 'Standby' || item.estado === 'Muestra de Fraccionados' || item.secuencia === 'Standby';
    const esStandbyBloqueadoNodo = Boolean(item.nodo_pedido_id) && ['ESPERANDO_TRANSFERENCIA', 'CORTE_VENCIDO_SIN_PAGO', 'SUSPENDIDO_NODO'].includes(String(item.estado_logistico || '').toUpperCase());

    const isSelectedCons = Boolean(appState.consolidadoSeleccion.ids && appState.consolidadoSeleccion.ids.includes(Number(item.id)));
    const checkboxConsolidadoHTML = (esNodoCualquiera && item.nodo_id && !esAnuladoCliente && item.estado !== 'Anulado')
        ? `<input type="checkbox" class="chk-consolidado-nodo" data-presupuesto-id="${item.id}" data-nodo-id="${item.nodo_id}" ${isSelectedCons ? 'checked' : ''} onchange="toggleSeleccionConsolidado(${item.id}, ${item.nodo_id}, '${escapeHtml(nodoMarca).replace(/'/g, "\\'")}', '${escapeHtml(nodoColor).replace(/'/g, "\\'")}', this.checked)" title="Seleccionar para Consolidado LAMDA → ${escapeHtml(nodoMarca)}">`
        : '';

    let rowStyle = '';
    if (esAnuladoCliente) {
        rowStyle = 'opacity: 0.55; background-color: rgba(239, 68, 68, 0.05); border-left: 4px solid #ef4444;';
    } else if (esNodoCualquiera) {
        rowStyle = `border-left: 4px solid ${escapeHtml(nodoColor)};`;
    } else if (esStandby || esStandbyContext) {
        rowStyle = 'border-left: 4px solid #ff9800;';
    }

    let accionesHTML = '';
    if (esStandbyContext) {
        accionesHTML = `
            <div class="action-buttons" style="display: flex; gap: 8px; justify-content: center; align-items: center;">
                ${(item.estado === 'Anulado por el Cliente' || item.estado === 'Anulado') ? `
                <button class="btn-action btn-archive" onclick="archivarPresupuesto(${item.id})" title="Archivar presupuesto" style="background-color: transparent; border: 1px solid #e67e22; border-radius: 4px; cursor: pointer; color: #e67e22; display: inline-flex; align-items: center; justify-content: center; padding: 4px 8px; font-size: 0.85rem; height: 32px; gap: 4px;">
                    <span>🗂️ Archivar</span>
                </button>
                ` : (esStandbyBloqueadoNodo ? `
                <span class="estado-badge" style="background:${item.estado_logistico === 'CORTE_VENCIDO_SIN_PAGO' ? '#fee2e2;color:#991b1b;' : '#fef3c7;color:#92400e;'} padding:4px 8px; border-radius:4px; font-size:0.78rem; font-weight:700;">
                    🔒 ${item.estado_logistico === 'SUSPENDIDO_NODO' ? 'Pausado por Nodo' : (item.estado_logistico === 'CORTE_VENCIDO_SIN_PAGO' ? 'Corte Vencido' : 'Esperando Pago')}${item.nodo_fecha_corte_label ? ` · ${escapeHtml(item.nodo_fecha_corte_label)}` : ''}
                </span>
                <button class="btn-action" onclick="window.abrirModalAvisoPagoVecinoNodo && window.abrirModalAvisoPagoVecinoNodo(${Number(item.nodo_pedido_id)})" style="background:#0f766e; color:#fff; border:none; border-radius:4px; cursor:pointer; padding:4px 10px; font-size:0.82rem; font-weight:700; height:32px;">
                    📢 Avisar Pago
                </button>
                ${item.nodo_permitir_validacion_pago_manual ? `
                <button class="btn-action" data-testid="btn-validar-pago-manual-standby-modal-${Number(item.nodo_pedido_id)}" onclick="window.abrirModalValidarPagoManualNodo && window.abrirModalValidarPagoManualNodo(${Number(item.nodo_pedido_id)}, { onValidated: () => typeof cargarPresupuestos === 'function' ? cargarPresupuestos() : location.reload() })" style="background:#047857; color:#fff; border:none; border-radius:4px; cursor:pointer; padding:4px 10px; font-size:0.82rem; font-weight:800; height:32px;">
                    ✅ Validar pago manual y dar curso
                </button>` : ''}
                ` : `
                <button class="btn-action btn-confirmar-standby" onclick="cambiarEstadoStandby(${item.id}, false)" title="Confirmar presupuesto (Activar para Producción y Promociones)" style="background:transparent; border:1px solid #28a745; border-radius: 4px; cursor:pointer; color: #28a745; display: inline-flex; align-items: center; justify-content: center; padding: 4px 8px; font-size: 0.85rem; height: 32px; gap: 4px;">
                    <span>▶️ Confirmar</span>
                </button>
                <button class="btn-action btn-print" onclick="imprimirPresupuestoDesdeTabla(${item.id})" title="Imprimir presupuesto">
                    Imprimir
                </button>
                <button class="btn-action btn-edit" onclick="editarPresupuesto(${item.id})" title="Editar presupuesto">
                    Editar
                </button>
                <button class="btn-action btn-delete" onclick="anularPresupuesto(${item.id})" title="Anular presupuesto">
                    Eliminar
                </button>
                `)}
            </div>
        `;
    } else {
        let syncButtonHTML = '';
        let editButtonHTML = '';
        let deleteButtonHTML = '';
        const esRetiro = item.categoria === 'Orden de Retiro';
        const retiroProcesado = esRetiro && (item.esta_facturado || item.estado === 'Conciliado' || item.comprobante_lomasoft != null);

        if (retiroProcesado) {
            editButtonHTML = `<button class="btn-action btn-disabled" title="Bloqueado (Ya fue recibido en Mantenimiento o tiene NC)" disabled style="cursor: not-allowed; opacity: 0.5; filter: grayscale(100%);">🔒</button>`;
        } else if (!item.esta_facturado) {
            editButtonHTML = `<button class="btn-action btn-edit" onclick="editarPresupuesto(${item.id})" title="Editar presupuesto">✏️</button>`;
            deleteButtonHTML = `<button class="btn-action btn-delete" onclick="anularPresupuesto(${item.id})" title="Anular presupuesto">🗑️</button>`;
            if (item.tiene_borrador && item.id_borrador) {
                const styleExtra = item.borrador_desincronizado
                    ? 'box-shadow: 0 0 8px rgba(243,156,18,0.8); border: 2px solid #f39c12; color: #f39c12;'
                    : 'border: 1px solid #ccc; color: #777; filter: grayscale(100%); opacity: 0.7;';
                const titleSync = item.borrador_desincronizado ? 'Actualizar Borrador (Hay Cambios)' : 'Borrador Actualizado';
                syncButtonHTML = `<button class="btn-action btn-sync-update" onclick="sincronizarBorrador(${item.id}, ${item.id_borrador})" title="${titleSync}" style="background-color: transparent; border-radius: 4px; cursor: pointer; display: inline-flex; align-items: center; justify-content: center; padding: 4px; min-width: 32px; height: 32px; transition: all 0.3s ease; ${styleExtra}"><span style="font-size: 1.2em;">🔄</span></button>`;
            } else {
                syncButtonHTML = `<button class="btn-action btn-sync-create" onclick="crearFacturaBorrador(${item.id})" title="Enviar a Factura" style="background-color: transparent; border: 1px solid #3498db; border-radius: 4px; cursor: pointer; display: inline-flex; align-items: center; justify-content: center; padding: 4px; min-width: 32px; height: 32px;"><span style="font-size: 1.2em;">🛒</span></button>`;
            }
        } else {
            editButtonHTML = `<button class="btn-action btn-disabled" title="Edición Bloqueada (Tiene CAE)" disabled style="cursor: not-allowed; opacity: 0.5; filter: grayscale(100%);">🔒</button>`;
        }

        if (item.comprobante_lomasoft || item.estado === 'Anulado por el Cliente') {
            editButtonHTML = '';
            deleteButtonHTML = '';
            syncButtonHTML = '';
        }

        let standbyButtonHTML = '';
        if (!item.esta_facturado && !retiroProcesado && item.estado !== 'Anulado por el Cliente' && item.estado !== 'Anulado') {
            if (esStandbyBloqueadoNodo) {
                standbyButtonHTML = `
                    <button class="btn-action" onclick="window.abrirModalAvisoPagoVecinoNodo && window.abrirModalAvisoPagoVecinoNodo(${Number(item.nodo_pedido_id)})" title="Enviar aviso de pago Marca Blanca al cliente del Nodo (bloqueado hasta acreditar pago o reanudar)" style="background:#0f766e; border:1px solid #0f766e; border-radius: 4px; cursor:pointer; color: #ffffff; height: 32px; display: inline-flex; align-items: center; justify-content: center; padding: 4px 8px; font-size:0.78rem; font-weight:700;">📢 Avisar Pago</button>
                    ${item.nodo_permitir_validacion_pago_manual ? `<button class="btn-action" data-testid="btn-validar-pago-manual-presu-${Number(item.nodo_pedido_id)}" onclick="window.abrirModalValidarPagoManualNodo && window.abrirModalValidarPagoManualNodo(${Number(item.nodo_pedido_id)}, { onValidated: () => typeof cargarPresupuestos === 'function' ? cargarPresupuestos() : location.reload() })" title="Validar pago manual y liberar pedido del Stand-by" style="background:#047857; border:1px solid #047857; border-radius: 4px; cursor:pointer; color: #ffffff; height: 32px; display: inline-flex; align-items: center; justify-content: center; padding: 4px 8px; font-size:0.78rem; font-weight:800;">✅ Validar pago manual</button>` : ''}
                `;
            } else if (esStandby) {
                standbyButtonHTML = `<button class="btn-action btn-confirmar-standby" onclick="cambiarEstadoStandby(${item.id}, false)" title="Confirmar presupuesto (Activar para Producción y Promociones)" style="background:transparent; border:1px solid #28a745; border-radius: 4px; cursor:pointer; color: #28a745; min-width: 32px; height: 32px; display: inline-flex; align-items: center; justify-content: center; padding: 4px;"><span style="font-size: 1.1rem;">▶️</span></button>`;
            } else {
                standbyButtonHTML = `<button class="btn-action btn-standby" onclick="cambiarEstadoStandby(${item.id}, true)" title="Poner en Standby / Sin Confirmar (Pausar Producción y Promociones)" style="background:transparent; border:1px solid #ff9800; border-radius: 4px; cursor:pointer; color: #ff9800; min-width: 32px; height: 32px; display: inline-flex; align-items: center; justify-content: center; padding: 4px;"><span style="font-size: 1.1rem;">⏳</span></button>`;
            }
        }

        accionesHTML = `
            <div class="action-buttons-compact" style="display: flex; gap: 8px; flex-wrap: nowrap; align-items: center; justify-content: center;">
                <button class="btn-action btn-print" onclick="imprimirPresupuestoDesdeTabla(${item.id})" title="${esPedidoVecino ? 'Imprimir / Enviar (LAMDA → Nodo o Marca Blanca)' : 'Imprimir presupuesto'}">🖨️</button>
                ${!item.comprobante_lomasoft ? `<button class="btn-action btn-lomasoft" onclick="buscarCandidatasLomasoft(${item.id})" title="Conciliar Lomasoft" style="background:transparent; border:1px solid #9b59b6; border-radius: 4px; cursor:pointer; color: #8e44ad; min-width: 32px; height: 32px; display: inline-flex; align-items: center; justify-content: center; padding: 4px;"><span style="font-size: 1.2rem;">🔗</span></button>` : `<button class="btn-action btn-desconciliar" onclick="desconciliarLomasoft(${item.id})" title="Desconciliar Lomasoft" style="background:transparent; border:1px solid #e74c3c; border-radius: 4px; cursor:pointer; color: #e74c3c; min-width: 32px; height: 32px; display: inline-flex; align-items: center; justify-content: center; padding: 4px;"><span style="font-size: 1.2rem;">🔓</span></button>`}
                ${item.estado === 'Administrativa NC' && !item.comprobante_lomasoft ? `<button class="btn-action btn-facturar" onclick="enviarAFacturador(${item.id})" title="Emitir NC Local" style="background:transparent; border:1px solid #28a745; border-radius: 4px; cursor:pointer; color: #28a745; min-width: 32px; height: 32px; display: inline-flex; align-items: center; justify-content: center; padding: 4px;"><span style="font-size: 1.2rem;">🧾</span></button>` : ''}
                ${standbyButtonHTML}
                ${editButtonHTML}
                ${deleteButtonHTML}
                ${(item.estado === 'Anulado por el Cliente' || item.estado === 'Anulado') ? `<button class="btn-action btn-archive" onclick="archivarPresupuesto(${item.id})" title="Archivar presupuesto" style="background-color: transparent; border: 1px solid #e67e22; border-radius: 4px; cursor: pointer; color: #e67e22; display: inline-flex; align-items: center; justify-content: center; padding: 4px; min-width: 32px; height: 32px;"><span style="font-size: 1.1em;">🗂️</span></button>` : ''}
                ${syncButtonHTML ? `<span class="separator" style="border-left: 1px solid #ccc; height: 20px; margin: 0 2px;"></span>${syncButtonHTML}` : ''}
            </div>
        `;
    }

    const rowIdAttr = esStandbyContext ? `detalles-standby-${item.id}` : `detalles-${item.id}`;
    const expandClickAttr = esStandbyContext ? `toggleDetalles(${item.id}, 'standby')` : `toggleDetalles(${item.id})`;
    return `
        <tr class="slide-up ${esStandby ? 'fila-standby' : ''}" data-presupuesto-id="${item.id}" style="${rowStyle}">
            <td class="text-center">
                <div style="display:inline-flex; align-items:center; gap:6px;">
                    ${checkboxConsolidadoHTML}
                    <button class="btn-expand" onclick="${expandClickAttr}" title="Ver detalles de artículos">
                        <span class="expand-icon">+</span>
                    </button>
                </div>
            </td>
            <td>${origenCellHTML}</td>
            <td>${clienteCellHTML}</td>
            <td>${formatDateDDMMYYYYWithTime(item.fecha_registro)}</td>
            <td class="text-right">${totalCellHTML}</td>
            <td class="text-center">
                <span class="estado-badge estado-${(item.estado || 'sin-estado').toLowerCase().replace(/\s+/g, '-')}"
                      style="${esAnuladoCliente ? 'background-color: #f8d7da; color: #721c24; border: 1px solid #f5c6cb; font-weight: bold; padding: 0.25rem 0.6rem; border-radius: 4px; display: inline-block;' : ''}">
                    ${item.estado === 'Sin Confirmar' ? '⏳ Sin Confirmar' : escapeHtml(item.estado || 'Sin estado')}
                </span>
                ${item.secuencia === 'Standby' && item.estado !== 'Sin Confirmar' ? `<span class="estado-badge estado-sin-confirmar" style="display:block; margin-top:5px; background-color: #fff3e0; color: #e65100; border: 1px solid #ffe0b2; font-weight: bold; font-size: 0.75rem;">⏳ En Standby</span>` : ''}
                ${item.agente === 'Portal B2B' ? `<span class="estado-badge" style="display:block; margin-top:5px; background-color: ${esStandby ? '#fffbeb' : '#e8f0fe'}; color: ${esStandby ? '#b45309' : '#1a73e8'}; border: 1px solid ${esStandby ? '#fcd34d' : '#d2e3fc'}; font-weight: bold; font-size: 0.75rem;">${esStandby ? (String(item.nota || '').startsWith('[Archivado por cliente]') ? '🗂️ Archivado por Cliente (Portal)' : '⏳ Standby Cliente (Portal)') : '🌐 Creado en Portal'}</span>` : ''}
                ${item.modificado_portal ? `<span class="estado-badge" style="display:block; margin-top:5px; background-color: #fff3cd; color: #856404; border: 1px solid #ffeeba; font-weight: bold; font-size: 0.75rem;">🌐 Modificado en Portal</span>` : ''}
                ${item.esta_facturado ? (item.origen_factura_canal === 'ARCA' ? `<span class="estado-badge" style="display:block; margin-top:5px; background-color: #d1ecf1; color: #0c5460; border: 1px solid #bee5eb;">🧾 Facturado ARCA</span>` : `<span class="estado-badge" style="display:block; margin-top:5px; background-color: #d4edda; color: #155724; border: 1px solid #c3e6cb;">🧾 Facturado Local</span>`) : (item.origen_facturacion === 'DIFERIDO' ? `<span class="estado-badge" style="display:block; margin-top:5px; background-color: #e0f2fe; color: #0369a1; border: 1px solid #bae6fd; font-weight: bold;">⏳ Factura Diferida</span>` : '')}
                ${item.comprobante_lomasoft ? `<span class="estado-badge" style="background-color: #d4edda; color: #155724; border: 1px solid #c3e6cb; display:block; margin-top:5px;">✅ Conciliado: ${escapeHtml(item.comprobante_lomasoft)}</span>` : ''}
                ${item.estado === 'Orden de Retiro' ? `<span class="estado-badge" style="display:block; margin-top:5px; background-color: ${['ESPERANDO_MOSTRADOR', 'INGRESADO_LOCAL'].includes(item.estado_logistico) ? '#e2f0d9; color: #38761d' : '#fff2cc; color: #b45f06'}; border: 1px solid ${['ESPERANDO_MOSTRADOR', 'INGRESADO_LOCAL'].includes(item.estado_logistico) ? '#6aa84f' : '#f1c232'}">${item.estado_logistico === 'ESPERANDO_MOSTRADOR' ? '🏪 Trae Cliente' : item.estado_logistico === 'INGRESADO_LOCAL' ? '🔧 En Mantenimiento' : '🚚 Retira Chofer'}</span>` : ''}
                ${item.nodo_pedido_id && ['ESPERANDO_TRANSFERENCIA', 'CORTE_VENCIDO_SIN_PAGO', 'SUSPENDIDO_NODO'].includes(String(item.estado_logistico || '').toUpperCase()) ? `<span class="estado-badge" style="display:block; margin-top:5px; background-color: ${item.estado_logistico === 'CORTE_VENCIDO_SIN_PAGO' ? '#fee2e2; color: #991b1b; border: 1px solid #fca5a5;' : '#fffbeb; color: #b45309; border: 1px solid #fcd34d;'} font-weight: bold; font-size: 0.75rem;">${item.estado_logistico === 'SUSPENDIDO_NODO' ? '⏸️ Pausado por Nodo' : (item.estado_logistico === 'CORTE_VENCIDO_SIN_PAGO' ? '⚠️ Corte Vencido sin Pago' : '⏳ Esperando Transferencia')}${item.nodo_fecha_corte_label ? ` · Corte: ${escapeHtml(item.nodo_fecha_corte_label)}` : ''}</span>` : ''}
                ${item.estado === 'Administrativa NC' ? `<span class="estado-badge badge-purple" style="display:block; margin-top:5px; background-color: #f3e5f5; color: #6a1b9a; border: 1px solid #ce93d8;">📁 Admin (Solo NC)</span>` : ''}
                ${item.estado === 'Administrativa NC' && item.tiene_borrador && item.id_borrador ? `<span class="estado-badge" style="display:block; margin-top:5px; background-color: #ffe8cc; color: #d9480f; border: 1px solid #ffd8a8;">📝 Borrador NC</span>` : ''}
            </td>
            <td class="text-center">${accionesHTML}</td>
        </tr>
        <tr class="detalles-row" id="${rowIdAttr}" style="display: none;">
            <td colspan="7" class="detalles-container">
                <div class="loading-detalles">Cargando detalles...</div>
            </td>
        </tr>
    `;
}

/**
 * Actualizar tabla de presupuestos
 */
function updatePresupuestosTable(data) {
    if (appState.activeTab === 'ventas') {
        data = data.filter(item => item.categoria !== 'Orden de Retiro');
    } else if (appState.activeTab === 'retiros') {
        data = data.filter(item => item.categoria === 'Orden de Retiro');
    }

    console.log(`🔍 [PRESUPUESTOS-JS] Actualizando tabla con ${data.length} registros (agrupar=${appState.agruparPorNodo})...`);

    const tbody = document.getElementById('tbody-presupuestos');
    if (!tbody) {
        console.error('❌ [PRESUPUESTOS-JS] No se encontró tbody-presupuestos');
        return;
    }

    if (data.length === 0) {
        tbody.innerHTML = `
            <tr>
                <td colspan="7" class="no-data">
                    No se encontraron registros con los filtros aplicados
                </td>
            </tr>
        `;
        actualizarBarraConsolidadoUI();
        return;
    }

    if (!appState.agruparPorNodo) {
        tbody.innerHTML = data.map(item => renderFilaPresupuestoHTML(item, { esStandbyContext: false })).join('');
        actualizarBarraConsolidadoUI();
        return;
    }

    const gruposMap = new Map();
    const directos = [];
    for (const item of data) {
        if ((item.nodo_origen_tipo === 'PEDIDO_VECINO' || item.nodo_origen_tipo === 'MAYORISTA_DIRECTO') && item.nodo_id) {
            const key = `nodo_${item.nodo_id}`;
            if (!gruposMap.has(key)) {
                gruposMap.set(key, {
                    key,
                    nodoId: Number(item.nodo_id),
                    marca: item.nodo_marca || 'Nodo',
                    color: item.nodo_color_primario || '#4f46e5',
                    items: [],
                    vecinosCount: 0,
                    mayoristasCount: 0,
                    totalCargoNodo: 0
                });
            }
            const g = gruposMap.get(key);
            g.items.push(item);
            if (item.nodo_origen_tipo === 'PEDIDO_VECINO') {
                g.vecinosCount++;
                g.totalCargoNodo += Number(item.nodo_cargo_lamda_real || 0);
            } else {
                g.mayoristasCount++;
                g.totalCargoNodo += Number(item.total_final || 0);
            }
        } else {
            directos.push(item);
        }
    }

    let html = '';
    for (const g of gruposMap.values()) {
        const colapsado = Boolean(appState.gruposColapsados[g.key]);
        const idsGrupo = g.items.map(x => Number(x.id));
        const marcaEsc = escapeHtml(g.marca).replace(/'/g, "\\'");
        const colorEsc = escapeHtml(g.color).replace(/'/g, "\\'");
        html += `
            <tr class="nodo-group-header-row">
                <td colspan="7" style="border-left: 4px solid ${escapeHtml(g.color)};">
                    <div class="nodo-group-header-bar">
                        <div class="nodo-group-left" onclick="toggleColapsarGrupoNodo('${g.key}')">
                            <span>${colapsado ? '▶' : '▼'}</span>
                            <span class="nodo-pill-badge" style="background:${escapeHtml(g.color)};">🛍️ ${escapeHtml(g.marca)}</span>
                            <span class="nodo-group-meta">
                                ${g.items.length} registro${g.items.length !== 1 ? 's' : ''}
                                (${g.vecinosCount} vecino${g.vecinosCount !== 1 ? 's' : ''} · ${g.mayoristasCount} mayorista${g.mayoristasCount !== 1 ? 's' : ''})
                                · Cargo total LAMDA → Nodo: <strong>$${formatNumber(g.totalCargoNodo)}</strong>
                            </span>
                        </div>
                        <div class="nodo-group-actions">
                            <button type="button" class="btn-group-mini" onclick="seleccionarGrupoNodoParaConsolidado(${g.nodoId}, '${marcaEsc}', '${colorEsc}', '${idsGrupo.join(',')}')">
                                ☑️ Seleccionar grupo
                            </button>
                            <button type="button" class="btn-consolidado-primary" style="padding:4px 10px;font-size:0.76rem;" onclick="abrirConsolidadoPorIds(${g.nodoId}, [${idsGrupo.join(',')}], false)">
                                📊 Consolidado
                            </button>
                        </div>
                    </div>
                </td>
            </tr>
        `;
        if (!colapsado) {
            html += g.items.map(it => renderFilaPresupuestoHTML(it, { esStandbyContext: false })).join('');
        }
    }

    if (directos.length > 0) {
        const colapsadoDir = Boolean(appState.gruposColapsados['directos_lamda']);
        html += `
            <tr class="nodo-group-header-row">
                <td colspan="7" style="border-left: 4px solid #334155;">
                    <div class="nodo-group-header-bar">
                        <div class="nodo-group-left" onclick="toggleColapsarGrupoNodo('directos_lamda')">
                            <span>${colapsadoDir ? '▶' : '▼'}</span>
                            <span class="nodo-pill-badge" style="background:#334155;">🏢 Directos LAMDA</span>
                            <span class="nodo-group-meta">${directos.length} presupuesto${directos.length !== 1 ? 's' : ''} directos</span>
                        </div>
                    </div>
                </td>
            </tr>
        `;
        if (!colapsadoDir) {
            html += directos.map(it => renderFilaPresupuestoHTML(it, { esStandbyContext: false })).join('');
        }
    }

    tbody.innerHTML = html;
    actualizarBarraConsolidadoUI();
    console.log('✅ [PRESUPUESTOS-JS] Tabla actualizada');
}

/**
 * Constantes canónicas de Tipos de Comprobante por Solapa
 */
const COMPROBANTES_VENTA = [
    { value: '', label: 'Todos los comprobantes' },
    { value: 'Factura', label: 'Factura' },
    { value: 'Remito-Efectivo', label: 'Remito-Efectivo' },
    { value: 'Efectivo', label: 'Efectivo' }
];

const COMPROBANTES_RETIRO = [
    { value: '', label: 'Todos los comprobantes' },
    { value: 'Orden de Retiro', label: 'Orden de Retiro' },
    { value: 'Remito-Efectivo', label: 'Remito-Efectivo' }
];

/**
 * Constantes canónicas de Estados Operativos por Solapa
 */
const ESTADOS_VENTA = [
    'Entregado',
    'Facturado',
    'Enviado a Facturación',
    'Anulado por el Cliente',
    'Anulado'
];

const ESTADOS_RETIRO = [
    'Orden de Retiro',
    'Retirado',
    'Recibido',
    'En Auditoría',
    'Conciliado',
    'Administrativa NC',
    'Anulado'
];

/**
 * Actualizar filtro de categorías / tipos de comprobante según la solapa activa
 */
function updateCategoriasFilter() {
    const select = document.getElementById('filtro-categoria');
    if (!select) {
        console.log('⚠️ [PRESUPUESTOS-JS] No se encontró elemento filtro-categoria');
        return;
    }

    const valorPrevio = appState.filtros.categoria || select.value;
    select.innerHTML = '';

    const opciones = appState.activeTab === 'retiros' ? COMPROBANTES_RETIRO : COMPROBANTES_VENTA;
    opciones.forEach(opt => {
        const option = document.createElement('option');
        option.value = opt.value;
        option.textContent = opt.label;
        select.appendChild(option);
    });

    // Mantener selección si aún es válida
    const existeOpcion = opciones.some(opt => opt.value === valorPrevio);
    if (existeOpcion && valorPrevio) {
        select.value = valorPrevio;
        appState.filtros.categoria = valorPrevio;
    } else {
        select.value = '';
        appState.filtros.categoria = '';
    }

    console.log(`✅ [PRESUPUESTOS-JS] Filtro de comprobantes actualizado para tab ${appState.activeTab}`);
}

/**
 * Actualizar filtro de estados con botones - Contextual y Canónico por Solapa
 */
function updateEstadosFilter() {
    const container = document.getElementById('botones-estado');
    if (!container) {
        console.log('⚠️ [PRESUPUESTOS-JS] No se encontró elemento botones-estado');
        return;
    }

    // Limpiar contenido existente
    container.innerHTML = '';

    const estadosVisibles = appState.activeTab === 'retiros' ? ESTADOS_RETIRO : ESTADOS_VENTA;

    console.log(`🔍 [PRESUPUESTOS-JS] Actualizando filtro de estados (${appState.activeTab}): ${estadosVisibles.length} estados`);

    // Crear botones para cada estado canónico
    estadosVisibles.forEach(estado => {
        const button = document.createElement('button');
        button.className = 'btn-estado';
        button.textContent = estado;
        button.dataset.estado = estado;
        button.type = 'button';

        // Marcar como activo si está en los filtros guardados
        if (appState.filtros.estado && appState.filtros.estado.includes(estado)) {
            button.classList.add('active');
        }

        // Event listener para toggle del estado
        button.addEventListener('click', function () {
            toggleEstadoButton(this);
        });

        container.appendChild(button);
    });

    console.log('✅ [PRESUPUESTOS-JS] Filtro de estados actualizado con botones canónicos');
}

/**
 * Toggle estado de un botón de filtro
 */
function toggleEstadoButton(button) {
    const estado = button.dataset.estado;
    const isActive = button.classList.contains('active');

    if (isActive) {
        // Desactivar
        button.classList.remove('active');
        // Remover del array de filtros
        appState.filtros.estado = appState.filtros.estado.filter(e => e !== estado);
        console.log(`🔍[PRESUPUESTOS - JS] Estado desactivado: ${estado} `);
    } else {
        // Activar
        button.classList.add('active');
        // Agregar al array de filtros
        if (!appState.filtros.estado.includes(estado)) {
            appState.filtros.estado.push(estado);
        }
        console.log(`🔍[PRESUPUESTOS - JS] Estado activado: ${estado} `);
    }

    console.log(`🔍[PRESUPUESTOS - JS] Estados seleccionados: [${appState.filtros.estado.join(', ')}]`);

    // Guardar filtros
    saveFiltersToStorage();

    // Aplicar filtros
    applyFilters();
}

/**
 * Actualizar indicador de estado compacto
 */
function updateStatusIndicator(status, message) {
    const indicatorDot = document.getElementById('status-indicator-dot');

    if (indicatorDot) {
        // Remover clases anteriores
        indicatorDot.className = 'status-indicator-dot';

        // Agregar clase según estado
        if (status === 'active') {
            indicatorDot.classList.add('active');
        } else if (status === 'error') {
            indicatorDot.classList.add('error');
        }
        // Si es 'loading', usa el estado por defecto (amarillo con pulse)

        console.log(`🔍[PRESUPUESTOS - JS] Estado actualizado: ${status} - ${message} `);
    }
}

/**
 * Controlar estado de loading
 */
function setLoading(loading) {
    appState.loading = loading;

    const loadingIndicator = document.getElementById('loading-indicator');
    const btnCargarDatos = document.getElementById('btn-cargar-datos');

    if (loadingIndicator) {
        loadingIndicator.style.display = loading ? 'flex' : 'none';
    }

    if (btnCargarDatos) {
        btnCargarDatos.disabled = loading;
        btnCargarDatos.textContent = loading ? '⏳ Cargando...' : '📊 Cargar Presupuestos';
    }

    console.log(`🔍[PRESUPUESTOS - JS] Loading state: ${loading} `);
}

/**
 * Mostrar mensaje al usuario - Solo indicador visual sutil
 */
function showMessage(message, type = 'info') {
    // Mantener console.log para depuración
    console.log(`🔍[PRESUPUESTOS - JS] ${type.toUpperCase()}: ${message} `);

    const container = document.getElementById('message-container');
    if (!container) return;

    // Crear solo el círculo de color, sin texto
    const messageDiv = document.createElement('div');
    messageDiv.className = `message ${type} `;

    container.appendChild(messageDiv);

    // Auto-remove después de 3 segundos
    setTimeout(() => {
        if (messageDiv.parentElement) {
            messageDiv.remove();
        }
    }, 3000);
}

/**
 * Fetch con reintentos
 */
async function fetchWithRetry(url, options = {}, attempts = CONFIG.RETRY_ATTEMPTS) {
    console.log(`🔍[PRESUPUESTOS - JS] Fetch: ${url} (intentos restantes: ${attempts})`);

    try {
        const response = await fetch(url, options);

        if (!response.ok) {
            throw new Error(`HTTP ${response.status}: ${response.statusText} `);
        }

        return response;
    } catch (error) {
        if (attempts > 1) {
            console.log(`⚠️[PRESUPUESTOS - JS] Reintentando en ${CONFIG.RETRY_DELAY}ms...`);
            await new Promise(resolve => setTimeout(resolve, CONFIG.RETRY_DELAY));
            return fetchWithRetry(url, options, attempts - 1);
        }
        throw error;
    }
}

/**
 * Utilidades
 */

// Debounce function
function debounce(func, wait) {
    let timeout;
    return function executedFunction(...args) {
        const later = () => {
            clearTimeout(timeout);
            func(...args);
        };
        clearTimeout(timeout);
        timeout = setTimeout(later, wait);
    };
}

// Formatear números
function formatNumber(num) {
    return new Intl.NumberFormat('es-AR', {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2
    }).format(num);
}

// Fix fechas: diagnóstico + parse seguro + ORDER BY en BD – YYYY-MM-DD
// Función para parsear fecha ISO sin UTC
function parseISO(iso) {
    if (!iso || iso === '1970-01-01') return null;
    const [y, m, d] = iso.split('-').map(Number);
    return new Date(y, m - 1, d);
}

// Fix fechas: diagnóstico + parse seguro + ORDER BY en BD – YYYY-MM-DD
// Función para formatear fecha sin UTC y sin hora
function fmt(iso) {
    if (!iso || iso === '1970-01-01') return '—';
    const [y, m, d] = iso.split('-');
    return `${d} /${m}/${y} `;
}

// Formatear fechas en formato dd/mm/yyyy (sin hora) - Fix fechas: diagnóstico + parse seguro + ORDER BY en BD – YYYY-MM-DD
function formatDateDDMMYYYY(dateString) {
    if (!dateString) return 'N/A';

    // Fix fechas: diagnóstico + parse seguro + ORDER BY en BD – YYYY-MM-DD
    // Usar función fmt segura para fechas YYYY-MM-DD
    if (typeof dateString === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(dateString)) {
        return fmt(dateString);
    }

    // Fallback para otros formatos (mantener compatibilidad)
    try {
        const date = new Date(dateString);
        const day = String(date.getDate()).padStart(2, '0');
        const month = String(date.getMonth() + 1).padStart(2, '0');
        const year = date.getFullYear();

        return `${day} /${month}/${year} `;
    } catch (error) {
        console.error('❌ [PRESUPUESTOS-JS] Error al formatear fecha:', error);
        return 'Fecha inválida';
    }
}

// Formatear fechas (función original mantenida para compatibilidad)
function formatDate(dateString) {
    if (!dateString) return 'N/A';

    try {
        const date = new Date(dateString);
        return new Intl.DateTimeFormat('es-AR', {
            year: 'numeric',
            month: '2-digit',
            day: '2-digit',
            hour: '2-digit',
            minute: '2-digit'
        }).format(date);
    } catch (error) {
        console.error('❌ [PRESUPUESTOS-JS] Error al formatear fecha:', error);
        return 'Fecha inválida';
    }
}

// Formatear fechas en formato dd/mm/yyyy hh:mm según requerimientos
function formatDateDDMMYYYYWithTime(dateString) {
    if (!dateString) return 'N/A';

    // Para fechas YYYY-MM-DD (solo fecha), agregar hora por defecto
    if (typeof dateString === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(dateString)) {
        const [y, m, d] = dateString.split('-');
        return `${d} /${m}/${y} 00:00`;
    }

    // Para fechas con hora
    try {
        const date = new Date(dateString);
        const day = String(date.getDate()).padStart(2, '0');
        const month = String(date.getMonth() + 1).padStart(2, '0');
        const year = date.getFullYear();
        const hours = String(date.getHours()).padStart(2, '0');
        const minutes = String(date.getMinutes()).padStart(2, '0');

        return `${day} /${month}/${year} ${hours}:${minutes} `;
    } catch (error) {
        console.error('❌ [PRESUPUESTOS-JS] Error al formatear fecha con hora:', error);
        return 'Fecha inválida';
    }
}

/**
 * Toggle detalles de un presupuesto
 */
async function toggleDetalles(presupuestoId, context = '') {
    console.log(`🔍 [PRESUPUESTOS-JS] Expandiendo detalles para presupuesto ID: ${presupuestoId} (${context || 'main'})`);

    const isStandby = context === 'standby';
    const detallesRow = document.getElementById(isStandby ? `detalles-standby-${presupuestoId}` : `detalles-${presupuestoId}`);
    const selectorBtn = isStandby
        ? `[onclick="toggleDetalles(${presupuestoId}, 'standby')"]`
        : `[onclick="toggleDetalles(${presupuestoId})"]`;
    const expandButton = document.querySelector(selectorBtn);
    const expandIcon = expandButton?.querySelector('.expand-icon');

    if (!detallesRow) {
        console.error('❌ [PRESUPUESTOS-JS] No se encontró la fila de detalles');
        return;
    }

    // Si ya está visible, ocultarlo
    if (detallesRow.style.display !== 'none') {
        detallesRow.style.display = 'none';
        if (expandIcon) expandIcon.textContent = '+';
        console.log('✅ [PRESUPUESTOS-JS] Detalles ocultados');
        return;
    }

    // Mostrar la fila y cargar detalles
    detallesRow.style.display = 'table-row';
    if (expandIcon) expandIcon.textContent = '-';

    try {
        // Verificar si ya se cargaron los detalles
        const container = detallesRow.querySelector('.detalles-container');
        if (container.dataset.loaded === 'true') {
            console.log('✅ [PRESUPUESTOS-JS] Detalles ya cargados, mostrando');
            return;
        }

        // Mostrar loading
        container.innerHTML = '<div class="loading-detalles">🔄 Cargando detalles de artículos...</div>';

        // Hacer petición AJAX
        const response = await fetchWithRetry(URLS.DETALLES(presupuestoId));
        const data = await response.json();

        if (data.success) {
            console.log(`✅[PRESUPUESTOS - JS] Detalles cargados: ${data.data.total_articulos} artículos`);

            // Fallback robusto en frontend: si viene código crudo, buscar descripción en sugerencias
            const detalles = data.data.detalles || [];
            for (const item of detalles) {
                const desc = item.descripcion_articulo || item.descripcion || item.articulo || '';
                const esCodigoCrudo = desc === item.codigo_barras || desc === item.articulo || desc === item.articulo_numero;
                if ((!desc || esCodigoCrudo) && item.codigo_barras) {
                    try {
                        const sugResponse = await fetch(`/api/presupuestos/articulos/sugerencias?q=${encodeURIComponent(item.codigo_barras)}&limit=1`);
                        const sugResult = await sugResponse.json();
                        if (sugResponse.ok && sugResult.success && sugResult.data && sugResult.data.length > 0) {
                            const friendlyDesc = sugResult.data[0].descripcion || sugResult.data[0].nombre || '';
                            if (friendlyDesc) {
                                item.descripcion_articulo = friendlyDesc;
                                item.descripcion = friendlyDesc;
                            }
                        }
                    } catch (e) {
                        console.error('Error fetching friendly description for list view:', e);
                    }
                }
            }

            // Renderizar detalles
            container.innerHTML = renderDetallesArticulos(data.data);
            container.dataset.loaded = 'true';
        } else {
            throw new Error(data.message || 'Error al cargar detalles');
        }

    } catch (error) {
        console.error('❌ [PRESUPUESTOS-JS] Error al cargar detalles:', error);

        const container = detallesRow.querySelector('.detalles-container');
        container.innerHTML = `
            <div class="error-detalles">
                ❌ Error al cargar detalles: ${error.message}
                <button onclick="toggleDetalles(${presupuestoId})" class="btn-retry">Reintentar</button>
            </div>
        `;

        showMessage('Error al cargar detalles del presupuesto', 'error');
    }
}

function cambiarTabDetalleNodo(presupuestoId, tab) {
    appState.nodoDetalleTabPorId[presupuestoId] = tab === 'nodo_vecino_b2c' ? 'nodo_vecino_b2c' : 'lamda_nodo';
    const data = appState.detallesCachePorId[presupuestoId];
    if (!data) return;
    [`detalles-${presupuestoId}`, `detalles-standby-${presupuestoId}`].forEach(rowId => {
        const container = document.getElementById(rowId)?.querySelector('.detalles-container');
        if (container && container.dataset.loaded === 'true') {
            container.innerHTML = renderDetallesArticulos(data);
        }
    });
}
window.cambiarTabDetalleNodo = cambiarTabDetalleNodo;

function toggleDiscriminarIvaNodo(presupuestoId, checked) {
    appState.nodoDiscriminarIvaPorId[presupuestoId] = Boolean(checked);
    const data = appState.detallesCachePorId[presupuestoId];
    if (!data) return;
    [`detalles-${presupuestoId}`, `detalles-standby-${presupuestoId}`].forEach(rowId => {
        const container = document.getElementById(rowId)?.querySelector('.detalles-container');
        if (container && container.dataset.loaded === 'true') {
            container.innerHTML = renderDetallesArticulos(data);
        }
    });
}
window.toggleDiscriminarIvaNodo = toggleDiscriminarIvaNodo;

function abrirImpresionVistaNodo(presupuestoId, vista, abrirEnvio = false) {
    const disc = Boolean(appState.nodoDiscriminarIvaPorId[presupuestoId]);
    let url = `/pages/imprimir-presupuesto.html?id=${presupuestoId}&vista=${encodeURIComponent(vista)}`;
    if (vista === 'lamda_nodo') {
        url += `&discriminar_iva=${disc ? 'true' : 'false'}`;
    }
    if (abrirEnvio) {
        url += '&abrir_envio=1';
    }
    window.location.href = url;
}
window.abrirImpresionVistaNodo = abrirImpresionVistaNodo;

function renderNodoDualPanel(data) {
    const { presupuesto, nodo_resumen: nr } = data;
    const pid = Number(presupuesto.id);
    const tabActivo = appState.nodoDetalleTabPorId[pid] || 'lamda_nodo';
    const discriminar = Boolean(appState.nodoDiscriminarIvaPorId[pid]);
    const liq = nr.liquidacion_lamda_nodo || {};
    const nodo = nr.nodo || {};
    const vec = nr.vecino || {};
    const colorMarca = nodo.color_primario || '#4f46e5';

    let cuerpoHTML = '';
    if (tabActivo === 'lamda_nodo') {
        const items = nr.items_lamda_nodo || [];
        const headers = discriminar
            ? `<tr><th>Artículo Oficial LAMDA</th><th>Cant.</th><th>Precio Neto</th><th>Alíc. IVA</th><th>IVA</th><th>Subtotal Final</th></tr>`
            : `<tr><th colspan="2">Artículo Oficial LAMDA</th><th>Cant.</th><th>Precio Lista 8 (c/IVA)</th><th>Subtotal</th></tr>`;

        const rows = items.map(it => {
            const alicTxt = `${Number(it.porcentaje_iva || 21) % 1 === 0 ? Number(it.porcentaje_iva).toFixed(0) : formatNumber(it.porcentaje_iva)}%`;
            if (discriminar) {
                return `
                    <tr>
                        <td class="articulo-cell">
                            <span class="articulo-descripcion">${escapeHtml(it.descripcion_oficial_lamda)}</span>
                            <small class="articulo-codigo">(${escapeHtml(it.sku)})</small>
                        </td>
                        <td class="text-center">${formatNumber(it.cantidad)}</td>
                        <td class="text-right">$${formatNumber(it.p_unit_neto)}</td>
                        <td class="text-center">${alicTxt}</td>
                        <td class="text-right">$${formatNumber(it.imp_iva)}</td>
                        <td class="text-right total-cell">$${formatNumber(it.subtotal_final)}</td>
                    </tr>
                `;
            }
            return `
                <tr>
                    <td class="articulo-cell" colspan="2">
                        <span class="articulo-descripcion">${escapeHtml(it.descripcion_oficial_lamda)}</span>
                        <small class="articulo-codigo">(${escapeHtml(it.sku)})</small>
                    </td>
                    <td class="text-center">${formatNumber(it.cantidad)}</td>
                    <td class="text-right">$${formatNumber(it.precio_unitario_final)}</td>
                    <td class="text-right total-cell">$${formatNumber(it.subtotal_final)}</td>
                </tr>
            `;
        }).join('');

        const alicuotasRows = discriminar && Array.isArray(nr.alicuotas_lamda_nodo) && nr.alicuotas_lamda_nodo.length > 0
            ? nr.alicuotas_lamda_nodo.map(al => `
                <tr class="totales-row">
                    <td colspan="${discriminar ? 5 : 4}" class="text-right"><strong>Base Neto ${escapeHtml(al.etiqueta.replace('IVA ', ''))} + ${escapeHtml(al.etiqueta)}:</strong></td>
                    <td class="text-right">$${formatNumber(al.imp_neto)} + $${formatNumber(al.imp_iva)}</td>
                </tr>
            `).join('')
            : '';

        const modalEmpaqueTxt = liq.empaque_modalidad === 'INSUMO_PROPIO'
            ? 'Insumo propio del Nodo'
            : (liq.es_cortesia ? 'Incluida LAMDA (Bonificada)' : 'Incluida LAMDA');

        cuerpoHTML = `
            <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px; margin-bottom:8px;">
                <div style="font-size:0.84rem; color:#334155;">
                    <strong>Receptor B2B:</strong> ${escapeHtml(nodo.nombre_marca || 'Nodo')} ${nodo.codigo_bunker_cliente ? `(${escapeHtml(nodo.codigo_bunker_cliente)})` : ''} · Lista 8 oficial LAMDA
                </div>
                <div style="display:flex; align-items:center; gap:10px; flex-wrap:wrap;">
                    <label style="display:inline-flex; align-items:center; gap:6px; font-size:0.82rem; font-weight:700; color:#1e293b; cursor:pointer; background:#f8fafc; padding:4px 10px; border:1px solid #cbd5e1; border-radius:6px;">
                        <input type="checkbox" ${discriminar ? 'checked' : ''} onchange="toggleDiscriminarIvaNodo(${pid}, this.checked)">
                        <span>Discriminar IVA por alícuota</span>
                    </label>
                    <button type="button" class="btn-consolidado-primary" style="padding:5px 10px; font-size:0.8rem;" onclick="abrirImpresionVistaNodo(${pid}, 'lamda_nodo', false)">
                        🖨️ Imprimir / PDF LAMDA → Nodo
                    </button>
                    <button type="button" class="btn-consolidado-send" style="padding:5px 10px; font-size:0.8rem;" onclick="abrirImpresionVistaNodo(${pid}, 'lamda_nodo', true)">
                        📨 Enviar al Gestor
                    </button>
                </div>
            </div>
            <div class="detalles-table-container">
                <table class="detalles-table">
                    <thead>${headers}</thead>
                    <tbody>${rows}</tbody>
                    <tfoot>
                        ${discriminar ? `
                        <tr class="totales-row">
                            <td colspan="5" class="text-right"><strong>Subtotal Mercadería Neto + IVA (Lista 8):</strong></td>
                            <td class="text-right">$${formatNumber(nr.subtotal_neto_mercaderia)} + $${formatNumber(nr.subtotal_iva_mercaderia)} = <strong>$${formatNumber(nr.subtotal_final_mercaderia)}</strong></td>
                        </tr>` : ''}
                        ${alicuotasRows}
                    </tfoot>
                </table>
            </div>
            <div class="nodo-liq-grid">
                <div class="nodo-liq-item">
                    <span class="nodo-liq-label">Mercadería Lista 8 (c/IVA)</span>
                    <span class="nodo-liq-val">$${formatNumber(liq.total_base_lamda)}</span>
                </div>
                <div class="nodo-liq-item">
                    <span class="nodo-liq-label">Empaque (${escapeHtml(modalEmpaqueTxt)})</span>
                    <span class="nodo-liq-val">$${formatNumber(liq.costo_empaque_neto)} + $${formatNumber(liq.iva_empaque)} IVA = $${formatNumber(liq.costo_empaque_lamda)}</span>
                </div>
                <div class="nodo-liq-item">
                    <span class="nodo-liq-label">Retención Fiscal Margen (IVA + IIBB)</span>
                    <span class="nodo-liq-val">$${formatNumber(liq.retencion_iva_margen)} + $${formatNumber(liq.retencion_iibb_margen)} = $${formatNumber(liq.retencion_fiscal_margen)}</span>
                </div>
                ${(Number(liq.costo_flete_lamda || 0) > 0 || Number(liq.cobertura_fiscal_flete || 0) > 0) ? `
                <div class="nodo-liq-item">
                    <span class="nodo-liq-label">Logística / Flete LAMDA</span>
                    <span class="nodo-liq-val">$${formatNumber(Number(liq.costo_flete_lamda || 0) + Number(liq.cobertura_fiscal_flete || 0))}</span>
                </div>` : ''}
                <div class="nodo-liq-item" style="background:${liq.es_cortesia ? '#fdf2f8' : '#eef2ff'}; padding:6px 10px; border-radius:6px;">
                    <span class="nodo-liq-label">Cargo Total LAMDA → ${escapeHtml(nodo.nombre_marca || 'Nodo')}</span>
                    <span class="nodo-liq-val" style="color:${liq.es_cortesia ? '#9d174d' : '#312e81'}; font-size:1rem;">
                        ${liq.es_cortesia ? '$0,00 · 🎁 Cortesía bonificada' : '$' + formatNumber(liq.cargo_total_nodo)}
                    </span>
                </div>
            </div>
        `;
    } else {
        const itemsB2c = nr.items_nodo_vecino_b2c || [];
        const rowsB2c = itemsB2c.map(it => `
            <tr>
                <td class="articulo-cell" colspan="2"><span class="articulo-descripcion">${escapeHtml(it.nombre_vidriera)}</span></td>
                <td class="text-center">${formatNumber(it.cantidad)}</td>
                <td class="text-right">$${formatNumber(it.precio_unitario_vecino)}</td>
                <td class="text-right total-cell">$${formatNumber(it.subtotal_vecino)}</td>
            </tr>
        `).join('');

        cuerpoHTML = `
            <div class="nodo-mb-preview-head" style="border-left-color:${escapeHtml(colorMarca)};">
                <div>
                    <strong style="color:${escapeHtml(colorMarca)}; font-size:0.95rem;">${escapeHtml(nodo.nombre_marca || 'Tienda')}</strong>
                    <span style="color:#64748b; margin-left:6px;">Pedido ${escapeHtml(nr.codigo_pedido || ('#' + pid))}</span>
                    <div style="font-size:0.82rem; color:#334155; margin-top:3px;">
                        <strong>Cliente final:</strong> ${escapeHtml(vec.nombre || 'Consumidor Final')}
                        ${vec.telefono ? ` · 📱 ${escapeHtml(vec.telefono)}` : ''}
                        ${vec.direccion ? ` · 📍 ${escapeHtml(vec.direccion)}` : ''}
                    </div>
                </div>
                <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
                    <button type="button" class="btn-consolidado-primary" style="background:${escapeHtml(colorMarca)}; padding:5px 10px; font-size:0.8rem;" onclick="abrirImpresionVistaNodo(${pid}, 'nodo_vecino_b2c', false)">
                        🖨️ Imprimir / PDF Marca Blanca
                    </button>
                    <button type="button" class="btn-consolidado-send" style="padding:5px 10px; font-size:0.8rem;" onclick="abrirImpresionVistaNodo(${pid}, 'nodo_vecino_b2c', true)">
                        📨 Enviar al Comprador
                    </button>
                </div>
            </div>
            <div class="detalles-table-container">
                <table class="detalles-table">
                    <thead>
                        <tr>
                            <th colspan="2">Producto</th>
                            <th>Cantidad</th>
                            <th>Precio Unit.</th>
                            <th>Subtotal</th>
                        </tr>
                    </thead>
                    <tbody>${rowsB2c}</tbody>
                    <tfoot>
                        ${Number(liq.cargo_envio_vecino || 0) > 0 ? `
                        <tr class="totales-row">
                            <td colspan="4" class="text-right"><strong>Envío a domicilio:</strong></td>
                            <td class="text-right">$${formatNumber(liq.cargo_envio_vecino)}</td>
                        </tr>` : ''}
                        <tr class="totales-row" style="background:#f1f5f9;">
                            <td colspan="4" class="text-right"><strong>${liq.es_cortesia ? 'VALOR DE REFERENCIA (Pedido bonificado / Sin cargo):' : 'TOTAL CLIENTE FINAL:'}</strong></td>
                            <td class="text-right total-cell"><strong>$${formatNumber(liq.total_vecino)}</strong></td>
                        </tr>
                    </tfoot>
                </table>
            </div>
        `;
    }

    return `
        <div class="nodo-dual-panel">
            <div class="nodo-dual-topbar">
                <div class="nodo-dual-tabs">
                    <button type="button" class="nodo-dual-tab-btn ${tabActivo === 'lamda_nodo' ? 'active' : ''}" onclick="cambiarTabDetalleNodo(${pid}, 'lamda_nodo')">
                        🏭 LAMDA → ${escapeHtml(nodo.nombre_marca || 'Nodo')} (B2B)
                    </button>
                    <button type="button" class="nodo-dual-tab-btn ${tabActivo === 'nodo_vecino_b2c' ? 'active' : ''}" onclick="cambiarTabDetalleNodo(${pid}, 'nodo_vecino_b2c')">
                        🛍️ ${escapeHtml(nodo.nombre_marca || 'Nodo')} → Cliente Final (Marca Blanca)
                    </button>
                </div>
                <span style="font-size:0.78rem; color:#64748b; font-weight:600;">
                    Presupuesto espejo #${pid} · ${escapeHtml(nr.codigo_pedido || '')}
                </span>
            </div>
            ${cuerpoHTML}
        </div>
    `;
}

/**
 * Renderizar detalles de artículos
 */
function renderDetallesArticulos(data) {
    console.log('🔍 [PRESUPUESTOS-JS] Renderizando detalles de artículos...');

    const { presupuesto, detalles, total_articulos, nodo_resumen } = data;
    appState.detallesCachePorId[presupuesto.id] = data;

    if (nodo_resumen && nodo_resumen.es_pedido_nodo) {
        return renderNodoDualPanel(data);
    }

    if (!detalles || detalles.length === 0) {
        return `
        <div class="detalles-content">
            <div class="detalles-header">
                <h4>📋 Detalles del Presupuesto #${presupuesto.id} (${presupuesto.id_presupuesto_ext})</h4>
                <span class="tipo-comprobante">${presupuesto.tipo_comprobante}</span>
            </div>
            <div class="no-articulos">
                <p>📦 No se encontraron artículos para este presupuesto</p>
            </div>
        </div>
        `;
    }

    const formatoActual = (presupuesto.condicion_iva === 'Responsable Inscripto') ? 'IVA_DISCRIMINADO' : 'IVA_INCLUIDO';
    const descuentoDecimal = parseFloat(presupuesto.descuento) || 0;
    const descuentoPorcentaje = descuentoDecimal * 100;

    let tableHeaders = '';
    let tbodyHTML = '';
    let footerHTML = '';

    // CALCULO UNIFICADO COMPLETO DEL FOOTER (Subtotal Neto, Descuento General, Descuentos Especiales, IVA y Total)
    const subtotalGeneral = detalles.reduce((t, i) => t + ((parseFloat(i.cantidad) || 0) * (parseFloat(i.valor1) || 0)), 0);
    const montoDescuentoGeneral = subtotalGeneral * descuentoDecimal;

    let montoDescuentosEspeciales = 0;
    detalles.forEach(item => {
        const cantidad = parseFloat(item.cantidad) || 0;
        const valor1 = parseFloat(item.valor1) || 0;
        const descEsp = parseFloat(item.descuento_adicional) || 0;
        if (descEsp > 0) {
            montoDescuentosEspeciales += (cantidad * valor1) * (descEsp / 100);
        }
    });

    const baseConDescuento = subtotalGeneral - montoDescuentoGeneral - montoDescuentosEspeciales;

    let iva21Total = 0;
    let iva105Total = 0;

    detalles.forEach(item => {
        const camp2 = parseFloat(item.camp2) || 0;
        const sl = (parseFloat(item.cantidad) || 0) * (parseFloat(item.valor1) || 0);
        const descEsp = parseFloat(item.descuento_adicional) || 0;
        const descTotalLinea = (descuentoPorcentaje + descEsp) / 100;
        const baseLinea = descTotalLinea > 0 ? sl * (1 - descTotalLinea) : sl;
        const ivaLinea = baseLinea * camp2;
        if (Math.abs(camp2 - 0.210) < 0.001) iva21Total += ivaLinea;
        else if (Math.abs(camp2 - 0.105) < 0.001) iva105Total += ivaLinea;
    });

    const totalFinal = baseConDescuento + iva21Total + iva105Total;

    if (formatoActual === 'IVA_INCLUIDO') {
        const subtotalConIva = detalles.reduce((t, i) => {
            const cant = parseFloat(i.cantidad) || 0;
            const v1 = parseFloat(i.valor1) || 0;
            const c2 = parseFloat(i.camp2) || 0;
            return t + (cant * v1 * (1 + c2));
        }, 0);
        const montoDescGeneralConIva = subtotalConIva * descuentoDecimal;
        let montoDescEspConIva = 0;
        detalles.forEach(item => {
            const cant = parseFloat(item.cantidad) || 0;
            const v1 = parseFloat(item.valor1) || 0;
            const c2 = parseFloat(item.camp2) || 0;
            const dEsp = parseFloat(item.descuento_adicional) || 0;
            if (dEsp > 0) {
                montoDescEspConIva += (cant * v1 * (1 + c2)) * (dEsp / 100);
            }
        });
        const totalFinalConIva = subtotalConIva - montoDescGeneralConIva - montoDescEspConIva;

        footerHTML = `
            <tr class="totales-row">
                <td colspan="4" class="text-right"><strong>Subtotal:</strong></td>
                <td class="text-right">$${formatNumber(subtotalConIva)}</td>
            </tr>
            ${descuentoDecimal > 0 ? `
            <tr class="totales-row">
                <td colspan="4" class="text-right"><strong>Descuento General (${formatNumber(descuentoPorcentaje)}%):</strong></td>
                <td class="text-right" style="color: #e74c3c;">-$${formatNumber(montoDescGeneralConIva)}</td>
            </tr>
            ` : ''}
            ${montoDescEspConIva > 0 ? `
            <tr class="totales-row">
                <td colspan="4" class="text-right"><strong>Desc. Especiales:</strong></td>
                <td class="text-right" style="color: #e74c3c;">-$${formatNumber(montoDescEspConIva)}</td>
            </tr>
            ` : ''}
            <tr class="totales-row" style="background-color: #e9ecef;">
                <td colspan="4" class="text-right"><strong style="font-size: 1.1em;">TOTAL FINAL:</strong></td>
                <td class="text-right total-cell"><strong style="font-size: 1.1em; color: #2c3e50;">$${formatNumber(totalFinalConIva)}</strong></td>
            </tr>
        `;
    } else {
        footerHTML = `
            <tr class="totales-row">
                <td colspan="4" class="text-right"><strong>Subtotal Neto:</strong></td>
                <td class="text-right">$${formatNumber(subtotalGeneral)}</td>
            </tr>
            ${descuentoDecimal > 0 ? `
            <tr class="totales-row">
                <td colspan="4" class="text-right"><strong>Descuento General (${formatNumber(descuentoPorcentaje)}%):</strong></td>
                <td class="text-right" style="color: #e74c3c;">-$${formatNumber(montoDescuentoGeneral)}</td>
            </tr>
            ` : ''}
            ${montoDescuentosEspeciales > 0 ? `
            <tr class="totales-row">
                <td colspan="4" class="text-right"><strong>Desc. Especiales:</strong></td>
                <td class="text-right" style="color: #e74c3c;">-$${formatNumber(montoDescuentosEspeciales)}</td>
            </tr>
            ` : ''}
            ${(descuentoDecimal > 0 || montoDescuentosEspeciales > 0) ? `
            <tr class="totales-row">
                <td colspan="4" class="text-right"><strong>Subtotal c/Desc:</strong></td>
                <td class="text-right">$${formatNumber(baseConDescuento)}</td>
            </tr>
            ` : ''}
            ${iva21Total > 0 ? `
            <tr class="totales-row">
                <td colspan="4" class="text-right"><strong>IVA 21.00%:</strong></td>
                <td class="text-right">$${formatNumber(iva21Total)}</td>
            </tr>
            ` : ''}
            ${iva105Total > 0 ? `
            <tr class="totales-row">
                <td colspan="4" class="text-right"><strong>IVA 10.50%:</strong></td>
                <td class="text-right">$${formatNumber(iva105Total)}</td>
            </tr>
            ` : ''}
            <tr class="totales-row" style="background-color: #e9ecef;">
                <td colspan="4" class="text-right"><strong style="font-size: 1.1em;">TOTAL FINAL:</strong></td>
                <td class="text-right total-cell"><strong style="font-size: 1.1em; color: #2c3e50;">$${formatNumber(totalFinal)}</strong></td>
            </tr>
        `;
    }

    if (formatoActual === 'IVA_DISCRIMINADO') {
        tableHeaders = `
            <tr>
                <th>Artículo</th>
                <th>Cantidad</th>
                <th>Precio S/Iva</th>
                <th>IVA %</th>
                <th>Subtotal</th>
            </tr>
        `;

        tbodyHTML = detalles.map(item => {
            const cantidad = parseFloat(item.cantidad) || 0;
            const valor1 = parseFloat(item.valor1) || 0;
            const camp2 = parseFloat(item.camp2) || 0;
            const ivaPorcentaje = camp2 * 100;
            const descripcion = item.descripcion_articulo || item.descripcion || item.articulo || 'Sin descripción';
            const descEsp = parseFloat(item.descuento_adicional) || 0;

            const precioUnitario = valor1;
            const subtotalLinea = cantidad * valor1;

            return `
                <tr>
                    <td class="articulo-cell">
                        <span class="articulo-descripcion">${escapeHtml(descripcion)}</span>
                        ${item.articulo && item.descripcion_articulo !== item.articulo ? `<small class="articulo-codigo">(${escapeHtml(item.articulo)})</small>` : ''}
                        ${descEsp > 0 ? `
                            <div style="margin-top: 3px;">
                                <span class="badge" style="display: inline-block; font-size: 0.75rem; background: #fee2e2; color: #991b1b; border: 1px solid #fca5a5; padding: 2px 6px; border-radius: 4px; font-weight: 600;">
                                    🏷️ Bonificación especial: ${formatNumber(descEsp)}% (Desc. total aplicado: ${formatNumber(descuentoPorcentaje + descEsp)}%)
                                </span>
                            </div>
                        ` : ''}
                    </td>
                    <td class="text-center">${formatNumber(cantidad)}</td>
                    <td class="text-right">$${formatNumber(precioUnitario)}</td>
                    <td class="text-center">${formatNumber(ivaPorcentaje)}%</td>
                    <td class="text-right total-cell">$${formatNumber(subtotalLinea)}</td>
                </tr>
            `;
        }).join('');
    } else {
        tableHeaders = `
            <tr>
                <th colspan="2">Artículo</th>
                <th>Cantidad</th>
                <th>Precio c/Iva</th>
                <th>Subtotal</th>
            </tr>
        `;

        tbodyHTML = detalles.map(item => {
            const cantidad = parseFloat(item.cantidad) || 0;
            const valor1 = parseFloat(item.valor1) || 0;
            const camp2 = parseFloat(item.camp2) || 0;
            const descripcion = item.descripcion_articulo || item.descripcion || item.articulo || 'Sin descripción';
            const descEsp = parseFloat(item.descuento_adicional) || 0;

            const precioUnitario = valor1 * (1 + camp2);
            const subtotalLinea = cantidad * precioUnitario;

            return `
                <tr>
                    <td class="articulo-cell" colspan="2">
                        <span class="articulo-descripcion">${escapeHtml(descripcion)}</span>
                        ${item.articulo && item.descripcion_articulo !== item.articulo ? `<small class="articulo-codigo">(${escapeHtml(item.articulo)})</small>` : ''}
                        ${descEsp > 0 ? `
                            <div style="margin-top: 3px;">
                                <span class="badge" style="display: inline-block; font-size: 0.75rem; background: #fee2e2; color: #991b1b; border: 1px solid #fca5a5; padding: 2px 6px; border-radius: 4px; font-weight: 600;">
                                    🏷️ Bonificación especial: ${formatNumber(descEsp)}% (Desc. total aplicado: ${formatNumber(descuentoPorcentaje + descEsp)}%)
                                </span>
                            </div>
                        ` : ''}
                    </td>
                    <td class="text-center">${formatNumber(cantidad)}</td>
                    <td class="text-right">$${formatNumber(precioUnitario)}</td>
                    <td class="text-right total-cell">$${formatNumber(subtotalLinea)}</td>
                </tr>
            `;
        }).join('');
    }

    return `
        <div class="detalles-content">
            <div class="detalles-header">
                <h4>📋 Detalles del Presupuesto #${presupuesto.id} (${presupuesto.id_presupuesto_ext})</h4>
                <div class="detalles-info">
                    <span class="tipo-comprobante">${presupuesto.tipo_comprobante}</span>
                    <span class="total-articulos">${total_articulos} artículo${total_articulos !== 1 ? 's' : ''}</span>
                    <span class="tipo-comprobante" style="margin-left:8px; background:#e0f2f1; color:#00695c; border-color:#80cbc4;">${formatoActual === 'IVA_DISCRIMINADO' ? 'Factura A (Iva Discriminado)' : 'Factura B (Iva Incluido)'}</span>
                </div>
            </div>
            
            <div class="detalles-table-container">
                <table class="detalles-table">
                    <thead>
                        ${tableHeaders}
                    </thead>
                    <tbody>
                        ${tbodyHTML}
                    </tbody>
                    <tfoot>
                        ${footerHTML}
                    </tfoot>
                </table>
            </div>
        </div>
    `;
}

// Escapar HTML
function escapeHtml(text) {
    const div = document.createElement('div');
    div.textContent = text;
    return div.innerHTML;
}

/**
 * Actualizar controles de paginación - Orden por fecha DESC + paginación – 2024-12-19
 */
function updatePaginationControls() {
    console.log('🔍 [PRESUPUESTOS-JS] Actualizando controles de paginación...');

    // Buscar o crear contenedor de paginación
    let paginationContainer = document.getElementById('pagination-controls');
    if (!paginationContainer) {
        // Crear contenedor si no existe
        paginationContainer = document.createElement('div');
        paginationContainer.id = 'pagination-controls';
        paginationContainer.className = 'pagination-controls';

        // Insertar después de la tabla
        const tableContainer = document.querySelector('.table-container');
        if (tableContainer) {
            tableContainer.parentNode.insertBefore(paginationContainer, tableContainer.nextSibling);
        }
    }

    const { currentPage, totalPages, totalRecords, pageSize, hasNext, hasPrev } = appState.pagination;

    if (totalRecords === 0) {
        paginationContainer.innerHTML = '';
        return;
    }

    paginationContainer.innerHTML = `
        < div class="pagination-info" >
            <span class="records-info">
                Mostrando ${((currentPage - 1) * pageSize) + 1} - ${Math.min(currentPage * pageSize, totalRecords)} de ${totalRecords} registros
            </span>
            <div class="page-size-selector">
                <label for="page-size-select">Registros por página:</label>
                <select id="page-size-select" onchange="changePageSize(this.value)">
                    <option value="50" ${pageSize === 50 ? 'selected' : ''}>50</option>
                    <option value="100" ${pageSize === 100 ? 'selected' : ''}>100</option>
                    <option value="200" ${pageSize === 200 ? 'selected' : ''}>200</option>
                </select>
            </div>
        </div >

        <div class="pagination-buttons">
            <button class="btn-pagination" onclick="goToPage(1)" ${!hasPrev ? 'disabled' : ''} title="Primera página">
                ⏮️ Primera
            </button>
            <button class="btn-pagination" onclick="goToPage(${currentPage - 1})" ${!hasPrev ? 'disabled' : ''} title="Página anterior">
                ⏪ Anterior
            </button>

            <div class="page-info">
                <span>Página ${currentPage} de ${totalPages}</span>
                <input type="number" id="page-input" min="1" max="${totalPages}" value="${currentPage}"
                    onchange="goToPage(this.value)" onkeypress="handlePageInputKeypress(event)"
                    title="Ir a página específica" class="page-input">
            </div>

            <button class="btn-pagination" onclick="goToPage(${currentPage + 1})" ${!hasNext ? 'disabled' : ''} title="Página siguiente">
                Siguiente ⏩
            </button>
            <button class="btn-pagination" onclick="goToPage(${totalPages})" ${!hasNext ? 'disabled' : ''} title="Última página">
                Última ⏭️
            </button>
        </div>
    `;

    console.log(`✅[PRESUPUESTOS - JS] Controles de paginación actualizados - Página ${currentPage}/${totalPages}`);
}

/**
 * Ir a página específica - Orden por fecha DESC + paginación – 2024-12-19
 */
function goToPage(page) {
    const pageNum = parseInt(page);

    if (isNaN(pageNum) || pageNum < 1 || pageNum > appState.pagination.totalPages) {
        console.log(`⚠️ [PRESUPUESTOS-JS] Página inválida: ${page}`);
        showMessage('Número de página inválido', 'warning');
        return;
    }

    if (pageNum === appState.pagination.currentPage) {
        console.log(`⚠️ [PRESUPUESTOS-JS] Ya estás en la página ${pageNum}`);
        return;
    }

    console.log(`🔍 [PRESUPUESTOS-JS] Navegando a página: ${pageNum}`);
    handleCargarDatos(pageNum, true);
}

/**
 * Cambiar tamaño de página - Orden por fecha DESC + paginación – 2024-12-19
 */
function changePageSize(newSize) {
    const size = parseInt(newSize);

    if (isNaN(size) || size < 1) {
        console.log(`⚠️ [PRESUPUESTOS-JS] Tamaño de página inválido: ${newSize}`);
        return;
    }

    console.log(`🔍 [PRESUPUESTOS-JS] Cambiando tamaño de página a: ${size}`);

    // Actualizar estado
    appState.pagination.pageSize = size;
    appState.pagination.currentPage = 1; // Resetear a primera página

    // Recargar datos
    handleCargarDatos(1, true);
}

/**
 * Manejar tecla Enter en input de página - Orden por fecha DESC + paginación – 2024-12-19
 */
function handlePageInputKeypress(event) {
    if (event.key === 'Enter') {
        const page = event.target.value;
        goToPage(page);
    }
}

/**
 * Handler: Nuevo Presupuesto
 */
function handleNuevoPresupuesto() {
    console.log('🔍 [PRESUPUESTOS-JS] Navegando a crear nuevo presupuesto...');

    // Redirigir a la página de crear presupuesto
    window.location.href = '/pages/crear-presupuesto.html';
}

/**
 * Imprimir presupuesto desde la tabla
 */
function imprimirPresupuestoDesdeTabla(presupuestoId) {
    console.log(`🖨️ [PRESUPUESTOS-JS] Navegando a imprimir presupuesto ID: ${presupuestoId}`);

    // Redirigir a la página de impresión con el ID
    window.location.href = `/pages/imprimir-presupuesto.html?id=${presupuestoId}`;
}

/**
 * Editar presupuesto
 */
function editarPresupuesto(presupuestoId) {
    console.log(`🔍 [PRESUPUESTOS-JS] Navegando a editar presupuesto ID: ${presupuestoId}`);

    // Ruteo Inteligente: Detectar si es Orden de Retiro
    let url = `/pages/editar-presupuesto.html?id=${presupuestoId}`;

    const presupuesto = appState.presupuestos.find(p => p.id === presupuestoId);
    if (presupuesto && presupuesto.estado === 'Orden de Retiro') {
        console.log('📦 [RUTEO] Detectado contexto de Retiro puro -> Activando modo retiro en URL');
        url += '&modo=retiro';
    }

    // Redirigir
    window.location.href = url;
}

/**
 * Mostrar modal de confirmación de eliminación
 */
function showDeleteConfirmModal(presupuestoId) {
    console.log(`🔍 [PRESUPUESTOS-JS] Mostrando modal de confirmación para presupuesto ID: ${presupuestoId}`);

    // Buscar información del presupuesto en los datos actuales
    const presupuesto = appState.presupuestos.find(p => p.id === presupuestoId);
    if (!presupuesto) {
        console.error('❌ [PRESUPUESTOS-JS] Presupuesto no encontrado en datos locales');
        showMessage('Error: Presupuesto no encontrado', 'error');
        return;
    }

    // Llenar información del presupuesto en el modal
    const infoContainer = document.getElementById('delete-presupuesto-info');
    if (infoContainer) {
        infoContainer.innerHTML = `
            <div class="presupuesto-details">
                <h4>Información del Presupuesto</h4>
                <div class="detail-row">
                    <span class="label">ID:</span>
                    <span class="value">${presupuesto.id}</span>
                </div>
                <div class="detail-row">
                    <span class="label">Tipo:</span>
                    <span class="value">${escapeHtml(presupuesto.categoria || 'Sin tipo')}</span>
                </div>
                <div class="detail-row">
                    <span class="label">Cliente:</span>
                    <span class="value">${escapeHtml(presupuesto.concepto || 'Sin cliente')}</span>
                </div>
                <div class="detail-row">
                    <span class="label">Fecha:</span>
                    <span class="value">${formatDateDDMMYYYYWithTime(presupuesto.fecha_registro)}</span>
                </div>
                <div class="detail-row">
                    <span class="label">Estado:</span>
                    <span class="value">${escapeHtml(presupuesto.estado || 'Sin estado')}</span>
                </div>
            </div>
        `;
    }

    // Actualizar el texto de advertencia para reflejar borrado físico
    const warningText = document.querySelector('.warning-text');
    if (warningText) {
        warningText.textContent = '⚠️ Esta acción eliminará permanentemente el presupuesto y todos sus detalles de la base de datos. No se puede deshacer.';
    }

    // Actualizar el texto del botón
    const confirmBtn = document.getElementById('btn-confirm-delete');
    if (confirmBtn) {
        confirmBtn.textContent = '🗑️ Eliminar Permanentemente';
    }

    // Guardar el ID del presupuesto a eliminar
    window.presupuestoToDelete = presupuestoId;

    // Mostrar modal
    const modal = document.getElementById('delete-confirm-modal');
    if (modal) {
        modal.style.display = 'flex';
        console.log('✅ [PRESUPUESTOS-JS] Modal de confirmación mostrado');
    }
}

/**
 * Cerrar modal de confirmación de eliminación
 */
function closeDeleteConfirmModal() {
    console.log('🔍 [PRESUPUESTOS-JS] Cerrando modal de confirmación');

    const modal = document.getElementById('delete-confirm-modal');
    if (modal) {
        modal.style.display = 'none';
        window.presupuestoToDelete = null;
        console.log('✅ [PRESUPUESTOS-JS] Modal de confirmación cerrado');
    }
}

/**
 * Confirmar eliminación del presupuesto
 */
async function confirmDeletePresupuesto() {
    const presupuestoId = window.presupuestoToDelete;
    if (!presupuestoId) {
        console.error('❌ [PRESUPUESTOS-JS] No hay presupuesto para eliminar');
        return;
    }

    console.log(`🔍 [PRESUPUESTOS-JS] Confirmando eliminación de presupuesto ID: ${presupuestoId}`);

    // Cerrar modal
    closeDeleteConfirmModal();

    try {
        // Mostrar loading
        showMessage('⏳ Eliminando presupuesto...', 'info');

        // Deshabilitar botón de confirmación para evitar doble envío
        const btnConfirm = document.getElementById('btn-confirm-delete');
        if (btnConfirm) {
            btnConfirm.disabled = true;
            btnConfirm.textContent = '⏳ Eliminando...';
        }

        // Hacer petición DELETE
        const response = await fetchWithRetry(URLS.PRESUPUESTO(presupuestoId), {
            method: 'DELETE',
            headers: {
                'Content-Type': 'application/json'
            }
        });

        const data = await response.json();

        if (response.ok && data.success) {
            console.log('✅ [PRESUPUESTOS-JS] Presupuesto eliminado exitosamente');

            showMessage('✅ Presupuesto eliminado exitosamente', 'success');

            // Recargar la lista de presupuestos
            await handleCargarDatos(appState.pagination.currentPage, true);

        } else {
            throw new Error(data.error || data.message || 'Error desconocido');
        }

    } catch (error) {
        console.error('❌ [PRESUPUESTOS-JS] Error al eliminar presupuesto:', error);
        showMessage(`❌ Error al eliminar presupuesto: ${error.message}`, 'error');
    } finally {
        // Rehabilitar botón
        const btnConfirm = document.getElementById('btn-confirm-delete');
        if (btnConfirm) {
            btnConfirm.disabled = false;
            btnConfirm.textContent = '🗑️ Eliminar Presupuesto';
        }
    }
}

/**
 * Anular presupuesto (legacy - ahora usa modal)
 */
async function anularPresupuesto(presupuestoId) {
    console.log(`🔍 [PRESUPUESTOS-JS] Iniciando proceso de eliminación para presupuesto ID: ${presupuestoId}`);

    // Mostrar modal de confirmación en lugar del confirm() nativo
    showDeleteConfirmModal(presupuestoId);
}

/**
 * SISTEMA DE POLLING PARA AUTOSYNC
 * Actualiza estadísticas automáticamente cuando la sincronización automática está activa
 */

/**
 * Iniciar polling de actualizaciones automáticas
 */
async function startAutoUpdatePolling() {
    // 🛑 [MICRO-ETAPA 6] Polling automático de 20s a Google Sheets retirado (100% Local-First)
    stopAutoUpdatePolling();
}

/**
 * Detener polling de actualizaciones automáticas
 */
function stopAutoUpdatePolling() {
    if (appState.autoUpdatePolling && appState.autoUpdatePolling.intervalId) {
        clearInterval(appState.autoUpdatePolling.intervalId);
        appState.autoUpdatePolling.intervalId = null;
    }
    if (appState.autoUpdatePolling) {
        appState.autoUpdatePolling.isActive = false;
    }
}

/**
 * Verificar si hay actualizaciones disponibles (no-op: proceso legacy GSheets retirado)
 */
async function pollForUpdates() {
    return;
}

/**
 * Verificar si autosync está habilitado (deshabilitado permanentemente en Micro-Etapa 6)
 */
async function checkIfAutoSyncIsEnabled() {
    return false;
}

/**
 * Reiniciar polling según estado actual de autosync (no-op en Micro-Etapa 6)
 */
window.refreshAutoUpdatePolling = async function () {
    stopAutoUpdatePolling();
};

/**
 * ===== SISTEMA DE PERSISTENCIA DE FILTROS =====
 * Guarda y restaura filtros en sessionStorage para mantenerlos
 * al navegar entre páginas del módulo de presupuestos
 */

const STORAGE_KEY_FILTERS = 'presupuestos_filtros_activos';

/**
 * Guardar filtros actuales en sessionStorage
 */
function saveFiltersToStorage() {
    try {
        const filtrosParaGuardar = {
            categoria: appState.filtros.categoria || '',
            clienteId: appState.filtros.clienteId || '',
            presupuestoId: appState.filtros.presupuestoId || '',
            clienteName: appState.filtros.clienteName || '',
            concepto: appState.filtros.concepto || '',
            articulo: appState.filtros.articulo || '',
            canal_origen: appState.filtros.canal_origen || '',
            canal_facturacion: appState.filtros.canal_facturacion || '',
            estado: appState.filtros.estado || [],
            // Guardar también el texto del input de búsqueda
            buscarClienteText: document.getElementById('buscar-cliente')?.value || '',
            buscarArticuloText: document.getElementById('buscar-articulo')?.value || ''
        };

        sessionStorage.setItem(STORAGE_KEY_FILTERS, JSON.stringify(filtrosParaGuardar));
        console.log('💾 [FILTROS-PERSIST] Filtros guardados en sessionStorage:', filtrosParaGuardar);
    } catch (error) {
        console.error('❌ [FILTROS-PERSIST] Error al guardar filtros:', error);
    }
}

/**
 * Restaurar filtros desde sessionStorage
 */
function restoreFiltersFromStorage() {
    try {
        const filtrosGuardados = sessionStorage.getItem(STORAGE_KEY_FILTERS);

        if (!filtrosGuardados) {
            console.log('📭 [FILTROS-PERSIST] No hay filtros guardados');
            return;
        }

        const filtros = JSON.parse(filtrosGuardados);
        console.log('📥 [FILTROS-PERSIST] Restaurando filtros desde sessionStorage:', filtros);

        // Restaurar en appState
        appState.filtros.categoria = filtros.categoria || '';
        appState.filtros.clienteId = filtros.clienteId || '';
        appState.filtros.presupuestoId = filtros.presupuestoId || '';
        appState.filtros.clienteName = filtros.clienteName || '';
        appState.filtros.concepto = filtros.concepto || '';
        appState.filtros.articulo = filtros.articulo || '';
        appState.filtros.canal_origen = filtros.canal_origen || '';
        appState.filtros.canal_facturacion = filtros.canal_facturacion || '';
        appState.filtros.estado = filtros.estado || [];

        // Restaurar valores visuales en los controles
        restoreFilterControls(filtros);

        // Si hay filtros activos, aplicarlos automáticamente
        const hayFiltrosActivos = filtros.categoria ||
            filtros.clienteId ||
            filtros.clienteName ||
            filtros.presupuestoId ||
            filtros.concepto ||
            filtros.articulo ||
            filtros.canal_origen ||
            filtros.canal_facturacion ||
            (filtros.estado && filtros.estado.length > 0);

        if (hayFiltrosActivos) {
            console.log('✅ [FILTROS-PERSIST] Filtros activos detectados - se aplicarán automáticamente');
        }

    } catch (error) {
        console.error('❌ [FILTROS-PERSIST] Error al restaurar filtros:', error);
    }
}

/**
 * Restaurar valores visuales en los controles de filtro
 */
function restoreFilterControls(filtros) {
    console.log('🔍 [FILTROS-PERSIST] Restaurando valores visuales en controles...');

    // Restaurar select de categoría
    const selectCategoria = document.getElementById('filtro-categoria');
    if (selectCategoria && filtros.categoria !== undefined) {
        selectCategoria.value = filtros.categoria;
        console.log(`✅ [FILTROS-PERSIST] Categoría restaurada: ${filtros.categoria}`);
    }

    // Restaurar select de canal origen
    const selectOrigen = document.getElementById('filtro-canal-origen');
    if (selectOrigen && filtros.canal_origen !== undefined) {
        selectOrigen.value = filtros.canal_origen;
        actualizarChipsOrigenUI();
        console.log(`✅ [FILTROS-PERSIST] Canal origen restaurado: ${filtros.canal_origen}`);
    }

    // Restaurar select de canal facturación
    const selectFacturacion = document.getElementById('filtro-canal-facturacion');
    if (selectFacturacion && filtros.canal_facturacion !== undefined) {
        selectFacturacion.value = filtros.canal_facturacion;
        console.log(`✅ [FILTROS-PERSIST] Canal facturación restaurado: ${filtros.canal_facturacion}`);
    }

    // Restaurar input de búsqueda de cliente
    const inputBuscarCliente = document.getElementById('buscar-cliente');
    if (inputBuscarCliente && filtros.buscarClienteText !== undefined) {
        inputBuscarCliente.value = filtros.buscarClienteText;
        console.log(`✅ [FILTROS-PERSIST] Texto de búsqueda restaurado: ${filtros.buscarClienteText}`);
    }

    // Restaurar input de búsqueda de artículo
    const inputBuscarArticulo = document.getElementById('buscar-articulo');
    if (inputBuscarArticulo) {
        const textoArticulo = filtros.buscarArticuloText !== undefined ? filtros.buscarArticuloText : (filtros.articulo || '');
        inputBuscarArticulo.value = textoArticulo;
        console.log(`✅ [FILTROS-PERSIST] Texto de búsqueda de artículo restaurado: ${textoArticulo}`);
    }

    // Restaurar botones de estado (se hace en updateEstadosFilter)
    if (filtros.estado && filtros.estado.length > 0) {
        console.log(`✅ [FILTROS-PERSIST] Estados a restaurar: [${filtros.estado.join(', ')}]`);
    }
}

/**
 * Limpiar filtros guardados (útil para reset manual)
 */
function clearSavedFilters() {
    try {
        sessionStorage.removeItem(STORAGE_KEY_FILTERS);
        console.log('🗑️ [FILTROS-PERSIST] Filtros guardados eliminados');
    } catch (error) {
        console.error('❌ [FILTROS-PERSIST] Error al limpiar filtros:', error);
    }
}

// Exponer función para uso externo si es necesario
window.clearSavedFilters = clearSavedFilters;

/**
 * ===================================
 * FUNCIONES PARA ACORDEÓN DE PRESUPUESTOS SIN CONFIRMAR
 * ===================================
 */

/**
 * Toggle del acordeón - expandir/colapsar
 */
function toggleAccordion(accordionId) {
    console.log(`🔍 [ACCORDION] Toggling acordeón: ${accordionId}`);

    const accordion = document.getElementById(accordionId);
    if (!accordion) {
        console.error(`❌ [ACCORDION] No se encontró el acordeón con ID: ${accordionId}`);
        return;
    }

    // Toggle clase expanded
    accordion.classList.toggle('expanded');

    const isExpanded = accordion.classList.contains('expanded');
    console.log(`✅ [ACCORDION] Acordeón ${isExpanded ? 'expandido' : 'colapsado'}`);
}

/**
 * Actualizar acordeón de presupuestos sin confirmar (Stand By)
 * Filtra presupuestos con estado "Muestra de Fraccionados"
 */
function updateStandByAccordion() {
    console.log('🔍 [ACCORDION] Actualizando acordeón de presupuestos sin confirmar...');

    // Filtrar presupuestos sin confirmar / en standby
    const standByPresupuestos = appState.presupuestos.filter(item =>
        item.estado === 'Sin Confirmar' ||
        item.estado === 'Standby' ||
        item.estado === 'Muestra de Fraccionados' ||
        item.secuencia === 'Standby'
    );

    console.log(`✅ [ACCORDION] Encontrados ${standByPresupuestos.length} presupuestos sin confirmar`);

    // Actualizar contador en el header del acordeón
    const countElement = document.getElementById('standby-count');
    if (countElement) {
        countElement.textContent = standByPresupuestos.length;
    }

    // Actualizar tabla dentro del acordeón
    const tbody = document.getElementById('tbody-standby');
    if (!tbody) {
        console.error('❌ [ACCORDION] No se encontró tbody-standby');
        return;
    }

    // Si no hay presupuestos, mostrar mensaje
    if (standByPresupuestos.length === 0) {
        tbody.innerHTML = `
            <tr>
                <td colspan="7" class="no-data">
                    No hay presupuestos sin confirmar
                </td>
            </tr>
        `;
        return;
    }

    // Renderizar filas reutilizando el renderizador unificado
    tbody.innerHTML = standByPresupuestos.map(item => renderFilaPresupuestoHTML(item, { esStandbyContext: true })).join('');

    console.log('✅ [ACCORDION] Acordeón actualizado con presupuestos sin confirmar');
}

// Exponer función toggleAccordion globalmente para uso en onclick
window.toggleAccordion = toggleAccordion;

window.actualizarPedidosPortalDesdePresupuestos = async function () {
    const btn = document.getElementById('btn-actualizar-portal-rapido');
    const lbl = document.getElementById('lbl-actualizar-portal-presu');
    if (btn && btn.disabled) return;
    if (btn) btn.disabled = true;
    if (lbl) lbl.textContent = 'Revisando...';
    try {
        const res = await fetch(`${CONFIG.API_BASE_URL}/sync/b2b-force`, { method: 'POST' });
        const data = await res.json();
        window.__skipPassiveB2BSyncOnce = true;
        await handleCargarDatos(1, true);
        window.__skipPassiveB2BSyncOnce = false;
        const nov = Number(data?.totalNovedades || 0);
        if (lbl) lbl.textContent = nov > 0 ? `✓ ${nov} novedad(es)` : '✓ Al día';
    } catch (e) {
        if (lbl) lbl.textContent = 'Reintentar';
    } finally {
        if (btn) btn.disabled = false;
        setTimeout(() => {
            if (lbl) lbl.textContent = 'Actualizar Portal';
        }, 3000);
    }
};

/**
 * Cambiar estado de presupuesto entre Standby (Sin Confirmar) y Confirmado (Presupuesto/Orden)
 * A un solo clic desde la tabla principal o acordeón.
 */
window.cambiarEstadoStandby = async function (id, ponerEnStandby) {
    if (!id) return;
    const nuevoEstado = ponerEnStandby ? 'Sin Confirmar' : 'Presupuesto/Orden';
    const nuevaSecuencia = ponerEnStandby ? 'Standby' : 'Imprimir';
    const titulo = ponerEnStandby ? '¿Poner en Standby (Sin Confirmar)?' : '¿Confirmar Presupuesto?';
    const texto = ponerEnStandby
        ? `El presupuesto #${id} quedará en Standby: NO consumirá stock de promociones ni se enviará a la bandeja de Producción para armar o imprimir.`
        : `El presupuesto #${id} pasará a estado activo: reservará stock/promociones y quedará disponible para impresión en Producción.`;
    const confirmButtonText = ponerEnStandby ? '⏳ Sí, poner en Standby' : '▶️ Sí, Confirmar';
    const confirmButtonColor = ponerEnStandby ? '#ff9800' : '#28a745';

    if (typeof Swal !== 'undefined') {
        const result = await Swal.fire({
            title: titulo,
            text: texto,
            icon: ponerEnStandby ? 'warning' : 'question',
            showCancelButton: true,
            confirmButtonText: confirmButtonText,
            confirmButtonColor: confirmButtonColor,
            cancelButtonText: 'Cancelar'
        });
        if (!result.isConfirmed) return;
    } else {
        if (!confirm(`${titulo}\n\n${texto}`)) return;
    }

    try {
        setLoading(true);
        const response = await fetch(`/api/presupuestos/${id}/estado`, {
            method: 'PUT',
            headers: {
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({
                estado: nuevoEstado,
                secuencia: nuevaSecuencia
            })
        });

        const data = await response.json();
        if (data.success) {
            // Actualizar localmente en appState.presupuestos
            const presu = appState.presupuestos.find(p => p.id === parseInt(id));
            if (presu) {
                presu.estado = nuevoEstado;
                presu.secuencia = nuevaSecuencia;
            }
            updatePresupuestosTable(appState.presupuestos);
            updateStandByAccordion();
            if (typeof loadEstadisticas === 'function') {
                loadEstadisticas();
            }

            if (typeof Swal !== 'undefined') {
                Swal.fire({
                    icon: 'success',
                    title: ponerEnStandby ? 'Presupuesto en Standby' : 'Presupuesto Confirmado',
                    text: `El presupuesto #${id} ahora está ${nuevoEstado}.`,
                    timer: 2000,
                    showConfirmButton: false
                });
            } else {
                showMessage(`Estado de presupuesto #${id} actualizado a ${nuevoEstado}`, 'success');
            }
        } else {
            throw new Error(data.error || data.message || 'Error al actualizar estado');
        }
    } catch (err) {
        console.error('❌ Error al cambiar estado standby:', err);
        if (typeof Swal !== 'undefined') {
            Swal.fire({
                icon: 'error',
                title: 'Error',
                text: err.message || 'No se pudo actualizar el estado del presupuesto.'
            });
        } else {
            showMessage(err.message, 'error');
        }
    } finally {
        setLoading(false);
    }
};

console.log('✅ [PRESUPUESTOS-JS] Módulo frontend cargado completamente con paginación, auto-update, persistencia de filtros y acordeón de stand-by');

// ==========================================
// MÓDULO DE INTEGRACIÓN DE FACTURACIÓN (SMART SYNC - FASE 1 STUBS)
// ==========================================

window.sincronizarBorrador = function (presupuestoId, borradorId) {
    if (!presupuestoId) return;

    if (typeof Swal !== 'undefined') {
        Swal.fire({
            title: '¿Actualizar Borrador?',
            text: "Se sincronizarán los últimos cambios del presupuesto hacia el borrador en Facturación.",
            icon: 'warning',
            showCancelButton: true,
            confirmButtonColor: '#f39c12',
            cancelButtonColor: '#d33',
            confirmButtonText: 'Sí, sincronizar',
            cancelButtonText: 'Cancelar'
        }).then(async (result) => {
            if (result.isConfirmed) {
                ejecutarSincronizacionBorrador(presupuestoId);
            }
        });
    } else {
        if (confirm("¿Actualizar Borrador? Se sincronizarán los últimos cambios del presupuesto hacia el borrador.")) {
            ejecutarSincronizacionBorrador(presupuestoId);
        }
    }
};

function resolverUrlFacturacion(rutaRelativa) {
    const ruta = String(rutaRelativa || '/').startsWith('/') ? String(rutaRelativa) : `/${rutaRelativa}`;
    const apiPath = `/api/facturacion${ruta}`;
    return (typeof window.LAMDA_RESOLVE_URL === 'function')
        ? window.LAMDA_RESOLVE_URL(apiPath)
        : apiPath;
}

async function ejecutarSincronizacionBorrador(presupuestoId) {
    try {
        if (typeof Swal !== 'undefined') {
            Swal.fire({
                title: 'Sincronizando...',
                text: 'Actualizando factura borrador con los nuevos totales y descuentos.',
                allowOutsideClick: false,
                didOpen: () => {
                    Swal.showLoading();
                }
            });
        }

        const response = await fetch(resolverUrlFacturacion(`/presupuestos/${presupuestoId}/sincronizar`), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' }
        });

        let data;
        const contentType = response.headers.get("content-type");
        if (contentType && contentType.indexOf("application/json") !== -1) {
            data = await response.json();
        } else {
            const textResponse = await response.text();
            throw new Error(`Respuesta no JSON del servidor: ${textResponse.substring(0, 50)}...`);
        }

        if (response.ok && data.success) {
            if (typeof Swal !== 'undefined') {
                Swal.fire(
                    '¡Sincronizado!',
                    'El borrador ha sido actualizado exitosamente.',
                    'success'
                ).then(() => {
                    if (typeof window.recargarPresupuestos === 'function') {
                        window.recargarPresupuestos();
                    } else {
                        window.location.reload();
                    }
                });
            } else {
                alert('Borrador sincronizado exitosamente.');
                window.location.reload();
            }
        } else {
            throw new Error(data.message || data.error || 'Error desconocido al sincronizar');
        }

    } catch (error) {
        console.error('❌ [SMART-SYNC] Error:', error);
        if (typeof Swal !== 'undefined') {
            Swal.fire(
                'Error al sincronizar',
                error.message || 'Error de comunicación con el servidor',
                'error'
            );
        } else {
            alert('Error al sincronizar: ' + (error.message || 'Error de comunicación con el servidor'));
        }
    }
}

window.crearFacturaBorrador = async function (presupuestoId) {
    if (!presupuestoId) return;

    const TOPE_CF_SIN_IDENTIFICAR_ARCA = 10000000; // RG 5700/2025 ARCA
    let preferencia = 'PREGUNTAR';
    let clienteId = null;
    let clienteNombre = '';
    let clienteCuit = '';
    let clienteDni = '';
    let clienteCondicionIva = 'Consumidor Final';
    let totalPresupuesto = 0;
    let prevFiscal = null;

    // 1. Mostrar loader de obtención de datos
    if (typeof Swal !== 'undefined') {
        Swal.fire({
            title: 'Obteniendo datos...',
            text: 'Consultando perfil fiscal y preferencias del cliente.',
            allowOutsideClick: false,
            didOpen: () => {
                Swal.showLoading();
            }
        });
    }

    try {
        // Fuente única de verdad fiscal en Facturación (:3004 vía proxy /api/facturacion)
        const respPrev = await fetch(resolverUrlFacturacion(`/presupuestos/${presupuestoId}/previsualizacion-fiscal`));
        if (respPrev.ok) {
            const jsonPrev = await respPrev.json();
            if (jsonPrev.success && jsonPrev.data) {
                prevFiscal = jsonPrev.data;
                preferencia = prevFiscal.preferencia_facturacion || 'PREGUNTAR';
                clienteId = prevFiscal.receptor?.cliente_id ?? null;
                clienteNombre = prevFiscal.receptor?.razon_social || 'Cliente';
                clienteCuit = prevFiscal.receptor?.cuit || '';
                clienteDni = prevFiscal.receptor?.dni || '';
                clienteCondicionIva = prevFiscal.receptor?.condicion_iva || 'Consumidor Final';
                totalPresupuesto = parseFloat(prevFiscal.total_estimado) || 0;
            }
        }
    } catch (errPrev) {
        console.warn('⚠️ [PRESUPUESTOS] Previsualización fiscal no disponible, usando fallback local:', errPrev.message);
    }

    if (!prevFiscal) {
        try {
            // Fallback defensivo si el proxy de Facturación no respondió
            const response = await fetch(URLS.PRESUPUESTO(presupuestoId));
            if (response.ok) {
                const resData = await response.json();
                if (resData.success && resData.data) {
                    preferencia = resData.data.preferencia_facturacion || 'PREGUNTAR';
                    clienteId = resData.data.id_cliente;
                    clienteNombre = resData.data.concepto || 'Cliente';
                    clienteCuit = (resData.data.cuit || '').trim();
                    clienteDni = (resData.data.dni || '').trim();
                    clienteCondicionIva = (resData.data.condicion_iva || 'Consumidor Final').trim();
                    totalPresupuesto = parseFloat(resData.data.total_final) || 0;
                }
            }
        } catch (err) {
            console.error('⚠️ [PRESUPUESTOS] Error al obtener datos de facturación del presupuesto:', err);
        }
    }

    // Cerrar loader anterior si existe
    if (typeof Swal !== 'undefined') {
        Swal.close();
    }

    const topeCf = Number(prevFiscal?.tope_cf_sin_identificar) || TOPE_CF_SIN_IDENTIFICAR_ARCA;
    const cuitDigitos = String(clienteCuit || '').replace(/\D/g, '');
    const dniDigitos = String(clienteDni || '').replace(/\D/g, '');
    const esConsumidorFinal = clienteCondicionIva.toLowerCase().includes('consumidor') || clienteCondicionIva.toLowerCase().includes('final');
    const tieneDocumentoFiscal = cuitDigitos.length >= 10 || (dniDigitos.length >= 7 && !/^0+$/.test(dniDigitos));
    const superaTopeCfSinDoc = prevFiscal ? Boolean(prevFiscal.supera_tope_cf_sin_doc) : (esConsumidorFinal && !tieneDocumentoFiscal && totalPresupuesto >= topeCf);
    const puedeFacturarCfSinDoc = prevFiscal ? Boolean(prevFiscal.puede_cf_sin_doc) : (esConsumidorFinal && !tieneDocumentoFiscal && !superaTopeCfSinDoc);
    const habilitadoArca = prevFiscal ? Boolean(prevFiscal.habilitado_arca) : (tieneDocumentoFiscal || puedeFacturarCfSinDoc);
    const tipoCbteLabel = prevFiscal?.tipo_cbte_label || (clienteCondicionIva.toLowerCase().includes('inscripto') ? 'Factura A' : 'Factura B');
    const ptoVtaOficial = Number(prevFiscal?.pto_vta_oficial) || 32;
    const docResumen = prevFiscal?.doc_nro_formateado ? ` · ${prevFiscal.doc_label || 'Doc'} ${prevFiscal.doc_nro_formateado}` : '';

    // 2. Evaluar preferencia
    if (preferencia === 'ARCA' && habilitadoArca) {
        ejecutarFacturacionBorrador(presupuestoId, 'arca');
    } else if (preferencia === 'INTERNO') {
        ejecutarFacturacionBorrador(presupuestoId, 'interno');
    } else if (preferencia === 'ARCA' && !habilitadoArca) {
        const motivoBloqueo = prevFiscal?.motivo_bloqueo_arca || (superaTopeCfSinDoc
            ? `El importe supera el tope de <strong>$${topeCf.toLocaleString('es-AR')}</strong> (RG 5700/2025 ARCA) para Consumidor Final sin identificar y el cliente no posee DNI/CUIL registrado.`
            : `El cliente <strong>${clienteNombre}</strong> (${clienteCondicionIva}) tiene configurada facturación oficial ARCA, pero <strong>no posee CUIT registrado</strong>.`);
        if (typeof Swal !== 'undefined') {
            Swal.fire({
                title: superaTopeCfSinDoc ? 'DNI o CUIL requerido por importe' : 'Cliente sin CUIT para ARCA',
                html: `
                    <p>${motivoBloqueo}</p>
                    <p style="margin-top: 10px; color: #555;">¿Deseás enviarlo como <strong>Presupuesto Aprobado (Interno)</strong>?</p>
                `,
                icon: 'warning',
                showCancelButton: true,
                confirmButtonColor: '#28a745',
                cancelButtonColor: '#6c757d',
                confirmButtonText: '📄 Sí, enviar a Presupuestos Aprobados',
                cancelButtonText: 'Cancelar'
            }).then((r) => {
                if (r.isConfirmed) {
                    ejecutarFacturacionBorrador(presupuestoId, 'interno');
                }
            });
        } else {
            ejecutarFacturacionBorrador(presupuestoId, 'interno');
        }
    } else {
        // Si es PREGUNTAR, consultar al usuario preseleccionando la opción óptima
        const radioArcaChecked = habilitadoArca ? 'checked' : '';
        const radioInternoChecked = !habilitadoArca ? 'checked' : '';
        let avisoDoc = '';
        if (puedeFacturarCfSinDoc) {
            avisoDoc = `
                <div style="background-color: #eff6ff; color: #1e40af; padding: 10px 12px; border-radius: 6px; font-size: 0.9em; margin-bottom: 14px; border-left: 4px solid #3b82f6; line-height: 1.4;">
                    ℹ️ <strong>Consumidor Final sin DNI/CUIL:</strong> ARCA permite emitir ${tipoCbteLabel} sin identificar (<code>DocTipo 99</code>) hasta <strong>$${topeCf.toLocaleString('es-AR')}</strong> (RG 5700/2025). Podés enviarlo a <strong>ARCA</strong> o como <strong>Interno</strong>.
                </div>
            `;
        } else if (!habilitadoArca) {
            const textoWarn = prevFiscal?.motivo_bloqueo_arca || (superaTopeCfSinDoc
                ? `⚠️ <strong>Supera tope sin identificar ($${topeCf.toLocaleString('es-AR')}):</strong> ARCA exige DNI o CUIL para ${tipoCbteLabel} por este importe (RG 5700/2025). Cargá el documento en Clientes Búnker o envialo a <strong>Presupuestos Aprobados (Interno)</strong>.`
                : `⚠️ <strong>Sin CUIT registrado:</strong> Para emitir comprobante oficial ARCA como <strong>${clienteCondicionIva}</strong> se requiere CUIT. <strong>Se recomienda Presupuestos Aprobados (Interno).</strong>`);
            avisoDoc = `
                <div style="background-color: #fff3cd; color: #856404; padding: 10px 12px; border-radius: 6px; font-size: 0.9em; margin-bottom: 14px; border-left: 4px solid #ffc107; line-height: 1.4;">
                    ${textoWarn}
                </div>
            `;
        }

        if (typeof Swal !== 'undefined') {
            Swal.fire({
                title: '¿Cómo deseas facturar?',
                html: `
                    <div style="text-align: left; margin-top: 15px;">
                        ${avisoDoc}
                        <p style="margin-bottom: 10px; font-size: 1.02em;">Selecciona el destino para el presupuesto de <strong>${clienteNombre}</strong>:</p>
                        <p style="margin-bottom: 14px; font-size: 0.85em; color: #64748b;">Condición fiscal: <strong>${clienteCondicionIva}</strong>${docResumen}</p>
                        
                        <div style="margin-bottom: 12px; display: flex; align-items: center; gap: 8px;">
                            <input type="radio" id="fact-dest-interno" name="fact-dest" value="interno" ${radioInternoChecked} style="cursor: pointer; width: 18px; height: 18px;">
                            <label for="fact-dest-interno" style="cursor: pointer; font-weight: 600; font-size: 1em; color: ${!habilitadoArca ? '#2e7d32' : 'inherit'};">Presupuestos Aprobados (Interno · Pto. 90) ${!habilitadoArca ? '⭐ Recomendado' : ''}</label>
                        </div>
                        <div style="margin-bottom: 20px; display: flex; align-items: center; gap: 8px;">
                            <input type="radio" id="fact-dest-arca" name="fact-dest" value="arca" ${radioArcaChecked} ${!habilitadoArca ? 'disabled' : ''} style="cursor: ${habilitadoArca ? 'pointer' : 'not-allowed'}; width: 18px; height: 18px;">
                            <label for="fact-dest-arca" style="cursor: ${habilitadoArca ? 'pointer' : 'not-allowed'}; font-weight: 600; font-size: 1em; opacity: ${habilitadoArca ? '1' : '0.55'};">Verificador de ARCA — ${tipoCbteLabel} (Pto. Vta. ${ptoVtaOficial})</label>
                        </div>
                        
                        <hr style="border: 0; border-top: 1px solid rgba(255,255,255,0.15); margin: 15px 0;">
                        
                        <div style="display: flex; align-items: center; gap: 8px; margin-top: 10px;">
                            <input type="checkbox" id="fact-remember" style="cursor: pointer; width: 16px; height: 16px;">
                            <label for="fact-remember" style="cursor: pointer; font-size: 0.9em; color: var(--text-muted, #888);">Establecer como opción predeterminada para este cliente</label>
                        </div>
                    </div>
                `,
                icon: 'question',
                showCancelButton: true,
                confirmButtonColor: '#3498db',
                cancelButtonColor: '#d33',
                confirmButtonText: 'Continuar',
                cancelButtonText: 'Cancelar',
                preConfirm: () => {
                    const selectedDest = document.querySelector('input[name="fact-dest"]:checked')?.value || 'interno';
                    const remember = document.getElementById('fact-remember')?.checked || false;
                    return { selectedDest, remember };
                }
            }).then(async (result) => {
                if (result.isConfirmed) {
                    const { selectedDest, remember } = result.value;
                    if (remember && clienteId) {
                        try {
                            const prefValue = selectedDest === 'arca' ? 'ARCA' : 'INTERNO';
                            await fetch(`/api/presupuestos/clientes/${clienteId}/preferencia-facturacion`, {
                                method: 'PUT',
                                headers: { 'Content-Type': 'application/json' },
                                body: JSON.stringify({ preferencia_facturacion: prefValue })
                            });
                        } catch (err) {
                            console.error('Error al guardar preferencia del cliente:', err);
                        }
                    }
                    ejecutarFacturacionBorrador(presupuestoId, selectedDest);
                }
            });
        } else {
            // Fallback con confirm tradicional
            if (!habilitadoArca) {
                ejecutarFacturacionBorrador(presupuestoId, 'interno');
            } else if (confirm(`¿Enviar presupuesto de ${clienteNombre} a Factura Oficial Arca? (Aceptar = Oficial, Cancelar = Interno/Presupuesto Aprobado)`)) {
                ejecutarFacturacionBorrador(presupuestoId, 'arca');
            } else {
                ejecutarFacturacionBorrador(presupuestoId, 'interno');
            }
        }
    }
};

async function ejecutarFacturacionBorrador(presupuestoId, tipoFactura) {
    const isInterno = tipoFactura === 'interno';
    const endpoint = isInterno ? 'facturar-local' : 'facturar';
    const textLoading = isInterno ? 'Generando borrador local...' : 'Generando factura borrador...';

    try {
        if (typeof Swal !== 'undefined') {
            Swal.fire({
                title: 'Procesando...',
                text: textLoading,
                allowOutsideClick: false,
                didOpen: () => {
                    Swal.showLoading();
                }
            });
        }

        const response = await fetch(resolverUrlFacturacion(`/presupuestos/${presupuestoId}/${endpoint}`), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' }
        });

        const data = await response.json();

        if (!response.ok) {
            throw new Error(data.message || data.error || `Error HTTP ${response.status}`);
        }

        const successMsg = isInterno 
            ? 'El borrador se envió correctamente al buzón de Presupuestos Aprobados (Interno).' 
            : 'El borrador se envió correctamente al buzón de Comprobantes Oficiales (ARCA).';

        if (typeof Swal !== 'undefined') {
            Swal.fire(
                '¡Enviado!',
                successMsg,
                'success'
            );
        } else {
            alert('¡Enviado! ' + successMsg);
        }

        // Recargar tabla
        if (typeof cargarPresupuestos === 'function') {
            cargarPresupuestos();
        } else {
            window.location.reload();
        }

    } catch (error) {
        console.error('❌ [SMART-SYNC] Error al enviar a facturación:', error);
        const errorMsg = error.message || 'Error de comunicación con el servidor';
        const esErrorDocumento = errorMsg.toLowerCase().includes('documento') || 
                                 errorMsg.toLowerCase().includes('cuit') || 
                                 errorMsg.toLowerCase().includes('afip');

        if (typeof Swal !== 'undefined') {
            if (isInterno || !esErrorDocumento) {
                Swal.fire(
                    'Error',
                    errorMsg,
                    'error'
                );
            } else {
                // Si falló por falta de CUIT al intentar AFIP oficial, ofrecer enviar a interno directamente
                Swal.fire({
                    title: 'Cliente sin CUIT para AFIP',
                    html: `
                        <p style="margin-bottom: 12px; color: #d32f2f;">${errorMsg}</p>
                        <p style="font-size: 0.95em; color: #424242;">El comprobante oficial de AFIP requiere CUIT/CUIL/DNI.<br><br>
                        ¿Deseas enviarlo ahora mismo como <strong>Presupuesto Aprobado (Interno)</strong>?</p>
                    `,
                    icon: 'warning',
                    showCancelButton: true,
                    confirmButtonColor: '#28a745',
                    cancelButtonColor: '#6c757d',
                    confirmButtonText: '📄 Sí, enviar a Presupuestos Aprobados',
                    cancelButtonText: 'Cerrar'
                }).then((res) => {
                    if (res.isConfirmed) {
                        ejecutarFacturacionBorrador(presupuestoId, 'interno');
                    }
                });
            }
        } else {
            alert('Error al facturar: ' + errorMsg);
        }
    }
}

// ==========================================
// CONCILIACIÓN LOMASOFT - FASE 1
// ==========================================

let LOMASOFT_CANDIDATAS = [];

async function buscarCandidatasLomasoft(presupuestoId) {
    try {
        Swal.fire({
            title: 'Buscando en Lomasoft...',
            text: 'Conectando con el ERP...',
            allowOutsideClick: false,
            didOpen: () => Swal.showLoading()
        });

        // Llamar al nuevo endpoint (CORREGIDO)
        const res = await fetch(`/api/presupuestos/${presupuestoId}/buscar-candidatas-lomasoft`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' }
        });

        const json = await res.json();

        if (!res.ok || !json.success) {
            throw new Error(json.message || 'Error en la consulta al túnel');
        }

        // ==========================================
        // VIGÍA DEPURADOR TICKET #037 (PARCHE #039)
        // ==========================================
        console.group('%c[VIGÍA DEPURADOR LOMASOFT] TELEMETRÍA DE CONCILIACIÓN', 'color: white; background: #e74c3c; padding: 4px; font-weight: bold;');
        
        if (json.vigia) {
            console.log('%c1. LA CARNADA (Payload Enviado)', 'color: #3498db; font-weight: bold;');
            console.log(JSON.parse(JSON.stringify(json.vigia.payload)));
            
            console.log('%c2. LA PESCA (Respuesta Cruda)', 'color: #2ecc71; font-weight: bold;');
            console.log(JSON.parse(JSON.stringify(json.vigia.respuestas_crudas)));

            console.log('%c3. LÓGICA DE BLOQUEO INTERNO Y MATCH', 'color: #f39c12; font-weight: bold;');
            console.table(JSON.parse(JSON.stringify(json.vigia.logica_match)));
        }

        console.log('%c4. LÓGICA DE ESTADO "YA VINCULADO" (Evaluación Final)', 'color: #9b59b6; font-weight: bold;');
        if (json.data && json.data.length > 0) {
            json.data.forEach(c => {
                if (c.ya_conciliada) {
                    console.log(`%c[EVALUACIÓN] Factura LomaSoft ID ${c.comprobante_formateado} tiene asignado el presupuesto interno ${c.id_presupuesto_local} (ID Interfaz: ${c.hash_presupuesto_local}). Se marca como YA VINCULADO.`, 'color: #e74c3c; font-weight: bold;');
                } else {
                    console.log(`[EVALUACIÓN] Factura LomaSoft ID ${c.comprobante_formateado} está libre para conciliación.`);
                }
            });
        } else {
            console.log("No hay candidatas para evaluar el bloqueo.");
        }
        
        console.groupEnd();
        // ==========================================

        LOMASOFT_CANDIDATAS = json.data;

        if (!LOMASOFT_CANDIDATAS || LOMASOFT_CANDIDATAS.length === 0) {
            return Swal.fire('Sin resultados', 'Lomasoft no encontró facturas candidatas para este presupuesto.', 'info');
        }

        // Armar HTML de la tabla para SweetAlert2 (CORREGIDO)
        let tablaHtml = `
            <div style="max-height: 400px; overflow-y: auto;">
                <table class="table" style="width:100%; text-align:left; border-collapse: collapse; font-size: 0.9em;">
                    <thead>
                        <tr style="border-bottom: 2px solid #ccc;">
                            <th>Comprobante</th>
                            <th>Fecha</th>
                            <th>Total</th>
                            <th>Acción</th>
                        </tr>
                    </thead>
                    <tbody>
        `;

        LOMASOFT_CANDIDATAS.forEach((candidata, index) => {
            const numeroFormateado = candidata.comprobante_formateado || 'S/N';
            const montoCand = candidata.importe_total || candidata.monto_total || candidata.total || candidata.importe_neto || 0;
            const importe = new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS' }).format(montoCand);
            const fechaRaw = candidata.fecha || candidata.fecha_emision || candidata.fecha_registro;
            const fechaCand = fechaRaw ? new Date(fechaRaw).toLocaleDateString('es-AR') : 'Sin Fecha';

            // Tooltip básico para mostrar artículos (CORREGIDO)
            const artsResumen = (candidata.articulos || []).map(a => `${a.cantidad}x ${a.nombre}`).join(' | ');

            let botonHtml = '';
            if (candidata.ya_conciliada) {
                const titleText = candidata.id_presupuesto_local ? `Usado en Presup. #${candidata.id_presupuesto_local}` : 'Ya vinculado';
                
                let detallesVinculo = '';
                if (candidata.id_presupuesto_local) {
                    const localTotal = candidata.total_presupuesto_local ? new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS' }).format(candidata.total_presupuesto_local) : 'S/D';
                    const localFecha = candidata.fecha_presupuesto_local ? new Date(candidata.fecha_presupuesto_local).toLocaleDateString('es-AR') : 'S/D';
                    const localCliente = candidata.cliente_presupuesto_local || 'Cliente Desconocido';
                    
                    detallesVinculo = `
                        <div style="font-size: 0.8em; color: #e74c3c; margin-top: 6px; font-weight: 500; text-align: center; background: #fdf2f2; padding: 4px; border-radius: 4px; border: 1px solid #fadcdc; width: max-content; margin-left: auto; margin-right: auto;">
                            <strong>Presup. #${candidata.id_presupuesto_local}</strong><br>
                            <span style="font-size: 0.9em; color: #555;">${localCliente}</span><br>
                            <span style="font-size: 0.9em; color: #555;">${localFecha} - ${localTotal}</span>
                        </div>
                    `;
                }

                botonHtml = `
                    <div style="display: flex; flex-direction: column; align-items: center;">
                        <button class="btn btn-sm" disabled style="background-color: #7f8c8d; border: none; padding: 5px 10px; color: white; border-radius: 4px; cursor: not-allowed; opacity: 0.8;" title="${titleText}">
                            Ya vinculado
                        </button>
                        ${detallesVinculo}
                    </div>
                `;
            } else {
                botonHtml = `
                    <button class="btn btn-sm btn-primary" style="background-color: #8e44ad; border: none; padding: 5px 10px; color: white; border-radius: 4px; cursor: pointer;" onclick="seleccionarCandidataLomasoft(${presupuestoId}, ${index})">
                        Seleccionar
                    </button>
                `;
            }

            tablaHtml += `
                <tr style="border-bottom: 1px solid #eee;">
                    <td title="${artsResumen}"><strong>${numeroFormateado}</strong><br><small style="color:#666">${candidata.tipo_comprobante || ''}</small></td>
                    <td>${fechaCand}</td>
                    <td>${importe}</td>
                    <td style="padding: 8px 0;">
                        ${botonHtml}
                    </td>
                </tr>
            `;
        });

        tablaHtml += `</tbody></table></div>`;

        Swal.fire({
            title: 'Facturas Candidatas (Lomasoft)',
            html: tablaHtml,
            width: '850px',
            showConfirmButton: false,
            showCloseButton: true
        });

    } catch (error) {
        console.error("Error Lomasoft:", error);
        Swal.fire('Error', error.message, 'error');
    }
}

// Fase 2 - Implementación Completa de Conciliación
async function seleccionarCandidataLomasoft(presupuestoId, candidataIndex) {
    const seleccionada = LOMASOFT_CANDIDATAS[candidataIndex];
    if (!seleccionada) return;

    try {
        // 1. Mostrar loading mientras guardamos
        Swal.fire({
            title: 'Confirmando conciliación...',
            text: 'Vinculando presupuesto con la factura de Lomasoft...',
            allowOutsideClick: false,
            didOpen: () => Swal.showLoading()
        });

        // 2. Hacer la petición POST al nuevo endpoint de LAMDA
        const payload = {
            codigo: seleccionada.codigo,
            punto_venta: seleccionada.punto_venta,
            comprobante_formateado: seleccionada.comprobante_formateado
        };

        const response = await fetch(`/api/presupuestos/${presupuestoId}/confirmar-conciliacion`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
        });

        const json = await response.json();

        if (!response.ok || !json.success) {
            throw new Error(json.message || 'Error al guardar la conciliación en el servidor');
        }

        // 3. Éxito: Mostrar mensaje de confirmación
        await Swal.fire({
            title: '¡Conciliado!',
            text: `El presupuesto se vinculó exitosamente a la factura ${seleccionada.comprobante_formateado}.`,
            icon: 'success',
            timer: 2500,
            showConfirmButton: false
        });

        // 4. Recargar vista
        handleCargarDatos(appState.pagination.currentPage, true);

    } catch (error) {
        console.error("Error Lomasoft Conciliación:", error);
        Swal.fire('Error al conciliar', error.message, 'error');
    }
}

async function desconciliarLomasoft(presupuestoId) {
    const result = await Swal.fire({
        title: '¿Desvincular Factura?',
        text: 'Esto romperá el vínculo con Lomasoft, reingresará el stock físico y dejará el presupuesto libre. Esta acción quedará registrada en auditoría.',
        icon: 'warning',
        showCancelButton: true,
        confirmButtonColor: '#e74c3c',
        cancelButtonColor: '#95a5a6',
        confirmButtonText: 'Sí, Desconciliar',
        cancelButtonText: 'Cancelar'
    });

    if (!result.isConfirmed) return;

    try {
        Swal.fire({
            title: 'Desconciliando...',
            text: 'Reingresando stock y limpiando vínculos...',
            allowOutsideClick: false,
            didOpen: () => Swal.showLoading()
        });

        const response = await fetch(`/api/presupuestos/${presupuestoId}/desconciliar-lomasoft`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' }
        });

        const data = await response.json();

        if (!response.ok || !data.success) {
            throw new Error(data.message || 'Error al desconciliar el presupuesto.');
        }

        await Swal.fire({
            title: '¡Desconciliado!',
            text: 'El presupuesto ha sido liberado exitosamente.',
            icon: 'success',
            timer: 2000,
            showConfirmButton: false
        });

        // Refrescar grilla
        applyFilters();

    } catch (error) {
        console.error("Error Desconciliación:", error);
        Swal.fire('Error', error.message, 'error');
    }
}

// ==========================================
// EMISIÓN DE NOTA DE CRÉDITO LOCAL (ADMINISTRATIVA)
// ==========================================

window.enviarAFacturador = async function (presupuestoId) {
    if (!presupuestoId) return;

    try {
        const result = await Swal.fire({
            title: '¿Emitir Nota de Crédito Local?',
            text: "Se generará una Nota de Crédito electrónica en AFIP por este presupuesto Administrativo de NC.",
            icon: 'warning',
            showCancelButton: true,
            confirmButtonColor: '#28a745',
            cancelButtonColor: '#d33',
            confirmButtonText: 'Sí, emitir NC',
            cancelButtonText: 'Cancelar'
        });

        if (!result.isConfirmed) return;

        Swal.fire({
            title: 'Procesando...',
            text: 'Emitiendo Nota de Crédito...',
            allowOutsideClick: false,
            didOpen: () => Swal.showLoading()
        });

        // Buscar el detalle del presupuesto en appState para armar el payload
        const presupuesto = appState.presupuestos.find(p => p.id === presupuestoId);
        if (!presupuesto) throw new Error("No se pudo localizar el presupuesto en la vista actual.");

        // Realizamos un fetch para traer los detalles exactos del presupuesto
        const resDetalles = await fetch(URLS.DETALLES(presupuestoId));
        const detallesJson = await resDetalles.json();

        if (!resDetalles.ok || !detallesJson.success) {
            throw new Error('No se pudieron obtener los detalles para la NC');
        }

        const currentClientId = presupuesto.cliente_id ? parseInt(presupuesto.cliente_id.split(' - ')[0]) : null;
        const resolvedFacturaAsociadaId = (detallesJson.data && detallesJson.data.presupuesto && detallesJson.data.presupuesto.factura_asociada_id) 
            ? detallesJson.data.presupuesto.factura_asociada_id 
            : presupuesto.factura_asociada_id;

        const payload = {
            es_nota_credito: true,
            mover_stock: false,
            stock_descontado: true,
            origen_comprobante: 'ADMINISTRATIVA_NC',
            concepto: 1,
            pto_vta: 32,
            cliente: {
                cliente_id: currentClientId
            },
            presupuesto_id: presupuestoId,
            factura_asociada_id: resolvedFacturaAsociadaId,
            precio_modo: 'NETO',
            total: presupuesto.total_final || presupuesto.monto,
            descuento: presupuesto.descuento || 0,
            items: detallesJson.data.detalles.map(d => {
                const aliquot = parseFloat(d.camp2);
                let alicIvaId = 1; // 21% por defecto
                if (aliquot === 0.105 || aliquot === 10.5) {
                    alicIvaId = 2;
                } else if (aliquot === 0) {
                    alicIvaId = 3;
                }
                return {
                    descripcion: d.articulo_nombre || d.articulo || 'Artículo',
                    qty: parseFloat(d.cantidad) || 0,
                    p_unit: parseFloat(d.valor1) || 0,
                    alic_iva_id: alicIvaId
                };
            })
        };

        const response = await fetch('http://localhost:3004/facturacion/facturas', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
        });

        const data = await response.json();

        if (!response.ok || !data.success) {
            throw new Error(data.message || data.error || 'Error al emitir Nota de Crédito');
        }

        await Swal.fire(
            '¡Borrador de NC Generado!',
            'El borrador de la Nota de Crédito ha sido enviado al módulo de facturación local con éxito.',
            'success'
        );

        handleCargarDatos(appState.pagination.currentPage, true);

    } catch (error) {
        console.error('❌ [NC-ADMIN] Error al emitir NC:', error);
        Swal.fire(
            'Error al emitir NC',
            error.message || 'Error de comunicación',
            'error'
        );
    }
};

async function archivarPresupuesto(id) {
    Swal.fire({
        title: '¿Archivar presupuesto?',
        text: 'El registro se ocultará permanentemente de la vista de armado diario y se moverá al historial pasivo. ¿Deseas continuar?',
        icon: 'question',
        showCancelButton: true,
        confirmButtonText: 'Sí, archivar',
        cancelButtonText: 'Cancelar',
        confirmButtonColor: '#e67e22',
        cancelButtonColor: 'rgba(255,255,255,0.05)',
        background: 'hsl(222, 47%, 11%)',
        color: 'var(--text-primary)',
        iconColor: '#e67e22'
    }).then(async (result) => {
        if (result.isConfirmed) {
            try {
                const response = await fetch(`/api/presupuestos/${id}/archivar`, {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json'
                    }
                });
                const data = await response.json();
                if (response.ok && data.success) {
                    Swal.fire({
                        title: 'Presupuesto Archivado',
                        text: 'El registro ha sido archivado exitosamente.',
                        icon: 'success',
                        confirmButtonText: 'Aceptar',
                        confirmButtonColor: 'var(--accent)',
                        background: 'hsl(222, 47%, 11%)',
                        color: 'var(--text-primary)'
                    });
                    // Recargar la grilla
                    if (typeof handleCargarDatos === 'function') {
                        await handleCargarDatos(appState.pagination.currentPage, true);
                    } else {
                        location.reload();
                    }
                } else {
                    throw new Error(data.error || 'Error al archivar');
                }
            } catch (err) {
                console.error('Error al archivar presupuesto:', err);
                Swal.fire({
                    title: 'Error al archivar',
                    text: err.message,
                    icon: 'error',
                    confirmButtonText: 'Aceptar',
                    background: 'hsl(222, 47%, 11%)',
                    color: 'var(--text-primary)'
                });
            }
        }
    });
}
window.archivarPresupuesto = archivarPresupuesto;