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

export function esPedidoArchivadoPortal(pedido) {
  const est = String(pedido?.estado || '').toLowerCase().trim();
  const syncMsg = String(pedido?.sync_mensaje || '').toUpperCase();
  const obs = String(pedido?.observaciones || '');
  return (
    est === 'archivado' ||
    syncMsg.includes('[ARCHIVADO_PORTAL]') ||
    obs.includes('[Archivado por cliente]')
  );
}

export function esPedidoStandbyPortal(pedido) {
  if (esPedidoArchivadoPortal(pedido)) return false;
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
