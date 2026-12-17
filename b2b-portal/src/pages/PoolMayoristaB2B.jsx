import React, { useState, useEffect } from 'react';
import { Layers, Clock, Package, CheckCircle2, ArrowRight, Loader2, RefreshCw } from 'lucide-react';
import Swal from 'sweetalert2';
import { fetchPoolB2B, formatArs, formatTiempoRestante, resolvePoolMediaUrl } from '../utils/poolApi';
import PoolPrecioPlanoCard from '../components/PoolPrecioPlanoCard';
import PoolTrackingStepper from '../components/PoolTrackingStepper';

export default function PoolMayoristaB2B({ profile }) {
  const [subTab, setSubTab] = useState('campanas');
  const [loading, setLoading] = useState(true);
  const [campanas, setCampanas] = useState([]);
  const [misOrdenes, setMisOrdenes] = useState([]);
  const [clienteB2B, setClienteB2B] = useState(null);
  const [errorMsg, setErrorMsg] = useState('');

  // Modal/Drawer rápido de reserva en 2 clics
  const [campanaReserva, setCampanaReserva] = useState(null);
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
      setCampanas(rCamp.data || []);
      setClienteB2B(rCamp.cliente || null);
      setMisOrdenes(rOrd.data || []);
    } catch (err) {
      setErrorMsg(err.message || 'No se pudo cargar Pool Mayorista.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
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

  const abrirReserva = async (camp) => {
    try {
      const det = await fetchPoolB2B(`/b2b/campanas/${camp.slug}`, profile);
      const doms = det.data?.domicilios || [];
      setDomicilios(doms);
      setDomicilioId(doms[0]?.id ? String(doms[0].id) : '');
      setDireccionManual(doms[0]?.direccion || '');
      setCuitInput(det.data?.cliente?.cuit || '');
      setCantidadCajas(1);
      setCampanaReserva(camp);
    } catch (err) {
      Swal.fire('Error', err.message, 'error');
    }
  };

  const confirmarReserva = async (e) => {
    e.preventDefault();
    if (!campanaReserva) return;
    try {
      setSubmitting(true);
      const res = await fetchPoolB2B(`/b2b/campanas/${campanaReserva.slug}/reservar`, profile, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          cantidad_cajas: Number(cantidadCajas),
          domicilio_id: domicilioId ? Number(domicilioId) : null,
          entrega_direccion: direccionManual,
          cuit: cuitInput
        })
      });
      setCampanaReserva(null);
      await cargarTodo();
      setSubTab('ordenes');
      Swal.fire({
        icon: 'success',
        title: `¡Reserva ${res.data.orden.codigo_orden} registrada!`,
        text: 'Podés seguir el progreso del pool en tiempo real desde "Mis Reservas".',
        background: 'hsl(222, 47%, 11%)',
        color: '#f8fafc'
      });
    } catch (err) {
      Swal.fire('No se pudo reservar', err.message, 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const handleUploadComprobante = async (codigoOrden, { file, referencia }) => {
    const fd = new FormData();
    fd.append('archivo', file);
    if (referencia) fd.append('referencia', referencia);
    await fetchPoolB2B(`/b2b/ordenes/${encodeURIComponent(codigoOrden)}/comprobante`, profile, {
      method: 'POST',
      body: fd
    });
    await cargarTodo();
  };

  const handleCancelarReserva = async (orden) => {
    const conf = await Swal.fire({
      title: `¿Cancelar reserva ${orden.codigo_orden}?`,
      text: 'Las cajas volverán al cupo disponible del pool.',
      icon: 'warning',
      showCancelButton: true,
      confirmButtonText: 'Sí, cancelar',
      background: 'hsl(222, 47%, 11%)',
      color: '#f8fafc'
    });
    if (!conf.isConfirmed) return;
    await fetchPoolB2B(`/b2b/ordenes/${encodeURIComponent(orden.codigo_orden)}/cancelar`, profile, {
      method: 'POST'
    });
    await cargarTodo();
  };

  return (
    <div style={{ maxWidth: '1180px', margin: '0 auto', display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
      {/* Header */}
      <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: '0.85rem' }}>
        <div>
          <h1 style={{ margin: 0, fontSize: '1.5rem', fontWeight: 800, display: 'flex', alignItems: 'center', gap: '0.6rem' }}>
            <Layers size={24} style={{ color: '#a78bfa' }} /> Pool Mayorista B2B
          </h1>
          <p style={{ margin: '0.2rem 0 0', fontSize: '0.86rem', color: 'var(--text-secondary)' }}>
            Compras directas a productores de origen consolidadas en La Plata · Precio plano puesto en tu local.
          </p>
        </div>

        <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center' }}>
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
            Campañas Activas ({campanas.length})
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
              cursor: 'pointer'
            }}
          >
            Mis Reservas y Tracking ({misOrdenes.length})
          </button>
          <button type="button" onClick={cargarTodo} title="Actualizar" style={{ background: 'var(--bg-card)', border: '1px solid var(--border-glass)', color: '#cbd5e1', borderRadius: '10px', padding: '0.55rem', cursor: 'pointer' }}>
            <RefreshCw size={16} />
          </button>
        </div>
      </div>

      {loading && (
        <div className="spinner-container" style={{ minHeight: '220px' }}>
          <Loader2 className="spinner" />
          <p style={{ color: 'var(--text-secondary)' }}>Cargando campañas de Pool Mayorista...</p>
        </div>
      )}

      {!loading && errorMsg && (
        <div style={{ background: 'rgba(239,68,68,0.12)', border: '1px solid rgba(239,68,68,0.35)', borderRadius: '12px', padding: '1rem', color: '#fca5a5' }}>
          {errorMsg}
        </div>
      )}

      {!loading && !errorMsg && subTab === 'campanas' && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(340px, 1fr))', gap: '1.1rem' }}>
          {campanas.length === 0 && (
            <div style={{ background: 'var(--bg-card)', border: '1px solid var(--border-glass)', borderRadius: '14px', padding: '2rem', color: 'var(--text-secondary)' }}>
              No hay campañas de Pool Mayorista activas en este momento.
            </div>
          )}

          {campanas.map((c) => {
            const abierta = ['PUBLICADA', 'CUPO_ALCANZADO_ABIERTA'].includes(c.estado);
            const fotoUrl = c.fotos?.[0]?.url ? resolvePoolMediaUrl(c.fotos[0].url) : '';
            const cupoMaxOk = c.disponibles_hasta_maximo === null || c.disponibles_hasta_maximo > 0;

            return (
              <div key={c.id} style={{
                background: 'var(--bg-card)',
                border: '1px solid var(--border-glass)',
                borderRadius: '16px',
                overflow: 'hidden',
                display: 'flex',
                flexDirection: 'column'
              }}>
                {fotoUrl && (
                  <img src={fotoUrl} alt={c.producto_nombre} style={{ width: '100%', height: '185px', objectFit: 'cover', display: 'block' }} />
                )}
                <div style={{ padding: '1.05rem', display: 'flex', flexDirection: 'column', gap: '0.75rem', flex: 1 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem' }}>
                    <span style={{ fontSize: '0.74rem', fontWeight: 800, color: '#fbbf24', textTransform: 'uppercase' }}>
                      {c.productor?.nombre_marca} · {c.origen_texto}
                    </span>
                    <span style={{ fontSize: '0.72rem', fontWeight: 700, padding: '2px 8px', borderRadius: '999px', background: 'rgba(16,185,129,0.16)', color: '#6ee7b7' }}>
                      {c.estado === 'CUPO_ALCANZADO_ABIERTA' ? 'Cupo mínimo OK · Abierta' : c.estado}
                    </span>
                  </div>

                  <div>
                    <h3 style={{ margin: 0, fontSize: '1.08rem', fontWeight: 800, color: '#f8fafc' }}>{c.titulo_comercial}</h3>
                    <div style={{ fontSize: '0.82rem', color: 'var(--text-secondary)', marginTop: '0.25rem' }}>
                      {c.calibre_categoria ? `${c.calibre_categoria} · ` : ''}{c.tipo_envase} · {c.cosecha || 'Nueva cosecha'}
                    </div>
                  </div>

                  {/* Barra de cupo */}
                  <div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.78rem', color: '#cbd5e1', marginBottom: '4px' }}>
                      <span><strong>{c.cajas_reservadas_activas}</strong> de {c.cupo_minimo_cajas} cajas mín.{c.cupo_maximo_cajas ? ` (máx ${c.cupo_maximo_cajas})` : ''}</span>
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', color: '#fbbf24' }}>
                        <Clock size={12} /> {formatTiempoRestante(c.fecha_corte_efectiva)}
                      </span>
                    </div>
                    <div style={{ height: '8px', background: 'rgba(255,255,255,0.08)', borderRadius: '999px', overflow: 'hidden' }}>
                      <div style={{ width: `${c.porcentaje_cupo_minimo}%`, height: '100%', background: 'linear-gradient(90deg, #8b5cf6, #10b981)' }} />
                    </div>
                  </div>

                  <PoolPrecioPlanoCard precioPlano={c.precio_plano} compact />

                  <div style={{ marginTop: 'auto', paddingTop: '0.25rem' }}>
                    <button
                      type="button"
                      disabled={!abierta || !cupoMaxOk}
                      onClick={() => abrirReserva(c)}
                      style={{
                        width: '100%',
                        padding: '0.72rem 1rem',
                        borderRadius: '10px',
                        border: 'none',
                        background: (abierta && cupoMaxOk) ? 'linear-gradient(90deg, #7c3aed, #2563eb)' : 'rgba(255,255,255,0.08)',
                        color: '#fff',
                        fontWeight: 800,
                        cursor: (abierta && cupoMaxOk) ? 'pointer' : 'not-allowed',
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        gap: '0.45rem'
                      }}
                    >
                      <Package size={16} />
                      {abierta ? (cupoMaxOk ? 'Reservar Cajas en este Pool' : 'Cupo Máximo Completo') : 'Ronda en Curso / Cerrada'}
                      <ArrowRight size={15} />
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {!loading && !errorMsg && subTab === 'ordenes' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
          {misOrdenes.length === 0 ? (
            <div style={{ background: 'var(--bg-card)', border: '1px solid var(--border-glass)', borderRadius: '14px', padding: '2rem', color: 'var(--text-secondary)' }}>
              Todavía no realizaste reservas en el Pool Mayorista.
            </div>
          ) : misOrdenes.map((tr) => (
            <PoolTrackingStepper
              key={tr.orden.id}
              trackingData={tr}
              onUploadComprobante={(payload) => handleUploadComprobante(tr.orden.codigo_orden, payload)}
              onCancelarReserva={handleCancelarReserva}
            />
          ))}
        </div>
      )}

      {/* Modal Reserva en 2 clics */}
      {campanaReserva && (
        <div style={{
          position: 'fixed', inset: 0, background: 'rgba(2,6,23,0.78)', backdropFilter: 'blur(6px)',
          zIndex: 1200, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '1rem'
        }}>
          <form onSubmit={confirmarReserva} style={{
            background: 'hsl(222, 47%, 10%)', border: '1px solid rgba(167,139,250,0.4)',
            borderRadius: '16px', maxWidth: '480px', width: '100%', padding: '1.25rem',
            display: 'flex', flexDirection: 'column', gap: '0.85rem'
          }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <h3 style={{ margin: 0, fontSize: '1.1rem' }}>Reservar · {campanaReserva.productor?.nombre_marca}</h3>
              <button type="button" onClick={() => setCampanaReserva(null)} style={{ background: 'none', border: 'none', color: '#94a3b8', fontSize: '1.25rem', cursor: 'pointer' }}>✕</button>
            </div>
            <div style={{ fontSize: '0.84rem', color: '#cbd5e1' }}>
              <strong>{clienteB2B?.razon_social || profile?.nombre_empresa}</strong> · Caja de {campanaReserva.peso_neto_caja_kg} kg
            </div>
            {!clienteB2B?.cuit && (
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
              <label style={{ fontSize: '0.78rem', color: '#94a3b8', display: 'block', marginBottom: '4px' }}>Cantidad de cajas ({campanaReserva.peso_neto_caja_kg} kg c/u)</label>
              <input
                type="number"
                min="1"
                max={campanaReserva.disponibles_hasta_maximo || 99}
                required
                value={cantidadCajas}
                onChange={(e) => setCantidadCajas(Math.max(1, parseInt(e.target.value || '1', 10)))}
                style={{ width: '100%', padding: '0.6rem', borderRadius: '8px', border: '1px solid rgba(255,255,255,0.16)', background: '#0f172a', color: '#fff', fontSize: '1rem', fontWeight: 700 }}
              />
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
            <div style={{ background: 'rgba(16,185,129,0.1)', border: '1px solid rgba(16,185,129,0.3)', borderRadius: '10px', padding: '0.75rem', fontSize: '0.84rem' }}>
              <div>Total Neto ({cantidadCajas} cajas): <strong>{formatArs(cantidadCajas * campanaReserva.precio_plano.neto_caja)}</strong> + IVA {campanaReserva.precio_plano.alicuota_iva}%</div>
              <div style={{ color: '#6ee7b7', fontWeight: 900, fontSize: '1rem', marginTop: '2px' }}>
                Total Final a transferir cuando cierre el pool: {formatArs(cantidadCajas * campanaReserva.precio_plano.final_caja)}
              </div>
            </div>
            <button type="submit" disabled={submitting} style={{
              background: 'linear-gradient(90deg, #7c3aed, #10b981)', border: 'none', borderRadius: '10px',
              padding: '0.8rem', color: '#fff', fontWeight: 800, cursor: 'pointer'
            }}>
              {submitting ? 'Registrando reserva...' : 'Confirmar Reserva Sin Pago Previo'}
            </button>
          </form>
        </div>
      )}
    </div>
  );
}
