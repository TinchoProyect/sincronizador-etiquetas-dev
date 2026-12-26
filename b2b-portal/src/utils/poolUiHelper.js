export function esOrdenActivaPool(orden) {
  return !String(orden?.estado || '').startsWith('CANCELADA');
}

export function esOrdenEditablePorCliente(orden, campana) {
  if (!orden || !campana) return false;
  if (!['RESERVADA', 'ESPERANDO_CARGA_TRANSPORTE', 'ESPERANDO_HABILITACION_PAGO'].includes(orden.estado)) return false;
  if (!['PUBLICADA', 'CUPO_ALCANZADO_ABIERTA', 'PUBLICADA_PREVENTA'].includes(campana.estado)) return false;
  if (campana.fecha_corte_efectiva && new Date(campana.fecha_corte_efectiva).getTime() <= Date.now()) {
    return false;
  }
  return true;
}

export function ordenRequiereAccionCliente(orden) {
  if (!orden || !esOrdenActivaPool(orden)) return false;
  return ['PENDIENTE_PAGO', 'PENDIENTE_SENA', 'PENDIENTE_PAGO_AL_ARRIBO'].includes(orden.estado) || Boolean(orden.motivo_rechazo_pago);
}

/**
 * Resolvedor único de estado comercial y reglas visuales de campaña.
 * Evita mostrar relojes activos junto a carteles de cierre o cupo completo.
 */
export function resolverEstadoVisualCampana(c) {
  if (!c) {
    return {
      badgeTexto: 'No disponible',
      badgeTone: 'muted',
      mostrarReloj: false,
      puedeReservar: false,
      ctaLabel: 'No disponible',
      textoCupo: '',
      textoSecundarioCupo: ''
    };
  }

  const res = Number(c.cajas_reservadas_activas || 0);
  const min = Number(c.cupo_minimo_cajas || 1);
  const max = c.cupo_maximo_cajas ? Number(c.cupo_maximo_cajas) : null;
  const disp = c.disponibles_hasta_maximo !== null && c.disponibles_hasta_maximo !== undefined
    ? Number(c.disponibles_hasta_maximo)
    : (max !== null ? Math.max(0, max - res) : null);
  const corteVencido = Boolean(c.fecha_corte_efectiva && new Date(c.fecha_corte_efectiva).getTime() <= Date.now());

  if (c.pausada_por_lamda || c.estado === 'PAUSADA_POR_LAMDA') {
    return {
      badgeTexto: 'Pausada preventivamente',
      badgeTone: 'warn',
      mostrarReloj: false,
      puedeReservar: false,
      ctaLabel: 'Publicación en pausa',
      textoCupo: `${res} de ${max || min} cajas vendidas`,
      textoSecundarioCupo: c.motivo_pausa_lamda || 'Pausada por verificación operativa de LAMDA'
    };
  }

  if (disp === 0) {
    return {
      badgeTexto: 'Cupo completo',
      badgeTone: 'warn',
      mostrarReloj: false,
      puedeReservar: false,
      ctaLabel: 'Cupo completo',
      textoCupo: `Lote completo (${res}/${max || min} cajas)`,
      textoSecundarioCupo: 'No quedan lugares disponibles en este envío'
    };
  }

  if (c.estado === 'PUBLICADA_PREVENTA') {
    return {
      badgeTexto: 'Salida confirmada',
      badgeTone: 'ok',
      mostrarReloj: Boolean(c.fecha_limite_pago_anticipado && new Date(c.fecha_limite_pago_anticipado).getTime() > Date.now()),
      puedeReservar: true,
      ctaLabel: 'Confirmar compra',
      textoCupo: `${res} de ${max || min} cajas asignadas`,
      textoSecundarioCupo: disp !== null ? `Quedan ${disp} cajas disponibles en este viaje` : ''
    };
  }

  if (c.estado === 'CUPO_CONFIRMADO_INTEGRANDO_SENAS') {
    return {
      badgeTexto: 'Cupo completo · Integrando señas',
      badgeTone: 'warn',
      mostrarReloj: false,
      puedeReservar: disp !== 0,
      ctaLabel: disp !== 0 ? 'Sumarme al lote' : 'Cupo completo',
      textoCupo: `${res} de ${min} cajas confirmadas`,
      textoSecundarioCupo: disp !== null && disp > 0 ? `Quedan ${disp} cajas adicionales disponibles` : ''
    };
  }

  if (c.estado === 'DESPACHO_GARANTIZADO_AUTORIZADO') {
    return {
      badgeTexto: 'Despacho garantizado',
      badgeTone: 'ok',
      mostrarReloj: false,
      puedeReservar: false,
      ctaLabel: 'Lote en preparación de despacho',
      textoCupo: `${res} de ${min} cajas confirmadas`,
      textoSecundarioCupo: '100% de señas conciliadas por LAMDA'
    };
  }

  if (['EN_TRANSITO', 'EN_TRANSITO_ORIGEN', 'CERRADA_PREVENTA_EN_TRANSITO'].includes(c.estado) && disp !== 0) {
    return {
      badgeTexto: 'En viaje a La Plata',
      badgeTone: 'info',
      mostrarReloj: false,
      puedeReservar: true,
      ctaLabel: 'Reservar disponible en ruta',
      textoCupo: `${res} de ${max || min} cajas asignadas`,
      textoSecundarioCupo: disp !== null ? `Quedan ${disp} cajas libres (con seña o pago al arribo)` : ''
    };
  }

  if (c.estado === 'PUBLICADA' && !corteVencido) {
    return {
      badgeTexto: 'Compra abierta',
      badgeTone: 'info',
      mostrarReloj: true,
      puedeReservar: true,
      ctaLabel: 'Reservar cajas',
      textoCupo: `${res} de ${min} cajas para confirmar el lote`,
      textoSecundarioCupo: disp !== null ? `Quedan ${disp} cajas disponibles` : ''
    };
  }

  if (c.estado === 'CUPO_ALCANZADO_ABIERTA' && !corteVencido) {
    return {
      badgeTexto: 'Lote confirmado · Todavía podés sumarte',
      badgeTone: 'ok',
      mostrarReloj: true,
      puedeReservar: true,
      ctaLabel: 'Sumarme al lote',
      textoCupo: `${res} cajas reservadas (mínimo alcanzado)`,
      textoSecundarioCupo: disp !== null ? `Quedan ${disp} cajas disponibles` : ''
    };
  }

  const labelsCerradas = {
    EN_DECISION_CORTE: 'Cierre en evaluación',
    CONFIRMADA_EN_COBRO: 'Lote confirmado · En cobro',
    DESPACHO_GARANTIZADO_AUTORIZADO: 'Despacho garantizado autorizado',
    LISTA_PARA_DESPACHO: 'Preparando despacho en origen',
    EN_TRANSITO_ORIGEN: 'En viaje hacia La Plata',
    EN_DEPOSITO_LAMDA: 'Recibido en depósito LAMDA',
    EN_REPARTO_LOCAL: 'En reparto local',
    ENTREGADA_TOTAL: 'Entregado',
    CERRADA_LIQUIDADA: 'Compra finalizada',
    CANCELADA_SIN_CUPO: 'Cancelada sin cupo mínimo',
    CANCELADA_ADMIN: 'Compra cancelada'
  };

  return {
    badgeTexto: labelsCerradas[c.estado] || 'Compra cerrada',
    badgeTone: 'muted',
    mostrarReloj: false,
    puedeReservar: false,
    ctaLabel: 'Esta compra grupal ya cerró',
    textoCupo: `${res} cajas reservadas`,
    textoSecundarioCupo: ''
  };
}

export function resolverEstadoOrdenComercial(orden) {
  const est = String(orden?.estado || '');
  switch (est) {
    case 'ESPERANDO_CARGA_TRANSPORTE':
      return { label: 'Cupo firme · Esperando confirmación de carga y guía', tone: 'info', requiereAccion: false };
    case 'ESPERANDO_HABILITACION_PAGO':
      return { label: 'Reserva firme · Esperando completar cupo del lote para señar', tone: 'info', requiereAccion: false };
    case 'RESERVADA':
      return { label: 'Reserva confirmada · Pago al arribo', tone: 'info', requiereAccion: false };
    case 'PENDIENTE_PAGO':
      return { label: 'Pendiente de transferencia total', tone: 'warn', requiereAccion: true };
    case 'PENDIENTE_SENA':
      return { label: 'Pendiente pago de seña', tone: 'warn', requiereAccion: true };
    case 'SENA_ACREDITADA_PENDIENTE_SALDO':
      return { label: 'Seña acreditada · Saldo al arribo', tone: 'ok', requiereAccion: false };
    case 'PENDIENTE_PAGO_AL_ARRIBO':
      return { label: 'Arribado · Pendiente de pago al arribo', tone: 'warn', requiereAccion: true };
    case 'COMPROBANTE_EN_REVISION':
      return { label: 'Comprobante enviado · En verificación', tone: 'info', requiereAccion: false };
    case 'PAGO_LIBERADO':
    case 'PAGO_TOTAL_ACREDITADO':
      return { label: 'Pago confirmado · Liberado para entrega', tone: 'ok', requiereAccion: false };
    case 'EN_TRANSITO_HACIA_LP':
      return { label: 'En viaje hacia La Plata', tone: 'info', requiereAccion: false };
    case 'EN_DEPOSITO_LAMDA':
      return { label: 'En depósito LAMDA (control de calidad)', tone: 'info', requiereAccion: false };
    case 'EN_REPARTO_LOCAL':
      return { label: 'En reparto hacia tu local', tone: 'ok', requiereAccion: false };
    case 'ENTREGADA_PARCIAL':
      return { label: 'Entrega parcial realizada', tone: 'warn', requiereAccion: false };
    case 'ENTREGADA':
      return { label: 'Entregado en tu local', tone: 'ok', requiereAccion: false };
    case 'RETENIDA_CUARENTENA':
      return { label: 'En revisión de calidad en depósito', tone: 'warn', requiereAccion: false };
    case 'CANCELADA_POR_CLIENTE':
      return { label: 'Cancelada por vos', tone: 'muted', requiereAccion: false };
    case 'CANCELADA_POOL_NO_COMPLETADO':
      return { label: 'Compra cancelada por falta de cupo', tone: 'muted', requiereAccion: false };
    case 'CANCELADA_FALTA_DE_PAGO':
      return { label: 'Cancelada por vencimiento de pago', tone: 'muted', requiereAccion: false };
    default:
      return { label: 'En seguimiento', tone: 'info', requiereAccion: false };
  }
}

export function calcularEstimadoBeneficiosPublico(campana, cantidadCajas, precioUnitFinalBase, modalidadPago = 'RESERVA_CON_SENA') {
  const qty = Math.max(1, parseInt(cantidadCajas || 1, 10));
  const baseTotal = Math.round((qty * Number(precioUnitFinalBase || 0) + Number.EPSILON) * 100) / 100;
  const prev = campana?.preventa || {};
  const dispPrev = Number(prev.cajas_disponibles || 0);
  const dtoPrevPct = Number(prev.descuento_pct || 0);
  const cajasPrev = (dispPrev > 0 && dtoPrevPct > 0) ? Math.min(qty, dispPrev) : 0;

  // Si la campaña usa el motor de Dos Bolsillos, reflejar exactamente el precio por tramo proyectado
  const tramos = Array.isArray(campana?.precios_por_cantidad) ? campana.precios_por_cantidad : [];
  if (tramos.length > 0) {
    let tramoSel = tramos[0];
    for (const tr of tramos) {
      const okMin = qty >= Number(tr.min_cajas || 1);
      const okMax = tr.max_cajas === null || tr.max_cajas === undefined || qty <= Number(tr.max_cajas);
      if (okMin && okMax) { tramoSel = tr; break; }
      if (okMin) tramoSel = tr;
    }
    const modKey = String(modalidadPago || 'RESERVA_CON_SENA').toUpperCase();
    const pUnitTramo = modKey === 'PAGO_ANTICIPADO_TOTAL'
      ? Number(tramoSel.final_caja_anticipado || precioUnitFinalBase || 0)
      : (modKey === 'RESERVA_PAGO_AL_ARRIBO'
        ? Number(tramoSel.final_caja_arribo || precioUnitFinalBase || 0)
        : Number(tramoSel.final_caja_sena || precioUnitFinalBase || 0));
    const subTramo = Math.round((qty * pUnitTramo + Number.EPSILON) * 100) / 100;
    const ahorroPrev = cajasPrev > 0 ? Math.round((cajasPrev * Number(precioUnitFinalBase || 0) * (dtoPrevPct / 100) + Number.EPSILON) * 100) / 100 : 0;
    const totalFinal = Math.max(0, Math.round((subTramo - ahorroPrev + Number.EPSILON) * 100) / 100);
    return {
      baseTotal,
      totalFinal,
      ahorro: Math.max(0, Math.round((baseTotal - totalFinal + Number.EPSILON) * 100) / 100),
      cajasPrev,
      dtoPrevPct: cajasPrev > 0 ? dtoPrevPct : 0,
      dtoVolPct: Number(tramoSel.ahorro_pct || 0),
      tramoLabel: tramoSel.label || ''
    };
  }

  const escala = Array.isArray(campana?.escala_volumen) ? campana.escala_volumen : [];
  let dtoVolPct = 0;
  for (const tr of escala) {
    if (qty >= Number(tr.min_cajas || 999)) dtoVolPct = Number(tr.descuento_pct || 0);
  }

  const ahorroPrev = cajasPrev > 0 ? Math.round((cajasPrev * Number(precioUnitFinalBase || 0) * (dtoPrevPct / 100) + Number.EPSILON) * 100) / 100 : 0;
  const sub = baseTotal - ahorroPrev;
  const ahorroVol = dtoVolPct > 0 ? Math.round((sub * (dtoVolPct / 100) + Number.EPSILON) * 100) / 100 : 0;
  const ahorro = Math.min(Math.round((ahorroPrev + ahorroVol + Number.EPSILON) * 100) / 100, Math.round((baseTotal * 0.4 + Number.EPSILON) * 100) / 100);
  return {
    baseTotal,
    totalFinal: Math.round((baseTotal - ahorro + Number.EPSILON) * 100) / 100,
    ahorro,
    cajasPrev,
    dtoPrevPct: cajasPrev > 0 ? dtoPrevPct : 0,
    dtoVolPct
  };
}

export function getToneBadgeStyle(tone) {
  switch (tone) {
    case 'ok':
      return { background: 'rgba(16,185,129,0.16)', color: '#6ee7b7', border: '1px solid rgba(16,185,129,0.35)' };
    case 'warn':
      return { background: 'rgba(245,158,11,0.16)', color: '#fcd34d', border: '1px solid rgba(245,158,11,0.35)' };
    case 'info':
      return { background: 'rgba(139,92,246,0.18)', color: '#ddd6fe', border: '1px solid rgba(167,139,250,0.35)' };
    default:
      return { background: 'rgba(148,163,184,0.14)', color: '#cbd5e1', border: '1px solid rgba(148,163,184,0.28)' };
  }
}
