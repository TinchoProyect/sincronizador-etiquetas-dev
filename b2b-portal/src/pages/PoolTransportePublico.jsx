import React, { useState, useEffect } from 'react';
import { Loader2, Truck, Package, CheckCircle2 } from 'lucide-react';
import { fetchPoolPublic, formatArs } from '../utils/poolApi';

export default function PoolTransportePublico({ path }) {
  const rawPath = path || window.location.pathname || window.location.hash || '';
  const match = rawPath.match(/\/pool\/transporte\/([^/?#]+)/i);
  const token = match ? match[1] : '';

  const [loading, setLoading] = useState(true);
  const [data, setData] = useState(null);
  const [errorMsg, setErrorMsg] = useState('');
  const [saving, setSaving] = useState(false);

  // Cotización
  const [montoNeto, setMontoNeto] = useState('');
  const [ivaPct, setIvaPct] = useState('21');
  const [plazoDias, setPlazoDias] = useState('2');
  const [incluyeSeguro, setIncluyeSeguro] = useState(true);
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
      if (cot) {
        if (cot.monto_neto) setMontoNeto(String(cot.monto_neto));
        if (cot.alicuota_iva !== undefined) setIvaPct(String(cot.alicuota_iva));
        if (cot.plazo_transito_dias) setPlazoDias(String(cot.plazo_transito_dias));
        setIncluyeSeguro(Boolean(cot.incluye_seguro));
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

  const enviarCotizacion = async (e) => {
    e.preventDefault();
    try {
      setSaving(true);
      setErrorMsg('');
      await fetchPoolPublic(`/transporte/${encodeURIComponent(token)}/cotizar`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          monto_neto: Number(montoNeto),
          alicuota_iva: Number(ivaPct),
          plazo_transito_dias: Number(plazoDias),
          incluye_seguro: incluyeSeguro,
          observaciones
        })
      });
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
      <div className="spinner-container" style={{ minHeight: '100dvh', width: '100vw' }}>
        <Loader2 className="spinner" />
        <p style={{ color: 'var(--text-secondary)' }}>Cargando solicitud de transporte...</p>
      </div>
    );
  }

  if (errorMsg && !data) {
    return (
      <div style={{ minHeight: '100dvh', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '1.5rem' }}>
        <div style={{ background: 'var(--bg-card)', border: '1px solid rgba(239,68,68,0.4)', borderRadius: '14px', padding: '1.5rem', color: '#fca5a5' }}>{errorMsg}</div>
      </div>
    );
  }

  const { cotizacion, despacho_tecnico, envio_troncal } = data;
  const aprobada = cotizacion.estado === 'APROBADA';
  const cerradaSinElegir = ['RECHAZADA', 'EXPIRADA'].includes(cotizacion.estado);

  return (
    <div style={{ maxWidth: '720px', margin: '0 auto', padding: '1.1rem', display: 'flex', flexDirection: 'column', gap: '1rem' }}>
      <header style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderBottom: '1px solid var(--border-glass)', paddingBottom: '0.85rem' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.7rem' }}>
          <img src="/logo_LAMDA.png?v=4" alt="LAMDA" style={{ height: '26px' }} />
          <div>
            <div style={{ fontSize: '0.74rem', color: '#38bdf8', fontWeight: 800 }}>PORTAL TRANSPORTE / EXPRESO</div>
            <h1 style={{ margin: 0, fontSize: '1.15rem' }}>{cotizacion.nombre_transporte}</h1>
          </div>
        </div>
        <span style={{ padding: '4px 10px', borderRadius: '999px', fontSize: '0.76rem', fontWeight: 800, background: aprobada ? 'rgba(16,185,129,0.2)' : 'rgba(56,189,248,0.2)', color: aprobada ? '#6ee7b7' : '#bae6fd' }}>
          {cotizacion.estado}
        </span>
      </header>

      {errorMsg && <div style={{ background: 'rgba(239,68,68,0.14)', border: '1px solid rgba(239,68,68,0.4)', borderRadius: '10px', padding: '0.8rem', color: '#fca5a5', fontSize: '0.85rem' }}>{errorMsg}</div>}

      {/* Datos Técnicos del Despacho */}
      <div style={{ background: 'var(--bg-card)', border: '1px solid var(--border-glass)', borderRadius: '14px', padding: '1rem', display: 'grid', gap: '0.45rem', fontSize: '0.86rem' }}>
        <div style={{ fontWeight: 800, fontSize: '0.95rem', display: 'flex', alignItems: 'center', gap: '0.45rem', color: '#c4b5fd' }}>
          <Package size={17} /> Datos Técnicos de la Carga ({despacho_tecnico.campana_codigo})
        </div>
        <div>Origen: <strong>{cotizacion.origen_direccion}</strong></div>
        <div>Destino: <strong>{cotizacion.destino_direccion}</strong></div>
        <div>Volumen: <strong>{cotizacion.cajas_estimadas} cajas</strong> ({cotizacion.kilos_totales_estimados} kg brutos aprox. · {cotizacion.volumen_m3_estimado || '-'} m³)</div>
        <div>Envase: {despacho_tecnico.tipo_envase} · Peso bruto caja: {despacho_tecnico.peso_bruto_caja_kg} kg</div>
        <div style={{ background: 'rgba(245,158,11,0.12)', border: '1px solid rgba(245,158,11,0.35)', borderRadius: '8px', padding: '0.6rem', color: '#fde68a' }}>
          <strong>Condiciones de estiba:</strong> {cotizacion.condiciones_estiba}
        </div>
      </div>

      {/* Formulario Cotización */}
      {!aprobada && (
        <form onSubmit={enviarCotizacion} style={{ background: 'var(--bg-card)', border: '1px solid var(--border-glass)', borderRadius: '14px', padding: '1rem', display: 'grid', gap: '0.75rem' }}>
          <h3 style={{ margin: 0 }}>Cargar Cotización Puerta a Puerta</h3>
          {cerradaSinElegir && (
            <div style={{ color: '#94a3b8', fontSize: '0.84rem' }}>Esta solicitud ya fue cerrada ({cotizacion.estado}). Solo lectura.</div>
          )}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.65rem' }}>
            <div>
              <label style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>Tarifa Neta ($ ARS)</label>
              <input type="number" step="0.01" required disabled={cerradaSinElegir} value={montoNeto} onChange={(e) => setMontoNeto(e.target.value)} style={{ width: '100%', padding: '0.6rem', borderRadius: '8px', border: '1px solid var(--border-glass)', background: '#0f172a', color: '#fff' }} />
            </div>
            <div>
              <label style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>IVA (%)</label>
              <select disabled={cerradaSinElegir} value={ivaPct} onChange={(e) => setIvaPct(e.target.value)} style={{ width: '100%', padding: '0.6rem', borderRadius: '8px', border: '1px solid var(--border-glass)', background: '#0f172a', color: '#fff' }}>
                <option value="21">21%</option>
                <option value="10.5">10,5%</option>
                <option value="0">0%</option>
              </select>
            </div>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.65rem', alignItems: 'center' }}>
            <div>
              <label style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>Plazo estimado (días)</label>
              <input type="number" min="1" disabled={cerradaSinElegir} value={plazoDias} onChange={(e) => setPlazoDias(e.target.value)} style={{ width: '100%', padding: '0.6rem', borderRadius: '8px', border: '1px solid var(--border-glass)', background: '#0f172a', color: '#fff' }} />
            </div>
            <label style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', fontSize: '0.84rem', marginTop: '1rem' }}>
              <input type="checkbox" disabled={cerradaSinElegir} checked={incluyeSeguro} onChange={(e) => setIncluyeSeguro(e.target.checked)} />
              Incluye seguro de carga
            </label>
          </div>
          <input
            type="text"
            disabled={cerradaSinElegir}
            value={observaciones}
            onChange={(e) => setObservaciones(e.target.value)}
            placeholder="Observaciones o días de retiro/entrega"
            style={{ width: '100%', padding: '0.6rem', borderRadius: '8px', border: '1px solid var(--border-glass)', background: '#0f172a', color: '#fff' }}
          />
          {!cerradaSinElegir && (
            <button type="submit" disabled={saving} style={{ padding: '0.75rem', borderRadius: '10px', border: 'none', background: 'linear-gradient(90deg, #0284c7, #2563eb)', color: '#fff', fontWeight: 800, cursor: 'pointer' }}>
              {saving ? 'Enviando...' : 'Enviar Cotización a LAMDA'}
            </button>
          )}
        </form>
      )}

      {/* Panel Operativo de Viaje (solo cuando la cotización fue APROBADA) */}
      {aprobada && (
        <div style={{ background: 'var(--bg-card)', border: '1px solid rgba(16,185,129,0.4)', borderRadius: '14px', padding: '1rem', display: 'grid', gap: '0.75rem' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <h3 style={{ margin: 0, display: 'flex', alignItems: 'center', gap: '0.45rem', color: '#6ee7b7' }}>
              <Truck size={18} /> Gestión del Viaje Aprobado ({formatArs(cotizacion.monto_neto)} neto)
            </h3>
            <span style={{ fontSize: '0.78rem', fontWeight: 800 }}>{envio_troncal?.estado || 'PENDIENTE_CONFIRM_POOL'}</span>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.65rem' }}>
            <input type="text" value={numeroGuia} onChange={(e) => setNumeroGuia(e.target.value)} placeholder="Nº de Guía / Remito" style={{ padding: '0.6rem', borderRadius: '8px', border: '1px solid var(--border-glass)', background: '#0f172a', color: '#fff' }} />
            <input type="text" value={patente} onChange={(e) => setPatente(e.target.value)} placeholder="Patente vehículo" style={{ padding: '0.6rem', borderRadius: '8px', border: '1px solid var(--border-glass)', background: '#0f172a', color: '#fff' }} />
            <input type="text" value={choferNombre} onChange={(e) => setChoferNombre(e.target.value)} placeholder="Chofer asignado" style={{ padding: '0.6rem', borderRadius: '8px', border: '1px solid var(--border-glass)', background: '#0f172a', color: '#fff' }} />
            <input type="date" value={fechaEta} onChange={(e) => setFechaEta(e.target.value)} title="Fecha estimada arribo La Plata" style={{ padding: '0.6rem', borderRadius: '8px', border: '1px solid var(--border-glass)', background: '#0f172a', color: '#fff' }} />
          </div>
          <input type="file" accept="image/*,application/pdf" onChange={(e) => setRemitoFile(e.target.files?.[0] || null)} style={{ fontSize: '0.82rem' }} />
          <div style={{ fontSize: '0.78rem', color: '#bae6fd', background: 'rgba(2,132,199,0.12)', border: '1px solid rgba(56,189,248,0.3)', borderRadius: '8px', padding: '0.55rem 0.7rem' }}>
            Al confirmar <strong>En Tránsito hacia La Plata</strong> con el N° de guía, los compradores de nivel inicial quedan habilitados automáticamente para transferir al productor.
          </div>
          <div style={{ display: 'flex', gap: '0.6rem', flexWrap: 'wrap' }}>
            <button type="button" disabled={saving || !envio_troncal} onClick={() => actualizarViaje('EN_TRANSITO')} style={{ flex: 1, padding: '0.7rem', borderRadius: '8px', border: 'none', background: '#0284c7', color: '#fff', fontWeight: 800, cursor: 'pointer' }}>
              🚚 Marcar En Tránsito hacia La Plata
            </button>
            <button type="button" disabled={saving || !envio_troncal} onClick={() => actualizarViaje('ARRIBADO_DEPOSITO')} style={{ flex: 1, padding: '0.7rem', borderRadius: '8px', border: 'none', background: '#059669', color: '#fff', fontWeight: 800, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: '4px' }}>
              <CheckCircle2 size={16} /> Marcar Arribado a Depósito LAMDA
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
