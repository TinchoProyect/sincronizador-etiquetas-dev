import React, { useState, useEffect } from 'react';
import { Loader2, ArrowLeft, ArrowRight, CheckCircle2, Clock, MapPin, ShieldCheck, Send } from 'lucide-react';
import Swal from 'sweetalert2';
import { fetchPoolPublic, formatArs, formatTiempoRestante, resolvePoolMediaUrl } from '../utils/poolApi';
import { resolverEstadoVisualCampana, calcularEstimadoBeneficiosPublico, getToneBadgeStyle } from '../utils/poolUiHelper';
import PoolEscalonesPrecioSelector from '../components/PoolEscalonesPrecioSelector';
import PoolMapaPalletSelector from '../components/PoolMapaPalletSelector';
import PoolMediaAcordeon from '../components/PoolMediaAcordeon';
import PoolConsultasAcordeon from '../components/PoolConsultasAcordeon';
import PoolTrackingStepper from '../components/PoolTrackingStepper';

export default function PoolProspectoPublico({ path }) {
  const rawPath = path || window.location.pathname || window.location.hash || '';
  const searchParams = new URLSearchParams(window.location.search || '');
  const invToken = searchParams.get('inv') || '';

  const ordenMatch = rawPath.match(/\/pool\/orden\/([^/?#]+)/i);
  const campanaMatch = rawPath.match(/\/pool\/campana\/([^/?#]+)/i);
  const trackingTokenUrl = ordenMatch ? ordenMatch[1] : '';
  const campanaSlug = campanaMatch ? campanaMatch[1] : '';

  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState('');
  const [campanaData, setCampanaData] = useState(null);
  const [trackingData, setTrackingData] = useState(null);
  const [trackingTokenActivo, setTrackingTokenActivo] = useState(trackingTokenUrl);

  // Wizard fullscreen 1 acción por paso (0 = Landing Campaña, 1 = CUIT, 2 = Comercio + Dirección La Plata, 3 = Cantidad / OTP)
  const [wizardStep, setWizardStep] = useState(0);
  const [cuit, setCuit] = useState('');
  const [cuitStatus, setCuitStatus] = useState(null);
  const [razonSocial, setRazonSocial] = useState('');
  const [nombreFantasia, setNombreFantasia] = useState('');
  const [condicionIva, setCondicionIva] = useState('Responsable Inscripto');
  const [contactoNombre, setContactoNombre] = useState('');
  const [contactoWhatsapp, setContactoWhatsapp] = useState('');
  const [direccion, setDireccion] = useState('');
  const [geoResult, setGeoResult] = useState(null);
  const [cantidadCajas, setCantidadCajas] = useState(1);
  const [modalidadPago, setModalidadPago] = useState('PAGO_ANTICIPADO_TOTAL');
  const [enviandoConsulta, setEnviandoConsulta] = useState(false);
  const [otpCode, setOtpCode] = useState('');
  const [otpEnviado, setOtpEnviado] = useState(false);
  const [debugOtpLab, setDebugOtpLab] = useState('');
  const [reenvioEstado, setReenvioEstado] = useState(null);
  const [submitting, setSubmitting] = useState(false);

  const cargarVista = async () => {
    try {
      setLoading(true);
      setErrorMsg('');
      if (trackingTokenActivo) {
        const res = await fetchPoolPublic(`/tracking/${encodeURIComponent(trackingTokenActivo)}`);
        setTrackingData(res.data);
      } else if (campanaSlug) {
        const qs = invToken ? `?inv=${encodeURIComponent(invToken)}` : '';
        const res = await fetchPoolPublic(`/campana/${encodeURIComponent(campanaSlug)}${qs}`);
        setCampanaData(res.data);
        const firstEsc = (res.data?.campana?.escalones || []).find(e => e.habilitado);
        if (firstEsc) setModalidadPago(firstEsc.key);
        if (res.data?.invitacion?.destinatario_label) {
          setNombreFantasia(res.data.invitacion.destinatario_label);
        }
        if (res.data?.invitacion?.destinatario_contacto) {
          setContactoWhatsapp(res.data.invitacion.destinatario_contacto);
        }
      } else {
        setErrorMsg('Enlace de Pool Mayorista inválido.');
      }
    } catch (err) {
      setErrorMsg(err.message || 'No se pudo cargar la información.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    cargarVista();
  }, [trackingTokenActivo, campanaSlug]);

  useEffect(() => {
    if (!trackingTokenActivo) return;
    const t = setInterval(() => {
      fetchPoolPublic(`/tracking/${encodeURIComponent(trackingTokenActivo)}`)
        .then(r => setTrackingData(r.data))
        .catch(() => {});
    }, 30000);
    return () => clearInterval(t);
  }, [trackingTokenActivo]);

  const consultarCuit = async () => {
    const clean = cuit.replace(/\D/g, '');
    if (clean.length !== 11) return;
    try {
      setSubmitting(true);
      setReenvioEstado(null);
      const qs = campanaSlug ? `?slug=${encodeURIComponent(campanaSlug)}` : '';
      const res = await fetchPoolPublic(`/prospecto/lookup-cuit/${clean}${qs}`);
      setCuitStatus(res);
      if (res.ya_tiene_reserva_activa) {
        setRazonSocial('');
        return;
      }
      if (res.es_cliente_b2b_existente) {
        setRazonSocial(res.cliente_b2b?.razon_social || res.cliente_b2b?.nombre || '');
        setNombreFantasia(res.cliente_b2b?.nombre || '');
        setCondicionIva(res.cliente_b2b?.condicion_iva || 'Responsable Inscripto');
      } else if (res.arca?.razon_social) {
        setRazonSocial(res.arca.razon_social);
        setCondicionIva(res.arca.condicion_iva || 'Monotributo');
      }
    } catch (_) {
    } finally {
      setSubmitting(false);
    }
  };

  const reenviarEnlacePorCuit = async () => {
    const clean = cuit.replace(/\D/g, '');
    if (clean.length !== 11 || !campanaSlug) return;
    try {
      setSubmitting(true);
      const res = await fetchPoolPublic(`/campana/${encodeURIComponent(campanaSlug)}/reenviar-link-reserva`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ cuit: clean })
      });
      setReenvioEstado(res);
    } catch (err) {
      setReenvioEstado({ enviado: false, mensaje: err.message || 'No pudimos reenviar el enlace.' });
    } finally {
      setSubmitting(false);
    }
  };

  const buscarGeo = async () => {
    if (direccion.trim().length < 5) return;
    try {
      const res = await fetchPoolPublic(`/prospecto/geocodificar?q=${encodeURIComponent(direccion)}`);
      setGeoResult(res.data || null);
    } catch (_) {}
  };

  const solicitarOtp = async () => {
    try {
      setSubmitting(true);
      const res = await fetchPoolPublic('/prospecto/otp/solicitar', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ slug: campanaSlug, whatsapp: contactoWhatsapp })
      });
      setOtpEnviado(true);
      if (res.data?.debug_otp_lab) setDebugOtpLab(res.data.debug_otp_lab);
    } catch (err) {
      setErrorMsg(err.message);
    } finally {
      setSubmitting(false);
    }
  };

  const confirmarReservaProspecto = async () => {
    try {
      setSubmitting(true);
      setErrorMsg('');
      const res = await fetchPoolPublic(`/campana/${encodeURIComponent(campanaSlug)}/reservar-prospecto`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          inv_token: invToken || undefined,
          otp_code: invToken ? undefined : otpCode,
          comprador_cuit: cuit,
          comprador_razon_social: razonSocial,
          comprador_nombre_fantasia: nombreFantasia || razonSocial,
          comprador_condicion_iva: condicionIva,
          contacto_nombre: contactoNombre || nombreFantasia || razonSocial,
          contacto_whatsapp: contactoWhatsapp,
          entrega_direccion: direccion,
          entrega_localidad: geoResult?.localidad || 'La Plata',
          entrega_latitud: geoResult?.lat ?? null,
          entrega_longitud: geoResult?.lng ?? null,
          cantidad_cajas: Number(cantidadCajas),
          modalidad_pago: modalidadPago
        })
      });
      const tok = res.data?.tracking_token;
      if (tok) {
        window.history.replaceState({}, '', `/pool/orden/${tok}`);
        setTrackingTokenActivo(tok);
      }
    } catch (err) {
      setErrorMsg(err.message || 'No se pudo completar la reserva.');
    } finally {
      setSubmitting(false);
    }
  };

  const subirComprobantePublico = async ({ file, referencia, hito_id }) => {
    const fd = new FormData();
    fd.append('archivo', file);
    if (referencia) fd.append('referencia', referencia);
    if (hito_id) fd.append('hito_id', String(hito_id));
    await fetchPoolPublic(`/tracking/${encodeURIComponent(trackingTokenActivo)}/comprobante`, {
      method: 'POST',
      body: fd
    });
    await cargarVista();
  };

  const enviarConsultaPublica = async (texto) => {
    try {
      setEnviandoConsulta(true);
      await fetchPoolPublic(`/campana/${encodeURIComponent(campanaSlug)}/consultas-publicas`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pregunta_texto: texto, inv_token: invToken || undefined })
      });
      await cargarVista();
      return true;
    } catch (err) {
      Swal.fire('Error', err.message, 'error');
      return false;
    } finally {
      setEnviandoConsulta(false);
    }
  };

  const modificarReservaPublica = async (_orden, payload) => {
    await fetchPoolPublic(`/tracking/${encodeURIComponent(trackingTokenActivo)}/modificar`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    await cargarVista();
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

  const cancelarReservaPublica = async (orden) => {
    const conf = await Swal.fire({
      title: `¿Cancelar tu reserva ${orden.codigo_orden}?`,
      text: 'Las cajas volverán al cupo disponible de la compra grupal y no tenés ningún cargo.',
      icon: 'warning',
      showCancelButton: true,
      confirmButtonText: 'Sí, cancelar reserva',
      cancelButtonText: 'Volver',
      background: 'hsl(222, 47%, 11%)',
      color: '#f8fafc'
    });
    if (!conf.isConfirmed) return;
    await fetchPoolPublic(`/tracking/${encodeURIComponent(trackingTokenActivo)}/cancelar`, {
      method: 'POST'
    });
    await cargarVista();
  };

  if (loading) {
    return (
      <div className="spinner-container" style={{ minHeight: '100dvh', width: '100vw' }}>
        <Loader2 className="spinner" />
        <p style={{ color: 'var(--text-secondary)' }}>Cargando Pool Mayorista LAMDA...</p>
      </div>
    );
  }

  if (trackingTokenActivo && trackingData) {
    return (
      <div style={{ minHeight: '100dvh', padding: '1rem', maxWidth: '720px', margin: '0 auto', display: 'flex', flexDirection: 'column', gap: '1rem' }}>
        <header style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '0.5rem 0' }}>
          <img src="/logo_LAMDA.png?v=4" alt="LAMDA" style={{ height: '30px', objectFit: 'contain' }} />
          <span style={{ fontSize: '0.78rem', fontWeight: 700, color: '#6ee7b7' }}>Seguimiento en vivo</span>
        </header>
        <PoolTrackingStepper
          trackingData={trackingData}
          onUploadComprobante={subirComprobantePublico}
          onModificarReserva={modificarReservaPublica}
          onCancelarReserva={cancelarReservaPublica}
        />
      </div>
    );
  }

  const c = campanaData?.campana;
  const reqOtp = Boolean(campanaData?.requiere_otp_whatsapp);
  if (!c) {
    return (
      <div style={{ minHeight: '100dvh', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '1.5rem' }}>
        <div style={{ background: 'var(--bg-card)', border: '1px solid rgba(239,68,68,0.4)', borderRadius: '14px', padding: '1.5rem', maxWidth: '420px', color: '#fca5a5' }}>
          {errorMsg || 'Campaña no disponible.'}
        </div>
      </div>
    );
  }

  const fotoUrl = c.fotos?.[0]?.url ? resolvePoolMediaUrl(c.fotos[0].url) : '';
  const totalPasos = 3;
  const vis = resolverEstadoVisualCampana(c);
  const badgeStyle = getToneBadgeStyle(vis.badgeTone);

  // Pantalla 0: Presentación de la campaña
  if (wizardStep === 0) {
    return (
      <div style={{ minHeight: '100dvh', maxWidth: '580px', margin: '0 auto', padding: '1rem', display: 'flex', flexDirection: 'column', gap: '1rem' }}>
        <header style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem' }}>
          <img src="/logo_LAMDA.png?v=4" alt="LAMDA" style={{ height: '28px', objectFit: 'contain' }} />
          <div style={{ textAlign: 'right' }}>
            <div style={{ fontSize: '0.8rem', color: '#e9d5ff', fontWeight: 800 }}>Pool Mayorista</div>
            <div style={{ fontSize: '0.7rem', color: 'var(--text-secondary)' }}>Compras directas a productor · entrega LAMDA</div>
          </div>
        </header>

        <div style={{ background: 'var(--bg-card)', border: '1px solid var(--border-glass)', borderRadius: '16px', overflow: 'hidden' }}>
          {fotoUrl && <img src={fotoUrl} alt={c.producto_nombre} style={{ width: '100%', height: '210px', objectFit: 'cover', display: 'block' }} />}
          <div style={{ padding: '1.15rem', display: 'flex', flexDirection: 'column', gap: '0.85rem' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
              <span style={{ fontSize: '0.78rem', fontWeight: 800, color: '#fbbf24', textTransform: 'uppercase' }}>
                {c.productor?.nombre_marca} · {c.origen_texto}
              </span>
              <span style={{ ...badgeStyle, fontSize: '0.72rem', fontWeight: 800, padding: '2px 9px', borderRadius: '999px' }}>
                {vis.badgeTexto}
              </span>
            </div>
            <div>
              <h1 style={{ margin: 0, fontSize: '1.22rem', fontWeight: 900 }}>{c.producto_nombre}</h1>
              <div style={{ fontSize: '0.83rem', color: 'var(--text-secondary)', marginTop: '4px' }}>
                {c.tipo_envase} · Llega est. La Plata:{' '}
                <strong style={{ color: '#e2e8f0' }}>
                  {c.fecha_llegada_estimada ? new Date(c.fecha_llegada_estimada).toLocaleDateString('es-AR', { day: '2-digit', month: 'short' }) : 'A confirmar'}
                </strong>
                {c.disponibles_hasta_maximo !== null && (
                  <> · Quedan <strong style={{ color: '#6ee7b7' }}>{c.disponibles_hasta_maximo}</strong> cajas</>
                )}
              </div>
            </div>

            {c.preventa?.activa && (
              <div style={{ fontSize: '0.75rem', fontWeight: 800, color: '#fde68a', background: 'rgba(245,158,11,0.14)', border: '1px solid rgba(245,158,11,0.35)', borderRadius: '8px', padding: '0.35rem 0.65rem' }}>
                🚀 Preventa activa: -{c.preventa.descuento_pct}% en las próximas {c.preventa.cajas_disponibles} caja(s)
              </div>
            )}

            <PoolMapaPalletSelector variant="mini-strip" campana={c} />

            <PoolEscalonesPrecioSelector
              escalones={c.escalones || []}
              selectedModalidad={modalidadPago}
              onSelect={setModalidadPago}
              pesoCajaKg={c.peso_neto_caja_kg}
            />

            {c.vidriera_productor && (c.vidriera_productor.descripcion_institucional || c.vidriera_productor.rne_numero || (c.vidriera_productor.certificaciones_badges || []).length > 0) && (
              <details className="pmv2-acc">
                <summary className="pmv2-acc-btn" style={{ listStyle: 'none' }}>
                  <span>🏛️ Sobre el productor · {c.vidriera_productor.nombre_marca}</span>
                </summary>
                <div className="pmv2-acc-panel" style={{ fontSize: '0.78rem', color: '#cbd5e1', display: 'flex', flexDirection: 'column', gap: '0.4rem' }}>
                  {c.vidriera_productor.descripcion_institucional && <div>{c.vidriera_productor.descripcion_institucional}</div>}
                  {c.vidriera_productor.planta_proceso_resumen && <div style={{ color: '#94a3b8' }}><strong>Planta:</strong> {c.vidriera_productor.planta_proceso_resumen}</div>}
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.35rem' }}>
                    {c.vidriera_productor.rne_numero && <span style={{ padding: '2px 7px', borderRadius: '999px', background: 'rgba(16,185,129,0.16)', color: '#6ee7b7', fontSize: '0.7rem', fontWeight: 700 }}>RNE {c.vidriera_productor.rne_numero}</span>}
                    {(c.vidriera_productor.certificaciones_badges || []).map(b => (
                      <span key={b} style={{ padding: '2px 7px', borderRadius: '999px', background: 'rgba(139,92,246,0.18)', color: '#ddd6fe', fontSize: '0.7rem', fontWeight: 700 }}>{b}</span>
                    ))}
                  </div>
                </div>
              </details>
            )}

            <PoolMediaAcordeon
              fotos={c.fotos || []}
              videos={c.videos || []}
              audios={c.audios || []}
              certificados={c.certificados || []}
            />
            <PoolConsultasAcordeon
              consultas={c.consultas || []}
              submitting={enviandoConsulta}
              onEnviarPregunta={enviarConsultaPublica}
            />
            <details className="pmv2-acc">
              <summary className="pmv2-acc-btn" style={{ listStyle: 'none' }}>
                <span>📋 Ficha técnica y condiciones del envío</span>
              </summary>
              <div className="pmv2-acc-panel" style={{ fontSize: '0.77rem', color: '#94a3b8' }}>
                <div>{c.calibre_categoria || c.producto_nombre} · Cosecha {c.cosecha || 'Actual'}</div>
                <div>Estiba: {c.condiciones_estiba || 'Carga seca alimentaria'}</div>
                {c.desglose_fiscal_publico?.resumen && <div>{c.desglose_fiscal_publico.resumen}</div>}
              </div>
            </details>

            {vis.puedeReservar ? (
              <button
                type="button"
                onClick={() => setWizardStep(1)}
                style={{
                  width: '100%', padding: '0.9rem', borderRadius: '12px', border: 'none',
                  background: 'linear-gradient(90deg, #7c3aed, #10b981)', color: '#fff',
                  fontWeight: 900, fontSize: '1rem', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '0.5rem'
                }}
              >
                {vis.ctaLabel} <ArrowRight size={18} />
              </button>
            ) : (
              <div style={{
                padding: '0.85rem',
                borderRadius: '12px',
                background: 'rgba(148,163,184,0.12)',
                border: '1px solid rgba(148,163,184,0.3)',
                color: '#cbd5e1',
                fontWeight: 700,
                textAlign: 'center',
                fontSize: '0.9rem'
              }}>
                {vis.ctaLabel}
              </div>
            )}
          </div>
        </div>
      </div>
    );
  }

  // Wizard Fullscreen 1 acción por pantalla (Pasos 1..3)
  const cuitBloqueadoDuplicado = Boolean(cuitStatus?.ya_tiene_reserva_activa);
  const cuitOk = !cuitBloqueadoDuplicado && cuit.replace(/\D/g, '').length === 11 && razonSocial.trim().length >= 3;
  const datosOk = contactoWhatsapp.replace(/\D/g, '').length >= 8 && direccion.trim().length >= 6;
  const paso3Ok = Number(cantidadCajas) >= 1 && (!reqOtp || /^\d{6}$/.test(otpCode.trim()));

  return (
    <div style={{
      minHeight: '100dvh', maxWidth: '520px', margin: '0 auto', padding: '1rem',
      display: 'flex', flexDirection: 'column', justifyContent: 'space-between', gap: '1rem'
    }}>
      {/* Cabecera Wizard */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
        <button
          type="button"
          onClick={() => setWizardStep(prev => Math.max(0, prev - 1))}
          style={{
            background: 'rgba(255,255,255,0.06)', border: '1px solid var(--border-glass)', color: '#fff',
            borderRadius: '10px', padding: '0.55rem 0.9rem', fontWeight: 700, cursor: 'pointer',
            display: 'inline-flex', alignItems: 'center', gap: '0.35rem'
          }}
        >
          <ArrowLeft size={16} /> Volver
        </button>
        <div style={{ textAlign: 'right' }}>
          <div style={{ fontSize: '0.75rem', color: '#c4b5fd', fontWeight: 800 }}>Paso {wizardStep} de {totalPasos}</div>
          <div style={{ fontSize: '0.78rem', color: 'var(--text-secondary)' }}>{c.productor?.nombre_marca}</div>
        </div>
      </div>

      {/* Cuerpo único del paso */}
      <div style={{ flex: 1, display: 'flex', flexDirection: 'column', justifyContent: 'center', gap: '1rem' }}>
        {wizardStep === 1 && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.85rem' }}>
            <h2 style={{ margin: 0, fontSize: '1.35rem' }}>¿Cuál es el CUIT de tu comercio?</h2>
            <p style={{ margin: 0, fontSize: '0.85rem', color: 'var(--text-secondary)' }}>
              El productor factura la mercadería directo a tu CUIT sin intermediarios.
            </p>
            <div style={{ display: 'flex', gap: '0.5rem' }}>
              <input
                type="text"
                inputMode="numeric"
                value={cuit}
                onChange={(e) => {
                  setCuit(e.target.value);
                  if (cuitStatus?.ya_tiene_reserva_activa) {
                    setCuitStatus(null);
                    setReenvioEstado(null);
                  }
                }}
                onBlur={consultarCuit}
                placeholder="CUIT (11 dígitos sin guiones)"
                style={{ flex: 1, padding: '0.85rem', borderRadius: '10px', border: '1px solid rgba(255,255,255,0.2)', background: '#0f172a', color: '#fff', fontSize: '1rem' }}
              />
              <button type="button" onClick={consultarCuit} style={{ padding: '0 1rem', borderRadius: '10px', border: '1px solid #a78bfa', background: 'rgba(124,58,237,0.2)', color: '#fff', fontWeight: 700, cursor: 'pointer' }}>
                Validar
              </button>
            </div>
            {cuitBloqueadoDuplicado ? (
              <div style={{ padding: '0.95rem', borderRadius: '12px', background: 'rgba(245,158,11,0.12)', border: '1px solid rgba(245,158,11,0.45)', fontSize: '0.84rem', color: '#fde68a', display: 'flex', flexDirection: 'column', gap: '0.65rem' }}>
                <div>
                  <strong>Este CUIT ya registra una reserva activa en esta compra grupal.</strong>
                  <div style={{ color: '#e2e8f0', marginTop: '4px', fontSize: '0.8rem' }}>
                    Por seguridad de tus datos, podés consultar el estado o modificar tus cajas únicamente desde tu enlace privado de seguimiento.
                  </div>
                </div>
                <button
                  type="button"
                  disabled={submitting}
                  onClick={reenviarEnlacePorCuit}
                  style={{
                    padding: '0.7rem 0.9rem',
                    borderRadius: '9px',
                    border: 'none',
                    background: 'linear-gradient(90deg, #7c3aed, #2563eb)',
                    color: '#fff',
                    fontWeight: 800,
                    fontSize: '0.82rem',
                    cursor: submitting ? 'not-allowed' : 'pointer',
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: '0.45rem'
                  }}
                >
                  <Send size={14} /> {submitting ? 'Enviando...' : 'Reenviar mi enlace de seguimiento por WhatsApp'}
                </button>
                {reenvioEstado && (
                  <div style={{ fontSize: '0.8rem', color: reenvioEstado.enviado ? '#6ee7b7' : '#fca5a5', fontWeight: 700 }}>
                    {reenvioEstado.enviado
                      ? `✓ Enviamos tu enlace privado al WhatsApp terminado en ${reenvioEstado.whatsapp_enmascarado}.`
                      : (reenvioEstado.mensaje || 'No pudimos reenviar el enlace.')}
                  </div>
                )}
              </div>
            ) : (
              <>
                {cuitStatus?.es_cliente_b2b_existente && (
                  <div style={{ padding: '0.75rem', borderRadius: '10px', background: 'rgba(16,185,129,0.14)', border: '1px solid rgba(16,185,129,0.4)', fontSize: '0.84rem', color: '#6ee7b7' }}>
                    ¡Ya sos cliente activo de LAMDA ({cuitStatus.cliente_b2b.codigo})! Podés continuar acá o ingresar directo al Portal B2B.
                  </div>
                )}
                <input
                  type="text"
                  value={razonSocial}
                  onChange={(e) => setRazonSocial(e.target.value)}
                  placeholder="Razón Social o Titular"
                  style={{ width: '100%', padding: '0.85rem', borderRadius: '10px', border: '1px solid rgba(255,255,255,0.18)', background: '#0f172a', color: '#fff', fontSize: '0.95rem' }}
                />
              </>
            )}
          </div>
        )}

        {wizardStep === 2 && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.85rem' }}>
            <h2 style={{ margin: 0, fontSize: '1.35rem' }}>¿Dónde entregamos en La Plata?</h2>
            <input
              type="text"
              value={nombreFantasia}
              onChange={(e) => setNombreFantasia(e.target.value)}
              placeholder="Nombre del local / dietética"
              style={{ width: '100%', padding: '0.8rem', borderRadius: '10px', border: '1px solid rgba(255,255,255,0.18)', background: '#0f172a', color: '#fff' }}
            />
            <input
              type="text"
              value={contactoNombre}
              onChange={(e) => setContactoNombre(e.target.value)}
              placeholder="Tu nombre"
              style={{ width: '100%', padding: '0.8rem', borderRadius: '10px', border: '1px solid rgba(255,255,255,0.18)', background: '#0f172a', color: '#fff' }}
            />
            <input
              type="tel"
              value={contactoWhatsapp}
              onChange={(e) => setContactoWhatsapp(e.target.value)}
              placeholder="WhatsApp (ej: 2215554321)"
              style={{ width: '100%', padding: '0.8rem', borderRadius: '10px', border: '1px solid rgba(255,255,255,0.18)', background: '#0f172a', color: '#fff' }}
            />
            <div style={{ display: 'flex', gap: '0.5rem' }}>
              <input
                type="text"
                value={direccion}
                onChange={(e) => setDireccion(e.target.value)}
                placeholder="Calle y altura en La Plata"
                style={{ flex: 1, padding: '0.8rem', borderRadius: '10px', border: '1px solid rgba(255,255,255,0.18)', background: '#0f172a', color: '#fff' }}
              />
              <button type="button" onClick={buscarGeo} style={{ padding: '0 0.85rem', borderRadius: '10px', border: '1px solid var(--border-glass)', background: 'rgba(255,255,255,0.06)', color: '#fff', cursor: 'pointer' }}>
                <MapPin size={16} />
              </button>
            </div>
            {geoResult?.lat && (
              <div style={{ fontSize: '0.78rem', color: '#6ee7b7' }}>
                📍 Ubicación validada: {geoResult.localidad || 'La Plata'} ({Number(geoResult.lat).toFixed(4)}, {Number(geoResult.lng).toFixed(4)})
              </div>
            )}
          </div>
        )}

        {wizardStep === 3 && (() => {
          const maxDisp = (c.disponibles_hasta_maximo !== null && c.disponibles_hasta_maximo !== undefined)
            ? Math.max(1, Number(c.disponibles_hasta_maximo))
            : 99;
          return (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.9rem' }}>
            <h2 style={{ margin: 0, fontSize: '1.35rem' }}>¿Cuántas cajas reservás?</h2>
            <PoolMapaPalletSelector
              variant="interactive"
              campana={c}
              cantidadSeleccionada={Number(cantidadCajas)}
              onChangeCantidad={(n) => setCantidadCajas(Math.min(maxDisp, Math.max(1, n)))}
              maxSeleccionable={maxDisp}
            />
            <div style={{ display: 'flex', alignItems: 'center', gap: '1rem' }}>
              <button type="button" onClick={() => setCantidadCajas(q => Math.max(1, q - 1))} style={{ width: '48px', height: '48px', borderRadius: '12px', border: '1px solid var(--border-glass)', background: '#0f172a', color: '#fff', fontSize: '1.4rem', cursor: 'pointer' }}>-</button>
              <div style={{ flex: 1, textAlign: 'center', fontSize: '1.8rem', fontWeight: 900 }}>
                {cantidadCajas} <span style={{ fontSize: '0.95rem', fontWeight: 600, color: 'var(--text-secondary)' }}>({cantidadCajas * c.peso_neto_caja_kg} kg)</span>
              </div>
              <button type="button" onClick={() => setCantidadCajas(q => Math.min(maxDisp, q + 1))} style={{ width: '48px', height: '48px', borderRadius: '12px', border: '1px solid var(--border-glass)', background: '#0f172a', color: '#fff', fontSize: '1.4rem', cursor: 'pointer' }}>+</button>
            </div>

            {(() => {
              const escSel = (c.escalones || []).find(e => e.key === modalidadPago) || { titulo: 'Precio elegido', final_caja: c.precio_plano.final_caja };
              const est = calcularEstimadoBeneficiosPublico(c, cantidadCajas, escSel.final_caja || c.precio_plano.final_caja);
              return (
                <div style={{ background: 'rgba(16,185,129,0.1)', border: '1px solid rgba(16,185,129,0.35)', borderRadius: '12px', padding: '0.9rem' }}>
                  <div style={{ fontSize: '0.8rem', color: '#cbd5e1' }}>
                    {escSel.titulo} · Precio consolidado La Plata (IVA inc.)
                  </div>
                  <div style={{ fontSize: '1.15rem', fontWeight: 900, color: '#6ee7b7', marginTop: '4px' }}>
                    Total Final: {formatArs(est.totalFinal)}
                  </div>
                  {est.ahorro > 0 && (
                    <div style={{ fontSize: '0.76rem', color: '#fde68a', marginTop: '3px', fontWeight: 700 }}>
                      Ahorro aplicado: -{formatArs(est.ahorro)}
                      {est.dtoPrevPct > 0 ? ` (Preventa -${est.dtoPrevPct}%)` : ''}
                      {est.dtoVolPct > 0 ? ` (Volumen -${est.dtoVolPct}%)` : ''}
                    </div>
                  )}
                </div>
              );
            })()}

            {reqOtp && (
              <div style={{ background: 'rgba(124,58,237,0.12)', border: '1px solid rgba(167,139,250,0.35)', borderRadius: '12px', padding: '0.85rem', display: 'flex', flexDirection: 'column', gap: '0.55rem' }}>
                <div style={{ fontSize: '0.82rem', color: '#e2e8f0' }}>Verificamos tu WhatsApp ({contactoWhatsapp}) con un código de 6 dígitos:</div>
                {!otpEnviado ? (
                  <button type="button" onClick={solicitarOtp} disabled={submitting} style={{ padding: '0.65rem', borderRadius: '8px', border: 'none', background: '#7c3aed', color: '#fff', fontWeight: 700, cursor: 'pointer' }}>
                    📲 Enviar Código por WhatsApp
                  </button>
                ) : (
                  <>
                    <input
                      type="text"
                      inputMode="numeric"
                      maxLength={6}
                      value={otpCode}
                      onChange={(e) => setOtpCode(e.target.value)}
                      placeholder="Ingresá el código de 6 dígitos"
                      style={{ width: '100%', padding: '0.75rem', borderRadius: '8px', border: '1px solid rgba(255,255,255,0.2)', background: '#0f172a', color: '#fff', textAlign: 'center', fontSize: '1.1rem', letterSpacing: '0.2em' }}
                    />
                    {debugOtpLab && <div style={{ fontSize: '0.75rem', color: '#fbbf24' }}>Modo Laboratorio OTP: <strong>{debugOtpLab}</strong></div>}
                  </>
                )}
              </div>
            )}

            {errorMsg && <div style={{ color: '#fca5a5', fontSize: '0.84rem' }}>{errorMsg}</div>}
          </div>
          );
        })()}
      </div>

      {/* Botón inferior único */}
      <div>
        {wizardStep < 3 ? (
          <button
            type="button"
            disabled={(wizardStep === 1 && !cuitOk) || (wizardStep === 2 && !datosOk)}
            onClick={() => setWizardStep(s => s + 1)}
            style={{
              width: '100%', padding: '0.95rem', borderRadius: '12px', border: 'none',
              background: ((wizardStep === 1 && cuitOk) || (wizardStep === 2 && datosOk))
                ? 'linear-gradient(90deg, #7c3aed, #2563eb)'
                : 'rgba(255,255,255,0.08)',
              color: '#fff', fontWeight: 900, fontSize: '1rem',
              cursor: ((wizardStep === 1 && cuitOk) || (wizardStep === 2 && datosOk)) ? 'pointer' : 'not-allowed'
            }}
          >
            Continuar
          </button>
        ) : (
          <button
            type="button"
            disabled={!paso3Ok || submitting}
            onClick={confirmarReservaProspecto}
            style={{
              width: '100%', padding: '0.95rem', borderRadius: '12px', border: 'none',
              background: paso3Ok ? 'linear-gradient(90deg, #059669, #10b981)' : 'rgba(255,255,255,0.08)',
              color: '#fff', fontWeight: 900, fontSize: '1rem', cursor: paso3Ok ? 'pointer' : 'not-allowed',
              display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '0.5rem'
            }}
          >
            <CheckCircle2 size={18} /> {submitting ? 'Confirmando...' : 'Confirmar Reserva en el Pool'}
          </button>
        )}
      </div>
    </div>
  );
}
