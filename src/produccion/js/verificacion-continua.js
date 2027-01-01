/**
 * Verifición Continua ("Manos Libres") - Módulo de Producción
 * Máquina de estados gobernada por emulación de escáner de códigos de barras.
 */

// ==========================================
// 1. VARIABLE DE ESTADO GLOBAL Y DEFINICIONES
// ==========================================

const ESTADOS_VC = {
    ESPERANDO_PEDIDO: 'ESPERANDO_PEDIDO',
    ESPERANDO_ARTICULOS: 'ESPERANDO_ARTICULOS',
    ESPERANDO_EMPAQUE: 'ESPERANDO_EMPAQUE',
    AJUSTE_ESPERANDO_PEDIDO: 'AJUSTE_ESPERANDO_PEDIDO',
    AJUSTE_ESPERANDO_BOLSA: 'AJUSTE_ESPERANDO_BOLSA'
};

// Códigos de hardware (comandos del sistema)
const SYSTEM_COMMANDS = {
    EXIT: 'CMD-OFF',
    ENTER: 'CMD-ON',
    BOLSA_1: 'CMD-BOLSA-1',
    BOLSA_2: 'CMD-BOLSA-2',
    SIN_BOLSA: 'CMD-SIN-BOLSA',
    EDIT_EMPAQUE: 'CMD-EDIT-EMPAQUE'
};

function vc_normalizarComando(raw) {
    return String(raw || '').toUpperCase().replace(/['`´\-_/\s\r\n]/g, '');
}

const vc_estado_actual = {
    estado: ESTADOS_VC.ESPERANDO_PEDIDO, // Estado inicial
    cliente_id: null,
    cliente_nombre: '',
    presupuesto_id_local: null,
    presupuesto_id_ext: null,
    es_nodo_barrial: false,
    vecino_info: null,
    empaque_config: null,
    empaque_bolsas_cantidad: null,
    empaque_modalidad_elegida: '',
    empaque_insumo_elegido: null,
    empaque_override_sesion_modalidad: '',
    empaque_override_sesion_insumo_id: null,
    ajuste_pedido_data: null,
    empaques_extra: [],
    articulos: [],
    errores: {}, // Contenedor persistente de fallos
    // Contadores
    total_pedidos: 0,
    total_escaneados: 0
};

const vc_sesion_lamda = {
    etiquetas_pendientes: 0,
    pedidos_cerrados: [],
    enviando_lote: false
};

let vc_insumosEmpaqueCache = null;

async function vc_cargarInsumosEmpaque() {
    if (Array.isArray(vc_insumosEmpaqueCache)) return vc_insumosEmpaqueCache;
    try {
        const apiBase = typeof base !== 'undefined' ? base : '/api/produccion';
        const res = await fetch(`${apiBase}/insumos-empaque`);
        if (res.ok) {
            const json = await res.json();
            if (json && Array.isArray(json.data)) {
                vc_insumosEmpaqueCache = json.data;
                return vc_insumosEmpaqueCache;
            }
        }
    } catch (_) {}
    return [];
}

function vc_buscarInsumoEmpaquePorCodigo(codigoRaw) {
    if (!Array.isArray(vc_insumosEmpaqueCache)) return null;
    const norm = String(codigoRaw || '').trim().toUpperCase();
    if (!norm) return null;
    return vc_insumosEmpaqueCache.find(i => String(i.codigo || '').trim().toUpperCase() === norm) || null;
}

function vc_actualizarBarraLoteLamda() {
    const bar = document.getElementById('vc-lote-lamda-bar');
    const countEl = document.getElementById('vc-lote-lamda-count');
    const filasEl = document.getElementById('vc-lote-lamda-filas');
    if (!bar) return;

    const cant = Number(vc_sesion_lamda.etiquetas_pendientes || 0);
    if (cant > 0) {
        const filas = Math.ceil(cant / 2);
        bar.style.display = 'flex';
        if (countEl) countEl.textContent = String(cant);
        if (filasEl) filasEl.textContent = `(${filas} ${filas === 1 ? 'fila' : 'filas'} en rollo doble)`;
    } else {
        bar.style.display = 'none';
        if (countEl) countEl.textContent = '0';
        if (filasEl) filasEl.textContent = '(0 filas en rollo)';
    }
}

async function vc_despacharLoteEtiquetasLamdaSiPendientes(motivo = 'CMD-OFF') {
    const cant = Number(vc_sesion_lamda.etiquetas_pendientes || 0);
    if (cant <= 0 || vc_sesion_lamda.enviando_lote) {
        return { skipped: true, cantidad: 0 };
    }

    vc_sesion_lamda.enviando_lote = true;
    vc_sesion_lamda.etiquetas_pendientes = 0;
    const pedidosCerradosSnapshot = [...vc_sesion_lamda.pedidos_cerrados];
    vc_sesion_lamda.pedidos_cerrados = [];
    vc_actualizarBarraLoteLamda();

    try {
        const apiBase = typeof base !== 'undefined' ? base : '/api/produccion';
        const res = await fetch(`${apiBase}/etiquetas/lamda-manual`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                textoPrincipal: 'LAMDA',
                textoSecundario: '221-6615746',
                cantidad: cant,
                origen: motivo
            })
        });
        const data = await res.json();
        if (!res.ok || !data.success) {
            throw new Error(data.error || `HTTP ${res.status}`);
        }
        const filas = data.filas_rollo || Math.ceil(cant / 2);
        const modoLab = data.despacho?.mode === 'BLOQUEADA_LABORATORIO';
        const msg = modoLab
            ? `🏷️ Lote ET-LAMDA generado (${cant} etiqueta/s en ${filas} fila/s · Simulación Lab)`
            : `🏷️ Lote ET-LAMDA enviado a Zebra (${cant} etiqueta/s en ${filas} fila/s)`;
        if (typeof mostrarToast === 'function') {
            mostrarToast(msg, 'success');
        }
        return { ok: true, cantidad: cant, filas_rollo: filas, data };
    } catch (err) {
        console.error('❌ [VC-LOTE-LAMDA] Error despachando lote ET-LAMDA:', err);
        vc_sesion_lamda.etiquetas_pendientes += cant;
        vc_sesion_lamda.pedidos_cerrados = [...pedidosCerradosSnapshot, ...vc_sesion_lamda.pedidos_cerrados];
        vc_actualizarBarraLoteLamda();
        if (typeof mostrarToast === 'function') {
            mostrarToast(`⚠️ Error enviando lote ET-LAMDA: ${err.message}`, 'error');
        }
        return { ok: false, error: err.message };
    } finally {
        vc_sesion_lamda.enviando_lote = false;
    }
}

async function vc_imprimirStickersMesa() {
    try {
        const apiBase = typeof base !== 'undefined' ? base : '/api/produccion';
        const res = await fetch(`${apiBase}/etiquetas/comandos-mesa`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ incluir_on_off: true })
        });
        const data = await res.json();
        if (!res.ok || !data.success) throw new Error(data.error || `HTTP ${res.status}`);
        const modoLab = data.despacho?.mode === 'BLOQUEADA_LABORATORIO';
        const msg = modoLab
            ? `🏷️ Stickers de mesa generados (${data.filas_rollo} filas · Simulación Lab)`
            : `🏷️ Stickers de comandos de mesa enviados a Zebra (${data.filas_rollo} filas)`;
        if (typeof mostrarToast === 'function') mostrarToast(msg, 'success');
        else alert(msg);
    } catch (err) {
        console.error('❌ Error imprimiendo stickers de mesa:', err);
        alert('No se pudieron imprimir los stickers de mesa: ' + err.message);
    }
}

window.vc_despacharLoteEtiquetasLamdaSiPendientes = vc_despacharLoteEtiquetasLamdaSiPendientes;
window.vc_imprimirStickersMesa = vc_imprimirStickersMesa;
window.vc_sesion_lamda = vc_sesion_lamda;

// ==========================================
// 2. SISTEMA DE AUDIO NATIVO (Beeps sin librerías externas)
// ==========================================

let vc_audioCtx = null;

function initAudioSystem() {
    if (!vc_audioCtx) {
        vc_audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    }
    if (vc_audioCtx.state === 'suspended') {
        vc_audioCtx.resume();
    }
}

function vc_playTone(frequency, type, duration, vol = 0.5) {
    try {
        initAudioSystem();
        const oscillator = vc_audioCtx.createOscillator();
        const gainNode = vc_audioCtx.createGain();

        oscillator.type = type;
        oscillator.frequency.setValueAtTime(frequency, vc_audioCtx.currentTime);

        gainNode.gain.setValueAtTime(vol, vc_audioCtx.currentTime);
        gainNode.gain.exponentialRampToValueAtTime(0.01, vc_audioCtx.currentTime + duration);

        oscillator.connect(gainNode);
        gainNode.connect(vc_audioCtx.destination);

        oscillator.start();
        oscillator.stop(vc_audioCtx.currentTime + duration);
    } catch (e) {
        console.warn("AudioContext bloqueado o no soportado:", e);
    }
}

function vc_beepSuccess() {
    vc_playTone(850, 'sine', 0.2);
}

function vc_beepError() {
    // Sonido más grave y áspero para alerta
    vc_playTone(150, 'sawtooth', 0.4);
    setTimeout(() => vc_playTone(150, 'sawtooth', 0.4), 150);
}

function vc_beepVictory() {
    // Fanfarria simple
    vc_playTone(440, 'sine', 0.1);
    setTimeout(() => vc_playTone(554, 'sine', 0.1), 100);
    setTimeout(() => vc_playTone(659, 'sine', 0.1), 200);
    setTimeout(() => vc_playTone(880, 'sine', 0.3), 300);
}


// ==========================================
// 3. INICIALIZACIÓN Y EVENTOS DE DOM
// ==========================================

document.addEventListener('DOMContentLoaded', () => {
    const btnIniciar = document.getElementById('btn-iniciar-verificacion-continua');
    if (btnIniciar) {
        btnIniciar.addEventListener('click', vc_abrirModal);
    }

    const modalInput = document.getElementById('vc-scanner-input');
    if (modalInput) {
        // Interceptar tecla Enter del lector de código de barras
        modalInput.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') {
                e.preventDefault();
                
                const rawInput = modalInput.value;
                
                // Sanitización estricta requerida por QA
                // Limpia apóstrofes del Mismatch de Layout y todo caracter de control/espacio (incluyendo el \r\n)
                let codigoSanitizado = rawInput.replace(/'/g, '-');
                codigoSanitizado = codigoSanitizado.replace(/[\s\r\n]+/g, '');
                codigoSanitizado = codigoSanitizado.trim();
                
                // Parseo (simulado para el log, la máquina luego lo procesa dependiend si es presupuesto o articulo)
                let codigoParseado = codigoSanitizado.split('-')[0];

                console.log(`[VIGÍA] 1. RAW INPUT: [${rawInput}]`);
                console.log(`[VIGÍA] 2. SANITIZADO: [${codigoSanitizado}]`);
                console.log(`[VIGÍA] 3. PARSEADO: [${codigoParseado}]`);
                
                if (codigoSanitizado) {
                    vc_procesarEscaneo(codigoSanitizado);
                }
                modalInput.value = ''; // Limpiar input SIEMPRE
            }
        });

        // Focus Management: Forzar retención del foco, para operación "Manos Libres"
        modalInput.addEventListener('blur', () => {
            const modal = document.getElementById('modal-verificacion-continua');
            if (modal && modal.style.display !== 'none') {
                setTimeout(() => {
                    modalInput.focus();
                }, 10);
            }
        });
    }
});

// ==========================================
// 3.B. LISTENER GLOBAL DE HARDWARE (ON COMMAND)
// ==========================================
let vc_globalScannerBuffer = '';
let vc_globalScannerTimer = null;

document.addEventListener('keydown', (e) => {
    const modalVC = document.getElementById('modal-verificacion-continua');
    const isModalOpen = modalVC && modalVC.style.display !== 'none';
    
    // Si el modal está abierto, su propio input maneja el escáner
    if (isModalOpen) return;

    if (e.key === 'Enter') {
        console.log("[VC-GLOBAL] Escáner disparó Enter. Buffer actual:", JSON.stringify(vc_globalScannerBuffer));
        
        // Limpiamos saltos reales y también caracteres de puntuación conflictivos por teclados desconfigurados
        const cleanBuffer = vc_globalScannerBuffer.toUpperCase().trim().replace(/['\-_\n\r\s]/g, '');
        const targetEnter = SYSTEM_COMMANDS.ENTER.replace(/[-]/g, ''); // "CMDON"
        
        if (cleanBuffer.includes(targetEnter)) {
            e.preventDefault();
            e.stopPropagation(); // Aniquilar event bubbling
            
            // Destrucción Forzada del Foco (Blur)
            if (document.activeElement) {
                document.activeElement.blur();
            }
            
            console.log(`[VC] COMANDO HARDWARE GLOBAL DETECTADO: INICIAR (${SYSTEM_COMMANDS.ENTER})`);
            
            vc_abrirModal();
        }
        vc_globalScannerBuffer = '';
    } else if (e.key.length === 1) {
        // Solo acumular si el escáner escribe rápido y el flag activo (ej. en 50ms)
        vc_globalScannerBuffer += e.key;

        const partialClean = vc_globalScannerBuffer.toUpperCase().trim().replace(/['\-_\n\r\s]/g, '');
        const targetEnterPartial = SYSTEM_COMMANDS.ENTER.replace(/[-]/g, '');
        // Aniquilar el foco si empezamos a matar un comando global (Protege frente a enters fantasmas)
        if (partialClean && targetEnterPartial.startsWith(partialClean)) {
            // SOLO DESENFOCAR SI HAY MÁS DE 2 CARACTERES PARA EVITAR BLOQUEAR LA LETRA "C"
            if (partialClean.length >= 3 && document.activeElement) {
                document.activeElement.blur();
            }
        }

        clearTimeout(vc_globalScannerTimer);
        vc_globalScannerTimer = setTimeout(() => {
            // El usuario tecleó manual, limpiamos el buffer
            vc_globalScannerBuffer = '';
        }, 50);
    }
}, true); // <- Fase de Captura (Event Capturing) en lugar de Bubbling

// ==========================================
// 4. LÓGICA DE TRANSICIÓN DE UI
// ==========================================

function vc_poblarSelectInsumosEmpaqueOverride() {
    const sel = document.getElementById('vc-empaque-insumo-select');
    if (!sel) return;
    const modOv = String(vc_estado_actual.empaque_override_sesion_modalidad || '').toUpperCase();
    const lista = (vc_insumosEmpaqueCache || []).filter(i => i.es_empaque_servicio_lamda !== false || modOv === 'PROPIO_GESTOR');
    if (modOv === 'LAMDA_ESTANDAR' && lista.length > 0) {
        sel.style.display = 'inline-block';
        const actual = vc_estado_actual.empaque_override_sesion_insumo_id || '';
        sel.innerHTML = lista.map(i => `<option value="${i.id}" ${String(i.id) === String(actual) ? 'selected' : ''}>${i.nombre} ($${Number(i.costo_unitario_final || (Number(i.costo_patron || 0) * 1.21)).toLocaleString('es-AR')} c/u)</option>`).join('');
        if (!actual && lista[0]) {
            vc_estado_actual.empaque_override_sesion_insumo_id = Number(lista[0].id);
        }
    } else {
        sel.style.display = 'none';
    }
}

window.vc_cambiarOverrideEmpaque = function(val) {
    vc_estado_actual.empaque_override_sesion_modalidad = String(val || '').trim().toUpperCase();
    if (vc_estado_actual.empaque_override_sesion_modalidad !== 'LAMDA_ESTANDAR') {
        vc_estado_actual.empaque_override_sesion_insumo_id = null;
    }
    vc_poblarSelectInsumosEmpaqueOverride();
    const hint = document.getElementById('vc-empaque-override-hint');
    if (hint) {
        if (vc_estado_actual.empaque_override_sesion_modalidad === 'LAMDA_ESTANDAR') hint.textContent = 'Forzado en esta sesión: Bolsa LAMDA (con cargo).';
        else if (vc_estado_actual.empaque_override_sesion_modalidad === 'PROPIO_GESTOR') hint.textContent = 'Forzado en esta sesión: Bolsa Propia del Nodo ($0).';
        else if (vc_estado_actual.empaque_override_sesion_modalidad === 'SIN_EMPAQUE') hint.textContent = 'Forzado en esta sesión: Sin Bolsa ($0, cierre directo).';
        else hint.innerHTML = 'Podés cambiar antes/durante el pistoleo o pistolear <code>CMD-EDIT-EMPAQUE</code> luego de cerrar.';
    }
    if (vc_estado_actual.estado === ESTADOS_VC.ESPERANDO_EMPAQUE || vc_estado_actual.estado === ESTADOS_VC.AJUSTE_ESPERANDO_BOLSA) {
        vc_actualizarUI_PorEstado();
    }
};

window.vc_cambiarInsumoEmpaqueOverride = function(val) {
    const id = Number(val || 0);
    vc_estado_actual.empaque_override_sesion_insumo_id = id > 0 ? id : null;
    vc_estado_actual.empaque_insumo_elegido = id > 0 ? id : null;
};

window.vc_setOrigenEmpaqueMesa = function(mod) {
    const m = String(mod || '').trim().toUpperCase();
    if (m === 'PROPIO_GESTOR') {
        const propio = vc_estado_actual.empaque_config?.propio_vinculado || vc_estado_actual.ajuste_pedido_data?.empaque_config_viva?.propio_vinculado;
        if (!propio) {
            vc_beepError();
            vc_mostrarFeedback('Esta tienda no tiene un stock de bolsas propias vinculado.', 'error');
            return;
        }
        vc_estado_actual.empaque_modalidad_elegida = 'PROPIO_GESTOR';
        vc_estado_actual.empaque_insumo_elegido = Number(propio.insumo_id);
    } else {
        const catDef = vc_estado_actual.empaque_config?.catalogo_estandar_vivo || vc_estado_actual.ajuste_pedido_data?.empaque_config_viva?.catalogo_estandar_vivo;
        vc_estado_actual.empaque_modalidad_elegida = 'LAMDA_ESTANDAR';
        vc_estado_actual.empaque_insumo_elegido = catDef?.insumo_id ? Number(catDef.insumo_id) : null;
    }
    vc_actualizarUI_PorEstado();
};

window.vc_iniciarAjusteEmpaqueCerrado = function() {
    vc_estado_actual.estado = ESTADOS_VC.AJUSTE_ESPERANDO_PEDIDO;
    vc_estado_actual.ajuste_pedido_data = null;
    vc_beepSuccess();
    vc_actualizarUI_PorEstado();
};

function vc_abrirModal() {
    // Inicializar Motor de Audio ante primer interacción real de usuario (para saltear políticas de autoplay del navegador)
    initAudioSystem();
    vc_cargarInsumosEmpaque().then(() => vc_poblarSelectInsumosEmpaqueOverride());
    
    const modal = document.getElementById('modal-verificacion-continua');
    if (modal) {
        modal.style.display = 'flex';
    }
    
    vc_actualizarBarraLoteLamda();
    vc_resetearMaquinaDeEstados();
}

window.cerrarVerificacionContinua = async function() {
    if (vc_sesion_lamda.etiquetas_pendientes > 0 && !vc_sesion_lamda.enviando_lote) {
        await vc_despacharLoteEtiquetasLamdaSiPendientes('CIERRE_MODAL');
    }
    const modal = document.getElementById('modal-verificacion-continua');
    if (modal) {
        modal.style.display = 'none';
    }
    // Liberar estado visual y memoria
    vc_resetearMaquinaDeEstados();
};

window.vc_forzarCancelacion = window.cerrarVerificacionContinua;


function vc_actualizarUI_PorEstado() {
    const headerDiv = document.getElementById('vc-modal-header');
    const headerIcon = document.getElementById('vc-header-icon');
    const estadoTexto = document.getElementById('vc-estado-texto');
    const scannerBox = document.getElementById('vc-scanner-box');
    const scannerLabel = document.getElementById('vc-scanner-label');
    const scannerInput = document.getElementById('vc-scanner-input');
    
    const infoPedidoContainer = document.getElementById('vc-info-pedido');
    const progresoSection = document.getElementById('vc-progress-section');
    const tablaContainer = document.getElementById('vc-articulos-container');
    const empaquePanel = document.getElementById('vc-empaque-panel');

    if (vc_estado_actual.estado === ESTADOS_VC.ESPERANDO_PEDIDO) {
        // Estilos ESPERANDO PEDIDO (Gris, neutro)
        headerDiv.style.backgroundColor = '#6c757d'; // Secondary
        headerIcon.textContent = '📄';
        estadoTexto.textContent = 'ESPERANDO HOJA DE PEDIDO';
        scannerBox.style.borderColor = '#6c757d';
        scannerBox.style.backgroundColor = '#f8f9fa';
        scannerLabel.textContent = 'Escanear Hoja de Pedido (ID de Presupuesto):';
        scannerLabel.style.color = '#6c757d';
        scannerInput.placeholder = 'Escanee el presupuesto...';

        // Ocultar zonas inactivas
        infoPedidoContainer.style.display = 'none';
        progresoSection.style.display = 'none';
        tablaContainer.style.display = 'none';
        if (empaquePanel) empaquePanel.style.display = 'none';
        
        vc_limpiarFeedback();
        
    } else if (vc_estado_actual.estado === ESTADOS_VC.ESPERANDO_ARTICULOS) {
        // Estilos ESPERANDO ARTICULOS (Azul/Verde, activo)
        headerDiv.style.backgroundColor = '#007bff'; // Primary
        headerIcon.textContent = '📦';
        estadoTexto.textContent = 'ESPERANDO ARTÍCULOS';
        scannerBox.style.borderColor = '#007bff';
        scannerBox.style.backgroundColor = '#e9f2ff';
        scannerBox.style.padding = '10px'; // UI Compactada
        scannerInput.style.padding = '10px'; // UI Compactada
        scannerInput.style.fontSize = '18px'; // UI Compactada
        scannerLabel.textContent = 'Escanear Código de Barras de Artículo:';
        scannerLabel.style.color = '#0056b3';
        scannerInput.placeholder = 'Escanee los artículos del pedido...';
        if (empaquePanel) empaquePanel.style.display = 'none';

        // Mostrar zonas activas y mapear info cliente
        document.getElementById('vc-cliente-nombre').textContent = vc_estado_actual.cliente_nombre;
        document.getElementById('vc-presupuesto-id-local').textContent = vc_estado_actual.presupuesto_id_local;
        document.getElementById('vc-presupuesto-id-ext').textContent = vc_estado_actual.presupuesto_id_ext || 'N/A';
        
        infoPedidoContainer.style.display = 'flex';
        infoPedidoContainer.style.padding = '10px 15px'; // UI Compactada
        infoPedidoContainer.style.marginTop = '10px'; // UI Compactada
        
        progresoSection.style.display = 'block';
        progresoSection.style.marginTop = '10px'; // UI Compactada
        
        tablaContainer.style.display = 'block';
        tablaContainer.style.marginTop = '10px'; // UI Compactada
        
        vc_renderizarTablaArticulos();
        vc_actualizarBarraDeProgreso();
        vc_limpiarFeedback();
    } else if (vc_estado_actual.estado === ESTADOS_VC.ESPERANDO_EMPAQUE || vc_estado_actual.estado === ESTADOS_VC.AJUSTE_ESPERANDO_BOLSA) {
        const esAjusteCerrado = vc_estado_actual.estado === ESTADOS_VC.AJUSTE_ESPERANDO_BOLSA;
        headerDiv.style.backgroundColor = esAjusteCerrado ? '#b45309' : '#0f766e';
        headerIcon.textContent = '🛍️';
        estadoTexto.textContent = esAjusteCerrado ? 'AJUSTAR EMPAQUE DE PEDIDO CERRADO' : 'CONFIRMAR EMPAQUE EN MESA';
        scannerBox.style.borderColor = esAjusteCerrado ? '#b45309' : '#0f766e';
        scannerBox.style.backgroundColor = esAjusteCerrado ? '#fffbeb' : '#f0fdfa';
        scannerBox.style.padding = '10px';
        scannerInput.style.padding = '10px';
        scannerInput.style.fontSize = '18px';
        scannerLabel.textContent = 'Pistoleá en la mesa: CON 1 BOLSA, CON 2 BOLSAS o SIN BOLSA:';
        scannerLabel.style.color = esAjusteCerrado ? '#92400e' : '#115e59';
        scannerInput.placeholder = 'CMD-BOLSA-1 / CMD-BOLSA-2 / CMD-SIN-BOLSA...';

        const cfgEmp = esAjusteCerrado
            ? (vc_estado_actual.ajuste_pedido_data?.empaque_config_viva || {})
            : (vc_estado_actual.empaque_config || {});
        const propio = cfgEmp.propio_vinculado || null;
        const catVivo = cfgEmp.catalogo_estandar_vivo || {};
        const modDefault = String(cfgEmp.modalidad_default || cfgEmp.modalidad_default_nodo || cfgEmp.modalidad || 'SIN_EMPAQUE').toUpperCase();

        // Determinar origen efectivo (si no fue elegido manualmente, usar override de sesión o default de tienda)
        let modElegida = vc_estado_actual.empaque_modalidad_elegida
            || vc_estado_actual.empaque_override_sesion_modalidad
            || (modDefault === 'PROPIO_GESTOR' && propio && Number(propio.stock_actual || 0) > 0 ? 'PROPIO_GESTOR' : 'LAMDA_ESTANDAR');
        if (modElegida === 'PROPIO_GESTOR' && !propio) modElegida = 'LAMDA_ESTANDAR';
        if (modElegida === 'SIN_EMPAQUE') modElegida = 'LAMDA_ESTANDAR';
        vc_estado_actual.empaque_modalidad_elegida = modElegida;

        const titEl = document.getElementById('vc-empaque-titulo');
        const subEl = document.getElementById('vc-empaque-subtitulo');
        const stEl = document.getElementById('vc-empaque-stock-badge');
        const alertPropioEl = document.getElementById('vc-empaque-alerta-propio');
        const btnLamda = document.getElementById('btn-vc-origen-lamda');
        const btnPropio = document.getElementById('btn-vc-origen-propio');

        const pedAjuste = esAjusteCerrado ? vc_estado_actual.ajuste_pedido_data?.pedido : null;
        const precioFinalLamda = Number(catVivo.costo_unitario_final ?? 363);
        const precioNetoLamda = Number(catVivo.costo_unitario_neto ?? 300);

        if (titEl) {
            titEl.textContent = esAjusteCerrado && pedAjuste
                ? `🛍️ Ajustar empaque #${pedAjuste.codigo_pedido} — ${pedAjuste.nombre_marca} (${pedAjuste.vecino_nombre})`
                : `🛍️ ¿Lleva bolsa? (${modDefault === 'PROPIO_GESTOR' ? 'Default: Bolsa Propia' : (modDefault === 'LAMDA_ESTANDAR' ? 'Default: Bolsa LAMDA' : 'Default: Sin Empaque')})`;
        }
        if (subEl) {
            subEl.textContent = modElegida === 'PROPIO_GESTOR'
                ? `Usando Bolsa Propia del Nodo: ${propio?.nombre_bolsa || 'Bolsas propias'} ($0 en liquidación · descuenta inventario propio)`
                : `Usando Bolsa LAMDA: ${catVivo.nombre_bolsa || 'Bolsa papel madera'} ($${precioNetoLamda.toLocaleString('es-AR')} + IVA = $${precioFinalLamda.toLocaleString('es-AR')} c/u)`;
        }
        if (btnLamda) {
            const actL = modElegida === 'LAMDA_ESTANDAR';
            btnLamda.style.background = actL ? '#0f766e' : '#f8fafc';
            btnLamda.style.color = actL ? '#fff' : '#0f766e';
            btnLamda.textContent = `📦 Bolsa LAMDA ($${precioFinalLamda.toLocaleString('es-AR')} c/u)`;
        }
        if (btnPropio) {
            if (propio) {
                btnPropio.style.display = 'inline-block';
                const actP = modElegida === 'PROPIO_GESTOR';
                btnPropio.style.background = actP ? '#059669' : '#ecfdf5';
                btnPropio.style.color = actP ? '#fff' : '#065f46';
                btnPropio.textContent = `🏷️ Bolsa Propia ($0 · Stock: ${propio.stock_actual ?? 'N/D'} u.)`;
            } else {
                btnPropio.style.display = 'none';
            }
        }
        if (alertPropioEl) {
            if (propio && Number(propio.stock_actual || 0) <= 0) {
                alertPropioEl.style.display = 'block';
                alertPropioEl.textContent = `🔴 Stock agotado de bolsas propias (${propio.nombre_bolsa}: ${propio.stock_actual} u.). Si lleva bolsa, usá Bolsa LAMDA ($${precioFinalLamda.toLocaleString('es-AR')} c/u) y avisá reposición al Nodo.`;
            } else if (propio && propio.alerta_reserva) {
                alertPropioEl.style.display = 'block';
                alertPropioEl.textContent = `🟠 Reserva baja de bolsas propias (${propio.nombre_bolsa}: ${propio.stock_actual} u. · umbral ≤ ${propio.umbral_reserva || 30} u.). Avisar reposición al dueño del Nodo.`;
            } else {
                alertPropioEl.style.display = 'none';
            }
        }
        if (stEl) {
            const stockEmpNum = modElegida === 'PROPIO_GESTOR'
                ? (propio?.stock_actual != null ? Number(propio.stock_actual) : null)
                : (catVivo.stock_actual != null ? Number(catVivo.stock_actual) : (cfgEmp.insumo_stock_actual != null ? Number(cfgEmp.insumo_stock_actual) : null));
            const umbralReserva = Number(cfgEmp.umbral_reserva || 30);
            const enReserva = stockEmpNum !== null && stockEmpNum <= umbralReserva;
            if (enReserva) {
                stEl.textContent = `🟠 Reserva baja: ${stockEmpNum} u. · Avisar reposición`;
                stEl.style.background = '#fef3c7';
                stEl.style.color = '#92400e';
                stEl.style.border = '1px solid #f59e0b';
            } else {
                stEl.textContent = stockEmpNum != null ? `Stock: ${stockEmpNum} u.` : 'Stock: N/D';
                stEl.style.background = '#ccfbf1';
                stEl.style.color = '#115e59';
                stEl.style.border = '1px solid #5eead4';
            }
        }
        if (empaquePanel) empaquePanel.style.display = 'block';
        infoPedidoContainer.style.display = esAjusteCerrado ? 'none' : 'flex';
        progresoSection.style.display = esAjusteCerrado ? 'none' : 'block';
        tablaContainer.style.display = 'none';
    } else if (vc_estado_actual.estado === ESTADOS_VC.AJUSTE_ESPERANDO_PEDIDO) {
        headerDiv.style.backgroundColor = '#b45309';
        headerIcon.textContent = '🛍️';
        estadoTexto.textContent = 'AJUSTAR EMPAQUE — ESCANEAR PEDIDO CERRADO';
        scannerBox.style.borderColor = '#b45309';
        scannerBox.style.backgroundColor = '#fffbeb';
        scannerBox.style.padding = '16px';
        scannerLabel.textContent = 'Pistoleá el código del pedido ya cerrado (#NB-..., QR o ID presupuesto):';
        scannerLabel.style.color = '#92400e';
        scannerInput.placeholder = 'Ej: NB-1007 o 8234969...';
        if (empaquePanel) empaquePanel.style.display = 'none';
        infoPedidoContainer.style.display = 'none';
        progresoSection.style.display = 'none';
        tablaContainer.style.display = 'none';
        vc_mostrarFeedback('🛠️ Modo Ajuste Post-Cierre activo. Escaneá la hoja del pedido (o CMD-OFF para salir).', 'success');
    }
    
    // Forzar foco en transición
    setTimeout(() => scannerInput.focus(), 50);
}

function vc_mostrarFeedback(mensaje, tipo) {
    const feedbackEl = document.getElementById('vc-scanner-feedback');
    const headerDiv = document.getElementById('vc-modal-header');
    
    feedbackEl.textContent = mensaje;
    feedbackEl.style.display = 'block';
    
    if (tipo === 'error') {
        feedbackEl.style.color = '#721c24';
        feedbackEl.style.backgroundColor = '#f8d7da';
        feedbackEl.style.border = '2px solid #f5c6cb';
        feedbackEl.style.padding = '10px';
        feedbackEl.style.borderRadius = '5px';
        
        // Flash rojo en el header visual
        const colorOriginal = headerDiv.style.backgroundColor;
        headerDiv.style.backgroundColor = '#dc3545';
        setTimeout(() => {
            headerDiv.style.backgroundColor = colorOriginal;
        }, 300);
        
    } else if (tipo === 'success') {
        feedbackEl.style.color = '#155724';
        feedbackEl.style.backgroundColor = '#d4edda';
        feedbackEl.style.border = '2px solid #c3e6cb';
        feedbackEl.style.padding = '10px';
        feedbackEl.style.borderRadius = '5px';
    } else if (tipo === 'victory') {
         feedbackEl.style.color = '#fff';
         feedbackEl.style.backgroundColor = '#28a745';
         feedbackEl.style.border = '2px solid #28a745';
         feedbackEl.style.padding = '15px';
         feedbackEl.style.fontSize = '1.5em';
         feedbackEl.style.fontWeight = 'bold';
         feedbackEl.style.borderRadius = '5px';
    }
}

function vc_limpiarFeedback() {
    const feedbackEl = document.getElementById('vc-scanner-feedback');
    feedbackEl.textContent = '';
    feedbackEl.style.display = 'none';
    feedbackEl.style.border = 'none';
}


// ==========================================
// 5. MÁQUINA DE ESTADOS (Core Business Logic)
// ==========================================

function vc_resetearMaquinaDeEstados() {
     vc_estado_actual.estado = ESTADOS_VC.ESPERANDO_PEDIDO;
     vc_estado_actual.cliente_id = null;
     vc_estado_actual.cliente_nombre = '';
     vc_estado_actual.presupuesto_id_local = null;
     vc_estado_actual.presupuesto_id_ext = null;
     vc_estado_actual.es_nodo_barrial = false;
     vc_estado_actual.vecino_info = null;
     vc_estado_actual.empaque_config = null;
     vc_estado_actual.empaque_bolsas_cantidad = null;
     vc_estado_actual.empaque_modalidad_elegida = '';
     vc_estado_actual.empaque_insumo_elegido = null;
     vc_estado_actual.ajuste_pedido_data = null;
     vc_estado_actual.empaques_extra = [];
     vc_estado_actual.articulos = [];
     vc_estado_actual.total_pedidos = 0;
     vc_estado_actual.total_escaneados = 0;
     
     vc_actualizarUI_PorEstado();
}

async function vc_procesarEscaneo(codigo) {
    // === GUARDA LÓGICA DE HARDWARE ===
    const cmdNorm = vc_normalizarComando(codigo);
    if (cmdNorm === vc_normalizarComando(SYSTEM_COMMANDS.EXIT)) {
        console.warn(`[VC] COMANDO HARDWARE DETECTADO: SALIR (${SYSTEM_COMMANDS.EXIT})`);
        if (typeof vc_beepSuccess === 'function') vc_beepSuccess();
        await vc_despacharLoteEtiquetasLamdaSiPendientes('CMD-OFF');
        await window.cerrarVerificacionContinua();
        return;
    }

    if (cmdNorm === vc_normalizarComando(SYSTEM_COMMANDS.EDIT_EMPAQUE)) {
        vc_beepSuccess();
        window.vc_iniciarAjusteEmpaqueCerrado();
        return;
    }

    if (vc_estado_actual.estado === ESTADOS_VC.ESPERANDO_PEDIDO) {
        await vc_buscarYActivarPedido(codigo);
    } else if (vc_estado_actual.estado === ESTADOS_VC.ESPERANDO_ARTICULOS) {
        vc_procesarArticuloFisico(codigo);
    } else if (vc_estado_actual.estado === ESTADOS_VC.ESPERANDO_EMPAQUE || vc_estado_actual.estado === ESTADOS_VC.AJUSTE_ESPERANDO_BOLSA) {
        vc_procesarEscaneoEmpaque(codigo);
    } else if (vc_estado_actual.estado === ESTADOS_VC.AJUSTE_ESPERANDO_PEDIDO) {
        await vc_resolverPedidoParaAjuste(codigo);
    }
}

async function vc_resolverPedidoParaAjuste(codigo) {
    try {
        const res = await fetch(`/api/produccion/nodos/pedidos/resolver-empaque?codigo=${encodeURIComponent(codigo)}`);
        const data = await res.json();
        if (!res.ok || !data.ok) {
            throw new Error(data.error || 'Pedido de Nodo no encontrado.');
        }
        if (!data.pedido.editable) {
            throw new Error(`No editable: ${data.pedido.motivo_bloqueo || 'Pedido bloqueado'}`);
        }
        vc_estado_actual.ajuste_pedido_data = data;
        vc_estado_actual.empaque_modalidad_elegida = '';
        vc_estado_actual.empaque_insumo_elegido = null;
        vc_estado_actual.estado = ESTADOS_VC.AJUSTE_ESPERANDO_BOLSA;
        vc_beepSuccess();
        vc_actualizarUI_PorEstado();
        vc_mostrarFeedback(`✅ Pedido #${data.pedido.codigo_pedido} (${data.pedido.nombre_marca} · ${data.pedido.vecino_nombre}). Actual: ${data.pedido.empaque_cantidad_usada} bolsa(s). Pistoleá el nuevo empaque.`, 'success');
    } catch (err) {
        vc_beepError();
        vc_mostrarFeedback(`❌ ${err.message}`, 'error');
    }
}

function vc_procesarEscaneoEmpaque(codigo) {
    const cmdNorm = vc_normalizarComando(codigo);
    if (cmdNorm === vc_normalizarComando(SYSTEM_COMMANDS.BOLSA_1)) {
        return vc_confirmarEmpaqueMesa(1);
    }
    if (cmdNorm === vc_normalizarComando(SYSTEM_COMMANDS.BOLSA_2)) {
        return vc_confirmarEmpaqueMesa(2);
    }
    if (cmdNorm === vc_normalizarComando(SYSTEM_COMMANDS.SIN_BOLSA)) {
        return vc_confirmarEmpaqueMesa(0);
    }
    const cfgEmp = vc_estado_actual.estado === ESTADOS_VC.AJUSTE_ESPERANDO_BOLSA
        ? (vc_estado_actual.ajuste_pedido_data?.empaque_config_viva || {})
        : (vc_estado_actual.empaque_config || {});
    const codInsumoCfg = String(cfgEmp.insumo_codigo || cfgEmp.catalogo_estandar_vivo?.codigo || '').trim();
    const codPropio = String(cfgEmp.propio_vinculado?.codigo || '').trim();
    const ingEncontrado = vc_buscarInsumoEmpaquePorCodigo(codigo);
    if (codPropio && String(codigo || '').trim() === codPropio) {
        vc_estado_actual.empaque_modalidad_elegida = 'PROPIO_GESTOR';
        vc_estado_actual.empaque_insumo_elegido = Number(cfgEmp.propio_vinculado.insumo_id);
        return vc_confirmarEmpaqueMesa(1);
    }
    if ((codInsumoCfg && String(codigo || '').trim() === codInsumoCfg) || ingEncontrado) {
        if (ingEncontrado) {
            const esPropio = cfgEmp.propio_vinculado && Number(ingEncontrado.id) === Number(cfgEmp.propio_vinculado.insumo_id);
            vc_estado_actual.empaque_modalidad_elegida = esPropio ? 'PROPIO_GESTOR' : 'LAMDA_ESTANDAR';
            vc_estado_actual.empaque_insumo_elegido = Number(ingEncontrado.id);
        }
        return vc_confirmarEmpaqueMesa(1);
    }

    vc_beepError();
    vc_mostrarFeedback(`⚠️ Código "${codigo}" no reconocido para empaque. Pistoleá CON 1 BOLSA, CON 2 BOLSAS o SIN BOLSA en la mesa.`, 'error');
}

async function vc_confirmarEmpaqueMesa(cantidad) {
    const cant = Math.max(0, Math.round(Number(cantidad || 0)));
    const modalidadElegida = cant === 0
        ? 'SIN_EMPAQUE'
        : (vc_estado_actual.empaque_modalidad_elegida || vc_estado_actual.empaque_override_sesion_modalidad || 'LAMDA_ESTANDAR');
    const insumoElegido = cant === 0
        ? null
        : (vc_estado_actual.empaque_insumo_elegido || vc_estado_actual.empaque_override_sesion_insumo_id || null);

    if (vc_estado_actual.estado === ESTADOS_VC.AJUSTE_ESPERANDO_BOLSA && vc_estado_actual.ajuste_pedido_data?.pedido?.id) {
        const pedAj = vc_estado_actual.ajuste_pedido_data.pedido;
        try {
            const res = await fetch(`/api/produccion/nodos/pedidos/${pedAj.id}/ajustar-empaque`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    modalidad: modalidadElegida,
                    cantidad: cant,
                    insumo_id: insumoElegido,
                    actor: 'Manos Libres (CMD-EDIT-EMPAQUE)'
                })
            });
            const data = await res.json();
            if (!res.ok || !data.ok) throw new Error(data.error || 'Error ajustando empaque');
            vc_beepVictory();
            vc_mostrarFeedback(`✅ Empaque actualizado en #${data.codigo_pedido}: ${data.empaque_cantidad_usada} u. (${data.empaque_modalidad === 'PROPIO_GESTOR' ? 'Bolsa Propia $0' : (data.empaque_modalidad === 'SIN_EMPAQUE' ? 'Sin Bolsa $0' : `Bolsa LAMDA $${Number(data.costo_empaque_lamda || 0).toLocaleString('es-AR')}`)})`, 'victory');
            setTimeout(() => vc_resetearMaquinaDeEstados(), 1800);
        } catch (err) {
            vc_beepError();
            vc_mostrarFeedback(`❌ ${err.message}`, 'error');
        }
        return;
    }

    vc_estado_actual.empaque_bolsas_cantidad = cant;
    vc_cerrarPedidoAutomáticamente({
        empaque_bolsas_cantidad: cant,
        empaque_modalidad_override: modalidadElegida,
        empaque_insumo_id_override: insumoElegido,
        forzar_consumo_real: true
    });
}
window.vc_confirmarEmpaqueMesa = vc_confirmarEmpaqueMesa;

function vc_normalizarTokenEscaneoNodo(raw = '') {
    return String(raw || '')
        .trim()
        .replace(/[¿?¡!'"`´]/g, (ch) => {
            if (ch === "'" || ch === '`' || ch === '´') return '-';
            return ch;
        });
}

function vc_buscarVnInfoDeArticulos(cliente, articulosPed = [], presupuestoSel = '') {
    const mapVn = (cliente && cliente.vecinos_nodos && typeof cliente.vecinos_nodos === 'object')
        ? cliente.vecinos_nodos
        : null;
    if (!mapVn) return null;
    if (presupuestoSel && mapVn[presupuestoSel]) return mapVn[presupuestoSel];
    for (const art of (articulosPed || [])) {
        const ext = String(art?.id_presupuesto_ext || art?.presupuesto_ext || '').trim();
        const loc = String(art?.id_presupuesto_local || art?.presupuesto_id || '').trim();
        if (ext && mapVn[ext]) return mapVn[ext];
        if (loc && mapVn[loc]) return mapVn[loc];
    }
    return null;
}

/**
 * Resuelve en memoria (`clientesLista`) un código escaneado en Manos Libres, soportando:
 * - Código de barras estándar (`8234969-1`, `8234969`)
 * - Código vecinal (`#NB-1007`, `NB-1007-1`, `NB-1007-H1`)
 * - URL o token de seguimiento postventa de Hoja Vecino (`?seguimiento=<token>`)
 * - QR Maestro de Canasto de Control (`LAMDA-CANASTO|<codigo_canasto>|NODO-<id>` o `CAN-...`)
 */
function vc_resolverCoincidenciaPedidoEnClientes(codigoEscaneado, clientesLista = []) {
    const lista = Array.isArray(clientesLista) ? clientesLista : [];
    const rawLimpio = vc_normalizarTokenEscaneoNodo(codigoEscaneado);
    const term = rawLimpio.toLowerCase();

    // 1) Detectar QR Maestro de Canasto: "LAMDA-CANASTO|CAN-...|NODO-..." o "CAN-..."
    const mCanQr = rawLimpio.match(/LAMDA[-_]CANASTO[|:\/_]+([A-Z0-9_-]+)/i) || rawLimpio.match(/^(CAN-[A-Z0-9_-]+)$/i);
    if (mCanQr && mCanQr[1]) {
        const codCanBuscado = String(mCanQr[1]).trim().toUpperCase();
        const matchesCan = [];
        const vistosPid = new Set();
        for (const cliente of lista) {
            for (const art of (cliente.articulos || [])) {
                const sec = String(art.secuencia || 'Imprimir').trim();
                if (sec !== 'Armar_Pedido') continue;
                const pid = String(art.presupuesto_id || '').trim();
                if (!pid || vistosPid.has(pid)) continue;
                const vn = vc_buscarVnInfoDeArticulos(cliente, [art], pid);
                const codCanArt = String(vn?.codigo_canasto || '').trim().toUpperCase();
                const qrPayArt = String(vn?.qr_maestro_payload || '').trim().toUpperCase();
                const extArt = String(art.id_presupuesto_ext || art.presupuesto_ext || '').trim().toUpperCase();
                if (
                    codCanArt === codCanBuscado ||
                    extArt === codCanBuscado ||
                    (qrPayArt && qrPayArt.includes(codCanBuscado))
                ) {
                    vistosPid.add(pid);
                    matchesCan.push({
                        presupuestoSeleccionado: art.presupuesto_id,
                        clienteAsociado: cliente,
                        codigoPedido: vn?.codigo_pedido || art.id_presupuesto_ext || pid
                    });
                }
            }
        }
        if (matchesCan.length === 1) {
            return {
                ok: true,
                presupuestoSeleccionado: matchesCan[0].presupuestoSeleccionado,
                clienteAsociado: matchesCan[0].clienteAsociado,
                origenMatch: 'QR_MAESTRO_CANASTO_UNICO'
            };
        }
        if (matchesCan.length > 1) {
            return {
                ok: false,
                ambiguousCanasto: true,
                codigoCanasto: codCanBuscado,
                pedidosCanasto: matchesCan.map(m => `#${m.codigoPedido}`),
                mensajeAmbiguo: `🧺 Canasto ${codCanBuscado} tiene ${matchesCan.length} pedidos en Armar Pedido (${matchesCan.map(m => '#' + m.codigoPedido).join(', ')}): pistoleá el código de cada Hoja Vecino.`
            };
        }
    }

    // 2) Detectar URL / token de seguimiento del vecino (?seguimiento=<token> o token directo >= 12 chars)
    const mSeg = rawLimpio.match(/(?:seguimiento=|\/seguimiento\/)([a-z0-9_-]{10,})/i);
    const tokenSegBuscado = mSeg && mSeg[1]
        ? String(mSeg[1]).trim().toLowerCase()
        : (/^[a-f0-9]{16,64}$/i.test(rawLimpio) ? term : '');

    if (tokenSegBuscado) {
        for (const cliente of lista) {
            for (const art of (cliente.articulos || [])) {
                const sec = String(art.secuencia || 'Imprimir').trim();
                if (sec !== 'Armar_Pedido') continue;
                const vn = vc_buscarVnInfoDeArticulos(cliente, [art], art.presupuesto_id);
                const tokVn = String(vn?.tracking_token || '').trim().toLowerCase();
                if (tokVn && (tokVn === tokenSegBuscado || tokenSegBuscado.includes(tokVn))) {
                    return {
                        ok: true,
                        presupuestoSeleccionado: art.presupuesto_id,
                        clienteAsociado: cliente,
                        origenMatch: 'QR_SEGUIMIENTO_VECINO'
                    };
                }
            }
        }
    }

    // 3) Códigos estándar / NB: #NB-1007, NB-1007-1, NB-1007-H1, 8234969-1, 8234969
    const sinHash = term.replace(/^#+/, '').trim();
    const sinSufijoH = sinHash.replace(/-(?:h)?\d+$/i, '');
    const termSinSufijoImpresion = /^\d+-\d+$/.test(sinHash)
        ? sinHash.split('-')[0]
        : (/^[a-z]+-\d+-(?:h)?\d+$/i.test(sinHash) ? sinSufijoH : sinHash);

    const candidatosEscaneo = Array.from(new Set([
        termSinSufijoImpresion.replace(/[^\w-]/g, ''),
        termSinSufijoImpresion.replace(/[^\w]/g, ''),
        sinHash.replace(/[^\w-]/g, ''),
        sinHash.replace(/[^\w]/g, '')
    ].filter(Boolean)));

    for (const cliente of lista) {
        for (const art of (cliente.articulos || [])) {
            const secuencia = String(art.secuencia || 'Imprimir').trim();
            if (secuencia === 'Armar_Pedido') {
                const vn = vc_buscarVnInfoDeArticulos(cliente, [art], art.presupuesto_id);
                const posiblesIDs = [];
                [art.presupuesto_id, art.id_presupuesto_local, art.presupuesto_ext, art.id_presupuesto_ext, vn?.codigo_pedido, vn?.tracking_token]
                    .filter(Boolean)
                    .forEach(rawId => {
                        const s = String(rawId).trim().toLowerCase();
                        const conGuion = s.replace(/[^\w-]/g, '');
                        const alfanum = s.replace(/[^\w]/g, '');
                        if (conGuion) posiblesIDs.push(conGuion);
                        if (alfanum) posiblesIDs.push(alfanum);
                    });

                if (candidatosEscaneo.some(cand => posiblesIDs.includes(cand))) {
                    return {
                        ok: true,
                        presupuestoSeleccionado: art.presupuesto_id,
                        clienteAsociado: cliente,
                        origenMatch: 'CODIGO_PEDIDO_DIRECTO'
                    };
                }
            }
        }
    }

    return { ok: false, candidatosEscaneo };
}

if (typeof window !== 'undefined') {
    window.vc_resolverCoincidenciaPedidoEnClientes = vc_resolverCoincidenciaPedidoEnClientes;
}

async function vc_buscarYActivarPedido(codigo_escaneado, reintentoTrasRefresh = false) {
    console.log(`[VC] Buscando pedido: ${codigo_escaneado}`);

    // Si aún no hay datos cargados, refrescar una vez antes de fallar
    if ((!window.clientesPedidos || window.clientesPedidos.length === 0) && !reintentoTrasRefresh && typeof cargarPedidosPorCliente === 'function') {
        vc_mostrarFeedback('🔄 Actualizando lista de pedidos...', 'success');
        try { await cargarPedidosPorCliente(); } catch (_) {}
        return vc_buscarYActivarPedido(codigo_escaneado, true);
    }

    if (!window.clientesPedidos || window.clientesPedidos.length === 0) {
        vc_beepError();
        vc_mostrarFeedback("ERROR CRÍTICO: No hay datos de pedidos cargados de fondo.", "error");
        return;
    }

    let matchRes = vc_resolverCoincidenciaPedidoEnClientes(codigo_escaneado, window.clientesPedidos);

    if (!matchRes.ok && !matchRes.ambiguousCanasto && !reintentoTrasRefresh && typeof cargarPedidosPorCliente === 'function') {
        vc_mostrarFeedback('🔄 Actualizando lista de pedidos para ubicar el código...', 'success');
        try {
            await cargarPedidosPorCliente();
            matchRes = vc_resolverCoincidenciaPedidoEnClientes(codigo_escaneado, window.clientesPedidos);
        } catch (_) {}
    }

    if (matchRes.ambiguousCanasto) {
        vc_playTone(540, 'sine', 0.16);
        vc_mostrarFeedback(matchRes.mensajeAmbiguo, 'success');
        return;
    }

    if (!matchRes.ok) {
        vc_beepError();
        vc_mostrarFeedback(`ERROR: Pedido "${codigo_escaneado}" NO encontrado o no está en estado "Armar Pedido".`, "error");
        return;
    }

    const presupuestoSeleccionado = matchRes.presupuestoSeleccionado;
    const clienteAsociado = matchRes.clienteAsociado;

    // Pedido encontrado -> Cargar todos los artículos de dicho presupuesto y armar snapshot de estado
    console.log(`[VC] Pedido ${presupuestoSeleccionado} encontrado (${matchRes.origenMatch}). Procesando cliente ${clienteAsociado.cliente_nombre}`);

    const articulosAProcesar = clienteAsociado.articulos.filter(a => a.presupuesto_id === presupuestoSeleccionado);
    const vnInfo = vc_buscarVnInfoDeArticulos(clienteAsociado, articulosAProcesar, presupuestoSeleccionado);
    
    // Inicializar contadores del pedido
    vc_estado_actual.cliente_id = clienteAsociado.cliente_id;
    vc_estado_actual.es_nodo_barrial = Boolean(vnInfo || clienteAsociado.es_nodo_barrial);
    vc_estado_actual.vecino_info = vnInfo || null;
    vc_estado_actual.empaque_config = vnInfo?.empaque_config || null;
    vc_estado_actual.empaque_bolsas_cantidad = null;
    vc_estado_actual.empaques_extra = [];
    vc_estado_actual.cliente_nombre = vnInfo
        ? `${vnInfo.nombre_marca} — 👤 ${vnInfo.vecino_nombre} (#${vnInfo.codigo_pedido})`
        : clienteAsociado.cliente_nombre;
    vc_estado_actual.presupuesto_id_local = presupuestoSeleccionado;
    vc_estado_actual.presupuesto_id_ext = articulosAProcesar[0].presupuesto_ext || articulosAProcesar[0].id_presupuesto_ext || '';
    
    let subtotalLineasPedidas = 0;
    let initialEscaneados = 0;
    
    vc_estado_actual.articulos = articulosAProcesar.map(art => {
        const pedida = parseFloat(art.pedido_total || art.cantidad || 0);
        const esIng = art.es_ingrediente === true;
        const esSaldo = art.es_saldo_ingrediente === true;
        subtotalLineasPedidas = Number((subtotalLineasPedidas + pedida).toFixed(4));
        if (esIng) initialEscaneados = Number((initialEscaneados + pedida).toFixed(4));

        const skuActual = String(art.articulo_numero || art.codigo || '').trim();
        const itemVecino = (vnInfo && Array.isArray(vnInfo.items))
            ? vnInfo.items.find(it => String(it.sku_nodo || '').trim().toUpperCase() === skuActual.toUpperCase())
            : null;
        const descComercial = itemVecino && itemVecino.nombre_publico
            ? `${itemVecino.nombre_publico}${itemVecino.presentacion_etiqueta ? ' (' + itemVecino.presentacion_etiqueta + ')' : ''} — ${art.descripcion || skuActual}`
            : art.descripcion;
        
        return {
            codigo_principal: skuActual,
            codigo_barras: (art.codigo_barras || '').toString().trim(),
            descripcion: descComercial,
            pedido_total: pedida,
            cantidad_escaneada: esIng ? pedida : 0,
            completado: esIng ? true : false,
            es_ingrediente: esIng,
            es_saldo_ingrediente: esSaldo,
            kilos_saldo: art.kilos_saldo || 0
        };
    });
    
    vc_estado_actual.total_pedidos = subtotalLineasPedidas;
    vc_estado_actual.total_escaneados = initialEscaneados;
    vc_estado_actual.errores = {}; // Reset de matriz de errores
    window.rejectedScans = []; // Reset Inmutable
    vc_renderizarErrores(); // Purga visual del modal
    
    vc_beepSuccess();
    
    // Avanzar de fase
    vc_estado_actual.estado = ESTADOS_VC.ESPERANDO_ARTICULOS;
    vc_actualizarUI_PorEstado();
}


function vc_procesarArticuloFisico(codigo_escaneado) {
    const term = codigo_escaneado.toString().trim().toLowerCase();
    console.log(`[VC] Evaluando código artículo: ${term}`);

    // UI Compacta: Limpieza instantánea para escanear a máxima velocidad
    const scannerInput = document.getElementById('vc-scanner-input');
    if (scannerInput) scannerInput.value = '';

    // Buscar el artículo en el presupuesto cargado
    // Soporta esaneo nativo por código del sistema o por código de barras.
    let itemAsociado = null;
    let indexEnArray = -1;

    const normalizarSimbolosScanner = (s) => String(s || '').trim().toLowerCase().replace(/[-/'`´&_]/g, '/');
    const termNorm = normalizarSimbolosScanner(term);

    for (let i = 0; i < vc_estado_actual.articulos.length; i++) {
        const art = vc_estado_actual.articulos[i];
        const codPrinc = (art.codigo_principal || '').toString().trim().toLowerCase();
        const codBarras = (art.codigo_barras || '').toString().trim().toLowerCase();
        if (
            (codPrinc && (codPrinc === term || normalizarSimbolosScanner(codPrinc) === termNorm)) ||
            (codBarras && (codBarras === term || normalizarSimbolosScanner(codBarras) === termNorm))
        ) {
            itemAsociado = art;
            indexEnArray = i;
            break;
        }
    }

    if (!itemAsociado) {
        const cmdNorm = vc_normalizarComando(codigo_escaneado);
        if (cmdNorm === vc_normalizarComando(SYSTEM_COMMANDS.BOLSA_1) || cmdNorm === vc_normalizarComando(SYSTEM_COMMANDS.BOLSA_2) || cmdNorm === vc_normalizarComando(SYSTEM_COMMANDS.SIN_BOLSA)) {
            const cBol = cmdNorm === vc_normalizarComando(SYSTEM_COMMANDS.BOLSA_2) ? 2 : (cmdNorm === vc_normalizarComando(SYSTEM_COMMANDS.BOLSA_1) ? 1 : 0);
            vc_estado_actual.empaque_bolsas_cantidad = cBol;
            vc_beepSuccess();
            vc_mostrarFeedback(`🛍️ Empaque pre-registrado: ${cBol === 0 ? 'Sin bolsa' : `${cBol} bolsa(s)`}`, 'success');
            return;
        }
        const ingEsc = vc_buscarInsumoEmpaquePorCodigo(codigo_escaneado);
        if (ingEsc) {
            const cfgEmp = vc_estado_actual.empaque_config || {};
            if (vc_estado_actual.es_nodo_barrial && Number(cfgEmp.insumo_id || 0) === Number(ingEsc.id)) {
                vc_estado_actual.empaque_bolsas_cantidad = Math.max(0, Number(vc_estado_actual.empaque_bolsas_cantidad || 0)) + 1;
                vc_beepSuccess();
                vc_mostrarFeedback(`🛍️ +1 ${ingEsc.nombre} pre-registrado (Total: ${vc_estado_actual.empaque_bolsas_cantidad})`, 'success');
            } else {
                const exIdx = vc_estado_actual.empaques_extra.findIndex(x => Number(x.ingrediente_id) === Number(ingEsc.id));
                if (exIdx >= 0) {
                    vc_estado_actual.empaques_extra[exIdx].cantidad += 1;
                } else {
                    vc_estado_actual.empaques_extra.push({ ingrediente_id: Number(ingEsc.id), codigo: ingEsc.codigo, nombre: ingEsc.nombre, cantidad: 1 });
                }
                vc_beepSuccess();
                vc_mostrarFeedback(`📦 +1 ${ingEsc.nombre} agregado al empaque del pedido`, 'success');
            }
            return;
        }

        // EXCEPCIÓN 2: ARTÍCULO FORÁNEO
        vc_beepError();
        
        // Bloqueo Optimista: Registrar Foráneo Inmediato
        vc_registrarError(term, 'Buscando descripción...', false, false);
        
        // Fetch background: Hidratar descripción real buscando en el stock general
        fetch(`/api/produccion/articulos?codigo_barras=${encodeURIComponent(term)}`)
            .then(res => res.json())
            .then(data => {
                let nombreReal = 'Artículo Desconocido';
                if (data && data.success && data.data && data.data.length > 0) {
                    nombreReal = data.data[0].descripcion || data.data[0].nombre;
                }
                const descripcionVisual = `${nombreReal} - Foráneo`;
                // isUpdateInfo = true, actualiza descripción sin subir el contador
                vc_registrarError(term, descripcionVisual, false, true); 
            })
            .catch(() => {
                vc_registrarError(term, 'Artículo Desconocido / Foráneo', false, true);
            });

        vc_mostrarFeedback(`ERROR LECTURA: El código "${codigo_escaneado}" NO pertenece a este pedido.`, "error");
        return;
    }

    // EXCEPCIÓN 1: OVERSCANNING
    if (itemAsociado.cantidad_escaneada >= itemAsociado.pedido_total - 0.0005) {
        vc_beepError();
        vc_registrarError(itemAsociado.codigo_principal || term, itemAsociado.descripcion, true, false);
        vc_mostrarFeedback(`EXCESO (Overscan): El artículo "${itemAsociado.descripcion}" ya está completo (${itemAsociado.pedido_total}/${itemAsociado.pedido_total}).`, "error");
        return;
    }

    // FLUJO FELIZ: Incremento de unidad (si es saldo de ingrediente o fracción < 1, completa el paquete en 1 lectura)
    const restante = Number((itemAsociado.pedido_total - itemAsociado.cantidad_escaneada).toFixed(4));
    const incremento = (itemAsociado.es_saldo_ingrediente || itemAsociado.pedido_total < 1 || restante < 1) ? restante : 1;

    itemAsociado.cantidad_escaneada = Number((itemAsociado.cantidad_escaneada + incremento).toFixed(4));
    vc_estado_actual.total_escaneados = Number((vc_estado_actual.total_escaneados + incremento).toFixed(4));
    
    if (Math.abs(itemAsociado.cantidad_escaneada - itemAsociado.pedido_total) < 0.001 || itemAsociado.cantidad_escaneada >= itemAsociado.pedido_total) {
        itemAsociado.completado = true;
    }

    vc_beepSuccess();
    vc_mostrarFeedback(`✅ +${incremento} ${itemAsociado.descripcion} (${itemAsociado.cantidad_escaneada}/${itemAsociado.pedido_total})`, "success");
    
    // Re-render UI
    vc_actualizarFilaArticulo(indexEnArray);
    vc_actualizarBarraDeProgreso();
    
    // Comprobación de final de pedido (tolerancia flotante para fracciones ej: 0.36)
    if (Math.abs(vc_estado_actual.total_escaneados - vc_estado_actual.total_pedidos) < 0.001 || vc_estado_actual.total_escaneados >= vc_estado_actual.total_pedidos) {
        const overrideMod = String(vc_estado_actual.empaque_override_sesion_modalidad || '').toUpperCase();
        if (vc_estado_actual.es_nodo_barrial && overrideMod === 'SIN_EMPAQUE') {
            vc_cerrarPedidoAutomáticamente({
                empaque_bolsas_cantidad: 0,
                empaque_modalidad_override: 'SIN_EMPAQUE',
                forzar_consumo_real: true
            });
            return;
        }
        const requiereEmpaqueMesa = Boolean(
            vc_estado_actual.es_nodo_barrial &&
            vc_estado_actual.empaque_bolsas_cantidad === null
        );
        if (requiereEmpaqueMesa) {
            vc_playTone(660, 'sine', 0.14);
            setTimeout(() => vc_playTone(880, 'sine', 0.18), 140);
            vc_estado_actual.empaque_modalidad_elegida = overrideMod || '';
            vc_estado_actual.empaque_insumo_elegido = vc_estado_actual.empaque_override_sesion_insumo_id || null;
            vc_estado_actual.estado = ESTADOS_VC.ESPERANDO_EMPAQUE;
            vc_actualizarUI_PorEstado();
            return;
        }
        vc_cerrarPedidoAutomáticamente();
    }
}


// === ESTADO INMUTABLE GLOBAL (Auditoría QA) ===
window.rejectedScans = window.rejectedScans || [];

function vc_registrarError(codigo, descripcion, isOverscan = false, isUpdateInfo = false) {
    // Mutación Inmutable solicitada por QA
    const prevScans = [...window.rejectedScans];
    const index = prevScans.findIndex(s => s.codigo === codigo);
    
    if (index >= 0) {
        // Actualizar datos sin acumular conteo si solo es hidratación de texto (isUpdateInfo)
        const nuevaCantidad = isUpdateInfo ? prevScans[index].cantidad : prevScans[index].cantidad + 1;
        const nuevaDesc = isUpdateInfo ? descripcion : prevScans[index].descripcion;
        prevScans[index] = { ...prevScans[index], cantidad: nuevaCantidad, descripcion: nuevaDesc };
        window.rejectedScans = prevScans;
    } else {
        window.rejectedScans = [...prevScans, { codigo: codigo, descripcion: descripcion, cantidad: 1, overscan: isOverscan }];
    }
    
    vc_renderizarErrores();
}

function vc_renderizarErrores() {
    // 1. Desbloqueo de Colapso CSS (Flexbox / Overflow)
    // El modal body original tenía {overflow: hidden; flex: 1} lo que en pantallas chicas colapsaba
    // el espacio sobrante a 0px de altura, ocultando toda la tabla dinámicamente.
    const modalBody = document.querySelector('#modal-verificacion-continua .modal-body');
    if (modalBody) {
        modalBody.style.overflowY = 'auto'; // Habilitar scroll del modal en laptop/monitores chicos
        modalBody.style.padding = '10px 15px'; // QA Fallo 1: Padding mas chico
    }
    
    const tablaArticulos = document.getElementById('vc-articulos-container');
    if (tablaArticulos) {
        tablaArticulos.style.minHeight = '100px'; 
        tablaArticulos.style.maxHeight = '28vh'; // QA Fallo 1: Bloquear expansión infinita, delegar en scroll interno
        tablaArticulos.style.overflowY = 'auto'; // Habilitar scroll interno de tabla principal
    }

    // 2. Extender contenedor seguro en DOM
    let container = document.getElementById('vc-errores-container-force');
    if (!container) {
        container = document.createElement('div');
        container.id = 'vc-errores-container-force';
        container.style.marginTop = '15px';
        container.style.border = '3px solid #dc3545';
        container.style.borderRadius = '8px';
        container.style.backgroundColor = '#fff8f8';
        container.style.padding = '10px';
        container.style.marginBottom = '15px';
        container.style.flexShrink = '0';
        
        // Lo insertamos encima de la tabla principal para que los errores nunca se pierdan de vista
        if (tablaArticulos && tablaArticulos.parentNode) {
            tablaArticulos.parentNode.insertBefore(container, tablaArticulos);
        } else if (modalBody) {
            modalBody.appendChild(container);
        }
    }
    
    // 3. Renderizado Condicional
    if (!window.rejectedScans || window.rejectedScans.length === 0) {
        container.style.display = 'none';
        return;
    }

    // Activar vista
    container.style.display = 'block';
    
    let html = `
        <div style="background-color: #dc3545; color: white; padding: 4px 10px; font-weight: bold; font-size: 0.9em; display: flex; align-items: center; justify-content: space-between; border-radius: 4px;">
            <span>⚠️ Historial de Artículos Rechazados / Fuera de Pedido</span>
            <span style="background: white; color: #dc3545; padding: 1px 6px; border-radius: 12px; font-size: 0.8em;">Total SKUs: ${window.rejectedScans.length}</span>
        </div>
        <table style="width: 100%; margin-top: 5px; border-collapse: collapse;">
            <thead>
                <tr style="border-bottom: 2px solid #f5c6cb;">
                    <th style="padding: 4px 6px; color: #dc3545; text-align: left; font-size: 0.85em;">Código Escaneado</th>
                    <th style="padding: 4px 6px; color: #dc3545; text-align: left; font-size: 0.85em;">Descripción / Razón</th>
                    <th style="padding: 4px 6px; color: #dc3545; text-align: center; font-size: 0.85em;">Cant.</th>
                </tr>
            </thead>
            <tbody>
    `;
    
    window.rejectedScans.forEach(err => {
        html += `
            <tr style="border-bottom: 1px solid #f5c6cb;">
                <td style="padding: 4px 6px; font-weight: bold; color: #dc3545; font-size: 0.9em;">${err.codigo}</td>
                <td style="padding: 4px 6px; color: #dc3545; font-weight: 500; font-size: 0.9em;">
                    ${err.descripcion} 
                    ${err.overscan ? '<span style="font-size: 0.7em; background: #dc3545; color: white; padding: 1px 4px; border-radius: 3px; margin-left: 6px;">Exceso</span>' : ''}
                </td>
                <td style="padding: 4px 6px; text-align: center; font-weight: bold; font-size: 1em; color: #dc3545;">${err.cantidad}</td>
            </tr>
        `;
    });
    
    html += `</tbody></table>`;
    container.innerHTML = html;
}

// ==========================================
// 6. OPERACIONES FINALES Y RENDERIZADO DOM
// ==========================================

function vc_renderizarTablaArticulos() {
    const tbody = document.getElementById('vc-lista-articulos');
    tbody.innerHTML = '';

    vc_estado_actual.articulos.forEach((art, index) => {
        const tr = document.createElement('tr');
        tr.id = `vc-row-${index}`;
        tr.style.backgroundColor = art.completado ? '#d4edda' : '#ffffff';

        // Estado
        const tdEstado = document.createElement('td');
        tdEstado.id = `vc-cell-estado-${index}`;
        tdEstado.style.textAlign = 'center';
        tdEstado.textContent = art.es_ingrediente ? '✅ KIT' : (art.completado ? '✅' : '⏳');
        
        // Detalles
        const tdCod = document.createElement('td');
        tdCod.textContent = art.codigo_principal;
        
        const tdDesc = document.createElement('td');
        if (art.es_ingrediente) {
            tdDesc.innerHTML = `${art.descripcion || '-'} <span style="font-size: 0.85em; color: #64748b; font-style: italic;">(Stock Cliente)</span>`;
        } else if (art.es_saldo_ingrediente) {
            tdDesc.innerHTML = `${art.descripcion || '-'} <span style="font-size: 0.8em; background: #fef3c7; color: #92400e; border: 1px solid #f59e0b; padding: 1px 6px; border-radius: 4px; margin-left: 6px; font-weight: 600;">⚖️ Saldo Ingrediente${art.kilos_saldo ? ': ' + art.kilos_saldo + ' kg' : ''}</span>`;
        } else {
            tdDesc.textContent = art.descripcion;
        }
        
        // Pedido Total
        const tdPed = document.createElement('td');
        tdPed.style.textAlign = 'center';
        tdPed.style.fontWeight = 'bold';
        tdPed.textContent = art.pedido_total;
        
        // Escaneada Activa
        const tdEsc = document.createElement('td');
        tdEsc.id = `vc-cell-escaneado-${index}`;
        tdEsc.style.textAlign = 'center';
        tdEsc.style.fontWeight = 'bold';
        tdEsc.style.color = art.completado ? '#155724' : '#0056b3';
        tdEsc.style.fontSize = '1.2em';
        tdEsc.textContent = art.cantidad_escaneada;

        tr.appendChild(tdEstado);
        tr.appendChild(tdCod);
        tr.appendChild(tdDesc);
        tr.appendChild(tdPed);
        tr.appendChild(tdEsc);
        
        tbody.appendChild(tr);
    });
}

function vc_actualizarFilaArticulo(index) {
    const art = vc_estado_actual.articulos[index];
    const tr = document.getElementById(`vc-row-${index}`);
    const tdEstado = document.getElementById(`vc-cell-estado-${index}`);
    const tdEsc = document.getElementById(`vc-cell-escaneado-${index}`);
    
    if (!tr || !tdEstado || !tdEsc) return;

    tdEsc.textContent = art.cantidad_escaneada;
    
    if (art.completado) {
        tr.style.backgroundColor = '#d4edda'; // Verde éxito
        tdEstado.textContent = '✅';
        tdEsc.style.color = '#155724';
    } else {
        // Animación sutil de pulso al contar un artículo sin completar la línea
        tr.style.backgroundColor = '#fff3cd'; // Amarillo tenue de flash
        setTimeout(() => { if (!art.completado) tr.style.backgroundColor = '#ffffff'; }, 300);
    }
}

function vc_actualizarBarraDeProgreso() {
    const barra = document.getElementById('vc-progress-fill');
    const texto = document.getElementById('vc-progress-text');
    
    let porcentaje = 0;
    if (vc_estado_actual.total_pedidos > 0) {
        porcentaje = (vc_estado_actual.total_escaneados / vc_estado_actual.total_pedidos) * 100;
    }
    
    barra.style.width = `${porcentaje}%`;
    barra.textContent = ``; // Quitamos el texto interno para que la barra de 10px no se desborde
    texto.textContent = `${Math.floor(porcentaje)}% - ${vc_estado_actual.total_escaneados} de ${vc_estado_actual.total_pedidos} artículos totales`;
    
    if (porcentaje >= 100) {
        barra.style.backgroundColor = '#28a745';
        barra.style.color = 'white';
    } else {
        barra.style.backgroundColor = '#17a2b8';
    }
}


function vc_cerrarPedidoAutomáticamente(opts = {}) {
    console.log(`[VC] Finalizando Pedido local ${vc_estado_actual.presupuesto_id_local}`);
    const esPedidoNodo = Boolean(vc_estado_actual.es_nodo_barrial);
    const idLocalCerrado = vc_estado_actual.presupuesto_id_local;
    const bolsasCantidad = opts.empaque_bolsas_cantidad !== undefined
        ? opts.empaque_bolsas_cantidad
        : vc_estado_actual.empaque_bolsas_cantidad;
    const extrasEmpaque = Array.isArray(vc_estado_actual.empaques_extra) ? [...vc_estado_actual.empaques_extra] : [];
    
    vc_beepVictory();
    vc_mostrarFeedback(`¡PEDIDO ${idLocalCerrado} COMPLETADO AL 100%!`, "victory");
    
    // Bloquear inputs temporalmente
    document.getElementById('vc-scanner-input').disabled = true;

    const esRetiroDepNodo = esPedidoNodo &&
        String(vc_estado_actual.vecino_info?.abastecimiento_modo || '').trim().toLowerCase() === 'retiro_deposito';
    const payloadCierre = {
        presupuestos_ids: [idLocalCerrado],
        nueva_secuencia: esRetiroDepNodo ? 'Retira_Deposito' : 'Pedido_Listo',
        origen_cierre: 'VERIFICACION_CONTINUA'
    };
    if (bolsasCantidad !== null && bolsasCantidad !== undefined) {
        payloadCierre.empaque_bolsas_cantidad = bolsasCantidad;
    }
    if (opts.empaque_modalidad_override) {
        payloadCierre.empaque_modalidad_override = opts.empaque_modalidad_override;
    }
    if (opts.empaque_insumo_id_override) {
        payloadCierre.empaque_insumo_id_override = opts.empaque_insumo_id_override;
    }
    if (opts.forzar_consumo_real) {
        payloadCierre.forzar_consumo_real = true;
    }
    if (extrasEmpaque.length > 0) {
        payloadCierre.empaque_insumos = extrasEmpaque;
    }

    // Disparar red endpoint hacia "Pedido_Listo" (Mantiene backend sincronizado)
    fetch(`${base}/actualizar-secuencia`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payloadCierre)
    })
    .then(r => r.json())
    .then(data => {
        if (data.success) {
            console.log(`[VC] Actualización backend exitosa para pedido ${idLocalCerrado}`);
            const partesMsg = [`¡PEDIDO ${idLocalCerrado} COMPLETADO AL 100%!`];
            if (Array.isArray(data.empaques_registrados) && data.empaques_registrados.some(e => (e.items || []).length > 0)) {
                const totalBolsas = data.empaques_registrados.reduce((acc, e) => acc + (e.items || []).reduce((s, x) => s + Number(x.cantidad || 0), 0), 0);
                if (totalBolsas > 0) partesMsg.push(`🛍️ Stock descontado: -${totalBolsas} empaque`);
            }
            if (esPedidoNodo) {
                if (data.secuencia_final === 'Retira_Deposito' || esRetiroDepNodo) {
                    partesMsg.push('🏠 Movido a Retira por Depósito (listo para retiro del gestor)');
                }
                const sync = data.nodos_sync;
                if (sync && (sync.zebra_resultados?.length || sync.promovidos_logistica_local?.length)) {
                    const zOk = (sync.zebra_resultados || []).filter(z => z.ok);
                    const zErr = (sync.zebra_resultados || []).filter(z => !z.ok);
                    if (zOk.length > 0) {
                        const modoLab = zOk.some(z => z.mode === 'BLOQUEADA_LABORATORIO');
                        partesMsg.push(modoLab ? '🏷️ Par Zebra generado (Simulación Lab)' : '🏷️ Par Zebra enviado a impresora');
                    } else if (zErr.length > 0) {
                        partesMsg.push('⚠️ Par Zebra pendiente (podés reimprimir desde el botón 🏷️)');
                    }
                    const promOk = (sync.promovidos_logistica_local || []).filter(p => p.nl_id);
                    if (promOk.length > 0) {
                        partesMsg.push(`🛵 En Pool Logística (${promOk.map(p => p.nl_id).join(', ')})`);
                    }
                }
            } else {
                // Pedido tradicional de LAMDA: acumular para impresión agrupada en lote al CMD-OFF (ahorra 50% de etiquetas)
                vc_sesion_lamda.etiquetas_pendientes += 1;
                vc_sesion_lamda.pedidos_cerrados.push(idLocalCerrado);
                vc_actualizarBarraLoteLamda();
                partesMsg.push(`🏷️ +1 Etiqueta LAMDA acumulada para el lote final (Total: ${vc_sesion_lamda.etiquetas_pendientes})`);
            }
            vc_mostrarFeedback(partesMsg.join(' · '), 'victory');
        } else {
            console.error(`[VC] Warning del controlador en /actualizar-secuencia: ${data.error}`);
        }
    })
    .catch(err => {
        console.error(`[VC] HTTP Failure updating completion context:`, err);
    })
    .finally(() => {
        // En cualquier caso, luego de 2 segundos, vaciamos la lógica y permitimos el siguiente escaneo (Manos Libres)
        setTimeout(() => {
            // Repoblar data visual principal silenciando para evitar desvío de atención
            if (typeof cargarPedidosPorCliente === 'function') {
                cargarPedidosPorCliente();
            }
            
            document.getElementById('vc-scanner-input').disabled = false;
            vc_resetearMaquinaDeEstados();
        }, 2200);
    });
}
