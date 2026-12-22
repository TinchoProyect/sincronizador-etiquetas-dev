'use strict';

/**
 * Módulo puro de validación de coherencia y conservación de kilos para "Abrir Caja".
 * Compartido entre el backend (`controllers/abrirCaja.js`) y scripts de auditoría/pruebas.
 *
 * Reglas:
 *  1. MISMO_ARTICULO: origen y destino no pueden ser el mismo SKU.
 *  2. PRODUCTO_PRINCIPAL_INCOMPATIBLE: ambos definen `articulo_principal` y difieren.
 *  3. ATRIBUTO_BUNKER_INCOMPATIBLE: ambos definen alguno de `EJES_COHERENCIA_ESTRICTO` y difieren.
 *  4. PESO_DESTINO_INVALIDO: si ambos tienen kilos > 0, el destino debe pesar estrictamente menos que la caja.
 *  5. CONSERVACION_KILOS_EXCEDIDA: unidades_por_caja * kilos_destino > kilos_caja * 1.02.
 *  6. MERMA_KILOS_ADVERTENCIA (warning no bloqueante): unidades_por_caja * kilos_destino < kilos_caja * 0.95.
 */

const EJES_COHERENCIA_ESTRICTO = ['tratamiento', 'variedad', 'conformacion', 'color'];
const TOLERANCIA_EXCESO = 1.02;
const UMBRAL_MERMA_ADVERTENCIA = 0.95;

function normalizarTextoBunker(texto) {
    if (!texto) return '';
    return String(texto)
        .trim()
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/ñ/g, 'n')
        .replace(/\s+/g, ' ');
}

function extraerAtributosBunker(art) {
    let pd = art && art.propiedades_dinamicas ? art.propiedades_dinamicas : null;
    if (typeof pd === 'string') {
        try {
            pd = JSON.parse(pd);
        } catch (_) {
            pd = null;
        }
    }

    const ejes = {};
    const ejesRaw = {};
    if (pd && pd.posiciones && typeof pd.posiciones === 'object') {
        for (const item of Object.values(pd.posiciones)) {
            if (!item || typeof item !== 'object') continue;
            const ejeKey = normalizarTextoBunker(item.eje);
            const valorRaw = item.valor ? String(item.valor).trim() : '';
            const valorNorm = normalizarTextoBunker(valorRaw);
            if (ejeKey && valorNorm) {
                ejes[ejeKey] = valorNorm;
                ejesRaw[ejeKey] = valorRaw;
            }
        }
    }

    const principalRaw = pd && pd.articulo_principal ? String(pd.articulo_principal).trim() : '';
    const principal = normalizarTextoBunker(principalRaw);

    return {
        principal,
        principalRaw,
        ejes,
        ejesRaw
    };
}

function formatearKg(val) {
    const n = Number(val);
    if (!Number.isFinite(n)) return '0';
    return Number(n.toFixed(2)).toString();
}

function validarCompatibilidadApertura(caja, unidad, unidadesPorCaja = 1, opts = {}) {
    const skuCaja = String(caja?.articulo_id || caja?.articulo_numero || '').trim();
    const skuUnid = String(unidad?.articulo_id || unidad?.articulo_numero || '').trim();
    const unidNum = Number(unidadesPorCaja);
    const validarUnidades = opts.validarCantidad !== false && Number.isFinite(unidNum) && unidNum >= 1;

    if (!skuCaja || !skuUnid) {
        return {
            ok: false,
            nivel: 'error',
            codigo: 'ARTICULO_FALTANTE',
            mensaje: 'Debe indicar la caja de origen y la fracción destino.',
            kilos_caja: 0,
            kilos_unidad: 0,
            kilos_salida: 0
        };
    }

    if (skuCaja.toUpperCase() === skuUnid.toUpperCase()) {
        return {
            ok: false,
            nivel: 'error',
            codigo: 'MISMO_ARTICULO',
            mensaje: 'La caja de origen y la fracción destino no pueden ser el mismo artículo.',
            kilos_caja: parseFloat(caja?.kilos_unidad) || 0,
            kilos_unidad: parseFloat(unidad?.kilos_unidad) || 0,
            kilos_salida: 0
        };
    }

    const kilosCaja = parseFloat(caja?.kilos_unidad) || 0;
    const kilosUnid = parseFloat(unidad?.kilos_unidad) || 0;
    const kilosSalida = validarUnidades ? (unidNum * kilosUnid) : 0;

    // 1. Coherencia de artículo principal
    const attrCaja = extraerAtributosBunker(caja);
    const attrUnid = extraerAtributosBunker(unidad);

    if (attrCaja.principal && attrUnid.principal && attrCaja.principal !== attrUnid.principal) {
        return {
            ok: false,
            nivel: 'error',
            codigo: 'PRODUCTO_PRINCIPAL_INCOMPATIBLE',
            mensaje: `Producto incompatible: la caja es "${attrCaja.principalRaw}" y el destino es "${attrUnid.principalRaw}".`,
            eje: 'articulo_principal',
            kilos_caja: kilosCaja,
            kilos_unidad: kilosUnid,
            kilos_salida: kilosSalida
        };
    }

    // 2. Coherencia estricta de ejes Búnker presentes en ambos artículos
    for (const eje of EJES_COHERENCIA_ESTRICTO) {
        if (attrCaja.ejes[eje] && attrUnid.ejes[eje] && attrCaja.ejes[eje] !== attrUnid.ejes[eje]) {
            const labelEje = eje.charAt(0).toUpperCase() + eje.slice(1);
            return {
                ok: false,
                nivel: 'error',
                codigo: 'ATRIBUTO_BUNKER_INCOMPATIBLE',
                eje,
                valor_caja: attrCaja.ejesRaw[eje],
                valor_unidad: attrUnid.ejesRaw[eje],
                mensaje: `Atributo incompatible (${labelEje}): la caja es "${attrCaja.ejesRaw[eje]}" y el destino es "${attrUnid.ejesRaw[eje]}".`,
                kilos_caja: kilosCaja,
                kilos_unidad: kilosUnid,
                kilos_salida: kilosSalida
            };
        }
    }

    // 3. Conservación de kilos (si ambos artículos declaran kilos_unidad > 0)
    if (kilosCaja > 0 && kilosUnid > 0) {
        if (kilosUnid >= kilosCaja) {
            return {
                ok: false,
                nivel: 'error',
                codigo: 'PESO_DESTINO_INVALIDO',
                mensaje: `Peso inválido: la fracción destino (${formatearKg(kilosUnid)} kg) debe pesar estrictamente menos que la caja de origen (${formatearKg(kilosCaja)} kg).`,
                kilos_caja: kilosCaja,
                kilos_unidad: kilosUnid,
                kilos_salida: kilosSalida
            };
        }

        if (validarUnidades && kilosSalida > (kilosCaja * TOLERANCIA_EXCESO)) {
            return {
                ok: false,
                nivel: 'error',
                codigo: 'CONSERVACION_KILOS_EXCEDIDA',
                mensaje: `Balance de kilos excedido: ${formatearKg(kilosCaja)} kg ➜ ${unidNum} × ${formatearKg(kilosUnid)} kg = ${formatearKg(kilosSalida)} kg (supera el peso de la caja).`,
                kilos_caja: kilosCaja,
                kilos_unidad: kilosUnid,
                kilos_salida: kilosSalida
            };
        }

        if (validarUnidades && kilosSalida < (kilosCaja * UMBRAL_MERMA_ADVERTENCIA)) {
            return {
                ok: true,
                nivel: 'warning',
                codigo: 'MERMA_KILOS_ADVERTENCIA',
                mensaje: `Atención: salen ${formatearKg(kilosSalida)} kg de una caja de ${formatearKg(kilosCaja)} kg (${unidNum} × ${formatearKg(kilosUnid)} kg). Verificá si falta sumar unidades.`,
                kilos_caja: kilosCaja,
                kilos_unidad: kilosUnid,
                kilos_salida: kilosSalida
            };
        }
    }

    return {
        ok: true,
        nivel: 'ok',
        codigo: 'OK',
        mensaje: (kilosCaja > 0 && kilosUnid > 0 && validarUnidades)
            ? `Balance válido: ${formatearKg(kilosCaja)} kg ➜ ${unidNum} × ${formatearKg(kilosUnid)} kg = ${formatearKg(kilosSalida)} kg.`
            : 'Compatibilidad verificada.',
        kilos_caja: kilosCaja,
        kilos_unidad: kilosUnid,
        kilos_salida: kilosSalida
    };
}

module.exports = {
    EJES_COHERENCIA_ESTRICTO,
    normalizarTextoBunker,
    extraerAtributosBunker,
    validarCompatibilidadApertura
};
