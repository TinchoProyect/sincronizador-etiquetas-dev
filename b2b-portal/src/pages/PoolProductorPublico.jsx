import React, { useState, useEffect, useRef } from 'react';
import {
  Loader2,
  Factory,
  Plus,
  CheckCircle2,
  XCircle,
  Truck,
  MessageSquare,
  Wallet,
  Package,
  Pin,
  Mic,
  Square,
  Upload,
  Copy,
  X,
  ChevronRight,
  ChevronDown,
  ShieldCheck
} from 'lucide-react';
import Swal from 'sweetalert2';
import { fetchPoolPublic, formatArs, resolvePoolMediaUrl } from '../utils/poolApi';

function fmtFechaCorta(iso) {
  if (!iso) return 'A confirmar';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'A confirmar';
  return d.toLocaleDateString('es-AR', { day: '2-digit', month: 'short' });
}

export default function PoolProductorPublico({ path }) {
  const rawPath = path || window.location.pathname || window.location.hash || '';
  const match = rawPath.match(/\/pool\/productor\/([^/?#]+)/i);
  const token = match ? match[1] : '';

  const [loading, setLoading] = useState(true);
  const [portal, setPortal] = useState(null);
  const [errorMsg, setErrorMsg] = useState('');
  const [saving, setSaving] = useState(false);

  const [selectedViajeId, setSelectedViajeId] = useState(null);
  const [activeTab, setActiveTab] = useState('pagos'); // 'pagos' | 'consultas' | 'viaje'

  // Wizard + Publicar envío (3 pasos austeros)
  const [wizardOpen, setWizardOpen] = useState(false);
  const [wizStep, setWizStep] = useState(1);
  const [draftCampId, setDraftCampId] = useState(null);
  const [wizForm, setWizForm] = useState({
    producto_nombre: '',
    tipo_envase: 'Caja 10 kg',
    peso_neto_caja_kg: '10',
    cupo_maximo_cajas: '20',
    fecha_salida_comprometida: new Date(Date.now() + 4 * 86400000).toISOString().slice(0, 10),
    fecha_llegada_estimada: new Date(Date.now() + 6 * 86400000).toISOString().slice(0, 10),
    porcentaje_sena: '30',
    plazo_horas_subir_comprobante: '48',
    plazo_horas_pagar_saldo_arribo: '48',
    plazo_horas_pago_al_arribo: '72',
    transportista_id: '',
    nombre_transporte: '',
    flete_total_neto: '',
    cotizacion_flete_id: '',
    precio_prod_anticipado_neto: '',
    precio_prod_sena_neto: '',
    precio_prod_arribo_neto: '',
    alicuota_iva_producto: '21'
  });
  const [fleteSolicitadoLink, setFleteSolicitadoLink] = useState('');
  const [wizMediaQueue, setWizMediaQueue] = useState([]);

  // Respuesta a consultas + audio recorder
  const [replyDrafts, setReplyDrafts] = useState({});
  const [replyFiles, setReplyFiles] = useState({});
  const [recordingForId, setRecordingForId] = useState(null);
  const mediaRecRef = useRef(null);
  const audioChunksRef = useRef([]);

  // Upload media en Viaje
  const [viajeMediaCat, setViajeMediaCat] = useState('FOTO_LOTE');
  const [viajeMediaFile, setViajeMediaFile] = useState(null);

  const cargar = async () => {
    try {
      setLoading(true);
      setErrorMsg('');
      const res = await fetchPoolPublic(`/productor/${encodeURIComponent(token)}`);
      const d = res.data || {};
      setPortal(d);
      const viajes = d.viajes || [];
      if (viajes.length > 0) {
        setSelectedViajeId((prev) => {
          if (prev && viajes.some(v => Number(v.id) === Number(prev))) return prev;
          return d.focus_campana_id || viajes[0].id;
        });
      }
    } catch (err) {
      setErrorMsg(err.message || 'No se pudo abrir el portal del productor.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (token) cargar();
  }, [token]);

  const viajes = portal?.viajes || [];
  const viajeActivo = viajes.find(v => Number(v.id) === Number(selectedViajeId)) || viajes[0] || null;
  const prod = portal?.productor || {};
  const transportistas = portal?.transportistas || [];

  const abrirWizardNuevo = (borradorExistente = null) => {
    setFleteSolicitadoLink('');
    setWizMediaQueue([]);
    if (borradorExistente) {
      setDraftCampId(borradorExistente.id);
      setWizForm((prev) => ({
        ...prev,
        producto_nombre: borradorExistente.producto_nombre || '',
        tipo_envase: borradorExistente.tipo_envase || 'Caja 10 kg',
        peso_neto_caja_kg: String(borradorExistente.peso_neto_caja_kg || 10),
        cupo_maximo_cajas: String(borradorExistente.cupo_maximo_cajas || 20),
        fecha_salida_comprometida: borradorExistente.fecha_salida_comprometida
          ? new Date(borradorExistente.fecha_salida_comprometida).toISOString().slice(0, 10)
          : prev.fecha_salida_comprometida,
        fecha_llegada_estimada: borradorExistente.fecha_llegada_estimada
          ? new Date(borradorExistente.fecha_llegada_estimada).toISOString().slice(0, 10)
          : prev.fecha_llegada_estimada,
        porcentaje_sena: String(borradorExistente.porcentaje_sena || prod.porcentaje_sena_default || 30),
        alicuota_iva_producto: String(borradorExistente.alicuota_iva_producto ?? 21),
        cotizacion_flete_id: borradorExistente.cotizaciones_flete?.[0]?.id ? String(borradorExistente.cotizaciones_flete[0].id) : '',
        flete_total_neto: borradorExistente.cotizaciones_flete?.[0]?.monto_neto ? String(borradorExistente.cotizaciones_flete[0].monto_neto) : ''
      }));
      setWizStep(2);
    } else {
      setDraftCampId(null);
      setWizForm((prev) => ({
        ...prev,
        producto_nombre: '',
        porcentaje_sena: String(prod.porcentaje_sena_default || 30),
        plazo_horas_subir_comprobante: String(prod.plazo_horas_pago_default || 48),
        plazo_horas_pagar_saldo_arribo: String(prod.plazo_horas_saldo_default || 48),
        plazo_horas_pago_al_arribo: String(prod.plazo_horas_arribo_default || 72),
        flete_total_neto: '',
        cotizacion_flete_id: '',
        precio_prod_anticipado_neto: '',
        precio_prod_sena_neto: '',
        precio_prod_arribo_neto: ''
      }));
      setWizStep(1);
    }
    setWizardOpen(true);
  };

  const avanzarPaso1 = async (e) => {
    e.preventDefault();
    try {
      setSaving(true);
      const r = await fetchPoolPublic(`/productor/${encodeURIComponent(token)}/viajes`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          producto_nombre: wizForm.producto_nombre,
          tipo_envase: wizForm.tipo_envase,
          peso_neto_caja_kg: Number(wizForm.peso_neto_caja_kg),
          cupo_maximo_cajas: Number(wizForm.cupo_maximo_cajas),
          fecha_salida_comprometida: wizForm.fecha_salida_comprometida,
          fecha_llegada_estimada: wizForm.fecha_llegada_estimada,
          porcentaje_sena: Number(wizForm.porcentaje_sena),
          plazo_horas_subir_comprobante: Number(wizForm.plazo_horas_subir_comprobante),
          plazo_horas_pagar_saldo_arribo: Number(wizForm.plazo_horas_pagar_saldo_arribo),
          plazo_horas_pago_al_arribo: Number(wizForm.plazo_horas_pago_al_arribo),
          alicuota_iva_producto: Number(wizForm.alicuota_iva_producto)
        })
      });
      setDraftCampId(r.data.id);
      setSelectedViajeId(r.data.id);
      setWizStep(2);
      await cargar();
    } catch (err) {
      Swal.fire('Revisá los datos', err.message, 'warning');
    } finally {
      setSaving(false);
    }
  };

  const pedirFleteTransporte = async () => {
    if (!draftCampId) return;
    try {
      setSaving(true);
      const r = await fetchPoolPublic(`/productor/${encodeURIComponent(token)}/viajes/${draftCampId}/solicitar-flete`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          transportista_id: wizForm.transportista_id ? Number(wizForm.transportista_id) : null,
          nombre_transporte: wizForm.nombre_transporte || ''
        })
      });
      const url = r.data?.token?.url_portal || '';
      setFleteSolicitadoLink(url);
      await cargar();
    } catch (err) {
      Swal.fire('Error', err.message, 'error');
    } finally {
      setSaving(false);
    }
  };

  const publicarPaso3 = async (e) => {
    e.preventDefault();
    if (!draftCampId) return;
    try {
      setSaving(true);
      for (const item of wizMediaQueue) {
        const fd = new FormData();
        fd.append('archivo', item.file);
        fd.append('categoria', item.categoria);
        await fetchPoolPublic(`/productor/${encodeURIComponent(token)}/viajes/${draftCampId}/media`, {
          method: 'POST',
          body: fd
        });
      }

      await fetchPoolPublic(`/productor/${encodeURIComponent(token)}/viajes/${draftCampId}/publicar`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          cotizacion_flete_id: wizForm.cotizacion_flete_id ? Number(wizForm.cotizacion_flete_id) : null,
          flete_total_neto: wizForm.flete_total_neto !== '' ? Number(wizForm.flete_total_neto) : undefined,
          nombre_transporte_acordado: wizForm.nombre_transporte || undefined,
          transportista_id: wizForm.transportista_id ? Number(wizForm.transportista_id) : null,
          precio_prod_anticipado_neto: Number(wizForm.precio_prod_anticipado_neto),
          precio_prod_sena_neto: wizForm.precio_prod_sena_neto ? Number(wizForm.precio_prod_sena_neto) : undefined,
          precio_prod_arribo_neto: wizForm.precio_prod_arribo_neto ? Number(wizForm.precio_prod_arribo_neto) : undefined,
          alicuota_iva_producto: Number(wizForm.alicuota_iva_producto),
          porcentaje_sena: Number(wizForm.porcentaje_sena)
        })
      });

      setWizardOpen(false);
      await cargar();
      Swal.fire({
        icon: 'success',
        title: '¡Envío publicado!',
        text: 'Los compradores ya ven tus 3 precios y fechas confirmadas.',
        timer: 2600,
        showConfirmButton: false
      });
    } catch (err) {
      Swal.fire('No se pudo publicar', err.message, 'error');
    } finally {
      setSaving(false);
    }
  };

  const validarHito = async (hito, accion) => {
    if (!viajeActivo) return;
    let motivo = '';
    let facturaNro = '';
    if (accion === 'RECHAZAR') {
      const r = await Swal.fire({
        title: 'Motivo de observación',
        input: 'text',
        inputPlaceholder: 'Ej: El monto no coincide con la transferencia...',
        showCancelButton: true,
        confirmButtonText: 'Observar comprobante'
      });
      if (!r.isConfirmed || !r.value || String(r.value).trim().length < 5) return;
      motivo = r.value.trim();
    } else if (accion === 'LIBERAR_PAGO') {
      const r = await Swal.fire({
        title: 'N° de factura emitida al comprador (opcional)',
        input: 'text',
        inputPlaceholder: 'Ej: FC-A-0003-00001890',
        showCancelButton: true,
        confirmButtonText: 'Acreditar pago'
      });
      if (!r.isConfirmed) return;
      facturaNro = r.value || '';
    }

    try {
      setSaving(true);
      await fetchPoolPublic(`/productor/${encodeURIComponent(token)}/viajes/${viajeActivo.id}/hitos/${hito.id}/validar`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ accion, motivo, factura_productor_nro: facturaNro })
      });
      await cargar();
    } catch (err) {
      Swal.fire('Error', err.message, 'error');
    } finally {
      setSaving(false);
    }
  };

  const toggleGrabacionAudio = async (consultaId) => {
    if (recordingForId === consultaId && mediaRecRef.current) {
      mediaRecRef.current.stop();
      setRecordingForId(null);
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const recorder = new MediaRecorder(stream);
      audioChunksRef.current = [];
      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) audioChunksRef.current.push(ev.data);
      };
      recorder.onstop = () => {
        stream.getTracks().forEach(t => t.stop());
        const blob = new Blob(audioChunksRef.current, { type: recorder.mimeType || 'audio/webm' });
        const file = new File([blob], `audio_productor_${Date.now()}.webm`, { type: blob.type });
        setReplyFiles(prev => ({ ...prev, [consultaId]: file }));
      };
      recorder.start();
      mediaRecRef.current = recorder;
      setRecordingForId(consultaId);
    } catch (_) {
      Swal.fire('Micrófono no disponible', 'Podés adjuntar un archivo de audio, foto o video desde tu dispositivo.', 'info');
    }
  };

  const responderConsulta = async (consultaId) => {
    if (!viajeActivo) return;
    const texto = String(replyDrafts[consultaId] || '').trim();
    const file = replyFiles[consultaId] || null;
    if (!texto && !file) return;

    try {
      setSaving(true);
      const fd = new FormData();
      fd.append('texto_respuesta', texto);
      if (file) fd.append('archivo', file);

      await fetchPoolPublic(`/productor/${encodeURIComponent(token)}/viajes/${viajeActivo.id}/consultas/${consultaId}/responder`, {
        method: 'POST',
        body: fd
      });
      setReplyDrafts(prev => ({ ...prev, [consultaId]: '' }));
      setReplyFiles(prev => ({ ...prev, [consultaId]: null }));
      await cargar();
    } catch (err) {
      Swal.fire('Error', err.message, 'error');
    } finally {
      setSaving(false);
    }
  };

  const toggleFijarConsulta = async (q) => {
    if (!viajeActivo) return;
    try {
      setSaving(true);
      await fetchPoolPublic(`/productor/${encodeURIComponent(token)}/viajes/${viajeActivo.id}/consultas/${q.id}/fijar`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fijada: !q.fijada })
      });
      await cargar();
    } catch (err) {
      Swal.fire('Error', err.message, 'error');
    } finally {
      setSaving(false);
    }
  };

  const ampliarCupoViaje = async () => {
    if (!viajeActivo) return;
    const r = await Swal.fire({
      title: 'Sumar cupo / 2do pallet al mismo viaje',
      html: '<p style="font-size:0.85rem;color:#475569">Indicá cuántas cajas adicionales agregás a este envío confirmado.</p>',
      input: 'number',
      inputValue: 10,
      inputAttributes: { min: 1, step: 1 },
      showCancelButton: true,
      confirmButtonText: 'Ampliar cupo'
    });
    if (!r.isConfirmed || !Number(r.value)) return;
    try {
      setSaving(true);
      await fetchPoolPublic(`/productor/${encodeURIComponent(token)}/viajes/${viajeActivo.id}/ampliar-cupo`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          cantidad_cajas_adicionales: Number(r.value),
          descripcion_tramo: 'Cupo adicional acoplado al viaje'
        })
      });
      await cargar();
      Swal.fire('¡Cupo ampliado!', `Se sumaron ${r.value} caja(s) disponibles al viaje.`, 'success');
    } catch (err) {
      Swal.fire('Error', err.message, 'error');
    } finally {
      setSaving(false);
    }
  };

  const subirMediaViaje = async () => {
    if (!viajeActivo || !viajeMediaFile) return;
    try {
      setSaving(true);
      const fd = new FormData();
      fd.append('archivo', viajeMediaFile);
      fd.append('categoria', viajeMediaCat);
      await fetchPoolPublic(`/productor/${encodeURIComponent(token)}/viajes/${viajeActivo.id}/media`, {
        method: 'POST',
        body: fd
      });
      setViajeMediaFile(null);
      await cargar();
    } catch (err) {
      Swal.fire('Error al subir archivo', err.message, 'error');
    } finally {
      setSaving(false);
    }
  };

  const entregarATransporte = async () => {
    if (!viajeActivo) return;
    try {
      setSaving(true);
      await fetchPoolPublic(`/productor/${encodeURIComponent(token)}/viajes/${viajeActivo.id}/entregar-transporte`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ cajas_declaradas: viajeActivo.cupo_maximo_cajas || viajeActivo.cajas_reservadas_activas })
      });
      await cargar();
      Swal.fire('Despacho registrado', 'Se notificó que la carga fue entregada al transporte.', 'success');
    } catch (err) {
      Swal.fire('Error', err.message, 'error');
    } finally {
      setSaving(false);
    }
  };

  if (loading && !portal) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50">
        <Loader2 className="animate-spin text-emerald-700" size={32} />
      </div>
    );
  }

  if (errorMsg) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 p-4">
        <div className="max-w-md w-full bg-white rounded-2xl border border-rose-200 p-6 text-center">
          <XCircle className="mx-auto text-rose-500 mb-3" size={36} />
          <h2 className="font-bold text-slate-900">Portal de Productor</h2>
          <p className="text-sm text-slate-600 mt-1">{errorMsg}</p>
        </div>
      </div>
    );
  }

  const nivelEs2 = prod.nivel_confianza_cobro === 'NIVEL_2_INMEDIATO';
  const hitosPorValidar = (viajeActivo?.hitos_pago || []).filter(h => ['COMPROBANTE_SUBIDO', 'EXIGIBLE', 'RECHAZADO'].includes(h.estado));
  const hitosAcreditados = (viajeActivo?.hitos_pago || []).filter(h => ['ACREDITADO', 'CTA_CTE_AUTORIZADA'].includes(h.estado));
  const consultasViaje = viajeActivo?.consultas || [];
  const pendientesConsultas = consultasViaje.filter(q => !q.respondida_at).length;

  return (
    <div className="min-h-screen bg-slate-50 py-5 px-3 sm:px-6">
      <div className="max-w-3xl mx-auto space-y-4">
        {/* Encabezado austero: marca + nivel + único CTA principal */}
        <header className="bg-white rounded-2xl border border-slate-200 p-4 flex items-center justify-between gap-3 flex-wrap shadow-sm">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-emerald-50 text-emerald-700 flex items-center justify-center">
              <Factory size={20} />
            </div>
            <div>
              <div className="font-bold text-slate-900 text-base leading-tight">{prod.nombre_marca || prod.razon_social}</div>
              <div className="flex items-center gap-2 mt-0.5 text-xs text-slate-500">
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-slate-100 text-slate-700 font-semibold">
                  <ShieldCheck size={12} className="text-emerald-700" />
                  {nivelEs2 ? 'Nivel 2 · Cobro inmediato' : 'Nivel 1 · Contra guía de carga'}
                </span>
                <span>Comisión LAMDA: {Number(prod.comision_default_porcentaje || 8)}%</span>
              </div>
            </div>
          </div>

          {prod.puede_publicar_autonomo !== false && (
            <button
              type="button"
              onClick={() => abrirWizardNuevo(null)}
              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-sm font-bold shadow-sm cursor-pointer"
            >
              <Plus size={16} /> Publicar envío
            </button>
          )}
        </header>

        {/* Selector austero de viajes */}
        {viajes.length > 0 && (
          <div className="flex gap-2 overflow-x-auto pb-1">
            {viajes.map((v) => {
              const active = Number(v.id) === Number(viajeActivo?.id);
              const badgePend = Number(v.pagos_por_validar || 0) + Number(v.consultas_sin_responder || 0);
              return (
                <button
                  key={v.id}
                  type="button"
                  onClick={() => setSelectedViajeId(v.id)}
                  className={`shrink-0 px-3.5 py-2 rounded-xl border text-left transition cursor-pointer ${
                    active ? 'bg-slate-900 text-white border-slate-900' : 'bg-white text-slate-700 border-slate-200 hover:border-slate-300'
                  }`}
                >
                  <div className="text-xs font-bold flex items-center gap-2">
                    <span>{v.producto_nombre}</span>
                    {badgePend > 0 && (
                      <span className="px-1.5 py-0.5 rounded-full text-[10px] font-extrabold bg-amber-400 text-slate-950">
                        {badgePend}
                      </span>
                    )}
                  </div>
                  <div className={`text-[11px] mt-0.5 ${active ? 'text-slate-300' : 'text-slate-500'}`}>
                    {v.codigo} · Llega {fmtFechaCorta(v.fecha_llegada_estimada || v.fecha_corte_efectiva)} · {v.cajas_reservadas_activas}/{v.cupo_maximo_cajas || '-'} cj
                  </div>
                </button>
              );
            })}
          </div>
        )}

        {/* Estado vacío o borrador pendiente de publicar */}
        {!viajeActivo && (
          <div className="bg-white rounded-2xl border border-slate-200 p-8 text-center">
            <Package className="mx-auto text-slate-300 mb-3" size={36} />
            <p className="font-bold text-slate-800">Todavía no tenés envíos publicados</p>
            <p className="text-sm text-slate-500 mt-1 mb-4">Publicá tu próximo despacho a La Plata en 3 pasos simples.</p>
            <button
              type="button"
              onClick={() => abrirWizardNuevo(null)}
              className="px-4 py-2.5 rounded-xl bg-emerald-700 text-white text-sm font-bold cursor-pointer"
            >
              + Publicar primer envío
            </button>
          </div>
        )}

        {viajeActivo && !viajeActivo.snapshot_congelado_at && (
          <div className="bg-amber-50 border border-amber-200 rounded-2xl p-4 flex items-center justify-between gap-3 flex-wrap">
            <div>
              <div className="text-sm font-bold text-amber-950">Este envío está en borrador / previa de flete</div>
              <div className="text-xs text-amber-800">Completá el flete y los 3 precios para publicarlo en la cartelera.</div>
            </div>
            <button
              type="button"
              onClick={() => abrirWizardNuevo(viajeActivo)}
              className="px-4 py-2 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold cursor-pointer"
            >
              Continuar publicación →
            </button>
          </div>
        )}

        {viajeActivo && (
          <>
            {/* 3 pestañas limpias del viaje activo */}
            <nav className="grid grid-cols-3 gap-2 bg-white p-1.5 rounded-2xl border border-slate-200">
              <button
                type="button"
                onClick={() => setActiveTab('pagos')}
                className={`py-2 px-3 rounded-xl text-xs sm:text-sm font-bold flex items-center justify-center gap-1.5 cursor-pointer ${
                  activeTab === 'pagos' ? 'bg-slate-900 text-white' : 'text-slate-600 hover:bg-slate-100'
                }`}
              >
                <Wallet size={15} />
                Pagos
                {hitosPorValidar.filter(h => h.estado === 'COMPROBANTE_SUBIDO').length > 0 && (
                  <span className="px-1.5 py-0.2 rounded-full bg-amber-400 text-slate-950 text-[10px] font-extrabold">
                    {hitosPorValidar.filter(h => h.estado === 'COMPROBANTE_SUBIDO').length}
                  </span>
                )}
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('consultas')}
                className={`py-2 px-3 rounded-xl text-xs sm:text-sm font-bold flex items-center justify-center gap-1.5 cursor-pointer ${
                  activeTab === 'consultas' ? 'bg-slate-900 text-white' : 'text-slate-600 hover:bg-slate-100'
                }`}
              >
                <MessageSquare size={15} />
                Consultas
                {pendientesConsultas > 0 && (
                  <span className="px-1.5 py-0.2 rounded-full bg-amber-400 text-slate-950 text-[10px] font-extrabold">
                    {pendientesConsultas}
                  </span>
                )}
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('viaje')}
                className={`py-2 px-3 rounded-xl text-xs sm:text-sm font-bold flex items-center justify-center gap-1.5 cursor-pointer ${
                  activeTab === 'viaje' ? 'bg-slate-900 text-white' : 'text-slate-600 hover:bg-slate-100'
                }`}
              >
                <Truck size={15} />
                Viaje
              </button>
            </nav>

            {/* TAB 1: PAGOS */}
            {activeTab === 'pagos' && (
              <div className="space-y-3">
                {hitosPorValidar.length === 0 && hitosAcreditados.length === 0 && (
                  <div className="bg-white rounded-2xl border border-slate-200 p-6 text-center text-sm text-slate-500">
                    Todavía no hay comprobantes o reservas pendientes de acreditar en este viaje.
                  </div>
                )}

                {hitosPorValidar.map((h) => (
                  <div key={h.id} className="bg-white rounded-2xl border border-slate-200 p-4 space-y-3">
                    <div className="flex items-start justify-between gap-2 flex-wrap">
                      <div>
                        <div className="font-bold text-slate-900 text-sm">{h.comprador_nombre_fantasia || h.comprador_razon_social}</div>
                        <div className="text-xs text-slate-500 mt-0.5">
                          {h.codigo_orden} · {h.cantidad_cajas} caja(s) · Hito: <strong>{h.tipo_hito}</strong>
                        </div>
                      </div>
                      <div className="text-right">
                        <div className="font-extrabold text-slate-900 text-base">{formatArs(h.monto_final)}</div>
                        <span className={`inline-block text-[10px] font-bold px-2 py-0.5 rounded-full ${
                          h.estado === 'COMPROBANTE_SUBIDO' ? 'bg-amber-100 text-amber-800' : 'bg-slate-100 text-slate-600'
                        }`}>
                          {h.estado}
                        </span>
                      </div>
                    </div>

                    {h.comprobante_url && (
                      <div className="text-xs">
                        <a
                          href={`${resolvePoolMediaUrl(h.comprobante_url)}?token=${encodeURIComponent(token)}`}
                          target="_blank"
                          rel="noreferrer"
                          className="text-blue-700 font-semibold underline"
                        >
                          Ver comprobante adjunto →
                        </a>
                        {h.comprobante_referencia && <span className="ml-2 text-slate-500">Ref: {h.comprobante_referencia}</span>}
                      </div>
                    )}

                    <div className="flex gap-2 flex-wrap">
                      <button
                        type="button"
                        disabled={saving}
                        onClick={() => validarHito(h, 'LIBERAR_PAGO')}
                        className="flex-1 min-w-[140px] py-2 px-3 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer"
                      >
                        <CheckCircle2 size={14} /> Acreditar pago
                      </button>
                      <button
                        type="button"
                        disabled={saving}
                        onClick={() => validarHito(h, 'LIBERAR_CTA_CTE')}
                        className="py-2 px-3 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-bold cursor-pointer"
                      >
                        Cta. Cte.
                      </button>
                      <button
                        type="button"
                        disabled={saving}
                        onClick={() => validarHito(h, 'RECHAZAR')}
                        className="py-2 px-3 rounded-xl bg-rose-50 hover:bg-rose-100 text-rose-700 text-xs font-bold cursor-pointer"
                      >
                        Rechazar
                      </button>
                    </div>
                  </div>
                ))}

                {hitosAcreditados.length > 0 && (
                  <div className="bg-white rounded-2xl border border-slate-200 p-4">
                    <div className="text-xs font-bold text-slate-500 uppercase mb-2">Pagos acreditados ({hitosAcreditados.length})</div>
                    <div className="divide-y divide-slate-100">
                      {hitosAcreditados.map((h) => (
                        <div key={h.id} className="py-2 flex items-center justify-between text-xs">
                          <div>
                            <span className="font-semibold text-slate-800">{h.comprador_nombre_fantasia || h.comprador_razon_social}</span>
                            <span className="text-slate-500 ml-2">{h.tipo_hito} · {h.cantidad_cajas} cj</span>
                          </div>
                          <span className="font-bold text-emerald-700">{formatArs(h.monto_final)} ✓</span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* TAB 2: CONSULTAS PÚBLICAS CON RESPUESTA MULTIMEDIA */}
            {activeTab === 'consultas' && (
              <div className="space-y-3">
                {consultasViaje.length === 0 && (
                  <div className="bg-white rounded-2xl border border-slate-200 p-6 text-center text-sm text-slate-500">
                    Todavía no hay preguntas en este viaje.
                  </div>
                )}

                {consultasViaje.map((q) => (
                  <div key={q.id} className="bg-white rounded-2xl border border-slate-200 p-4 space-y-3">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="text-[11px] font-bold text-slate-500 flex items-center gap-2">
                          <span>{q.autor_publico_alias}</span>
                          {q.fijada && <span className="px-2 py-0.5 rounded-full bg-amber-100 text-amber-800">Fijada arriba</span>}
                        </div>
                        <p className="text-sm font-semibold text-slate-900 mt-1">{q.pregunta_texto}</p>
                      </div>
                      <button
                        type="button"
                        onClick={() => toggleFijarConsulta(q)}
                        className={`px-2.5 py-1.5 rounded-lg border text-xs font-semibold flex items-center gap-1 cursor-pointer ${
                          q.fijada ? 'bg-amber-50 border-amber-300 text-amber-800' : 'bg-white border-slate-200 text-slate-600'
                        }`}
                      >
                        <Pin size={12} /> {q.fijada ? 'Desfijar' : 'Fijar'}
                      </button>
                    </div>

                    {(q.respuestas || []).map((r) => (
                      <div key={r.id} className="bg-emerald-50/70 border border-emerald-200 rounded-xl p-3 space-y-2">
                        <div className="text-[11px] font-bold text-emerald-900">{r.autor_label}</div>
                        {r.texto_respuesta && <p className="text-xs text-slate-800 whitespace-pre-line">{r.texto_respuesta}</p>}
                        {(r.media || []).length > 0 && (
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                            {r.media.map((m) => (
                              <div key={m.archivo_uid} className="rounded-lg overflow-hidden bg-white border border-slate-200 p-1">
                                {m.mime_type?.startsWith('video/') ? (
                                  <video controls preload="metadata" className="w-full max-h-48 rounded" src={resolvePoolMediaUrl(m.url_publica)} />
                                ) : m.mime_type?.startsWith('audio/') ? (
                                  <audio controls className="w-full" src={resolvePoolMediaUrl(m.url_publica)} />
                                ) : (
                                  <img src={resolvePoolMediaUrl(m.url_publica)} alt="" className="w-full h-32 object-cover rounded" />
                                )}
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    ))}

                    <div className="pt-1 space-y-2">
                      <textarea
                        rows={2}
                        value={replyDrafts[q.id] || ''}
                        onChange={(e) => setReplyDrafts(prev => ({ ...prev, [q.id]: e.target.value }))}
                        placeholder="Respondé con claridad para todos los compradores..."
                        className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs focus:outline-none focus:border-emerald-600"
                      />
                      <div className="flex items-center justify-between gap-2 flex-wrap">
                        <div className="flex items-center gap-2 flex-wrap">
                          <label className="px-2.5 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-xs font-semibold text-slate-700 cursor-pointer inline-flex items-center gap-1">
                            <Upload size={13} /> Foto / Video / Audio
                            <input
                              type="file"
                              accept="image/*,video/*,audio/*"
                              className="hidden"
                              onChange={(e) => setReplyFiles(prev => ({ ...prev, [q.id]: e.target.files?.[0] || null }))}
                            />
                          </label>
                          <button
                            type="button"
                            onClick={() => toggleGrabacionAudio(q.id)}
                            className={`px-2.5 py-1.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1 cursor-pointer ${
                              recordingForId === q.id ? 'bg-rose-600 text-white' : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                            }`}
                          >
                            {recordingForId === q.id ? <><Square size={12} /> Detener audio</> : <><Mic size={12} /> Grabar audio</>}
                          </button>
                          {replyFiles[q.id] && (
                            <span className="text-[11px] text-emerald-700 font-semibold">{replyFiles[q.id].name}</span>
                          )}
                        </div>
                        <button
                          type="button"
                          disabled={saving || (!replyDrafts[q.id] && !replyFiles[q.id])}
                          onClick={() => responderConsulta(q.id)}
                          className="px-4 py-1.5 rounded-xl bg-emerald-700 disabled:opacity-50 text-white text-xs font-bold cursor-pointer"
                        >
                          Responder
                        </button>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}

            {/* TAB 3: VIAJE (Resumen, Ampliar Cupo, Multimedia, Despacho) */}
            {activeTab === 'viaje' && (
              <div className="space-y-3">
                <div className="bg-white rounded-2xl border border-slate-200 p-4 space-y-3">
                  <div className="flex items-start justify-between gap-3 flex-wrap">
                    <div>
                      <div className="font-bold text-slate-900">{viajeActivo.titulo_comercial}</div>
                      <div className="text-xs text-slate-500 mt-0.5">
                        Salida: <strong>{fmtFechaCorta(viajeActivo.fecha_salida_comprometida)}</strong> · Arribo est.: <strong>{fmtFechaCorta(viajeActivo.fecha_llegada_estimada)}</strong>
                      </div>
                    </div>
                    <span className="px-2.5 py-1 rounded-full bg-slate-100 text-slate-800 text-xs font-bold">{viajeActivo.estado}</span>
                  </div>

                  <div className="grid grid-cols-3 gap-2 text-center bg-slate-50 rounded-xl p-3">
                    <div>
                      <div className="text-[11px] text-slate-500">Vendidas</div>
                      <div className="font-extrabold text-slate-900">{viajeActivo.cajas_reservadas_activas} cj</div>
                    </div>
                    <div>
                      <div className="text-[11px] text-slate-500">Cupo viaje</div>
                      <div className="font-extrabold text-slate-900">{viajeActivo.cupo_maximo_cajas || '-'} cj</div>
                    </div>
                    <div>
                      <div className="text-[11px] text-slate-500">Anticipado neto</div>
                      <div className="font-extrabold text-emerald-700">{formatArs(viajeActivo.precio_prod_anticipado_neto || viajeActivo.precio_productor_neto_caja)}</div>
                    </div>
                  </div>

                  <div className="flex gap-2 flex-wrap">
                    <button
                      type="button"
                      disabled={saving}
                      onClick={ampliarCupoViaje}
                      className="px-3.5 py-2 rounded-xl bg-slate-900 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                    >
                      <Plus size={14} /> Sumar cupo / 2do pallet
                    </button>
                    {viajeActivo.envio_troncal && ['PENDIENTE_RETIRO'].includes(viajeActivo.envio_troncal.estado) && (
                      <button
                        type="button"
                        disabled={saving}
                        onClick={entregarATransporte}
                        className="px-3.5 py-2 rounded-xl bg-emerald-700 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                      >
                        <Truck size={14} /> Confirmar entrega al transporte
                      </button>
                    )}
                  </div>
                </div>

                {/* Multimedia del lote */}
                <div className="bg-white rounded-2xl border border-slate-200 p-4 space-y-3">
                  <div className="text-xs font-bold text-slate-700 uppercase">Fotos, videos y audios del envío ({(viajeActivo.archivos || []).length})</div>
                  <div className="flex gap-2 flex-wrap items-center">
                    <select
                      value={viajeMediaCat}
                      onChange={(e) => setViajeMediaCat(e.target.value)}
                      className="px-2.5 py-2 rounded-xl border border-slate-200 text-xs"
                    >
                      <option value="FOTO_LOTE">Foto del lote</option>
                      <option value="VIDEO_PRODUCTO">Video producto</option>
                      <option value="VIDEO_PLANTA">Video de planta</option>
                      <option value="AUDIO_PRODUCTOR">Audio explicación</option>
                      <option value="CERTIFICADO_LOTE">Certificado PDF</option>
                    </select>
                    <input
                      type="file"
                      accept="image/*,video/*,audio/*,application/pdf"
                      onChange={(e) => setViajeMediaFile(e.target.files?.[0] || null)}
                      className="text-xs flex-1"
                    />
                    <button
                      type="button"
                      disabled={saving || !viajeMediaFile}
                      onClick={subirMediaViaje}
                      className="px-3.5 py-2 rounded-xl bg-emerald-700 disabled:opacity-40 text-white text-xs font-bold cursor-pointer"
                    >
                      Subir
                    </button>
                  </div>
                </div>
              </div>
            )}
          </>
        )}
      </div>

      {/* WIZARD AUSTERO + PUBLICAR ENVÍO (3 PASOS) */}
      {wizardOpen && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-3 overflow-y-auto">
          <div className="bg-white rounded-2xl max-w-lg w-full p-5 shadow-2xl space-y-4 my-6">
            <div className="flex items-center justify-between">
              <div>
                <div className="text-[11px] font-bold text-emerald-700 uppercase">Paso {wizStep} de 3</div>
                <h3 className="font-bold text-slate-900 text-base">
                  {wizStep === 1 && '¿Qué producto enviás y cuándo llega?'}
                  {wizStep === 2 && 'Previa de flete con transporte'}
                  {wizStep === 3 && 'Tus 3 precios y publicar'}
                </h3>
              </div>
              <button type="button" onClick={() => setWizardOpen(false)} className="p-1.5 rounded-lg hover:bg-slate-100 cursor-pointer">
                <X size={18} />
              </button>
            </div>

            {wizStep === 1 && (
              <form onSubmit={avanzarPaso1} className="space-y-3">
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">Producto</label>
                  <input
                    required
                    value={wizForm.producto_nombre}
                    onChange={(e) => setWizForm(p => ({ ...p, producto_nombre: e.target.value }))}
                    placeholder="Ej: Nuez Pecán Pelada Mariposa"
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 text-sm"
                  />
                </div>
                <div className="grid grid-cols-3 gap-2">
                  <div>
                    <label className="block text-xs font-bold text-slate-700 mb-1">Formato</label>
                    <input
                      required
                      value={wizForm.tipo_envase}
                      onChange={(e) => setWizForm(p => ({ ...p, tipo_envase: e.target.value }))}
                      className="w-full px-2.5 py-2 rounded-xl border border-slate-300 text-xs"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-slate-700 mb-1">Kg / caja</label>
                    <input
                      required
                      type="number"
                      step="0.1"
                      min="0.5"
                      value={wizForm.peso_neto_caja_kg}
                      onChange={(e) => setWizForm(p => ({ ...p, peso_neto_caja_kg: e.target.value }))}
                      className="w-full px-2.5 py-2 rounded-xl border border-slate-300 text-xs"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-slate-700 mb-1">Cajas viaje</label>
                    <input
                      required
                      type="number"
                      min="1"
                      value={wizForm.cupo_maximo_cajas}
                      onChange={(e) => setWizForm(p => ({ ...p, cupo_maximo_cajas: e.target.value }))}
                      className="w-full px-2.5 py-2 rounded-xl border border-slate-300 text-xs"
                    />
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block text-xs font-bold text-slate-700 mb-1">Salida comprometida</label>
                    <input
                      required
                      type="date"
                      value={wizForm.fecha_salida_comprometida}
                      onChange={(e) => setWizForm(p => ({ ...p, fecha_salida_comprometida: e.target.value }))}
                      className="w-full px-2.5 py-2 rounded-xl border border-slate-300 text-xs"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-slate-700 mb-1">Arribo est. La Plata</label>
                    <input
                      required
                      type="date"
                      value={wizForm.fecha_llegada_estimada}
                      onChange={(e) => setWizForm(p => ({ ...p, fecha_llegada_estimada: e.target.value }))}
                      className="w-full px-2.5 py-2 rounded-xl border border-slate-300 text-xs"
                    />
                  </div>
                </div>

                <details className="rounded-xl border border-slate-200 bg-slate-50 p-2.5">
                  <summary className="text-xs font-bold text-slate-700 cursor-pointer flex items-center justify-between">
                    <span>⚙ Ajustar seña y plazos de pago</span>
                    <ChevronDown size={14} />
                  </summary>
                  <div className="grid grid-cols-2 gap-2 mt-2.5">
                    <div>
                      <label className="block text-[11px] font-semibold text-slate-600">% Seña (Esc. 2)</label>
                      <input type="number" min="10" max="90" value={wizForm.porcentaje_sena} onChange={(e) => setWizForm(p => ({ ...p, porcentaje_sena: e.target.value }))} className="w-full px-2 py-1.5 rounded-lg border text-xs bg-white" />
                    </div>
                    <div>
                      <label className="block text-[11px] font-semibold text-slate-600">Horas comprobante</label>
                      <input type="number" min="12" value={wizForm.plazo_horas_subir_comprobante} onChange={(e) => setWizForm(p => ({ ...p, plazo_horas_subir_comprobante: e.target.value }))} className="w-full px-2 py-1.5 rounded-lg border text-xs bg-white" />
                    </div>
                    <div>
                      <label className="block text-[11px] font-semibold text-slate-600">Horas saldo arribo</label>
                      <input type="number" min="12" value={wizForm.plazo_horas_pagar_saldo_arribo} onChange={(e) => setWizForm(p => ({ ...p, plazo_horas_pagar_saldo_arribo: e.target.value }))} className="w-full px-2 py-1.5 rounded-lg border text-xs bg-white" />
                    </div>
                    <div>
                      <label className="block text-[11px] font-semibold text-slate-600">Horas pago al arribo</label>
                      <input type="number" min="12" value={wizForm.plazo_horas_pago_al_arribo} onChange={(e) => setWizForm(p => ({ ...p, plazo_horas_pago_al_arribo: e.target.value }))} className="w-full px-2 py-1.5 rounded-lg border text-xs bg-white" />
                    </div>
                  </div>
                </details>

                <button
                  type="submit"
                  disabled={saving}
                  className="w-full py-2.5 rounded-xl bg-emerald-700 text-white text-sm font-bold flex items-center justify-center gap-1 cursor-pointer"
                >
                  Continuar a Previa de Flete <ChevronRight size={16} />
                </button>
              </form>
            )}

            {wizStep === 2 && (
              <div className="space-y-3">
                <div className="bg-slate-50 border border-slate-200 rounded-xl p-3 space-y-2">
                  <div className="text-xs font-bold text-slate-800">Opción A: Pedir cotización por link a un transporte</div>
                  <div className="flex gap-2">
                    <select
                      value={wizForm.transportista_id}
                      onChange={(e) => setWizForm(p => ({ ...p, transportista_id: e.target.value }))}
                      className="flex-1 px-2.5 py-2 rounded-xl border border-slate-300 text-xs bg-white"
                    >
                      <option value="">-- Transporte manual --</option>
                      {transportistas.map(t => (
                        <option key={t.id} value={t.id}>{t.nombre_comercial}</option>
                      ))}
                    </select>
                    <button
                      type="button"
                      disabled={saving}
                      onClick={pedirFleteTransporte}
                      className="px-3 py-2 rounded-xl bg-slate-900 text-white text-xs font-bold cursor-pointer"
                    >
                      Generar link
                    </button>
                  </div>
                  {fleteSolicitadoLink && (
                    <div className="flex items-center gap-2 bg-white border border-emerald-300 rounded-lg p-2 text-[11px]">
                      <span className="truncate flex-1 font-mono text-emerald-900">{fleteSolicitadoLink}</span>
                      <button
                        type="button"
                        onClick={() => navigator.clipboard?.writeText(fleteSolicitadoLink)}
                        className="px-2 py-1 rounded bg-emerald-700 text-white font-bold flex items-center gap-1 cursor-pointer"
                      >
                        <Copy size={11} /> Copiar
                      </button>
                    </div>
                  )}
                </div>

                <div className="border-t pt-3 space-y-2">
                  <div className="text-xs font-bold text-slate-800">Opción B: Ya cerré el costo de flete con transporte</div>
                  <input
                    placeholder="Nombre del transporte (ej: Transporte Mostto)"
                    value={wizForm.nombre_transporte}
                    onChange={(e) => setWizForm(p => ({ ...p, nombre_transporte: e.target.value }))}
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs"
                  />
                  <div>
                    <label className="block text-xs font-bold text-slate-700 mb-1">Costo total neto del flete ($ ARS)</label>
                    <input
                      type="number"
                      min="0"
                      step="100"
                      placeholder="Ej: 120000"
                      value={wizForm.flete_total_neto}
                      onChange={(e) => setWizForm(p => ({ ...p, flete_total_neto: e.target.value }))}
                      className="w-full px-3 py-2 rounded-xl border border-slate-300 text-sm font-bold"
                    />
                  </div>
                </div>

                <button
                  type="button"
                  disabled={!wizForm.cotizacion_flete_id && wizForm.flete_total_neto === ''}
                  onClick={() => setWizStep(3)}
                  className="w-full py-2.5 rounded-xl bg-emerald-700 disabled:opacity-40 text-white text-sm font-bold cursor-pointer"
                >
                  Continuar a Precios →
                </button>
              </div>
            )}

            {wizStep === 3 && (
              <form onSubmit={publicarPaso3} className="space-y-3">
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">Precio neto tuyo por caja — Pago Anticipado 100% ($ ARS)</label>
                  <input
                    required
                    type="number"
                    min="1"
                    step="10"
                    value={wizForm.precio_prod_anticipado_neto}
                    onChange={(e) => {
                      const v = Number(e.target.value || 0);
                      setWizForm(p => ({
                        ...p,
                        precio_prod_anticipado_neto: e.target.value,
                        precio_prod_sena_neto: v > 0 ? String(Math.round(v * 1.04)) : '',
                        precio_prod_arribo_neto: v > 0 ? String(Math.round(v * 1.08)) : ''
                      }));
                    }}
                    placeholder="Ej: 150000"
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 text-sm font-bold"
                  />
                </div>
                <div className="grid grid-cols-3 gap-2">
                  <div>
                    <label className="block text-[11px] font-bold text-slate-600 mb-1">Neto c/ Seña</label>
                    <input type="number" value={wizForm.precio_prod_sena_neto} onChange={(e) => setWizForm(p => ({ ...p, precio_prod_sena_neto: e.target.value }))} className="w-full px-2 py-1.5 rounded-lg border text-xs" />
                  </div>
                  <div>
                    <label className="block text-[11px] font-bold text-slate-600 mb-1">Neto al Arribo</label>
                    <input type="number" value={wizForm.precio_prod_arribo_neto} onChange={(e) => setWizForm(p => ({ ...p, precio_prod_arribo_neto: e.target.value }))} className="w-full px-2 py-1.5 rounded-lg border text-xs" />
                  </div>
                  <div>
                    <label className="block text-[11px] font-bold text-slate-600 mb-1">IVA %</label>
                    <select value={wizForm.alicuota_iva_producto} onChange={(e) => setWizForm(p => ({ ...p, alicuota_iva_producto: e.target.value }))} className="w-full px-2 py-1.5 rounded-lg border text-xs">
                      <option value="21">21%</option>
                      <option value="10.5">10,5%</option>
                      <option value="0">0%</option>
                    </select>
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">Fotos / video del lote (opcional)</label>
                  <input
                    type="file"
                    accept="image/*,video/*"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (!f) return;
                      const cat = f.type.startsWith('video/') ? 'VIDEO_PRODUCTO' : 'FOTO_LOTE';
                      setWizMediaQueue(prev => [...prev, { file: f, categoria: cat }]);
                    }}
                    className="text-xs w-full"
                  />
                  {wizMediaQueue.length > 0 && (
                    <div className="text-[11px] text-emerald-700 mt-1">{wizMediaQueue.length} archivo(s) listo(s) para subir</div>
                  )}
                </div>

                <button
                  type="submit"
                  disabled={saving}
                  className="w-full py-2.5 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-sm font-bold cursor-pointer"
                >
                  {saving ? 'Publicando...' : '🚀 Publicar envío ahora'}
                </button>
              </form>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
