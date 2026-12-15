// Función para verificar si los artículos del carro requieren entrada dual (Unidades <-> Kilos)
export function verificarYConfigurarModoDual() {
    const containerUnidades = document.getElementById('container-unidades-helper');
    const inputKilos = document.getElementById('kilos-producidos');
    const inputUnidades = document.getElementById('unidades-producidas');
    const labelFactor = document.getElementById('factor-conversion-texto');

    if (!containerUnidades || !inputKilos || !inputUnidades) return false;

    let factorConversion = null;
    let descCoincidencia = '';

    // 1. Chequeo determinista por Línea de Negocio 5 (Barritas)
    const ldnActiva = Number(window.carroActivoMetadata?.linea_negocio || window._carroActivoInfo?.linea_negocio || 0);
    if (ldnActiva === 5) {
        factorConversion = 0.05;
        descCoincidencia = 'Línea 5: Barritas (50g / 20u por kg)';
    }

    // 2. Fallback por inspección de códigos y descripciones de artículos en el DOM
    if (!factorConversion) {
        const elementos = document.querySelectorAll(
            '#lista-articulos .articulo-descripcion, #lista-articulos .articulo-codigo, ' +
            '.seccion-articulos-vinculados-editable .articulo-descripcion, .seccion-articulos-vinculados-editable .articulo-codigo, ' +
            '.articulo-vinculado .articulo-descripcion, .articulo-vinculado .articulo-codigo, ' +
            '.articulo-secundario-editable .articulo-descripcion, .articulo-secundario-editable .articulo-codigo, ' +
            '.articulo-container .articulo-descripcion, .articulo-container .articulo-codigo, ' +
            '.articulo-descripcion'
        );

        const textos = Array.from(elementos).map(el => (el.textContent || '').toLowerCase().trim());

        for (const txt of textos) {
            if (txt.includes('barra flor') || txt.includes('barrita') || txt.includes('barra') || txt.includes('bfx') || txt.startsWith('bf')) {
                factorConversion = 0.05;
                descCoincidencia = 'Barritas (50g / 20u por kg)';
                break;
            } else if (txt.includes('alfajor')) {
                factorConversion = 0.06;
                descCoincidencia = 'Alfajor (60g)';
                break;
            }
        }
    }

    if (!factorConversion) {
        containerUnidades.style.display = 'none';
        return false;
    }

    console.log(`⚖️ [MODO DUAL] Activado para ${descCoincidencia} - Factor: ${factorConversion}`);
    containerUnidades.style.display = 'block';
    const labelUnidadesEl = containerUnidades.querySelector('label[for="unidades-producidas"]');
    const labelKilosEl = document.getElementById('label-kilos-producidos');
    if (factorConversion === 0.05) {
        containerUnidades.style.order = '-1';
        containerUnidades.style.background = '#f5f3ff';
        containerUnidades.style.border = '1.5px solid #8b5cf6';
        containerUnidades.style.borderRadius = '6px';
        containerUnidades.style.padding = '8px 12px';
        inputUnidades.style.border = '1.5px solid #7c3aed';
        inputUnidades.style.fontWeight = '700';
        inputUnidades.style.color = '#4c1d95';
        if (labelUnidadesEl) {
            labelUnidadesEl.textContent = '🍫 Cantidad de Barritas Producidas (unidades):';
            labelUnidadesEl.style.color = '#5b21b6';
        }
        if (labelKilosEl && ldnActiva === 5) {
            labelKilosEl.textContent = '⚖️ Peso equivalente (kg):';
            labelKilosEl.style.color = '#475569';
        }
    } else {
        containerUnidades.style.order = '0';
        if (labelUnidadesEl) {
            labelUnidadesEl.textContent = 'O cantidad de unidades:';
        }
    }
    if (labelFactor) {
        labelFactor.textContent = factorConversion === 0.05
            ? '1 barrita = 0,05 kg · 96 barritas = 4,80 kg'
            : `1 unidad ≈ ${factorConversion} kg`;
    }

    // Si ya hay kilos cargados pero no unidades, sincronizar unidades
    if (inputKilos.value && !inputUnidades.value) {
        const k = parseFloat(inputKilos.value.replace(',', '.'));
        if (!isNaN(k) && k > 0) {
            inputUnidades.value = Math.round(k / factorConversion);
        }
    }

    // Configurar listeners bidireccionales sin duplicar llamadas a calcularMermaProduccion
    inputUnidades.oninput = function () {
        const u = parseFloat(this.value.replace(',', '.'));
        if (!isNaN(u) && u > 0) {
            inputKilos.value = (u * factorConversion).toFixed(2);
        } else {
            inputKilos.value = '';
        }
        const carroId = document.getElementById('workspace-container')?.dataset?.carroId || window.carroIdGlobal || sessionStorage.getItem('carroActivo') || localStorage.getItem('carroActivo');
        if (window.calcularMermaProduccion && carroId) {
            window.calcularMermaProduccion(carroId, true);
        }
        if (typeof window._recalcularVinculados === 'function') {
            window._recalcularVinculados.call(inputKilos);
        }
    };

    inputKilos.oninput = function () {
        const k = parseFloat(this.value.replace(',', '.'));
        if (!isNaN(k) && k > 0) {
            inputUnidades.value = Math.round(k / factorConversion);
        } else {
            inputUnidades.value = '';
        }
        const carroId = document.getElementById('workspace-container')?.dataset?.carroId || window.carroIdGlobal || sessionStorage.getItem('carroActivo') || localStorage.getItem('carroActivo');
        if (window.calcularMermaProduccion && carroId) {
            window.calcularMermaProduccion(carroId, true);
        }
    };

    return true;
}
window.verificarYConfigurarModoDual = verificarYConfigurarModoDual;

// Función para actualizar la visibilidad de los botones según el estado del carro
export async function actualizarVisibilidadBotones() {
    const carroId = document.getElementById('workspace-container')?.dataset?.carroId || sessionStorage.getItem('carroActivo');
    const btnCarroPreparado = document.getElementById('carro-preparado');
    const btnRevertirPreparado = document.getElementById('revertir-preparado');
    const btnFinalizarProduccion = document.getElementById('finalizar-produccion');
    const btnAgregarArticulo = document.getElementById('agregar-articulo');
    const btnImprimirEtiquetas = document.getElementById('imprimir-etiquetas');
    const btnImprimirEtiquetasLote = document.getElementById('imprimir-etiquetas-lote');
    const btnImprimirOrden = document.getElementById('imprimir-orden-produccion');
    const btnGuardadoIngredientes = document.getElementById('guardado-ingredientes');
    const btnToggleModoMedicion = document.getElementById('btn-toggle-modo-medicion');

    // Ocultar por defecto al iniciar chequeo
    if (btnImprimirEtiquetasLote) btnImprimirEtiquetasLote.style.display = 'none';
    const checkFechasLoteContainer = document.getElementById('check-fechas-lote-container');
    if (checkFechasLoteContainer) checkFechasLoteContainer.style.display = 'none';

    if (!carroId) {
        // No hay carro activo - ocultar todos los botones de acción
        if (btnCarroPreparado) btnCarroPreparado.style.display = 'none';
        if (btnRevertirPreparado) btnRevertirPreparado.style.display = 'none';
        if (btnFinalizarProduccion) btnFinalizarProduccion.style.display = 'none';
        if (btnAgregarArticulo) btnAgregarArticulo.style.display = 'none';
        if (btnImprimirEtiquetas) btnImprimirEtiquetas.style.display = 'none';
        if (btnImprimirEtiquetasLote) btnImprimirEtiquetasLote.style.display = 'none';
        if (btnImprimirOrden) btnImprimirOrden.style.display = 'none';
        if (btnGuardadoIngredientes) btnGuardadoIngredientes.style.display = 'none';
        if (checkFechasLoteContainer) checkFechasLoteContainer.style.display = 'none';
        document.querySelectorAll('.btn-imprimir-padre').forEach(btn => btn.remove());
        return;
    }

    try {
        const response = await fetch(`/api/produccion/carro/${carroId}/estado`);

        if (!response.ok) {
            throw new Error(`HTTP ${response.status}: ${response.statusText}`);
        }

        const data = await response.json();
        console.log('Estado del carro:', data);

        // Manejar visibilidad según el estado
        switch (data.estado) {
            case 'en_preparacion':
                // Carro en preparación - mostrar botón de preparar y agregar artículos, y limpiar paneles de estado preparado
                if (btnCarroPreparado) {
                    btnCarroPreparado.style.display = 'inline-block';
                    btnCarroPreparado.disabled = false;
                    btnCarroPreparado.textContent = 'Carro listo para producir';
                    btnCarroPreparado.classList.remove('procesando');
                }
                if (btnRevertirPreparado) {
                    btnRevertirPreparado.style.display = 'none';
                }
                if (btnFinalizarProduccion) {
                    btnFinalizarProduccion.style.display = 'none';
                }
                if (btnAgregarArticulo) {
                    btnAgregarArticulo.style.display = 'inline-block';
                }
                if (btnImprimirOrden) {
                    btnImprimirOrden.style.display = 'none';
                }
                if (btnGuardadoIngredientes) {
                    btnGuardadoIngredientes.style.display = 'none';
                }
                {
                    const secSecundariosPrep = document.getElementById('seccion-articulos-secundarios');
                    if (secSecundariosPrep) secSecundariosPrep.remove();
                    const secInfVincPrep = document.getElementById('resumen-ingredientes-vinculados');
                    if (secInfVincPrep) secInfVincPrep.remove();
                    const kilosContPrep = document.getElementById('kilos-producidos-container');
                    if (kilosContPrep) kilosContPrep.style.display = 'none';
                    document.querySelectorAll('.articulo-container.segundo-plano').forEach(el => el.classList.remove('segundo-plano'));
                }
                break;

            case 'preparado':
                // Carro preparado - mostrar botón de finalizar y orden de producción, ocultar agregar artículos
                if (btnCarroPreparado) {
                    btnCarroPreparado.style.display = 'none';
                }
                if (btnRevertirPreparado) {
                    btnRevertirPreparado.style.display = 'inline-block';
                    btnRevertirPreparado.disabled = false;
                }
                if (btnFinalizarProduccion) {
                    btnFinalizarProduccion.style.display = 'inline-block';
                    btnFinalizarProduccion.disabled = false;
                    btnFinalizarProduccion.textContent = 'Asentar producción';
                    btnFinalizarProduccion.classList.remove('procesando');
                }
                if (btnImprimirOrden) {
                    btnImprimirOrden.style.display = 'inline-block';
                }
                if (btnAgregarArticulo) {
                    btnAgregarArticulo.style.display = 'none';
                }
                if (btnGuardadoIngredientes) {
                    btnGuardadoIngredientes.style.display = 'none';
                }

                // 🚚 CREAR Y MOSTRAR campo de kilos producidos para carros externos
                if (data.tipo_carro === 'externa') {
                    console.log('🚚 Carro externo en estado preparado - creando campo de kilos producidos...');

                    // Guardar metadatos de Línea de Negocio (Regla 5 AGENTS.md)
                    window.carroActivoMetadata = data;
                    const ldnNum = data.linea_negocio || 4;
                    const ldnNombre = data.nombre_linea_negocio || (ldnNum === 4 ? 'Línea de Negocio 4: Tostadero (UP Externa Simple)' : ldnNum === 5 ? 'Línea de Negocio 5: Barritas (Mezcla Interna + UP Externa)' : 'Línea de Negocio 6: Granolas (Doble Mezcla / UP Externa)');
                    const ldnIcono = data.icono_linea_negocio || (ldnNum === 4 ? '🔥' : ldnNum === 5 ? '🍫' : '🥣');
                    const ldnSubtitulo = data.subtitulo_linea_negocio || (ldnNum === 4 ? 'Tostadero (UP Externa Simple — Bulto Crudo Directo)' : ldnNum === 5 ? 'Barritas (Mezcla Interna + UP Externa)' : 'Granolas (Doble Mezcla / UP Externa)');
                    
                    const ldnStyles = ldnNum === 4 ? {
                        bg: '#fff7ed', border: '#fdba74', text: '#9a3412', badgeBg: '#ffedd5', badgeBorder: '#f97316'
                    } : ldnNum === 5 ? {
                        bg: '#f5f3ff', border: '#c4b5fd', text: '#5b21b6', badgeBg: '#ede9fe', badgeBorder: '#8b5cf6'
                    } : {
                        bg: '#ecfdf5', border: '#a7f3d0', text: '#065f46', badgeBg: '#d1fae5', badgeBorder: '#10b981'
                    };

                    const bannerLdnHtml = `
                        <div id="banner-linea-negocio-carro" style="background: ${ldnStyles.bg}; border: 1px solid ${ldnStyles.border}; border-left: 4px solid ${ldnStyles.badgeBorder}; border-radius: 6px; padding: 8px 12px; margin-bottom: 12px; display: flex; align-items: center; justify-content: space-between;">
                            <div style="display: flex; align-items: center; gap: 8px;">
                                <span style="font-size: 1.4em;">${ldnIcono}</span>
                                <div>
                                    <div style="font-weight: bold; color: ${ldnStyles.text}; font-size: 0.92em;">${ldnNombre}</div>
                                    <div style="font-size: 0.78em; color: #64748b;">${ldnSubtitulo}</div>
                                </div>
                            </div>
                            <span style="background: ${ldnStyles.badgeBg}; color: ${ldnStyles.text}; border: 1px solid ${ldnStyles.badgeBorder}; font-size: 0.75em; font-weight: 800; padding: 2px 8px; border-radius: 9999px;">
                                FLUJO ${ldnNum}
                            </span>
                        </div>
                    `;

                    let kilosProducidosContainer = document.getElementById('kilos-producidos-container');

                    // Si no existe, crearlo dinámicamente
                    if (!kilosProducidosContainer) {
                        kilosProducidosContainer = document.createElement('div');
                        kilosProducidosContainer.id = 'kilos-producidos-container';
                        kilosProducidosContainer.className = 'kilos-producidos-container';
                        kilosProducidosContainer.style.cssText = 'margin: 15px 0;';

                        const labelInputKilosTexto = ldnNum === 6
                            ? '🔥 Kilos salidos de horno (sin coco ni pasas):'
                            : 'Kilos Producidos:';
                        const placeholderInputKilos = ldnNum === 6 ? 'Ej: 8,20 (solo peso salido de horno)' : '0.00';

                        // 1. GENERAR HTML (Con soporte para Unidades, Merma, Desglose Post-Horno LDN 6 y Línea de Negocio)
                        kilosProducidosContainer.innerHTML = `
                            ${bannerLdnHtml}
                            <div class="inputs-produccion-wrapper" style="display: flex; gap: 15px; align-items: flex-start; background: #f8f9fa; padding: 10px; border-radius: 4px;">
                                <div class="input-group-produccion" style="flex: 1;">
                                    <label id="label-kilos-producidos" for="kilos-producidos" style="display: block; margin-bottom: 5px; font-weight: bold; color: ${ldnNum === 6 ? '#065f46' : '#212529'};">${labelInputKilosTexto}</label>
                                    <div style="display: flex; align-items: center; gap: 5px;">
                                        <input type="text" inputmode="decimal" id="kilos-producidos" placeholder="${placeholderInputKilos}" style="width: 100%; padding: 6px 8px; border: 1.5px solid ${ldnNum === 6 ? '#10b981' : '#ced4da'}; border-radius: 4px; font-weight: 600;" required>
                                        <span style="color: #6c757d; font-size: 0.9em; font-weight: 600;">kg</span>
                                    </div>
                                    ${ldnNum === 6 ? `<small id="hint-horno-ldn6" style="display:block;margin-top:4px;color:#047857;font-size:0.8em;font-weight:600;">⚠️ Ingresá únicamente lo pesado al salir del horno. El Coco en Escamas y las Pasas/Arándanos se suman automáticamente abajo.</small>` : ''}
                                </div>
                                <div id="container-unidades-helper" class="input-group-produccion" style="display: none; flex: 1; border-left: 1px solid #ccc; padding-left: 15px;">
                                    <label for="unidades-producidas" style="color: #007bff; display: block; margin-bottom: 5px; font-weight: bold;">O Unidades:</label>
                                    <input type="number" id="unidades-producidas" min="1" step="1" placeholder="Ej: 96" style="width: 100%; padding: 5px; border: 1px solid #007bff; border-radius: 4px;">
                                    <small class="conversion-badge" id="factor-conversion-texto" style="color: #666; font-size: 0.8em; display:block; margin-top:5px;">
                                        1 unidad = 0.05 kg
                                    </small>
                                </div>
                            </div>

                            <div id="desglose-posthorno-ldn6" style="display: ${ldnNum === 6 ? 'block' : 'none'}; margin-top: 8px; padding: 10px 12px; background: #ecfdf5; border: 1.5px solid #6ee7b7; border-left: 4px solid #10b981; border-radius: 6px; font-size: 13px; color: #064e3b;">
                                <div style="font-weight: 800; margin-bottom: 6px; color: #065f46;">🥣 Fase 2 Post-Horno en Depósito y Masa Final a Liquidar</div>
                                <div id="desglose-posthorno-ldn6-body" style="line-height: 1.6;">
                                    <span style="color: #047857; font-style: italic;">Ingresá los kilos salidos de horno para calcular los agregados secos (+0,125 kg/kg cada uno) y la Masa Final Total.</span>
                                </div>
                            </div>

                            <div id="calculo-merma" style="display: none; margin-top: 10px; padding: 12px; background: #fff3cd; border-left: 4px solid #ffc107; border-radius: 4px;">
                                <h4 style="margin: 0 0 8px 0; color: #856404; font-size: 14px;">📊 Análisis de Reducción por Cocción</h4>
                                <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 8px; font-size: 13px;">
                                    <div>
                                        <strong id="label-total-crudo">${ldnNum === 6 ? 'Masa Pre-Horno:' : 'Total Mezcla en Crudo:'}</strong>
                                        <span id="total-crudo" style="font-weight: bold; color: #495057;">0.00 kg</span>
                                    </div>
                                    <div>
                                        <strong id="label-kilos-final">${ldnNum === 6 ? 'Salida de Horno:' : 'Kilos Producidos:'}</strong>
                                        <span id="kilos-final" style="font-weight: bold; color: #495057;">0.00 kg</span>
                                    </div>
                                    <div>
                                        <strong>Diferencia Cocción:</strong>
                                        <span id="diferencia-peso" style="font-weight: bold;">0.00 kg</span>
                                    </div>
                                    <div>
                                        <strong>% Merma de Cocción:</strong>
                                        <span id="porcentaje-reduccion" style="font-weight: bold;">0.00%</span>
                                    </div>
                                </div>
                                <p style="margin: 8px 0 0 0; font-size: 11px; color: #856404; font-style: italic;">
                                    💡 La merma de cocción mide la evaporación en horno antes de sumar agregados secos en depósito.
                                </p>
                            </div>
                        `;

                        // Insertar después del botón de finalizar producción
                        if (btnFinalizarProduccion && btnFinalizarProduccion.parentElement) {
                            btnFinalizarProduccion.parentElement.insertBefore(kilosProducidosContainer, btnFinalizarProduccion.nextSibling);
                            console.log('✅ Campo de kilos producidos creado e insertado en el DOM');
                        }
                    } else {
                        // Si ya existe, solo mostrarlo y refrescar banner de línea de negocio
                        kilosProducidosContainer.style.display = 'block';
                        console.log('✅ Campo de kilos producidos mostrado (ya existía)');
                        const bannerExistente = document.getElementById('banner-linea-negocio-carro');
                        if (bannerExistente) {
                            bannerExistente.outerHTML = bannerLdnHtml;
                        } else {
                            kilosProducidosContainer.insertAdjacentHTML('afterbegin', bannerLdnHtml);
                        }

                        // Actualizar etiquetas y visibilidad de bloque LDN 6 cuando se reutiliza el contenedor
                        const lblKilosExistente = document.getElementById('label-kilos-producidos') || kilosProducidosContainer.querySelector('label[for="kilos-producidos"]');
                        if (lblKilosExistente) {
                            lblKilosExistente.textContent = ldnNum === 6 ? '🔥 Kilos salidos de horno (sin coco ni pasas):' : 'Kilos Producidos:';
                            lblKilosExistente.style.color = ldnNum === 6 ? '#065f46' : '#212529';
                        }
                        const inpExistente = document.getElementById('kilos-producidos');
                        if (inpExistente) {
                            inpExistente.placeholder = ldnNum === 6 ? 'Ej: 8,20 (solo peso salido de horno)' : '0.00';
                            inpExistente.style.border = ldnNum === 6 ? '1.5px solid #10b981' : '1px solid #ced4da';
                        }
                        const lblCrudoExist = document.getElementById('label-total-crudo');
                        if (lblCrudoExist) lblCrudoExist.textContent = ldnNum === 6 ? 'Masa Pre-Horno:' : 'Total Mezcla en Crudo:';
                        const lblFinalExist = document.getElementById('label-kilos-final');
                        if (lblFinalExist) lblFinalExist.textContent = ldnNum === 6 ? 'Salida de Horno:' : 'Kilos Producidos:';
                        let boxPostHorno = document.getElementById('desglose-posthorno-ldn6');
                        if (!boxPostHorno) {
                            kilosProducidosContainer.remove();
                            await actualizarVisibilidadBotones();
                            return;
                        }
                        boxPostHorno.style.display = ldnNum === 6 ? 'block' : 'none';

                        // ⚠️ NO CLONAR - Solo verificar que el panel exista
                        const panelMerma = document.getElementById('calculo-merma');
                        if (!panelMerma) {
                            console.warn('⚠️ Panel de merma no existe, recreando container completo...');
                            // Si el panel se perdió, recrear todo el container
                            kilosProducidosContainer.remove();
                            // Llamar recursivamente para recrear
                            await actualizarVisibilidadBotones();
                            return;
                        }
                        console.log('✅ Panel de merma verificado en DOM');
                    }

                    // 🎯 AGREGAR EVENT LISTENER para cálculo dinámico de merma (para nuevo o ya existente)
                    const inputKilos = document.getElementById('kilos-producidos');
                    if (inputKilos && !inputKilos.hasMermaListener) {
                        inputKilos.addEventListener('input', () => {
                            if (typeof inputKilos.oninput === 'function') return; // Evitar doble disparo cuando Modo Dual está activo
                            console.log('🎯 [EVENT] Input detectado en kilos-producidos');
                            calcularMermaProduccion(carroId, true);
                        });
                        inputKilos.addEventListener('blur', () => {
                            console.log('🎯 [EVENT] Blur detectado en kilos-producidos');
                            calcularMermaProduccion(carroId, true);
                        });
                        inputKilos.hasMermaListener = true;
                        console.log('✅ Event listeners para cálculo de merma agregados');
                    }

                    // 🎯 Activar calculadora dual (Unidades <-> Kilos) inmediatamente y pre-mostrar peso crudo
                    verificarYConfigurarModoDual();
                    calcularMermaProduccion(carroId, true);
                    if (ldnNum === 6) {
                        await mostrarInformesIngredientesVinculados();
                    }
                } else {
                    // Ocultar para carros internos
                    const kilosProducidosContainer = document.getElementById('kilos-producidos-container');
                    if (kilosProducidosContainer) {
                        kilosProducidosContainer.style.display = 'none';
                    }
                }

                // ✅ NUEVA FUNCIONALIDAD: Activar transición visual para carros externos
                if (data.tipo_carro === 'externa' && data.fase_actual === 'articulos_secundarios') {
                    console.log('🔄 Activando modo artículos secundarios para carro externo');
                    await activarModoArticulosSecundarios();
                    verificarYConfigurarModoDual();
                }
                break;

            case 'confirmado':
                // Producción confirmada - mostrar botón de imprimir etiquetas SOLO para carros internos
                if (btnCarroPreparado) btnCarroPreparado.style.display = 'none';
                if (btnFinalizarProduccion) btnFinalizarProduccion.style.display = 'none';
                if (btnAgregarArticulo) btnAgregarArticulo.style.display = 'none';
                if (btnImprimirOrden) btnImprimirOrden.style.display = 'none';

                // 🏭 Botón "Imprimir Etiquetas" SOLO para carros internos
                if (btnImprimirEtiquetas) {
                    if (data.tipo_carro === 'interna') {
                        btnImprimirEtiquetas.style.display = 'inline-block';
                        console.log('✅ Botón "Imprimir Etiquetas" mostrado para carro interno confirmado');
                        
                        // Mostrar también botón de etiquetas con lote
                        if (btnImprimirEtiquetasLote) {
                            btnImprimirEtiquetasLote.style.display = 'inline-block';
                            const checkFechasLoteContainer = document.getElementById('check-fechas-lote-container');
                            if (checkFechasLoteContainer) checkFechasLoteContainer.style.display = 'inline-flex';
                        }

                        // LIMPIAR BOTONES ANTERIORES DE PADRES para evitar duplicados
                        document.querySelectorAll('.btn-imprimir-padre').forEach(btn => btn.remove());

                        // FETCH PADRES PARA IMPRESIÓN DINÁMICA DE PACKS EN FILA
                        fetch(`/api/produccion/carro/${carroId}/padres-impresion`)
                            .then(res => res.json())
                            .then(padres => {
                                if (padres && padres.length > 0) {
                                    console.log(`🔗 Se encontraron ${padres.length} padres vinculados para impresión opcional por fila.`);
                                    padres.forEach(padre => {
                                        // Buscar la fila del artículo "Hijo" en el DOM
                                        const filaHijo = document.querySelector(`.articulo-container[data-numero="${padre.hijo_articulo_numero}"]`);
                                        if (!filaHijo) return;
                                        
                                        // Buscar o crear el contenedor secundario para packs
                                        let packsContainer = filaHijo.querySelector('.articulo-packs-container');
                                        if (!packsContainer) {
                                            // Permitir que el contenedor se expanda en múltiples líneas
                                            filaHijo.style.flexWrap = 'wrap';
                                            
                                            packsContainer = document.createElement('div');
                                            packsContainer.className = 'articulo-packs-container';
                                            packsContainer.style.flexBasis = '100%';
                                            packsContainer.style.width = '100%';
                                            packsContainer.style.marginTop = '10px';
                                            packsContainer.style.paddingTop = '8px';
                                            packsContainer.style.borderTop = '1px dashed #dee2e6';
                                            packsContainer.style.display = 'flex';
                                            packsContainer.style.gap = '8px';
                                            packsContainer.style.justifyContent = 'flex-end';
                                            packsContainer.style.alignItems = 'center';
                                            
                                            filaHijo.appendChild(packsContainer);
                                        }
                                        
                                        const btnPadre = document.createElement('button');
                                        btnPadre.className = 'btn btn-info btn-imprimir-padre';
                                        btnPadre.style.padding = '6px 12px';
                                        btnPadre.style.fontSize = '0.9em';
                                        btnPadre.style.fontWeight = 'bold';
                                        btnPadre.style.minWidth = '120px';
                                        // Texto de presentación para lectura rápida
                                        const textoBoton = padre.presentacion_padre || padre.padre_articulo_numero;
                                        btnPadre.innerHTML = `🏷️ Pack: ${textoBoton}`;
                                        // Tooltip con la descripción completa
                                        btnPadre.title = `Imprimir etiquetas de Pack para:\n${padre.padre_descripcion}`;
                                        
                                        btnPadre.onclick = async () => {
                                            const qtyStr = prompt(`Ingrese la cantidad de etiquetas a imprimir para el pack:\n${padre.padre_descripcion}`, '1');
                                            if (!qtyStr) return; // Se canceló el prompt
                                            
                                            const qty = parseInt(qtyStr, 10);
                                            if (isNaN(qty) || qty <= 0) {
                                                alert('⚠️ Cantidad inválida ingresada. Operación cancelada.');
                                                return;
                                            }
                                            
                                            try {
                                                btnPadre.disabled = true;
                                                btnPadre.textContent = 'Imprimiendo...';
                                                
                                                const packPayload = {
                                                    articulo: {
                                                        numero: padre.padre_articulo_numero,
                                                        nombre: padre.padre_descripcion,
                                                        codigo_barras: padre.padre_codigo_barras
                                                    },
                                                    cantidad: qty
                                                };
                                                let resPrint = await fetch('/api/produccion/articulos/imprimir-etiqueta', {
                                                    method: 'POST',
                                                    headers: { 'Content-Type': 'application/json' },
                                                    body: JSON.stringify(packPayload)
                                                }).catch(() => null);
                                                if (!resPrint || !resPrint.ok) {
                                                    resPrint = await fetch('http://localhost:3000/api/imprimir', {
                                                        method: 'POST',
                                                        headers: { 'Content-Type': 'application/json' },
                                                        body: JSON.stringify(packPayload)
                                                    });
                                                }
                                                
                                                if (!resPrint.ok) throw new Error('Error de comunicación con el motor de impresión');
                                                
                                                if (typeof mostrarNotificacion === 'function') {
                                                    mostrarNotificacion(`✅ ${qty} etiquetas enviadas a imprimir para ${padre.padre_descripcion}`);
                                                } else {
                                                    alert(`✅ ${qty} etiquetas enviadas a imprimir para ${padre.padre_descripcion}`);
                                                }
                                                
                                            } catch (e) {
                                                console.error('❌ Error al imprimir pack:', e);
                                                alert('Error al imprimir: ' + e.message);
                                            } finally {
                                                btnPadre.disabled = false;
                                                btnPadre.innerHTML = `🏷️ Pack: ${textoBoton}`;
                                            }
                                        };
                                        // Insertar el botón en el contenedor secundario inferior
                                        packsContainer.appendChild(btnPadre);
                                    });
                                }
                            })
                            .catch(err => console.error('Error al obtener padres para impresión:', err));
                    } else {
                        btnImprimirEtiquetas.style.display = 'none';
                        console.log('🚚 Botón "Imprimir Etiquetas" ocultado para carro externo');
                        // LIMPIAR BOTONES ANTERIORES DE PADRES si el carro cambió de tipo (higiene)
                        document.querySelectorAll('.btn-imprimir-padre').forEach(btn => btn.remove());
                    }
                }

                // 📦 Mostrar botón de guardado de ingredientes solo para carros internos
                if (btnGuardadoIngredientes) {
                    if (data.tipo_carro === 'interna') {
                        btnGuardadoIngredientes.style.display = 'inline-block';
                        console.log('✅ Botón "Guardado de ingredientes" mostrado para carro interno confirmado');
                    } else {
                        btnGuardadoIngredientes.style.display = 'none';
                    }
                }
                break;

            default:
                console.warn('Estado de carro desconocido:', data.estado);
                // Por defecto, ocultar todos los botones
                if (btnCarroPreparado) btnCarroPreparado.style.display = 'none';
                if (btnFinalizarProduccion) btnFinalizarProduccion.style.display = 'none';
                if (btnAgregarArticulo) btnAgregarArticulo.style.display = 'none';
                if (btnImprimirOrden) btnImprimirOrden.style.display = 'none';
                if (btnGuardadoIngredientes) btnGuardadoIngredientes.style.display = 'none';
        }

    } catch (error) {
        console.error('Error al verificar estado del carro:', error);
        // En caso de error, ocultar todos los botones
        if (btnCarroPreparado) btnCarroPreparado.style.display = 'none';
        if (btnFinalizarProduccion) btnFinalizarProduccion.style.display = 'none';
        if (btnAgregarArticulo) btnAgregarArticulo.style.display = 'none';
        if (btnImprimirOrden) btnImprimirOrden.style.display = 'none';
        if (btnGuardadoIngredientes) btnGuardadoIngredientes.style.display = 'none';
    }
}

/**
 * Activa el modo de artículos secundarios para carros de producción externa
 * Atenúa artículos padres y activa artículos secundarios editables
 */
async function activarModoArticulosSecundarios() {
    try {
        console.log('🔄 Iniciando transición a modo artículos secundarios');

        // 1. Atenuar artículos padres visualmente
        const articulosPadres = document.querySelectorAll('.articulo-container');
        articulosPadres.forEach(articulo => {
            articulo.classList.add('segundo-plano');
        });
        console.log(`✅ ${articulosPadres.length} artículos padres atenuados`);

        // 2. Mantener informes de ingredientes padres y mixes visibles horizontalmente sin minimizar
        const resumenIngredientes = document.getElementById('resumen-ingredientes');
        const resumenMixes = document.getElementById('resumen-mixes');

        if (resumenIngredientes) {
            // Removida la opacidad/minimizado a pedido de QA (Mantiene Stock Domicilio a la vista)
            resumenIngredientes.classList.remove('minimizado');
            console.log('✅ Resumen de ingredientes mantenido activo');
        }

        if (resumenMixes) {
            resumenMixes.classList.remove('minimizado');
            console.log('✅ Resumen de mixes mantenido activo');
        }

        // 3. Activar sección de artículos secundarios
        await mostrarArticulosSecundariosEditables();

        // 4. Mostrar informes de ingredientes vinculados
        await mostrarInformesIngredientesVinculados();

        console.log('✅ Transición a modo artículos secundarios completada');

    } catch (error) {
        console.error('❌ Error en transición a modo artículos secundarios:', error);
    }
}

/**
 * Muestra los artículos secundarios en estado editable
 */
async function mostrarArticulosSecundariosEditables() {
    try {
        const carroId = document.getElementById('workspace-container')?.dataset?.carroId || sessionStorage.getItem('carroActivo');
        const colaboradorData = localStorage.getItem('colaboradorActivo');

        if (!carroId || !colaboradorData) {
            console.warn('⚠️ No hay carro activo o colaborador para mostrar artículos secundarios');
            return;
        }

        const colaborador = JSON.parse(colaboradorData);

        // Obtener artículos vinculados del carro
        const response = await fetch(`/api/produccion/carro/${carroId}/relaciones-articulos?usuarioId=${colaborador.id}`);

        if (!response.ok) {
            console.warn('⚠️ No se pudieron obtener artículos vinculados');
            return;
        }

        const articulosVinculados = await response.json();
        console.log(`🔗 Artículos vinculados encontrados: ${articulosVinculados.length}`);

        // Crear o actualizar sección de artículos secundarios
        let seccionSecundarios = document.getElementById('seccion-articulos-secundarios');
        if (!seccionSecundarios) {
            seccionSecundarios = document.createElement('div');
            seccionSecundarios.id = 'seccion-articulos-secundarios';
            seccionSecundarios.className = 'seccion-articulos-secundarios';

            // Insertar después de la sección de artículos principales
            const listaArticulos = document.getElementById('lista-articulos');
            if (listaArticulos && listaArticulos.parentNode) {
                listaArticulos.parentNode.insertBefore(seccionSecundarios, listaArticulos.nextSibling);
            }
        }

        // Generar HTML para artículos secundarios editables (Artículo Puente de salida)
        let html = `
            <div class="header-articulos-secundarios">
                <h3>🔗 Artículo Puente — Artículos Vinculados (Editables)</h3>
                <p class="descripcion-fase">Los artículos padres (Unidad Productiva) fueron procesados. Acá podés gestionar e imprimir la etiqueta del Artículo Puente resultante.</p>
            </div>
            <div class="lista-articulos-secundarios">
        `;

        // Obtener padres desde el DOM; si aún no estuvieran pintados, respaldo determinista directo desde API
        const articulosPadresElementos = document.querySelectorAll('.articulo-container');
        let listaPadres = Array.from(articulosPadresElementos).map(padreEl => ({
            numero: padreEl.getAttribute('data-numero'),
            descripcion: padreEl.querySelector('.articulo-descripcion')?.textContent || 'Artículo Padre'
        })).filter(p => p.numero);

        if (listaPadres.length === 0) {
            try {
                const resPadresApi = await fetch(`/api/produccion/carro/${carroId}/articulos?usuarioId=${colaborador.id}`);
                if (resPadresApi.ok) {
                    const dataPadresApi = await resPadresApi.json();
                    if (Array.isArray(dataPadresApi) && dataPadresApi.length > 0) {
                        listaPadres = dataPadresApi.map(a => ({
                            numero: a.numero || a.articulo_numero,
                            descripcion: a.descripcion || a.nombre || 'Artículo Padre'
                        })).filter(p => p.numero);
                    }
                }
            } catch (errPadresApi) {
                console.warn('⚠️ Aviso al consultar artículos padres por respaldo API:', errPadresApi);
            }
        }

        if (listaPadres.length === 0 && Array.isArray(articulosVinculados) && articulosVinculados.length > 0) {
            listaPadres = articulosVinculados.map(v => ({
                numero: v.articulo_produccion_codigo,
                descripcion: 'Unidad Productiva'
            })).filter(p => p.numero);
        }

        if (listaPadres.length === 0 && articulosVinculados.length === 0) {
             console.log('ℹ️ No hay artículos vinculados ni padres para mostrar');
             seccionSecundarios.style.display = 'none';
             seccionSecundarios.classList.remove('activa');
             return;
        }

        listaPadres.forEach(padreObj => {
            const numeroPadre = padreObj.numero;
            const normPadre = String(numeroPadre || '').trim().toUpperCase();

            // Buscar si tiene vínculo (comparación normalizada sin sensibilidad a mayúsculas/espacios)
            const vinculo = articulosVinculados.find(
                v => String(v.articulo_produccion_codigo || '').trim().toUpperCase() === normPadre
            );

            if (vinculo) {
                const codPuenteSafe = String(vinculo.articulo_kilo_codigo || '').replace(/'/g, "\\'");
                const nomPuenteSafe = String(vinculo.articulo_kilo_nombre || '').replace(/'/g, "\\'");
                const barPuenteSafe = String(vinculo.articulo_kilo_codigo_barras || '').replace(/'/g, "\\'");
                html += `
                    <div class="articulo-secundario-editable" data-relacion-id="${vinculo.id}">
                        <div class="articulo-info">
                            <span class="vinculo-icono">🔗</span>
                            <span class="articulo-codigo">${vinculo.articulo_kilo_codigo}</span>
                            <span class="articulo-descripcion" title="${vinculo.articulo_kilo_nombre || 'Artículo vinculado'}">${vinculo.articulo_kilo_nombre || 'Artículo vinculado'}</span>
                            ${vinculo.articulo_kilo_codigo_barras ? `<span class="codigo-barras" title="Código de barras: ${vinculo.articulo_kilo_codigo_barras}">📊 ${vinculo.articulo_kilo_codigo_barras}</span>` : ''}
                            <span class="vinculo-etiqueta">Vinculado a: ${vinculo.articulo_produccion_codigo}</span>
                        </div>
                        <div class="articulo-actions" style="display:flex; gap:6px; align-items:center; flex-wrap:wrap;">
                            <button type="button"
                                    class="btn-imprimir-etiqueta-puente"
                                    onclick="window.imprimirEtiquetaArticuloPuente && window.imprimirEtiquetaArticuloPuente('${codPuenteSafe}', '${nomPuenteSafe}', '${barPuenteSafe}', '${carroId}')"
                                    style="background: #16a34a; color: white; border: none; padding: 5px 10px; border-radius: 4px; font-size: 0.85em; font-weight: bold; cursor: pointer;">
                                🏷️ Imprimir Etiqueta
                            </button>
                            <button class="btn-editar-vinculo-secundario" 
                                    data-relacion-id="${vinculo.id}"
                                    data-articulo-padre="${vinculo.articulo_produccion_codigo}">
                                ✏️ Editar vínculo
                            </button>
                            <button class="btn-eliminar-vinculo-secundario" 
                                    data-relacion-id="${vinculo.id}"
                                    data-articulo-padre="${vinculo.articulo_produccion_codigo}">
                                🗑️ Eliminar vínculo
                            </button>
                        </div>
                    </div>
                `;
            } else {
                html += `
                    <div class="articulo-secundario-editable" style="background-color: #fff3cd; border-left-color: #ffc107;">
                        <div class="articulo-info">
                            <span class="vinculo-icono" style="opacity: 0.5;">⚠️</span>
                            <span class="articulo-codigo" style="color: #666;">Falta relacionar</span>
                            <span class="articulo-descripcion" style="color: #666;">El artículo de cocina precisa vínculo final</span>
                            <span class="vinculo-etiqueta" style="color: #856404; background-color: #ffeeba;">Padre crudo: ${numeroPadre}</span>
                        </div>
                        <div class="articulo-actions">
                            <button class="btn-vincular-articulo" 
                                    data-articulo="${numeroPadre}"
                                    title="Vincular con artículo por kilo">
                                ➕ Vincular artículo final
                            </button>
                        </div>
                    </div>
                `;
            }
        });

        html += `</div>`;

        seccionSecundarios.innerHTML = html;
        seccionSecundarios.style.display = 'block';
        seccionSecundarios.classList.add('activa');

        console.log('✅ Sección de artículos secundarios activada');

    } catch (error) {
        console.error('❌ Error al mostrar artículos secundarios:', error);
    }
}

/**
 * Muestra los informes de ingredientes de artículos vinculados
 */
async function mostrarInformesIngredientesVinculados() {
    try {
        const carroId = document.getElementById('workspace-container')?.dataset?.carroId || sessionStorage.getItem('carroActivo');
        const colaboradorData = localStorage.getItem('colaboradorActivo');

        if (!carroId || !colaboradorData) {
            console.warn('⚠️ No hay carro activo o colaborador para mostrar informes vinculados');
            return;
        }

        const colaborador = JSON.parse(colaboradorData);

        console.group('🕵️‍♂️ VIGÍA DEPURADOR: Flujo de Ingredientes Locales (Secundarios)');
        console.log(`[Petición] Consultando API -> /api/produccion/carro/${carroId}/ingredientes-vinculados`);
        
        // Obtener ingredientes de artículos vinculados (post-cocción) E insumos/mezclas base de Receta UP
        const [response, resArticulosUp] = await Promise.all([
            fetch(`/api/produccion/carro/${carroId}/ingredientes-vinculados?usuarioId=${colaborador.id}`),
            fetch(`/api/produccion/carro/${carroId}/articulos-resumen?usuarioId=${colaborador.id}`).catch(() => null)
        ]);

        if (!response.ok) {
            console.error(`❌ [FALLA API] HTTP Error: ${response.status} - El endpoint de ingredientes vinculados colapsó o no encontró datos.`);
            alert(`Error de Sistema: No se pudieron cargar los ingredientes locales. Código: ${response.status}. Por favor contactar a soporte técnico.`);
            console.groupEnd();
            return;
        }

        const ingredientesVinculados = await response.json();
        const articulosUpResumen = (resArticulosUp && resArticulosUp.ok) ? (await resArticulosUp.json()) : [];
        console.log(`✅ [VIGÍA A] Payload crudo recibido del Backend:`);
        console.table(ingredientesVinculados);
        console.groupEnd();

        // Crear o actualizar sección de informes vinculados
        let seccionInformesVinculados = document.getElementById('resumen-ingredientes-vinculados');
        if (!seccionInformesVinculados) {
            seccionInformesVinculados = document.createElement('div');
            seccionInformesVinculados.id = 'resumen-ingredientes-vinculados';
            seccionInformesVinculados.className = 'seccion-resumen';

            // Insertar debajo de los artículos secundarios o de la lista de artículos principal
            const seccionSecundarios = document.getElementById('seccion-articulos-secundarios');
            const listaArticulos = document.getElementById('lista-articulos');
            
            if (seccionSecundarios && seccionSecundarios.parentNode) {
                seccionSecundarios.parentNode.insertBefore(seccionInformesVinculados, seccionSecundarios.nextSibling);
            } else if (listaArticulos && listaArticulos.parentNode) {
                listaArticulos.parentNode.insertBefore(seccionInformesVinculados, listaArticulos.nextSibling);
            } else {
                const workspaceLeft = document.querySelector('.workspace-left');
                if (workspaceLeft) {
                    workspaceLeft.appendChild(seccionInformesVinculados);
                }
            }
        }

        // Si no hay ni insumos UP ni ingredientes post-cocción, ocultar la caja para no mostrar un mensaje vacío engañoso
        if ((!articulosUpResumen || articulosUpResumen.length === 0) && (!ingredientesVinculados || ingredientesVinculados.length === 0)) {
            seccionInformesVinculados.style.display = 'none';
            seccionInformesVinculados.classList.remove('activa');
            return;
        }

        let html = '';

        // 1. Mostrar Insumo Base / Mezcla de la Receta UP retirado de depósito (ej: MPB Mezcla p/ Barritas x 4 kg)
        if (articulosUpResumen && articulosUpResumen.length > 0) {
            html += `
                <div style="margin-bottom: ${ingredientesVinculados.length > 0 ? '18px' : '0'};">
                    <h3 style="color: #4c1d95; display: flex; align-items: center; gap: 8px; margin-bottom: 6px;">
                        📦 Mezcla / Insumo Base de Receta UP (Cargado en Carro)
                    </h3>
                    <div class="descripcion-informe" style="background: #f5f3ff; border-left: 4px solid #8b5cf6; padding: 8px 12px; border-radius: 4px; margin-bottom: 10px;">
                        <p style="margin: 0; color: #4c1d95; font-size: 0.9em;">
                            Este artículo/mezcla forma parte de la receta de la Unidad Productiva (UP) y <strong>ya fue cargado y descontado automáticamente</strong> del stock general de depósito al preparar el carro.
                        </p>
                    </div>
                    <table class="tabla-resumen">
                        <thead>
                            <tr>
                                <th>Código</th>
                                <th>Mezcla / Insumo Base</th>
                                <th>Cant. Cargada</th>
                                <th>Peso Total</th>
                                <th>Stock Restante</th>
                                <th>Estado en este Carro</th>
                            </tr>
                        </thead>
                        <tbody>
            `;

            articulosUpResumen.forEach(art => {
                const cantU = parseFloat(art.cantidad_total) || 1;
                const kUnidad = parseFloat(art.kilos_unidad) || 1;
                const kTot = parseFloat(art.kilos_totales) || (cantU * kUnidad);
                const stockAct = parseFloat(art.stock_actual) || 0;

                html += `
                    <tr class="stock-ok" style="background: #faf5ff;">
                        <td><strong>${art.articulo_numero}</strong></td>
                        <td><strong>${art.nombre || art.articulo_numero}</strong></td>
                        <td><strong>${cantU.toFixed(2)} u</strong></td>
                        <td style="color: #5b21b6; font-weight: 700;">${kTot.toFixed(2)} kg</td>
                        <td>${stockAct.toFixed(2)} u</td>
                        <td>
                            <span class="stock-suficiente" style="background: #dcfce7; color: #15803d; padding: 3px 8px; border-radius: 9999px; font-weight: 700; font-size: 0.85em;">
                                ✅ Cargado automáticamente (Receta UP)
                            </span>
                        </td>
                    </tr>
                `;
            });

            html += `
                        </tbody>
                    </table>
                </div>
            `;
        }

        // 2. Mostrar Ingredientes de Artículos Vinculados (Post-Cocción, ej: Línea 6 Granolas) SOLO si existen
        if (ingredientesVinculados && ingredientesVinculados.length > 0) {
            html += `
                <h3>🔗 Ingredientes de Artículos Vinculados (Agregados Post-Cocción)</h3>
                <div class="descripcion-informe">
                    <p>Estos ingredientes corresponden al artículo vinculado de salida y se obtienen del stock general de producción según los kilos producidos.</p>
                </div>
                <table class="tabla-resumen tabla-vinculados">
                    <thead>
                        <tr>
                            <th>Ingrediente</th>
                            <th>Proporción (por kilo)</th>
                            <th>Cantidad Necesaria</th>
                            <th>Stock General</th>
                            <th>Estado</th>
                            <th>Unidad</th>
                            <th>Acciones</th>
                        </tr>
                    </thead>
                    <tbody>
            `;

            ingredientesVinculados.forEach(ing => {
                // Convertir a números de forma segura
                let stockActual = parseFloat(ing.stock_actual) || 0;
                let cantidadBase = parseFloat(ing.cantidad_base_por_kilo) || parseFloat(ing.cantidad) || 0;
                
                console.log(`✅ [VIGÍA B] Estado almacenado antes de renderizar para ${ing.nombre}: Base=${cantidadBase}, Stock=${stockActual}`);

                html += `
                    <tr class="ingrediente-vinculado" data-nombre="${(ing.nombre || '').replace(/"/g, '&quot;')}" data-base-kilo="${cantidadBase}" data-stock="${stockActual}" data-unidad="${ing.unidad_medida || ''}" data-id="${ing.id}" data-es-post-coccion="${ing.es_post_coccion ? 'true' : 'false'}">
                        <td><strong>[#${ing.id}]</strong> ${ing.nombre || 'Sin nombre'}</td>
                        <td class="cell-proporcion font-weight-bold" style="color: #17a2b8;">${cantidadBase.toFixed(3)}</td>
                        <td class="cell-requerido font-weight-bold" style="color: #6c757d;">0.00 <span style="font-size: 14px; font-weight: 500; opacity: 0.8; color: #5d6d7e;">${ing.unidad_medida || 'kg'}</span></td>
                        <td>${stockActual.toFixed(2)}</td>
                        <td class="cell-estado">-</td>
                        <td>${ing.unidad_medida || ''}</td>
                        <td>
                            <div style="display: flex; gap: 8px; justify-content: center;">
                                <button onclick="window.abrirModalIngresoManual(${ing.id}, ${document.getElementById('workspace-container')?.dataset?.carroId || sessionStorage.getItem('carroActivo')})">Ingreso manual</button>
                            </div>
                        </td>
                    </tr>
                `;
            });

            html += `
                    </tbody>
                </table>
            `;

            // Instalar el recalculador en tiempo real (redondeo idéntico al backend: 2 decimales por insumo sumado)
            setTimeout(() => {
                const inputKilos = document.getElementById('kilos-producidos');
                if (inputKilos) {
                    inputKilos.removeEventListener('input', window._recalcularVinculados);
                    window._recalcularVinculados = function() {
                        const kilosStr = (this.value || '').replace(',', '.');
                        const kilos = parseFloat(kilosStr) || 0;
                        const filas = document.querySelectorAll('.ingrediente-vinculado');
                        const desgloseBody = document.getElementById('desglose-posthorno-ldn6-body');
                        let sumaAgregadosRedondeados = 0;
                        const renglonesDesglose = [];

                        filas.forEach(fila => {
                            const baseKilo = parseFloat(fila.dataset.baseKilo) || 0;
                            const stockActual = parseFloat(fila.dataset.stock) || 0;
                            const unidad = fila.dataset.unidad || 'kg';
                            const nombreIng = fila.dataset.nombre || 'Agregado seco';

                            const cellRequerido = fila.querySelector('.cell-requerido');
                            const cellEstado = fila.querySelector('.cell-estado');

                            if (kilos <= 0) {
                                cellRequerido.innerHTML = `0.00 <span style="font-size: 14px; font-weight: 500; opacity: 0.8; color: #5d6d7e;">${unidad}</span>`;
                                cellRequerido.style.color = '#6c757d';
                                cellEstado.innerHTML = '-';
                                fila.className = 'ingrediente-vinculado';
                                return;
                            }

                            // Redondeo exacto a 2 decimales por insumo sumado (idéntico a finalizarProduccion.js)
                            const cantidadNecesaria = Number((baseKilo * kilos).toFixed(2));
                            if (fila.dataset.esPostCoccion === 'true') {
                                sumaAgregadosRedondeados = Number((sumaAgregadosRedondeados + cantidadNecesaria).toFixed(2));
                                renglonesDesglose.push({
                                    nombre: nombreIng,
                                    baseKilo,
                                    cantidad: cantidadNecesaria,
                                    stockActual
                                });
                            }

                            cellRequerido.innerHTML = `${cantidadNecesaria.toFixed(2)} <span style="font-size: 14px; font-weight: 500; opacity: 0.8; color: #555;">${unidad}</span>`;
                            cellRequerido.style.color = '';

                            const diferencia = stockActual - cantidadNecesaria;
                            const tieneStock = diferencia >= -0.01;
                            const faltante = tieneStock ? 0 : Math.abs(diferencia);

                            if (tieneStock) {
                                cellEstado.innerHTML = `<span class="stock-suficiente">✅ Suficiente en Depósito</span>`;
                                fila.className = 'ingrediente-vinculado stock-ok';
                            } else {
                                cellEstado.innerHTML = `<span class="stock-insuficiente">❌ Faltan ${faltante.toFixed(2)} ${unidad}</span>`;
                                fila.className = 'ingrediente-vinculado stock-faltante';
                            }
                        });

                        if (desgloseBody) {
                            if (kilos <= 0) {
                                desgloseBody.innerHTML = `<span style="color: #047857; font-style: italic;">Ingresá los kilos salidos de horno para calcular los agregados secos (+0,125 kg/kg cada uno) y la Masa Final Total.</span>`;
                            } else {
                                const masaFinalTotal = Number((kilos + sumaAgregadosRedondeados).toFixed(2));
                                const itemsHtml = renglonesDesglose.map(r => `
                                    <div style="display:flex;justify-content:space-between;padding:2px 0;">
                                        <span>➕ <b>${r.nombre}</b> (${r.baseKilo.toFixed(3)} × ${kilos.toFixed(2)} kg · Depósito):</span>
                                        <span style="font-weight:700;color:#047857;">+ ${r.cantidad.toFixed(2)} kg</span>
                                    </div>
                                `).join('');
                                desgloseBody.innerHTML = `
                                    <div style="display:flex;justify-content:space-between;padding:2px 0;">
                                        <span>🔥 <b>Kilos salidos de horno (sin coco ni pasas):</b></span>
                                        <span style="font-weight:700;">${kilos.toFixed(2)} kg</span>
                                    </div>
                                    ${itemsHtml}
                                    <div style="display:flex;justify-content:space-between;padding:6px 0 2px 0;margin-top:4px;border-top:1.5px solid #34d399;font-size:14px;">
                                        <span style="font-weight:800;color:#064e3b;">⚖️ = Masa Final Total a ingresar y liquidar:</span>
                                        <span id="masa-final-total-ldn6" style="font-weight:900;color:#065f46;font-size:15px;">${masaFinalTotal.toFixed(2)} kg</span>
                                    </div>
                                `;
                            }
                        }
                    };
                    inputKilos.addEventListener('input', window._recalcularVinculados);

                    // Disparar inmediatamente
                    window._recalcularVinculados.call(inputKilos);
                }
            }, 60);
        }

        seccionInformesVinculados.innerHTML = html;
        seccionInformesVinculados.style.display = 'block';
        seccionInformesVinculados.classList.add('activa');

        console.log('✅ Informes de ingredientes vinculados activados');

    } catch (error) {
        console.error('❌ Error al mostrar informes vinculados:', error);
    }
}

function normalizarTextoBusqueda(texto) {
    if (!texto) return '';
    return String(texto)
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '');
}

// Motor de Búsqueda Universal LAMDA (Regla 3: campos estáticos + propiedades_dinamicas limpias)
if (typeof window.obtenerTextoBusquedaArticulo !== 'function') {
    window.obtenerTextoBusquedaArticulo = function (art) {
        if (!art) return '';
        if (window.LamdaBusqueda && typeof window.LamdaBusqueda.construirTextoBusquedaArticulo === 'function') {
            return window.LamdaBusqueda.construirTextoBusquedaArticulo(art);
        }

        const tokens = [
            art.codigo || art.numero || art.articulo_numero,
            art.descripcion || art.nombre || art.nombre_legacy || art.descripcion_generada,
            art.codigo_barras,
            art.familia_nombre || art.familia,
            art.articulo_principal || art.ingrediente_base,
            art.subfamilia,
            art.marca,
            art.proveedor,
            art.presentacion
        ].filter(Boolean);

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
        return normalizarTextoBusqueda(tokens.join(' '));
    };
}

/**
 * Solicita al colaborador el artículo físico real que se lleva a tostar (Línea 4 - Producción de Tostadero),
 * trayendo pre-cargado el último artículo configurado en la UP para selección rápida, y separando las dos opciones
 * de búsqueda igual que en el resto del sistema:
 *  1) Escaneo con lector de código de barras (📷)
 *  2) Búsqueda por texto por grupo de caracteres (🔍)
 */
async function solicitarArticuloLlevadoTostadero(carroId, usuarioId) {
    // 1. Obtener el artículo configurado en la UP (articulos-resumen) y los artículos del carro
    let resumenDefault = [];
    let articulosCarro = [];
    try {
        const [resResumen, resCarro] = await Promise.all([
            fetch(`/api/produccion/carro/${carroId}/articulos-resumen?usuarioId=${usuarioId}`),
            fetch(`/api/produccion/carro/${carroId}/articulos?usuarioId=${usuarioId}`)
        ]);
        if (resResumen.ok) resumenDefault = await resResumen.json();
        if (resCarro.ok) articulosCarro = await resCarro.json();
    } catch (e) {
        console.warn('No se pudo precargar resumen default de Tostadero:', e);
    }

    // 2. Cargar catálogo completo de artículos ({ success, data, total })
    let catalogoArticulos = [];
    try {
        const resCat = await fetch('/api/produccion/articulos');
        if (resCat.ok) {
            const dataCat = await resCat.json();
            catalogoArticulos = Array.isArray(dataCat) ? dataCat : (dataCat.data || dataCat.articulos || []);
        }
    } catch (e) {
        console.error('Error al cargar catálogo de artículos:', e);
    }

    const defaultArt = resumenDefault[0] || null;
    const upPrincipal = articulosCarro[0] || null;
    const cantidadSugerida = defaultArt
        ? (parseFloat(defaultArt.cantidad_total || defaultArt.cantidad) || 1)
        : (upPrincipal ? (parseFloat(upPrincipal.cantidad) || 1) : 1);

    // Armar objeto normalizado a partir de un item del catálogo o del resumen
    const normalizarItemArticulo = (rawArt) => {
        if (!rawArt) return null;
        const cod = String(rawArt.numero || rawArt.codigo || rawArt.articulo_numero || '').trim();
        const matchCat = catalogoArticulos.find(a =>
            String(a.numero || a.codigo || a.articulo_numero || '').trim() === cod
        );
        const desc = rawArt.nombre || rawArt.descripcion || (matchCat && (matchCat.nombre || matchCat.descripcion)) || cod;
        const bar = rawArt.codigo_barras || (matchCat && matchCat.codigo_barras) || '';
        const stock = parseFloat(
            rawArt.stock_actual ?? rawArt.stock_consolidado ?? (matchCat && matchCat.stock_consolidado) ?? 0
        );
        const kilosU = parseFloat(
            rawArt.kilos_unidad || (matchCat && matchCat.kilos_unidad) || 1
        );
        return {
            numero: cod,
            descripcion: desc,
            codigo_barras: bar,
            stock_consolidado: isNaN(stock) ? 0 : stock,
            kilos_unidad: isNaN(kilosU) || kilosU <= 0 ? 1 : kilosU
        };
    };

    const ultimoArticuloUP = normalizarItemArticulo(defaultArt);
    let articuloSeleccionado = ultimoArticuloUP ? { ...ultimoArticuloUP } : null;

    if (typeof Swal === 'undefined') {
        const codPrompt = prompt(
            `🔥 PRODUCCIÓN DE TOSTADERO\nIngrese o escanee el código/código de barras del artículo que se lleva a tostar:`,
            articuloSeleccionado ? articuloSeleccionado.numero : ''
        );
        if (!codPrompt) return null;
        return {
            articulo_numero: codPrompt.trim(),
            cantidad: cantidadSugerida
        };
    }

    const upInfoHtml = upPrincipal
        ? `<div style="background:#eff6ff; border:1px solid #bfdbfe; border-radius:8px; padding:10px 14px; margin-bottom:12px; display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px;">
             <div>
                 <div style="font-size:11px; font-weight:800; text-transform:uppercase; color:#1e40af; letter-spacing:0.4px;">🔥 Unidad Productiva a Producir (Carro #${carroId})</div>
                 <div style="font-size:14.5px; font-weight:700; color:#1e3a8a; margin-top:2px;">[${upPrincipal.numero}] ${upPrincipal.descripcion}</div>
             </div>
             <span style="background:#dbeafe; color:#1e40af; font-weight:800; font-size:13px; padding:4px 10px; border-radius:6px;">Cantidad UP: ${upPrincipal.cantidad} u</span>
           </div>`
        : '';

    const ultimoConfiguradoCardHtml = ultimoArticuloUP
        ? `<div id="swal-card-ultimo-up"
                style="background:#fffbeb; border:2px solid #f59e0b; border-radius:8px; padding:10px 14px; margin-bottom:14px; display:flex; align-items:center; justify-content:space-between; gap:12px; flex-wrap:wrap;">
             <div style="flex:1; min-width:220px;">
                 <div style="font-size:11px; font-weight:800; text-transform:uppercase; color:#b45309; letter-spacing:0.4px;">
                     ⭐ Último artículo configurado en esta UP (Selección Rápida)
                 </div>
                 <div style="font-size:14.5px; font-weight:700; color:#0f172a; margin-top:3px;">
                     [${ultimoArticuloUP.numero}] ${ultimoArticuloUP.descripcion}
                 </div>
                 <div style="font-size:12px; color:#475569; margin-top:2px;">
                     📷 Cód. Barras: <strong>${ultimoArticuloUP.codigo_barras || 'Sin código'}</strong> &nbsp;|&nbsp;
                     ⚖️ Peso/u: <strong>${ultimoArticuloUP.kilos_unidad} kg</strong> &nbsp;|&nbsp;
                     📦 Stock: <strong style="color:${ultimoArticuloUP.stock_consolidado > 0 ? '#15803d' : '#dc2626'};">${ultimoArticuloUP.stock_consolidado} u</strong>
                 </div>
             </div>
             <button type="button" id="swal-btn-seleccionar-ultimo"
                     style="background:#16a34a; color:#ffffff; border:none; border-radius:6px; padding:8px 14px; font-size:13px; font-weight:700; cursor:pointer; white-space:nowrap; box-shadow:0 2px 4px rgba(0,0,0,0.1);">
                 ✅ Seleccionado
             </button>
           </div>`
        : '';

    return await new Promise((resolve) => {
        Swal.fire({
            title: '🔥 ¿Qué artículo te llevás a tostar?',
            width: '780px',
            html: `
                <div style="text-align: left; font-family: inherit;">
                    ${upInfoHtml}
                    ${ultimoConfiguradoCardHtml}

                    <!-- Toolbar con las 2 opciones separadas igual que en #modal-articulos -->
                    <div class="modal-toolbar-minimalist" style="padding:12px 14px; background:#f8fafc; border:1px solid #e2e8f0; border-radius:8px; margin-bottom:10px; display:flex; flex-wrap:wrap; gap:12px; align-items:center;">
                        <div class="toolbar-search-group" style="position:relative; flex:1.3; min-width:230px;">
                            <div style="font-size:11.5px; font-weight:700; color:#334155; margin-bottom:4px;">🔍 Buscar por texto (grupo de caracteres):</div>
                            <div style="position:relative;">
                                <span style="position:absolute; left:10px; top:50%; transform:translateY(-50%); font-size:14px; pointer-events:none;">🔍</span>
                                <input type="text"
                                       id="swal-busqueda-texto-tostadero"
                                       placeholder="Buscar artículo (ej: almend non 10)..."
                                       autocomplete="off"
                                       style="width:100%; padding:9px 10px 9px 34px; border:1.5px solid #cbd5e1; border-radius:6px; font-size:13.5px; outline:none; background:#ffffff; box-sizing:border-box;" />
                            </div>
                        </div>

                        <div class="toolbar-barcode-group" style="position:relative; flex:1; min-width:200px;">
                            <div style="font-size:11.5px; font-weight:700; color:#334155; margin-bottom:4px;">📷 Escanear con lector de código de barras:</div>
                            <div style="position:relative;">
                                <span style="position:absolute; left:10px; top:50%; transform:translateY(-50%); font-size:14px; pointer-events:none;">📷</span>
                                <input type="text"
                                       id="swal-codigo-barras-tostadero"
                                       placeholder="Código de barras..."
                                       autocomplete="off"
                                       style="width:100%; padding:9px 10px 9px 34px; border:1.5px solid #2563eb; border-radius:6px; font-size:13.5px; outline:none; background:#ffffff; box-sizing:border-box;" />
                            </div>
                        </div>
                    </div>

                    <!-- Tabla de artículos estilo modal-articulos -->
                    <div class="table-responsive" style="max-height:220px; overflow-y:auto; border:1px solid #e2e8f0; border-radius:8px; margin-bottom:12px; background:#ffffff;">
                        <table class="tabla-minimalista tabla-articulos" style="width:100%; border-collapse:collapse; font-size:13px;">
                            <thead style="position:sticky; top:0; background:#f1f5f9; z-index:1;">
                                <tr>
                                    <th style="padding:8px 10px; text-align:left; border-bottom:1px solid #cbd5e1;">Código</th>
                                    <th style="padding:8px 10px; text-align:left; border-bottom:1px solid #cbd5e1;">Descripción</th>
                                    <th style="padding:8px 10px; text-align:center; border-bottom:1px solid #cbd5e1;">Cód. Barras</th>
                                    <th style="padding:8px 10px; text-align:center; border-bottom:1px solid #cbd5e1;">Stock</th>
                                    <th style="padding:8px 10px; text-align:center; border-bottom:1px solid #cbd5e1;">Acción</th>
                                </tr>
                            </thead>
                            <tbody id="swal-tbody-articulos-tostadero">
                            </tbody>
                        </table>
                    </div>

                    <!-- Tarjeta resumen del artículo actualmente seleccionado -->
                    <div id="swal-seleccionado-card"
                         style="background: #f0fdf4; border: 2px solid #22c55e; border-radius: 8px; padding: 10px 14px; margin-bottom: 12px; display: ${articuloSeleccionado ? 'flex' : 'none'}; align-items:center; justify-content:space-between; flex-wrap:wrap; gap:8px;">
                        <div>
                            <div style="font-size: 11px; font-weight: 800; text-transform: uppercase; color: #15803d; letter-spacing: 0.5px;">
                                ✅ Artículo Seleccionado para Llevar a Tostar
                            </div>
                            <div id="swal-sel-titulo" style="font-size: 15px; font-weight: 700; color: #0f172a; margin-top: 2px;">
                                ${articuloSeleccionado ? `[${articuloSeleccionado.numero}] ${articuloSeleccionado.descripcion}` : ''}
                            </div>
                            <div id="swal-sel-meta" style="font-size: 12px; color: #475569; margin-top: 2px;">
                                ${articuloSeleccionado ? `Cód. Barras: <strong>${articuloSeleccionado.codigo_barras || 'S/D'}</strong> | Peso/u: <strong>${articuloSeleccionado.kilos_unidad || 1} kg</strong> | Stock actual: <strong>${articuloSeleccionado.stock_consolidado} u</strong>` : ''}
                            </div>
                        </div>
                    </div>

                    <div style="display:flex; align-items:center; justify-content:space-between; background:#f8fafc; border:1px solid #e2e8f0; border-radius:8px; padding:10px 14px;">
                        <div>
                            <label for="swal-input-cantidad-tostadero" style="font-weight:700; font-size:13.5px; color:#0f172a;">
                                📦 Cantidad de Unidades / Bultos que se lleva:
                            </label>
                            <div id="swal-kilos-estimados" style="font-size:12px; color:#0369a1; font-weight:600; margin-top:2px;">
                                ${articuloSeleccionado ? `Equivalente en kilos de entrada: ${(cantidadSugerida * (articuloSeleccionado.kilos_unidad || 1)).toFixed(2)} kg` : ''}
                            </div>
                        </div>
                        <input id="swal-input-cantidad-tostadero"
                               type="number"
                               step="0.01"
                               min="0.01"
                               value="${cantidadSugerida}"
                               style="width:110px; padding:8px 10px; border:1.5px solid #94a3b8; border-radius:6px; font-size:15px; font-weight:700; text-align:center;" />
                    </div>
                </div>
            `,
            showCancelButton: true,
            confirmButtonText: '✅ Confirmar y Preparar Carro',
            cancelButtonText: 'Cancelar',
            confirmButtonColor: '#16a34a',
            cancelButtonColor: '#64748b',
            focusConfirm: false,
            didOpen: () => {
                const inputTexto = document.getElementById('swal-busqueda-texto-tostadero');
                const inputBarcode = document.getElementById('swal-codigo-barras-tostadero');
                const tbody = document.getElementById('swal-tbody-articulos-tostadero');
                const cardSel = document.getElementById('swal-seleccionado-card');
                const selTitulo = document.getElementById('swal-sel-titulo');
                const selMeta = document.getElementById('swal-sel-meta');
                const inputCant = document.getElementById('swal-input-cantidad-tostadero');
                const divKilos = document.getElementById('swal-kilos-estimados');
                const btnUltimo = document.getElementById('swal-btn-seleccionar-ultimo');
                const cardUltimo = document.getElementById('swal-card-ultimo-up');

                const actualizarEstadoBotonUltimo = () => {
                    if (!btnUltimo || !ultimoArticuloUP) return;
                    const esElUltimo = articuloSeleccionado && String(articuloSeleccionado.numero) === String(ultimoArticuloUP.numero);
                    if (esElUltimo) {
                        btnUltimo.textContent = '✅ Seleccionado';
                        btnUltimo.style.background = '#16a34a';
                        if (cardUltimo) cardUltimo.style.borderColor = '#16a34a';
                    } else {
                        btnUltimo.textContent = '⚡ Seleccionar este artículo';
                        btnUltimo.style.background = '#2563eb';
                        if (cardUltimo) cardUltimo.style.borderColor = '#f59e0b';
                    }
                };

                const seleccionarArticulo = (artObj) => {
                    articuloSeleccionado = normalizarItemArticulo(artObj);
                    if (!articuloSeleccionado) {
                        cardSel.style.display = 'none';
                        divKilos.textContent = '';
                        actualizarEstadoBotonUltimo();
                        return;
                    }
                    cardSel.style.display = 'flex';
                    selTitulo.textContent = `[${articuloSeleccionado.numero}] ${articuloSeleccionado.descripcion}`;
                    selMeta.innerHTML = `Cód. Barras: <strong>${articuloSeleccionado.codigo_barras || 'S/D'}</strong> | Peso/u: <strong>${articuloSeleccionado.kilos_unidad || 1} kg</strong> | Stock actual: <strong>${articuloSeleccionado.stock_consolidado ?? 0} u</strong>`;
                    const cantVal = parseFloat(inputCant.value) || 0;
                    divKilos.textContent = `Equivalente en kilos de entrada: ${(cantVal * (articuloSeleccionado.kilos_unidad || 1)).toFixed(2)} kg`;
                    actualizarEstadoBotonUltimo();
                    aplicarFiltrosTabla();
                };

                const renderizarTabla = (lista) => {
                    if (!tbody) return;
                    if (!lista || lista.length === 0) {
                        tbody.innerHTML = `<tr><td colspan="5" style="padding:14px; text-align:center; color:#64748b;">No se encontraron artículos coincidentes.</td></tr>`;
                        return;
                    }

                    tbody.innerHTML = lista.slice(0, 60).map(a => {
                        const item = normalizarItemArticulo(a);
                        const esSel = articuloSeleccionado && String(articuloSeleccionado.numero) === String(item.numero);
                        const esUltimo = ultimoArticuloUP && String(ultimoArticuloUP.numero) === String(item.numero);
                        const colorStock = item.stock_consolidado > 0 ? '#15803d' : '#dc2626';

                        return `
                            <tr class="fila-articulo-tostadero"
                                data-codigo="${String(item.numero).replace(/"/g, '&quot;')}"
                                style="border-bottom:1px solid #f1f5f9; background:${esSel ? '#dcfce7' : (esUltimo ? '#fffbeb' : '#ffffff')}; cursor:pointer;">
                                <td style="padding:8px 10px; font-weight:700; color:#0f172a; white-space:nowrap;">
                                    ${item.numero}
                                    ${esUltimo ? `<div style="font-size:10px; color:#b45309; font-weight:800;">⭐ Último en UP</div>` : ''}
                                </td>
                                <td style="padding:8px 10px; color:#1e293b;">
                                    ${item.descripcion}
                                    <span style="color:#64748b; font-size:11.5px; margin-left:4px;">(${item.kilos_unidad} kg/u)</span>
                                </td>
                                <td style="padding:8px 10px; text-align:center; color:#475569; font-family:monospace; font-size:12px;">
                                    ${item.codigo_barras || '-'}
                                </td>
                                <td style="padding:8px 10px; text-align:center; font-weight:700; color:${colorStock};">
                                    ${item.stock_consolidado}
                                </td>
                                <td style="padding:8px 10px; text-align:center;">
                                    <button type="button"
                                            class="btn-sel-fila-tostadero"
                                            data-codigo="${String(item.numero).replace(/"/g, '&quot;')}"
                                            style="background:${esSel ? '#16a34a' : '#2563eb'}; color:#ffffff; border:none; border-radius:5px; padding:5px 10px; font-size:12px; font-weight:700; cursor:pointer; white-space:nowrap;">
                                        ${esSel ? '✅ Seleccionado' : 'Seleccionar'}
                                    </button>
                                </td>
                            </tr>
                        `;
                    }).join('');

                    tbody.querySelectorAll('.fila-articulo-tostadero').forEach(tr => {
                        tr.addEventListener('click', () => {
                            const cod = tr.getAttribute('data-codigo');
                            const found = catalogoArticulos.find(x => String(x.numero || x.codigo || x.articulo_numero) === String(cod))
                                || (ultimoArticuloUP && String(ultimoArticuloUP.numero) === String(cod) ? ultimoArticuloUP : null);
                            if (found) seleccionarArticulo(found);
                        });
                    });
                };

                const aplicarFiltrosTabla = () => {
                    const queryTexto = inputTexto ? inputTexto.value.trim() : '';
                    const queryBarcode = inputBarcode ? inputBarcode.value.trim() : '';

                    // 1. Si hay código de barras escrito/escaneado, filtrar por código de barras (o código exacto)
                    if (queryBarcode) {
                        const barNorm = queryBarcode.toLowerCase();
                        const porBarra = catalogoArticulos.filter(art =>
                            (art.codigo_barras && String(art.codigo_barras).trim().toLowerCase().includes(barNorm)) ||
                            String(art.numero || art.codigo || '').trim().toLowerCase() === barNorm
                        );
                        renderizarTabla(porBarra);
                        return;
                    }

                    // 2. Si hay búsqueda por texto (grupo de caracteres separados por espacios = AND)
                    if (queryTexto) {
                        const terminos = normalizarTextoBusqueda(queryTexto).split(/\s+/).filter(Boolean);
                        let filtrados = catalogoArticulos;
                        for (const t of terminos) {
                            filtrados = filtrados.filter(art => window.obtenerTextoBusquedaArticulo(art).includes(t));
                        }
                        renderizarTabla(filtrados);
                        return;
                    }

                    // 3. Sin filtros activos: mostrar primero el último artículo configurado en la UP + el seleccionado + artículos con stock
                    const listaInicial = [];
                    const vistos = new Set();

                    if (ultimoArticuloUP) {
                        listaInicial.push(ultimoArticuloUP);
                        vistos.add(String(ultimoArticuloUP.numero));
                    }
                    if (articuloSeleccionado && !vistos.has(String(articuloSeleccionado.numero))) {
                        listaInicial.push(articuloSeleccionado);
                        vistos.add(String(articuloSeleccionado.numero));
                    }
                    for (const art of catalogoArticulos) {
                        const c = String(art.numero || art.codigo || '');
                        if (!vistos.has(c)) {
                            listaInicial.push(art);
                            vistos.add(c);
                        }
                        if (listaInicial.length >= 40) break;
                    }
                    renderizarTabla(listaInicial);
                };

                // Inicializar tabla y estado al abrir el modal
                actualizarEstadoBotonUltimo();
                aplicarFiltrosTabla();

                // Foco inicial en el lector de código de barras (o buscador)
                if (inputBarcode) {
                    setTimeout(() => inputBarcode.focus(), 80);

                    const procesarEscaneoCodigoBarras = (valor) => {
                        const codigo = String(valor || '').trim();
                        if (!codigo) {
                            aplicarFiltrosTabla();
                            return;
                        }
                        const matchExacto = catalogoArticulos.find(art =>
                            (art.codigo_barras && String(art.codigo_barras).trim().toLowerCase() === codigo.toLowerCase()) ||
                            String(art.numero || art.codigo || '').trim().toLowerCase() === codigo.toLowerCase()
                        );
                        if (matchExacto) {
                            if (inputTexto) inputTexto.value = '';
                            seleccionarArticulo(matchExacto);
                        } else {
                            aplicarFiltrosTabla();
                        }
                    };

                    inputBarcode.addEventListener('change', (e) => {
                        procesarEscaneoCodigoBarras(e.target.value);
                    });

                    inputBarcode.addEventListener('keydown', (e) => {
                        if (e.key === 'Enter') {
                            e.preventDefault();
                            procesarEscaneoCodigoBarras(inputBarcode.value);
                        }
                    });

                    inputBarcode.addEventListener('input', () => {
                        const val = inputBarcode.value.trim();
                        if (!val) {
                            aplicarFiltrosTabla();
                            return;
                        }
                        // Si coincide exactamente con un código de barras, auto-seleccionar al instante
                        const exacto = catalogoArticulos.find(art =>
                            art.codigo_barras && String(art.codigo_barras).trim() === val
                        );
                        if (exacto) {
                            if (inputTexto) inputTexto.value = '';
                            seleccionarArticulo(exacto);
                        } else {
                            aplicarFiltrosTabla();
                        }
                    });
                }

                // Buscador por texto (por grupo de caracteres)
                if (inputTexto) {
                    inputTexto.addEventListener('input', () => {
                        if (inputBarcode && inputBarcode.value) {
                            inputBarcode.value = '';
                        }
                        aplicarFiltrosTabla();
                    });

                    inputTexto.addEventListener('keydown', (e) => {
                        if (e.key === 'Enter') {
                            e.preventDefault();
                            const queryTexto = inputTexto.value.trim();
                            if (!queryTexto) return;
                            const terminos = normalizarTextoBusqueda(queryTexto).split(/\s+/).filter(Boolean);
                            let filtrados = catalogoArticulos;
                            for (const t of terminos) {
                                filtrados = filtrados.filter(art => window.obtenerTextoBusquedaArticulo(art).includes(t));
                            }
                            if (filtrados.length > 0) {
                                seleccionarArticulo(filtrados[0]);
                            }
                        }
                    });
                }

                // Botón de Selección Rápida del último artículo configurado en la UP
                if (btnUltimo && ultimoArticuloUP) {
                    btnUltimo.addEventListener('click', () => {
                        if (inputTexto) inputTexto.value = '';
                        if (inputBarcode) inputBarcode.value = '';
                        seleccionarArticulo(ultimoArticuloUP);
                    });
                }

                if (inputCant) {
                    inputCant.addEventListener('input', () => {
                        if (articuloSeleccionado) {
                            const cantVal = parseFloat(inputCant.value) || 0;
                            divKilos.textContent = `Equivalente en kilos de entrada: ${(cantVal * (articuloSeleccionado.kilos_unidad || 1)).toFixed(2)} kg`;
                        }
                    });
                }
            },
            preConfirm: () => {
                if (!articuloSeleccionado || !articuloSeleccionado.numero) {
                    Swal.showValidationMessage('Debe escanear o seleccionar el artículo que se lleva a tostar.');
                    return false;
                }
                const inputCant = document.getElementById('swal-input-cantidad-tostadero');
                const cant = parseFloat(inputCant?.value);
                if (!cant || isNaN(cant) || cant <= 0) {
                    Swal.showValidationMessage('Ingrese una cantidad válida mayor a 0.');
                    return false;
                }
                return {
                    articulo_numero: articuloSeleccionado.numero,
                    descripcion: articuloSeleccionado.descripcion,
                    codigo_barras: articuloSeleccionado.codigo_barras,
                    cantidad: cant
                };
            }
        }).then((result) => {
            if (result.isConfirmed && result.value) {
                resolve(result.value);
            } else {
                resolve(null);
            }
        });
    });
}

/**
 * Escapa texto plano para insertarlo de forma segura dentro de HTML.
 */
function escaparHtmlPreparado(valor) {
    return String(valor ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

/**
 * Restaura el estado visual habilitado del botón "Carro listo para producir".
 */
function restaurarBotonPreparado(btnCarroPreparado) {
    if (!btnCarroPreparado) return;
    btnCarroPreparado.disabled = false;
    btnCarroPreparado.classList.remove('procesando');
    btnCarroPreparado.textContent = 'Carro listo para producir';
}

/**
 * Extrae el texto numérico directo de una celda sin arrastrar badges/botones hijos.
 */
function extraerValorDirectoCelda(celda) {
    if (!celda) return '';
    return Array.from(celda.childNodes)
        .filter(n => n.nodeType === 3)
        .map(n => n.textContent.trim())
        .filter(Boolean)
        .join(' ');
}

/**
 * Inspecciona el DOM del carro y recolecta ingredientes/insumos/mixes en rojo
 * y cualquier condición que indique que el carro aún no está listo para producir.
 */
function recolectarPendientesPreparacionCarro(esExterno, lineaNegocio, cantArticulosBackend = null) {
    const pendientes = [];
    let primerElementoFaltante = null;
    const registrarPrimerElemento = (el) => {
        if (!primerElementoFaltante && el) primerElementoFaltante = el;
    };

    const listaArticulos = document.getElementById('lista-articulos');
    const articulosDOM = listaArticulos ? listaArticulos.querySelectorAll('.articulo-container') : [];
    const carroVacio = cantArticulosBackend === 0 || (cantArticulosBackend === null && listaArticulos && articulosDOM.length === 0);
    if (carroVacio) {
        registrarPrimerElemento(listaArticulos);
        pendientes.push({
            categoria: 'Carro sin artículos',
            nombre: 'No hay artículos cargados en el carro',
            detalle: 'El carro todavía no tiene artículos agregados'
        });
    }

    document.querySelectorAll('#lista-articulos .toggle-ingredientes.sin-receta').forEach(btn => {
        const cont = btn.closest('.articulo-container');
        registrarPrimerElemento(cont || btn);
        const codigo = cont?.querySelector('.articulo-codigo')?.textContent?.trim() || '';
        const desc = cont?.querySelector('.articulo-descripcion')?.textContent?.trim() || 'Artículo';
        pendientes.push({
            categoria: 'Sin receta configurada',
            nombre: codigo ? `${codigo} — ${desc}` : desc,
            detalle: 'Falta crear/vincular su receta (botón "Ver" en rojo)'
        });
    });

    document.querySelectorAll('#resumen-ingredientes tr.stock-faltante').forEach(tr => {
        registrarPrimerElemento(tr);
        const celdas = tr.querySelectorAll('td');
        const nombre = celdas[0]?.textContent?.trim() || 'Ingrediente';
        const requerido = celdas[1]?.textContent?.trim() || '';
        const stockActual = extraerValorDirectoCelda(celdas[2]) || '0.00';
        const cajasTexto = celdas[2]?.querySelector('.cajas-cerradas-badge span')?.textContent?.trim() || '';
        const estadoLimpio = (celdas[3]?.textContent || '').replace(/[❌⚠️]/g, '').trim();
        const unidad = celdas[4]?.textContent?.trim() || '';
        const detalleStock = requerido
            ? `${estadoLimpio || 'Stock insuficiente'} (Requerido: ${requerido} ${unidad} · En stock: ${stockActual} ${unidad})`
            : (estadoLimpio || 'Stock insuficiente');
        pendientes.push({
            categoria: 'Ingrediente / Insumo en rojo',
            nombre,
            detalle: cajasTexto ? `${detalleStock} — tenés ${cajasTexto} disponibles para ingresar` : detalleStock
        });
    });

    const seccionMixes = document.getElementById('resumen-mixes');
    if (esExterno && seccionMixes && getComputedStyle(seccionMixes).display !== 'none') {
        seccionMixes.querySelectorAll('tr.stock-faltante').forEach(tr => {
            registrarPrimerElemento(tr);
            const celdas = tr.querySelectorAll('td');
            const nombre = celdas[0]?.textContent?.trim() || 'Mix compuesto';
            const reqTxt = celdas[1]?.textContent?.trim() || '0';
            const unidad = celdas[2]?.textContent?.trim() || '';
            const stockTxt = celdas[3]?.textContent?.trim() || '0';
            const diff = Math.max(0, (parseFloat(reqTxt) || 0) - (parseFloat(stockTxt) || 0));
            pendientes.push({
                categoria: 'Mix en rojo',
                nombre,
                detalle: `Faltan ${diff.toFixed(2)} ${unidad} (Requerido: ${reqTxt} ${unidad} · En stock: ${stockTxt} ${unidad})`
            });
        });
    }

    const seccionArticulosUp = document.getElementById('resumen-articulos');
    if (esExterno && seccionArticulosUp && getComputedStyle(seccionArticulosUp).display !== 'none') {
        seccionArticulosUp.querySelectorAll('tr.stock-faltante').forEach(tr => {
            registrarPrimerElemento(tr);
            const celdas = tr.querySelectorAll('td');
            const codigo = celdas[0]?.textContent?.trim() || '';
            const desc = celdas[1]?.textContent?.trim() || 'Insumo UP';
            const estadoLimpio = (celdas[5]?.textContent || '').replace(/[❌⚠️]/g, '').trim() || 'Stock insuficiente';
            pendientes.push({
                categoria: 'Insumo Receta UP en rojo',
                nombre: codigo ? `${codigo} — ${desc}` : desc,
                detalle: estadoLimpio
            });
        });
    }

    if (esExterno) {
        document.querySelectorAll('#resumen-ingredientes .card-stock-personal').forEach(card => {
            const esFaltanteConsumo = card.classList.contains('stock-personal-faltante');
            const sinStockEnCero = carroVacio && card.dataset?.sinStockActual === 'true';
            if (!esFaltanteConsumo && !sinStockEnCero) return;

            registrarPrimerElemento(card);
            const nombre = card.dataset?.nombre || 'Ingrediente personal';
            const consumo = card.dataset?.consumo || '0';
            const disponible = card.dataset?.disponible || '0';
            const faltante = card.dataset?.faltante || '0';
            const unidad = card.dataset?.unidad || 'kg';
            const detalle = esFaltanteConsumo
                ? `Faltan ${faltante} ${unidad} (Requerido: ${consumo} ${unidad} · Disponible: ${disponible} ${unidad})`
                : `Sin stock personal disponible en domicilio (Disponible: ${disponible} ${unidad})`;
            pendientes.push({
                categoria: 'Stock Personal en Domicilio',
                nombre,
                detalle
            });
        });
    }

    if (esExterno && Number(lineaNegocio) !== 4) {
        document.querySelectorAll('#lista-articulos .articulo-vinculado-banner .btn-vincular-articulo').forEach(btn => {
            registrarPrimerElemento(btn.closest('.articulo-vinculado-banner') || btn);
            const codigo = btn.dataset?.articulo || 'Artículo';
            pendientes.push({
                categoria: 'Artículo Puente pendiente',
                nombre: codigo,
                detalle: 'Falta vincular su Artículo Puente (AP)'
            });
        });
    }

    return { pendientes, primerElementoFaltante };
}

/**
 * Muestra un modal de confirmación "¿Estás seguro?" detallando lo que falta cuando
 * el carro tiene ingredientes en rojo o configuraciones pendientes.
 * Devuelve true solo si el operario decide continuar igual.
 */
async function confirmarPreparacionConFaltantes(pendientes, primerElementoFaltante) {
    if (!pendientes || pendientes.length === 0) return true;

    let seguirAdelante = false;
    if (typeof Swal !== 'undefined') {
        const itemsHtml = pendientes.map(p => `
            <li style="margin-bottom:6px;">
                <span style="display:inline-block;font-size:0.78em;font-weight:700;color:#991b1b;background:#fee2e2;padding:1px 6px;border-radius:4px;margin-right:4px;">${escaparHtmlPreparado(p.categoria)}</span>
                <strong>${escaparHtmlPreparado(p.nombre)}</strong>:
                <span style="color:#b91c1c;font-weight:600;">${escaparHtmlPreparado(p.detalle)}</span>
            </li>
        `).join('');

        const warnRes = await Swal.fire({
            title: '⚠️ ¿Estás seguro?',
            html: `
                <div style="text-align:left;font-size:0.94em;line-height:1.45;">
                    <p style="margin-bottom:8px;">El carro <strong>todavía no está listo para producir</strong> porque figuran pendientes los siguientes puntos:</p>
                    <ul style="background:#fef2f2;border:1px solid #fecaca;border-radius:6px;padding:10px 14px 10px 24px;margin-bottom:10px;max-height:240px;overflow-y:auto;">
                        ${itemsHtml}
                    </ul>
                    <p style="margin:0;color:#475569;font-size:0.9em;">Podés volver para revisar y cargar lo que falta (por ejemplo con <strong>Ingreso manual</strong>), o elegir <strong>Seguir adelante igual</strong> si querés iniciar la producción con este desajuste.</p>
                </div>
            `,
            icon: 'warning',
            showCancelButton: true,
            confirmButtonText: '✅ Seguir adelante igual',
            cancelButtonText: '🔍 Revisar qué falta',
            confirmButtonColor: '#d97706',
            cancelButtonColor: '#2563eb',
            reverseButtons: true,
            focusCancel: true
        });
        seguirAdelante = !!warnRes.isConfirmed;
    } else {
        const resumenTexto = pendientes.map(p => `• [${p.categoria}] ${p.nombre}: ${p.detalle}`).join('\n');
        seguirAdelante = window.confirm(
            `⚠️ ¿Estás seguro? El carro aún no está listo para producir:\n\n${resumenTexto}\n\nAceptar = Seguir adelante igual\nCancelar = Revisar qué falta`
        );
    }

    if (!seguirAdelante && primerElementoFaltante) {
        try {
            // Si la tabla faltante está colapsada en el panel, expandirla antes de scrollear
            const seccionColapsada = primerElementoFaltante.closest('.seccion-resumen.collapsed');
            if (seccionColapsada) {
                seccionColapsada.classList.remove('collapsed');
            }
            primerElementoFaltante.scrollIntoView({ behavior: 'smooth', block: 'center' });
        } catch (_) {}
    }

    return seguirAdelante;
}

// Función para marcar un carro como preparado
export async function marcarCarroPreparado(carroIdParam) {
    const carroId = carroIdParam || document.getElementById('workspace-container')?.dataset?.carroId || sessionStorage.getItem('carroActivo');

    if (!carroId || carroId === 'null' || carroId === 'undefined') {
        console.error('No hay carro seleccionado (Dual-State)');
        return false;
    }

    const btnCarroPreparado = document.getElementById('carro-preparado');
    if (!btnCarroPreparado) return false;

    try {
        // Deshabilitar el botón y mostrar estado de procesamiento
        btnCarroPreparado.disabled = true;
        btnCarroPreparado.classList.add('procesando');
        btnCarroPreparado.textContent = 'Procesando...';

        const colaboradorData = localStorage.getItem('colaboradorActivo');
        const colaborador = colaboradorData ? JSON.parse(colaboradorData) : null;

        if (!colaborador || !colaborador.id) {
            throw new Error('No se encontró información del colaborador activo');
        }

        // Consultar estado y línea de negocio sin dejar que un error de red saltee la validación local de faltantes
        let esExterno = false;
        let lineaNegocio = 4;
        let articuloLlevadoPayload = null;
        try {
            const estadoRes = await fetch(`/api/produccion/carro/${carroId}/estado`);
            if (estadoRes.ok) {
                const estadoCarro = await estadoRes.json();
                esExterno = estadoCarro.tipo_carro === 'externa';
                lineaNegocio = Number(estadoCarro.linea_negocio || 4);
            }
        } catch (errCheck) {
            console.warn('Aviso al verificar línea de negocio del carro:', errCheck);
        }

        // ⛔ BLOQUEO ESTRICTO: Prohibido preparar carros vacíos (0 filas en carros_articulos)
        let cantArticulosBackend = null;
        try {
            const artCheckRes = await fetch(`/api/produccion/carro/${carroId}/articulos?usuarioId=${colaborador.id}`);
            if (artCheckRes.ok) {
                const listaArts = await artCheckRes.json();
                if (Array.isArray(listaArts)) {
                    cantArticulosBackend = listaArts.length;
                }
            }
        } catch (_) {}

        const articulosEnDom = document.querySelectorAll('#lista-articulos .articulo-container').length;
        if (cantArticulosBackend === 0 || (cantArticulosBackend === null && articulosEnDom === 0)) {
            if (typeof Swal !== 'undefined') {
                await Swal.fire({
                    icon: 'warning',
                    title: '⛔ Carro vacío',
                    text: 'No podés marcar como "Carro listo para producir" un carro sin artículos. Agregá al menos un artículo primero.',
                    confirmButtonText: 'Entendido',
                    confirmButtonColor: '#d97706'
                });
            } else {
                alert('No podés preparar un carro vacío. Agregá al menos un artículo primero.');
            }
            restaurarBotonPreparado(btnCarroPreparado);
            return false;
        }

        if (!esExterno) {
            const seccionMixesEl = document.getElementById('resumen-mixes');
            if (seccionMixesEl) seccionMixesEl.style.display = 'none';
        }
        if (typeof window.asegurarResumenIngredientesActualizado === 'function') {
            await window.asegurarResumenIngredientesActualizado();
        }

        const { pendientes, primerElementoFaltante } = recolectarPendientesPreparacionCarro(esExterno, lineaNegocio, cantArticulosBackend);
        const yaAvisoStockPersonal = pendientes.some(p => p.categoria === 'Stock Personal en Domicilio');

        // Modal unificado NO restrictivo (misma lógica en carros internos y externos con artículos):
        // muestra todos los avisos pendientes (stock personal en domicilio, insumos en rojo, mixes, etc.)
        // y permite elegir "✅ Seguir adelante igual" para avanzar sin trabas.
        const confirmarPendientes = await confirmarPreparacionConFaltantes(pendientes, primerElementoFaltante);
        if (!confirmarPendientes) {
            restaurarBotonPreparado(btnCarroPreparado);
            return false;
        }

        if (esExterno && lineaNegocio === 4) {
            try {
                const seleccion = await solicitarArticuloLlevadoTostadero(carroId, colaborador.id);
                if (!seleccion) {
                    // Usuario canceló el modal: restaurar botón y abortar sin error
                    restaurarBotonPreparado(btnCarroPreparado);
                    return false;
                }
                articuloLlevadoPayload = seleccion;
            } catch (errTostadero) {
                console.warn('Aviso al solicitar artículo llevado a tostadero:', errTostadero);
            }
        }

        const bodyPayload = {
            usuarioId: colaborador.id
        };
        if (articuloLlevadoPayload) {
            bodyPayload.articulo_llevado = articuloLlevadoPayload;
        }

        const response = await fetch(`/api/produccion/carro/${carroId}/preparado`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json'
            },
            body: JSON.stringify(bodyPayload)
        });

        if (!response.ok) {
            const errorData = await response.json().catch(() => ({}));
            throw new Error(errorData.error || `Error HTTP ${response.status}`);
        }

        const prepData = await response.json().catch(() => ({}));
        if (typeof window.invalidarCacheCarro === 'function') {
            window.invalidarCacheCarro();
        }

        // Si el backend detectó faltante de stock personal que aún no figuraba en el modal previo, informar sin frenar
        if (!yaAvisoStockPersonal && Array.isArray(prepData.advertencias_stock_personal) && prepData.advertencias_stock_personal.length > 0) {
            const itemsAdvHtml = prepData.advertencias_stock_personal.map(a => `
                <li style="margin-bottom:6px;">
                    <strong>${escaparHtmlPreparado(a.nombre)}</strong>:
                    <span style="color:#b45309;font-weight:700;">Proyectado -${Number(a.faltante || 0).toFixed(2)} ${escaparHtmlPreparado(a.unidad || 'kg')} (En casa: ${Number(a.disponible || 0).toFixed(2)} · Comprometido total: ${Number(a.comprometido_total ?? a.requerido ?? 0).toFixed(2)})</span>
                </li>
            `).join('');
            if (typeof Swal !== 'undefined') {
                await Swal.fire({
                    icon: 'warning',
                    title: '⚠️ Falta Stock Personal en Domicilio',
                    html: `
                        <div style="text-align:left;font-size:0.94em;line-height:1.45;">
                            <p style="margin-bottom:8px;">El carro externo avanzó correctamente. Tené en cuenta los siguientes faltantes en el stock personal del colaborador:</p>
                            <ul style="background:#fffbeb;border:1px solid #fcd34d;border-radius:6px;padding:10px 14px 10px 24px;margin-bottom:10px;">
                                ${itemsAdvHtml}
                            </ul>
                        </div>
                    `,
                    confirmButtonText: 'Entendido',
                    confirmButtonColor: '#16a34a'
                });
            }
        }

        // Mostrar notificación de éxito
        mostrarNotificacion('Carro marcado como preparado exitosamente');

        // ⏱️ Sincronizar automáticamente el avance a Etapa 2 si la medición temporal estaba en preparación (Etapa 1)
        if (window.hudMedicion && window.hudMedicion.modoActivo && window.hudMedicion.etapaActual === 1) {
            console.log('⏱️ Sincronizando avance a Etapa 2 (Producción) desde marcarCarroPreparado...');
            try {
                await window.hudMedicion.avanzarEtapaBackend(2);
            } catch (errMed) {
                console.warn('Aviso al sincronizar avance a Etapa 2:', errMed);
            }
        }

        console.log('🔄 [PREPARADO] Iniciando actualización completa de la UI...');

        // 1. Renderizar primero #lista-articulos y los paneles de datos en paralelo
        await Promise.all([
            window.mostrarArticulosDelCarro ? window.mostrarArticulosDelCarro() : Promise.resolve(),
            window.actualizarEstadoCarro ? window.actualizarEstadoCarro() : Promise.resolve(),
            (async () => {
                if (window.obtenerResumenIngredientesCarro && window.mostrarResumenIngredientes) {
                    const ingredientes = await window.obtenerResumenIngredientesCarro(carroId, colaborador.id);
                    await window.mostrarResumenIngredientes(ingredientes);
                }
            })(),
            (async () => {
                if (window.obtenerResumenMixesCarro && window.mostrarResumenMixes) {
                    const mixes = await window.obtenerResumenMixesCarro(carroId, colaborador.id);
                    window.mostrarResumenMixes(mixes);
                }
            })(),
            (async () => {
                if (window.obtenerResumenArticulosCarro && window.mostrarResumenArticulos) {
                    const articulos = await window.obtenerResumenArticulosCarro(carroId, colaborador.id);
                    if (articulos && articulos.length > 0) {
                        window.mostrarResumenArticulos(articulos);
                        const seccionArticulos = document.getElementById('resumen-articulos');
                        if (seccionArticulos) {
                            seccionArticulos.style.display = 'block';
                        }
                    }
                }
            })(),
            window.actualizarInformeIngresosManuales ? window.actualizarInformeIngresosManuales() : Promise.resolve()
        ]);

        // 2. Recién con .articulo-container pintado en DOM, activar modo secundario (Artículo Puente), kilos producidos y Modo Dual
        await actualizarVisibilidadBotones();

        console.log('✅ [PREPARADO] Actualización completa de UI finalizada');
        return true;

    } catch (error) {
        console.error('Error al marcar carro como preparado:', error);
        btnCarroPreparado.disabled = false;
        btnCarroPreparado.classList.remove('procesando');
        btnCarroPreparado.textContent = 'Carro listo para producir';
        mostrarNotificacion(`Error: ${error.message}`, true);
        return false;
    }
}

// Función para revertir la preparación de un carro
export async function revertirCarroPreparado(carroIdParam) {
    const carroId = carroIdParam || document.getElementById('workspace-container')?.dataset?.carroId || sessionStorage.getItem('carroActivo');

    if (!carroId || carroId === 'null' || carroId === 'undefined') {
        console.error('No hay carro seleccionado (Dual-State)');
        return;
    }

    // Confirmación del usuario
    if (!confirm('¿Estás seguro de que deseas revertir este carro a estado de edición?\n\nLos insumos descontados serán devueltos temporalmente al inventario.')) {
        return;
    }

    const btnRevertir = document.getElementById('revertir-preparado');
    if (btnRevertir) {
        btnRevertir.disabled = true;
        btnRevertir.classList.add('procesando');
        btnRevertir.textContent = 'Revirtiendo...';
    }

    try {
        const colaboradorData = localStorage.getItem('colaboradorActivo');
        const colaborador = colaboradorData ? JSON.parse(colaboradorData) : null;

        if (!colaborador) {
            throw new Error('No hay colaborador activo');
        }

        const response = await fetch(`/api/produccion/carro/${carroId}/revertir-preparado`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({
                usuarioId: colaborador.id
            })
        });

        if (!response.ok) {
            const errorData = await response.json().catch(() => ({}));
            throw new Error(errorData.error || `Error HTTP ${response.status}`);
        }

        if (typeof window.invalidarCacheCarro === 'function') {
            window.invalidarCacheCarro();
        }

        mostrarNotificacion('Preparación revertida exitosamente. El carro vuelve a estar en edición.', false);

        // 1. Actualizar primero #lista-articulos y paneles de datos en paralelo
        await Promise.all([
            window.mostrarArticulosDelCarro ? window.mostrarArticulosDelCarro() : Promise.resolve(),
            window.actualizarEstadoCarro ? window.actualizarEstadoCarro() : Promise.resolve(),
            (async () => {
                if (window.obtenerResumenIngredientesCarro && window.mostrarResumenIngredientes) {
                    const ingredientes = await window.obtenerResumenIngredientesCarro(carroId, colaborador.id);
                    await window.mostrarResumenIngredientes(ingredientes);
                }
            })(),
            (async () => {
                if (window.obtenerResumenMixesCarro && window.mostrarResumenMixes) {
                    const mixes = await window.obtenerResumenMixesCarro(carroId, colaborador.id);
                    window.mostrarResumenMixes(mixes);
                }
            })(),
            (async () => {
                if (window.obtenerResumenArticulosCarro && window.mostrarResumenArticulos) {
                    const articulos = await window.obtenerResumenArticulosCarro(carroId, colaborador.id);
                    if (articulos && articulos.length > 0) {
                        window.mostrarResumenArticulos(articulos);
                        const seccionArticulos = document.getElementById('resumen-articulos');
                        if (seccionArticulos) {
                            seccionArticulos.style.display = 'block';
                        }
                    }
                }
            })(),
            window.actualizarInformeIngresosManuales ? window.actualizarInformeIngresosManuales() : Promise.resolve()
        ]);

        // 2. Actualizar visibilidad de botones y limpiar paneles de estado preparado
        await actualizarVisibilidadBotones();

        // Disparar evento personalizado para suscriptores adicionales
        const event = new CustomEvent('carroEstadoCambiado', { detail: { carroId } });
        document.dispatchEvent(event);

    } catch (error) {
        console.error('Error al revertir la preparación del carro:', error);
        mostrarNotificacion(`Error: ${error.message}`, true);
    } finally {
        if (btnRevertir) {
            btnRevertir.disabled = false;
            btnRevertir.classList.remove('procesando');
            btnRevertir.innerHTML = '<i class="fas fa-undo"></i>';
        }
    }
}

// Función para finalizar la producción de un carro
export async function finalizarProduccion(carroIdParam) {
    const carroId = carroIdParam || document.getElementById('workspace-container')?.dataset?.carroId || sessionStorage.getItem('carroActivo');

    if (!carroId || carroId === 'null' || carroId === 'undefined') {
        console.error('No hay carro seleccionado (Dual-State)');
        return;
    }

    const btnFinalizarProduccion = document.getElementById('finalizar-produccion');
    if (!btnFinalizarProduccion) return;

    try {
        // Deshabilitar el botón y mostrar estado de procesamiento
        btnFinalizarProduccion.disabled = true;
        btnFinalizarProduccion.classList.add('procesando');
        btnFinalizarProduccion.textContent = 'Procesando...';

        const colaboradorData = localStorage.getItem('colaboradorActivo');
        const colaborador = colaboradorData ? JSON.parse(colaboradorData) : null;

        if (!colaborador || !colaborador.id) {
            throw new Error('No se encontró información del colaborador activo');
        }

        // 🔍 OBTENER TIPO DE CARRO ANTES DE VALIDAR KILOS PRODUCIDOS
        console.log('🔍 Obteniendo tipo de carro antes de validar kilos producidos...');
        const estadoResponse = await fetch(`/api/produccion/carro/${carroId}/estado`);

        if (!estadoResponse.ok) {
            throw new Error('No se pudo obtener el estado del carro');
        }

        const estadoCarro = await estadoResponse.json();
        const tipoCarro = estadoCarro.tipo_carro || 'interna';

        console.log(`🔍 Tipo de carro detectado: ${tipoCarro}`);

        // Obtener kilos producidos del input (SOLO para carros externos)
        let kilosProducidos = null;
        const kilosProducidosInput = document.getElementById('kilos-producidos');

        console.log('🔍 Estado del input kilos-producidos:', {
            existe: !!kilosProducidosInput,
            display: kilosProducidosInput?.style.display,
            valor: kilosProducidosInput?.value,
            tipoCarro: tipoCarro
        });

        // ✅ VALIDACIÓN CORREGIDA: Solo validar si es carro externo
        if (tipoCarro === 'externa') {
            console.log('🚚 Carro externo: validando kilos producidos...');

            if (kilosProducidosInput && kilosProducidosInput.style.display !== 'none') {
                const kilosProducidosStr = kilosProducidosInput.value.replace(',', '.');
                kilosProducidos = parseFloat(kilosProducidosStr);

                if (isNaN(kilosProducidos) || kilosProducidos <= 0) {
                    throw new Error('Debe ingresar un valor numérico válido para kilos producidos mayor a cero.');
                }

                console.log(`✅ Kilos producidos validados: ${kilosProducidos}`);
            } else {
                throw new Error('Para carros de producción externa es obligatorio ingresar los kilos producidos.');
            }
        } else {
            console.log('🏭 Carro interno: saltando validación de kilos producidos');
            kilosProducidos = null; // Asegurar que sea null para carros internos
        }

        // 🌐 PRE-CÁLCULO Y CONFIRMACIÓN DE LIQUIDACIÓN PARA CARRO EXTERNO
        let totalCrudoVal = null;
        if (tipoCarro === 'externa') {
            let relacion = null;
            let tarifa = null;
            let creditoCalculado = 0;
            
            // Leer y verificar valores reales de entrada cruda (priorizando movimientos reales vía articulos-resumen)
            let txtCrudo = document.getElementById('total-crudo')?.textContent || '0.00 kg';
            let txtDiferencia = document.getElementById('diferencia-peso')?.textContent || '0.00 kg';
            let txtPorcentaje = document.getElementById('porcentaje-reduccion')?.textContent || '0.00%';
            totalCrudoVal = parseFloat(txtCrudo.replace(',', '.').replace(' kg', '')) || 0;

            const ldnMeta = window.carroActivoMetadata || {};
            const ldnNum = Number(estadoCarro.linea_negocio || ldnMeta.linea_negocio || 4);

            try {
                const [resResumen, resIngBase] = await Promise.all([
                    fetch(`/api/produccion/carro/${carroId}/articulos-resumen?usuarioId=${colaborador.id}`).catch(() => null),
                    (ldnNum === 6 || ldnNum === 5)
                        ? fetch(`/api/produccion/carro/${carroId}/ingredientes?usuarioId=${colaborador.id}`).catch(() => null)
                        : Promise.resolve(null)
                ]);

                let pesoRealInsumos = 0;
                if (resResumen && resResumen.ok) {
                    const insumosReales = await resResumen.json();
                    pesoRealInsumos = (insumosReales || []).reduce((acc, ins) => {
                        const kTot = parseFloat(ins.kilos_totales) || (parseFloat(ins.cantidad_total || 0) * (parseFloat(ins.kilos_unidad) || 1));
                        return acc + kTot;
                    }, 0);
                }

                let pesoIngPreHorno = 0;
                if (resIngBase && resIngBase.ok) {
                    const ingLista = await resIngBase.json();
                    pesoIngPreHorno = (ingLista || [])
                        .filter(i => !i.es_de_articulo_vinculado)
                        .reduce((acc, i) => acc + (parseFloat(i.cantidad) || 0), 0);
                }

                if (ldnNum === 4 && pesoRealInsumos > 0) {
                    totalCrudoVal = Number(pesoRealInsumos.toFixed(4));
                    txtCrudo = `${totalCrudoVal.toFixed(2)} kg`;
                } else if ((ldnNum === 6 || ldnNum === 5) && (pesoRealInsumos + pesoIngPreHorno) > 0) {
                    totalCrudoVal = Number((pesoRealInsumos + pesoIngPreHorno).toFixed(4));
                    txtCrudo = `${totalCrudoVal.toFixed(2)} kg`;
                }
            } catch (errResCrudo) {
                console.warn('Aviso al revalidar entrada cruda antes de asentar:', errResCrudo);
            }

            const diffReal = totalCrudoVal > 0 ? (kilosProducidos - totalCrudoVal) : 0;
            const mermaPctReal = totalCrudoVal > 0 ? (((totalCrudoVal - kilosProducidos) / totalCrudoVal) * 100) : 0;
            if (totalCrudoVal > 0) {
                txtDiferencia = `${diffReal > 0 ? '+' : ''}${diffReal.toFixed(2)} kg`;
                txtPorcentaje = `${mermaPctReal.toFixed(2)}%`;
            }

            // ⛔ BLOQUEO ANTI-TIPEO / ERROR DE COMA EN LÍNEA 4 (TOSTADEROS): kilos_producidos > kilos_entrada
            if (ldnNum === 4 && totalCrudoVal > 0 && kilosProducidos > totalCrudoVal + 0.0001) {
                let sugerenciaKg = null;
                if ((kilosProducidos / 10) <= totalCrudoVal && (kilosProducidos / 10) > 0) {
                    sugerenciaKg = (kilosProducidos / 10).toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
                } else if ((kilosProducidos / 100) <= totalCrudoVal && (kilosProducidos / 100) > 0) {
                    sugerenciaKg = (kilosProducidos / 100).toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
                }

                await Swal.fire({
                    icon: 'error',
                    title: '⛔ Asiento bloqueado — Posible error de coma',
                    html: `
                        <div style="text-align:left;font-size:0.95em;line-height:1.5;color:#1e293b;">
                            <p style="margin-bottom:8px;">En <b>Tostadero (Línea 4)</b> los kilos producidos no pueden superar los kilos crudos retirados del depósito:</p>
                            <div style="background:#fef2f2;border:1.5px solid #ef4444;border-radius:8px;padding:10px 12px;margin-bottom:10px;">
                                <div>📦 <b>Entrada cruda retirada:</b> ${totalCrudoVal.toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} kg</div>
                                <div style="color:#b91c1c;margin-top:3px;">⚠️ <b>Valor ingresado:</b> ${kilosProducidos.toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} kg (merma negativa ${mermaPctReal.toFixed(2)}%)</div>
                            </div>
                            <p style="margin:0;color:#475569;font-size:0.9em;">
                                Revisá la coma decimal en el campo de kilos producidos${sugerenciaKg ? ` (por ejemplo: <b>${sugerenciaKg} kg</b>)` : ''} y volvé a asentar.
                            </p>
                        </div>
                    `,
                    confirmButtonText: '✏️ Corregir kilos producidos',
                    confirmButtonColor: '#dc2626'
                });

                btnFinalizarProduccion.disabled = false;
                btnFinalizarProduccion.classList.remove('procesando');
                btnFinalizarProduccion.textContent = 'Asentar producción';
                if (kilosProducidosInput) {
                    kilosProducidosInput.focus();
                    kilosProducidosInput.select();
                }
                return;
            }

            // ⛔ BLOQUEO ANTI-TIPEO EN LÍNEA 5 (BARRITAS): prohibido asentar si kilos_producidos supera Masa_Entrada (ej. tipear "96" en kg en vez de unidades)
            if (ldnNum === 5 && totalCrudoVal > 0 && kilosProducidos > totalCrudoVal + 0.0001) {
                const sugBarritas = kilosProducidos >= 10 ? Math.round(kilosProducidos) : 96;
                const sugKgFmt = (sugBarritas * 0.05).toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

                await Swal.fire({
                    icon: 'error',
                    title: '⛔ Asiento bloqueado — Supera Masa de Entrada',
                    html: `
                        <div style="text-align:left;font-size:0.95em;line-height:1.5;color:#1e293b;">
                            <p style="margin-bottom:8px;">En <b>Barritas (Línea 5)</b> el peso producido no puede superar la <b>Masa de Entrada</b> del carro:</p>
                            <div style="background:#fef2f2;border:1.5px solid #ef4444;border-radius:8px;padding:10px 12px;margin-bottom:10px;">
                                <div>🍫 <b>Masa de Entrada en cocción:</b> ${totalCrudoVal.toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} kg</div>
                                <div style="color:#b91c1c;margin-top:3px;">⚠️ <b>Valor tipeado en kilos:</b> ${kilosProducidos.toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} kg</div>
                            </div>
                            <p style="margin:0;color:#475569;font-size:0.9em;">
                                ¿Tipeaste la cantidad de barritas en el casillero de kilos? Ingresá las unidades en <b>Cantidad de Barritas Producidas</b> (por ejemplo: <b>${sugBarritas} barritas = ${sugKgFmt} kg</b>).
                            </p>
                        </div>
                    `,
                    confirmButtonText: '✏️ Corregir en Cantidad de Barritas',
                    confirmButtonColor: '#dc2626'
                });

                btnFinalizarProduccion.disabled = false;
                btnFinalizarProduccion.classList.remove('procesando');
                btnFinalizarProduccion.textContent = 'Asentar producción';
                const unInp = document.getElementById('unidades-producidas');
                if (unInp) {
                    unInp.focus();
                    unInp.select();
                } else if (kilosProducidosInput) {
                    kilosProducidosInput.focus();
                    kilosProducidosInput.select();
                }
                return;
            }

            // En Línea 5 normalizar siempre unidades enteras y kilos equivalentes exactos (unidades * 0.05 kg)
            let unidadesBarritasL5 = null;
            let tandasUpL5 = 1;
            if (ldnNum === 5) {
                const unInpL5 = document.getElementById('unidades-producidas');
                unidadesBarritasL5 = (unInpL5 && !isNaN(parseFloat(unInpL5.value)) && parseFloat(unInpL5.value) > 0)
                    ? Math.round(parseFloat(unInpL5.value))
                    : Math.round(kilosProducidos / 0.05);
                if (unInpL5) unInpL5.value = String(unidadesBarritasL5);
                kilosProducidos = Number((unidadesBarritasL5 * 0.05).toFixed(2));
                if (kilosProducidosInput) kilosProducidosInput.value = kilosProducidos.toFixed(2);
                tandasUpL5 = Math.max(1, Math.round((totalCrudoVal || 5.39) / 5.39));
            }

            const diffRealAjustado = totalCrudoVal > 0 ? (kilosProducidos - totalCrudoVal) : 0;
            const mermaPctRealAjustada = totalCrudoVal > 0 ? (((totalCrudoVal - kilosProducidos) / totalCrudoVal) * 100) : 0;
            if (ldnNum === 5 && totalCrudoVal > 0) {
                txtDiferencia = `${diffRealAjustado > 0 ? '+' : ''}${diffRealAjustado.toFixed(2)} kg`;
                txtPorcentaje = `${mermaPctRealAjustada.toFixed(2)}%`;
            }

            // ⛔ GUARDIA DE HORNO EN LÍNEA 6 (GRANOLAS): bloquear si se tipea Masa_Final (> Masa_Pre_Horno) en vez de salida de horno
            if (ldnNum === 6 && totalCrudoVal > 0 && kilosProducidos > totalCrudoVal + 0.0001) {
                await Swal.fire({
                    icon: 'error',
                    title: '⛔ Asiento bloqueado — Peso supera Masa Pre-Horno',
                    html: `
                        <div style="text-align:left;font-size:0.95em;line-height:1.5;color:#1e293b;">
                            <p style="margin-bottom:8px;">En <b>Granolas (Línea 6)</b> debés ingresar únicamente los <b>kilos salidos del horno (sin coco ni pasas)</b>:</p>
                            <div style="background:#fef2f2;border:1.5px solid #ef4444;border-radius:8px;padding:10px 12px;margin-bottom:10px;">
                                <div>🥣 <b>Masa Pre-Horno ingresada a cocción:</b> ${totalCrudoVal.toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} kg</div>
                                <div style="color:#b91c1c;margin-top:3px;">⚠️ <b>Valor tipeado en horno:</b> ${kilosProducidos.toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} kg (supera la Masa Pre-Horno)</div>
                            </div>
                            <p style="margin:0;color:#475569;font-size:0.9em;">
                                No incluyas el Coco en Escamas ni las Pasas/Arándanos en este campo: el sistema los calcula y suma automáticamente (+0,125 kg/kg cada uno) para conformar la Masa Final.
                            </p>
                        </div>
                    `,
                    confirmButtonText: '✏️ Ingresar solo kilos salidos de horno',
                    confirmButtonColor: '#dc2626'
                });

                btnFinalizarProduccion.disabled = false;
                btnFinalizarProduccion.classList.remove('procesando');
                btnFinalizarProduccion.textContent = 'Asentar producción';
                if (kilosProducidosInput) {
                    kilosProducidosInput.focus();
                    kilosProducidosInput.select();
                }
                return;
            }

            const requiereDobleConfirmacionMermaL4 = (
                ldnNum === 4 &&
                totalCrudoVal > 0 &&
                (mermaPctReal > 15 || Math.abs(mermaPctReal) < 0.001)
            );
            const unidadesPorTandaL5 = (ldnNum === 5 && unidadesBarritasL5 !== null) ? (unidadesBarritasL5 / tandasUpL5) : 96;
            const requiereDobleConfirmacionMermaL5 = (
                ldnNum === 5 &&
                unidadesBarritasL5 !== null &&
                (unidadesPorTandaL5 < 80 || unidadesPorTandaL5 > 108)
            );
            const requiereDobleConfirmacionMermaL6 = (
                ldnNum === 6 &&
                totalCrudoVal > 0 &&
                (mermaPctReal < 5 || mermaPctReal > 25)
            );
            const requiereDobleConfirmacionMerma = requiereDobleConfirmacionMermaL4 || requiereDobleConfirmacionMermaL5 || requiereDobleConfirmacionMermaL6;

            // Calcular suma de ingredientes vinculados post-horno con el MISMO redondeo de 2 decimales por insumo que usa finalizarProduccion.js
            let sumaVinculadosVal = 0;
            const filasVinculadas = document.querySelectorAll('.ingrediente-vinculado');
            if (filasVinculadas.length > 0) {
                filasVinculadas.forEach(fila => {
                    if (fila.dataset.esPostCoccion === 'true') {
                        const baseKilo = parseFloat(fila.dataset.baseKilo) || 0;
                        const cantRed2 = Number((baseKilo * kilosProducidos).toFixed(2));
                        sumaVinculadosVal = Number((sumaVinculadosVal + cantRed2).toFixed(2));
                    }
                });
            } else if (ldnNum === 6) {
                try {
                    const resVincFallback = await fetch(`/api/produccion/carro/${carroId}/ingredientes-vinculados?usuarioId=${colaborador.id}`);
                    if (resVincFallback.ok) {
                        const vincData = await resVincFallback.json();
                        (vincData || []).forEach(v => {
                            if (v.es_post_coccion) {
                                const baseKilo = parseFloat(v.cantidad_base_por_kilo) || parseFloat(v.cantidad) || 0;
                                const cantRed2 = Number((baseKilo * kilosProducidos).toFixed(2));
                                sumaVinculadosVal = Number((sumaVinculadosVal + cantRed2).toFixed(2));
                            }
                        });
                    }
                } catch (_) {}
            }
            sumaVinculadosVal = Number(sumaVinculadosVal.toFixed(2));
            
            try {
                // 1. Consultar relaciones de artículos del carro para saber el SKU de salida
                const relRes = await fetch(`/api/produccion/carro/${carroId}/relaciones-articulos?usuarioId=${colaborador.id}`);
                if (relRes.ok) {
                    const rels = await relRes.json();
                    if (rels && rels.length > 0) {
                        relacion = rels[0];
                    }
                }
                
                // 2. Si hay relación, buscar tarifa de rendimiento activa (mismo origen primero, fallback puerto 3005)
                if (relacion && relacion.articulo_kilo_codigo) {
                    const skuEncoded = encodeURIComponent(relacion.articulo_kilo_codigo);
                    let tarRes = await fetch(`/api/produccion/colaboradores/tarifa-rendimiento?colaborador_id=${colaborador.id}&sku=${skuEncoded}`).catch(() => null);
                    if (!tarRes || !tarRes.ok) {
                        const host = window.location.hostname || 'localhost';
                        tarRes = await fetch(`http://${host}:3005/api/logistica/bunker/colaboradores/tarifa-rendimiento?colaborador_id=${colaborador.id}&sku=${skuEncoded}`).catch(() => null);
                    }
                    if (tarRes && tarRes.ok) {
                        const tarData = await tarRes.json();
                        if (tarData && tarData.success && tarData.data) {
                            tarifa = tarData.data;
                        }
                    }
                }
            } catch (err) {
                console.warn('No se pudo pre-consultar tarifas para confirmación:', err);
            }
            
            let htmlConfirm = '';
            let confirmBtnColor = requiereDobleConfirmacionMerma ? '#d97706' : '#10b981';
            let iconType = requiereDobleConfirmacionMerma ? 'warning' : 'question';

            const ldnNombre = ldnMeta.nombre_linea_negocio || `Línea de Negocio ${ldnNum}`;
            const ldnIcono = ldnMeta.icono_linea_negocio || (ldnNum === 4 ? '🔥' : ldnNum === 5 ? '🍫' : '🥣');
            const ldnSubtitulo = ldnMeta.subtitulo_linea_negocio || (ldnNum === 4 ? 'Tostadero (UP Externa Simple)' : ldnNum === 5 ? 'Barritas (Mezcla Interna + UP Externa)' : 'Granolas (Doble Mezcla / UP Externa)');

            const textoDetalleMermaAtipica = ldnNum === 6
                ? `La merma de cocción calculada (<b>${mermaPctReal.toFixed(2)}%</b> sobre ${totalCrudoVal.toFixed(2)} kg de Masa Pre-Horno) está fuera del rango habitual de horno en Granolas (<b>5% a 25%</b>).`
                : ldnNum === 5
                    ? `La cantidad declarada (<b>${unidadesBarritasL5} barritas = ${kilosProducidos.toFixed(2)} kg</b>) cae fuera del rango habitual de planta (<b>${80 * tandasUpL5} a ${108 * tandasUpL5} barritas</b>).`
                    : (Math.abs(mermaPctReal) < 0.001
                        ? `Estás asentando <b>0,00% de merma</b> (${kilosProducidos.toFixed(2)} kg de salida sobre ${totalCrudoVal.toFixed(2)} kg crudos).`
                        : `La reducción calculada (<b>${mermaPctReal.toFixed(2)}%</b>) supera el umbral habitual de Tostadero (15%).`);

            const alertaMermaAtipicaHtml = requiereDobleConfirmacionMerma ? `
                <div style="margin-top:12px;background:#fff7ed;border:2px solid #f97316;border-radius:8px;padding:10px 12px;color:#9a3412;font-size:0.9em;">
                    <div style="font-weight:800;margin-bottom:4px;">
                        ⚠️ Atención — ${ldnNum === 5 ? `Rendimiento atípico (${unidadesBarritasL5} barritas)` : `Merma de cocción atípica (${mermaPctReal.toFixed(2)}%)`}
                    </div>
                    <div style="font-size:0.88em;line-height:1.4;margin-bottom:8px;">
                        ${textoDetalleMermaAtipica}
                        Verificá que no haya un error de tipeo antes de impactar el historial y el stock.
                    </div>
                    <label style="display:flex;align-items:flex-start;gap:8px;background:#ffedd5;padding:7px 9px;border-radius:6px;cursor:pointer;font-weight:700;color:#7c2d12;">
                        <input type="checkbox" id="swal-chk-doble-confirmacion-merma" style="width:17px;height:17px;margin-top:2px;cursor:pointer;flex-shrink:0;" />
                        <span>${ldnNum === 5
                            ? `Confirmo que conté físicamente ${unidadesBarritasL5} barritas (${kilosProducidos.toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} kg)`
                            : `Confirmo que verifiqué en balanza los ${kilosProducidos.toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} kg ${ldnNum === 6 ? 'salidos de horno (sin coco ni pasas)' : ''} (merma ${mermaPctReal.toFixed(2)}%)`}</span>
                    </label>
                </div>
            ` : '';
            
            const ldnBadgeModal = `
                <div style="display: flex; align-items: center; justify-content: space-between; background: #f8fafc; border: 1px solid #e2e8f0; border-left: 4px solid #3b82f6; border-radius: 6px; padding: 8px 12px; margin-bottom: 12px;">
                    <div style="display: flex; align-items: center; gap: 8px;">
                        <span style="font-size: 1.3em;">${ldnIcono}</span>
                        <div>
                            <div style="font-weight: bold; color: #1e293b; font-size: 0.9em;">${ldnNombre}</div>
                            <div style="font-size: 0.75em; color: #64748b;">${ldnSubtitulo}</div>
                        </div>
                    </div>
                    <span style="background: #e2e8f0; color: #334155; font-size: 0.72em; font-weight: 800; padding: 2px 7px; border-radius: 9999px;">FLUJO ${ldnNum}</span>
                </div>
            `;
            
            if (tarifa && relacion) {
                let v_cantidad = kilosProducidos;
                let calculoTexto = '';
                
                if (tarifa.unidad_medida === 'un') {
                    const unidadesInput = document.getElementById('unidades-producidas');
                    if (unidadesBarritasL5 !== null) {
                        v_cantidad = unidadesBarritasL5;
                    } else if (unidadesInput && !isNaN(parseFloat(unidadesInput.value)) && parseFloat(unidadesInput.value) > 0) {
                        v_cantidad = Math.round(parseFloat(unidadesInput.value));
                    } else {
                        v_cantidad = Math.round(kilosProducidos / 0.05); // fallback standard (1 barrita = 0.05 kg)
                    }
                    creditoCalculado = Number((v_cantidad * parseFloat(tarifa.valor_por_unidad)).toFixed(2));
                    calculoTexto = `Cálculo: ${v_cantidad.toLocaleString('es-AR')} barritas × $ ${parseFloat(tarifa.valor_por_unidad).toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}/un (ingresa ${kilosProducidos.toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} kg a ${relacion.articulo_kilo_codigo})`;
                } else {
                    v_cantidad = Number((kilosProducidos + sumaVinculadosVal).toFixed(2));
                    creditoCalculado = Number((v_cantidad * parseFloat(tarifa.valor_por_unidad)).toFixed(2));
                    calculoTexto = `Cálculo: (${kilosProducidos.toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} kg horno + ${sumaVinculadosVal.toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} kg secos post-horno = ${v_cantidad.toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} kg) × $ ${parseFloat(tarifa.valor_por_unidad).toLocaleString('es-AR')}/kg`;
                }

                htmlConfirm = `
                    <div style="text-align: left; font-size: 0.95em; line-height: 1.5;">
                        ${ldnBadgeModal}
                        <p style="margin: 4px 0;"><strong>Colaborador:</strong> ${colaborador.nombre_completo || 'Matías'}</p>
                        <p style="margin: 4px 0;"><strong>Artículo Puente (AP):</strong> ${relacion.articulo_kilo_nombre || relacion.articulo_kilo_codigo} (${relacion.articulo_kilo_codigo})</p>
                        
                        <h4 style="margin-top: 15px; border-bottom: 1px dashed #cbd5e1; padding-bottom: 3px; font-size: 1.05em; color: #1e293b; font-weight: bold;">⚖️ Rendimiento y Merma Física</h4>
                        <table style="width: 100%; font-size: 0.9em; margin-bottom: 15px; border-collapse: collapse;">
                            <tr><td style="color:#64748b; padding: 4px 0;">${ldnNum === 6 ? 'Masa Pre-Horno (Entrada):' : 'Mezcla Cruda (Entrada):'}</td><td style="text-align: right; font-weight: bold;">${txtCrudo}</td></tr>
                            <tr><td style="color:#64748b; padding: 4px 0;">${ldnNum === 6 ? 'Salida de Horno (sin coco/pasas):' : 'Salida de Cocción (Tostado):'}</td><td style="text-align: right; font-weight: bold; color: #2563eb;">${kilosProducidos.toFixed(2)} kg</td></tr>
                            <tr><td style="color:#64748b; padding: 4px 0;">Diferencia de Peso Cocción:</td><td style="text-align: right; font-weight: bold; color: #dc2626;">${txtDiferencia}</td></tr>
                            <tr><td style="color:#64748b; padding: 4px 0;">Merma de Cocción:</td><td style="text-align: right; font-weight: bold; color: #b45309;">${txtPorcentaje}</td></tr>
                            ${sumaVinculadosVal > 0 ? `<tr><td style="color:#64748b; padding: 4px 0;">Agregados Secos Post-Horno (Depósito):</td><td style="text-align: right; font-weight: bold; color: #16a34a;">+ ${sumaVinculadosVal.toFixed(2)} kg</td></tr>` : ''}
                            ${sumaVinculadosVal > 0 ? `<tr style="border-top: 1px solid #cbd5e1;"><td style="color:#065f46; padding: 5px 0; font-weight: 800;">Masa Final Total (Ingresa a AP y liquida):</td><td style="text-align: right; font-weight: 900; color: #065f46;">${Number((kilosProducidos + sumaVinculadosVal).toFixed(2)).toFixed(2)} kg</td></tr>` : ''}
                        </table>
 
                        <h4 style="border-bottom: 1px dashed #cbd5e1; padding-bottom: 3px; font-size: 1.05em; color: #1e293b; font-weight: bold;">💰 Liquidación (Cuenta Corriente)</h4>
                        <div style="background: #f8fafc; padding: 12px; border-radius: 6px; border: 1px solid #e2e8f0; text-align: center; margin-top: 5px;">
                            <span style="font-size: 0.85em; color: #64748b; text-transform: uppercase; font-weight: bold; letter-spacing: 0.5px;">Monto a Acreditar</span>
                            <div style="font-size: 1.8em; font-weight: bold; color: #15803d; margin-top: 4px;">
                                $ ${creditoCalculado.toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ARS
                            </div>
                            <div style="font-size: 0.85em; color: #475569; margin-top: 4px; font-weight: 500;">
                                ${calculoTexto}
                            </div>
                        </div>
                        ${alertaMermaAtipicaHtml}
                        <p style="margin-top: 12px; font-size: 0.85em; color: #64748b; text-align: center; font-style: italic;">
                            Se generará una orden de pago automática en su cuenta corriente.
                        </p>
                    </div>
                `;
            } else {
                iconType = 'warning';
                confirmBtnColor = '#f59e0b';
                htmlConfirm = `
                    <div style="text-align: left; font-size: 0.95em; line-height: 1.5;">
                        ${ldnBadgeModal}
                        <p style="margin: 4px 0;"><strong>Colaborador:</strong> ${colaborador.nombre_completo || 'Matías'}</p>
                        <p style="margin: 4px 0;"><strong>Rendimiento Neto:</strong> ${kilosProducidos} kg</p>
                        
                        <h4 style="margin-top: 15px; border-bottom: 1px dashed #cbd5e1; padding-bottom: 3px; font-size: 1.05em; color: #1e293b; font-weight: bold;">⚖️ Rendimiento y Merma Física</h4>
                        <table style="width: 100%; font-size: 0.9em; margin-bottom: 15px; border-collapse: collapse;">
                            <tr><td style="color:#64748b; padding: 4px 0;">Mezcla Cruda (Entrada):</td><td style="text-align: right; font-weight: bold;">${txtCrudo}</td></tr>
                            <tr><td style="color:#64748b; padding: 4px 0;">Salida de Cocción (Tostado):</td><td style="text-align: right; font-weight: bold; color: #2563eb;">${kilosProducidos.toFixed(2)} kg</td></tr>
                            <tr><td style="color:#64748b; padding: 4px 0;">Ingredientes Vinculados Agregados:</td><td style="text-align: right; font-weight: bold; color: #16a34a;">+ ${sumaVinculadosVal.toFixed(3)} kg</td></tr>
                            <tr><td style="color:#64748b; padding: 4px 0;">Diferencia de Peso Cocción:</td><td style="text-align: right; font-weight: bold; color: #dc2626;">${txtDiferencia}</td></tr>
                            <tr><td style="color:#64748b; padding: 4px 0;">Reducción por Cocción:</td><td style="text-align: right; font-weight: bold; color: #b45309;">${txtPorcentaje}</td></tr>
                        </table>
                        ${alertaMermaAtipicaHtml}
                        
                        <div style="margin-top: 12px; background: #fffbeb; padding: 12px; border-radius: 6px; border: 1px solid #fef3c7; color: #b45309; font-size: 0.85em;">
                            ⚠️ <strong>Aviso:</strong> No se encontró tarifa de rendimiento activa para este artículo. La producción se asentará <strong>sin liquidación</strong> de pago en cuenta corriente.
                        </div>
                    </div>
                `;
            }
            
            const confirmResult = await Swal.fire({
                title: tarifa ? '¿Confirmar liquidación y producción?' : '¿Confirmar producción?',
                html: htmlConfirm,
                icon: iconType,
                showCancelButton: true,
                confirmButtonText: tarifa ? '💾 Sí, asentar y liquidar' : '💾 Sí, asentar igualmente',
                cancelButtonText: '❌ Cancelar y modificar',
                confirmButtonColor: confirmBtnColor,
                cancelButtonColor: '#64748b',
                allowOutsideClick: false,
                preConfirm: () => {
                    if (requiereDobleConfirmacionMerma) {
                        const chk = document.getElementById('swal-chk-doble-confirmacion-merma');
                        if (!chk || !chk.checked) {
                            Swal.showValidationMessage('Marcá la casilla de doble confirmación de peso en balanza para continuar.');
                            return false;
                        }
                    }
                    return true;
                }
            });
            
            if (!confirmResult.isConfirmed) {
                btnFinalizarProduccion.disabled = false;
                btnFinalizarProduccion.classList.remove('procesando');
                btnFinalizarProduccion.textContent = 'Asentar producción';
                return;
            }
        } else {
            const confirmResult = await Swal.fire({
                title: '¿Asentar producción?',
                text: 'Se registrarán los movimientos de stock central correspondientes.',
                icon: 'question',
                showCancelButton: true,
                confirmButtonText: 'Sí, asentar',
                cancelButtonText: 'Cancelar',
                confirmButtonColor: '#3b82f6',
                cancelButtonColor: '#64748b'
            });
            
            if (!confirmResult.isConfirmed) {
                btnFinalizarProduccion.disabled = false;
                btnFinalizarProduccion.classList.remove('procesando');
                btnFinalizarProduccion.textContent = 'Asentar producción';
                return;
            }
        }

        const unidadesInput = document.getElementById('unidades-producidas');
        const unidadesVal = (unidadesInput && !isNaN(parseFloat(unidadesInput.value))) ? parseFloat(unidadesInput.value) : undefined;

        console.log(`🔍 Enviando al backend - Tipo: ${tipoCarro}, Kilos: ${kilosProducidos}, Unidades: ${unidadesVal}, Entrada: ${totalCrudoVal}`);

        const response = await fetch(`/api/produccion/carro/${carroId}/finalizar`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({
                usuarioId: colaborador.id,
                kilos_producidos: kilosProducidos,
                unidades_producidas: unidadesVal,
                kilos_entrada: totalCrudoVal
            })
        });

        if (!response.ok) {
            const errorData = await response.json().catch(() => ({}));
            const msg = errorData.detalle ? `${errorData.error}: ${errorData.detalle}` : (errorData.error || `Error HTTP ${response.status}`);
            throw new Error(msg);
        }

        const resultData = await response.json().catch(() => ({}));

        // Mostrar notificación de éxito
        mostrarNotificacion('Producción finalizada exitosamente');

        // ⏱️ Sincronizar automáticamente el avance a Etapa 3 si la medición estaba en producción (Etapa 2)
        if (window.hudMedicion && window.hudMedicion.modoActivo && window.hudMedicion.etapaActual === 2) {
            console.log('⏱️ Sincronizando avance a Etapa 3 (Etiquetado y Guardado) desde finalizarProduccion...');
            try {
                await window.hudMedicion.avanzarEtapaBackend(3);
            } catch (errMed) {
                console.warn('Aviso al sincronizar avance a Etapa 3:', errMed);
            }
        }

        console.log('🔄 [FINALIZADO] Iniciando actualización completa de la UI...');

        // 1. Actualizar la visibilidad de los botones
        await actualizarVisibilidadBotones();
        console.log('✅ [FINALIZADO] Botones actualizados');

        // 2. Actualizar el estado del carro en la lista
        if (window.actualizarEstadoCarro) {
            await window.actualizarEstadoCarro();
            console.log('✅ [FINALIZADO] Estado del carro actualizado');
        }

        // 3. 🔄 FORZAR RECARGA COMPLETA del panel derecho
        console.log('🔄 [FINALIZADO] Forzando recarga completa del panel derecho...');

        // Obtener y mostrar ingredientes
        if (window.obtenerResumenIngredientesCarro && window.mostrarResumenIngredientes) {
            const ingredientes = await window.obtenerResumenIngredientesCarro(carroId, colaborador.id);
            await window.mostrarResumenIngredientes(ingredientes);
            console.log('✅ [FINALIZADO] Resumen de ingredientes actualizado');
        }

        // Obtener y mostrar mixes
        if (window.obtenerResumenMixesCarro && window.mostrarResumenMixes) {
            const mixes = await window.obtenerResumenMixesCarro(carroId, colaborador.id);
            window.mostrarResumenMixes(mixes);
            console.log('✅ [FINALIZADO] Resumen de mixes actualizado');
        }

        // Obtener y mostrar artículos externos (si aplica)
        if (window.obtenerResumenArticulosCarro && window.mostrarResumenArticulos) {
            const articulos = await window.obtenerResumenArticulosCarro(carroId, colaborador.id);
            if (articulos && articulos.length > 0) {
                window.mostrarResumenArticulos(articulos);
                const seccionArticulos = document.getElementById('resumen-articulos');
                if (seccionArticulos) {
                    seccionArticulos.style.display = 'block';
                }
                console.log('✅ [FINALIZADO] Resumen de artículos externos actualizado');
            }
        }

        if (window.mostrarArticulosDelCarro) {
            await window.mostrarArticulosDelCarro();
        }
        if (window.actualizarInformeIngresosManuales) {
            await window.actualizarInformeIngresosManuales();
        }

        console.log('✅ [FINALIZADO] Actualización completa de UI finalizada');

        // 4. 🚀 LANZADOR DETERMINISTA POST-ASENTADO (AP Tostaderos Línea 4 y Puente Mix Línea 3)
        // Si el carro tiene métricas temporales en curso (Etapa < 4), diferir el modal derivado
        // hasta que el operario finalice la Etapa 3 y cierre el resumen de Etapa 4 en el HUD.
        try {
            const tieneMedicionTemporalEnCurso = Boolean(
                tipoCarro === 'interna' &&
                window.hudMedicion &&
                window.hudMedicion.modoActivo &&
                Number(window.hudMedicion.etapaActual || 0) < 4
            );

            if (tieneMedicionTemporalEnCurso) {
                guardarOfertaFraccionadoPostAsentadoPendiente(carroId, resultData, colaborador);
                console.log(`⏱️ [FRACCIONADO-POST-ASENTADO] Oferta encolada para Carro #${carroId} hasta cerrar métricas (Etapa 4).`);
            } else {
                await ofrecerCarroFraccionadoPostAsentado(resultData, colaborador);
            }
        } catch (errPostFracc) {
            console.warn('⚠️ [FRACCIONADO-POST-ASENTADO] No se pudo desplegar asistente post-asentado:', errPostFracc);
        }

    } catch (error) {
        console.error('Error al finalizar producción:', error);
        btnFinalizarProduccion.disabled = false;
        btnFinalizarProduccion.classList.remove('procesando');
        btnFinalizarProduccion.textContent = 'Asentar producción';
        mostrarNotificacion(`Error: ${error.message}`, true);
    }
}

const _ofertasPostAsentadoPendientes = new Map();
const _ofertasPostAsentadoEnCurso = new Set();

function claveStorageOfertaPostAsentado(carroId) {
    return `postAsentadoPendiente_${String(carroId)}`;
}

function guardarOfertaFraccionadoPostAsentadoPendiente(carroId, resultData, colaborador) {
    if (!carroId || !resultData?.asentado_resumen) return;
    const key = String(carroId);
    const payload = {
        carroId: key,
        resultData,
        colaborador: colaborador ? {
            id: colaborador.id,
            nombre: colaborador.nombre,
            nombre_completo: colaborador.nombre_completo
        } : null
    };
    _ofertasPostAsentadoPendientes.set(key, payload);
    try {
        sessionStorage.setItem(claveStorageOfertaPostAsentado(key), JSON.stringify(payload));
    } catch (_) {}
}

function obtenerOfertaFraccionadoPostAsentadoPendiente(carroId) {
    if (!carroId) return null;
    const key = String(carroId);
    if (_ofertasPostAsentadoPendientes.has(key)) {
        return _ofertasPostAsentadoPendientes.get(key);
    }
    try {
        const raw = sessionStorage.getItem(claveStorageOfertaPostAsentado(key));
        if (!raw) return null;
        const parsed = JSON.parse(raw);
        if (parsed && parsed.resultData) {
            _ofertasPostAsentadoPendientes.set(key, parsed);
            return parsed;
        }
    } catch (_) {}
    return null;
}

function limpiarOfertaFraccionadoPostAsentadoPendiente(carroId) {
    if (!carroId) return;
    const key = String(carroId);
    _ofertasPostAsentadoPendientes.delete(key);
    try {
        sessionStorage.removeItem(claveStorageOfertaPostAsentado(key));
    } catch (_) {}
}

function tieneOfertaFraccionadoPostAsentadoPendiente(carroId) {
    return Boolean(obtenerOfertaFraccionadoPostAsentadoPendiente(carroId));
}

async function consumirOfertaFraccionadoPostAsentado(carroIdParam) {
    const carroId = carroIdParam || document.getElementById('workspace-container')?.dataset?.carroId || sessionStorage.getItem('carroActivo');
    if (!carroId) return false;
    const key = String(carroId);
    if (_ofertasPostAsentadoEnCurso.has(key)) return false;

    const payload = obtenerOfertaFraccionadoPostAsentadoPendiente(key);
    if (!payload) return false;

    // Eliminar antes de abrir el modal para garantizar disparo único
    limpiarOfertaFraccionadoPostAsentadoPendiente(key);
    _ofertasPostAsentadoEnCurso.add(key);

    try {
        let colab = payload.colaborador;
        if (!colab || !colab.id) {
            try {
                const rawColab = localStorage.getItem('colaboradorActivo');
                colab = rawColab ? JSON.parse(rawColab) : null;
            } catch (_) {
                colab = null;
            }
        }
        if (!colab || !colab.id) return false;

        await ofrecerCarroFraccionadoPostAsentado(payload.resultData, colab);
        return true;
    } catch (err) {
        console.warn('⚠️ [FRACCIONADO-POST-ASENTADO] Error al consumir oferta pendiente:', err);
        return false;
    } finally {
        _ofertasPostAsentadoEnCurso.delete(key);
    }
}

window.limpiarOfertaFraccionadoPostAsentadoPendiente = limpiarOfertaFraccionadoPostAsentadoPendiente;
window.tieneOfertaFraccionadoPostAsentadoPendiente = tieneOfertaFraccionadoPostAsentadoPendiente;
window.consumirOfertaFraccionadoPostAsentado = consumirOfertaFraccionadoPostAsentado;

/**
 * Lanzador determinista post-asentado:
 * Al asentar un carro externo de Línea 4 (Tostadero -> AP) o un carro interno de Artículo Puente Mix (Línea 3),
 * consulta por cadena SQL estricta (AP = ingredientes.articulo_vinculado_numero -> receta_ingredientes -> recetas -> bunker_articulos)
 * las fracciones comerciales activas y ofrece crear y abrir el carro interno de fraccionado en el acto.
 */
async function ofrecerCarroFraccionadoPostAsentado(resultData, colaborador) {
    if (typeof Swal === 'undefined' || !colaborador || !colaborador.id) return;

    const resumen = resultData?.asentado_resumen;
    if (!resumen || !Array.isArray(resumen.articulos_producidos) || resumen.articulos_producidos.length === 0) {
        return;
    }

    // Para carros externos se dispara en Línea 4 (Tostaderos), Línea 5 (Barritas) y Línea 6 (Granolas); para carros internos cuando el artículo producido es un AP con fracciones activas (ej. Puente Mix MFSPXK)
    const ldnResumen = Number(resumen.linea_negocio || 4);
    if (resumen.tipo_carro === 'externa' && ![4, 5, 6].includes(ldnResumen)) {
        return;
    }

    const escHtml = (v) => String(v === null || v === undefined ? '' : v)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
    const fmtKg = (n) => (Number(n) || 0).toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

    let candidatoHallado = null;
    for (const prod of resumen.articulos_producidos) {
        const skuCand = String(prod?.sku || '').trim();
        if (!skuCand) continue;
        const resp = await fetch(`/api/produccion/articulos-puente/${encodeURIComponent(skuCand)}/fracciones-deterministas`);
        if (!resp.ok) continue;
        const dataAp = await resp.json().catch(() => null);
        if (dataAp && Array.isArray(dataAp.fracciones) && dataAp.fracciones.length > 0) {
            candidatoHallado = {
                kilosProducidosRecien: Number(prod.cantidad) || 0,
                dataAp
            };
            break;
        }
    }

    if (!candidatoHallado) return;

    const { kilosProducidosRecien, dataAp } = candidatoHallado;
    const ingInfo = dataAp.ingrediente_vinculado;
    const fracciones = dataAp.fracciones;

    // Calcular sugerencia rápida cuando hay fracción única o en Línea 5 (ej. BF24X50: 4 cajas para 4,80 kg = 96 barritas)
    let sugeridoUnico = null;
    if (fracciones.length === 1 || ldnResumen === 5) {
        const fracRef = fracciones.find(f => String(f.sku || '').trim().toUpperCase() === 'BF24X50') || fracciones[0];
        const kgRef = Number(fracRef?.kilos_ingrediente_por_unidad) || 0;
        if (kgRef > 0 && kilosProducidosRecien >= kgRef - 0.0001) {
            const cantSug = Math.floor((kilosProducidosRecien + 0.0001) / kgRef);
            if (cantSug >= 1) {
                const esBarrita = ldnResumen === 5 || String(fracRef.sku || '').toUpperCase().startsWith('BF');
                const barritasEquiv = Math.round(cantSug * kgRef / 0.05);
                sugeridoUnico = {
                    sku: fracRef.sku,
                    cantidad: cantSug,
                    kgTotal: Number((cantSug * kgRef).toFixed(2)),
                    etiqueta: esBarrita
                        ? `⚡ Sugerido: ${cantSug} ${cantSug === 1 ? 'caja' : 'cajas'} (${barritasEquiv} barritas = ${fmtKg(cantSug * kgRef)} kg)`
                        : `⚡ Sugerido: ${cantSug} u (${fmtKg(cantSug * kgRef)} kg)`
                };
            }
        }
    }

    const filasHtml = fracciones.map((f, idx) => `
        <tr style="border-bottom: 1px solid #e2e8f0;">
            <td style="padding: 8px 6px; text-align: left;">
                <div style="font-weight: 700; color: #0f172a; font-size: 13px;">
                    <span style="background:#e0f2fe;color:#0369a1;padding:1px 6px;border-radius:4px;font-family:monospace;font-size:11.5px;">[${escHtml(f.sku)}]</span>
                    ${escHtml(f.descripcion_generada)}
                </div>
                <div style="font-size: 11.5px; color: #64748b; margin-top: 2px;">
                    ⚖️ ${fmtKg(f.kilos_ingrediente_por_unidad)} kg/u · 🛍️ ${escHtml(f.envase_nombre)} · Stock actual: <b>${Number(f.stock_actual) || 0} u</b>
                </div>
            </td>
            <td style="padding: 8px 6px; width: 120px; text-align: right;">
                <input type="number"
                       class="swal-frac-cant-input"
                       data-idx="${idx}"
                       data-sku="${escHtml(f.sku)}"
                       data-desc="${escHtml(f.descripcion_generada)}"
                       data-kg="${Number(f.kilos_ingrediente_por_unidad) || 0}"
                       min="0"
                       step="1"
                       value="0"
                       style="width: 96px; padding: 6px 8px; border: 1.5px solid #94a3b8; border-radius: 6px; text-align: center; font-size: 14px; font-weight: 700; color: #0f172a;">
            </td>
        </tr>
    `).join('');

    const modalHtml = `
        <div style="text-align: left; font-size: 13px; color: #1e293b;">
            <div style="background: #f0f9ff; border: 1px solid #bae6fd; border-radius: 8px; padding: 10px 12px; margin-bottom: 12px;">
                <div style="font-weight: 700; color: #0c4a6e;">
                    📦 Artículo Puente asentado: <span style="font-family:monospace;">[${escHtml(dataAp.sku_ap)}]</span> ${escHtml(dataAp.ap_descripcion)}
                </div>
                <div style="margin-top: 4px; color: #0369a1; font-size: 12.5px;">
                    Producido en este carro: <b>${fmtKg(kilosProducidosRecien)} kg</b> · Stock AP disponible: <b>${fmtKg(dataAp.stock_ap_actual)} kg</b>
                </div>
                ${ingInfo ? `<div style="margin-top: 3px; color: #334155; font-size: 12px;">🔗 Ingrediente vinculado: <b>[${escHtml(ingInfo.codigo)}] ${escHtml(ingInfo.nombre)}</b></div>` : ''}
            </div>

            <div style="display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; margin-bottom: 8px;">
                <span style="font-size: 12px; color: #475569; font-weight: 600;">Indicá las unidades por presentación (0 = no incluir):</span>
                <div style="display: inline-flex; align-items: center; gap: 6px; flex-wrap: wrap;">
                    ${sugeridoUnico ? `
                        <button type="button" id="btn-frac-cargar-sugerido"
                                style="padding: 5px 11px; border-radius: 6px; border: 1.5px solid #7c3aed; background: #ede9fe; color: #4c1d95; font-size: 12px; font-weight: 800; cursor: pointer;">
                            ${escHtml(sugeridoUnico.etiqueta)}
                        </button>
                    ` : ''}
                    <button type="button" id="btn-frac-cargar-uno-todas"
                            style="padding: 5px 11px; border-radius: 6px; border: 1px solid #059669; background: #ecfdf5; color: #065f46; font-size: 12px; font-weight: 700; cursor: pointer;">
                        ✓ Cargar 1 en todas
                    </button>
                    <button type="button" id="btn-frac-limpiar-todas"
                            style="padding: 5px 9px; border-radius: 6px; border: 1px solid #cbd5e1; background: #f8fafc; color: #475569; font-size: 12px; font-weight: 600; cursor: pointer;">
                        Limpiar
                    </button>
                </div>
            </div>

            <div style="max-height: 280px; overflow-y: auto; border: 1px solid #cbd5e1; border-radius: 8px; margin-bottom: 12px;">
                <table style="width: 100%; border-collapse: collapse;">
                    <thead>
                        <tr style="background: #f8fafc; border-bottom: 1.5px solid #cbd5e1;">
                            <th style="padding: 7px 8px; text-align: left; font-size: 12px; color: #475569;">Fracción Comercial Activa</th>
                            <th style="padding: 7px 8px; text-align: right; font-size: 12px; color: #475569;">Unidades a armar</th>
                        </tr>
                    </thead>
                    <tbody>
                        ${filasHtml}
                    </tbody>
                </table>
            </div>

            <div id="swal-frac-live-counter" style="background: #f8fafc; border: 1.5px solid #cbd5e1; border-radius: 8px; padding: 10px 12px; font-size: 12.5px; color: #334155;">
                ⚖️ <b>0,00 kg comprometidos</b> de <b>${fmtKg(kilosProducidosRecien)} kg</b> producidos (Saldo libre de esta tanda: ${fmtKg(kilosProducidosRecien)} kg)
            </div>
        </div>
    `;

    const modalRes = await Swal.fire({
        title: '¿Querés armar ahora el carro interno de fraccionado?',
        html: modalHtml,
        width: '680px',
        showCancelButton: true,
        confirmButtonText: '🚀 Crear y abrir carro interno',
        cancelButtonText: 'Ahora no, dejar solo asentado',
        confirmButtonColor: '#10b981',
        cancelButtonColor: '#64748b',
        allowOutsideClick: false,
        didOpen: (popup) => {
            const inputs = popup.querySelectorAll('.swal-frac-cant-input');
            const counterEl = popup.querySelector('#swal-frac-live-counter');

            const recalcular = () => {
                let totalKgComprometidos = 0;
                const desglose = [];
                inputs.forEach((inp) => {
                    const cant = Math.max(0, parseInt(inp.value, 10) || 0);
                    const kgU = parseFloat(inp.dataset.kg) || 0;
                    if (cant > 0) {
                        const subKg = cant * kgU;
                        totalKgComprometidos += subKg;
                        desglose.push(`${cant} u × ${fmtKg(kgU)} kg = ${fmtKg(subKg)} kg`);
                    }
                });

                const saldoTanda = kilosProducidosRecien - totalKgComprometidos;
                const superaTanda = totalKgComprometidos > (kilosProducidosRecien + 0.0001);
                if (!counterEl) return;

                if (superaTanda) {
                    counterEl.style.background = '#fffbeb';
                    counterEl.style.borderColor = '#f59e0b';
                    counterEl.style.color = '#92400e';
                    counterEl.innerHTML = `
                        <div>⚠️ <b>${fmtKg(totalKgComprometidos)} kg comprometidos</b> de <b>${fmtKg(kilosProducidosRecien)} kg</b> producidos (excede esta tanda por ${fmtKg(Math.abs(saldoTanda))} kg · Stock total AP: ${fmtKg(dataAp.stock_ap_actual)} kg)</div>
                        ${desglose.length ? `<div style="margin-top:4px;font-size:11.5px;">${desglose.join(' · ')}</div>` : ''}
                    `;
                } else {
                    counterEl.style.background = totalKgComprometidos > 0 ? '#ecfdf5' : '#f8fafc';
                    counterEl.style.borderColor = totalKgComprometidos > 0 ? '#10b981' : '#cbd5e1';
                    counterEl.style.color = totalKgComprometidos > 0 ? '#065f46' : '#334155';
                    counterEl.innerHTML = `
                        <div>⚖️ <b>${fmtKg(totalKgComprometidos)} kg comprometidos</b> de <b>${fmtKg(kilosProducidosRecien)} kg</b> producidos (Restante de esta tanda: ${fmtKg(Math.max(0, saldoTanda))} kg)</div>
                        ${desglose.length ? `<div style="margin-top:4px;font-size:11.5px;">${desglose.join(' · ')}</div>` : ''}
                    `;
                }
            };

            inputs.forEach((inp) => {
                inp.addEventListener('input', recalcular);
                inp.addEventListener('change', recalcular);
            });

            const btnCargarSugerido = popup.querySelector('#btn-frac-cargar-sugerido');
            if (btnCargarSugerido && sugeridoUnico) {
                btnCargarSugerido.addEventListener('click', () => {
                    inputs.forEach((inp) => {
                        inp.value = String(inp.dataset.sku || '').trim().toUpperCase() === String(sugeridoUnico.sku || '').trim().toUpperCase()
                            ? String(sugeridoUnico.cantidad)
                            : '0';
                    });
                    recalcular();
                });
            }

            const btnCargarUnoTodas = popup.querySelector('#btn-frac-cargar-uno-todas');
            if (btnCargarUnoTodas) {
                btnCargarUnoTodas.addEventListener('click', () => {
                    inputs.forEach((inp) => {
                        inp.value = '1';
                    });
                    recalcular();
                });
            }

            const btnLimpiarTodas = popup.querySelector('#btn-frac-limpiar-todas');
            if (btnLimpiarTodas) {
                btnLimpiarTodas.addEventListener('click', () => {
                    inputs.forEach((inp) => {
                        inp.value = '0';
                    });
                    recalcular();
                });
            }

            if (inputs[0]) {
                setTimeout(() => inputs[0].focus(), 80);
            }
        },
        preConfirm: async () => {
            const popup = Swal.getPopup();
            const inputs = popup ? popup.querySelectorAll('.swal-frac-cant-input') : [];
            const items = [];
            inputs.forEach((inp) => {
                const cant = Math.max(0, parseInt(inp.value, 10) || 0);
                if (cant > 0) {
                    items.push({
                        articulo_numero: inp.dataset.sku,
                        descripcion: inp.dataset.desc,
                        cantidad: cant
                    });
                }
            });

            if (items.length === 0) {
                Swal.showValidationMessage('Ingresá al menos 1 unidad en alguna fracción comercial o pulsá "Ahora no, dejar solo asentado".');
                return false;
            }

            try {
                const respCrear = await fetch(`/api/produccion/articulos-puente/${encodeURIComponent(dataAp.sku_ap)}/crear-carro-fraccionado`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        usuarioId: colaborador.id,
                        items
                    })
                });
                const jsonCrear = await respCrear.json().catch(() => ({}));
                if (!respCrear.ok || !jsonCrear.carro_id) {
                    throw new Error(jsonCrear.detalle || jsonCrear.error || `HTTP ${respCrear.status}`);
                }
                return jsonCrear;
            } catch (errCreate) {
                Swal.showValidationMessage(`Error al crear carro interno: ${errCreate.message}`);
                return false;
            }
        }
    });

    if (modalRes.isConfirmed && modalRes.value && modalRes.value.carro_id) {
        const nuevoCarroId = modalRes.value.carro_id;
        if (typeof window.invalidarCacheCarro === 'function') {
            window.invalidarCacheCarro();
        }
        if (typeof window.actualizarEstadoCarro === 'function') {
            await window.actualizarEstadoCarro();
        }
        if (typeof window.seleccionarCarro === 'function') {
            await window.seleccionarCarro(nuevoCarroId);
        }
        mostrarNotificacion(`Carro interno #${nuevoCarroId} creado y abierto con tus fracciones`);
    }
}

// Función para mostrar notificaciones
function mostrarNotificacion(mensaje, esError = false) {
    const notificacion = document.createElement('div');
    notificacion.className = esError ? 'preparado-error' : 'preparado-success';
    notificacion.textContent = mensaje;
    document.body.appendChild(notificacion);

    // Remover la notificación después de 3 segundos
    setTimeout(() => {
        notificacion.remove();
    }, 3000);
}

// Hacer disponibles las funciones globalmente
window.marcarCarroPreparado = marcarCarroPreparado;
window.finalizarProduccion = finalizarProduccion;

function escaparHtmlEtiqueta(str) {
    return String(str ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function obtenerFechaHoyIsoLocal() {
    const d = new Date();
    const yyyy = d.getFullYear();
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    return `${yyyy}-${mm}-${dd}`;
}

function sumarMesesSeguroIso(isoYyyyMmDd, meses = 8) {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(isoYyyyMmDd || '').trim());
    if (!match) return obtenerFechaHoyIsoLocal();
    const anio = parseInt(match[1], 10);
    const mes = parseInt(match[2], 10);
    const dia = parseInt(match[3], 10);

    const totalMeses = (anio * 12 + (mes - 1)) + Number(meses || 0);
    const anioDest = Math.floor(totalMeses / 12);
    const mesDestIdx = ((totalMeses % 12) + 12) % 12;
    const ultimoDiaMesDest = new Date(anioDest, mesDestIdx + 1, 0).getDate();
    const diaDest = Math.min(dia, ultimoDiaMesDest);

    return `${anioDest}-${String(mesDestIdx + 1).padStart(2, '0')}-${String(diaDest).padStart(2, '0')}`;
}

function formatearIsoADdMmYyyy(isoYyyyMmDd) {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(isoYyyyMmDd || '').trim());
    if (!match) return '';
    return `${match[3]}/${match[2]}/${match[1]}`;
}

function construirFechasDefault8Meses() {
    const elabIso = obtenerFechaHoyIsoLocal();
    const vencIso = sumarMesesSeguroIso(elabIso, 8);
    return {
        elaboracion: formatearIsoADdMmYyyy(elabIso),
        vencimiento: formatearIsoADdMmYyyy(vencIso)
    };
}

/**
 * Intercepta la impresión de etiquetas de un carro interno si algún artículo tiene
 * `recordar_fecha_etiqueta = true` y las fechas aún no están activas.
 */
async function resolverFechasAntesDeImprimir(articulos, { conLote = true, fechasYaActivas = false } = {}) {
    if (fechasYaActivas === true) {
        return {
            accion: 'imprimir',
            modoFechas: 'todos',
            fechas: construirFechasDefault8Meses()
        };
    }

    const listaArticulos = Array.isArray(articulos) ? articulos : [];
    const articulosConFecha = listaArticulos.filter(a => a && a.recordar_fecha_etiqueta === true);

    if (articulosConFecha.length === 0) {
        return {
            accion: 'imprimir',
            modoFechas: 'ninguno',
            fechas: null
        };
    }

    const esCarroMixto = listaArticulos.length > articulosConFecha.length;
    const elabIsoDefault = obtenerFechaHoyIsoLocal();
    const vencIsoDefault = sumarMesesSeguroIso(elabIsoDefault, 8);

    if (typeof Swal === 'undefined') {
        const confirmar = window.confirm(
            'Atención: este carro incluye artículos configurados con Fecha de Elaboración y Vencimiento. ¿Desea agregar las fechas (Hoy / +8 meses) antes de imprimir?'
        );
        if (!confirmar) {
            return { accion: 'imprimir', modoFechas: 'ninguno', fechas: null };
        }
        return {
            accion: 'imprimir',
            modoFechas: esCarroMixto ? 'solo_marcados' : 'todos',
            fechas: construirFechasDefault8Meses()
        };
    }

    const textoIntro = articulosConFecha.length === 1
        ? 'Atención: este artículo suele llevar Fecha de Elaboración y Vencimiento. ¿Querés agregar la fecha antes de imprimir?'
        : 'Atención: estos artículos suelen llevar Fecha de Elaboración y Vencimiento. ¿Querés agregar la fecha antes de imprimir?';

    const itemsHtml = articulosConFecha.map(a => {
        const sku = escaparHtmlEtiqueta(a.articulo_numero || '');
        const desc = escaparHtmlEtiqueta(a.descripcion || a.articulo_numero || '');
        const cant = escaparHtmlEtiqueta(a.cantidad ?? '');
        return `<li style="margin: 3px 0;"><strong>[${sku}]</strong> ${desc} <span style="color:#475569;">(x${cant})</span></li>`;
    }).join('');

    const selectorMixtoHtml = esCarroMixto ? `
        <div style="margin-top: 12px; padding: 10px 12px; background: #f8fafc; border: 1px solid #cbd5e1; border-radius: 8px;">
            <div style="font-size: 12px; font-weight: 700; color: #334155; margin-bottom: 6px;">Alcance de las fechas en este carro mixto:</div>
            <label style="display: flex; align-items: center; gap: 8px; font-size: 13px; color: #0f172a; cursor: pointer; margin-bottom: 5px;">
                <input type="radio" name="swal-etq-alcance" value="solo_marcados" checked style="width: 15px; height: 15px; cursor: pointer;">
                <span>Solo a los artículos configurados con fecha (<strong>${articulosConFecha.length}</strong> ${articulosConFecha.length === 1 ? 'artículo' : 'artículos'})</span>
            </label>
            <label style="display: flex; align-items: center; gap: 8px; font-size: 13px; color: #0f172a; cursor: pointer;">
                <input type="radio" name="swal-etq-alcance" value="todos" style="width: 15px; height: 15px; cursor: pointer;">
                <span>Aplicar a todo el carro (<strong>${listaArticulos.length}</strong> artículos)</span>
            </label>
        </div>
    ` : '';

    const result = await Swal.fire({
        icon: 'warning',
        title: '📅 Recordatorio de Fechas en Etiqueta',
        width: '520px',
        html: `
            <div style="text-align: left; font-size: 13.5px; color: #1e293b; line-height: 1.45;">
                <p style="margin: 0 0 10px 0; font-weight: 600; color: #0f172a;">${textoIntro}</p>
                <div style="background: #fffbeb; border: 1px solid #fde68a; border-left: 4px solid #f59e0b; border-radius: 6px; padding: 8px 12px; margin-bottom: 12px;">
                    <ul style="margin: 0; padding-left: 18px; font-size: 13px; color: #78350f;">
                        ${itemsHtml}
                    </ul>
                </div>
                <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 10px;">
                    <div>
                        <label for="swal-etq-fecha-elab" style="display: block; font-size: 12px; font-weight: 700; color: #334155; margin-bottom: 4px;">Elaboración</label>
                        <input type="date" id="swal-etq-fecha-elab" value="${elabIsoDefault}" style="width: 100%; box-sizing: border-box; padding: 7px 9px; border: 1.5px solid #94a3b8; border-radius: 6px; font-size: 13.5px; font-weight: 600;" />
                    </div>
                    <div>
                        <label for="swal-etq-fecha-venc" style="display: block; font-size: 12px; font-weight: 700; color: #334155; margin-bottom: 4px;">Vencimiento (+8 meses)</label>
                        <input type="date" id="swal-etq-fecha-venc" value="${vencIsoDefault}" style="width: 100%; box-sizing: border-box; padding: 7px 9px; border: 1.5px solid #94a3b8; border-radius: 6px; font-size: 13.5px; font-weight: 600;" />
                    </div>
                </div>
                ${selectorMixtoHtml}
            </div>
        `,
        showDenyButton: true,
        showCancelButton: true,
        confirmButtonText: '📅 Agregar fechas e imprimir',
        denyButtonText: 'Imprimir igual sin fecha',
        cancelButtonText: 'Cancelar',
        confirmButtonColor: '#6f42c1',
        denyButtonColor: '#64748b',
        cancelButtonColor: '#94a3b8',
        focusConfirm: true,
        didOpen: () => {
            const inpElab = document.getElementById('swal-etq-fecha-elab');
            const inpVenc = document.getElementById('swal-etq-fecha-venc');
            if (!inpElab || !inpVenc) return;
            let vencEditadoManual = false;
            inpVenc.addEventListener('input', () => {
                vencEditadoManual = true;
            });
            inpElab.addEventListener('change', () => {
                if (!vencEditadoManual && /^\d{4}-\d{2}-\d{2}$/.test(inpElab.value)) {
                    inpVenc.value = sumarMesesSeguroIso(inpElab.value, 8);
                }
            });
        },
        preConfirm: () => {
            const elabIso = document.getElementById('swal-etq-fecha-elab')?.value?.trim() || '';
            const vencIso = document.getElementById('swal-etq-fecha-venc')?.value?.trim() || '';
            if (!/^\d{4}-\d{2}-\d{2}$/.test(elabIso) || !/^\d{4}-\d{2}-\d{2}$/.test(vencIso)) {
                Swal.showValidationMessage('Completá fechas válidas de Elaboración y Vencimiento.');
                return false;
            }
            if (vencIso < elabIso) {
                Swal.showValidationMessage('La Fecha de Vencimiento no puede ser anterior a la Elaboración.');
                return false;
            }
            const radioAlcance = document.querySelector('input[name="swal-etq-alcance"]:checked');
            const alcance = esCarroMixto ? (radioAlcance ? radioAlcance.value : 'solo_marcados') : 'todos';
            return { elabIso, vencIso, alcance };
        }
    });

    if (result.isConfirmed && result.value) {
        const { elabIso, vencIso, alcance } = result.value;
        const chkFechasLote = document.getElementById('check-fechas-lote');
        if (chkFechasLote && conLote && alcance === 'todos') {
            chkFechasLote.checked = true;
        }
        return {
            accion: 'imprimir',
            modoFechas: alcance,
            fechas: {
                elaboracion: formatearIsoADdMmYyyy(elabIso),
                vencimiento: formatearIsoADdMmYyyy(vencIso)
            }
        };
    }

    if (result.isDenied) {
        return {
            accion: 'imprimir',
            modoFechas: 'ninguno',
            fechas: null
        };
    }

    return { accion: 'cancelar' };
}

// Función para imprimir etiquetas del carro
export async function imprimirEtiquetasCarro(carroIdParam) {
    const carroId = carroIdParam || document.getElementById('workspace-container')?.dataset?.carroId || sessionStorage.getItem('carroActivo');

    if (!carroId || carroId === 'null' || carroId === 'undefined') {
        console.error('No hay carro seleccionado (Dual-State)');
        return;
    }

    const btnImprimirEtiquetas = document.getElementById('imprimir-etiquetas');
    if (!btnImprimirEtiquetas) return;

    try {
        // Deshabilitar el botón y mostrar estado de procesamiento
        btnImprimirEtiquetas.disabled = true;
        btnImprimirEtiquetas.classList.add('procesando');
        btnImprimirEtiquetas.textContent = 'Imprimiendo...';

        const colaboradorData = localStorage.getItem('colaboradorActivo');
        const colaborador = colaboradorData ? JSON.parse(colaboradorData) : null;

        if (!colaborador || !colaborador.id) {
            throw new Error('No se encontró información del colaborador activo');
        }

        // Obtener los artículos del carro para imprimir etiquetas
        const response = await fetch(`/api/produccion/carro/${carroId}/articulos-etiquetas`);

        if (!response.ok) {
            const errorData = await response.json().catch(() => ({}));
            throw new Error(errorData.error || `Error HTTP ${response.status}`);
        }

        const articulos = await response.json();

        const decisionFechas = await resolverFechasAntesDeImprimir(articulos, {
            conLote: false,
            fechasYaActivas: false
        });
        if (decisionFechas.accion === 'cancelar') {
            return;
        }

        // Imprimir etiquetas para cada artículo según su cantidad
        for (const articulo of articulos) {
            const llevaFecha = decisionFechas.modoFechas === 'todos' ||
                (decisionFechas.modoFechas === 'solo_marcados' && articulo.recordar_fecha_etiqueta === true);
            const payloadArt = {
                articulo: {
                    numero: articulo.articulo_numero,
                    nombre: articulo.descripcion,
                    codigo_barras: articulo.codigo_barras
                },
                cantidad: articulo.cantidad
            };
            if (llevaFecha && decisionFechas.fechas) {
                payloadArt.fechas = decisionFechas.fechas;
            }
            let imprimirResponse = await fetch('/api/produccion/articulos/imprimir-etiqueta', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payloadArt)
            }).catch(() => null);

            if (!imprimirResponse || !imprimirResponse.ok) {
                imprimirResponse = await fetch('http://localhost:3000/api/imprimir', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(payloadArt)
                });
            }

            if (!imprimirResponse.ok) {
                throw new Error(`Error al imprimir etiqueta para ${articulo.descripcion}`);
            }
        }

        // Mostrar notificación de éxito
        mostrarNotificacion('Etiquetas impresas correctamente');

    } catch (error) {
        console.error('Error al imprimir etiquetas:', error);
        mostrarNotificacion(`Error: ${error.message}`, true);
    } finally {
        // Restaurar el botón
        if (btnImprimirEtiquetas) {
            btnImprimirEtiquetas.disabled = false;
            btnImprimirEtiquetas.classList.remove('procesando');
            btnImprimirEtiquetas.textContent = 'Imprimir etiquetas';
        }
    }
}

// Hacer disponibles las funciones globalmente
window.marcarCarroPreparado = marcarCarroPreparado;
window.finalizarProduccion = finalizarProduccion;
window.asentarProduccion = finalizarProduccion; // Alias para compatibilidad
window.imprimirEtiquetasCarro = imprimirEtiquetasCarro;
window.actualizarVisibilidadBotones = actualizarVisibilidadBotones;

// Mantener compatibilidad con el nombre anterior
export const actualizarVisibilidadBotonPreparado = actualizarVisibilidadBotones;

/**
 * 📊 FUNCIÓN PARA CALCULAR MERMA/REDUCCIÓN POR COCCIÓN
 * Calcula dinámicamente la diferencia entre el peso en crudo y el peso final
 * Solo para carros de producción externa
 * 
 * ⚠️ VERSIÓN CON DEPURACIÓN AGRESIVA Y VISUALIZACIÓN FORZADA
 */
async function calcularMermaProduccion(carroId, mostrarPreviaCrudo = false) {
    console.log('🚀 [MERMA] ========================================');
    console.log('🚀 [MERMA] FUNCIÓN calcularMermaProduccion INICIADA');
    console.log('🚀 [MERMA] Carro ID:', carroId, 'Previa:', mostrarPreviaCrudo);
    console.log('🚀 [MERMA] ========================================');

    try {
        // PASO 1: Verificar elementos del DOM
        const inputKilos = document.getElementById('kilos-producidos');
        const calculoMerma = document.getElementById('calculo-merma');

        if (!inputKilos || !calculoMerma) {
            return;
        }

        // PASO 2: Obtener valor del input
        const valorInput = inputKilos.value.replace(',', '.');
        const kilosProducidos = parseFloat(valorInput);
        const tieneKilosValidos = !isNaN(kilosProducidos) && kilosProducidos > 0;

        // Si no hay valor válido y no estamos mostrando la previa en crudo, ocultar el cálculo
        if (!tieneKilosValidos && !mostrarPreviaCrudo) {
            calculoMerma.style.display = 'none';
            return;
        }

        console.log('✅ [MERMA-PASO-2] Continuando (tieneKilosValidos:', tieneKilosValidos, ')...');

        // PASO 3: Obtener colaborador
        console.log('🔍 [MERMA-PASO-3] Obteniendo colaborador...');
        const colaboradorData = localStorage.getItem('colaboradorActivo');
        console.log('🔍 [MERMA-PASO-3] Colaborador data:', colaboradorData);

        const colaborador = colaboradorData ? JSON.parse(colaboradorData) : null;
        console.log('🔍 [MERMA-PASO-3] Colaborador parseado:', colaborador);

        if (!colaborador) {
            console.error('❌ [MERMA-PASO-3] FALLO: No hay colaborador activo');
            // ⚠️ MOSTRAR PANEL AUNQUE FALLE
            calculoMerma.style.display = 'block';
            document.getElementById('total-crudo').textContent = 'N/A';
            document.getElementById('kilos-final').textContent = `${kilosProducidos.toFixed(2)} kg`;
            document.getElementById('diferencia-peso').textContent = 'N/A';
            document.getElementById('porcentaje-reduccion').textContent = 'N/A';
            return;
        }

        console.log('✅ [MERMA-PASO-3] Colaborador OK, ID:', colaborador.id);

        // PASO 4: Obtener peso del artículo base (INSUMOS A RETIRAR)
        console.log('🔍 [MERMA-PASO-4] Obteniendo peso artículo base mediante API articulos-resumen...');
        let pesoArticuloBase = 0;

        try {
            // 🎯 ESTRATEGIA PRINCIPAL: Consultar /api/produccion/carro/${carroId}/articulos-resumen directamente
            const resumenResponse = await fetch(`/api/produccion/carro/${carroId}/articulos-resumen?usuarioId=${colaborador.id}`);
            if (resumenResponse.ok) {
                const insumos = await resumenResponse.json();
                console.log(`✅ [MERMA-PASO-4] Insumos de receta obtenidos: ${insumos.length}`, insumos);
                for (const ins of insumos) {
                    const kTotales = parseFloat(ins.kilos_totales) || (parseFloat(ins.cantidad_total || 0) * (parseFloat(ins.kilos_unidad) || 1));
                    pesoArticuloBase += kTotales;
                    console.log(`   - Insumo ${ins.articulo_numero} (${ins.nombre}): ${kTotales} kg`);
                }
            } else {
                console.warn(`⚠️ [MERMA-PASO-4] Falló articulos-resumen (${resumenResponse.status}), intentando fallback`);
            }

            // Fallback si pesoArticuloBase sigue en 0: consultar stock_real_consolidado de la tabla del DOM
            if (pesoArticuloBase <= 0) {
                const tablaArticulos = document.querySelector('#resumen-articulos table tbody');
                if (tablaArticulos) {
                    const filas = tablaArticulos.querySelectorAll('tr');
                    console.log('🔍 [MERMA-PASO-4 Fallback] Artículos en tabla:', filas.length);
                    for (const fila of filas) {
                        const celdas = fila.querySelectorAll('td');
                        if (celdas.length >= 1) {
                            const codigo = celdas[0]?.textContent.trim();
                            const codigoCodificado = encodeURIComponent(codigo);
                            const stockResponse = await fetch(`/api/produccion/stock/${codigoCodificado}`);
                            if (stockResponse.ok) {
                                const stockData = await stockResponse.json();
                                const kilosUnidad = parseFloat(stockData.kilos_unidad || 0);
                                pesoArticuloBase += kilosUnidad;
                            }
                        }
                    }
                }
            }

            console.log(`✅ [MERMA-PASO-4] Peso total insumos base: ${pesoArticuloBase} kg`);
        } catch (error) {
            console.error('❌ [MERMA-PASO-4] ERROR:', error);
            console.error('❌ [MERMA-PASO-4] Stack:', error.stack);
        }

        // PASO 5: Obtener peso de ingredientes
        console.log('🔍 [MERMA-PASO-5] Obteniendo ingredientes personales...');
        let pesoIngredientes = 0;

        try {
            const urlIngredientes = `/api/produccion/carro/${carroId}/ingredientes?usuarioId=${colaborador.id}`;
            console.log('🔍 [MERMA-PASO-5] URL ingredientes:', urlIngredientes);

            const ingredientesResponse = await fetch(urlIngredientes);
            console.log('🔍 [MERMA-PASO-5] Response status:', ingredientesResponse.status);

            if (ingredientesResponse.ok) {
                const ingredientes = await ingredientesResponse.json();
                console.log('🔍 [MERMA-PASO-5] Total ingredientes:', ingredientes.length);

                const ingredientesPersonales = ingredientes.filter(ing => !ing.es_de_articulo_vinculado);
                console.log('🔍 [MERMA-PASO-5] Ingredientes personales:', ingredientesPersonales.length);

                pesoIngredientes = ingredientesPersonales.reduce((sum, ing) => {
                    const peso = parseFloat(ing.cantidad || 0);
                    console.log(`   - ${ing.nombre}: ${peso} kg`);
                    return sum + peso;
                }, 0);

                console.log(`✅ [MERMA-PASO-5] Peso total ingredientes: ${pesoIngredientes} kg`);
            }
        } catch (error) {
            console.error('❌ [MERMA-PASO-5] ERROR:', error);
            // Continuar con peso 0
        }

        // PASO 6: Calcular totales con signo real (sin enmascarar mermas negativas con Math.abs)
        const totalCrudo = pesoArticuloBase + pesoIngredientes;
        const diferenciaPeso = tieneKilosValidos ? (kilosProducidos - totalCrudo) : 0;
        const mermaRealPct = (tieneKilosValidos && totalCrudo > 0) ? (((totalCrudo - kilosProducidos) / totalCrudo) * 100) : 0;
        const ldnActivaNum = Number(window.carroActivoMetadata?.linea_negocio || 4);
        const esLinea4Activa = ldnActivaNum === 4;
        const esLinea5Activa = ldnActivaNum === 5;
        const esLinea6Activa = ldnActivaNum === 6;

        // PASO 7: Actualizar UI (SIEMPRE)
        document.getElementById('total-crudo').textContent = `${totalCrudo.toFixed(2)} kg`;
        document.getElementById('kilos-final').textContent = tieneKilosValidos ? `${kilosProducidos.toFixed(2)} kg` : 'Pendiente (ingrese kilos o barritas)';

        const spanDiferencia = document.getElementById('diferencia-peso');
        if (tieneKilosValidos) {
            spanDiferencia.textContent = `${diferenciaPeso > 0 ? '+' : ''}${diferenciaPeso.toFixed(2)} kg`;
            spanDiferencia.style.color = diferenciaPeso > 0.0001 ? '#dc2626' : (diferenciaPeso < 0 ? '#dc3545' : '#d97706');
        } else {
            spanDiferencia.textContent = '-';
            spanDiferencia.style.color = '#6c757d';
        }

        const spanPorcentaje = document.getElementById('porcentaje-reduccion');
        if (tieneKilosValidos) {
            spanPorcentaje.textContent = `${mermaRealPct.toFixed(2)}%`;
            spanPorcentaje.style.color = (mermaRealPct < -0.0001 || mermaRealPct > 15)
                ? '#dc2626'
                : (Math.abs(mermaRealPct) < 0.001 || mermaRealPct > 10 ? '#d97706' : '#16a34a');
        } else {
            spanPorcentaje.textContent = '-';
            spanPorcentaje.style.color = '#6c757d';
        }

        let alertaEl = document.getElementById('alerta-guardia-merma');
        if (!alertaEl) {
            alertaEl = document.createElement('div');
            alertaEl.id = 'alerta-guardia-merma';
            alertaEl.style.marginTop = '8px';
            calculoMerma.appendChild(alertaEl);
        }

        if (esLinea4Activa && tieneKilosValidos && totalCrudo > 0 && kilosProducidos > totalCrudo + 0.0001) {
            const sug10 = (kilosProducidos / 10) <= totalCrudo ? ` (¿quisiste ingresar <b>${(kilosProducidos / 10).toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} kg</b>?)` : '';
            alertaEl.style.display = 'block';
            alertaEl.innerHTML = `
                <div style="background:#fef2f2;border:1.5px solid #ef4444;color:#991b1b;padding:8px 10px;border-radius:6px;font-size:12px;line-height:1.4;font-weight:600;">
                    ⛔ <b>Merma negativa bloqueada:</b> ingresaste <b>${kilosProducidos.toFixed(2)} kg</b> sobre <b>${totalCrudo.toFixed(2)} kg</b> retirados${sug10}. Revisá la coma decimal antes de asentar.
                </div>
            `;
        } else if (esLinea5Activa && tieneKilosValidos && totalCrudo > 0 && kilosProducidos > totalCrudo + 0.0001) {
            const sugUn5 = kilosProducidos >= 10 ? Math.round(kilosProducidos) : 96;
            const sugKg5 = (sugUn5 * 0.05).toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
            alertaEl.style.display = 'block';
            alertaEl.innerHTML = `
                <div style="background:#fef2f2;border:1.5px solid #ef4444;color:#991b1b;padding:8px 10px;border-radius:6px;font-size:12px;line-height:1.4;font-weight:600;">
                    ⛔ <b>Asiento bloqueado en Barritas (Línea 5):</b> ingresaste <b>${kilosProducidos.toFixed(2)} kg</b> sobre <b>${totalCrudo.toFixed(2)} kg</b> de Masa de Entrada. ¿Quisiste ingresar <b>${sugUn5} barritas = ${sugKg5} kg</b> en el casillero de Unidades?
                </div>
            `;
        } else if (esLinea6Activa && tieneKilosValidos && totalCrudo > 0 && kilosProducidos > totalCrudo + 0.0001) {
            alertaEl.style.display = 'block';
            alertaEl.innerHTML = `
                <div style="background:#fef2f2;border:1.5px solid #ef4444;color:#991b1b;padding:8px 10px;border-radius:6px;font-size:12px;line-height:1.4;font-weight:600;">
                    ⛔ <b>Asiento bloqueado:</b> ingresaste <b>${kilosProducidos.toFixed(2)} kg</b> sobre <b>${totalCrudo.toFixed(2)} kg</b> de Masa Pre-Horno. Ingresá únicamente los kilos salidos de horno (sin coco ni pasas).
                </div>
            `;
        } else if (esLinea5Activa && tieneKilosValidos && totalCrudo > 0 && (() => {
            const tandas5 = Math.max(1, Math.round(totalCrudo / 5.39));
            const un5 = Math.round(kilosProducidos / 0.05);
            const unPorTanda5 = un5 / tandas5;
            return unPorTanda5 < 80 || unPorTanda5 > 108;
        })()) {
            const tandas5 = Math.max(1, Math.round(totalCrudo / 5.39));
            const un5 = Math.round(kilosProducidos / 0.05);
            alertaEl.style.display = 'block';
            alertaEl.innerHTML = `
                <div style="background:#fff7ed;border:1.5px solid #f97316;color:#9a3412;padding:7px 10px;border-radius:6px;font-size:12px;line-height:1.4;font-weight:600;">
                    ⚠️ <b>Rendimiento atípico (${un5} barritas — rango normal ${80 * tandas5} a ${108 * tandas5} barritas):</b> se solicitará doble confirmación al asentar.
                </div>
            `;
        } else if (esLinea4Activa && tieneKilosValidos && totalCrudo > 0 && (mermaRealPct > 15 || Math.abs(mermaRealPct) < 0.001)) {
            alertaEl.style.display = 'block';
            alertaEl.innerHTML = `
                <div style="background:#fff7ed;border:1.5px solid #f97316;color:#9a3412;padding:7px 10px;border-radius:6px;font-size:12px;line-height:1.4;font-weight:600;">
                    ⚠️ <b>Merma atípica (${mermaRealPct.toFixed(2)}%):</b> se solicitará doble confirmación de balanza al asentar.
                </div>
            `;
        } else if (esLinea6Activa && tieneKilosValidos && totalCrudo > 0 && (mermaRealPct < 5 || mermaRealPct > 25)) {
            alertaEl.style.display = 'block';
            alertaEl.innerHTML = `
                <div style="background:#fff7ed;border:1.5px solid #f97316;color:#9a3412;padding:7px 10px;border-radius:6px;font-size:12px;line-height:1.4;font-weight:600;">
                    ⚠️ <b>Merma de cocción atípica (${mermaRealPct.toFixed(2)}% — rango normal 5% a 25%):</b> se solicitará doble confirmación de balanza al asentar.
                </div>
            `;
        } else {
            alertaEl.style.display = 'none';
            alertaEl.innerHTML = '';
        }

        // ⚠️ FORZAR VISUALIZACIÓN DEL PANEL
        calculoMerma.style.display = 'block';
        console.log('✅ [MERMA-PASO-7] Panel mostrado con display: block');

        console.log('🎉 [MERMA] ========================================');
        console.log('🎉 [MERMA] CÁLCULO COMPLETADO EXITOSAMENTE');
        console.log('🎉 [MERMA] ========================================');

    } catch (error) {
        console.error('💥 [MERMA] ERROR CRÍTICO EN FUNCIÓN:', error);
        console.error('💥 [MERMA] Stack trace:', error.stack);

        // ⚠️ INCLUSO EN ERROR, MOSTRAR ALGO
        try {
            const calculoMerma = document.getElementById('calculo-merma');
            if (calculoMerma) {
                calculoMerma.style.display = 'block';
                document.getElementById('total-crudo').textContent = 'ERROR';
                document.getElementById('kilos-final').textContent = 'ERROR';
                document.getElementById('diferencia-peso').textContent = 'ERROR';
                document.getElementById('porcentaje-reduccion').textContent = 'ERROR';
            }
        } catch (e) {
            console.error('💥 [MERMA] No se pudo mostrar panel de error:', e);
        }
    }
}

// Hacer la función disponible globalmente
window.calcularMermaProduccion = calcularMermaProduccion;
window.revertirCarroPreparado = revertirCarroPreparado;

// Función para imprimir etiquetas con Lote del carro
export async function imprimirEtiquetasCarroConLote(carroIdParam) {
    const carroId = carroIdParam || document.getElementById('workspace-container')?.dataset?.carroId || sessionStorage.getItem('carroActivo');

    if (!carroId || carroId === 'null' || carroId === 'undefined') {
        console.error('No hay carro seleccionado (Dual-State)');
        return;
    }

    const btnImprimirEtiquetasLote = document.getElementById('imprimir-etiquetas-lote');
    if (!btnImprimirEtiquetasLote) return;

    try {
        // Deshabilitar el botón y mostrar estado de procesamiento
        btnImprimirEtiquetasLote.disabled = true;
        btnImprimirEtiquetasLote.classList.add('procesando');
        btnImprimirEtiquetasLote.textContent = 'Imprimiendo...';

        const colaboradorData = localStorage.getItem('colaboradorActivo');
        const colaborador = colaboradorData ? JSON.parse(colaboradorData) : null;

        if (!colaborador || !colaborador.id) {
            throw new Error('No se encontró información del colaborador activo');
        }

        // Obtener los artículos del carro para imprimir etiquetas
        const response = await fetch(`/api/produccion/carro/${carroId}/articulos-etiquetas`);

        if (!response.ok) {
            const errorData = await response.json().catch(() => ({}));
            throw new Error(errorData.error || `Error HTTP ${response.status}`);
        }

        const articulos = await response.json();

        const checkFechasLote = document.getElementById('check-fechas-lote');
        const incluirFechas = checkFechasLote ? checkFechasLote.checked : false;

        const decisionFechas = await resolverFechasAntesDeImprimir(articulos, {
            conLote: true,
            fechasYaActivas: incluirFechas
        });
        if (decisionFechas.accion === 'cancelar') {
            return;
        }

        if (decisionFechas.fechas) {
            console.log('📅 Fechas aplicadas para impresión con lote:', decisionFechas.modoFechas, decisionFechas.fechas);
        }

        // Imprimir etiquetas para cada artículo según su cantidad con lote
        for (const articulo of articulos) {
            const llevaFecha = decisionFechas.modoFechas === 'todos' ||
                (decisionFechas.modoFechas === 'solo_marcados' && articulo.recordar_fecha_etiqueta === true);
            const payloadLote = {
                articulo: {
                    numero: articulo.articulo_numero,
                    nombre: articulo.descripcion,
                    codigo_barras: articulo.codigo_barras
                },
                cantidad: articulo.cantidad,
                lote: `L-${carroId}`,
                fechas: (llevaFecha && decisionFechas.fechas) ? decisionFechas.fechas : null
            };
            let imprimirResponse = await fetch('/api/produccion/articulos/imprimir-etiqueta', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payloadLote)
            }).catch(() => null);

            if (!imprimirResponse || !imprimirResponse.ok) {
                imprimirResponse = await fetch('http://localhost:3000/api/imprimir', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(payloadLote)
                });
            }

            if (!imprimirResponse.ok) {
                throw new Error(`Error al imprimir etiqueta para ${articulo.descripcion}`);
            }
        }

        // Mostrar notificación de éxito
        mostrarNotificacion('Etiquetas impresas con lote correctamente');

    } catch (error) {
        console.error('Error al imprimir etiquetas con lote:', error);
        mostrarNotificacion(`Error: ${error.message}`, true);
    } finally {
        // Restaurar el botón
        if (btnImprimirEtiquetasLote) {
            btnImprimirEtiquetasLote.disabled = false;
            btnImprimirEtiquetasLote.classList.remove('procesando');
            btnImprimirEtiquetasLote.textContent = 'Imprimir con lote';
        }
    }
}

window.imprimirEtiquetasCarroConLote = imprimirEtiquetasCarroConLote;

/**
 * Imprime la etiqueta del Artículo Puente (ej: APTSPGXKPM) vinculado al carro de producción externa.
 */
export async function imprimirEtiquetaArticuloPuente(codigo, nombre, codigoBarras, carroIdParam) {
    try {
        const carroId = carroIdParam || document.getElementById('workspace-container')?.dataset?.carroId || sessionStorage.getItem('carroActivo');
        let cod = String(codigo || '').trim();
        let nom = String(nombre || '').trim();
        let bar = String(codigoBarras || '').trim();

        if (!cod) {
            mostrarNotificacion('No se encontró el código del Artículo Puente', true);
            return;
        }

        // Si falta el código de barras o el nombre, consultarlo en el catálogo de artículos
        if (!bar || !nom) {
            try {
                const resCat = await fetch('/api/produccion/articulos');
                if (resCat.ok) {
                    const dataCat = await resCat.json();
                    const lista = Array.isArray(dataCat) ? dataCat : (dataCat.data || dataCat.articulos || []);
                    const match = lista.find(a => String(a.codigo || a.numero || a.articulo_numero || '').trim() === cod);
                    if (match) {
                        bar = bar || match.codigo_barras || cod;
                        nom = nom || match.descripcion || match.nombre || cod;
                    }
                }
            } catch (e) {
                console.warn('No se pudo completar datos del Artículo Puente desde catálogo:', e);
            }
        }
        if (!bar) bar = cod;
        if (!nom) nom = cod;

        let cantidadImprimir = 1;
        let incluirLote = !!carroId;
        let incluirFechas = false;

        if (typeof Swal !== 'undefined') {
            const result = await Swal.fire({
                title: '🏷️ Imprimir Etiqueta — Artículo Puente',
                width: '480px',
                html: `
                    <div style="text-align:left; font-family:inherit;">
                        <div style="background:#eff6ff; border:1px solid #bfdbfe; border-radius:8px; padding:10px 12px; margin-bottom:14px;">
                            <div style="font-size:11.5px; font-weight:800; color:#1e40af; text-transform:uppercase;">🔗 Artículo Puente (Stock de Ventas)</div>
                            <div style="font-size:15px; font-weight:700; color:#0f172a; margin-top:3px;">[${cod}] ${nom}</div>
                            <div style="font-size:12px; color:#475569; margin-top:2px;">Código de barras: <strong>${bar}</strong></div>
                        </div>

                        <div style="display:flex; align-items:center; justify-content:space-between; margin-bottom:12px; background:#f8fafc; border:1px solid #e2e8f0; border-radius:8px; padding:10px 12px;">
                            <label for="swal-cant-etiquetas-puente" style="font-weight:700; font-size:13.5px; color:#0f172a;">
                                🔢 Cantidad de etiquetas:
                            </label>
                            <input id="swal-cant-etiquetas-puente"
                                   type="number"
                                   min="1"
                                   step="1"
                                   value="1"
                                   style="width:90px; padding:6px 10px; border:1.5px solid #94a3b8; border-radius:6px; font-size:15px; font-weight:700; text-align:center;" />
                        </div>

                        ${carroId ? `
                            <label style="display:flex; align-items:center; gap:8px; font-size:13px; color:#1e293b; cursor:pointer; margin-bottom:8px;">
                                <input type="checkbox" id="swal-check-lote-puente" checked style="width:16px; height:16px; cursor:pointer;" />
                                <span>Incluir número de lote (<strong>L-${carroId}</strong>)</span>
                            </label>
                        ` : ''}

                        <label style="display:flex; align-items:center; gap:8px; font-size:13px; color:#1e293b; cursor:pointer;">
                            <input type="checkbox" id="swal-check-fechas-puente" style="width:16px; height:16px; cursor:pointer;" />
                            <span>Incluir fecha de elaboración y vencimiento (+8 meses)</span>
                        </label>
                    </div>
                `,
                showCancelButton: true,
                confirmButtonText: '🖨️ Imprimir Etiqueta',
                cancelButtonText: 'Cancelar',
                confirmButtonColor: '#16a34a',
                cancelButtonColor: '#64748b',
                preConfirm: () => {
                    const cant = parseInt(document.getElementById('swal-cant-etiquetas-puente')?.value, 10);
                    if (!cant || isNaN(cant) || cant < 1) {
                        Swal.showValidationMessage('Ingrese una cantidad válida (mínimo 1).');
                        return false;
                    }
                    const chkLote = document.getElementById('swal-check-lote-puente');
                    const chkFechas = document.getElementById('swal-check-fechas-puente');
                    return {
                        cantidad: cant,
                        lote: chkLote ? chkLote.checked : false,
                        fechas: chkFechas ? chkFechas.checked : false
                    };
                }
            });

            if (!result.isConfirmed || !result.value) return;
            cantidadImprimir = result.value.cantidad;
            incluirLote = result.value.lote;
            incluirFechas = result.value.fechas;
        }

        let fechasPayload = null;
        if (incluirFechas) {
            const d = new Date();
            const elaboracion = `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()}`;
            const v = new Date();
            v.setMonth(v.getMonth() + 8);
            const vencimiento = `${String(v.getDate()).padStart(2, '0')}/${String(v.getMonth() + 1).padStart(2, '0')}/${v.getFullYear()}`;
            fechasPayload = { elaboracion, vencimiento };
        }

        const payload = {
            articulo: {
                numero: cod,
                nombre: nom,
                codigo_barras: bar
            },
            cantidad: cantidadImprimir
        };

        if (incluirLote && carroId) {
            payload.lote = `L-${carroId}`;
            if (fechasPayload) payload.fechas = fechasPayload;
        }

        let imprimirResponse = await fetch('/api/produccion/articulos/imprimir-etiqueta', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
        }).catch(() => null);

        if (!imprimirResponse || !imprimirResponse.ok) {
            imprimirResponse = await fetch('http://localhost:3000/api/imprimir', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload)
            });
        }

        if (!imprimirResponse.ok) {
            throw new Error(`Error al enviar etiqueta de ${cod} al servidor de impresión`);
        }

        mostrarNotificacion(`Etiqueta de ${cod} enviada a imprimir correctamente`);
    } catch (error) {
        console.error('Error al imprimir etiqueta del Artículo Puente:', error);
        mostrarNotificacion(`Error al imprimir etiqueta: ${error.message}`, true);
    }
}

window.imprimirEtiquetaArticuloPuente = imprimirEtiquetaArticuloPuente;
