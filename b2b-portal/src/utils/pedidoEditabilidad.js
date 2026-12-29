export const STANDBY_TTL_DIAS_PORTAL = 5;

export const ESTADOS_EDITABLES_PORTAL = [
  'borrador',
  'pendiente',
  'en preparacion',
  'en preparación',
  'standby',
  'sin confirmar',
  'archivado',
];

const ESTADOS_CANCELADOS_PORTAL = ['cancelado', 'cancelled', 'eliminado'];

function obtenerTimestampReferenciaStandby(pedido) {
  const raw = pedido?.updated_at || pedido?.fecha_pedido || null;
  if (!raw) return NaN;
  const ts = Date.parse(raw);
  return Number.isFinite(ts) ? ts : NaN;
}

export function esPedidoReemplazadoPortal(pedido) {
  const syncMsg = String(pedido?.sync_mensaje || '').toUpperCase();
  return syncMsg.includes('[REEMPLAZADO_PORTAL]');
}

function esCandidatoBorradorStandbyOArchivado(pedido) {
  const est = String(pedido?.estado || '').toLowerCase().trim();
  const syncMsg = String(pedido?.sync_mensaje || '').toUpperCase();
  const obs = String(pedido?.observaciones || '');
  return (
    est === 'archivado' ||
    est === 'standby' ||
    est === 'sin confirmar' ||
    est === 'vencido' ||
    syncMsg.includes('[ARCHIVADO_PORTAL]') ||
    syncMsg.includes('[STANDBY_PORTAL]') ||
    syncMsg.includes('[VENCIDO_PORTAL]') ||
    obs.includes('[Archivado por cliente]')
  );
}

export function calcularVigenciaStandbyPortal(pedido, nowMs = Date.now()) {
  const syncMsg = String(pedido?.sync_mensaje || '').toUpperCase();
  const est = String(pedido?.estado || '').toLowerCase().trim();
  const marcadoVencido = syncMsg.includes('[VENCIDO_PORTAL]') || est === 'vencido';
  const refMs = obtenerTimestampReferenciaStandby(pedido);
  const diasTranscurridos = Number.isFinite(refMs)
    ? Math.max(0, Math.floor((nowMs - refMs) / 86400000))
    : 0;
  const vencidoPorTtl = esCandidatoBorradorStandbyOArchivado(pedido) && diasTranscurridos >= STANDBY_TTL_DIAS_PORTAL;
  const vencido = marcadoVencido || vencidoPorTtl;
  return {
    vencido,
    diasTranscurridos,
    diasRestantes: vencido ? 0 : Math.max(0, STANDBY_TTL_DIAS_PORTAL - diasTranscurridos),
  };
}

export function esPedidoVencidoPortal(pedido, nowMs = Date.now()) {
  if (!pedido || typeof pedido !== 'object') return false;
  if (esPedidoReemplazadoPortal(pedido)) return false;
  if (!esCandidatoBorradorStandbyOArchivado(pedido)) return false;
  return calcularVigenciaStandbyPortal(pedido, nowMs).vencido;
}

export function esPedidoArchivadoPortal(pedido, nowMs = Date.now()) {
  if (esPedidoVencidoPortal(pedido, nowMs)) return false;
  const est = String(pedido?.estado || '').toLowerCase().trim();
  const syncMsg = String(pedido?.sync_mensaje || '').toUpperCase();
  const obs = String(pedido?.observaciones || '');
  return (
    est === 'archivado' ||
    syncMsg.includes('[ARCHIVADO_PORTAL]') ||
    obs.includes('[Archivado por cliente]')
  );
}

export function esPedidoStandbyPortal(pedido, nowMs = Date.now()) {
  if (esPedidoVencidoPortal(pedido, nowMs)) return false;
  if (esPedidoArchivadoPortal(pedido, nowMs)) return false;
  const est = String(pedido?.estado || '').toLowerCase().trim();
  const syncMsg = String(pedido?.sync_mensaje || '').toUpperCase();
  return (
    est === 'standby' ||
    est === 'sin confirmar' ||
    syncMsg.includes('[STANDBY_PORTAL]')
  );
}

export function getStepIndexPedido(estado) {
  const est = String(estado || '').toLowerCase().trim();
  if (
    est === 'borrador' ||
    est === 'pendiente' ||
    est === 'en preparacion' ||
    est === 'en preparación' ||
    est === 'standby' ||
    est === 'sin confirmar' ||
    est === 'archivado'
  ) {
    return 1;
  }
  if (est === 'en proceso') {
    return 2;
  }
  if (est === 'listo para entregar') {
    return 3;
  }
  if (est === 'en ruta' || est === 'listo para retirar') {
    return 4;
  }
  if (est === 'entregado' || est === 'reclamado') {
    return 5;
  }
  return 1;
}

export function esPedidoEditableEnPortal(pedido) {
  if (!pedido || typeof pedido !== 'object') return false;
  if (pedido.facturado === true) return false;
  if (pedido.bloqueado_edicion === true) return false;

  const est = String(pedido.estado || '').toLowerCase().trim();
  if (ESTADOS_CANCELADOS_PORTAL.includes(est)) return false;

  return ESTADOS_EDITABLES_PORTAL.includes(est);
}

export function obtenerMotivoBloqueoEdicionPedido(pedido) {
  if (!pedido || typeof pedido !== 'object') {
    return 'Pedido no modificable';
  }
  const est = String(pedido.estado || '').toLowerCase().trim();
  if (ESTADOS_CANCELADOS_PORTAL.includes(est)) {
    return 'Pedido cancelado';
  }
  if (est === 'entregado' || est === 'reclamado') {
    return 'Pedido entregado';
  }
  if (est === 'en ruta') {
    return 'En reparto — no modificable';
  }
  if (est === 'listo para retirar') {
    return 'Listo para retirar — no modificable';
  }
  if (pedido.facturado === true) {
    return 'Aprobado / facturado — no modificable';
  }
  if (est === 'listo para entregar') {
    return 'Listo para entregar — no modificable';
  }
  if (est === 'en proceso') {
    return 'En preparación en depósito — no modificable';
  }
  if (pedido.bloqueado_edicion === true) {
    return 'En preparación / impreso — no modificable';
  }
  return 'Aprobado en depósito — no modificable';
}
