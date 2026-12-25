import React, { useState, useEffect, useMemo } from 'react';
import {
  Layers,
  Clock,
  Package,
  CheckCircle2,
  ArrowRight,
  Loader2,
  RefreshCw,
  HelpCircle,
  ChevronDown,
  ChevronUp,
  PencilLine,
  Eye,
  ThumbsUp,
  MessageSquare,
  Send
} from 'lucide-react';
import Swal from 'sweetalert2';
import poolHeroImg from '../assets/pool-proximamente-hero.webp';
import { fetchPoolB2B, formatArs, formatTiempoRestante, resolvePoolMediaUrl } from '../utils/poolApi';
import {
  esOrdenActivaPool,
  esOrdenEditablePorCliente,
  ordenRequiereAccionCliente,
  resolverEstadoVisualCampana,
  calcularEstimadoBeneficiosPublico,
  getToneBadgeStyle
} from '../utils/poolUiHelper';
import PoolEscalonesPrecioSelector from '../components/PoolEscalonesPrecioSelector';
import PoolMapaPalletSelector from '../components/PoolMapaPalletSelector';
import PoolMediaAcordeon from '../components/PoolMediaAcordeon';
import PoolConsultasAcordeon from '../components/PoolConsultasAcordeon';
import PoolTrackingStepper from '../components/PoolTrackingStepper';

export default function PoolMayoristaB2B({ profile, poolModoOperacion = null, onModoOperacionChange }) {
  const [subTab, setSubTab] = useState('campanas');
  const [loading, setLoading] = useState(true);
  const [estadoModulo, setEstadoModulo] = useState(null);
  const [miInteres, setMiInteres] = useState(null);
  const [votandoInteres, setVotandoInteres] = useState(false);
  const [errorVotoInteres, setErrorVotoInteres] = useState('');
  const [comentarioTexto, setComentarioTexto] = useState('');
  const [guardandoComentario, setGuardandoComentario] = useState(false);
  const [comentarioGuardadoOk, setComentarioGuardadoOk] = useState(false);
  const [campanas, setCampanas] = useState([]);
  const [misOrdenes, setMisOrdenes] = useState([]);
  const [clienteB2B, setClienteB2B] = useState(null);
  const [errorMsg, setErrorMsg] = useState('');
  const [mostrarGuia, setMostrarGuia] = useState(false);
  const [guiaInicializada, setGuiaInicializada] = useState(true);
  const [canceladasAbiertas, setCanceladasAbiertas] = useState(false);
  const [selectedTierMap, setSelectedTierMap] = useState({});
  const [enviandoConsulta, setEnviandoConsulta] = useState(false);

  // Modal de Reserva / Edición de participación
  const [modalCampana, setModalCampana] = useState(null);
  const [modalidadElegida, setModalidadElegida] = useState('PAGO_ANTICIPADO_TOTAL');
  const [ordenEditando, setOrdenEditando] = useState(null);
  const [domicilios, setDomicilios] = useState([]);
  const [domicilioId, setDomicilioId] = useState('');
  const [direccionManual, setDireccionManual] = useState('');
  const [cuitInput, setCuitInput] = useState('');
  const [cantidadCajas, setCantidadCajas] = useState(1);
  const [submitting, setSubmitting] = useState(false);

  const esPreviewProximamenteLab = useMemo(() => {
    try {
      const h = String(window.location.hostname || '').toLowerCase();
      const esLab = h === 'localhost' || h === '127.0.0.1' || h.startsWith('192.168.') || h.startsWith('10.') || h.startsWith('100.');
      if (!esLab) return false;
      return new URLSearchParams(window.location.search || '').get('pool_preview') === 'proximamente';
    } catch {
      return false;
    }
  }, []);

  const cargarTodo = async () => {
    try {
      setLoading(true);
      setErrorMsg('');

      const rEstado = await fetchPoolB2B('/b2b/estado-modulo?registrar_visita=1', profile);
      const dataEstado = rEstado?.data || {};
      setEstadoModulo(dataEstado);
      setMiInteres(dataEstado.mi_interes || null);
      setComentarioTexto(dataEstado.mi_interes?.comentario || '');
      if (typeof onModoOperacionChange === 'function' && dataEstado.modo_operacion) {
        onModoOperacionChange(dataEstado.modo_operacion);
      }

      const modoReal = esPreviewProximamenteLab
        ? 'PROXIMAMENTE'
        : (dataEstado.modo_operacion || poolModoOperacion || 'PROXIMAMENTE');

      if (modoReal !== 'ACTIVO') {
        setCampanas([]);
        setMisOrdenes([]);
        setClienteB2B(dataEstado.cliente || null);
        return;
      }

      const [rCamp, rOrd] = await Promise.all([
        fetchPoolB2B('/b2b/campanas', profile),
        fetchPoolB2B('/b2b/mis-ordenes', profile)
      ]);
      const ords = rOrd.data || [];
      setCampanas(rCamp.data || []);
      setClienteB2B(rCamp.cliente || null);
      setMisOrdenes(ords);
    } catch (err) {
      setErrorMsg(err.message || 'No se pudo cargar Pool Mayorista.');
    } finally {
      setLoading(false);
    }
  };

  const handleMarcarInteres = async () => {
    try {
      setVotandoInteres(true);
      setErrorVotoInteres('');
      const res = await fetchPoolB2B('/b2b/interes', profile, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ voto: 'INTERESADO' })
      });
      if (res?.data?.mi_interes) {
        setMiInteres(res.data.mi_interes);
        if (res.data.mi_interes.comentario !== undefined && res.data.mi_interes.comentario !== null) {
          setComentarioTexto(res.data.mi_interes.comentario);
        }
      }
    } catch (err) {
      setErrorVotoInteres(err.message || 'No pudimos registrar tu respuesta. Reintentá en unos segundos.');
    } finally {
      setVotandoInteres(false);
    }
  };

  const handleEnviarComentarioInteres = async (e) => {
    if (e) e.preventDefault();
    try {
      setGuardandoComentario(true);
      setErrorVotoInteres('');
      setComentarioGuardadoOk(false);
      const res = await fetchPoolB2B('/b2b/interes', profile, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          voto: 'INTERESADO',
          comentario: comentarioTexto
        })
      });
      if (res?.data?.mi_interes) {
        setMiInteres(res.data.mi_interes);
        setComentarioTexto(res.data.mi_interes.comentario || '');
      }
      setComentarioGuardadoOk(true);
    } catch (err) {
      setErrorVotoInteres(err.message || 'No pudimos guardar tu comentario. Reintentá en unos segundos.');
    } finally {
      setGuardandoComentario(false);
    }
  };

  useEffect(() => {
    setGuiaInicializada(false);
    cargarTodo();
  }, [profile?.cliente_id]);

  // Auto-refresh suave cada 30s cuando mira Mis Reservas
  useEffect(() => {
    if (subTab !== 'ordenes') return;
    const t = setInterval(() => {
      fetchPoolB2B('/b2b/mis-ordenes', profile).then(r => setMisOrdenes(r.data || [])).catch(() => {});
    }, 30000);
    return () => clearInterval(t);
  }, [subTab, profile?.cliente_id]);

  // Cartelera V2: salidas confirmadas, en preventa o en tránsito con stock disponible
  const campanasAbiertas = useMemo(() => {
    return (campanas || []).filter((c) => {
      const enCartelera = ['PUBLICADA', 'CUPO_ALCANZADO_ABIERTA', 'PUBLICADA_PREVENTA', 'CUPO_CONFIRMADO_INTEGRANDO_SENAS', 'EN_TRANSITO', 'EN_TRANSITO_ORIGEN', 'CERRADA_PREVENTA_EN_TRANSITO', 'PAUSADA_POR_LAMDA'].includes(c.estado);
      const enRutaOPausada = ['CUPO_CONFIRMADO_INTEGRANDO_SENAS', 'EN_TRANSITO', 'EN_TRANSITO_ORIGEN', 'CERRADA_PREVENTA_EN_TRANSITO', 'PAUSADA_POR_LAMDA'].includes(c.estado);
      const vencida = !enRutaOPausada && Boolean(c.fecha_corte_efectiva && new Date(c.fecha_corte_efectiva).getTime() <= Date.now());
      return enCartelera && !vencida;
    });
  }, [campanas]);

  const ordenesActivas = useMemo(() => {
    return (misOrdenes || []).filter(tr => esOrdenActivaPool(tr.orden));
  }, [misOrdenes]);

  const ordenesCanceladas = useMemo(() => {
    return (misOrdenes || []).filter(tr => !esOrdenActivaPool(tr.orden));
  }, [misOrdenes]);

  const accionPendienteCount = useMemo(() => {
    return ordenesActivas.filter(tr => ordenRequiereAccionCliente(tr.orden)).length;
  }, [ordenesActivas]);

  const reservaActivaPorCampana = useMemo(() => {
    const map = new Map();
    for (const tr of ordenesActivas) {
      if (tr?.campana?.id) {
        map.set(Number(tr.campana.id), tr);
      }
    }
    return map;
  }, [ordenesActivas]);

  const getDefaultTierForCampana = (c) => {
    const saved = selectedTierMap[c.id];
    const esc = c.escalones || [];
    const foundSaved = esc.find(e => e.key === saved && e.habilitado);
    if (foundSaved) return foundSaved.key;
    const firstEnabled = esc.find(e => e.habilitado);
    return firstEnabled ? firstEnabled.key : 'RESERVA_CON_SENA';
  };

  const abrirModalReserva = async (camp, trExistente = null) => {
    try {
      const det = await fetchPoolB2B(`/b2b/campanas/${camp.slug}`, profile);
      const doms = det.data?.domicilios || [];
      setDomicilios(doms);

      if (trExistente?.orden) {
        const ord = trExistente.orden;
        const domMatch = doms.find(d => d.direccion === ord.entrega_direccion) || doms[0] || null;
        setOrdenEditando(ord);
        setDomicilioId(domMatch?.id ? String(domMatch.id) : '');
        setDireccionManual(ord.entrega_direccion || doms[0]?.direccion || '');
        setCantidadCajas(Number(ord.cantidad_cajas || 1));
      } else {
        setOrdenEditando(null);
        setDomicilioId(doms[0]?.id ? String(doms[0].id) : '');
        setDireccionManual(doms[0]?.direccion || '');
        setCantidadCajas(1);
        setModalidadElegida(getDefaultTierForCampana(det.data?.campana || camp));
      }

      setCuitInput(det.data?.cliente?.cuit || '');
      setModalCampana(det.data?.campana || camp);
    } catch (err) {
      Swal.fire('Error', err.message, 'error');
    }
  };

  const enviarConsultaB2B = async (camp, texto) => {
    try {
      setEnviandoConsulta(true);
      const r = await fetchPoolB2B('/b2b/interes', profile, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ accion: 'CREAR_CONSULTA', slug: camp.slug, pregunta_texto: texto })
      });
      if (r?.data && modalCampana && Number(modalCampana.id) === Number(camp.id)) {
        setModalCampana(prev => prev ? ({
          ...prev,
          consultas: [r.data, ...(prev.consultas || [])]
        }) : prev);
      }
      await cargarTodo();
      return true;
    } catch (err) {
      Swal.fire('No se pudo enviar la pregunta', err.message, 'error');
      return false;
    } finally {
      setEnviandoConsulta(false);
    }
  };

  const maxCajasModal = useMemo(() => {
    if (!modalCampana) return 99;
    const disp = modalCampana.disponibles_hasta_maximo;
    if (disp === null || disp === undefined) return 99;
    const baseActual = ordenEditando ? Number(ordenEditando.cantidad_cajas || 0) : 0;
    return Math.max(1, baseActual + Number(disp));
  }, [modalCampana, ordenEditando]);

  const handleGuardarModal = async (e) => {
    e.preventDefault();
    if (!modalCampana) return;
    try {
      setSubmitting(true);
      if (ordenEditando) {
        await fetchPoolB2B(`/b2b/ordenes/${encodeURIComponent(ordenEditando.codigo_orden)}/modificar`, profile, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            cantidad_cajas: Number(cantidadCajas),
            domicilio_id: domicilioId ? Number(domicilioId) : null,
            entrega_direccion: direccionManual
          })
        });
        setModalCampana(null);
        setOrdenEditando(null);
        await cargarTodo();
        Swal.fire({
          icon: 'success',
          title: 'Reserva actualizada',
          text: `Tu reserva quedó registrada por ${cantidadCajas} caja(s).`,
          background: 'hsl(222, 47%, 11%)',
          color: '#f8fafc'
        });
      } else {
        const res = await fetchPoolB2B(`/b2b/campanas/${modalCampana.slug}/reservar`, profile, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            cantidad_cajas: Number(cantidadCajas),
            modalidad_pago: modalidadElegida,
            domicilio_id: domicilioId ? Number(domicilioId) : null,
            entrega_direccion: direccionManual,
            cuit: cuitInput
          })
        });
        setModalCampana(null);
        await cargarTodo();
        setSubTab('ordenes');
        Swal.fire({
          icon: 'success',
          title: `¡Orden ${res.data.orden.codigo_orden} confirmada!`,
          text: res.data.orden.habilitada_para_pagar
            ? 'Ya tenés los datos bancarios del productor en Mis Reservas para transferir.'
            : 'Tu cupo quedó firme. Te avisamos apenas se habilite la transferencia.',
          background: 'hsl(222, 47%, 11%)',
          color: '#f8fafc'
        });
      }
    } catch (err) {
      if (err.code === 'RESERVA_EXISTENTE') {
        await cargarTodo();
        Swal.fire({
          icon: 'info',
          title: 'Ya tenés una reserva activa',
          text: 'Podés ajustar la cantidad de cajas directo desde tu reserva existente.',
          background: 'hsl(222, 47%, 11%)',
          color: '#f8fafc'
        });
      } else {
        Swal.fire('No se pudo procesar', err.message, 'error');
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleModificarDesdeStepper = async (orden, payload) => {
    await fetchPoolB2B(`/b2b/ordenes/${encodeURIComponent(orden.codigo_orden)}/modificar`, profile, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    await cargarTodo();
    Swal.fire({
      toast: true,
      position: 'top-end',
      icon: 'success',
      title: `Reserva actualizada a ${payload.cantidad_cajas} caja(s)`,
      showConfirmButton: false,
      timer: 2600,
      background: 'hsl(222, 47%, 11%)',
      color: '#f8fafc'
    });
  };

  const handleUploadComprobante = async (codigoOrden, { file, referencia, hito_id }) => {
    const fd = new FormData();
    fd.append('archivo', file);
    if (referencia) fd.append('referencia', referencia);
    if (hito_id) fd.append('hito_id', String(hito_id));
    await fetchPoolB2B(`/b2b/ordenes/${encodeURIComponent(codigoOrden)}/comprobante`, profile, {
      method: 'POST',
      body: fd
    });
    await cargarTodo();
  };

  const handleCancelarReserva = async (orden) => {
    const conf = await Swal.fire({
      title: `¿Cancelar reserva ${orden.codigo_orden}?`,
      text: 'Las cajas volverán al cupo disponible de la compra grupal y no tenés ningún cargo.',
      icon: 'warning',
      showCancelButton: true,
      confirmButtonText: 'Sí, cancelar reserva',
      cancelButtonText: 'Volver',
      background: 'hsl(222, 47%, 11%)',
      color: '#f8fafc'
    });
    if (!conf.isConfirmed) return;
    await fetchPoolB2B(`/b2b/ordenes/${encodeURIComponent(orden.codigo_orden)}/cancelar`, profile, {
      method: 'POST'
    });
    setModalCampana(null);
    setOrdenEditando(null);
    await cargarTodo();
  };

  // Fail-closed: mientras no esté confirmado como ACTIVO (o ante preview / error de carga),
  // jamás exponer las pestañas vacías de Salidas Abiertas (0) / Mis Compras (0).
  const modoConfirmadoActivo = Boolean(
    !esPreviewProximamenteLab &&
    !errorMsg &&
    estadoModulo?.modo_operacion === 'ACTIVO' &&
    poolModoOperacion !== 'PROXIMAMENTE'
  );

  if (loading && !estadoModulo) {
    return (
      <div className="pmv2-shell">
        <div className="spinner-container" style={{ minHeight: '240px' }}>
          <Loader2 className="spinner" />
          <p style={{ color: 'var(--text-secondary)' }}>Cargando Pool Mayorista...</p>
        </div>
      </div>
    );
  }

  if (!modoConfirmadoActivo) {
    const esInteresado = miInteres?.voto === 'INTERESADO';
    const tieneComentarioPrevio = Boolean(String(miInteres?.comentario || '').trim());
    return (
      <div className="pmv2-shell">
        {/* Encabezado limpio sin pestañas operativas ni contadores en cero */}
        <div className="pmv2-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.65rem', flexWrap: 'wrap' }}>
            <h1 className="pmv2-title">
              <Layers size={22} style={{ color: '#c4b5fd' }} /> Pool de Compras Conjuntas
            </h1>
            <span className="pmv2-soon-pill">Próximamente</span>
          </div>

          <div className="pmv2-nav">
            <button
              type="button"
              onClick={() => setMostrarGuia(v => !v)}
              className={`pmv2-tab-btn ${mostrarGuia ? 'is-active' : ''}`}
            >
              <HelpCircle size={14} /> ¿Cómo funciona?
            </button>
          </div>
        </div>

        {/* Propuesta de valor conceptual (replegada por defecto) */}
        {mostrarGuia && (
          <div className="pmv2-soon-guide">
            <div className="pmv2-soon-guide-grid">
              <div>
                <strong>Compra directa al productor</strong>
                <span>Conectamos tu comercio directamente con productores seleccionados de origen, sin intermediarios comerciales.</span>
              </div>
              <div>
                <strong>Pools de compra cooperativos</strong>
                <span>Sumamos el volumen de varios comercios en una misma salida para acceder al mejor precio directo de origen.</span>
              </div>
              <div>
                <strong>Logística integrada en LAMDA</strong>
                <span>La mercadería llega a nuestro depósito en La Plata, la controlamos y te la entregamos con tu operatoria habitual.</span>
              </div>
            </div>
          </div>
        )}

        <div className="pmv2-soon-wrap">
          <div className="pmv2-soon-card">
            <div className="pmv2-soon-hero">
              <img
                src={poolHeroImg}
                alt="Origen productivo y logística directa LAMDA"
                className="pmv2-soon-hero-img"
              />
              <div className="pmv2-soon-hero-fade" />
            </div>

            <div className="pmv2-soon-body">
              <h2 className="pmv2-soon-title">Sumás eficiencia, defendemos tu rentabilidad</h2>
              <p className="pmv2-soon-desc">
                Armamos volumen conjunto directo con productores seleccionados para que bajes tu costo de mercadería sin perder agilidad ni servicio.
              </p>

              {errorMsg ? (
                <div className="pmv2-soon-retry-box">
                  <span>No pudimos actualizar la disponibilidad en este momento.</span>
                  <button type="button" className="pmv2-tab-btn" onClick={cargarTodo}>
                    <RefreshCw size={13} /> Reintentar
                  </button>
                </div>
              ) : (
                <>
                  <div className="pmv2-soon-divider" />
                  {!esInteresado ? (
                    <div className="pmv2-soon-cta-row">
                      <button
                        type="button"
                        disabled={votandoInteres}
                        onClick={handleMarcarInteres}
                        className="pmv2-soon-cta-btn"
                      >
                        {votandoInteres ? <Loader2 size={17} className="spinner" /> : <ThumbsUp size={17} />}
                        <span>Me interesa</span>
                      </button>
                    </div>
                  ) : (
                    <div className="pmv2-soon-confirmed-wrap">
                      <div className="pmv2-soon-feedback is-yes">
                        <CheckCircle2 size={17} style={{ flexShrink: 0 }} />
                        <div>
                          <strong>¡Gracias! Registramos tu interés</strong>
                          <div className="pmv2-soon-feedback-sub">
                            Te avisaremos apenas habilitemos los primeros pools directos.
                          </div>
                        </div>
                      </div>

                      <form onSubmit={handleEnviarComentarioInteres} className="pmv2-soon-comment-box">
                        <label htmlFor="pmv2-soon-comment-input" className="pmv2-soon-comment-label">
                          <MessageSquare size={14} style={{ flexShrink: 0, color: '#c4b5fd' }} />
                          <span>¿Qué productos te gustaría comprar directo de productor o qué sugerencia nos dejás? (opcional)</span>
                        </label>
                        <textarea
                          id="pmv2-soon-comment-input"
                          rows={2}
                          maxLength={400}
                          value={comentarioTexto}
                          onChange={(e) => {
                            setComentarioTexto(e.target.value);
                            if (comentarioGuardadoOk) setComentarioGuardadoOk(false);
                          }}
                          placeholder="Ej: nuez pecán, pasas de uva, almendras, formatos o sugerencias..."
                          className="pmv2-soon-textarea"
                        />
                        <div className="pmv2-soon-comment-footer">
                          <span className="pmv2-soon-charcount">{comentarioTexto.length}/400</span>
                          <button
                            type="submit"
                            disabled={guardandoComentario}
                            className="pmv2-soon-send-btn"
                          >
                            {guardandoComentario ? <Loader2 size={14} className="spinner" /> : <Send size={14} />}
                            <span>{tieneComentarioPrevio ? 'Actualizar comentario' : 'Enviar comentario'}</span>
                          </button>
                        </div>
                        {comentarioGuardadoOk && (
                          <div className="pmv2-soon-comment-saved">
                            Guardamos tu comentario. ¡Gracias por tu aporte!
                          </div>
                        )}
                      </form>
                    </div>
                  )}

                  {errorVotoInteres && (
                    <div className="pmv2-soon-error">{errorVotoInteres}</div>
                  )}
                </>
              )}
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="pmv2-shell">
      {/* Encabezado austero */}
      <div className="pmv2-header">
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
            <h1 className="pmv2-title">
              <Layers size={22} style={{ color: '#6ee7b7' }} /> Pool de Compras Conjuntas
            </h1>
            {estadoModulo?.es_piloto_controlado && estadoModulo?.es_cliente_piloto && (
              <span style={{ fontSize: '0.7rem', fontWeight: 800, padding: '2px 8px', borderRadius: '999px', background: 'rgba(168,85,247,0.2)', border: '1px solid rgba(192,132,252,0.45)', color: '#e9d5ff' }}>
                Acceso Piloto
              </span>
            )}
          </div>
          <p className="pmv2-sub">Salidas directas de productor con arribo programado</p>
        </div>

        <div className="pmv2-nav">
          <button
            type="button"
            onClick={() => setSubTab('campanas')}
            className={`pmv2-tab-btn ${subTab === 'campanas' ? 'is-active' : ''}`}
          >
            Salidas Abiertas ({campanasAbiertas.length})
          </button>
          <button
            type="button"
            onClick={() => setSubTab('ordenes')}
            className={`pmv2-tab-btn ${subTab === 'ordenes' ? 'is-active' : ''}`}
          >
            <span>Mis Compras ({ordenesActivas.length})</span>
            {accionPendienteCount > 0 && (
              <span className="pmv2-badge-count">{accionPendienteCount} a pagar</span>
            )}
          </button>
          <button
            type="button"
            onClick={() => setMostrarGuia(v => !v)}
            className="pmv2-tab-btn"
          >
            <HelpCircle size={14} /> ¿Cómo funciona?
          </button>
          <button type="button" onClick={cargarTodo} title="Actualizar" className="pmv2-tab-btn">
            <RefreshCw size={15} />
          </button>
        </div>
      </div>

      {/* Guía opcional (cerrada por defecto) */}
      {mostrarGuia && (
        <div className="pmv2-acc-panel" style={{ borderRadius: '14px', background: 'rgba(15,23,42,0.6)', border: '1px solid rgba(255,255,255,0.09)' }}>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: '0.75rem', fontSize: '0.8rem', color: '#cbd5e1' }}>
            <div><strong style={{ color: '#6ee7b7', display: 'block' }}>1. Elegís salida y escalón</strong>Anticipado (mejor precio), Seña o Pago al arribo según tu flujo.</div>
            <div><strong style={{ color: '#6ee7b7', display: 'block' }}>2. Pagás directo al productor</strong>Te factura directo a tu CUIT sin doble carga ni intermediación financiera.</div>
            <div><strong style={{ color: '#6ee7b7', display: 'block' }}>3. Entrega LAMDA en La Plata</strong>Recibimos, controlamos calidad y entregamos en tu local.</div>
          </div>
        </div>
      )}

      {loading && (
        <div className="spinner-container" style={{ minHeight: '220px' }}>
          <Loader2 className="spinner" />
          <p style={{ color: 'var(--text-secondary)' }}>Cargando salidas confirmadas...</p>
        </div>
      )}

      {!loading && errorMsg && (
        <div style={{ background: 'rgba(239,68,68,0.12)', border: '1px solid rgba(239,68,68,0.35)', borderRadius: '12px', padding: '1rem', color: '#fca5a5' }}>
          {errorMsg}
        </div>
      )}

      {/* NIVEL 1: CARTELERA AUSTERA (5 datos por tarjeta, 0 escalones largos ni acordeones) */}
      {!loading && !errorMsg && subTab === 'campanas' && (
        <div className="pmv2-grid">
          {campanasAbiertas.length === 0 && (
            <div className="pmv2-card" style={{ padding: '1.8rem', color: 'var(--text-secondary)' }}>
              No hay salidas abiertas en este momento. Podés ver tus operaciones en <strong>Mis Compras</strong>.
            </div>
          )}

          {campanasAbiertas.map((c) => {
            const vis = resolverEstadoVisualCampana(c);
            const badgeStyle = getToneBadgeStyle(vis.badgeTone);
            const fotoUrl = c.fotos?.[0]?.url ? resolvePoolMediaUrl(c.fotos[0].url) : '';
            const trActiva = reservaActivaPorCampana.get(Number(c.id)) || null;
            const ordActiva = trActiva?.orden || null;
            const ordEditable = ordActiva ? esOrdenEditablePorCliente(ordActiva, c) : false;

            const escHabilitados = (c.escalones || []).filter(e => e.habilitado);
            const mejorEsc = escHabilitados[0] || c.escalones?.[0] || null;
            const precioAnclaCaja = mejorEsc ? Number(mejorEsc.final_caja) : Number(c.precio_plano?.final_caja || 0);
            const precioAnclaKg = mejorEsc ? Number(mejorEsc.final_kg) : Number(c.precio_plano?.final_kg || 0);
            const fechaArribo = c.fecha_llegada_estimada
              ? new Date(c.fecha_llegada_estimada).toLocaleDateString('es-AR', { day: '2-digit', month: 'short' })
              : 'A confirmar';

            return (
              <div key={c.id} className={`pmv2-card ${ordActiva ? 'is-participating' : ''}`}>
                {fotoUrl && (
                  <img src={fotoUrl} alt={c.producto_nombre} className="pmv2-card-cover" />
                )}
                <div className="pmv2-card-body">
                  <div className="pmv2-meta-row">
                    <span className="pmv2-producer-label">
                      {c.productor?.nombre_marca}{c.origen_texto ? ` · ${c.origen_texto}` : ''}
                    </span>
                    <span style={badgeStyle} className="pmv2-status-pill">
                      {vis.badgeTexto}
                    </span>
                  </div>

                  <h3 className="pmv2-card-title">{c.producto_nombre}</h3>

                  <div className="pmv2-card-logistics">
                    {c.tipo_envase} · Llega est. <strong style={{ color: '#f8fafc' }}>{fechaArribo}</strong>
                    {c.disponibles_hasta_maximo !== null && (
                      <> · Quedan <strong style={{ color: '#6ee7b7' }}>{c.disponibles_hasta_maximo}</strong> cajas</>
                    )}
                  </div>

                  {c.preventa?.activa && (
                    <div style={{ fontSize: '0.72rem', fontWeight: 800, color: '#fde68a', background: 'rgba(245,158,11,0.14)', border: '1px solid rgba(245,158,11,0.35)', borderRadius: '8px', padding: '0.28rem 0.55rem' }}>
                      🚀 Preventa: -{c.preventa.descuento_pct}% en las próximas {c.preventa.cajas_disponibles} caja(s)
                    </div>
                  )}

                  <PoolMapaPalletSelector
                    variant="mini-strip"
                    campana={c}
                    misCajasReservadasPrevias={ordActiva ? Number(ordActiva.cantidad_cajas || 0) : 0}
                  />

                  <div className="pmv2-anchor-price">
                    <span className="pmv2-anchor-label">
                      {c.escalones?.some(e => e.key === 'PAGO_ANTICIPADO_TOTAL' && e.habilitado) ? 'Desde (Anticipado)' : 'Desde'}
                    </span>
                    <span className="pmv2-anchor-val">{formatArs(precioAnclaKg)} / kg</span>
                    <span className="pmv2-anchor-sub">
                      {formatArs(precioAnclaCaja)} por caja ({c.peso_neto_caja_kg} kg) · IVA inc.
                    </span>
                  </div>

                  {ordActiva && (
                    <div style={{
                      background: 'rgba(16,185,129,0.1)', border: '1px solid rgba(16,185,129,0.3)',
                      borderRadius: '10px', padding: '0.55rem 0.75rem', fontSize: '0.78rem', color: '#d1fae5'
                    }}>
                      <strong style={{ display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
                        <CheckCircle2 size={14} style={{ color: '#34d399' }} />
                        Ya participás: {ordActiva.cantidad_cajas} caja(s) ({formatArs(ordActiva.total_final)})
                      </strong>
                    </div>
                  )}

                  <div style={{ marginTop: 'auto', paddingTop: '0.2rem', display: 'flex', flexDirection: 'column', gap: '0.45rem' }}>
                    {ordActiva ? (
                      <>
                        <button type="button" onClick={() => setSubTab('ordenes')} className="pmv2-cta-secondary">
                          <Eye size={14} /> Ver seguimiento ({ordActiva.codigo_orden})
                        </button>
                        {ordEditable && (
                          <button type="button" onClick={() => abrirModalReserva(c, trActiva)} className="pmv2-tab-btn" style={{ justifyContent: 'center' }}>
                            <PencilLine size={14} /> Editar cantidad o ver detalles
                          </button>
                        )}
                      </>
                    ) : (
                      <button
                        type="button"
                        disabled={!vis.puedeReservar}
                        onClick={() => abrirModalReserva(c)}
                        className="pmv2-cta-btn"
                      >
                        <Package size={15} />
                        {vis.puedeReservar ? 'Ver oferta y precios' : vis.ctaLabel}
                        {vis.puedeReservar && <ArrowRight size={15} />}
                      </button>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {!loading && !errorMsg && subTab === 'ordenes' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
          {ordenesActivas.length === 0 ? (
            <div style={{ background: 'var(--bg-card)', border: '1px solid var(--border-glass)', borderRadius: '14px', padding: '2rem', color: 'var(--text-secondary)' }}>
              Todavía no tenés reservas activas en Pool Mayorista. Explorá las <strong>Ofertas Abiertas</strong> para sumarte sin pagar por adelantado.
            </div>
          ) : ordenesActivas.map((tr) => (
            <PoolTrackingStepper
              key={tr.orden.id}
              trackingData={tr}
              onModificarReserva={handleModificarDesdeStepper}
              onUploadComprobante={(payload) => handleUploadComprobante(tr.orden.codigo_orden, payload)}
              onCancelarReserva={handleCancelarReserva}
            />
          ))}

          {ordenesCanceladas.length > 0 && (
            <div style={{
              background: 'rgba(255,255,255,0.02)',
              border: '1px solid var(--border-glass)',
              borderRadius: '14px',
              padding: '0.85rem 1rem'
            }}>
              <button
                type="button"
                onClick={() => setCanceladasAbiertas(v => !v)}
                style={{
                  width: '100%',
                  background: 'none',
                  border: 'none',
                  color: '#94a3b8',
                  fontWeight: 700,
                  fontSize: '0.86rem',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  cursor: 'pointer',
                  padding: 0
                }}
              >
                <span>Reservas canceladas ({ordenesCanceladas.length})</span>
                {canceladasAbiertas ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
              </button>

              {canceladasAbiertas && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.85rem', marginTop: '0.85rem' }}>
                  {ordenesCanceladas.map((tr) => (
                    <PoolTrackingStepper key={tr.orden.id} trackingData={tr} />
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* NIVEL 2: DETALLE DE OFERTA, 3 ESCALONES, COMPRA Y ACORDEONES CERRADOS */}
      {modalCampana && (
        <div className="pmv2-modal-backdrop" onClick={(e) => { if (e.target === e.currentTarget) { setModalCampana(null); setOrdenEditando(null); } }}>
          <div className="pmv2-modal-card">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '0.75rem' }}>
              <div>
                <div className="pmv2-producer-label">
                  {modalCampana.productor?.nombre_marca}{modalCampana.origen_texto ? ` · ${modalCampana.origen_texto}` : ''}
                </div>
                <h3 style={{ margin: '2px 0 0', fontSize: '1.14rem', fontWeight: 800, color: '#f8fafc' }}>
                  {modalCampana.producto_nombre}
                </h3>
                <div style={{ fontSize: '0.79rem', color: 'var(--text-secondary)', marginTop: '2px' }}>
                  {modalCampana.tipo_envase} · Llega est.{' '}
                  {modalCampana.fecha_llegada_estimada
                    ? new Date(modalCampana.fecha_llegada_estimada).toLocaleDateString('es-AR', { day: '2-digit', month: 'short' })
                    : 'A confirmar'}
                  {modalCampana.disponibles_hasta_maximo !== null && ` · Quedan ${modalCampana.disponibles_hasta_maximo} cajas`}
                </div>
              </div>
              <button
                type="button"
                onClick={() => { setModalCampana(null); setOrdenEditando(null); }}
                style={{ background: 'rgba(255,255,255,0.06)', border: 'none', borderRadius: '8px', color: '#cbd5e1', width: '32px', height: '32px', fontSize: '1.05rem', cursor: 'pointer', flexShrink: 0 }}
              >
                ✕
              </button>
            </div>

            <form onSubmit={handleGuardarModal} style={{ display: 'flex', flexDirection: 'column', gap: '0.8rem' }}>
              {!ordenEditando && modalCampana.escalones && (
                <PoolEscalonesPrecioSelector
                  escalones={modalCampana.escalones}
                  selectedModalidad={modalidadElegida}
                  onSelect={setModalidadElegida}
                  pesoCajaKg={modalCampana.peso_neto_caja_kg}
                />
              )}

              {!clienteB2B?.cuit && !ordenEditando && (
                <div>
                  <label style={{ fontSize: '0.76rem', color: '#94a3b8', display: 'block', marginBottom: '4px' }}>CUIT para facturación directa del productor</label>
                  <input
                    type="text"
                    required
                    value={cuitInput}
                    onChange={(e) => setCuitInput(e.target.value)}
                    placeholder="Ej: 30717164799"
                    className="pmv2-input"
                  />
                </div>
              )}

              <div>
                <PoolMapaPalletSelector
                  variant="interactive"
                  campana={modalCampana}
                  cantidadSeleccionada={Number(cantidadCajas)}
                  onChangeCantidad={(n) => setCantidadCajas(Math.min(maxCajasModal, Math.max(1, n)))}
                  misCajasReservadasPrevias={ordenEditando ? Number(ordenEditando.cantidad_cajas || 0) : 0}
                  maxSeleccionable={maxCajasModal}
                />
                <label style={{ fontSize: '0.76rem', color: '#94a3b8', display: 'block', margin: '0.65rem 0 4px' }}>
                  Cantidad de cajas ({modalCampana.peso_neto_caja_kg} kg c/u · máx. {maxCajasModal})
                </label>
                <div className="pmv2-qty-row">
                  <button type="button" onClick={() => setCantidadCajas(q => Math.max(1, Number(q) - 1))} className="pmv2-qty-btn">-</button>
                  <input
                    type="number"
                    min="1"
                    max={maxCajasModal}
                    required
                    value={cantidadCajas}
                    onChange={(e) => setCantidadCajas(Math.min(maxCajasModal, Math.max(1, parseInt(e.target.value || '1', 10))))}
                    className="pmv2-input"
                    style={{ textAlign: 'center', fontWeight: 800, fontSize: '1rem' }}
                  />
                  <button type="button" onClick={() => setCantidadCajas(q => Math.min(maxCajasModal, Number(q) + 1))} className="pmv2-qty-btn">+</button>
                </div>
              </div>

              {domicilios.length > 0 && (
                <div>
                  <label style={{ fontSize: '0.76rem', color: '#94a3b8', display: 'block', marginBottom: '4px' }}>Domicilio de entrega en La Plata</label>
                  <select
                    value={domicilioId}
                    onChange={(e) => {
                      setDomicilioId(e.target.value);
                      const found = domicilios.find(d => String(d.id) === e.target.value);
                      if (found) setDireccionManual(found.direccion);
                    }}
                    className="pmv2-input"
                  >
                    {domicilios.map(d => (
                      <option key={d.id} value={d.id}>{d.alias ? `${d.alias} — ` : ''}{d.direccion} ({d.localidad})</option>
                    ))}
                  </select>
                </div>
              )}

              <div>
                <label style={{ fontSize: '0.76rem', color: '#94a3b8', display: 'block', marginBottom: '4px' }}>Dirección exacta de entrega</label>
                <input
                  type="text"
                  required
                  value={direccionManual}
                  onChange={(e) => setDireccionManual(e.target.value)}
                  placeholder="Calle, altura y entre calles"
                  className="pmv2-input"
                />
              </div>

              {(() => {
                const escSel = (modalCampana.escalones || []).find(e => e.key === modalidadElegida) || { final_caja: modalCampana.precio_plano?.final_caja || 0 };
                const est = calcularEstimadoBeneficiosPublico(modalCampana, cantidadCajas, escSel.final_caja);
                return (
                  <div className="pmv2-anchor-price">
                    <span className="pmv2-anchor-label">
                      Total puesto en La Plata ({cantidadCajas} caja/s · IVA inc.)
                    </span>
                    <span className="pmv2-anchor-val">{formatArs(est.totalFinal)}</span>
                    {est.ahorro > 0 && (
                      <span className="pmv2-anchor-sub" style={{ color: '#6ee7b7', fontWeight: 700 }}>
                        Ahorro aplicado: -{formatArs(est.ahorro)}
                        {est.dtoPrevPct > 0 ? ` (Preventa -${est.dtoPrevPct}% en ${est.cajasPrev} cj)` : ''}
                        {est.dtoVolPct > 0 ? ` (Volumen -${est.dtoVolPct}%)` : ''}
                      </span>
                    )}
                  </div>
                );
              })()}

              <button type="submit" disabled={submitting} className="pmv2-cta-btn">
                {submitting ? 'Confirmando...' : (ordenEditando ? 'Guardar cambios en mi reserva' : 'Confirmar compra')}
              </button>

              {ordenEditando && (
                <button
                  type="button"
                  onClick={() => handleCancelarReserva(ordenEditando)}
                  className="pmv2-tab-btn"
                  style={{ justifyContent: 'center', borderColor: 'rgba(239,68,68,0.4)', color: '#fca5a5' }}
                >
                  Cancelar mi reserva
                </button>
              )}
            </form>

            {/* Información secundaria estrictamente replegada por defecto */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.45rem', paddingTop: '0.25rem', borderTop: '1px solid rgba(255,255,255,0.08)' }}>
              <PoolMediaAcordeon
                fotos={modalCampana.fotos || []}
                videos={modalCampana.videos || []}
                audios={modalCampana.audios || []}
                certificados={modalCampana.certificados || []}
              />
              <PoolConsultasAcordeon
                consultas={modalCampana.consultas || []}
                submitting={enviandoConsulta}
                onEnviarPregunta={(txt) => enviarConsultaB2B(modalCampana, txt)}
              />
              {modalCampana.vidriera_productor && (modalCampana.vidriera_productor.descripcion_institucional || modalCampana.vidriera_productor.rne_numero || (modalCampana.vidriera_productor.certificaciones_badges || []).length > 0) && (
                <details className="pmv2-acc">
                  <summary className="pmv2-acc-btn" style={{ listStyle: 'none' }}>
                    <span>🏛️ Sobre el productor · {modalCampana.vidriera_productor.nombre_marca}</span>
                    <ChevronDown size={15} />
                  </summary>
                  <div className="pmv2-acc-panel" style={{ fontSize: '0.78rem', color: '#cbd5e1', display: 'flex', flexDirection: 'column', gap: '0.45rem' }}>
                    {modalCampana.vidriera_productor.descripcion_institucional && <div>{modalCampana.vidriera_productor.descripcion_institucional}</div>}
                    {modalCampana.vidriera_productor.planta_proceso_resumen && <div style={{ color: '#94a3b8' }}><strong style={{ color: '#e2e8f0' }}>Planta y proceso:</strong> {modalCampana.vidriera_productor.planta_proceso_resumen}</div>}
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.35rem' }}>
                      {modalCampana.vidriera_productor.rne_numero && <span style={{ padding: '2px 7px', borderRadius: '999px', background: 'rgba(16,185,129,0.16)', color: '#6ee7b7', fontSize: '0.7rem', fontWeight: 700 }}>RNE {modalCampana.vidriera_productor.rne_numero}</span>}
                      {modalCampana.vidriera_productor.rnpa_resumen && <span style={{ padding: '2px 7px', borderRadius: '999px', background: 'rgba(56,189,248,0.14)', color: '#bae6fd', fontSize: '0.7rem', fontWeight: 700 }}>RNPA {modalCampana.vidriera_productor.rnpa_resumen}</span>}
                      {(modalCampana.vidriera_productor.certificaciones_badges || []).map(b => (
                        <span key={b} style={{ padding: '2px 7px', borderRadius: '999px', background: 'rgba(139,92,246,0.18)', color: '#ddd6fe', fontSize: '0.7rem', fontWeight: 700 }}>{b}</span>
                      ))}
                    </div>
                    {modalCampana.vidriera_productor.video_institucional_url && (
                      <a href={modalCampana.vidriera_productor.video_institucional_url} target="_blank" rel="noreferrer" style={{ color: '#93c5fd', fontWeight: 700 }}>
                        Ver video institucional →
                      </a>
                    )}
                    {(modalCampana.vidriera_productor.fotos_planta || []).length > 0 && (
                      <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap' }}>
                        {modalCampana.vidriera_productor.fotos_planta.map(f => (
                          <img key={f.archivo_uid} src={resolvePoolMediaUrl(f.url_publica)} alt="" style={{ width: '76px', height: '56px', objectFit: 'cover', borderRadius: '8px', border: '1px solid rgba(255,255,255,0.12)' }} />
                        ))}
                      </div>
                    )}
                  </div>
                </details>
              )}
              <details className="pmv2-acc">
                <summary className="pmv2-acc-btn" style={{ listStyle: 'none' }}>
                  <span>📋 Ficha técnica, facturación y resguardo</span>
                  <ChevronDown size={15} />
                </summary>
                <div className="pmv2-acc-panel" style={{ fontSize: '0.77rem', color: '#94a3b8', display: 'flex', flexDirection: 'column', gap: '0.35rem' }}>
                  <div>Producto: <strong style={{ color: '#e2e8f0' }}>{modalCampana.producto_nombre}</strong> · {modalCampana.calibre_categoria || 'Estándar'} · {modalCampana.cosecha || 'Nueva cosecha'}</div>
                  <div>Estiba: {modalCampana.condiciones_estiba || 'Carga seca alimentaria'}</div>
                  {modalCampana.desglose_fiscal_publico?.resumen && (
                    <div><strong style={{ color: '#e2e8f0' }}>Facturación:</strong> {modalCampana.desglose_fiscal_publico.resumen}</div>
                  )}
                  <div>Resguardo: {modalCampana.regla_activacion_sena === 'AL_COMPLETAR_CUPO'
                    ? 'Garantía simétrica: reservás firme sin transferir dinero hasta completar el cupo mínimo del lote.'
                    : (modalCampana.nivel_confianza_cobro === 'NIVEL_2_INMEDIATO' ? 'Productor verificado (habilitación inmediata de transferencia)' : 'Protección Nivel 1: pagás recién cuando el transporte confirme carga y guía.')}</div>
                </div>
              </details>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
