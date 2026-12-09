(function (root, factory) {
    if (typeof module === 'object' && module.exports) {
        module.exports = factory();
    } else {
        root.FranjaHorariaHelper = factory();
    }
}(typeof self !== 'undefined' ? self : this, function () {
    'use strict';

    const FRANJAS_PRESET = {
        TODO_EL_DIA: {
            codigo: 'TODO_EL_DIA',
            desde: '08:00',
            hasta: '20:00',
            label_corto: 'Todo el día',
            label: 'Todo el día (08:00 a 20:00 hs)'
        },
        MANANA: {
            codigo: 'MANANA',
            desde: '08:00',
            hasta: '13:00',
            label_corto: 'Mañana (08–13 hs)',
            label: 'Mañana (08:00 a 13:00 hs)'
        },
        TARDE: {
            codigo: 'TARDE',
            desde: '13:00',
            hasta: '18:00',
            label_corto: 'Tarde (13–18 hs)',
            label: 'Tarde (13:00 a 18:00 hs)'
        }
    };

    const ICONOS_DOMICILIO = ['CASA', 'TRABAJO', 'COMERCIO', 'FAMILIA', 'OTRO'];

    const ICONOS_DOMICILIO_META = {
        CASA: { codigo: 'CASA', emoji: '🏠', defaultAlias: 'Casa' },
        TRABAJO: { codigo: 'TRABAJO', emoji: '💼', defaultAlias: 'Trabajo' },
        COMERCIO: { codigo: 'COMERCIO', emoji: '🏪', defaultAlias: 'Comercio/Kiosco' },
        FAMILIA: { codigo: 'FAMILIA', emoji: '🏡', defaultAlias: 'Casa familiar' },
        OTRO: { codigo: 'OTRO', emoji: '📍', defaultAlias: 'Otro lugar' }
    };

    const OPCIONES_HORA_30MIN = [];
    for (let h = 7; h <= 21; h++) {
        const hh = String(h).padStart(2, '0');
        OPCIONES_HORA_30MIN.push(`${hh}:00`);
        if (h < 21 || h === 21) {
            OPCIONES_HORA_30MIN.push(`${hh}:30`);
        }
    }

    function _normalizarHora30Min(raw) {
        if (raw === null || raw === undefined || raw === '') return null;
        const s = String(raw).trim();
        let hhmm = '';
        if (/^([01]\d|2[0-3]):(00|30)$/.test(s)) {
            hhmm = s;
        } else if (/^([01]\d|2[0-3]):(00|30):00$/.test(s)) {
            hhmm = s.slice(0, 5);
        } else {
            return null;
        }
        return hhmm;
    }

    function _horaAMinutos(hhmm) {
        const parts = String(hhmm || '').split(':');
        if (parts.length !== 2) return NaN;
        return Number(parts[0]) * 60 + Number(parts[1]);
    }

    function _presetPorRango(desde, hasta) {
        for (const p of Object.values(FRANJAS_PRESET)) {
            if (p.desde === desde && p.hasta === hasta) return p;
        }
        return null;
    }

    /**
     * Normaliza y valida estrictamente una franja horaria estructurada.
     * Rechaza texto libre, horas fuera de rango, minutos distintos de :00/:30 y rangos desde >= hasta.
     */
    function normalizarFranjaHoraria(input, { obligatorio = false } = {}) {
        const vaciaRes = {
            ok: true,
            vacia: true,
            franja_codigo: null,
            franja_desde: null,
            franja_hasta: null,
            franja_rango: null,
            franja_label: null
        };

        if (input === null || input === undefined || input === '') {
            return obligatorio
                ? { ok: false, error: 'Seleccioná una franja horaria válida.' }
                : vaciaRes;
        }

        // Cadena: puede ser un código preset o exactamente 'HH:MM-HH:MM'
        if (typeof input === 'string') {
            const txt = input.trim();
            if (!txt) {
                return obligatorio
                    ? { ok: false, error: 'Seleccioná una franja horaria válida.' }
                    : vaciaRes;
            }
            const upper = txt.toUpperCase();
            if (FRANJAS_PRESET[upper]) {
                const p = FRANJAS_PRESET[upper];
                return {
                    ok: true,
                    vacia: false,
                    franja_codigo: p.codigo,
                    franja_desde: p.desde,
                    franja_hasta: p.hasta,
                    franja_rango: `${p.desde}-${p.hasta}`,
                    franja_label: p.label
                };
            }
            const mRange = txt.match(/^(\d{2}:\d{2})\s*-\s*(\d{2}:\d{2})$/);
            if (mRange) {
                return normalizarFranjaHoraria({
                    franja_codigo: 'PERSONALIZADA',
                    franja_desde: mRange[1],
                    franja_hasta: mRange[2]
                }, { obligatorio });
            }
            return {
                ok: false,
                error: 'Formato de franja horaria inválido. Elegí una opción rápida o un rango HH:MM a HH:MM (pasos de 30 min).'
            };
        }

        if (typeof input !== 'object' || Array.isArray(input)) {
            return { ok: false, error: 'Franja horaria estructurada inválida.' };
        }

        const codRaw = String(input.franja_codigo || input.codigo || '').trim().toUpperCase();
        const desdeRaw = input.franja_desde !== undefined ? input.franja_desde : input.desde;
        const hastaRaw = input.franja_hasta !== undefined ? input.franja_hasta : input.hasta;
        const tieneAlgo = Boolean(codRaw || (desdeRaw !== undefined && desdeRaw !== null && desdeRaw !== '') || (hastaRaw !== undefined && hastaRaw !== null && hastaRaw !== ''));

        if (!tieneAlgo) {
            // Si enviaron texto libre suelto sin campos estructurados, rechazarlo explícitamente
            const textoSuelto = String(input.franja_horaria_preferida || input.franja_horaria_cliente || input.franja_horaria || '').trim();
            if (textoSuelto) {
                return normalizarFranjaHoraria(textoSuelto, { obligatorio });
            }
            return obligatorio
                ? { ok: false, error: 'Seleccioná una franja horaria válida.' }
                : vaciaRes;
        }

        if (codRaw && FRANJAS_PRESET[codRaw]) {
            const p = FRANJAS_PRESET[codRaw];
            if ((desdeRaw && _normalizarHora30Min(desdeRaw) !== p.desde) || (hastaRaw && _normalizarHora30Min(hastaRaw) !== p.hasta)) {
                return { ok: false, error: `El rango horario no coincide con la franja ${p.codigo}.` };
            }
            return {
                ok: true,
                vacia: false,
                franja_codigo: p.codigo,
                franja_desde: p.desde,
                franja_hasta: p.hasta,
                franja_rango: `${p.desde}-${p.hasta}`,
                franja_label: p.label
            };
        }

        if (codRaw && codRaw !== 'PERSONALIZADA') {
            return {
                ok: false,
                error: 'Código de franja horaria desconocido. Usá TODO_EL_DIA, MANANA, TARDE o PERSONALIZADA.'
            };
        }

        const desde = _normalizarHora30Min(desdeRaw);
        const hasta = _normalizarHora30Min(hastaRaw);
        if (!desde || !hasta) {
            return {
                ok: false,
                error: 'Completá hora "Desde" y "Hasta" válidas en intervalos de 30 minutos (ej: 09:00 a 14:30).'
            };
        }

        const minD = _horaAMinutos(desde);
        const minH = _horaAMinutos(hasta);
        if (!Number.isFinite(minD) || !Number.isFinite(minH) || minD >= minH) {
            return {
                ok: false,
                error: 'La hora "Desde" debe ser anterior a la hora "Hasta".'
            };
        }

        const matchPreset = _presetPorRango(desde, hasta);
        if (matchPreset) {
            return {
                ok: true,
                vacia: false,
                franja_codigo: matchPreset.codigo,
                franja_desde: matchPreset.desde,
                franja_hasta: matchPreset.hasta,
                franja_rango: `${matchPreset.desde}-${matchPreset.hasta}`,
                franja_label: matchPreset.label
            };
        }

        return {
            ok: true,
            vacia: false,
            franja_codigo: 'PERSONALIZADA',
            franja_desde: desde,
            franja_hasta: hasta,
            franja_rango: `${desde}-${hasta}`,
            franja_label: `${desde} a ${hasta} hs`
        };
    }

    function sanitizarAliasDomicilioLegible(aliasRaw, iconoRaw = 'CASA') {
        const icoCand = String(iconoRaw || '').trim().toUpperCase();
        const icono = ICONOS_DOMICILIO.includes(icoCand) ? icoCand : 'CASA';
        const meta = ICONOS_DOMICILIO_META[icono] || ICONOS_DOMICILIO_META.CASA;
        const limpio = String(aliasRaw || '')
            .replace(/\blamda\b/gi, '')
            .replace(/\s+/g, ' ')
            .trim()
            .slice(0, 50);
        if (!limpio || /^env[ií]o(\s+a)?\b/i.test(limpio) || /^sin\s+alias$/i.test(limpio)) {
            return meta.defaultAlias;
        }
        return limpio;
    }

    function formatearDireccionCalleAlturaLegible(calleRaw, alturaRaw, sinNumero = false) {
        const calleClean = String(calleRaw || '').replace(/\s+/g, ' ').trim();
        if (!calleClean) return '';
        const prefijoVialRe = /^(?:calle|av(?:\.|enida)?|diag(?:\.|onal)?|bv(?:\.|oulevar)?|bulevar|pasaje|pje(?:\.)?|ruta|camino|autopista|plaza|manzana|lote|mz)\b/i;
        const empiezaConDigito = /^\d/.test(calleClean);
        const calleLegible = (empiezaConDigito && !prefijoVialRe.test(calleClean))
            ? `Calle ${calleClean}`
            : calleClean;
        const altClean = String(alturaRaw || '').replace(/\s+/g, ' ').trim();
        if (Boolean(sinNumero) || /^s\/?n$/i.test(altClean)) {
            return `${calleLegible} S/N`;
        }
        if (!altClean) {
            return calleLegible;
        }
        if (/^(?:n[°ºo.]?|nro\.?|#)\s*/i.test(altClean)) {
            return `${calleLegible} ${altClean}`.replace(/\s+/g, ' ').trim();
        }
        return `${calleLegible} Nº ${altClean}`;
    }

    function normalizarIconoAliasDomicilio(aliasRaw, iconoRaw) {
        const icoCand = String(iconoRaw || '').trim().toUpperCase();
        const icono = ICONOS_DOMICILIO.includes(icoCand) ? icoCand : 'CASA';
        const meta = ICONOS_DOMICILIO_META[icono] || ICONOS_DOMICILIO_META.CASA;
        const aliasClean = sanitizarAliasDomicilioLegible(aliasRaw, icono);
        return {
            icono,
            emoji: meta.emoji,
            alias: aliasClean || meta.defaultAlias
        };
    }

    function formatearFranjaDesdeRegistro(row = {}) {
        if (!row || typeof row !== 'object') return null;
        if (row.franja_codigo && row.franja_desde && row.franja_hasta) {
            const norm = normalizarFranjaHoraria({
                franja_codigo: row.franja_codigo,
                franja_desde: row.franja_desde,
                franja_hasta: row.franja_hasta
            });
            if (norm.ok && !norm.vacia) return norm;
        }
        if (row.franja_codigo && FRANJAS_PRESET[String(row.franja_codigo).toUpperCase()]) {
            return normalizarFranjaHoraria(String(row.franja_codigo).toUpperCase());
        }
        return null;
    }

    const CONDICIONES_ENTREGA_ALTERNATIVA = {
        SI_NO_ESTOY: {
            codigo: 'SI_NO_ESTOY',
            label: 'Si no estoy en el domicilio principal'
        },
        OTRO_HORARIO: {
            codigo: 'OTRO_HORARIO',
            label: 'Si el reparto pasa en otro horario'
        }
    };

    function esCalleValidaDomicilio(calleRaw) {
        const clean = String(calleRaw || '').replace(/\s+/g, ' ').trim();
        if (!clean) return false;
        if (clean.length >= 2) return true;
        return /^[1-9]$/.test(clean);
    }

    function normalizarCondicionEntregaAlternativa(codRaw) {
        const cod = String(codRaw || '').trim().toUpperCase();
        return CONDICIONES_ENTREGA_ALTERNATIVA[cod] || CONDICIONES_ENTREGA_ALTERNATIVA.SI_NO_ESTOY;
    }

    function formatearFranjaCorta(input) {
        if (!input) return '';
        let norm = null;
        if (typeof input === 'string') {
            norm = normalizarFranjaHoraria(input);
        } else if (typeof input === 'object') {
            norm = formatearFranjaDesdeRegistro(input) || formatearFranjaDesdeRegistro({
                franja_codigo: input.franja_codigo_cliente || input.franja_codigo,
                franja_desde: input.franja_desde_cliente || input.franja_desde,
                franja_hasta: input.franja_hasta_cliente || input.franja_hasta
            });
            if ((!norm || norm.vacia) && (input.franja_horaria_preferida || input.franja_horaria_cliente || input.franja_horaria)) {
                const rawLbl = String(input.franja_horaria_preferida || input.franja_horaria_cliente || input.franja_horaria).trim();
                return rawLbl.replace(/\s*\(/g, ' ').replace(/\)/g, '').replace(/\s+a\s+/gi, '–').replace(/\s*:00/g, '').trim();
            }
        }
        if (!norm || !norm.ok || norm.vacia) return '';
        const dShort = String(norm.franja_desde || '').replace(/:00$/, '');
        const hShort = String(norm.franja_hasta || '').replace(/:00$/, '');
        if (dShort && hShort) {
            return `${dShort}–${hShort} hs`;
        }
        return norm.franja_label || '';
    }

    function construirSnapshotEntregaAlternativa(domRow = {}, condicionRaw = 'SI_NO_ESTOY') {
        if (!domRow || typeof domRow !== 'object') return null;
        const iconoNorm = String(domRow.icono || 'CASA').toUpperCase();
        const metaIco = ICONOS_DOMICILIO_META[iconoNorm] || ICONOS_DOMICILIO_META.CASA;
        const aliasLimpio = sanitizarAliasDomicilioLegible(domRow.alias, iconoNorm);
        const dirLegible = formatearDireccionCalleAlturaLegible(
            domRow.calle,
            domRow.altura,
            Boolean(domRow.sin_numero)
        );
        const frNorm = formatearFranjaDesdeRegistro(domRow);
        const condObj = normalizarCondicionEntregaAlternativa(condicionRaw);
        const limpiarMb = (t) => String(t || '').replace(/\blamda\b/gi, '').replace(/\s+/g, ' ').trim();
        return {
            domicilio_id: domRow.id ? Number(domRow.id) : null,
            alias: limpiarMb(aliasLimpio) || metaIco.defaultAlias,
            icono: iconoNorm,
            emoji: metaIco.emoji,
            direccion_legible: limpiarMb(dirLegible),
            calle: limpiarMb(domRow.calle || ''),
            altura: domRow.sin_numero ? 'S/N' : limpiarMb(domRow.altura || ''),
            sin_numero: Boolean(domRow.sin_numero),
            piso_depto: domRow.piso_depto ? limpiarMb(domRow.piso_depto) : null,
            referencia: domRow.referencia ? limpiarMb(domRow.referencia) : null,
            localidad: domRow.localidad ? limpiarMb(domRow.localidad) : null,
            latitud: domRow.latitud != null ? Number(domRow.latitud) : null,
            longitud: domRow.longitud != null ? Number(domRow.longitud) : null,
            franja_codigo: frNorm && !frNorm.vacia ? frNorm.franja_codigo : (domRow.franja_codigo || null),
            franja_desde: frNorm && !frNorm.vacia ? frNorm.franja_desde : null,
            franja_hasta: frNorm && !frNorm.vacia ? frNorm.franja_hasta : null,
            franja_horaria: frNorm && !frNorm.vacia ? frNorm.franja_label : (domRow.franja_horaria_preferida ? limpiarMb(domRow.franja_horaria_preferida) : null),
            persona_autorizada: domRow.persona_autorizada ? limpiarMb(domRow.persona_autorizada) : null,
            telefono_alternativo: domRow.telefono_alternativo ? String(domRow.telefono_alternativo).trim() : null,
            condicion_codigo: condObj.codigo,
            condicion: condObj.label
        };
    }

    return {
        FRANJAS_PRESET,
        ICONOS_DOMICILIO,
        ICONOS_DOMICILIO_META,
        OPCIONES_HORA_30MIN,
        CONDICIONES_ENTREGA_ALTERNATIVA,
        normalizarFranjaHoraria,
        sanitizarAliasDomicilioLegible,
        formatearDireccionCalleAlturaLegible,
        normalizarIconoAliasDomicilio,
        formatearFranjaDesdeRegistro,
        esCalleValidaDomicilio,
        normalizarCondicionEntregaAlternativa,
        formatearFranjaCorta,
        construirSnapshotEntregaAlternativa
    };
}));
