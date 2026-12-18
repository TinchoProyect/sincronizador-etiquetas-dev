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
  Eye
} from 'lucide-react';
import Swal from 'sweetalert2';
import { fetchPoolB2B, formatArs, formatTiempoRestante, resolvePoolMediaUrl } from '../utils/poolApi';
import {
  esOrdenActivaPool,
  esOrdenEditablePorCliente,
  ordenRequiereAccionCliente,
  resolverEstadoVisualCampana,
  getToneBadgeStyle
} from '../utils/poolUiHelper';
import PoolEscalonesPrecioSelector from '../components/PoolEscalonesPrecioSelector';
import PoolMediaAcordeon from '../components/PoolMediaAcordeon';
import PoolConsultasAcordeon from '../components/PoolConsultasAcordeon';
import PoolTrackingStepper from '../components/PoolTrackingStepper';

export default function PoolMayoristaB2B({ profile }) {
  const [subTab, setSubTab] = useState('campanas');
  const [loading, setLoading] = useState(true);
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

  const cargarTodo = async () => {
    try {
      setLoading(true);
      setErrorMsg('');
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
      const enCartelera = ['PUBLICADA', 'CUPO_ALCANZADO_ABIERTA', 'PUBLICADA_PREVENTA', 'EN_TRANSITO', 'EN_TRANSITO_ORIGEN', 'CERRADA_PREVENTA_EN_TRANSITO', 'PAUSADA_POR_LAMDA'].includes(c.estado);
      const enRutaOPausada = ['EN_TRANSITO', 'EN_TRANSITO_ORIGEN', 'CERRADA_PREVENTA_EN_TRANSITO', 'PAUSADA_POR_LAMDA'].includes(c.estado);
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
      await fetchPoolB2B(`/b2b/campanas/${camp.slug}/consultas`, profile, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pregunta_texto: texto })
      });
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

  return (
    <div style={{ maxWidth: '1180px', margin: '0 auto', display: 'flex', flexDirection: 'column', gap: '1.1rem' }}>
      {/* Header */}
      <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: '0.85rem' }}>
        <div>
          <h1 style={{ margin: 0, fontSize: '1.5rem', fontWeight: 800, display: 'flex', alignItems: 'center', gap: '0.6rem' }}>
            <Layers size={24} style={{ color: '#a78bfa' }} /> Pool Mayorista
          </h1>
          <p style={{ margin: '0.2rem 0 0', fontSize: '0.86rem', color: 'var(--text-secondary)' }}>
            Compras directas a productor · entrega LAMDA
          </p>
        </div>

        <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center', flexWrap: 'wrap' }}>
          <button
            type="button"
            onClick={() => setSubTab('campanas')}
            style={{
              padding: '0.55rem 0.95rem',
              borderRadius: '10px',
              border: subTab === 'campanas' ? '1px solid #a78bfa' : '1px solid var(--border-glass)',
              background: subTab === 'campanas' ? 'rgba(124,58,237,0.22)' : 'var(--bg-card)',
              color: '#f8fafc',
              fontWeight: 700,
              cursor: 'pointer'
            }}
          >
            Ofertas Abiertas ({campanasAbiertas.length})
          </button>
          <button
            type="button"
            onClick={() => setSubTab('ordenes')}
            style={{
              padding: '0.55rem 0.95rem',
              borderRadius: '10px',
              border: subTab === 'ordenes' ? '1px solid #10b981' : '1px solid var(--border-glass)',
              background: subTab === 'ordenes' ? 'rgba(16,185,129,0.2)' : 'var(--bg-card)',
              color: '#f8fafc',
              fontWeight: 700,
              cursor: 'pointer',
              display: 'inline-flex',
              alignItems: 'center',
              gap: '0.45rem'
            }}
          >
            <span>Mis Reservas ({ordenesActivas.length})</span>
            {accionPendienteCount > 0 && (
              <span style={{
                background: '#f59e0b',
                color: '#0f172a',
                fontSize: '0.7rem',
                fontWeight: 900,
                padding: '1px 6px',
                borderRadius: '999px'
              }}>
                {accionPendienteCount} a pagar
              </span>
            )}
          </button>
          <button
            type="button"
            onClick={() => setMostrarGuia(v => !v)}
            title="Cómo funciona Pool Mayorista"
            style={{
              background: 'var(--bg-card)',
              border: '1px solid var(--border-glass)',
              color: '#c4b5fd',
              borderRadius: '10px',
              padding: '0.55rem 0.75rem',
              cursor: 'pointer',
              display: 'inline-flex',
              alignItems: 'center',
              gap: '0.35rem',
              fontSize: '0.8rem',
              fontWeight: 700
            }}
          >
            <HelpCircle size={15} /> ¿Cómo funciona?
          </button>
          <button type="button" onClick={cargarTodo} title="Actualizar" style={{ background: 'var(--bg-card)', border: '1px solid var(--border-glass)', color: '#cbd5e1', borderRadius: '10px', padding: '0.55rem', cursor: 'pointer' }}>
            <RefreshCw size={16} />
          </button>
        </div>
      </div>

      {/* Guía rápida 3 pasos en lenguaje comercial */}
      {mostrarGuia && (
        <div style={{
          background: 'rgba(124, 58, 237, 0.08)',
          border: '1px solid rgba(167, 139, 250, 0.28)',
          borderRadius: '14px',
          padding: '0.85rem 1rem',
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))',
          gap: '0.75rem'
        }}>
          <div style={{ fontSize: '0.8rem', color: '#e2e8f0' }}>
            <strong style={{ color: '#c4b5fd', display: 'block', marginBottom: '2px' }}>1. Reservás tus cajas</strong>
            Elegís cantidad sin transferir nada ahora. Podés sumar, bajar o cancelar mientras la compra esté abierta.
          </div>
          <div style={{ fontSize: '0.8rem', color: '#e2e8f0' }}>
            <strong style={{ color: '#6ee7b7', display: 'block', marginBottom: '2px' }}>2. Pagás directo al productor</strong>
            Al alcanzarse el cupo mínimo, se habilitan los datos bancarios del productor (te factura directo a tu CUIT).
          </div>
          <div style={{ fontSize: '0.8rem', color: '#e2e8f0' }}>
            <strong style={{ color: '#93c5fd', display: 'block', marginBottom: '2px' }}>3. Entrega LAMDA en tu local</strong>
            Recibimos el lote en depósito La Plata, controlamos calidad y te lo llevamos en tu reparto (flete incluido).
          </div>
        </div>
      )}

      {loading && (
        <div className="spinner-container" style={{ minHeight: '220px' }}>
          <Loader2 className="spinner" />
          <p style={{ color: 'var(--text-secondary)' }}>Cargando ofertas de Pool Mayorista...</p>
        </div>
      )}

      {!loading && errorMsg && (
        <div style={{ background: 'rgba(239,68,68,0.12)', border: '1px solid rgba(239,68,68,0.35)', borderRadius: '12px', padding: '1rem', color: '#fca5a5' }}>
          {errorMsg}
        </div>
      )}

      {!loading && !errorMsg && subTab === 'campanas' && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(340px, 1fr))', gap: '1.1rem' }}>
          {campanasAbiertas.length === 0 && (
            <div style={{ background: 'var(--bg-card)', border: '1px solid var(--border-glass)', borderRadius: '14px', padding: '2rem', color: 'var(--text-secondary)' }}>
              No hay compras grupales abiertas en este momento. Podés revisar el seguimiento de tus compras anteriores en <strong>Mis Reservas</strong>.
            </div>
          )}

          {campanasAbiertas.map((c) => {
            const vis = resolverEstadoVisualCampana(c);
            const badgeStyle = getToneBadgeStyle(vis.badgeTone);
            const fotoUrl = c.fotos?.[0]?.url ? resolvePoolMediaUrl(c.fotos[0].url) : '';
            const trActiva = reservaActivaPorCampana.get(Number(c.id)) || null;
            const ordActiva = trActiva?.orden || null;
            const ordEditable = ordActiva ? esOrdenEditablePorCliente(ordActiva, c) : false;

            return (
              <div key={c.id} style={{
                background: 'var(--bg-card)',
                border: ordActiva ? '1px solid rgba(16,185,129,0.45)' : '1px solid var(--border-glass)',
                borderRadius: '16px',
                overflow: 'hidden',
                display: 'flex',
                flexDirection: 'column'
              }}>
                {fotoUrl && (
                  <img src={fotoUrl} alt={c.producto_nombre} style={{ width: '100%', height: '185px', objectFit: 'cover', display: 'block' }} />
                )}
                <div style={{ padding: '1.05rem', display: 'flex', flexDirection: 'column', gap: '0.75rem', flex: 1 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
                    <span style={{ fontSize: '0.74rem', fontWeight: 800, color: '#fbbf24', textTransform: 'uppercase' }}>
                      {c.productor?.nombre_marca} · {c.origen_texto}
                    </span>
                    <span style={{ ...badgeStyle, fontSize: '0.72rem', fontWeight: 800, padding: '2px 9px', borderRadius: '999px' }}>
                      {vis.badgeTexto}
                    </span>
                  </div>

                  <div>
                    <h3 style={{ margin: 0, fontSize: '1.12rem', fontWeight: 800, color: '#f8fafc' }}>{c.titulo_comercial}</h3>
                    <div style={{ fontSize: '0.82rem', color: 'var(--text-secondary)', marginTop: '0.25rem' }}>
                      {c.tipo_envase} · Arribo est. La Plata:{' '}
                      <strong style={{ color: '#e2e8f0' }}>
                        {c.fecha_llegada_estimada ? new Date(c.fecha_llegada_estimada).toLocaleDateString('es-AR', { day: '2-digit', month: 'short' }) : 'A confirmar'}
                      </strong>
                      {c.disponibles_hasta_maximo !== null && (
                        <> · Quedan <strong style={{ color: '#6ee7b7' }}>{c.disponibles_hasta_maximo}</strong> cajas</>
                      )}
                    </div>
                  </div>

                  {/* Decisión principal austera: SOLO los 3 precios finales */}
                  <PoolEscalonesPrecioSelector
                    escalones={c.escalones || []}
                    selectedModalidad={getDefaultTierForCampana(c)}
                    onSelect={(key) => setSelectedTierMap(prev => ({ ...prev, [c.id]: key }))}
                    pesoCajaKg={c.peso_neto_caja_kg}
                  />

                  {/* Acordeones replegados por defecto (Cero Boeing 777) */}
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '0.45rem' }}>
                    <PoolMediaAcordeon
                      fotos={c.fotos || []}
                      videos={c.videos || []}
                      audios={c.audios || []}
                      certificados={c.certificados || []}
                    />
                    <PoolConsultasAcordeon
                      consultas={c.consultas || []}
                      submitting={enviandoConsulta}
                      onEnviarPregunta={(txt) => enviarConsultaB2B(c, txt)}
                    />
                    <details style={{ borderRadius: '10px', border: '1px solid rgba(255,255,255,0.1)', background: 'rgba(15,23,42,0.45)', padding: '0.55rem 0.75rem' }}>
                      <summary style={{ fontSize: '0.78rem', fontWeight: 700, color: '#cbd5e1', cursor: 'pointer' }}>
                        📋 Ficha técnica y condiciones del envío
                      </summary>
                      <div style={{ marginTop: '0.5rem', fontSize: '0.76rem', color: '#94a3b8', display: 'grid', gap: '0.25rem' }}>
                        <div>Producto: {c.producto_nombre} · {c.calibre_categoria || 'Estándar'} · Cosecha {c.cosecha || 'Actual'}</div>
                        <div>Estiba / condiciones: {c.condiciones_estiba || 'Carga seca alimentaria'}</div>
                        <div>Resguardo de cobro: {c.nivel_confianza_cobro === 'NIVEL_2_INMEDIATO' ? 'Productor verificado (cobro directo)' : 'Protección Nivel 1: pagás recién al emitirse la guía de carga.'}</div>
                      </div>
                    </details>
                  </div>

                  {ordActiva && (
                    <div style={{
                      background: 'rgba(16,185,129,0.12)',
                      border: '1px solid rgba(16,185,129,0.38)',
                      borderRadius: '10px',
                      padding: '0.65rem 0.8rem',
                      fontSize: '0.82rem',
                      color: '#d1fae5'
                    }}>
                      <div style={{ fontWeight: 800, display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
                        <CheckCircle2 size={15} style={{ color: '#34d399' }} />
                        Tu reserva activa: {ordActiva.cantidad_cajas} caja(s) ({ordActiva.kilos_totales} kg)
                      </div>
                      <div style={{ fontSize: '0.76rem', color: '#a7f3d0', marginTop: '2px' }}>
                        Total final: {formatArs(ordActiva.total_final)} · {ordActiva.codigo_orden}
                      </div>
                    </div>
                  )}

                  <div style={{ marginTop: 'auto', paddingTop: '0.25rem', display: 'flex', flexDirection: 'column', gap: '0.45rem' }}>
                    {ordActiva ? (
                      <>
                        {ordEditable && (
                          <button
                            type="button"
                            onClick={() => abrirModalReserva(c, trActiva)}
                            style={{
                              width: '100%',
                              padding: '0.72rem 1rem',
                              borderRadius: '10px',
                              border: 'none',
                              background: 'linear-gradient(90deg, #7c3aed, #2563eb)',
                              color: '#fff',
                              fontWeight: 800,
                              cursor: 'pointer',
                              display: 'inline-flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                              gap: '0.45rem'
                            }}
                          >
                            <PencilLine size={16} /> Modificar mi reserva
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => setSubTab('ordenes')}
                          style={{
                            width: '100%',
                            padding: '0.6rem 0.9rem',
                            borderRadius: '10px',
                            border: '1px solid rgba(16,185,129,0.4)',
                            background: 'rgba(16,185,129,0.1)',
                            color: '#6ee7b7',
                            fontWeight: 700,
                            fontSize: '0.84rem',
                            cursor: 'pointer',
                            display: 'inline-flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            gap: '0.4rem'
                          }}
                        >
                          <Eye size={15} /> Ver seguimiento
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        disabled={!vis.puedeReservar}
                        onClick={() => abrirModalReserva(c)}
                        style={{
                          width: '100%',
                          padding: '0.72rem 1rem',
                          borderRadius: '10px',
                          border: 'none',
                          background: vis.puedeReservar ? 'linear-gradient(90deg, #7c3aed, #2563eb)' : 'rgba(255,255,255,0.08)',
                          color: '#fff',
                          fontWeight: 800,
                          cursor: vis.puedeReservar ? 'pointer' : 'not-allowed',
                          display: 'inline-flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          gap: '0.45rem'
                        }}
                      >
                        <Package size={16} />
                        {vis.ctaLabel}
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

      {/* Modal de Reserva / Edición de Participación */}
      {modalCampana && (
        <div style={{
          position: 'fixed', inset: 0, background: 'rgba(2,6,23,0.78)', backdropFilter: 'blur(6px)',
          zIndex: 1200, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '1rem'
        }}>
          <form onSubmit={handleGuardarModal} style={{
            background: 'hsl(222, 47%, 10%)', border: '1px solid rgba(167,139,250,0.4)',
            borderRadius: '16px', maxWidth: '480px', width: '100%', padding: '1.25rem',
            display: 'flex', flexDirection: 'column', gap: '0.85rem'
          }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <h3 style={{ margin: 0, fontSize: '1.1rem' }}>
                {ordenEditando ? `Modificar reserva · ${modalCampana.productor?.nombre_marca}` : `Reservar · ${modalCampana.productor?.nombre_marca}`}
              </h3>
              <button type="button" onClick={() => { setModalCampana(null); setOrdenEditando(null); }} style={{ background: 'none', border: 'none', color: '#94a3b8', fontSize: '1.25rem', cursor: 'pointer' }}>✕</button>
            </div>
            <div style={{ fontSize: '0.84rem', color: '#cbd5e1' }}>
              <strong>{clienteB2B?.razon_social || profile?.nombre_empresa}</strong> · Caja de {modalCampana.peso_neto_caja_kg} kg
            </div>
            {!clienteB2B?.cuit && !ordenEditando && (
              <div>
                <label style={{ fontSize: '0.78rem', color: '#94a3b8', display: 'block', marginBottom: '4px' }}>CUIT para facturación directa del productor (11 dígitos)</label>
                <input
                  type="text"
                  required
                  value={cuitInput}
                  onChange={(e) => setCuitInput(e.target.value)}
                  placeholder="Ej: 30717164799"
                  style={{ width: '100%', padding: '0.6rem', borderRadius: '8px', border: '1px solid rgba(255,255,255,0.16)', background: '#0f172a', color: '#fff' }}
                />
              </div>
            )}
            <div>
              <label style={{ fontSize: '0.78rem', color: '#94a3b8', display: 'block', marginBottom: '4px' }}>
                Cantidad de cajas ({modalCampana.peso_neto_caja_kg} kg c/u · máx. {maxCajasModal})
              </label>
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.65rem' }}>
                <button
                  type="button"
                  onClick={() => setCantidadCajas(q => Math.max(1, Number(q) - 1))}
                  style={{ width: '42px', height: '42px', borderRadius: '8px', border: '1px solid rgba(255,255,255,0.16)', background: '#0f172a', color: '#fff', fontSize: '1.25rem', cursor: 'pointer' }}
                >
                  -
                </button>
                <input
                  type="number"
                  min="1"
                  max={maxCajasModal}
                  required
                  value={cantidadCajas}
                  onChange={(e) => setCantidadCajas(Math.min(maxCajasModal, Math.max(1, parseInt(e.target.value || '1', 10))))}
                  style={{ flex: 1, padding: '0.6rem', borderRadius: '8px', border: '1px solid rgba(255,255,255,0.16)', background: '#0f172a', color: '#fff', fontSize: '1rem', fontWeight: 700, textAlign: 'center' }}
                />
                <button
                  type="button"
                  onClick={() => setCantidadCajas(q => Math.min(maxCajasModal, Number(q) + 1))}
                  style={{ width: '42px', height: '42px', borderRadius: '8px', border: '1px solid rgba(255,255,255,0.16)', background: '#0f172a', color: '#fff', fontSize: '1.25rem', cursor: 'pointer' }}
                >
                  +
                </button>
              </div>
            </div>
            {domicilios.length > 0 && (
              <div>
                <label style={{ fontSize: '0.78rem', color: '#94a3b8', display: 'block', marginBottom: '4px' }}>Domicilio de entrega en La Plata</label>
                <select
                  value={domicilioId}
                  onChange={(e) => {
                    setDomicilioId(e.target.value);
                    const found = domicilios.find(d => String(d.id) === e.target.value);
                    if (found) setDireccionManual(found.direccion);
                  }}
                  style={{ width: '100%', padding: '0.6rem', borderRadius: '8px', border: '1px solid rgba(255,255,255,0.16)', background: '#0f172a', color: '#fff' }}
                >
                  {domicilios.map(d => (
                    <option key={d.id} value={d.id}>{d.alias ? `${d.alias} — ` : ''}{d.direccion} ({d.localidad})</option>
                  ))}
                </select>
              </div>
            )}
            <div>
              <label style={{ fontSize: '0.78rem', color: '#94a3b8', display: 'block', marginBottom: '4px' }}>Dirección exacta de entrega</label>
              <input
                type="text"
                required
                value={direccionManual}
                onChange={(e) => setDireccionManual(e.target.value)}
                placeholder="Calle, altura y entre calles en La Plata"
                style={{ width: '100%', padding: '0.6rem', borderRadius: '8px', border: '1px solid rgba(255,255,255,0.16)', background: '#0f172a', color: '#fff' }}
              />
            </div>
            {!ordenEditando && modalCampana.escalones && (
              <PoolEscalonesPrecioSelector
                escalones={modalCampana.escalones}
                selectedModalidad={modalidadElegida}
                onSelect={setModalidadElegida}
                pesoCajaKg={modalCampana.peso_neto_caja_kg}
              />
            )}
            {(() => {
              const escSel = (modalCampana.escalones || []).find(e => e.key === modalidadElegida) || { final_caja: modalCampana.precio_plano.final_caja };
              const totCalc = Number(cantidadCajas) * Number(escSel.final_caja || modalCampana.precio_plano.final_caja);
              return (
                <div style={{ background: 'rgba(16,185,129,0.1)', border: '1px solid rgba(16,185,129,0.3)', borderRadius: '10px', padding: '0.75rem', fontSize: '0.84rem' }}>
                  <div>Total por {cantidadCajas} caja(s) (IVA {modalCampana.precio_plano.alicuota_iva}% incl.):</div>
                  <div style={{ color: '#6ee7b7', fontWeight: 900, fontSize: '1.05rem', marginTop: '2px' }}>
                    {formatArs(totCalc)}
                  </div>
                </div>
              );
            })()}
            <button type="submit" disabled={submitting} style={{
              background: 'linear-gradient(90deg, #7c3aed, #10b981)', border: 'none', borderRadius: '10px',
              padding: '0.8rem', color: '#fff', fontWeight: 800, cursor: 'pointer'
            }}>
              {submitting ? 'Guardando...' : (ordenEditando ? 'Guardar cambios en mi reserva' : 'Confirmar participación')}
            </button>
            {ordenEditando && (
              <button
                type="button"
                onClick={() => handleCancelarReserva(ordenEditando)}
                style={{
                  background: 'rgba(239,68,68,0.12)',
                  border: '1px solid rgba(239,68,68,0.35)',
                  borderRadius: '10px',
                  padding: '0.6rem',
                  color: '#fca5a5',
                  fontWeight: 700,
                  fontSize: '0.82rem',
                  cursor: 'pointer'
                }}
              >
                Cancelar mi reserva
              </button>
            )}
          </form>
        </div>
      )}
    </div>
  );
}
