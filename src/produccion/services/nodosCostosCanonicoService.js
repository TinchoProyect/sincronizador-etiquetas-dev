'use strict';

/**
 * ============================================================================
 * MOTOR MATEMÁTICO CANÓNICO DE NODOS + DISPARADOR POST-COMMIT AISLADO
 * ============================================================================
 * Single Source of Truth compartida por:
 *   - `costosGrafoService.js` (simularCascada / aplicarCascada)
 *   - `nodosBarrialesService.js` (calcularEstructuraCostosNodo / recalcularCascadaCatalogoNodos)
 *   - `nodosGobernanzaEscalableService.js`
 *   - `nodosCatalogoBaseSeederService.js`
 *
 * Blindaje Regla N° 0:
 *   - Jamás modifica filas B2B tradicionales ni listas mayoristas (`lista_id <> 8`).
 *   - `dispararCascadaNodosPostCommitAsync` corre post-commit con `setImmediate` + `try/catch`
 *     con `solo_canal_nodos: true` y `ninguna_lista_b2b: true`.
 *   - Costos <= 0 son ignorados con advertencia en log sin pisar precios existentes.
 */

const round2 = (n) => {
    const val = Number(n) || 0;
    return Math.round((val + Math.sign(val) * 1e-11) * 100) / 100;
};
const round4 = (n) => Number((Number(n) || 0).toFixed(4));

const ESCALA_MARGEN_LAMDA_PESO_DEFAULT = Object.freeze([
    { hasta_gramos: 150, margen_pct: 30 },
    { hasta_gramos: 300, margen_pct: 28 },
    { hasta_gramos: 600, margen_pct: 25 },
    { hasta_gramos: 1000, margen_pct: 25 },
    { hasta_gramos: null, margen_pct: 22 }
]);

function clonarEscalaMargenDefault() {
    return ESCALA_MARGEN_LAMDA_PESO_DEFAULT.map(t => ({ ...t }));
}

function normalizarEscalaMargenLamdaPeso(raw, opciones = {}) {
    const estricto = Boolean(opciones && opciones.estricto);
    if (!Array.isArray(raw) || raw.length === 0) {
        if (estricto) {
            throw new Error('Debés definir al menos 1 tramo para la escala de márgenes.');
        }
        return clonarEscalaMargenDefault();
    }

    const finitos = [];
    const vistosGramos = new Set();
    let abierto = null;

    for (let idx = 0; idx < raw.length; idx++) {
        const item = raw[idx];
        if (!item || typeof item !== 'object') {
            if (estricto) throw new Error(`Tramo #${idx + 1} inválido.`);
            continue;
        }
        const hgRaw = item.hasta_gramos;
        const esAbierto = hgRaw === null || hgRaw === undefined || String(hgRaw).trim() === '';
        const mgNum = Number(item.margen_pct);
        if (!Number.isFinite(mgNum) || mgNum < 0 || mgNum > 300) {
            if (estricto) throw new Error(`El margen porcentual del tramo #${idx + 1} debe estar entre 0% y 300%.`);
            continue;
        }
        const margenPct = round2(mgNum);

        if (esAbierto) {
            if (abierto !== null && estricto) {
                throw new Error('La escala admite un único tramo abierto final ("Más de X g").');
            }
            abierto = { hasta_gramos: null, margen_pct: margenPct };
        } else {
            const hgNum = Math.round(Number(hgRaw));
            if (!Number.isFinite(hgNum) || hgNum <= 0 || hgNum > 1000000) {
                if (estricto) throw new Error(`El límite en gramos del tramo #${idx + 1} debe ser mayor a 0.`);
                continue;
            }
            if (vistosGramos.has(hgNum)) {
                if (estricto) throw new Error(`El límite ${hgNum} g está duplicado en la escala.`);
                continue;
            }
            vistosGramos.add(hgNum);
            finitos.push({ hasta_gramos: hgNum, margen_pct: margenPct });
        }
    }

    finitos.sort((a, b) => a.hasta_gramos - b.hasta_gramos);

    if (estricto && !abierto) {
        throw new Error('La escala debe incluir un tramo abierto final ("Más de X g").');
    }

    if (finitos.length === 0 && !abierto) {
        if (estricto) throw new Error('La escala de márgenes quedó vacía.');
        return clonarEscalaMargenDefault();
    }

    if (!abierto && finitos.length > 0) {
        abierto = { hasta_gramos: null, margen_pct: finitos[finitos.length - 1].margen_pct };
    }

    return [...finitos, abierto];
}

function formatearPesoCortoEscala(gramos) {
    const g = Number(gramos);
    if (!Number.isFinite(g) || g <= 0) return '';
    if (g >= 1000 && g % 1000 === 0) return `${g / 1000} kg`;
    return `${g} g`;
}

function resolverMargenLamdaPorPeso(kilosUnidad, escalaRaw = null) {
    const kg = Math.max(0.001, Number(kilosUnidad || 0.25) || 0.25);
    const gramosEvaluados = Math.max(1, Math.round(kg * 1000));
    const escala = normalizarEscalaMargenLamdaPeso(escalaRaw, { estricto: false });

    let prevHasta = 0;
    for (const tramo of escala) {
        if (tramo.hasta_gramos !== null && gramosEvaluados <= tramo.hasta_gramos) {
            const etiquetaTramo = prevHasta === 0
                ? `≤ ${formatearPesoCortoEscala(tramo.hasta_gramos)}`
                : `${prevHasta + 1} g–${formatearPesoCortoEscala(tramo.hasta_gramos)}`;
            return {
                margen_pct: round2(tramo.margen_pct),
                hasta_gramos: tramo.hasta_gramos,
                gramos_evaluados: gramosEvaluados,
                etiqueta_tramo: etiquetaTramo
            };
        }
        if (tramo.hasta_gramos !== null) {
            prevHasta = tramo.hasta_gramos;
        }
    }

    const ultimo = escala[escala.length - 1] || { hasta_gramos: null, margen_pct: 22 };
    const etiquetaAbierta = prevHasta > 0
        ? `> ${formatearPesoCortoEscala(prevHasta)}`
        : 'Todos los pesos';
    return {
        margen_pct: round2(ultimo.margen_pct),
        hasta_gramos: null,
        gramos_evaluados: gramosEvaluados,
        etiqueta_tramo: etiquetaAbierta
    };
}

function normalizarAlicuotaFiscal(val, fallback = 0) {
    if (val === undefined || val === null || val === '') return Number(fallback);
    const num = Number(val);
    if (!Number.isFinite(num) || num < 0) return Number(fallback);
    return Number(Math.min(90, num).toFixed(2));
}

function normalizarModalidadOperativaNodo(raw) {
    const val = String(raw || '').trim().toUpperCase();
    if (val === 'ENVASADO_ORIGEN' || val === 'ENVASADO_DE_ORIGEN') {
        return 'ENVASADO_ORIGEN';
    }
    return 'FRACCIONADO_PLANTA';
}

function obtenerFactorNetoMargen(ivaPct = 21, iibbPct = 4) {
    const iva = normalizarAlicuotaFiscal(ivaPct, 21);
    const iibb = normalizarAlicuotaFiscal(iibbPct, 4);
    return Math.max(0.01, (1 / (1 + iva / 100)) - (iibb / 100));
}

function desglosarRetencionFiscalExcedente(excedenteBruto, ivaPct = 21, iibbPct = 4) {
    const iva = normalizarAlicuotaFiscal(ivaPct, 21);
    const iibb = normalizarAlicuotaFiscal(iibbPct, 4);
    const excedente = Math.max(0, Number(Number(excedenteBruto || 0).toFixed(2)));
    const factorNeto = obtenerFactorNetoMargen(iva, iibb);
    const gananciaNeta = Math.round(excedente * factorNeto);
    const retencionTotal = Math.max(0, Number((excedente - gananciaNeta).toFixed(2)));
    const iibbExcedente = Math.min(retencionTotal, Math.round(excedente * (iibb / 100)));
    const ivaExcedente = Math.max(0, Number((retencionTotal - iibbExcedente).toFixed(2)));

    return {
        excedente_bruto: excedente,
        ganancia_neta: gananciaNeta,
        retencion_fiscal_total: retencionTotal,
        iva_excedente: ivaExcedente,
        iibb_excedente: iibbExcedente,
        alicuota_iva_pct: iva,
        alicuota_iibb_pct: iibb,
        factor_neto: factorNeto
    };
}

function calcularEscaleraTiendaNodo({
    costoBaseLamda = 0,
    margenPct = 28,
    ivaPct = 21,
    iibbPct = 4
} = {}) {
    const base = Math.max(0, Math.round(Number(costoBaseLamda || 0)));
    const margen = Math.max(0, round2(Number(margenPct || 0)));
    const iva = normalizarAlicuotaFiscal(ivaPct, 21);
    const iibb = normalizarAlicuotaFiscal(iibbPct, 4);
    const factorNeto = obtenerFactorNetoMargen(iva, iibb);
    const precioTienda = base > 0 ? Math.max(base, Math.round(base * (1 + margen / 100))) : 0;
    const excedente = Math.max(0, precioTienda - base);
    const gananciaNeta = Math.round(excedente * factorNeto);
    const retencionUnitaria = Math.max(0, excedente - gananciaNeta);

    return {
        costo_base_lamda: base,
        margen_pct: margen,
        precio_tienda: precioTienda,
        ganancia_neta_nodo: gananciaNeta,
        retencion_fiscal_unitaria: retencionUnitaria,
        alicuota_iva_pct: iva,
        alicuota_iibb_pct: iibb
    };
}

/**
 * Resuelve siempre la tarifa `activo = true` vigente del colaborador,
 * mapeando incluso referencias a filas históricas inactivas (`activo = false`) al `usuario_id` dueño.
 *
 * @param {Object} fuentes - `{ tarifaMetaById, tarifaActivaPorUsuarioId, tarifaDefaultId, tarifaDefaultHora }`
 * @param {number|null} tarifaIdOpcional
 * @param {number|null} usuarioIdOpcional
 * @returns {{ tarifa_colaborador_id: number|null, valor_hora: number, usuario_id: number|null }}
 */
function resolverTarifaActivaColaborador(fuentes = {}, tarifaIdOpcional = null, usuarioIdOpcional = null) {
    const metaById = fuentes.tarifaMetaById instanceof Map ? fuentes.tarifaMetaById : new Map();
    const activaPorUsuario = fuentes.tarifaActivaPorUsuarioId instanceof Map ? fuentes.tarifaActivaPorUsuarioId : new Map();

    let usuarioId = usuarioIdOpcional ? Number(usuarioIdOpcional) : null;
    if (!usuarioId && tarifaIdOpcional) {
        const meta = metaById.get(Number(tarifaIdOpcional));
        if (meta && meta.usuario_id) {
            usuarioId = Number(meta.usuario_id);
        }
    }

    if (usuarioId && activaPorUsuario.has(usuarioId)) {
        const act = activaPorUsuario.get(usuarioId);
        return {
            tarifa_colaborador_id: Number(act.id),
            valor_hora: Number(act.valor_hora || 7000),
            usuario_id: usuarioId
        };
    }

    if (tarifaIdOpcional && metaById.has(Number(tarifaIdOpcional))) {
        const m = metaById.get(Number(tarifaIdOpcional));
        if (m.activo) {
            return {
                tarifa_colaborador_id: Number(m.id),
                valor_hora: Number(m.valor_hora || 7000),
                usuario_id: m.usuario_id ? Number(m.usuario_id) : null
            };
        }
    }

    if (fuentes.tarifaDefaultId && metaById.has(Number(fuentes.tarifaDefaultId))) {
        const def = metaById.get(Number(fuentes.tarifaDefaultId));
        return {
            tarifa_colaborador_id: Number(def.id),
            valor_hora: Number(def.valor_hora || 7000),
            usuario_id: def.usuario_id ? Number(def.usuario_id) : null
        };
    }

    for (const act of activaPorUsuario.values()) {
        if (Number(act.valor_hora || 0) > 0) {
            return {
                tarifa_colaborador_id: Number(act.id),
                valor_hora: Number(act.valor_hora),
                usuario_id: act.usuario_id ? Number(act.usuario_id) : null
            };
        }
    }

    return {
        tarifa_colaborador_id: tarifaIdOpcional ? Number(tarifaIdOpcional) : null,
        valor_hora: Number(fuentes.tarifaDefaultHora || 7000),
        usuario_id: usuarioId || null
    };
}

/**
 * Resuelve merma, segundos fallback, aplicación de envase y etiqueta desde `nodos_reglas_incidencias`.
 */
function resolverIncidenciasParametricasNodo({
    modalidadOperativa = 'FRACCIONADO_PLANTA',
    familiaBunkerId = null,
    flujoLamda = 2,
    esPackUnidades = false,
    kilosUnidad = 0.25,
    segundosMedidosPlanta = null,
    segundosGuardados = null,
    segundosPersonalizados = false,
    mermaGuardada = null,
    mermaPersonalizada = false,
    reglasIncidencias = []
} = {}) {
    const modalidad = normalizarModalidadOperativaNodo(modalidadOperativa);
    if (modalidad === 'ENVASADO_ORIGEN') {
        return {
            modalidad_operativa: 'ENVASADO_ORIGEN',
            merma_pct: 0,
            segundos_fraccionamiento: 0,
            aplica_envase: false,
            aplica_etiqueta: false,
            origen_segundos: 'ENVASADO_ORIGEN',
            margen_lamda_sugerido_pct: 25
        };
    }

    const kg = Math.max(0.001, Number(kilosUnidad || 0.25));
    const famId = familiaBunkerId ? Number(familiaBunkerId) : null;
    const flujoNum = Number(flujoLamda || 2);
    const esMixOGranola = flujoNum === 3 || flujoNum === 6;
    const activas = Array.isArray(reglasIncidencias)
        ? reglasIncidencias.filter(r => r && r.activo !== false)
        : [];

    const matcheaTramoPeso = (r) => {
        const kMin = Number(r.kilos_min ?? 0);
        const kMax = Number(r.kilos_max ?? 9999);
        return kg >= (kMin - 1e-6) && kg <= (kMax + 1e-6);
    };

    const reglaFamilia = famId
        ? (activas.find(r => Number(r.familia_bunker_id) === famId && Boolean(r.es_mix_o_granola) === esMixOGranola && matcheaTramoPeso(r))
            || activas.find(r => Number(r.familia_bunker_id) === famId && Boolean(r.es_mix_o_granola) === false && matcheaTramoPeso(r)))
        : null;
    const reglaGlobalPeso = activas.find(r => !r.familia_bunker_id && matcheaTramoPeso(r)) || null;

    let mermaPct;
    if (mermaPersonalizada && mermaGuardada !== null && mermaGuardada !== undefined && Number.isFinite(Number(mermaGuardada))) {
        mermaPct = Math.max(0, Math.min(50, round2(Number(mermaGuardada))));
    } else if (flujoNum === 5 || esPackUnidades) {
        mermaPct = 0;
    } else if (reglaFamilia && reglaFamilia.merma_fraccionamiento_pct !== null && reglaFamilia.merma_fraccionamiento_pct !== undefined) {
        mermaPct = Math.max(0, Math.min(50, round2(Number(reglaFamilia.merma_fraccionamiento_pct))));
    } else if (reglaGlobalPeso && reglaGlobalPeso.merma_fraccionamiento_pct !== null && reglaGlobalPeso.merma_fraccionamiento_pct !== undefined) {
        mermaPct = Math.max(0, Math.min(50, round2(Number(reglaGlobalPeso.merma_fraccionamiento_pct))));
    } else {
        mermaPct = 0.5;
    }

    let segundosFinal;
    let origenSegundos;
    if (segundosPersonalizados && segundosGuardados !== null && segundosGuardados !== undefined && Number(segundosGuardados) > 0) {
        segundosFinal = round2(Number(segundosGuardados));
        origenSegundos = 'PERSONALIZADO';
    } else if (segundosMedidosPlanta !== null && segundosMedidosPlanta !== undefined && Number(segundosMedidosPlanta) > 0) {
        segundosFinal = Math.max(15, Math.round(Number(segundosMedidosPlanta)));
        origenSegundos = 'METRICA_PLANTA';
    } else if (reglaFamilia && reglaFamilia.segundos_fraccionamiento_default !== null && reglaFamilia.segundos_fraccionamiento_default !== undefined && Number(reglaFamilia.segundos_fraccionamiento_default) > 0) {
        segundosFinal = round2(Number(reglaFamilia.segundos_fraccionamiento_default));
        origenSegundos = 'REGLA_FAMILIA';
    } else if (reglaGlobalPeso && reglaGlobalPeso.segundos_fraccionamiento_default !== null && reglaGlobalPeso.segundos_fraccionamiento_default !== undefined && Number(reglaGlobalPeso.segundos_fraccionamiento_default) > 0) {
        segundosFinal = round2(Number(reglaGlobalPeso.segundos_fraccionamiento_default));
        origenSegundos = 'REGLA_PESO_GLOBAL';
    } else {
        segundosFinal = kg <= 0.30 ? 90 : (kg <= 0.60 ? 120 : (kg <= 1.50 ? 150 : 180));
        origenSegundos = 'FALLBACK_PESO';
    }

    const margenSugerido = Number(
        reglaFamilia?.margen_lamda_default_pct
        ?? reglaGlobalPeso?.margen_lamda_default_pct
        ?? 25
    );

    return {
        modalidad_operativa: 'FRACCIONADO_PLANTA',
        merma_pct: mermaPct,
        segundos_fraccionamiento: segundosFinal,
        aplica_envase: true,
        aplica_etiqueta: true,
        origen_segundos: origenSegundos,
        margen_lamda_sugerido_pct: round2(margenSugerido)
    };
}

/**
 * Fórmula única canónica para Escalón 1 (`nodos_articulos_catalogo` + `Lista 8`).
 *   - Si `modalidad_operativa === 'ENVASADO_ORIGEN'`: fuerza merma=0, envase=0, etiqueta=0, segundos=0, MO=0.
 *   - Si `modalidad_operativa === 'FRACCIONADO_PLANTA'`:
 *       costo_insumo_fraccion = round2((costo_insumo_kg * kilos) / (1 - merma/100))
 *       costo_materia_y_empaque = round2(costo_insumo_fraccion + costo_envase + costo_etiqueta)
 *       precio_base_nodo_neto = round2(costo_materia_y_empaque * (1 + margen_lamda/100) + costo_mo)
 *       precio_base_nodo_final = Math.round(precio_base_nodo_neto * (1 + iva/100))
 */
function calcularCostoYPrecioCanonicoNodo(params = {}) {
    const modalidad = normalizarModalidadOperativaNodo(params.modalidad_operativa);
    const costoInsumoKg = Math.max(0, Number(params.costo_insumo_kg) || 0);
    const kilosUnidad = Math.max(0.001, Number(params.kilos_unidad) || 0.25);
    const margenLamdaPct = Math.max(-50, Math.min(500, Number(params.margen_lamda_pct ?? 25)));
    const ivaPct = normalizarAlicuotaFiscal(params.iva_pct ?? 21, 21);
    const iibbPct = normalizarAlicuotaFiscal(params.iibb_pct ?? 4, 4);
    const margenSugeridoGestorPct = Math.max(0, Number(params.margen_sugerido_gestor_pct ?? 28));

    let mermaPct = 0;
    let costoInsumoFraccion = 0;
    let costoEnvaseAplicado = 0;
    let costoEtiquetaAplicado = 0;
    let segundosFraccionamiento = 0;
    let valorHoraAplicado = Math.max(0, Number(params.valor_hora_aplicado ?? 7000));
    let costoManoObraAplicado = 0;

    if (modalidad === 'ENVASADO_ORIGEN') {
        mermaPct = 0;
        costoInsumoFraccion = round2(costoInsumoKg * kilosUnidad);
        costoEnvaseAplicado = 0;
        costoEtiquetaAplicado = 0;
        segundosFraccionamiento = 0;
        costoManoObraAplicado = 0;
    } else {
        mermaPct = Math.max(0, Math.min(50, Number(params.merma_fraccionamiento_pct ?? 0)));
        const factorMerma = Math.max(0.5, 1 - (mermaPct / 100));
        const costoBrutoFraccion = costoInsumoKg * kilosUnidad;
        costoInsumoFraccion = round2(costoBrutoFraccion / factorMerma);

        const costoEnvUnit = Math.max(0, Number(params.costo_envase_unitario) || 0);
        const cantEnvases = Math.max(0, Number(params.cantidad_envases_unidad ?? 1));
        const costoEnvExtra = Math.max(0, Number(params.costo_envase_extra ?? 0));
        costoEnvaseAplicado = params.costo_envase_total_override !== undefined && params.costo_envase_total_override !== null
            ? round2(Math.max(0, Number(params.costo_envase_total_override) || 0))
            : round2((costoEnvUnit * cantEnvases) + costoEnvExtra);

        const costoEtqUnit = Math.max(0, Number(params.costo_etiqueta_unitario ?? 0));
        const cantEtq = Math.max(0, Number(params.cantidad_etiquetas_unidad ?? 1));
        costoEtiquetaAplicado = params.costo_etiqueta_total_override !== undefined && params.costo_etiqueta_total_override !== null
            ? round2(Math.max(0, Number(params.costo_etiqueta_total_override) || 0))
            : round2(costoEtqUnit * cantEtq);

        segundosFraccionamiento = Math.max(0, Number(params.segundos_fraccionamiento ?? 0));
        costoManoObraAplicado = round2((segundosFraccionamiento / 3600) * valorHoraAplicado);
    }

    const costoMateriaYEmpaque = round2(costoInsumoFraccion + costoEnvaseAplicado + costoEtiquetaAplicado);
    const costoPuroTotal = round2(costoMateriaYEmpaque + costoManoObraAplicado);

    const gananciaLamdaBruta = round2(costoMateriaYEmpaque * (margenLamdaPct / 100));
    const precioBaseNodoNeto = round2(costoMateriaYEmpaque + gananciaLamdaBruta + costoManoObraAplicado);

    const montoIva = round2(precioBaseNodoNeto * (ivaPct / 100));
    const precioBaseNodoFinal = Math.round(precioBaseNodoNeto * (1 + (ivaPct / 100)));

    const montoIibb = round2(precioBaseNodoNeto * (iibbPct / 100));
    const gananciaLamdaNeta = round2(gananciaLamdaBruta - montoIibb);

    // Costo por kilo equivalente para que Lista 8 en bunker_lista_articulos reproduzca 1:1 el mismo precio_final
    const costoBaseSobrescritoLista8Kg = kilosUnidad > 0
        ? round4(costoMateriaYEmpaque / kilosUnidad)
        : costoMateriaYEmpaque;

    const calcMargenNodo = calcularEscaleraTiendaNodo({
        costoBaseLamda: precioBaseNodoFinal,
        margenPct: margenSugeridoGestorPct,
        ivaPct: params.alicuota_iva_margen_pct ?? 21,
        iibbPct: params.alicuota_iibb_margen_pct ?? 4
    });

    return {
        modalidad_operativa: modalidad,
        costo_insumo_kg: round2(costoInsumoKg),
        kilos_unidad: round4(kilosUnidad),
        merma_fraccionamiento_pct: round2(mermaPct),
        costo_insumo_fraccion: costoInsumoFraccion,
        costo_envase_aplicado: costoEnvaseAplicado,
        costo_etiqueta_aplicado: costoEtiquetaAplicado,
        segundos_fraccionamiento: round2(segundosFraccionamiento),
        valor_hora_aplicado: round2(valorHoraAplicado),
        costo_mano_obra_aplicado: costoManoObraAplicado,
        costo_materia_y_empaque: costoMateriaYEmpaque,
        costo_puro_total: costoPuroTotal,
        costo_base_sobrescrito_lista8_kg: costoBaseSobrescritoLista8Kg,
        margen_lamda_pct: round2(margenLamdaPct),
        ganancia_lamda_bruta: gananciaLamdaBruta,
        ganancia_lamda_neta: gananciaLamdaNeta,
        precio_base_nodo_neto: precioBaseNodoNeto,
        iva_pct: ivaPct,
        iibb_pct: iibbPct,
        monto_impuestos: montoIva,
        monto_iibb: montoIibb,
        precio_base_nodo_final: precioBaseNodoFinal,
        margen_sugerido_gestor_pct: calcMargenNodo.margen_pct,
        precio_sugerido_vecino: calcMargenNodo.precio_tienda,
        ganancia_unitaria_gestor: calcMargenNodo.ganancia_neta_nodo,
        retencion_fiscal_unitaria_margen: calcMargenNodo.retencion_fiscal_unitaria,
        alicuota_iva_margen_pct: calcMargenNodo.alicuota_iva_pct,
        alicuota_iibb_margen_pct: calcMargenNodo.alicuota_iibb_pct
    };
}

/**
 * Dispara en segundo plano (post-commit, 100% no bloqueante) la cascada de costos
 * Gobernanza humana (Etapa 1):
 * Por defecto NO muta precios comerciales de Nodos (`nodos_articulos_catalogo`, `Lista 8`,
 * `nodos_ofertas_gestor`) ni pisa `bunker_articulos.costo_base` en segundo plano.
 * Solo registra un aviso informativo y difiere cualquier actualización al Radar de Impacto,
 * donde el operador decide explícitamente qué listas mayoristas y qué Nodos abrir.
 * Únicamente ejecuta si se pasa `contexto.forzar_ejecucion_explicita === true`.
 */
function dispararCascadaNodosPostCommitAsync(disparador = {}, contexto = {}) {
    try {
        const tipo = String(disparador?.tipo || '').trim().toUpperCase();
        if (!tipo) return { ejecutado: false, diferido_al_radar: false };

        if (tipo === 'INGREDIENTE') {
            const ingId = Number(disparador.ingrediente_id || 0);
            const nuevoCosto = Number(disparador.nuevo_costo_patron);
            if (!ingId || !Number.isFinite(nuevoCosto) || nuevoCosto <= 0) {
                console.warn(`⚠️ [GOBERNANZA-NODOS] Disparador INGREDIENTE (#${ingId}) con costo <= 0 ignorado sin tocar precios.`);
                return { ejecutado: false, diferido_al_radar: false };
            }
        } else if (tipo === 'TARIFA_MANO_OBRA') {
            const nuevoVh = Number(disparador.nuevo_valor_hora);
            if (!Number.isFinite(nuevoVh) || nuevoVh <= 0) {
                console.warn('⚠️ [GOBERNANZA-NODOS] Disparador TARIFA_MANO_OBRA con valor_hora <= 0 ignorado sin tocar precios.');
                return { ejecutado: false, diferido_al_radar: false };
            }
        }

        if (contexto?.forzar_ejecucion_explicita !== true) {
            console.log(`ℹ️ [GOBERNANZA-NODOS] Cambio de costo detectado (${tipo} / ${contexto.origen || 'HOOK'}). Sin actualización automática de precios comerciales; disponible en Radar de Impacto.`);
            return { ejecutado: false, diferido_al_radar: true };
        }

        setImmediate(async () => {
            try {
                const db = require('../config/database');
                const costosGrafoService = require('./costosGrafoService');
                const res = await costosGrafoService.aplicarCascada(db, disparador, {
                    solo_canal_nodos: true,
                    persistir_costos_base_tecnicos: true,
                    ninguna_lista_b2b: true,
                    incluir_canal_nodos: true,
                    omitir_b2b_sync: true,
                    origen_cambio: String(contexto.origen || 'EJECUCION_EXPLICITA_NODOS').slice(0, 60),
                    usuario: String(contexto.usuario || 'OPERADOR').slice(0, 80)
                });
                const catMod = Number(res?.resumen?.catalogo_nodos_modificados || 0);
                const ofMod = Number(res?.resumen?.ofertas_nodos_modificadas || 0);
                if (catMod > 0 || ofMod > 0) {
                    console.log(`✅ [GOBERNANZA-NODOS] (${tipo} / ${contexto.origen || 'EXPLICITO'}) actualizó ${catMod} artículo(s) catálogo y ${ofMod} oferta(s) de Nodos.`);
                }
            } catch (asyncErr) {
                console.warn(`⚠️ [GOBERNANZA-NODOS] Error no bloqueante en cascada explícita (${tipo}):`, asyncErr.message);
            }
        });
        return { ejecutado: true, diferido_al_radar: false };
    } catch (syncErr) {
        console.warn('⚠️ [GOBERNANZA-NODOS] Error programando hook:', syncErr.message);
        return { ejecutado: false, diferido_al_radar: true };
    }
}

/**
 * Calcula la retención fiscal ítem por ítem alineada 1:1 con Factura B ARCA.
 * En lugar de aplicar `nodos_maestro.alicuota_iva_margen_pct` (21%) fijo a todo el pedido,
 * cada ítem usa su propia alícuota real (`item.alicuota_iva_pct` de `bunker_articulos.porcentaje_iva`).
 */
function calcularRetencionFiscalPorItemsPedido(items = [], {
    iibbPct = 4,
    ivaFallbackPct = 21,
    montoAjusteCredito = 0
} = {}) {
    const iibb = normalizarAlicuotaFiscal(iibbPct, 4);
    const ivaFb = normalizarAlicuotaFiscal(ivaFallbackPct, 21);

    const excedentes = (Array.isArray(items) ? items : []).map(it => {
        const subVec = Number(it.subtotal_vecino !== undefined ? it.subtotal_vecino : ((Number(it.precio_unitario_vecino || 0)) * (Number(it.cantidad || 0))));
        const subBase = Number(it.subtotal_base_lamda !== undefined ? it.subtotal_base_lamda : ((Number(it.precio_unitario_base_lamda || 0)) * (Number(it.cantidad || 0))));
        const excBruto = Math.max(0, Number((subVec - subBase).toFixed(2)));
        const ivaItem = normalizarAlicuotaFiscal(
            it.alicuota_iva_pct !== undefined && it.alicuota_iva_pct !== null ? it.alicuota_iva_pct : ivaFb,
            ivaFb
        );
        return { it, excBruto, ivaItem };
    });

    const totalExcSinAjuste = excedentes.reduce((acc, x) => acc + x.excBruto, 0);
    const ajuste = Math.max(0, Number(montoAjusteCredito || 0));

    let retIvaTotal = 0;
    let retIibbTotal = 0;
    let retFiscalTotal = 0;
    let ganProductosTotal = 0;
    let excedenteNetoTotal = 0;
    let pondIvaNumerador = 0;

    const itemsFiscales = excedentes.map(({ it, excBruto, ivaItem }) => {
        let excEfectivo = excBruto;
        if (ajuste > 0 && totalExcSinAjuste > 0 && excBruto > 0) {
            const proporcion = excBruto / totalExcSinAjuste;
            excEfectivo = Math.max(0, Number((excBruto - (ajuste * proporcion)).toFixed(2)));
        }
        const factorNeto = obtenerFactorNetoMargen(ivaItem, iibb);
        const ganNeta = Math.round(excEfectivo * factorNeto);
        const retTotal = Math.max(0, Number((excEfectivo - ganNeta).toFixed(2)));
        const retIibb = Math.min(retTotal, Math.round(excEfectivo * (iibb / 100)));
        const retIva = Math.max(0, Number((retTotal - retIibb).toFixed(2)));

        retIvaTotal += retIva;
        retIibbTotal += retIibb;
        retFiscalTotal += retTotal;
        ganProductosTotal += ganNeta;
        excedenteNetoTotal += excEfectivo;
        pondIvaNumerador += excEfectivo * ivaItem;

        return {
            ...it,
            alicuota_iva_pct: ivaItem,
            retencion_iva_item: retIva,
            retencion_iibb_item: retIibb,
            ganancia_item_gestor: ganNeta
        };
    });

    const alicEfectiva = excedenteNetoTotal > 0
        ? round2(pondIvaNumerador / excedenteNetoTotal)
        : ivaFb;

    return {
        items_fiscales: itemsFiscales,
        excedente_bruto: round2(excedenteNetoTotal),
        iva_excedente: round2(retIvaTotal),
        iibb_excedente: round2(retIibbTotal),
        retencion_fiscal_total: round2(retFiscalTotal),
        ganancia_neta: Math.round(ganProductosTotal),
        alicuota_iva_pct: alicEfectiva,
        alicuota_iibb_pct: iibb
    };
}

/**
 * ESCALÓN 1 — Único costo físico de producción en todo LAMDA (paridad exacta con Listas 1–7 de Búnker).
 * Sin mermas paralelas, sin etiquetas paralelas, sin tiempos separados de planta.
 */
function calcularCostoUnicoProduccionArticulo({
    art = {},
    costoBaseVivo = null,
    fuentesTarifas = null,
    modalidadOperativa = null,
    iibbPct = 4
} = {}) {
    const modalidad = normalizarModalidadOperativaNodo(modalidadOperativa || art.modalidad_operativa);
    const costoMercaderiaYEnvase = round2(Math.max(0, Number(
        costoBaseVivo !== null && costoBaseVivo !== undefined ? costoBaseVivo : (art.costo_base ?? 0)
    ) || 0));
    const ivaPct = normalizarAlicuotaFiscal(art.porcentaje_iva ?? art.iva_pct ?? 21, 21);

    const minsRaw = Number(art.minutos_mano_obra);
    const esSinMo = modalidad === 'ENVASADO_ORIGEN'
        || art.receta_dormida === true
        || !Number.isFinite(minsRaw)
        || minsRaw <= 0;

    let minutosManoObra = 0;
    let segundosFraccionamiento = 0;
    let valorHoraAplicado = 7000;
    let tarifaColaboradorId = art.tarifa_colaborador_id ? Number(art.tarifa_colaborador_id) : null;
    let costoManoObra = 0;

    if (!esSinMo) {
        minutosManoObra = round4(minsRaw);
        segundosFraccionamiento = round2(minutosManoObra * 60);
        const tarifa = resolverTarifaActivaColaborador(fuentesTarifas || {}, tarifaColaboradorId, null);
        tarifaColaboradorId = tarifa.tarifa_colaborador_id;
        valorHoraAplicado = round2(Number(tarifa.valor_hora || 7000));
        costoManoObra = round2((minutosManoObra / 60) * valorHoraAplicado);
    }

    let coberturaFiscalMonto = 0;
    if (art.compra_tiene_credito_fiscal === false && art.cobertura_fiscal_informal_activa === true && costoMercaderiaYEnvase > 0) {
        const modoCob = String(art.cobertura_fiscal_informal_modo || 'PARIDAD_GANANCIA').toUpperCase();
        if (modoCob === 'TASA_FIJA') {
            coberturaFiscalMonto = round2(costoMercaderiaYEnvase * (Math.max(0, Number(art.cobertura_fiscal_informal_pct || 0)) / 100));
        } else {
            const ivaDec = Math.max(0, ivaPct) / 100;
            const iibbDec = Math.max(0, Number(iibbPct ?? 4)) / 100;
            const denom = 1 - ivaDec - (iibbDec * (1 + ivaDec));
            const factor = denom > 0.05 ? (ivaDec / denom) : ivaDec;
            coberturaFiscalMonto = round2(costoMercaderiaYEnvase * factor);
        }
    }

    return {
        modalidad_operativa: modalidad,
        costo_mercaderia_y_envase: costoMercaderiaYEnvase,
        costo_mano_obra: costoManoObra,
        costo_puro_total: round2(costoMercaderiaYEnvase + costoManoObra),
        minutos_mano_obra: minutosManoObra,
        segundos_fraccionamiento: segundosFraccionamiento,
        tarifa_colaborador_id: tarifaColaboradorId,
        valor_hora_aplicado: valorHoraAplicado,
        iva_pct: ivaPct,
        cobertura_fiscal_monto: coberturaFiscalMonto
    };
}

/**
 * ESCALÓN 2 — Precio Base de una Tienda (Opción A confirmada: paridad exacta con Listas 1–7 de Búnker).
 *   Precio Base = (Mercadería y Envase × (1 + Margen LAMDA %) + Cobertura + Mano de Obra) × (1 + IVA %)
 */
function calcularPrecioBaseTiendaOpA({
    costoMercaderiaYEnvase = 0,
    costoManoObra = 0,
    margenLamdaPct = 25,
    ivaPct = 21,
    coberturaFiscalMonto = 0,
    iibbPct = 4
} = {}) {
    const cMerc = Math.max(0, round2(costoMercaderiaYEnvase));
    const cMo = Math.max(0, round2(costoManoObra));
    const cCob = Math.max(0, round2(coberturaFiscalMonto));
    const margen = Math.max(-50, Math.min(500, round2(margenLamdaPct)));
    const iva = normalizarAlicuotaFiscal(ivaPct, 21);
    const iibb = normalizarAlicuotaFiscal(iibbPct, 4);
    const gananciaLamdaBruta = round2(cMerc * (margen / 100));
    const neto = round2(cMerc + gananciaLamdaBruta + cCob + cMo);
    const precioBaseFinal = neto > 0 ? Math.round(neto * (1 + (iva / 100))) : 0;
    const montoIva = round2(neto * (iva / 100));
    const montoIibb = round2(neto * (iibb / 100));
    return {
        costo_mercaderia_y_envase: cMerc,
        costo_mano_obra_aplicado: cMo,
        costo_puro_total: round2(cMerc + cMo),
        margen_lamda_pct: margen,
        ganancia_lamda_bruta: gananciaLamdaBruta,
        ganancia_lamda_neta: round2(gananciaLamdaBruta - montoIibb),
        precio_base_nodo_neto: neto,
        iva_pct: iva,
        iibb_pct: iibb,
        monto_impuestos: montoIva,
        monto_iibb: montoIibb,
        precio_base_nodo_final: precioBaseFinal
    };
}

/**
 * ESCALÓN 3 — Ley Simbiótica Estricta (`PORCENTAJE` siempre):
 * Preserva `margen_gestor_pct` intacto, ajusta `precio_venta_vecino` y `ganancia_unitaria_gestor`,
 * y no enciende falsas alertas `alerta_cambio_costo`.
 */
function recalcularOfertaSimbioticaPorcentaje({
    baseFinal = 0,
    ofertaPrev = {},
    margenDefaultNodo = 28,
    ivaArticuloPct = 21,
    iibbPct = 4
} = {}) {
    const base = Math.max(0, Math.round(Number(baseFinal || 0)));
    const iva = normalizarAlicuotaFiscal(ivaArticuloPct, 21);
    const iibb = normalizarAlicuotaFiscal(iibbPct, 4);
    const rawMargen = (ofertaPrev && ofertaPrev.margen_gestor_pct !== undefined && ofertaPrev.margen_gestor_pct !== null && ofertaPrev.margen_gestor_pct !== '')
        ? Number(ofertaPrev.margen_gestor_pct)
        : Number(margenDefaultNodo ?? 28);
    const margenPct = Math.max(0, round2(Number.isFinite(rawMargen) ? rawMargen : Number(margenDefaultNodo ?? 28)));
    const precioTienda = base > 0 ? Math.max(base, Math.round(base * (1 + (margenPct / 100)))) : 0;
    const desglose = desglosarRetencionFiscalExcedente(Math.max(0, precioTienda - base), iva, iibb);

    return {
        modo_fijacion_precio: 'PORCENTAJE',
        alerta_cambio_costo: false,
        precio_tienda: precioTienda,
        margen_pct: margenPct,
        ganancia_neta_nodo: desglose.ganancia_neta,
        retencion_fiscal_unitaria: desglose.retencion_fiscal_total,
        alicuota_iva_pct: iva,
        alicuota_iibb_pct: iibb
    };
}

/**
 * Recalcula una oferta de nodo aplicando la Ley Simbiótica Estricta (`PORCENTAJE`).
 * Se conserva el nombre exportado por compatibilidad con llamadores existentes.
 */
function recalcularOfertaSegunModoGestor({
    baseFinal = 0,
    ofertaPrev = {},
    margenDefaultNodo = 28,
    ivaArticuloPct = 21,
    iibbPct = 4
} = {}) {
    return recalcularOfertaSimbioticaPorcentaje({
        baseFinal,
        ofertaPrev,
        margenDefaultNodo,
        ivaArticuloPct,
        iibbPct
    });
}

const MARGEN_LAMDA_BASE_ESTANDAR_PCT = 25;

/**
 * Jerarquía canónica de Margen LAMDA para una oferta Tienda × Producto:
 *   1. Excepción puntual cargada a mano para esa Tienda × Producto (`margen_lamda_override_pct`).
 *   2. Margen propio escalonado del producto (`nodos_articulos_catalogo.margen_lamda_pct != 25`).
 *   3. Margen general de la tienda (`nodos_maestro.margen_lamda_default_pct`).
 *   4. Fallback estándar (25%).
 */
function resolverMargenLamdaEfectivoOferta({
    margenLamdaOverridePct = null,
    margenLamdaProductoPct = null,
    margenLamdaDefaultNodoPct = null
} = {}) {
    if (margenLamdaOverridePct !== null && margenLamdaOverridePct !== undefined && String(margenLamdaOverridePct).trim() !== '') {
        const n = Number(margenLamdaOverridePct);
        if (Number.isFinite(n)) return round2(n);
    }
    if (margenLamdaProductoPct !== null && margenLamdaProductoPct !== undefined && String(margenLamdaProductoPct).trim() !== '') {
        const p = Number(margenLamdaProductoPct);
        if (Number.isFinite(p) && Math.abs(p - MARGEN_LAMDA_BASE_ESTANDAR_PCT) > 0.009) {
            return round2(p);
        }
    }
    if (margenLamdaDefaultNodoPct !== null && margenLamdaDefaultNodoPct !== undefined && String(margenLamdaDefaultNodoPct).trim() !== '') {
        const d = Number(margenLamdaDefaultNodoPct);
        if (Number.isFinite(d)) return round2(d);
    }
    return MARGEN_LAMDA_BASE_ESTANDAR_PCT;
}

module.exports = {
    round2,
    round4,
    MARGEN_LAMDA_BASE_ESTANDAR_PCT,
    resolverMargenLamdaEfectivoOferta,
    ESCALA_MARGEN_LAMDA_PESO_DEFAULT,
    normalizarEscalaMargenLamdaPeso,
    resolverMargenLamdaPorPeso,
    normalizarAlicuotaFiscal,
    normalizarModalidadOperativaNodo,
    obtenerFactorNetoMargen,
    desglosarRetencionFiscalExcedente,
    calcularEscaleraTiendaNodo,
    calcularRetencionFiscalPorItemsPedido,
    calcularCostoUnicoProduccionArticulo,
    calcularPrecioBaseTiendaOpA,
    recalcularOfertaSimbioticaPorcentaje,
    recalcularOfertaSegunModoGestor,
    resolverTarifaActivaColaborador,
    resolverIncidenciasParametricasNodo,
    calcularCostoYPrecioCanonicoNodo,
    dispararCascadaNodosPostCommitAsync
};
