import { API_BASE_URL, esHostLaboratorioRed } from './portalConfig';
import { supabase, isSupabaseOfflineLab } from '../supabaseClient';

export function formatArs(value, decimals = 2) {
  const n = Number(value || 0);
  return n.toLocaleString('es-AR', {
    style: 'currency',
    currency: 'ARS',
    minimumFractionDigits: decimals === 0 ? 0 : 0,
    maximumFractionDigits: decimals
  });
}

export function resolvePoolMediaUrl(relativeOrUid) {
  const s = String(relativeOrUid || '').trim();
  if (!s) return '';
  if (s.startsWith('http://') || s.startsWith('https://')) return s;
  if (s.startsWith('/api/')) return `${API_BASE_URL}${s}`;
  return `${API_BASE_URL}/api/public/pool/media/${encodeURIComponent(s)}`;
}

export async function getB2BAuthHeaders(profile = null) {
  const headers = {};
  if (isSupabaseOfflineLab) {
    headers.Authorization = 'Bearer LAB-OFFLINE-TOKEN';
    if (profile?.cliente_id && profile.cliente_id !== 'LAB-DEMO') {
      headers['X-Lab-Cliente-Codigo'] = String(profile.cliente_id);
    }
    return headers;
  }
  const { data } = await supabase.auth.getSession();
  const accessToken = data?.session?.access_token;
  if (accessToken) {
    headers.Authorization = `Bearer ${accessToken}`;
  } else if (
    typeof window !== 'undefined' &&
    esHostLaboratorioRed(window.location.hostname)
  ) {
    headers.Authorization = 'Bearer LAB-OFFLINE-TOKEN';
    if (profile?.cliente_id && profile.cliente_id !== 'LAB-DEMO') {
      headers['X-Lab-Cliente-Codigo'] = String(profile.cliente_id);
    }
  }
  return headers;
}

export async function fetchPoolPublic(path, options = {}) {
  const url = `${API_BASE_URL}/api/public/pool${path}`;
  const res = await fetch(url, options);
  const json = await res.json().catch(() => ({}));
  if (!res.ok || json.success === false) {
    const err = new Error(json.error || `Error HTTP ${res.status}`);
    err.status = res.status;
    err.code = json.code;
    err.disponibles = json.disponibles;
    throw err;
  }
  return json;
}

export async function fetchPoolB2B(path, profile = null, options = {}) {
  const authHeaders = await getB2BAuthHeaders(profile);
  return fetchPoolPublic(path, {
    ...options,
    headers: {
      ...authHeaders,
      ...(options.headers || {})
    }
  });
}

export function formatTiempoRestante(fechaCorteIso) {
  if (!fechaCorteIso) return 'Sin corte definido';
  const diffMs = new Date(fechaCorteIso).getTime() - Date.now();
  if (diffMs <= 0) return 'Corte cumplido';
  const dias = Math.floor(diffMs / 86400000);
  const horas = Math.floor((diffMs % 86400000) / 3600000);
  if (dias > 0) return `Cierra en ${dias}d ${horas}h`;
  const mins = Math.floor((diffMs % 3600000) / 60000);
  return `Cierra en ${horas}h ${mins}m`;
}
