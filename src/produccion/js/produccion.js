// Configuración inicial
const API_BASE = '/api';

// Función para cargar la lista de usuarios con permiso de Produccion
async function cargarUsuariosProduccion() {
    try {
        const response = await fetch(`${API_BASE}/usuarios/con-permiso/Produccion`);
        const usuarios = await response.json();

        const listaColaboradores = document.getElementById('lista-colaboradores');
        listaColaboradores.innerHTML = '';

        if (usuarios.length === 0) {
            listaColaboradores.innerHTML = '<p class="mensaje-info">No hay usuarios disponibles con permiso de producción.</p>';
            return;
        }

        usuarios.forEach(usuario => {
            const card = document.createElement('div');
            card.className = 'colaborador-card';
            card.innerHTML = `
                <span class="colaborador-icon">👤</span>
                <p class="colaborador-nombre">${usuario.nombre_completo}</p>
            `;
            card.onclick = () => seleccionarUsuario(usuario);
            listaColaboradores.appendChild(card);
        });
    } catch (error) {
        console.error('Error al cargar usuarios:', error);
        document.getElementById('lista-colaboradores').innerHTML =
            '<p class="mensaje-error">Error al cargar la lista de usuarios.</p>';
    }
}

// Función para manejar la selección de un usuario
function seleccionarUsuario(usuario) {
    // Guardar el colaborador seleccionado en localStorage incluyendo rol_id
    localStorage.setItem('colaboradorActivo', JSON.stringify({
        id: usuario.id,
        nombre: usuario.nombre_completo,
        rol_id: usuario.rol_id,
        timestamp: new Date().toISOString()
    }));

    // Abrir la página personal en una nueva pestaña
    //window.open('/pages/produccion_personal.html', '_blank');
    window.open('/pages/produccion_personal.html', `ventanaProduccion_${usuario.id}`);

}

// Inicializar cuando se carga la página
document.addEventListener('DOMContentLoaded', () => {
    cargarUsuariosProduccion();

    // Setear fecha corte hoy si está vacio para ambas vistas
    const fechaCorteInput = document.getElementById('fecha-corte');
    const fechaCorteArticulosInput = document.getElementById('fecha-corte-articulos');
    const hoy = new Date().toISOString().slice(0, 10);

    if (fechaCorteInput && !fechaCorteInput.value) {
        fechaCorteInput.value = hoy;
    }
    if (fechaCorteArticulosInput && !fechaCorteArticulosInput.value) {
        fechaCorteArticulosInput.value = hoy;
    }

    // Cargar ambas vistas
    cargarPedidosPorCliente();
    cargarPedidosArticulos();

    // Listeners para vista por cliente
    const refreshBtn = document.getElementById('refresh-pedidos');
    if (refreshBtn) {
        refreshBtn.addEventListener('click', () => {
            cargarPedidosPorCliente();
        });
    }

    const buscarClienteInput = document.getElementById('buscar-cliente');
    if (buscarClienteInput) {
        buscarClienteInput.addEventListener('input', () => {
            filtrarPedidosPorCliente();
        });
    }

    // Listeners para vista de artículos consolidados
    const refreshArticulosBtn = document.getElementById('refresh-articulos');
    if (refreshArticulosBtn) {
        refreshArticulosBtn.addEventListener('click', () => {
            cargarPedidosArticulos();
        });
    }

    const buscarArticuloInput = document.getElementById('buscar-articulo');
    if (buscarArticuloInput) {
        buscarArticuloInput.addEventListener('input', () => {
            filtrarPedidosArticulos();
        });
    }

    const filtroEstadoSelect = document.getElementById('filtro-estado-articulos');
    if (filtroEstadoSelect) {
        filtroEstadoSelect.addEventListener('change', () => {
            filtrarPedidosArticulos();
        });
    }

    // Sincronizar fechas entre vistas
    if (fechaCorteInput) {
        fechaCorteInput.addEventListener('change', () => {
            if (fechaCorteArticulosInput) {
                fechaCorteArticulosInput.value = fechaCorteInput.value;
            }
            cargarPedidosArticulos();
        });
    }

    if (fechaCorteArticulosInput) {
        fechaCorteArticulosInput.addEventListener('change', () => {
            if (fechaCorteInput) {
                fechaCorteInput.value = fechaCorteArticulosInput.value;
            }
            cargarPedidosPorCliente();
        });
    }

    // Listener para cerrar modal con Escape
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
            cerrarModalAsignar();
        }
    });

    // Eventos para botones del modal
    const confirmarBtn = document.getElementById('confirmar-asignacion');
    if (confirmarBtn) {
        confirmarBtn.addEventListener('click', confirmarAsignacionFaltantes);
    }

    // Evento para botón "Imprimir Todos los Presupuestos" (general)
    const btnImprimirTodosGeneral = document.getElementById('imprimir-todos-general');
    if (btnImprimirTodosGeneral) {
        btnImprimirTodosGeneral.addEventListener('click', () => {
            const fechaCorte = document.getElementById('fecha-corte').value;
            imprimirTodosLosPresupuestos(fechaCorte);
        });
    }
});

// Base URL para fetch
const base = (window.API_BASE || API_BASE || '/api') + '/produccion';

// Función para cargar pedidos por cliente
async function cargarPedidosPorCliente() {
    const fechaCorte = document.getElementById('fecha-corte').value;

    // Mostrar loading en todos los contenedores
    const containers = ['pedidos-imprimir', 'pedidos-armar', 'pedidos-listo', 'pedidos-retira', 'pedidos-en-reparto-nodo'];
    containers.forEach(id => {
        const container = document.getElementById(id);
        if (container) {
            container.innerHTML = '<p class="mensaje-info">Cargando pedidos...</p>';
        }
    });

    try {
        const response = await fetch(`${base}/pedidos-por-cliente?fecha=${fechaCorte}`);
        if (!response.ok) {
            throw new Error(`Error al cargar pedidos: ${response.statusText}`);
        }
        const data = await response.json();
        if (!data.success) {
            throw new Error(data.message || 'Error en la respuesta del servidor');
        }
        const pedidos = data.data;

        // Guardar datos en variable global para funciones de impresión
        window.clientesPedidos = pedidos;

        renderPedidosCliente(pedidos);
        if (typeof window.recargarCircuitoNodosLamda === 'function') {
            window.recargarCircuitoNodosLamda();
        }

        // Sincronizar automáticamente el resumen de faltantes y carros
        if (typeof window.actualizarResumenFaltantes === 'function') {
            window.actualizarResumenFaltantes();
        } else if (typeof window.actualizarResumen === 'function') {
            window.actualizarResumen();
        }
    } catch (error) {
        console.error('❌ Error al cargar pedidos:', error);
        // Mostrar error en todos los contenedores
        containers.forEach(id => {
            const container = document.getElementById(id);
            if (container) {
                container.innerHTML = `<p class="mensaje-error">${error.message}</p>`;
            }
        });
        // Resetear contadores
        actualizarContadoresSecuencia({ imprimir: [], armar_pedido: [], pedido_listo: [], retira_deposito: [], en_reparto_nodo: [] });
    }
}

/**
 * Agrupa presupuestos por secuencia
 * Retorna objeto con tres grupos: imprimir, armar_pedido, pedido_listo
 */
function agruparPresupuestosPorSecuencia(clientes) {
    const grupos = {
        imprimir: [],        // Imprimir + Imprimir_Modificado
        armar_pedido: [],    // Armar_Pedido
        pedido_listo: [],    // Pedido_Listo
        retira_deposito: [], // Retira_Deposito
        en_reparto_nodo: []  // En_Reparto_Nodo (Solo lectura)
    };

    clientes.forEach(cliente => {
        // Crear versiones del cliente para cada grupo
        const clienteImprimir = { ...cliente, articulos: [], total_articulos: 0, total_presupuestos: 0 };
        const clienteArmar = { ...cliente, articulos: [], total_articulos: 0, total_presupuestos: 0 };
        const clienteListo = { ...cliente, articulos: [], total_articulos: 0, total_presupuestos: 0 };
        const clienteRetira = { ...cliente, articulos: [], total_articulos: 0, total_presupuestos: 0 };
        const clienteEnRepartoNodo = { ...cliente, articulos: [], total_articulos: 0, total_presupuestos: 0 };

        const presupuestosImprimir = new Set();
        const presupuestosArmar = new Set();
        const presupuestosListo = new Set();
        const presupuestosRetira = new Set();
        const presupuestosEnRepartoNodo = new Set();

        cliente.articulos.forEach(articulo => {
            let secuencia = (articulo.secuencia || 'Imprimir').trim();
            const vnArt = cliente.vecinos_nodos
                ? (cliente.vecinos_nodos[articulo.id_presupuesto_ext] || cliente.vecinos_nodos[articulo.presupuesto_id] || null)
                : null;
            if (
                vnArt &&
                ['Pedido_Listo', 'Retira_Deposito'].includes(secuencia) &&
                String(vnArt.abastecimiento_modo || '').trim().toLowerCase() === 'retiro_deposito' &&
                Number(vnArt.hito_tracking_actual) === 3 &&
                (vnArt.en_hoja_ruta === true || vnArt.incluido_reparto_manual === true)
            ) {
                secuencia = 'En_Reparto_Nodo';
            }

            if (secuencia === 'Imprimir' || secuencia === 'Imprimir_Modificado') {
                clienteImprimir.articulos.push(articulo);
                presupuestosImprimir.add(articulo.presupuesto_id);
            } else if (secuencia === 'Armar_Pedido') {
                clienteArmar.articulos.push(articulo);
                presupuestosArmar.add(articulo.presupuesto_id);
            } else if (secuencia === 'Pedido_Listo') {
                clienteListo.articulos.push(articulo);
                presupuestosListo.add(articulo.presupuesto_id);
            } else if (secuencia === 'Retira_Deposito') {
                clienteRetira.articulos.push(articulo);
                presupuestosRetira.add(articulo.presupuesto_id);
            } else if (secuencia === 'En_Reparto_Nodo') {
                clienteEnRepartoNodo.articulos.push(articulo);
                presupuestosEnRepartoNodo.add(articulo.presupuesto_id);
            } else {
                // Fallback: si no reconoce la secuencia, va a imprimir
                console.log(`⚠️ Secuencia no reconocida: "${secuencia}", usando Imprimir como fallback`);
                clienteImprimir.articulos.push(articulo);
                presupuestosImprimir.add(articulo.presupuesto_id);
            }
        });

        // Actualizar contadores y agregar a grupos solo si tienen artículos
        if (clienteImprimir.articulos.length > 0) {
            clienteImprimir.total_articulos = clienteImprimir.articulos.length;
            clienteImprimir.total_presupuestos = presupuestosImprimir.size;
            grupos.imprimir.push(clienteImprimir);
        }
        if (clienteArmar.articulos.length > 0) {
            clienteArmar.total_articulos = clienteArmar.articulos.length;
            clienteArmar.total_presupuestos = presupuestosArmar.size;
            grupos.armar_pedido.push(clienteArmar);
        }
        if (clienteListo.articulos.length > 0) {
            clienteListo.total_articulos = clienteListo.articulos.length;
            clienteListo.total_presupuestos = presupuestosListo.size;
            grupos.pedido_listo.push(clienteListo);
        }
        if (clienteRetira.articulos.length > 0) {
            clienteRetira.total_articulos = clienteRetira.articulos.length;
            clienteRetira.total_presupuestos = presupuestosRetira.size;
            grupos.retira_deposito.push(clienteRetira);
        }
        if (clienteEnRepartoNodo.articulos.length > 0) {
            clienteEnRepartoNodo.total_articulos = clienteEnRepartoNodo.articulos.length;
            clienteEnRepartoNodo.total_presupuestos = presupuestosEnRepartoNodo.size;
            grupos.en_reparto_nodo.push(clienteEnRepartoNodo);
        }
    });

    console.log('📊 [SECUENCIA] Agrupación completada:', {
        imprimir: grupos.imprimir.length,
        armar_pedido: grupos.armar_pedido.length,
        pedido_listo: grupos.pedido_listo.length,
        retira_deposito: grupos.retira_deposito.length,
        en_reparto_nodo: grupos.en_reparto_nodo.length
    });

    return grupos;
}

/**
 * Actualiza los contadores en los títulos de los acordeones
 */
function actualizarContadoresSecuencia(grupos) {
    const contadorImprimir = document.getElementById('contador-imprimir');
    const contadorArmar = document.getElementById('contador-armar');
    const contadorListo = document.getElementById('contador-listo');
    const contadorRetira = document.getElementById('contador-retira');
    const contadorEnRepartoNodo = document.getElementById('contador-en-reparto-nodo');

    // Contar total de presupuestos en cada grupo
    const totalImprimir = grupos.imprimir.reduce((sum, cliente) => sum + cliente.total_presupuestos, 0);
    const totalArmar = grupos.armar_pedido.reduce((sum, cliente) => sum + cliente.total_presupuestos, 0);
    const totalListo = grupos.pedido_listo.reduce((sum, cliente) => sum + cliente.total_presupuestos, 0);
    const totalRetira = grupos.retira_deposito ? grupos.retira_deposito.reduce((sum, cliente) => sum + cliente.total_presupuestos, 0) : 0;
    const totalEnRepartoNodo = grupos.en_reparto_nodo ? grupos.en_reparto_nodo.reduce((sum, cliente) => sum + cliente.total_presupuestos, 0) : 0;

    // Mostrar solo el número sin paréntesis
    if (contadorImprimir) contadorImprimir.textContent = totalImprimir;
    if (contadorArmar) contadorArmar.textContent = totalArmar;
    if (contadorListo) contadorListo.textContent = totalListo;
    if (contadorRetira) {
        contadorRetira.textContent = totalRetira;
        contadorRetira.style.backgroundColor = totalRetira > 0 ? '#dcfce7' : '';
        contadorRetira.style.color = totalRetira > 0 ? '#047857' : '';
        contadorRetira.style.padding = totalRetira > 0 ? '2px 8px' : '';
        contadorRetira.style.borderRadius = totalRetira > 0 ? '999px' : '';
        contadorRetira.style.fontWeight = totalRetira > 0 ? '800' : '';
    }
    if (contadorEnRepartoNodo) {
        contadorEnRepartoNodo.textContent = totalEnRepartoNodo;
        contadorEnRepartoNodo.style.backgroundColor = totalEnRepartoNodo > 0 ? '#fef3c7' : '';
        contadorEnRepartoNodo.style.color = totalEnRepartoNodo > 0 ? '#92400e' : '';
        contadorEnRepartoNodo.style.padding = totalEnRepartoNodo > 0 ? '2px 8px' : '';
        contadorEnRepartoNodo.style.borderRadius = totalEnRepartoNodo > 0 ? '999px' : '';
        contadorEnRepartoNodo.style.fontWeight = totalEnRepartoNodo > 0 ? '800' : '';
    }

    console.log('🔢 [CONTADORES] Actualizados:', { totalImprimir, totalArmar, totalListo, totalRetira, totalEnRepartoNodo });
}

/**
 * Renderiza un grupo de clientes en un contenedor específico
 */
function renderizarGrupoSecuencia(containerId, clientes, titulo) {
    const contenedor = document.getElementById(containerId);
    if (!contenedor) {
        console.warn(`⚠️ Contenedor ${containerId} no encontrado`);
        return;
    }

    if (!clientes || clientes.length === 0) {
        contenedor.innerHTML = '<p class="mensaje-info">No hay presupuestos en esta etapa</p>';
        return;
    }

    console.log(`🔍 Renderizando ${titulo}: ${clientes.length} clientes`);
    contenedor.innerHTML = '';

    clientes.forEach(cliente => {
        console.log(`📋 Cliente: ${cliente.cliente_nombre} - ${cliente.total_presupuestos} presupuestos`);

        const clienteDiv = document.createElement('div');
        clienteDiv.className = 'cliente-acordeon';
        clienteDiv.setAttribute('data-cliente-id', cliente.cliente_id);

        // Calcular total de artículos (suma de todos los presupuestos)
        const totalArticulos = cliente.articulos.length;
        const esClienteNodo = Boolean(
            cliente.es_nodo_barrial ||
            Number(cliente.cliente_id) >= 9000 ||
            String(cliente.cliente_nombre || '').includes('NODO:')
        );
        const canastosClienteObj = cliente.canastos_nodos || {};
        const vecinosClienteObj = cliente.vecinos_nodos || {};
        const listaCanastosCli = Object.values(canastosClienteObj);
        const listaVecinosCli = Object.values(vecinosClienteObj);
        const primerNodoInfo = listaCanastosCli[0] || listaVecinosCli[0] || null;
        const presupuestosDistintosSeccion = new Set((cliente.articulos || []).map(a => a.presupuesto_id)).size;
        const articulosDistintosSeccion = new Set((cliente.articulos || []).map(a => a.articulo_numero)).size;
        const totalUnidadesSeccion = (cliente.articulos || []).reduce((acc, a) => acc + (parseFloat(a.pedido_total) || 0), 0);

        const header = document.createElement('div');
        header.className = 'cliente-header';
        if (esClienteNodo && primerNodoInfo) {
            header.style.display = 'flex';
            header.style.justifyContent = 'space-between';
            header.style.alignItems = 'center';
            header.style.flexWrap = 'wrap';
            header.style.gap = '8px';

            const spanTituloNodo = document.createElement('span');
            const esCanastoNodo = Boolean(primerNodoInfo.codigo_canasto);
            const codCanastoTxt = esCanastoNodo ? ` · Canasto ${primerNodoInfo.codigo_canasto}` : '';
            const sustantivoPedidos = esCanastoNodo
                ? (presupuestosDistintosSeccion === 1 ? 'canasto de vecino' : 'canastos de vecinos')
                : (presupuestosDistintosSeccion === 1 ? 'pedido de cliente' : 'pedidos de clientes');
            spanTituloNodo.innerHTML = `<strong>🏘️ ${primerNodoInfo.nombre_marca}</strong> <span style="font-weight:500; font-size:0.92em; color:#166534;">(Nodo · Gestor: ${primerNodoInfo.gestor_nombre || '-'}${codCanastoTxt})</span> — <strong>${presupuestosDistintosSeccion} ${sustantivoPedidos}</strong> · ${totalUnidadesSeccion} bolsas/u. (${articulosDistintosSeccion} artículos distintos)`;
            header.appendChild(spanTituloNodo);

            const soloLecturaNodoReparto = containerId === 'pedidos-en-reparto-nodo';
            const accionesHeaderNodo = document.createElement('div');
            accionesHeaderNodo.style.display = 'flex';
            accionesHeaderNodo.style.gap = '6px';
            accionesHeaderNodo.style.alignItems = 'center';
            accionesHeaderNodo.style.flexWrap = 'wrap';

            if (!soloLecturaNodoReparto && esCanastoNodo) {
                const btnEtiquetasHeader = document.createElement('button');
                btnEtiquetasHeader.type = 'button';
                btnEtiquetasHeader.textContent = '🏷️ Etiquetas Zebra / QR Canasto';
                btnEtiquetasHeader.className = 'admin-button';
                btnEtiquetasHeader.style.padding = '4px 10px';
                btnEtiquetasHeader.style.fontSize = '11.5px';
                btnEtiquetasHeader.style.background = '#0f766e';
                btnEtiquetasHeader.style.color = '#ffffff';
                btnEtiquetasHeader.addEventListener('click', (e) => {
                    e.stopPropagation();
                    if (typeof window.abrirModalBolsasCanastoLamda === 'function') {
                        window.abrirModalBolsasCanastoLamda(primerNodoInfo.codigo_canasto);
                    }
                });
                accionesHeaderNodo.appendChild(btnEtiquetasHeader);
            } else if (containerId === 'pedidos-armar' || containerId === 'pedidos-listo' || containerId === 'pedidos-retira') {
                const listaVecinosSeccion = Array.from(new Set((cliente.articulos || []).map(a => a.presupuesto_id).filter(Boolean)))
                    .map(cod => vecinosClienteObj[cod])
                    .filter(Boolean);
                if (listaVecinosSeccion.length > 0) {
                    const btnZebraDirecto = document.createElement('button');
                    btnZebraDirecto.type = 'button';
                    btnZebraDirecto.textContent = '🏷️ Reimprimir Zebra';
                    btnZebraDirecto.title = 'Vista previa y reimpresión de etiquetas térmicas Zebra [Logo | Cliente + Teléfono]';
                    btnZebraDirecto.className = 'admin-button';
                    btnZebraDirecto.style.padding = '4px 10px';
                    btnZebraDirecto.style.fontSize = '11.5px';
                    btnZebraDirecto.style.background = '#0f766e';
                    btnZebraDirecto.style.color = '#ffffff';
                    btnZebraDirecto.addEventListener('click', (e) => {
                        e.stopPropagation();
                        if (typeof window.abrirModalReimprimirZebraPedidosNodo === 'function') {
                            window.abrirModalReimprimirZebraPedidosNodo(primerNodoInfo.nombre_marca, listaVecinosSeccion);
                        }
                    });
                    accionesHeaderNodo.appendChild(btnZebraDirecto);
                }
            }

            if (containerId === 'pedidos-armar' || containerId === 'pedidos-listo' || containerId === 'pedidos-retira') {
                const btnReimprimirNodoHeader = document.createElement('button');
                btnReimprimirNodoHeader.type = 'button';
                btnReimprimirNodoHeader.textContent = esCanastoNodo ? '🖨️ Reimprimir Hojas Nodo' : '🖨️ Reimprimir Hoja A4';
                btnReimprimirNodoHeader.title = esCanastoNodo
                    ? 'Abrir Hoja Resumen LAMDA → Nodo + Hojas Individuales Marca Blanca'
                    : 'Reimprimir Hoja A4 Marca Blanca del pedido';
                btnReimprimirNodoHeader.className = 'admin-button';
                btnReimprimirNodoHeader.style.padding = '4px 10px';
                btnReimprimirNodoHeader.style.fontSize = '11.5px';
                btnReimprimirNodoHeader.style.background = '#15803d';
                btnReimprimirNodoHeader.style.color = '#ffffff';
                btnReimprimirNodoHeader.addEventListener('click', (e) => {
                    e.stopPropagation();
                    const idsSeccion = Array.from(new Set((cliente.articulos || []).map(a => a.presupuesto_id).filter(Boolean)));
                    if (idsSeccion.length === 0) return;
                    const fechaCorteInput = document.getElementById('fecha-corte');
                    const fechaCorte = (fechaCorteInput && fechaCorteInput.value) ? fechaCorteInput.value : new Date().toISOString().slice(0, 10);
                    const urlReprint = `${base}/impresion-presupuesto?fecha=${fechaCorte}&cliente_id=${cliente.cliente_id}&presupuestos_ext_ids=${encodeURIComponent(idsSeccion.join(','))}&formato=pdf&contexto=produccion`;
                    window.open(urlReprint, 'lamda_remito_print');
                });
                accionesHeaderNodo.appendChild(btnReimprimirNodoHeader);
            }

            if (esCanastoNodo && (containerId === 'pedidos-listo' || containerId === 'pedidos-retira')) {
                const btnEntregaQrHeader = document.createElement('button');
                btnEntregaQrHeader.type = 'button';
                btnEntregaQrHeader.textContent = '📲 Entregar Canasto QR al Gestor';
                btnEntregaQrHeader.className = 'admin-button';
                btnEntregaQrHeader.style.padding = '4px 10px';
                btnEntregaQrHeader.style.fontSize = '11.5px';
                btnEntregaQrHeader.style.background = '#0d9488';
                btnEntregaQrHeader.style.color = '#ffffff';
                btnEntregaQrHeader.addEventListener('click', (e) => {
                    e.stopPropagation();
                    if (typeof window.abrirModalEntregaQrCanastoLamda === 'function') {
                        window.abrirModalEntregaQrCanastoLamda(primerNodoInfo.codigo_canasto, cliente.cliente_id);
                    }
                });
                accionesHeaderNodo.appendChild(btnEntregaQrHeader);
            }

            if (accionesHeaderNodo.childElementCount > 0) {
                header.appendChild(accionesHeaderNodo);
            }
        } else if (containerId === 'pedidos-standby-container' && cliente.nodo_pedido_id) {
            header.style.display = 'flex';
            header.style.justifyContent = 'space-between';
            header.style.alignItems = 'center';
            header.style.flexWrap = 'wrap';
            header.style.gap = '8px';
            header.style.background = cliente.nodo_ciclo_vencido ? 'linear-gradient(90deg, #fef2f2 0%, #fff1f2 100%)' : 'linear-gradient(90deg, #fffbeb 0%, #fef3c7 100%)';
            header.style.borderLeft = `5px solid ${cliente.nodo_ciclo_vencido ? '#dc2626' : '#f59e0b'}`;

            const spanSt = document.createElement('span');
            const etiquetaSt = cliente.estado_logistico === 'SUSPENDIDO_NODO'
                ? '⏸️ Pausado por Nodo'
                : (cliente.estado_logistico === 'CORTE_VENCIDO_SIN_PAGO' || cliente.nodo_ciclo_vencido
                    ? '⚠️ Corte Vencido sin Pago'
                    : '⏳ Esperando Transferencia');
            spanSt.innerHTML = `<strong>🔒 ${etiquetaSt}</strong> · ${cliente.cliente_nombre}${cliente.nodo_marca ? ` (${cliente.nodo_marca})` : ''}${cliente.nodo_fecha_corte_label ? ` · Corte: ${cliente.nodo_fecha_corte_label}` : ''} (${totalArticulos} artículos)`;
            header.appendChild(spanSt);

            const accionesSt = document.createElement('div');
            accionesSt.style.cssText = 'display:flex; gap:6px; align-items:center; flex-wrap:wrap;';

            const btnAvisoSt = document.createElement('button');
            btnAvisoSt.type = 'button';
            btnAvisoSt.textContent = '📢 Avisar Pago (Marca Blanca)';
            btnAvisoSt.className = 'admin-button';
            btnAvisoSt.style.cssText = 'padding:4px 10px; font-size:11.5px; background:#0f766e; color:#fff;';
            btnAvisoSt.addEventListener('click', (e) => {
                e.stopPropagation();
                if (typeof window.abrirModalAvisoPagoVecinoNodo === 'function') {
                    window.abrirModalAvisoPagoVecinoNodo(cliente.nodo_pedido_id);
                }
            });
            accionesSt.appendChild(btnAvisoSt);

            if (cliente.nodo_permitir_validacion_pago_manual) {
                const btnValManSt = document.createElement('button');
                btnValManSt.type = 'button';
                btnValManSt.textContent = '✅ Validar pago manual y dar curso';
                btnValManSt.className = 'admin-button';
                btnValManSt.setAttribute('data-testid', `btn-validar-pago-manual-standby-${cliente.nodo_pedido_id}`);
                btnValManSt.style.cssText = 'padding:4px 10px; font-size:11.5px; background:#047857; color:#fff; font-weight:800;';
                btnValManSt.addEventListener('click', (e) => {
                    e.stopPropagation();
                    if (typeof window.abrirModalValidarPagoManualNodo === 'function') {
                        window.abrirModalValidarPagoManualNodo(cliente.nodo_pedido_id, {
                            onValidated: async () => {
                                if (typeof window.cargarPedidosPorCliente === 'function') await window.cargarPedidosPorCliente();
                                if (typeof window.cargarPedidosArticulos === 'function') await window.cargarPedidosArticulos();
                            }
                        });
                    }
                });
                accionesSt.appendChild(btnValManSt);
            }
            header.appendChild(accionesSt);
        } else {
            header.textContent = `${cliente.cliente_nombre} [ID: ${cliente.cliente_id}] (${totalArticulos} artículos, ${cliente.total_presupuestos} presupuestos)`;
        }
        if (esClienteNodo) {
            header.style.background = 'linear-gradient(90deg, #dcfce7 0%, #f0fdf4 100%)';
            header.style.borderLeft = '5px solid #16a34a';
            header.style.color = '#14532d';
        }
        header.title = esClienteNodo
            ? 'Clic izquierdo para desplegar el Árbol del Nodo (Nodo → Vecinos → Artículos)'
            : 'Clic izquierdo para expandir | Clic derecho para Configurar Perfil';
        
        // Pasar containerId para que toggleAcordeon busque en la sección correcta
        header.addEventListener('click', () => toggleAcordeon(cliente.cliente_id, containerId));
        
        // Asignat Perfil (Context Menu)
        header.addEventListener('contextmenu', (e) => {
            e.preventDefault();
            e.stopPropagation();
            if (typeof mostrarMenuContextualGenerico === 'function') {
                mostrarMenuContextualGenerico(e, [
                    {
                        label: '⚙️ Asignar Perfil de Impresión',
                        action: () => window.gestionarPerfilImpresionCliente(cliente.cliente_id, cliente.cliente_nombre)
                    }
                ]);
            } else {
                window.gestionarPerfilImpresionCliente(cliente.cliente_id, cliente.cliente_nombre);
            }
        });
        
        clienteDiv.appendChild(header);

        const contenido = document.createElement('div');
        contenido.className = 'cliente-contenido';
        // ID único por sección para evitar conflictos cuando el mismo cliente está en múltiples secciones
        contenido.id = `contenido-${containerId}-${cliente.cliente_id}`;
        contenido.style.padding = '10px';
        window.acordeonesClientesAbiertos = window.acordeonesClientesAbiertos || new Set();
        if (window.acordeonesClientesAbiertos.has(`${containerId}-${cliente.cliente_id}`)) {
            contenido.style.display = 'block';
        }

        // Agrupar artículos por presupuesto_id y extraer datos de snapshot
        const presupuestosMap = new Map();
        cliente.articulos.forEach(articulo => {
            const presupId = articulo.presupuesto_id;
            if (!presupuestosMap.has(presupId)) {
                presupuestosMap.set(presupId, {
                    presupuesto_id: presupId,
                    id_presupuesto_local: articulo.id_presupuesto_local,
                    presupuesto_fecha: articulo.presupuesto_fecha,
                    articulos: [],
                    // Datos del snapshot (vienen en cada artículo, tomar del primero)
                    snapshot_motivo: articulo.snapshot_motivo,
                    snapshot_numero_impresion: articulo.snapshot_numero_impresion,
                    snapshot_secuencia: articulo.snapshot_secuencia,
                    presupuesto_estado: articulo.presupuesto_estado,
                    aviso_retiro_enviado_at: articulo.aviso_retiro_enviado_at || null,
                    aviso_retiro_detalle: articulo.aviso_retiro_detalle || null
                });
            }
            presupuestosMap.get(presupId).articulos.push(articulo);
        });

        // Convertir a array y ordenar (ascendente por código para Nodos Barriales, por fecha para clientes tradicionales)
        const presupuestos = Array.from(presupuestosMap.values()).sort((a, b) => {
            if (esClienteNodo) {
                return String(a.presupuesto_id || '').localeCompare(String(b.presupuesto_id || ''), 'es', { numeric: true });
            }
            return new Date(b.presupuesto_fecha) - new Date(a.presupuesto_fecha);
        });

        console.log(`   → ${presupuestos.length} presupuestos agrupados`);

        // Crear acordeón para cada presupuesto
        presupuestos.forEach((presupuesto, idx) => {
            // Calcular estado del presupuesto
            let faltantes = 0;
            let completos = 0;
            let enDisputa = 0;
            presupuesto.articulos.forEach(art => {
                if (art.es_ingrediente === true) {
                    completos++;
                } else if (art.faltante > 0) {
                    faltantes++;
                } else if (art.en_disputa === true || art.estado_stock === 'EN_DISPUTA') {
                    enDisputa++;
                } else {
                    completos++;
                }
            });

            let estadoPresupuesto = 'COMPLETO';
            let estadoClass = 'indicador-completo';
            if (faltantes > 0) {
                estadoPresupuesto = 'FALTANTES';
                estadoClass = 'indicador-faltantes';
            } else if (enDisputa > 0) {
                estadoPresupuesto = '⚠️ EN DISPUTA';
                estadoClass = 'indicador-disputa';
            }

            const presupuestoDiv = document.createElement('div');
            presupuestoDiv.style.marginBottom = '15px';
            presupuestoDiv.style.border = '1px solid #dee2e6';
            presupuestoDiv.style.borderRadius = '4px';
            presupuestoDiv.style.overflow = 'hidden';

            // Header del presupuesto
            const presupuestoHeader = document.createElement('div');
            presupuestoHeader.style.padding = '12px 15px';
            presupuestoHeader.style.backgroundColor = '#f8f9fa';
            presupuestoHeader.style.display = 'flex';
            presupuestoHeader.style.justifyContent = 'space-between';
            presupuestoHeader.style.alignItems = 'center';
            presupuestoHeader.style.gap = '10px';

            const fechaFormateada = new Date(presupuesto.presupuesto_fecha).toLocaleDateString('es-AR');

            // Verificar si el presupuesto está modificado
            const esModificado = presupuesto.snapshot_motivo === 'modificado' ||
                presupuesto.snapshot_secuencia === 'Imprimir_Modificado';

            let textoModificado = '';
            if (esModificado && presupuesto.snapshot_numero_impresion) {
                const numeroModificacion = presupuesto.snapshot_numero_impresion - 1;
                textoModificado = ` <span style="color: #dc3545; font-weight: bold; margin-left: 10px;">📝 Modificado ${numeroModificacion}</span>`;
                console.log(`[MOD-LIST] Snapshot modificado detectado para presupuesto ${presupuesto.presupuesto_id} - Numero de modificacion: ${numeroModificacion}`);
            }

            // Parte clickeable (info + icono)
            const clickeableDiv = document.createElement('div');
            clickeableDiv.style.display = 'flex';
            clickeableDiv.style.alignItems = 'center';
            clickeableDiv.style.flex = '1';
            clickeableDiv.style.cursor = 'pointer';
            clickeableDiv.style.gap = '10px';

            const arbolCanasto = (cliente.canastos_nodos && cliente.canastos_nodos[presupuesto.presupuesto_id])
                ? cliente.canastos_nodos[presupuesto.presupuesto_id]
                : null;
            const vecinoNodo = (cliente.vecinos_nodos && cliente.vecinos_nodos[presupuesto.presupuesto_id])
                ? cliente.vecinos_nodos[presupuesto.presupuesto_id]
                : null;
            const esCanastoNodo = Boolean(arbolCanasto || String(presupuesto.presupuesto_id || '').startsWith('CAN-'));
            const esVecinoNodo = Boolean(vecinoNodo || String(presupuesto.presupuesto_id || '').startsWith('NB-'));

            const iconSpan = document.createElement('span');
            iconSpan.textContent = '▼';
            iconSpan.style.fontSize = '1.2em';
            iconSpan.style.transition = 'transform 0.3s ease';
            if (esCanastoNodo || esVecinoNodo) {
                iconSpan.style.transform = 'rotate(180deg)';
            }

            const estadoSpan = document.createElement('span');
            estadoSpan.className = `indicador-estado ${estadoClass}`;
            if (containerId === 'pedidos-en-reparto-nodo') {
                const esAusenteVivo = Boolean(vecinoNodo?.ausente_pasa_retirar);
                const esHito3EnHojaRuta = (
                    Number(vecinoNodo?.hito_tracking_actual) === 3 &&
                    (vecinoNodo?.en_hoja_ruta === true || vecinoNodo?.incluido_reparto_manual === true)
                );
                const estVivoTxt = esAusenteVivo
                    ? '🚪 Ausente (pendiente retiro/reprogramación)'
                    : (esHito3EnHojaRuta
                        ? '📋 En hoja de ruta (pendiente confirmar)'
                        : (String(vecinoNodo?.estado_operativo || '').toUpperCase() === 'EN_CAMINO_VECINO'
                            ? '🛵 En camino'
                            : '📦 Retirado por gestor'));
                estadoSpan.textContent = `${estVivoTxt} · ${vecinoNodo?.nombre_marca || 'Nodo'} (${vecinoNodo?.gestor_nombre || 'Gestor'})`;
                estadoSpan.style.backgroundColor = (esAusenteVivo || esHito3EnHojaRuta) ? '#fef3c7' : '#e0f2fe';
                estadoSpan.style.color = (esAusenteVivo || esHito3EnHojaRuta) ? '#92400e' : '#0369a1';
                estadoSpan.style.border = `1px solid ${(esAusenteVivo || esHito3EnHojaRuta) ? '#f59e0b' : '#7dd3fc'}`;
            } else {
                estadoSpan.textContent = estadoPresupuesto;
            }
            estadoSpan.style.marginRight = '10px';

            const infoSpan = document.createElement('span');
            if (vecinoNodo) {
                const modEntregaTxt = vecinoNodo.modalidad_entrega === 'ENVIO_BARRIAL'
                    ? `🛵 Envío Barrial (${vecinoNodo.direccion_entrega || 'Domicilio'})`
                    : `🏪 Retira en ${vecinoNodo.nombre_marca}`;
                const badgeBolsa = vecinoNodo.bolsa_lista
                    ? `<span style="background:#dcfce7; color:#166534; border:1px solid #86efac; font-size:11px; font-weight:700; padding:1px 7px; border-radius:99px; margin-left:6px;">✅ Bolsa etiquetada</span>`
                    : '';
                infoSpan.innerHTML = `<strong>👤 ${vecinoNodo.vecino_nombre}</strong> <span style="background:#0f172a; color:#fff; font-size:11px; font-weight:700; padding:1px 6px; border-radius:4px; margin-left:6px;">#${vecinoNodo.codigo_pedido}</span> <span style="color:#15803d; font-weight:600; margin-left:8px;">${modEntregaTxt} · ${vecinoNodo.medio_pago || 'TRANSFERENCIA'}</span> <span style="color: #6c757d; margin-left: 8px;">(${presupuesto.articulos.length} ${presupuesto.articulos.length === 1 ? 'artículo' : 'artículos'})</span>${badgeBolsa}${textoModificado}`;
            } else if (arbolCanasto) {
                infoSpan.innerHTML = `<strong>🏘️ ${arbolCanasto.nombre_marca} · Canasto ${arbolCanasto.codigo_canasto}</strong> <span style="color: #15803d; font-weight: 600; margin-left: 8px;">👥 ${arbolCanasto.total_vecinos} ${arbolCanasto.total_vecinos === 1 ? 'vecino' : 'vecinos'} · ${arbolCanasto.total_unidades} bolsas (${presupuesto.articulos.length} artículos distintos)</span> <span style="color: #6c757d; margin-left: 8px;">📅 ${arbolCanasto.fecha_entrega_label || fechaFormateada}</span>${textoModificado}`;
            } else {
                infoSpan.innerHTML = `<strong>Presupuesto ${presupuesto.presupuesto_id}</strong> <span style="color: #6c757d; margin-left: 10px;">📅 ${fechaFormateada}</span> <span style="color: #6c757d; margin-left: 10px;">(${presupuesto.articulos.length} artículos)</span>${textoModificado}`;
            }

            clickeableDiv.appendChild(iconSpan);
            clickeableDiv.appendChild(estadoSpan);
            clickeableDiv.appendChild(infoSpan);

            // Contenedor de botones del presupuesto
            const botonesPresupuesto = document.createElement('div');
            botonesPresupuesto.style.display = 'flex';
            botonesPresupuesto.style.gap = '8px';
            botonesPresupuesto.style.flexWrap = 'wrap';

            // Botón imprimir (solo en acordeón "Imprimir")
            if (containerId === 'pedidos-imprimir') {
                const btnImprimirPresup = document.createElement('button');
                btnImprimirPresup.textContent = esCanastoNodo ? '✅ Validar e Imprimir Canasto' : '📄 Imprimir';
                btnImprimirPresup.className = 'admin-button';
                btnImprimirPresup.style.padding = '6px 12px';
                btnImprimirPresup.style.fontSize = '12px';
                if (esCanastoNodo) {
                    btnImprimirPresup.style.background = '#15803d';
                    btnImprimirPresup.style.color = '#ffffff';
                }
                btnImprimirPresup.addEventListener('click', (e) => {
                    e.stopPropagation();
                    console.log(`[VIGÍA] Clic exacto en "Imprimir" para presupuesto: ${presupuesto.presupuesto_id} del cliente: ${cliente.cliente_id}`);
                    imprimirPresupuestoIndividual(cliente.cliente_id, presupuesto.presupuesto_id);
                });
                botonesPresupuesto.appendChild(btnImprimirPresup);

                // Botón "⏳ En Espera" si el presupuesto tiene al menos un faltante
                const articulosFaltantesPresup = (presupuesto.articulos || []).filter(a => !a.es_ingrediente && parseFloat(a.faltante) > 0);
                if (articulosFaltantesPresup.length > 0) {
                    const btnEsperaPresup = document.createElement('button');
                    btnEsperaPresup.innerHTML = '⏳ En Espera';
                    btnEsperaPresup.className = 'admin-button';
                    btnEsperaPresup.style.padding = '6px 12px';
                    btnEsperaPresup.style.fontSize = '12px';
                    btnEsperaPresup.style.backgroundColor = '#d97706'; // Ámbar cálido
                    btnEsperaPresup.style.color = '#ffffff';
                    btnEsperaPresup.style.border = 'none';
                    btnEsperaPresup.style.marginLeft = '4px';
                    btnEsperaPresup.title = 'Enviar este pedido a la solapa Pendientes de Compra (En Espera)';
                    btnEsperaPresup.addEventListener('click', (e) => {
                        e.stopPropagation();
                        const faltantePrincipal = articulosFaltantesPresup[0];
                        if (typeof window.abrirModalDerivarCompras === 'function') {
                            window.abrirModalDerivarCompras({
                                articulo_numero: faltantePrincipal.articulo_numero,
                                codigo_barras: faltantePrincipal.codigo_barras,
                                descripcion: faltantePrincipal.descripcion,
                                cantidad_faltante: faltantePrincipal.faltante,
                                id_presupuesto_local: presupuesto.id_presupuesto_local || faltantePrincipal.id_presupuesto_local || presupuesto.presupuesto_id,
                                id_presupuesto_ext: presupuesto.presupuesto_id || ''
                            });
                        }
                    });
                    botonesPresupuesto.appendChild(btnEsperaPresup);
                }
            }

            // Botón verificar (solo en acordeón "Armar Pedido")
            if (containerId === 'pedidos-armar') {
                if (esVecinoNodo) {
                    const btnHojaVecino = document.createElement('button');
                    btnHojaVecino.textContent = '🖨️ Hoja Vecino';
                    btnHojaVecino.title = 'Ver / Reimprimir Hoja Marca Blanca individual de este vecino';
                    btnHojaVecino.className = 'admin-button';
                    btnHojaVecino.style.padding = '6px 10px';
                    btnHojaVecino.style.fontSize = '12px';
                    btnHojaVecino.style.background = '#a2553b';
                    btnHojaVecino.style.color = '#ffffff';
                    btnHojaVecino.addEventListener('click', (e) => {
                        e.stopPropagation();
                        const urlInd = `${base}/impresion-presupuesto?cliente_id=${cliente.cliente_id}&presupuesto_id=${encodeURIComponent(presupuesto.presupuesto_id)}&formato=pdf&contexto=produccion`;
                        window.open(urlInd, 'lamda_remito_print');
                    });
                    botonesPresupuesto.appendChild(btnHojaVecino);
                }

                const btnVerificarPresup = document.createElement('button');
                btnVerificarPresup.textContent = '🔍 Verificar';
                btnVerificarPresup.className = 'admin-button';
                btnVerificarPresup.style.padding = '6px 12px';
                btnVerificarPresup.style.fontSize = '12px';
                btnVerificarPresup.style.background = '#007bff';
                btnVerificarPresup.addEventListener('click', (e) => {
                    e.stopPropagation();
                    abrirModalArmarPedido(cliente.cliente_id, presupuesto.presupuesto_id);
                });
                botonesPresupuesto.appendChild(btnVerificarPresup);

                if (!esVecinoNodo && !esCanastoNodo) {
                    const btnEtqLamdaArm = document.createElement('button');
                    btnEtqLamdaArm.type = 'button';
                    btnEtqLamdaArm.textContent = '🏷️ Etiqueta LAMDA';
                    btnEtqLamdaArm.title = 'Imprimir etiqueta tradicional LAMDA para este pedido';
                    btnEtqLamdaArm.className = 'admin-button';
                    btnEtqLamdaArm.style.padding = '6px 10px';
                    btnEtqLamdaArm.style.fontSize = '12px';
                    btnEtqLamdaArm.style.background = '#0284c7';
                    btnEtqLamdaArm.style.color = '#ffffff';
                    btnEtqLamdaArm.addEventListener('click', (e) => {
                        e.stopPropagation();
                        imprimirEtiquetaLamdaModal(1);
                    });
                    botonesPresupuesto.appendChild(btnEtqLamdaArm);
                }

                // Menú contextual (clic derecho) para reversión de estado
                presupuestoHeader.addEventListener('contextmenu', (e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    mostrarMenuContextualGenerico(e, [
                        {
                            label: 'Devolver a bandeja de impresión',
                            icon: '🔙',
                            action: () => revertirAImprimir(presupuesto.presupuesto_id, cliente.cliente_id)
                        }
                    ]);
                });
                // Indicador visual sutil de que el clic derecho está disponible
                presupuestoHeader.title = 'Clic derecho para más opciones';
            }

            // NUEVO: Botón "Retira Depósito" (no aplica a rutas locales NL-), Reimpresión Zebra/A4 de Nodos y Rolback QA (solo en acordeón "Pedido Listo")
            if (containerId === 'pedidos-listo') {
                const esRutaLocalNodo = Boolean(esVecinoNodo && (
                    String(vecinoNodo?.estado_operativo || '').toUpperCase() === 'LISTO_RUTA_LAMDA' ||
                    ['LOGISTICA_LOCAL_LAMDA', 'ENVIO_LOCAL_PROGRAMADO'].includes(String(vecinoNodo?.ep_operador_postal || '').toUpperCase()) ||
                    Boolean(vecinoNodo?.ruta_maestra_id)
                ));
                if (!esRutaLocalNodo) {
                    const btnRetiraDeposito = document.createElement('button');
                    btnRetiraDeposito.textContent = '🏪 Retira Depósito';
                    btnRetiraDeposito.className = 'admin-button';
                    btnRetiraDeposito.style.padding = '6px 12px';
                    btnRetiraDeposito.style.fontSize = '12px';
                    btnRetiraDeposito.style.background = '#17a2b8';
                    btnRetiraDeposito.addEventListener('click', async (e) => {
                        e.stopPropagation();
                        await marcarComoRetiraDeposito(presupuesto.presupuesto_id, cliente.cliente_id);
                    });
                    botonesPresupuesto.appendChild(btnRetiraDeposito);
                }

                if (esVecinoNodo && vecinoNodo && vecinoNodo.pedido_id) {
                    const btnZebraFila = document.createElement('button');
                    btnZebraFila.type = 'button';
                    btnZebraFila.textContent = '🏷️ Reimprimir Zebra';
                    btnZebraFila.title = 'Vista previa y reimpresión de etiqueta térmica Zebra 50×25 mm';
                    btnZebraFila.className = 'admin-button';
                    btnZebraFila.style.padding = '6px 10px';
                    btnZebraFila.style.fontSize = '12px';
                    btnZebraFila.style.background = '#0f766e';
                    btnZebraFila.style.color = '#ffffff';
                    btnZebraFila.addEventListener('click', (e) => {
                        e.stopPropagation();
                        if (typeof window.verYReimprimirEtiquetaAsimetricaNodo === 'function') {
                            window.verYReimprimirEtiquetaAsimetricaNodo(vecinoNodo.pedido_id, 1, [vecinoNodo], vecinoNodo.nombre_marca || '');
                        }
                    });
                    botonesPresupuesto.appendChild(btnZebraFila);

                    const btnHojaA4Fila = document.createElement('button');
                    btnHojaA4Fila.type = 'button';
                    btnHojaA4Fila.textContent = '🖨️ Hoja A4';
                    btnHojaA4Fila.title = 'Reimprimir Hoja A4 Marca Blanca sin precios';
                    btnHojaA4Fila.className = 'admin-button';
                    btnHojaA4Fila.style.padding = '6px 10px';
                    btnHojaA4Fila.style.fontSize = '12px';
                    btnHojaA4Fila.style.background = '#15803d';
                    btnHojaA4Fila.style.color = '#ffffff';
                    btnHojaA4Fila.addEventListener('click', (e) => {
                        e.stopPropagation();
                        const urlInd = `${base}/impresion-presupuesto?cliente_id=${cliente.cliente_id}&presupuesto_id=${encodeURIComponent(presupuesto.presupuesto_id)}&formato=pdf&contexto=produccion`;
                        window.open(urlInd, 'lamda_remito_print');
                    });
                    botonesPresupuesto.appendChild(btnHojaA4Fila);
                } else if (!esCanastoNodo) {
                    const btnEtqLamdaListo = document.createElement('button');
                    btnEtqLamdaListo.type = 'button';
                    btnEtqLamdaListo.textContent = '🏷️ Etiqueta LAMDA';
                    btnEtqLamdaListo.title = 'Reimprimir etiqueta tradicional LAMDA para este pedido';
                    btnEtqLamdaListo.className = 'admin-button';
                    btnEtqLamdaListo.style.padding = '6px 10px';
                    btnEtqLamdaListo.style.fontSize = '12px';
                    btnEtqLamdaListo.style.background = '#0284c7';
                    btnEtqLamdaListo.style.color = '#ffffff';
                    btnEtqLamdaListo.addEventListener('click', (e) => {
                        e.stopPropagation();
                        imprimirEtiquetaLamdaModal(1);
                    });
                    botonesPresupuesto.appendChild(btnEtqLamdaListo);
                }

                // Menú contextual (clic derecho) de Reversión (QA y Operativa)
                presupuestoHeader.addEventListener('contextmenu', (e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    mostrarMenuContextualGenerico(e, [
                        {
                            label: 'Regresar a Armar Pedido (Reset)',
                            icon: '🔄',
                            action: () => revertirAArmarPedido(presupuesto.presupuesto_id, cliente.cliente_id)
                        }
                    ]);
                });
                presupuestoHeader.title = 'Clic derecho para reversión';
            }

            // NUEVO: Botón "Volver a Reparto" (solo en acordeón "Retira por Depósito")
            if (containerId === 'pedidos-retira') {
                const btnVolverReparto = document.createElement('button');
                btnVolverReparto.textContent = '🔙 Volver a Reparto';
                btnVolverReparto.className = 'admin-button';
                btnVolverReparto.style.padding = '6px 12px';
                btnVolverReparto.style.fontSize = '12px';
                btnVolverReparto.style.background = '#ffc107';
                btnVolverReparto.style.color = '#000';
                btnVolverReparto.addEventListener('click', async (e) => {
                    e.stopPropagation();
                    await revertirRetiraDeposito(presupuesto.presupuesto_id, cliente.cliente_id);
                });
                botonesPresupuesto.appendChild(btnVolverReparto);

                // NUEVO: Botón "Facturación Local" (con lógica condicional según estado del presupuesto)
                const estadoLower = (presupuesto.presupuesto_estado || '').toLowerCase().trim();
                
                if (estadoLower === 'facturado' || estadoLower === 'entregado' || estadoLower === 'retirado') {
                    // Si ya está facturado, mostramos badge inerte
                    const badgeFacturado = document.createElement('span');
                    badgeFacturado.textContent = '🟢 Facturado';
                    badgeFacturado.style.padding = '6px 12px';
                    badgeFacturado.style.fontSize = '12px';
                    badgeFacturado.style.fontWeight = 'bold';
                    badgeFacturado.style.color = '#047857';
                    badgeFacturado.style.backgroundColor = '#ecfdf5';
                    badgeFacturado.style.border = '1px solid #10b981';
                    badgeFacturado.style.borderRadius = '4px';
                    badgeFacturado.style.marginLeft = '8px';
                    badgeFacturado.style.display = 'inline-flex';
                    badgeFacturado.style.alignItems = 'center';
                    botonesPresupuesto.appendChild(badgeFacturado);
                } else if (estadoLower === 'enviado a facturación' || estadoLower === 'enviado a facturacion') {
                    // Si ya fue enviado a facturación, mostramos badge inerte
                    const badgeEnviado = document.createElement('span');
                    badgeEnviado.textContent = '⏳ Enviado a Facturación';
                    badgeEnviado.style.padding = '6px 12px';
                    badgeEnviado.style.fontSize = '12px';
                    badgeEnviado.style.fontWeight = 'bold';
                    badgeEnviado.style.color = '#1d4ed8';
                    badgeEnviado.style.backgroundColor = '#eff6ff';
                    badgeEnviado.style.border = '1px solid #3b82f6';
                    badgeEnviado.style.borderRadius = '4px';
                    badgeEnviado.style.marginLeft = '8px';
                    badgeEnviado.style.display = 'inline-flex';
                    badgeEnviado.style.alignItems = 'center';
                    botonesPresupuesto.appendChild(badgeEnviado);
                } else {
                    // Si no, mostramos el botón interactivo de "Facturación Local"
                    const btnFacturaLocal = document.createElement('button');
                    btnFacturaLocal.textContent = '🧾 Facturación Local';
                    btnFacturaLocal.className = 'admin-button';
                    btnFacturaLocal.style.padding = '6px 12px';
                    btnFacturaLocal.style.fontSize = '12px';
                    btnFacturaLocal.style.background = '#8e4785'; // Púrpura
                    btnFacturaLocal.style.color = '#fff';
                    btnFacturaLocal.style.marginLeft = '8px'; // Separación
                    btnFacturaLocal.addEventListener('click', async (e) => {
                        e.stopPropagation();
                        const idPresupuesto = presupuesto.id_presupuesto_local || presupuesto.presupuesto_id;
                        await enviarAFacturacionLocal(idPresupuesto, cliente.cliente_id);
                    });
                    botonesPresupuesto.appendChild(btnFacturaLocal);
                }

                // Botón compacto "Avisar listo" / chip "✓ Avisado HH:MM" (solo en acordeón "Retira por Depósito")
                const idPresupRetiro = presupuesto.id_presupuesto_local || presupuesto.presupuesto_id;
                const chipAviso = (window.LamdaRetiroDepositoModal && typeof window.LamdaRetiroDepositoModal.formatearChipAvisoListo === 'function')
                    ? window.LamdaRetiroDepositoModal.formatearChipAvisoListo(presupuesto.aviso_retiro_enviado_at, presupuesto.aviso_retiro_detalle)
                    : { avisado: Boolean(presupuesto.aviso_retiro_enviado_at), texto: presupuesto.aviso_retiro_enviado_at ? '✓ Avisado' : '📲 Avisar listo', tooltip: 'Avisar al cliente por WhatsApp que su pedido está listo para retirar' };
                const btnAvisarListo = document.createElement('button');
                btnAvisarListo.type = 'button';
                btnAvisarListo.textContent = chipAviso.texto;
                btnAvisarListo.title = chipAviso.tooltip;
                btnAvisarListo.className = 'admin-button';
                btnAvisarListo.setAttribute('data-testid', `btn-avisar-listo-${idPresupRetiro}`);
                btnAvisarListo.style.padding = '6px 11px';
                btnAvisarListo.style.fontSize = '12px';
                btnAvisarListo.style.fontWeight = '700';
                btnAvisarListo.style.marginLeft = '8px';
                if (chipAviso.avisado) {
                    btnAvisarListo.style.background = '#dcfce7';
                    btnAvisarListo.style.color = '#166534';
                    btnAvisarListo.style.border = '1px solid #86efac';
                } else {
                    btnAvisarListo.style.background = '#f0fdfa';
                    btnAvisarListo.style.color = '#0f766e';
                    btnAvisarListo.style.border = '1px solid #5eead4';
                }
                btnAvisarListo.addEventListener('click', (e) => {
                    e.stopPropagation();
                    if (!window.LamdaRetiroDepositoModal || typeof window.LamdaRetiroDepositoModal.abrirAvisoListo !== 'function') {
                        alert('El módulo de Aviso de Retiro todavía se está cargando. Recargá la página e intentá de nuevo.');
                        return;
                    }
                    window.LamdaRetiroDepositoModal.abrirAvisoListo({
                        presupuestoId: idPresupRetiro,
                        onEnviado: async () => {
                            mostrarToast('📲 Aviso enviado al cliente', 'success');
                            await cargarPedidosPorCliente();
                        }
                    });
                });
                botonesPresupuesto.appendChild(btnAvisarListo);

                // Botón "Registrar Retiro" (solo en acordeón "Retira por Depósito")
                const btnEntregado = document.createElement('button');
                btnEntregado.textContent = '✅ Registrar Retiro';
                btnEntregado.className = 'admin-button';
                btnEntregado.setAttribute('data-testid', `btn-registrar-retiro-${idPresupRetiro}`);
                btnEntregado.style.padding = '6px 12px';
                btnEntregado.style.fontSize = '12px';
                btnEntregado.style.background = '#28a745'; // Verde
                btnEntregado.style.color = '#fff';
                btnEntregado.style.marginLeft = '8px'; // Separación
                btnEntregado.addEventListener('click', async (e) => {
                    e.stopPropagation();
                    await marcarPresupuestoEntregado(idPresupRetiro, cliente.cliente_id);
                });
                botonesPresupuesto.appendChild(btnEntregado);
            }

            const presupuestoId = `presupuesto-${containerId}-${cliente.cliente_id}-${idx}`;
            clickeableDiv.addEventListener('click', () => {
                const contenidoPresup = document.getElementById(presupuestoId);
                if (contenidoPresup.style.display === 'none' || contenidoPresup.style.display === '') {
                    contenidoPresup.style.display = 'block';
                    iconSpan.style.transform = 'rotate(180deg)';
                    presupuestoHeader.style.backgroundColor = '#e9ecef';
                } else {
                    contenidoPresup.style.display = 'none';
                    iconSpan.style.transform = 'rotate(0deg)';
                    presupuestoHeader.style.backgroundColor = '#f8f9fa';
                }
            });

            if (containerId !== 'pedidos-en-reparto-nodo') {
                if (esVecinoNodo && vecinoNodo && vecinoNodo.pedido_id && vecinoNodo.codigo_canasto) {
                const btnZebraVecino = document.createElement('button');
                btnZebraVecino.textContent = vecinoNodo.bolsa_lista ? '🏷️ Reimprimir Etiqueta' : '🏷️ Etiqueta Zebra';
                btnZebraVecino.className = 'admin-button';
                btnZebraVecino.style.padding = '6px 10px';
                btnZebraVecino.style.fontSize = '12px';
                btnZebraVecino.style.background = '#0f766e';
                btnZebraVecino.style.color = '#fff';
                btnZebraVecino.addEventListener('click', (e) => {
                    e.stopPropagation();
                    if (typeof window.armarYVerEtiquetaVecinoDesdeProduccion === 'function') {
                        window.armarYVerEtiquetaVecinoDesdeProduccion(vecinoNodo.pedido_id, vecinoNodo.codigo_canasto, false);
                    }
                });
                botonesPresupuesto.appendChild(btnZebraVecino);
            } else if (esCanastoNodo) {
                const btnBolsasZebra = document.createElement('button');
                btnBolsasZebra.textContent = '🏷️ Etiquetas Zebra + QR Canasto';
                btnBolsasZebra.className = 'admin-button';
                btnBolsasZebra.style.padding = '6px 12px';
                btnBolsasZebra.style.fontSize = '12px';
                btnBolsasZebra.style.background = '#0f766e';
                btnBolsasZebra.style.color = '#fff';
                btnBolsasZebra.addEventListener('click', (e) => {
                    e.stopPropagation();
                    if (typeof window.abrirModalBolsasCanastoLamda === 'function') {
                        window.abrirModalBolsasCanastoLamda(presupuesto.presupuesto_id);
                    }
                });
                botonesPresupuesto.appendChild(btnBolsasZebra);

                if (containerId === 'pedidos-listo' || containerId === 'pedidos-retira') {
                    const btnQrGestor = document.createElement('button');
                    btnQrGestor.textContent = '📲 Entregar Canasto QR al Gestor';
                    btnQrGestor.className = 'admin-button';
                    btnQrGestor.style.padding = '6px 12px';
                    btnQrGestor.style.fontSize = '12px';
                    btnQrGestor.style.background = '#0d9488';
                    btnQrGestor.style.color = '#fff';
                    btnQrGestor.addEventListener('click', (e) => {
                        e.stopPropagation();
                        if (typeof window.abrirModalEntregaQrCanastoLamda === 'function') {
                            window.abrirModalEntregaQrCanastoLamda(presupuesto.presupuesto_id, cliente.cliente_id);
                        }
                    });
                    botonesPresupuesto.appendChild(btnQrGestor);
                }
            }
            }

            if (esCanastoNodo || esVecinoNodo) {
                presupuestoHeader.style.backgroundColor = '#f0fdf4';
                presupuestoHeader.style.borderBottom = '1px solid #bbf7d0';
            }

            presupuestoHeader.appendChild(clickeableDiv);
            presupuestoHeader.appendChild(botonesPresupuesto);
            presupuestoDiv.appendChild(presupuestoHeader);

            // Contenido del presupuesto (tabla de artículos de cada vecino del Nodo o cliente tradicional)
            const presupuestoContenido = document.createElement('div');
            presupuestoContenido.id = presupuestoId;
            presupuestoContenido.style.display = (esCanastoNodo || esVecinoNodo) ? 'block' : 'none';

            const tabla = document.createElement('table');
            tabla.className = 'articulos-tabla';

            const thead = document.createElement('thead');
            // Para Stand By, Retira por Depósito y En Reparto de Nodos (solo lectura), mostrar Descripción y Cantidad
            if (containerId === 'pedidos-standby-container' || containerId === 'pedidos-retira' || containerId === 'pedidos-en-reparto-nodo') {
                thead.innerHTML = `
                    <tr>
                        <th>Descripción</th>
                        <th>Cantidad</th>
                    </tr>
                `;
            } else {
                thead.innerHTML = `
                    <tr>
                        <th>Artículo</th>
                        <th>Descripción</th>
                        <th>Cantidad</th>
                        <th>Stock Disponible</th>
                        <th>Faltante</th>
                        <th>Estado</th>
                    </tr>
                `;
            }
            tabla.appendChild(thead);

            const tbody = document.createElement('tbody');
            presupuesto.articulos.forEach(articulo => {
                const tr = document.createElement('tr');

                // Para Stand By, Retira por Depósito y En Reparto de Nodos: solo Descripción y Cantidad
                if (containerId === 'pedidos-standby-container' || containerId === 'pedidos-retira' || containerId === 'pedidos-en-reparto-nodo') {
                    const tdDescripcion = document.createElement('td');
                    tdDescripcion.textContent = articulo.descripcion || articulo.articulo_numero || '-';
                    tr.appendChild(tdDescripcion);

                    const tdPedidoTotal = document.createElement('td');
                    tdPedidoTotal.textContent = articulo.pedido_total;
                    tr.appendChild(tdPedidoTotal);
                } else {
                    // Para otros acordeones: mostrar todas las columnas
                    const tdArticulo = document.createElement('td');
                    tdArticulo.textContent = articulo.articulo_numero;
                    tr.appendChild(tdArticulo);

                    const tdDescripcion = document.createElement('td');
                    if (articulo.es_ingrediente) {
                        tdDescripcion.innerHTML = `${articulo.descripcion || '-'} <span style="font-size: 0.85em; color: #64748b; font-style: italic;">(Stock Cliente)</span>`;
                    } else if (articulo.es_saldo_ingrediente) {
                        const kgTxt = articulo.kilos_saldo ? `${Number(articulo.kilos_saldo)} kg` : 'Saldo';
                        tdDescripcion.innerHTML = `${articulo.descripcion || '-'} <span style="font-size: 0.82em; background: #fef3c7; color: #92400e; border: 1px solid #f59e0b; padding: 1px 6px; border-radius: 4px; font-weight: 700; margin-left: 6px;">⚖️ Saldo Ingrediente (${kgTxt})</span>`;
                    } else {
                        tdDescripcion.textContent = articulo.descripcion || '-';
                    }
                    tr.appendChild(tdDescripcion);

                    const tdPedidoTotal = document.createElement('td');
                    tdPedidoTotal.textContent = articulo.pedido_total;
                    tr.appendChild(tdPedidoTotal);

                    const tdStockDisponible = document.createElement('td');
                    if (articulo.es_ingrediente) {
                        tdStockDisponible.textContent = '-';
                    } else if (articulo.es_saldo_ingrediente) {
                        tdStockDisponible.innerHTML = `<span style="color:#b45309;font-weight:700;font-size:0.88em;" title="Ya descontado del stock de ingredientes">⚖️ Descontado</span>`;
                    } else {
                        tdStockDisponible.textContent = articulo.stock_disponible;
                        if (articulo.en_disputa === true || articulo.estado_stock === 'EN_DISPUTA') {
                            const subInfo = document.createElement('div');
                            subInfo.style.fontSize = '0.75em';
                            subInfo.style.color = '#d9480f';
                            subInfo.style.fontWeight = 'bold';
                            subInfo.textContent = `(Cola: ${articulo.demanda_global || articulo.pedido_total})`;
                            subInfo.title = `Demanda activa total: ${articulo.demanda_global || articulo.pedido_total} un. en ${articulo.pedidos_demandantes || 'varios'} pedidos`;
                            tdStockDisponible.appendChild(subInfo);
                        }
                    }
                    tr.appendChild(tdStockDisponible);

                    const tdFaltante = document.createElement('td');
                    tdFaltante.textContent = (articulo.es_ingrediente || articulo.es_saldo_ingrediente) ? '0' : articulo.faltante;
                    tdFaltante.className = (!articulo.es_ingrediente && !articulo.es_saldo_ingrediente && articulo.faltante > 0) ? 'cantidad-faltante' : 'cantidad-completa';
                    tr.appendChild(tdFaltante);

                    const tdEstado = document.createElement('td');
                    const indicador = document.createElement('span');
                    if (articulo.es_ingrediente) {
                        indicador.className = 'indicador-estado';
                        indicador.style.backgroundColor = '#e2e8f0';
                        indicador.style.color = '#475569';
                        indicador.style.fontWeight = 'bold';
                        indicador.style.padding = '3px 8px';
                        indicador.style.borderRadius = '4px';
                        indicador.textContent = 'KIT / OMITIDO';
                    } else if (articulo.es_saldo_ingrediente) {
                        indicador.className = 'indicador-estado indicador-completo';
                        indicador.textContent = '⚖️ Saldo Listo';
                    } else {
                        indicador.className = 'indicador-estado ' + calcularIndicadorEstado(articulo);
                        if (articulo.en_disputa === true || articulo.estado_stock === 'EN_DISPUTA') {
                            indicador.textContent = 'En Disputa';
                            indicador.title = `Stock Comprometido: Hay ${articulo.stock_disponible} disponible(s) para ${articulo.demanda_global || articulo.pedido_total} unidades demandadas en ${articulo.pedidos_demandantes || 'varios'} pedidos`;
                            tr.classList.add('fila-en-disputa');
                        } else {
                            indicador.textContent = articulo.faltante > 0 ? 'Faltante' : 'Completo';
                        }
                    }
                    tdEstado.appendChild(indicador);

                    // Botón pequeño "⏳ En Espera" en la fila específica si hay faltante
                    if (containerId === 'pedidos-imprimir' && !articulo.es_ingrediente && !articulo.es_saldo_ingrediente && parseFloat(articulo.faltante) > 0) {
                        const btnFilaEspera = document.createElement('button');
                        btnFilaEspera.innerHTML = '⏳ En Espera';
                        btnFilaEspera.className = 'btn-fila-espera';
                        btnFilaEspera.title = `Enviar este pedido a Pendientes por faltante de ${articulo.descripcion || articulo.articulo_numero}`;
                        btnFilaEspera.style.marginLeft = '8px';
                        btnFilaEspera.style.padding = '2px 7px';
                        btnFilaEspera.style.fontSize = '11px';
                        btnFilaEspera.style.fontWeight = 'bold';
                        btnFilaEspera.style.backgroundColor = '#fef3c7';
                        btnFilaEspera.style.color = '#92400e';
                        btnFilaEspera.style.border = '1px solid #f59e0b';
                        btnFilaEspera.style.borderRadius = '4px';
                        btnFilaEspera.style.cursor = 'pointer';
                        btnFilaEspera.style.verticalAlign = 'middle';
                        btnFilaEspera.style.transition = 'all 0.2s';
                        btnFilaEspera.addEventListener('mouseover', () => {
                            btnFilaEspera.style.backgroundColor = '#fde68a';
                        });
                        btnFilaEspera.addEventListener('mouseout', () => {
                            btnFilaEspera.style.backgroundColor = '#fef3c7';
                        });
                        btnFilaEspera.addEventListener('click', (e) => {
                            e.stopPropagation();
                            if (typeof window.abrirModalDerivarCompras === 'function') {
                                window.abrirModalDerivarCompras({
                                    articulo_numero: articulo.articulo_numero,
                                    codigo_barras: articulo.codigo_barras,
                                    descripcion: articulo.descripcion,
                                    cantidad_faltante: articulo.faltante,
                                    id_presupuesto_local: presupuesto.id_presupuesto_local || articulo.id_presupuesto_local || presupuesto.presupuesto_id,
                                    id_presupuesto_ext: presupuesto.presupuesto_id || ''
                                });
                            }
                        });
                        tdEstado.appendChild(btnFilaEspera);
                    }

                    tr.appendChild(tdEstado);
                }

                tbody.appendChild(tr);
            });

            tabla.appendChild(tbody);

            if (arbolCanasto && Array.isArray(arbolCanasto.vecinos) && arbolCanasto.vecinos.length > 0) {
                const mapaStockPresup = new Map();
                (presupuesto.articulos || []).forEach(a => {
                    mapaStockPresup.set(String(a.articulo_numero || '').trim().toUpperCase(), a);
                });

                const arbolWrapper = document.createElement('div');
                arbolWrapper.style.cssText = 'padding: 12px 14px; background: #ffffff;';

                const subHeaderArbol = document.createElement('div');
                subHeaderArbol.style.cssText = 'display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 8px; margin-bottom: 10px; padding-bottom: 6px; border-bottom: 1px dashed #cbd5e1;';
                subHeaderArbol.innerHTML = `
                    <div style="font-size: 13px; font-weight: 700; color: #14532d;">
                        🌳 Desglose en Árbol por Vecino de ${arbolCanasto.nombre_marca} (${arbolCanasto.vecinos.length} pedidos individuales · ${arbolCanasto.bolsas_armadas}/${arbolCanasto.vecinos.length} bolsas etiquetadas)
                    </div>
                    <div style="display: flex; gap: 6px; align-items: center;">
                        <button type="button" class="btn-qr-maestro-inline"
                            style="background: #0f172a; color: #fff; border: none; border-radius: 5px; padding: 4px 10px; font-size: 11.5px; font-weight: 700; cursor: pointer;">
                            🖨️ QR Maestro Canasto
                        </button>
                    </div>
                `;
                const btnQrInline = subHeaderArbol.querySelector('.btn-qr-maestro-inline');
                if (btnQrInline) {
                    btnQrInline.addEventListener('click', (e) => {
                        e.stopPropagation();
                        if (typeof window.verQrMaestroCanastoDesdeProduccion === 'function') {
                            window.verQrMaestroCanastoDesdeProduccion(arbolCanasto.canasto_id);
                        }
                    });
                }
                arbolWrapper.appendChild(subHeaderArbol);

                // Nivel 2: Cada vecino del Nodo
                arbolCanasto.vecinos.forEach((vecino, vIdx) => {
                    const vecContainer = document.createElement('div');
                    vecContainer.style.cssText = 'border: 1px solid #cbd5e1; border-left: 4px solid #16a34a; border-radius: 6px; margin-bottom: 10px; overflow: hidden; background: #f8fafc;';

                    const vecHeader = document.createElement('div');
                    vecHeader.style.cssText = 'padding: 8px 12px; display: flex; justify-content: space-between; align-items: center; gap: 8px; flex-wrap: wrap; cursor: pointer; background: #f0fdf4; border-bottom: 1px solid #dcfce7;';

                    const modEntregaTxt = vecino.modalidad_entrega === 'ENVIO_BARRIAL'
                        ? `🛵 Envío Barrial (${vecino.direccion_entrega || 'Domicilio'})`
                        : `🏪 Retira en ${arbolCanasto.nombre_marca}`;
                    const cantItemsVec = (vecino.items || []).length;
                    const badgeBolsa = vecino.bolsa_lista
                        ? `<span style="background:#dcfce7; color:#166534; border:1px solid #86efac; font-size:11px; font-weight:700; padding:2px 8px; border-radius:99px;">✅ Bolsa etiquetada</span>`
                        : `<span style="background:#fef3c7; color:#92400e; border:1px solid #fcd34d; font-size:11px; font-weight:700; padding:2px 8px; border-radius:99px;">⏳ Pendiente etiqueta</span>`;

                    const vecLeft = document.createElement('div');
                    vecLeft.style.cssText = 'display: flex; align-items: center; gap: 8px; flex-wrap: wrap; flex: 1;';
                    const chevVec = document.createElement('span');
                    chevVec.textContent = '▼';
                    chevVec.style.cssText = 'font-size: 12px; color: #15803d; font-weight: bold; width: 14px;';
                    const vecInfo = document.createElement('span');
                    vecInfo.style.fontSize = '13px';
                    vecInfo.innerHTML = `<strong>👤 ${vecino.vecino_nombre}</strong> <span style="background:#0f172a; color:#fff; font-size:11px; font-weight:700; padding:1px 6px; border-radius:4px; margin-left:4px;">#${vecino.codigo_pedido}</span> <span style="color:#475569; margin-left:6px;">(${cantItemsVec} ${cantItemsVec === 1 ? 'artículo' : 'artículos'} · ${vecino.total_unidades_vecino} bolsas · ${modEntregaTxt} · ${vecino.medio_pago})</span> ${badgeBolsa}`;
                    vecLeft.appendChild(chevVec);
                    vecLeft.appendChild(vecInfo);

                    const btnZebraVec = document.createElement('button');
                    btnZebraVec.type = 'button';
                    btnZebraVec.textContent = vecino.bolsa_lista ? '🏷️ Ver / Reimprimir Etiqueta' : '🏷️ Etiqueta Zebra Vecino';
                    btnZebraVec.style.cssText = 'background: #16a34a; color: #fff; border: none; border-radius: 5px; padding: 5px 10px; font-size: 11.5px; font-weight: 700; cursor: pointer;';
                    btnZebraVec.addEventListener('click', (e) => {
                        e.stopPropagation();
                        if (typeof window.armarYVerEtiquetaVecinoDesdeProduccion === 'function') {
                            window.armarYVerEtiquetaVecinoDesdeProduccion(vecino.id, arbolCanasto.codigo_canasto, false);
                        }
                    });

                    vecHeader.appendChild(vecLeft);
                    vecHeader.appendChild(btnZebraVec);

                    // Nivel 3: Artículos de cada vecino
                    const vecBody = document.createElement('div');
                    const vecKey = `prod-vec-${containerId}-${arbolCanasto.codigo_canasto}-${vecino.id || vIdx}`;
                    window.vecinosContraidosProduccion = window.vecinosContraidosProduccion || new Set();
                    const estaContraido = window.vecinosContraidosProduccion.has(vecKey);
                    vecBody.style.display = estaContraido ? 'none' : 'block';
                    chevVec.textContent = estaContraido ? '▶' : '▼';

                    vecHeader.addEventListener('click', () => {
                        if (vecBody.style.display === 'none') {
                            vecBody.style.display = 'block';
                            chevVec.textContent = '▼';
                            window.vecinosContraidosProduccion.delete(vecKey);
                        } else {
                            vecBody.style.display = 'none';
                            chevVec.textContent = '▶';
                            window.vecinosContraidosProduccion.add(vecKey);
                        }
                    });

                    const tablaVec = document.createElement('table');
                    tablaVec.className = 'articulos-tabla';
                    tablaVec.style.margin = '0';
                    tablaVec.innerHTML = `
                        <thead>
                            <tr style="background:#f1f5f9;">
                                <th style="width:18%;">Código SKU</th>
                                <th style="width:44%;">Artículo pedido por ${vecino.vecino_nombre}</th>
                                <th style="width:13%; text-align:center;">Cantidad</th>
                                <th style="width:13%; text-align:center;">Stock Depósito</th>
                                <th style="width:12%; text-align:center;">Estado</th>
                            </tr>
                        </thead>
                        <tbody>
                            ${(vecino.items || []).map(itV => {
                                const skuUp = String(itV.sku_nodo || '').trim().toUpperCase();
                                const stArt = mapaStockPresup.get(skuUp);
                                const stockDisp = stArt ? stArt.stock_disponible : '-';
                                const faltArt = stArt ? (parseFloat(stArt.faltante) || 0) : 0;
                                const estBadge = faltArt > 0
                                    ? `<span class="indicador-estado indicador-faltantes">Faltante (${faltArt})</span>`
                                    : `<span class="indicador-estado indicador-completo">Completo</span>`;
                                const presLbl = itV.presentacion_etiqueta ? ` <span style="color:#64748b;">(${itV.presentacion_etiqueta})</span>` : '';
                                return `
                                    <tr>
                                        <td style="font-family:monospace; font-weight:600;">${itV.sku_nodo}</td>
                                        <td>${itV.nombre_publico}${presLbl}</td>
                                        <td style="text-align:center; font-weight:700;">${itV.cantidad}</td>
                                        <td style="text-align:center;">${stockDisp}</td>
                                        <td style="text-align:center;">${estBadge}</td>
                                    </tr>
                                `;
                            }).join('')}
                        </tbody>
                    `;
                    vecBody.appendChild(tablaVec);

                    vecContainer.appendChild(vecHeader);
                    vecContainer.appendChild(vecBody);
                    arbolWrapper.appendChild(vecContainer);
                });

                // Resumen consolidado de estantería plegable debajo del árbol de vecinos
                const detailsConsolidado = document.createElement('details');
                detailsConsolidado.open = faltantes > 0;
                detailsConsolidado.style.cssText = 'margin-top: 8px; border: 1px solid #e2e8f0; border-radius: 6px; padding: 8px 10px; background: #f8fafc;';
                const summaryConsolidado = document.createElement('summary');
                summaryConsolidado.style.cssText = 'cursor: pointer; font-weight: 700; font-size: 12.5px; color: #334155;';
                summaryConsolidado.textContent = `📦 Total consolidado de mercadería del Canasto para estantería (${presupuesto.articulos.length} artículos distintos · ${arbolCanasto.total_unidades} bolsas totales)`;
                detailsConsolidado.appendChild(summaryConsolidado);
                tabla.style.marginTop = '8px';
                detailsConsolidado.appendChild(tabla);
                arbolWrapper.appendChild(detailsConsolidado);

                presupuestoContenido.appendChild(arbolWrapper);
            } else {
                presupuestoContenido.appendChild(tabla);
            }
            presupuestoDiv.appendChild(presupuestoContenido);
            contenido.appendChild(presupuestoDiv);
        });

        // Botones de acción por cliente (al final de todos los presupuestos) - FUERA DEL LOOP
        const accionesDiv = document.createElement('div');
        accionesDiv.style.padding = '15px';
        accionesDiv.style.textAlign = 'center';
        accionesDiv.style.borderTop = '2px solid #dee2e6';
        accionesDiv.style.marginTop = '10px';

        if (containerId !== 'pedidos-en-reparto-nodo') {
            // Calcular artículos faltantes de todos los presupuestos
            const articulosFaltantes = cliente.articulos.filter(art => art.faltante > 0);

            if (articulosFaltantes.length > 0) {
                const btnAsignar = document.createElement('button');
                btnAsignar.textContent = `Asignar Faltantes (${articulosFaltantes.length})`;
                btnAsignar.className = 'admin-button';
                btnAsignar.addEventListener('click', () => mostrarModalAsignarFaltantes(cliente.cliente_id, articulosFaltantes));
                accionesDiv.appendChild(btnAsignar);
            }

            // Mostrar botón "Imprimir Todos" en acordeón "Imprimir" (para Nodos incluso con 1 canasto, para incluir la Hoja Resumen LAMDA -> Nodo)
            if (containerId === 'pedidos-imprimir' && (esClienteNodo ? presupuestos.length >= 1 : presupuestos.length > 1)) {
                const btnImprimirTodos = document.createElement('button');
                btnImprimirTodos.textContent = esClienteNodo
                    ? `📄 Imprimir Nodo: 1 Hoja Resumen LAMDA + ${presupuestos.length} ${presupuestos.length === 1 ? 'Hoja Vecino (Marca Blanca)' : 'Hojas Vecinos (Marca Blanca)'}`
                    : '📄 Imprimir Todos de Este Cliente';
                btnImprimirTodos.className = 'admin-button';
                btnImprimirTodos.style.marginLeft = '10px';
                if (esClienteNodo) {
                    btnImprimirTodos.style.background = '#15803d';
                    btnImprimirTodos.style.color = '#ffffff';
                }
                btnImprimirTodos.addEventListener('click', () => imprimirPresupuestoCliente(cliente.cliente_id));
                accionesDiv.appendChild(btnImprimirTodos);
            }
        }

        if (accionesDiv.childElementCount > 0) {
            contenido.appendChild(accionesDiv);
        }
        clienteDiv.appendChild(contenido);
        contenedor.appendChild(clienteDiv);
    });
}

// Función para renderizar pedidos por cliente (MODIFICADA para soportar agrupación por secuencia)
function renderPedidosCliente(pedidos) {
    if (!pedidos || pedidos.length === 0) {
        // Si no hay datos, limpiar todos los contenedores
        const containers = ['pedidos-imprimir', 'pedidos-armar', 'pedidos-listo', 'pedidos-retira', 'pedidos-en-reparto-nodo'];
        containers.forEach(id => {
            const container = document.getElementById(id);
            if (container) {
                container.innerHTML = '<p class="mensaje-info">No hay pedidos pendientes para la fecha seleccionada.</p>';
            }
        });

        // Resetear contadores
        actualizarContadoresSecuencia({ imprimir: [], armar_pedido: [], pedido_listo: [], retira_deposito: [], en_reparto_nodo: [] });
        return;
    }

    console.log('🔍 Renderizando pedidos por cliente con agrupación por secuencia...');

    // Agrupar por secuencia
    const grupos = agruparPresupuestosPorSecuencia(pedidos);

    // Renderizar cada grupo en su contenedor
    renderizarGrupoSecuencia('pedidos-imprimir', grupos.imprimir, 'Imprimir / Imprimir Modificado');
    renderizarGrupoSecuencia('pedidos-armar', grupos.armar_pedido, 'Armar Pedido');
    renderizarGrupoSecuencia('pedidos-listo', grupos.pedido_listo, 'Pedido Listo');
    renderizarGrupoSecuencia('pedidos-retira', grupos.retira_deposito, 'Retira por Depósito');
    renderizarGrupoSecuencia('pedidos-en-reparto-nodo', grupos.en_reparto_nodo, 'En Reparto de Nodos');

    // Actualizar contadores en títulos
    actualizarContadoresSecuencia(grupos);
}

// Función para calcular clase indicador estado
function calcularIndicadorEstado(articulo) {
    if (articulo.en_disputa === true || articulo.estado_stock === 'EN_DISPUTA') return 'indicador-disputa';
    if (articulo.faltante === 0) return 'indicador-completo';
    if (articulo.faltante < articulo.pedido_total) return 'indicador-parcial';
    return 'indicador-faltantes';
}

// Función para toggle acordeon - MODIFICADA para buscar en el contexto correcto
function toggleAcordeon(clienteId, containerId) {
    // Buscar el contenido con ID único por sección
    const contenido = document.getElementById(`contenido-${containerId}-${clienteId}`);
    window.acordeonesClientesAbiertos = window.acordeonesClientesAbiertos || new Set();
    const key = `${containerId}-${clienteId}`;

    if (contenido) {
        if (contenido.style.display === 'block') {
            contenido.style.display = 'none';
            window.acordeonesClientesAbiertos.delete(key);
        } else {
            contenido.style.display = 'block';
            window.acordeonesClientesAbiertos.add(key);
        }
    } else {
        console.warn(`⚠️ No se encontró contenido para cliente ${clienteId} en ${containerId}`);
    }
}

// Función para abrir acordeon del cliente DENTRO de una sección específica
function abrirAcordeonEnSeccion(clienteId, containerId) {
    console.log(`🔍 [DEBUG] Iniciando abrirAcordeonEnSeccion(${clienteId}, ${containerId})`);

    // PASO 1: Expandir el acordeón del cliente
    const contenidoId = `contenido-${containerId}-${clienteId}`;
    const contenido = document.getElementById(contenidoId);
    window.acordeonesClientesAbiertos = window.acordeonesClientesAbiertos || new Set();
    window.acordeonesClientesAbiertos.add(`${containerId}-${clienteId}`);

    console.log(`🔍 [DEBUG] Buscando contenido con ID: ${contenidoId}`);
    console.log(`🔍 [DEBUG] Contenido encontrado:`, contenido ? 'SÍ' : 'NO');

    if (contenido) {
        const displayAntes = contenido.style.display;
        contenido.style.display = 'block';
        const displayDespues = contenido.style.display;

        console.log(`✅ [DEBUG] Acordeón del cliente expandido - Display: ${displayAntes} → ${displayDespues}`);

        // PASO 2: Expandir todos los presupuestos dentro del cliente en Imprimir y Armar Pedido
        if (containerId === 'pedidos-armar' || containerId === 'pedidos-imprimir') {
            setTimeout(() => {
                // Buscar todos los divs de presupuesto dentro del contenido del cliente
                const presupuestoDivs = contenido.querySelectorAll('div[style*="margin-bottom: 15px"]');
                console.log(`🔍 [DEBUG] Divs de presupuesto encontrados: ${presupuestoDivs.length}`);

                // Buscar todos los contenidos de presupuesto con el patrón correcto (presupuesto-containerId-clienteId-*)
                const presupuestosContenido = contenido.querySelectorAll(`[id^="presupuesto-${containerId}-${clienteId}-"]`);
                console.log(`🔍 [DEBUG] Contenidos de presupuesto encontrados: ${presupuestosContenido.length}`);

                presupuestosContenido.forEach((presupuestoContenido, idx) => {
                    // Expandir el contenido del presupuesto
                    presupuestoContenido.style.display = 'block';

                    // Buscar el header del presupuesto (es el previousElementSibling)
                    const presupuestoHeader = presupuestoContenido.previousElementSibling;
                    if (presupuestoHeader) {
                        // Buscar el div clickeable dentro del header (el primero)
                        const clickeableDiv = presupuestoHeader.querySelector('div[style*="cursor: pointer"]');

                        // Buscar el icono dentro del clickeable div
                        const iconSpan = clickeableDiv ? clickeableDiv.querySelector('span') : presupuestoHeader.querySelector('span');
                        if (iconSpan) {
                            iconSpan.style.transform = 'rotate(180deg)';
                        }
                        presupuestoHeader.style.backgroundColor = '#e9ecef';
                    }

                    console.log(`   ✅ [DEBUG] Presupuesto ${idx} expandido: ${presupuestoContenido.id}`);
                });
            }, 200);
        }
    } else {
        console.error(`❌ [DEBUG] No se encontró contenido con ID: ${contenidoId}`);

        // Listar todos los IDs de contenido en el DOM para debugging
        const todosLosContenidos = document.querySelectorAll('.cliente-contenido');
        console.log(`🔍 [DEBUG] Total de contenidos en el DOM: ${todosLosContenidos.length}`);
        todosLosContenidos.forEach((cont, idx) => {
            console.log(`   [${idx}] ID: ${cont.id}`);
        });
    }
}

// Función para forzar expansión de sección principal
function forzarExpandirSeccion(sectionId) {
    const content = document.getElementById(sectionId);
    const button = document.querySelector(`[onclick="toggleSection('${sectionId}')"]`);

    if (content && content.style.display === 'none') {
        // Expandir
        content.style.display = 'block';
        content.classList.add('expanding');
        content.classList.remove('collapsing');
        if (button) {
            button.setAttribute('aria-expanded', 'true');
        }

        setTimeout(() => {
            content.classList.remove('expanding');
        }, 300);

        console.log(`📂 Sección ${sectionId} expandida`);
    } else if (content) {
        console.log(`📂 Sección ${sectionId} ya estaba expandida`);
    }
}

// Función para mostrar modal asignar faltantes
function mostrarModalAsignarFaltantes(clienteId, articulosFaltantes) {
    const modal = document.getElementById('modal-asignar-faltantes');
    const usuarioSelect = document.getElementById('usuario-asignar');
    const mensaje = document.getElementById('modal-mensaje');
    const listaFaltantes = document.getElementById('articulos-faltantes-lista');

    mensaje.textContent = '';
    usuarioSelect.innerHTML = '';
    listaFaltantes.innerHTML = '';
    modal.style.display = 'block';

    // Guardar datos para asignacion
    modal.dataset.clienteId = clienteId;
    modal.dataset.articulosFaltantes = JSON.stringify(articulosFaltantes);

    // Renderizar lista de artículos faltantes con inputs
    articulosFaltantes.forEach(articulo => {
        const itemDiv = document.createElement('div');
        itemDiv.style.marginBottom = '10px';
        itemDiv.style.padding = '10px';
        itemDiv.style.border = '1px solid #ccc';
        itemDiv.style.borderRadius = '4px';

        const label = document.createElement('label');
        label.textContent = `${articulo.articulo_numero} - ${articulo.descripcion || 'Sin descripción'}`;
        label.style.display = 'block';
        label.style.fontWeight = 'bold';
        label.style.marginBottom = '5px';

        const input = document.createElement('input');
        input.type = 'number';
        input.min = '0';
        input.max = articulo.faltante;
        input.value = articulo.faltante;
        input.dataset.articuloNumero = articulo.articulo_numero;
        input.dataset.descripcion = articulo.descripcion || '';
        input.style.width = '100px';

        const spanInfo = document.createElement('span');
        spanInfo.textContent = ` (Faltante: ${articulo.faltante})`;
        spanInfo.style.color = '#666';
        spanInfo.style.fontSize = '12px';

        itemDiv.appendChild(label);
        itemDiv.appendChild(input);
        itemDiv.appendChild(spanInfo);
        listaFaltantes.appendChild(itemDiv);
    });

    cargarUsuariosParaModal();
}

// Función para cerrar modal asignar
function cerrarModalAsignar() {
    const modal = document.getElementById('modal-asignar-faltantes');
    modal.style.display = 'none';
}

// Función para confirmar asignacion de faltantes
async function confirmarAsignacionFaltantes() {
    const modal = document.getElementById('modal-asignar-faltantes');
    const usuarioSelect = document.getElementById('usuario-asignar');
    const mensaje = document.getElementById('modal-mensaje');
    const listaFaltantes = document.getElementById('articulos-faltantes-lista');

    const clienteId = parseInt(modal.dataset.clienteId);
    const usuarioId = parseInt(usuarioSelect.value);

    if (!usuarioId) {
        mensaje.textContent = 'Seleccione un usuario para asignar.';
        mensaje.className = 'mensaje-error';
        return;
    }

    // Recopilar artículos faltantes de los inputs
    const inputs = listaFaltantes.querySelectorAll('input[type="number"]');
    const articulosFaltantes = [];

    inputs.forEach(input => {
        const cantidadFaltante = parseInt(input.value);
        if (cantidadFaltante > 0) {
            articulosFaltantes.push({
                articulo_numero: input.dataset.articuloNumero,
                descripcion: input.dataset.descripcion,
                cantidad_faltante: cantidadFaltante
            });
        }
    });

    if (articulosFaltantes.length === 0) {
        mensaje.textContent = 'Debe asignar al menos un artículo con cantidad mayor a 0.';
        mensaje.className = 'mensaje-error';
        return;
    }

    mensaje.textContent = 'Asignando...';
    mensaje.className = 'mensaje-info';

    try {
        const response = await fetch(`${base}/asignar-faltantes`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                usuario_id: usuarioId,
                cliente_id: clienteId,
                articulos_faltantes: articulosFaltantes,
                observaciones: 'Asignacion desde pedidos por cliente'
            })
        });

        if (!response.ok) {
            const errorData = await response.json();
            throw new Error(errorData.message || 'Error al asignar faltantes');
        }

        mensaje.textContent = 'Asignación exitosa.';
        mensaje.className = 'mensaje-exito';

        // Refrescar pedidos
        cargarPedidosPorCliente();

        setTimeout(() => {
            cerrarModalAsignar();
        }, 1500);
    } catch (error) {
        mensaje.textContent = error.message;
        mensaje.className = 'mensaje-error';
    }
}

/**
 * Actualiza la secuencia de presupuestos a "Armar_Pedido"
 */
async function actualizarSecuenciaPresupuestos(presupuestosIds) {
    try {
        console.log(`🔄 Actualizando secuencia de ${presupuestosIds.length} presupuestos a "Armar_Pedido"...`);

        const response = await fetch(`${base}/actualizar-secuencia`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({
                presupuestos_ids: presupuestosIds,
                nueva_secuencia: 'Armar_Pedido'
            })
        });

        const data = await response.json();

        if (response.ok && data.success) {
            console.log(`✅ Secuencia actualizada: ${data.actualizados} presupuestos`);
            return true;
        } else {
            console.error('❌ Error al actualizar secuencia:', data.error);
            return false;
        }
    } catch (error) {
        console.error('❌ Error al actualizar secuencia:', error);
        return false;
    }
}

/**
 * Obtiene todos los IDs de presupuestos de un cliente desde los datos cargados
 * @param {number} clienteId - ID del cliente
 * @param {Array<string>} secuenciasFiltro - Opcional: filtrar por secuencias
 * @returns {Array<number>} Array de IDs internos de presupuestos
 */
function obtenerPresupuestosDeCliente(clienteId, secuenciasFiltro = null) {
    const presupuestosIds = new Set();

    // Buscar en los datos cargados
    if (window.clientesPedidos && window.clientesPedidos.length > 0) {
        const cliente = window.clientesPedidos.find(c => c.cliente_id === clienteId);
        if (cliente && cliente.articulos) {
            cliente.articulos.forEach(art => {
                // Aplicar filtro de secuencia si existe
                if (secuenciasFiltro && secuenciasFiltro.length > 0) {
                    const secuenciaArticulo = (art.secuencia || 'Imprimir').trim();
                    if (secuenciasFiltro.includes(secuenciaArticulo) && art.presupuesto_id) {
                        presupuestosIds.add(art.presupuesto_id);
                    }
                } else {
                    if (art.presupuesto_id) {
                        presupuestosIds.add(art.presupuesto_id);
                    }
                }
            });
        }
    }

    return Array.from(presupuestosIds);
}

/**
 * Obtiene todos los IDs EXTERNOS de presupuestos de todos los clientes desde los datos cargados
 * @param {Array<string>} secuenciasFiltro - Opcional: Array de secuencias para filtrar
 * @returns {Array<string>} Array de IDs externos de presupuestos (id_presupuesto_ext)
 */
function obtenerTodosLosPresupuestosExternos(secuenciasFiltro = null) {
    const presupuestosIdsExternos = new Set();

    console.log(`📋 [OBTENER-PRESUP-EXT] Filtro de secuencias:`, secuenciasFiltro || 'NINGUNO (todos)');

    if (window.clientesPedidos && window.clientesPedidos.length > 0) {
        window.clientesPedidos.forEach(cliente => {
            if (cliente.articulos) {
                // Agrupar por presupuesto_id para obtener id_presupuesto_ext único
                const presupuestosMap = new Map();

                cliente.articulos.forEach(art => {
                    // Si hay filtro de secuencias, verificar que el artículo pertenezca a alguna
                    const secuenciaArticulo = (art.secuencia || 'Imprimir').trim();

                    if (secuenciasFiltro && secuenciasFiltro.length > 0) {
                        if (secuenciasFiltro.includes(secuenciaArticulo)) {
                            if (art.presupuesto_id && !presupuestosMap.has(art.presupuesto_id)) {
                                presupuestosMap.set(art.presupuesto_id, art.presupuesto_id);
                                presupuestosIdsExternos.add(art.presupuesto_id);
                            }
                        }
                    } else {
                        // Sin filtro: comportamiento original
                        if (art.presupuesto_id && !presupuestosMap.has(art.presupuesto_id)) {
                            presupuestosMap.set(art.presupuesto_id, art.presupuesto_id);
                            presupuestosIdsExternos.add(art.presupuesto_id);
                        }
                    }
                });
            }
        });
    }

    const resultado = Array.from(presupuestosIdsExternos);
    console.log(`📋 [OBTENER-PRESUP-EXT] IDs externos encontrados: ${resultado.length}`, resultado);

    return resultado;
}

// Función para imprimir todos los presupuestos de un cliente (o todos los vecinos de un Nodo Barrial)
async function imprimirPresupuestoCliente(clienteId) {
    console.log(`📄 Imprimiendo presupuestos del cliente ${clienteId}...`);

    // 1. Obtener IDs de presupuestos del cliente que están en etapa de impresión
    const presupuestosIds = obtenerPresupuestosDeCliente(clienteId, ['Imprimir', 'Imprimir_Modificado']);
    console.log(`📋 Presupuestos a imprimir: ${presupuestosIds.length}`, presupuestosIds);

    if (presupuestosIds.length === 0) {
        alert('No hay presupuestos pendientes de impresión para este cliente.');
        return;
    }

    const fechaCorteInput = document.getElementById('fecha-corte');
    const fechaCorte = fechaCorteInput && fechaCorteInput.value
        ? fechaCorteInput.value
        : new Date().toISOString().slice(0, 10);
    const idsParam = presupuestosIds.join(',');
    const baseQueryString = `fecha=${fechaCorte}&cliente_id=${clienteId}&presupuestos_ext_ids=${encodeURIComponent(idsParam)}`;

    try {
        const kilosOverrides = await preValidarImpresion(baseQueryString);
        const overrideParam = kilosOverrides ? `&kilos_override=${encodeURIComponent(JSON.stringify(kilosOverrides))}` : '';

        // 2. Abrir impresión (1 hoja individual por cada presupuesto / vecino)
        const urlPdf = `${base}/impresion-presupuesto?${baseQueryString}&formato=pdf&contexto=produccion${overrideParam}`;
        const urlHtml = `${base}/impresion-presupuesto?${baseQueryString}&formato=html&contexto=produccion${overrideParam}`;

        const win = window.open(urlPdf, 'lamda_remito_print');

        setTimeout(() => {
            if (!win || win.closed || typeof win.closed == 'undefined') {
                window.open(urlHtml, 'lamda_remito_print');
            }
        }, 2000);

        // 3. Actualizar secuencia a "Armar_Pedido" (Verificación) y abrir automáticamente ese acordeón
        const actualizado = await actualizarSecuenciaPresupuestos(presupuestosIds);
        if (actualizado) {
            window.acordeonesClientesAbiertos = window.acordeonesClientesAbiertos || new Set();
            window.acordeonesClientesAbiertos.add(`pedidos-armar-${clienteId}`);
            await cargarPedidosPorCliente();
            forzarExpandirSeccion('pedidos-armar-section');
            abrirAcordeonEnSeccion(clienteId, 'pedidos-armar');
            const secArmar = document.getElementById('pedidos-armar-section');
            if (secArmar) {
                secArmar.scrollIntoView({ behavior: 'smooth', block: 'start' });
            }
        }
    } catch (err) {
        if (err.message === "USUARIO_CANCELO_MODAL") {
            console.log("🚫 [REMITO-R] Impresión por cliente cancelada por validación de Kilos.");
            return;
        }
        console.error(err);
    }
}

// NUEVA FUNCIÓN AÑADIDA: Hard Fallback
async function preValidarImpresion(queryString) {
    try {
        const checkUrl = `${base}/validar-impresion?${queryString}`;
        console.log(`[VIGÍA] FRONTEND - Iniciando preValidarImpresion`);
        console.log(`[VIGÍA] FRONTEND - Payload Exacto enviado a API:`, queryString);
        console.log(`[VIGÍA] FRONTEND - URI:`, checkUrl);
        
        const res = await fetch(checkUrl);
        const data = await res.json();
        
        console.log(`[VIGÍA] FRONTEND - RAW RESPONSE de la validación:`, data);
        
        if (data.requireKilos && data.missing && data.missing.length > 0) {
            console.log(`[VIGÍA] FRONTEND - CONDICIÓN IF EVALUADA: TRUE (Requiere Kilos) -> Abriendo Modal Swal`);
            let htmlInputs = '';
            data.missing.forEach((item, index) => {
                htmlInputs += `
                    <div style="margin-bottom: 10px; text-align: left;">
                        <label style="font-weight: bold; font-size: 14px;">${item.articulo} - ${item.descripcion}</label>
                        <input type="number" id="kilos_override_${index}" class="swal2-input" placeholder="Peso total en kg" style="margin-top: 5px;" step="0.01">
                        <input type="hidden" id="kilos_articulo_${index}" value="${item.articulo}">
                    </div>
                `;
            });
            
            const result = await Swal.fire({
                title: 'Faltan Kilos en Artículos',
                html: htmlInputs,
                icon: 'warning',
                showCancelButton: true,
                confirmButtonText: 'Guardar e Imprimir',
                cancelButtonText: 'Cancelar',
                preConfirm: () => {
                    const overrides = {};
                    let hasError = false;
                    data.missing.forEach((item, index) => {
                        const val = document.getElementById(`kilos_override_${index}`).value;
                        if (!val || parseFloat(val) <= 0) {
                            hasError = true;
                        } else {
                            overrides[item.articulo] = parseFloat(val);
                        }
                    });
                    if (hasError) {
                        Swal.showValidationMessage('Debe ingresar un peso válido mayor a 0 para todos los artículos listados.');
                        return false;
                    }
                    return overrides;
                }
            });
            
            if (result.isConfirmed) {
                console.log(`[VIGÍA] FRONTEND - Usuario Confirmó Kilos! Guardando y Resolviendo con:`, result.value);
                
                // Persistir los pesos de forma asíncrona en la base de datos local
                const savePromises = Object.entries(result.value).map(async ([artNum, peso]) => {
                    try {
                        const response = await fetch(`/api/logistica/articulos/${encodeURIComponent(artNum)}/peso`, {
                            method: 'PUT',
                            headers: {
                                'Content-Type': 'application/json'
                            },
                            body: JSON.stringify({ kilos_unidad: peso })
                        });
                        const resData = await response.json();
                        if (resData.success) {
                            console.log(`✅ [VIGÍA] FRONTEND - Peso persistido para ${artNum} -> ${peso} kg`);
                        } else {
                            console.warn(`⚠️ [VIGÍA] FRONTEND - Error guardando peso para ${artNum}:`, resData.error);
                        }
                    } catch (saveErr) {
                        console.error(`❌ [VIGÍA] FRONTEND - Falla de red guardando peso para ${artNum}:`, saveErr);
                    }
                });
                
                // Esperar a que se guarden todos los pesos en BD antes de proceder
                await Promise.all(savePromises);
                
                return result.value; // Resuelve con los overrides
            } else {
                console.log(`[VIGÍA] FRONTEND - Usuario CANCELÓ Modal! Bloqueando promesa.`);
                return Promise.reject(new Error("USUARIO_CANCELO_MODAL"));
            }
        } else {
            console.log(`[VIGÍA] FRONTEND - CONDICIÓN IF EVALUADA: FALSE (No requiere kilos o missing empty) -> Bypass OK`);
            return null; // Todo validado correctamente, sin overrides
        }
    } catch (err) {
        if (err.message === "USUARIO_CANCELO_MODAL") {
            throw err;
        }
        console.error("Error pre-validando impresión", err);
        // Fallback: si falla el chequeo de red, simplemente sigue por defecto
        console.log(`[VIGÍA] FRONTEND - FALLO DE RED/CATCH -> Bypass por Fallback`);
        return null;
    }
}

// Función para imprimir un presupuesto individual
async function imprimirPresupuestoIndividual(clienteId, presupuestoId) {
    console.log(`📄 Imprimiendo presupuesto individual: Cliente ${clienteId}, Presupuesto ${presupuestoId}`);

    const baseQueryString = `cliente_id=${clienteId}&presupuesto_id=${presupuestoId}`;

    try {
        const kilosOverrides = await preValidarImpresion(baseQueryString);
        
        let overrideParam = kilosOverrides ? `&kilos_override=${encodeURIComponent(JSON.stringify(kilosOverrides))}` : '';
        // 1. Abrir impresión
        const urlPdf = `${base}/impresion-presupuesto?${baseQueryString}&formato=pdf&contexto=produccion${overrideParam}`;
        const urlHtml = `${base}/impresion-presupuesto?${baseQueryString}&formato=html&contexto=produccion${overrideParam}`;

        const win = window.open(urlPdf, 'lamda_remito_print');

        setTimeout(() => {
            if (!win || win.closed || typeof win.closed == 'undefined') {
                window.open(urlHtml, 'lamda_remito_print');
            }
        }, 2000);

        // 2. Actualizar secuencia a "Armar_Pedido"
        const actualizado = await actualizarSecuenciaPresupuestos([presupuestoId]);
        if (actualizado) {
            window.acordeonesClientesAbiertos = window.acordeonesClientesAbiertos || new Set();
            window.acordeonesClientesAbiertos.add(`pedidos-armar-${clienteId}`);
            await cargarPedidosPorCliente();
            forzarExpandirSeccion('pedidos-armar-section');
            abrirAcordeonEnSeccion(clienteId, 'pedidos-armar');
            const secArmar = document.getElementById('pedidos-armar-section');
            if (secArmar) {
                secArmar.scrollIntoView({ behavior: 'smooth', block: 'start' });
            }
        }
    } catch (err) {
        if (err.message === "USUARIO_CANCELO_MODAL") {
            console.log("🚫 [REMITO-R] Impresión cancelada por validación de Kilos.");
            return; // Bloqueo de ejecución
        } else {
            console.error(err);
        }
    }
}

// Función para imprimir TODOS los presupuestos del acordeón "Imprimir / Imprimir Modificado"
async function imprimirTodosLosPresupuestos(fechaCorte) {
    console.log(`📄 [IMPRIMIR-TODOS] Imprimiendo presupuestos del acordeón "Imprimir / Imprimir Modificado"`);

    // 1. Obtener IDs EXTERNOS de presupuestos SOLO del acordeón "Imprimir / Imprimir Modificado"
    const secuenciasFiltro = ['Imprimir', 'Imprimir_Modificado'];
    const presupuestosIdsExternos = obtenerTodosLosPresupuestosExternos(secuenciasFiltro);

    console.log(`📋 [IMPRIMIR-TODOS] IDs externos filtrados: ${presupuestosIdsExternos.length}`, presupuestosIdsExternos);

    if (presupuestosIdsExternos.length === 0) {
        alert('No hay presupuestos para imprimir en el acordeón "Imprimir / Imprimir Modificado"');
        return;
    }

    // Registrar qué clientes están siendo impresos para abrirlos automáticamente en Verificación ("Armar Pedido")
    const clientesImpresosSet = new Set();
    if (window.clientesPedidos && Array.isArray(window.clientesPedidos)) {
        window.clientesPedidos.forEach(cli => {
            const tieneParaImprimir = (cli.articulos || []).some(art => {
                const sec = String(art.secuencia || 'Imprimir').trim();
                return secuenciasFiltro.includes(sec);
            });
            if (tieneParaImprimir && cli.cliente_id != null) {
                clientesImpresosSet.add(cli.cliente_id);
            }
        });
    }

    // 2. Construir lista de IDs externos para pasar al backend (igual que botón individual)
    const idsParam = presupuestosIdsExternos.join(',');

    // 3. Abrir impresión usando el MISMO FORMATO que el botón individual
    // El botón individual usa: cliente_id + presupuesto_id (id_presupuesto_ext)
    // Para "todos", usamos: fecha + presupuestos_ext_ids
    const baseQueryString = `fecha=${fechaCorte}&presupuestos_ext_ids=${encodeURIComponent(idsParam)}`;

    try {
        const kilosOverrides = await preValidarImpresion(baseQueryString);
        
        let overrideParam = kilosOverrides ? `&kilos_override=${encodeURIComponent(JSON.stringify(kilosOverrides))}` : '';
        const urlPdf = `${base}/impresion-presupuesto?${baseQueryString}&formato=pdf&contexto=produccion${overrideParam}`;
        const urlHtml = `${base}/impresion-presupuesto?${baseQueryString}&formato=html&contexto=produccion${overrideParam}`;

        console.log(`🔗 [IMPRIMIR-TODOS] URL: ${urlHtml}`);

        const win = window.open(urlPdf, 'lamda_remito_print');

        setTimeout(() => {
            if (!win || win.closed || typeof win.closed == 'undefined') {
                window.open(urlHtml, 'lamda_remito_print');
            }
        }, 2000);

        // 4. Actualizar secuencia a "Armar_Pedido" (usa IDs externos) y desplegar Verificación automáticamente
        if (presupuestosIdsExternos.length > 0) {
            const actualizado = await actualizarSecuenciaPresupuestos(presupuestosIdsExternos);
            if (actualizado) {
                console.log(`✅ [IMPRIMIR-TODOS] Secuencia actualizada para ${presupuestosIdsExternos.length} presupuestos`);
                window.acordeonesClientesAbiertos = window.acordeonesClientesAbiertos || new Set();
                clientesImpresosSet.forEach(cid => {
                    window.acordeonesClientesAbiertos.add(`pedidos-armar-${cid}`);
                });
                await cargarPedidosPorCliente();
                forzarExpandirSeccion('pedidos-armar-section');
                clientesImpresosSet.forEach(cid => {
                    abrirAcordeonEnSeccion(cid, 'pedidos-armar');
                });
                const secArmar = document.getElementById('pedidos-armar-section');
                if (secArmar) {
                    secArmar.scrollIntoView({ behavior: 'smooth', block: 'start' });
                }
            }
        }
    } catch (err) {
        if (err.message === "USUARIO_CANCELO_MODAL") {
            console.log("🚫 [REMITO-R] Impresión en lote cancelada por validación de Kilos.");
            return; // Bloquea la impresión
        } else {
            console.error(err);
        }
    }
}

// Función para filtrar pedidos por cliente
function filtrarPedidosPorCliente() {
    const filtro = document.getElementById('buscar-cliente').value.toLowerCase();
    const contenedor = document.getElementById('pedidos-container');
    const clientes = contenedor.querySelectorAll('.cliente-acordeon');

    clientes.forEach(cliente => {
        const nombre = cliente.querySelector('.cliente-header').textContent.toLowerCase();
        const clienteId = cliente.getAttribute('data-cliente-id');
        if (nombre.includes(filtro) || clienteId.includes(filtro)) {
            cliente.style.display = '';
        } else {
            cliente.style.display = 'none';
        }
    });
}

// Función para cargar usuarios para modal asignar faltantes
async function cargarUsuariosParaModal() {
    const usuarioSelect = document.getElementById('usuario-asignar');
    usuarioSelect.innerHTML = '';

    try {
        const response = await fetch(`${base}/usuarios?rol=2&activo=true`);
        if (!response.ok) {
            throw new Error('Error al cargar usuarios');
        }
        const usuarios = await response.json();

        usuarios.forEach(usuario => {
            const option = document.createElement('option');
            option.value = usuario.id;
            option.textContent = usuario.nombre_completo;
            usuarioSelect.appendChild(option);
        });
    } catch (error) {
        const mensaje = document.getElementById('modal-mensaje');
        mensaje.textContent = error.message;
        mensaje.className = 'mensaje-error';
    }
}

// ==========================================
// FUNCIONES PARA VISTA DE ARTÍCULOS CONSOLIDADOS
// ==========================================

/**
 * Cargar artículos consolidados desde presupuestos confirmados
 * Reutiliza los mismos flujos que la vista por cliente para descripción y stock
 */
async function cargarPedidosArticulos() {
    const contenedor = document.getElementById('articulos-container');
    const totalesDiv = document.getElementById('totales-articulos');
    const fechaCorte = document.getElementById('fecha-corte-articulos').value;

    contenedor.innerHTML = '<p class="mensaje-info">Cargando artículos...</p>';
    totalesDiv.innerHTML = '';

    try {
        // Usar el nuevo endpoint que reutiliza los flujos existentes (incluyendo artículos con stock completo)
        const response = await fetch(`${base}/pedidos-articulos?fecha=${fechaCorte}&incluir_completos=true`);
        if (!response.ok) {
            throw new Error(`Error al cargar artículos: ${response.statusText}`);
        }
        const data = await response.json();
        if (!data.success) {
            throw new Error(data.message || 'Error en la respuesta del servidor');
        }

        // Guardar datos originales para filtrado
        window.articulosOriginales = data.data;
        window.totalesOriginales = data.totales;

        renderPedidosArticulos(data.data, data.totales);
    } catch (error) {
        contenedor.innerHTML = `<p class="mensaje-error">${error.message}</p>`;
        totalesDiv.innerHTML = '';
    }
}

/**
 * Renderizar tabla de artículos consolidados
 * Usa los mismos estilos y estructura que la vista por cliente
 */
function renderPedidosArticulos(articulos, totales) {
    const contenedor = document.getElementById('articulos-container');
    const totalesDiv = document.getElementById('totales-articulos');

    // Renderizar totales por estado
    if (totales) {
        totalesDiv.innerHTML = `
            <span class="indicador-estado indicador-faltantes">Faltantes: ${totales.faltantes}</span>
            <span class="indicador-estado indicador-parcial" style="margin-left: 10px;">Parciales: ${totales.parciales}</span>
            <span class="indicador-estado indicador-completo" style="margin-left: 10px;">Completos: ${totales.completos}</span>
            <span style="margin-left: 20px; color: #666;">Total: ${articulos.length} artículos</span>
        `;
    }

    if (!articulos || articulos.length === 0) {
        contenedor.innerHTML = '<p class="mensaje-info">No hay artículos para la fecha seleccionada.</p>';
        return;
    }

    // Crear tabla con la misma estructura que la vista por cliente
    const tabla = document.createElement('table');
    tabla.className = 'articulos-tabla';

    const thead = document.createElement('thead');
    thead.innerHTML = `
        <tr>
            <th>Artículo</th>
            <th>Descripción</th>
            <th>Pedido Total</th>
            <th>Stock Disponible</th>
            <th>Faltante</th>
            <th>Estado</th>
        </tr>
    `;
    tabla.appendChild(thead);

    const tbody = document.createElement('tbody');
    articulos.forEach(articulo => {
        const tr = document.createElement('tr');
        tr.className = 'expandible-row';
        tr.setAttribute('data-articulo', articulo.articulo_numero);
        tr.setAttribute('data-articulo-numero', articulo.articulo_numero);
        tr.setAttribute('data-estado', articulo.estado.toLowerCase());
        tr.onclick = (e) => {
            if (typeof window.handleFilaClick === 'function') {
                window.handleFilaClick(articulo.articulo_numero, e);
            }
        };

        const tdArticulo = document.createElement('td');
        tdArticulo.textContent = articulo.articulo_numero;
        tr.appendChild(tdArticulo);

        const tdDescripcion = document.createElement('td');
        if (articulo.es_ingrediente) {
            tdDescripcion.innerHTML = `${articulo.descripcion || '-'} <span style="font-size: 0.85em; color: #64748b; font-style: italic;">(Stock Cliente)</span>`;
        } else {
            tdDescripcion.textContent = articulo.descripcion || '-';
        }
        tr.appendChild(tdDescripcion);

        const tdPedidoTotal = document.createElement('td');
        tdPedidoTotal.textContent = articulo.pedido_total;
        tr.appendChild(tdPedidoTotal);

        const tdStockDisponible = document.createElement('td');
        tdStockDisponible.textContent = articulo.es_ingrediente ? '-' : articulo.stock_disponible;
        tr.appendChild(tdStockDisponible);

        const tdFaltante = document.createElement('td');
        tdFaltante.textContent = articulo.es_ingrediente ? '0' : articulo.faltante;
        tdFaltante.className = (!articulo.es_ingrediente && articulo.faltante > 0) ? 'cantidad-faltante' : 'cantidad-completa';
        tr.appendChild(tdFaltante);

        const tdEstado = document.createElement('td');
        const indicador = document.createElement('span');
        if (articulo.es_ingrediente) {
            indicador.className = 'indicador-estado';
            indicador.style.backgroundColor = '#e2e8f0';
            indicador.style.color = '#475569';
            indicador.style.fontWeight = 'bold';
            indicador.style.padding = '3px 8px';
            indicador.style.borderRadius = '4px';
            indicador.textContent = 'KIT / OMITIDO';
        } else {
            indicador.className = 'indicador-estado ' + calcularIndicadorEstadoArticulo(articulo);
            indicador.textContent = articulo.estado;
        }
        tdEstado.appendChild(indicador);
        tr.appendChild(tdEstado);

        // Columna de acciones con botón Pack
        const tdAcciones = document.createElement('td');
        tdAcciones.onclick = (e) => e.stopPropagation();

        const btnPack = document.createElement('button');
        btnPack.className = 'pack-button pack-config-btn';
        btnPack.textContent = '🧩 Pack';
        btnPack.setAttribute('data-codigo', articulo.articulo_numero);
        btnPack.onclick = () => {
            if (typeof window.abrirModalPack === 'function') {
                window.abrirModalPack(articulo.articulo_numero);
            }
        };
        tdAcciones.appendChild(btnPack);
        tr.appendChild(tdAcciones);

        tbody.appendChild(tr);
    });

    tabla.appendChild(tbody);
    contenedor.innerHTML = '';
    contenedor.appendChild(tabla);
}

/**
 * Calcular clase CSS para indicador de estado de artículo
 * Reutiliza la misma lógica que la vista por cliente
 */
function calcularIndicadorEstadoArticulo(articulo) {
    const estado = (articulo.estado || '').toUpperCase();
    switch (estado) {
        case 'COMPLETO':
            return 'indicador-completo';
        case 'PARCIAL':
            return 'indicador-parcial';
        case 'FALTANTE':
            return 'indicador-faltantes';
        case 'EN_DISPUTA':
        case 'DISPUTA':
            return 'indicador-disputa';
        default:
            return 'indicador-faltantes';
    }
}

/**
 * Filtrar artículos por texto y estado
 * Aplica filtros sobre los datos originales y re-renderiza
 */
function filtrarPedidosArticulos() {
    if (!window.articulosOriginales) {
        return;
    }

    const filtroTexto = document.getElementById('buscar-articulo').value.toLowerCase();
    const filtroEstado = document.getElementById('filtro-estado-articulos').value;

    let articulosFiltrados = window.articulosOriginales;

    // Filtro por texto (artículo o descripción)
    if (filtroTexto.trim()) {
        articulosFiltrados = articulosFiltrados.filter(art =>
            art.articulo_numero.toLowerCase().includes(filtroTexto) ||
            (art.descripcion && art.descripcion.toLowerCase().includes(filtroTexto))
        );
    }

    // Filtro por estado
    if (filtroEstado && filtroEstado !== 'todos') {
        articulosFiltrados = articulosFiltrados.filter(art =>
            art.estado.toLowerCase() === filtroEstado.toLowerCase()
        );
    }

    // Recalcular totales para los artículos filtrados
    const totalesFiltrados = articulosFiltrados.reduce((acc, art) => {
        switch (art.estado.toUpperCase()) {
            case 'COMPLETO':
                acc.completos++;
                break;
            case 'PARCIAL':
                acc.parciales++;
                break;
            case 'FALTANTE':
                acc.faltantes++;
                break;
        }
        return acc;
    }, { faltantes: 0, parciales: 0, completos: 0 });

    renderPedidosArticulos(articulosFiltrados, totalesFiltrados);
}

// ==========================================
// FUNCIONES PARA MODAL DE ARMAR PEDIDO (VERIFICACIÓN INTERACTIVA)
// ==========================================

// Estado del modal de verificación
let estadoVerificacion = {
    presupuesto_id: null,
    cliente_id: null,
    articulos: [],
    articulosConfirmados: 0,
    totalArticulos: 0,
    empaque_bolsas_cantidad: 0
};

function seleccionarEmpaqueManualModal(cant) {
    const num = Math.max(0, Math.round(Number(cant || 0)));
    estadoVerificacion.empaque_bolsas_cantidad = num;
    document.querySelectorAll('#armar-empaque-chips .armar-empaque-chip').forEach(btn => {
        const val = Number(btn.getAttribute('data-bolsas'));
        if (val === num) {
            btn.style.background = '#0f766e';
            btn.style.color = '#ffffff';
            btn.style.outline = '2px solid #134e4a';
        } else {
            btn.style.background = '#e2e8f0';
            btn.style.color = '#1e293b';
            btn.style.outline = 'none';
        }
    });
}
window.seleccionarEmpaqueManualModal = seleccionarEmpaqueManualModal;

/**
 * Abre el modal de verificación de pedido
 */
function abrirModalArmarPedido(clienteId, presupuestoId) {
    console.log(`🔍 Abriendo modal de verificación: Cliente ${clienteId}, Presupuesto ${presupuestoId}`);

    // Obtener artículos del presupuesto
    const articulos = obtenerArticulosPresupuesto(clienteId, presupuestoId);

    if (!articulos || articulos.length === 0) {
        alert('No se encontraron artículos para este presupuesto');
        return;
    }

    // Inicializar estado
    const cliRefInit = (window.clientesPedidos || []).find(c => String(c.cliente_id) === String(clienteId));
    const vnInit = cliRefInit && cliRefInit.vecinos_nodos ? cliRefInit.vecinos_nodos[presupuestoId] : null;
    const modDefInit = String(vnInit?.empaque_config?.modalidad_default_nodo || vnInit?.empaque_config?.modalidad || 'SIN_EMPAQUE').toUpperCase();
    const defaultBolsas = (vnInit && ['LAMDA_ESTANDAR', 'PROPIO_GESTOR'].includes(modDefInit)) ? 1 : 0;

    estadoVerificacion = {
        presupuesto_id: presupuestoId,
        cliente_id: clienteId,
        articulos: articulos.map(art => {
            const esIng = art.es_ingrediente === true;
            return {
                ...art,
                cantidad_confirmada: esIng ? art.pedido_total : 0,
                confirmado: esIng ? true : false
            };
        }),
        articulosConfirmados: articulos.filter(art => art.es_ingrediente === true).length,
        totalArticulos: articulos.length,
        empaque_bolsas_cantidad: defaultBolsas
    };
    seleccionarEmpaqueManualModal(defaultBolsas);
    const empInfoEl = document.getElementById('armar-empaque-info');
    if (empInfoEl) {
        if (vnInit && vnInit.empaque_config && vnInit.empaque_config.requiere_pregunta_mesa) {
            const ec = vnInit.empaque_config;
            empInfoEl.textContent = `${ec.insumo_nombre || 'Bolsa papel madera 38 x 25,5 cm'} · Stock: ${ec.insumo_stock_actual != null ? ec.insumo_stock_actual + ' u.' : 'N/D'}`;
        } else {
            empInfoEl.textContent = 'Opcional · Bolsas de empaque del pedido';
        }
    }

    // Actualizar título del modal
    const titulo = document.getElementById('modal-presupuesto-titulo');
    if (titulo) {
        const cliRef = (window.clientesPedidos || []).find(c => String(c.cliente_id) === String(clienteId));
        const vn = cliRef && cliRef.vecinos_nodos ? cliRef.vecinos_nodos[presupuestoId] : null;
        if (vn) {
            titulo.textContent = `🏘️ ${vn.nombre_marca} — 👤 ${vn.vecino_nombre} (#${vn.codigo_pedido})`;
        } else {
            titulo.textContent = `Presupuesto ${presupuestoId}`;
        }
    }

    // Renderizar tabla de artículos
    renderizarTablaVerificacion();

    // Actualizar progreso
    actualizarProgreso();

    // Limpiar campo de escaneo y feedback
    const scannerInput = document.getElementById('scanner-input');
    const feedback = document.getElementById('scanner-feedback');
    if (scannerInput) {
        scannerInput.value = '';
        scannerInput.focus();
    }
    if (feedback) {
        feedback.className = 'feedback-message';
        feedback.style.display = 'none';
    }

    // Configurar listener para el campo de escaneo
    configurarScannerInput();

    // Mostrar modal
    const modal = document.getElementById('modal-armar-pedido');
    if (modal) {
        modal.style.display = 'flex';
    }

    if (typeof window.inyectarResumenVecinosEnModalChequeo === 'function') {
        window.inyectarResumenVecinosEnModalChequeo(presupuestoId);
    }
    // Verificar si ya está listo (por si solo había artículos completados/ingredientes)
    verificarEstadoCompleto();
}

/**
 * Obtiene los artículos de un presupuesto específico
 */
function obtenerArticulosPresupuesto(clienteId, presupuestoId) {
    if (!window.clientesPedidos) return [];

    const cliente = window.clientesPedidos.find(c => c.cliente_id === clienteId);
    if (!cliente || !cliente.articulos) return [];

    // Filtrar artículos que pertenecen al presupuesto
    return cliente.articulos.filter(art => art.presupuesto_id === presupuestoId);
}

/**
 * Renderiza la tabla de artículos para verificación
 */
function renderizarTablaVerificacion() {
    const tbody = document.getElementById('lista-articulos-verificacion');
    if (!tbody) return;

    tbody.innerHTML = '';

    const cliRef = (window.clientesPedidos || []).find(c => String(c.cliente_id) === String(estadoVerificacion.cliente_id));
    const vnInfo = (cliRef && cliRef.vecinos_nodos && estadoVerificacion.presupuesto_id)
        ? cliRef.vecinos_nodos[estadoVerificacion.presupuesto_id]
        : null;

    estadoVerificacion.articulos.forEach((articulo, index) => {
        const tr = document.createElement('tr');
        tr.className = articulo.confirmado ? 'articulo-confirmado' : 'articulo-pendiente';
        tr.id = `articulo-row-${index}`;

        // Estado
        const tdEstado = document.createElement('td');
        tdEstado.className = 'estado-check';
        tdEstado.textContent = articulo.es_ingrediente ? '✅ KIT' : (articulo.confirmado ? '✅' : '⏳');
        tr.appendChild(tdEstado);

        // Código + referencia de código de barras si difiere del SKU
        const tdCodigo = document.createElement('td');
        const skuTxt = String(articulo.articulo_numero || '').trim();
        const cbTxt = String(articulo.codigo_barras || '').trim();
        if (cbTxt && cbTxt.toUpperCase() !== skuTxt.toUpperCase()) {
            tdCodigo.innerHTML = `<strong>${skuTxt}</strong><div style="font-size: 10.5px; color: #475569; font-family: monospace;">║█║ ${cbTxt}</div>`;
        } else {
            tdCodigo.textContent = skuTxt;
        }
        tr.appendChild(tdCodigo);

        // Descripción (con nombre comercial amigable si es pedido de Vecino de Nodo)
        const tdDescripcion = document.createElement('td');
        const itemVecino = (vnInfo && Array.isArray(vnInfo.items))
            ? vnInfo.items.find(it => String(it.sku_nodo || '').trim().toUpperCase() === skuTxt.toUpperCase())
            : null;
        if (articulo.es_ingrediente) {
            tdDescripcion.innerHTML = `${articulo.descripcion || '-'} <span style="font-size: 0.85em; color: #64748b; font-style: italic;">(Stock Cliente)</span>`;
        } else if (articulo.es_saldo_ingrediente) {
            const kgTxt = articulo.kilos_saldo ? `${Number(articulo.kilos_saldo)} kg` : 'Saldo';
            tdDescripcion.innerHTML = `${articulo.descripcion || '-'} <span style="font-size: 0.82em; background: #fef3c7; color: #92400e; border: 1px solid #f59e0b; padding: 1px 6px; border-radius: 4px; font-weight: 700; margin-left: 6px;">⚖️ Saldo Ingrediente (${kgTxt})</span>`;
        } else if (itemVecino && itemVecino.nombre_publico) {
            const presLbl = itemVecino.presentacion_etiqueta ? ` — ${itemVecino.presentacion_etiqueta}` : '';
            tdDescripcion.innerHTML = `<div style="font-weight: 700; color: #0f172a;">${itemVecino.nombre_publico}${presLbl}</div><div style="font-size: 11px; color: #64748b;">Depósito: ${articulo.descripcion || skuTxt}</div>`;
        } else {
            tdDescripcion.textContent = articulo.descripcion || '-';
        }
        tr.appendChild(tdDescripcion);

        // Cantidad Pedida
        const tdPedida = document.createElement('td');
        tdPedida.textContent = articulo.pedido_total;
        tdPedida.style.textAlign = 'center';
        tr.appendChild(tdPedida);

        // Cantidad Confirmada
        const tdConfirmada = document.createElement('td');
        const inputConfirmada = document.createElement('input');
        inputConfirmada.type = 'number';
        inputConfirmada.step = 'any';
        inputConfirmada.min = '0';
        inputConfirmada.max = articulo.pedido_total;
        inputConfirmada.value = articulo.es_ingrediente ? articulo.pedido_total : articulo.cantidad_confirmada;
        if (articulo.es_ingrediente) inputConfirmada.disabled = true;
        inputConfirmada.style.width = '80px';
        inputConfirmada.style.textAlign = 'center';
        inputConfirmada.addEventListener('change', (e) => {
            const cantidad = parseFloat(e.target.value) || 0;
            marcarArticuloConfirmado(index, cantidad);
        });
        tdConfirmada.appendChild(inputConfirmada);
        tr.appendChild(tdConfirmada);

        // Acciones
        const tdAcciones = document.createElement('td');
        const btnMarcar = document.createElement('button');
        btnMarcar.textContent = articulo.es_ingrediente ? '✓ KIT' : (articulo.confirmado ? '✓' : '✓ OK');
        btnMarcar.className = 'btn-marcar-manual';
        if (articulo.es_ingrediente) btnMarcar.disabled = true;
        btnMarcar.addEventListener('click', () => {
            marcarArticuloConfirmado(index, articulo.pedido_total);
        });
        tdAcciones.appendChild(btnMarcar);
        tr.appendChild(tdAcciones);

        tbody.appendChild(tr);
    });
}

/**
 * Configura el listener para el campo de escaneo
 */
function configurarScannerInput() {
    const scannerInput = document.getElementById('scanner-input');
    if (!scannerInput) return;

    // Remover listeners anteriores
    const newInput = scannerInput.cloneNode(true);
    scannerInput.parentNode.replaceChild(newInput, scannerInput);

    // Agregar nuevo listener
    newInput.addEventListener('keypress', (e) => {
        if (e.key === 'Enter') {
            e.preventDefault();
            const codigo = newInput.value.trim();
            if (codigo) {
                procesarCodigoEscaneado(codigo);
                newInput.value = '';
            }
        }
    });
}

/**
 * Procesa un código escaneado
 */
function procesarCodigoEscaneado(codigo) {
    console.log(`🔍 Código escaneado: ${codigo}`);
    const codigoTrim = String(codigo || '').trim();
    const codigoLower = codigoTrim.toLowerCase();
    const normalizarSimbolosScanner = (s) => String(s || '').trim().toLowerCase().replace(/[-/'`´&_]/g, '/');
    const codigoNorm = normalizarSimbolosScanner(codigoTrim);

    // 1. Buscar artículo en la lista (por articulo_numero o codigo_barras, insensible a mayúsculas y layout ES-LA del lector)
    const index = estadoVerificacion.articulos.findIndex(art => {
        const sku = String(art.articulo_numero || '').trim().toLowerCase();
        const cb = String(art.codigo_barras || '').trim().toLowerCase();
        return (
            (sku && (sku === codigoLower || normalizarSimbolosScanner(sku) === codigoNorm)) ||
            (cb && (cb === codigoLower || normalizarSimbolosScanner(cb) === codigoNorm))
        );
    });

    if (index !== -1) {
        // Artículo encontrado
        const articulo = estadoVerificacion.articulos[index];
        const totalPedido = parseFloat(articulo.pedido_total) || 0;
        const confirmadaActual = parseFloat(articulo.cantidad_confirmada) || 0;
        const restante = Math.round((totalPedido - confirmadaActual) * 1000) / 1000;
        const etiquetaArt = articulo.articulo_numero || codigoTrim;

        if (restante <= 0.0001) {
            // Ya se escaneó la cantidad completa
            mostrarFeedback(`⚠️ Artículo ${etiquetaArt} ya tiene ${articulo.cantidad_confirmada}/${articulo.pedido_total} confirmados`, 'error');
        } else {
            // Si es un saldo de ingrediente (o fracción < 1), un solo pistoleo valida el saldo completo
            const incremento = (articulo.es_saldo_ingrediente || totalPedido < 1 || restante < 1) ? restante : 1;
            const nuevaCantidad = Math.round((confirmadaActual + incremento) * 1000) / 1000;

            marcarArticuloConfirmado(index, nuevaCantidad);

            // Feedback diferenciado según si completó o no
            if (nuevaCantidad >= totalPedido - 0.0001) {
                mostrarFeedback(`✅ Artículo ${etiquetaArt} COMPLETO (${nuevaCantidad}/${articulo.pedido_total})`, 'success');
            } else {
                mostrarFeedback(`✅ Artículo ${etiquetaArt} +${incremento} → ${nuevaCantidad}/${articulo.pedido_total}`, 'success');
            }
        }
        return;
    }

    // 2. Verificar si el operario escaneó el código de barras inferior de la hoja impresa (ej: "8234895-1" o "NB-1001")
    const termHoja = codigoLower.replace(/['`´]/g, '-');
    const baseHoja = /^\d+-\d+$/.test(termHoja) ? termHoja.split('-')[0] : termHoja;
    const idLocalActual = estadoVerificacion.articulos[0] ? String(estadoVerificacion.articulos[0].id_presupuesto_local || '').toLowerCase() : '';
    const idPresupActual = String(estadoVerificacion.presupuesto_id || '').toLowerCase();

    if (baseHoja && (baseHoja === idLocalActual || baseHoja === idPresupActual)) {
        mostrarFeedback(`📄 Comprobante ${estadoVerificacion.presupuesto_id} validado — escanee ahora cada artículo de la bolsa`, 'success');
        return;
    }

    // Si aún no escaneó artículos en el modal actual y pistolea la hoja de OTRO vecino en "Armar_Pedido", conmutar automáticamente
    const sumaConfirmada = estadoVerificacion.articulos.reduce((acc, a) => acc + (a.es_ingrediente ? 0 : (parseFloat(a.cantidad_confirmada) || 0)), 0);
    if (sumaConfirmada === 0 && Array.isArray(window.clientesPedidos)) {
        for (const cli of window.clientesPedidos) {
            const artOtro = (cli.articulos || []).find(a => {
                if (String(a.secuencia || 'Imprimir').trim() !== 'Armar_Pedido') return false;
                const pExt = String(a.presupuesto_id || '').toLowerCase();
                const pLoc = String(a.id_presupuesto_local || '').toLowerCase();
                return baseHoja === pExt || baseHoja === pLoc;
            });
            if (artOtro) {
                abrirModalArmarPedido(cli.cliente_id, artOtro.presupuesto_id);
                mostrarFeedback(`📄 Cambiado a comprobante ${artOtro.presupuesto_id} — escanee los artículos`, 'success');
                return;
            }
        }
    }

    // Artículo no encontrado
    mostrarFeedback(`❌ Artículo ${codigoTrim} no pertenece a este presupuesto`, 'error');
}

/**
 * Marca un artículo como confirmado
 */
function marcarArticuloConfirmado(index, cantidad) {
    const articulo = estadoVerificacion.articulos[index];
    const cantidadAnterior = articulo.cantidad_confirmada;

    articulo.cantidad_confirmada = cantidad;
    articulo.confirmado = (cantidad >= articulo.pedido_total - 0.0001);

    // Si cambió el estado de confirmación, actualizar contador
    if (!articulo.confirmado && cantidadAnterior >= articulo.pedido_total) {
        estadoVerificacion.articulosConfirmados--;
    } else if (articulo.confirmado && cantidadAnterior < articulo.pedido_total) {
        estadoVerificacion.articulosConfirmados++;
    }

    // Actualizar fila en la tabla
    const row = document.getElementById(`articulo-row-${index}`);
    if (row) {
        row.className = articulo.confirmado ? 'articulo-confirmado' : 'articulo-pendiente';
        const estadoCell = row.querySelector('.estado-check');
        if (estadoCell) {
            estadoCell.textContent = articulo.confirmado ? '✅' : '⏳';
        }

        // Actualizar input de cantidad
        const input = row.querySelector('input[type="number"]');
        if (input) {
            input.value = cantidad;
        }
    }

    // Actualizar progreso
    actualizarProgreso();

    // Verificar si se puede habilitar el botón de confirmar
    verificarEstadoCompleto();
}

/**
 * Actualiza la barra de progreso
 */
function actualizarProgreso() {
    const progressFill = document.getElementById('progress-fill');
    const progressText = document.getElementById('progress-text');

    const porcentaje = (estadoVerificacion.articulosConfirmados / estadoVerificacion.totalArticulos) * 100;

    if (progressFill) {
        progressFill.style.width = `${porcentaje}%`;
    }

    if (progressText) {
        progressText.textContent = `${estadoVerificacion.articulosConfirmados} de ${estadoVerificacion.totalArticulos} artículos confirmados`;
    }
}

/**
 * Verifica si todos los artículos están confirmados
 */
function verificarEstadoCompleto() {
    const btnConfirmar = document.getElementById('btn-confirmar-pedido-completo');
    if (!btnConfirmar) return;

    const todosConfirmados = estadoVerificacion.articulosConfirmados === estadoVerificacion.totalArticulos;
    btnConfirmar.disabled = !todosConfirmados;

    if (todosConfirmados) {
        console.log('✅ Todos los artículos confirmados - Botón habilitado');
    }
}

/**
 * Muestra feedback al usuario
 */
function mostrarFeedback(mensaje, tipo) {
    const feedback = document.getElementById('scanner-feedback');
    if (!feedback) return;

    feedback.textContent = mensaje;
    feedback.className = `feedback-message feedback-${tipo}`;
    feedback.style.display = 'block';

    // Ocultar después de 3 segundos
    setTimeout(() => {
        feedback.style.display = 'none';
    }, 3000);
}

/**
 * Confirma el pedido completo y cambia secuencia a "Pedido_Listo"
 */
async function confirmarPedidoCompleto() {
    console.log('✅ Confirmando pedido completo...');

    // Verificar que todos estén confirmados
    if (estadoVerificacion.articulosConfirmados !== estadoVerificacion.totalArticulos) {
        alert('Debe confirmar todos los artículos antes de completar el pedido');
        return;
    }

    // Actualizar secuencia a "Pedido_Listo"
    try {
        const response = await fetch(`${base}/actualizar-secuencia`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({
                presupuestos_ids: [estadoVerificacion.presupuesto_id],
                nueva_secuencia: 'Pedido_Listo',
                empaque_bolsas_cantidad: estadoVerificacion.empaque_bolsas_cantidad,
                origen_cierre: 'MODAL_ARMAR_PEDIDO'
            })
        });

        const data = await response.json();

        if (response.ok && data.success) {
            console.log(`✅ Pedido marcado como listo`);

            // Cerrar modal
            cerrarModalArmarPedido();

            // Mostrar mensaje de éxito
            mostrarToast('✅ Pedido verificado y marcado como listo', 'success');

            // Recargar datos
            setTimeout(() => {
                cargarPedidosPorCliente();
            }, 500);
        } else {
            alert(`Error al actualizar secuencia: ${data.error}`);
        }
    } catch (error) {
        console.error('❌ Error al confirmar pedido:', error);
        alert('Error al confirmar pedido. Intente nuevamente.');
    }
}

/**
 * Cierra el modal de armar pedido
 */
function cerrarModalArmarPedido() {
    const modal = document.getElementById('modal-armar-pedido');
    if (modal) {
        modal.style.display = 'none';
    }

    // Limpiar estado
    estadoVerificacion = {
        presupuesto_id: null,
        cliente_id: null,
        articulos: [],
        articulosConfirmados: 0,
        totalArticulos: 0
    };
}

// Configurar event listener para el botón de confirmar pedido completo
document.addEventListener('DOMContentLoaded', () => {
    const btnConfirmarCompleto = document.getElementById('btn-confirmar-pedido-completo');
    if (btnConfirmarCompleto) {
        btnConfirmarCompleto.addEventListener('click', confirmarPedidoCompleto);
    }
});

/**
 * Muestra un toast notification
 */
function mostrarToast(texto, tipo = 'success') {
    // Crear elemento toast
    const toast = document.createElement('div');
    toast.className = `toast ${tipo === 'error' ? 'error' : ''}`;
    toast.textContent = texto;

    // Agregar al DOM
    document.body.appendChild(toast);

    // Mostrar con animación
    setTimeout(() => {
        toast.classList.add('show');
    }, 100);

    // Ocultar y remover después de 3 segundos
    setTimeout(() => {
        toast.classList.remove('show');
        setTimeout(() => {
            if (toast.parentNode) {
                toast.parentNode.removeChild(toast);
            }
        }, 300);
    }, 3000);
}

// Hacer funciones disponibles globalmente
window.abrirModalArmarPedido = abrirModalArmarPedido;
window.cerrarModalArmarPedido = cerrarModalArmarPedido;
window.mostrarToast = mostrarToast;
window.cargarPedidosArticulos = cargarPedidosArticulos;

// ==========================================
// FUNCIONES PARA PRESUPUESTOS SIN CONFIRMAR (STAND BY)
// ==========================================

/**
 * Cargar presupuestos sin confirmar (estado "Muestra de Fraccionados")
 * Usa el mismo formato de renderizado que los otros acordeones
 */
async function cargarPresupuestosStandBy() {
    console.log('🔍 [STANDBY] Cargando presupuestos sin confirmar...');

    const contenedor = document.getElementById('pedidos-standby-container');
    const contador = document.getElementById('contador-standby');

    if (!contenedor) {
        console.error('❌ [STANDBY] No se encontró contenedor pedidos-standby-container');
        return;
    }

    // Mostrar loading
    contenedor.innerHTML = '<p class="mensaje-info">Cargando presupuestos...</p>';
    if (contador) contador.textContent = '0';

    try {
        // Llamar al endpoint de presupuestos trayendo todos los estados sin confirmar / Standby
        const basePresu = (window.location.port === '3002' ? 'http://localhost:3003' : '');
        const [resSinConfirmar, resMuestra, resStandby] = await Promise.all([
            fetch(`${basePresu}/api/presupuestos?estado=Sin%20Confirmar`),
            fetch(`${basePresu}/api/presupuestos?estado=Muestra%20de%20Fraccionados`),
            fetch(`${basePresu}/api/presupuestos?estado=Standby`)
        ]);

        if (!resSinConfirmar.ok && !resMuestra.ok && !resStandby.ok) {
            throw new Error(`Error HTTP: ${resSinConfirmar.status}`);
        }

        const dataSinConfirmar = resSinConfirmar.ok ? await resSinConfirmar.json() : { data: [] };
        const dataMuestra = resMuestra.ok ? await resMuestra.json() : { data: [] };
        const dataStandby = resStandby.ok ? await resStandby.json() : { data: [] };

        const vistosIds = new Set();
        const presupuestos = [...(dataStandby.data || []), ...(dataSinConfirmar.data || []), ...(dataMuestra.data || [])].filter(p => {
            if (!p || !p.id || vistosIds.has(p.id)) return false;
            if (p.activo === false || p.archivado === true) return false;
            vistosIds.add(p.id);
            return true;
        });
        console.log(`✅ [STANDBY] Presupuestos sin confirmar recibidos: ${presupuestos.length}`);

        // Actualizar contador
        if (contador) {
            contador.textContent = presupuestos.length;
        }

        // Si no hay presupuestos, mostrar mensaje
        if (presupuestos.length === 0) {
            contenedor.innerHTML = '<p class="mensaje-info">No hay presupuestos sin confirmar</p>';
            return;
        }

        // Obtener detalles de cada presupuesto (artículos)
        const presupuestosConDetalles = await Promise.all(
            presupuestos.map(async (presup) => {
                try {
                    const detallesResponse = await fetch(`http://localhost:3003/api/presupuestos/${presup.id}/detalles`);
                    const detallesData = await detallesResponse.json();

                    if (detallesData.success && detallesData.data && detallesData.data.detalles) {
                        return {
                            ...presup,
                            articulos: detallesData.data.detalles
                        };
                    }
                    return { ...presup, articulos: [] };
                } catch (error) {
                    console.error(`❌ Error al obtener detalles del presupuesto ${presup.id}:`, error);
                    return { ...presup, articulos: [] };
                }
            })
        );

        console.log('📊 [STANDBY] Presupuestos con detalles obtenidos');

        // Obtener stock de todos los artículos en una sola consulta
        const todosLosArticulos = new Set();
        presupuestosConDetalles.forEach(presup => {
            if (presup.articulos) {
                presup.articulos.forEach(art => {
                    const codigo = art.articulo || art.codigo;
                    if (codigo) todosLosArticulos.add(codigo);
                });
            }
        });

        // Transformar al formato esperado por renderizarGrupoSecuencia
        // NO consultamos stock para Stand By - solo mostramos los artículos del presupuesto
        const clientesMap = new Map();

        presupuestosConDetalles.forEach(presup => {
            const clienteKey = presup.nodo_pedido_id
                ? `nodo-standby-${presup.id}`
                : (presup.concepto || 'Sin cliente');
            const nombreDisplay = presup.nodo_pedido_id
                ? `${presup.nodo_vecino_nombre || presup.concepto || 'Vecino'} (#${presup.id_presupuesto_ext || presup.id})`
                : (presup.concepto || 'Sin cliente');

            if (!clientesMap.has(clienteKey)) {
                clientesMap.set(clienteKey, {
                    cliente_id: clienteKey,
                    cliente_nombre: nombreDisplay,
                    nodo_pedido_id: presup.nodo_pedido_id || null,
                    nodo_marca: presup.nodo_marca || null,
                    nodo_fecha_corte_label: presup.nodo_fecha_corte_label || null,
                    nodo_ciclo_vencido: Boolean(presup.nodo_ciclo_vencido),
                    nodo_permitir_validacion_pago_manual: Boolean(presup.nodo_permitir_validacion_pago_manual),
                    estado_logistico: presup.estado_logistico || null,
                    articulos: []
                });
            }

            // Agregar los artículos reales del presupuesto
            // Para Stand By: solo mostrar artículo, descripción y cantidad
            if (presup.articulos && presup.articulos.length > 0) {
                presup.articulos.forEach(art => {
                    const cantidad = art.cantidad || 0;
                    const codigoArticulo = art.articulo || art.codigo;

                    clientesMap.get(clienteKey).articulos.push({
                        presupuesto_id: presup.id,
                        presupuesto_fecha: presup.fecha_registro,
                        articulo_numero: codigoArticulo || '-',
                        descripcion: art.descripcion_articulo || art.descripcion || '-',
                        pedido_total: cantidad,
                        stock_disponible: 0, // No mostrado en UI
                        faltante: 0, // No mostrado en UI
                        secuencia: 'Muestra de Fraccionados',
                        snapshot_motivo: null,
                        snapshot_numero_impresion: null,
                        snapshot_secuencia: null
                    });
                });
            }
        });

        const clientesArray = Array.from(clientesMap.values());

        // Calcular totales por cliente
        clientesArray.forEach(cliente => {
            const presupuestosUnicos = new Set(cliente.articulos.map(art => art.presupuesto_id));
            cliente.total_articulos = cliente.articulos.length;
            cliente.total_presupuestos = presupuestosUnicos.size;
        });

        // Renderizar usando la función existente
        renderizarGrupoSecuencia('pedidos-standby-container', clientesArray, 'Presupuestos sin Confirmar');

        console.log('✅ [STANDBY] Presupuestos renderizados con formato estándar y artículos reales');

    } catch (error) {
        console.error('❌ [STANDBY] Error al cargar presupuestos:', error);
        contenedor.innerHTML = `<p class="mensaje-error">Error: ${error.message}</p>`;
        if (contador) contador.textContent = '0';
    }
}

/**
 * Escapar HTML para prevenir XSS
 */
function escapeHtmlStandBy(text) {
    const div = document.createElement('div');
    div.textContent = text;
    return div.innerHTML;
}

/**
 * Formatear fecha en formato dd/mm/yyyy hh:mm
 */
function formatearFechaStandBy(dateString) {
    if (!dateString) return 'N/A';

    try {
        // Para fechas YYYY-MM-DD (solo fecha)
        if (typeof dateString === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(dateString)) {
            const [y, m, d] = dateString.split('-');
            return `${d}/${m}/${y} 00:00`;
        }

        // Para fechas con hora
        const date = new Date(dateString);
        const day = String(date.getDate()).padStart(2, '0');
        const month = String(date.getMonth() + 1).padStart(2, '0');
        const year = date.getFullYear();
        const hours = String(date.getHours()).padStart(2, '0');
        const minutes = String(date.getMinutes()).padStart(2, '0');

        return `${day}/${month}/${year} ${hours}:${minutes}`;
    } catch (error) {
        console.error('❌ Error al formatear fecha:', error);
        return 'Fecha inválida';
    }
}

/**
 * Ver detalles de un presupuesto
 */
function verDetallesPresupuesto(presupuestoId) {
    console.log(`👁️ [STANDBY] Ver detalles del presupuesto ${presupuestoId}`);
    // Redirigir a la página de presupuestos con el ID
    window.open(`/pages/presupuestos.html?id=${presupuestoId}`, '_blank');
}

/**
 * Imprimir presupuesto sin confirmar
 */
function imprimirPresupuestoStandBy(presupuestoId) {
    console.log(`📄 [STANDBY] Imprimir presupuesto ${presupuestoId}`);
    // Redirigir a la página de impresión de presupuestos
    window.open(`/pages/imprimir-presupuesto.html?id=${presupuestoId}&contexto=produccion`, '_blank');
}

/**
 * Editar presupuesto sin confirmar
 */
function editarPresupuestoStandBy(presupuestoId) {
    console.log(`✏️ [STANDBY] Editar presupuesto ${presupuestoId}`);
    // Redirigir a la página de edición de presupuestos
    window.open(`/pages/editar-presupuesto.html?id=${presupuestoId}`, '_blank');
}

// Cargar presupuestos sin confirmar al inicializar la página
document.addEventListener('DOMContentLoaded', () => {
    console.log('🚀 [STANDBY] Inicializando carga de presupuestos sin confirmar...');

    // Cargar después de 2 segundos para no interferir con otras cargas
    setTimeout(() => {
        cargarPresupuestosStandBy();
    }, 2000);

    // Recargar cada 60 segundos para mantener actualizado
    setInterval(() => {
        cargarPresupuestosStandBy();
    }, 60000);
});

// Exponer función globalmente
window.cargarPresupuestosStandBy = cargarPresupuestosStandBy;

console.log('✅ [STANDBY] Módulo de presupuestos sin confirmar cargado');

// ==========================================
// FUNCIONES PARA "RETIRA POR DEPÓSITO"
// ==========================================

/**
 * Marca un presupuesto como "Retira por Depósito"
 * Cambia la secuencia de "Pedido_Listo" a "Retira_Deposito"
 * @param {string} presupuestoId - ID del presupuesto a marcar
 * @param {number} clienteId - ID del cliente (para expandir acordeón después)
 */
async function marcarComoRetiraDeposito(presupuestoId, clienteId) {
    console.log(`🏪 [RETIRA-DEPOSITO] Marcando presupuesto ${presupuestoId} como "Retira por Depósito"`);

    // Confirmar acción con el usuario
    if (!confirm('¿Marcar este presupuesto como "Retira por Depósito"?')) {
        console.log('🏪 [RETIRA-DEPOSITO] Acción cancelada por el usuario');
        return;
    }

    try {
        // Llamar al endpoint para actualizar secuencia
        const response = await fetch(`${base}/actualizar-secuencia`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({
                presupuestos_ids: [presupuestoId],
                nueva_secuencia: 'Retira_Deposito'
            })
        });

        const data = await response.json();

        if (response.ok && data.success) {
            console.log(`✅ [RETIRA-DEPOSITO] Presupuesto ${presupuestoId} marcado correctamente`);

            // Mostrar mensaje de éxito
            mostrarToast('✅ Presupuesto marcado como "Retira por Depósito"', 'success');

            // Recargar datos para reflejar el cambio
            setTimeout(() => {
                cargarPedidosPorCliente();

                // Expandir sección "Retira por Depósito" después de recargar
                setTimeout(() => {
                    console.log(`🔍 [RETIRA-DEPOSITO] Expandiendo sección "Retira por Depósito"...`);
                    forzarExpandirSeccion('pedidos-retira-section');

                    // Expandir el cliente DENTRO de la sección "Retira por Depósito"
                    setTimeout(() => {
                        abrirAcordeonEnSeccion(clienteId, 'pedidos-retira');
                    }, 500);
                }, 800);
            }, 1000);
        } else {
            console.error('❌ [RETIRA-DEPOSITO] Error al actualizar secuencia:', data.error);
            mostrarToast(`❌ Error: ${data.error || 'No se pudo actualizar el presupuesto'}`, 'error');
        }
    } catch (error) {
        console.error('❌ [RETIRA-DEPOSITO] Error al marcar como retira depósito:', error);
        mostrarToast('❌ Error al actualizar el presupuesto. Intente nuevamente.', 'error');
    }
}

/**
 * Revierte un presupuesto de "Retira por Depósito" a "Pedido Listo"
 * Cambia la secuencia de "Retira_Deposito" a "Pedido_Listo"
 * @param {string} presupuestoId - ID del presupuesto a revertir
 * @param {number} clienteId - ID del cliente (para expandir acordeón después)
 */
async function revertirRetiraDeposito(presupuestoId, clienteId) {
    console.log(`🔙 [REVERTIR-DEPOSITO] Revirtiendo presupuesto ${presupuestoId} a "Pedido Listo"`);

    // Confirmar acción con el usuario
    if (!confirm('¿Volver este presupuesto a "Pedido Listo" para reparto?')) {
        console.log('🔙 [REVERTIR-DEPOSITO] Acción cancelada por el usuario');
        return;
    }

    try {
        // Llamar al endpoint para actualizar secuencia
        const response = await fetch(`${base}/actualizar-secuencia`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({
                presupuestos_ids: [presupuestoId],
                nueva_secuencia: 'Pedido_Listo'
            })
        });

        const data = await response.json();

        if (response.ok && data.success) {
            console.log(`✅ [REVERTIR-DEPOSITO] Presupuesto ${presupuestoId} revertido correctamente`);

            // Mostrar mensaje de éxito
            mostrarToast('✅ Presupuesto devuelto a "Pedido Listo"', 'success');

            // Recargar datos para reflejar el cambio
            setTimeout(() => {
                cargarPedidosPorCliente();

                // Expandir sección "Pedido Listo" después de recargar
                setTimeout(() => {
                    console.log(`🔍 [REVERTIR-DEPOSITO] Expandiendo sección "Pedido Listo"...`);
                    forzarExpandirSeccion('pedidos-listo-section');

                    // Expandir el cliente DENTRO de la sección "Pedido Listo"
                    setTimeout(() => {
                        abrirAcordeonEnSeccion(clienteId, 'pedidos-listo');
                    }, 500);
                }, 800);
            }, 1000);
        } else {
            console.error('❌ [REVERTIR-DEPOSITO] Error al actualizar secuencia:', data.error);
            mostrarToast(`❌ Error: ${data.error || 'No se pudo revertir el presupuesto'}`, 'error');
        }
    } catch (error) {
        console.error('❌ [REVERTIR-DEPOSITO] Error al revertir:', error);
        mostrarToast('❌ Error al revertir el presupuesto. Intente nuevamente.', 'error');
    }
}

// Exponer funciones globalmente
window.marcarComoRetiraDeposito = marcarComoRetiraDeposito;
window.revertirRetiraDeposito = revertirRetiraDeposito;

/**
 * Marca un presupuesto como ENTREGADO
 */
async function marcarPresupuestoEntregado(presupuestoId, clienteId) {
    const clienteObj = (window.clientesPedidos || []).find(c => Number(c.cliente_id) === Number(clienteId));
    const artCanasto = clienteObj && (clienteObj.articulos || []).find(a => String(a.id_presupuesto_local) === String(presupuestoId) || String(a.presupuesto_id) === String(presupuestoId));
    const codigoExt = artCanasto ? String(artCanasto.presupuesto_id || '') : String(presupuestoId || '');
    if (codigoExt.startsWith('CAN-') && typeof window.abrirModalEntregaQrCanastoLamda === 'function') {
        return window.abrirModalEntregaQrCanastoLamda(codigoExt, clienteId);
    }

    if (window.LamdaRetiroDepositoModal && typeof window.LamdaRetiroDepositoModal.abrir === 'function') {
        return window.LamdaRetiroDepositoModal.abrir({
            presupuestoId,
            clienteId,
            onConfirmado: async () => {
                mostrarToast('✅ Retiro en depósito registrado');
                await cargarPedidosPorCliente();
            }
        });
    }

    if (!confirm(`¿Marcar el presupuesto ${presupuestoId} como ENTREGADO?`)) {
        return;
    }

    try {
        const response = await fetch(`${API_BASE}/presupuestos/${presupuestoId}/estado`, {
            method: 'PUT',
            headers: {
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({
                estado: 'Entregado',
                estado_logistico: 'ENTREGADO_DEPOSITO'
            })
        });

        const data = await response.json();

        if (data.success) {
            mostrarToast('✅ Pedido marcado como entregado');

            // Recargar la lista de pedidos
            await cargarPedidosPorCliente();
        } else {
            throw new Error(data.error || 'Error al actualizar el estado');
        }
    } catch (error) {
        console.error('Error al marcar entregado:', error);
        mostrarToast('❌ Error: ' + error.message, 'error');
    }
}

/**
 * Envía un presupuesto al circuito de facturación interna (local, puesto 90)
 */
async function enviarAFacturacionLocal(presupuestoId, clienteId) {
    if (!confirm(`¿Enviar el presupuesto #${presupuestoId} a Facturación Local (Interna)?`)) {
        return;
    }

    try {
        // Encontrar o fabricar un loading indicator
        const container = document.getElementById('pedidos-retira');
        if (container) {
            container.innerHTML = '<p class="mensaje-info">Procesando facturación local...</p>';
        }

        // Llamar al microservicio de facturación (Puerto 3004) para facturar local
        const port = '3004';
        const hostname = window.location.hostname;
        const factBase = `http://${hostname}:${port}/facturacion`;

        console.log(`📡 [LOGISTICA] Enviando presupuesto #${presupuestoId} a facturación local: ${factBase}`);
        
        const responseFact = await fetch(`${factBase}/presupuestos/${presupuestoId}/facturar-local`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json'
            }
        });

        const dataFact = await responseFact.json();

        if (!responseFact.ok) {
            throw new Error(dataFact.message || 'Error al emitir comprobante local');
        }

        console.log('✅ [LOGISTICA] Factura local emitida y presupuesto actualizado:', dataFact);
        mostrarToast('✅ Borrador local de factura generado con éxito', 'success');

        // Recargar la lista de pedidos
        await cargarPedidosPorCliente();
    } catch (error) {
        console.error('❌ [LOGISTICA] Error en el flujo de facturación local:', error);
        alert('Error: ' + error.message);
        await cargarPedidosPorCliente(); // Recargar para restaurar estado
    }
}

// Exponer la función globalmente
window.marcarPresupuestoEntregado = marcarPresupuestoEntregado;
window.enviarAFacturacionLocal = enviarAFacturacionLocal;

console.log('✅ [RETIRA-DEPOSITO] Módulo de "Retira por Depósito" cargado');

// ==========================================
// MENÚ CONTEXTUAL GENÉRICO (Modular / Escalable)
// ==========================================

/**
 * Muestra un menú contextual personalizado en la posición del evento.
 * Diseñado para ser reutilizable: acepta un array de items con label, icon, action y className opcionales.
 * NOTA: Se usa el nombre 'mostrarMenuContextualGenerico' para evitar colisión con
 * mostrarMenuContextual() de produccion-resumen-expandible.js (menú de artículos pack).
 * @param {MouseEvent} event - Evento del clic derecho (contextmenu)
 * @param {Array<{label: string, icon: string, action: Function, className?: string}>} items - Opciones del menú
 */
function mostrarMenuContextualGenerico(event, items) {
    const menu = document.getElementById('context-menu');
    if (!menu) {
        console.error('❌ [CONTEXT-MENU] Contenedor #context-menu no encontrado en el DOM');
        return;
    }

    // Construir contenido del menú
    menu.innerHTML = '';

    // Header opcional del menú
    const header = document.createElement('div');
    header.className = 'context-menu-header';
    header.textContent = 'Acciones';
    menu.appendChild(header);

    items.forEach(item => {
        const menuItem = document.createElement('button');
        menuItem.className = `context-menu-item${item.className ? ' ' + item.className : ''}`;
        menuItem.innerHTML = `
            <span class="context-menu-icon">${item.icon || ''}</span>
            <span class="context-menu-label">${item.label}</span>
        `;
        menuItem.addEventListener('click', () => {
            cerrarMenuContextualGenerico();
            if (typeof item.action === 'function') {
                item.action();
            }
        });
        menu.appendChild(menuItem);
    });

    // Posicionar el menú en las coordenadas del clic
    menu.style.display = 'block';

    // Ajustar posición para que no se salga de la pantalla
    const menuRect = menu.getBoundingClientRect();
    let posX = event.clientX;
    let posY = event.clientY;

    if (posX + menuRect.width > window.innerWidth) {
        posX = window.innerWidth - menuRect.width - 8;
    }
    if (posY + menuRect.height > window.innerHeight) {
        posY = window.innerHeight - menuRect.height - 8;
    }

    menu.style.left = `${posX}px`;
    menu.style.top = `${posY}px`;

    console.log(`📋 [CONTEXT-MENU] Menú mostrado en (${posX}, ${posY}) con ${items.length} opciones`);
}

/**
 * Cierra el menú contextual activo.
 */
function cerrarMenuContextualGenerico() {
    const menu = document.getElementById('context-menu');
    if (menu) {
        menu.style.display = 'none';
        menu.innerHTML = '';
    }
}

// Cerrar menú al hacer clic en cualquier lugar fuera de él
document.addEventListener('click', (e) => {
    const menu = document.getElementById('context-menu');
    if (menu && menu.style.display !== 'none' && !menu.contains(e.target)) {
        cerrarMenuContextualGenerico();
    }
});

// Cerrar menú al presionar Escape
document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
        cerrarMenuContextualGenerico();
    }
});

// Cerrar menú al hacer scroll
document.addEventListener('scroll', () => {
    cerrarMenuContextualGenerico();
}, true);

// Exponer funciones globalmente para extensibilidad
window.mostrarMenuContextualGenerico = mostrarMenuContextualGenerico;
window.cerrarMenuContextualGenerico = cerrarMenuContextualGenerico;

console.log('✅ [CONTEXT-MENU] Módulo de menú contextual cargado');

// ==========================================
// REVERSIÓN: ARMAR PEDIDO → IMPRIMIR
// ==========================================

/**
 * Revierte un presupuesto de "Armar_Pedido" a "Imprimir".
 * El presupuesto vuelve a la bandeja de impresión para ser reimpreso.
 * Sigue el patrón establecido por revertirRetiraDeposito().
 * @param {string} presupuestoId - ID externo del presupuesto (id_presupuesto_ext)
 * @param {number} clienteId - ID del cliente (para expandir acordeón después)
 */
async function revertirAImprimir(presupuestoId, clienteId) {
    console.log(`🔙 [REVERTIR-IMPRIMIR] Revirtiendo presupuesto ${presupuestoId} a "Imprimir"`);

    // Confirmar acción con el usuario
    if (!confirm(`¿Devolver el presupuesto ${presupuestoId} a la bandeja de impresión?\n\nEsto revertirá el estado del pedido para que pueda ser reimpreso.`)) {
        console.log('🔙 [REVERTIR-IMPRIMIR] Acción cancelada por el usuario');
        return;
    }

    try {
        // Llamar al endpoint existente para actualizar secuencia
        const response = await fetch(`${base}/actualizar-secuencia`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({
                presupuestos_ids: [presupuestoId],
                nueva_secuencia: 'Imprimir'
            })
        });

        const data = await response.json();

        if (response.ok && data.success) {
            console.log(`✅ [REVERTIR-IMPRIMIR] Presupuesto ${presupuestoId} devuelto a "Imprimir" correctamente`);

            // Mostrar mensaje de éxito
            mostrarToast('✅ Presupuesto devuelto a la bandeja de impresión', 'success');

            // Recargar datos para reflejar el cambio
            setTimeout(() => {
                cargarPedidosPorCliente();

                // Expandir sección "Imprimir" después de recargar
                setTimeout(() => {
                    console.log(`🔍 [REVERTIR-IMPRIMIR] Expandiendo sección "Imprimir"...`);
                    forzarExpandirSeccion('pedidos-imprimir-section');

                    // Expandir el cliente DENTRO de la sección "Imprimir"
                    setTimeout(() => {
                        abrirAcordeonEnSeccion(clienteId, 'pedidos-imprimir');
                    }, 500);
                }, 800);
            }, 1000);
        } else {
            console.error('❌ [REVERTIR-IMPRIMIR] Error al actualizar secuencia:', data.error);
            mostrarToast(`❌ Error: ${data.error || 'No se pudo devolver el presupuesto'}`, 'error');
        }
    } catch (error) {
        console.error('❌ [REVERTIR-IMPRIMIR] Error al revertir:', error);
        mostrarToast('❌ Error al devolver el presupuesto. Intente nuevamente.', 'error');
    }
}

// Exponer función globalmente
window.revertirAImprimir = revertirAImprimir;

console.log('✅ [REVERTIR-IMPRIMIR] Módulo de reversión Armar→Imprimir cargado');

// ==========================================
// REVERSIÓN: PEDIDO LISTO → ARMAR PEDIDO
// ==========================================

/**
 * Revierte un presupuesto de "Pedido Listo" a "Armar_Pedido".
 * Creado como vía de escape operativa manual para corregir cierres de QA o del escáner en Verificación Continua.
 * El reset a 0 es implicíto en memoria ya que los arrays de lectura nacen estériles; sólo mutamos el documento central.
 * @param {string} presupuestoId - ID base del presupuesto 
 * @param {number} clienteId - ID del cliente para redibujar el state
 */
async function revertirAArmarPedido(presupuestoId, clienteId) {
    console.log(`🔙 [REVERTIR-ARMAR] Revirtiendo presupuesto ${presupuestoId} a "Armar_Pedido"`);

    if (!confirm(`¿Devolver el presupuesto ${presupuestoId} a la bandeja de Armar Pedido?\n\nTodo el progreso de empaque de este pedido se reseteará a cero (0).`)) {
        console.log('🔙 [REVERTIR-ARMAR] Acción cancelada por el usuario');
        return;
    }

    try {
        const response = await fetch(`${base}/actualizar-secuencia`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                presupuestos_ids: [presupuestoId],
                nueva_secuencia: 'Armar_Pedido'
            })
        });

        const data = await response.json();

        if (response.ok && data.success) {
            console.log(`✅ [REVERTIR-ARMAR] Presupuesto ${presupuestoId} purgado y devuelto a "Armar_Pedido" correctamente`);
            mostrarToast('✅ Pedido purgado. Reenviado a la bandeja de Armado.', 'success');

            setTimeout(() => {
                cargarPedidosPorCliente();
                setTimeout(() => {
                    forzarExpandirSeccion('pedidos-armar-section');
                    setTimeout(() => { abrirAcordeonEnSeccion(clienteId, 'pedidos-armar'); }, 500);
                }, 800);
            }, 1000);
        } else {
            console.error('❌ [REVERTIR-ARMAR] Error:', data.error);
            mostrarToast(`❌ Error: ${data.error || 'Fallo de Reversión'}`, 'error');
        }
    } catch (error) {
        console.error('❌ [REVERTIR-ARMAR] Error al revertir:', error);
        mostrarToast('❌ Fallo de servidor al revertir el pedido.', 'error');
    }
}

window.revertirAArmarPedido = revertirAArmarPedido;
console.log('✅ [REVERTIR-ARMAR] Módulo de reversión QA Listo→Armar cargado');

// ==========================================
// MÓDULO DE GESTIÓN DE PERFILES DE IMPRESIÓN
// ==========================================
window.gestionarPerfilImpresionCliente = async function(clienteId, clienteNombre) {
    console.log(`[PERFILES] Gestionando perfil para: ${clienteNombre} (ID: ${clienteId})`);
    
    // Crear Overlay nativo
    const overlay = document.createElement('div');
    Object.assign(overlay.style, {
        position: 'fixed', top: '0', left: '0', width: '100%', height: '100%', 
        backgroundColor: 'rgba(0,0,0,0.5)', display: 'flex', justifyContent: 'center', 
        alignItems: 'center', zIndex: '9999'
    });

    const modal = document.createElement('div');
    Object.assign(modal.style, {
        backgroundColor: 'white', padding: '20px', borderRadius: '8px', 
        width: '350px', boxShadow: '0 4px 6px rgba(0,0,0,0.1)', fontFamily: 'sans-serif'
    });

    // Estado inicial de carga
    modal.innerHTML = `<h3 style="margin-top:0; color:#333;">⚙️ Curioseando...</h3>`;
    overlay.appendChild(modal);
    document.body.appendChild(overlay);

    const baseObj = (window.API_BASE || '/api') + '/produccion';
    
    // Nombres legibles para el UI state
    const nombresPerfiles = {
        'DEFAULT': 'Plantilla Estándar (Default)',
        'PERFIL_PRECIO_KILO': 'Caso Emilio (Precio por Kilo)',
        'PERFIL_TOTAL_FACTURA': 'Caso Green Corner (Total Remito)'
    };
    
    try {
        // Consultar el estado real de la base de datos de manera determinista (TICKET #2)
        const response = await fetch(`${baseObj}/clientes/${clienteId}/perfil-impresion`);
        const data = await response.json();
        
        let perfilAsignado = 'DEFAULT';
        
        if (data.success && data.perfil_id) {
            perfilAsignado = data.perfil_id;
        }

        const nombreAmigable = nombresPerfiles[perfilAsignado] || perfilAsignado;

        modal.innerHTML = `
            <h3 style="margin-top:0; color:#333;">⚙️ Perfil de Impresión</h3>
            <p style="font-size:14px; color:#555; margin-bottom: 5px;">Cliente: <strong>${clienteNombre}</strong></p>
            
            <div style="background-color: #e9ecef; border-left: 4px solid #007bff; padding: 10px; margin-bottom: 15px; border-radius: 2px;">
                <span style="font-size: 13px; color: #495057;">Asignado actualmente:</span><br>
                <strong>${nombreAmigable}</strong>
            </div>

            <select id="select-perfil" style="width:100%; padding:8px; margin: 10px 0; border: 1px solid #ccc; border-radius: 4px;">
                <option value="DEFAULT">Plantilla Estándar (Default)</option>
                <option value="PERFIL_PRECIO_KILO">Caso Emilio (Precio por Kilo)</option>
                <option value="PERFIL_TOTAL_FACTURA">Caso Green Corner (Total Remito)</option>
            </select>
            <div style="display:flex; justify-content: flex-end; gap: 10px; margin-top: 15px;">
                <button id="btn-cancel-perfil" style="padding:6px 12px; background:#ddd; border:none; border-radius:4px; cursor:pointer;">Cancelar</button>
                <button id="btn-save-perfil" style="padding:6px 12px; background:#007bff; color:white; border:none; border-radius:4px; cursor:pointer;">Guardar Perfil</button>
            </div>
        `;

        // Preseleccionar el perfil en el desplegable
        document.getElementById('select-perfil').value = perfilAsignado;

    } catch (err) {
        console.error('❌ Error cargando perfil actual:', err);
        // Fallback UI si falla
        modal.innerHTML = `<h3 style="color:red;">❌ Error conectando servidor</h3>`;
        setTimeout(() => overlay.remove(), 2000);
        return;
    }


    document.getElementById('btn-cancel-perfil').onclick = () => overlay.remove();
    document.getElementById('btn-save-perfil').onclick = async () => {
        const perfilSeleccionado = document.getElementById('select-perfil').value;
        const btnSave = document.getElementById('btn-save-perfil');
        btnSave.textContent = 'Guardando...';
        btnSave.disabled = true;
        
        try {
            const baseObj = (window.API_BASE || '/api') + '/produccion';
            const response = await fetch(`${baseObj}/clientes/${clienteId}/perfil-impresion`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ perfil_id: perfilSeleccionado })
            });

            if (!response.ok) throw new Error('Error HTTP ' + response.status);
            const data = await response.json();
            
            if (data.success) {
                overlay.remove();
                if (typeof window.mostrarToast === 'function') {
                    window.mostrarToast('✅ Perfil de impresión guardado correctamente', 'success');
                } else {
                    alert('✅ Perfil guardado correctamente');
                }
            } else {
                throw new Error(data.error || 'Error del servidor');
            }
        } catch (error) {
            console.error('❌ Error guardando perfil:', error);
            alert('Error al guardar: ' + error.message);
            btnSave.textContent = 'Guardar Perfil';
            btnSave.disabled = false;
        }
    };
};

// Función para consultar trazabilidad de un lote
async function consultarTrazabilidadLote() {
    try {
        const { value: loteCode } = await Swal.fire({
            title: '🔍 Consultar Trazabilidad de Lote',
            input: 'text',
            inputLabel: 'Escanee o ingrese el código de lote (ej: L-245)',
            inputPlaceholder: 'L-XXXX',
            showCancelButton: true,
            confirmButtonColor: '#6f42c1',
            cancelButtonColor: '#6c757d',
            confirmButtonText: 'Consultar',
            cancelButtonText: 'Cancelar',
            inputValidator: (value) => {
                if (!value) {
                    return 'Debe ingresar un código de lote';
                }
            }
        });

        if (!loteCode) return; // Se canceló

        const match = loteCode.trim().match(/^L-?(\d+)$/i);
        if (!match) {
            Swal.fire('Código Inválido', 'El formato del lote debe ser L-[número de carro] (ej: L-245)', 'error');
            return;
        }

        const carroId = parseInt(match[1], 10);

        // Mostrar cargando
        Swal.fire({
            title: 'Consultando lote...',
            html: 'Buscando datos de trazabilidad en el servidor...',
            allowOutsideClick: false,
            didOpen: () => {
                Swal.showLoading();
            }
        });

        // 1. Obtener estado del carro
        const stateRes = await fetch(`/api/produccion/carro/${carroId}/estado`);
        if (!stateRes.ok) {
            if (stateRes.status === 404) {
                Swal.fire('No Encontrado', 'El código de lote no corresponde a ninguna producción registrada.', 'error');
            } else {
                Swal.fire('Error', `Error al consultar el lote (HTTP ${stateRes.status})`, 'error');
            }
            return;
        }

        const stateData = await stateRes.json();

        // 2. Obtener artículos
        const artRes = await fetch(`/api/produccion/carro/${carroId}/articulos-etiquetas`);
        const articles = artRes.ok ? await artRes.json() : [];

        // 3. Obtener operario
        let operarioNombre = 'No disponible';
        if (stateData.usuario_id) {
            try {
                const usersRes = await fetch('/api/produccion/operarios');
                if (usersRes.ok) {
                    const users = await usersRes.json();
                    const userObj = users.find(u => u.id === stateData.usuario_id);
                    if (userObj) {
                        operarioNombre = userObj.nombre_completo || userObj.nombre || 'No disponible';
                    }
                }
            } catch (e) {
                console.warn('No se pudo obtener la lista de usuarios:', e);
            }
        }

        // 4. Obtener ingredientes y packaging consumidos
        let ingredientes = [];
        if (stateData.usuario_id) {
            try {
                const ingRes = await fetch(`/api/produccion/carro/${carroId}/ingredientes?usuarioId=${stateData.usuario_id}`);
                if (ingRes.ok) {
                    ingredientes = await ingRes.json();
                }
            } catch (e) {
                console.warn('No se pudieron obtener los ingredientes:', e);
            }
        }

        // 5. Obtener ingresos manuales
        let ingresosManuales = [];
        try {
            const manualRes = await fetch(`/api/produccion/carro/${carroId}/ingresos-manuales`);
            if (manualRes.ok) {
                ingresosManuales = await manualRes.json();
            }
        } catch (e) {
            console.warn('No se pudieron obtener los ingresos manuales:', e);
        }

        // Armar el contenido del reporte de trazabilidad
        const fechaProd = stateData.fecha_confirmacion 
            ? new Date(stateData.fecha_confirmacion).toLocaleString('es-AR') 
            : 'No asentada';
            
        const fechaInicio = stateData.fecha_inicio 
            ? new Date(stateData.fecha_inicio).toLocaleString('es-AR') 
            : 'No disponible';

        let htmlContent = `
            <div style="text-align: left; font-size: 0.95em; max-height: 50vh; overflow-y: auto; padding-right: 5px;">
                <div style="background: #f8f9fa; padding: 12px; border-radius: 8px; margin-bottom: 15px; border-left: 4px solid #6f42c1;">
                    <p style="margin: 0 0 6px 0;"><strong>📦 Identificador de Lote:</strong> <span style="font-family: monospace; font-size: 1.1em; color: #6f42c1; font-weight: bold;">L-${carroId}</span></p>
                    <p style="margin: 0 0 6px 0;"><strong>👤 Operario:</strong> ${operarioNombre}</p>
                    <p style="margin: 0 0 6px 0;"><strong>🏭 Tipo de Producción:</strong> ${stateData.tipo_carro === 'externa' ? '🚚 Externa' : '🏭 Interna'}</p>
                    <p style="margin: 0 0 6px 0;"><strong>📅 Fecha de Inicio:</strong> ${fechaInicio}</p>
                    <p style="margin: 0;"><strong>✅ Asentado el:</strong> <span style="color: #28a745; font-weight: bold;">${fechaProd}</span></p>
                </div>
                
                <h4 style="margin: 15px 0 8px 0; border-bottom: 1px solid #dee2e6; padding-bottom: 4px; color: #1e293b; font-size: 1.1em;">📋 Artículos Producidos</h4>
        `;

        if (articles.length === 0) {
            htmlContent += `<p style="color: #64748b; font-style: italic;">No se registraron artículos producidos.</p>`;
        } else {
            htmlContent += `
                <table style="width: 100%; border-collapse: collapse; margin-bottom: 15px; font-size: 0.9em;">
                    <thead>
                        <tr style="background: #f1f5f9; text-align: left;">
                            <th style="padding: 8px; border: 1px solid #e2e8f0;">SKU</th>
                            <th style="padding: 8px; border: 1px solid #e2e8f0;">Descripción</th>
                            <th style="padding: 8px; border: 1px solid #e2e8f0; text-align: right;">Cantidad</th>
                        </tr>
                    </thead>
                    <tbody>
            `;
            articles.forEach(art => {
                htmlContent += `
                    <tr>
                        <td style="padding: 8px; border: 1px solid #e2e8f0; font-family: monospace;">${art.articulo_numero}</td>
                        <td style="padding: 8px; border: 1px solid #e2e8f0;">${art.descripcion}</td>
                        <td style="padding: 8px; border: 1px solid #e2e8f0; text-align: right; font-weight: bold;">${art.cantidad}</td>
                    </tr>
                `;
            });
            htmlContent += `</tbody></table>`;
        }

        // Mostrar Ingredientes Utilizados
        htmlContent += `<h4 style="margin: 15px 0 8px 0; border-bottom: 1px solid #dee2e6; padding-bottom: 4px; color: #1e293b; font-size: 1.1em;">🌿 Ingredientes Consumidos</h4>`;
        
        if (ingredientes.length === 0) {
            htmlContent += `<p style="color: #64748b; font-style: italic;">No hay registro de ingredientes consumidos.</p>`;
        } else {
            htmlContent += `
                <table style="width: 100%; border-collapse: collapse; margin-bottom: 15px; font-size: 0.9em;">
                    <thead>
                        <tr style="background: #f1f5f9; text-align: left;">
                            <th style="padding: 8px; border: 1px solid #e2e8f0;">Ingrediente</th>
                            <th style="padding: 8px; border: 1px solid #e2e8f0; text-align: right;">Cantidad Usada</th>
                            <th style="padding: 8px; border: 1px solid #e2e8f0;">Sector</th>
                        </tr>
                    </thead>
                    <tbody>
            `;
            ingredientes.forEach(ing => {
                const esInsumo = ing.es_insumo ? ' 📦' : '';
                htmlContent += `
                    <tr>
                        <td style="padding: 8px; border: 1px solid #e2e8f0;">${ing.nombre}${esInsumo}</td>
                        <td style="padding: 8px; border: 1px solid #e2e8f0; text-align: right; font-weight: bold;">${Math.abs(parseFloat(ing.cantidad)).toFixed(2)} ${ing.unidad_medida || 'kg'}</td>
                        <td style="padding: 8px; border: 1px solid #e2e8f0; color: #64748b; font-size: 0.95em;">${ing.sector_nombre || 'N/A'}</td>
                    </tr>
                `;
            });
            htmlContent += `</tbody></table>`;
        }

        // Mostrar Ingresos manuales si los hay
        if (ingresosManuales.length > 0) {
            htmlContent += `<h4 style="margin: 15px 0 8px 0; border-bottom: 1px solid #dee2e6; padding-bottom: 4px; color: #1e293b; font-size: 1.1em;">➕ Adiciones / Ingresos Manuales</h4>`;
            htmlContent += `
                <table style="width: 100%; border-collapse: collapse; margin-bottom: 15px; font-size: 0.9em;">
                    <thead>
                        <tr style="background: #f1f5f9; text-align: left;">
                            <th style="padding: 8px; border: 1px solid #e2e8f0;">Artículo</th>
                            <th style="padding: 8px; border: 1px solid #e2e8f0; text-align: right;">Cantidad</th>
                        </tr>
                    </thead>
                    <tbody>
            `;
            ingresosManuales.forEach(ing => {
                htmlContent += `
                    <tr>
                        <td style="padding: 8px; border: 1px solid #e2e8f0;">${ing.articulo_descripcion || ing.articulo_numero}</td>
                        <td style="padding: 8px; border: 1px solid #e2e8f0; text-align: right; font-weight: bold;">${parseFloat(ing.kilos || ing.kilos_totales).toFixed(2)} kg</td>
                    </tr>
                `;
            });
            htmlContent += `</tbody></table>`;
        }

        htmlContent += `</div>`;

        // Cerrar loading y abrir reporte de trazabilidad
        Swal.fire({
            title: `📋 Trazabilidad del Lote L-${carroId}`,
            html: htmlContent,
            width: '700px',
            confirmButtonColor: '#6f42c1',
            confirmButtonText: 'Aceptar'
        });

    } catch (error) {
        console.error('Error al consultar trazabilidad de lote:', error);
        Swal.fire('Error', 'Ocurrió un error inesperado al buscar los datos: ' + error.message, 'error');
    }
}

window.consultarTrazabilidadLote = consultarTrazabilidadLote;

/**
 * Abre un modal interactivo para solicitar la cantidad de etiquetas LAMDA a imprimir (mínimo 2)
 * y luego envía la orden a la impresora mediante la API de app-etiquetas.
 */
async function imprimirEtiquetaLamdaModal(cantidadDefault = 2) {
    const defVal = Math.max(1, parseInt(cantidadDefault, 10) || 2);
    if (typeof Swal === 'undefined') {
        const cantStr = prompt('¿Cuántas etiquetas LAMDA desea imprimir? (Mínimo 1):', String(defVal));
        if (!cantStr) return;
        const cant = parseInt(cantStr, 10);
        if (isNaN(cant) || cant < 1) {
            alert('La cantidad mínima es de 1 etiqueta.');
            return;
        }
        return ejecutarImpresionLamda(cant);
    }

    const { value: cantidad } = await Swal.fire({
        title: '🖨️ Imprimir Etiqueta LAMDA',
        html: `
            <div style="font-size: 0.95em; color: #475569; margin-bottom: 12px; line-height: 1.4;">
                Ingrese la cantidad de etiquetas a imprimir:<br>
                <small style="color: #64748b; font-style: italic;">(Se optimizan de a pares en el rollo doble; si es impar aprovecha hasta el último hueco)</small>
            </div>
        `,
        input: 'number',
        inputValue: defVal,
        inputAttributes: {
            min: 1,
            step: 1,
            style: 'text-align: center; font-size: 1.3em; font-weight: bold; width: 130px; margin: 10px auto; border: 2px solid #0284c7; border-radius: 6px;'
        },
        showCancelButton: true,
        confirmButtonText: '🖨️ Imprimir',
        cancelButtonText: 'Cancelar',
        confirmButtonColor: '#0284c7',
        cancelButtonColor: '#64748b',
        focusConfirm: false,
        didOpen: () => {
            const input = Swal.getInput();
            if (input) {
                input.select();
            }
        },
        inputValidator: (value) => {
            const num = parseInt(value, 10);
            if (!value || isNaN(num)) {
                return 'Por favor ingrese un número válido.';
            }
            if (num < 1) {
                return 'La cantidad mínima a imprimir es de 1 etiqueta.';
            }
        }
    });

    if (cantidad) {
        await ejecutarImpresionLamda(parseInt(cantidad, 10));
    }
}

/**
 * Envía la solicitud de impresión al endpoint propio de Producción (funciona tanto en Local como desde Cloud vía puente PcAlmacen:3099)
 */
async function ejecutarImpresionLamda(cantidad = 1) {
    const cant = Math.max(1, parseInt(cantidad, 10) || 1);
    const datos = {
        textoPrincipal: 'LAMDA',
        textoSecundario: '221-6615746',
        textoAdicional: '',
        cantidad: cant,
        origen: 'MANUAL_UI'
    };

    try {
        const res = await fetch(`${base}/etiquetas/lamda-manual`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(datos),
        });
        
        const data = await res.json();
        if (res.ok && data.success) {
            const modoLab = data.despacho?.mode === 'BLOQUEADA_LABORATORIO';
            const msgTxt = `Se procesaron ${data.cantidad_etiquetas || cant} etiqueta(s) LAMDA en ${data.filas_rollo || Math.ceil(cant / 2)} fila(s)${modoLab ? ' (Simulación Lab)' : ''}.`;
            if (typeof Swal !== 'undefined') {
                Swal.fire({
                    icon: 'success',
                    title: modoLab ? '🏷️ Simulado en Laboratorio' : '¡Enviado a impresora!',
                    text: msgTxt,
                    timer: 2500,
                    showConfirmButton: false
                });
            } else {
                alert(msgTxt);
            }
        } else {
            console.error('Error al imprimir etiqueta LAMDA:', data.error);
            if (typeof Swal !== 'undefined') {
                Swal.fire('Error', 'No se pudo imprimir etiqueta LAMDA: ' + (data.error || 'Error desconocido'), 'error');
            } else {
                alert('Error al imprimir: ' + (data.error || 'Error desconocido'));
            }
        }
    } catch (error) {
        console.error('Error al pedir impresión de etiqueta LAMDA:', error.message);
        if (typeof Swal !== 'undefined') {
            Swal.fire('Error', 'Error de comunicación con impresora Zebra: ' + error.message, 'error');
        } else {
            alert('Error al imprimir: ' + error.message);
        }
    }
}

async function imprimirStickersMesaArmado() {
    try {
        const res = await fetch(`${base}/etiquetas/comandos-mesa`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ incluir_on_off: true })
        });
        const data = await res.json();
        if (!res.ok || !data.success) throw new Error(data.error || `HTTP ${res.status}`);
        const modoLab = data.despacho?.mode === 'BLOQUEADA_LABORATORIO';
        const txt = `${data.filas_rollo} filas de stickers de comandos (${data.codigos.join(', ')})${modoLab ? ' [Simulación Lab]' : ' enviadas a Zebra'}.`;
        if (typeof Swal !== 'undefined') {
            Swal.fire({ icon: 'success', title: '🏷️ Stickers de Mesa', text: txt, timer: 3000, showConfirmButton: false });
        } else {
            alert(txt);
        }
    } catch (err) {
        if (typeof Swal !== 'undefined') {
            Swal.fire('Error', 'No se pudieron generar los stickers de mesa: ' + err.message, 'error');
        } else {
            alert('Error: ' + err.message);
        }
    }
}

window.imprimirEtiquetaLamda = ejecutarImpresionLamda;
window.imprimirEtiquetaLamdaModal = imprimirEtiquetaLamdaModal;
window.imprimirStickersMesaArmado = imprimirStickersMesaArmado;


window.cargarPedidosPorCliente = cargarPedidosPorCliente;
window.forzarExpandirSeccion = forzarExpandirSeccion;
window.abrirAcordeonEnSeccion = abrirAcordeonEnSeccion;
