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

const MODOS_OPERACION_RECESO = Object.freeze({
    RECIBIR_PEDIDOS_DIFERIR_ENTREGA: Object.freeze({
        codigo: 'RECIBIR_PEDIDOS_DIFERIR_ENTREGA',
        label: 'Seguir recibiendo pedidos para entregar al volver'
    }),
    PAUSAR_PEDIDOS: Object.freeze({
        codigo: 'PAUSAR_PEDIDOS',
        label: 'Solo mostrar catálogo (pausar pedidos hasta volver)'
    })
});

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

function normalizarModoOperacionReceso(rawModo) {
    const m = String(rawModo || '').trim().toUpperCase();
    return m === 'RECIBIR_PEDIDOS_DIFERIR_ENTREGA'
        ? 'RECIBIR_PEDIDOS_DIFERIR_ENTREGA'
        : 'PAUSAR_PEDIDOS';
}

function normalizarConfigRecesoCrudo(raw = {}) {
    const obj = (raw && typeof raw === 'object' && !Array.isArray(raw)) ? raw : {};
    const motivoRaw = String(obj.motivo_tipo || 'VACACIONES').trim().toUpperCase();
    const motivoTipo = Object.prototype.hasOwnProperty.call(MOTIVOS_RECESO_CATALOGO, motivoRaw)
        ? motivoRaw
        : 'VACACIONES';
    const modoOperacion = normalizarModoOperacionReceso(obj.modo_operacion);
    const inicioRaw = obj.fecha_inicio !== null && obj.fecha_inicio !== undefined
        ? String(obj.fecha_inicio).trim()
        : '';
    const reapRaw = obj.fecha_reapertura !== null && obj.fecha_reapertura !== undefined
        ? String(obj.fecha_reapertura).trim()
        : '';
    return {
        activo: Boolean(obj.activo),
        modo_operacion: modoOperacion,
        motivo_tipo: motivoTipo,
        motivo_personalizado: String(obj.motivo_personalizado || '').trim().slice(0, 120),
        fecha_inicio: esFechaIsoValida(inicioRaw) ? inicioRaw : null,
        fecha_reapertura: esFechaIsoValida(reapRaw) ? reapRaw : null,
        mensaje_personalizado: String(obj.mensaje_personalizado || '').trim().slice(0, 280)
    };
}

function _restarDiasIsoUtc(isoA, isoB) {
    if (!esFechaIsoValida(isoA) || !esFechaIsoValida(isoB)) return 0;
    const msA = Date.parse(`${isoA}T12:00:00Z`);
    const msB = Date.parse(`${isoB}T12:00:00Z`);
    return Math.round((msA - msB) / 86400000);
}

function estaFechaEntregaDentroDeReceso(fechaEntregaIso, rawCfg = {}, opciones = {}) {
    const config = normalizarConfigRecesoCrudo(rawCfg);
    if (!config.activo || !esFechaIsoValida(fechaEntregaIso) || !config.fecha_reapertura) {
        return false;
    }
    const hoyAr = obtenerFechaIsoArgentina(opciones?.fechaReferencia || null);
    if (hoyAr >= config.fecha_reapertura) {
        return false;
    }
    const clean = String(fechaEntregaIso).trim();
    if (config.fecha_inicio) {
        return clean >= config.fecha_inicio && clean < config.fecha_reapertura;
    }
    return clean < config.fecha_reapertura;
}

function calcularDiasExtrasHorizonteReceso(rawCfg = {}, fechaReferencia = null) {
    const config = normalizarConfigRecesoCrudo(rawCfg);
    if (!config.activo || !config.fecha_reapertura) {
        return 0;
    }
    const hoyAr = obtenerFechaIsoArgentina(fechaReferencia);
    const diasHastaReapertura = _restarDiasIsoUtc(config.fecha_reapertura, hoyAr);
    if (diasHastaReapertura > 0) {
        return Math.min(100, diasHastaReapertura + 21);
    }
    return 0;
}

function resolverTipoServicioNodoReceso(nodo = {}) {
    if (!nodo || typeof nodo !== 'object') return 'GENERAL';
    if (Boolean(nodo.permitir_envio_barrial) || Boolean(nodo.tiene_rutas_locales) || Boolean(nodo.solo_ruta_local)) {
        return 'REPARTO_DOMICILIO';
    }
    if (Boolean(nodo.permitir_retiro_nodo)) {
        return 'PUNTO_RETIRO';
    }
    if (Boolean(nodo.permitir_encomienda)) {
        return 'CORREO_NACIONAL';
    }
    return 'GENERAL';
}

function _formatearCierreDesdeAsignada(asig = null) {
    if (!asig || typeof asig !== 'object') return '';
    const tsCorte = Number(asig.timestamp_corte || 0);
    const hora = asig.cierre_hora ? String(asig.cierre_hora).trim() : '';
    if (Number.isFinite(tsCorte) && tsCorte > 0) {
        try {
            const isoCorte = new Date(tsCorte).toLocaleDateString('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' });
            const fmtCorte = formatearFechaHumanaReceso(isoCorte);
            if (fmtCorte.larga) {
                return hora ? `${fmtCorte.larga} a las ${hora} hs` : fmtCorte.larga;
            }
        } catch (_) {}
    }
    const labelRaw = String(asig.label_corte || '').trim();
    return labelRaw ? labelRaw.charAt(0).toLowerCase() + labelRaw.slice(1) : '';
}

function evaluarEstadoRecesoTienda(rawCfg = {}, opciones = {}) {
    const config = normalizarConfigRecesoCrudo(rawCfg);
    const hoyAr = obtenerFechaIsoArgentina(opciones?.fechaReferencia || null);
    const cat = MOTIVOS_RECESO_CATALOGO[config.motivo_tipo] || MOTIVOS_RECESO_CATALOGO.VACACIONES;

    const activoConfig = Boolean(config.activo);
    const programadoFuturo = Boolean(activoConfig && config.fecha_inicio && hoyAr < config.fecha_inicio);
    const finalizadoAutomatico = Boolean(activoConfig && config.fecha_reapertura && hoyAr >= config.fecha_reapertura);
    const enRecesoAhora = Boolean(activoConfig && !programadoFuturo && !finalizadoAutomatico);

    const modoOperacion = config.modo_operacion;
    const permiteComprarEnReceso = modoOperacion === 'RECIBIR_PEDIDOS_DIFERIR_ENTREGA';
    const bloqueaPedidosAhora = Boolean(enRecesoAhora && !permiteComprarEnReceso);
    const tipoServicioNodo = resolverTipoServicioNodoReceso(opciones?.nodo || {});

    const tituloBanner = (config.motivo_tipo === 'OTRO' && config.motivo_personalizado)
        ? `Tienda en receso · ${config.motivo_personalizado}`
        : cat.titulo_banner;

    const reapFmt = formatearFechaHumanaReceso(config.fecha_reapertura);
    const iniFmt = formatearFechaHumanaReceso(config.fecha_inicio);

    const asig = (opciones?.proximaEntrega && opciones.proximaEntrega.asignada)
        ? opciones.proximaEntrega.asignada
        : null;
    const primeraEntregaIso = (asig && esFechaIsoValida(String(asig.fecha_entrega_iso || '')))
        ? String(asig.fecha_entrega_iso).trim()
        : '';
    const primeraFmt = formatearFechaHumanaReceso(primeraEntregaIso);
    const cierreTxt = _formatearCierreDesdeAsignada(asig);

    let mensajeCatalogo = '';
    let mensajeIntentoCompra = '';
    let pillHeaderTexto = '';

    if (permiteComprarEnReceso) {
        if (tipoServicioNodo === 'REPARTO_DOMICILIO' && primeraFmt.larga) {
            mensajeCatalogo = `Podés hacer tu pedido ahora y dejarlo guardado${cierreTxt ? ` (tenés tiempo hasta el ${cierreTxt})` : ''}. Retomamos las entregas el ${primeraFmt.larga}.`;
            mensajeIntentoCompra = mensajeCatalogo;
            pillHeaderTexto = `${cat.icono} Entrega ${primeraFmt.corta}`;
        } else if (tipoServicioNodo === 'PUNTO_RETIRO' && primeraFmt.larga) {
            mensajeCatalogo = `Podés dejar tu pedido encargado ahora${cierreTxt ? ` (tenés tiempo hasta el ${cierreTxt})` : ''}. Estará disponible para retirar en el local a partir del ${primeraFmt.larga}.`;
            mensajeIntentoCompra = mensajeCatalogo;
            pillHeaderTexto = `${cat.icono} Retiro ${primeraFmt.corta}`;
        } else if (primeraFmt.larga) {
            mensajeCatalogo = `Podés dejar tu pedido hecho ahora${cierreTxt ? ` (tenés tiempo hasta el ${cierreTxt})` : ''}. Retomamos las entregas el ${primeraFmt.larga}.`;
            mensajeIntentoCompra = mensajeCatalogo;
            pillHeaderTexto = `${cat.icono} Entrega ${primeraFmt.corta}`;
        } else {
            mensajeCatalogo = reapFmt.larga
                ? `Podés dejar tu pedido hecho ahora. Retomamos las entregas a partir del ${reapFmt.larga}.`
                : 'Podés dejar tu pedido hecho ahora y lo entregamos al retomar actividades.';
            mensajeIntentoCompra = mensajeCatalogo;
            pillHeaderTexto = reapFmt.corta ? `${cat.icono} Entregas ${reapFmt.corta}` : `${cat.icono} En receso`;
        }
    } else {
        mensajeCatalogo = reapFmt.larga
            ? `Podés recorrer todo el catálogo y mirar precios. A partir del ${reapFmt.larga} vas a poder hacer pedidos.`
            : 'Podés recorrer todo el catálogo y mirar precios. Pronto volveremos a habilitar los pedidos.';
        mensajeIntentoCompra = reapFmt.larga
            ? `A partir del ${reapFmt.larga} vas a poder hacer pedidos.`
            : 'Por el momento la toma de pedidos está en pausa temporal.';
        pillHeaderTexto = reapFmt.corta ? `${cat.icono} Pedidos desde ${reapFmt.corta}` : `${cat.icono} En receso`;
    }

    return {
        config,
        hoy_ar: hoyAr,
        activo_config: activoConfig,
        programado_futuro: programadoFuturo,
        finalizado_automatico: finalizadoAutomatico,
        en_receso_ahora: enRecesoAhora,
        modo_operacion: modoOperacion,
        permite_comprar_en_receso: permiteComprarEnReceso,
        bloquea_pedidos_ahora: bloqueaPedidosAhora,
        tipo_servicio_nodo: tipoServicioNodo,
        primera_entrega_iso: primeraEntregaIso || null,
        primera_entrega_larga: primeraFmt.larga,
        primera_entrega_corta: primeraFmt.corta,
        cierre_primera_entrega_label: cierreTxt,
        pill_header_texto: pillHeaderTexto,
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
    const modoOperacion = normalizarModoOperacionReceso(obj.modo_operacion);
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
            const err = new Error('La fecha de reapertura no es válida.');
            err.statusCode = 400;
            throw err;
        }
        if (inicioRaw && reapRaw && reapRaw <= inicioRaw) {
            const err = new Error('La fecha de regreso / reapertura debe ser posterior a la fecha de inicio del receso.');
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
        modo_operacion: modoOperacion,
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
    MODOS_OPERACION_RECESO,
    MOTIVOS_RECESO_CATALOGO,
    esFechaIsoValida,
    obtenerFechaIsoArgentina,
    formatearFechaHumanaReceso,
    normalizarModoOperacionReceso,
    estaFechaEntregaDentroDeReceso,
    calcularDiasExtrasHorizonteReceso,
    resolverTipoServicioNodoReceso,
    evaluarEstadoRecesoTienda,
    validarYNormalizarConfigReceso
};
