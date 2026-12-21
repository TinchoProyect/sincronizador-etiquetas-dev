(function (root, factory) {
    if (typeof module === 'object' && module.exports) {
        module.exports = factory();
    } else {
        root.LoteDimensionalHelper = factory();
    }
}(typeof self !== 'undefined' ? self : this, function () {
    'use strict';

    function round2(n) {
        const val = Number(n) || 0;
        return Math.round((val + Math.sign(val) * 1e-11) * 100) / 100;
    }

    function round4(n) {
        const val = Number(n) || 0;
        return Math.round((val + Math.sign(val) * 1e-11) * 10000) / 10000;
    }

    function parseNumeroSeguro(val, fallback = null) {
        if (val === null || val === undefined || val === '') return fallback;
        if (typeof val === 'number') return Number.isFinite(val) ? val : fallback;
        let s = String(val).trim();
        if (!s) return fallback;
        // Manejo seguro de separadores latinos vs US
        if (s.includes(',') && s.includes('.')) {
            if (s.lastIndexOf(',') > s.lastIndexOf('.')) {
                s = s.replace(/\./g, '').replace(',', '.');
            } else {
                s = s.replace(/,/g, '');
            }
        } else if (s.includes(',')) {
            s = s.replace(',', '.');
        }
        const n = parseFloat(s);
        return Number.isFinite(n) ? n : fallback;
    }

    function esUnidadContable(unidadMedidaDestino) {
        const u = String(unidadMedidaDestino || '').trim().toLowerCase();
        if (!u) return false;
        return u === 'u' || u === 'un' || u.startsWith('unid') || u === 'caja' || u === 'bulto' || u === 'pack';
    }

    function normalizarUnidadComercial(unidadRaw) {
        const u = String(unidadRaw || '').trim().toLowerCase()
            .normalize('NFD').replace(/[\u0300-\u036f]/g, '');
        if (!u) return 'OTRO';
        if (u === 'kg' || u === 'k' || u.includes('kilo')) return 'KG';
        if (u === 'g' || u === 'gr' || u === 'grs' || u.includes('gramo')) return 'G';
        if (u === 'l' || u === 'lt' || u === 'lts' || u.includes('litro')) return 'L';
        if (u === 'ml' || u === 'cc' || u.includes('mililitro') || u.includes('centimetro cubico')) return 'ML';
        if (u === 'u' || u === 'un' || u === 'ud' || u.startsWith('unid') || u === 'frasco' || u === 'botella' || u === 'balde' || u === 'bidon' || u === 'pote' || u === 'caja' || u === 'paquete' || u === 'pack') {
            return 'UNIDAD';
        }
        return 'OTRO';
    }

    /**
     * Infiere el peso/volumen aproximado en kg/L a partir de la descripción comercial.
     * Solo se utiliza como sugerencia cuando falta peso_unitario_ref explícito.
     */
    function inferirPesoDesdeDescripcion(desc) {
        const text = String(desc || '').trim();
        if (!text) return null;

        // Patrón pack: "12 x 500g", "12x360 cc", "4 x 5 lt"
        const mPack = text.match(/(\d+)\s*[xX×]\s*(\d+(?:[.,]\d+)?)\s*(kg|kilos?|g|gr|grs|gramos?|l|lt|lts|litros?|ml|cc)\b/i);
        if (mPack) {
            const unidadesEnDesc = parseInt(mPack[1], 10);
            const cant = parseNumeroSeguro(mPack[2], 0);
            const unit = mPack[3].toLowerCase();
            if (unidadesEnDesc > 0 && cant > 0) {
                const esSubUnidad = /^(g|gr|grs|gramos?|ml|cc)$/.test(unit);
                const pesoKg = esSubUnidad ? (cant / 1000) : cant;
                const esVolumen = /^(l|lt|lts|litros?|ml|cc)$/.test(unit);
                return {
                    pesoKg: round4(pesoKg),
                    unidadesEnDesc,
                    esVolumen,
                    patron: mPack[0].trim()
                };
            }
        }

        // Patrón simple: "x 300 cc", "4 L", "bidon 20 kg", "280g"
        const mSingle = text.match(/(?:\bx\s*|\bde\s*|\b)?(\d+(?:[.,]\d+)?)\s*(kg|kilos?|g|gr|grs|gramos?|l|lt|lts|litros?|ml|cc)\b/i);
        if (mSingle) {
            const cant = parseNumeroSeguro(mSingle[1], 0);
            const unit = mSingle[2].toLowerCase();
            if (cant > 0) {
                const esSubUnidad = /^(g|gr|grs|gramos?|ml|cc)$/.test(unit);
                const pesoKg = esSubUnidad ? (cant / 1000) : cant;
                const esVolumen = /^(l|lt|lts|litros?|ml|cc)$/.test(unit);
                return {
                    pesoKg: round4(pesoKg),
                    unidadesEnDesc: 1,
                    esVolumen,
                    patron: mSingle[0].trim()
                };
            }
        }

        return null;
    }

    /**
     * Traductor dimensional de 2 capas desacopladas:
     * 1) Capa Comercial (inmutable): costoBruto = cantidadRecibida * (cantBult * cantValor) * valorUnitarioRef
     * 2) Capa Producción Base (dinámica/editable): convierte a kg o u según destino y presentación real.
     */
    function calcularDimensionesLote(params = {}) {
        const cantidadRecibidaRaw = parseNumeroSeguro(params.cantidadRecibida, 1);
        const cantidadRecibida = (cantidadRecibidaRaw !== null && cantidadRecibidaRaw > 0) ? cantidadRecibidaRaw : 1;

        const cantBultRaw = parseNumeroSeguro(params.cantBult, 1);
        const cantBult = (cantBultRaw !== null && cantBultRaw > 0) ? cantBultRaw : 1;

        const cantValorRaw = parseNumeroSeguro(params.cantValor, 1);
        const cantValor = (cantValorRaw !== null && cantValorRaw > 0) ? cantValorRaw : 1;

        const valorUnitarioRefRaw = parseNumeroSeguro(params.valorUnitarioRef, 0);
        const valorUnitarioRef = (valorUnitarioRefRaw !== null && valorUnitarioRefRaw >= 0) ? valorUnitarioRefRaw : 0;

        const pesoUnitarioRefRaw = parseNumeroSeguro(params.pesoUnitarioRef, null);
        const pesoUnitarioRef = (pesoUnitarioRefRaw !== null && pesoUnitarioRefRaw > 0) ? pesoUnitarioRefRaw : null;

        const overrideRaw = parseNumeroSeguro(params.overrideContenidoNetoBulto, null);
        const overrideContenido = (overrideRaw !== null && overrideRaw > 0) ? overrideRaw : null;

        const unidadComercial = normalizarUnidadComercial(params.unidadRef);
        const descripcion = String(params.descripcion || '').trim();
        const destinoEnUnidades = esUnidadContable(params.unidadDestino);
        const unidadesComercialesPorBulto = round4(cantBult * cantValor);

        // 1. Capa Comercial (nunca depende de gramos/cc ni densidades)
        const costoBruto = params.costoBrutoOverride !== undefined && params.costoBrutoOverride !== null && parseNumeroSeguro(params.costoBrutoOverride, null) !== null
            ? round2(parseNumeroSeguro(params.costoBrutoOverride, 0))
            : round2(cantidadRecibida * unidadesComercialesPorBulto * valorUnitarioRef);

        // 2. Capa Base Producción
        let unidadBase = destinoEnUnidades ? 'u' : 'kg';
        let contenidoBasePorBulto = unidadesComercialesPorBulto;
        let origenConversion = 'ESTANDAR';
        let esEstimado = false;
        let requiereVerificarDensidad = false;
        let sinPesoDefinido = false;
        let notaConversion = '';

        if (overrideContenido !== null) {
            contenidoBasePorBulto = round4(overrideContenido);
            origenConversion = 'MANUAL_OPERADOR';
            notaConversion = `Contenido neto ajustado manualmente (${contenidoBasePorBulto} ${unidadBase}/bulto).`;
        } else if (destinoEnUnidades) {
            unidadBase = 'u';
            contenidoBasePorBulto = unidadesComercialesPorBulto;
            origenConversion = 'DESTINO_UNIDADES';
            notaConversion = `Destino en Unidades: ${unidadesComercialesPorBulto} u./bulto (no se convierte a kg).`;
        } else {
            unidadBase = 'kg';
            if (unidadComercial === 'KG') {
                contenidoBasePorBulto = unidadesComercialesPorBulto;
                origenConversion = 'MASA_KG';
                notaConversion = `${unidadesComercialesPorBulto} kg/bulto directo.`;
            } else if (unidadComercial === 'G') {
                contenidoBasePorBulto = round4(unidadesComercialesPorBulto / 1000);
                origenConversion = 'MASA_G_A_KG';
                notaConversion = `${unidadesComercialesPorBulto} g → ${contenidoBasePorBulto} kg/bulto.`;
            } else if (unidadComercial === 'L') {
                const tieneDensidadPropia = pesoUnitarioRef !== null && Math.abs(pesoUnitarioRef - 1) > 0.0001;
                const factorDens = pesoUnitarioRef !== null ? pesoUnitarioRef : 1;
                contenidoBasePorBulto = round4(unidadesComercialesPorBulto * factorDens);
                origenConversion = tieneDensidadPropia ? 'VOLUMEN_L_DENSIDAD' : 'VOLUMEN_L_A_KG';
                requiereVerificarDensidad = !tieneDensidadPropia;
                notaConversion = tieneDensidadPropia
                    ? `${unidadesComercialesPorBulto} L × ${factorDens} kg/L = ${contenidoBasePorBulto} kg/bulto.`
                    : `${unidadesComercialesPorBulto} L ≈ ${contenidoBasePorBulto} kg/bulto (densidad 1,0 — verificá si es aceite/miel).`;
            } else if (unidadComercial === 'ML') {
                const tieneDensidadPropia = pesoUnitarioRef !== null && Math.abs(pesoUnitarioRef - 1) > 0.0001;
                const factorDens = pesoUnitarioRef !== null ? pesoUnitarioRef : 1;
                contenidoBasePorBulto = round4((unidadesComercialesPorBulto / 1000) * factorDens);
                origenConversion = tieneDensidadPropia ? 'VOLUMEN_ML_DENSIDAD' : 'VOLUMEN_ML_A_KG';
                requiereVerificarDensidad = !tieneDensidadPropia;
                notaConversion = tieneDensidadPropia
                    ? `${unidadesComercialesPorBulto} ml/cc × ${factorDens} kg/L = ${contenidoBasePorBulto} kg/bulto.`
                    : `${unidadesComercialesPorBulto} ml/cc ≈ ${contenidoBasePorBulto} kg/bulto (densidad 1,0 — verificable).`;
            } else if (unidadComercial === 'UNIDAD') {
                if (pesoUnitarioRef !== null && Math.abs(pesoUnitarioRef - 1) > 0.0001) {
                    contenidoBasePorBulto = round4(unidadesComercialesPorBulto * pesoUnitarioRef);
                    origenConversion = 'PESO_UNITARIO_MAESTRA';
                    notaConversion = `${unidadesComercialesPorBulto} u. × ${pesoUnitarioRef} kg/u = ${contenidoBasePorBulto} kg/bulto.`;
                } else {
                    const inf = inferirPesoDesdeDescripcion(descripcion);
                    if (inf && inf.pesoKg > 0) {
                        contenidoBasePorBulto = round4(unidadesComercialesPorBulto * inf.pesoKg);
                        origenConversion = 'INFERIDO_DESCRIPCION';
                        esEstimado = true;
                        if (inf.esVolumen) requiereVerificarDensidad = true;
                        notaConversion = `Estimado desde "${inf.patron}": ${unidadesComercialesPorBulto} u. × ${inf.pesoKg} kg/u = ${contenidoBasePorBulto} kg/bulto (verificar).`;
                    } else if (pesoUnitarioRef !== null) {
                        contenidoBasePorBulto = round4(unidadesComercialesPorBulto * pesoUnitarioRef);
                        origenConversion = 'PESO_UNITARIO_UNO';
                        sinPesoDefinido = true;
                        notaConversion = `Peso unitario en 1,0 kg/u — verificá el contenido neto real de cada envase.`;
                    } else {
                        contenidoBasePorBulto = unidadesComercialesPorBulto;
                        origenConversion = 'SIN_PESO_DEFINIDO';
                        sinPesoDefinido = true;
                        notaConversion = `Sin peso_unitario definido para esta Unidad — verificá el contenido neto real (kg/bulto).`;
                    }
                }
            } else {
                const factorFallback = pesoUnitarioRef !== null ? pesoUnitarioRef : 1;
                contenidoBasePorBulto = round4(unidadesComercialesPorBulto * factorFallback);
                origenConversion = 'FALLBACK_GENERICO';
                notaConversion = `${contenidoBasePorBulto} kg/bulto (unidad comercial no especificada).`;
            }
        }

        const cantidadTotalBase = round4(cantidadRecibida * contenidoBasePorBulto);
        const costoBaseUnitario = cantidadTotalBase > 0 ? round2(costoBruto / cantidadTotalBase) : 0;

        return {
            cantidadRecibida,
            cantBult,
            cantValor,
            unidadesComercialesPorBulto,
            valorUnitarioRef,
            pesoUnitarioRef,
            costoBruto,
            unidadBase,
            contenidoBasePorBulto,
            cantidadTotalBase,
            costoBaseUnitario,
            origenConversion,
            esEstimado,
            requiereVerificarDensidad,
            sinPesoDefinido,
            notaConversion
        };
    }

    /**
     * Evalúa el desvío porcentual entre el costo calculado del lote y el costo de referencia del destino.
     */
    function evaluarDesvioCosto(params = {}) {
        const umbralPct = Number(params.umbralPct) > 0 ? Number(params.umbralPct) : 45;
        const costoCalc = parseNumeroSeguro(params.costoBaseCalculado, 0);
        const costoRef = parseNumeroSeguro(params.costoPrevioDestino, 0);
        const unidadBase = params.unidadBase || 'kg';

        if (!costoCalc || costoCalc <= 0 || !costoRef || costoRef <= 0) {
            return {
                tieneReferencia: false,
                deltaPct: null,
                deltaPesos: null,
                alertaDesvio: false,
                mensaje: ''
            };
        }

        const deltaPesos = round2(costoCalc - costoRef);
        const deltaPct = round2(((costoCalc - costoRef) / costoRef) * 100);
        const alertaDesvio = Math.abs(deltaPct) > umbralPct;
        const signo = deltaPct > 0 ? '+' : '';
        const fmt = (n) => '$' + Number(n).toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

        const mensaje = alertaDesvio
            ? `⚠️ Posible mezcla de unidades o cambio fuerte: costo calculado ${fmt(costoCalc)}/${unidadBase} vs referencia del destino ${fmt(costoRef)}/${unidadBase} (${signo}${deltaPct.toFixed(1)}%). Verificá el contenido neto por envase antes de confirmar.`
            : '';

        return {
            tieneReferencia: true,
            deltaPct,
            deltaPesos,
            alertaDesvio,
            mensaje
        };
    }

    return {
        parseNumeroSeguro,
        esUnidadContable,
        normalizarUnidadComercial,
        inferirPesoDesdeDescripcion,
        calcularDimensionesLote,
        evaluarDesvioCosto
    };
}));
