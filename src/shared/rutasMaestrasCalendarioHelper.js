(function (root, factory) {
    if (typeof module === 'object' && module.exports) {
        module.exports = factory();
    } else {
        root.RutasMaestrasCalendarioHelper = factory();
    }
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    'use strict';

    /**
     * Motor de Calendario, Cortes Horarios y Feriados para Rutas Maestras.
     *
     * CONVENCIÓN DE DÍAS DE SEMANA (0..6):
     *   0 = Domingo, 1 = Lunes, 2 = Martes, 3 = Miércoles,
     *   4 = Jueves,  5 = Viernes, 6 = Sábado
     *   (Idéntica a Date.getDay(); NO confundir con contacto_calle_cronograma 1..7).
     *
     * REGLA DE MARCA BLANCA ESTRICTA:
     *   Ningún mensaje ni etiqueta pública devuelta por este helper menciona al
     *   operador logístico interno; todo texto visible habla en nombre neutro o del Nodo.
     */

    const AR_OFFSET_MS = -3 * 60 * 60 * 1000;

    const DIAS_SEMANA_0_A_6 = [
        'Domingo',
        'Lunes',
        'Martes',
        'Miércoles',
        'Jueves',
        'Viernes',
        'Sábado'
    ];

    const MESES_CORTOS_ES = [
        'ene', 'feb', 'mar', 'abr', 'may', 'jun',
        'jul', 'ago', 'sep', 'oct', 'nov', 'dic'
    ];

    const MAPA_DIAS_TEXTO = {
        '0': 0, domingo: 0, dom: 0,
        '1': 1, lunes: 1, lun: 1,
        '2': 2, martes: 2, mar: 2,
        '3': 3, miercoles: 3, mie: 3,
        '4': 4, jueves: 4, jue: 4,
        '5': 5, viernes: 5, vie: 5,
        '6': 6, sabado: 6, sab: 6
    };

    function quitarTildes(texto) {
        return String(texto || '')
            .normalize('NFD')
            .replace(/[\u0300-\u036f]/g, '')
            .trim()
            .toLowerCase();
    }

    function normalizarDiaSemana0a6(val) {
        if (val === null || val === undefined || val === '') return null;
        if (typeof val === 'number') {
            return Number.isInteger(val) && val >= 0 && val <= 6 ? val : null;
        }
        const raw = String(val).trim();
        if (/^-?\d+$/.test(raw)) {
            const n = Number(raw);
            return n >= 0 && n <= 6 ? n : null;
        }
        const key = quitarTildes(raw);
        return Object.prototype.hasOwnProperty.call(MAPA_DIAS_TEXTO, key)
            ? MAPA_DIAS_TEXTO[key]
            : null;
    }

    function validarHoraHHMM(val) {
        const s = String(val || '').trim();
        return /^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(s) ? s : null;
    }

    function contieneMencionLamda(texto) {
        if (!texto) return false;
        return /\blamda\b/i.test(String(texto));
    }

    function calcularDiferenciaDiasCierre(diaEntrega0a6, diaCierre0a6) {
        const e = normalizarDiaSemana0a6(diaEntrega0a6);
        const c = normalizarDiaSemana0a6(diaCierre0a6);
        if (e === null || c === null) return null;
        return (e - c + 7) % 7;
    }

    function aWallClockAr(msUtc) {
        return new Date(msUtc + AR_OFFSET_MS);
    }

    function desdeWallClockAr(year, month1a12, day, hh = 0, mm = 0, ss = 0, ms = 0) {
        return Date.UTC(year, month1a12 - 1, day, hh, mm, ss, ms) - AR_OFFSET_MS;
    }

    function pad2(n) {
        return String(n).padStart(2, '0');
    }

    function formatearIsoArDesdeWall(wall) {
        return `${wall.getUTCFullYear()}-${pad2(wall.getUTCMonth() + 1)}-${pad2(wall.getUTCDate())}`;
    }

    function formatearFechaCortaDesdeWall(wall) {
        return `${wall.getUTCDate()} ${MESES_CORTOS_ES[wall.getUTCMonth()]}`;
    }

    function parsearInstantAr(input) {
        if (input instanceof Date) {
            return Number.isNaN(input.getTime()) ? null : input.getTime();
        }
        if (typeof input === 'number' && Number.isFinite(input)) {
            return input;
        }
        if (!input) return null;
        const raw = String(input).trim();
        if (!raw) return null;
        const tieneTz = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(raw);
        let isoNormalizado = raw;
        if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
            isoNormalizado = `${raw}T12:00:00-03:00`;
        } else if (!tieneTz) {
            isoNormalizado = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(raw)
                ? `${raw}:00-03:00`
                : `${raw}-03:00`;
        }
        const parsed = Date.parse(isoNormalizado);
        return Number.isNaN(parsed) ? null : parsed;
    }

    function normalizarExcepcionesCalendario(raw) {
        let arr = raw;
        if (typeof raw === 'string') {
            try {
                arr = JSON.parse(raw);
            } catch (_) {
                return [];
            }
        }
        if (!Array.isArray(arr)) return [];

        return arr
            .filter(item => item && typeof item === 'object' && /^\d{4}-\d{2}-\d{2}$/.test(String(item.fecha_entrega_iso || '').trim()))
            .map(item => ({
                fecha_entrega_iso: String(item.fecha_entrega_iso).trim(),
                cancelada: Boolean(item.cancelada),
                fecha_entrega_nueva_iso: /^\d{4}-\d{2}-\d{2}$/.test(String(item.fecha_entrega_nueva_iso || '').trim())
                    ? String(item.fecha_entrega_nueva_iso).trim()
                    : null,
                cierre_iso: item.cierre_iso ? String(item.cierre_iso).trim() : null,
                franja_horaria_entrega: item.franja_horaria_entrega
                    ? String(item.franja_horaria_entrega).trim()
                    : (item.ventana_retiro ? String(item.ventana_retiro).trim() : null),
                motivo: item.motivo ? String(item.motivo).trim() : null
            }));
    }

    function sanitizarTituloPublico(tituloOverride, diaEntregaNombre) {
        const fallback = `Envío a domicilio · ${diaEntregaNombre}`;
        const raw = String(tituloOverride || '').trim();
        if (!raw || contieneMencionLamda(raw)) return fallback;
        return raw;
    }

    /**
     * Calcula próximas entregas y cortes para una regla de Ruta Maestra (y overrides de nodo).
     * Devuelve contrato 100% compatible con `.cierre-live-pill` de `nodo-tienda-vecino.html`.
     */
    function calcularProximasSalidasRuta(regla = {}, opciones = {}) {
        const ahoraMs = parsearInstantAr(opciones.fechaReferencia) ?? Date.now();
        const wallAhora = aWallClockAr(ahoraMs);

        const targetDowEntrega = normalizarDiaSemana0a6(regla.dia_semana_entrega);
        const diaEntregaEff = targetDowEntrega !== null ? targetDowEntrega : 4; // Jueves por defecto
        const targetDowCierre = normalizarDiaSemana0a6(regla.cierre_dia_override ?? regla.cierre_dia_semana);
        const diaCierreEff = targetDowCierre !== null ? targetDowCierre : 3; // Miércoles por defecto
        const horaCierreStr = validarHoraHHMM(regla.cierre_hora_override ?? regla.cierre_hora) || '10:00';
        const [cierreHh, cierreMm] = horaCierreStr.split(':').map(Number);
        const cierreSs = cierreMm === 59 ? 59 : 0;
        const diffCierre = calcularDiferenciaDiasCierre(diaEntregaEff, diaCierreEff);

        const franjaBase = String(regla.franja_horaria_entrega || '09:00 a 16:00 hs').trim();
        const excepciones = normalizarExcepcionesCalendario(regla.excepciones_calendario);
        let recesoHelper = null;
        if (opciones && opciones.configReceso && typeof require === 'function') {
            try {
                recesoHelper = require('../produccion/utils/recesoTiendaHelper');
            } catch (_) {
                recesoHelper = null;
            }
        }
        const diasExtrasReceso = recesoHelper ? recesoHelper.calcularDiasExtrasHorizonteReceso(opciones.configReceso, new Date(ahoraMs)) : 0;
        const horizonteDias = Math.max(14, Math.min(100, Math.max(Number(opciones.horizonteDias) || 42, diasExtrasReceso)));
        const maxVentanas = Math.max(1, Math.min(8, Number(opciones.maxVentanas) || 4));

        const candidatas = [];
        const fechasCanceladas = [];

        for (let offsetDias = 0; offsetDias <= horizonteDias; offsetDias++) {
            const msBase = desdeWallClockAr(
                wallAhora.getUTCFullYear(),
                wallAhora.getUTCMonth() + 1,
                wallAhora.getUTCDate() + offsetDias,
                12, 0, 0, 0
            );
            const wallBase = aWallClockAr(msBase);
            if (wallBase.getUTCDay() !== diaEntregaEff) continue;

            const fechaIsoBase = formatearIsoArDesdeWall(wallBase);
            const excMatch = excepciones.find(e => e.fecha_entrega_iso === fechaIsoBase) || null;

            if (excMatch && excMatch.cancelada) {
                fechasCanceladas.push({
                    fecha_entrega_iso: fechaIsoBase,
                    motivo: excMatch.motivo || 'Sin reparto por feriado'
                });
                continue;
            }

            let msEntregaEff = msBase;
            let msCorte = desdeWallClockAr(
                wallBase.getUTCFullYear(),
                wallBase.getUTCMonth() + 1,
                wallBase.getUTCDate() - diffCierre,
                cierreHh, cierreMm, cierreSs, cierreSs === 59 ? 999 : 0
            );
            let franjaEff = franjaBase;
            let esExcepcion = false;
            let motivoExcepcion = null;

            if (excMatch) {
                esExcepcion = true;
                motivoExcepcion = excMatch.motivo;
                if (excMatch.fecha_entrega_nueva_iso) {
                    const [ey, em, ed] = excMatch.fecha_entrega_nueva_iso.split('-').map(Number);
                    msEntregaEff = desdeWallClockAr(ey, em, ed, 12, 0, 0, 0);
                }
                if (excMatch.cierre_iso) {
                    const parsedExc = parsearInstantAr(excMatch.cierre_iso);
                    if (parsedExc !== null) {
                        msCorte = parsedExc;
                        if (excMatch.cierre_iso.includes(':59')) {
                            msCorte += 59999 - (new Date(msCorte).getUTCSeconds() * 1000 + new Date(msCorte).getUTCMilliseconds());
                        }
                    }
                }
                if (excMatch.franja_horaria_entrega) {
                    franjaEff = excMatch.franja_horaria_entrega;
                }
            }

            const wallEntrega = aWallClockAr(msEntregaEff);
            const finDiaEntregaMs = desdeWallClockAr(
                wallEntrega.getUTCFullYear(),
                wallEntrega.getUTCMonth() + 1,
                wallEntrega.getUTCDate(),
                23, 59, 59, 999
            );
            if (finDiaEntregaMs < ahoraMs) continue;

            const wallCorte = aWallClockAr(msCorte);
            const nombreDiaEntrega = DIAS_SEMANA_0_A_6[wallEntrega.getUTCDay()];
            const nombreDiaCierre = DIAS_SEMANA_0_A_6[wallCorte.getUTCDay()];
            const fechaCortaEntrega = formatearFechaCortaDesdeWall(wallEntrega);
            const fechaCortaCierre = formatearFechaCortaDesdeWall(wallCorte);
            const horaCierreFmt = `${pad2(wallCorte.getUTCHours())}:${pad2(wallCorte.getUTCMinutes())}`;
            const fechaIsoEff = formatearIsoArDesdeWall(wallEntrega);

            if (recesoHelper && recesoHelper.estaFechaEntregaDentroDeReceso(fechaIsoEff, opciones.configReceso, { fechaReferencia: new Date(ahoraMs) })) {
                continue;
            }

            const tituloPublico = sanitizarTituloPublico(regla.titulo_checkout_override, nombreDiaEntrega);

            candidatas.push({
                ruta_maestra_id: regla.ruta_maestra_id ? Number(regla.ruta_maestra_id) : (regla.id ? Number(regla.id) : null),
                ruta_codigo: regla.ruta_codigo || regla.codigo || null,
                titulo_publico: tituloPublico,
                fecha_entrega_iso: fechaIsoEff,
                fecha_entrega_corta: fechaCortaEntrega,
                dia_entrega_nombre: nombreDiaEntrega,
                ventana_retiro: franjaEff,
                cierre_dia_nombre: nombreDiaCierre,
                cierre_hora: horaCierreFmt,
                cierre_fecha_corta: fechaCortaCierre,
                timestamp_entrega: msEntregaEff,
                timestamp_corte: msCorte,
                abierta: ahoraMs <= msCorte,
                es_excepcion: esExcepcion,
                motivo_excepcion: motivoExcepcion,
                label_completo: `${nombreDiaEntrega} ${fechaCortaEntrega} (${franjaEff})`,
                label_corte: `${nombreDiaCierre} ${fechaCortaCierre} a las ${horaCierreFmt} hs`
            });
        }

        candidatas.sort((a, b) => a.timestamp_entrega - b.timestamp_entrega);

        const abierta = candidatas.find(c => c.abierta) || candidatas[0] || null;
        const cerradaReciente = abierta
            ? candidatas.find(c => !c.abierta && c.timestamp_entrega < abierta.timestamp_entrega) || null
            : null;
        const proximasVentanas = candidatas.filter(c => c.abierta).slice(0, maxVentanas);

        let mensajeVecino = '';
        if (abierta && cerradaReciente) {
            mensajeVecino = `El cierre para la entrega del ${cerradaReciente.dia_entrega_nombre} ${cerradaReciente.fecha_entrega_corta} finalizó el ${cerradaReciente.cierre_dia_nombre} a las ${cerradaReciente.cierre_hora} hs. Tu pedido se agenda para el ${abierta.label_completo}.`;
        } else if (abierta && abierta.es_excepcion) {
            mensajeVecino = `${abierta.motivo_excepcion ? `${abierta.motivo_excepcion}: ` : ''}Cierre especial el ${abierta.label_corte} · Entrega ${abierta.label_completo}.`;
        } else if (abierta) {
            mensajeVecino = `Pedidos abiertos hasta el ${abierta.label_corte} para recibir el ${abierta.label_completo}.`;
        }

        return {
            ahora_iso: new Date(ahoraMs).toISOString(),
            asignada: abierta,
            paso_horario_corte: Boolean(cerradaReciente),
            entrega_anterior_cerrada: cerradaReciente,
            proximas_ventanas: proximasVentanas,
            fechas_canceladas: fechasCanceladas,
            mensaje_vecino: mensajeVecino,
            titulo_publico: abierta ? abierta.titulo_publico : sanitizarTituloPublico(regla.titulo_checkout_override, DIAS_SEMANA_0_A_6[diaEntregaEff])
        };
    }

    function combinarCalendariosMultiRuta(resultadosRutas = [], opciones = {}) {
        const maxVentanas = Math.max(1, Math.min(12, Number(opciones.maxVentanas) || 6));
        const todasAbiertas = [];
        let cerradaReciente = null;
        let ahoraIso = new Date().toISOString();

        for (const r of resultadosRutas) {
            if (!r) continue;
            if (r.ahora_iso) ahoraIso = r.ahora_iso;
            if (r.entrega_anterior_cerrada && (!cerradaReciente || r.entrega_anterior_cerrada.timestamp_entrega > cerradaReciente.timestamp_entrega)) {
                cerradaReciente = r.entrega_anterior_cerrada;
            }
            if (Array.isArray(r.proximas_ventanas)) {
                for (const v of r.proximas_ventanas) {
                    todasAbiertas.push(v);
                }
            }
        }

        todasAbiertas.sort((a, b) => {
            if (a.timestamp_entrega !== b.timestamp_entrega) return a.timestamp_entrega - b.timestamp_entrega;
            return a.timestamp_corte - b.timestamp_corte;
        });

        const asignada = todasAbiertas[0] || null;
        return {
            ahora_iso: ahoraIso,
            asignada,
            paso_horario_corte: Boolean(cerradaReciente && asignada && cerradaReciente.timestamp_entrega < asignada.timestamp_entrega),
            entrega_anterior_cerrada: cerradaReciente,
            proximas_ventanas: todasAbiertas.slice(0, maxVentanas),
            mensaje_vecino: asignada
                ? `Próxima entrega disponible el ${asignada.label_completo} (cierre ${asignada.label_corte}).`
                : 'No hay salidas programadas próximas para esta zona.'
        };
    }

    return {
        DIAS_SEMANA_0_A_6,
        normalizarDiaSemana0a6,
        validarHoraHHMM,
        contieneMencionLamda,
        calcularDiferenciaDiasCierre,
        normalizarExcepcionesCalendario,
        parsearInstantAr,
        calcularProximasSalidasRuta,
        combinarCalendariosMultiRuta
    };
}));
