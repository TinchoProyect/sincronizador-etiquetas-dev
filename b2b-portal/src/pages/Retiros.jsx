import React, { useState, useEffect, useMemo } from 'react';
import QRCode from 'qrcode';
import {
  Truck, Loader2, AlertCircle, FileText, CheckCircle, Clock, Calendar,
  User, Phone, Clipboard, Plus, Trash2, X, Copy, Send, QrCode, Printer, Tag
} from 'lucide-react';
import { supabase, isSupabaseOfflineLab } from '../supabaseClient';
import Swal from 'sweetalert2';
import RetiroCheckinWizard, { formatCelularArg } from '../components/RetiroCheckinWizard';
import { abrirRotuloRetiroImprimible } from '../utils/rotuloRetiroPrint';

const API_BASE_URL = (
  import.meta.env.VITE_API_BASE_URL ||
  (typeof window !== 'undefined' && (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1')
    ? 'http://127.0.0.1:3005'
    : 'https://logistica.lamdaser.com')
).replace(/\/+$/, '');

const LAB_SESSION_KEY = 'lamda_lab_b2b_retiros_v2';

const LAB_CATALOGO_FALLBACK = [
  {
    producto_codigo: 'NCECAMX5',
    producto_descripcion: 'Nuez Cuarto EXLIGHT',
    producto_descripcion_completa: 'Nuez Cuarto EXLIGHT x 5kg',
    busqueda_metadata: 'NCECAMX5 1111631478 Nuez Cuarto EXLIGHT x 5kg'
  },
  {
    producto_codigo: 'NMELX5',
    producto_descripcion: 'Nuez Mariposa Extra Light',
    producto_descripcion_completa: 'Nuez Mariposa Extra Light x 5kg',
    busqueda_metadata: 'NMELX5 Nuez Mariposa Extra Light x 5kg'
  },
  {
    producto_codigo: 'ANOCX5',
    producto_descripcion: 'Almendra Non Pareil',
    producto_descripcion_completa: 'Almendra Non Pareil x 5kg',
    busqueda_metadata: 'ANOCX5 Almendra Non Pareil x 5kg'
  }
];

const obtenerNombreTitularLimpio = (prof) => {
  if (!prof) return null;

  let cand = prof.nombre_completo || '';
  const esGenerico = !cand || /cliente(\s+b2b|\s+portal)?/i.test(cand) || cand.trim().toUpperCase() === 'B2B' || cand.trim().toUpperCase() === 'CLIENTE';

  if (esGenerico && prof.nombre_empresa && !/cliente/i.test(prof.nombre_empresa)) {
    cand = prof.nombre_empresa;
  }

  if (!cand || /cliente(\s+b2b|\s+portal)?/i.test(cand) || cand.trim().toUpperCase() === 'B2B') {
    return null;
  }

  const cap = (s) => s.toLowerCase().split(' ').filter(Boolean).map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');

  if (cand.includes(',')) {
    const parts = cand.split(',');
    if (parts.length === 2) {
      const apellido = cap(parts[0].trim());
      const nombre = cap(parts[1].trim());
      return {
        nombre,
        apellido,
        nombreCompleto: `${nombre} ${apellido}`
      };
    }
  }

  const words = cand.trim().split(/\s+/);
  if (words.length === 1) {
    return { nombre: cap(words[0]), apellido: '', nombreCompleto: cap(words[0]) };
  }
  return {
    nombre: cap(words.slice(0, -1).join(' ')),
    apellido: cap(words[words.length - 1]),
    nombreCompleto: cap(cand.trim())
  };
};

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

const generarHashAleatorio = () => {
  try {
    if (typeof window !== 'undefined' && window.crypto?.getRandomValues) {
      const bytes = new Uint8Array(12);
      window.crypto.getRandomValues(bytes);
      return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
    }
  } catch (_) {}
  return `${Date.now().toString(16)}${Math.random().toString(16).slice(2, 14)}`;
};

const pluralUnidad = (tipo, cant) => {
  const t = String(tipo || 'Bolsa').toLowerCase();
  if (Number(cant) === 1) return t;
  return t.endsWith('s') ? t : `${t}s`;
};

const leerRetirosLab = () => {
  try {
    const raw = window.sessionStorage.getItem(LAB_SESSION_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch (_) {
    return [];
  }
};

const guardarRetirosLab = (rows) => {
  try {
    window.sessionStorage.setItem(LAB_SESSION_KEY, JSON.stringify(rows || []));
  } catch (_) {}
};

export default function Retiros({ profile }) {
  const [retiros, setRetiros] = useState([]);
  const [catalogo, setCatalogo] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  const [isModalOpen, setIsModalOpen] = useState(false);
  const [selectedRetiro, setSelectedRetiro] = useState(null);
  const [esCreacionAutonoma, setEsCreacionAutonoma] = useState(false);
  const [authToken, setAuthToken] = useState(isSupabaseOfflineLab ? 'LAB-OFFLINE-TOKEN' : '');

  const [qrModalData, setQrModalData] = useState(null);

  useEffect(() => {
    if (isSupabaseOfflineLab) {
      setAuthToken('LAB-OFFLINE-TOKEN');
      return;
    }
    supabase.auth.getSession().then(({ data }) => {
      if (data?.session?.access_token) {
        setAuthToken(data.session.access_token);
      }
    }).catch(() => {});
  }, []);

  useEffect(() => {
    if (profile) {
      fetchRetiros();
      fetchCatalogo();
    }
  }, [profile]);

  const fetchRetiros = async ({ silent = false } = {}) => {
    if (!silent) {
      setLoading(true);
    }
    setError(null);
    try {
      if (isSupabaseOfflineLab) {
        setRetiros(leerRetirosLab());
        return;
      }

      let query = supabase
        .from('clientes_b2b_retiros')
        .select('*');

      if (profile?.cliente_id) {
        query = query.eq('cliente_id', profile.cliente_id);
      }

      const { data, error: fetchError } = await query
        .order('fecha_creacion', { ascending: false });

      if (fetchError) throw fetchError;
      setRetiros(data || []);
    } catch (err) {
      console.error('Error al cargar retiros:', err.message);
      setError(err.message);
    } finally {
      if (!silent) {
        setLoading(false);
      }
    }
  };

  const fetchCatalogo = async () => {
    try {
      if (isSupabaseOfflineLab) {
        setCatalogo(LAB_CATALOGO_FALLBACK);
        return;
      }

      let catRes = await supabase
        .from('clientes_b2b_catalogo_precios')
        .select('producto_codigo, producto_descripcion, busqueda_metadata')
        .order('producto_descripcion', { ascending: true });

      if (catRes.error && /busqueda_metadata|column|schema cache/i.test(String(catRes.error.message || ''))) {
        catRes = await supabase
          .from('clientes_b2b_catalogo_precios')
          .select('producto_codigo, producto_descripcion')
          .order('producto_descripcion', { ascending: true });
      }

      const { data, error: catError } = catRes;
      if (!catError && data) {
        const unique = [];
        const seen = new Set();
        for (const item of data) {
          const rawDesc = (item.producto_descripcion || '').trim();
          const cleanDesc = limpiarDescripcionProducto(rawDesc);
          const key = `${item.producto_codigo || ''}::${cleanDesc.toLowerCase()}`;
          if (cleanDesc && !seen.has(key)) {
            seen.add(key);
            unique.push({
              ...item,
              producto_descripcion_completa: rawDesc,
              producto_descripcion: cleanDesc
            });
          }
        }
        setCatalogo(unique);
      }
    } catch (err) {
      console.warn('Error al cargar catálogo para autocompletado:', err.message);
    }
  };

  const responsablesFrecuentes = useMemo(() => {
    const map = new Map();

    const titular = obtenerNombreTitularLimpio(profile);
    if (titular) {
      const key = `${titular.nombre.toLowerCase()}_${titular.apellido.toLowerCase()}`;
      map.set(key, {
        nombre: titular.nombre,
        apellido: titular.apellido,
        cargo: 'Titular / Dueño',
        celular: formatCelularArg(profile?.celular || profile?.telefono || ''),
        label: `${titular.nombreCompleto} (Titular)`
      });
    }

    (retiros || []).forEach(r => {
      const nom = (r.responsable_nombre || '').trim();
      const ape = (r.responsable_apellido || '').trim();
      if (nom && !/cliente(\s+b2b)?/i.test(nom)) {
        const key = `${nom.toLowerCase()}_${ape.toLowerCase()}`;
        if (!map.has(key)) {
          map.set(key, {
            nombre: nom,
            apellido: ape,
            cargo: r.responsable_cargo || '',
            celular: formatCelularArg(r.responsable_celular || ''),
            label: ape ? `${nom} ${ape}` : nom
          });
        } else {
          const existing = map.get(key);
          if (r.responsable_celular && !existing.celular) {
            existing.celular = formatCelularArg(r.responsable_celular);
          }
          if (r.responsable_cargo && !existing.cargo) {
            existing.cargo = r.responsable_cargo;
          }
        }
      }
    });

    return Array.from(map.values());
  }, [profile, retiros]);

  const clienteNombreVisible = profile?.nombre_empresa || profile?.nombre_completo || 'Mi Comercio';

  const handleOpenCheckin = (retiro) => {
    setSelectedRetiro(retiro);
    setEsCreacionAutonoma(false);
    setIsModalOpen(true);
  };

  const handleIniciarNuevaDevolucion = () => {
    const titular = obtenerNombreTitularLimpio(profile);
    setSelectedRetiro({
      id: null,
      cliente_id: profile?.cliente_id || '',
      cliente_nombre: clienteNombreVisible,
      estado_logistico: 'PENDIENTE_CLIENTE',
      responsable_nombre: titular?.nombre || '',
      responsable_apellido: titular?.apellido || '',
      responsable_cargo: titular ? 'Titular / Dueño' : '',
      responsable_celular: profile?.celular || profile?.telefono || ''
    });
    setEsCreacionAutonoma(true);
    setIsModalOpen(true);
  };

  const handleCloseCheckin = () => {
    setIsModalOpen(false);
    setSelectedRetiro(null);
    setEsCreacionAutonoma(false);
  };

  const handlePrepararQrAutonomo = async (hashSugerido = '') => {
    if (selectedRetiro?.id && selectedRetiro?.codigo_qr_hash) {
      return {
        url: `${window.location.origin}/#/checkin/${selectedRetiro.codigo_qr_hash}`,
        retiro: selectedRetiro
      };
    }

    const newId = Date.now();
    const newHash = String(hashSugerido || '').trim() || generarHashAleatorio();
    const draftLegacy = {
      id: newId,
      cliente_id: String(profile?.cliente_id || ''),
      codigo_qr_hash: newHash,
      estado_logistico: 'PENDIENTE_CLIENTE',
      sincronizado_local: false,
      fecha_creacion: new Date().toISOString()
    };
    const draftFull = {
      ...draftLegacy,
      origen_creacion: 'PORTAL_B2B'
    };

    if (isSupabaseOfflineLab) {
      const updated = [draftFull, ...leerRetirosLab()];
      guardarRetirosLab(updated);
      setRetiros(updated);
      setSelectedRetiro(draftFull);
      return { url: `${window.location.origin}/#/checkin/${newHash}`, retiro: draftFull };
    }

    let { error: insErr } = await supabase
      .from('clientes_b2b_retiros')
      .insert(draftFull);

    if (insErr && (insErr.code === 'PGRST204' || /column|schema cache/i.test(String(insErr.message || '')))) {
      const retry = await supabase
        .from('clientes_b2b_retiros')
        .insert(draftLegacy);
      insErr = retry.error;
    }

    if (insErr) {
      Swal.fire('Error', 'No se pudo generar el ticket para delegar por QR: ' + insErr.message, 'error');
      return null;
    }

    setSelectedRetiro(draftFull);
    fetchRetiros({ silent: true });
    return {
      url: `${window.location.origin}/#/checkin/${newHash}`,
      retiro: draftFull
    };
  };

  const handleGuardarWizard = async (payload) => {
    const respApe = String(payload.responsable_apellido || '').trim();
    if (respApe.length < 2) {
      throw new Error('Ingresá el apellido de quien prepara la devolución.');
    }
    const legacyFields = {
      responsable_nombre: payload.responsable_nombre,
      responsable_apellido: respApe,
      responsable_celular: payload.responsable_celular || null,
      articulo_numero: null,
      descripcion_externa: payload.descripcion_externa,
      kilos: payload.kilos,
      bultos: payload.bultos,
      motivo: payload.motivo || null,
      estado_logistico: 'PENDIENTE_VALIDACION',
      sincronizado_local: false
    };

    const fullFields = {
      ...legacyFields,
      responsable_cargo: payload.responsable_cargo || null,
      tipo_bulto: payload.tipo_bulto || 'Bolsa',
      codigo_articulo_informado: payload.codigo_articulo_informado || null,
      numero_lote_informado: payload.numero_lote_informado || null,
      sin_datos_etiqueta: Boolean(payload.sin_datos_etiqueta),
      motivo_sin_etiqueta: payload.motivo_sin_etiqueta || null,
      articulo_numero_sugerido: payload.articulo_numero_sugerido || null,
      articulo_descripcion_sugerida: payload.articulo_descripcion_sugerida || null,
      articulo_origen_sugerencia: payload.articulo_origen_sugerencia || null
    };

    const yaTieneId = Boolean(selectedRetiro?.id);

    if (isSupabaseOfflineLab) {
      const current = leerRetirosLab();
      let saved;
      let nextRows;
      if (yaTieneId) {
        saved = { ...selectedRetiro, ...fullFields };
        nextRows = current.map(r => (r.id === selectedRetiro.id ? saved : r));
      } else {
        saved = {
          id: Date.now(),
          cliente_id: String(profile?.cliente_id || 'LAB-DEMO'),
          codigo_qr_hash: payload.codigo_qr_hash || selectedRetiro?.codigo_qr_hash || generarHashAleatorio(),
          fecha_creacion: new Date().toISOString(),
          origen_creacion: 'PORTAL_B2B',
          ...fullFields
        };
        nextRows = [saved, ...current];
      }
      guardarRetirosLab(nextRows);
      setRetiros(nextRows);
      setSelectedRetiro(saved);
      return {
        ...saved,
        qrUrl: `${window.location.origin}/#/checkin/${saved.codigo_qr_hash}`
      };
    }

    let savedRecord = null;
    if (yaTieneId) {
      let { error: updErr } = await supabase
        .from('clientes_b2b_retiros')
        .update(fullFields)
        .eq('id', selectedRetiro.id);

      if (updErr && (updErr.code === 'PGRST204' || /column|schema cache/i.test(String(updErr.message || '')))) {
        const retry = await supabase
          .from('clientes_b2b_retiros')
          .update(legacyFields)
          .eq('id', selectedRetiro.id);
        updErr = retry.error;
      }

      if (updErr) throw updErr;
      savedRecord = { ...selectedRetiro, ...fullFields };
    } else {
      const newId = Date.now();
      const newHash = payload.codigo_qr_hash || selectedRetiro?.codigo_qr_hash || generarHashAleatorio();
      const insertLegacy = {
        id: newId,
        cliente_id: String(profile?.cliente_id || ''),
        codigo_qr_hash: newHash,
        fecha_creacion: new Date().toISOString(),
        ...legacyFields
      };
      const insertFull = {
        ...insertLegacy,
        ...fullFields,
        origen_creacion: 'PORTAL_B2B'
      };

      let { error: insErr } = await supabase
        .from('clientes_b2b_retiros')
        .insert(insertFull);

      if (insErr && (insErr.code === 'PGRST204' || /column|schema cache/i.test(String(insErr.message || '')))) {
        const retry = await supabase
          .from('clientes_b2b_retiros')
          .insert(insertLegacy);
        insErr = retry.error;
      }

      if (insErr) throw insErr;
      savedRecord = insertFull;
    }

    setSelectedRetiro(savedRecord);
    fetchRetiros({ silent: true });
    return {
      ...savedRecord,
      qrUrl: `${window.location.origin}/#/checkin/${savedRecord.codigo_qr_hash}`
    };
  };

  const handleDelegarWhatsApp = (retiro) => {
    const checkinUrl = `${window.location.origin}/#/checkin/${retiro.codigo_qr_hash}`;
    const textoMensaje = `📦 Retiro #${retiro.id}\nCargá los datos acá para agilizar el retiro:\n${checkinUrl}\n\n⏱️ Tiempo estimado: 1 a 2 min.`;

    try {
      navigator.clipboard.writeText(checkinUrl);
    } catch (_) {}

    const whatsappUrl = `https://wa.me/?text=${encodeURIComponent(textoMensaje)}`;
    window.open(whatsappUrl, '_blank');
  };

  const handleOpenQrModal = async (retiro) => {
    const url = `${window.location.origin}/#/checkin/${retiro.codigo_qr_hash}`;
    let dataUrl = '';
    try {
      dataUrl = await QRCode.toDataURL(url, { margin: 2, width: 260, color: { dark: '#0f172a', light: '#ffffff' } });
    } catch (_) {}
    setQrModalData({ retiro, url, dataUrl });
  };

  const handleCopiarEnlace = (retiro) => {
    const checkinUrl = `${window.location.origin}/#/checkin/${retiro.codigo_qr_hash}`;
    navigator.clipboard.writeText(checkinUrl);
    Swal.fire({
      icon: 'success',
      title: '¡Enlace copiado!',
      text: 'El link para completar el check-in fue copiado al portapapeles.',
      timer: 2500,
      showConfirmButton: false,
      toast: true,
      position: 'top-end'
    });
  };

  const handleImprimirRotuloCard = async (retiro) => {
    const urlQr = retiro.codigo_qr_hash ? `${window.location.origin}/#/checkin/${retiro.codigo_qr_hash}` : window.location.href;
    await abrirRotuloRetiroImprimible({
      id: retiro.id,
      clienteNombre: clienteNombreVisible,
      producto: retiro.descripcion_externa,
      articuloSugerido: retiro.articulo_numero_sugerido ? {
        articulo_numero: retiro.articulo_numero_sugerido,
        descripcion: retiro.articulo_descripcion_sugerida || retiro.articulo_numero_sugerido
      } : null,
      bultos: retiro.bultos,
      tipoBulto: retiro.tipo_bulto || 'Bolsa',
      kilos: retiro.kilos,
      codigoArticulo: retiro.codigo_articulo_informado,
      numeroLote: retiro.numero_lote_informado,
      sinDatosEtiqueta: retiro.sin_datos_etiqueta,
      motivoSinEtiqueta: retiro.motivo_sin_etiqueta,
      motivo: retiro.motivo,
      responsableNombre: `${retiro.responsable_nombre || ''} ${retiro.responsable_apellido || ''}`.trim(),
      responsableCargo: retiro.responsable_cargo || '',
      responsableCelular: retiro.responsable_celular || '',
      qrUrl: urlQr
    });
  };

  const handleCancelarRetiro = async (retiro) => {
    const result = await Swal.fire({
      title: `¿Anular Retiro #${retiro.id}?`,
      text: 'Esta solicitud quedará anulada y no será retirada por el chofer.',
      icon: 'warning',
      showCancelButton: true,
      confirmButtonColor: '#ef4444',
      cancelButtonColor: '#6b7280',
      confirmButtonText: 'Sí, anular retiro',
      cancelButtonText: 'Mantener solicitud'
    });

    if (result.isConfirmed) {
      try {
        if (isSupabaseOfflineLab) {
          const next = leerRetirosLab().map(r => (r.id === retiro.id ? { ...r, estado_logistico: 'CANCELADO' } : r));
          guardarRetirosLab(next);
          setRetiros(next);
        } else {
          const { error: cancelError } = await supabase
            .from('clientes_b2b_retiros')
            .update({
              estado_logistico: 'CANCELADO',
              sincronizado_local: false
            })
            .eq('id', retiro.id);

          if (cancelError) throw cancelError;
        }

        // Notificar de inmediato al backend local de Logística para quitar del Pool y limpiar evidencias
        if (API_BASE_URL && authToken && (retiro.codigo_qr_hash || retiro.id_orden_local)) {
          try {
            await fetch(`${API_BASE_URL}/api/public/retiro/b2b-anular`, {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${authToken}`
              },
              body: JSON.stringify({
                codigo_qr_hash: retiro.codigo_qr_hash || null,
                id_orden_local: retiro.id_orden_local || null
              })
            });
          } catch (syncErr) {
            console.warn('No se pudo avisar anulación inmediata al pool de logística:', syncErr.message);
          }
        }

        Swal.fire({
          icon: 'success',
          title: 'Retiro Anulado',
          text: `La solicitud #${retiro.id} fue anulada y quitada del circuito de retiro.`,
          timer: 2500,
          showConfirmButton: false
        });

        fetchRetiros({ silent: true });
      } catch (err) {
        console.error('Error al anular retiro:', err.message);
        Swal.fire('Error', err.message || 'No se pudo anular la solicitud.', 'error');
      }
    }
  };

  const getStatusBadge = (status) => {
    switch (status) {
      case 'PENDIENTE_CLIENTE':
        return <span style={{ background: '#fef3c7', color: '#d97706', padding: '4px 10px', borderRadius: '20px', fontSize: '0.8em', fontWeight: 'bold' }}>⚠️ Pendiente Check-in</span>;
      case 'PENDIENTE_VALIDACION':
        return <span style={{ background: '#e0e7ff', color: '#4f46e5', padding: '4px 10px', borderRadius: '20px', fontSize: '0.8em', fontWeight: 'bold' }}>🕒 Pendiente Validación</span>;
      case 'EN_CAMINO':
        return <span style={{ background: '#e0f2fe', color: '#0284c7', padding: '4px 10px', borderRadius: '20px', fontSize: '0.8em', fontWeight: 'bold' }}>🚚 Chofer en Camino</span>;
      case 'RETIRADO':
        return <span style={{ background: '#dcfce7', color: '#16a34a', padding: '4px 10px', borderRadius: '20px', fontSize: '0.8em', fontWeight: 'bold' }}>✅ Recibido por chofer</span>;
      case 'CANCELADO':
        return <span style={{ background: 'rgba(239, 68, 68, 0.15)', color: '#ef4444', padding: '4px 10px', borderRadius: '20px', fontSize: '0.8em', fontWeight: 'bold' }}>🚫 Anulado</span>;
      default:
        return <span style={{ background: '#e2e8f0', color: '#475569', padding: '4px 10px', borderRadius: '20px', fontSize: '0.8em', fontWeight: 'bold' }}>{status}</span>;
    }
  };

  const formatDate = (dateString) => {
    if (!dateString) return 'N/D';
    const date = new Date(dateString);
    return date.toLocaleDateString('es-AR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) + ' hs';
  };

  const retirosPendientes = retiros.filter(r => r.estado_logistico === 'PENDIENTE_CLIENTE');
  const retirosHistorial = retiros.filter(r => r.estado_logistico !== 'PENDIENTE_CLIENTE');

  if (loading) {
    return (
      <div className="spinner-container" style={{ minHeight: '50vh' }}>
        <Loader2 className="spinner" />
        <p style={{ color: 'var(--text-secondary)' }}>Cargando solicitudes de retiro...</p>
      </div>
    );
  }

  return (
    <div className="devoluciones-container" style={{ padding: '2rem', maxWidth: '1200px', margin: '0 auto' }}>

      {/* Header Principal */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '1rem', marginBottom: '2.5rem' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '1rem' }}>
          <div style={{ background: 'linear-gradient(135deg, var(--accent) 0%, #4f46e5 100%)', borderRadius: '12px', padding: '0.75rem', display: 'flex', alignItems: 'center', justifyContent: 'center', boxShadow: '0 4px 12px rgba(99, 102, 241, 0.3)' }}>
            <Truck size={28} style={{ color: 'white' }} />
          </div>
          <div>
            <h1 style={{ fontSize: '1.85rem', fontWeight: '700', color: 'var(--text-primary)', margin: 0, fontFamily: 'Outfit' }}>Devoluciones y Retiros</h1>
            <p style={{ color: 'var(--text-muted)', fontSize: '0.9rem', margin: '0.2rem 0 0 0' }}>Declarar mercadería para retirar, seguir desde el celular del depósito o imprimir el rótulo.</p>
          </div>
        </div>

        <button
          type="button"
          onClick={handleIniciarNuevaDevolucion}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: '0.5rem',
            padding: '0.8rem 1.3rem',
            borderRadius: '10px',
            background: 'linear-gradient(135deg, #2563eb 0%, #1d4ed8 100%)',
            color: '#fff',
            border: 'none',
            fontWeight: '700',
            fontSize: '0.94rem',
            cursor: 'pointer',
            boxShadow: '0 6px 16px rgba(37, 99, 235, 0.28)'
          }}
        >
          <Plus size={18} /> Iniciar Nueva Devolución
        </button>
      </div>

      {error && (
        <div style={{ background: 'rgba(239, 68, 68, 0.1)', border: '1px solid rgba(239, 68, 68, 0.2)', borderRadius: '8px', padding: '1rem', color: '#ef4444', display: 'flex', alignItems: 'center', gap: '0.75rem', marginBottom: '2rem' }}>
          <AlertCircle size={20} />
          <span>Error al conectar con la base: {error}</span>
        </div>
      )}

      {/* SECCIÓN 1: ACCIÓN REQUERIDA (Check-in Pendiente) */}
      <div style={{ marginBottom: '3rem' }}>
        <h2 style={{ fontSize: '1.25rem', fontWeight: '600', color: 'var(--text-primary)', marginBottom: '1.25rem', borderBottom: '1px solid var(--border-glass)', paddingBottom: '0.5rem', display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
          <Clipboard size={18} style={{ color: '#d97706' }} /> Check-in de Retiro Pendiente
        </h2>

        {retirosPendientes.length === 0 ? (
          <div style={{ background: 'var(--bg-card)', border: '1px dashed var(--border-glass)', borderRadius: '8px', padding: '2rem', textAlign: 'center', color: 'var(--text-muted)' }}>
            No tiene tickets de retiro pendientes de check-in en este momento. Podés iniciar una devolución nueva arriba a la derecha.
          </div>
        ) : (
          <div style={{ display: 'grid', gridTemplateColumns: '1fr', gap: '1rem' }}>
            {retirosPendientes.map(retiro => (
              <div
                key={retiro.id}
                style={{
                  background: 'linear-gradient(135deg, rgba(254, 243, 199, 0.05) 0%, rgba(254, 243, 199, 0.02) 100%)',
                  border: '1px solid #fcd34d',
                  borderRadius: '12px',
                  padding: '1.5rem',
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  flexWrap: 'wrap',
                  gap: '1rem'
                }}
              >
                <div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', marginBottom: '0.5rem' }}>
                    <span style={{ fontSize: '1.1rem', fontWeight: '700', color: 'var(--text-primary)' }}>Retiro #{retiro.id}</span>
                    {getStatusBadge(retiro.estado_logistico)}
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '1.5rem', flexWrap: 'wrap', fontSize: '0.85rem', color: 'var(--text-muted)' }}>
                    <span style={{ display: 'flex', alignItems: 'center', gap: '0.3rem' }}><Calendar size={14} /> Creado: {formatDate(retiro.fecha_creacion)}</span>
                    <span style={{ display: 'flex', alignItems: 'center', gap: '0.3rem' }}><FileText size={14} /> Código: <span style={{ fontFamily: 'monospace', fontWeight: 'bold' }}>{String(retiro.codigo_qr_hash || '').substring(0, 8).toUpperCase()}</span></span>
                  </div>
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: '0.55rem', flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    onClick={() => handleOpenQrModal(retiro)}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: '0.4rem',
                      padding: '0.65rem 0.9rem',
                      borderRadius: '8px',
                      background: 'rgba(14, 165, 233, 0.14)',
                      color: '#38bdf8',
                      border: '1px solid rgba(56, 189, 248, 0.35)',
                      fontSize: '0.85rem',
                      fontWeight: '600',
                      cursor: 'pointer'
                    }}
                    title="Mostrar QR para escanear desde otro celular en el depósito"
                  >
                    <QrCode size={15} /> Ver QR Celular
                  </button>

                  <button
                    type="button"
                    onClick={() => handleDelegarWhatsApp(retiro)}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: '0.45rem',
                      padding: '0.65rem 1rem',
                      borderRadius: '8px',
                      background: 'rgba(37, 211, 102, 0.12)',
                      color: '#25D366',
                      border: '1px solid rgba(37, 211, 102, 0.3)',
                      fontSize: '0.85rem',
                      fontWeight: '600',
                      cursor: 'pointer'
                    }}
                    title="Enviar enlace por WhatsApp a un encargado o colaborador"
                  >
                    <Send size={15} /> Delegar por WhatsApp
                  </button>

                  <button
                    type="button"
                    onClick={() => handleCopiarEnlace(retiro)}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: '0.35rem',
                      padding: '0.65rem 0.85rem',
                      borderRadius: '8px',
                      background: 'var(--bg-glass)',
                      color: 'var(--text-secondary)',
                      border: '1px solid var(--border-glass)',
                      fontSize: '0.85rem',
                      fontWeight: '600',
                      cursor: 'pointer'
                    }}
                    title="Copiar enlace directo al portapapeles"
                  >
                    <Copy size={15} /> Copiar Link
                  </button>

                  <button
                    type="button"
                    onClick={() => handleCancelarRetiro(retiro)}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: '0.35rem',
                      padding: '0.65rem 0.85rem',
                      borderRadius: '8px',
                      background: 'rgba(239, 68, 68, 0.1)',
                      color: '#ef4444',
                      border: '1px solid rgba(239, 68, 68, 0.25)',
                      fontSize: '0.85rem',
                      fontWeight: '600',
                      cursor: 'pointer'
                    }}
                    title="Anular solicitud si ya no se va a retirar"
                  >
                    <Trash2 size={15} /> Anular
                  </button>

                  <button
                    type="button"
                    onClick={() => handleOpenCheckin(retiro)}
                    className="btn-primary"
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: '0.5rem',
                      padding: '0.75rem 1.25rem',
                      borderRadius: '8px',
                      background: 'linear-gradient(to right, #d97706, #b45309)',
                      border: 'none',
                      fontWeight: 'bold',
                      fontSize: '0.92rem',
                      boxShadow: '0 4px 10px rgba(217, 119, 6, 0.2)'
                    }}
                  >
                    Realizar Check-in →
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* SECCIÓN 2: HISTORIAL DE RETIROS */}
      <div>
        <h2 style={{ fontSize: '1.25rem', fontWeight: '600', color: 'var(--text-primary)', marginBottom: '1.25rem', borderBottom: '1px solid var(--border-glass)', paddingBottom: '0.5rem', display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
          <CheckCircle size={18} style={{ color: 'var(--accent)' }} /> Historial de Devoluciones / Retiros
        </h2>

        {retirosHistorial.length === 0 ? (
          <div style={{ background: 'var(--bg-card)', border: '1px solid var(--border-glass)', borderRadius: '8px', padding: '2rem', textAlign: 'center', color: 'var(--text-muted)' }}>
            No se registran retiros anteriores en su cuenta.
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
            {retirosHistorial.map(retiro => (
              <div
                key={retiro.id}
                className="cc-movement-card"
                style={{
                  background: 'var(--bg-card)',
                  border: '1px solid var(--border-glass)',
                  borderRadius: '12px',
                  padding: '1.25rem 1.5rem',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '1rem',
                  opacity: retiro.estado_logistico === 'CANCELADO' ? 0.6 : 1
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', flexWrap: 'wrap' }}>
                    <span style={{ fontSize: '1rem', fontWeight: '700', color: 'var(--text-primary)' }}>Retiro #{retiro.id}</span>
                    {getStatusBadge(retiro.estado_logistico)}
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', flexWrap: 'wrap' }}>
                    {retiro.estado_logistico !== 'CANCELADO' && (
                      <button
                        type="button"
                        onClick={() => handleImprimirRotuloCard(retiro)}
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '0.35rem',
                          padding: '0.45rem 0.85rem',
                          borderRadius: '8px',
                          background: 'rgba(14, 165, 233, 0.14)',
                          color: '#38bdf8',
                          border: '1px solid rgba(56, 189, 248, 0.3)',
                          fontSize: '0.82rem',
                          fontWeight: '600',
                          cursor: 'pointer'
                        }}
                      >
                        <Printer size={14} /> PDF Rótulo
                      </button>
                    )}

                    {retiro.estado_logistico === 'PENDIENTE_VALIDACION' && (
                      <>
                        <button
                          type="button"
                          onClick={() => handleCancelarRetiro(retiro)}
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '0.3rem',
                            padding: '0.4rem 0.75rem',
                            borderRadius: '6px',
                            background: 'rgba(239, 68, 68, 0.1)',
                            color: '#ef4444',
                            border: '1px solid rgba(239, 68, 68, 0.25)',
                            fontSize: '0.8rem',
                            fontWeight: '600',
                            cursor: 'pointer'
                          }}
                        >
                          <Trash2 size={13} /> Anular
                        </button>
                        <button
                          type="button"
                          onClick={() => handleOpenCheckin(retiro)}
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '0.4rem',
                            padding: '0.45rem 1rem',
                            borderRadius: '8px',
                            background: 'rgba(217, 119, 6, 0.15)',
                            color: '#f59e0b',
                            border: '1px solid rgba(245, 158, 11, 0.3)',
                            fontSize: '0.85rem',
                            fontWeight: '600',
                            cursor: 'pointer'
                          }}
                        >
                          ✏️ Modificar Datos
                        </button>
                      </>
                    )}
                    <span style={{ fontSize: '0.8rem', color: 'var(--text-muted)', display: 'flex', alignItems: 'center', gap: '0.3rem' }}>
                      <Calendar size={14} /> {formatDate(retiro.fecha_creacion)}
                    </span>
                  </div>
                </div>

                {retiro.estado_logistico !== 'CANCELADO' && (
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '1.25rem', background: 'rgba(255,255,255,0.02)', padding: '1rem', borderRadius: '8px', border: '1px solid var(--border-glass)' }}>
                    <div>
                      <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)', fontWeight: 'bold', textTransform: 'uppercase', marginBottom: '0.3rem' }}>📦 Detalle Declarado</div>
                      <div style={{ fontSize: '0.95rem', color: 'var(--text-primary)', fontWeight: '600' }}>{retiro.descripcion_externa || 'N/D'}</div>
                      <div style={{ fontSize: '0.85rem', color: '#f59e0b', marginTop: '0.2rem', fontWeight: '500' }}>
                        {retiro.bultos || 1} {pluralUnidad(retiro.tipo_bulto || 'Bolsa', retiro.bultos || 1)} • {retiro.kilos} kg
                      </div>
                      {(retiro.codigo_articulo_informado || retiro.numero_lote_informado || retiro.sin_datos_etiqueta) && (
                        <div style={{ fontSize: '0.78rem', color: '#94a3b8', marginTop: '0.25rem', display: 'flex', alignItems: 'center', gap: '0.3rem' }}>
                          <Tag size={12} />
                          {retiro.codigo_articulo_informado || retiro.numero_lote_informado
                            ? [retiro.codigo_articulo_informado ? `Art. ${retiro.codigo_articulo_informado}` : null, retiro.numero_lote_informado ? `Lote ${retiro.numero_lote_informado}` : null].filter(Boolean).join(' · ')
                            : `Sin etiqueta (${retiro.motivo_sin_etiqueta || 'No especificado'})`}
                        </div>
                      )}
                    </div>
                    <div>
                      <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)', fontWeight: 'bold', textTransform: 'uppercase', marginBottom: '0.3rem' }}>❓ Motivo / Observación</div>
                      <div style={{ fontSize: '0.85rem', color: 'var(--text-primary)' }}>{retiro.motivo || 'N/D'}</div>
                    </div>
                    <div>
                      <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)', fontWeight: 'bold', textTransform: 'uppercase', marginBottom: '0.3rem' }}>👤 Responsable</div>
                      <div style={{ fontSize: '0.85rem', color: 'var(--text-primary)', display: 'flex', alignItems: 'center', gap: '0.3rem', flexWrap: 'wrap' }}>
                        <User size={14} style={{ color: 'var(--accent)' }} />
                        {retiro.responsable_nombre} {retiro.responsable_apellido}
                        {retiro.responsable_cargo && <span style={{ color: 'var(--text-muted)', fontSize: '0.78rem' }}>({retiro.responsable_cargo})</span>}
                      </div>
                      {retiro.responsable_celular && (
                        <div style={{ fontSize: '0.8rem', color: 'var(--text-muted)', display: 'flex', alignItems: 'center', gap: '0.3rem', marginTop: '0.15rem' }}>
                          <Phone size={12} /> {formatCelularArg(retiro.responsable_celular)}
                        </div>
                      )}
                    </div>
                    {retiro.chofer_nombre && (
                      <div>
                        <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)', fontWeight: 'bold', textTransform: 'uppercase', marginBottom: '0.3rem' }}>🚚 Recibido por chofer</div>
                        <div style={{ fontSize: '0.85rem', color: 'var(--text-primary)', fontWeight: '600' }}>{retiro.chofer_nombre}</div>
                        <div style={{ fontSize: '0.8rem', color: 'var(--text-muted)', display: 'flex', alignItems: 'center', gap: '0.3rem', marginTop: '0.15rem' }}>
                          <Clock size={12} /> {formatDate(retiro.fecha_validacion_chofer)}
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      {/* MODAL UNIFICADO: CHECK-IN / NUEVA DEVOLUCIÓN PASO A PASO */}
      {isModalOpen && selectedRetiro && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(2, 6, 23, 0.82)',
            backdropFilter: 'blur(8px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 9999,
            padding: '1rem',
            overflowY: 'auto'
          }}
        >
          <div
            data-retiro-modal-scroll="1"
            style={{
              width: '100%',
              maxWidth: '540px',
              maxHeight: '95dvh',
              overflowY: 'auto',
              background: '#1e293b',
              border: '1px solid #334155',
              borderRadius: '1.1rem',
              padding: '1rem',
              boxShadow: '0 25px 50px -12px rgba(0, 0, 0, 0.7)'
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.75rem', marginBottom: '0.85rem', paddingBottom: '0.65rem', borderBottom: '1px solid #334155' }}>
              <div style={{ fontSize: '0.98rem', fontWeight: '800', color: '#f8fafc' }}>
                {selectedRetiro?.id
                  ? (esCreacionAutonoma ? `Retiro #${selectedRetiro.id}` : `Editar Retiro #${selectedRetiro.id}`)
                  : 'Nueva Devolución'}
              </div>
              <button
                type="button"
                onClick={handleCloseCheckin}
                aria-label="Cerrar"
                style={{
                  background: '#0f172a',
                  color: '#cbd5e1',
                  border: '1px solid #475569',
                  borderRadius: '999px',
                  width: '32px',
                  height: '32px',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  cursor: 'pointer',
                  flexShrink: 0
                }}
              >
                <X size={16} />
              </button>
            </div>

            <RetiroCheckinWizard
              retiro={selectedRetiro}
              catalogo={catalogo}
              responsablesFrecuentes={responsablesFrecuentes}
              clienteNombre={clienteNombreVisible}
              qrUrl={selectedRetiro?.codigo_qr_hash ? `${window.location.origin}/#/checkin/${selectedRetiro.codigo_qr_hash}` : ''}
              apiBaseUrl={API_BASE_URL}
              authToken={authToken}
              esCreacionAutonoma={esCreacionAutonoma}
              onSave={handleGuardarWizard}
              onClose={handleCloseCheckin}
              onPrepararQrAutonomo={handlePrepararQrAutonomo}
            />
          </div>
        </div>
      )}

      {/* MODAL QR PARA ESCANEAR DESDE OTRO CELULAR */}
      {qrModalData && (
        <div
          onClick={() => setQrModalData(null)}
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(2, 6, 23, 0.84)',
            backdropFilter: 'blur(6px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 10000,
            padding: '1rem'
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              background: '#1e293b',
              border: '1px solid #475569',
              borderRadius: '1rem',
              padding: '1.5rem',
              maxWidth: '390px',
              width: '100%',
              textAlign: 'center',
              color: '#f8fafc',
              position: 'relative'
            }}
          >
            <button
              type="button"
              onClick={() => setQrModalData(null)}
              aria-label="Cerrar"
              style={{
                position: 'absolute',
                top: '0.75rem',
                right: '0.75rem',
                background: '#334155',
                color: '#cbd5e1',
                border: 'none',
                borderRadius: '8px',
                width: '30px',
                height: '30px',
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center'
              }}
            >
              <X size={16} />
            </button>
            <h3 style={{ margin: '0 0 0.35rem', fontSize: '1.08rem', fontWeight: '800' }}>📱 Seguir desde otro celular</h3>
            <p style={{ margin: '0 0 1rem', color: '#94a3b8', fontSize: '0.84rem', lineHeight: 1.4 }}>
              Escaneá este código QR con la cámara del celular en tu depósito para cargar producto, bultos, kilos y etiqueta.
            </p>
            <div style={{ background: '#ffffff', borderRadius: '0.9rem', padding: '0.9rem', display: 'inline-block', marginBottom: '0.9rem' }}>
              {qrModalData.dataUrl ? (
                <img src={qrModalData.dataUrl} alt="QR de check-in" style={{ width: '220px', height: '220px', display: 'block' }} />
              ) : (
                <div style={{ width: '220px', height: '220px', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#334155' }}>Generando QR...</div>
              )}
            </div>
            <div style={{ fontSize: '0.74rem', color: '#94a3b8', wordBreak: 'break-all', marginBottom: '0.9rem' }}>
              {qrModalData.url}
            </div>
            <button
              type="button"
              onClick={() => {
                navigator.clipboard.writeText(qrModalData.url);
                Swal.fire({ icon: 'success', title: 'Enlace copiado', timer: 1800, showConfirmButton: false, toast: true, position: 'top-end' });
              }}
              style={{
                width: '100%',
                padding: '0.75rem',
                background: '#334155',
                color: '#f8fafc',
                border: 'none',
                borderRadius: '0.75rem',
                fontWeight: '700',
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: '0.45rem'
              }}
            >
              <Copy size={15} /> Copiar enlace
            </button>
          </div>
        </div>
      )}

    </div>
  );
}
