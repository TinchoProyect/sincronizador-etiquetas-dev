import React, { useState, useEffect, useMemo } from 'react';
import { supabaseAnonimaPublica } from '../supabaseClient';
import {
  Package, User, Phone, CheckCircle2, AlertCircle, ArrowLeft, ArrowRight,
  RotateCcw, Tag, AlertTriangle, ArrowLeftRight
} from 'lucide-react';
import Swal from 'sweetalert2';

const TOTAL_STEPS = 5;

const CARGOS = [
  'Titular / Dueño',
  'Encargado',
  'Empleado',
  'Depósito / Recepción',
  'Administración',
  'Otro'
];

const TIPOS_BULTO = ['Bolsa', 'Caja', 'Paquete', 'Balde', 'Otro'];

const MOTIVOS_FRECUENTES = [
  { id: 'mal_estado', label: '🐛 Plaga / Mal estado', valor: 'Mal estado / Plaga' },
  { id: 'excedente', label: '📦 Sobrante / Error pedido', valor: 'Sobrante / Error de pedido' },
  { id: 'humedad', label: '💧 Humedad u Olor', valor: 'Olor o Humedad' },
  { id: 'envase_roto', label: '🩹 Envase dañado', valor: 'Envase dañado' },
  { id: 'vencimiento', label: '⏳ Próximo a vencer', valor: 'Próximo a vencer' },
  { id: 'inmunizar', label: '🛡️ Tratamiento preventivo', valor: 'Tratamiento preventivo' },
  { id: 'otros', label: '✏️ Otro motivo', valor: 'Otro motivo' }
];

const MOTIVOS_SIN_ETIQUETA = [
  'Se borró o no está la etiqueta',
  'Ya se abrió o trasvasó a otro envase',
  'No logro identificar el código/lote',
  'Otro motivo'
];

const formatCelularArg = (val) => {
  if (!val) return '';
  const digits = String(val).replace(/\D/g, '');
  if (!digits) return '';
  if (digits.length <= 3) return digits;
  if (digits.length <= 5) return `${digits.slice(0, 3)} ${digits.slice(3)}`;
  if (digits.length <= 8) return `${digits.slice(0, 3)} ${digits.slice(3, 6)}-${digits.slice(6)}`;
  return `${digits.slice(0, 3)} ${digits.slice(3, 6)}-${digits.slice(6, 10)}`;
};

const limpiarDescripcionProducto = (raw) => {
  if (!raw) return '';
  let clean = raw;
  clean = clean.replace(/\s*x\s*\d+(\.\d+)?\s*(kg|g|gr|kilo|kilos|un|uni|u|l|lt|cc)?\b/gi, '');
  clean = clean.replace(/\s*\d+\s*x\s*\d+\b/gi, '');
  clean = clean.replace(/\s*\(\s*.*?\s*\)/g, '');
  clean = clean.replace(/\s*-\s*\d+(\.\d+)?\s*(kg|g|gr)\b/gi, '');
  clean = clean.replace(/\s+/g, ' ').trim();
  return clean;
};

const pluralUnidad = (tipo, cant) => {
  const t = String(tipo || 'Bolsa').toLowerCase();
  if (Number(cant) === 1) return t;
  return t.endsWith('s') ? t : `${t}s`;
};

const parseNum = (v) => {
  const n = parseFloat(String(v || '').replace(',', '.'));
  return Number.isFinite(n) ? n : 0;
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
  const [errorMsg, setErrorMsg] = useState('');

  const [step, setStep] = useState(1);
  const [submitting, setSubmitting] = useState(false);
  const [completadoExitoso, setCompletadoExitoso] = useState(false);

  const [searchCatalogo, setSearchCatalogo] = useState('');
  const [showCatalogoDropdown, setShowCatalogoDropdown] = useState(false);

  const [formData, setFormData] = useState({
    nombre: '',
    apellido: '',
    cargoPreset: '',
    cargoOtro: '',
    celular: '',
    descripcionExterna: '',
    motivoBase: '',
    motivoDetalle: '',
    bultos: 1,
    tipoBulto: 'Bolsa',
    modoPeso: 'CADA',
    kilosInput: '',
    codigoArticulo: '',
    numeroLote: '',
    sinDatosEtiqueta: false,
    motivoSinEtiquetaChip: '',
    motivoSinEtiqueta: ''
  });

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

      const { data: retData, error: retError } = await supabaseAnonimaPublica
        .from('clientes_b2b_retiros')
        .select('*')
        .eq('codigo_qr_hash', targetHash)
        .single();

      if (retError || !retData) {
        throw new Error('El enlace de retiro no existe, ha expirado o ya no está disponible.');
      }

      setRetiro(retData);

      let cargoPresetInit = '';
      let cargoOtroInit = '';
      if (retData.responsable_cargo) {
        if (CARGOS.includes(retData.responsable_cargo) && retData.responsable_cargo !== 'Otro') {
          cargoPresetInit = retData.responsable_cargo;
        } else {
          cargoPresetInit = 'Otro';
          cargoOtroInit = retData.responsable_cargo;
        }
      }

      let motivoBaseInit = '';
      let motivoDetalleInit = '';
      if (retData.motivo) {
        const matchMot = MOTIVOS_FRECUENTES.find(m => retData.motivo.startsWith(m.valor));
        if (matchMot) {
          motivoBaseInit = matchMot.valor;
          motivoDetalleInit = retData.motivo.slice(matchMot.valor.length).replace(/^\s*[—-]\s*/, '').trim();
        } else {
          motivoBaseInit = 'Otro motivo';
          motivoDetalleInit = retData.motivo;
        }
      }

      const bultosInit = Math.max(1, parseInt(retData.bultos || '1', 10) || 1);
      setFormData({
        nombre: retData.responsable_nombre || '',
        apellido: retData.responsable_apellido || '',
        cargoPreset: cargoPresetInit,
        cargoOtro: cargoOtroInit,
        celular: formatCelularArg(retData.responsable_celular || ''),
        descripcionExterna: retData.descripcion_externa || '',
        motivoBase: motivoBaseInit,
        motivoDetalle: motivoDetalleInit,
        bultos: bultosInit,
        tipoBulto: TIPOS_BULTO.includes(retData.tipo_bulto) ? retData.tipo_bulto : 'Bolsa',
        modoPeso: retData.kilos ? 'TOTAL' : 'CADA',
        kilosInput: retData.kilos ? String(retData.kilos) : '',
        codigoArticulo: retData.codigo_articulo_informado || '',
        numeroLote: retData.numero_lote_informado || '',
        sinDatosEtiqueta: Boolean(retData.sin_datos_etiqueta),
        motivoSinEtiquetaChip: MOTIVOS_SIN_ETIQUETA.includes(retData.motivo_sin_etiqueta) ? retData.motivo_sin_etiqueta : '',
        motivoSinEtiqueta: retData.motivo_sin_etiqueta || ''
      });
      setSearchCatalogo(retData.descripcion_externa || '');

      const { data: catData } = await supabaseAnonimaPublica
        .from('clientes_b2b_catalogo_precios')
        .select('producto_codigo, producto_descripcion')
        .order('producto_descripcion', { ascending: true });

      if (catData && catData.length > 0) {
        const unique = [];
        const seen = new Set();
        for (const item of catData) {
          const cleanDesc = limpiarDescripcionProducto(item.producto_descripcion || '');
          if (cleanDesc && !seen.has(cleanDesc.toLowerCase())) {
            seen.add(cleanDesc.toLowerCase());
            unique.push({ ...item, producto_descripcion: cleanDesc });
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

  const cargoFinal = formData.cargoPreset === 'Otro'
    ? formData.cargoOtro.trim()
    : formData.cargoPreset.trim();

  const motivoFinal = (() => {
    const det = formData.motivoDetalle.trim();
    if (!formData.motivoBase) return '';
    if (formData.motivoBase === 'Otro motivo') return det;
    return det ? `${formData.motivoBase} — ${det}` : formData.motivoBase;
  })();

  const kilosTotales = useMemo(() => {
    const n = parseNum(formData.kilosInput);
    if (!(n > 0)) return 0;
    const raw = (formData.bultos >= 2 && formData.modoPeso === 'CADA') ? (n * formData.bultos) : n;
    return Math.round(raw * 100) / 100;
  }, [formData.bultos, formData.modoPeso, formData.kilosInput]);

  const sospechaInversion = useMemo(() => {
    const b = Number(formData.bultos || 1);
    const kgRaw = parseNum(formData.kilosInput);
    if (!(b > 1 && kgRaw > 0)) return false;
    if (formData.modoPeso === 'TOTAL') {
      return (b >= 4 && kgRaw <= 2) || (b >= 5 && kgRaw < b * 0.35);
    }
    return (b >= 4 && kgRaw <= 1) || (b >= 5 && kgRaw <= 1.5 && kilosTotales <= b * 1.5);
  }, [formData.bultos, formData.modoPeso, formData.kilosInput, kilosTotales]);

  const pasoActualValido = (() => {
    if (step === 1) {
      const celDigits = formData.celular.replace(/\D/g, '');
      return formData.nombre.trim().length >= 2 && cargoFinal.length >= 2 && celDigits.length >= 8;
    }
    if (step === 2) {
      return formData.descripcionExterna.trim().length >= 2 && motivoFinal.length >= 3;
    }
    if (step === 3) {
      return Number(formData.bultos) >= 1 && kilosTotales > 0;
    }
    if (step === 4) {
      const cod = formData.codigoArticulo.trim();
      const lote = formData.numeroLote.trim();
      if (!formData.sinDatosEtiqueta && cod.length >= 1 && lote.length >= 1) return true;
      if (!formData.sinDatosEtiqueta) return false;
      return formData.motivoSinEtiqueta.trim().length >= 3;
    }
    if (step === 5) return !submitting;
    return false;
  })();

  const catalogoFiltrado = catalogo.filter(item => {
    if (!searchCatalogo.trim()) return false;
    const terminos = searchCatalogo.toLowerCase().split(/\s+/).filter(Boolean);
    const desc = (item.producto_descripcion || '').toLowerCase();
    const cod = (item.producto_codigo || '').toLowerCase();
    return terminos.every(t => desc.includes(t) || cod.includes(t));
  });

  const handleIntercambiarBultosKilos = () => {
    const bActual = Number(formData.bultos || 1);
    const kActual = parseNum(formData.kilosInput);
    if (kActual > 0) {
      setFormData(prev => ({
        ...prev,
        bultos: Math.max(1, Math.round(kActual)),
        kilosInput: String(bActual),
        modoPeso: 'TOTAL'
      }));
    }
  };

  const handleConfirmarCheckin = async () => {
    if (!pasoActualValido) return;

    const cod = formData.codigoArticulo.trim();
    const lote = formData.numeroLote.trim();
    const sinEtiq = formData.sinDatosEtiqueta || !cod || !lote;
    const motSin = sinEtiq ? formData.motivoSinEtiqueta.trim() : null;

    if (sinEtiq && (!motSin || motSin.length < 3)) {
      Swal.fire('Atención', 'Indicá el motivo por el cual faltan el código o el lote.', 'warning');
      setStep(4);
      return;
    }

    try {
      setSubmitting(true);

      const legacyPayload = {
        responsable_nombre: formData.nombre.trim(),
        responsable_apellido: formData.apellido.trim(),
        responsable_celular: formData.celular.trim(),
        descripcion_externa: formData.descripcionExterna.trim(),
        kilos: kilosTotales,
        bultos: Number(formData.bultos || 1),
        motivo: motivoFinal || 'Sobrante / Error de pedido',
        estado_logistico: 'PENDIENTE_VALIDACION',
        sincronizado_local: false
      };

      const fullPayload = {
        ...legacyPayload,
        responsable_cargo: cargoFinal,
        tipo_bulto: formData.tipoBulto,
        codigo_articulo_informado: cod || null,
        numero_lote_informado: lote || null,
        sin_datos_etiqueta: sinEtiq,
        motivo_sin_etiqueta: motSin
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

      setCompletadoExitoso(true);
      setRetiro(prev => ({ ...prev, ...fullPayload }));

      Swal.fire({
        icon: 'success',
        title: '¡Pre-retiro registrado!',
        text: 'Nuestro equipo y el chofer ya tienen los datos listos para retirar tu mercadería.',
        confirmButtonColor: '#2563eb'
      });
    } catch (err) {
      console.error('Error al guardar check-in público:', err.message);
      Swal.fire('Error', 'No se pudo guardar el pre-retiro: ' + err.message, 'error');
    } finally {
      setSubmitting(false);
    }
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

  if (errorMsg || !retiro) {
    return (
      <div style={{ minHeight: '100dvh', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', background: '#0f172a', color: '#f8fafc', padding: '1.5rem', fontFamily: 'system-ui, sans-serif' }}>
        <div style={{ background: '#1e293b', border: '1px solid #334155', borderRadius: '1rem', padding: '2rem', maxWidth: '450px', textAlign: 'center', boxShadow: '0 20px 25px -5px rgba(0,0,0,0.5)' }}>
          <AlertCircle size={48} color="#ef4444" style={{ margin: '0 auto 1rem auto' }} />
          <h2 style={{ fontSize: '1.35rem', fontWeight: 'bold', marginBottom: '0.75rem', color: '#f8fafc' }}>Enlace no disponible</h2>
          <p style={{ color: '#94a3b8', fontSize: '0.95rem', lineHeight: '1.5', margin: 0 }}>
            {errorMsg || 'El enlace que intentás abrir no es válido o ha expirado.'}
          </p>
        </div>
      </div>
    );
  }

  const etiquetaResumen = (!formData.sinDatosEtiqueta && formData.codigoArticulo.trim() && formData.numeroLote.trim())
    ? `Art. ${formData.codigoArticulo.trim()} · Lote ${formData.numeroLote.trim()}`
    : ((formData.codigoArticulo.trim() || formData.numeroLote.trim())
      ? `${[formData.codigoArticulo.trim() ? `Art. ${formData.codigoArticulo.trim()}` : null, formData.numeroLote.trim() ? `Lote ${formData.numeroLote.trim()}` : null].filter(Boolean).join(' · ')} (Incompleto: ${formData.motivoSinEtiqueta.trim() || 'Sin dato'})`
      : `Sin etiqueta completa (${formData.motivoSinEtiqueta.trim() || 'No especificado'})`);

  if (completadoExitoso) {
    return (
      <div style={{ minHeight: '100dvh', background: '#0f172a', color: '#f8fafc', padding: '1.5rem', fontFamily: 'system-ui, sans-serif', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center' }}>
        <div style={{ background: '#1e293b', border: '1px solid #334155', borderRadius: '1.25rem', padding: '1.75rem', maxWidth: '480px', width: '100%', boxShadow: '0 25px 50px -12px rgba(0,0,0,0.6)' }}>
          <div style={{ textAlign: 'center', marginBottom: '1.25rem' }}>
            <div style={{ width: '60px', height: '60px', background: 'rgba(34, 197, 94, 0.15)', border: '2px solid #22c55e', borderRadius: '50%', display: 'flex', alignItems: 'center', justifyContent: 'center', margin: '0 auto 0.9rem auto' }}>
              <CheckCircle2 size={34} color="#22c55e" />
            </div>
            <h2 style={{ fontSize: '1.35rem', fontWeight: 'bold', color: '#f8fafc', margin: '0 0 0.25rem 0' }}>
              ¡Pre-retiro registrado!
            </h2>
            <p style={{ color: '#94a3b8', fontSize: '0.88rem', margin: 0 }}>
              Aviso #RT-{retiro.id} · Listo para que retire el chofer
            </p>
          </div>

          <div style={{ background: '#0f172a', borderRadius: '0.85rem', padding: '1.15rem', border: '1px solid #334155', marginBottom: '1.25rem', display: 'flex', flexDirection: 'column', gap: '0.55rem', fontSize: '0.88rem' }}>
            <div><span style={{ color: '#64748b' }}>Entrega:</span> <strong style={{ color: '#f8fafc' }}>{formData.nombre} {formData.apellido} ({cargoFinal})</strong></div>
            <div><span style={{ color: '#64748b' }}>Celular:</span> <strong style={{ color: '#f8fafc' }}>{formData.celular}</strong></div>
            <div><span style={{ color: '#64748b' }}>Producto:</span> <strong style={{ color: '#38bdf8' }}>{formData.descripcionExterna}</strong></div>
            <div><span style={{ color: '#64748b' }}>Cantidad:</span> <strong style={{ color: '#f8fafc' }}>{formData.bultos} {pluralUnidad(formData.tipoBulto, formData.bultos)} · {kilosTotales} kg totales</strong></div>
            <div><span style={{ color: '#64748b' }}>Motivo:</span> <strong style={{ color: '#f8fafc' }}>{motivoFinal}</strong></div>
            <div><span style={{ color: '#64748b' }}>Art. y Lote:</span> <strong style={{ color: '#f8fafc' }}>{etiquetaResumen}</strong></div>
          </div>

          <button
            onClick={() => { setCompletadoExitoso(false); setStep(1); }}
            style={{ width: '100%', padding: '0.85rem', background: '#334155', color: '#f8fafc', border: 'none', borderRadius: '0.75rem', fontWeight: '600', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '0.5rem' }}
          >
            <RotateCcw size={16} /> Modificar algún dato
          </button>
        </div>
      </div>
    );
  }

  return (
    <div style={{ minHeight: '100dvh', background: '#0f172a', color: '#f8fafc', padding: '1rem', fontFamily: 'system-ui, sans-serif', display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
      <div style={{ maxWidth: '480px', width: '100%', display: 'flex', flexDirection: 'column', gap: '0.9rem' }}>
        {/* Header con Paso X de 5 */}
        <div style={{ background: '#1e293b', border: '1px solid #334155', borderRadius: '1rem', padding: '0.9rem 1rem' }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.5rem', marginBottom: '0.65rem' }}>
            {step > 1 ? (
              <button
                type="button"
                onClick={() => setStep(s => Math.max(1, s - 1))}
                style={{ background: '#334155', color: '#f8fafc', border: 'none', borderRadius: '0.6rem', padding: '0.45rem 0.7rem', fontSize: '0.82rem', fontWeight: '700', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '0.25rem' }}
              >
                <ArrowLeft size={15} /> Volver
              </button>
            ) : (
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                <img src="/isotipo_L_LAMDA.png?v=5" alt="LAMDA" style={{ height: '28px', objectFit: 'contain' }} />
                <div>
                  <div style={{ fontSize: '0.92rem', fontWeight: '800', lineHeight: 1.1 }}>Aviso de Retiro</div>
                  <div style={{ fontSize: '0.72rem', color: '#38bdf8', fontWeight: '700' }}>Ticket #RT-{retiro.id}</div>
                </div>
              </div>
            )}
            <span style={{ background: '#0f172a', border: '1px solid #334155', color: '#38bdf8', fontSize: '0.78rem', fontWeight: '800', padding: '0.3rem 0.7rem', borderRadius: '999px' }}>
              Paso {step} de {TOTAL_STEPS}
            </span>
          </div>
          <div style={{ height: '6px', background: '#0f172a', borderRadius: '999px', overflow: 'hidden' }}>
            <div style={{ width: `${(step / TOTAL_STEPS) * 100}%`, height: '100%', background: '#38bdf8', transition: 'width 0.25s ease' }} />
          </div>
        </div>

        {/* Cuerpo del paso */}
        <div style={{ background: '#1e293b', border: '1px solid #334155', borderRadius: '1.15rem', padding: '1.35rem', boxShadow: '0 20px 35px -12px rgba(0,0,0,0.5)' }}>
          {step === 1 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.9rem' }}>
              <div>
                <h2 style={{ fontSize: '1.12rem', fontWeight: '800', margin: '0 0 0.25rem 0', display: 'flex', alignItems: 'center', gap: '0.45rem' }}>
                  <User size={19} color="#38bdf8" /> ¿Quién entrega la mercadería?
                </h2>
                <p style={{ fontSize: '0.82rem', color: '#94a3b8', margin: 0 }}>
                  Así el chofer sabe a quién pedirle los envases al llegar.
                </p>
              </div>
              <div>
                <label style={{ display: 'block', fontSize: '0.78rem', fontWeight: '700', color: '#cbd5e1', marginBottom: '0.3rem' }}>Nombre *</label>
                <input
                  type="text"
                  placeholder="Ej: Paula"
                  value={formData.nombre}
                  onChange={(e) => setFormData(p => ({ ...p, nombre: e.target.value }))}
                  style={{ width: '100%', padding: '0.7rem 0.85rem', background: '#0f172a', border: '1px solid #334155', borderRadius: '0.65rem', color: '#fff', fontSize: '0.95rem', boxSizing: 'border-box' }}
                />
              </div>
              <div>
                <label style={{ display: 'block', fontSize: '0.78rem', fontWeight: '700', color: '#cbd5e1', marginBottom: '0.3rem' }}>Apellido (opcional)</label>
                <input
                  type="text"
                  placeholder="Ej: Gómez"
                  value={formData.apellido}
                  onChange={(e) => setFormData(p => ({ ...p, apellido: e.target.value }))}
                  style={{ width: '100%', padding: '0.7rem 0.85rem', background: '#0f172a', border: '1px solid #334155', borderRadius: '0.65rem', color: '#fff', fontSize: '0.95rem', boxSizing: 'border-box' }}
                />
              </div>
              <div>
                <label style={{ display: 'block', fontSize: '0.78rem', fontWeight: '700', color: '#cbd5e1', marginBottom: '0.35rem' }}>Cargo o rol en el local *</label>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.4rem' }}>
                  {CARGOS.map(c => (
                    <button
                      key={c}
                      type="button"
                      onClick={() => setFormData(p => ({ ...p, cargoPreset: c }))}
                      style={{
                        padding: '0.42rem 0.72rem',
                        borderRadius: '999px',
                        border: '1px solid',
                        borderColor: formData.cargoPreset === c ? '#38bdf8' : '#334155',
                        background: formData.cargoPreset === c ? 'rgba(56, 189, 248, 0.2)' : '#0f172a',
                        color: formData.cargoPreset === c ? '#38bdf8' : '#cbd5e1',
                        fontSize: '0.78rem',
                        fontWeight: formData.cargoPreset === c ? '700' : '500',
                        cursor: 'pointer'
                      }}
                    >
                      {c}
                    </button>
                  ))}
                </div>
                {formData.cargoPreset === 'Otro' && (
                  <input
                    type="text"
                    placeholder="Escribí tu cargo o rol"
                    value={formData.cargoOtro}
                    onChange={(e) => setFormData(p => ({ ...p, cargoOtro: e.target.value }))}
                    style={{ width: '100%', marginTop: '0.5rem', padding: '0.65rem 0.85rem', background: '#0f172a', border: '1px solid #334155', borderRadius: '0.65rem', color: '#fff', fontSize: '0.9rem', boxSizing: 'border-box' }}
                  />
                )}
              </div>
              <div>
                <label style={{ display: 'block', fontSize: '0.78rem', fontWeight: '700', color: '#cbd5e1', marginBottom: '0.3rem' }}>Celular / WhatsApp *</label>
                <div style={{ position: 'relative' }}>
                  <Phone size={17} color="#64748b" style={{ position: 'absolute', left: '0.85rem', top: '50%', transform: 'translateY(-50%)' }} />
                  <input
                    type="tel"
                    placeholder="Ej: 221 555-1234"
                    value={formData.celular}
                    onChange={(e) => setFormData(p => ({ ...p, celular: formatCelularArg(e.target.value) }))}
                    style={{ width: '100%', padding: '0.7rem 0.85rem 0.7rem 2.5rem', background: '#0f172a', border: '1px solid #334155', borderRadius: '0.65rem', color: '#fff', fontSize: '0.95rem', boxSizing: 'border-box' }}
                  />
                </div>
              </div>
            </div>
          )}

          {step === 2 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.95rem' }}>
              <div>
                <h2 style={{ fontSize: '1.12rem', fontWeight: '800', margin: '0 0 0.25rem 0', display: 'flex', alignItems: 'center', gap: '0.45rem' }}>
                  <Package size={19} color="#38bdf8" /> ¿Qué producto devolvés y por qué?
                </h2>
                <p style={{ fontSize: '0.82rem', color: '#94a3b8', margin: 0 }}>
                  Podés buscarlo o escribirlo con tus palabras.
                </p>
              </div>
              <div style={{ position: 'relative' }}>
                <label style={{ display: 'block', fontSize: '0.78rem', fontWeight: '700', color: '#cbd5e1', marginBottom: '0.3rem' }}>Producto *</label>
                <input
                  type="text"
                  placeholder="Ej: Nuez Mariposa Extra Light"
                  value={searchCatalogo}
                  onChange={(e) => {
                    setSearchCatalogo(e.target.value);
                    setFormData(p => ({ ...p, descripcionExterna: e.target.value }));
                    setShowCatalogoDropdown(true);
                  }}
                  onFocus={() => setShowCatalogoDropdown(true)}
                  style={{ width: '100%', padding: '0.7rem 0.85rem', background: '#0f172a', border: '1px solid #334155', borderRadius: '0.65rem', color: '#fff', fontSize: '0.95rem', boxSizing: 'border-box' }}
                />
                {showCatalogoDropdown && catalogoFiltrado.length > 0 && (
                  <div style={{ position: 'absolute', top: '100%', left: 0, right: 0, background: '#1e293b', border: '1px solid #475569', borderRadius: '0.65rem', marginTop: '4px', maxHeight: '170px', overflowY: 'auto', zIndex: 100 }}>
                    {catalogoFiltrado.slice(0, 10).map((prod, idx) => (
                      <div
                        key={idx}
                        onClick={() => {
                          setSearchCatalogo(prod.producto_descripcion);
                          setFormData(p => ({
                            ...p,
                            descripcionExterna: prod.producto_descripcion,
                            codigoArticulo: p.codigoArticulo || prod.producto_codigo || ''
                          }));
                          setShowCatalogoDropdown(false);
                        }}
                        style={{ padding: '0.6rem 0.85rem', borderBottom: '1px solid #334155', cursor: 'pointer', fontSize: '0.88rem', color: '#f8fafc' }}
                      >
                        {prod.producto_descripcion} <span style={{ color: '#94a3b8', fontSize: '0.75rem' }}>[{prod.producto_codigo}]</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
              <div>
                <label style={{ display: 'block', fontSize: '0.78rem', fontWeight: '700', color: '#cbd5e1', marginBottom: '0.35rem' }}>Motivo *</label>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.4rem' }}>
                  {MOTIVOS_FRECUENTES.map(m => (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => setFormData(p => ({ ...p, motivoBase: m.valor }))}
                      style={{
                        padding: '0.42rem 0.72rem',
                        borderRadius: '999px',
                        border: '1px solid',
                        borderColor: formData.motivoBase === m.valor ? '#38bdf8' : '#334155',
                        background: formData.motivoBase === m.valor ? 'rgba(56, 189, 248, 0.2)' : '#0f172a',
                        color: formData.motivoBase === m.valor ? '#38bdf8' : '#cbd5e1',
                        fontSize: '0.78rem',
                        fontWeight: formData.motivoBase === m.valor ? '700' : '500',
                        cursor: 'pointer'
                      }}
                    >
                      {m.label}
                    </button>
                  ))}
                </div>
                <input
                  type="text"
                  placeholder="Aclaración breve (opcional)"
                  value={formData.motivoDetalle}
                  onChange={(e) => setFormData(p => ({ ...p, motivoDetalle: e.target.value }))}
                  style={{ width: '100%', marginTop: '0.55rem', padding: '0.65rem 0.85rem', background: '#0f172a', border: '1px solid #334155', borderRadius: '0.65rem', color: '#fff', fontSize: '0.88rem', boxSizing: 'border-box' }}
                />
              </div>
            </div>
          )}

          {step === 3 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.9rem' }}>
              <div>
                <h2 style={{ fontSize: '1.12rem', fontWeight: '800', margin: '0 0 0.25rem 0' }}>
                  ¿Cuántos envases y cuánto pesan?
                </h2>
                <p style={{ fontSize: '0.82rem', color: '#94a3b8', margin: 0 }}>
                  Separamos envases físicos de los kilos para evitar errores.
                </p>
              </div>

              <div style={{ background: '#0f172a', border: '1px solid #334155', borderRadius: '0.75rem', padding: '0.85rem' }}>
                <div style={{ fontSize: '0.8rem', fontWeight: '700', color: '#cbd5e1', marginBottom: '0.45rem' }}>1) Cantidad física que carga el chofer</div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.35rem', marginBottom: '0.6rem' }}>
                  {TIPOS_BULTO.map(tb => (
                    <button
                      key={tb}
                      type="button"
                      onClick={() => setFormData(p => ({ ...p, tipoBulto: tb }))}
                      style={{
                        padding: '0.35rem 0.68rem',
                        borderRadius: '999px',
                        border: '1px solid',
                        borderColor: formData.tipoBulto === tb ? '#38bdf8' : '#334155',
                        background: formData.tipoBulto === tb ? 'rgba(56, 189, 248, 0.2)' : '#1e293b',
                        color: formData.tipoBulto === tb ? '#38bdf8' : '#cbd5e1',
                        fontSize: '0.78rem',
                        cursor: 'pointer'
                      }}
                    >
                      {tb}
                    </button>
                  ))}
                </div>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', background: '#1e293b', border: '1px solid #334155', borderRadius: '0.65rem', padding: '0.3rem' }}>
                  <button type="button" onClick={() => setFormData(p => { const nb = Math.max(1, p.bultos - 1); return { ...p, bultos: nb, modoPeso: nb === 1 ? 'TOTAL' : p.modoPeso }; })} style={{ width: '44px', height: '42px', background: '#334155', color: '#fff', border: 'none', borderRadius: '0.5rem', fontSize: '1.25rem', fontWeight: '800', cursor: 'pointer' }}>−</button>
                  <div style={{ textAlign: 'center' }}>
                    <input
                      type="number"
                      min="1"
                      value={formData.bultos}
                      onChange={(e) => { const v = Math.max(1, parseInt(e.target.value, 10) || 1); setFormData(p => ({ ...p, bultos: v, modoPeso: v === 1 ? 'TOTAL' : p.modoPeso })); }}
                      style={{ width: '60px', textAlign: 'center', background: 'transparent', border: 'none', color: '#fff', fontSize: '1.2rem', fontWeight: '800', outline: 'none' }}
                    />
                    <span style={{ fontSize: '0.85rem', color: '#94a3b8' }}>{pluralUnidad(formData.tipoBulto, formData.bultos)}</span>
                  </div>
                  <button type="button" onClick={() => setFormData(p => ({ ...p, bultos: p.bultos + 1 }))} style={{ width: '44px', height: '42px', background: '#334155', color: '#fff', border: 'none', borderRadius: '0.5rem', fontSize: '1.25rem', fontWeight: '800', cursor: 'pointer' }}>+</button>
                </div>
              </div>

              <div style={{ background: '#0f172a', border: '1px solid #334155', borderRadius: '0.75rem', padding: '0.85rem' }}>
                <div style={{ fontSize: '0.8rem', fontWeight: '700', color: '#cbd5e1', marginBottom: '0.45rem' }}>
                  {formData.bultos < 2
                    ? `2) ¿Cuánto pesa esa ${formData.tipoBulto.toLowerCase()} (en kg)?`
                    : (formData.modoPeso === 'CADA'
                      ? `2) ¿Cuánto pesa CADA ${formData.tipoBulto.toLowerCase()} (en kg)?`
                      : `2) ¿Cuánto pesan los ${formData.bultos} envases EN TOTAL (en kg)?`)}
                </div>
                {formData.bultos >= 2 && (
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.4rem', marginBottom: '0.5rem' }}>
                    <button type="button" onClick={() => setFormData(p => ({ ...p, modoPeso: 'CADA' }))} style={{ padding: '0.42rem', borderRadius: '0.5rem', border: '1px solid', borderColor: formData.modoPeso === 'CADA' ? '#38bdf8' : '#334155', background: formData.modoPeso === 'CADA' ? 'rgba(56, 189, 248, 0.2)' : '#1e293b', color: '#f8fafc', fontSize: '0.76rem', fontWeight: '700', cursor: 'pointer' }}>Peso de CADA envase</button>
                    <button type="button" onClick={() => setFormData(p => ({ ...p, modoPeso: 'TOTAL' }))} style={{ padding: '0.42rem', borderRadius: '0.5rem', border: '1px solid', borderColor: formData.modoPeso === 'TOTAL' ? '#38bdf8' : '#334155', background: formData.modoPeso === 'TOTAL' ? 'rgba(56, 189, 248, 0.2)' : '#1e293b', color: '#f8fafc', fontSize: '0.76rem', fontWeight: '700', cursor: 'pointer' }}>Peso TOTAL juntos</button>
                  </div>
                )}
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.35rem', marginBottom: '0.55rem' }}>
                  {[1, 2, 5, 10, 20].map(kg => (
                    <button key={kg} type="button" onClick={() => setFormData(p => ({ ...p, kilosInput: String(kg) }))} style={{ padding: '0.35rem 0.65rem', borderRadius: '999px', border: '1px solid', borderColor: parseNum(formData.kilosInput) === kg ? '#38bdf8' : '#334155', background: parseNum(formData.kilosInput) === kg ? 'rgba(56, 189, 248, 0.2)' : '#1e293b', color: '#cbd5e1', fontSize: '0.78rem', cursor: 'pointer' }}>
                      {kg} kg
                    </button>
                  ))}
                </div>
                <div style={{ position: 'relative' }}>
                  <input
                    type="text"
                    inputMode="decimal"
                    placeholder="Ej: 5"
                    value={formData.kilosInput}
                    onChange={(e) => setFormData(p => ({ ...p, kilosInput: e.target.value }))}
                    style={{ width: '100%', padding: '0.75rem 2.8rem 0.75rem 0.85rem', background: '#1e293b', border: '1px solid #334155', borderRadius: '0.65rem', color: '#fff', fontSize: '1.1rem', fontWeight: '800', boxSizing: 'border-box' }}
                  />
                  <span style={{ position: 'absolute', right: '0.85rem', top: '50%', transform: 'translateY(-50%)', color: '#94a3b8', fontWeight: '700' }}>kg</span>
                </div>
              </div>

              {sospechaInversion && (
                <div style={{ background: 'rgba(245, 158, 11, 0.14)', border: '1px solid #f59e0b', borderRadius: '0.75rem', padding: '0.75rem', display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                  <div style={{ fontSize: '0.8rem', color: '#fde68a', display: 'flex', alignItems: 'flex-start', gap: '0.45rem' }}>
                    <AlertTriangle size={17} style={{ flexShrink: 0, marginTop: '2px' }} />
                    <span>
                      {formData.modoPeso === 'TOTAL'
                        ? `¿Seguro son ${formData.bultos} ${pluralUnidad(formData.tipoBulto, formData.bultos)} que pesan ${parseNum(formData.kilosInput)} kg en total, o es ${Math.max(1, Math.round(parseNum(formData.kilosInput)))} ${pluralUnidad(formData.tipoBulto, Math.max(1, Math.round(parseNum(formData.kilosInput))))} de ${formData.bultos} kg?`
                        : `Cargaste ${formData.bultos} ${pluralUnidad(formData.tipoBulto, formData.bultos)} de ${parseNum(formData.kilosInput)} kg c/u (${kilosTotales} kg totales). ¿Seguro no están invertidos?`}
                    </span>
                  </div>
                  <button type="button" onClick={handleIntercambiarBultosKilos} style={{ alignSelf: 'flex-start', background: '#d97706', color: '#fff', border: 'none', borderRadius: '0.5rem', padding: '0.4rem 0.75rem', fontSize: '0.8rem', fontWeight: '700', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '0.3rem' }}>
                    <ArrowLeftRight size={14} /> Intercambiar
                  </button>
                </div>
              )}

              <div style={{ background: 'rgba(56, 189, 248, 0.1)', border: '1px solid rgba(56, 189, 248, 0.35)', borderRadius: '0.75rem', padding: '0.75rem', fontSize: '0.84rem', color: '#e0f2fe' }}>
                {kilosTotales > 0
                  ? <>El chofer va a retirar: <strong>{formData.bultos} {pluralUnidad(formData.tipoBulto, formData.bultos)}</strong> de <strong>{formData.descripcionExterna || 'mercadería'}</strong> — <strong>{kilosTotales} kg totales</strong>.</>
                  : 'Indicá cuántos kilos pesa para completar este paso.'}
              </div>
            </div>
          )}

          {step === 4 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.9rem' }}>
              <div>
                <h2 style={{ fontSize: '1.12rem', fontWeight: '800', margin: '0 0 0.25rem 0', display: 'flex', alignItems: 'center', gap: '0.45rem' }}>
                  <Tag size={19} color="#38bdf8" /> Código de Artículo y Nº de Lote
                </h2>
                <p style={{ fontSize: '0.82rem', color: '#94a3b8', margin: 0 }}>
                  Están impresos en las etiquetas del envase. Si no los tenés, podés avisarnos por qué.
                </p>
              </div>

              <div style={{ background: '#0f172a', border: '1px solid #334155', borderRadius: '0.75rem', padding: '0.75rem', display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.75rem', alignItems: 'center' }}>
                <div style={{ background: '#f8fafc', color: '#0f172a', borderRadius: '0.5rem', padding: '0.55rem', fontSize: '0.74rem' }}>
                  <div style={{ fontWeight: '900', borderBottom: '1px solid #cbd5e1', paddingBottom: '2px', marginBottom: '4px', fontSize: '0.68rem' }}>ETIQUETA LAMDA</div>
                  <div>Art. / Cód: <strong>NMELx5</strong></div>
                  <div>Nº de Lote: <strong>L-2026-0412</strong></div>
                </div>
                <div style={{ fontSize: '0.76rem', color: '#94a3b8', lineHeight: 1.35 }}>
                  Buscá estos dos datos en la etiqueta blanca o rótulo pegado al envase.
                </div>
              </div>

              <div>
                <label style={{ display: 'block', fontSize: '0.78rem', fontWeight: '700', color: '#cbd5e1', marginBottom: '0.3rem' }}>Código / Nº de Artículo</label>
                <input
                  type="text"
                  placeholder="Ej: NMELx5 o 98300..."
                  value={formData.codigoArticulo}
                  onChange={(e) => setFormData(p => ({ ...p, codigoArticulo: e.target.value }))}
                  style={{ width: '100%', padding: '0.7rem 0.85rem', background: '#0f172a', border: '1px solid #334155', borderRadius: '0.65rem', color: '#fff', fontSize: '0.92rem', boxSizing: 'border-box' }}
                />
              </div>

              <div>
                <label style={{ display: 'block', fontSize: '0.78rem', fontWeight: '700', color: '#cbd5e1', marginBottom: '0.3rem' }}>Nº de Lote</label>
                <input
                  type="text"
                  placeholder="Ej: L-2026-0412 o 12345"
                  value={formData.numeroLote}
                  onChange={(e) => setFormData(p => ({ ...p, numeroLote: e.target.value }))}
                  style={{ width: '100%', padding: '0.7rem 0.85rem', background: '#0f172a', border: '1px solid #334155', borderRadius: '0.65rem', color: '#fff', fontSize: '0.92rem', boxSizing: 'border-box' }}
                />
              </div>

              <button
                type="button"
                onClick={() => setFormData(p => ({ ...p, sinDatosEtiqueta: !p.sinDatosEtiqueta }))}
                style={{
                  padding: '0.65rem 0.85rem',
                  borderRadius: '0.65rem',
                  border: '1px solid',
                  borderColor: formData.sinDatosEtiqueta ? '#f59e0b' : '#475569',
                  background: formData.sinDatosEtiqueta ? 'rgba(245, 158, 11, 0.16)' : '#0f172a',
                  color: formData.sinDatosEtiqueta ? '#fde68a' : '#cbd5e1',
                  fontSize: '0.84rem',
                  fontWeight: '700',
                  cursor: 'pointer'
                }}
              >
                ❓ No tengo o no encuentro estos códigos
              </button>

              {formData.sinDatosEtiqueta && (
                <div style={{ background: 'rgba(245, 158, 11, 0.08)', border: '1px solid #f59e0b', borderRadius: '0.75rem', padding: '0.75rem' }}>
                  <div style={{ fontSize: '0.78rem', fontWeight: '700', color: '#fde68a', marginBottom: '0.45rem' }}>
                    Contanos brevemente el motivo para poder avanzar: *
                  </div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.35rem', marginBottom: '0.5rem' }}>
                    {MOTIVOS_SIN_ETIQUETA.map(ms => (
                      <button
                        key={ms}
                        type="button"
                        onClick={() => setFormData(p => ({
                          ...p,
                          motivoSinEtiquetaChip: ms,
                          motivoSinEtiqueta: ms === 'Otro motivo' ? '' : ms
                        }))}
                        style={{
                          padding: '0.36rem 0.65rem',
                          borderRadius: '999px',
                          border: '1px solid',
                          borderColor: formData.motivoSinEtiquetaChip === ms ? '#f59e0b' : '#475569',
                          background: formData.motivoSinEtiquetaChip === ms ? 'rgba(245, 158, 11, 0.25)' : '#0f172a',
                          color: '#f8fafc',
                          fontSize: '0.76rem',
                          cursor: 'pointer'
                        }}
                      >
                        {ms}
                      </button>
                    ))}
                  </div>
                  <textarea
                    rows="2"
                    placeholder="Ej: Se borró la etiqueta / ya trasvasamos la mercadería..."
                    value={formData.motivoSinEtiqueta}
                    onChange={(e) => setFormData(p => ({ ...p, motivoSinEtiqueta: e.target.value }))}
                    style={{ width: '100%', padding: '0.6rem 0.75rem', background: '#0f172a', border: '1px solid #f59e0b', borderRadius: '0.55rem', color: '#fff', fontSize: '0.86rem', boxSizing: 'border-box' }}
                  />
                </div>
              )}
            </div>
          )}

          {step === 5 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.85rem' }}>
              <div>
                <h2 style={{ fontSize: '1.12rem', fontWeight: '800', margin: '0 0 0.25rem 0' }}>Revisá y Confirmá</h2>
                <p style={{ fontSize: '0.82rem', color: '#94a3b8', margin: 0 }}>
                  Verificá que esté todo bien antes de enviarlo al chofer.
                </p>
              </div>
              <div style={{ background: '#0f172a', border: '1px solid #334155', borderRadius: '0.85rem', padding: '1rem', display: 'flex', flexDirection: 'column', gap: '0.55rem', fontSize: '0.88rem' }}>
                <div><span style={{ color: '#64748b' }}>Entrega:</span> <strong>{formData.nombre} {formData.apellido} ({cargoFinal})</strong></div>
                <div><span style={{ color: '#64748b' }}>Celular:</span> <strong>{formData.celular}</strong></div>
                <div><span style={{ color: '#64748b' }}>Producto:</span> <strong style={{ color: '#38bdf8' }}>{formData.descripcionExterna}</strong></div>
                <div><span style={{ color: '#64748b' }}>Motivo:</span> <strong>{motivoFinal}</strong></div>
                <div><span style={{ color: '#64748b' }}>Cantidad:</span> <strong>{formData.bultos} {pluralUnidad(formData.tipoBulto, formData.bultos)} · {kilosTotales} kg totales</strong></div>
                <div><span style={{ color: '#64748b' }}>Art. y Lote:</span> <strong>{etiquetaResumen}</strong></div>
              </div>
            </div>
          )}

          <button
            type="button"
            disabled={!pasoActualValido}
            onClick={() => {
              if (!pasoActualValido) return;
              if (step < TOTAL_STEPS) {
                setStep(s => s + 1);
                window.scrollTo({ top: 0, behavior: 'smooth' });
              } else {
                handleConfirmarCheckin();
              }
            }}
            style={{
              width: '100%',
              marginTop: '1.15rem',
              padding: '0.9rem',
              background: !pasoActualValido ? '#334155' : (step === TOTAL_STEPS ? '#10b981' : '#2563eb'),
              color: !pasoActualValido ? '#64748b' : '#fff',
              border: 'none',
              borderRadius: '0.75rem',
              fontWeight: '800',
              fontSize: '0.98rem',
              cursor: !pasoActualValido ? 'not-allowed' : 'pointer',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: '0.45rem'
            }}
          >
            {step === TOTAL_STEPS ? (submitting ? 'Guardando...' : '✅ Confirmar Pre-retiro') : (<>Continuar <ArrowRight size={17} /></>)}
          </button>
        </div>
      </div>
    </div>
  );
}
