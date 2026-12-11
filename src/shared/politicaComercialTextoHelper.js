/**
 * Helper Canónico de Leyendas y Referencias de Políticas Comerciales por Volumen (LAMDA)
 * Isomórfico (Node.js + Navegador) — Single Source of Truth para PDFs, Presupuestos,
 * Portal B2B, App Móvil, CRM WhatsApp y Contexto Determinista del Agente IA.
 *
 * REGLA DE NEGOCIO:
 * - Si el cliente/lista NO posee una política de volumen activa (o está EXCLUIDO),
 *   no inventa ni promete descuentos por volumen.
 * - Cuando la base de evaluación es NETO (antes de IVA), aclara siempre explícitamente
 *   que el umbral es NETO antes de IVA y, en vistas/documentos con precios FINALES (c/IVA),
 *   acompaña la referencia orientativa equivalente con IVA 21% (aclarando variación 10,5%/21%).
 */
(function (root, factory) {
    if (typeof module === 'object' && module.exports) {
        module.exports = factory();
    } else {
        root.PoliticaComercialTextoHelper = factory();
    }
}(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : this), function () {
    'use strict';

    function calcularReferenciaConIva(montoNeto, alicuotaPct = 21) {
        const neto = Number(montoNeto) || 0;
        const alic = Number(alicuotaPct);
        const tasa = Number.isFinite(alic) ? alic : 21;
        return Math.round(neto * (1 + tasa / 100));
    }

    function formatearMonedaEntera(valor) {
        const num = Number(valor) || 0;
        const esEntero = Math.abs(num - Math.round(num)) < 0.005;
        return '$' + num.toLocaleString('es-AR', {
            minimumFractionDigits: esEntero ? 0 : 2,
            maximumFractionDigits: esEntero ? 0 : 2
        });
    }

    function formatearMonedaDec(valor) {
        const num = Number(valor) || 0;
        return '$' + num.toLocaleString('es-AR', {
            minimumFractionDigits: 2,
            maximumFractionDigits: 2
        });
    }

    function formatearPorcentaje(pct) {
        const num = Number(pct) || 0;
        const esEntero = Math.abs(num - Math.round(num)) < 0.005;
        return num.toLocaleString('es-AR', {
            minimumFractionDigits: 0,
            maximumFractionDigits: esEntero ? 0 : 1
        });
    }

    function normalizarPoliticaInput(politicaInfoOrPolitica) {
        if (!politicaInfoOrPolitica || typeof politicaInfoOrPolitica !== 'object') {
            return null;
        }

        const esWrapper = ('tiene_politica' in politicaInfoOrPolitica) || ('politica' in politicaInfoOrPolitica);
        const pol = esWrapper ? politicaInfoOrPolitica.politica : politicaInfoOrPolitica;
        const excepcion = politicaInfoOrPolitica.excepcion
            || (Array.isArray(pol?.excepciones) && pol.excepciones.length === 1 ? pol.excepciones[0] : null)
            || null;

        const listaId = politicaInfoOrPolitica.lista_id ?? pol?.lista_id ?? pol?.bunker_lista_precio_id ?? null;
        const listaNombre = politicaInfoOrPolitica.lista_nombre ?? pol?.lista_nombre ?? null;
        const excluido = excepcion?.tipo_excepcion === 'EXCLUIDO';

        if (esWrapper && politicaInfoOrPolitica.tiene_politica === false) {
            return {
                tienePolitica: false,
                activo: false,
                excluido,
                excepcion,
                listaId,
                listaNombre,
                aplicaSobre: 'NETO',
                exigeSaldoCero: true,
                toleranciaSaldo: 500,
                noAcumulable: true,
                tramos: []
            };
        }

        if (!pol || typeof pol !== 'object' || pol.activo === false) {
            return {
                tienePolitica: false,
                activo: false,
                excluido,
                excepcion,
                listaId,
                listaNombre,
                aplicaSobre: 'NETO',
                exigeSaldoCero: true,
                toleranciaSaldo: 500,
                noAcumulable: true,
                tramos: []
            };
        }

        const tramos = (Array.isArray(pol.tramos) ? pol.tramos : [])
            .map((t, idx) => ({
                id: t.id ?? null,
                monto_minimo: parseFloat(t.monto_minimo) || 0,
                monto_maximo: (t.monto_maximo !== null && t.monto_maximo !== undefined && t.monto_maximo !== '')
                    ? parseFloat(t.monto_maximo)
                    : null,
                descuento_porcentaje: parseFloat(t.descuento_porcentaje ?? t.porcentaje_descuento) || 0,
                etiqueta: t.etiqueta || null,
                orden: parseInt(t.orden, 10) || (idx + 1)
            }))
            .filter(t => t.descuento_porcentaje > 0 && t.monto_minimo > 0)
            .sort((a, b) => a.monto_minimo - b.monto_minimo);

        const tolRaw = parseFloat(pol.tolerancia_saldo);
        return {
            tienePolitica: !excluido && tramos.length > 0,
            activo: pol.activo !== false,
            excluido,
            excepcion,
            listaId,
            listaNombre,
            nombre: pol.nombre || 'Bonificación Comercial por Volumen',
            aplicaSobre: String(pol.aplica_sobre || 'NETO').toUpperCase() === 'BRUTO' ? 'BRUTO' : 'NETO',
            exigeSaldoCero: pol.exige_saldo_cero !== false,
            toleranciaSaldo: Number.isFinite(tolRaw) ? tolRaw : 500,
            noAcumulable: pol.no_acumulable !== false,
            tramos
        };
    }

    function tienePoliticaVolumenActiva(politicaInfoOrPolitica) {
        const norm = normalizarPoliticaInput(politicaInfoOrPolitica);
        return Boolean(norm && norm.tienePolitica && !norm.excluido && norm.tramos.length > 0);
    }

    function construirUmbralTexto(montoMinimo, aplicaSobre, modoIva, compacto, alicuotaRef) {
        const minFmt = formatearMonedaEntera(montoMinimo);
        if (aplicaSobre === 'BRUTO') {
            return compacto
                ? `${minFmt} finales (c/IVA)`
                : `${minFmt} finales (IVA incluido)`;
        }
        if (modoIva === 'sin_iva') {
            return compacto
                ? `${minFmt} netos`
                : `${minFmt} netos (antes de IVA)`;
        }
        const refConIvaFmt = formatearMonedaEntera(calcularReferenciaConIva(montoMinimo, alicuotaRef));
        return compacto
            ? `${minFmt} netos antes de IVA (aprox. ${refConIvaFmt} final c/IVA ${alicuotaRef}%)`
            : `${minFmt} netos antes de IVA (equiv. aprox. ${refConIvaFmt} final c/IVA ${alicuotaRef}%; varía según alícuota 10,5%/21%)`;
    }

    function construirCondicionesTexto(norm, incluirCondiciones) {
        if (!incluirCondiciones) return '';
        const partes = [];
        if (norm.exigeSaldoCero) partes.push('con cuenta al día (saldo $0)');
        if (norm.noAcumulable) partes.push('no acumulable con ofertas');
        return partes.join(' · ');
    }

    function formatearLeyendaComercial(politicaInfoOrPolitica, opts = {}) {
        const {
            modoIva = 'con_iva',
            formato = 'pdf_pie',
            incluirCondiciones = true,
            incluirFallbackGenerico = false,
            alicuotaReferencia = 21
        } = opts || {};

        const norm = normalizarPoliticaInput(politicaInfoOrPolitica);
        if (!norm || !norm.tienePolitica || norm.tramos.length === 0) {
            return incluirFallbackGenerico
                ? 'Consulte por bonificaciones y escalas de descuento comercial por volumen.'
                : null;
        }

        const esSinIva = String(modoIva || 'con_iva').toLowerCase() === 'sin_iva';
        const modoNorm = esSinIva ? 'sin_iva' : 'con_iva';
        const alic = Number(alicuotaReferencia) || 21;
        const condTxt = construirCondicionesTexto(norm, incluirCondiciones);
        const compacto = formato === 'pdf_corto' || formato === 'whatsapp_corto' || formato === 'solo_lista';

        if (norm.tramos.length === 1) {
            const t0 = norm.tramos[0];
            const pctStr = formatearPorcentaje(t0.descuento_porcentaje);
            const umbralTxt = construirUmbralTexto(t0.monto_minimo, norm.aplicaSobre, modoNorm, compacto, alic);

            switch (formato) {
                case 'pdf_corto':
                    return `${pctStr}% OFF en compras mayores a ${umbralTxt}${condTxt ? ` · ${condTxt}` : ''}`;
                case 'whatsapp':
                    return `• *Bonificación por Volumen (${pctStr}% OFF):* Descuento directo en compras superiores a *${umbralTxt}*${condTxt ? `, ${condTxt}` : ''}.`;
                case 'whatsapp_corto':
                    return `${pctStr}% de bonificación en pedidos mayores a ${umbralTxt}${condTxt ? ` (${condTxt})` : ''}`;
                case 'html_banner':
                    return `Superando <strong>${umbralTxt}</strong> accedés a una <strong>bonificación automática del ${pctStr}%</strong> sobre artículos estándar${condTxt ? ` (${condTxt})` : ''}.`;
                case 'solo_lista':
                    return `Superando ${umbralTxt}: ${pctStr}% de bonificación automática${condTxt ? ` (${condTxt})` : ''}`;
                case 'prompt_ia':
                    return `${pctStr}% de descuento por volumen en compras superiores a ${umbralTxt}${condTxt ? `, ${condTxt}` : ''}`;
                case 'pdf_pie':
                default:
                    return `Bonificación Comercial: ${pctStr}% de descuento adicional en compras superiores a ${umbralTxt}${condTxt ? `, ${condTxt}` : ''}.`;
            }
        }

        // Múltiples tramos
        const baseDesc = norm.aplicaSobre === 'BRUTO'
            ? 'finales (IVA incluido)'
            : (modoNorm === 'sin_iva' ? 'netos (antes de IVA)' : `netos antes de IVA`);

        const escalas = norm.tramos.map(t => {
            const pctStr = formatearPorcentaje(t.descuento_porcentaje);
            const minFmt = formatearMonedaEntera(t.monto_minimo);
            if (norm.aplicaSobre === 'NETO' && modoNorm === 'con_iva') {
                const refFmt = formatearMonedaEntera(calcularReferenciaConIva(t.monto_minimo, alic));
                return `${pctStr}% desde ${minFmt} netos (~${refFmt} c/IVA ${alic}%)`;
            }
            return `${pctStr}% desde ${minFmt}`;
        }).join(' | ');

        switch (formato) {
            case 'whatsapp':
                return `• *Bonificación por Volumen:* Escala automática sobre montos ${baseDesc}: ${escalas}${condTxt ? ` (${condTxt})` : ''}.`;
            case 'html_banner':
                return `Escala por volumen (${baseDesc}): <strong>${escalas}</strong>${condTxt ? ` (${condTxt})` : ''}.`;
            case 'solo_lista':
                return `Escala por volumen (${baseDesc}): ${escalas}${condTxt ? ` (${condTxt})` : ''}`;
            case 'prompt_ia':
                return `Escala por volumen (${baseDesc}): ${escalas}${condTxt ? `, ${condTxt}` : ''}`;
            case 'pdf_corto':
            case 'whatsapp_corto':
                return `Escala por volumen (${baseDesc}): ${escalas}${condTxt ? ` · ${condTxt}` : ''}`;
            case 'pdf_pie':
            default:
                return `Bonificación Comercial por Volumen (${baseDesc}): ${escalas}${condTxt ? `, ${condTxt}` : ''}.`;
        }
    }

    function formatearAvanceVolumen({
        subtotalNeto = 0,
        subtotalBruto = 0,
        faltaParaProximo = 0,
        montoMinimo = 0,
        proximoPorcentaje = 0,
        aplicaSobre = 'NETO',
        modoVistaIva = 'con_iva',
        alicuotaReferencia = 21
    } = {}) {
        const esBruto = String(aplicaSobre || 'NETO').toUpperCase() === 'BRUTO';
        const esSinIva = String(modoVistaIva || 'con_iva').toLowerCase() === 'sin_iva';
        const alic = Number(alicuotaReferencia) || 21;

        const subNetoFmt = formatearMonedaDec(subtotalNeto);
        const subBrutoFmt = formatearMonedaDec(subtotalBruto);
        const faltaNetoFmt = formatearMonedaDec(faltaParaProximo);
        const faltaFinalRefFmt = formatearMonedaEntera(calcularReferenciaConIva(faltaParaProximo, alic));
        const umbralNetoFmt = formatearMonedaEntera(montoMinimo);
        const umbralFinalRefFmt = formatearMonedaEntera(calcularReferenciaConIva(montoMinimo, alic));
        const pctStr = formatearPorcentaje(proximoPorcentaje);

        if (esBruto) {
            return {
                subtotalNetoFmt: subBrutoFmt,
                umbralNetoFmt: umbralNetoFmt,
                umbralFinalRefFmt: umbralNetoFmt,
                faltaNetoFmt: faltaNetoFmt,
                faltaFinalRefFmt: faltaNetoFmt,
                textoBarra: `Llevás ${subBrutoFmt} de ${umbralNetoFmt} finales · Te faltan ${faltaNetoFmt} finales para activar el ${pctStr}% OFF.`,
                textoCorto: `Faltan ${faltaNetoFmt} (c/IVA) para el ${pctStr}% OFF`
            };
        }

        if (esSinIva) {
            return {
                subtotalNetoFmt: subNetoFmt,
                umbralNetoFmt,
                umbralFinalRefFmt,
                faltaNetoFmt,
                faltaFinalRefFmt,
                textoBarra: `Llevás ${subNetoFmt} de ${umbralNetoFmt} netos · Sumá ${faltaNetoFmt} netos más para activar el ${pctStr}% OFF.`,
                textoCorto: `Faltan ${faltaNetoFmt} netos para el ${pctStr}% OFF`
            };
        }

        return {
            subtotalNetoFmt: subNetoFmt,
            umbralNetoFmt,
            umbralFinalRefFmt,
            faltaNetoFmt,
            faltaFinalRefFmt,
            textoBarra: `Llevás ${subNetoFmt} de ${umbralNetoFmt} netos · Te faltan ${faltaNetoFmt} netos (~${faltaFinalRefFmt} final c/IVA ${alic}%) para activar el ${pctStr}% OFF.`,
            textoCorto: `Neto: ${subNetoFmt} / ${umbralNetoFmt} · Faltan ${faltaNetoFmt} netos (~${faltaFinalRefFmt} c/IVA) para ${pctStr}% OFF`
        };
    }

    function construirResumenDeterministaIA(politicaInfo) {
        const norm = normalizarPoliticaInput(politicaInfo);
        if (!norm || !norm.tienePolitica || norm.tramos.length === 0) {
            return {
                tiene_politica_volumen: false,
                lista_id: norm?.listaId ?? null,
                lista_nombre: norm?.listaNombre ?? null,
                excluido: Boolean(norm?.excluido),
                aplica_sobre: null,
                umbral_neto: null,
                umbral_final_ref_iva21: null,
                descuento_porcentaje: null,
                exige_saldo_cero: null,
                no_acumulable: null,
                leyenda_oficial: null
            };
        }

        const t0 = norm.tramos[0];
        const umbralNeto = norm.aplicaSobre === 'NETO' ? t0.monto_minimo : null;
        const umbralFinalRef = norm.aplicaSobre === 'NETO'
            ? calcularReferenciaConIva(t0.monto_minimo, 21)
            : t0.monto_minimo;

        return {
            tiene_politica_volumen: true,
            lista_id: norm.listaId,
            lista_nombre: norm.listaNombre,
            excluido: false,
            aplica_sobre: norm.aplicaSobre,
            umbral_neto: umbralNeto,
            umbral_final_ref_iva21: umbralFinalRef,
            descuento_porcentaje: t0.descuento_porcentaje,
            exige_saldo_cero: norm.exigeSaldoCero,
            no_acumulable: norm.noAcumulable,
            tramos: norm.tramos,
            leyenda_oficial: formatearLeyendaComercial(politicaInfo, {
                modoIva: 'con_iva',
                formato: 'prompt_ia',
                incluirCondiciones: true,
                incluirFallbackGenerico: false
            }),
            leyenda_oficial_sin_iva: formatearLeyendaComercial(politicaInfo, {
                modoIva: 'sin_iva',
                formato: 'prompt_ia',
                incluirCondiciones: true,
                incluirFallbackGenerico: false
            })
        };
    }

    return {
        normalizarPoliticaInput,
        tienePoliticaVolumenActiva,
        calcularReferenciaConIva,
        formatearMonedaEntera,
        formatearMonedaDec,
        formatearPorcentaje,
        formatearLeyendaComercial,
        formatearAvanceVolumen,
        construirResumenDeterministaIA
    };
}));
