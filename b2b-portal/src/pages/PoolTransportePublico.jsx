import React, { useState, useEffect, useMemo } from 'react';
import { Loader2, Truck, Package, CheckCircle2, AlertTriangle, ShieldCheck, MapPin, ArrowRight, Calendar } from 'lucide-react';
import { fetchPoolPublic, formatArs } from '../utils/poolApi';
import PoolMapaRutaCompulsa from '../components/PoolMapaRutaCompulsa';

export default function PoolTransportePublico({ path }) {
  const rawPath = path || window.location.pathname || window.location.hash || '';
  const match = rawPath.match(/\/pool\/transporte\/([^/?#]+)/i);
  const token = match ? match[1] : '';

  const [loading, setLoading] = useState(true);
  const [data, setData] = useState(null);
  const [errorMsg, setErrorMsg] = useState('');
  const [savedBanner, setSavedBanner] = useState('');
  const [saving, setSaving] = useState(false);

  // Cotización anti-sorpresas
  const [modalidadOrigen, setModalidadOrigen] = useState('RETIRO_EN_PLANTA');
  const [receptoriaOrigenDir, setReceptoriaOrigenDir] = useState('');
  const [modalidadDestino, setModalidadDestino] = useState('PUERTA_DEPOSITO_LAMDA_LP');
  const [cabeceraTexto, setCabeceraTexto] = useState('Villa Soldati / CABA');
  const [tarifaBaseNeta, setTarifaBaseNeta] = useState('');
  const [ivaPct, setIvaPct] = useState('21');
  const [seguroModo, setSeguroModo] = useState('INCLUIDO_EN_TARIFA');
  const [seguroPorcentaje, setSeguroPorcentaje] = useState('');
  const [seguroMontoNeto, setSeguroMontoNeto] = useState('');
  const [facturaANombreDe, setFacturaANombreDe] = useState('PRODUCTOR');
  const [plazoDias, setPlazoDias] = useState('2');
  const [fechaRetiroComp, setFechaRetiroComp] = useState('');
  const [horarioRetiroEst, setHorarioRetiroEst] = useState('');
  const [fechaEntregaEst, setFechaEntregaEst] = useState('');
  const [frecuenciaSalidas, setFrecuenciaSalidas] = useState('');
  const [observaciones, setObservaciones] = useState('');

  // Despacho / viaje
  const [numeroGuia, setNumeroGuia] = useState('');
  const [patente, setPatente] = useState('');
  const [choferNombre, setChoferNombre] = useState('');
  const [fechaEta, setFechaEta] = useState('');
  const [remitoFile, setRemitoFile] = useState(null);

  const cargar = async () => {
    try {
      setLoading(true);
      setErrorMsg('');
      const res = await fetchPoolPublic(`/transporte/${encodeURIComponent(token)}`);
      setData(res.data);
      const cot = res.data?.cotizacion;
      const dt = res.data?.despacho_tecnico;
      if (cot) {
        setModalidadOrigen(cot.modalidad_origen || 'RETIRO_EN_PLANTA');
        setReceptoriaOrigenDir(cot.receptoria_origen_direccion || '');
        setModalidadDestino(cot.modalidad_destino || 'PUERTA_DEPOSITO_LAMDA_LP');
        setCabeceraTexto(cot.cabecera_intermedia_texto || dt?.cabecera_intermedia_sugerida || 'Villa Soldati / CABA');
        const baseVal = cot.tarifa_base_neta ?? cot.monto_neto;
        if (baseVal !== null && baseVal !== undefined && baseVal !== '') setTarifaBaseNeta(String(baseVal));
        if (cot.alicuota_iva !== undefined) setIvaPct(String(cot.alicuota_iva));
        setSeguroModo(cot.seguro_modo || (cot.incluye_seguro ? 'INCLUIDO_EN_TARIFA' : 'SIN_SEGURO'));
        if (Number(cot.seguro_porcentaje || 0) > 0) setSeguroPorcentaje(String(cot.seguro_porcentaje));
        if (Number(cot.seguro_monto_neto || 0) > 0) setSeguroMontoNeto(String(cot.seguro_monto_neto));
        setFacturaANombreDe(cot.factura_a_nombre_de || 'PRODUCTOR');
        if (cot.plazo_transito_dias) setPlazoDias(String(cot.plazo_transito_dias));
        if (cot.fecha_retiro_comprometida) setFechaRetiroComp(String(cot.fecha_retiro_comprometida).slice(0, 10));
        else if (dt?.ventana_retiro_desde) setFechaRetiroComp(String(dt.ventana_retiro_desde).slice(0, 10));
        setHorarioRetiroEst(cot.horario_retiro_estimado || '');
        if (cot.fecha_entrega_estimada) setFechaEntregaEst(String(cot.fecha_entrega_estimada).slice(0, 10));
        setFrecuenciaSalidas(cot.frecuencia_salidas_texto || '');
        setObservaciones(cot.observaciones_transporte || '');
      }
      const env = res.data?.envio_troncal;
      if (env) {
        setNumeroGuia(env.numero_guia_remito || '');
        setPatente(env.patente_vehiculo || '');
        setChoferNombre(env.chofer_troncal_nombre || '');
      }
    } catch (err) {
      setErrorMsg(err.message || 'No se pudo cargar el enlace de transporte.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (token) cargar();
  }, [token]);

  const valorDeclarado = Number(data?.despacho_tecnico?.valor_declarado_mercaderia || 0);
  const kilosEst = Number(data?.cotizacion?.kilos_totales_estimados || 0);

  const calculoLive = useMemo(() => {
    const base = Math.max(0, Number(tarifaBaseNeta || 0));
    let segNeto = 0;
    if (seguroModo === 'ADICIONAL_VALOR_DECLARADO') {
      const mIn = Number(seguroMontoNeto || 0);
      const pIn = Number(seguroPorcentaje || 0);
      if (mIn > 0) segNeto = mIn;
      else if (pIn > 0 && valorDeclarado > 0) segNeto = Math.round(valorDeclarado * (pIn / 100) * 100) / 100;
    }
    const neto = Math.round((base + segNeto) * 100) / 100;
    const iva = Number(ivaPct || 21);
    const ivaMonto = Math.round(neto * (iva / 100) * 100) / 100;
    const total = Math.round((neto + ivaMonto) * 100) / 100;
    const porKg = kilosEst > 0 ? Math.round((neto / kilosEst) * 100) / 100 : 0;
    return { base, segNeto, neto, ivaMonto, total, porKg };
  }, [tarifaBaseNeta, seguroModo, seguroMontoNeto, seguroPorcentaje, valorDeclarado, ivaPct, kilosEst]);

  const enviarCotizacion = async (e) => {
    e.preventDefault();
    try {
      setSaving(true);
      setErrorMsg('');
      setSavedBanner('');
      await fetchPoolPublic(`/transporte/${encodeURIComponent(token)}/cotizar`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          tarifa_base_neta: Number(tarifaBaseNeta),
          monto_neto: calculoLive.neto,
          alicuota_iva: Number(ivaPct),
          modalidad_origen: modalidadOrigen,
          receptoria_origen_direccion: modalidadOrigen === 'ENTREGA_EN_RECEPTORIA_ORIGEN' ? receptoriaOrigenDir : '',
          modalidad_destino: modalidadDestino,
          cabecera_intermedia_texto: modalidadDestino === 'DESCARGA_CABECERA_INTERMEDIA' ? cabeceraTexto : '',
          seguro_modo: seguroModo,
          seguro_porcentaje: seguroModo === 'ADICIONAL_VALOR_DECLARADO' ? Number(seguroPorcentaje || 0) : 0,
          seguro_monto_neto: seguroModo === 'ADICIONAL_VALOR_DECLARADO' ? calculoLive.segNeto : 0,
          incluye_seguro: seguroModo !== 'SIN_SEGURO',
          contratante_pagador: facturaANombreDe === 'LAMDA' ? 'LAMDA_CON_RECUPERO' : 'PRODUCTOR',
          factura_a_nombre_de: facturaANombreDe,
          plazo_transito_dias: Number(plazoDias || 0),
          fecha_retiro_comprometida: fechaRetiroComp || null,
          horario_retiro_estimado: horarioRetiroEst || '',
          fecha_entrega_estimada: fechaEntregaEst || null,
          frecuencia_salidas_texto: frecuenciaSalidas,
          observaciones
        })
      });
      setSavedBanner('¡Presupuesto enviado! Ya aparece en la comparativa de LAMDA.');
      await cargar();
    } catch (err) {
      setErrorMsg(err.message);
    } finally {
      setSaving(false);
    }
  };

  const actualizarViaje = async (accion) => {
    try {
      setSaving(true);
      setErrorMsg('');
      const fd = new FormData();
      fd.append('accion', accion);
      if (numeroGuia) fd.append('numero_guia_remito', numeroGuia);
      if (patente) fd.append('patente_vehiculo', patente);
      if (choferNombre) fd.append('chofer_troncal_nombre', choferNombre);
      if (fechaEta) fd.append('fecha_eta_deposito', fechaEta);
      if (remitoFile) fd.append('archivo', remitoFile);
      await fetchPoolPublic(`/transporte/${encodeURIComponent(token)}/despacho`, {
        method: 'POST',
        body: fd
      });
      await cargar();
    } catch (err) {
      setErrorMsg(err.message);
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return (
      <div className="pmprod-page" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
        <div style={{ textAlign: 'center', color: '#475569' }}>
          <Loader2 className="spinner" size={28} style={{ margin: '0 auto 8px', color: '#0284c7' }} />
          <div style={{ fontSize: '0.86rem' }}>Cargando solicitud de transporte...</div>
        </div>
      </div>
    );
  }

  if (errorMsg && !data) {
    return (
      <div className="pmprod-page" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
        <div className="pmprod-card" style={{ maxWidth: '420px', borderColor: '#fecdd3', color: '#9f1239' }}>{errorMsg}</div>
      </div>
    );
  }

  const { cotizacion, despacho_tecnico, envio_troncal } = data;
  const aprobada = cotizacion.estado === 'APROBADA';
  const cerradaSinElegir = ['RECHAZADA', 'EXPIRADA'].includes(cotizacion.estado);
  const tramoBadge = cotizacion.tramo_cotizado === 'TRAMO_1_ORIGEN_CABECERA'
    ? 'Tramo 1 · Origen → Cabecera'
    : (cotizacion.tramo_cotizado === 'TRAMO_2_CABECERA_DESTINO'
      ? 'Tramo 2 · Cabecera → La Plata'
      : 'Ruta completa / A cotizar');

  const pillBtn = (active) => ({
    flex: '1 1 0',
    minWidth: 0,
    padding: '0.52rem 0.6rem',
    borderRadius: '10px',
    border: active ? '2px solid #0284c7' : '1px solid #cbd5e1',
    background: active ? '#e0f2fe' : '#ffffff',
    color: active ? '#0369a1' : '#334155',
    fontWeight: active ? 800 : 600,
    fontSize: '0.78rem',
    cursor: cerradaSinElegir ? 'default' : 'pointer',
    textAlign: 'center',
    lineHeight: 1.25
  });

  const esPulmon = despacho_tecnico.proposito_traslado && despacho_tecnico.proposito_traslado !== 'LOTE_POOL_VENTA';

  return (
    <div className="pmprod-page" style={{ background: '#f8fafc', color: '#0f172a', minHeight: '100dvh' }}>
      <div className="pmprod-container" style={{ maxWidth: '640px', width: '100%', boxSizing: 'border-box' }}>
        {/* Cabecera austera */}
        <header className="pmprod-header" style={{ background: '#ffffff', border: '1px solid #e2e8f0', borderRadius: '14px', padding: '0.85rem 1rem' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', minWidth: 0 }}>
            <div style={{ width: '36px', height: '36px', borderRadius: '10px', background: '#0284c7', color: '#fff', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
              <Truck size={18} />
            </div>
            <div style={{ minWidth: 0 }}>
              <div style={{ fontSize: '0.68rem', fontWeight: 800, color: '#0369a1', textTransform: 'uppercase', letterSpacing: '0.03em' }}>
                Compulsa Transporte · {despacho_tecnico.campana_codigo}
              </div>
              <div style={{ fontWeight: 800, fontSize: '0.98rem', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {cotizacion.nombre_transporte}
              </div>
            </div>
          </div>
          <span className="pmprod-pill" style={{ background: aprobada ? '#d1fae5' : (cotizacion.estado === 'COTIZADA' ? '#dbeafe' : '#f1f5f9'), color: aprobada ? '#065f46' : (cotizacion.estado === 'COTIZADA' ? '#1e40af' : '#475569'), flexShrink: 0 }}>
            {cotizacion.estado}
          </span>
        </header>

        {errorMsg && (
          <div className="pmprod-card" style={{ background: '#fef2f2', borderColor: '#fecaca', color: '#991b1b', fontSize: '0.82rem' }}>
            {errorMsg}
          </div>
        )}
        {savedBanner && (
          <div className="pmprod-card" style={{ background: '#ecfdf5', borderColor: '#6ee7b7', color: '#065f46', fontSize: '0.82rem', fontWeight: 700 }}>
            <CheckCircle2 size={15} style={{ display: 'inline', verticalAlign: '-3px', marginRight: '5px' }} />
            {savedBanner}
          </div>
        )}

        {/* Resumen compacto de la carga */}
        <div className="pmprod-card" style={{ gap: '0.45rem' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.35rem' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', fontWeight: 800, fontSize: '0.9rem' }}>
              <Package size={16} style={{ color: '#0284c7' }} />
              {despacho_tecnico.producto_descripcion_carga}
            </div>
            <span className="pmprod-pill" style={{ background: '#f1f5f9', color: '#334155', fontSize: '0.68rem' }}>
              {esPulmon ? 'Reposición Depósito' : tramoBadge}
            </span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.35rem', fontSize: '0.8rem', color: '#334155', flexWrap: 'wrap' }}>
            <MapPin size={14} style={{ color: '#64748b', flexShrink: 0 }} />
            <strong>{cotizacion.origen_direccion}</strong>
            <ArrowRight size={13} style={{ color: '#94a3b8' }} />
            <strong>{cotizacion.destino_direccion}</strong>
          </div>
          <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', fontSize: '0.76rem', color: '#475569' }}>
            <span><strong>{cotizacion.cajas_estimadas} cajas</strong> ({despacho_tecnico.tipo_envase})</span>
            <span>·</span>
            <span><strong>{cotizacion.kilos_totales_estimados} kg</strong> brutos</span>
            {cotizacion.volumen_m3_estimado && <><span>·</span><span>{cotizacion.volumen_m3_estimado} m³</span></>}
            {valorDeclarado > 0 && <><span>·</span><span>Valor decl.: <strong>{formatArs(valorDeclarado)}</strong></span></>}
          </div>
          <details style={{ fontSize: '0.74rem', color: '#64748b', marginTop: '2px' }}>
            <summary style={{ cursor: 'pointer', fontWeight: 700, color: '#475569' }}>ⓘ Condiciones de estiba y referencias</summary>
            <div style={{ marginTop: '4px' }}>{cotizacion.condiciones_estiba}</div>
          </details>

          {(despacho_tecnico.ventana_retiro_desde || despacho_tecnico.ventana_retiro_hasta || despacho_tecnico.ventana_retiro_horario) && (
            <div style={{ background: '#f0fdf4', border: '1px solid #bbf7d0', borderRadius: '8px', padding: '0.45rem 0.65rem', fontSize: '0.75rem', color: '#14532d' }}>
              <strong>📅 Ventana pedida de retiro:</strong>{' '}
              {despacho_tecnico.ventana_retiro_desde ? String(despacho_tecnico.ventana_retiro_desde).slice(0, 10) : 'A coordinar'}
              {despacho_tecnico.ventana_retiro_hasta ? ` al ${String(despacho_tecnico.ventana_retiro_hasta).slice(0, 10)}` : ''}
              {despacho_tecnico.ventana_retiro_horario ? ` · ${despacho_tecnico.ventana_retiro_horario}` : ''}
            </div>
          )}

          <PoolMapaRutaCompulsa
            mode="readonly-route"
            height={195}
            origenDireccion={cotizacion.origen_direccion}
            origenLat={despacho_tecnico.origen_lat}
            origenLng={despacho_tecnico.origen_lng}
            origenHorario={despacho_tecnico.ventana_retiro_horario}
            origenReferencia={despacho_tecnico.origen_referencia_acceso}
            destinoDireccion={cotizacion.destino_direccion}
            destinoLat={despacho_tecnico.destino_lat}
            destinoLng={despacho_tecnico.destino_lng}
            destinoHorario={despacho_tecnico.destino_horario_recepcion}
            destinoReferencia={despacho_tecnico.destino_referencia_acceso}
          />
        </div>

        {/* Formulario anti-sorpresas */}
        {!aprobada && (
          <form onSubmit={enviarCotizacion} className="pmprod-card" style={{ gap: '0.85rem' }}>
            <div style={{ fontWeight: 800, fontSize: '0.94rem' }}>Cotizar servicio y condiciones</div>
            {cerradaSinElegir && (
              <div style={{ fontSize: '0.8rem', color: '#64748b' }}>Esta solicitud ya fue cerrada ({cotizacion.estado}). Solo lectura.</div>
            )}

            {/* 1. Origen real */}
            <div style={{ display: 'grid', gap: '0.4rem' }}>
              <div style={{ fontSize: '0.75rem', fontWeight: 800, color: '#334155' }}>1. Modalidad en Origen</div>
              <div style={{ display: 'flex', gap: '0.45rem' }}>
                <button type="button" disabled={cerradaSinElegir} onClick={() => setModalidadOrigen('RETIRO_EN_PLANTA')} style={pillBtn(modalidadOrigen === 'RETIRO_EN_PLANTA')}>
                  🏭 Retiro en planta
                </button>
                <button type="button" disabled={cerradaSinElegir} onClick={() => setModalidadOrigen('ENTREGA_EN_RECEPTORIA_ORIGEN')} style={pillBtn(modalidadOrigen === 'ENTREGA_EN_RECEPTORIA_ORIGEN')}>
                  🏢 Entrega en receptoría
                </button>
              </div>
              {modalidadOrigen === 'ENTREGA_EN_RECEPTORIA_ORIGEN' && (
                <input
                  type="text"
                  required
                  disabled={cerradaSinElegir}
                  value={receptoriaOrigenDir}
                  onChange={(e) => setReceptoriaOrigenDir(e.target.value)}
                  placeholder="Dirección de su receptoría / depósito en origen"
                  className="pmprod-input"
                />
              )}
            </div>

            {/* 2. Destino real */}
            <div style={{ display: 'grid', gap: '0.4rem' }}>
              <div style={{ fontSize: '0.75rem', fontWeight: 800, color: '#334155' }}>2. Modalidad en Destino</div>
              <div style={{ display: 'flex', gap: '0.45rem' }}>
                <button type="button" disabled={cerradaSinElegir} onClick={() => setModalidadDestino('PUERTA_DEPOSITO_LAMDA_LP')} style={pillBtn(modalidadDestino === 'PUERTA_DEPOSITO_LAMDA_LP')}>
                  📍 Puerta LAMDA (La Plata)
                </button>
                <button
                  type="button"
                  disabled={cerradaSinElegir || cotizacion.tramo_cotizado === 'TRAMO_2_CABECERA_DESTINO'}
                  onClick={() => setModalidadDestino('DESCARGA_CABECERA_INTERMEDIA')}
                  style={pillBtn(modalidadDestino === 'DESCARGA_CABECERA_INTERMEDIA')}
                >
                  🔀 Cabecera intermedia
                </button>
              </div>
              {modalidadDestino === 'DESCARGA_CABECERA_INTERMEDIA' && (
                <div style={{ display: 'grid', gap: '0.35rem' }}>
                  <input
                    type="text"
                    required
                    disabled={cerradaSinElegir}
                    value={cabeceraTexto}
                    onChange={(e) => setCabeceraTexto(e.target.value)}
                    placeholder="Ej: Villa Soldati, CABA"
                    className="pmprod-input"
                  />
                  <div style={{ fontSize: '0.72rem', color: '#92400e', background: '#fffbeb', border: '1px solid #fde68a', borderRadius: '8px', padding: '0.45rem 0.6rem', display: 'flex', gap: '0.4rem', alignItems: 'flex-start' }}>
                    <AlertTriangle size={14} style={{ flexShrink: 0, marginTop: '2px' }} />
                    <span>Tu oferta se registrará como <strong>Tramo 1</strong>. LAMDA empalmará un 2° tramo hasta La Plata.</span>
                  </div>
                </div>
              )}
            </div>

            {/* 3. Tarifa, Seguro e IVA */}
            <div style={{ display: 'grid', gap: '0.5rem' }}>
              <div style={{ fontSize: '0.75rem', fontWeight: 800, color: '#334155' }}>3. Tarifa, Seguro y Facturación</div>
              <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1.4fr) minmax(0, 0.8fr)', gap: '0.5rem' }}>
                <label style={{ fontSize: '0.72rem', fontWeight: 700, color: '#475569' }}>
                  Tarifa base flete (neto $)
                  <input type="number" step="0.01" min="1" required disabled={cerradaSinElegir} value={tarifaBaseNeta} onChange={(e) => setTarifaBaseNeta(e.target.value)} placeholder="Ej: 45000" className="pmprod-input" style={{ marginTop: '2px', fontWeight: 800 }} />
                </label>
                <label style={{ fontSize: '0.72rem', fontWeight: 700, color: '#475569' }}>
                  IVA (%)
                  <select disabled={cerradaSinElegir} value={ivaPct} onChange={(e) => setIvaPct(e.target.value)} className="pmprod-select" style={{ marginTop: '2px' }}>
                    <option value="21">21%</option>
                    <option value="10.5">10,5%</option>
                    <option value="0">0%</option>
                  </select>
                </label>
              </div>

              <div style={{ display: 'flex', gap: '0.35rem' }}>
                <button type="button" disabled={cerradaSinElegir} onClick={() => setSeguroModo('INCLUIDO_EN_TARIFA')} style={pillBtn(seguroModo === 'INCLUIDO_EN_TARIFA')}>
                  🛡️ Seguro inc.
                </button>
                <button type="button" disabled={cerradaSinElegir} onClick={() => setSeguroModo('ADICIONAL_VALOR_DECLARADO')} style={pillBtn(seguroModo === 'ADICIONAL_VALOR_DECLARADO')}>
                  + Seguro adic.
                </button>
                <button type="button" disabled={cerradaSinElegir} onClick={() => setSeguroModo('SIN_SEGURO')} style={pillBtn(seguroModo === 'SIN_SEGURO')}>
                  Sin seguro
                </button>
              </div>

              {seguroModo === 'ADICIONAL_VALOR_DECLARADO' && (
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.5rem' }}>
                  <label style={{ fontSize: '0.71rem', color: '#475569', fontWeight: 700 }}>
                    % s/valor decl.
                    <input type="number" step="0.01" min="0" disabled={cerradaSinElegir} value={seguroPorcentaje} onChange={(e) => { setSeguroPorcentaje(e.target.value); setSeguroMontoNeto(''); }} placeholder="Ej: 1.5" className="pmprod-input" style={{ marginTop: '2px' }} />
                  </label>
                  <label style={{ fontSize: '0.71rem', color: '#475569', fontWeight: 700 }}>
                    o monto neto ($)
                    <input type="number" step="0.01" min="0" disabled={cerradaSinElegir} value={seguroMontoNeto} onChange={(e) => { setSeguroMontoNeto(e.target.value); setSeguroPorcentaje(''); }} placeholder="Ej: 15000" className="pmprod-input" style={{ marginTop: '2px' }} />
                  </label>
                </div>
              )}

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.5rem' }}>
                <label style={{ fontSize: '0.72rem', fontWeight: 700, color: '#475569' }}>
                  Factura emitida a
                  <select disabled={cerradaSinElegir} value={facturaANombreDe} onChange={(e) => setFacturaANombreDe(e.target.value)} className="pmprod-select" style={{ marginTop: '2px' }}>
                    <option value="PRODUCTOR">Al Productor</option>
                    <option value="LAMDA">A LAMDA (La Plata)</option>
                  </select>
                </label>
                <label style={{ fontSize: '0.72rem', fontWeight: 700, color: '#475569' }}>
                  Tránsito est. (días)
                  <input type="number" min="0" disabled={cerradaSinElegir} value={plazoDias} onChange={(e) => setPlazoDias(e.target.value)} className="pmprod-input" style={{ marginTop: '2px' }} />
                </label>
              </div>

              <div style={{ background: '#f8fafc', border: '1px solid #cbd5e1', borderRadius: '10px', padding: '0.65rem', display: 'grid', gap: '0.45rem' }}>
                <div style={{ fontSize: '0.75rem', fontWeight: 800, color: '#0f172a', display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
                  <Calendar size={14} style={{ color: '#0284c7' }} /> 4. Compromiso de fechas
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.45rem' }}>
                  <label style={{ fontSize: '0.72rem', fontWeight: 700, color: '#334155' }}>
                    Fecha concreta de retiro *
                    <input type="date" required disabled={cerradaSinElegir} value={fechaRetiroComp} onChange={(e) => setFechaRetiroComp(e.target.value)} className="pmprod-input" style={{ marginTop: '2px' }} />
                  </label>
                  <label style={{ fontSize: '0.72rem', fontWeight: 700, color: '#334155' }}>
                    Fecha est. entrega destino *
                    <input type="date" required disabled={cerradaSinElegir} min={fechaRetiroComp || undefined} value={fechaEntregaEst} onChange={(e) => setFechaEntregaEst(e.target.value)} className="pmprod-input" style={{ marginTop: '2px' }} />
                  </label>
                </div>
                <input
                  type="text"
                  disabled={cerradaSinElegir}
                  value={horarioRetiroEst}
                  onChange={(e) => setHorarioRetiroEst(e.target.value)}
                  placeholder="Franja horaria estimada de retiro (ej: Mañana de 9:00 a 12:00 hs)"
                  className="pmprod-input"
                />
                {fechaRetiroComp && (
                  (despacho_tecnico.ventana_retiro_desde && fechaRetiroComp < String(despacho_tecnico.ventana_retiro_desde).slice(0, 10)) ||
                  (despacho_tecnico.ventana_retiro_hasta && fechaRetiroComp > String(despacho_tecnico.ventana_retiro_hasta).slice(0, 10))
                ) && (
                  <div style={{ fontSize: '0.72rem', color: '#92400e', background: '#fffbeb', border: '1px solid #fde68a', borderRadius: '8px', padding: '0.4rem 0.55rem' }}>
                    ⚠️ Esta fecha queda fuera de la ventana pedida por el productor. Igual podés enviarla indicando el motivo en aclaraciones.
                  </div>
                )}
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr', gap: '0.45rem' }}>
                <input
                  type="text"
                  disabled={cerradaSinElegir}
                  value={frecuenciaSalidas}
                  onChange={(e) => setFrecuenciaSalidas(e.target.value)}
                  placeholder="Frecuencia de salidas (ej: Lun, Mié y Vie)"
                  className="pmprod-input"
                />
                <input
                  type="text"
                  disabled={cerradaSinElegir}
                  value={observaciones}
                  onChange={(e) => setObservaciones(e.target.value)}
                  placeholder="Aclaraciones opcionales (horarios, palletizado, etc.)"
                  className="pmprod-input"
                />
              </div>
            </div>

            {/* Total en vivo */}
            <div style={{ background: '#f0f9ff', border: '1px solid #bae6fd', borderRadius: '10px', padding: '0.7rem 0.85rem', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.4rem' }}>
              <div style={{ fontSize: '0.74rem', color: '#0c4a6e' }}>
                <div>Neto: <strong>{formatArs(calculoLive.neto)}</strong>{calculoLive.segNeto > 0 ? ` (inc. seg. ${formatArs(calculoLive.segNeto)})` : ''} · IVA {ivaPct}%: {formatArs(calculoLive.ivaMonto)}</div>
                {calculoLive.porKg > 0 && <div style={{ color: '#0369a1' }}>Ref. neto: {formatArs(calculoLive.porKg)}/kg</div>}
              </div>
              <div style={{ textAlign: 'right' }}>
                <div style={{ fontSize: '0.68rem', color: '#0369a1', fontWeight: 700, textTransform: 'uppercase' }}>Total Final</div>
                <div style={{ fontSize: '1.15rem', fontWeight: 900, color: '#0c4a6e' }}>{formatArs(calculoLive.total)}</div>
              </div>
            </div>

            {!cerradaSinElegir && (
              <button type="submit" disabled={saving || Number(tarifaBaseNeta || 0) <= 0} className="pmprod-btn pmprod-btn-primary" style={{ background: '#0284c7', borderColor: '#0284c7', width: '100%', padding: '0.75rem' }}>
                {saving ? 'Enviando...' : (cotizacion.estado === 'COTIZADA' ? 'Actualizar Presupuesto Oficial' : 'Enviar Presupuesto Oficial')}
              </button>
            )}
          </form>
        )}

        {/* Panel Operativo de Viaje (solo APROBADA) */}
        {aprobada && (
          <div className="pmprod-card" style={{ borderColor: '#6ee7b7', gap: '0.75rem' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.4rem' }}>
              <div style={{ fontWeight: 800, color: '#065f46', display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                <ShieldCheck size={18} /> Viaje Adjudicado ({formatArs(cotizacion.monto_neto)} neto)
              </div>
              <span className="pmprod-pill" style={{ background: '#d1fae5', color: '#065f46' }}>{envio_troncal?.estado || 'PENDIENTE_RETIRO'}</span>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.5rem' }}>
              <input type="text" value={numeroGuia} onChange={(e) => setNumeroGuia(e.target.value)} placeholder="Nº Guía / Remito" className="pmprod-input" />
              <input type="text" value={patente} onChange={(e) => setPatente(e.target.value)} placeholder="Patente" className="pmprod-input" />
              <input type="text" value={choferNombre} onChange={(e) => setChoferNombre(e.target.value)} placeholder="Chofer asignado" className="pmprod-input" />
              <input type="date" value={fechaEta} onChange={(e) => setFechaEta(e.target.value)} title="Fecha estimada arribo La Plata" className="pmprod-input" />
            </div>
            <input type="file" accept="image/*,application/pdf" onChange={(e) => setRemitoFile(e.target.files?.[0] || null)} style={{ fontSize: '0.78rem' }} />
            <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
              <button type="button" disabled={saving || !envio_troncal} onClick={() => actualizarViaje('EN_TRANSITO')} className="pmprod-btn" style={{ flex: 1, background: '#0284c7', color: '#fff', borderColor: '#0284c7' }}>
                🚚 En Tránsito a La Plata
              </button>
              <button type="button" disabled={saving || !envio_troncal} onClick={() => actualizarViaje('ARRIBADO_DEPOSITO')} className="pmprod-btn pmprod-btn-primary" style={{ flex: 1 }}>
                <CheckCircle2 size={15} /> Arribado a Depósito
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
