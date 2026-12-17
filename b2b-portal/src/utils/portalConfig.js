export const CANONICAL_PORTAL_URL = (
  import.meta.env.VITE_PORTAL_B2B_URL || 'https://portal.lamdaser.com'
).replace(/\/+$/, '');

export function esHostLaboratorioRed(hostname = '') {
  const h = String(hostname || '').trim().toLowerCase();
  return (
    h === 'localhost' ||
    h === '127.0.0.1' ||
    h.startsWith('192.168.') ||
    h.startsWith('10.') ||
    h.startsWith('100.') ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(h)
  );
}

function resolveApiBaseUrl() {
  if (import.meta.env.VITE_API_BASE_URL) {
    return String(import.meta.env.VITE_API_BASE_URL);
  }
  if (typeof window !== 'undefined') {
    const { protocol, hostname, port, origin } = window.location;
    if (esHostLaboratorioRed(hostname)) {
      if (String(port) === '3005') {
        return origin;
      }
      return `${protocol || 'http:'}//${hostname}:3005`;
    }
  }
  return 'https://logistica.lamdaser.com';
}

export const API_BASE_URL = resolveApiBaseUrl().replace(/\/+$/, '');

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
