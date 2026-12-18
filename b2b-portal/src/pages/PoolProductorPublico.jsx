import React, { useState, useEffect } from 'react';
import { Loader2, Factory, CheckCircle2, XCircle, Truck, Lock, Upload } from 'lucide-react';
import { fetchPoolPublic, formatArs, resolvePoolMediaUrl } from '../utils/poolApi';

export default function PoolProductorPublico({ path }) {
  const rawPath = path || window.location.pathname || window.location.hash || '';
  const match = rawPath.match(/\/pool\/productor\/([^/?#]+)/i);
  const token = match ? match[1] : '';

  const [loading, setLoading] = useState(true);
  const [data, setData] = useState(null);
  const [errorMsg, setErrorMsg] = useState('');
  const [saving, setSaving] = useState(false);

  // Campos editables antes de congelar snapshot
  const [precioBase, setPrecioBase] = useState('');
  const [ivaPct, setIvaPct] = useState('21');
  const [cupoMin, setCupoMin] = useState('10');
  const [cbu, setCbu] = useState('');
  const [alias, setAlias] = useState('');
  const [fotoFile, setFotoFile] = useState(null);

  const cargar = async () => {
    try {
      setLoading(true);
      setErrorMsg('');
      const res = await fetchPoolPublic(`/productor/${encodeURIComponent(token)}`);
      setData(res.data);
      const c = res.data?.campana || {};
      const p = res.data?.productor || {};
      setPrecioBase(c.precio_productor_neto_caja || '');
      setIvaPct(String(c.alicuota_iva_producto || 21));
      setCupoMin(String(c.cupo_minimo_cajas || 10));
      setCbu(p.cbu || '');
      setAlias(p.alias_bancario || '');
    } catch (err) {
      setErrorMsg(err.message || 'No se pudo abrir el panel del productor.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (token) cargar();
  }, [token]);

  const guardarFicha = async (e) => {
    e.preventDefault();
    try {
      setSaving(true);
      await fetchPoolPublic(`/productor/${encodeURIComponent(token)}/ficha`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          precio_productor_neto_caja: Number(precioBase),
          alicuota_iva_producto: Number(ivaPct),
          cupo_minimo_cajas: Number(cupoMin),
          cbu,
          alias_bancario: alias
        })
      });
      await cargar();
    } catch (err) {
      setErrorMsg(err.message);
    } finally {
      setSaving(false);
    }
  };

  const subirFoto = async () => {
    if (!fotoFile) return;
    try {
      setSaving(true);
      const fd = new FormData();
      fd.append('archivo', fotoFile);
      fd.append('categoria', 'FOTO_LOTE');
      await fetchPoolPublic(`/productor/${encodeURIComponent(token)}/fotos`, { method: 'POST', body: fd });
      setFotoFile(null);
      await cargar();
    } catch (err) {
      setErrorMsg(err.message);
    } finally {
      setSaving(false);
    }
  };

  const validarOrden = async (ordenId, accion) => {
    let motivo = '';
    let facturaNro = '';
    if (accion === 'RECHAZAR') {
      motivo = window.prompt('Indicá el motivo por el cual observás el comprobante:') || '';
      if (motivo.trim().length < 5) return;
    } else {
      facturaNro = window.prompt('N° de factura emitida al comprador (opcional):') || '';
    }
    try {
      setSaving(true);
      await fetchPoolPublic(`/productor/${encodeURIComponent(token)}/ordenes/${ordenId}/validar-pago`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ accion, motivo, factura_productor_nro: facturaNro })
      });
      await cargar();
    } catch (err) {
      setErrorMsg(err.message);
    } finally {
      setSaving(false);
    }
  };

  const marcarEntregadoTransporte = async () => {
    const cajas = window.prompt('Confirmá cantidad total de cajas entregadas al expreso:', String(data?.campana?.cajas_reservadas_activas || ''));
    if (!cajas) return;
    try {
      setSaving(true);
      await fetchPoolPublic(`/productor/${encodeURIComponent(token)}/entregar-transporte`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ cajas_declaradas: Number(cajas) })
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
        <p style={{ color: 'var(--text-secondary)' }}>Cargando Panel del Productor...</p>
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

  const { campana, productor, fotos = [], ordenes = [], envio_troncal } = data;
  const congelado = Boolean(campana.snapshot_congelado);

  return (
    <div style={{ maxWidth: '960px', margin: '0 auto', padding: '1.1rem', display: 'flex', flexDirection: 'column', gap: '1.1rem' }}>
      <header style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: '0.75rem', borderBottom: '1px solid var(--border-glass)', paddingBottom: '0.85rem' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
          <img src="/logo_LAMDA.png?v=4" alt="LAMDA" style={{ height: '28px' }} />
          <div>
            <div style={{ fontSize: '0.76rem', color: '#fbbf24', fontWeight: 800 }}>PANEL PRODUCTOR EXTERNO</div>
            <h1 style={{ margin: 0, fontSize: '1.2rem' }}>{productor.nombre_marca} ({productor.razon_social})</h1>
          </div>
        </div>
        <span style={{ padding: '4px 10px', borderRadius: '999px', fontSize: '0.78rem', fontWeight: 800, background: 'rgba(124,58,237,0.2)', color: '#c4b5fd' }}>
          {campana.codigo} · {campana.estado}
        </span>
      </header>

      {errorMsg && <div style={{ background: 'rgba(239,68,68,0.14)', border: '1px solid rgba(239,68,68,0.4)', borderRadius: '10px', padding: '0.8rem', color: '#fca5a5', fontSize: '0.85rem' }}>{errorMsg}</div>}

      {/* Estado del Pool en Vivo */}
      <div style={{ background: 'var(--bg-card)', border: '1px solid var(--border-glass)', borderRadius: '14px', padding: '1rem', display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '0.8rem' }}>
        <div>
          <div style={{ fontSize: '0.74rem', color: 'var(--text-muted)' }}>AVANCE DEL POOL</div>
          <div style={{ fontSize: '1.3rem', fontWeight: 900, color: '#6ee7b7' }}>{campana.cajas_reservadas_activas} / {campana.cupo_minimo_cajas} cajas</div>
          <div style={{ fontSize: '0.78rem', color: 'var(--text-secondary)' }}>{campana.cajas_reservadas_activas * campana.peso_neto_caja_kg} kg comprometidos</div>
        </div>
        <div>
          <div style={{ fontSize: '0.74rem', color: 'var(--text-muted)' }}>BASE SALIDA PLANTA</div>
          <div style={{ fontSize: '1.2rem', fontWeight: 800 }}>{formatArs(campana.precio_productor_neto_caja || 0)} / caja</div>
          <div style={{ fontSize: '0.78rem', color: 'var(--text-secondary)' }}>IVA {Number(campana.alicuota_iva_producto)}%</div>
        </div>
        <div>
          <div style={{ fontSize: '0.74rem', color: 'var(--text-muted)' }}>PRECIO PLANO EN LA PLATA</div>
          <div style={{ fontSize: '1.2rem', fontWeight: 800, color: '#c4b5fd' }}>{campana.precio_plano_final_caja ? formatArs(campana.precio_plano_final_caja) : 'En armado LAMDA'}</div>
          <div style={{ fontSize: '0.78rem', color: 'var(--text-secondary)' }}>{congelado ? '🔒 Snapshot congelado' : '🔓 Editable'}</div>
        </div>
      </div>

      {/* Ficha Técnica y Fotos */}
      <div style={{ background: 'var(--bg-card)', border: '1px solid var(--border-glass)', borderRadius: '14px', padding: '1rem' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.75rem' }}>
          <h3 style={{ margin: 0, display: 'flex', alignItems: 'center', gap: '0.45rem' }}><Factory size={18} /> Ficha Técnica y Cobro del Lote</h3>
          {congelado && <span style={{ fontSize: '0.75rem', color: '#fbbf24', display: 'inline-flex', alignItems: 'center', gap: '4px' }}><Lock size={13} /> Ficha bloqueada tras publicación</span>}
        </div>
        <form onSubmit={guardarFicha} style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '0.75rem' }}>
          <div>
            <label style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>Precio Neto Planta / Caja ($)</label>
            <input type="number" step="0.01" disabled={congelado} value={precioBase} onChange={(e) => setPrecioBase(e.target.value)} style={{ width: '100%', padding: '0.55rem', borderRadius: '8px', border: '1px solid var(--border-glass)', background: '#0f172a', color: '#fff' }} />
          </div>
          <div>
            <label style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>IVA aplicable</label>
            <select disabled={congelado} value={ivaPct} onChange={(e) => setIvaPct(e.target.value)} style={{ width: '100%', padding: '0.55rem', borderRadius: '8px', border: '1px solid var(--border-glass)', background: '#0f172a', color: '#fff' }}>
              <option value="21">21%</option>
              <option value="10.5">10,5%</option>
            </select>
          </div>
          <div>
            <label style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>Cupo mínimo (cajas)</label>
            <input type="number" disabled={congelado} value={cupoMin} onChange={(e) => setCupoMin(e.target.value)} style={{ width: '100%', padding: '0.55rem', borderRadius: '8px', border: '1px solid var(--border-glass)', background: '#0f172a', color: '#fff' }} />
          </div>
          <div>
            <label style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>CBU</label>
            <input type="text" disabled={congelado} value={cbu} onChange={(e) => setCbu(e.target.value)} style={{ width: '100%', padding: '0.55rem', borderRadius: '8px', border: '1px solid var(--border-glass)', background: '#0f172a', color: '#fff' }} />
          </div>
          <div>
            <label style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>Alias bancario</label>
            <input type="text" disabled={congelado} value={alias} onChange={(e) => setAlias(e.target.value)} style={{ width: '100%', padding: '0.55rem', borderRadius: '8px', border: '1px solid var(--border-glass)', background: '#0f172a', color: '#fff' }} />
          </div>
          {!congelado && (
            <div style={{ display: 'flex', alignItems: 'flex-end' }}>
              <button type="submit" disabled={saving} style={{ width: '100%', padding: '0.6rem', borderRadius: '8px', border: 'none', background: '#7c3aed', color: '#fff', fontWeight: 700, cursor: 'pointer' }}>
                Guardar Ficha
              </button>
            </div>
          )}
        </form>

        {fotos.length > 0 && (
          <div style={{ display: 'flex', gap: '0.6rem', marginTop: '0.85rem', flexWrap: 'wrap' }}>
            {fotos.map(f => (
              <img key={f.id} src={resolvePoolMediaUrl(f.url_publica)} alt="Lote" style={{ width: '110px', height: '80px', objectFit: 'cover', borderRadius: '8px', border: '1px solid var(--border-glass)' }} />
            ))}
          </div>
        )}
        {!congelado && (
          <div style={{ marginTop: '0.75rem', display: 'flex', gap: '0.5rem', alignItems: 'center', flexWrap: 'wrap' }}>
            <input type="file" accept="image/*" onChange={(e) => setFotoFile(e.target.files?.[0] || null)} style={{ fontSize: '0.82rem' }} />
            <button type="button" onClick={subirFoto} disabled={!fotoFile || saving} style={{ padding: '0.45rem 0.85rem', borderRadius: '8px', border: '1px solid var(--border-glass)', background: 'rgba(255,255,255,0.08)', color: '#fff', cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
              <Upload size={14} /> Subir Foto
            </button>
          </div>
        )}
      </div>

      {/* Comercios Participantes & Validación de Pagos */}
      <div style={{ background: 'var(--bg-card)', border: '1px solid var(--border-glass)', borderRadius: '14px', padding: '1rem' }}>
        <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: '0.75rem', marginBottom: '0.85rem' }}>
          <h3 style={{ margin: 0 }}>Comercios Participantes y Liberación de Pagos</h3>
          {envio_troncal && envio_troncal.estado === 'PENDIENTE_RETIRO' && (
            <button type="button" onClick={marcarEntregadoTransporte} disabled={saving} style={{ padding: '0.55rem 0.95rem', borderRadius: '8px', border: 'none', background: '#059669', color: '#fff', fontWeight: 800, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: '0.4rem' }}>
              <Truck size={16} /> Marcar Lote Entregado al Transporte
            </button>
          )}
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.65rem' }}>
          {ordenes.length === 0 ? (
            <div style={{ color: 'var(--text-secondary)', fontSize: '0.86rem' }}>Aún no hay comercios reservados.</div>
          ) : ordenes.map(o => (
            <div key={o.id} style={{ background: 'rgba(15,23,42,0.55)', border: '1px solid var(--border-glass)', borderRadius: '10px', padding: '0.85rem', display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: '0.75rem' }}>
              <div>
                <div style={{ fontWeight: 800 }}>{o.codigo_orden} · {o.comprador_nombre} ({o.entrega_localidad})</div>
                <div style={{ fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
                  CUIT {o.comprador_cuit} · {o.cantidad_cajas} caja(s) ({o.kilos_totales} kg) · Importe: <strong style={{ color: '#6ee7b7' }}>{formatArs(o.total_final)}</strong>
                </div>
                <div style={{ fontSize: '0.76rem', color: '#cbd5e1', marginTop: '3px' }}>
                  Estado: <strong>{o.estado}</strong> · {o.liberado_para_despacho ? '🔓 Liberada para despacho' : '🔒 Pendiente de liberación'}
                  {o.comprobante_url && <> · <a href={resolvePoolMediaUrl(o.comprobante_url)} target="_blank" rel="noreferrer" style={{ color: '#93c5fd' }}>Ver comprobante</a></>}
                </div>
              </div>
              <div style={{ display: 'flex', gap: '0.45rem', flexWrap: 'wrap' }}>
                {!o.liberado_para_despacho && !String(o.estado).startsWith('CANCELADA') && (
                  <>
                    <button type="button" disabled={saving} onClick={() => validarOrden(o.id, 'LIBERAR_PAGO')} style={{ padding: '0.45rem 0.75rem', borderRadius: '8px', border: 'none', background: '#059669', color: '#fff', fontWeight: 700, cursor: 'pointer', fontSize: '0.8rem', display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                      <CheckCircle2 size={14} /> Pago Acreditado / Liberar
                    </button>
                    <button type="button" disabled={saving} onClick={() => validarOrden(o.id, 'LIBERAR_CTA_CTE')} style={{ padding: '0.45rem 0.75rem', borderRadius: '8px', border: '1px solid #38bdf8', background: 'rgba(56,189,248,0.14)', color: '#bae6fd', fontWeight: 700, cursor: 'pointer', fontSize: '0.8rem' }}>
                      Autorizar Cta. Cte.
                    </button>
                    {o.comprobante_url && (
                      <button type="button" disabled={saving} onClick={() => validarOrden(o.id, 'RECHAZAR')} style={{ padding: '0.45rem 0.75rem', borderRadius: '8px', border: '1px solid #ef4444', background: 'rgba(239,68,68,0.14)', color: '#fca5a5', fontWeight: 700, cursor: 'pointer', fontSize: '0.8rem', display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                        <XCircle size={14} /> Observar
                      </button>
                    )}
                  </>
                )}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
