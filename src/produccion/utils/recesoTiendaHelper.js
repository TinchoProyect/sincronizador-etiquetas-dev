'use strict';

/**
 * Helper canónico (100% puro, sin BD) para el Modo Receso / Vacaciones
 * de cualquier Tienda Nodo.
 *
 * Permite:
 *  - Catálogo de motivos estándar + motivo personalizado ("OTRO").
 *  - Validación estricta de fechas ISO ('YYYY-MM-DD') en horario Argentina.
 *  - Cálculo determinista del estado vivo (`en_receso_ahora`,
 *    `programado_futuro`, `finalizado_automatico`) para que la tienda
 *    muestre catálogo completo pero pause compras hasta la fecha de reapertura.
 */

const DIAS_SEMANA_LARGO = Object.freeze([
    'domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'
]);
const DIAS_SEMANA_CORTO = Object.freeze([
    'dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb'
]);
const MESES_LARGO = Object.freeze([
    'enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio',
    'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'
]);

const MOTIVOS_RECESO_CATALOGO = Object.freeze({
    VACACIONES: Object.freeze({
        codigo: 'VACACIONES',
        icono: '🏖️',
        label: 'Vacaciones',
        titulo_banner: 'Tienda en receso por vacaciones'
    }),
    RECESO_TEMPORAL: Object.freeze({
        codigo: 'RECESO_TEMPORAL',
        icono: '⏸️',
        label: 'Receso temporal',
        titulo_banner: 'Tienda en receso temporal'
    }),
    REFORMAS_INVENTARIO: Object.freeze({
        codigo: 'REFORMAS_INVENTARIO',
        icono: '🛠️',
        label: 'Mejoras e inventario',
        titulo_banner: 'Receso por mejoras e inventario'
    }),
    FERIADO_ESPECIAL: Object.freeze({
        codigo: 'FERIADO_ESPECIAL',
        icono: '📅',
        label: 'Feriado especial',
        titulo_banner: 'Receso por feriado'
    }),
    OTRO: Object.freeze({
        codigo: 'OTRO',
        icono: '📢',
        label: 'Otro motivo',
        titulo_banner: 'Tienda en receso temporal'
    })
});

function esFechaIsoValida(val) {
    if (typeof val !== 'string') return false;
    const s = val.trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
    const [y, m, d] = s.split('-').map(Number);
    if (!Number.isInteger(y) || !Number.isInteger(m) || !Number.isInteger(d)) return false;
    if (m < 1 || m > 12 || d < 1 || d > 31) return false;
    const dt = new Date(Date.UTC(y, m - 1, d, 12, 0, 0));
    return dt.getUTCFullYear() === y && (dt.getUTCMonth() + 1) === m && dt.getUTCDate() === d;
}

function obtenerFechaIsoArgentina(fechaReferencia = null) {
    if (typeof fechaReferencia === 'string' && esFechaIsoValida(fechaReferencia.trim())) {
        return fechaReferencia.trim();
    }
    let dt;
    if (fechaReferencia instanceof Date && !Number.isNaN(fechaReferencia.getTime())) {
        dt = fechaReferencia;
    } else if (fechaReferencia) {
        const parsed = new Date(fechaReferencia);
        dt = Number.isNaN(parsed.getTime()) ? new Date() : parsed;
    } else {
        dt = new Date();
    }
    try {
        return dt.toLocaleDateString('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' });
    } catch (_) {
        const arMs = dt.getTime() - (3 * 60 * 60 * 1000);
        return new Date(arMs).toISOString().slice(0, 10);
    }
}

function formatearFechaHumanaReceso(fechaIso) {
    if (!esFechaIsoValida(fechaIso)) {
        return { larga: '', corta: '' };
    }
    const clean = String(fechaIso).trim();
    const dt = new Date(`${clean}T12:00:00Z`);
    const diaSemLargo = DIAS_SEMANA_LARGO[dt.getUTCDay()];
    const diaSemCorto = DIAS_SEMANA_CORTO[dt.getUTCDay()];
    const diaNum = dt.getUTCDate();
    const mesIdx = dt.getUTCMonth();
    const mesLargo = MESES_LARGO[mesIdx];
    const dd = String(diaNum).padStart(2, '0');
    const mm = String(mesIdx + 1).padStart(2, '0');
    return {
        larga: `${diaSemLargo} ${diaNum} de ${mesLargo}`,
        corta: `${diaSemCorto} ${dd}/${mm}`
    };
}

function normalizarConfigRecesoCrudo(raw = {}) {
    const obj = (raw && typeof raw === 'object' && !Array.isArray(raw)) ? raw : {};
    const motivoRaw = String(obj.motivo_tipo || 'VACACIONES').trim().toUpperCase();
    const motivoTipo = Object.prototype.hasOwnProperty.call(MOTIVOS_RECESO_CATALOGO, motivoRaw)
        ? motivoRaw
        : 'VACACIONES';
    const inicioRaw = obj.fecha_inicio !== null && obj.fecha_inicio !== undefined
        ? String(obj.fecha_inicio).trim()
        : '';
    const reapRaw = obj.fecha_reapertura !== null && obj.fecha_reapertura !== undefined
        ? String(obj.fecha_reapertura).trim()
        : '';
    return {
        activo: Boolean(obj.activo),
        motivo_tipo: motivoTipo,
        motivo_personalizado: String(obj.motivo_personalizado || '').trim().slice(0, 120),
        fecha_inicio: esFechaIsoValida(inicioRaw) ? inicioRaw : null,
        fecha_reapertura: esFechaIsoValida(reapRaw) ? reapRaw : null,
        mensaje_personalizado: String(obj.mensaje_personalizado || '').trim().slice(0, 280)
    };
}

function evaluarEstadoRecesoTienda(rawCfg = {}, opciones = {}) {
    const config = normalizarConfigRecesoCrudo(rawCfg);
    const hoyAr = obtenerFechaIsoArgentina(opciones?.fechaReferencia || null);
    const cat = MOTIVOS_RECESO_CATALOGO[config.motivo_tipo] || MOTIVOS_RECESO_CATALOGO.VACACIONES;

    const activoConfig = Boolean(config.activo);
    const programadoFuturo = Boolean(activoConfig && config.fecha_inicio && hoyAr < config.fecha_inicio);
    const finalizadoAutomatico = Boolean(activoConfig && config.fecha_reapertura && hoyAr >= config.fecha_reapertura);
    const enRecesoAhora = Boolean(activoConfig && !programadoFuturo && !finalizadoAutomatico);

    const tituloBanner = (config.motivo_tipo === 'OTRO' && config.motivo_personalizado)
        ? `Tienda en receso · ${config.motivo_personalizado}`
        : cat.titulo_banner;

    const reapFmt = formatearFechaHumanaReceso(config.fecha_reapertura);
    const iniFmt = formatearFechaHumanaReceso(config.fecha_inicio);

    const mensajeCatalogo = reapFmt.larga
        ? `Podés recorrer todo el catálogo y mirar precios. A partir del ${reapFmt.larga} vas a poder hacer pedidos.`
        : 'Podés recorrer todo el catálogo y mirar precios. Pronto volveremos a habilitar los pedidos.';

    const mensajeIntentoCompra = reapFmt.larga
        ? `A partir del ${reapFmt.larga} vas a poder hacer pedidos.`
        : 'Por el momento la toma de pedidos está en pausa temporal.';

    return {
        config,
        hoy_ar: hoyAr,
        activo_config: activoConfig,
        programado_futuro: programadoFuturo,
        finalizado_automatico: finalizadoAutomatico,
        en_receso_ahora: enRecesoAhora,
        icono: cat.icono,
        motivo_label: cat.label,
        titulo_banner: tituloBanner,
        reapertura_larga: reapFmt.larga,
        reapertura_corta: reapFmt.corta,
        inicio_larga: iniFmt.larga,
        inicio_corta: iniFmt.corta,
        mensaje_catalogo: mensajeCatalogo,
        mensaje_intento_compra: mensajeIntentoCompra,
        mensaje_personalizado: config.mensaje_personalizado
    };
}

function validarYNormalizarConfigReceso(raw = {}) {
    const obj = (raw && typeof raw === 'object' && !Array.isArray(raw)) ? raw : {};
    const activo = Boolean(obj.activo);
    const motivoRaw = String(obj.motivo_tipo || 'VACACIONES').trim().toUpperCase();
    const motivoTipo = Object.prototype.hasOwnProperty.call(MOTIVOS_RECESO_CATALOGO, motivoRaw)
        ? motivoRaw
        : 'VACACIONES';
    const motivoPersonalizado = String(obj.motivo_personalizado || '').trim().slice(0, 120);
    const inicioRaw = obj.fecha_inicio !== null && obj.fecha_inicio !== undefined
        ? String(obj.fecha_inicio).trim()
        : '';
    const reapRaw = obj.fecha_reapertura !== null && obj.fecha_reapertura !== undefined
        ? String(obj.fecha_reapertura).trim()
        : '';
    const mensajePersonalizado = String(obj.mensaje_personalizado || '').trim().slice(0, 280);

    if (activo) {
        if (inicioRaw && !esFechaIsoValida(inicioRaw)) {
            const err = new Error('La fecha de inicio del receso no es válida.');
            err.statusCode = 400;
            throw err;
        }
        if (reapRaw && !esFechaIsoValida(reapRaw)) {
            const err = new Error('La fecha de reapertura de pedidos no es válida.');
            err.statusCode = 400;
            throw err;
        }
        if (inicioRaw && reapRaw && reapRaw <= inicioRaw) {
            const err = new Error('La fecha a partir de la cual volvés a tomar pedidos debe ser posterior a la fecha de inicio del receso.');
            err.statusCode = 400;
            throw err;
        }
        if (motivoTipo === 'OTRO' && !motivoPersonalizado) {
            const err = new Error('Indicá brevemente el motivo del receso (o elegí una opción de la lista).');
            err.statusCode = 400;
            throw err;
        }
    }

    const config = {
        activo,
        motivo_tipo: motivoTipo,
        motivo_personalizado: motivoPersonalizado,
        fecha_inicio: inicioRaw && esFechaIsoValida(inicioRaw) ? inicioRaw : null,
        fecha_reapertura: reapRaw && esFechaIsoValida(reapRaw) ? reapRaw : null,
        mensaje_personalizado: mensajePersonalizado
    };

    return {
        config,
        estado: evaluarEstadoRecesoTienda(config)
    };
}

module.exports = {
    MOTIVOS_RECESO_CATALOGO,
    esFechaIsoValida,
    obtenerFechaIsoArgentina,
    formatearFechaHumanaReceso,
    evaluarEstadoRecesoTienda,
    validarYNormalizarConfigReceso
};
