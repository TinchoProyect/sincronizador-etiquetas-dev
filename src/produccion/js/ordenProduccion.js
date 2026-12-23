// Función para imprimir orden de producción
export async function imprimirOrdenProduccion() {
    const carroId = document.getElementById('workspace-container')?.dataset?.carroId || sessionStorage.getItem('carroActivo');
    if (!carroId) {
        console.error('No hay carro activo');
        return;
    }

    try {
        console.log('📄 Generando orden de producción para carro:', carroId);

        const colaboradorData = localStorage.getItem('colaboradorActivo');
        const colaborador = colaboradorData ? JSON.parse(colaboradorData) : null;

        if (!colaborador) {
            throw new Error('No se encontró información del colaborador activo');
        }

        // 🎯 OBTENER TIPO DE CARRO para personalizar el reporte
        let tipoCarro = 'interna';
        let estadoCarro = 'en_preparacion';
        try {
            const estadoResponse = await fetch(`/api/produccion/carro/${carroId}/estado`);
            if (estadoResponse.ok) {
                const estadoData = await estadoResponse.json();
                tipoCarro = estadoData.tipo_carro || 'interna';
                estadoCarro = estadoData.estado || 'en_preparacion';
                console.log(`📊 Tipo de carro: ${tipoCarro}, Estado: ${estadoCarro}`);
            }
        } catch (error) {
            console.warn('⚠️ No se pudo obtener tipo de carro, asumiendo interna');
        }

        // Obtener datos del carro usando consultas directas a las tablas
        const promesas = [
            obtenerArticulosCarro(carroId),
            obtenerOperario(colaborador.id),
            obtenerIngresosManuales(carroId),
            obtenerRecetasMixes(carroId),
            obtenerResumenIngredientes(carroId, colaborador.id),
            obtenerAjustesRecetaCarro(carroId),
            obtenerSustitucionesCarro(carroId)
        ];

        // 🎯 PARA CARROS EXTERNOS: Obtener artículos de producción externa (insumos a retirar)
        if (tipoCarro === 'externa') {
            promesas.push(obtenerArticulosExternos(carroId, colaborador.id));
        }

        const resultados = await Promise.all(promesas);

        const [articulosData, operarioData, ingresosData, mixesData, resumenIngredientesData, ajustesRecetaData, sustitucionesData, articulosExternosData] = resultados;

        console.log('📋 Artículos obtenidos:', articulosData);
        console.log('👤 Operario obtenido:', operarioData);
        console.log('📦 Ingresos manuales obtenidos:', ingresosData);
        console.log('🧪 Mixes obtenidos:', mixesData);
        console.log('🌿 Resumen de ingredientes obtenido:', resumenIngredientesData);
        if (tipoCarro === 'externa') {
            console.log('🚚 Artículos externos obtenidos:', articulosExternosData);
        }

        // Generar HTML de la orden
        const htmlOrden = generarHTMLOrden({
            carroId,
            operario: operarioData,
            articulos: articulosData,
            mixes: mixesData,
            ingresos: ingresosData,
            resumenIngredientes: resumenIngredientesData,
            articulosExternos: articulosExternosData || [],
            ajustesReceta: ajustesRecetaData || { overrides: [], historial: [] },
            sustitucionesData: sustitucionesData || { sustituciones: [], resumen_por_destino: {} },
            tipoCarro,
            estadoCarro,
            fecha: new Date()
        });

        // Imprimir directamente
        await imprimirHTML(htmlOrden);

        console.log('✅ Orden de producción enviada a impresora');

    } catch (error) {
        console.error('❌ Error al imprimir orden de producción:', error);
        alert('Error al imprimir orden de producción: ' + error.message);
    }
}

// Función para obtener artículos del carro
async function obtenerArticulosCarro(carroId) {
    try {
        const colaboradorData = localStorage.getItem('colaboradorActivo');
        const colaborador = colaboradorData ? JSON.parse(colaboradorData) : null;

        const response = await fetch(`/api/produccion/carro/${carroId}/articulos?usuarioId=${colaborador.id}`);
        if (!response.ok) {
            throw new Error('Error al obtener artículos del carro');
        }

        const articulos = await response.json();

        // Mapear los datos para que coincidan con el formato esperado en el HTML
        return articulos.map(art => ({
            articulo_numero: art.numero || art.articulo_numero,
            descripcion: art.descripcion,
            cantidad: art.cantidad
        }));
    } catch (error) {
        console.error('Error al obtener artículos:', error);
        throw error;
    }
}

// Función para obtener información del operario
async function obtenerOperario(usuarioId) {
    try {
        const colaboradorData = localStorage.getItem('colaboradorActivo');
        if (!colaboradorData) {
            return { nombre_completo: 'No disponible' };
        }

        const colaborador = JSON.parse(colaboradorData);
        console.log('📋 Datos del colaborador desde localStorage:', colaborador);

        // Intentar obtener información más completa del usuario desde la base de datos
        try {
            const response = await fetch(`/api/produccion/usuarios?rol=1&activo=true`);
            if (response.ok) {
                const usuarios = await response.json();
                const usuarioCompleto = usuarios.find(u => u.id === colaborador.id);

                if (usuarioCompleto) {
                    console.log('✅ Usuario encontrado en base de datos:', usuarioCompleto);
                    return {
                        nombre_completo: usuarioCompleto.nombre_completo,
                        id: usuarioCompleto.id
                    };
                }
            }
        } catch (dbError) {
            console.warn('⚠️ No se pudo obtener usuario desde BD, usando localStorage:', dbError);
        }

        // Si no se puede obtener desde BD, usar datos del localStorage
        console.log('📋 Usando datos del localStorage para operario');
        return {
            nombre_completo: colaborador.nombre_completo || colaborador.nombre || 'Usuario sin nombre',
            id: colaborador.id
        };
    } catch (error) {
        console.error('❌ Error al obtener operario:', error);
        return { nombre_completo: 'Error al obtener operario' };
    }
}

// Función para obtener el resumen de ingredientes (incluyendo vinculados para externos)
async function obtenerResumenIngredientes(carroId, usuarioId) {
    try {
        // Obtener ingredientes base
        const response = await fetch(`/api/produccion/carro/${carroId}/ingredientes?usuarioId=${usuarioId}`);
        if (!response.ok) {
            throw new Error('No se pudo obtener el resumen de ingredientes');
        }
        const ingredientesBase = await response.json();

        // 🎯 PARA CARROS EXTERNOS: Obtener también ingredientes vinculados
        let ingredientesVinculados = [];
        try {
            const responseVinculados = await fetch(`/api/produccion/carro/${carroId}/ingredientes-vinculados?usuarioId=${usuarioId}`);
            if (responseVinculados.ok) {
                ingredientesVinculados = await responseVinculados.json();
                // Marcar como vinculados
                ingredientesVinculados = ingredientesVinculados.map(ing => ({
                    ...ing,
                    es_de_articulo_vinculado: true
                }));
                console.log(`🔗 Ingredientes vinculados para PDF: ${ingredientesVinculados.length}`);
            }
        } catch (error) {
            console.warn('⚠️ No se pudieron obtener ingredientes vinculados:', error);
        }

        // Combinar ambos arrays
        return [...ingredientesBase, ...ingredientesVinculados];
    } catch (error) {
        console.error('❌ Error al obtener resumen de ingredientes:', error);
        return []; // Devolver array vacío en caso de error
    }
}


// Función para obtener ingresos manuales realizados (usando la misma fuente que la pantalla)
async function obtenerIngresosManuales(carroId) {
    try {
        console.log(`\n🔍 OBTENIENDO INGRESOS MANUALES PARA IMPRESIÓN`);
        console.log(`=======================================================`);
        console.log(`📦 Carro: ${carroId}`);

        // 🎯 USAR LA MISMA FUENTE QUE LA PANTALLA: endpoint del backend
        const response = await fetch(`/api/produccion/carro/${carroId}/ingresos-manuales`, {
            method: 'GET',
            headers: {
                'Content-Type': 'application/json'
            }
        });

        if (!response.ok) {
            console.warn(`⚠️ Error al obtener ingresos manuales del backend: ${response.status}`);
            return [];
        }

        const ingresosDelBackend = await response.json();
        console.log(`📦 Ingresos obtenidos del backend: ${ingresosDelBackend.length}`);
        console.log(`📦 Datos del backend:`, ingresosDelBackend);

        // 🔄 APLICAR EL MISMO FILTRO DE DUPLICADOS QUE LA PANTALLA
        const ingresosUnicosMap = new Map();
        ingresosDelBackend.forEach(ing => {
            const key = `${ing.articulo_numero || ing.articuloNumero}-${ing.kilos || ing.kilosTotales}-${ing.fecha || ing.fechaIngreso}-${ing.fuente_datos || ing.fuenteDatos}`;
            if (!ingresosUnicosMap.has(key)) {
                ingresosUnicosMap.set(key, ing);
            }
        });
        const ingresosUnicos = Array.from(ingresosUnicosMap.values());

        console.log(`🔍 Ingresos después de filtrar duplicados: ${ingresosUnicos.length}`);

        // 📋 CONVERTIR AL FORMATO ESPERADO POR EL INFORME IMPRESO
        const ingresosManuales = ingresosUnicos.map(ingreso => ({
            ingrediente_id: ingreso.ingrediente_id,
            articulo_descripcion: ingreso.articulo_nombre || ingreso.ingrediente_nombre || ingreso.articuloNombre || 'Artículo sin nombre',
            articulo_numero: ingreso.articulo_numero || ingreso.articuloNumero || '',
            codigo_barras: ingreso.codigo_barras || ingreso.codigoBarras || '',
            kilos_totales: parseFloat(ingreso.kilos || ingreso.kilosTotales || 0),
            cantidad_total: parseFloat(ingreso.cantidad || ingreso.cantidadUnidades || 0),
            tipo_articulo: ingreso.tipo_articulo || 'simple',
            fuente_datos: ingreso.fuente_datos || 'backend',
            fecha: ingreso.fecha || ingreso.fechaIngreso || new Date().toISOString(),
            ingrediente_destino_id: ingreso.ingrediente_destino_id || null,
            ingrediente_destino_nombre: ingreso.ingrediente_destino_nombre || null,
            sector_origen_codigo: ingreso.sector_origen_codigo || null,
            sector_origen_letra: ingreso.sector_origen_letra || null,
            sector_destino_codigo: ingreso.sector_destino_codigo || null,
            sector_destino_letra: ingreso.sector_destino_letra || null,
            stock_origen_actual: ingreso.stock_origen_actual !== undefined && ingreso.stock_origen_actual !== null ? parseFloat(ingreso.stock_origen_actual) : null,
            observaciones: ingreso.observaciones || null
        }));

        console.log(`\n📊 RESULTADO FINAL PARA IMPRESIÓN:`);
        console.log(`- Total de ingresos manuales: ${ingresosManuales.length}`);
        console.log(`- Datos para impresión:`, ingresosManuales);
        console.log(`=======================================================\n`);

        return ingresosManuales;

    } catch (error) {
        console.error('❌ Error al obtener ingresos manuales para impresión:', error);
        console.error('❌ Stack trace:', error.stack);

        // 🔄 FALLBACK: Intentar usar datos del array global si el backend falla
        console.log('🔄 Intentando fallback con array global...');
        try {
            if (typeof window.ingresosManualesDelCarro !== 'undefined') {
                const ingresosDelCarro = window.ingresosManualesDelCarro.filter(ingreso =>
                    ingreso.carroId && ingreso.carroId.toString() === carroId.toString()
                );

                return ingresosDelCarro.map(ingreso => ({
                    ingrediente_id: ingreso.ingrediente_id,
                    articulo_descripcion: ingreso.articuloNombre || 'Artículo',
                    articulo_numero: ingreso.articuloNumero || '',
                    codigo_barras: ingreso.codigoBarras || '',
                    kilos_totales: parseFloat(ingreso.kilosTotales || 0),
                    cantidad_total: parseFloat(ingreso.cantidadUnidades || 0),
                    tipo_articulo: 'simple',
                    fuente_datos: 'memoria',
                    fecha: ingreso.fechaIngreso || new Date().toISOString()
                }));
            }
        } catch (fallbackError) {
            console.error('❌ Error en fallback:', fallbackError);
        }

        return [];
    }
}

// Función para obtener recetas de mixes
async function obtenerRecetasMixes(carroId) {
    try {
        const colaboradorData = localStorage.getItem('colaboradorActivo');
        const colaborador = colaboradorData ? JSON.parse(colaboradorData) : null;

        const response = await fetch(`/api/produccion/carro/${carroId}/mixes?usuarioId=${colaborador.id}`);
        if (!response.ok) {
            return [];
        }

        const mixes = await response.json();
        console.log('🧪 Mixes obtenidos del carro:', mixes);

        // Para cada mix, obtener su composición detallada
        const mixesConRecetas = await Promise.all(mixes.map(async (mix) => {
            try {
                console.log(`🔍 Obteniendo composición para mix: ${mix.nombre} (ID: ${mix.id})`);

                // Obtener composición del mix
                const composicionResponse = await fetch(`/api/produccion/ingredientes/${mix.id}/composicion`);
                if (!composicionResponse.ok) {
                    console.warn(`⚠️ No se pudo obtener composición para mix ${mix.nombre}`);
                    return {
                        nombre_mix: mix.nombre,
                        cantidad_total: mix.cantidad,
                        receta_base_kg: 'N/A',
                        ingredientes: []
                    };
                }

                const { composicion, mix: mixInfo } = await composicionResponse.json();
                console.log(`📋 Composición obtenida para ${mix.nombre}:`, { composicion, mixInfo });

                if (composicion && composicion.length > 0) {
                    const recetaBaseKg = mixInfo.receta_base_kg || 10; // Default 10kg si no está definido

                    console.log(`📊 Mix ${mix.nombre}:`);
                    console.log(`- Cantidad a producir: ${mix.cantidad} kg`);
                    console.log(`- Receta base: ${recetaBaseKg} kg`);
                    console.log(`- Mostrando receta original (sin multiplicar por cantidad a producir)`);

                    return {
                        nombre_mix: mix.nombre,
                        cantidad_total: mix.cantidad,
                        receta_base_kg: recetaBaseKg,
                        ingredientes: composicion.map(ing => ({
                            ingrediente_id: ing.ingrediente_id ? Number(ing.ingrediente_id) : null,
                            nombre_ingrediente: ing.nombre_ingrediente,
                            cantidad_total: ing.cantidad, // Cantidad original de la receta base
                            unidad_medida: ing.unidad_medida,
                            sector_codigo: ing.sector_codigo || null,
                            sector_letra: ing.sector_letra || 'Sin sector'
                        }))
                    };
                }

                return {
                    nombre_mix: mix.nombre,
                    cantidad_total: mix.cantidad,
                    receta_base_kg: mixInfo.receta_base_kg || 'N/A',
                    ingredientes: []
                };
            } catch (error) {
                console.warn(`❌ Error al obtener composición para mix ${mix.nombre}:`, error);
                return {
                    nombre_mix: mix.nombre,
                    cantidad_total: mix.cantidad,
                    receta_base_kg: 'N/A',
                    ingredientes: []
                };
            }
        }));

        console.log('✅ Recetas de mixes procesadas:', mixesConRecetas);
        return mixesConRecetas;
    } catch (error) {
        console.error('❌ Error al obtener recetas de mixes:', error);
        return [];
    }
}

// 🎯 NUEVA FUNCIÓN: Obtener artículos de producción externa (insumos a retirar)
async function obtenerArticulosExternos(carroId, usuarioId) {
    try {
        const response = await fetch(`/api/produccion/carro/${carroId}/articulos-resumen?usuarioId=${usuarioId}`);
        if (!response.ok) {
            if (response.status === 404) {
                return [];
            }
            throw new Error('Error al obtener artículos externos');
        }
        return await response.json();
    } catch (error) {
        console.error('❌ Error al obtener artículos externos:', error);
        return [];
    }
}

// Obtener overrides puntuales e historial de ajustes de receta/insumos del carro (silencioso si falla)
async function obtenerAjustesRecetaCarro(carroId) {
    try {
        const res = await fetch(`/api/produccion/carro/${carroId}/ajustes-receta`);
        if (res.ok) return await res.json();
    } catch (_) {}
    return { overrides: [], historial: [] };
}

// Obtener sustituciones/remanentes activos del carro con sectores y netos de balanza
async function obtenerSustitucionesCarro(carroId) {
    try {
        const res = await fetch(`/api/produccion/carro/${carroId}/sustituciones`);
        if (res.ok) return await res.json();
    } catch (_) {}
    return { sustituciones: [], resumen_por_destino: {} };
}

// Helpers deterministas para orden y formato de sector físico en la hoja impresa
function normalizarSectorOrden(item) {
    const rawCodigo = item?.sector_codigo ? String(item.sector_codigo).trim().toUpperCase() : null;
    const rawLetra = item?.sector_letra ? String(item.sector_letra).trim() : null;
    if (!rawLetra || /^sin\s+sector$/i.test(rawLetra)) {
        return { codigo: null, etiqueta: 'Sin sector', corto: 'Sin sector' };
    }
    let codigo = rawCodigo;
    if (!codigo) {
        const m = rawLetra.match(/^([A-Z0-9]{1,2})\b/i);
        if (m) codigo = m[1].toUpperCase();
    }
    return {
        codigo,
        etiqueta: rawLetra,
        corto: codigo ? `Sector ${codigo}` : rawLetra
    };
}

function compararPorSector(a, b) {
    const sa = normalizarSectorOrden(a);
    const sb = normalizarSectorOrden(b);
    const aSin = sa.etiqueta === 'Sin sector';
    const bSin = sb.etiqueta === 'Sin sector';
    if (aSin && !bSin) return 1;
    if (!aSin && bSin) return -1;
    const cmpCod = String(sa.codigo || sa.etiqueta).localeCompare(String(sb.codigo || sb.etiqueta));
    if (cmpCod !== 0) return cmpCod;
    const nomA = String(a.nombre || a.nombre_ingrediente || '');
    const nomB = String(b.nombre || b.nombre_ingrediente || '');
    return nomA.localeCompare(nomB);
}

// Función para generar HTML de la orden
function generarHTMLOrden({ carroId, operario, articulos, mixes, ingresos, resumenIngredientes, articulosExternos, ajustesReceta, sustitucionesData, tipoCarro, estadoCarro, fecha }) {
    // 🔍 DEBUGGING STOCK REPORTE
    console.log("🔍 DEBUGGING STOCK REPORTE:");
    console.log("1. Resumen Ingredientes (Data Cruda):", resumenIngredientes);
    console.log("2. Ingresos Manuales (Data Cruda):", ingresos);
    console.log("3. Tipo de carro:", tipoCarro);
    console.log("4. Artículos externos:", articulosExternos);

    ingresos.forEach(ing => {
        const match = resumenIngredientes.find(r => r.id === ing.ingrediente_id);
        console.log(`👉 Cruce para ${ing.articulo_descripcion}:`);
        console.log(`   - ID Buscado: ${ing.ingrediente_id}`);
        console.log(`   - Match encontrado:`, match);
        console.log(`   - Stock en Match:`, match ? match.stock_actual : 'N/A');
    });

    const fechaFormateada = fecha.toLocaleString('es-AR', {
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit'
    });

    // 🎯 TÍTULO DINÁMICO según tipo de carro
    const tituloOrden = tipoCarro === 'externa'
        ? 'ORDEN DE PRODUCCIÓN EXTERNA'
        : 'ORDEN DE PRODUCCIÓN';

    return `
        <!DOCTYPE html>
        <html>
        <head>
            <meta charset="UTF-8">
            <title>${tituloOrden} - Carro ${carroId}</title>
            <style>
                @page { margin: 12mm; }
                body { 
                    font-family: Arial, sans-serif; 
                    font-size: 10px; 
                    line-height: 1.2;
                    margin: 0;
                    padding: 0;
                }
                .header { 
                    display: flex;
                    justify-content: space-between;
                    align-items: center;
                    border-bottom: 2px solid #000; 
                    padding-bottom: 6px; 
                    margin-bottom: 10px;
                }
                .header-title-container {
                    text-align: left;
                }
                .header h1 { 
                    margin: 0; 
                    font-size: 16px; 
                    font-weight: bold;
                }
                .empresa-logo-L {
                    width: 35px;
                    height: 35px;
                    object-fit: contain;
                    -webkit-print-color-adjust: exact;
                    print-color-adjust: exact;
                }
                .info-carro { 
                    margin-bottom: 10px; 
                    background: #f5f5f5; 
                    padding: 6px; 
                    border-radius: 3px;
                    font-size: 10px;
                }
                .seccion { 
                    margin-bottom: 12px; 
                    page-break-inside: avoid;
                }
                .seccion h2 { 
                    background: #333; 
                    color: white; 
                    padding: 4px 6px; 
                    margin: 0 0 6px 0; 
                    font-size: 12px;
                }
                table { 
                    width: 100%; 
                    border-collapse: collapse; 
                    margin-bottom: 6px;
                    font-size: 10px;
                }
                th, td { 
                    border: 1px solid #ddd; 
                    padding: 3px 4px; 
                    text-align: left;
                }
                th { 
                    background: #f0f0f0; 
                    font-weight: bold;
                    font-size: 10px;
                }
                .stock-anterior-header {
                    background: #ff9800 !important;
                    color: white !important;
                    font-weight: bold;
                }
                .stock-anterior-cell {
                    background: #fff3e0;
                    font-weight: bold;
                    font-size: 10px;
                }
                .receta-detalle { 
                    margin-left: 15px; 
                    margin-top: 5px;
                    background: #fafafa;
                    padding: 6px;
                    border-left: 2px solid #007bff;
                }
                .no-data { 
                    text-align: center; 
                    color: #666; 
                    font-style: italic; 
                    padding: 10px;
                    font-size: 10px;
                }
                /* 🎯 NUEVAS CLASES PARA VISIBILIDAD CRÍTICA */
                .font-x2 {
                    font-size: 20px !important;
                    line-height: 1.1;
                }
                .font-x2-bold {
                    font-size: 20px !important;
                    font-weight: bold;
                    line-height: 1.1;
                }
                /* Optimización de espacio para compensar fuentes grandes */
                td { padding-top: 2px; padding-bottom: 2px; }
                .sector-pill {
                    display: inline-block;
                    padding: 2px 6px;
                    border: 1.5px solid #111;
                    border-radius: 3px;
                    font-weight: bold;
                    font-size: 9.5px;
                    background: #f1f5f9;
                    color: #0f172a;
                    white-space: nowrap;
                    -webkit-print-color-adjust: exact;
                    print-color-adjust: exact;
                }
                .sector-pill-sin {
                    border-color: #94a3b8;
                    border-style: dashed;
                    color: #475569;
                    background: #ffffff;
                }
                .fila-remanente td {
                    background: #fffbeb !important;
                    -webkit-print-color-adjust: exact;
                    print-color-adjust: exact;
                }
                .nota-balanza {
                    font-size: 8.5px;
                    color: #92400e;
                    margin-top: 2px;
                }
            </style>
        </head>
        <body>
            <div class="header">
                <div class="header-title-container">
                    <h1>${tituloOrden}</h1>
                    ${tipoCarro === 'externa' ? '<p style="margin: 5px 0 0 0; font-size: 11px; color: #666;">Producción realizada fuera del taller</p>' : ''}
                </div>
                <img src="../img/isotipo_L_LAMDA.png" class="empresa-logo-L" alt="L">
            </div>
            
            <div class="info-carro">
                <strong>Carro ID:</strong> ${carroId}<br>
                <strong>Tipo:</strong> ${tipoCarro === 'externa' ? '🚚 Producción Externa' : '🏭 Producción Interna'}<br>
                <strong>Operario:</strong> ${operario?.nombre_completo || 'No disponible'}<br>
                <strong>Fecha y Hora:</strong> ${fechaFormateada}
            </div>

            ${(() => {
                const ovs = Array.isArray(ajustesReceta?.overrides) ? ajustesReceta.overrides : [];
                const hist = Array.isArray(ajustesReceta?.historial) ? ajustesReceta.historial : [];
                if (ovs.length === 0 && hist.length === 0) return '';
                const lineas = [];
                ovs.forEach(o => {
                    lineas.push(`⚡ <strong>${o.articulo_numero}</strong> — Reemplazo puntual solo para este carro${o.motivo ? ` (${o.motivo})` : ''}`);
                });
                hist.slice(0, 5).forEach(h => {
                    const alc = h.alcance === 'SOLO_ESTE_CARRO' ? 'Solo este carro' : 'Receta definitiva';
                    const deltas = Array.isArray(h.deltas_stock_json) && h.deltas_stock_json.length > 0
                        ? h.deltas_stock_json.map(d => `${d.nombre}: ${Number(d.delta_stock_sistema) > 0 ? '+' : ''}${Number(d.delta_stock_sistema)} ${d.unidad_medida || ''}`).join(', ')
                        : '';
                    lineas.push(`📝 <strong>${h.articulo_numero}</strong> [${alc}]${deltas ? ` — ${deltas}` : ''}`);
                });
                return `
                    <div style="margin-bottom:10px;padding:6px 8px;background:#fffbeb;border:1px solid #f59e0b;border-radius:3px;font-size:9.5px;">
                        <strong>🔧 Ajustes de insumo/receta registrados en este carro:</strong><br>
                        ${lineas.join('<br>')}
                    </div>
                `;
            })()}

            ${tipoCarro === 'externa' && articulosExternos && articulosExternos.length > 0 ? `
                <div class="seccion">
                    <h2>📦 INSUMOS A RETIRAR DEL DEPÓSITO</h2>
                    <p style="margin: 0 0 8px 0; font-size: 10px; color: #666;">
                        <em>Artículos intermedios que el operario retira del depósito para llevar a producción externa</em>
                    </p>
                    <table>
                        <thead>
                            <tr>
                                <th>Código</th>
                                <th>Artículo</th>
                                <th>Cantidad</th>
                                <th>Stock Disponible</th>
                            </tr>
                        </thead>
                        <tbody>
                            ${articulosExternos.map(art => `
                                <tr>
                                    <td>${art.articulo_numero}</td>
                                    <td>${art.nombre || 'Sin descripción'}</td>
                                    <td style="text-align: center; font-weight: bold;">${parseFloat(art.cantidad_total || 0).toFixed(2)}</td>
                                    <td style="text-align: center; ${parseFloat(art.stock_actual || 0) > 0 ? 'color: #28a745;' : 'color: #dc3545;'} font-weight: bold;">
                                        ${parseFloat(art.stock_actual || 0).toFixed(2)}
                                    </td>
                                </tr>
                            `).join('')}
                        </tbody>
                    </table>
                </div>
            ` : ''}

            <div class="seccion">
                <h2>🧾 ARTÍCULOS A PRODUCIR</h2>
                ${tipoCarro === 'externa' ? '<p style="margin: 0 0 8px 0; font-size: 10px; color: #666;"><em>Productos finales que se fabricarán con los insumos retirados</em></p>' : ''}
                ${articulos.length > 0 ? `
                    <table>
                        <thead>
                            <tr>
                                <th>Código</th>
                                <th>Descripción</th>
                                <th>Cantidad</th>
                            </tr>
                        </thead>
                        <tbody>
                            ${articulos.map(art => `
                                <tr>
                                    <td>${art.articulo_numero}</td>
                                    <td>${art.descripcion}</td>
                                    <td>${art.cantidad}</td>
                                </tr>
                            `).join('')}
                        </tbody>
                    </table>
                ` : '<div class="no-data">No hay artículos en el carro</div>'}
            </div>

            <div class="seccion">
                <h2>🥣 RECETAS DE MIXES</h2>
                ${mixes.length > 0 ? mixes.map(mix => {
        const cantidadTotal = parseFloat(mix.cantidad_total);
        const recetaBase = parseFloat(mix.receta_base_kg);

        const resto = cantidadTotal % recetaBase;
        const tieneResto = resto > 0.01;
        const esMenorQueBase = cantidadTotal < recetaBase;
        const resumenDestMap = sustitucionesData?.resumen_por_destino || {};

        const renderSectorPill = (ing) => {
            const sec = normalizarSectorOrden(ing);
            const cls = sec.etiqueta === 'Sin sector' ? 'sector-pill sector-pill-sin' : 'sector-pill';
            return `<span class="${cls}">${sec.corto}</span>`;
        };

        // Notas breves si algún componente del mix tiene remanente/sustitución en este carro
        const notasRemanenteMix = [];
        mix.ingredientes.forEach(ing => {
            const infoS = ing.ingrediente_id ? resumenDestMap[ing.ingrediente_id] : null;
            if (infoS && Number(infoS.sustituido_total || 0) > 0) {
                const origTxt = (infoS.items || []).map(it => {
                    const secO = normalizarSectorOrden({ sector_codigo: it.origen_sector_codigo, sector_letra: it.origen_sector_letra });
                    return `${Number(it.cantidad || 0).toFixed(2)} ${it.origen_unidad || 'kg'} de <strong>${it.origen_nombre}</strong> [${secO.corto}]`;
                }).join(' + ');
                notasRemanenteMix.push(`<strong>${ing.nombre_ingrediente}</strong> → pesar <strong>${Number(infoS.neto_a_pesar || 0).toFixed(2)} kg</strong> + ${origTxt} = <strong>${Number(infoS.requerido || 0).toFixed(2)} kg</strong>`);
            }
        });

        return `
                    <div style="margin-bottom: 12px;">
                        <strong>${mix.nombre_mix}</strong> (Cantidad a producir: ${cantidadTotal} kg)
                        
                        ${esMenorQueBase ? `
                            <br><em>Receta calculada para ${cantidadTotal} kg:</em>
                            <div class="receta-detalle" style="margin-top: 5px; padding: 6px;">
                                <table>
                                    <thead>
                                        <tr>
                                            <th style="width:72px;">Sector</th>
                                            <th>Ingrediente</th>
                                            <th>Cantidad</th>
                                            <th>Acumulado</th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        ${mix.ingredientes.map((ing, index, arr) => {
            const proporcion = cantidadTotal / recetaBase;
            const cantidadCalculada = parseFloat(ing.cantidad_total || 0) * proporcion;
            const acumulado = arr
                .slice(0, index + 1)
                .reduce((sum, i) => sum + (parseFloat(i.cantidad_total || 0) * proporcion), 0);
            return `
                                                <tr>
                                                    <td style="text-align:center;">${renderSectorPill(ing)}</td>
                                                    <td>${ing.nombre_ingrediente}</td>
                                                    <td class="font-x2" style="text-align: center;">${cantidadCalculada.toFixed(2)}</td>
                                                    <td class="font-x2-bold" style="text-align: center;">${acumulado.toFixed(2)}</td>
                                                </tr>
                                            `;
        }).join('')}
                                    </tbody>
                                </table>
                            </div>
                        ` : `
                            <br><em>Receta base para ${recetaBase} kg:</em>
                            <div class="receta-detalle" style="margin-top: 5px; padding: 6px;">
                                <table>
                                    <thead>
                                        <tr>
                                            <th style="width:72px;">Sector</th>
                                            <th>Ingrediente</th>
                                            <th>Cantidad</th>
                                            <th>Acumulado</th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        ${mix.ingredientes.map((ing, index, arr) => {
            const acumulado = arr
                .slice(0, index + 1)
                .reduce((sum, i) => sum + parseFloat(i.cantidad_total || 0), 0);
            return `
                                                <tr>
                                                    <td style="text-align:center;">${renderSectorPill(ing)}</td>
                                                    <td>${ing.nombre_ingrediente}</td>
                                                    <td class="font-x2" style="text-align: center;">${parseFloat(ing.cantidad_total || 0).toFixed(2)}</td>
                                                    <td class="font-x2-bold" style="text-align: center;">${acumulado.toFixed(2)}</td>
                                                </tr>
                                            `;
        }).join('')}
                                    </tbody>
                                </table>
                            </div>
                            
                            ${tieneResto ? `
                                <div style="margin-top: 8px; padding: 6px; background: #fff3cd; border-left: 3px solid #ffc107;">
                                    <strong style="color: #856404; font-size: 11px;">⚠️ RESTO: ${resto.toFixed(2)} kg</strong>
                                    <br><em style="font-size: 10px; color: #856404;">Receta para los ${resto.toFixed(2)} kg restantes:</em>
                                    <div style="margin-top: 4px;">
                                        <table style="background: white;">
                                            <thead>
                                                <tr style="background: #ffc107;">
                                                    <th style="color: #000; width:72px;">Sector</th>
                                                    <th style="color: #000;">Ingrediente</th>
                                                    <th style="color: #000;">Cantidad</th>
                                                    <th style="color: #000;">Acumulado</th>
                                                </tr>
                                            </thead>
                                            <tbody>
                                                ${mix.ingredientes.map((ing, index, arr) => {
            const proporcion = resto / recetaBase;
            const cantidadResto = parseFloat(ing.cantidad_total || 0) * proporcion;
            const acumuladoResto = arr
                .slice(0, index + 1)
                .reduce((sum, i) => sum + (parseFloat(i.cantidad_total || 0) * proporcion), 0);
            return `
                                                        <tr>
                                                            <td style="text-align:center;">${renderSectorPill(ing)}</td>
                                                            <td>${ing.nombre_ingrediente}</td>
                                                            <td class="font-x2" style="text-align: center;">${cantidadResto.toFixed(2)}</td>
                                                            <td class="font-x2-bold" style="text-align: center;">${acumuladoResto.toFixed(2)}</td>
                                                        </tr>
                                                    `;
        }).join('')}
                                            </tbody>
                                        </table>
                                    </div>
                                    <p style="margin: 4px 0 0 0; font-size: 9px; color: #856404; font-style: italic;">
                                        💡 Después de las tandas de ${recetaBase}kg, usar esta tabla para los ${resto.toFixed(2)}kg restantes.
                                    </p>
                                </div>
                            ` : ''}
                        `}
                        ${notasRemanenteMix.length > 0 ? `
                            <div style="margin-top:6px;padding:5px 8px;background:#fffbeb;border:1px solid #f59e0b;border-radius:3px;font-size:9.5px;color:#78350f;">
                                ⚡ <strong>Remanente / sustitución aplicada en este carro:</strong><br>
                                ${notasRemanenteMix.join('<br>')}
                            </div>
                        ` : ''}
                    </div>
                    `;
    }).join('') : '<div class="no-data">No hay mixes en este carro</div>'}
            </div>

            ${(() => {
            // 🎯 SECCIÓN DE INGREDIENTES NECESARIOS (con stock personal para externos)
            let htmlIngredientes = '';

            if (resumenIngredientes && resumenIngredientes.length > 0) {
                // Separar ingredientes según si son de artículos vinculados o no (excluyendo insumos de packaging)
                const ingredientesPersonales = resumenIngredientes.filter(ing => !ing.es_de_articulo_vinculado && !ing.es_insumo);
                const ingredientesLocales = resumenIngredientes.filter(ing => ing.es_de_articulo_vinculado && !ing.es_insumo);

                if (tipoCarro === 'externa') {
                    // 🚚 CARRO EXTERNO: Mostrar stock personal del operario
                    if (ingredientesPersonales.length > 0) {
                        htmlIngredientes += `
                            <div class="seccion">
                                <h2>🏠 INGREDIENTES PERSONALES DEL OPERARIO</h2>
                                <p style="margin: 0 0 8px 0; font-size: 10px; color: #666;">
                                    <em>Ingredientes que el operario gestiona en su stock personal (casa)</em>
                                </p>
                                <table>
                                    <thead>
                                        <tr>
                                            <th>Ingrediente</th>
                                            <th>Cantidad Necesaria</th>
                                            <th style="background: #e3f2fd;">Stock Actual (Operador)</th>
                                            <th>Estado</th>
                                            <th>Unidad</th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        ${ingredientesPersonales.map(ing => {
                            const cantidadNecesaria = parseFloat(ing.cantidad || 0);
                            const stockActual = parseFloat(ing.stock_actual || 0);
                            const diferencia = stockActual - cantidadNecesaria;
                            const tieneStock = diferencia >= -0.01;
                            const faltante = tieneStock ? 0 : Math.abs(diferencia);

                            return `
                                            <tr>
                                                <td><strong>${ing.nombre || 'Sin nombre'}</strong></td>
                                                <td style="text-align: center;">${cantidadNecesaria.toFixed(2)}</td>
                                                <td style="text-align: center; background: #e3f2fd; font-weight: bold; ${tieneStock ? 'color: #28a745;' : 'color: #dc3545;'}">
                                                    ${stockActual.toFixed(2)}
                                                </td>
                                                <td style="text-align: center; ${tieneStock ? 'color: #28a745;' : 'color: #dc3545;'}">
                                                    ${tieneStock ? '✅ Suficiente' : `❌ Faltan ${faltante.toFixed(2)}`}
                                                </td>
                                                <td style="text-align: center;">${ing.unidad_medida || ''}</td>
                                            </tr>
                                            `;
                        }).join('')}
                                    </tbody>
                                </table>
                                <p style="margin-top: 8px; font-size: 10px; color: #666; font-style: italic;">
                                    💡 <strong>Nota:</strong> El "Stock Actual (Operador)" muestra lo que el sistema registra que tiene en su casa.
                                </p>
                            </div>
                            `;
                    }

                    if (ingredientesLocales.length > 0) {
                        htmlIngredientes += `
                            <div class="seccion">
                                <h2>🏭 INGREDIENTES LOCALES DEL TALLER (TRAZABILIDAD)</h2>
                                <p style="margin: 0 0 8px 0; font-size: 10px; color: #666;">
                                    <em>Ingredientes que se usarán al volver al taller (stock del depósito)</em>
                                </p>
                                <table>
                                    <thead>
                                        <tr>
                                            <th>Ingrediente</th>
                                            <th style="text-align: center; background: #e3f2fd;">Stock Inicial</th>
                                            <th style="text-align: center; background: #fff3e0;">Gestión Manual</th>
                                            <th style="text-align: center;">Resultado Final</th>
                                            <th style="text-align: center;">Unidad</th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        ${ingredientesLocales.map(ing => {
                            // Calcular desglose de origen para locales
                            const manuales = ingresos ? ingresos.filter(m => m.ingrediente_id === ing.id) : [];
                            const totalManual = manuales.reduce((sum, m) => sum + parseFloat(m.kilos_totales || 0), 0);
                            const cantidadTotal = parseFloat(ing.cantidad || 0);

                            // El stock inicial (sistema) es la diferencia entre lo usado y lo agregado manualmente
                            const stockInicial = Math.max(0, cantidadTotal - totalManual);

                            return `
                                            <tr>
                                                <td><strong>${ing.nombre || 'Sin nombre'}</strong></td>
                                                <td style="text-align: center; background: #e3f2fd;">${stockInicial.toFixed(2)}</td>
                                                <td style="text-align: center; background: #fff3e0;">${totalManual > 0 ? totalManual.toFixed(2) : '-'}</td>
                                                <td style="text-align: center; font-weight: bold;">${cantidadTotal.toFixed(2)}</td>
                                                <td style="text-align: center;">${ing.unidad_medida || ''}</td>
                                            </tr>
                                            `;
                        }).join('')}
                                    </tbody>
                                </table>
                            </div>
                            `;
                    }
                } else {
                    // 🏭 CARRO INTERNO: HOJA DE RECOLECCIÓN DE INGREDIENTES (POR SECTOR)
                    const resumenDestMap = sustitucionesData?.resumen_por_destino || {};
                    const listaSustituciones = Array.isArray(sustitucionesData?.sustituciones) ? sustitucionesData.sustituciones : [];
                    const filasRecoleccion = [];

                    ingredientesPersonales.forEach(ing => {
                        const sec = normalizarSectorOrden(ing);
                        const cantReceta = parseFloat(ing.cantidad || 0);
                        const infoS = ing.id ? resumenDestMap[ing.id] : null;
                        const sustTotal = infoS ? parseFloat(infoS.sustituido_total || 0) : 0;
                        const aPesarNeto = sustTotal > 0 ? Math.max(0, cantReceta - sustTotal) : cantReceta;

                        let nota = '';
                        if (sustTotal > 0) {
                            const detOrig = (infoS.items || []).map(it => {
                                const secO = normalizarSectorOrden({ sector_codigo: it.origen_sector_codigo, sector_letra: it.origen_sector_letra });
                                return `+${Number(it.cantidad || 0).toFixed(2)} ${it.origen_unidad || ing.unidad_medida || ''} ${it.origen_nombre} [${secO.corto}]`;
                            }).join(', ');
                            nota = `Receta: ${cantReceta.toFixed(2)} | ${detOrig} → <strong>Pesar neto: ${aPesarNeto.toFixed(2)}</strong>`;
                        }

                        filasRecoleccion.push({
                            es_remanente: false,
                            sector_codigo: sec.codigo,
                            sector_letra: sec.etiqueta,
                            nombre: ing.nombre || 'Sin nombre',
                            cantidad: aPesarNeto,
                            unidad: ing.unidad_medida || 'Kilo',
                            nota
                        });
                    });

                    // Agregar cada remanente/sustituto en su propio sector físico de origen
                    listaSustituciones.forEach(s => {
                        const secO = normalizarSectorOrden({ sector_codigo: s.origen_sector_codigo, sector_letra: s.origen_sector_letra });
                        const secD = normalizarSectorOrden({ sector_codigo: s.destino_sector_codigo, sector_letra: s.destino_sector_letra });
                        const etiquetaCero = s.origen_barrio_a_cero ? ' — <strong>Barrer saldo a 0</strong>' : '';
                        filasRecoleccion.push({
                            es_remanente: true,
                            sector_codigo: secO.codigo,
                            sector_letra: secO.etiqueta,
                            nombre: s.origen_nombre,
                            cantidad: parseFloat(s.cantidad || 0),
                            unidad: s.origen_unidad || 'Kilo',
                            nota: `⚡ REMANENTE para <strong>${s.destino_nombre || '#' + s.destino_id}</strong> [${secD.corto}]${etiquetaCero}`
                        });
                    });

                    filasRecoleccion.sort(compararPorSector);

                    if (filasRecoleccion.length > 0) {
                        htmlIngredientes += `
                            <div class="seccion">
                                <h2>📍 HOJA DE RECOLECCIÓN DE INGREDIENTES (POR SECTOR)</h2>
                                <table>
                                    <thead>
                                        <tr>
                                            <th style="width: 115px;">Sector</th>
                                            <th>Ingrediente</th>
                                            <th style="text-align: center; width: 95px;">A Pesar / Retirar</th>
                                            <th style="text-align: center; width: 65px;">Unidad</th>
                                            <th>Detalle / Balanza</th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        ${filasRecoleccion.map(f => {
                                            const secCls = f.sector_letra === 'Sin sector' ? 'sector-pill sector-pill-sin' : 'sector-pill';
                                            return `
                                                <tr class="${f.es_remanente ? 'fila-remanente' : ''}">
                                                    <td><span class="${secCls}">${f.sector_letra}</span></td>
                                                    <td><strong>${f.es_remanente ? '🌾 ' : ''}${f.nombre}</strong></td>
                                                    <td style="text-align: center; font-weight: bold; font-size: 13px;">${f.cantidad.toFixed(2)}</td>
                                                    <td style="text-align: center;">${f.unidad}</td>
                                                    <td style="font-size: 9px;">${f.nota || '-'}</td>
                                                </tr>
                                            `;
                                        }).join('')}
                                    </tbody>
                                </table>
                            </div>
                        `;
                    }
                }
            }

            return htmlIngredientes;
        })()}

        ${(() => {
            // 📦 SECCIÓN DE INSUMOS NECESARIOS (PACKAGING) — Omitir por completo si el carro no lleva insumos
            const insumosRaw = resumenIngredientes ? resumenIngredientes.filter(ing => !!ing.es_insumo) : [];
            if (insumosRaw.length === 0) return '';
            const insumos = [...insumosRaw].sort(compararPorSector);

            return `
                <div class="seccion">
                    <h2>📦 INSUMOS NECESARIOS (PACKAGING)</h2>
                    <table>
                        <thead>
                            <tr>
                                <th style="width: 115px;">Sector</th>
                                <th>Insumo</th>
                                <th style="text-align: center;">Cantidad Necesaria</th>
                                <th style="text-align: center;">Stock Actual</th>
                                <th style="text-align: center;">Estado</th>
                                <th style="text-align: center;">Unidad</th>
                            </tr>
                        </thead>
                        <tbody>
                            ${insumos.map(ing => {
                                const sec = normalizarSectorOrden(ing);
                                const secCls = sec.etiqueta === 'Sin sector' ? 'sector-pill sector-pill-sin' : 'sector-pill';
                                const cantidadNecesaria = parseFloat(ing.cantidad || 0);
                                const stockActual = parseFloat(ing.stock_actual || 0);
                                const diferencia = stockActual - cantidadNecesaria;
                                const tieneStock = diferencia >= -0.01;
                                const faltante = tieneStock ? 0 : Math.abs(diferencia);
                                const unidadDisplay = ing.unidad_medida || 'u';

                                return `
                                    <tr>
                                        <td><span class="${secCls}">${sec.etiqueta}</span></td>
                                        <td><strong>${ing.nombre || 'Sin nombre'}</strong></td>
                                        <td style="text-align: center; font-weight: bold; font-size: 12px;">${cantidadNecesaria.toFixed(0)}</td>
                                        <td style="text-align: center; font-weight: bold; font-size: 11px; ${tieneStock ? 'color: #28a745;' : 'color: #dc3545;'}">
                                            ${stockActual.toFixed(0)}
                                        </td>
                                        <td style="text-align: center; ${tieneStock ? 'color: #28a745;' : 'color: #dc3545;'}">
                                            ${tieneStock ? '✅ Suficiente' : `❌ Faltan ${faltante.toFixed(0)}`}
                                        </td>
                                        <td style="text-align: center;">${unidadDisplay}</td>
                                    </tr>
                                `;
                            }).join('')}
                        </tbody>
                    </table>
                </div>
            `;
        })()}

            ${(() => {
            // Separar ingresos en dos categorías
            const ingresosArticulos = ingresos.filter(ing => ing.tipo_articulo !== 'sustitucion');
            const sustitucionesIngredientes = ingresos.filter(ing => ing.tipo_articulo === 'sustitucion');

            console.log('📊 Separación de ingresos para PDF:');
            console.log(`- Artículos: ${ingresosArticulos.length}`);
            console.log(`- Sustituciones: ${sustitucionesIngredientes.length}`);

            let html = '';

            // SECCIÓN A: INSUMOS / BULTOS AGREGADOS (Artículos)
            if (ingresosArticulos.length > 0) {
                html += `
                    <div class="seccion">
                        <h2>📦 INSUMOS / BULTOS AGREGADOS</h2>
                        <table>
                            <thead>
                                <tr>
                                    <th>Artículo</th>
                                    <th>Kilos</th>
                                    <th class="stock-anterior-header">⚠️ Stock Anterior</th>
                                    <th>Stock Nuevo</th>
                                </tr>
                            </thead>
                            <tbody>
                                ${ingresosArticulos.map(ing => {
                    let stockAnterior = 0;
                    let stockNuevo = 0;
                    let ingresoManual = parseFloat(ing.kilos_totales || 0);

                    if (ing.ingrediente_id && resumenIngredientes) {
                        const ingredienteResumen = resumenIngredientes.find(ri => ri.id === ing.ingrediente_id);
                        if (ingredienteResumen) {
                            // 🧮 LÓGICA CORREGIDA (SNAPSHOT)
                            // Stock Nuevo = Snapshot (Stock disponible para producción)
                            const stockSnapshot = parseFloat(ingredienteResumen.stock_snapshot || ingredienteResumen.stock_actual || 0);
                            stockNuevo = stockSnapshot;

                            // Stock Anterior = Snapshot - Manual
                            stockAnterior = stockNuevo - ingresoManual;
                        }
                    }

                    return `
                                    <tr>
                                        <td>${ing.articulo_descripcion}</td>
                                        <td>${ingresoManual.toFixed(2)}</td>
                                        <td class="stock-anterior-cell font-x2-bold">${stockAnterior.toFixed(2)}</td>
                                        <td>${stockNuevo.toFixed(2)}</td>
                                    </tr>
                                    `;
                }).join('')}
                            </tbody>
                        </table>
                    </div>
                    `;
            }

            // SECCIÓN B: REMANENTES Y SUSTITUCIONES REGISTRADAS
            const sustListStruct = Array.isArray(sustitucionesData?.sustituciones) ? sustitucionesData.sustituciones : [];
            const haySustituciones = sustListStruct.length > 0 || sustitucionesIngredientes.length > 0;
            if (haySustituciones) {
                const filasSust = sustListStruct.length > 0
                    ? sustListStruct.map(s => {
                        const secO = normalizarSectorOrden({ sector_codigo: s.origen_sector_codigo, sector_letra: s.origen_sector_letra });
                        const secD = normalizarSectorOrden({ sector_codigo: s.destino_sector_codigo, sector_letra: s.destino_sector_letra });
                        const clsO = secO.etiqueta === 'Sin sector' ? 'sector-pill sector-pill-sin' : 'sector-pill';
                        const clsD = secD.etiqueta === 'Sin sector' ? 'sector-pill sector-pill-sin' : 'sector-pill';
                        const saldoTxt = s.origen_barrio_a_cero
                            ? '⚡ Barrido a 0'
                            : `${Number(s.origen_stock_actual || 0).toFixed(2)} ${s.origen_unidad || ''}`;
                        return `
                            <tr class="fila-remanente">
                                <td><strong>${s.origen_nombre}</strong></td>
                                <td style="text-align: center;"><span class="${clsO}">${secO.etiqueta}</span></td>
                                <td style="text-align: center; font-weight: bold;">${Number(s.cantidad || 0).toFixed(2)} ${s.origen_unidad || ''}</td>
                                <td style="text-align: center;">${saldoTxt}</td>
                                <td style="background: #e3f2fd;">→ <strong>${s.destino_nombre || 'No especificado'}</strong> <span class="${clsD}">${secD.corto}</span></td>
                            </tr>
                        `;
                    }).join('')
                    : sustitucionesIngredientes.map(sust => {
                        const cantidad = parseFloat(sust.kilos_totales || 0);
                        const ingredienteOrigen = sust.articulo_descripcion || sust.ingrediente_nombre || 'Ingrediente sin nombre';
                        let ingredienteDestino = sust.ingrediente_destino_nombre || 'No especificado';
                        if (ingredienteDestino === 'No especificado' && sust.observaciones) {
                            const match = sust.observaciones.match(/cubrir\s+"?([^"(]+?)"?\s*\(ID:/i);
                            if (match && match[1]) ingredienteDestino = match[1].trim();
                        }
                        const secO = normalizarSectorOrden({ sector_codigo: sust.sector_origen_codigo, sector_letra: sust.sector_origen_letra });
                        const secD = normalizarSectorOrden({ sector_codigo: sust.sector_destino_codigo, sector_letra: sust.sector_destino_letra });
                        const clsO = secO.etiqueta === 'Sin sector' ? 'sector-pill sector-pill-sin' : 'sector-pill';
                        const clsD = secD.etiqueta === 'Sin sector' ? 'sector-pill sector-pill-sin' : 'sector-pill';
                        const saldoTxt = (sust.stock_origen_actual !== null && sust.stock_origen_actual !== undefined && sust.stock_origen_actual <= 0.005)
                            ? '⚡ Barrido a 0'
                            : (sust.stock_origen_actual !== null && sust.stock_origen_actual !== undefined ? Number(sust.stock_origen_actual).toFixed(2) : '-');
                        return `
                            <tr class="fila-remanente">
                                <td><strong>${ingredienteOrigen}</strong></td>
                                <td style="text-align: center;"><span class="${clsO}">${secO.etiqueta}</span></td>
                                <td style="text-align: center; font-weight: bold;">${cantidad.toFixed(2)}</td>
                                <td style="text-align: center;">${saldoTxt}</td>
                                <td style="background: #e3f2fd;">→ <strong>${ingredienteDestino}</strong> <span class="${clsD}">${secD.corto}</span></td>
                            </tr>
                        `;
                    }).join('');

                html += `
                    <div class="seccion">
                        <h2>🌾 REMANENTES Y SUSTITUCIONES REGISTRADAS</h2>
                        <table>
                            <thead>
                                <tr>
                                    <th>Ingrediente Utilizado</th>
                                    <th style="width: 110px;">Sector Origen</th>
                                    <th style="text-align: center;">Cantidad</th>
                                    <th style="text-align: center;">Saldo Origen</th>
                                    <th>Asignado a (Destino + Sector)</th>
                                </tr>
                            </thead>
                            <tbody>
                                ${filasSust}
                            </tbody>
                        </table>
                        <p style="margin-top: 6px; font-size: 9.5px; color: #666; font-style: italic;">
                            💡 <strong>Balanza:</strong> Los kilos de cada remanente ya están descontados en la columna "A Pesar / Retirar" del ingrediente principal.
                        </p>
                    </div>
                `;
            }

            // Si no hay ningún ingreso
            if (ingresosArticulos.length === 0 && !haySustituciones) {
                html += '<div class="no-data">No se realizaron ingresos manuales ni sustituciones</div>';
            }

            return html;
        })()}
        </body>
        </html>
    `;
}

// Función para imprimir HTML directamente
async function imprimirHTML(html) {
    // Crear ventana oculta para imprimir
    const ventanaImpresion = window.open('', '_blank', 'width=1,height=1');

    if (!ventanaImpresion) {
        throw new Error('No se pudo abrir ventana de impresión. Verifique que no esté bloqueada por el navegador.');
    }

    try {
        ventanaImpresion.document.write(html);
        ventanaImpresion.document.close();

        // Esperar a que se cargue el contenido
        await new Promise(resolve => {
            ventanaImpresion.onload = resolve;
            setTimeout(resolve, 1000); // Fallback
        });

        // Imprimir y cerrar
        ventanaImpresion.print();
        ventanaImpresion.close();

    } catch (error) {
        ventanaImpresion.close();
        throw error;
    }
}

// Hacer la función disponible globalmente
window.imprimirOrdenProduccion = imprimirOrdenProduccion;
