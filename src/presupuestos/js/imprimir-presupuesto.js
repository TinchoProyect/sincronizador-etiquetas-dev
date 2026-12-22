/**
 * MÓDULO DE IMPRESIÓN DE PRESUPUESTOS
 * Gestiones Lamda - Vista de impresión profesional
 */

console.log('🖨️ [IMPRIMIR-PRESUPUESTO] Inicializando módulo de impresión...');

// Configuración
const CONFIG = {
    API_BASE_URL: '/api/presupuestos'
};

// Estado de la aplicación
let presupuestoData = null;
let presupuestoId = null;
let formatoActual = null; // 'IVA_DISCRIMINADO' | 'IVA_INCLUIDO'
let extrasData = null;
let vistaActual = null; // null | 'lamda_nodo' | 'nodo_vecino_b2c' | 'consolidado_nodo'
let discriminarIvaNodoPrint = false;
let consolidadoData = null;
let consolidadoIdsParam = '';
let consolidadoNodoIdParam = '';
let _originalEmpresaHeaderHTML = null;
let _originalFooterInfoHTML = null;
let _originalInfoClienteHTML = null;
let _abrirEnvioAutoPendiente = false;
let ultimoTotalFinalCalculado = 0;

/**
 * Inicialización al cargar el DOM
 */
document.addEventListener('DOMContentLoaded', function () {
    console.log('📋 [IMPRIMIR-PRESUPUESTO] DOM cargado, inicializando...');

    const eh = document.querySelector('.empresa-header');
    const fi = document.querySelector('.footer-info');
    const ic = document.querySelector('.info-cliente');
    if (eh) _originalEmpresaHeaderHTML = eh.innerHTML;
    if (fi) _originalFooterInfoHTML = fi.innerHTML;
    if (ic) _originalInfoClienteHTML = ic.innerHTML;

    const urlParams = new URLSearchParams(window.location.search);
    presupuestoId = urlParams.get('id');
    const vistaUrl = urlParams.get('vista');
    if (vistaUrl && ['lamda_nodo', 'nodo_vecino_b2c', 'consolidado_nodo'].includes(vistaUrl)) {
        vistaActual = vistaUrl;
    }
    discriminarIvaNodoPrint = urlParams.get('discriminar_iva') === 'true';
    consolidadoIdsParam = urlParams.get('ids') || '';
    consolidadoNodoIdParam = urlParams.get('nodo_id') || '';
    _abrirEnvioAutoPendiente = urlParams.get('abrir_envio') === '1' && urlParams.get('headless_pdf') !== '1';

    const chkDisc = document.getElementById('chk-discriminar-iva-nodo');
    if (chkDisc) chkDisc.checked = discriminarIvaNodoPrint;

    if (vistaActual === 'consolidado_nodo') {
        if (!consolidadoIdsParam) {
            mostrarError('No se especificaron los presupuestos a consolidar.');
            return;
        }
        cargarConsolidadoNodo(consolidadoIdsParam, consolidadoNodoIdParam);
        return;
    }

    if (!presupuestoId) {
        console.error('❌ [IMPRIMIR-PRESUPUESTO] No se proporcionó ID de presupuesto');
        mostrarError('No se especificó qué presupuesto imprimir');
        return;
    }

    console.log(`🔍 [IMPRIMIR-PRESUPUESTO] ID de presupuesto: ${presupuestoId}`);

    // Cargar datos del presupuesto
    cargarPresupuesto(presupuestoId);
});

/**
 * Determinar formato por defecto según condición IVA del cliente
 */
function determinarFormatoPorDefecto(condicionIva) {
    console.log(`🔍 [FORMATO] Determinando formato por defecto para condición IVA: "${condicionIva}"`);

    // Si es "Responsable Inscripto" → IVA_DISCRIMINADO
    if (condicionIva && condicionIva.trim() === 'Responsable Inscripto') {
        console.log('📊 [FORMATO] Formato por defecto: IVA_DISCRIMINADO (Responsable Inscripto)');
        return 'IVA_DISCRIMINADO';
    }

    // Para cualquier otro caso → IVA_INCLUIDO
    console.log(`💰 [FORMATO] Formato por defecto: IVA_INCLUIDO (condición: "${condicionIva || 'sin especificar'}")`);
    return 'IVA_INCLUIDO';
}

/**
 * Cargar datos del presupuesto desde la API
 */
async function cargarPresupuesto(id) {
    console.log(`🔍 [IMPRIMIR-PRESUPUESTO] Cargando presupuesto ID: ${id}...`);

    try {
        // Mostrar loading
        mostrarLoading();

        // Cargar datos del presupuesto
        const responsePresupuesto = await fetch(`${CONFIG.API_BASE_URL}/${id}`);
        if (!responsePresupuesto.ok) {
            throw new Error(`Error HTTP ${responsePresupuesto.status}: ${responsePresupuesto.statusText}`);
        }

        const dataPresupuesto = await responsePresupuesto.json();
        if (!dataPresupuesto.success) {
            throw new Error(dataPresupuesto.message || 'Error al cargar presupuesto');
        }

        // Cargar detalles de artículos
        const responseDetalles = await fetch(`${CONFIG.API_BASE_URL}/${id}/detalles`);
        if (!responseDetalles.ok) {
            throw new Error(`Error HTTP ${responseDetalles.status}: ${responseDetalles.statusText}`);
        }

        const dataDetalles = await responseDetalles.json();
        if (!dataDetalles.success) {
            throw new Error(dataDetalles.message || 'Error al cargar detalles');
        }

        // Combinar datos
        presupuestoData = {
            presupuesto: dataPresupuesto.data,
            detalles: dataDetalles.data.detalles || [],
            detalles_sin_stock: dataDetalles.data.detalles_sin_stock || [],
            totales: dataDetalles.data.totales || {},
            nodo_resumen: dataDetalles.data.nodo_resumen || null
        };

        if (presupuestoData.nodo_resumen?.es_pedido_nodo) {
            if (!vistaActual || vistaActual === 'consolidado_nodo') {
                vistaActual = 'lamda_nodo';
            }
        } else {
            vistaActual = null;
        }

        console.log('✅ [IMPRIMIR-PRESUPUESTO] Datos cargados:', presupuestoData);

        // Cargar complementos opcionales (promos activas, formas de pago, política de intereses)
        try {
            const responseExtras = await fetch(`/api/presupuestos/${id}/impresion-extras`);
            if (responseExtras.ok) {
                const dataExtras = await responseExtras.json();
                if (dataExtras.success && dataExtras.data) {
                    extrasData = dataExtras.data;
                    console.log('✅ [IMPRIMIR-PRESUPUESTO] Extras cargados:', extrasData);
                    if (typeof renderizarContenidoPromos === 'function') {
                        renderizarContenidoPromos(extrasData.promos, extrasData.politica_comercial, presupuestoData.totales);
                    }
                    if (typeof actualizarInfoPoliticaIntereses === 'function') {
                        actualizarInfoPoliticaIntereses(extrasData.politica_intereses);
                    }
                    if (typeof actualizarIndicadorBotonSaldo === 'function') {
                        actualizarIndicadorBotonSaldo();
                    }
                }
            }
        } catch (errExtras) {
            console.warn('⚠️ [IMPRIMIR-PRESUPUESTO] Error al obtener complementos:', errExtras);
        }

        // Fallback resiliente para promociones si el backend en puerto 3003 aún no fue reiniciado
        if (!extrasData || !extrasData.promos || extrasData.promos.length === 0) {
            try {
                let respOfr = await fetch('/api/ofertas-dinamicas?solo_activas=true').catch(() => null);
                if (!respOfr || !respOfr.ok) {
                    const host = window.location.hostname || 'localhost';
                    respOfr = await fetch(`http://${host}:3000/api/ofertas-dinamicas?solo_activas=true`).catch(() => null);
                }
                if (respOfr && respOfr.ok) {
                    const jsonOfr = await respOfr.json();
                    if (jsonOfr.success && Array.isArray(jsonOfr.data)) {
                        extrasData = extrasData || {};
                        extrasData.promos = jsonOfr.data;
                        console.log('✅ [IMPRIMIR-PRESUPUESTO] Promos cargadas vía fallback:', extrasData.promos);
                        if (typeof renderizarContenidoPromos === 'function') {
                            renderizarContenidoPromos(extrasData.promos, extrasData.politica_comercial, presupuestoData.totales);
                        }
                    }
                }
            } catch (eOfr) {
                console.warn('⚠️ [IMPRIMIR-PRESUPUESTO] Fallback de ofertas falló:', eOfr);
            }
        }

        // Fallback resiliente para política comercial si no vino en extras
        if (!extrasData?.politica_comercial && presupuestoData?.presupuesto?.id_cliente) {
            try {
                const cliId = presupuestoData.presupuesto.id_cliente;
                const respPol = await fetch(`/api/presupuestos/politicas/cliente/${cliId}`);
                if (respPol.ok) {
                    const dataPol = await respPol.json();
                    if (dataPol.success && dataPol.data && dataPol.data.tiene_politica && dataPol.data.politica) {
                        extrasData = extrasData || {};
                        extrasData.politica_comercial = {
                            id: dataPol.data.politica.id,
                            nombre: dataPol.data.politica.nombre,
                            lista_nombre: dataPol.data.lista_nombre,
                            lista_id: dataPol.data.lista_id,
                            tipo_calculo: dataPol.data.politica.tipo_calculo,
                            aplica_sobre: dataPol.data.politica.aplica_sobre,
                            exige_saldo_cero: dataPol.data.politica.exige_saldo_cero,
                            tolerancia_saldo: dataPol.data.politica.tolerancia_saldo,
                            no_acumulable: dataPol.data.politica.no_acumulable,
                            saldo_cuenta_corriente: dataPol.data.saldo_cuenta_corriente,
                            tramos: dataPol.data.politica.tramos,
                            excepcion: dataPol.data.excepcion
                        };
                        console.log('✅ [IMPRIMIR-PRESUPUESTO] Política comercial cargada vía fallback:', extrasData.politica_comercial);
                        if (typeof renderizarContenidoPromos === 'function') {
                            renderizarContenidoPromos(extrasData.promos, extrasData.politica_comercial, presupuestoData.totales);
                        }
                    }
                }
            } catch (ePol) {
                console.warn('⚠️ [IMPRIMIR-PRESUPUESTO] Fallback de política comercial falló:', ePol);
            }
        }

        // Validar que hay datos mínimos
        if (!presupuestoData.detalles || presupuestoData.detalles.length === 0) {
            console.warn('⚠️ [IMPRIMIR-PRESUPUESTO] Presupuesto sin artículos');
            // Continuar de todas formas, mostrar presupuesto vacío
        }

        // DETERMINAR FORMATO DE IMPRESIÓN
        const presupuesto = presupuestoData.presupuesto;

        const urlParamsOverride = new URLSearchParams(window.location.search);
        
        if (urlParamsOverride.has('formato')) {
            // Override absoluto vía PWA Móvil
            formatoActual = urlParamsOverride.get('formato');
            console.log(`📱 [FORMATO] Override por PWA URL: ${formatoActual}`);
        } else if (presupuesto.formato_impresion) {
            // Si ya tiene formato guardado, usarlo
            formatoActual = presupuesto.formato_impresion;
            console.log(`📋 [FORMATO] Usando formato guardado: ${formatoActual}`);
        } else {
            // Si no tiene formato, determinarlo por condición IVA
            const condicionIva = presupuesto.condicion_iva;
            formatoActual = determinarFormatoPorDefecto(condicionIva);
            console.log(`📋 [FORMATO] Formato determinado automáticamente: ${formatoActual}`);
        }

        // Actualizar UI del selector
        actualizarSelectorFormato(formatoActual);

        // Renderizar presupuesto con el formato determinado
        renderizarPresupuesto(presupuestoData);

        if (_abrirEnvioAutoPendiente) {
            _abrirEnvioAutoPendiente = false;
            setTimeout(() => { enviarPresupuestoOmnicanal(); }, 250);
        }

        // PWA Override: Modo Solo Lista Automático
        if (urlParamsOverride.get('sololista') === 'true') {
            const chk = document.getElementById('chk-solo-lista');
            if(chk) {
                chk.checked = true;
                if(typeof window.toggleSoloLista === 'function') window.toggleSoloLista();
            }
        }

        // Override: Modo Faltantes Automático (Default es true en HTML, se puede desactivar con ?faltantes=false)
        if (urlParamsOverride.get('faltantes') === 'false') {
            const chk = document.getElementById('chk-faltantes');
            if(chk) {
                chk.checked = false;
                if(typeof window.toggleFaltantes === 'function') window.toggleFaltantes();
            }
        }

        // Override: Modo Promociones y Ofertas
        if (urlParamsOverride.get('promos') === 'true') {
            const chk = document.getElementById('chk-promos');
            if(chk) {
                chk.checked = true;
                if(typeof window.togglePromos === 'function') window.togglePromos(true);
            }
        }

        // Override: Modo Formas de Pago
        if (urlParamsOverride.get('pagos') === 'true') {
            const chk = document.getElementById('chk-pagos');
            if(chk) {
                chk.checked = true;
                if(typeof window.togglePagos === 'function') window.togglePagos(true);
            }
        }

        // Override: Modo Política de Financiación
        if (urlParamsOverride.get('intereses') === 'true') {
            const chk = document.getElementById('chk-intereses');
            if(chk) {
                chk.checked = true;
                if(typeof window.toggleIntereses === 'function') window.toggleIntereses(true);
            }
        }

        // Override: Modo Estado de Cuenta y Proyección
        const modoSoloFundamentos = urlParamsOverride.get('solo_fundamentos') === 'true'
            && vistaActual !== 'nodo_vecino_b2c'
            && vistaActual !== 'consolidado_nodo';
        if (modoSoloFundamentos && document.body) {
            document.body.classList.add('modo-solo-fundamentos');
        }
        if ((urlParamsOverride.get('saldo') === 'true' || modoSoloFundamentos)
            && vistaActual !== 'nodo_vecino_b2c'
            && vistaActual !== 'consolidado_nodo'
            && urlParamsOverride.get('sololista') !== 'true') {
            if (typeof window.toggleEstadoCuenta === 'function') {
                window.toggleEstadoCuenta(true);
            }
            if ((urlParamsOverride.get('fundamentos') === 'true' || modoSoloFundamentos)
                && typeof window.toggleFundamentosCupo === 'function') {
                window.toggleFundamentosCupo(true);
            }
        }

        // Señal determinista para Puppeteer (sin race conditions)
        window.__PRESUPUESTO_RENDER_READY = true;

    } catch (error) {
        console.error('❌ [IMPRIMIR-PRESUPUESTO] Error al cargar presupuesto:', error);
        mostrarError(`Error al cargar el presupuesto: ${error.message}`);
    }
}

/**
 * Actualizar UI del selector de formato
 */
function actualizarSelectorFormato(formato) {
    const btnDiscriminado = document.getElementById('btn-formato-discriminado');
    const btnIncluido = document.getElementById('btn-formato-incluido');

    if (!btnDiscriminado || !btnIncluido) {
        console.warn('⚠️ [FORMATO] Botones de formato no encontrados');
        return;
    }

    if (formato === 'IVA_DISCRIMINADO') {
        btnDiscriminado.classList.add('active');
        btnIncluido.classList.remove('active');
    } else {
        btnDiscriminado.classList.remove('active');
        btnIncluido.classList.add('active');
    }

    console.log(`✅ [FORMATO] Selector actualizado a: ${formato}`);
}

/**
 * Cambiar formato de impresión
 */
async function cambiarFormato(nuevoFormato) {
    console.log(`🔄 [FORMATO] Cambiando formato a: ${nuevoFormato}`);

    if (formatoActual === nuevoFormato) {
        console.log(`ℹ️ [FORMATO] Ya está en formato: ${nuevoFormato}`);
        return;
    }

    // Actualizar formato actual
    formatoActual = nuevoFormato;

    // Actualizar UI del selector
    actualizarSelectorFormato(nuevoFormato);

    // Re-renderizar presupuesto con nuevo formato
    renderizarPresupuesto(presupuestoData);

    // Guardar formato en BD (fire-and-forget)
    try {
        const response = await fetch(`${CONFIG.API_BASE_URL}/${presupuestoId}/formato-impresion`, {
            method: 'PATCH',
            headers: {
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({ formato_impresion: nuevoFormato })
        });

        if (response.ok) {
            console.log(`✅ [FORMATO] Formato guardado en BD: ${nuevoFormato}`);
        } else {
            console.warn(`⚠️ [FORMATO] No se pudo guardar formato en BD (no crítico)`);
        }
    } catch (error) {
        console.warn(`⚠️ [FORMATO] Error al guardar formato (no crítico):`, error);
    }
}

/**
 * Alternar visibilidad del bloque de totales (Modo Solo Lista)
 */
window.toggleSoloLista = function() {
    const isChecked = document.getElementById('chk-solo-lista')?.checked;
    const totalesSection = document.getElementById('totales-section-container') || document.querySelector('.totales-section');
    const barcodeLeft = document.querySelector('.barcode-left');
    const hardwareCmds = document.querySelector('.comandos-hardware-relativos');
    const docTitulo = document.querySelector('.documento-titulo');

    const cabeceraTitulo = document.getElementById('cabecera-titulo');
    const documentoTipo = document.getElementById('documento-tipo');
    const condicionSec = document.getElementById('condicion-comercial-section');

    // Determinar título original según estado del documento
    const tituloDoc = (presupuestoData && presupuestoData.presupuesto && presupuestoData.presupuesto.estado === 'Orden de Retiro')
        ? 'ORDEN DE RETIRO / DEVOLUCIÓN'
        : 'PRESUPUESTO';

    if (totalesSection) {
        totalesSection.style.display = isChecked ? 'none' : 'block';
    }
    if (barcodeLeft) {
        barcodeLeft.style.display = isChecked ? 'none' : 'flex';
    }
    if (hardwareCmds) {
        hardwareCmds.style.display = isChecked ? 'none' : 'flex';
    }
    if (docTitulo) {
        docTitulo.style.display = isChecked ? 'none' : 'flex';
    }

    if (isChecked) {
        if (cabeceraTitulo) cabeceraTitulo.textContent = 'CONSULTA DE PRECIOS';
        if (documentoTipo) documentoTipo.textContent = 'CONSULTA DE PRECIOS';
        if (condicionSec && presupuestoData && presupuestoData.presupuesto) {
            cargarCondicionComercial(presupuestoData.presupuesto);
        }
        // En Consulta de Precios (sin totales) se oculta Estado de Cuenta y Fundamentos Cupo
        const secSaldo = document.getElementById('estado-cuenta-section');
        if (secSaldo) secSaldo.style.display = 'none';
        const secFund = document.getElementById('fundamentos-cupo-anexo');
        if (secFund) secFund.style.display = 'none';
        const btnFund = document.getElementById('btn-toggle-fundamentos');
        if (btnFund) btnFund.style.display = 'none';
    } else {
        if (cabeceraTitulo) cabeceraTitulo.textContent = tituloDoc;
        if (documentoTipo) documentoTipo.textContent = tituloDoc;
        // En presupuesto consolidado regular se oculta siempre la sección de condición comercial / bonificaciones
        if (condicionSec) {
            condicionSec.style.display = 'none';
        }
        const chkSaldo = document.getElementById('chk-saldo');
        const secSaldo = document.getElementById('estado-cuenta-section');
        if (chkSaldo?.checked && secSaldo && extrasData?.estado_cuenta?.tiene_cuenta && vistaActual !== 'nodo_vecino_b2c' && vistaActual !== 'consolidado_nodo') {
            renderizarEstadoCuenta();
            secSaldo.style.display = 'block';
            const btnFund = document.getElementById('btn-toggle-fundamentos');
            if (btnFund) btnFund.style.display = '';
            if (document.getElementById('chk-fundamentos')?.checked && typeof window.renderizarFundamentosCupo === 'function') {
                window.renderizarFundamentosCupo();
                const secFund = document.getElementById('fundamentos-cupo-anexo');
                if (secFund) secFund.style.display = 'block';
            }
        }
    }
    if (typeof actualizarIndicadorBotonSaldo === 'function') {
        actualizarIndicadorBotonSaldo();
    }

    console.log(`👁️ [UI] Modo Solo Lista: ${isChecked ? 'Activado (Consulta de Precios)' : 'Desactivado (Presupuesto completo)'}`);
};

/**
 * Alternar visibilidad de Promociones y Ofertas Activas
 */
window.togglePromos = function(forceState) {
    const chk = document.getElementById('chk-promos');
    const btn = document.getElementById('btn-toggle-promos');
    const badge = document.getElementById('badge-promos-status');
    const sec = document.getElementById('promos-section');
    if (!chk || !sec) return;

    const newState = (typeof forceState === 'boolean') ? forceState : !chk.checked;
    chk.checked = newState;

    if (newState) {
        if (!extrasData || !extrasData.promos || extrasData.promos.length === 0) {
            try {
                const host = window.location.hostname || 'localhost';
                fetch(`http://${host}:3000/api/ofertas-dinamicas?solo_activas=true`)
                    .then(r => r.json())
                    .then(res => {
                        if (res.success && Array.isArray(res.data) && res.data.length > 0) {
                            extrasData = extrasData || {};
                            extrasData.promos = res.data;
                            renderizarContenidoPromos(extrasData.promos);
                        }
                    })
                    .catch(() => {});
            } catch(e) {}

            if (typeof forceState !== 'boolean' && (!extrasData || !extrasData.promos || extrasData.promos.length === 0)) {
                Swal.fire({
                    icon: 'info',
                    title: 'Sin Promociones Activas',
                    text: 'No se encontraron ofertas o promociones activas vigentes para este cliente en este momento.',
                    timer: 3000,
                    showConfirmButton: false
                });
            }
        }
        sec.style.display = 'block';
        if (btn) btn.classList.add('active-promos');
        if (badge) badge.textContent = 'ON ✓';
    } else {
        sec.style.display = 'none';
        if (btn) btn.classList.remove('active-promos');
        if (badge) badge.textContent = 'OFF';
    }
    console.log(`🏷️ [UI] Promos y Ofertas: ${newState ? 'Activado' : 'Desactivado'}`);
};

/**
 * Alternar visibilidad de Formas de Pago
 */
window.togglePagos = function(forceState) {
    const chk = document.getElementById('chk-pagos');
    const btn = document.getElementById('btn-toggle-pagos');
    const badge = document.getElementById('badge-pagos-status');
    const sec = document.getElementById('formas-pago-section');
    if (!chk || !sec) return;

    const newState = (typeof forceState === 'boolean') ? forceState : !chk.checked;
    chk.checked = newState;

    if (newState) {
        sec.style.display = 'block';
        if (btn) btn.classList.add('active-pagos');
        if (badge) badge.textContent = 'ON ✓';
    } else {
        sec.style.display = 'none';
        if (btn) btn.classList.remove('active-pagos');
        if (badge) badge.textContent = 'OFF';
    }
    console.log(`💳 [UI] Formas de Pago: ${newState ? 'Activado' : 'Desactivado'}`);
};

/**
 * Alternar visibilidad de Política de Intereses (Modo Sombra)
 */
window.toggleIntereses = function(forceState) {
    const chk = document.getElementById('chk-intereses');
    const btn = document.getElementById('btn-toggle-intereses');
    const badge = document.getElementById('badge-intereses-status');
    const sec = document.getElementById('politica-intereses-section');
    if (!chk || !sec) return;

    const newState = (typeof forceState === 'boolean') ? forceState : !chk.checked;
    chk.checked = newState;

    if (newState) {
        sec.style.display = 'block';
        if (btn) btn.classList.add('active-intereses');
        if (badge) badge.textContent = 'ON ✓';
    } else {
        sec.style.display = 'none';
        if (btn) btn.classList.remove('active-intereses');
        if (badge) badge.textContent = 'OFF';
    }
    console.log(`🛡️ [UI] Política de Financiación: ${newState ? 'Activado' : 'Desactivado'}`);
};

/**
 * Actualiza el indicador silencioso del botón Estado de Cuenta (solo visible en pantalla).
 */
function actualizarIndicadorBotonSaldo() {
    const btn = document.getElementById('btn-toggle-saldo');
    const hint = document.getElementById('saldo-operator-hint');
    const badge = document.getElementById('badge-saldo-status');
    const chk = document.getElementById('chk-saldo');
    if (!btn || !hint) return;

    const helper = window.PresupuestoEstadoCuentaHelper;
    const ec = extrasData?.estado_cuenta || null;
    const isSoloLista = Boolean(document.getElementById('chk-solo-lista')?.checked);
    const bloqueadoVista = vistaActual === 'nodo_vecino_b2c' || vistaActual === 'consolidado_nodo';

    hint.className = 'extra-hint';

    if (bloqueadoVista) {
        btn.style.display = 'none';
        return;
    }
    btn.style.display = '';

    if (isSoloLista) {
        btn.classList.add('disabled-extra');
        btn.title = 'Desactivá "Ocultar totales" para proyectar el Estado de Cuenta.';
        hint.textContent = 'Sin totales';
        hint.classList.add('hint-neutro');
        hint.style.display = 'inline-block';
        if (badge && chk && !chk.checked) badge.textContent = 'OFF';
        const btnFundSl = document.getElementById('btn-toggle-fundamentos');
        if (btnFundSl) btnFundSl.style.display = 'none';
        return;
    }

    if (!ec || !ec.tiene_cuenta) {
        btn.classList.add('disabled-extra');
        btn.title = 'Este cliente no posee cuenta corriente activa.';
        hint.textContent = 'Sin CC';
        hint.classList.add('hint-neutro');
        hint.style.display = 'inline-block';
        if (chk) chk.checked = false;
        btn.classList.remove('active-saldo');
        if (badge) badge.textContent = 'OFF';
        const btnFundSc = document.getElementById('btn-toggle-fundamentos');
        if (btnFundSc) btnFundSc.style.display = 'none';
        return;
    }

    btn.classList.remove('disabled-extra');
    const saldoFmt = helper ? helper.formatMontoAR(ec.saldo_consolidado) : `$ ${ec.saldo_consolidado}`;

    if (ec.ya_impactado_en_cc) {
        hint.textContent = 'Ya en CC';
        hint.classList.add('hint-aviso');
        btn.title = `Este comprobante (${ec.comprobante_cc_ref || 'ya debitado'}) ya figura en la cuenta. Si lo activás, muestra solo el saldo actual sin duplicar (${saldoFmt}).`;
    } else if (ec.estado_saldo === 'AL_DIA') {
        hint.textContent = 'Al día';
        hint.classList.add('hint-ok');
        btn.title = 'Cuenta al día ($ 0,00). Si lo activás, proyecta el total de este presupuesto.';
    } else if (ec.estado_saldo === 'A_FAVOR') {
        hint.textContent = 'A favor ' + saldoFmt;
        hint.classList.add('hint-ok');
        btn.title = `Saldo a favor disponible: ${saldoFmt}. Si lo activás, descuenta el crédito de este presupuesto.`;
    } else if (ec.mostrar_financiacion) {
        hint.textContent = saldoFmt + ' · Fin.';
        hint.classList.add('hint-financiacion');
        btn.title = `Saldo actual al ${ec.fecha_corte_corta_ar}: ${saldoFmt} (con financiación vigente). Clic para incluir en el documento.`;
    } else {
        hint.textContent = saldoFmt;
        hint.classList.add('hint-neutro');
        btn.title = `Saldo actual al ${ec.fecha_corte_corta_ar}: ${saldoFmt}. Clic para incluir en el documento.`;
    }
    hint.style.display = 'inline-block';
    renderizarBarraLiberacionCredito();
}
window.actualizarIndicadorBotonSaldo = actualizarIndicadorBotonSaldo;

/**
 * Barra discreta (.no-print) para operar el Doble Candado Adaptativo desde la impresión.
 * Permanece 100% oculta para clientes en situación normal, Consulta de Precios y Nodos B2C.
 */
function renderizarBarraLiberacionCredito() {
    const bar = document.getElementById('credito-liberacion-bar');
    const helper = window.PresupuestoEstadoCuentaHelper;
    if (!bar) return;

    const ec = extrasData?.estado_cuenta || null;
    const isSoloLista = Boolean(document.getElementById('chk-solo-lista')?.checked);
    if (!ec || !ec.tiene_cuenta || !helper || isSoloLista || vistaActual === 'nodo_vecino_b2c' || vistaActual === 'consolidado_nodo') {
        bar.style.display = 'none';
        bar.innerHTML = '';
        return;
    }

    const totalBase = (Number.isFinite(ultimoTotalFinalCalculado) && ultimoTotalFinalCalculado > 0)
        ? ultimoTotalFinalCalculado
        : (parseFloat(ec.total_presupuesto_calculado) || 0);
    const proy = helper.calcularProyeccionEstadoCuenta(ec, totalBase);
    const ev = ec.evaluacion_credito || {};
    const lib = proy.liberacion;
    const estLib = ec.estado_liberacion_credito || null;

    if (proy.esLiberadoAnticipado) {
        bar.className = 'credito-liberacion-bar no-print cred-bar-ok';
        bar.innerHTML = `
            <div class="credito-liberacion-bar-row">
                <span>✅ <strong>Pago anticipado acreditado</strong> (${escapeHtml(helper.formatMontoAR(proy.cobroAnticipadoAplicado || totalBase))}) · Pedido liberado para entrega (aislado de Cta. Cte.).</span>
            </div>
        `;
        bar.style.display = 'flex';
        return;
    }

    if (estLib === 'EXCEPCION_DIRECCION') {
        bar.className = 'credito-liberacion-bar no-print cred-bar-ok';
        bar.innerHTML = `
            <div class="credito-liberacion-bar-row">
                <span>✓ <strong>Autorizado en Cta. Cte. por Dirección</strong> (excepción puntual para este pedido).</span>
            </div>
        `;
        bar.style.display = 'flex';
        return;
    }

    if (!lib || !lib.requiereLiberacion) {
        bar.style.display = 'none';
        bar.innerHTML = '';
        return;
    }

    const esPendiente = estLib === 'PENDIENTE_LIBERACION';
    bar.className = `credito-liberacion-bar no-print ${esPendiente ? 'cred-bar-pendiente' : ''}`;

    const resumenMotivo = esPendiente
        ? `⏳ <strong>En espera de liberación</strong> (frenado antes de Armar_Pedido) · Cupo ${escapeHtml(helper.formatMontoAR(lib.cupoVigente))} · Mín. CC ${escapeHtml(helper.formatMontoAR(lib.minimoEncuadreCc))}`
        : `⚠️ <strong>Supera Doble Candado</strong> · Proyectado ${escapeHtml(helper.formatMontoAR(proy.saldoProyectado))} vs. cupo ${escapeHtml(helper.formatMontoAR(lib.cupoVigente))}${lib.excedeAntiguedad || (lib.montoVencido30d > 0) ? ` · Comprobantes >${lib.diasCorte}d` : ''}`;

    const btnsHtml = esPendiente
        ? `
            <button type="button" class="btn-cred-action btn-cred-excepcion" onclick="ejecutarAccionLiberacionCredito('EXCEPCION_DIRECCION')">✓ Autorizar en Cta. Cte.</button>
            <button type="button" class="btn-cred-action btn-cred-quitar" onclick="ejecutarAccionLiberacionCredito('QUITAR_ESPERA')">Quitar espera</button>
          `
        : `
            <button type="button" class="btn-cred-action btn-cred-activar" onclick="ejecutarAccionLiberacionCredito('ACTIVAR_ESPERA')">🔒 Activar espera de liberación</button>
            <button type="button" class="btn-cred-action btn-cred-excepcion" onclick="ejecutarAccionLiberacionCredito('EXCEPCION_DIRECCION')">✓ Autorizar en Cta. Cte.</button>
          `;

    bar.innerHTML = `
        <div class="credito-liberacion-bar-row">
            <span>${resumenMotivo}</span>
            <div class="credito-liberacion-actions">${btnsHtml}</div>
        </div>
        <details class="credito-liberacion-details">
            <summary>▸ Ver cálculo del cupo</summary>
            <div class="credito-liberacion-details-body">
                Compras últimos 180d: <strong>${ev.cnt_compras_180d || 0}</strong> comprobantes (${escapeHtml(helper.formatMontoAR(ev.deb_180d || 0))} en ${ev.meses_historial || 1} mes/es · prom. mensual <strong>${escapeHtml(helper.formatMontoAR(ev.volumen_mensual_180d || 0))}</strong>).<br>
                Cupo vigente: <strong>${escapeHtml(helper.formatMontoAR(lib.cupoVigente))}</strong> (${escapeHtml(lib.origenLabel || 'estándar')}) · Antigüedad máx. capas ≥ $ 15.000: <strong>${ev.max_dias_significativo || 0}d</strong> (corte ${lib.diasCorte}d).<br>
                Opción 1: ${escapeHtml(lib.opciones?.[0]?.titulo || '-')} (${escapeHtml(lib.opciones?.[0]?.montoTexto || '-')}) · Opción 2: ${escapeHtml(lib.opciones?.[1]?.titulo || '-')} (${escapeHtml(lib.opciones?.[1]?.montoTexto || '-')}).
                ${presupuestoId ? `<div style="margin-top:5px;"><a href="${CONFIG.API_BASE_URL}/${encodeURIComponent(presupuestoId)}/fundamentos-cupo-pdf" target="_blank" rel="noopener" style="color:#1d4ed8; font-weight:700; text-decoration:underline;">📄 Descargar anexo Fundamentos del Cupo (PDF solo)</a></div>` : ''}
            </div>
        </details>
    `;
    bar.style.display = 'flex';
}
window.renderizarBarraLiberacionCredito = renderizarBarraLiberacionCredito;

    window.ejecutarAccionLiberacionCredito = async function(accion) {
    const pid = presupuestoId || presupuestoData?.presupuesto?.id || presupuestoData?.id || presupuestoData?.id_presupuesto;
    if (!pid) return;
    let motivo = '';
    if (accion === 'EXCEPCION_DIRECCION' && typeof Swal !== 'undefined') {
        const resSw = await Swal.fire({
            icon: 'question',
            title: 'Autorizar pedido en Cuenta Corriente',
            input: 'text',
            inputLabel: 'Motivo opcional (auditoría interna):',
            inputPlaceholder: 'Ej: Acuerdo telefónico con el cliente',
            showCancelButton: true,
            confirmButtonText: 'Autorizar',
            cancelButtonText: 'Cancelar',
            confirmButtonColor: '#059669'
        });
        if (!resSw.isConfirmed) return;
        motivo = resSw.value || '';
    }
    try {
        const resp = await fetch(`${CONFIG.API_BASE_URL}/${pid}/liberacion-credito`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ accion, motivo })
        });
        const json = await resp.json();
        if (!resp.ok || !json.success) {
            throw new Error(json.error || 'No se pudo actualizar el estado de liberación.');
        }
        if (extrasData && json.data?.estado_cuenta) {
            extrasData.estado_cuenta = json.data.estado_cuenta;
        }
        if (accion === 'ACTIVAR_ESPERA') {
            window.toggleEstadoCuenta(true);
        } else if (document.getElementById('chk-saldo')?.checked) {
            renderizarEstadoCuenta();
        }
        actualizarIndicadorBotonSaldo();
        if (typeof Swal !== 'undefined') {
            Swal.fire({
                icon: 'success',
                title: accion === 'ACTIVAR_ESPERA'
                    ? 'Espera de liberación activada'
                    : (accion === 'EXCEPCION_DIRECCION' ? 'Pedido autorizado en Cta. Cte.' : 'Espera quitada'),
                text: accion === 'ACTIVAR_ESPERA'
                    ? 'Se frenó el paso a Armar_Pedido y se incluyó el bloque de opciones en el documento.'
                    : 'Estado actualizado correctamente.',
                timer: 2200,
                showConfirmButton: false
            });
        }
    } catch (err) {
        if (typeof Swal !== 'undefined') {
            Swal.fire({ icon: 'error', title: 'No se pudo actualizar', text: err.message });
        } else {
            alert(err.message);
        }
    }
};

/**
 * Renderiza el bloque integrado #estado-cuenta-section usando el Helper SSOT.
 */
function renderizarEstadoCuenta() {
    const sec = document.getElementById('estado-cuenta-section');
    const helper = window.PresupuestoEstadoCuentaHelper;
    if (!sec || !helper) return;

    const ec = extrasData?.estado_cuenta || null;
    const isSoloLista = Boolean(document.getElementById('chk-solo-lista')?.checked);
    if (!ec || !ec.tiene_cuenta || isSoloLista || vistaActual === 'nodo_vecino_b2c' || vistaActual === 'consolidado_nodo') {
        sec.innerHTML = '';
        sec.style.display = 'none';
        return;
    }

    const totalBase = (Number.isFinite(ultimoTotalFinalCalculado) && ultimoTotalFinalCalculado > 0)
        ? ultimoTotalFinalCalculado
        : (parseFloat(ec.total_presupuesto_calculado) || 0);
    const proy = helper.calcularProyeccionEstadoCuenta(ec, totalBase);

    sec.className = `estado-cuenta-section ec-tono-${escapeHtml(proy.tono || 'neutro')}`;

    // Nivel 1: Conclusión inmediata (qué pasa con este pedido y si debe abonar algo hoy)
    const conclusionHtml = proy.conclusion ? `
        <div class="ec-conclusion ec-conc-${escapeHtml(proy.conclusion.tono || proy.tono || 'neutro')}">
            <span class="ec-conc-icon">${escapeHtml(proy.conclusion.icono || '•')}</span>
            <div class="ec-conc-body">
                <div class="ec-conc-titulo">${escapeHtml(proy.conclusion.titulo || '')}</div>
                ${proy.conclusion.detalle ? `<div class="ec-conc-detalle">${escapeHtml(proy.conclusion.detalle)}</div>` : ''}
            </div>
        </div>
    ` : '';

    // Nivel 2: Resumen numérico horizontal compacto (subordinado al TOTAL del presupuesto)
    const metricasArr = Array.isArray(proy.metricas) ? proy.metricas : [];
    const colsClass = metricasArr.length >= 3
        ? 'ec-metricas-cols-3'
        : (metricasArr.length === 2 ? 'ec-metricas-cols-2' : 'ec-metricas-cols-1');
    const metricasHtml = metricasArr.length > 0 ? `
        <div class="ec-metricas-grid ${colsClass}">
            ${metricasArr.map(m => `
                <div class="ec-metrica-card ec-metrica-${escapeHtml(m.tipo || 'principal')} ec-metrica-tono-${escapeHtml(m.tono || 'neutro')}">
                    <span class="ec-metrica-lbl">${escapeHtml(m.etiqueta || '')}</span>
                    <span class="ec-metrica-val">${escapeHtml(m.valor || '')}</span>
                    ${m.subtitulo ? `<span class="ec-metrica-sub">${escapeHtml(m.subtitulo)}</span>` : ''}
                </div>
            `).join('')}
        </div>
    ` : '';

    // Nivel 3a: Tabla de respaldo verificable (comprobantes abiertos)
    let capasHtml = '';
    if (proy.mostrarCapas && Array.isArray(ec.capas_abiertas) && ec.capas_abiertas.length > 0) {
        const capas = ec.capas_abiertas;
        const maxMostrar = 4;
        const visibles = capas.length > maxMostrar ? capas.slice(0, 3) : capas;
        const restantes = capas.length > maxMostrar ? (capas.length - 3) : 0;

        const rows = visibles.map(c => {
            const estCls = `ec-est-${escapeHtml(c.estado_tono || 'neutro')}`;
            const fechaTxt = c.fecha_etiqueta || c.fecha_entrega_corta || '-';
            return `
                <tr>
                    <td><strong>${escapeHtml(c.comprobante || 'Comprobante')}</strong></td>
                    <td class="ec-col-fecha">${escapeHtml(fechaTxt)}</td>
                    <td class="text-right ec-col-importe">${escapeHtml(helper.formatMontoAR(c.capital_pendiente))}</td>
                    <td class="text-right ${estCls}">${escapeHtml(c.estado_texto || 'En cuenta corriente')}</td>
                </tr>
            `;
        }).join('');

        const moreRow = restantes > 0
            ? `<tr><td colspan="4" class="ec-capas-more">y ${restantes} ${restantes === 1 ? 'comprobante pendiente más' : 'comprobantes pendientes más'}.</td></tr>`
            : '';

        const comNote = proy.mostrarComodines
            ? `<div class="ec-comodines-note">Comodines de cortesía ${escapeHtml(String(ec.comodines.anio || ''))}: ${ec.comodines.disponibles} de ${ec.comodines.cupo_anual} disponibles · Los importes con financiación se actualizan por día.</div>`
            : '';

        capasHtml = `
            <div class="ec-capas-wrap">
                <table class="ec-capas-table">
                    <thead>
                        <tr>
                            <th>Comprobante</th>
                            <th>Fecha</th>
                            <th class="text-right">Importe</th>
                            <th class="text-right">Situación</th>
                        </tr>
                    </thead>
                    <tbody>${rows}${moreRow}</tbody>
                </table>
                ${comNote}
            </div>
        `;
    }

    // Nivel 3b: Franja opcional de ahorro por Pago Anticipado (SOLO cuando califica fuera de corte)
    let beneficioOpcHtml = '';
    if (proy.beneficioAnticipadoOpcional) {
        const bo = proy.beneficioAnticipadoOpcional;
        beneficioOpcHtml = `
            <div class="ec-beneficio-opcional">
                <span class="ec-ben-badge">${escapeHtml(bo.badge)}</span>
                <span class="ec-ben-texto">
                    <strong>Opción con ahorro (opcional):</strong> si preferís abonar este pedido por anticipado, accedés al <strong>${escapeHtml(bo.badge)}</strong>
                    (<strong>${escapeHtml(bo.totalConDescuentoTexto)}</strong> en lugar de <span class="ec-ben-tachado">${escapeHtml(bo.totalNormalTexto)}</span> — ahorrás <strong>${escapeHtml(bo.ahorroTexto)}</strong>).
                </span>
            </div>
        `;
    }

    // Nivel 3c: Bloque de opciones en corte por Doble Candado
    let liberacionHtml = '';
    if (proy.liberacion && proy.liberacion.mostrarEnCliente && Array.isArray(proy.liberacion.opciones) && proy.liberacion.opciones.length > 0) {
        const lib = proy.liberacion;
        const cardsHtml = lib.opciones.map(op => `
            <div class="ec-opcion-card ${op.destacada ? 'ec-opcion-destacada' : ''} ${op.badge ? 'ec-opcion-con-off' : ''}">
                <div class="ec-opcion-head">
                    <span class="ec-opcion-lbl">Opción ${op.orden} · ${escapeHtml(op.titulo)}${op.badge ? `<span class="ec-opcion-badge-off">${escapeHtml(op.badge)}</span>` : ''}</span>
                    <span class="ec-opcion-monto-wrap">
                        ${op.montoTachadoTexto ? `<span class="ec-opcion-tachado">${escapeHtml(op.montoTachadoTexto)}</span>` : ''}
                        <span class="ec-opcion-monto">${escapeHtml(op.montoTexto)}</span>
                    </span>
                </div>
                <div class="ec-opcion-det">${escapeHtml(op.detalle)}</div>
            </div>
        `).join('');
        liberacionHtml = `
            <div class="ec-liberacion-wrap">
                <div class="ec-cupo-fundamentals">${escapeHtml(lib.fundamentalsTexto)}</div>
                <div class="ec-opciones-titulo">Elegí cómo confirmar la entrega de este pedido</div>
                <div class="ec-opciones-grid">${cardsHtml}</div>
                <div class="ec-opciones-pie">${escapeHtml(lib.pieTexto)}</div>
            </div>
        `;
    }

    sec.innerHTML = `
        <div class="ec-header">
            <span class="ec-title">Estado de Cuenta Corriente <span class="ec-title-date">· Al ${escapeHtml(proy.fechaCorteAR)}</span></span>
            <span class="ec-badge ec-badge-${escapeHtml(proy.tono || 'neutro')}">${escapeHtml(proy.badgeTexto)}</span>
        </div>
        ${conclusionHtml}
        ${metricasHtml}
        ${capasHtml}
        ${beneficioOpcHtml}
        ${liberacionHtml}
    `;
}
window.renderizarEstadoCuenta = renderizarEstadoCuenta;

/**
 * Renderiza el Anexo Ejecutivo Opcional (Hoja 2 A4) "Fundamentos del Cupo Operativo".
 */
function renderizarFundamentosCupo() {
    const sec = document.getElementById('fundamentos-cupo-anexo');
    const helper = window.PresupuestoEstadoCuentaHelper;
    if (!sec || !helper || typeof helper.construirDatosAnexoFundamentosCupo !== 'function') return;

    const ec = extrasData?.estado_cuenta || null;
    const isSoloLista = Boolean(document.getElementById('chk-solo-lista')?.checked);
    if (!ec || !ec.tiene_cuenta || isSoloLista || vistaActual === 'nodo_vecino_b2c' || vistaActual === 'consolidado_nodo') {
        sec.innerHTML = '';
        sec.style.display = 'none';
        return;
    }

    const totalBase = (Number.isFinite(ultimoTotalFinalCalculado) && ultimoTotalFinalCalculado > 0)
        ? ultimoTotalFinalCalculado
        : (parseFloat(ec.total_presupuesto_calculado) || 0);
    const proy = helper.calcularProyeccionEstadoCuenta(ec, totalBase);
    const datos = helper.construirDatosAnexoFundamentosCupo(ec, proy);
    if (!datos || !datos.disponible) {
        sec.innerHTML = '';
        sec.style.display = 'none';
        return;
    }

    const reglasHtml = datos.reglas.map(r => `
        <div class="fc-regla-pill">
            <strong>${escapeHtml(r.titulo)}</strong>
            <span>${escapeHtml(r.sub)}</span>
        </div>
    `).join('');

    let calculoHtml = '';
    if (datos.origen === 'AUTOMATICO') {
        const rowsMeses = (datos.calculo.desgloseMensual || []).map(m => `
            <tr>
                <td>${escapeHtml(m.mesLabel)}</td>
                <td class="text-right">${m.cantComprobantes}</td>
                <td class="text-right">${escapeHtml(m.totalMesFmt)}</td>
            </tr>
        `).join('');
        calculoHtml = `
            <div class="fc-section-title">Cálculo de su cupo (${escapeHtml(datos.calculo.periodoTexto)})</div>
            <table class="fc-table">
                <thead>
                    <tr>
                        <th>Mes</th>
                        <th class="text-right">Comprobantes</th>
                        <th class="text-right">Total compras</th>
                    </tr>
                </thead>
                <tbody>
                    ${rowsMeses || '<tr><td colspan="3">Sin comprobantes en el período.</td></tr>'}
                    <tr class="fc-total-row">
                        <td>Total período considerado</td>
                        <td class="text-right">${datos.calculo.cantComprobantes}</td>
                        <td class="text-right">${escapeHtml(datos.calculo.totalDebitos180dFmt)}</td>
                    </tr>
                </tbody>
            </table>
            <div class="fc-formula-box">
                <strong>Fórmula aplicada:</strong> ${escapeHtml(datos.calculo.formulaTexto || '')}
            </div>
        `;
    } else if (datos.origen === 'MANUAL') {
        calculoHtml = `
            <div class="fc-section-title">Modalidad de cupo de su cuenta</div>
            <div class="fc-info-box">${escapeHtml(datos.calculo.explicacionManual)}</div>
        `;
    } else {
        calculoHtml = `
            <div class="fc-section-title">Modalidad de cupo de su cuenta</div>
            <div class="fc-info-box">${escapeHtml(datos.calculo.explicacionPiso)}</div>
        `;
    }

    const est = datos.estadoHoy;
    const estadoResumenDer = est.excesoFmt
        ? `Excede cupo por ${est.excesoFmt}`
        : (est.disponibleFmt ? `Margen disponible: ${est.disponibleFmt}` : 'En el límite del cupo');
    const estadoAntig = est.montoVencido30dFmt
        ? `Comprobantes > ${est.diasCorte}d: ${est.montoVencido30dFmt}`
        : (est.maxDiasSignificativo > 0 ? `Antigüedad máx.: ${est.maxDiasSignificativo}d (límite ${est.diasCorte}d)` : 'Sin comprobantes vencidos');

    const opcionesMiniHtml = (est.opciones || []).length > 0
        ? `
            <div class="fc-opciones-list">
                ${est.opciones.map(op => `
                    <div class="fc-opcion-mini ${op.badge ? 'fc-mini-off' : ''}">
                        <div class="fc-opcion-mini-head">
                            <strong>Opción ${op.orden} · ${escapeHtml(op.titulo)}${op.badge ? ` <span class="ec-opcion-badge-off">${escapeHtml(op.badge)}</span>` : ''}</strong>
                            <span class="fc-opcion-mini-monto">${escapeHtml(op.montoTexto)}</span>
                        </div>
                        <p>${escapeHtml(op.detalle)}</p>
                    </div>
                `).join('')}
            </div>
        `
        : '';

    sec.innerHTML = `
        <div class="fc-header">
            <div class="fc-header-left">
                <img src="../img/logo_LAMDA_grande.png" class="fc-logo" alt="LAMDA" onerror="this.src='../img/isotipo_L_LAMDA.png'">
                <div class="fc-title-group">
                    <h2>Fundamentos del Cupo Operativo</h2>
                    <p>Criterio general transparente aplicado a su cuenta corriente</p>
                </div>
            </div>
            <div class="fc-header-right">
                <div><strong>Fecha:</strong> ${escapeHtml(datos.fechaCorteAR)}</div>
                ${datos.presupuestoId ? `<div><strong>Referencia:</strong> Presupuesto N° ${escapeHtml(String(datos.presupuestoId))}</div>` : ''}
                <div>ALIAS: LAMDA.SER.MARTIN</div>
            </div>
        </div>

        <div class="fc-cupo-hero">
            <div class="fc-cliente-info">
                <strong>${escapeHtml(datos.clienteNombre)}</strong>
                <div class="fc-cliente-meta">
                    Código: ${escapeHtml(datos.clienteCodigo)}${datos.clienteCuit ? ` · CUIT: ${escapeHtml(datos.clienteCuit)}` : ''}
                </div>
            </div>
            <div class="fc-cupo-valor-box">
                <span class="fc-cupo-valor-lbl">Cupo vigente</span>
                <span class="fc-cupo-valor-num">${escapeHtml(datos.cupoVigenteFmt)}</span>
                <span class="fc-cupo-valor-sub">${escapeHtml(datos.origenLabel)}</span>
            </div>
        </div>

        <div class="fc-section-title">Regla general de Cuenta Corriente</div>
        <div class="fc-reglas-grid">${reglasHtml}</div>

        ${calculoHtml}

        <div class="fc-section-title">Estado actual frente a su cupo</div>
        <div class="fc-uso-card">
            <div class="fc-uso-metrics">
                <div>
                    <span class="fc-uso-metric-lbl">Saldo actual en cuenta</span>
                    <span class="fc-uso-metric-val">${escapeHtml(est.saldoActualFmt)}</span>
                </div>
                <div>
                    <span class="fc-uso-metric-lbl">${est.sumaPresupuesto ? 'Este presupuesto' : 'Situación de este doc.'}</span>
                    <span class="fc-uso-metric-val">${est.sumaPresupuesto ? escapeHtml(est.montoPedidoFmt) : 'Sin suma'}</span>
                </div>
                <div>
                    <span class="fc-uso-metric-lbl">Proyectado vs. cupo</span>
                    <span class="fc-uso-metric-val">${escapeHtml(est.saldoProyectadoFmt)} (${String(est.porcentajeUso).replace('.', ',')}%)</span>
                </div>
            </div>
            <div class="fc-progress-track">
                <div class="fc-progress-fill ${est.enCorte ? 'fc-fill-corte' : ''}" style="width: ${est.porcentajeBarra}%;"></div>
            </div>
            <div class="fc-progress-caption">
                <span>${escapeHtml(estadoResumenDer)}</span>
                <span>${escapeHtml(estadoAntig)}</span>
            </div>
            ${opcionesMiniHtml}
        </div>

        <div class="fc-pie">
            <span>${escapeHtml(datos.notaPie)}</span>
            <span>Banco Galicia · Alias: <strong>LAMDA.SER.MARTIN</strong></span>
        </div>
    `;
}
window.renderizarFundamentosCupo = renderizarFundamentosCupo;

/**
 * Alternar visibilidad del Anexo Ejecutivo opcional "Fundamentos Cupo" (Hoja 2 A4).
 * Solo disponible cuando Estado de Cuenta está activo.
 */
window.toggleFundamentosCupo = function(forceState) {
    const chk = document.getElementById('chk-fundamentos');
    const btn = document.getElementById('btn-toggle-fundamentos');
    const badge = document.getElementById('badge-fundamentos-status');
    const sec = document.getElementById('fundamentos-cupo-anexo');
    if (!chk || !sec) return;

    const saldoOn = Boolean(document.getElementById('chk-saldo')?.checked);
    const newState = saldoOn && ((typeof forceState === 'boolean') ? forceState : !chk.checked);

    if (newState) {
        chk.checked = true;
        renderizarFundamentosCupo();
        sec.style.display = 'block';
        if (btn) btn.classList.add('active-fundamentos');
        if (badge) badge.textContent = 'ON ✓';
    } else {
        chk.checked = false;
        sec.style.display = 'none';
        if (btn) btn.classList.remove('active-fundamentos');
        if (badge) badge.textContent = 'OFF';
    }
};

/**
 * Alternar visibilidad del bloque integrado Estado de Cuenta y Proyección.
 */
window.toggleEstadoCuenta = function(forceState) {
    const chk = document.getElementById('chk-saldo');
    const btn = document.getElementById('btn-toggle-saldo');
    const badge = document.getElementById('badge-saldo-status');
    const sec = document.getElementById('estado-cuenta-section');
    const btnFund = document.getElementById('btn-toggle-fundamentos');
    if (!chk || !sec) return;

    const newState = (typeof forceState === 'boolean') ? forceState : !chk.checked;

    if (newState) {
        if (vistaActual === 'nodo_vecino_b2c' || vistaActual === 'consolidado_nodo') {
            chk.checked = false;
            sec.style.display = 'none';
            if (btnFund) btnFund.style.display = 'none';
            return;
        }
        if (document.getElementById('chk-solo-lista')?.checked) {
            chk.checked = false;
            sec.style.display = 'none';
            if (btnFund) btnFund.style.display = 'none';
            if (typeof forceState !== 'boolean' && typeof Swal !== 'undefined') {
                Swal.fire({
                    icon: 'info',
                    title: 'Consulta de Precios activa',
                    text: 'Desactivá "Ocultar totales" para incluir el Estado de Cuenta y la proyección.',
                    timer: 2600,
                    showConfirmButton: false
                });
            }
            return;
        }
        if (!extrasData?.estado_cuenta?.tiene_cuenta) {
            chk.checked = false;
            sec.style.display = 'none';
            if (btnFund) btnFund.style.display = 'none';
            if (typeof forceState !== 'boolean' && typeof Swal !== 'undefined') {
                Swal.fire({
                    icon: 'info',
                    title: 'Sin Cuenta Corriente',
                    text: 'Este cliente no posee una cuenta corriente activa para proyectar saldo.',
                    timer: 2600,
                    showConfirmButton: false
                });
            }
            return;
        }
        chk.checked = true;
        renderizarEstadoCuenta();
        sec.style.display = 'block';
        if (btn) btn.classList.add('active-saldo');
        if (badge) badge.textContent = 'ON ✓';
        if (btnFund) btnFund.style.display = '';
    } else {
        chk.checked = false;
        sec.style.display = 'none';
        if (btn) btn.classList.remove('active-saldo');
        if (badge) badge.textContent = 'OFF';
        if (btnFund) btnFund.style.display = 'none';
        if (typeof window.toggleFundamentosCupo === 'function') {
            window.toggleFundamentosCupo(false);
        }
    }
    console.log(`📊 [UI] Estado de Cuenta: ${newState ? 'Activado' : 'Desactivado'}`);
};

/**
 * Renderiza el listado visual de promociones y ofertas en el contenedor del documento
 * Incluye tanto ofertas dinámicas de productos como la Bonificación Comercial por Volumen (Escalas de Pedidos).
 */
function renderizarContenidoPromos(promos, politicaComercial, totales = {}) {
    const container = document.getElementById('promos-container-body');
    if (!container) return;

    // Normalizar argumentos si se llama desde re-renderizados internos
    if (!politicaComercial && extrasData?.politica_comercial) {
        politicaComercial = extrasData.politica_comercial;
    }
    if (!promos && extrasData?.promos) {
        promos = extrasData.promos;
    }
    if ((!totales || !totales.neto_total) && presupuestoData?.totales) {
        totales = presupuestoData.totales;
    }

    const helperPol = (typeof window !== 'undefined' && window.PoliticaComercialTextoHelper) ? window.PoliticaComercialTextoHelper : null;
    const modoIvaPrint = formatoActual === 'IVA_DISCRIMINADO' ? 'sin_iva' : 'con_iva';
    const tienePromos = Array.isArray(promos) && promos.length > 0;
    const polActivaReal = helperPol
        ? helperPol.tienePoliticaVolumenActiva(politicaComercial)
        : Boolean(politicaComercial && politicaComercial.tramos && politicaComercial.tramos.length > 0 && politicaComercial.excepcion?.tipo_excepcion !== 'EXCLUIDO');
    const tienePolitica = polActivaReal;

    if (!tienePromos && !tienePolitica) {
        container.innerHTML = `
            <div style="font-size: 0.85em; color: #78350f; font-style: italic; background: rgba(254, 243, 199, 0.5); padding: 8px 12px; border-radius: 4px;">
                Actualmente no se registran ofertas o promociones especiales vigentes para este cliente.
            </div>
        `;
        return;
    }

    let html = '';

    // 1. Renderizar Promociones Dinámicas de Artículos (si existen)
    if (tienePromos) {
        promos.forEach(p => {
            const badgeDesc = p.tipo_beneficio === 'PORCENTAJE'
                ? `${parseFloat(p.descuento_porcentaje)}% OFF`
                : (p.precio_fijo_oferta ? `$${parseFloat(p.precio_fijo_oferta).toLocaleString('es-AR')} Fijo` : 'Oferta Especial');

            let artsHtml = '';
            if (p.articulos && p.articulos.length > 0) {
                artsHtml = `<div style="margin-top: 6px; font-size: 0.8em; color: #451a03; display: flex; flex-wrap: wrap; gap: 6px;">`;
                p.articulos.forEach(a => {
                    artsHtml += `<span style="background: white; border: 1px solid #fde68a; padding: 2px 8px; border-radius: 12px; font-weight: 600;">🏷️ ${escapeHtml(a.descripcion || a.articulo_numero)}</span>`;
                });
                artsHtml += `</div>`;
            }

            // Limpiar descripción de menciones operativas internas (kilos, bolsones, etc.) y de lanzamiento
            let descLimpia = (p.descripcion || '').trim();
            descLimpia = descLimpia.replace(/de lanzamiento\s*/gi, '');
            descLimpia = descLimpia.replace(/hasta agotar\s+\d+[\s\w(),.]*$/i, 'hasta agotar stock.').trim();
            descLimpia = descLimpia.replace(/\s+/g, ' ');
            if (descLimpia && !descLimpia.endsWith('.')) descLimpia += '.';

            // Formateo fiel de fecha límite (sin desfase horario)
            let fechaFmt = '';
            if (p.fecha_fin) {
                try {
                    if (typeof p.fecha_fin === 'string' && p.fecha_fin.includes('T')) {
                        fechaFmt = p.fecha_fin.split('T')[0].split('-').reverse().join('/');
                    } else {
                        const f = new Date(p.fecha_fin);
                        fechaFmt = `${String(f.getUTCDate()).padStart(2, '0')}/${String(f.getUTCMonth() + 1).padStart(2, '0')}/${f.getUTCFullYear()}`;
                    }
                } catch(e) {}
            }

            let vigencia = '⏳ Condición: <strong>Hasta agotar stock</strong>';
            if (fechaFmt) {
                vigencia = `📅 Válido hasta el: <strong>${fechaFmt}</strong> (o hasta agotar stock)`;
            }

            html += `
                <div style="background: white; border: 1px solid #fde68a; border-radius: 6px; padding: 10px 14px; box-shadow: 0 1px 2px rgba(245, 158, 11, 0.08);">
                    <div style="display: flex; justify-content: space-between; align-items: flex-start; gap: 8px;">
                        <div>
                            <strong style="color: #92400e; font-size: 0.94em; text-transform: uppercase; letter-spacing: 0.3px;">${escapeHtml(p.titulo)}</strong>
                            ${descLimpia ? `<p style="font-size: 0.84em; color: #78350f; margin: 3px 0 0 0; line-height: 1.35;">${escapeHtml(descLimpia)}</p>` : ''}
                        </div>
                        <span style="background: linear-gradient(135deg, #f59e0b, #ef4444); color: white; padding: 3px 9px; border-radius: 12px; font-size: 0.78em; font-weight: 800; white-space: nowrap; box-shadow: 0 1px 3px rgba(239, 68, 68, 0.25);">
                            ${badgeDesc}
                        </span>
                    </div>
                    ${artsHtml}
                    
                    <div style="font-size: 0.76em; color: #b45309; margin-top: 8px; border-top: 1px dashed #fef3c7; padding-top: 6px;">
                        ${vigencia}
                    </div>

                    <!-- Letra chica y blindaje comercial -->
                    <div style="margin-top: 6px; padding: 6px 10px; background: #fffdf5; border: 1px dashed #fde68a; border-radius: 4px; font-size: 0.74em; color: #78350f;">
                        <strong style="color: #92400e; display: inline-flex; align-items: center; gap: 4px;">
                            <span>ℹ️</span> Condiciones comerciales:
                        </strong>
                        <div style="margin-top: 3px; line-height: 1.35; color: #854d0e;">
                            • <strong>No acumulable:</strong> ${tienePolitica && helperPol ? escapeHtml(helperPol.formatearLeyendaComercial(politicaComercial, { modoIva: modoIvaPrint, formato: 'pdf_corto', incluirCondiciones: false })) + ' — no acumulable con ofertas.' : 'No acumulable con otras bonificaciones comerciales por volumen.'}<br>
                            • <strong>Cuenta al día:</strong> Beneficio comercial aplicable con cuenta al día (saldo $0) o mediante Pago Anticipado del pedido.
                        </div>
                    </div>
                </div>
            `;
        });
    }

    // 2. Renderizar Política Comercial General por Volumen (Escala de Pedidos)
    if (tienePolitica) {
        const pol = politicaComercial;
        const listaNombre = pol.lista_nombre || 'General';
        const tramosOrdenados = [...pol.tramos].sort((a, b) => parseFloat(a.monto_minimo) - parseFloat(b.monto_minimo));
        const primerTramo = tramosOrdenados[0];
        const montoMinimo = parseFloat(primerTramo.monto_minimo) || 0;
        const pctDesc = parseFloat(primerTramo.descuento_porcentaje) || 0;
        const aplicaSobre = String(pol.aplica_sobre || 'NETO').toUpperCase();

        // Subtotal actual según base de evaluación
        const subtotalNetoActual = (totales && totales.neto_total) ? parseFloat(totales.neto_total) : 0;
        const subtotalBrutoActual = (totales && (totales.final_total || totales.total_bruto)) ? parseFloat(totales.final_total || totales.total_bruto) : subtotalNetoActual;
        const subtotalEval = aplicaSobre === 'BRUTO' ? subtotalBrutoActual : subtotalNetoActual;
        const calificaPorMonto = subtotalEval >= montoMinimo;
        const montoMinFmt = helperPol ? helperPol.formatearMonedaEntera(montoMinimo) : `$${montoMinimo.toLocaleString('es-AR')}`;
        const subtotalNetoFmt = helperPol ? helperPol.formatearMonedaDec(subtotalNetoActual) : `$${subtotalNetoActual.toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

        const exigeSaldoCero = pol.exige_saldo_cero !== false;
        const tolRaw = parseFloat(pol.tolerancia_saldo);
        const toleranciaSaldo = Number.isFinite(tolRaw) ? tolRaw : 500.00;
        const saldoCC = parseFloat(pol.saldo_cuenta_corriente) || 0;
        const bloqueadoPorSaldo = exigeSaldoCero && (saldoCC > toleranciaSaldo);
        const saldoFmt = Math.abs(saldoCC).toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

        const leyendaHtml = helperPol
            ? helperPol.formatearLeyendaComercial(pol, { modoIva: modoIvaPrint, formato: 'html_banner', incluirCondiciones: false })
            : `Los pedidos que superen <strong>${montoMinFmt} netos</strong> acceden al <strong>${pctDesc}% OFF</strong>.`;

        let estadoCalificacionHtml = '';
        if (subtotalEval > 0) {
            if (bloqueadoPorSaldo) {
                estadoCalificacionHtml = calificaPorMonto
                    ? `
                    <div style="background: #f0fdf4; border: 1px solid #bbf7d0; border-radius: 4px; padding: 5px 8px; margin-top: 6px; font-size: 0.76em; color: #166534; display: flex; align-items: center; justify-content: space-between; gap: 8px;">
                        <span>✨ <strong>Disponible con Pago Anticipado:</strong> Este pedido supera ${montoMinFmt} netos — abonándolo por anticipado accedés al <strong>${pctDesc}% OFF</strong> aun con saldo en cuenta corriente.</span>
                        <span style="font-weight: 700; color: #15803d; background: white; padding: 1px 6px; border-radius: 10px; border: 1px solid #86efac; white-space: nowrap;">${pctDesc}% ANTICIPADO</span>
                    </div>
                    `
                    : `
                    <div style="background: #eff6ff; border: 1px solid #bfdbfe; border-radius: 4px; padding: 5px 8px; margin-top: 6px; font-size: 0.76em; color: #1e40af; display: flex; align-items: center; justify-content: space-between; gap: 8px;">
                        <span>ℹ️ <strong>Con saldo en cuenta corriente (${saldoFmt}):</strong> El <strong>${pctDesc}% OFF</strong> se habilita superando ${montoMinFmt} netos mediante <strong>Pago Anticipado</strong> o al regularizar la cuenta.</span>
                        <span style="font-weight: 700; color: #1d4ed8; background: white; padding: 1px 6px; border-radius: 10px; border: 1px solid #93c5fd; white-space: nowrap;">PAGO ANTICIPADO</span>
                    </div>
                    `;
            } else if (calificaPorMonto) {
                const etiquetaMeta = aplicaSobre === 'BRUTO' ? `${montoMinFmt} finales` : `${montoMinFmt} netos`;
                estadoCalificacionHtml = `
                    <div style="background: #f0fdf4; border: 1px solid #bbf7d0; border-radius: 4px; padding: 5px 8px; margin-top: 6px; font-size: 0.76em; color: #166534; display: flex; align-items: center; justify-content: space-between;">
                        <span>✅ <strong>¡Este pedido califica para la bonificación!</strong> (Subtotal neto: ${subtotalNetoFmt} ≥ ${etiquetaMeta}) — Cuenta al día</span>
                        <span style="font-weight: 700; color: #15803d; background: white; padding: 1px 6px; border-radius: 10px; border: 1px solid #86efac;">${pctDesc}% APLICADO</span>
                    </div>
                `;
            } else {
                const restante = Math.max(0, montoMinimo - subtotalEval);
                const avance = helperPol
                    ? helperPol.formatearAvanceVolumen({
                        subtotalNeto: subtotalNetoActual,
                        subtotalBruto: subtotalBrutoActual,
                        faltaParaProximo: restante,
                        montoMinimo,
                        proximoPorcentaje: pctDesc,
                        aplicaSobre,
                        modoVistaIva: modoIvaPrint
                    })
                    : null;
                const faltaTexto = avance
                    ? (aplicaSobre === 'BRUTO'
                        ? `Faltan ${avance.faltaNetoFmt} finales`
                        : (modoIvaPrint === 'con_iva'
                            ? `Faltan ${avance.faltaNetoFmt} netos (~${avance.faltaFinalRefFmt} final c/IVA 21%)`
                            : `Faltan ${avance.faltaNetoFmt} netos`))
                    : `Superando ${montoMinFmt} netos`;
                const metaTag = aplicaSobre === 'BRUTO' ? `${montoMinFmt} c/IVA` : `${montoMinFmt} netos`;
                estadoCalificacionHtml = `
                    <div style="background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 4px; padding: 5px 8px; margin-top: 6px; font-size: 0.76em; color: #475569; display: flex; align-items: center; justify-content: space-between;">
                        <span>💡 <em>Subtotal neto actual: ${subtotalNetoFmt}</em> — ${faltaTexto} para acceder automáticamente al <strong>${pctDesc}% OFF</strong></span>
                        <span style="font-weight: 600; color: #64748b; font-size: 0.9em;">Meta ${metaTag}</span>
                    </div>
                `;
            }
        }

        html += `
            <div style="background: white; border: 1px solid #bfdbfe; border-left: 4px solid #2563eb; border-radius: 6px; padding: 10px 14px; box-shadow: 0 1px 2px rgba(37, 99, 235, 0.08);">
                <div style="display: flex; justify-content: space-between; align-items: flex-start; gap: 8px;">
                    <div>
                        <div style="display: flex; align-items: center; gap: 6px;">
                            <strong style="color: #1e40af; font-size: 0.94em; text-transform: uppercase; letter-spacing: 0.3px;">
                                Bonificación Comercial por Volumen (Lista ${escapeHtml(listaNombre)})
                            </strong>
                        </div>
                        <p style="font-size: 0.84em; color: #1e3a8a; margin: 3px 0 0 0; line-height: 1.35;">
                            Escala comercial automática: ${leyendaHtml}
                        </p>
                    </div>
                    <span style="background: linear-gradient(135deg, #2563eb, #1d4ed8); color: white; padding: 3px 10px; border-radius: 12px; font-size: 0.78em; font-weight: 800; white-space: nowrap; box-shadow: 0 1px 3px rgba(37, 99, 235, 0.25);">
                        ${pctDesc}% OFF
                    </span>
                </div>

                ${estadoCalificacionHtml}

                <!-- Condiciones comerciales obligatorias -->
                <div style="margin-top: 6px; padding: 6px 10px; background: #f8fafc; border: 1px dashed #cbd5e1; border-radius: 4px; font-size: 0.74em; color: #334155;">
                    <strong style="color: #0f172a; display: inline-flex; align-items: center; gap: 4px;">
                        <span>ℹ️</span> Condiciones comerciales:
                    </strong>
                    <div style="margin-top: 3px; line-height: 1.35; color: #475569;">
                        • <strong>Condición de aplicación:</strong> ${exigeSaldoCero ? `Aplica en Cuenta Corriente con saldo al día (tolerancia hasta $${toleranciaSaldo.toLocaleString('es-AR')}), o mediante <strong>Pago Anticipado</strong> del pedido aun con saldo en cuenta corriente. Estado actual: ${bloqueadoPorSaldo ? `<strong style="color: #1d4ed8;">Saldo abierto de $${saldoFmt}</strong> (habilitado vía Pago Anticipado)` : `<strong style="color: #166534;">Al día ($${saldoCC <= 0 ? '0,00' : saldoFmt})</strong> (habilitado)`}.` : 'No condicionada a saldo de cuenta corriente.'}<br>
                        • <strong>No acumulable:</strong> ${pol.no_acumulable !== false ? 'Aplica sobre los artículos a precio regular de lista; no duplica bonificación sobre productos con ofertas especiales vigentes.' : 'Acumulable con otras promociones activas.'}
                    </div>
                </div>
            </div>
        `;
    }

    container.innerHTML = html;

    // Actualizar texto de Ventana 4 (Política de Intereses) según tenga o no política de volumen activa
    actualizarVentana4Beneficios(tienePolitica ? politicaComercial : null);
}

function actualizarVentana4Beneficios(politicaComercial) {
    const spanV4 = document.getElementById('ventana4-beneficios-texto');
    if (!spanV4) return;
    const helperPol = (typeof window !== 'undefined' && window.PoliticaComercialTextoHelper) ? window.PoliticaComercialTextoHelper : null;
    const modoIvaPrint = formatoActual === 'IVA_DISCRIMINADO' ? 'sin_iva' : 'con_iva';
    if (helperPol && helperPol.tienePoliticaVolumenActiva(politicaComercial)) {
        const leyenda = helperPol.formatearLeyendaComercial(politicaComercial, {
            modoIva: modoIvaPrint,
            formato: 'whatsapp_corto',
            incluirCondiciones: false
        });
        spanV4.innerHTML = `Al volver el saldo a <strong>$0,00 (Cuenta al Día)</strong> se reactivan las ofertas vigentes y la bonificación por volumen (${escapeHtml(leyenda)}).`;
    } else {
        spanV4.innerHTML = `Al volver el saldo a <strong>$0,00 (Cuenta al Día)</strong> se reactivan las condiciones comerciales y ofertas vigentes de su lista.`;
    }
}

/**
 * Actualiza la información dinámica de política de financiación (4 etapas + eCheq)
 */
function actualizarInfoPoliticaIntereses(politica) {
    if (!politica) return;
    const tasaNum = Number(politica.tasa_servicio_financiero || politica.tasa_tem || 3);
    const tasaStr = Number.isFinite(tasaNum) ? (tasaNum % 1 === 0 ? tasaNum.toFixed(0) : tasaNum.toFixed(1).replace('.', ',')) : '3';
    const tasaDiariaStr = (tasaNum / 30).toLocaleString('es-AR', { minimumFractionDigits: 1, maximumFractionDigits: 2 });

    const descEl = document.getElementById('intereses-tasa-descripcion');
    if (descEl) {
        descEl.innerHTML = `Cuenta siempre habilitada con tasa de <strong>${tasaStr}% mensual + IVA</strong> (${tasaDiariaStr}%/día desde el Día 1 s/ saldo pendiente).`;
    }
    const tasaPill = document.getElementById('intereses-tasa-pill');
    if (tasaPill) {
        tasaPill.textContent = `${tasaStr}% mens. + IVA`;
    }

    const cupo = parseInt(politica.cupo_cortesias_anual, 10) || 3;
    const comPill = document.getElementById('intereses-comodines-pill');
    if (comPill) {
        comPill.textContent = `${cupo}/año · $ 0,00`;
    }
    const comEl = document.getElementById('intereses-comodines-descripcion');
    if (comEl) {
        const mostrarPersonal = Boolean(politica.mostrar_comodines_personales && !politica.es_modo_sombra && politica.habilitado !== false);
        const disp = politica.cortesias_disponibles_anio != null
            ? parseInt(politica.cortesias_disponibles_anio, 10)
            : (politica.cortesias_restantes_anio != null ? parseInt(politica.cortesias_restantes_anio, 10) : cupo);
        const anioLabel = politica.anio_comodines ? ` ${escapeHtml(String(politica.anio_comodines))}` : '';
        const dispExtra = mostrarPersonal
            ? ` Disponibles${anioLabel}: <strong>${disp} de ${cupo}</strong>.`
            : '';
        comEl.innerHTML = `Hasta <strong>${cupo} comodines por año calendario</strong> para extender pagos hasta el día 14 corrido a costo <strong>$ 0,00</strong>.${dispExtra}`;
    }
}

/**
 * Normalizar texto para nombre de archivo (eliminar caracteres inválidos de Windows)
 */
function normalizarNombreArchivo(texto) {
    if (!texto) return 'Sin-Datos';

    // Convertir a string y eliminar espacios al inicio/final
    let normalizado = String(texto).trim();

    // Reemplazar caracteres inválidos en Windows: / \ : * ? " < > |
    normalizado = normalizado.replace(/[\/\\:*?"<>|]/g, '-');

    // Reemplazar múltiples espacios o guiones consecutivos por uno solo
    normalizado = normalizado.replace(/\s+/g, ' ').replace(/-+/g, '-');

    // Eliminar espacios y reemplazar por guiones
    normalizado = normalizado.replace(/\s/g, '-');

    // Limitar longitud para evitar nombres muy largos
    if (normalizado.length > 50) {
        normalizado = normalizado.substring(0, 50);
    }

    return normalizado;
}

/**
 * Normalizar fecha para nombre de archivo (formato YYYY-MM-DD)
 */
function normalizarFechaArchivo(fechaString) {
    if (!fechaString) return 'Sin-Fecha';

    try {
        // Si ya está en formato YYYY-MM-DD, usarlo directamente
        if (typeof fechaString === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(fechaString)) {
            return fechaString;
        }

        // Convertir a Date y formatear como YYYY-MM-DD
        const fecha = new Date(fechaString);
        const year = fecha.getFullYear();
        const month = String(fecha.getMonth() + 1).padStart(2, '0');
        const day = String(fecha.getDate()).padStart(2, '0');

        return `${year}-${month}-${day}`;
    } catch (error) {
        console.error('❌ [IMPRIMIR-PRESUPUESTO] Error al normalizar fecha:', error);
        return 'Fecha-Invalida';
    }
}

/**
 * Actualizar título del documento para nombre de archivo PDF
 */
function actualizarTituloDocumento(presupuesto) {
    console.log('📝 [IMPRIMIR-PRESUPUESTO] Actualizando título del documento para nombre de archivo...');

    // Obtener datos necesarios (NUEVO FORMATO: incluye número de cliente)
    const numeroCliente = presupuesto.id_cliente || 'SIN';
    const numeroPresupuesto = presupuesto.id_presupuesto || presupuesto.id || 'SN';
    const nombreCliente = presupuesto.nombre_cliente || presupuesto.concepto || 'Sin-Cliente';
    const fechaPresupuesto = presupuesto.fecha || null;

    console.log('📊 [IMPRIMIR-PRESUPUESTO] Datos originales para nombre de archivo:');
    console.log(`   - Número de cliente: ${numeroCliente}`);
    console.log(`   - Número de presupuesto: ${numeroPresupuesto}`);
    console.log(`   - Nombre del cliente (original): "${nombreCliente}"`);
    console.log(`   - Fecha del presupuesto (original): "${fechaPresupuesto}"`);

    // Normalizar datos
    // Número de cliente: rellenar con ceros a la izquierda (3 dígitos)
    const numeroClienteNormalizado = String(numeroCliente).padStart(3, '0');
    const numeroPresupuestoNormalizado = String(numeroPresupuesto);
    const clienteNormalizado = normalizarNombreArchivo(nombreCliente);
    const fechaNormalizada = normalizarFechaArchivo(fechaPresupuesto);

    console.log('📊 [IMPRIMIR-PRESUPUESTO] Datos normalizados para nombre de archivo:');
    console.log(`   - Número de cliente (normalizado): ${numeroClienteNormalizado}`);
    console.log(`   - Número de presupuesto: ${numeroPresupuestoNormalizado}`);
    console.log(`   - Nombre del cliente (normalizado): "${clienteNormalizado}"`);
    console.log(`   - Fecha del presupuesto (normalizada): "${fechaNormalizada}"`);

    // Construir nombre de archivo con NUEVO FORMATO:
    // Número de Cliente - Presu - Nombre del Cliente - Número de Presupuesto - Fecha
    const nombreArchivo = `${numeroClienteNormalizado}-Presu-${clienteNormalizado}-${numeroPresupuestoNormalizado}-${fechaNormalizada}`;

    console.log('📄 [IMPRIMIR-PRESUPUESTO] Nombre de archivo final sugerido (NUEVO FORMATO):');
    console.log(`   "${nombreArchivo}.pdf"`);

    // Actualizar título del documento (esto es lo que usa el navegador para el nombre del archivo)
    document.title = nombreArchivo;

    console.log('✅ [IMPRIMIR-PRESUPUESTO] Título del documento actualizado correctamente');
    console.log(`   document.title = "${document.title}"`);
}

function restaurarCabeceraYPieLamda() {
    const eh = document.querySelector('.empresa-header');
    const fi = document.querySelector('.footer-info');
    const ic = document.querySelector('.info-cliente');
    if (eh && _originalEmpresaHeaderHTML !== null) eh.innerHTML = _originalEmpresaHeaderHTML;
    if (fi && _originalFooterInfoHTML !== null) fi.innerHTML = _originalFooterInfoHTML;
    if (ic && _originalInfoClienteHTML !== null) ic.innerHTML = _originalInfoClienteHTML;

    const grpFmt = document.querySelector('.actions-group-format');
    const rowExtras = document.querySelector('.actions-row-extras');
    const bcLeft = document.querySelector('.barcode-left');
    if (grpFmt) grpFmt.style.display = '';
    if (rowExtras) rowExtras.style.display = '';
    if (bcLeft) bcLeft.style.display = '';
}

function actualizarControlesVistaNodoUI() {
    const selector = document.getElementById('vista-nodo-selector');
    const btnLamda = document.getElementById('btn-vista-lamda-nodo');
    const btnB2c = document.getElementById('btn-vista-nodo-b2c');
    const wrapDisc = document.getElementById('toggle-discriminar-iva-nodo-wrap');
    const chkDisc = document.getElementById('chk-discriminar-iva-nodo');

    const esPedidoVecino = Boolean(presupuestoData?.nodo_resumen?.es_pedido_nodo);
    const esConsolidado = vistaActual === 'consolidado_nodo';

    if (selector) {
        selector.style.display = (esPedidoVecino && !esConsolidado) ? 'inline-flex' : 'none';
    }
    if (btnLamda) btnLamda.classList.toggle('active', vistaActual === 'lamda_nodo');
    if (btnB2c) btnB2c.classList.toggle('active', vistaActual === 'nodo_vecino_b2c');
    if (wrapDisc) {
        wrapDisc.style.display = (vistaActual === 'lamda_nodo' || esConsolidado) ? 'inline-flex' : 'none';
    }
    if (chkDisc) chkDisc.checked = Boolean(discriminarIvaNodoPrint);
}

function cambiarVistaNodo(nuevaVista) {
    if (!presupuestoData?.nodo_resumen?.es_pedido_nodo) return;
    vistaActual = nuevaVista === 'nodo_vecino_b2c' ? 'nodo_vecino_b2c' : 'lamda_nodo';
    renderizarPresupuesto(presupuestoData);
}
window.cambiarVistaNodo = cambiarVistaNodo;

function toggleDiscriminarIvaNodoPrint(checked) {
    discriminarIvaNodoPrint = Boolean(checked);
    if (vistaActual === 'consolidado_nodo' && consolidadoData) {
        renderizarVistaConsolidadoNodo(consolidadoData);
    } else if (presupuestoData) {
        renderizarPresupuesto(presupuestoData);
    }
}
window.toggleDiscriminarIvaNodoPrint = toggleDiscriminarIvaNodoPrint;

async function cargarConsolidadoNodo(ids, nodoId) {
    try {
        mostrarLoading();
        const url = `${CONFIG.API_BASE_URL}/nodos/consolidado?ids=${encodeURIComponent(ids)}${nodoId ? `&nodo_id=${encodeURIComponent(nodoId)}` : ''}`;
        const res = await fetch(url);
        const json = await res.json();
        if (!res.ok || !json.success) {
            throw new Error(json.error || 'No se pudo cargar el consolidado del Nodo');
        }
        consolidadoData = json.data;
        vistaActual = 'consolidado_nodo';
        ocultarLoading();
        renderizarVistaConsolidadoNodo(consolidadoData);
        window.__PRESUPUESTO_RENDER_READY = true;
        if (_abrirEnvioAutoPendiente) {
            _abrirEnvioAutoPendiente = false;
            setTimeout(() => { enviarPresupuestoOmnicanal(); }, 250);
        }
    } catch (err) {
        console.error('❌ [CONSOLIDADO] Error cargando consolidado:', err);
        mostrarError(err.message || 'Error cargando consolidado');
    }
}

function renderizarTablaItemsAlicuotasNodo(items = [], discriminar = false, alicuotas = [], {
    colTituloNombre = 'Artículo Oficial LAMDA',
    totalFinalDocumento = 0,
    esCortesia = false,
    subTotalMercaderia = 0
} = {}) {
    const tablaDiscriminado = document.getElementById('tabla-discriminado');
    const tablaIncluido = document.getElementById('tabla-incluido');
    const tbodyDiscriminado = document.getElementById('articulos-tbody-discriminado');
    const tbodyIncluido = document.getElementById('articulos-tbody-incluido');

    if (discriminar) {
        tablaDiscriminado.style.display = 'table';
        tablaIncluido.style.display = 'none';
        const thArt = tablaDiscriminado.querySelector('th.col-articulo');
        const thPre = tablaDiscriminado.querySelector('th.col-precio');
        const thIva = tablaDiscriminado.querySelector('th.col-iva');
        if (thArt) thArt.textContent = colTituloNombre;
        if (thPre) thPre.textContent = 'Precio Neto';
        if (thIva) thIva.textContent = 'Alíc. IVA';

        tbodyDiscriminado.innerHTML = items.map(it => {
            const alicNum = Number(it.porcentaje_iva ?? 21);
            const alicStr = `${alicNum % 1 === 0 ? alicNum.toFixed(0) : formatearNumero(alicNum)}%`;
            const badgeCort = it.es_cortesia ? ` <span class="consolidado-badge" style="background:#fdf2f8;color:#9d174d;border:1px solid #fbcfe8;">🎁 Cortesía</span>` : '';
            const badgeOrigen = it.tiene_mayorista && !it.tiene_vecino
                ? ` <span class="consolidado-badge" style="background:#eff6ff;color:#1d4ed8;">📦 Mayorista</span>`
                : (it.tiene_mayorista && it.tiene_vecino ? ` <span class="consolidado-badge" style="background:#f3e8ff;color:#6b21a8;">🛍️+📦 Mixto</span>` : '');
            return `
                <tr>
                    <td>
                        <span class="articulo-descripcion">${escapeHtml(it.descripcion_oficial_lamda || it.descripcion || '')}</span>
                        ${it.sku ? `<small style="color:#64748b;display:block;">[${escapeHtml(it.sku)}]</small>` : ''}
                        ${badgeCort}${badgeOrigen}
                    </td>
                    <td class="text-center">${formatearNumero(it.cantidad)}</td>
                    <td class="text-right">$ ${formatearNumero(it.p_unit_neto)}</td>
                    <td class="text-center">${alicStr}</td>
                    <td class="text-right">${it.es_cortesia ? '$ 0,00 (Bonif.)' : '$ ' + formatearNumero(it.subtotal_final)}</td>
                </tr>
            `;
        }).join('');
    } else {
        tablaDiscriminado.style.display = 'none';
        tablaIncluido.style.display = 'table';
        const thArt = tablaIncluido.querySelector('th.col-articulo');
        const thPre = tablaIncluido.querySelector('th.col-precio');
        if (thArt) thArt.textContent = colTituloNombre;
        if (thPre) thPre.textContent = 'Precio Unit.';

        tbodyIncluido.innerHTML = items.map(it => {
            const badgeCort = it.es_cortesia ? ` <span class="consolidado-badge" style="background:#fdf2f8;color:#9d174d;border:1px solid #fbcfe8;">🎁 Cortesía</span>` : '';
            const badgeOrigen = it.tiene_mayorista && !it.tiene_vecino
                ? ` <span class="consolidado-badge" style="background:#eff6ff;color:#1d4ed8;">📦 Mayorista</span>`
                : (it.tiene_mayorista && it.tiene_vecino ? ` <span class="consolidado-badge" style="background:#f3e8ff;color:#6b21a8;">🛍️+📦 Mixto</span>` : '');
            return `
                <tr>
                    <td>
                        <span class="articulo-descripcion">${escapeHtml(it.descripcion_oficial_lamda || it.descripcion || '')}</span>
                        ${it.sku ? `<small style="color:#64748b;display:block;">[${escapeHtml(it.sku)}]</small>` : ''}
                        ${badgeCort}${badgeOrigen}
                    </td>
                    <td class="text-center">${formatearNumero(it.cantidad)}</td>
                    <td class="text-right">$ ${formatearNumero(it.precio_unitario_final)}</td>
                    <td class="text-right">${it.es_cortesia ? '$ 0,00 (Bonif.)' : '$ ' + formatearNumero(it.subtotal_final)}</td>
                </tr>
            `;
        }).join('');
    }

    // Poblar totales-section-container dinámicamente según alícuotas reales
    const grid = document.querySelector('#totales-section-container .totales-grid');
    if (grid) {
        if (discriminar && Array.isArray(alicuotas) && alicuotas.length > 0) {
            const sumNeto = alicuotas.reduce((acc, a) => acc + Number(a.imp_neto || 0), 0);
            const alicHtml = alicuotas.map(a => `
                <div class="total-row">
                    <span class="total-label">${escapeHtml(a.etiqueta)} (s/ Neto $ ${formatearNumero(a.imp_neto)}):</span>
                    <span class="total-value">$ ${formatearNumero(a.imp_iva)}</span>
                </div>
            `).join('');
            grid.innerHTML = `
                <div class="total-row">
                    <span class="total-label">Subtotal Neto Mercadería:</span>
                    <span class="total-value">$ ${formatearNumero(sumNeto)}</span>
                </div>
                ${alicHtml}
                <div class="total-row">
                    <span class="total-label">Subtotal Mercadería c/IVA:</span>
                    <span class="total-value">$ ${formatearNumero(subTotalMercaderia)}</span>
                </div>
                <div class="total-row total-final">
                    <span class="total-label">${esCortesia ? 'CARGO AL NODO (CORTESÍA):' : 'CARGO TOTAL AL NODO:'}</span>
                    <span class="total-value">$ ${formatearNumero(totalFinalDocumento)}</span>
                </div>
            `;
        } else {
            grid.innerHTML = `
                <div class="total-row">
                    <span class="total-label">Subtotal Mercadería (Lista 8 c/IVA):</span>
                    <span class="total-value">$ ${formatearNumero(subTotalMercaderia)}</span>
                </div>
                <div class="total-row total-final">
                    <span class="total-label">${esCortesia ? 'CARGO AL NODO (CORTESÍA):' : 'CARGO TOTAL AL NODO:'}</span>
                    <span class="total-value">$ ${formatearNumero(totalFinalDocumento)}</span>
                </div>
            `;
        }
    }
}

function renderizarBloqueLiquidacionLamdaNodo(boxEl, {
    nombreMarca,
    totalMercaderia,
    empaqueNeto,
    empaqueIva,
    empaqueTotal,
    empaqueModalidad,
    retencionIva,
    retencionIibb,
    retencionTotal,
    costoFlete,
    cargoTotal,
    esCortesia
}) {
    if (!boxEl) return;
    boxEl.style.display = 'block';
    const modTxt = empaqueModalidad === 'INSUMO_PROPIO'
        ? 'Insumo propio del Nodo'
        : (esCortesia ? 'Incluida LAMDA (Bonificada)' : 'Incluida LAMDA');
    boxEl.innerHTML = `
        <strong style="color:#1e1b4b; text-transform:uppercase; font-size:0.86em;">Desglose de Liquidación LAMDA → ${escapeHtml(nombreMarca)}</strong>
        <div class="nodo-print-liq-grid">
            <div class="nodo-print-liq-cell">
                <span class="nodo-print-liq-lbl">Mercadería Lista 8 (c/IVA)</span>
                <span class="nodo-print-liq-val">$ ${formatearNumero(totalMercaderia)}</span>
            </div>
            <div class="nodo-print-liq-cell">
                <span class="nodo-print-liq-lbl">Empaque (${escapeHtml(modTxt)})</span>
                <span class="nodo-print-liq-val">$ ${formatearNumero(empaqueNeto)} + $ ${formatearNumero(empaqueIva)} IVA = $ ${formatearNumero(empaqueTotal)}</span>
            </div>
            <div class="nodo-print-liq-cell">
                <span class="nodo-print-liq-lbl">Retención Fiscal Margen (IVA + IIBB)</span>
                <span class="nodo-print-liq-val">$ ${formatearNumero(retencionIva)} + $ ${formatearNumero(retencionIibb)} = $ ${formatearNumero(retencionTotal)}</span>
            </div>
            ${Number(costoFlete || 0) > 0 ? `
            <div class="nodo-print-liq-cell">
                <span class="nodo-print-liq-lbl">Logística / Flete LAMDA</span>
                <span class="nodo-print-liq-val">$ ${formatearNumero(costoFlete)}</span>
            </div>` : ''}
            <div class="nodo-print-liq-cell" style="background:${esCortesia ? '#fdf2f8' : '#eef2ff'}; border-color:${esCortesia ? '#fbcfe8' : '#c7d2fe'};">
                <span class="nodo-print-liq-lbl">Cargo Total al Nodo</span>
                <span class="nodo-print-liq-val" style="color:${esCortesia ? '#9d174d' : '#312e81'};">
                    ${esCortesia ? '$ 0,00 (🎁 Cortesía bonificada)' : '$ ' + formatearNumero(cargoTotal)}
                </span>
            </div>
        </div>
    `;
}

function renderizarVistaLamdaNodo(data) {
    restaurarCabeceraYPieLamda();
    actualizarControlesVistaNodoUI();
    const { presupuesto, nodo_resumen: nr } = data;
    const liq = nr.liquidacion_lamda_nodo || {};
    const nodo = nr.nodo || {};
    const vec = nr.vecino || {};

    const docTipoEl = document.getElementById('documento-tipo');
    const cabTitEl = document.getElementById('cabecera-titulo');
    if (docTipoEl) docTipoEl.textContent = `OPERACIÓN NODO (${nodo.nombre_marca || 'Nodo'})`;
    if (cabTitEl) cabTitEl.textContent = 'PRESUPUESTO B2B NODO';
    document.getElementById('presupuesto-numero').textContent = `${presupuesto.id} (${nr.codigo_pedido || ''})`;
    document.getElementById('presupuesto-fecha').textContent = formatearFecha(presupuesto.fecha) || '-';
    document.getElementById('cliente-numero').textContent = nodo.codigo_bunker_cliente || presupuesto.id_cliente || '-';
    document.getElementById('cliente-nombre').textContent = `${nodo.nombre_marca || 'Nodo'} — Ref. Comprador: ${vec.nombre || 'Consumidor Final'} (${nr.codigo_pedido || ''})`;
    document.title = `LAMDA-Nodo-${nodo.slug || 'Nodo'}-${nr.codigo_pedido || presupuesto.id}`;

    const consBox = document.getElementById('consolidado-pedidos-print-box');
    if (consBox) consBox.style.display = 'none';
    const faltSec = document.getElementById('faltantes-section');
    if (faltSec) faltSec.style.display = 'none';

    const itemsCalc = (nr.items_lamda_nodo || []).map(it => ({ ...it, es_cortesia: liq.es_cortesia }));
    renderizarTablaItemsAlicuotasNodo(itemsCalc, discriminarIvaNodoPrint, nr.alicuotas_lamda_nodo || [], {
        colTituloNombre: 'Artículo Oficial LAMDA',
        totalFinalDocumento: liq.cargo_total_nodo,
        esCortesia: liq.es_cortesia,
        subTotalMercaderia: liq.es_cortesia ? 0 : liq.total_base_lamda
    });

    const liqBox = document.getElementById('nodo-liquidacion-print-box');
    ultimoTotalFinalCalculado = Number(liq.cargo_total_nodo || 0);
    renderizarBloqueLiquidacionLamdaNodo(liqBox, {
        nombreMarca: nodo.nombre_marca || 'Nodo',
        totalMercaderia: liq.total_base_lamda,
        empaqueNeto: liq.costo_empaque_neto,
        empaqueIva: liq.iva_empaque,
        empaqueTotal: liq.costo_empaque_lamda,
        empaqueModalidad: liq.empaque_modalidad,
        retencionIva: liq.retencion_iva_margen,
        retencionIibb: liq.retencion_iibb_margen,
        retencionTotal: liq.retencion_fiscal_margen,
        costoFlete: Number(liq.costo_flete_lamda || 0) + Number(liq.cobertura_fiscal_flete || 0),
        cargoTotal: liq.cargo_total_nodo,
        esCortesia: liq.es_cortesia
    });

    generarCodigoBarras(presupuesto.id);
    const fechaGen = document.getElementById('fecha-generacion');
    if (fechaGen) fechaGen.textContent = new Date().toLocaleDateString('es-AR', { year: 'numeric', month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit' });
    const grpFmt = document.querySelector('.actions-group-format');
    if (grpFmt) grpFmt.style.display = 'none';
}

function renderizarVistaMarcaBlancaB2C(data) {
    const { presupuesto, nodo_resumen: nr } = data;
    const em = nr.emisor_marca_blanca || nr.nodo || {};
    const vec = nr.vecino || {};
    const liq = nr.liquidacion_lamda_nodo || {};
    const marca = (em.nombre_marca || 'Tienda').replace(/lamda/gi, '').trim() || 'Tienda';
    const subtitulo = (em.subtitulo_marca || '').replace(/lamda/gi, '').trim();
    const codigoPed = (nr.codigo_pedido || String(presupuesto.id || '')).replace(/lamda/gi, '').trim();
    const colorBrand = em.color_primario || '#4f46e5';

    actualizarControlesVistaNodoUI();
    document.title = `${marca} - Resumen de Pedido ${codigoPed}`;

    // Ocultar controles y secciones exclusivas B2B LAMDA
    const grpFmt = document.querySelector('.actions-group-format');
    const rowExtras = document.querySelector('.actions-row-extras');
    const bcLeft = document.querySelector('.barcode-left');
    const promosSec = document.getElementById('promos-section');
    const pagosSec = document.getElementById('formas-pago-section');
    const intSec = document.getElementById('politica-intereses-section');
    const saldoSec = document.getElementById('estado-cuenta-section');
    const condSec = document.getElementById('condicion-comercial-section');
    const faltSec = document.getElementById('faltantes-section');
    const consBox = document.getElementById('consolidado-pedidos-print-box');
    const liqBox = document.getElementById('nodo-liquidacion-print-box');
    const obsSec = document.getElementById('observaciones-section');
    const chkSaldo = document.getElementById('chk-saldo');
    if (chkSaldo) chkSaldo.checked = false;
    [grpFmt, rowExtras, bcLeft, promosSec, pagosSec, intSec, saldoSec, condSec, faltSec, consBox, liqBox, obsSec].forEach(el => {
        if (el) el.style.display = 'none';
    });
    if (typeof actualizarIndicadorBotonSaldo === 'function') actualizarIndicadorBotonSaldo();

    // Cabecera 100% Marca Blanca del Nodo
    const eh = document.querySelector('.empresa-header');
    if (eh) {
        eh.innerHTML = `
            <div class="empresa-principal" style="display:flex; align-items:center; gap:12px;">
                ${em.logo_data_url ? `<img src="${em.logo_data_url}" alt="${escapeHtml(marca)}" style="max-height:54px; max-width:190px; object-fit:contain;">` : ''}
                <div>
                    <h1 id="cabecera-titulo" style="margin:0; color:${escapeHtml(colorBrand)};">${escapeHtml(marca)}</h1>
                    ${subtitulo ? `<div style="font-size:0.85em; color:#64748b;">${escapeHtml(subtitulo)}</div>` : ''}
                </div>
            </div>
            <div class="empresa-datos-grupo-nuevo">
                <div class="empresa-datos-texto">
                    ${em.gestor_telefono ? `<p class="empresa-dato">WhatsApp: ${escapeHtml(em.gestor_telefono)}</p>` : ''}
                    ${em.tienda_url ? `<p class="empresa-dato">${escapeHtml(em.tienda_url)}</p>` : ''}
                    <p class="empresa-fecha">Fecha: <span id="presupuesto-fecha">${escapeHtml(formatearFecha(presupuesto.fecha) || '-')}</span></p>
                </div>
            </div>
        `;
    }

    const docTipoEl = document.getElementById('documento-tipo');
    if (docTipoEl) {
        docTipoEl.textContent = 'RESUMEN DE PEDIDO';
        docTipoEl.style.color = colorBrand;
    }
    const numEl = document.getElementById('presupuesto-numero');
    if (numEl) numEl.textContent = codigoPed;

    const ic = document.querySelector('.info-cliente');
    if (ic) {
        ic.innerHTML = `
            <span><strong>Cliente:</strong> ${escapeHtml(vec.nombre || 'Consumidor Final')}</span>
            ${vec.dni ? `<span class="separador">|</span><span><strong>DNI/CUIT:</strong> ${escapeHtml(vec.dni)}</span>` : ''}
            ${vec.telefono ? `<span class="separador">|</span><span><strong>Tel:</strong> ${escapeHtml(vec.telefono)}</span>` : ''}
            ${vec.direccion ? `<span class="separador">|</span><span><strong>Entrega:</strong> ${escapeHtml(vec.direccion)}</span>` : ''}
        `;
    }

    const tablaDisc = document.getElementById('tabla-discriminado');
    const tablaInc = document.getElementById('tabla-incluido');
    const tbodyInc = document.getElementById('articulos-tbody-incluido');
    if (tablaDisc) tablaDisc.style.display = 'none';
    if (tablaInc) {
        tablaInc.style.display = 'table';
        const thArt = tablaInc.querySelector('th.col-articulo');
        const thPre = tablaInc.querySelector('th.col-precio');
        if (thArt) thArt.textContent = 'Producto';
        if (thPre) thPre.textContent = 'Precio Unit.';
    }

    const itemsB2c = nr.items_nodo_vecino_b2c || [];
    if (new URLSearchParams(window.location.search).get('headless_pdf') === '1') {
        const actionsToolbar = document.querySelector('.print-actions');
        if (actionsToolbar) actionsToolbar.remove();
    }
    if (tbodyInc) {
        tbodyInc.innerHTML = itemsB2c.map(it => `
            <tr>
                <td><span class="articulo-descripcion">${escapeHtml((it.nombre_vidriera || 'Producto').replace(/lamda/gi, '').trim())}</span></td>
                <td class="text-center">${formatearNumero(it.cantidad)}</td>
                <td class="text-right">$ ${formatearNumero(it.precio_unitario_vecino)}</td>
                <td class="text-right">$ ${formatearNumero(it.subtotal_vecino)}</td>
            </tr>
        `).join('');
    }

    const grid = document.querySelector('#totales-section-container .totales-grid');
    if (grid) {
        const subProd = itemsB2c.reduce((a, b) => a + Number(b.subtotal_vecino || 0), 0);
        grid.innerHTML = `
            <div class="total-row">
                <span class="total-label">Subtotal Productos:</span>
                <span class="total-value">$ ${formatearNumero(subProd)}</span>
            </div>
            ${Number(liq.cargo_envio_vecino || 0) > 0 ? `
            <div class="total-row">
                <span class="total-label">Envío a domicilio:</span>
                <span class="total-value">$ ${formatearNumero(liq.cargo_envio_vecino)}</span>
            </div>` : ''}
            <div class="total-row total-final" style="border-color:${escapeHtml(colorBrand)};">
                <span class="total-label">${liq.es_cortesia ? 'VALOR DE REFERENCIA (Bonificado):' : 'TOTAL:'}</span>
                <span class="total-value">$ ${formatearNumero(liq.total_vecino)}</span>
            </div>
        `;
    }

    const fi = document.querySelector('.footer-info');
    if (fi) {
        fi.innerHTML = `
            <p class="footer-text" style="font-weight:700; color:${escapeHtml(colorBrand)};">${escapeHtml(marca)}${em.gestor_telefono ? ` · WhatsApp: ${escapeHtml(em.gestor_telefono)}` : ''}</p>
            <p class="footer-text">¡Gracias por tu compra!</p>
            <p class="footer-date">Documento emitido el <span id="fecha-generacion">${new Date().toLocaleDateString('es-AR', { year: 'numeric', month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</span></p>
        `;
    }
}

function renderizarVistaConsolidadoNodo(consData) {
    restaurarCabeceraYPieLamda();
    actualizarControlesVistaNodoUI();
    const nodo = consData.nodo || {};
    const tot = consData.totales_consolidado || {};
    const pedidos = consData.pedidos || [];

    const docTipoEl = document.getElementById('documento-tipo');
    const cabTitEl = document.getElementById('cabecera-titulo');
    if (docTipoEl) docTipoEl.textContent = `CONSOLIDADO NODO — ${nodo.nombre_marca || 'Nodo'}`;
    if (cabTitEl) cabTitEl.textContent = 'RESUMEN CONSOLIDADO';
    document.getElementById('presupuesto-numero').textContent = `${tot.cantidad_pedidos || pedidos.length} ops.`;
    document.getElementById('presupuesto-fecha').textContent = formatearFecha(new Date().toISOString());
    document.getElementById('cliente-numero').textContent = nodo.codigo_bunker_cliente || '-';
    document.getElementById('cliente-nombre').textContent = `${nodo.nombre_marca || 'Nodo'} (${tot.cantidad_vecinos || 0} vecinos · ${tot.cantidad_mayoristas || 0} mayoristas${tot.cantidad_cortesias ? ` · ${tot.cantidad_cortesias} cortesías` : ''})`;
    document.title = `LAMDA-Consolidado-${nodo.slug || 'Nodo'}-${pedidos.map(p => p.presupuesto_id).join('_')}`;

    const grpFmt = document.querySelector('.actions-group-format');
    const bcLeft = document.querySelector('.barcode-left');
    const faltSec = document.getElementById('faltantes-section');
    const saldoSec = document.getElementById('estado-cuenta-section');
    const chkSaldo = document.getElementById('chk-saldo');
    if (chkSaldo) chkSaldo.checked = false;
    if (saldoSec) saldoSec.style.display = 'none';
    if (grpFmt) grpFmt.style.display = 'none';
    if (bcLeft) bcLeft.style.display = 'none';
    if (faltSec) faltSec.style.display = 'none';
    if (typeof actualizarIndicadorBotonSaldo === 'function') actualizarIndicadorBotonSaldo();

    const consBox = document.getElementById('consolidado-pedidos-print-box');
    if (consBox) {
        consBox.style.display = 'block';
        consBox.innerHTML = `
            <h3>Detalle de Operaciones Incluidas (${pedidos.length})</h3>
            <table class="articulos-table" style="margin:0; font-size:0.86em;">
                <thead>
                    <tr>
                        <th>Origen</th>
                        <th>Referencia / Comprador</th>
                        <th>Mercadería</th>
                        <th>Empaque</th>
                        <th>Ret. Fiscal</th>
                        <th style="text-align:right;">Cargo Nodo</th>
                    </tr>
                </thead>
                <tbody>
                    ${pedidos.map(p => {
                        const badge = p.tipo_origen === 'MAYORISTA_DIRECTO'
                            ? `<span class="consolidado-badge" style="background:#eff6ff;color:#1d4ed8;">📦 Mayorista Directo</span>`
                            : (p.es_cortesia
                                ? `<span class="consolidado-badge" style="background:#fdf2f8;color:#9d174d;">🎁 Pedido Vecino (Cortesía)</span>`
                                : `<span class="consolidado-badge" style="background:#eef2ff;color:#4338ca;">🛍️ Pedido Vecino</span>`);
                        return `
                            <tr>
                                <td>${badge} <strong>${escapeHtml(p.codigo_visible)}</strong> <small>(#${p.presupuesto_id})</small></td>
                                <td>${escapeHtml(p.comprador_o_referencia)}</td>
                                <td class="text-right">${p.es_cortesia ? '$ 0,00 (Bonif.)' : '$ ' + formatearNumero(p.subtotal_mercaderia)}</td>
                                <td class="text-right">${p.es_cortesia ? '$ 0,00 (Bonif.)' : '$ ' + formatearNumero(p.costo_empaque_lamda)}</td>
                                <td class="text-right">$ ${formatearNumero(p.retencion_fiscal_margen)}</td>
                                <td class="text-right"><strong>${p.es_cortesia ? '$ 0,00' : '$ ' + formatearNumero(p.cargo_total_nodo)}</strong></td>
                            </tr>
                        `;
                    }).join('')}
                </tbody>
            </table>
        `;
    }

    renderizarTablaItemsAlicuotasNodo(consData.items_consolidados || [], discriminarIvaNodoPrint, consData.alicuotas_consolidado || [], {
        colTituloNombre: 'Artículo Consolidado (Oficial LAMDA)',
        totalFinalDocumento: tot.gran_total_lamda_nodo,
        esCortesia: Number(tot.gran_total_lamda_nodo || 0) === 0 && Number(tot.cantidad_cortesias || 0) > 0,
        subTotalMercaderia: tot.total_mercaderia_cobrable
    });

    const liqBox = document.getElementById('nodo-liquidacion-print-box');
    ultimoTotalFinalCalculado = Number(liq.cargo_total_nodo || 0);
    renderizarBloqueLiquidacionLamdaNodo(liqBox, {
        nombreMarca: nodo.nombre_marca || 'Nodo',
        totalMercaderia: tot.total_mercaderia_cobrable,
        empaqueNeto: tot.total_empaque_neto,
        empaqueIva: tot.total_empaque_iva,
        empaqueTotal: tot.total_empaque_lamda,
        empaqueModalidad: 'INCLUIDA_LAMDA',
        retencionIva: tot.total_retencion_iva,
        retencionIibb: tot.total_retencion_iibb,
        retencionTotal: tot.total_retencion_fiscal,
        costoFlete: Number(tot.total_flete_lamda || 0) + Number(tot.total_cobertura_fiscal_flete || 0),
        cargoTotal: tot.gran_total_lamda_nodo,
        esCortesia: Number(tot.gran_total_lamda_nodo || 0) === 0 && Number(tot.cantidad_cortesias || 0) > 0
    });

    const fechaGen = document.getElementById('fecha-generacion');
    if (fechaGen) fechaGen.textContent = new Date().toLocaleDateString('es-AR', { year: 'numeric', month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

/**
 * Renderizar presupuesto en la vista
 */
function renderizarPresupuesto(data) {
    console.log('🎨 [IMPRIMIR-PRESUPUESTO] Renderizando presupuesto...');

    if (data?.nodo_resumen?.es_pedido_nodo && (vistaActual === 'lamda_nodo' || vistaActual === 'nodo_vecino_b2c')) {
        ocultarLoading();
        if (vistaActual === 'nodo_vecino_b2c') {
            renderizarVistaMarcaBlancaB2C(data);
        } else {
            renderizarVistaLamdaNodo(data);
        }
        return;
    }

    restaurarCabeceraYPieLamda();
    actualizarControlesVistaNodoUI();
    const consBox = document.getElementById('consolidado-pedidos-print-box');
    const liqBox = document.getElementById('nodo-liquidacion-print-box');
    if (consBox) consBox.style.display = 'none';
    if (liqBox) liqBox.style.display = 'none';

    const { presupuesto, detalles, totales } = data;

    // Ocultar loading y mostrar contenido
    ocultarLoading();

    // Título dinámico: "PRESUPUESTO" o "ORDEN DE RETIRO / DEVOLUCIÓN"
    const tituloDoc = presupuesto.estado === 'Orden de Retiro'
        ? 'ORDEN DE RETIRO / DEVOLUCIÓN'
        : 'PRESUPUESTO';

    const docTipoEl = document.getElementById('documento-tipo');
    if (docTipoEl) docTipoEl.textContent = tituloDoc;

    const cabeceraTituloEl = document.getElementById('cabecera-titulo');
    if (cabeceraTituloEl) {
        cabeceraTituloEl.textContent = tituloDoc;
    }

    // Opcional: Estilo diferenciado
    if (presupuesto.estado === 'Orden de Retiro') {
        if (docTipoEl) docTipoEl.style.color = '#d35400'; // Naranja oscuro para diferenciar
        if (cabeceraTituloEl) cabeceraTituloEl.style.color = '#d35400';
    } else {
        if (docTipoEl) docTipoEl.style.color = ''; // Reset
        if (cabeceraTituloEl) cabeceraTituloEl.style.color = ''; // Reset (use CSS Petrol default)
    }

    // NUEVO: Actualizar título del documento para nombre de archivo PDF
    actualizarTituloDocumento(presupuesto);

    // Número de presupuesto
    document.getElementById('presupuesto-numero').textContent =
        presupuesto.id_presupuesto || presupuesto.id || '-';

    // Información del presupuesto (solo fecha)
    document.getElementById('presupuesto-fecha').textContent =
        formatearFecha(presupuesto.fecha) || '-';

    // Información del cliente (solo número y nombre)
    document.getElementById('cliente-numero').textContent =
        presupuesto.id_cliente || '-';

    // Obtener nombre del cliente desde concepto o campo específico
    const nombreCliente = presupuesto.nombre_cliente ||
        presupuesto.concepto ||
        'Sin nombre';
    document.getElementById('cliente-nombre').textContent = nombreCliente;

    // Renderizar artículos
    renderizarArticulos(detalles);
    
    // Renderizar faltantes si los hay
    if (data.detalles_sin_stock && data.detalles_sin_stock.length > 0) {
        renderizarFaltantes(data.detalles_sin_stock);
        document.getElementById('faltantes-section').style.display = 'block';
    } else {
        document.getElementById('faltantes-section').style.display = 'none';
        // Hide the checkbox UI if no missing items exist
        const chkContainer = document.getElementById('chk-faltantes')?.closest('.formato-selector');
        if(chkContainer) chkContainer.style.display = 'none';
    }

    // Renderizar totales
    renderizarTotales(presupuesto, totales);

    // Renderizar condición comercial y actualizar bloque promos/Ventana 4 acorde al formatoActual
    cargarCondicionComercial(presupuesto);
    if (extrasData && typeof renderizarContenidoPromos === 'function') {
        renderizarContenidoPromos(extrasData.promos, extrasData.politica_comercial, totales);
    }
    if (document.getElementById('chk-saldo')?.checked && typeof renderizarEstadoCuenta === 'function') {
        renderizarEstadoCuenta();
    }
    if (typeof actualizarIndicadorBotonSaldo === 'function') {
        actualizarIndicadorBotonSaldo();
    }

    // Observaciones (si existen)
    if (presupuesto.nota && presupuesto.nota.trim()) {
        document.getElementById('observaciones-section').style.display = 'block';
        document.getElementById('presupuesto-nota').textContent = presupuesto.nota;
    }

    // Fecha de generación
    document.getElementById('fecha-generacion').textContent =
        new Date().toLocaleDateString('es-AR', {
            year: 'numeric',
            month: 'long',
            day: 'numeric',
            hour: '2-digit',
            minute: '2-digit'
        });

    // Generar código de barras
    generarCodigoBarras(presupuesto.id_presupuesto || presupuesto.id);

    // Aplicar reactivamente el estado actual del checkbox de modo solo lista
    window.toggleSoloLista();

    console.log('✅ [IMPRIMIR-PRESUPUESTO] Presupuesto renderizado correctamente');
}

/**
 * Cargar y renderizar la condición comercial del cliente o consulta genérica para prospectos.
 * REGLA DE NEGOCIO: Esta sección SOLO aplica cuando se activa el Modo Solo Lista (Consulta de Precios).
 * En presupuestos consolidados (con totales y precios definidos), NO se muestra esta nota.
 */
async function cargarCondicionComercial(presupuesto) {
    const sec = document.getElementById('condicion-comercial-section');
    const txt = document.getElementById('condicion-comercial-texto');
    if (!sec || !txt) return;

    // Solo mostrar si está explícitamente activo el Modo Solo Lista (Consulta de Precios)
    const isSoloLista = document.getElementById('chk-solo-lista')?.checked;
    if (!isSoloLista) {
        sec.style.display = 'none';
        return;
    }

    const clienteId = presupuesto.id_cliente;
    const esProspecto = !clienteId || clienteId === '0' || String(clienteId).toLowerCase().includes('prospecto') || (presupuesto.concepto && presupuesto.concepto.toLowerCase().includes('prospecto'));

    if (esProspecto) {
        txt.textContent = 'Consulte por bonificaciones y escalas de descuento comercial por volumen.';
        sec.style.display = 'block';
        return;
    }

    try {
        const helperPol = (typeof window !== 'undefined' && window.PoliticaComercialTextoHelper) ? window.PoliticaComercialTextoHelper : null;
        const modoIvaPrint = formatoActual === 'IVA_DISCRIMINADO' ? 'sin_iva' : 'con_iva';
        const res = await fetch(`/api/presupuestos/politicas/cliente/${clienteId}`);
        if (res.ok) {
            const data = await res.json();
            const polData = data?.data || null;
            if (data.success && polData) {
                const tieneActiva = helperPol
                    ? helperPol.tienePoliticaVolumenActiva(polData)
                    : Boolean(polData.tiene_politica && !polData.excepcion && polData.politica?.tramos?.length);
                if (tieneActiva) {
                    const leyenda = helperPol
                        ? helperPol.formatearLeyendaComercial(polData, { modoIva: modoIvaPrint, formato: 'solo_lista', incluirCondiciones: true })
                        : (polData.politica?.tramos || []).map(t => {
                            const min = new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS', maximumFractionDigits: 0 }).format(parseFloat(t.monto_minimo));
                            return `Superando ${min} netos: ${parseFloat(t.descuento_porcentaje).toFixed(1)}% de bonificación automática`;
                        }).join(' | ');
                    if (leyenda) {
                        txt.textContent = leyenda;
                        sec.style.display = 'block';
                        return;
                    }
                }
            }
        }
    } catch (e) {
        console.warn('Error al cargar condición comercial en impresión:', e);
    }

    txt.textContent = 'Consulte con administración por condiciones comerciales vigentes de su lista.';
    sec.style.display = 'block';
}

/**
 * Generar código de barras del número de presupuesto
 */
function generarCodigoBarras(numeroPresupuesto) {
    try {
        console.log('📊 [IMPRIMIR-PRESUPUESTO] Generando código de barras:', numeroPresupuesto);

        const barcodeElement = document.getElementById('barcode');

        if (!barcodeElement) {
            console.warn('⚠️ [IMPRIMIR-PRESUPUESTO] Elemento barcode no encontrado');
            return;
        }

        // Verificar que JsBarcode esté disponible
        if (typeof JsBarcode === 'undefined') {
            console.error('❌ [IMPRIMIR-PRESUPUESTO] JsBarcode no está cargado');
            return;
        }

        // Generar código de barras CODE128 (Principal del Presupuesto)
        JsBarcode(barcodeElement, String(numeroPresupuesto), {
            format: 'CODE128',
            width: 2,
            height: 60,
            displayValue: true,
            fontSize: 14,
            margin: 10,
            background: '#ffffff',
            lineColor: '#000000'
        });
        
        // ==========================================
        // INYECCIÓN RELATIVA HARDWARE (SIN ROMPER PAGINACIÓN)
        // ==========================================
        const barcodeContainer = barcodeElement.parentElement;
        
        // Evitar inyecciones duplicadas si la función se llama varias veces para el mismo remito
        if (barcodeContainer && !barcodeContainer.parentElement.querySelector('.comandos-hardware-relativos')) {
            const footerRelativo = document.createElement('div');
            footerRelativo.className = 'comandos-hardware-relativos';
            // Verificar contexto para inyectar comandos ON/OFF de hardware
            const urlParams = new URLSearchParams(window.location.search);
            if (urlParams.get('contexto') === 'produccion') {
                // Se incrementó 1cm extra a pedido de QA (Ahora 3cm total)
                footerRelativo.style.marginTop = '3cm';
                footerRelativo.style.display = 'flex';
                footerRelativo.style.justifyContent = 'space-between';
                footerRelativo.style.padding = '0 1cm';
                footerRelativo.style.boxSizing = 'border-box';
                footerRelativo.style.width = '100%';
                footerRelativo.style.pageBreakInside = 'avoid';

                // Contenedor IZQUIERDO (ON)
                const wrapperON = document.createElement('div');
                wrapperON.style.textAlign = 'center';
                
                const imgON = document.createElement('img');
                imgON.style.height = '25px';
                imgON.id = 'barcode-cmd-iniciar'; // Vigía depurador
                
                const textON = document.createElement('div');
                textON.textContent = 'ON';
                textON.style.fontSize = '8pt';
                textON.style.fontWeight = 'bold';

                wrapperON.appendChild(imgON);
                wrapperON.appendChild(textON);

                // Contenedor DERECHO (OFF)
                const wrapperOFF = document.createElement('div');
                wrapperOFF.style.textAlign = 'center';
                
                const imgOFF = document.createElement('img');
                imgOFF.style.height = '25px';
                imgOFF.id = 'barcode-cmd-finalizar'; // Vigía depurador
                
                const textOFF = document.createElement('div');
                textOFF.textContent = 'OFF';
                textOFF.style.fontSize = '8pt';
                textOFF.style.fontWeight = 'bold';

                wrapperOFF.appendChild(imgOFF);
                wrapperOFF.appendChild(textOFF);

                // Armar estructura
                footerRelativo.appendChild(wrapperON);
                footerRelativo.appendChild(wrapperOFF);
                
                // Inyectar justo después del contenedor del código de barras principal
                barcodeContainer.parentElement.appendChild(footerRelativo);

                // Renderizar Barcodes estandarizados a tamaño principal
                JsBarcode(imgON, "CMD-ON", {
                    format: 'CODE128',
                    width: 2, 
                    height: 60, 
                    displayValue: false, 
                    margin: 0
                });

                JsBarcode(imgOFF, "CMD-OFF", {
                    format: 'CODE128',
                    width: 2, 
                    height: 60, 
                    displayValue: false, 
                    margin: 0
                });
                
                console.log('✅ [IMPRIMIR-PRESUPUESTO] Footer relativo inyectado correctamente');
            } else {
                console.log('✅ [IMPRIMIR-PRESUPUESTO] Footer de comandos omitido (No es contexto de Producción)');
            }

        }

        console.log('✅ [IMPRIMIR-PRESUPUESTO] Código de barras generado correctamente');

    } catch (error) {
        console.error('❌ [IMPRIMIR-PRESUPUESTO] Error generando código de barras:', error);
    }
}

/**
 * Renderizar tabla de artículos según formato
 */
function renderizarArticulos(detalles) {
    console.log(`🔍 [IMPRIMIR-PRESUPUESTO] Renderizando ${detalles.length} artículos en formato: ${formatoActual}`);

    // Obtener referencias a ambas tablas
    const tablaDiscriminado = document.getElementById('tabla-discriminado');
    const tablaIncluido = document.getElementById('tabla-incluido');
    const tbodyDiscriminado = document.getElementById('articulos-tbody-discriminado');
    const tbodyIncluido = document.getElementById('articulos-tbody-incluido');

    if (!tablaDiscriminado || !tablaIncluido || !tbodyDiscriminado || !tbodyIncluido) {
        console.error('❌ [IMPRIMIR-PRESUPUESTO] No se encontraron las tablas de artículos');
        return;
    }

    // Mostrar/ocultar tablas según formato
    if (formatoActual === 'IVA_DISCRIMINADO') {
        tablaDiscriminado.style.display = 'table';
        tablaIncluido.style.display = 'none';
    } else {
        tablaDiscriminado.style.display = 'none';
        tablaIncluido.style.display = 'table';
    }

    if (!detalles || detalles.length === 0) {
        const mensajeVacio = `
            <tr>
                <td colspan="${formatoActual === 'IVA_DISCRIMINADO' ? '5' : '4'}" class="text-center">
                    No hay artículos en este presupuesto
                </td>
            </tr>
        `;
        tbodyDiscriminado.innerHTML = mensajeVacio;
        tbodyIncluido.innerHTML = mensajeVacio;
        return;
    }

    // -------------------------------------------------------------
    // HEURÍSTICA DE KIT: Detectar insumos que siguen a una mezcla
    // -------------------------------------------------------------
    let isAfterBase = false;
    const detallesProcesados = detalles.map(item => {
        let descripcion = item.descripcion_articulo || item.descripcion || item.articulo || 'Sin descripción';
        const descLower = descripcion.toLowerCase();
        let isKit = false;
        
        if (descLower.includes('mezcla') || descLower.includes('mix')) {
            isAfterBase = true;
        } else if (isAfterBase && (descLower.includes('miel') || descLower.includes('coco') || descLower.includes('insumo'))) {
            isKit = true;
            descripcion = `↳ [Kit] ${descripcion}`;
        } else {
            isAfterBase = false;
        }
        
        return {
            ...item,
            descripcionMostrar: descripcion,
            isKit: isKit
        };
    });

    const descGeneralPct = (parseFloat(presupuestoData.presupuesto?.descuento) || 0) * 100;

    if (formatoActual === 'IVA_DISCRIMINADO') {
        // FORMATO A: Con columna IVA
        tbodyDiscriminado.innerHTML = detallesProcesados.map(item => {
            const cantidad = parseFloat(item.cantidad) || 0;
            const valor1 = parseFloat(item.valor1) || 0; // Precio SIN IVA
            const camp2 = parseFloat(item.camp2) || 0; // Alícuota IVA decimal
            const descEsp = parseFloat(item.descuento_adicional) || 0;

            // Convertir camp2 a porcentaje para mostrar
            const ivaPorcentaje = camp2 * 100; // 0.210 -> 21, 0.105 -> 10.5

            // Precios SIN IVA
            const precioUnitario = valor1;
            const subtotalLinea = cantidad * valor1;

            const extraStyle = item.isKit ? 'color: #475569; font-style: italic;' : '';
            const badgeDescEsp = descEsp > 0
                ? `<span class="badge-descuento-linea" style="display: block; font-size: 0.82em; color: #15803d; font-weight: 600; margin-top: 3px;">🏷️ Bonificación especial: ${formatearNumero(descEsp)}% (Desc. total aplicado: ${formatearNumero(descGeneralPct + descEsp)}%)</span>`
                : '';

            return `
                <tr style="${extraStyle}">
                    <td>
                        <span class="articulo-descripcion">${escapeHtml(item.descripcionMostrar)}</span>
                        ${badgeDescEsp}
                    </td>
                    <td class="text-center">${formatearNumero(cantidad)}</td>
                    <td class="text-right">$ ${formatearNumero(precioUnitario)}</td>
                    <td class="text-center">${formatearNumero(ivaPorcentaje)}%</td>
                    <td class="text-right">$ ${formatearNumero(subtotalLinea)}</td>
                </tr>
            `;
        }).join('');

    } else {
        // FORMATO B: Sin columna IVA
        tbodyIncluido.innerHTML = detallesProcesados.map(item => {
            const cantidad = parseFloat(item.cantidad) || 0;
            const valor1 = parseFloat(item.valor1) || 0; // Precio SIN IVA
            const camp2 = parseFloat(item.camp2) || 0; // Alícuota IVA decimal
            const descEsp = parseFloat(item.descuento_adicional) || 0;

            // Precios CON IVA incluido
            const precioUnitario = valor1 * (1 + camp2);
            const subtotalLinea = cantidad * precioUnitario;

            const extraStyle = item.isKit ? 'color: #475569; font-style: italic;' : '';
            const badgeDescEsp = descEsp > 0
                ? `<span class="badge-descuento-linea" style="display: block; font-size: 0.82em; color: #15803d; font-weight: 600; margin-top: 3px;">🏷️ Bonificación especial: ${formatearNumero(descEsp)}% (Desc. total aplicado: ${formatearNumero(descGeneralPct + descEsp)}%)</span>`
                : '';

            return `
                <tr style="${extraStyle}">
                    <td>
                        <span class="articulo-descripcion">${escapeHtml(item.descripcionMostrar)}</span>
                        ${badgeDescEsp}
                    </td>
                    <td class="text-center">${formatearNumero(cantidad)}</td>
                    <td class="text-right">$ ${formatearNumero(precioUnitario)}</td>
                    <td class="text-right">$ ${formatearNumero(subtotalLinea)}</td>
                </tr>
            `;
        }).join('');
    }

    console.log(`✅ [IMPRIMIR-PRESUPUESTO] Artículos renderizados en formato: ${formatoActual}`);
}

/**
 * Renderiza la sección de Faltantes (Sin Disponibilidad)
 */
function renderizarFaltantes(detallesSinStock) {
    console.log('🎨 [IMPRIMIR-PRESUPUESTO] Renderizando faltantes...');
    const tbodyFaltantes = document.getElementById('articulos-tbody-faltantes');
    if (!tbodyFaltantes) return;

    if (!detallesSinStock || detallesSinStock.length === 0) {
        tbodyFaltantes.innerHTML = '<tr><td colspan="3" class="text-center">No hay artículos faltantes registrados.</td></tr>';
        return;
    }

    tbodyFaltantes.innerHTML = detallesSinStock.map(item => {
        const cantidad = parseFloat(item.cantidad) || 0;
        const descripcion = item.descripcion || item.articulo || 'Sin descripción';

        return `
            <tr>
                <td>
                    <span class="articulo-descripcion" style="color:#d35400;">${escapeHtml(descripcion)}</span>
                </td>
                <td class="text-center" style="color:#d35400;">${cantidad}</td>
                <td class="text-right" style="color:#7f8c8d; font-style: italic; font-size: 0.9em;">Sin disponibilidad</td>
            </tr>
        `;
    }).join('');
}

/**
 * Toggle section faltantes via checkbox
 */
window.toggleFaltantes = function() {
    const chk = document.getElementById('chk-faltantes');
    const seccionFaltantes = document.getElementById('faltantes-section');
    if (!chk || !seccionFaltantes) return;

    if (chk.checked && presupuestoData && presupuestoData.detalles_sin_stock && presupuestoData.detalles_sin_stock.length > 0) {
        seccionFaltantes.style.display = 'block';
    } else {
        seccionFaltantes.style.display = 'none';
    }
};

/**
 * Renderizar totales según formato seleccionado
 */
function renderizarTotales(presupuesto, totales) {
    console.log(`🔍 [IMPRIMIR-PRESUPUESTO] Renderizando totales en formato: ${formatoActual}`);

    const detalles = presupuestoData.detalles;

    if (formatoActual === 'IVA_DISCRIMINADO') {
        // FORMATO A: IVA DISCRIMINADO (modelo actual)
        renderizarTotalesDiscriminado(presupuesto, detalles);
    } else {
        // FORMATO B: IVA INCLUIDO (nuevo modelo)
        renderizarTotalesIncluido(presupuesto, detalles);
    }
}

/**
 * Renderizar totales con IVA DISCRIMINADO
 */
function renderizarTotalesDiscriminado(presupuesto, detalles) {
    console.log('📊 [TOTALES-DISCRIMINADO] Calculando totales con IVA discriminado...');

    // 1. SUBTOTAL GENERAL (suma de cantidad * valor1 de cada línea)
    const subtotalGeneral = detalles.reduce((total, item) => {
        const cantidad = parseFloat(item.cantidad) || 0;
        const valor1 = parseFloat(item.valor1) || 0;
        return total + (cantidad * valor1);
    }, 0);

    console.log('📊 [TOTALES-DISCRIMINADO] Subtotal General:', subtotalGeneral);

    // 2. DESCUENTOS
    const descuentoDecimal = parseFloat(presupuesto.descuento) || 0;
    const descuentoPorcentaje = descuentoDecimal * 100; // 0.05 -> 5%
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

    console.log('📊 [TOTALES-DISCRIMINADO] Descuentos:', {
        generalPct: descuentoPorcentaje,
        montoGeneral: montoDescuentoGeneral,
        montoEspeciales: montoDescuentosEspeciales,
        baseConDescuento
    });

    // 3. IVA POR ALÍCUOTA (21% y 10.5%)
    let iva21Total = 0;
    let iva105Total = 0;

    detalles.forEach(item => {
        const cantidad = parseFloat(item.cantidad) || 0;
        const valor1 = parseFloat(item.valor1) || 0;
        const camp2 = parseFloat(item.camp2) || 0; // Alícuota IVA como decimal
        const descEsp = parseFloat(item.descuento_adicional) || 0;

        // Subtotal de la línea
        const subtotalLinea = cantidad * valor1;
        const descTotalLinea = (descuentoPorcentaje + descEsp) / 100;

        // Base de cálculo (con descuento total aplicado a esta línea)
        const baseLinea = descTotalLinea > 0
            ? subtotalLinea * (1 - descTotalLinea)
            : subtotalLinea;

        // IVA de la línea
        const ivaLinea = baseLinea * camp2;

        // Acumular por alícuota
        if (Math.abs(camp2 - 0.210) < 0.001) {
            // IVA 21%
            iva21Total += ivaLinea;
        } else if (Math.abs(camp2 - 0.105) < 0.001) {
            // IVA 10.5%
            iva105Total += ivaLinea;
        }
    });

    console.log('📊 [TOTALES-DISCRIMINADO] IVA:', {
        iva21: iva21Total,
        iva105: iva105Total
    });

    // 4. TOTAL FINAL
    const totalFinal = baseConDescuento + iva21Total + iva105Total;
    ultimoTotalFinalCalculado = totalFinal;

    console.log('📊 [TOTALES-DISCRIMINADO] Total Final:', totalFinal);

    // ACTUALIZAR UI
    document.getElementById('total-subtotal').textContent = `$ ${formatearNumero(subtotalGeneral)}`;

    // Mostrar descuento general solo si existe
    if (descuentoPorcentaje > 0) {
        document.getElementById('descuento-row').style.display = 'flex';
        document.getElementById('descuento-porcentaje').textContent = formatearNumero(descuentoPorcentaje);
        document.getElementById('total-descuento').textContent = `-$ ${formatearNumero(montoDescuentoGeneral)}`;
    } else {
        document.getElementById('descuento-row').style.display = 'none';
    }

    // Mostrar descuentos especiales solo si existen
    const rowDescEsp = document.getElementById('descuentos-especiales-row');
    if (rowDescEsp) {
        if (montoDescuentosEspeciales > 0) {
            rowDescEsp.style.display = 'flex';
            document.getElementById('total-descuentos-especiales').textContent = `-$ ${formatearNumero(montoDescuentosEspeciales)}`;
        } else {
            rowDescEsp.style.display = 'none';
        }
    }

    // Mostrar IVA 21% solo si existe
    if (iva21Total > 0) {
        document.getElementById('iva-21-row').style.display = 'flex';
        document.getElementById('total-iva-21').textContent = `$ ${formatearNumero(iva21Total)}`;
    } else {
        document.getElementById('iva-21-row').style.display = 'none';
    }

    // Mostrar IVA 10.5% solo si existe
    if (iva105Total > 0) {
        document.getElementById('iva-105-row').style.display = 'flex';
        document.getElementById('total-iva-105').textContent = `$ ${formatearNumero(iva105Total)}`;
    } else {
        document.getElementById('iva-105-row').style.display = 'none';
    }

    document.getElementById('total-final').textContent = `$ ${formatearNumero(totalFinal)}`;

    console.log('✅ [TOTALES-DISCRIMINADO] Totales renderizados correctamente');
}

/**
 * Renderizar totales con IVA INCLUIDO
 */
function renderizarTotalesIncluido(presupuesto, detalles) {
    console.log('💰 [TOTALES-INCLUIDO] Calculando totales con IVA incluido...');

    // 1. SUBTOTAL GENERAL CON IVA (suma de cantidad * valor1 * (1 + camp2))
    const subtotalGeneral = detalles.reduce((total, item) => {
        const cantidad = parseFloat(item.cantidad) || 0;
        const valor1 = parseFloat(item.valor1) || 0;
        const camp2 = parseFloat(item.camp2) || 0;
        const precioConIva = valor1 * (1 + camp2);
        return total + (cantidad * precioConIva);
    }, 0);

    console.log('💰 [TOTALES-INCLUIDO] Subtotal General (con IVA):', subtotalGeneral);

    // 2. DESCUENTOS
    const descuentoDecimal = parseFloat(presupuesto.descuento) || 0;
    const descuentoPorcentaje = descuentoDecimal * 100; // 0.05 -> 5%
    const montoDescuentoGeneral = subtotalGeneral * descuentoDecimal;

    let montoDescuentosEspeciales = 0;
    detalles.forEach(item => {
        const cantidad = parseFloat(item.cantidad) || 0;
        const valor1 = parseFloat(item.valor1) || 0;
        const camp2 = parseFloat(item.camp2) || 0;
        const precioConIva = valor1 * (1 + camp2);
        const descEsp = parseFloat(item.descuento_adicional) || 0;
        if (descEsp > 0) {
            montoDescuentosEspeciales += (cantidad * precioConIva) * (descEsp / 100);
        }
    });

    const totalFinal = subtotalGeneral - montoDescuentoGeneral - montoDescuentosEspeciales;
    ultimoTotalFinalCalculado = totalFinal;

    console.log('💰 [TOTALES-INCLUIDO] Descuentos:', {
        generalPct: descuentoPorcentaje,
        montoGeneral: montoDescuentoGeneral,
        montoEspeciales: montoDescuentosEspeciales,
        totalFinal
    });

    // ACTUALIZAR UI (solo subtotal, descuento y total - SIN filas de IVA)
    document.getElementById('total-subtotal').textContent = `$ ${formatearNumero(subtotalGeneral)}`;

    // Mostrar descuento general solo si existe
    if (descuentoPorcentaje > 0) {
        document.getElementById('descuento-row').style.display = 'flex';
        document.getElementById('descuento-porcentaje').textContent = formatearNumero(descuentoPorcentaje);
        document.getElementById('total-descuento').textContent = `-$ ${formatearNumero(montoDescuentoGeneral)}`;
    } else {
        document.getElementById('descuento-row').style.display = 'none';
    }

    // Mostrar descuentos especiales solo si existen
    const rowDescEsp = document.getElementById('descuentos-especiales-row');
    if (rowDescEsp) {
        if (montoDescuentosEspeciales > 0) {
            rowDescEsp.style.display = 'flex';
            document.getElementById('total-descuentos-especiales').textContent = `-$ ${formatearNumero(montoDescuentosEspeciales)}`;
        } else {
            rowDescEsp.style.display = 'none';
        }
    }

    // OCULTAR filas de IVA en formato incluido
    document.getElementById('iva-21-row').style.display = 'none';
    document.getElementById('iva-105-row').style.display = 'none';

    document.getElementById('total-final').textContent = `$ ${formatearNumero(totalFinal)}`;

    console.log('✅ [TOTALES-INCLUIDO] Totales renderizados correctamente');
}

/**
 * Disparar impresión del navegador
 */
function imprimirPresupuesto() {
    console.log('🖨️ [IMPRIMIR-PRESUPUESTO] Iniciando impresión...');

    // Verificar que hay datos cargados
    if (!presupuestoData) {
        console.error('❌ [IMPRIMIR-PRESUPUESTO] No hay datos para imprimir');
        alert('No hay datos cargados para imprimir');
        return;
    }

    // Delay controlado (500ms) para garantizar el dibujo y flush (Race-condition / batch fixes)
    setTimeout(() => {
        // --- VIGÍA DEPURADOR DE REDERIZADO DE COMANDOS (EVIDENCIA QA) ---
        console.log('🔍 [VIGÍA DEPURADOR] ESTADO DEL DOM ANTES DE IMPRESIÓN');
        
        const header = document.querySelector('.empresa-header');
        if (header) {
            console.log('📌 HEADER (Comando ON):', header.innerHTML.substring(0, 300) + '...');
            const imgStart = document.getElementById('barcode-cmd-iniciar');
            console.log('   -> Imagen START Base64 (Validez):', imgStart ? (imgStart.src.startsWith('data:image') ? 'OK (Base64 Generado)' : 'FALLA (Mala fuente)') : 'NO EXISTE');
        }

        const totalsContainer = document.querySelector('.totales-barcode-container .barcode-left');
        if (totalsContainer) {
            console.log('📌 FOOTER/TOTALES (Comando OFF):', totalsContainer.innerHTML.substring(0, 300) + '...');
            const imgEnd = document.getElementById('barcode-cmd-finalizar');
            console.log('   -> Imagen END Base64 (Validez):', imgEnd ? (imgEnd.src.startsWith('data:image') ? 'OK (Base64 Generado)' : 'FALLA (Mala fuente)') : 'NO EXISTE');
        }
        console.log('========================================================');

        // Disparar diálogo de impresión del navegador
        window.print();
        console.log('✅ [IMPRIMIR-PRESUPUESTO] Diálogo de impresión abierto');
    }, 500);
}

function volverALista() {
    console.log('🔙 [IMPRIMIR-PRESUPUESTO] Volviendo a lista de presupuestos...');

    // Soporte PWA: Volver al menú móvil si vinimos de ahí
    if (new URLSearchParams(window.location.search).get('origen') === 'mobile') {
        window.history.back();
        return;
    }

    // Volver a la página de presupuestos (modo Desktop)
    window.location.href = '/pages/presupuestos.html';
}

/**
 * Mostrar loading
 */
function mostrarLoading() {
    const loadingContainer = document.getElementById('loading-container');
    const contentContainer = document.getElementById('presupuesto-content');
    const errorContainer = document.getElementById('error-container');

    if (loadingContainer) loadingContainer.style.display = 'flex';
    if (contentContainer) contentContainer.style.display = 'none';
    if (errorContainer) errorContainer.style.display = 'none';
}

/**
 * Ocultar loading y mostrar contenido
 */
function ocultarLoading() {
    const loadingContainer = document.getElementById('loading-container');
    const contentContainer = document.getElementById('presupuesto-content');

    if (loadingContainer) loadingContainer.style.display = 'none';
    if (contentContainer) contentContainer.style.display = 'block';
}

/**
 * Mostrar error
 */
function mostrarError(mensaje) {
    console.error('❌ [IMPRIMIR-PRESUPUESTO] Mostrando error:', mensaje);

    const loadingContainer = document.getElementById('loading-container');
    const contentContainer = document.getElementById('presupuesto-content');
    const errorContainer = document.getElementById('error-container');
    const errorMessage = document.getElementById('error-message');

    if (loadingContainer) loadingContainer.style.display = 'none';
    if (contentContainer) contentContainer.style.display = 'none';
    if (errorContainer) errorContainer.style.display = 'flex';
    if (errorMessage) errorMessage.textContent = mensaje;
}

/**
 * Formatear fecha en formato DD/MM/YYYY
 */
function formatearFecha(fechaString) {
    if (!fechaString) return null;

    try {
        // Si es formato YYYY-MM-DD
        if (typeof fechaString === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(fechaString)) {
            const [year, month, day] = fechaString.split('-');
            return `${day}/${month}/${year}`;
        }

        // Fallback para otros formatos
        const fecha = new Date(fechaString);
        const day = String(fecha.getDate()).padStart(2, '0');
        const month = String(fecha.getMonth() + 1).padStart(2, '0');
        const year = fecha.getFullYear();

        return `${day}/${month}/${year}`;
    } catch (error) {
        console.error('❌ [IMPRIMIR-PRESUPUESTO] Error al formatear fecha:', error);
        return fechaString;
    }
}

/**
 * Formatear número con separadores de miles y decimales
 */
function formatearNumero(numero) {
    const num = parseFloat(numero);

    if (isNaN(num)) return '0,00';

    return new Intl.NumberFormat('es-AR', {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2
    }).format(num);
}

/**
 * Escapar HTML para prevenir XSS
 */
function escapeHtml(text) {
    if (!text) return '';

    const div = document.createElement('div');
    div.textContent = text;
    return div.innerHTML;
}

/**
 * Exponer funciones globalmente para uso en HTML
 */
window.imprimirPresupuesto = imprimirPresupuesto;
window.volverALista = volverALista;
window.cambiarFormato = cambiarFormato;
window.enviarPresupuestoWhatsApp = enviarPresupuestoOmnicanal;
window.enviarPresupuestoOmnicanal = enviarPresupuestoOmnicanal;
/**
 * Formateo y Normalización de Teléfonos Argentinos (con soporte AMBA e interior)
 */
const PREFIJOS_3 = new Set([
    '221', '223', '261', '264', '280', '291', '299',
    '341', '342', '343', '351', '353', '358', '362', '370', '376', '379',
    '381', '383', '385', '387', '388'
]);

function stripLocal15(numberStr) {
    if (!numberStr) return '';
    if (numberStr.startsWith('11') && numberStr.length === 10 && numberStr.substring(2, 4) === '15') {
        return '11' + numberStr.substring(4);
    }
    const prefix3 = numberStr.substring(0, 3);
    if (numberStr.length === 12 && numberStr.substring(3, 5) === '15') {
        return prefix3 + numberStr.substring(5);
    }
    const prefix4 = numberStr.substring(0, 4);
    if (numberStr.length === 12 && numberStr.substring(4, 6) === '15') {
        return prefix4 + numberStr.substring(6);
    }
    return numberStr;
}

function cleanInputForFormatting(val) {
    let clean = (val || '').replace(/\D/g, '');
    if (clean.startsWith('540')) {
        clean = '549' + clean.substring(3);
    } else if (clean.startsWith('54') && clean.length > 2 && !clean.startsWith('549')) {
        clean = '549' + clean.substring(2);
    }
    if (!clean.startsWith('54') && clean.startsWith('0') && clean.length > 1) {
        clean = clean.substring(1);
    }
    clean = stripLocal15(clean);
    return clean;
}

function formatArgentinePhone(cleanDigits) {
    if (!cleanDigits) return '';
    let isInternational = false;
    let base = cleanDigits;
    
    if (cleanDigits.startsWith('549')) {
        isInternational = true;
        base = cleanDigits.substring(3);
    } else if (cleanDigits.startsWith('54')) {
        isInternational = true;
        base = cleanDigits.substring(2);
    }
    
    let formattedBase = '';
    if (base.startsWith('11')) {
        const area = base.substring(0, 2);
        const sub = base.substring(2);
        if (sub.length > 4) {
            formattedBase = `(${area}) ${sub.substring(0, 4)}-${sub.substring(4, 8)}`;
        } else if (sub.length > 0) {
            formattedBase = `(${area}) ${sub}`;
        } else {
            formattedBase = `(${area})`;
        }
    } else {
        let prefixLength = 4;
        if (base.length >= 3) {
            const prefix3 = base.substring(0, 3);
            if (PREFIJOS_3.has(prefix3)) {
                prefixLength = 3;
            }
        }
        
        const area = base.substring(0, prefixLength);
        const sub = base.substring(prefixLength);
        
        if (prefixLength === 3) {
            if (sub.length > 3) {
                formattedBase = `(${area}) ${sub.substring(0, 3)}-${sub.substring(3, 7)}`;
            } else if (sub.length > 0) {
                formattedBase = `(${area}) ${sub}`;
            } else if (area.length > 0) {
                formattedBase = `(${area})`;
            }
        } else {
            if (sub.length > 2) {
                formattedBase = `(${area}) ${sub.substring(0, 2)}-${sub.substring(2, 6)}`;
            } else if (sub.length > 0) {
                formattedBase = `(${area}) ${sub}`;
            } else if (area.length > 0) {
                formattedBase = `(${area})`;
            }
        }
    }
    
    if (isInternational) {
        return `+54 9 ${formattedBase}`;
    }
    return formattedBase;
}

/**
 * Resuelve el teléfono de WhatsApp del cliente
 */
function resolverTelefonoCliente(presupuesto) {
    let telefono = '';
    
    // 1. Preferir whatsapp configurado en Bunker
    if (presupuesto.whatsapp_bunker) {
        telefono = presupuesto.whatsapp_bunker;
    } else {
        // 2. Si no, celular o telefono de lomasoft
        telefono = presupuesto.celular || presupuesto.telefono || '';
    }

    // 3. Si es un JSON array de contactos múltiples
    if (telefono && telefono.trim().startsWith('[')) {
        try {
            const contactos = JSON.parse(telefono);
            telefono = contactos.map(c => c.numero || c.celular || '').filter(n => n && n.trim()).join(', ');
        } catch (e) {
            console.error('Error parseando JSON de contactos:', e);
        }
    }

    return telefono.trim();
}

/**
 * Genera el PDF del presupuesto en el backend y lo envía por WhatsApp y/o Email usando los servicios del puerto 3004/3003
 */
async function enviarPresupuestoOmnicanal() {
    console.log('📤 [OMNICANAL-FRONT] Iniciando flujo de despacho omnicanal...');

    const esConsolidado = vistaActual === 'consolidado_nodo';
    const esMarcaBlanca = vistaActual === 'nodo_vecino_b2c';

    if (esConsolidado) {
        if (!consolidadoData || !consolidadoData.nodo) {
            Swal.fire({ icon: 'error', title: 'Error', text: 'No hay datos del consolidado cargados' });
            return;
        }
    } else if (!presupuestoData || !presupuestoData.presupuesto) {
        Swal.fire({
            icon: 'error',
            title: 'Error',
            text: 'No hay datos de presupuesto cargados'
        });
        return;
    }

    const nr = presupuestoData?.nodo_resumen || null;
    const presupuesto = esConsolidado
        ? {
            id: consolidadoIdsParam,
            nombre_cliente: consolidadoData.nodo.nombre_marca || 'Nodo',
            concepto: consolidadoData.nodo.nombre_marca || 'Nodo',
            whatsapp_bunker: consolidadoData.nodo.whatsapp_bunker || '',
            email_bunker: consolidadoData.nodo.email_bunker || '',
            canal_envio_preferido: consolidadoData.nodo.canal_envio_preferido || 'ambos',
            bunker_cliente_id: null
        }
        : presupuestoData.presupuesto;

    // Generar mensaje por defecto bajo principio de economía extrema (o Marca Blanca según corresponda)
    const isSoloLista = document.getElementById('chk-solo-lista')?.checked || false;
    const isPromos = document.getElementById('chk-promos')?.checked || false;
    const isPagos = document.getElementById('chk-pagos')?.checked || false;
    const isIntereses = document.getElementById('chk-intereses')?.checked || false;
    const isSaldo = Boolean(document.getElementById('chk-saldo')?.checked) && !isSoloLista && !esMarcaBlanca && !esConsolidado;

    let defaultMensaje = '';
    if (esConsolidado) {
        const marcaCons = consolidadoData.nodo?.nombre_marca || 'el Nodo';
        const cantOps = consolidadoData.totales_consolidado?.cantidad_pedidos || (consolidadoData.pedidos || []).length;
        defaultMensaje = `Consolidado LAMDA → ${marcaCons} (${cantOps} ops.).\nMuchas gracias.`;
    } else if (esMarcaBlanca && nr) {
        const em = nr.emisor_marca_blanca || nr.nodo || {};
        const vec = nr.vecino || {};
        const marcaClean = String(em.nombre_marca || 'nuestra tienda').replace(/lamda/gi, '').trim() || 'nuestra tienda';
        const codPedClean = String(nr.codigo_pedido || presupuestoId || '').replace(/lamda/gi, '').trim();
        const vecClean = String(vec.nombre || '').replace(/lamda/gi, '').trim();
        defaultMensaje = `Hola${vecClean ? ' ' + vecClean : ''}, resumen de tu pedido ${codPedClean} de ${marcaClean}.\nMuchas gracias.`;
    } else if (vistaActual === 'lamda_nodo' && nr) {
        defaultMensaje = `Pedido B2B ${nr.codigo_pedido || ('#' + presupuestoId)} — ${nr.nodo?.nombre_marca || 'Nodo'}.\nMuchas gracias.`;
    } else {
        const esPedidoPresu = String(presupuesto.estado || '').trim().toLowerCase() === 'pedido';
        const esOrdenRetiro = presupuesto.estado === 'Orden de Retiro' || presupuesto.tipo_comprobante === 'Orden de Retiro';
        const helperEc = window.PresupuestoEstadoCuentaHelper;
        const totalActual = (Number.isFinite(ultimoTotalFinalCalculado) && ultimoTotalFinalCalculado > 0)
            ? ultimoTotalFinalCalculado
            : (extrasData?.estado_cuenta?.total_presupuesto_calculado || 0);
        if (helperEc && typeof helperEc.construirMensajeWhatsappPresupuesto === 'function') {
            defaultMensaje = helperEc.construirMensajeWhatsappPresupuesto({
                numero: presupuestoId,
                esPedido: esPedidoPresu,
                esOrdenRetiro,
                incluirEstadoCuenta: isSaldo,
                estadoCuenta: isSaldo ? (extrasData?.estado_cuenta || null) : null,
                totalPresupuesto: totalActual
            });
        } else {
            defaultMensaje = esOrdenRetiro
                ? `Orden de Retiro Nº ${presupuestoId}.\nMuchas gracias.`
                : `${esPedidoPresu ? 'Pedido' : 'Presupuesto'} Nº ${presupuestoId}.\nMuchas gracias.`;
        }
    }

    // 1. Recuperar y parsear contactos de WhatsApp
    let contacts = [];
    let emails = [];
    if (esMarcaBlanca && nr && nr.vecino) {
        const telVec = String(nr.vecino.telefono || '').trim();
        const emailVec = String(nr.vecino.email || '').trim();
        if (telVec) {
            contacts = [{ numero: telVec, nombre: nr.vecino.nombre || 'Cliente', cargo: 'Comprador', default_presupuesto: true }];
        }
        if (emailVec && emailVec.includes('@')) {
            emails = [{ email: emailVec, nombre: nr.vecino.nombre || 'Cliente', cargo: 'Comprador', default_presupuesto: true }];
        }
    } else {
        const rawWp = (presupuesto.whatsapp_bunker || '').trim();
        if (rawWp.startsWith('[')) {
            try { contacts = JSON.parse(rawWp); } catch(e) {}
        }
        if (!Array.isArray(contacts) || contacts.length === 0) {
            const rawPhone = rawWp || presupuesto.celular || presupuesto.telefono || '';
            contacts = rawPhone.split(',').map(num => ({
                numero: num.trim(),
                nombre: '',
                cargo: ''
            })).filter(c => c.numero);
        }

        const rawEmail = (presupuesto.email_bunker || '').trim();
        if (rawEmail.startsWith('[')) {
            try { emails = JSON.parse(rawEmail); } catch(e) {}
        }
        if (!Array.isArray(emails) || emails.length === 0) {
            const rawEmailStr = rawEmail || presupuesto.email || '';
            emails = rawEmailStr.split(',').map(em => ({
                email: em.trim(),
                nombre: '',
                cargo: ''
            })).filter(e => e.email);
        }
    }
    contacts = contacts.filter(c => c && c.numero && typeof c.numero === 'string' && c.numero.replace(/\D/g, '').length >= 6);
    emails = emails.filter(e => e && e.email && typeof e.email === 'string' && e.email.includes('@') && e.email !== '[]' && e.email.trim().length > 0);

    // 3. Evaluar destinatarios predeterminados para el tildado inicial
    // ¿Existe configuración explícita guardada para presupuestos en los contactos?
    const hasWpPresupuestoConfig = contacts.some(c => typeof c.default_presupuesto === 'boolean');
    const hasEmailPresupuestoConfig = emails.some(e => typeof e.default_presupuesto === 'boolean');

    const hasWpGeneralConfig = !hasWpPresupuestoConfig && contacts.some(c => typeof c.default === 'boolean');
    const hasEmailGeneralConfig = !hasEmailPresupuestoConfig && emails.some(e => typeof e.default === 'boolean');

    const canalPreferido = (presupuesto.canal_envio_preferido || '').toLowerCase();

    // 4. Construir contenido HTML de selección (Diseño doble columna indexado por checkboxes)
    let htmlContent = `
        <div style="text-align: left; font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif;">
            <p style="margin-bottom: 15px; font-size: 14px; color: #4b5563; font-weight: 500;">
                Seleccione los canales y destinatarios para enviar el presupuesto:
            </p>
            <div style="display: flex; gap: 20px; margin-bottom: 15px;">
                <!-- Columna WhatsApp -->
                <div style="flex: 1; min-width: 0;">
                    <div style="font-size: 12px; font-weight: 700; color: #10b981; text-transform: uppercase; margin-bottom: 8px; border-bottom: 2px solid #10b981; padding-bottom: 4px; display: flex; align-items: center; gap: 6px;">
                        <span>📱 WhatsApp</span>
                    </div>
                    <div id="swal-wp-list" style="display: flex; flex-direction: column; gap: 8px; max-height: 200px; overflow-y: auto; padding: 4px; border: 1px solid #e2e8f0; border-radius: 6px; background: #f9fafb;">
    `;

    if (contacts.length === 0) {
        htmlContent += `
            <div class="empty-placeholder" style="padding: 10px; font-size: 12px; color: #94a3b8; text-align: center;">
                No hay contactos de WhatsApp cargados.
            </div>
        `;
    } else {
        contacts.forEach((c, index) => {
            const silenciado = c.silenciado_global === true;
            let isChecked = false;
            if (!silenciado) {
                if (hasWpPresupuestoConfig) {
                    isChecked = (c.default_presupuesto === true);
                } else if (hasWpGeneralConfig) {
                    isChecked = (c.default === true);
                } else {
                    isChecked = (canalPreferido !== 'email');
                }
            }

            const formattedNum = c.numero.replace(/\D/g, '');
            let displayNum = c.numero;
            if (formattedNum.length === 10) {
                displayNum = `(${formattedNum.substring(0,3)}) ${formattedNum.substring(3,6)}-${formattedNum.substring(6,10)}`;
            } else if (formattedNum.length === 13 && formattedNum.startsWith('549')) {
                displayNum = `+54 9 (${formattedNum.substring(3,6)}) ${formattedNum.substring(6,9)}-${formattedNum.substring(9,13)}`;
            }
            
            const labelText = c.nombre 
                ? `<strong>${c.nombre}</strong>${c.cargo ? ` <span style="font-size: 9px; background: #e0f2fe; color: #0369a1; padding: 1px 4px; border-radius: 3px; font-weight: 600; text-transform: uppercase; margin-left: 4px;">${c.cargo}</span>` : ''}`
                : `Contacto #${index + 1}`;
            const badgeSil = silenciado
                ? ` <span style="font-size: 9px; background: #fef3c7; color: #92400e; border: 1px solid #f59e0b; padding: 1px 4px; border-radius: 3px; font-weight: 800; margin-left: 4px;">🔇 Sin automáticos</span>`
                : '';

            htmlContent += `
                <label style="display: flex; align-items: flex-start; gap: 8px; padding: 8px; border: 1px solid ${silenciado ? '#fed7aa' : '#e5e7eb'}; border-radius: 6px; background: ${silenciado ? '#fff7ed' : '#fff'}; cursor: ${silenciado ? 'not-allowed' : 'pointer'}; opacity: ${silenciado ? '0.68' : '1'}; margin-bottom: 0; box-shadow: 0 1px 2px rgba(0,0,0,0.05);">
                    <input type="checkbox" class="swal-contact-wp-chk" value="${c.numero}" ${isChecked ? 'checked' : ''} ${silenciado ? 'disabled' : ''} style="margin-top: 3px; cursor: ${silenciado ? 'not-allowed' : 'pointer'}; width: 15px; height: 15px;">
                    <div style="flex: 1; min-width: 0;">
                        <div style="font-size: 12px; color: #1f2937; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">${labelText}${badgeSil}</div>
                        <div style="font-size: 11px; color: #6b7280;">📱 ${displayNum}</div>
                    </div>
                </label>
            `;
        });
    }

    htmlContent += `
                    </div>
                </div>
                
                <!-- Columna Correo -->
                <div style="flex: 1; min-width: 0;">
                    <div style="font-size: 12px; font-weight: 700; color: #6366f1; text-transform: uppercase; margin-bottom: 8px; border-bottom: 2px solid #6366f1; padding-bottom: 4px; display: flex; align-items: center; gap: 6px;">
                        <span>📧 Correo</span>
                    </div>
                    <div id="swal-email-list" style="display: flex; flex-direction: column; gap: 8px; max-height: 200px; overflow-y: auto; padding: 4px; border: 1px solid #e2e8f0; border-radius: 6px; background: #f9fafb;">
    `;

    if (emails.length === 0) {
        htmlContent += `
            <div class="empty-placeholder" style="padding: 10px; font-size: 12px; color: #94a3b8; text-align: center;">
                No hay correos cargados.
            </div>
        `;
    } else {
        emails.forEach((e, index) => {
            const silenciado = e.silenciado_global === true;
            let isChecked = false;
            if (!silenciado) {
                if (hasEmailPresupuestoConfig) {
                    // Se respeta fielmente lo configurado por el usuario (si guardó false, NO se tilda)
                    isChecked = (e.default_presupuesto === true);
                } else if (hasEmailGeneralConfig) {
                    isChecked = (e.default === true);
                } else {
                    if (canalPreferido === 'email' || canalPreferido === 'ambos') {
                        isChecked = true;
                    } else if (canalPreferido === 'whatsapp') {
                        isChecked = false;
                    } else {
                        isChecked = (contacts.filter(x => x.silenciado_global !== true).length === 0);
                    }
                }
            }

            const labelText = e.nombre 
                ? `<strong>${e.nombre}</strong>${e.cargo ? ` <span style="font-size: 9px; background: #e0e7ff; color: #4338ca; padding: 1px 4px; border-radius: 3px; font-weight: 600; text-transform: uppercase; margin-left: 4px;">${e.cargo}</span>` : ''}`
                : `Correo #${index + 1}`;
            const badgeSil = silenciado
                ? ` <span style="font-size: 9px; background: #fef3c7; color: #92400e; border: 1px solid #f59e0b; padding: 1px 4px; border-radius: 3px; font-weight: 800; margin-left: 4px;">🔇 Sin automáticos</span>`
                : '';

            htmlContent += `
                <label style="display: flex; align-items: flex-start; gap: 8px; padding: 8px; border: 1px solid ${silenciado ? '#fed7aa' : '#e5e7eb'}; border-radius: 6px; background: ${silenciado ? '#fff7ed' : '#fff'}; cursor: ${silenciado ? 'not-allowed' : 'pointer'}; opacity: ${silenciado ? '0.68' : '1'}; margin-bottom: 0; box-shadow: 0 1px 2px rgba(0,0,0,0.05);">
                    <input type="checkbox" class="swal-contact-email-chk" value="${e.email}" ${isChecked ? 'checked' : ''} ${silenciado ? 'disabled' : ''} style="margin-top: 3px; cursor: ${silenciado ? 'not-allowed' : 'pointer'}; width: 15px; height: 15px;">
                    <div style="flex: 1; min-width: 0;">
                        <div style="font-size: 12px; color: #1f2937; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">${labelText}${badgeSil}</div>
                        <div style="font-size: 11px; color: #6b7280; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">📧 ${e.email}</div>
                    </div>
                </label>
            `;
        });
    }

    htmlContent += `
                    </div>
                </div>
            </div>
            
            <!-- Campos adicionales rápidos -->
            <div style="display: flex; gap: 20px; margin-top: 15px; padding-top: 10px; border-top: 1px dashed #cbd5e1;">
                <div style="flex: 1;">
                    <label style="display: block; font-size: 12px; font-weight: 600; color: #4b5563; margin-bottom: 4px;">
                        Otro número (opcional para este envío):
                    </label>
                    <input type="text" id="swal-custom-phone" placeholder="Ej: (221) 661-5746" style="width: 100%; padding: 8px; border: 1px solid #d1d5db; border-radius: 4px; font-size: 12px; box-sizing: border-box;">
                </div>
                <div style="flex: 1;">
                    <label style="display: block; font-size: 12px; font-weight: 600; color: #4b5563; margin-bottom: 4px;">
                        Otro correo (opcional para este envío):
                    </label>
                    <input type="text" id="swal-custom-email" placeholder="Ej: admin@cliente.com" style="width: 100%; padding: 8px; border: 1px solid #d1d5db; border-radius: 4px; font-size: 12px; box-sizing: border-box;">
                </div>
            </div>

            ${esMarcaBlanca || esConsolidado ? '' : `
            <!-- Sección: Cargar Nuevo Contacto Directo a la Ficha -->
            <div style="margin-top: 14px; background: #f8fafc; border: 1px solid #cbd5e1; border-radius: 8px; overflow: hidden;">
                <div id="toggle-nuevo-contacto-presupuesto" style="padding: 9px 12px; background: #f1f5f9; cursor: pointer; display: flex; justify-content: space-between; align-items: center; user-select: none;">
                    <span style="font-size: 12px; font-weight: 700; color: #1e293b; display: flex; align-items: center; gap: 6px;">
                        <span style="color: #6366f1;">➕</span> Cargar nuevo contacto para este cliente
                    </span>
                    <span id="icon-toggle-nuevo-contacto-presupuesto" style="font-size: 11px; color: #64748b; font-weight: 600;">▼ Desplegar</span>
                </div>
                <div id="form-nuevo-contacto-presupuesto" style="display: none; padding: 12px; flex-direction: column; gap: 8px;">
                    <div style="display: flex; gap: 8px;">
                        <div style="flex: 1;">
                            <label style="display: block; font-size: 11px; font-weight: 600; color: #475569; margin-bottom: 2px;">Nombre:</label>
                            <input type="text" id="swal-presupuesto-nuevo-nombre" placeholder="Ej: Micaela" style="width: 100%; font-size: 12px; height: 30px; border: 1px solid #cbd5e1; border-radius: 4px; padding: 0 8px; box-sizing: border-box;">
                        </div>
                        <div style="flex: 1;">
                            <label style="display: block; font-size: 11px; font-weight: 600; color: #475569; margin-bottom: 2px;">Cargo / Rol:</label>
                            <input type="text" id="swal-presupuesto-nuevo-cargo" placeholder="Ej: Dueña, Administración" style="width: 100%; font-size: 12px; height: 30px; border: 1px solid #cbd5e1; border-radius: 4px; padding: 0 8px; box-sizing: border-box;">
                        </div>
                    </div>
                    <div style="display: flex; gap: 8px;">
                        <div style="flex: 1;">
                            <label style="display: block; font-size: 11px; font-weight: 600; color: #10b981; margin-bottom: 2px;">📱 WhatsApp (con máscara):</label>
                            <input type="text" id="swal-presupuesto-nuevo-wp" placeholder="(221) 305-1684" style="width: 100%; font-size: 12px; height: 30px; border: 1px solid #cbd5e1; border-radius: 4px; padding: 0 8px; box-sizing: border-box;">
                        </div>
                        <div style="flex: 1;">
                            <label style="display: block; font-size: 11px; font-weight: 600; color: #6366f1; margin-bottom: 2px;">📧 Correo (opcional):</label>
                            <input type="email" id="swal-presupuesto-nuevo-email" placeholder="ejemplo@cliente.com" style="width: 100%; font-size: 12px; height: 30px; border: 1px solid #cbd5e1; border-radius: 4px; padding: 0 8px; box-sizing: border-box;">
                        </div>
                    </div>
                    <div style="display: flex; justify-content: flex-end; align-items: center; margin-top: 4px; padding-top: 4px;">
                        <button type="button" id="btn-guardar-nuevo-contacto-presupuesto" style="background: #10b981; color: white; border: none; border-radius: 5px; padding: 6px 14px; font-size: 12px; font-weight: 600; cursor: pointer; display: inline-flex; align-items: center; gap: 5px; box-shadow: 0 1px 2px rgba(0,0,0,0.1);">
                            <span>💾</span> Guardar en Búnker y seleccionar
                        </button>
                    </div>
                    <div id="swal-presupuesto-nuevo-feedback" style="display: none; font-size: 11.5px; font-weight: 600; padding: 6px 10px; border-radius: 4px; text-align: center; margin-top: 4px;"></div>
                </div>
            </div>
            `}
            
            <!-- Previsualizador y Editor de Mensaje -->
            <div style="margin-top: 15px; padding-top: 10px; border-top: 1px dashed #cbd5e1; text-align: left;">
                <label for="swal-mensaje-texto" style="display: block; font-size: 12px; font-weight: 600; color: #4b5563; margin-bottom: 6px;">
                    📝 Mensaje (Editable${esMarcaBlanca ? ' — 100% Marca Blanca' : ''}):
                </label>
                <textarea id="swal-mensaje-texto" style="width: 100%; height: 90px; padding: 8px; border: 1px solid #d1d5db; border-radius: 6px; font-size: 12px; font-family: inherit; box-sizing: border-box; resize: vertical; line-height: 1.4;">${defaultMensaje}</textarea>
                <span style="font-size: 10px; color: #94a3b8; margin-top: 4px; display: block;">${esMarcaBlanca ? '* Estrictamente Marca Blanca: no incluya menciones internas en el mensaje al comprador.' : '* Puede modificar este texto para personalizar el mensaje.'}</span>
            </div>
            
            <p style="margin-top: 12px; font-size: 10.5px; color: #94a3b8; font-style: italic; line-height: 1.2; margin-bottom: 0;">
                * Si no selecciona ningún destinatario, se procederá con la descarga local directa del documento.
            </p>
    `;

    if (!esMarcaBlanca && !esConsolidado && presupuesto && presupuesto.bunker_cliente_id) {
        htmlContent += `
            <div style="margin-top: 15px; padding-top: 12px; border-top: 1px dashed #cbd5e1; display: flex; flex-direction: column; gap: 8px;">
                <div style="display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 10px;">
                    <label style="display: flex; align-items: center; gap: 8px; cursor: pointer; font-size: 12px; color: #475569; margin-bottom: 0;">
                        <input type="checkbox" id="swal-save-default" style="width: 16px; height: 16px; cursor: pointer;">
                        <span>Guardar esta selección como predeterminados al enviar</span>
                    </label>
                    <button type="button" id="btn-guardar-predeterminados-manual" style="background: #f8fafc; color: #334155; border: 1px solid #cbd5e1; border-radius: 6px; padding: 6px 12px; font-size: 11.5px; font-weight: 600; cursor: pointer; display: inline-flex; align-items: center; gap: 6px; transition: all 0.2s ease;">
                        <span>💾</span> Guardar como predeterminados
                    </button>
                </div>
                <div id="swal-save-feedback" style="display: none; font-size: 11.5px; font-weight: 500; padding: 6px 10px; border-radius: 4px; text-align: center;"></div>
            </div>
        `;
    }

    htmlContent += `</div>`;

    // Función auxiliar resiliente para persistir contactos predeterminados en Base de Datos (Logística Bunker)
    const guardarContactosPredeterminados = async (selectedWpArr, selectedEmailArr, customPhoneStr = '', customEmailStr = '') => {
        if (!presupuesto || !presupuesto.bunker_cliente_id) {
            console.warn('⚠️ [OMNICANAL-FRONT] No hay bunker_cliente_id disponible para guardar predeterminados.');
            return false;
        }

        // Mapear contactos existentes de WhatsApp
        const finalWpMap = new Map();
        contacts.forEach(c => {
            const isSelected = selectedWpArr.some(num => String(num).trim() === String(c.numero).trim() || String(num).replace(/\D/g, '') === String(c.numero).replace(/\D/g, ''));
            finalWpMap.set(c.numero, {
                ...c,
                default_presupuesto: isSelected
            });
        });

        // Si se ingresó otro número manual, agregarlo a la lista de contactos como predeterminado
        if (customPhoneStr) {
            const cleaned = customPhoneStr.replace(/[^\d,]/g, '');
            if (cleaned) {
                cleaned.split(',').map(n => n.trim()).filter(n => n.length >= 6).forEach(num => {
                    if (finalWpMap.has(num)) {
                        finalWpMap.get(num).default_presupuesto = true;
                    } else {
                        finalWpMap.set(num, {
                            numero: num,
                            nombre: '',
                            cargo: '',
                            default_factura: false,
                            default_presupuesto: true
                        });
                    }
                });
            }
        }

        // Mapear contactos existentes de Email
        const finalEmailMap = new Map();
        emails.forEach(e => {
            const key = (e.email || '').toLowerCase().trim();
            if (key) {
                const isSelected = selectedEmailArr.some(em => String(em).toLowerCase().trim() === key);
                finalEmailMap.set(key, {
                    ...e,
                    default_presupuesto: isSelected
                });
            }
        });

        // Si se ingresó otro correo manual, agregarlo a la lista de correos como predeterminado
        if (customEmailStr) {
            customEmailStr.split(',').map(em => em.trim()).filter(em => em.includes('@') && em !== '[]').forEach(em => {
                const key = em.toLowerCase();
                if (finalEmailMap.has(key)) {
                    finalEmailMap.get(key).default_presupuesto = true;
                } else {
                    finalEmailMap.set(key, {
                        email: em,
                        nombre: '',
                        cargo: '',
                        default_factura: false,
                        default_presupuesto: true
                    });
                }
            });
        }

        const updatedWpContacts = Array.from(finalWpMap.values());
        const updatedEmailContacts = Array.from(finalEmailMap.values());

        // Determinar canal preferido coherente
        let canalPreferido = 'ambos';
        const hasSelectedWp = updatedWpContacts.some(c => c.default_presupuesto === true);
        const hasSelectedEmail = updatedEmailContacts.some(e => e.default_presupuesto === true);
        if (hasSelectedWp && !hasSelectedEmail) {
            canalPreferido = 'whatsapp';
        } else if (!hasSelectedWp && hasSelectedEmail) {
            canalPreferido = 'email';
        } else if (!hasSelectedWp && !hasSelectedEmail) {
            canalPreferido = 'whatsapp';
        }

        const payload = {
            whatsapp_facturas: JSON.stringify(updatedWpContacts),
            email_facturas: JSON.stringify(updatedEmailContacts),
            canal_envio_preferido: canalPreferido
        };

        let response = null;
        // Intento 1: A través de ruta relativa (proxy Express en presupuestos)
        try {
            response = await fetch(`/api/logistica/bunker/clientes/${presupuesto.bunker_cliente_id}/whatsapp-contacts`, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload)
            });
        } catch (fetchErr) {
            console.warn('⚠️ [OMNICANAL-FRONT] Error llamando a endpoint relativo:', fetchErr.message);
        }

        // Intento 2 (Fallback): Directo al puerto 3005 de Logística (CORS habilitado)
        if (!response || !response.ok) {
            try {
                const host = window.location.hostname || 'localhost';
                const directUrl = `${window.location.protocol}//${host}:3005/api/logistica/bunker/clientes/${presupuesto.bunker_cliente_id}/whatsapp-contacts`;
                console.log(`🔄 [OMNICANAL-FRONT] Reintentando persistencia directa en Logística (${directUrl})...`);
                response = await fetch(directUrl, {
                    method: 'PATCH',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(payload)
                });
            } catch (directErr) {
                console.error('❌ [OMNICANAL-FRONT] Error al contactar puerto 3005 de Logística:', directErr);
            }
        }

        if (response && response.ok) {
            presupuesto.whatsapp_bunker = payload.whatsapp_facturas;
            presupuesto.email_bunker = payload.email_facturas;
            presupuesto.canal_envio_preferido = canalPreferido;
            if (presupuestoData && presupuestoData.presupuesto) {
                presupuestoData.presupuesto.whatsapp_bunker = payload.whatsapp_facturas;
                presupuestoData.presupuesto.email_bunker = payload.email_facturas;
                presupuestoData.presupuesto.canal_envio_preferido = canalPreferido;
            }
            contacts = updatedWpContacts;
            emails = updatedEmailContacts;
            console.log('✅ [OMNICANAL-FRONT] Contactos predeterminados persistidos exitosamente en BD.');
            return true;
        } else {
            const errStatus = response ? response.status : 'SIN_CONEXION';
            console.error(`❌ [OMNICANAL-FRONT] No se pudo persistir contactos predeterminados. Status: ${errStatus}`);
            return false;
        }
    };

    // 5. Mostrar SweetAlert2 Modal
    const { value: modalResult } = await Swal.fire({
        title: 'Enviar Presupuesto',
        html: htmlContent,
        icon: 'question',
        width: '650px',
        showCancelButton: true,
        confirmButtonText: '📤 Enviar',
        cancelButtonText: 'Cancelar',
        confirmButtonColor: '#6366f1',
        cancelButtonColor: '#6b7280',
        didOpen: (popup) => {
            // 1. Máscara en teléfono adicional rápido
            const customPhoneInput = popup.querySelector('#swal-custom-phone');
            if (customPhoneInput) {
                customPhoneInput.addEventListener('input', () => {
                    let cursorPosition = customPhoneInput.selectionStart;
                    const originalLength = customPhoneInput.value.length;
                    const clean = cleanInputForFormatting(customPhoneInput.value);
                    const formatted = formatArgentinePhone(clean);
                    customPhoneInput.value = formatted;
                    const newLength = formatted.length;
                    cursorPosition = cursorPosition + (newLength - originalLength);
                    customPhoneInput.setSelectionRange(cursorPosition, cursorPosition);
                });
            }

            // 2. Máscara en nuevo contacto directo
            const nuevoWpInput = popup.querySelector('#swal-presupuesto-nuevo-wp');
            if (nuevoWpInput) {
                nuevoWpInput.addEventListener('input', () => {
                    let cursorPosition = nuevoWpInput.selectionStart;
                    const originalLength = nuevoWpInput.value.length;
                    const clean = cleanInputForFormatting(nuevoWpInput.value);
                    const formatted = formatArgentinePhone(clean);
                    nuevoWpInput.value = formatted;
                    const newLength = formatted.length;
                    cursorPosition = cursorPosition + (newLength - originalLength);
                    nuevoWpInput.setSelectionRange(cursorPosition, cursorPosition);
                });
            }

            // 3. Toggle acordeón nuevo contacto
            const toggleNuevoBtn = popup.querySelector('#toggle-nuevo-contacto-presupuesto');
            const formNuevoContainer = popup.querySelector('#form-nuevo-contacto-presupuesto');
            const toggleNuevoIcon = popup.querySelector('#icon-toggle-nuevo-contacto-presupuesto');
            if (toggleNuevoBtn && formNuevoContainer) {
                toggleNuevoBtn.addEventListener('click', () => {
                    const isOpen = formNuevoContainer.style.display === 'flex';
                    formNuevoContainer.style.display = isOpen ? 'none' : 'flex';
                    if (toggleNuevoIcon) toggleNuevoIcon.textContent = isOpen ? '▼ Desplegar' : '▲ Plegar';
                    if (!isOpen) {
                        setTimeout(() => popup.querySelector('#swal-presupuesto-nuevo-nombre')?.focus(), 50);
                    }
                });
            }

            // 4. Guardar nuevo contacto directo en Bunker y preseleccionar
            const btnGuardarNuevo = popup.querySelector('#btn-guardar-nuevo-contacto-presupuesto');
            const feedbackNuevoEl = popup.querySelector('#swal-presupuesto-nuevo-feedback');
            if (btnGuardarNuevo) {
                btnGuardarNuevo.addEventListener('click', async (e) => {
                    e.preventDefault();
                    e.stopPropagation();

                    const nombreVal = (popup.querySelector('#swal-presupuesto-nuevo-nombre')?.value || '').trim();
                    const cargoVal = (popup.querySelector('#swal-presupuesto-nuevo-cargo')?.value || '').trim();
                    const rawWp = (popup.querySelector('#swal-presupuesto-nuevo-wp')?.value || '').trim();
                    const cleanPhone = cleanInputForFormatting(rawWp);
                    const emailVal = (popup.querySelector('#swal-presupuesto-nuevo-email')?.value || '').trim();

                    if (!cleanPhone && !emailVal) {
                        if (feedbackNuevoEl) {
                            feedbackNuevoEl.style.display = 'block';
                            feedbackNuevoEl.style.background = '#fef2f2';
                            feedbackNuevoEl.style.color = '#991b1b';
                            feedbackNuevoEl.style.border = '1px solid #fecaca';
                            feedbackNuevoEl.textContent = 'Debe ingresar al menos un número de WhatsApp o un correo electrónico.';
                        }
                        return;
                    }

                    if (cleanPhone && cleanPhone.length < 8) {
                        if (feedbackNuevoEl) {
                            feedbackNuevoEl.style.display = 'block';
                            feedbackNuevoEl.style.background = '#fef2f2';
                            feedbackNuevoEl.style.color = '#991b1b';
                            feedbackNuevoEl.style.border = '1px solid #fecaca';
                            feedbackNuevoEl.textContent = 'El número de WhatsApp ingresado no parece ser un número válido.';
                        }
                        return;
                    }

                    btnGuardarNuevo.disabled = true;
                    btnGuardarNuevo.innerHTML = '<span>⏳</span> Guardando...';

                    try {
                        let wpAdded = null;
                        if (cleanPhone) {
                            const alreadyExists = contacts.some(c => c.numero && c.numero.replace(/\D/g, '') === cleanPhone);
                            if (!alreadyExists) {
                                wpAdded = {
                                    id: `cont_${Date.now().toString(36)}_${Math.random().toString(36).substr(2, 4)}`,
                                    numero: cleanPhone,
                                    nombre: nombreVal,
                                    cargo: cargoVal,
                                    enviar_alerta: true,
                                    default_presupuesto: true,
                                    default_factura: true,
                                    default_resumen: true,
                                    default: true
                                };
                                contacts.push(wpAdded);
                            }
                        }

                        let emailAdded = null;
                        if (emailVal && emailVal.includes('@')) {
                            const alreadyExists = emails.some(em => em.email && em.email.toLowerCase() === emailVal.toLowerCase());
                            if (!alreadyExists) {
                                emailAdded = {
                                    id: `em_${Date.now().toString(36)}_${Math.random().toString(36).substr(2, 4)}`,
                                    email: emailVal,
                                    nombre: nombreVal,
                                    cargo: cargoVal,
                                    enviar_alerta: true,
                                    default_presupuesto: true,
                                    default_factura: true,
                                    default_resumen: true,
                                    default: true
                                };
                                emails.push(emailAdded);
                            }
                        }

                        if (presupuesto && presupuesto.bunker_cliente_id) {
                            const payload = {
                                whatsapp_facturas: JSON.stringify(contacts),
                                email_facturas: JSON.stringify(emails),
                                canal_envio_preferido: canalPreferido
                            };

                            let resp = null;
                            try {
                                resp = await fetch(`/api/logistica/bunker/clientes/${presupuesto.bunker_cliente_id}/whatsapp-contacts`, {
                                    method: 'PATCH',
                                    headers: { 'Content-Type': 'application/json' },
                                    body: JSON.stringify(payload)
                                });
                            } catch (fErr) {
                                console.warn('Fetch relativo falló:', fErr);
                            }

                            if (!resp || !resp.ok) {
                                const host = window.location.hostname || 'localhost';
                                resp = await fetch(`${window.location.protocol}//${host}:3005/api/logistica/bunker/clientes/${presupuesto.bunker_cliente_id}/whatsapp-contacts`, {
                                    method: 'PATCH',
                                    headers: { 'Content-Type': 'application/json' },
                                    body: JSON.stringify(payload)
                                });
                            }

                            if (!resp || !resp.ok) {
                                throw new Error('No se pudo guardar el contacto en el servidor de Logística Bunker.');
                            }

                            presupuesto.whatsapp_bunker = payload.whatsapp_facturas;
                            presupuesto.email_bunker = payload.email_facturas;
                            if (presupuestoData && presupuestoData.presupuesto) {
                                presupuestoData.presupuesto.whatsapp_bunker = payload.whatsapp_facturas;
                                presupuestoData.presupuesto.email_bunker = payload.email_facturas;
                            }
                        }

                        // Inyectar visualmente en el modal
                        if (wpAdded) {
                            const wpContainer = popup.querySelector('#swal-wp-list');
                            if (wpContainer) {
                                const emptyPlaceholder = wpContainer.querySelector('.empty-placeholder');
                                if (emptyPlaceholder) emptyPlaceholder.remove();

                                const formattedDisplay = formatArgentinePhone(cleanPhone);
                                const labelText = wpAdded.nombre 
                                    ? `<strong>${wpAdded.nombre}</strong>${wpAdded.cargo ? ` <span style="font-size: 9px; background: #e0f2fe; color: #0369a1; padding: 1px 4px; border-radius: 3px; font-weight: 600; text-transform: uppercase; margin-left: 4px;">${wpAdded.cargo}</span>` : ''}`
                                    : 'Contacto nuevo';

                                const newLabel = document.createElement('label');
                                newLabel.style = 'display: flex; align-items: flex-start; gap: 8px; padding: 8px; border: 1px solid #10b981; border-radius: 6px; background: #ecfdf5; cursor: pointer; margin-bottom: 0; box-shadow: 0 1px 2px rgba(0,0,0,0.05);';
                                newLabel.innerHTML = `
                                    <input type="checkbox" class="swal-contact-wp-chk" value="${wpAdded.numero}" checked style="margin-top: 3px; cursor: pointer; width: 15px; height: 15px;">
                                    <div style="flex: 1; min-width: 0;">
                                        <div style="font-size: 12px; color: #1f2937; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">${labelText}</div>
                                        <div style="font-size: 11px; color: #059669; font-weight: 600;">📱 ${formattedDisplay}</div>
                                    </div>
                                `;
                                wpContainer.prepend(newLabel);
                            }
                        }

                        if (emailAdded) {
                            const emailContainer = popup.querySelector('#swal-email-list');
                            if (emailContainer) {
                                const emptyPlaceholder = emailContainer.querySelector('.empty-placeholder');
                                if (emptyPlaceholder) emptyPlaceholder.remove();

                                const labelText = emailAdded.nombre 
                                    ? `<strong>${emailAdded.nombre}</strong>${emailAdded.cargo ? ` <span style="font-size: 9px; background: #e0e7ff; color: #4338ca; padding: 1px 4px; border-radius: 3px; font-weight: 600; text-transform: uppercase; margin-left: 4px;">${emailAdded.cargo}</span>` : ''}`
                                    : 'Contacto nuevo';

                                const newLabel = document.createElement('label');
                                newLabel.style = 'display: flex; align-items: flex-start; gap: 8px; padding: 8px; border: 1px solid #6366f1; border-radius: 6px; background: #f5f3ff; cursor: pointer; margin-bottom: 0; box-shadow: 0 1px 2px rgba(0,0,0,0.05);';
                                newLabel.innerHTML = `
                                    <input type="checkbox" class="swal-contact-email-chk" value="${emailAdded.email}" checked style="margin-top: 3px; cursor: pointer; width: 15px; height: 15px;">
                                    <div style="flex: 1; min-width: 0;">
                                        <div style="font-size: 12px; color: #1f2937; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">${labelText}</div>
                                        <div style="font-size: 11px; color: #6366f1; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">📧 ${emailAdded.email}</div>
                                    </div>
                                `;
                                emailContainer.prepend(newLabel);
                            }
                        }

                        if (feedbackNuevoEl) {
                            feedbackNuevoEl.style.display = 'block';
                            feedbackNuevoEl.style.background = '#d1fae5';
                            feedbackNuevoEl.style.color = '#065f46';
                            feedbackNuevoEl.style.border = '1px solid #a7f3d0';
                            feedbackNuevoEl.textContent = '✔️ ¡Contacto guardado en la ficha de Búnker y preseleccionado!';
                        }

                        popup.querySelector('#swal-presupuesto-nuevo-nombre').value = '';
                        popup.querySelector('#swal-presupuesto-nuevo-cargo').value = '';
                        popup.querySelector('#swal-presupuesto-nuevo-wp').value = '';
                        popup.querySelector('#swal-presupuesto-nuevo-email').value = '';

                        setTimeout(() => {
                            btnGuardarNuevo.disabled = false;
                            btnGuardarNuevo.innerHTML = '<span>💾</span> Guardar en Búnker y seleccionar';
                        }, 2000);

                    } catch (err) {
                        console.error('Error guardando contacto nuevo en presupuesto:', err);
                        if (feedbackNuevoEl) {
                            feedbackNuevoEl.style.display = 'block';
                            feedbackNuevoEl.style.background = '#fef2f2';
                            feedbackNuevoEl.style.color = '#991b1b';
                            feedbackNuevoEl.style.border = '1px solid #fecaca';
                            feedbackNuevoEl.textContent = 'Error al guardar: ' + err.message;
                        }
                        btnGuardarNuevo.disabled = false;
                        btnGuardarNuevo.innerHTML = '<span>💾</span> Guardar en Búnker y seleccionar';
                    }
                });
            }

            const btnGuardarManual = popup.querySelector('#btn-guardar-predeterminados-manual');
            const feedbackEl = popup.querySelector('#swal-save-feedback');

            if (btnGuardarManual) {
                btnGuardarManual.addEventListener('click', async (e) => {
                    e.preventDefault();
                    e.stopPropagation();

                    const curSelectedWp = Array.from(popup.querySelectorAll('.swal-contact-wp-chk:checked')).map(el => el.value);
                    const curSelectedEmail = Array.from(popup.querySelectorAll('.swal-contact-email-chk:checked')).map(el => el.value);
                    const customPhone = (popup.querySelector('#swal-custom-phone')?.value || '').trim();
                    const customEmail = (popup.querySelector('#swal-custom-email')?.value || '').trim();

                    btnGuardarManual.disabled = true;
                    btnGuardarManual.style.opacity = '0.7';
                    btnGuardarManual.innerHTML = '<span>⏳</span> Guardando...';

                    if (feedbackEl) {
                        feedbackEl.style.display = 'none';
                    }

                    try {
                        const ok = await guardarContactosPredeterminados(curSelectedWp, curSelectedEmail, customPhone, customEmail);
                        if (ok) {
                            btnGuardarManual.innerHTML = '<span>✅</span> ¡Guardado!';
                            btnGuardarManual.style.background = '#ecfdf5';
                            btnGuardarManual.style.color = '#065f46';
                            btnGuardarManual.style.borderColor = '#6ee7b7';

                            if (feedbackEl) {
                                feedbackEl.style.display = 'block';
                                feedbackEl.style.background = '#d1fae5';
                                feedbackEl.style.color = '#065f46';
                                feedbackEl.style.border = '1px solid #a7f3d0';
                                feedbackEl.innerHTML = '✔️ Selección guardada como contactos predeterminados para este cliente.';
                            }

                            setTimeout(() => {
                                btnGuardarManual.disabled = false;
                                btnGuardarManual.style.opacity = '1';
                                btnGuardarManual.innerHTML = '<span>💾</span> Guardar como predeterminados';
                                btnGuardarManual.style.background = '#f8fafc';
                                btnGuardarManual.style.color = '#334155';
                                btnGuardarManual.style.borderColor = '#cbd5e1';
                            }, 2500);
                        } else {
                            throw new Error('No se pudo guardar la configuración en el servidor.');
                        }
                    } catch (err) {
                        console.error('❌ Error guardando contactos manual:', err);
                        btnGuardarManual.disabled = false;
                        btnGuardarManual.style.opacity = '1';
                        btnGuardarManual.innerHTML = '<span>❌</span> Error';
                        btnGuardarManual.style.background = '#fef2f2';
                        btnGuardarManual.style.color = '#991b1b';
                        btnGuardarManual.style.borderColor = '#fecaca';

                        if (feedbackEl) {
                            feedbackEl.style.display = 'block';
                            feedbackEl.style.background = '#fee2e2';
                            feedbackEl.style.color = '#991b1b';
                            feedbackEl.style.border = '1px solid #fca5a5';
                            feedbackEl.innerHTML = `⚠️ ${err.message || 'Error al guardar contactos en la base de datos'}`;
                        }

                        setTimeout(() => {
                            btnGuardarManual.innerHTML = '<span>💾</span> Reintentar guardar';
                            btnGuardarManual.style.background = '#f8fafc';
                            btnGuardarManual.style.color = '#334155';
                            btnGuardarManual.style.borderColor = '#cbd5e1';
                        }, 3000);
                    }
                });
            }
        },
        preConfirm: async () => {
            const popup = Swal.getPopup();
            const selectedWp = Array.from(popup.querySelectorAll('.swal-contact-wp-chk:checked')).map(el => el.value);
            const selectedEmail = Array.from(popup.querySelectorAll('.swal-contact-email-chk:checked')).map(el => el.value);
            const customPhone = (popup.querySelector('#swal-custom-phone')?.value || '').trim();
            const customEmail = (popup.querySelector('#swal-custom-email')?.value || '').trim();
            const saveDefaultCheckbox = popup.querySelector('#swal-save-default');
            const saveDefault = saveDefaultCheckbox ? saveDefaultCheckbox.checked : false;

            // Si se marcó la casilla de guardar como predeterminados, persistir de forma atómica antes de cerrar
            if (saveDefault && presupuesto && presupuesto.bunker_cliente_id) {
                try {
                    await guardarContactosPredeterminados(selectedWp, selectedEmail, customPhone, customEmail);
                    console.log('✅ [OMNICANAL-FRONT] Persistencia predeterminada confirmada en preConfirm.');
                } catch (e) {
                    console.error('❌ [OMNICANAL-FRONT] Error al persistir en preConfirm:', e);
                }
            }

            const finalWp = [...selectedWp];
            if (customPhone) {
                const cleaned = customPhone.replace(/[^\d,]/g, '');
                if (cleaned) {
                    cleaned.split(',').forEach(num => {
                        if (num.trim()) finalWp.push(num.trim());
                    });
                }
            }

            const finalEmail = [...selectedEmail];
            if (customEmail) {
                customEmail.split(',').forEach(em => {
                    if (em.trim()) finalEmail.push(em.trim());
                });
            }

            const mensajeTexto = popup.querySelector('#swal-mensaje-texto')?.value || '';
            if (esMarcaBlanca && /lamda/i.test(mensajeTexto)) {
                Swal.showValidationMessage('El mensaje hacia el comprador final en Marca Blanca no puede mencionar LAMDA.');
                return false;
            }

            return {
                destinatariosWp: finalWp,
                destinatariosEmail: finalEmail,
                saveDefault,
                selectedWpRaw: selectedWp,
                selectedEmailRaw: selectedEmail,
                customPhone,
                customEmail,
                mensajeTexto
            };
        }
    });

    if (!modalResult) return;

    const { destinatariosWp, destinatariosEmail, saveDefault, selectedWpRaw, selectedEmailRaw, customPhone, customEmail, mensajeTexto } = modalResult;

    // 6. Si no hay destinatarios seleccionados, descargar localmente
    if (destinatariosWp.length === 0 && destinatariosEmail.length === 0) {
        console.log('📥 [OMNICANAL-FRONT] Sin destinatarios. Iniciando descarga local...');
        Swal.fire({
            icon: 'info',
            title: 'Descarga Local',
            text: 'Preparando la impresión/descarga del documento...',
            timer: 1500,
            showConfirmButton: false
        });
        imprimirPresupuesto();
        return;
    }

    // 7. Si se marca guardar por defecto, actualizar en base de datos
    if (saveDefault && presupuesto && presupuesto.bunker_cliente_id) {
        try {
            await guardarContactosPredeterminados(selectedWpRaw, selectedEmailRaw, customPhone, customEmail);
        } catch (err) {
            console.error('❌ [OMNICANAL-FRONT] Error al guardar contactos predeterminados al enviar:', err);
        }
    }

    // 8. Despachar a los servicios
    const destinatariosWpStr = destinatariosWp.join(', ');
    const destinatariosEmailStr = destinatariosEmail.join(', ');

    // Mostrar spinner de carga
    Swal.fire({
        title: 'Generando y enviando...',
        text: 'Por favor espera un momento.',
        allowOutsideClick: false,
        didOpen: () => {
            Swal.showLoading();
        }
    });

    let wpOk = false;
    let emailOk = false;
    let wpAttempted = destinatariosWp.length > 0;
    let emailAttempted = destinatariosEmail.length > 0;
    let errors = [];

    const sololista = document.getElementById('chk-solo-lista')?.checked || false;
    const faltantes = document.getElementById('chk-faltantes')?.checked || false;
    const promos = document.getElementById('chk-promos')?.checked || false;
    const pagos = document.getElementById('chk-pagos')?.checked || false;
    const intereses = document.getElementById('chk-intereses')?.checked || false;
    const saldo = Boolean(document.getElementById('chk-saldo')?.checked) && !sololista && !esMarcaBlanca && !esConsolidado;
    const fundamentos = saldo && Boolean(document.getElementById('chk-fundamentos')?.checked);

    // A. Enviar por WhatsApp
    if (wpAttempted) {
        try {
            console.log(`📱 [OMNICANAL-FRONT] Despachando WhatsApp a: ${destinatariosWpStr}`);
            const endpointWp = esConsolidado
                ? '/api/presupuestos/nodos/consolidado/whatsapp'
                : `/api/presupuestos/${presupuestoId}/whatsapp`;
            const bodyWp = esConsolidado
                ? {
                    ids: consolidadoIdsParam,
                    nodo_id: consolidadoNodoIdParam || consolidadoData.nodo?.id,
                    discriminar_iva: discriminarIvaNodoPrint,
                    destinatarios: destinatariosWpStr,
                    nombreNodo: consolidadoData.nodo?.nombre_marca || 'Nodo',
                    mensajeTexto
                }
                : {
                    destinatarios: destinatariosWpStr,
                    formato: formatoActual,
                    sololista,
                    faltantes,
                    promos,
                    pagos,
                    intereses,
                    saldo,
                    fundamentos,
                    vista: vistaActual || undefined,
                    discriminar_iva: vistaActual === 'lamda_nodo' ? discriminarIvaNodoPrint : undefined,
                    nombreCliente: presupuesto.nombre_cliente || presupuesto.concepto || '',
                    estado: presupuesto.estado,
                    mensajeTexto
                };
            const response = await fetch(endpointWp, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(bodyWp)
            });
            const data = await response.json();
            if (response.ok && data.success) {
                wpOk = true;
            } else {
                errors.push(`WhatsApp: ${data.message || data.error || 'Error desconocido'}`);
            }
        } catch (err) {
            console.error('❌ [OMNICANAL-FRONT] Error en WhatsApp:', err);
            errors.push(`WhatsApp: ${err.message}`);
        }
    }

    // B. Enviar por Email
    if (emailAttempted) {
        try {
            console.log(`📧 [OMNICANAL-FRONT] Despachando Email a: ${destinatariosEmailStr}`);
            const endpointEm = esConsolidado
                ? '/api/presupuestos/nodos/consolidado/email'
                : `/api/presupuestos/${presupuestoId}/email`;
            const bodyEm = esConsolidado
                ? {
                    ids: consolidadoIdsParam,
                    nodo_id: consolidadoNodoIdParam || consolidadoData.nodo?.id,
                    discriminar_iva: discriminarIvaNodoPrint,
                    destinatarios: destinatariosEmailStr,
                    nombreNodo: consolidadoData.nodo?.nombre_marca || 'Nodo',
                    codigoBunker: consolidadoData.nodo?.codigo_bunker_cliente || '',
                    mensajeTexto
                }
                : {
                    destinatarios: destinatariosEmailStr,
                    formato: formatoActual,
                    sololista,
                    faltantes,
                    promos,
                    pagos,
                    intereses,
                    saldo,
                    fundamentos,
                    vista: vistaActual || undefined,
                    discriminar_iva: vistaActual === 'lamda_nodo' ? discriminarIvaNodoPrint : undefined,
                    mensajeTexto
                };
            const response = await fetch(endpointEm, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(bodyEm)
            });
            const data = await response.json();
            if (response.ok && data.success) {
                emailOk = true;
            } else {
                errors.push(`Correo: ${data.message || data.error || 'Error desconocido'}`);
            }
        } catch (err) {
            console.error('❌ [OMNICANAL-FRONT] Error en Email:', err);
            errors.push(`Correo: ${err.message}`);
        }
    }

    // 9. Informar al usuario
    const totalAttempted = (wpAttempted ? 1 : 0) + (emailAttempted ? 1 : 0);
    const totalSuccess = (wpOk ? 1 : 0) + (emailOk ? 1 : 0);

    if (totalSuccess === totalAttempted) {
        let msgExito = 'El presupuesto fue enviado con éxito ';
        if (wpOk && emailOk) {
            msgExito += `por WhatsApp (${destinatariosWpStr}) y Correo (${destinatariosEmailStr}).`;
        } else if (wpOk) {
            msgExito += `por WhatsApp a: ${destinatariosWpStr}`;
        } else {
            msgExito += `por Correo a: ${destinatariosEmailStr}`;
        }

        Swal.fire({
            icon: 'success',
            title: '¡Enviado!',
            text: msgExito,
            confirmButtonColor: '#334155'
        });
        console.log('✅ [OMNICANAL-FRONT] Envío omnicanal completado con éxito.');
    } else if (totalSuccess > 0) {
        let partialMsg = 'Envío parcial:\n';
        if (wpOk) partialMsg += `✅ WhatsApp: Enviado a ${destinatariosWpStr}\n`;
        else if (wpAttempted) partialMsg += `❌ WhatsApp: Falló (${errors.filter(e => e.startsWith('WhatsApp')).join(', ')})\n`;
        
        if (emailOk) partialMsg += `✅ Correo: Enviado a ${destinatariosEmailStr}\n`;
        else if (emailAttempted) partialMsg += `❌ Correo: Falló (${errors.filter(e => e.startsWith('Correo')).join(', ')})\n`;

        Swal.fire({
            icon: 'warning',
            title: 'Envío Parcial',
            text: partialMsg,
            confirmButtonColor: '#f59e0b'
        });
        console.warn('⚠️ [OMNICANAL-FRONT] Envío parcial registrado:', errors);
    } else {
        Swal.fire({
            icon: 'error',
            title: 'Fallo al enviar',
            text: 'No se pudo enviar por ningún canal. Detalles de errores:\n' + errors.join('\n'),
            confirmButtonColor: '#e74c3c'
        });
        console.error('❌ [OMNICANAL-FRONT] Envío fallido totalmente:', errors);
    }
}

console.log('✅ [IMPRIMIR-PRESUPUESTO] Módulo de impresión inicializado con sistema de formatos e indexación omnicanal');
