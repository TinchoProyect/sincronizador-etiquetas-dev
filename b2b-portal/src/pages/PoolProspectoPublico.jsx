import React, { useState, useEffect } from 'react';
import { Loader2, ArrowLeft, ArrowRight, CheckCircle2, MapPin, Send, Eye } from 'lucide-react';
import Swal from 'sweetalert2';
import { fetchPoolPublic, formatArs, resolvePoolMediaUrl } from '../utils/poolApi';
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

  // 0 = Pantalla comercial directa (modalidad + pallet 2D), 1 = Confirmar identidad corta
  const [wizardStep, setWizardStep] = useState(0);
  const [panelExtra, setPanelExtra] = useState(null);
  const [verDesgloseFiscal, setVerDesgloseFiscal] = useState(false);

  const [cuit, setCuit] = useState('');
  const [cuitStatus, setCuitStatus] = useState(null);
  const [razonSocial, setRazonSocial] = useState('');
  const [nombreFantasia, setNombreFantasia] = useState('');
  const [condicionIva, setCondicionIva] = useState('Monotributo');
  const [contactoNombre, setContactoNombre] = useState('');
  const [contactoWhatsapp, setContactoWhatsapp] = useState('');
  const [contactoEmail, setContactoEmail] = useState('');
  const [domicilioId, setDomicilioId] = useState('');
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

        const inv = res.data?.invitacion;
        if (inv) {
          if (inv.cuit) setCuit(inv.cuit);
          if (inv.razon_social) setRazonSocial(inv.razon_social);
          if (inv.nombre_fantasia || inv.destinatario_label) setNombreFantasia(inv.nombre_fantasia || inv.destinatario_label);
          if (inv.condicion_iva) setCondicionIva(inv.condicion_iva);
          if (inv.contacto_nombre) setContactoNombre(inv.contacto_nombre);
          if (inv.contacto_whatsapp || inv.destinatario_contacto) setContactoWhatsapp(inv.contacto_whatsapp || inv.destinatario_contacto);
          if (inv.contacto_email) setContactoEmail(inv.contacto_email);
          if (inv.entrega_direccion) setDireccion(inv.entrega_direccion);
          if (inv.domicilios?.[0]?.id) setDomicilioId(String(inv.domicilios[0].id));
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

  const consultarCuit = async (rawVal = null) => {
    const clean = String(rawVal !== null ? rawVal : cuit).replace(/\D/g, '');
    if (clean.length !== 11) return;
    try {
      setSubmitting(true);
      setReenvioEstado(null);
      const qs = campanaSlug ? `?slug=${encodeURIComponent(campanaSlug)}` : '';
      const res = await fetchPoolPublic(`/prospecto/lookup-cuit/${clean}${qs}`);
      setCuitStatus(res);
      if (res.ya_tiene_reserva_activa) return;
      if (res.es_cliente_b2b_existente) {
        setRazonSocial(res.cliente_b2b?.razon_social || res.cliente_b2b?.nombre || '');
        if (!nombreFantasia) setNombreFantasia(res.cliente_b2b?.nombre || '');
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

  const confirmarReserva = async () => {
    try {
      setSubmitting(true);
      setErrorMsg('');
      const inv = campanaData?.invitacion;
      const res = await fetchPoolPublic(`/campana/${encodeURIComponent(campanaSlug)}/reservar-prospecto`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          inv_token: invToken || undefined,
          otp_code: invToken ? undefined : otpCode,
          domicilio_id: domicilioId ? Number(domicilioId) : undefined,
          comprador_cuit: cuit,
          comprador_razon_social: razonSocial || nombreFantasia,
          comprador_nombre_fantasia: nombreFantasia || razonSocial,
          comprador_condicion_iva: condicionIva,
          contacto_nombre: contactoNombre || nombreFantasia || razonSocial,
          contacto_whatsapp: contactoWhatsapp,
          contacto_email: contactoEmail || undefined,
          entrega_direccion: direccion,
          entrega_localidad: geoResult?.localidad || inv?.entrega_localidad || 'La Plata',
          entrega_latitud: geoResult?.lat ?? inv?.entrega_latitud ?? null,
          entrega_longitud: geoResult?.lng ?? inv?.entrega_longitud ?? null,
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
  const inv = campanaData?.invitacion || null;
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
  const vis = resolverEstadoVisualCampana(c);
  const badgeStyle = getToneBadgeStyle(vis.badgeTone);
  const maxDisp = (c.disponibles_hasta_maximo !== null && c.disponibles_hasta_maximo !== undefined)
    ? Math.max(1, Number(c.disponibles_hasta_maximo))
    : 99;
  const escSel = (c.escalones || []).find(e => e.key === modalidadPago) || { titulo: 'Modalidad', final_caja: c.precio_plano?.final_caja || 0 };
  const est = calcularEstimadoBeneficiosPublico(c, cantidadCajas, escSel.final_caja || c.precio_plano?.final_caja || 0, modalidadPago);
  const fechaArribo = c.fecha_llegada_estimada
    ? new Date(c.fecha_llegada_estimada).toLocaleDateString('es-AR', { day: '2-digit', month: 'short' })
    : 'A confirmar';
  const mediaCount = (c.fotos || []).length + (c.videos || []).length + (c.audios || []).length + (c.certificados || []).length;
  const tieneVidriera = Boolean(c.vidriera_productor && (c.vidriera_productor.descripcion_institucional || c.vidriera_productor.rne_numero || (c.vidriera_productor.certificaciones_badges || []).length > 0));

  const cuitDigits = cuit.replace(/\D/g, '');
  const esPaseNominalCompleto = Boolean(
    inv?.es_pase_nominal_cliente &&
    cuitDigits.length === 11 &&
    direccion.trim().length >= 5 &&
    contactoWhatsapp.replace(/\D/g, '').length >= 8
  );
  const cuitBloqueadoDuplicado = Boolean(cuitStatus?.ya_tiene_reserva_activa);
  const identidadLista = !cuitBloqueadoDuplicado &&
    cuitDigits.length === 11 &&
    (razonSocial.trim().length >= 3 || nombreFantasia.trim().length >= 3) &&
    contactoWhatsapp.replace(/\D/g, '').length >= 8 &&
    direccion.trim().length >= 5 &&
    (!reqOtp || /^\d{6}$/.test(otpCode.trim()));

  // PANTALLA 0: Decisión comercial directa (modalidad + pallet 2D + 1 toque para clientes nominales)
  if (wizardStep === 0) {
    return (
      <div style={{ minHeight: '100dvh', maxWidth: '540px', margin: '0 auto', padding: '0.85rem', display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
        <header style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem' }}>
          <img src="/logo_LAMDA.png?v=4" alt="LAMDA" style={{ height: '26px', objectFit: 'contain' }} />
          {inv?.es_pase_nominal_cliente ? (
            <span style={{ fontSize: '0.72rem', fontWeight: 800, color: '#6ee7b7', background: 'rgba(16,185,129,0.14)', border: '1px solid rgba(16,185,129,0.35)', padding: '3px 9px', borderRadius: '999px' }}>
              👋 {inv.nombre_fantasia} ({inv.codigo_bunker_cliente})
            </span>
          ) : (
            <span style={{ fontSize: '0.76rem', color: '#e9d5ff', fontWeight: 800 }}>Pool Mayorista</span>
          )}
        </header>

        {inv?.orden_activa?.tracking_token && (
          <div style={{ background: 'rgba(16,185,129,0.12)', border: '1px solid rgba(16,185,129,0.4)', borderRadius: '12px', padding: '0.65rem 0.85rem', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.6rem', flexWrap: 'wrap' }}>
            <div style={{ fontSize: '0.79rem', color: '#d1fae5' }}>
              <strong>Ya tenés una reserva activa</strong> · {inv.orden_activa.codigo_orden} ({inv.orden_activa.cantidad_cajas} cj)
            </div>
            <button
              type="button"
              onClick={() => {
                window.history.replaceState({}, '', `/pool/orden/${inv.orden_activa.tracking_token}`);
                setTrackingTokenActivo(inv.orden_activa.tracking_token);
              }}
              className="pmv2-cta-secondary"
              style={{ width: 'auto', padding: '0.4rem 0.75rem', fontSize: '0.76rem' }}
            >
              <Eye size={13} /> Ver seguimiento
            </button>
          </div>
        )}

        <div style={{ background: 'var(--bg-card)', border: '1px solid var(--border-glass)', borderRadius: '16px', overflow: 'hidden' }}>
          {fotoUrl && <img src={fotoUrl} alt={c.producto_nombre} style={{ width: '100%', height: '148px', objectFit: 'cover', display: 'block' }} />}
          <div style={{ padding: '0.9rem', display: 'flex', flexDirection: 'column', gap: '0.68rem' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.45rem', flexWrap: 'wrap' }}>
              <span style={{ fontSize: '0.74rem', fontWeight: 800, color: '#fbbf24', textTransform: 'uppercase' }}>
                {c.productor?.nombre_marca} · {c.origen_texto}
              </span>
              {tieneVidriera && (
                <button
                  type="button"
                  onClick={() => setPanelExtra(p => p === 'productor' ? null : 'productor')}
                  className={`pmv2-capsule-btn ${panelExtra === 'productor' ? 'is-active' : ''}`}
                  style={{ padding: '0.22rem 0.55rem', fontSize: '0.69rem' }}
                >
                  🏛️ Planta y RNE
                </button>
              )}
            </div>

            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '0.5rem' }}>
              <div>
                <h1 style={{ margin: 0, fontSize: '1.12rem', fontWeight: 900, lineHeight: 1.25 }}>{c.producto_nombre}</h1>
                <div style={{ fontSize: '0.78rem', color: 'var(--text-secondary)', marginTop: '2px' }}>
                  {c.tipo_envase} · Llega est. <strong style={{ color: '#e2e8f0' }}>{fechaArribo}</strong>
                </div>
              </div>
              <span style={{ ...badgeStyle, fontSize: '0.68rem', fontWeight: 800, padding: '2px 8px', borderRadius: '999px', whiteSpace: 'nowrap' }}>
                {vis.badgeTexto}
              </span>
            </div>

            <PoolEscalonesPrecioSelector
              escalones={c.escalones || []}
              selectedModalidad={modalidadPago}
              onSelect={setModalidadPago}
              pesoCajaKg={c.peso_neto_caja_kg}
            />

            <PoolMapaPalletSelector
              variant="interactive"
              campana={c}
              cantidadSeleccionada={Number(cantidadCajas)}
              onChangeCantidad={(n) => setCantidadCajas(Math.min(maxDisp, Math.max(1, n)))}
              maxSeleccionable={maxDisp}
            />

            <div className="pmv2-anchor-price" style={{ padding: '0.6rem 0.78rem' }}>
              <span className="pmv2-anchor-label">
                Total ({cantidadCajas} cj · IVA inc.)
              </span>
              <span className="pmv2-anchor-val">{formatArs(est.totalFinal)}</span>
              <div style={{ width: '100%', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.4rem', flexWrap: 'wrap' }}>
                {est.ahorro > 0 ? (
                  <span style={{ fontSize: '0.73rem', color: '#6ee7b7', fontWeight: 700 }}>
                    Ahorro aplicado: -{formatArs(est.ahorro, 0)}
                    {est.dtoPrevPct > 0 ? ` (Preventa -${est.dtoPrevPct}%)` : ''}
                    {est.dtoVolPct > 0 ? ` (Volumen -${est.dtoVolPct}%)` : ''}
                  </span>
                ) : (
                  <span style={{ fontSize: '0.71rem', color: '#94a3b8' }}>Precio final puesto en La Plata</span>
                )}
                <button type="button" className="pmv2-chip-link-btn" onClick={() => setVerDesgloseFiscal(v => !v)}>
                  {verDesgloseFiscal ? '▴ Ocultar' : '▾ Facturación y garantía'}
                </button>
              </div>
              {verDesgloseFiscal && (
                <div style={{ width: '100%', fontSize: '0.73rem', color: '#cbd5e1', borderTop: '1px solid rgba(255,255,255,0.1)', paddingTop: '0.4rem', marginTop: '0.2rem' }}>
                  {c.desglose_fiscal_publico?.resumen && <div>{c.desglose_fiscal_publico.resumen}</div>}
                  <div style={{ marginTop: '2px', color: '#94a3b8' }}>
                    {c.regla_activacion_sena === 'AL_COMPLETAR_CUPO'
                      ? 'Garantía simétrica: no transferís dinero hasta que el lote alcance el cupo mínimo.'
                      : 'Operación garantizada con recepción y control de calidad en depósito LAMDA La Plata.'}
                  </div>
                </div>
              )}
            </div>

            {esPaseNominalCompleto && !inv?.orden_activa && (
              <div className="pmv2-delivery-chip">
                <span className="pmv2-delivery-chip-txt">
                  🏢 <strong style={{ color: '#f8fafc' }}>{razonSocial}</strong> · CUIT {cuitDigits} · 📍 {direccion}
                </span>
                <button type="button" className="pmv2-chip-link-btn" onClick={() => setWizardStep(1)}>
                  Editar
                </button>
              </div>
            )}

            {errorMsg && <div style={{ color: '#fca5a5', fontSize: '0.82rem' }}>{errorMsg}</div>}

            {vis.puedeReservar && !inv?.orden_activa ? (
              esPaseNominalCompleto ? (
                <button
                  type="button"
                  disabled={submitting}
                  onClick={confirmarReserva}
                  className="pmv2-cta-btn"
                  style={{ padding: '0.86rem', fontSize: '0.96rem' }}
                >
                  <CheckCircle2 size={17} />
                  {submitting ? 'Confirmando...' : `Confirmar reserva de ${cantidadCajas} caja(s)`}
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => setWizardStep(1)}
                  className="pmv2-cta-btn"
                  style={{ padding: '0.86rem', fontSize: '0.96rem' }}
                >
                  Reservar estas {cantidadCajas} caja(s) <ArrowRight size={17} />
                </button>
              )
            ) : inv?.orden_activa?.tracking_token ? (
              <button
                type="button"
                onClick={() => {
                  window.history.replaceState({}, '', `/pool/orden/${inv.orden_activa.tracking_token}`);
                  setTrackingTokenActivo(inv.orden_activa.tracking_token);
                }}
                className="pmv2-cta-btn"
                style={{ padding: '0.86rem', fontSize: '0.94rem' }}
              >
                <Eye size={17} /> Ver / Ajustar mi reserva ({inv.orden_activa.codigo_orden})
              </button>
            ) : (
              <div style={{ padding: '0.78rem', borderRadius: '10px', background: 'rgba(148,163,184,0.12)', border: '1px solid rgba(148,163,184,0.3)', color: '#cbd5e1', fontWeight: 700, textAlign: 'center', fontSize: '0.86rem' }}>
                {vis.ctaLabel}
              </div>
            )}

            {/* 4 chips cápsula bajo demanda */}
            <div style={{ borderTop: '1px solid rgba(255,255,255,0.08)', paddingTop: '0.55rem', display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
              <div className="pmv2-capsules-row">
                <button type="button" onClick={() => setPanelExtra(p => p === 'media' ? null : 'media')} className={`pmv2-capsule-btn ${panelExtra === 'media' ? 'is-active' : ''}`}>
                  📷 Fotos/Video ({mediaCount})
                </button>
                {tieneVidriera && (
                  <button type="button" onClick={() => setPanelExtra(p => p === 'productor' ? null : 'productor')} className={`pmv2-capsule-btn ${panelExtra === 'productor' ? 'is-active' : ''}`}>
                    🏛️ Productor
                  </button>
                )}
                <button type="button" onClick={() => setPanelExtra(p => p === 'consultas' ? null : 'consultas')} className={`pmv2-capsule-btn ${panelExtra === 'consultas' ? 'is-active' : ''}`}>
                  💬 Consultas ({(c.consultas || []).length})
                </button>
                <button type="button" onClick={() => setPanelExtra(p => p === 'ficha' ? null : 'ficha')} className={`pmv2-capsule-btn ${panelExtra === 'ficha' ? 'is-active' : ''}`}>
                  📋 Ficha
                </button>
              </div>

              {panelExtra === 'media' && (
                <PoolMediaAcordeon
                  defaultOpen
                  fotos={c.fotos || []}
                  videos={c.videos || []}
                  audios={c.audios || []}
                  certificados={c.certificados || []}
                />
              )}
              {panelExtra === 'consultas' && (
                <PoolConsultasAcordeon
                  defaultOpen
                  consultas={c.consultas || []}
                  submitting={enviandoConsulta}
                  onEnviarPregunta={enviarConsultaPublica}
                />
              )}
              {panelExtra === 'productor' && tieneVidriera && (
                <div className="pmv2-acc-panel" style={{ fontSize: '0.78rem', color: '#cbd5e1', background: 'rgba(15,23,42,0.7)', border: '1px solid rgba(255,255,255,0.09)', borderRadius: '10px', display: 'flex', flexDirection: 'column', gap: '0.4rem' }}>
                  {c.vidriera_productor.descripcion_institucional && <div>{c.vidriera_productor.descripcion_institucional}</div>}
                  {c.vidriera_productor.planta_proceso_resumen && <div style={{ color: '#94a3b8' }}><strong>Planta:</strong> {c.vidriera_productor.planta_proceso_resumen}</div>}
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.35rem' }}>
                    {c.vidriera_productor.rne_numero && <span style={{ padding: '2px 7px', borderRadius: '999px', background: 'rgba(16,185,129,0.16)', color: '#6ee7b7', fontSize: '0.7rem', fontWeight: 700 }}>RNE {c.vidriera_productor.rne_numero}</span>}
                    {c.vidriera_productor.rnpa_resumen && <span style={{ padding: '2px 7px', borderRadius: '999px', background: 'rgba(56,189,248,0.14)', color: '#bae6fd', fontSize: '0.7rem', fontWeight: 700 }}>RNPA {c.vidriera_productor.rnpa_resumen}</span>}
                    {(c.vidriera_productor.certificaciones_badges || []).map(b => (
                      <span key={b} style={{ padding: '2px 7px', borderRadius: '999px', background: 'rgba(139,92,246,0.18)', color: '#ddd6fe', fontSize: '0.7rem', fontWeight: 700 }}>{b}</span>
                    ))}
                  </div>
                </div>
              )}
              {panelExtra === 'ficha' && (
                <div className="pmv2-acc-panel" style={{ fontSize: '0.77rem', color: '#94a3b8', background: 'rgba(15,23,42,0.7)', border: '1px solid rgba(255,255,255,0.09)', borderRadius: '10px', display: 'flex', flexDirection: 'column', gap: '0.3rem' }}>
                  <div>{c.calibre_categoria || c.producto_nombre} · Cosecha {c.cosecha || 'Actual'}</div>
                  <div>Estiba: {c.condiciones_estiba || 'Carga seca alimentaria'}</div>
                  {c.desglose_fiscal_publico?.resumen && <div>{c.desglose_fiscal_publico.resumen}</div>}
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    );
  }

  // PASO 1: Confirmar / completar identidad del comercio en 1 sola tarjeta ágil
  return (
    <div style={{ minHeight: '100dvh', maxWidth: '520px', margin: '0 auto', padding: '1rem', display: 'flex', flexDirection: 'column', gap: '0.85rem' }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.5rem' }}>
        <button
          type="button"
          onClick={() => setWizardStep(0)}
          style={{
            background: 'rgba(255,255,255,0.06)', border: '1px solid var(--border-glass)', color: '#fff',
            borderRadius: '10px', padding: '0.5rem 0.82rem', fontWeight: 700, cursor: 'pointer',
            display: 'inline-flex', alignItems: 'center', gap: '0.35rem', fontSize: '0.82rem'
          }}
        >
          <ArrowLeft size={15} /> Cambiar cajas
        </button>
        <div style={{ textAlign: 'right', fontSize: '0.78rem' }}>
          <strong style={{ color: '#6ee7b7' }}>{cantidadCajas} cj · {formatArs(est.totalFinal, 0)}</strong>
          <div style={{ color: 'var(--text-secondary)', fontSize: '0.7rem' }}>{c.productor?.nombre_marca}</div>
        </div>
      </div>

      <div style={{ background: 'var(--bg-card)', border: '1px solid var(--border-glass)', borderRadius: '16px', padding: '1rem', display: 'flex', flexDirection: 'column', gap: '0.72rem' }}>
        <div>
          <h2 style={{ margin: 0, fontSize: '1.15rem', fontWeight: 800 }}>
            {inv?.es_pase_nominal_cliente ? 'Revisá tus datos de entrega' : 'Completá tus datos para reservar'}
          </h2>
          <p style={{ margin: '2px 0 0', fontSize: '0.78rem', color: 'var(--text-secondary)' }}>
            El productor factura directo a tu CUIT. Sin login ni alta previa.
          </p>
        </div>

        <div style={{ display: 'flex', gap: '0.45rem' }}>
          <input
            type="text"
            inputMode="numeric"
            value={cuit}
            onChange={(e) => {
              const v = e.target.value;
              setCuit(v);
              if (cuitStatus?.ya_tiene_reserva_activa) {
                setCuitStatus(null);
                setReenvioEstado(null);
              }
              if (v.replace(/\D/g, '').length === 11) consultarCuit(v);
            }}
            onBlur={() => consultarCuit()}
            placeholder="CUIT (11 dígitos)"
            className="pmv2-input"
            style={{ flex: 1 }}
          />
          <button
            type="button"
            onClick={() => consultarCuit()}
            style={{ padding: '0 0.85rem', borderRadius: '10px', border: '1px solid #a78bfa', background: 'rgba(124,58,237,0.2)', color: '#fff', fontWeight: 700, cursor: 'pointer', fontSize: '0.8rem' }}
          >
            Validar
          </button>
        </div>

        {cuitBloqueadoDuplicado ? (
          <div style={{ padding: '0.85rem', borderRadius: '12px', background: 'rgba(245,158,11,0.12)', border: '1px solid rgba(245,158,11,0.45)', fontSize: '0.82rem', color: '#fde68a', display: 'flex', flexDirection: 'column', gap: '0.55rem' }}>
            <div><strong>Este CUIT ya registra una reserva activa en esta compra.</strong></div>
            <button
              type="button"
              disabled={submitting}
              onClick={reenviarEnlacePorCuit}
              className="pmv2-cta-btn"
              style={{ background: 'linear-gradient(90deg, #7c3aed, #2563eb)' }}
            >
              <Send size={14} /> {submitting ? 'Enviando...' : 'Reenviar enlace por WhatsApp'}
            </button>
            {reenvioEstado && (
              <div style={{ fontSize: '0.78rem', color: reenvioEstado.enviado ? '#6ee7b7' : '#fca5a5', fontWeight: 700 }}>
                {reenvioEstado.enviado
                  ? `✓ Enviamos tu enlace privado al WhatsApp terminado en ${reenvioEstado.whatsapp_enmascarado}.`
                  : (reenvioEstado.mensaje || 'No pudimos reenviar el enlace.')}
              </div>
            )}
          </div>
        ) : (
          <>
            {cuitStatus?.es_cliente_b2b_existente && (
              <div style={{ padding: '0.55rem 0.7rem', borderRadius: '9px', background: 'rgba(16,185,129,0.14)', border: '1px solid rgba(16,185,129,0.4)', fontSize: '0.78rem', color: '#6ee7b7' }}>
                ✓ Cliente reconocido en LAMDA ({cuitStatus.cliente_b2b.codigo}). Se vinculará a tu ficha automáticamente.
              </div>
            )}

            <input
              type="text"
              value={razonSocial}
              onChange={(e) => setRazonSocial(e.target.value)}
              placeholder="Razón Social o Titular"
              className="pmv2-input"
            />
            <input
              type="text"
              value={nombreFantasia}
              onChange={(e) => setNombreFantasia(e.target.value)}
              placeholder="Nombre del local / fantasía"
              className="pmv2-input"
            />
            <input
              type="tel"
              value={contactoWhatsapp}
              onChange={(e) => setContactoWhatsapp(e.target.value)}
              placeholder="WhatsApp (ej: 2215554321)"
              className="pmv2-input"
            />

            {Array.isArray(inv?.domicilios) && inv.domicilios.length > 1 && (
              <select
                value={domicilioId}
                onChange={(e) => {
                  setDomicilioId(e.target.value);
                  const found = inv.domicilios.find(d => String(d.id) === e.target.value);
                  if (found) setDireccion(found.direccion);
                }}
                className="pmv2-input"
              >
                {inv.domicilios.map(d => (
                  <option key={d.id} value={d.id}>{d.alias ? `${d.alias} — ` : ''}{d.direccion} ({d.localidad})</option>
                ))}
              </select>
            )}

            <div style={{ display: 'flex', gap: '0.45rem' }}>
              <input
                type="text"
                value={direccion}
                onChange={(e) => setDireccion(e.target.value)}
                placeholder="Dirección de entrega en La Plata"
                className="pmv2-input"
                style={{ flex: 1 }}
              />
              <button
                type="button"
                onClick={buscarGeo}
                title="Ubicar dirección"
                style={{ padding: '0 0.78rem', borderRadius: '10px', border: '1px solid var(--border-glass)', background: 'rgba(255,255,255,0.06)', color: '#fff', cursor: 'pointer' }}
              >
                <MapPin size={15} />
              </button>
            </div>
            {geoResult?.lat && (
              <div style={{ fontSize: '0.75rem', color: '#6ee7b7' }}>
                📍 Ubicación validada: {geoResult.localidad || 'La Plata'}
              </div>
            )}

            {reqOtp && (
              <div style={{ background: 'rgba(124,58,237,0.12)', border: '1px solid rgba(167,139,250,0.35)', borderRadius: '10px', padding: '0.75rem', display: 'flex', flexDirection: 'column', gap: '0.45rem' }}>
                <div style={{ fontSize: '0.78rem', color: '#e2e8f0' }}>Verificamos tu WhatsApp ({contactoWhatsapp}) con un código de 6 dígitos:</div>
                {!otpEnviado ? (
                  <button type="button" onClick={solicitarOtp} disabled={submitting || contactoWhatsapp.replace(/\D/g, '').length < 8} style={{ padding: '0.6rem', borderRadius: '8px', border: 'none', background: '#7c3aed', color: '#fff', fontWeight: 700, cursor: 'pointer' }}>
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
                      placeholder="Código de 6 dígitos"
                      className="pmv2-input"
                      style={{ textAlign: 'center', fontSize: '1.05rem', letterSpacing: '0.18em' }}
                    />
                    {debugOtpLab && <div style={{ fontSize: '0.73rem', color: '#fbbf24' }}>Modo Laboratorio OTP: <strong>{debugOtpLab}</strong></div>}
                  </>
                )}
              </div>
            )}

            {errorMsg && <div style={{ color: '#fca5a5', fontSize: '0.82rem' }}>{errorMsg}</div>}

            <button
              type="button"
              disabled={!identidadLista || submitting}
              onClick={confirmarReserva}
              className="pmv2-cta-btn"
              style={{ padding: '0.9rem', fontSize: '0.95rem' }}
            >
              <CheckCircle2 size={17} /> {submitting ? 'Confirmando...' : 'Confirmar Reserva en el Pool'}
            </button>
          </>
        )}
      </div>
    </div>
  );
}
