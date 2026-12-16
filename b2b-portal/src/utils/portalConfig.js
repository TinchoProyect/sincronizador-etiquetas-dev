export const CANONICAL_PORTAL_URL = (
  import.meta.env.VITE_PORTAL_B2B_URL || 'https://portal.lamdaser.com'
).replace(/\/+$/, '');

export const API_BASE_URL = (
  import.meta.env.VITE_API_BASE_URL ||
  (typeof window !== 'undefined' &&
  (window.location.hostname === 'localhost' ||
    window.location.hostname === '127.0.0.1' ||
    window.location.hostname.startsWith('192.168.') ||
    window.location.hostname.startsWith('10.') ||
    window.location.hostname.startsWith('100.'))
    ? 'http://127.0.0.1:3005'
    : 'https://logistica.lamdaser.com')
).replace(/\/+$/, '');

const EMAIL_SINTETICO_DOMAINS = [
  '@lamdaclientes.com',
  '@b2b.lamdaser.com',
  '@lamda.com.ar'
];

export function esEmailSintetico(email) {
  const clean = String(email || '').trim().toLowerCase();
  if (!clean) return false;
  return EMAIL_SINTETICO_DOMAINS.some((dom) => clean.endsWith(dom));
}

export function esResponsableInscripto(condicionIva) {
  return /inscripto/i.test(String(condicionIva || '').trim());
}

/**
 * Regla determinista de vista inicial de IVA por condición fiscal:
 * - Responsable Inscripto -> Precios Netos (+ IVA) si la lista permite toggle
 * - Monotributo / Consumidor Final / Exento / Sin dato -> Precios Finales (IVA incl.)
 */
export function resolverDefaultSinIvaPorCondicion(condicionIva, canToggleIva) {
  if (!canToggleIva) return false;
  return esResponsableInscripto(condicionIva);
}

export function getIvaStorageKey(clienteId) {
  const cid = String(clienteId || 'default').trim().toUpperCase();
  return `b2b_mostrar_sin_iva_v2_${cid}`;
}
