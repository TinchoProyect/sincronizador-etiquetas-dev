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
import PoolMapaPalletSelector from '../components/PoolMapaPalletSelector';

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
  const [activeTab, setActiveTab] = useState('viaje');
  const [tabInicializada, setTabInicializada] = useState(false);
  const [verAcuerdo, setVerAcuerdo] = useState(false);
  const [verDetalleSemaforo, setVerDetalleSemaforo] = useState(false);
  const [expandedHitoId, setExpandedHitoId] = useState(null);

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
  const [wizModoLog, setWizModoLog] = useState('CONTRATA_PRODUCTOR_CON_COMPULSA');
  const [wizTranspSeleccionados, setWizTranspSeleccionados] = useState([]);
  const [wizCompulsaLinks, setWizCompulsaLinks] = useState([]);
  const [verCompulsaLote, setVerCompulsaLote] = useState(false);
  const [wizMediaQueue, setWizMediaQueue] = useState([]);

  const [replyDrafts, setReplyDrafts] = useState({});
  const [replyFiles, setReplyFiles] = useState({});
  const [recordingForId, setRecordingForId] = useState(null);
  const mediaRecRef = useRef(null);
  const audioChunksRef = useRef([]);

  const [viajeMediaCat, setViajeMediaCat] = useState('FOTO_LOTE');
  const [viajeMediaFile, setViajeMediaFile] = useState(null);

  // Estado Ola 1: Vidriera Institucional + Planilla Pre-auditada + Facturas por orden
  const [vidForm, setVidForm] = useState({
    descripcion_institucional: '',
    planta_proceso_resumen: '',
    rne_numero: '',
    rnpa_resumen: '',
    certificaciones_badges: '',
    video_institucional_url: '',
    sitio_web_instagram: '',
    anos_trayectoria: ''
  });
  const [vidMediaCat, setVidMediaCat] = useState('FOTO_PLANTA_PRODUCTOR');
  const [vidMediaFile, setVidMediaFile] = useState(null);
  const [facturasPorOrden, setFacturasPorOrden] = useState({});

  const cargar = async () => {
    try {
      setLoading(true);
      setErrorMsg('');
      const res = await fetchPoolPublic(`/productor/${encodeURIComponent(token)}`);
      const d = res.data || {};
      setPortal(d);
      const vp = d.vidriera || d.productor || {};
      setVidForm({
        descripcion_institucional: vp.descripcion_institucional || '',
        planta_proceso_resumen: vp.planta_proceso_resumen || '',
        rne_numero: vp.rne_numero || '',
        rnpa_resumen: vp.rnpa_resumen || '',
        certificaciones_badges: Array.isArray(vp.certificaciones_badges) ? vp.certificaciones_badges.join(', ') : '',
        video_institucional_url: vp.video_institucional_url || '',
        sitio_web_instagram: vp.sitio_web_instagram || '',
        anos_trayectoria: vp.anos_trayectoria ? String(vp.anos_trayectoria) : ''
      });
      const viajes = d.viajes || [];
      if (viajes.length > 0) {
        const focusId = d.focus_campana_id || viajes[0].id;
        setSelectedViajeId((prev) => {
          if (prev && viajes.some(v => Number(v.id) === Number(prev))) return prev;
          return focusId;
        });
        if (!tabInicializada) {
          const vFocus = viajes.find(v => Number(v.id) === Number(focusId)) || viajes[0];
          const pendP = Number(vFocus?.pagos_por_validar || 0);
          setActiveTab(pendP > 0 ? 'pagos' : 'viaje');
          setTabInicializada(true);
        }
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
      const r = await fetchPoolPublic(`/productor/${encodeURIComponent(token)}/ficha`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          accion: 'CREAR_VIAJE',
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
      const ids = wizTranspSeleccionados.length > 0
        ? wizTranspSeleccionados.map(id => ({ transportista_id: Number(id) }))
        : (wizForm.transportista_id ? [{ transportista_id: Number(wizForm.transportista_id) }] : [{ nombre_transporte: wizForm.nombre_transporte || 'Transporte' }]);
      const compRes = await fetchPoolPublic(`/productor/${encodeURIComponent(token)}/ficha`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          accion: 'ABRIR_COMPULSA_FLETE',
          campana_id: draftCampId,
          modo_contratacion_logistica: wizModoLog
        })
      });
      const compId = compRes.data?.compulsa?.id;
      const invRes = await fetchPoolPublic(`/productor/${encodeURIComponent(token)}/ficha`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          accion: 'INVITAR_TRANSPORTES_COMPULSA',
          compulsa_id: compId,
          transportistas: ids,
          tramo_cotizado: 'RUTA_COMPLETA'
        })
      });
      const invs = invRes.data?.invitaciones || [];
      setWizCompulsaLinks(invs);
      setFleteSolicitadoLink(invs[0]?.acceso_transporte?.url_portal || '');
      await cargar();
    } catch (err) {
      Swal.fire('Error', err.message, 'error');
    } finally {
      setSaving(false);
    }
  };

  const declararEntregaPropiaLote = async (campIdTarget) => {
    try {
      setSaving(true);
      await fetchPoolPublic(`/productor/${encodeURIComponent(token)}/ficha`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          accion: 'ADJUDICAR_COMPULSA_FLETE',
          campana_id: campIdTarget,
          tipo_adjudicacion: 'ASUMIDA_POR_PRODUCTOR',
          flete_incluido_neto: 0,
          nombre_transporte: wizForm.nombre_transporte || 'Entrega propia del productor'
        })
      });
      setWizForm(p => ({ ...p, flete_total_neto: '0' }));
      await cargar();
      if (wizardOpen) setWizStep(3);
      Swal.fire({ icon: 'success', title: 'Entrega propia registrada', text: 'Puesto en Depósito LAMDA La Plata.', timer: 1800, showConfirmButton: false });
    } catch (err) {
      Swal.fire('Error', err.message, 'error');
    } finally {
      setSaving(false);
    }
  };

  const elegirOfertaCompulsaProductor = async (compId, opcion) => {
    try {
      setSaving(true);
      await fetchPoolPublic(`/productor/${encodeURIComponent(token)}/ficha`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          accion: 'ADJUDICAR_COMPULSA_FLETE',
          compulsa_id: compId,
          tipo_adjudicacion: opcion.tipo,
          cotizacion_tramo1_id: opcion.cotizacion_tramo1_id,
          cotizacion_tramo2_id: opcion.cotizacion_tramo2_id
        })
      });
      await cargar();
      Swal.fire({ icon: 'success', title: 'Transporte adjudicado', text: opcion.label, timer: 2000, showConfirmButton: false });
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
        fd.append('campana_id', String(draftCampId));
        await fetchPoolPublic(`/productor/${encodeURIComponent(token)}/fotos`, {
          method: 'POST',
          body: fd
        });
      }

      await fetchPoolPublic(`/productor/${encodeURIComponent(token)}/ficha`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          accion: 'PUBLICAR_VIAJE',
          campana_id: draftCampId,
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
      Swal.fire({ icon: 'success', title: '¡Envío publicado!', text: 'Los compradores ya ven tus 3 precios y fechas.', timer: 2500, showConfirmButton: false });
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
      await fetchPoolPublic(`/productor/${encodeURIComponent(token)}/ordenes/${hito.orden_id}/validar-pago`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ accion, hito_id: hito.id, motivo, factura_productor_nro: facturaNro })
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
      if (file) {
        const fd = new FormData();
        fd.append('campana_id', String(viajeActivo.id));
        fd.append('consulta_id', String(consultaId));
        fd.append('texto_respuesta', texto);
        fd.append('archivo', file);
        await fetchPoolPublic(`/productor/${encodeURIComponent(token)}/fotos`, {
          method: 'POST',
          body: fd
        });
      } else {
        await fetchPoolPublic(`/productor/${encodeURIComponent(token)}/ficha`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            accion: 'RESPONDER_CONSULTA',
            campana_id: viajeActivo.id,
            consulta_id: consultaId,
            texto_respuesta: texto
          })
        });
      }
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
      await fetchPoolPublic(`/productor/${encodeURIComponent(token)}/ficha`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          accion: 'FIJAR_CONSULTA',
          campana_id: viajeActivo.id,
          consulta_id: q.id,
          fijada: !q.fijada
        })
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
      await fetchPoolPublic(`/productor/${encodeURIComponent(token)}/ficha`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          accion: 'AMPLIAR_CUPO',
          campana_id: viajeActivo.id,
          cantidad_cajas_adicionales: Number(r.value),
          descripcion_tramo: 'Cupo adicional acoplado al viaje'
        })
      });
      await cargar();
      Swal.fire('¡Cupo ampliado!', `Se sumaron ${r.value} caja(s) al viaje.`, 'success');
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
      fd.append('campana_id', String(viajeActivo.id));
      await fetchPoolPublic(`/productor/${encodeURIComponent(token)}/fotos`, {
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
      await fetchPoolPublic(`/productor/${encodeURIComponent(token)}/entregar-transporte`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          campana_id: viajeActivo.id,
          cajas_declaradas: viajeActivo.cupo_maximo_cajas || viajeActivo.cajas_reservadas_activas
        })
      });
      await cargar();
      Swal.fire('Despacho registrado', 'Se notificó que la carga fue entregada al transporte.', 'success');
    } catch (err) {
      Swal.fire('Error', err.message, 'error');
    } finally {
      setSaving(false);
    }
  };

  // --- OLA 1: VIDRIERA, CONFORMIDAD LOTE, PLANILLA PRE-AUDITADA ---
  const guardarVidriera = async (e) => {
    e.preventDefault();
    try {
      setSaving(true);
      await fetchPoolPublic(`/productor/${encodeURIComponent(token)}/ficha`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          accion: 'ACTUALIZAR_VIDRIERA',
          ...vidForm,
          anos_trayectoria: vidForm.anos_trayectoria ? Number(vidForm.anos_trayectoria) : null
        })
      });
      await cargar();
      Swal.fire({ icon: 'success', title: 'Vidriera guardada', timer: 1800, showConfirmButton: false });
    } catch (err) {
      Swal.fire('Error guardando vidriera', err.message, 'error');
    } finally {
      setSaving(false);
    }
  };

  const subirMediaVidriera = async () => {
    if (!vidMediaFile) return;
    try {
      setSaving(true);
      const fd = new FormData();
      fd.append('archivo', vidMediaFile);
      fd.append('categoria', vidMediaCat);
      fd.append('es_vidriera_productor', '1');
      await fetchPoolPublic(`/productor/${encodeURIComponent(token)}/fotos`, {
        method: 'POST',
        body: fd
      });
      setVidMediaFile(null);
      await cargar();
      Swal.fire({ icon: 'success', title: 'Archivo institucional subido', timer: 1600, showConfirmButton: false });
    } catch (err) {
      Swal.fire('Error subiendo archivo', err.message, 'error');
    } finally {
      setSaving(false);
    }
  };

  const confirmarConformidadLote = async () => {
    if (!viajeActivo) return;
    try {
      setSaving(true);
      await fetchPoolPublic(`/productor/${encodeURIComponent(token)}/ficha`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ accion: 'CONFORMIDAD_LOTE', campana_id: viajeActivo.id })
      });
      await cargar();
      Swal.fire({ icon: 'success', title: 'Conformidad registrada', text: 'LAMDA recibió tu validación del lote publicado.', timer: 2000, showConfirmButton: false });
    } catch (err) {
      Swal.fire('Error', err.message, 'error');
    } finally {
      setSaving(false);
    }
  };

  const aprobarPlanillaEnUnClic = async () => {
    if (!viajeActivo) return;
    try {
      setSaving(true);
      const r = await fetchPoolPublic(`/productor/${encodeURIComponent(token)}/ficha`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          accion: 'CONFORMIDAD_PLANILLA_PAGOS',
          campana_id: viajeActivo.id,
          facturas_por_orden: facturasPorOrden
        })
      });
      await cargar();
      Swal.fire('Planilla confirmada', `Se acreditaron ${r.data?.hitos_acreditados || 0} pago(s) pre-auditados por LAMDA y se guardaron tus facturas.`, 'success');
    } catch (err) {
      Swal.fire('Error', err.message, 'error');
    } finally {
      setSaving(false);
    }
  };

  if (loading && !portal) {
    return (
      <div className="pmprod-page" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
        <Loader2 className="spinner" size={32} style={{ color: '#047857' }} />
      </div>
    );
  }

  if (errorMsg) {
    return (
      <div className="pmprod-page" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
        <div className="pmprod-card" style={{ maxWidth: '420px', width: '100%', textAlign: 'center', borderColor: '#fecdd3' }}>
          <XCircle size={36} style={{ margin: '0 auto', color: '#e11d48' }} />
          <div style={{ fontWeight: 800, fontSize: '1.05rem' }}>Portal de Productor</div>
          <div style={{ fontSize: '0.86rem', color: '#475569' }}>{errorMsg}</div>
        </div>
      </div>
    );
  }

  const nivelEs2 = prod.nivel_confianza_cobro === 'NIVEL_2_INMEDIATO';
  const hitosPorValidar = (viajeActivo?.hitos_pago || []).filter(h => ['COMPROBANTE_SUBIDO', 'PREAUDITADO_LAMDA', 'EXIGIBLE', 'RECHAZADO'].includes(h.estado));
  const hitosPreauditados = (viajeActivo?.hitos_pago || []).filter(h => h.estado === 'PREAUDITADO_LAMDA');
  const hitosAcreditados = (viajeActivo?.hitos_pago || []).filter(h => ['ACREDITADO', 'CTA_CTE_AUTORIZADA'].includes(h.estado));
  const consultasViaje = viajeActivo?.consultas || [];
  const pendientesConsultas = consultasViaje.filter(q => !q.respondida_at).length;
  const pagosPendVal = hitosPorValidar.filter(h => ['COMPROBANTE_SUBIDO', 'PREAUDITADO_LAMDA'].includes(h.estado)).length;
  const despachoAutorizado = Boolean(viajeActivo?.despacho_garantizado_autorizado_at || viajeActivo?.estado === 'DESPACHO_GARANTIZADO_AUTORIZADO');
  const vidrieraMedia = portal?.vidriera_media || [];

  return (
    <div className="pmprod-page">
      <div className="pmprod-container">
        {/* Encabezado austero: Acuerdo y Vidriera bajo demanda */}
        <header className="pmprod-header">
          <div className="pmprod-brand-wrap">
            <div className="pmprod-icon-box">
              <Factory size={20} />
            </div>
            <div>
              <div className="pmprod-brand-title">{prod.nombre_marca || prod.razon_social}</div>
              <div className="pmprod-meta-pills">
                <button
                  type="button"
                  onClick={() => setVerAcuerdo(v => !v)}
                  className="pmprod-pill"
                  style={{ border: '1px solid #cbd5e1', cursor: 'pointer', fontFamily: 'inherit' }}
                >
                  <ShieldCheck size={12} style={{ color: '#047857' }} /> ⓘ Acuerdo
                </button>
              </div>
            </div>
          </div>

          <div style={{ display: 'flex', gap: '0.45rem', flexWrap: 'wrap', alignItems: 'center' }}>
            <button
              type="button"
              onClick={() => setActiveTab(activeTab === 'vidriera' && viajeActivo ? 'viaje' : 'vidriera')}
              className={`pmprod-btn ${activeTab === 'vidriera' ? 'pmprod-btn-dark' : ''}`}
            >
              🏛️ Mi Vidriera
            </button>
            {prod.puede_publicar_autonomo !== false && (
              <button type="button" onClick={() => abrirWizardNuevo(null)} className="pmprod-btn pmprod-btn-primary">
                <Plus size={16} /> Publicar envío
              </button>
            )}
          </div>
        </header>

        {verAcuerdo && (
          <div className="pmprod-card" style={{ background: '#f8fafc', borderColor: '#cbd5e1', fontSize: '0.8rem', color: '#334155', gap: '0.35rem' }}>
            <div style={{ fontWeight: 800, color: '#0f172a' }}>Acuerdo Marco · {prod.razon_social || prod.nombre_marca}</div>
            <div>
              Esquema de cobro: <strong>{nivelEs2 ? 'Nivel 2 · Cobro inmediato' : 'Nivel 1 · Contra guía de carga'}</strong> · Comisión LAMDA: <strong>{Number(prod.comision_default_porcentaje || 8)}%</strong>
            </div>
            <div style={{ color: '#64748b' }}>
              Seña sugerida: {Number(prod.porcentaje_sena_default || 50)}% · CBU/Alias: {prod.alias_bancario || prod.cbu || 'Pendiente'}
            </div>
          </div>
        )}

        {/* Selector de viajes del productor */}
        {viajes.length > 0 && (
          <div className="pmprod-trips-strip">
            {viajes.map((v) => {
              const active = Number(v.id) === Number(viajeActivo?.id);
              const badgePend = Number(v.pagos_por_validar || 0) + Number(v.consultas_sin_responder || 0);
              return (
                <button
                  key={v.id}
                  type="button"
                  onClick={() => setSelectedViajeId(v.id)}
                  className={`pmprod-trip-chip ${active ? 'is-active' : ''}`}
                >
                  <div className="pmprod-trip-chip-title">
                    <span>{v.producto_nombre}</span>
                    {badgePend > 0 && (
                      <span style={{ padding: '1px 6px', borderRadius: '999px', fontSize: '0.68rem', fontWeight: 900, background: '#fbbf24', color: '#0f172a' }}>
                        {badgePend}
                      </span>
                    )}
                  </div>
                  <div className="pmprod-trip-chip-sub">
                    {v.codigo} · Llega {fmtFechaCorta(v.fecha_llegada_estimada || v.fecha_corte_efectiva)} · {v.cajas_reservadas_activas}/{v.cupo_maximo_cajas || '-'} cj
                  </div>
                </button>
              );
            })}
          </div>
        )}

        {!viajeActivo && (
          <div className="pmprod-card" style={{ textAlign: 'center', padding: '2rem 1rem' }}>
            <Package size={36} style={{ margin: '0 auto', color: '#94a3b8' }} />
            <div style={{ fontWeight: 800 }}>Todavía no tenés envíos publicados</div>
            <div style={{ fontSize: '0.84rem', color: '#64748b' }}>Publicá tu próximo despacho a La Plata en 3 pasos simples.</div>
            <div>
              <button type="button" onClick={() => abrirWizardNuevo(null)} className="pmprod-btn pmprod-btn-primary">
                + Publicar primer envío
              </button>
            </div>
          </div>
        )}

        {viajeActivo && !viajeActivo.snapshot_congelado_at && (
          <div className="pmprod-card" style={{ background: '#fffbeb', borderColor: '#fde68a', flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap' }}>
            <div>
              <div style={{ fontSize: '0.88rem', fontWeight: 800, color: '#78350f' }}>Este envío está en borrador / previa de flete</div>
              <div style={{ fontSize: '0.78rem', color: '#92400e' }}>Completá el flete y los 3 precios para publicarlo en la cartelera.</div>
            </div>
            <button type="button" onClick={() => abrirWizardNuevo(viajeActivo)} className="pmprod-btn pmprod-btn-dark">
              Continuar publicación →
            </button>
          </div>
        )}

        {viajeActivo && (
          <div className={`pmprod-semaforo-bar ${despachoAutorizado ? 'is-ok' : ''}`}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
              <strong>
                {despachoAutorizado
                  ? '🟢 LUZ VERDE · Despacho Garantizado Autorizado'
                  : `🟡 NO DESPACHAR AÚN · Cupo ${viajeActivo.cajas_reservadas_activas || 0}/${viajeActivo.cupo_minimo_cajas || viajeActivo.cupo_maximo_cajas || '-'} cj`}
              </strong>
              <button
                type="button"
                onClick={() => setVerDetalleSemaforo(v => !v)}
                style={{ background: 'none', border: 'none', color: 'inherit', textDecoration: 'underline', fontWeight: 700, fontSize: '0.75rem', cursor: 'pointer', padding: 0 }}
              >
                {verDetalleSemaforo ? '▴ Ocultar' : '▾ Ver detalle'}
              </button>
            </div>
            {!viajeActivo.conformidad_lote_productor_at ? (
              <button type="button" disabled={saving} onClick={confirmarConformidadLote} className="pmprod-btn pmprod-btn-primary" style={{ padding: '0.38rem 0.7rem', fontSize: '0.76rem' }}>
                <CheckCircle2 size={13} /> Confirmar lote
              </button>
            ) : (
              <span className="pmprod-pill" style={{ background: '#d1fae5', color: '#065f46' }}>
                ✓ Lote OK ({fmtFechaCorta(viajeActivo.conformidad_lote_productor_at)})
              </span>
            )}
            {verDetalleSemaforo && (
              <div style={{ width: '100%', fontSize: '0.76rem', borderTop: '1px solid rgba(15,23,42,0.08)', paddingTop: '0.4rem' }}>
                {despachoAutorizado
                  ? '100% de señas auditadas y cubiertas por LAMDA. Ya podés coordinar el retiro y cargar la guía/remito.'
                  : 'LAMDA te habilitará la Luz Verde apenas se complete el cupo y se concilie el 100% de las señas.'}
              </div>
            )}
          </div>
        )}

        {(viajeActivo || true) && (
          <>
            {viajeActivo && (
              <nav className="pmprod-tabs">
                <button type="button" onClick={() => setActiveTab('viaje')} className={`pmprod-tab ${activeTab === 'viaje' ? 'is-active' : ''}`}>
                  <Truck size={14} style={{ flexShrink: 0 }} /> <span>1. Mi Lote<span className="pmprod-tab-ext"> (Pallet)</span></span>
                </button>
                <button type="button" onClick={() => setActiveTab('pagos')} className={`pmprod-tab ${activeTab === 'pagos' ? 'is-active' : ''}`}>
                  <Wallet size={14} style={{ flexShrink: 0 }} /> <span>2. Cobros<span className="pmprod-tab-ext"> y Facturas</span></span>
                  {pagosPendVal > 0 && (
                    <span style={{ padding: '1px 5px', borderRadius: '999px', background: '#fbbf24', color: '#0f172a', fontSize: '0.65rem', fontWeight: 900, flexShrink: 0 }}>{pagosPendVal}</span>
                  )}
                </button>
                <button type="button" onClick={() => setActiveTab('consultas')} className={`pmprod-tab ${activeTab === 'consultas' ? 'is-active' : ''}`}>
                  <MessageSquare size={14} style={{ flexShrink: 0 }} /> <span>3. Consultas</span>
                  {pendientesConsultas > 0 && (
                    <span style={{ padding: '1px 5px', borderRadius: '999px', background: '#fbbf24', color: '#0f172a', fontSize: '0.65rem', fontWeight: 900, flexShrink: 0 }}>{pendientesConsultas}</span>
                  )}
                </button>
              </nav>
            )}

            {viajeActivo && activeTab === 'pagos' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
                {hitosPreauditados.length > 0 && (
                  <div className="pmprod-card" style={{ background: '#f5f3ff', borderColor: '#c4b5fd' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem' }}>
                      <div>
                        <div style={{ fontWeight: 800, fontSize: '0.9rem', color: '#4c1d95' }}>
                          Planilla Pre-Auditada por LAMDA ({hitosPreauditados.length} pago{hitosPreauditados.length === 1 ? '' : 's'})
                        </div>
                        <div style={{ fontSize: '0.76rem', color: '#5b21b6' }}>
                          LAMDA ya controló montos, CUIT y comprobantes. Podés imputar el N° de factura y aprobar todo en 1 clic.
                        </div>
                      </div>
                      <button type="button" disabled={saving} onClick={aprobarPlanillaEnUnClic} className="pmprod-btn pmprod-btn-primary">
                        <CheckCircle2 size={14} /> Aprobar planilla completa en 1 clic
                      </button>
                    </div>
                  </div>
                )}

                {hitosPorValidar.length === 0 && hitosAcreditados.length === 0 && (
                  <div className="pmprod-card" style={{ textAlign: 'center', color: '#64748b', fontSize: '0.86rem' }}>
                    Todavía no hay comprobantes o reservas pendientes de acreditar en este viaje.
                  </div>
                )}

                {hitosPorValidar.map((h) => {
                  const rz = String(h.comprador_razon_social || '').trim();
                  const nf = String(h.comprador_nombre_fantasia || '').trim();
                  const nombreFiscal = rz && nf && rz.toLowerCase() !== nf.toLowerCase() ? `${rz} (${nf})` : (rz || nf || 'Comprador B2B');
                  const isOpen = expandedHitoId === h.id;
                  return (
                    <div key={h.id} className="pmprod-order-row">
                      <button
                        type="button"
                        onClick={() => setExpandedHitoId(prev => prev === h.id ? null : h.id)}
                        className="pmprod-order-row-head"
                      >
                        <div style={{ minWidth: 0, flex: 1 }}>
                          <div style={{ fontWeight: 800, fontSize: '0.84rem', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            {nombreFiscal}
                          </div>
                          <div style={{ fontSize: '0.72rem', color: '#64748b' }}>
                            CUIT {h.comprador_cuit || '-'} · {h.cantidad_cajas} cj · {h.tipo_hito}
                          </div>
                        </div>
                        <div style={{ textAlign: 'right', flexShrink: 0, display: 'flex', alignItems: 'center', gap: '0.45rem' }}>
                          <div>
                            <div style={{ fontWeight: 900, fontSize: '0.88rem' }}>{formatArs(h.monto_final)}</div>
                            <span
                              className="pmprod-pill"
                              style={{
                                fontSize: '0.64rem',
                                padding: '1px 6px',
                                background: h.estado === 'PREAUDITADO_LAMDA' ? '#ede9fe' : (h.estado === 'COMPROBANTE_SUBIDO' ? '#fef3c7' : '#f1f5f9'),
                                color: h.estado === 'PREAUDITADO_LAMDA' ? '#5b21b6' : (h.estado === 'COMPROBANTE_SUBIDO' ? '#92400e' : '#475569')
                              }}
                            >
                              {h.estado === 'PREAUDITADO_LAMDA' ? '✓ Pre-aud.' : h.estado}
                            </span>
                          </div>
                          <span style={{ fontSize: '0.72rem', color: '#64748b', fontWeight: 700 }}>{isOpen ? '▴' : '▾'}</span>
                        </div>
                      </button>

                      {isOpen && (
                        <div className="pmprod-order-row-body">
                          <div style={{ fontSize: '0.75rem', color: '#475569' }}>
                            Orden <strong>{h.codigo_orden}</strong> · {h.comprador_condicion_iva || 'RI'}
                            {Number(h.monto_facturable_productor_final || 0) > 0 && (
                              <> · Facturable productor: <strong style={{ color: '#0369a1' }}>{formatArs(h.monto_facturable_productor_final)}</strong></>
                            )}
                          </div>
                          {h.comprobante_url && (
                            <div style={{ fontSize: '0.76rem' }}>
                              <a href={`${resolvePoolMediaUrl(h.comprobante_url)}?token=${encodeURIComponent(token)}`} target="_blank" rel="noreferrer" style={{ color: '#0369a1', fontWeight: 700 }}>
                                Ver comprobante adjunto →
                              </a>
                              {h.comprobante_referencia && <span style={{ marginLeft: '8px', color: '#64748b' }}>Ref: {h.comprobante_referencia}</span>}
                            </div>
                          )}
                          <div style={{ display: 'flex', gap: '0.45rem', flexWrap: 'wrap', alignItems: 'center' }}>
                            <input
                              type="text"
                              placeholder="N° factura emitida (opcional)"
                              value={facturasPorOrden[String(h.orden_id)] ?? h.factura_productor_nro ?? ''}
                              onChange={(e) => setFacturasPorOrden(prev => ({ ...prev, [String(h.orden_id)]: e.target.value }))}
                              className="pmprod-input"
                              style={{ maxWidth: '210px', padding: '0.4rem 0.6rem', fontSize: '0.78rem' }}
                            />
                            <button type="button" disabled={saving} onClick={() => validarHito(h, 'LIBERAR_PAGO')} className="pmprod-btn pmprod-btn-primary" style={{ flex: 1 }}>
                              <CheckCircle2 size={14} /> Acreditar
                            </button>
                            <button type="button" disabled={saving} onClick={() => validarHito(h, 'LIBERAR_CTA_CTE')} className="pmprod-btn">
                              Cta. Cte.
                            </button>
                            <button type="button" disabled={saving} onClick={() => validarHito(h, 'RECHAZAR')} className="pmprod-btn pmprod-btn-danger">
                              Observar
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}

                {hitosAcreditados.length > 0 && (
                  <div className="pmprod-card">
                    <div style={{ fontSize: '0.74rem', fontWeight: 800, color: '#64748b', textTransform: 'uppercase' }}>
                      Pagos acreditados ({hitosAcreditados.length})
                    </div>
                    {hitosAcreditados.map((h) => {
                      const rz = String(h.comprador_razon_social || '').trim();
                      const nf = String(h.comprador_nombre_fantasia || '').trim();
                      const label = rz && nf && rz.toLowerCase() !== nf.toLowerCase() ? `${rz} (${nf})` : (rz || nf || 'Comprador B2B');
                      return (
                        <div key={h.id} style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.8rem', paddingTop: '6px', borderTop: '1px solid #f1f5f9', gap: '0.5rem' }}>
                          <span><strong>{label}</strong> · CUIT {h.comprador_cuit || '-'} · {h.tipo_hito} ({h.cantidad_cajas} cj){h.factura_productor_nro ? ` · FC ${h.factura_productor_nro}` : ''}</span>
                          <span style={{ fontWeight: 800, color: '#047857', whiteSpace: 'nowrap' }}>{formatArs(h.monto_final)} ✓</span>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            {activeTab === 'consultas' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
                {consultasViaje.length === 0 && (
                  <div className="pmprod-card" style={{ textAlign: 'center', color: '#64748b', fontSize: '0.86rem' }}>
                    Todavía no hay preguntas en este viaje.
                  </div>
                )}

                {consultasViaje.map((q) => (
                  <div key={q.id} className="pmprod-card">
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '0.5rem' }}>
                      <div>
                        <div style={{ fontSize: '0.72rem', fontWeight: 700, color: '#64748b', display: 'flex', gap: '6px', alignItems: 'center' }}>
                          <span>{q.autor_publico_alias}</span>
                          {q.fijada && <span className="pmprod-pill" style={{ background: '#fef3c7', color: '#92400e' }}>Fijada arriba</span>}
                        </div>
                        <div style={{ fontSize: '0.9rem', fontWeight: 700, marginTop: '3px' }}>{q.pregunta_texto}</div>
                      </div>
                      <button type="button" onClick={() => toggleFijarConsulta(q)} className="pmprod-btn" style={{ padding: '0.35rem 0.65rem', fontSize: '0.75rem' }}>
                        <Pin size={12} /> {q.fijada ? 'Desfijar' : 'Fijar'}
                      </button>
                    </div>

                    {(q.respuestas || []).map((r) => (
                      <div key={r.id} style={{ background: '#ecfdf5', border: '1px solid #a7f3d0', borderRadius: '10px', padding: '0.65rem 0.8rem', display: 'flex', flexDirection: 'column', gap: '0.4rem' }}>
                        <div style={{ fontSize: '0.74rem', fontWeight: 800, color: '#065f46' }}>{r.autor_label}</div>
                        {r.texto_respuesta && <div style={{ fontSize: '0.82rem', color: '#1e293b', whiteSpace: 'pre-line' }}>{r.texto_respuesta}</div>}
                        {(r.media || []).map((m) => (
                          <div key={m.archivo_uid}>
                            {m.mime_type?.startsWith('video/') ? (
                              <video controls preload="metadata" style={{ width: '100%', maxHeight: '200px', borderRadius: '8px' }} src={resolvePoolMediaUrl(m.url_publica)} />
                            ) : m.mime_type?.startsWith('audio/') ? (
                              <audio controls style={{ width: '100%' }} src={resolvePoolMediaUrl(m.url_publica)} />
                            ) : (
                              <img src={resolvePoolMediaUrl(m.url_publica)} alt="" style={{ width: '100%', maxHeight: '160px', objectFit: 'cover', borderRadius: '8px' }} />
                            )}
                          </div>
                        ))}
                      </div>
                    ))}

                    <textarea
                      rows={2}
                      value={replyDrafts[q.id] || ''}
                      onChange={(e) => setReplyDrafts(prev => ({ ...prev, [q.id]: e.target.value }))}
                      placeholder="Respondé con claridad para todos los compradores..."
                      className="pmprod-textarea"
                    />
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.45rem' }}>
                      <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap', alignItems: 'center' }}>
                        <label className="pmprod-btn" style={{ padding: '0.4rem 0.65rem', fontSize: '0.76rem' }}>
                          <Upload size={13} /> Foto / Video / Audio
                          <input type="file" accept="image/*,video/*,audio/*" style={{ display: 'none' }} onChange={(e) => setReplyFiles(prev => ({ ...prev, [q.id]: e.target.files?.[0] || null }))} />
                        </label>
                        <button
                          type="button"
                          onClick={() => toggleGrabacionAudio(q.id)}
                          className={`pmprod-btn ${recordingForId === q.id ? 'pmprod-btn-danger' : ''}`}
                          style={{ padding: '0.4rem 0.65rem', fontSize: '0.76rem' }}
                        >
                          {recordingForId === q.id ? <><Square size={12} /> Detener</> : <><Mic size={12} /> Grabar audio</>}
                        </button>
                        {replyFiles[q.id] && <span style={{ fontSize: '0.74rem', color: '#047857', fontWeight: 700 }}>{replyFiles[q.id].name}</span>}
                      </div>
                      <button
                        type="button"
                        disabled={saving || (!replyDrafts[q.id] && !replyFiles[q.id])}
                        onClick={() => responderConsulta(q.id)}
                        className="pmprod-btn pmprod-btn-primary"
                      >
                        Responder
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}

            {activeTab === 'viaje' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
                <div className="pmprod-card">
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '0.5rem', flexWrap: 'wrap' }}>
                    <div>
                      <div style={{ fontWeight: 800, fontSize: '0.96rem' }}>{viajeActivo.producto_nombre}</div>
                      <div style={{ fontSize: '0.78rem', color: '#64748b', marginTop: '2px' }}>
                        Salida: <strong>{fmtFechaCorta(viajeActivo.fecha_salida_comprometida)}</strong> · Arribo est.: <strong>{fmtFechaCorta(viajeActivo.fecha_llegada_estimada)}</strong>
                      </div>
                    </div>
                    <span className="pmprod-pill">{viajeActivo.estado}</span>
                  </div>

                  <div className="pmprod-kpis">
                    <div>
                      <div style={{ fontSize: '0.72rem', color: '#64748b' }}>Vendidas</div>
                      <div style={{ fontWeight: 900, fontSize: '1rem' }}>{viajeActivo.cajas_reservadas_activas} cj</div>
                    </div>
                    <div>
                      <div style={{ fontSize: '0.72rem', color: '#64748b' }}>Cupo viaje</div>
                      <div style={{ fontWeight: 900, fontSize: '1rem' }}>{viajeActivo.cupo_maximo_cajas || '-'} cj</div>
                    </div>
                    <div>
                      <div style={{ fontSize: '0.72rem', color: '#64748b' }}>Anticipado neto</div>
                      <div style={{ fontWeight: 900, fontSize: '1rem', color: '#047857' }}>{formatArs(viajeActivo.precio_prod_anticipado_neto || viajeActivo.precio_productor_neto_caja)}</div>
                    </div>
                  </div>

                  <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                    <button type="button" disabled={saving} onClick={ampliarCupoViaje} className="pmprod-btn pmprod-btn-dark">
                      <Plus size={14} /> Sumar cupo / 2do pallet
                    </button>
                    {viajeActivo.envio_troncal && viajeActivo.envio_troncal.estado === 'PENDIENTE_RETIRO' && (
                      <button type="button" disabled={saving} onClick={entregarATransporte} className="pmprod-btn pmprod-btn-primary">
                        <Truck size={14} /> Confirmar entrega al transporte
                      </button>
                    )}
                  </div>
                </div>

                <PoolMapaPalletSelector
                  variant="executive"
                  campana={viajeActivo}
                  ordenesViaje={viajeActivo.ordenes || []}
                />

                {/* Bloque colapsable Directo al Hueso: Logística y Compulsa de Transporte */}
                <div className="pmprod-card" style={{ padding: '0.7rem 0.85rem', gap: '0.5rem' }}>
                  <button
                    type="button"
                    onClick={() => setVerCompulsaLote(v => !v)}
                    style={{ width: '100%', background: 'none', border: 'none', padding: 0, display: 'flex', justifyContent: 'space-between', alignItems: 'center', cursor: 'pointer', textAlign: 'left', fontFamily: 'inherit', color: '#0f172a' }}
                  >
                    <div style={{ fontSize: '0.8rem', fontWeight: 800 }}>
                      🚛 Logística:{' '}
                      <span style={{ fontWeight: 600, color: '#475569' }}>
                        {viajeActivo.compulsa_flete?.compulsa?.estado === 'ADJUDICADA'
                          ? `Adjudicado (${formatArs(Number(viajeActivo.flete_multitramo_neto_total || 0))} neto)`
                          : viajeActivo.compulsa_flete?.resumen_estados?.cotizadas > 0
                            ? `Compulsa · ${viajeActivo.compulsa_flete.resumen_estados.cotizadas} oferta(s)`
                            : (viajeActivo.flete_tramos?.length > 0 ? `${viajeActivo.flete_tramos.length} tramo(s)` : 'A definir')}
                      </span>
                    </div>
                    <span style={{ fontSize: '0.74rem', color: '#64748b', fontWeight: 700 }}>{verCompulsaLote ? '▴' : '▾ Ver'}</span>
                  </button>
                  {verCompulsaLote && (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem', borderTop: '1px solid #e2e8f0', paddingTop: '0.5rem', fontSize: '0.78rem' }}>
                      {(viajeActivo.flete_tramos || []).map((t) => (
                        <div key={t.id} style={{ background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: '8px', padding: '0.45rem 0.6rem', display: 'flex', justifyContent: 'space-between', gap: '0.4rem', flexWrap: 'wrap' }}>
                          <div>
                            <strong>{t.nombre_transporte}</strong>
                            <div style={{ fontSize: '0.71rem', color: '#64748b' }}>{t.origen_texto} → {t.destino_texto}</div>
                          </div>
                          <div style={{ fontWeight: 800, color: '#0369a1' }}>{formatArs(Number(t.monto_neto || 0) + Number(t.seguro_valor_declarado_neto || 0))} neto</div>
                        </div>
                      ))}
                      {(viajeActivo.compulsa_flete?.opciones_comparadas || []).length > 0 && !viajeActivo.snapshot_congelado_at && (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.4rem' }}>
                          <div style={{ fontSize: '0.72rem', fontWeight: 800, color: '#334155' }}>Comparativa de ofertas recibidas:</div>
                          {viajeActivo.compulsa_flete.opciones_comparadas.map((op) => (
                            <div key={op.id_opcion} style={{ border: op.es_adjudicada ? '2px solid #059669' : '1px solid #cbd5e1', borderRadius: '8px', padding: '0.5rem', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
                              <div style={{ minWidth: 0 }}>
                                <div style={{ fontWeight: 800 }}>{op.label}</div>
                                <div style={{ fontSize: '0.71rem', color: '#64748b' }}>⭐ {op.score_confiabilidad}/100 · {op.plazo_total_dias || '-'}d · {formatArs(op.costo_neto_por_caja)}/cj neto</div>
                                {(op.alertas || []).map((al, idx) => (
                                  <div key={idx} style={{ fontSize: '0.7rem', color: al.nivel === 'danger' ? '#be123c' : '#92400e' }}>• {al.texto}</div>
                                ))}
                              </div>
                              {!op.es_adjudicada && (
                                <button type="button" disabled={saving} onClick={() => elegirOfertaCompulsaProductor(viajeActivo.compulsa_flete.compulsa.id, op)} className="pmprod-btn pmprod-btn-primary" style={{ padding: '0.35rem 0.65rem', fontSize: '0.74rem' }}>
                                  Elegir
                                </button>
                              )}
                            </div>
                          ))}
                        </div>
                      )}
                      {!viajeActivo.snapshot_congelado_at && !viajeActivo.compulsa_flete && (
                        <button type="button" disabled={saving} onClick={() => abrirWizardNuevo(viajeActivo)} className="pmprod-btn" style={{ alignSelf: 'flex-start', fontSize: '0.75rem' }}>
                          ⚖️ Abrir compulsa o cargar entrega propia
                        </button>
                      )}
                    </div>
                  )}
                </div>

                <div className="pmprod-card">
                  <div style={{ fontSize: '0.74rem', fontWeight: 800, color: '#475569', textTransform: 'uppercase' }}>
                    Fotos, videos y audios del envío ({(viajeActivo.archivos || []).length})
                  </div>
                  <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', alignItems: 'center' }}>
                    <select value={viajeMediaCat} onChange={(e) => setViajeMediaCat(e.target.value)} className="pmprod-select" style={{ width: 'auto' }}>
                      <option value="FOTO_LOTE">Foto del lote</option>
                      <option value="VIDEO_PRODUCTO">Video producto</option>
                      <option value="VIDEO_PLANTA">Video de planta</option>
                      <option value="AUDIO_PRODUCTOR">Audio explicación</option>
                      <option value="CERTIFICADO_LOTE">Certificado PDF</option>
                    </select>
                    <input type="file" accept="image/*,video/*,audio/*,application/pdf" onChange={(e) => setViajeMediaFile(e.target.files?.[0] || null)} style={{ fontSize: '0.78rem', flex: 1 }} />
                    <button type="button" disabled={saving || !viajeMediaFile} onClick={subirMediaViaje} className="pmprod-btn pmprod-btn-primary">
                      Subir
                    </button>
                  </div>
                </div>
              </div>
            )}

            {(activeTab === 'vidriera' || !viajeActivo) && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
                <form onSubmit={guardarVidriera} className="pmprod-card" style={{ display: 'flex', flexDirection: 'column', gap: '0.65rem' }}>
                  <div style={{ fontWeight: 800, fontSize: '0.96rem' }}>🏛️ Mi Vidriera Institucional</div>
                  <div style={{ fontSize: '0.78rem', color: '#64748b' }}>
                    Esta información queda guardada para todos tus envíos en el Pool Mayorista (planta, proceso, RNE/RNPA y sellos).
                  </div>
                  <label style={{ fontSize: '0.74rem', fontWeight: 700 }}>Presentación de tu establecimiento
                    <textarea rows={3} value={vidForm.descripcion_institucional} onChange={(e) => setVidForm(p => ({ ...p, descripcion_institucional: e.target.value }))} className="pmprod-textarea" placeholder="Historia, origen, trayectoria..." />
                  </label>
                  <label style={{ fontSize: '0.74rem', fontWeight: 700 }}>Planta, maquinaria y proceso
                    <textarea rows={2} value={vidForm.planta_proceso_resumen} onChange={(e) => setVidForm(p => ({ ...p, planta_proceso_resumen: e.target.value }))} className="pmprod-textarea" placeholder="Secado, partido, selección, vacío..." />
                  </label>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: '0.45rem' }}>
                    <label style={{ fontSize: '0.72rem', fontWeight: 700 }}>RNE N°
                      <input value={vidForm.rne_numero} onChange={(e) => setVidForm(p => ({ ...p, rne_numero: e.target.value }))} className="pmprod-input" />
                    </label>
                    <label style={{ fontSize: '0.72rem', fontWeight: 700 }}>RNPA
                      <input value={vidForm.rnpa_resumen} onChange={(e) => setVidForm(p => ({ ...p, rnpa_resumen: e.target.value }))} className="pmprod-input" />
                    </label>
                    <label style={{ fontSize: '0.72rem', fontWeight: 700 }}>Años trayect.
                      <input type="number" min="0" value={vidForm.anos_trayectoria} onChange={(e) => setVidForm(p => ({ ...p, anos_trayectoria: e.target.value }))} className="pmprod-input" />
                    </label>
                  </div>
                  <label style={{ fontSize: '0.74rem', fontWeight: 700 }}>Certificaciones / Sellos (separados por coma)
                    <input value={vidForm.certificaciones_badges} onChange={(e) => setVidForm(p => ({ ...p, certificaciones_badges: e.target.value }))} className="pmprod-input" placeholder="Sin TACC, RNE Vigente, Exportación..." />
                  </label>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.45rem' }}>
                    <label style={{ fontSize: '0.72rem', fontWeight: 700 }}>Video institucional (URL)
                      <input value={vidForm.video_institucional_url} onChange={(e) => setVidForm(p => ({ ...p, video_institucional_url: e.target.value }))} className="pmprod-input" placeholder="https://..." />
                    </label>
                    <label style={{ fontSize: '0.72rem', fontWeight: 700 }}>Web / Instagram
                      <input value={vidForm.sitio_web_instagram} onChange={(e) => setVidForm(p => ({ ...p, sitio_web_instagram: e.target.value }))} className="pmprod-input" placeholder="@marca" />
                    </label>
                  </div>
                  <button type="submit" disabled={saving} className="pmprod-btn pmprod-btn-primary">
                    Guardar Mi Vidriera
                  </button>
                </form>

                <div className="pmprod-card" style={{ display: 'flex', flexDirection: 'column', gap: '0.6rem' }}>
                  <div style={{ fontWeight: 800, fontSize: '0.88rem' }}>Fotos, videos y certificados institucionales ({vidrieraMedia.length})</div>
                  <div style={{ display: 'flex', gap: '0.45rem', flexWrap: 'wrap', alignItems: 'center' }}>
                    <select value={vidMediaCat} onChange={(e) => setVidMediaCat(e.target.value)} className="pmprod-select" style={{ width: 'auto' }}>
                      <option value="FOTO_PLANTA_PRODUCTOR">Foto de planta</option>
                      <option value="VIDEO_PLANTA_PRODUCTOR">Video de planta</option>
                      <option value="CERTIFICADO_PRODUCTOR">Certificado (PDF/img)</option>
                      <option value="LOGO_PRODUCTOR">Logo de marca</option>
                    </select>
                    <input type="file" accept="image/*,video/*,application/pdf" onChange={(e) => setVidMediaFile(e.target.files?.[0] || null)} style={{ fontSize: '0.78rem', flex: 1 }} />
                    <button type="button" disabled={saving || !vidMediaFile} onClick={subirMediaVidriera} className="pmprod-btn pmprod-btn-dark">
                      Subir
                    </button>
                  </div>
                  {vidrieraMedia.length > 0 && (
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem' }}>
                      {vidrieraMedia.map(m => (
                        <a key={m.archivo_uid} href={resolvePoolMediaUrl(m.url_publica)} target="_blank" rel="noreferrer" className="pmprod-pill" style={{ textDecoration: 'none', color: '#0f172a' }}>
                          {m.categoria.replace('_PRODUCTOR', '')} · {m.nombre_original}
                        </a>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            )}
          </>
        )}
      </div>

      {/* WIZARD + PUBLICAR ENVÍO (3 PASOS AUSTEROS) */}
      {wizardOpen && (
        <div className="pmprod-modal-backdrop" onClick={(e) => { if (e.target === e.currentTarget) setWizardOpen(false); }}>
          <div className="pmprod-modal-card">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div>
                <div style={{ fontSize: '0.7rem', fontWeight: 800, color: '#047857', textTransform: 'uppercase' }}>Paso {wizStep} de 3</div>
                <div style={{ fontWeight: 800, fontSize: '1rem' }}>
                  {wizStep === 1 && '¿Qué producto enviás y cuándo llega?'}
                  {wizStep === 2 && 'Previa de flete con transporte'}
                  {wizStep === 3 && 'Tus 3 precios y publicar'}
                </div>
              </div>
              <button type="button" onClick={() => setWizardOpen(false)} className="pmprod-btn" style={{ padding: '0.35rem' }}>
                <X size={16} />
              </button>
            </div>

            {wizStep === 1 && (
              <form onSubmit={avanzarPaso1} style={{ display: 'flex', flexDirection: 'column', gap: '0.7rem' }}>
                <div>
                  <label style={{ display: 'block', fontSize: '0.76rem', fontWeight: 700, marginBottom: '3px' }}>Producto</label>
                  <input required value={wizForm.producto_nombre} onChange={(e) => setWizForm(p => ({ ...p, producto_nombre: e.target.value }))} placeholder="Ej: Nuez Pecán Pelada Mariposa (Mitades)" className="pmprod-input" />
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: '0.45rem' }}>
                  <div>
                    <label style={{ display: 'block', fontSize: '0.74rem', fontWeight: 700, marginBottom: '3px' }}>Formato</label>
                    <input required value={wizForm.tipo_envase} onChange={(e) => setWizForm(p => ({ ...p, tipo_envase: e.target.value }))} className="pmprod-input" />
                  </div>
                  <div>
                    <label style={{ display: 'block', fontSize: '0.74rem', fontWeight: 700, marginBottom: '3px' }}>Kg / caja</label>
                    <input required type="number" step="0.1" min="0.5" value={wizForm.peso_neto_caja_kg} onChange={(e) => setWizForm(p => ({ ...p, peso_neto_caja_kg: e.target.value }))} className="pmprod-input" />
                  </div>
                  <div>
                    <label style={{ display: 'block', fontSize: '0.74rem', fontWeight: 700, marginBottom: '3px' }}>Cajas viaje</label>
                    <input required type="number" min="1" value={wizForm.cupo_maximo_cajas} onChange={(e) => setWizForm(p => ({ ...p, cupo_maximo_cajas: e.target.value }))} className="pmprod-input" />
                  </div>
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.45rem' }}>
                  <div>
                    <label style={{ display: 'block', fontSize: '0.74rem', fontWeight: 700, marginBottom: '3px' }}>Salida comprometida</label>
                    <input required type="date" value={wizForm.fecha_salida_comprometida} onChange={(e) => setWizForm(p => ({ ...p, fecha_salida_comprometida: e.target.value }))} className="pmprod-input" />
                  </div>
                  <div>
                    <label style={{ display: 'block', fontSize: '0.74rem', fontWeight: 700, marginBottom: '3px' }}>Arribo est. La Plata</label>
                    <input required type="date" value={wizForm.fecha_llegada_estimada} onChange={(e) => setWizForm(p => ({ ...p, fecha_llegada_estimada: e.target.value }))} className="pmprod-input" />
                  </div>
                </div>

                <details style={{ border: '1px solid #e2e8f0', borderRadius: '10px', background: '#f8fafc', padding: '0.55rem 0.7rem' }}>
                  <summary style={{ fontSize: '0.78rem', fontWeight: 700, cursor: 'pointer', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <span>⚙ Ajustar seña y plazos de pago</span>
                    <ChevronDown size={14} />
                  </summary>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.45rem', marginTop: '0.6rem' }}>
                    <div>
                      <label style={{ fontSize: '0.71rem', fontWeight: 700 }}>% Seña</label>
                      <input type="number" min="10" max="90" value={wizForm.porcentaje_sena} onChange={(e) => setWizForm(p => ({ ...p, porcentaje_sena: e.target.value }))} className="pmprod-input" />
                    </div>
                    <div>
                      <label style={{ fontSize: '0.71rem', fontWeight: 700 }}>Horas comprobante</label>
                      <input type="number" min="12" value={wizForm.plazo_horas_subir_comprobante} onChange={(e) => setWizForm(p => ({ ...p, plazo_horas_subir_comprobante: e.target.value }))} className="pmprod-input" />
                    </div>
                    <div>
                      <label style={{ fontSize: '0.71rem', fontWeight: 700 }}>Horas saldo arribo</label>
                      <input type="number" min="12" value={wizForm.plazo_horas_pagar_saldo_arribo} onChange={(e) => setWizForm(p => ({ ...p, plazo_horas_pagar_saldo_arribo: e.target.value }))} className="pmprod-input" />
                    </div>
                    <div>
                      <label style={{ fontSize: '0.71rem', fontWeight: 700 }}>Horas pago arribo</label>
                      <input type="number" min="12" value={wizForm.plazo_horas_pago_al_arribo} onChange={(e) => setWizForm(p => ({ ...p, plazo_horas_pago_al_arribo: e.target.value }))} className="pmprod-input" />
                    </div>
                  </div>
                </details>

                <button type="submit" disabled={saving} className="pmprod-btn pmprod-btn-primary">
                  Continuar a Previa de Flete <ChevronRight size={15} />
                </button>
              </form>
            )}

            {wizStep === 2 && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: '0.35rem' }}>
                  {[
                    { id: 'ASUME_PRODUCTOR_PUESTO_LAMDA', label: '🏭 Entrego puesto' },
                    { id: 'CONTRATA_PRODUCTOR_CON_COMPULSA', label: '⚖️ Compulsa' },
                    { id: 'CONTRATA_LAMDA_INTEGRAL', label: '🤝 Delegar LAMDA' }
                  ].map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => setWizModoLog(m.id)}
                      className="pmprod-btn"
                      style={{
                        fontSize: '0.72rem',
                        padding: '0.45rem 0.35rem',
                        borderColor: wizModoLog === m.id ? '#047857' : '#cbd5e1',
                        background: wizModoLog === m.id ? '#ecfdf5' : '#fff',
                        color: wizModoLog === m.id ? '#065f46' : '#334155',
                        fontWeight: wizModoLog === m.id ? 800 : 600
                      }}
                    >
                      {m.label}
                    </button>
                  ))}
                </div>

                {wizModoLog === 'ASUME_PRODUCTOR_PUESTO_LAMDA' && (
                  <div style={{ background: '#f8fafc', border: '1px solid #cbd5e1', borderRadius: '10px', padding: '0.7rem', display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                    <div style={{ fontSize: '0.78rem', color: '#334155' }}>
                      Entregás con medios propios o tu expreso habitual en Depósito LAMDA La Plata.
                    </div>
                    <input placeholder="Nombre del transporte / vehículo (opcional)" value={wizForm.nombre_transporte} onChange={(e) => setWizForm(p => ({ ...p, nombre_transporte: e.target.value }))} className="pmprod-input" />
                    <button type="button" disabled={saving} onClick={() => declararEntregaPropiaLote(draftCampId)} className="pmprod-btn pmprod-btn-primary">
                      Confirmar puesto en LAMDA →
                    </button>
                  </div>
                )}

                {wizModoLog === 'CONTRATA_PRODUCTOR_CON_COMPULSA' && (
                  <>
                    <div style={{ background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: '10px', padding: '0.7rem', display: 'flex', flexDirection: 'column', gap: '0.45rem' }}>
                      <div style={{ fontSize: '0.76rem', fontWeight: 800 }}>Invitar 1 o varios transportes a cotizar</div>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '0.3rem', maxHeight: '130px', overflowY: 'auto' }}>
                        {transportistas.map(t => {
                          const checked = wizTranspSeleccionados.includes(Number(t.id));
                          return (
                            <label key={t.id} style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', fontSize: '0.78rem', cursor: 'pointer' }}>
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={(e) => {
                                  const idNum = Number(t.id);
                                  setWizTranspSeleccionados(prev => e.target.checked ? [...prev, idNum] : prev.filter(x => x !== idNum));
                                }}
                              />
                              <span style={{ fontWeight: 700 }}>{t.nombre_comercial}</span>
                              {t.confiabilidad && <span style={{ fontSize: '0.7rem', color: '#64748b' }}>{t.confiabilidad.badge_texto}</span>}
                            </label>
                          );
                        })}
                      </div>
                      <button type="button" disabled={saving} onClick={pedirFleteTransporte} className="pmprod-btn pmprod-btn-dark">
                        Generar links de compulsa
                      </button>
                      {wizCompulsaLinks.map((inv, idx) => (
                        <div key={idx} style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', background: '#fff', border: '1px solid #a7f3d0', borderRadius: '8px', padding: '0.4rem', fontSize: '0.71rem' }}>
                          <strong style={{ whiteSpace: 'nowrap' }}>{inv.cotizacion?.nombre_transporte_snapshot}:</strong>
                          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 1, fontFamily: 'monospace', color: '#065f46' }}>{inv.acceso_transporte?.url_portal}</span>
                          <button type="button" onClick={() => navigator.clipboard?.writeText(inv.acceso_transporte?.url_portal || '')} className="pmprod-btn pmprod-btn-primary" style={{ padding: '0.2rem 0.45rem', fontSize: '0.7rem' }}>
                            <Copy size={11} />
                          </button>
                        </div>
                      ))}
                      {fleteSolicitadoLink && wizCompulsaLinks.length === 0 && (
                        <div style={{ fontSize: '0.72rem', color: '#065f46', wordBreak: 'break-all' }}>{fleteSolicitadoLink}</div>
                      )}
                    </div>

                    <div style={{ borderTop: '1px solid #e2e8f0', paddingTop: '0.65rem', display: 'flex', flexDirection: 'column', gap: '0.45rem' }}>
                      <div style={{ fontSize: '0.76rem', fontWeight: 800 }}>O si ya cerraste un costo neto directo:</div>
                      <input placeholder="Nombre del transporte (ej: Transporte Mostto)" value={wizForm.nombre_transporte} onChange={(e) => setWizForm(p => ({ ...p, nombre_transporte: e.target.value }))} className="pmprod-input" />
                      <input type="number" min="0" step="100" placeholder="Costo total neto del flete ($ ARS)" value={wizForm.flete_total_neto} onChange={(e) => setWizForm(p => ({ ...p, flete_total_neto: e.target.value }))} className="pmprod-input" style={{ fontWeight: 700 }} />
                    </div>
                  </>
                )}

                {wizModoLog === 'CONTRATA_LAMDA_INTEGRAL' && (
                  <div style={{ background: '#f0f9ff', border: '1px solid #bae6fd', borderRadius: '10px', padding: '0.75rem', fontSize: '0.8rem', color: '#0c4a6e' }}>
                    LAMDA armará la compulsa multi-tramo (ej. origen → cabecera CABA → Depósito La Plata) antes de publicar el precio final consolidado. Podés avanzar con flete estimado en $0 provisorio o cerrar este paso y esperar confirmación de LAMDA.
                  </div>
                )}

                <button type="button" disabled={wizModoLog === 'CONTRATA_PRODUCTOR_CON_COMPULSA' && !wizForm.cotizacion_flete_id && wizForm.flete_total_neto === ''} onClick={() => setWizStep(3)} className="pmprod-btn pmprod-btn-primary">
                  Continuar a Precios →
                </button>
              </div>
            )}

            {wizStep === 3 && (
              <form onSubmit={publicarPaso3} style={{ display: 'flex', flexDirection: 'column', gap: '0.7rem' }}>
                <div>
                  <label style={{ display: 'block', fontSize: '0.76rem', fontWeight: 700, marginBottom: '3px' }}>Precio neto tuyo por caja — Pago Anticipado 100% ($ ARS)</label>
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
                    className="pmprod-input"
                    style={{ fontWeight: 800 }}
                  />
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: '0.45rem' }}>
                  <div>
                    <label style={{ display: 'block', fontSize: '0.71rem', fontWeight: 700 }}>Neto c/ Seña</label>
                    <input type="number" value={wizForm.precio_prod_sena_neto} onChange={(e) => setWizForm(p => ({ ...p, precio_prod_sena_neto: e.target.value }))} className="pmprod-input" />
                  </div>
                  <div>
                    <label style={{ display: 'block', fontSize: '0.71rem', fontWeight: 700 }}>Neto al Arribo</label>
                    <input type="number" value={wizForm.precio_prod_arribo_neto} onChange={(e) => setWizForm(p => ({ ...p, precio_prod_arribo_neto: e.target.value }))} className="pmprod-input" />
                  </div>
                  <div>
                    <label style={{ display: 'block', fontSize: '0.71rem', fontWeight: 700 }}>IVA %</label>
                    <select value={wizForm.alicuota_iva_producto} onChange={(e) => setWizForm(p => ({ ...p, alicuota_iva_producto: e.target.value }))} className="pmprod-select">
                      <option value="21">21%</option>
                      <option value="10.5">10,5%</option>
                      <option value="0">0%</option>
                    </select>
                  </div>
                </div>
                <div>
                  <label style={{ display: 'block', fontSize: '0.76rem', fontWeight: 700, marginBottom: '3px' }}>Fotos / video del lote (opcional)</label>
                  <input
                    type="file"
                    accept="image/*,video/*"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (!f) return;
                      const cat = f.type.startsWith('video/') ? 'VIDEO_PRODUCTO' : 'FOTO_LOTE';
                      setWizMediaQueue(prev => [...prev, { file: f, categoria: cat }]);
                    }}
                    style={{ fontSize: '0.78rem', width: '100%' }}
                  />
                  {wizMediaQueue.length > 0 && <div style={{ fontSize: '0.74rem', color: '#047857', marginTop: '3px' }}>{wizMediaQueue.length} archivo(s) listo(s)</div>}
                </div>
                <button type="submit" disabled={saving} className="pmprod-btn pmprod-btn-primary">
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
