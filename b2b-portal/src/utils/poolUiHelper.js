export function esOrdenActivaPool(orden) {
  return !String(orden?.estado || '').startsWith('CANCELADA');
}

export function esOrdenEditablePorCliente(orden, campana) {
  if (!orden || !campana) return false;
  if (orden.estado !== 'RESERVADA') return false;
  if (!['PUBLICADA', 'CUPO_ALCANZADO_ABIERTA'].includes(campana.estado)) return false;
  if (campana.fecha_corte_efectiva && new Date(campana.fecha_corte_efectiva).getTime() <= Date.now()) {
    return false;
  }
  return true;
}

export function ordenRequiereAccionCliente(orden) {
  if (!orden || !esOrdenActivaPool(orden)) return false;
  return orden.estado === 'PENDIENTE_PAGO' || Boolean(orden.motivo_rechazo_pago);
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

  if (disp === 0) {
    return {
      badgeTexto: 'Cupo completo',
      badgeTone: 'warn',
      mostrarReloj: false,
      puedeReservar: false,
      ctaLabel: 'Cupo completo',
      textoCupo: `Lote completo (${res}/${max || min} cajas)`,
      textoSecundarioCupo: 'No quedan lugares disponibles en esta entrega'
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
    case 'RESERVADA':
      return { label: 'Reservada · Esperando completar lote', tone: 'info', requiereAccion: false };
    case 'PENDIENTE_PAGO':
      return { label: 'Lote confirmado · Pendiente de transferencia', tone: 'warn', requiereAccion: true };
    case 'COMPROBANTE_EN_REVISION':
      return { label: 'Comprobante enviado · En verificación', tone: 'info', requiereAccion: false };
    case 'PAGO_LIBERADO':
      return { label: 'Pago confirmado · En preparación', tone: 'ok', requiereAccion: false };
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
