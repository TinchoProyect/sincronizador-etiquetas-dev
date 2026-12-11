import React, { useState, useEffect } from 'react';
import { supabaseAnonimaPublica, isSupabaseOfflineLab } from '../supabaseClient';
import { AlertCircle } from 'lucide-react';
import Swal from 'sweetalert2';
import RetiroCheckinWizard from '../components/RetiroCheckinWizard';

const API_BASE_URL = (
  import.meta.env.VITE_API_BASE_URL ||
  (typeof window !== 'undefined' && (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1')
    ? 'http://127.0.0.1:3005'
    : 'https://logistica.lamdaser.com')
).replace(/\/+$/, '');

const limpiarDescripcionProducto = (raw) => {
  if (!raw) return '';
  return String(raw)
    .replace(/\s*x\s*\d+(\.\d+)?\s*(kg|g|gr|kilo|kilos|un|uni|u|l|lt|cc)?\b/gi, '')
    .replace(/\s*\d+\s*x\s*\d+\b/gi, '')
    .replace(/\s*\(\s*.*?\s*\)/g, '')
    .replace(/\s*-\s*\d+(\.\d+)?\s*(kg|g|gr)\b/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
};

export default function CheckinPublico({ path }) {
  const rawPath = path || window.location.hash || window.location.pathname || '';
  const params = new URLSearchParams(window.location.search);
  const hashFromParam = params.get('hash');

  let targetHash = hashFromParam || '';
  if (!targetHash) {
    const parts = rawPath.split('/checkin/');
    if (parts.length > 1) {
      targetHash = parts[1].split('?')[0].split('#')[0].split('/')[0].trim();
    }
  }

  const [loading, setLoading] = useState(true);
  const [retiro, setRetiro] = useState(null);
  const [catalogo, setCatalogo] = useState([]);
  const [contactosConocidos, setContactosConocidos] = useState([]);
  const [errorMsg, setErrorMsg] = useState('');

  useEffect(() => {
    if (targetHash) {
      cargarRetiroYCatalogo();
    } else {
      setLoading(false);
      setErrorMsg('No se proporcionó un código de retiro válido.');
    }
  }, [targetHash]);

  const cargarRetiroYCatalogo = async () => {
    try {
      setLoading(true);
      setErrorMsg('');

      if (isSupabaseOfflineLab) {
        const res = await fetch(`${API_BASE_URL}/api/public/retiro/${encodeURIComponent(targetHash)}`);
        const json = await res.json();
        if (!res.ok || !json.success || !json.data) {
          throw new Error(json.error || 'El enlace de retiro no existe o no está disponible.');
        }
        const d = json.data;
        const det = d.detalles || {};
        const conocidos = Array.isArray(d.contactos_conocidos) ? d.contactos_conocidos : [];
        setContactosConocidos(conocidos.map(c => ({
          contacto_ref: c.contacto_ref,
          nombre: c.nombre || '',
          apellido: c.apellido || '',
          cargo: c.cargo || '',
          cargo_display: c.cargo_display || '',
          celular: '',
          celular_mascara: c.celular_mascara || '',
          es_linea_empresa: Boolean(c.es_linea_empresa),
          incompleto: Boolean(c.incompleto),
          label: `${c.label} · ${c.celular_mascara}`
        })));
        setRetiro({
          id: d.id_orden,
          codigo_qr_hash: targetHash,
          cliente_nombre: d.cliente_nombre,
          estado_logistico: d.estado_logistico,
          responsable_nombre: d.responsable_nombre || '',
          responsable_apellido: d.responsable_apellido || '',
          responsable_cargo: d.responsable_cargo || '',
          responsable_celular: d.responsable_celular || '',
          responsable_contacto_ref: d.responsable_contacto_ref || '',
          responsable_celular_mascara: d.responsable_celular_mascara || '',
          descripcion_externa: det.descripcion_externa || '',
          motivo: det.motivo || '',
          bultos: det.bultos || 1,
          tipo_bulto: det.tipo_bulto || 'Bolsa',
          kilos: det.kilos || '',
          codigo_articulo_informado: det.codigo_articulo_informado || '',
          numero_lote_informado: det.numero_lote_informado || '',
          sin_datos_etiqueta: Boolean(det.sin_datos_etiqueta),
          motivo_sin_etiqueta: det.motivo_sin_etiqueta || '',
          articulo_numero_sugerido: det.articulo_numero_sugerido || null,
          articulo_descripcion_sugerida: det.articulo_descripcion_sugerida || null,
          articulo_origen_sugerencia: det.articulo_origen_sugerencia || null,
          evidencias: Array.isArray(d.evidencias) ? d.evidencias : []
        });

        try {
          const resCat = await fetch(`${API_BASE_URL}/api/public/retiro/${encodeURIComponent(targetHash)}/catalogo`);
          const catJson = await resCat.json();
          if (catJson.success && Array.isArray(catJson.items)) {
            setCatalogo(catJson.items.map(p => ({
              producto_codigo: p.codigo || '',
              producto_descripcion: p.nombre || '',
              producto_descripcion_completa: p.nombre_completo || p.nombre || '',
              busqueda_metadata: [p.codigo, p.nombre_completo, p.nombre].filter(Boolean).join(' ')
            })));
          }
        } catch (_) {}
        return;
      }

      const { data: retData, error: retError } = await supabaseAnonimaPublica
        .from('clientes_b2b_retiros')
        .select('*')
        .eq('codigo_qr_hash', targetHash)
        .single();

      if (retError || !retData) {
        throw new Error('El enlace de retiro no existe, ha expirado o ya no está disponible.');
      }

      setRetiro(retData);

      let catRes = await supabaseAnonimaPublica
        .from('clientes_b2b_catalogo_precios')
        .select('producto_codigo, producto_descripcion, busqueda_metadata')
        .order('producto_descripcion', { ascending: true });

      if (catRes.error && /busqueda_metadata|column|schema cache/i.test(String(catRes.error.message || ''))) {
        catRes = await supabaseAnonimaPublica
          .from('clientes_b2b_catalogo_precios')
          .select('producto_codigo, producto_descripcion')
          .order('producto_descripcion', { ascending: true });
      }

      const catData = catRes.data;
      if (catData && catData.length > 0) {
        const unique = [];
        const seen = new Set();
        for (const item of catData) {
          const cleanDesc = limpiarDescripcionProducto(item.producto_descripcion || '');
          const key = `${item.producto_codigo || ''}::${cleanDesc.toLowerCase()}`;
          if (cleanDesc && !seen.has(key)) {
            seen.add(key);
            unique.push({
              ...item,
              producto_descripcion_completa: item.producto_descripcion,
              producto_descripcion: cleanDesc
            });
          }
        }
        setCatalogo(unique);
      }
    } catch (err) {
      console.error('Error cargando check-in público:', err.message);
      setErrorMsg(err.message);
    } finally {
      setLoading(false);
    }
  };

  const handleGuardar = async (payload) => {
    if (isSupabaseOfflineLab) {
      const res = await fetch(`${API_BASE_URL}/api/public/retiro/${encodeURIComponent(targetHash)}/confirmar`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json.error || 'No se pudo guardar el pre-retiro en laboratorio');
      }
      const updated = { ...retiro, ...payload, estado_logistico: 'PENDIENTE_VALIDACION' };
      setRetiro(updated);
      Swal.fire({
        icon: 'success',
        title: '¡Pre-retiro registrado!',
        text: 'Nuestro equipo y el chofer ya tienen los datos listos para retirar tu mercadería.',
        confirmButtonColor: '#2563eb'
      });
      return updated;
    }

    const legacyPayload = {
      responsable_nombre: payload.responsable_nombre,
      responsable_apellido: payload.responsable_apellido,
      responsable_celular: payload.responsable_celular,
      descripcion_externa: payload.descripcion_externa,
      kilos: payload.kilos,
      bultos: payload.bultos,
      motivo: payload.motivo,
      estado_logistico: 'PENDIENTE_VALIDACION',
      sincronizado_local: false
    };

    const fullPayload = {
      ...legacyPayload,
      responsable_cargo: payload.responsable_cargo,
      tipo_bulto: payload.tipo_bulto,
      codigo_articulo_informado: payload.codigo_articulo_informado,
      numero_lote_informado: payload.numero_lote_informado,
      sin_datos_etiqueta: payload.sin_datos_etiqueta,
      motivo_sin_etiqueta: payload.motivo_sin_etiqueta,
      articulo_numero_sugerido: payload.articulo_numero_sugerido || null,
      articulo_descripcion_sugerida: payload.articulo_descripcion_sugerida || null,
      articulo_origen_sugerencia: payload.articulo_origen_sugerencia || null
    };

    let { error: updErr } = await supabaseAnonimaPublica
      .from('clientes_b2b_retiros')
      .update(fullPayload)
      .eq('codigo_qr_hash', targetHash);

    if (updErr && (updErr.code === 'PGRST204' || /column|schema cache/i.test(String(updErr.message || '')))) {
      const retry = await supabaseAnonimaPublica
        .from('clientes_b2b_retiros')
        .update(legacyPayload)
        .eq('codigo_qr_hash', targetHash);
      updErr = retry.error;
    }

    if (updErr) throw updErr;

    const updated = { ...retiro, ...fullPayload };
    setRetiro(updated);
    Swal.fire({
      icon: 'success',
      title: '¡Pre-retiro registrado!',
      text: 'Nuestro equipo y el chofer ya tienen los datos listos para retirar tu mercadería.',
      confirmButtonColor: '#2563eb'
    });
    return updated;
  };

  if (loading) {
    return (
      <div style={{ minHeight: '100dvh', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', background: '#0f172a', color: '#f8fafc', padding: '1.5rem', fontFamily: 'system-ui, sans-serif' }}>
        <div style={{ width: '44px', height: '44px', border: '4px solid #334155', borderTopColor: '#38bdf8', borderRadius: '50%', animation: 'spin 1s linear infinite' }} />
        <p style={{ marginTop: '1rem', color: '#94a3b8', fontSize: '0.95rem' }}>Cargando tu aviso de retiro...</p>
        <style>{`@keyframes spin { 0% { transform: rotate(0deg); } 100% { transform: rotate(360deg); } }`}</style>
      </div>
    );
  }

  if (errorMsg || !retiro || retiro.estado_logistico === 'CANCELADO') {
    return (
      <div style={{ minHeight: '100dvh', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', background: '#0f172a', color: '#f8fafc', padding: '1.5rem', fontFamily: 'system-ui, sans-serif' }}>
        <div style={{ background: '#1e293b', border: '1px solid #334155', borderRadius: '1rem', padding: '2rem', maxWidth: '450px', textAlign: 'center', boxShadow: '0 20px 25px -5px rgba(0,0,0,0.5)' }}>
          <AlertCircle size={48} color="#ef4444" style={{ margin: '0 auto 1rem auto' }} />
          <h2 style={{ fontSize: '1.35rem', fontWeight: 'bold', marginBottom: '0.75rem', color: '#f8fafc' }}>
            {retiro?.estado_logistico === 'CANCELADO' ? 'Aviso cancelado' : 'Enlace no disponible'}
          </h2>
          <p style={{ color: '#94a3b8', fontSize: '0.95rem', lineHeight: '1.5', margin: 0 }}>
            {retiro?.estado_logistico === 'CANCELADO'
              ? 'Este aviso de retiro fue cancelado. Comunicate con nuestro equipo si necesitás reactivarlo.'
              : (errorMsg || 'El enlace que intentás abrir no es válido o ha expirado.')}
          </p>
        </div>
      </div>
    );
  }

  return (
    <div style={{ minHeight: '100dvh', background: '#0f172a', color: '#f8fafc', padding: '1rem', fontFamily: 'system-ui, sans-serif', display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
      <div style={{ maxWidth: '500px', width: '100%' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.65rem', marginBottom: '0.85rem', padding: '0.65rem 0.9rem', background: '#1e293b', border: '1px solid #334155', borderRadius: '0.9rem' }}>
          <img src="/isotipo_L_LAMDA.png?v=5" alt="LAMDA" style={{ width: '28px', height: '28px', objectFit: 'contain' }} />
          <div>
            <div style={{ fontSize: '0.92rem', fontWeight: '800', color: '#f8fafc', lineHeight: 1.15 }}>LAMDA · Retiros</div>
            <div style={{ fontSize: '0.73rem', fontWeight: '600', color: '#38bdf8' }}>Aviso de Retiro</div>
          </div>
        </div>
        <RetiroCheckinWizard
          retiro={retiro}
          catalogo={catalogo}
          responsablesFrecuentes={contactosConocidos}
          clienteNombre={retiro.cliente_nombre || 'Cliente'}
          qrUrl={typeof window !== 'undefined' ? window.location.href : ''}
          apiBaseUrl={API_BASE_URL}
          esCreacionAutonoma={false}
          onSave={handleGuardar}
        />
      </div>
    </div>
  );
}
