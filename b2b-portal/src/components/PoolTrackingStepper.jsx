import React, { useState, useEffect } from 'react';
import { CheckCircle2, Clock, Copy, Upload, AlertTriangle, PackageCheck, ShieldCheck, PencilLine } from 'lucide-react';
import { formatArs, resolvePoolMediaUrl } from '../utils/poolApi';
import { esOrdenEditablePorCliente, resolverEstadoOrdenComercial, getToneBadgeStyle } from '../utils/poolUiHelper';

export default function PoolTrackingStepper({ trackingData, onUploadComprobante, onCancelarReserva, onModificarReserva }) {
  const [referencia, setReferencia] = useState('');
  const [file, setFile] = useState(null);
  const [uploading, setUploading] = useState(false);
  const [copiedKey, setCopiedKey] = useState('');
  const [errorMsg, setErrorMsg] = useState('');

  const [editOpen, setEditOpen] = useState(false);
  const [editCajas, setEditCajas] = useState(1);
  const [savingEdit, setSavingEdit] = useState(false);

  const ordenQty = Number(trackingData?.orden?.cantidad_cajas || 1);
  useEffect(() => {
    setEditCajas(ordenQty);
  }, [ordenQty]);

  if (!trackingData) return null;
  const { orden, campana, pago_productor, envio_troncal, etapas = [], timeline = [], hitos_pago = [] } = trackingData;

  const isCancelada = String(orden.estado || '').startsWith('CANCELADA');
  const hitoActivo = (hitos_pago || []).find(h => ['EXIGIBLE', 'RECHAZADO', 'COMPROBANTE_SUBIDO'].includes(h.estado)) || null;
  const puedeSubirComprobante = Boolean(hitoActivo && ['EXIGIBLE', 'RECHAZADO', 'COMPROBANTE_SUBIDO'].includes(hitoActivo.estado))
    || ['PENDIENTE_PAGO', 'PENDIENTE_SENA', 'PENDIENTE_PAGO_AL_ARRIBO', 'COMPROBANTE_EN_REVISION'].includes(orden.estado);
  const editable = esOrdenEditablePorCliente(orden, campana);
  const puedeModificar = editable && typeof onModificarReserva === 'function';
  const puedeCancelar = editable && typeof onCancelarReserva === 'function';
  const estadoComercial = resolverEstadoOrdenComercial(orden);
  const badgeStyle = getToneBadgeStyle(estadoComercial.tone);

  const pesoCajaKg = Number(campana?.peso_neto_caja_kg || (orden.kilos_totales && orden.cantidad_cajas ? (orden.kilos_totales / orden.cantidad_cajas) : 10));
  const maxEditable = (campana?.disponibles_hasta_maximo !== null && campana?.disponibles_hasta_maximo !== undefined)
    ? Math.max(1, Number(orden.cantidad_cajas) + Number(campana.disponibles_hasta_maximo))
    : 99;

  const copyText = (val, key) => {
    if (!val) return;
    navigator.clipboard?.writeText(String(val)).catch(() => {});
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(''), 1800);
  };

  const handleUpload = async (e) => {
    e.preventDefault();
    if (!file) {
      setErrorMsg('Seleccioná la foto o PDF del comprobante de transferencia.');
      return;
    }
    try {
      setErrorMsg('');
      setUploading(true);
      await onUploadComprobante({ file, referencia, hito_id: hitoActivo?.id || null });
      setFile(null);
      setReferencia('');
    } catch (err) {
      setErrorMsg(err.message || 'Error al subir comprobante');
    } finally {
      setUploading(false);
    }
  };

  const handleGuardarEdicion = async () => {
    if (!puedeModificar) return;
    try {
      setErrorMsg('');
      setSavingEdit(true);
      await onModificarReserva(orden, { cantidad_cajas: Number(editCajas) });
      setEditOpen(false);
    } catch (err) {
      setErrorMsg(err.message || 'No se pudo actualizar la reserva');
    } finally {
      setSavingEdit(false);
    }
  };

  return (
    <div style={{
      background: 'var(--bg-card)',
      border: '1px solid var(--border-glass)',
      borderRadius: '16px',
      padding: '1.15rem',
      display: 'flex',
      flexDirection: 'column',
      gap: '1rem'
    }}>
      {/* Cabecera Orden */}
      <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', gap: '0.75rem', borderBottom: '1px solid var(--border-glass)', paddingBottom: '0.8rem' }}>
        <div>
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '0.45rem', marginBottom: '4px' }}>
            <span style={{ fontSize: '0.76rem', color: 'var(--text-muted)', fontWeight: 700 }}>
              {campana.productor_marca} · {orden.codigo_orden}
            </span>
            <span style={{ ...badgeStyle, fontSize: '0.72rem', fontWeight: 800, padding: '2px 8px', borderRadius: '999px' }}>
              {estadoComercial.label}
            </span>
          </div>
          <h3 style={{ margin: '2px 0', fontSize: '1.08rem', color: 'var(--text-primary)' }}>
            {campana.producto_nombre}
          </h3>
          <div style={{ fontSize: '0.82rem', color: 'var(--text-secondary)' }}>
            {orden.cantidad_cajas} caja(s) ({orden.kilos_totales} kg) · Entrega: {orden.entrega_direccion} ({orden.entrega_localidad})
          </div>
        </div>
        <div style={{ textAlign: 'right' }}>
          <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>Total Consolidado (IVA inc.)</div>
          <div style={{ fontSize: '1.22rem', fontWeight: 900, color: '#6ee7b7' }}>{formatArs(orden.total_final)}</div>
          <div style={{ fontSize: '0.74rem', color: '#cbd5e1' }}>Neto: {formatArs(orden.total_neto)}</div>
          {Number(orden.ahorro_beneficios_total || 0) > 0 && (
            <div style={{ fontSize: '0.72rem', color: '#fde68a', fontWeight: 700 }}>
              Ahorro aplicado: -{formatArs(orden.ahorro_beneficios_total)}
            </div>
          )}
          {orden.modo_facturacion_aplicado === 'MODO_B_DESDOBLADA_PRODUCTOR_LAMDA' && Number(orden.monto_facturable_lamda_final || 0) > 0 && (
            <div style={{ fontSize: '0.7rem', color: '#94a3b8', marginTop: '2px' }}>
              Fact. Prod: {formatArs(orden.monto_facturable_productor_final)} + LAMDA: {formatArs(orden.monto_facturable_lamda_final)}
            </div>
          )}
        </div>
      </div>

      {/* Cancelada */}
      {isCancelada && (
        <div style={{ background: 'rgba(148,163,184,0.12)', border: '1px solid rgba(148,163,184,0.32)', borderRadius: '10px', padding: '0.85rem', color: '#cbd5e1', fontSize: '0.86rem' }}>
          <strong>{estadoComercial.label}.</strong> No tenés ningún pago pendiente ni cargo asociado.
        </div>
      )}

      {/* Alerta QC parcial / cuarentena */}
      {Number(orden.cajas_cuarentena_qc || 0) > 0 && (
        <div style={{ background: 'rgba(245,158,11,0.14)', border: '1px solid rgba(245,158,11,0.45)', borderRadius: '10px', padding: '0.85rem', color: '#fde68a', fontSize: '0.84rem', display: 'flex', gap: '0.6rem', alignItems: 'flex-start' }}>
          <AlertTriangle size={18} style={{ flexShrink: 0, marginTop: '2px' }} />
          <div>
            <strong>Control de calidad parcial en depósito La Plata:</strong> {orden.cajas_aprobadas_qc} caja(s) aprobada(s) para entrega y {orden.cajas_cuarentena_qc} caja(s) retenida(s) en cuarentena ({orden.motivo_cuarentena || 'en revisión posventa con el productor'}).
          </div>
        </div>
      )}

      {/* Stepper 7 Etapas */}
      {!isCancelada && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
          {etapas.map((st) => {
            const bg = st.activo
              ? 'rgba(124, 58, 237, 0.16)'
              : (st.completado ? 'rgba(16, 185, 129, 0.10)' : 'rgba(255,255,255,0.02)');
            const border = st.activo
              ? '1px solid rgba(167, 139, 250, 0.55)'
              : (st.completado ? '1px solid rgba(16, 185, 129, 0.35)' : '1px solid rgba(255,255,255,0.06)');
            return (
              <div key={st.paso} style={{
                display: 'flex',
                alignItems: 'center',
                gap: '0.7rem',
                padding: '0.6rem 0.8rem',
                borderRadius: '10px',
                background: bg,
                border,
                opacity: (!st.completado && !st.activo) ? 0.52 : 1
              }}>
                <div style={{
                  width: '26px',
                  height: '26px',
                  borderRadius: '999px',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  fontSize: '0.78rem',
                  fontWeight: 800,
                  background: st.completado ? '#10b981' : (st.activo ? '#8b5cf6' : 'rgba(255,255,255,0.08)'),
                  color: '#fff',
                  flexShrink: 0
                }}>
                  {st.completado ? <CheckCircle2 size={15} /> : st.paso}
                </div>
                <div style={{ flex: 1 }}>
                  <div style={{ fontSize: '0.86rem', fontWeight: st.activo ? 800 : 600, color: 'var(--text-primary)' }}>
                    {st.titulo}
                  </div>
                  {st.paso === 1 && st.activo && (
                    <div style={{ fontSize: '0.76rem', color: 'var(--text-secondary)', marginTop: '2px' }}>
                      Lote actual: {campana.cajas_reservadas_activas} de {campana.cupo_minimo_cajas} cajas para confirmar. Todavía no debés transferir dinero.
                    </div>
                  )}
                  {st.paso === 4 && envio_troncal && st.activo && (
                    <div style={{ fontSize: '0.76rem', color: '#cbd5e1', marginTop: '2px' }}>
                      {envio_troncal.numero_guia_remito ? `Guía/Remito: ${envio_troncal.numero_guia_remito} · ` : ''}
                      {envio_troncal.fecha_eta_deposito ? `Arribo estimado: ${new Date(envio_troncal.fecha_eta_deposito).toLocaleDateString('es-AR')}` : 'En camino a La Plata'}
                    </div>
                  )}
                </div>
                {st.activo && <Clock size={15} style={{ color: '#c4b5fd' }} />}
              </div>
            );
          })}
        </div>
      )}

      {/* Hitos de pago (V2) o aviso de espera (Nivel 1 / Pago al arribo) */}
      {!isCancelada && hitos_pago.length > 0 && (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.45rem' }}>
          {hitos_pago.map((h) => (
            <div key={h.id} style={{
              fontSize: '0.76rem',
              padding: '0.35rem 0.65rem',
              borderRadius: '8px',
              border: '1px solid var(--border-glass)',
              background: h.estado === 'ACREDITADO' || h.estado === 'CTA_CTE_AUTORIZADA'
                ? 'rgba(16,185,129,0.14)'
                : (h.estado === 'PREAUDITADO_LAMDA'
                  ? 'rgba(139,92,246,0.22)'
                  : (h.estado === 'EXIGIBLE' || h.estado === 'RECHAZADO' ? 'rgba(245,158,11,0.16)' : 'rgba(255,255,255,0.03)')),
              color: '#e2e8f0'
            }}>
              <strong>{h.tipo_hito.replace(/_/g, ' ')}:</strong> {formatArs(h.monto_final)} · <span style={{ opacity: 0.85 }}>{h.estado === 'BLOQUEADO_ESPERANDO_CUPO' ? 'Esperando cupo' : (h.estado === 'PREAUDITADO_LAMDA' ? 'Pre-auditado LAMDA' : h.estado)}</span>
            </div>
          ))}
        </div>
      )}

      {!isCancelada && !pago_productor?.habilitado && pago_productor?.mensaje && (
        <div style={{
          background: 'rgba(139,92,246,0.12)',
          border: '1px solid rgba(167,139,250,0.35)',
          borderRadius: '10px',
          padding: '0.75rem',
          fontSize: '0.82rem',
          color: '#ddd6fe'
        }}>
          <ShieldCheck size={15} style={{ verticalAlign: 'middle', marginRight: '6px' }} />
          {pago_productor.mensaje}
        </div>
      )}

      {/* Tarjeta de Pago al Productor (SOLO visible cuando el hito está habilitado) */}
      {pago_productor?.habilitado && (
        <div style={{
          background: 'rgba(16, 185, 129, 0.08)',
          border: '1px solid rgba(16, 185, 129, 0.35)',
          borderRadius: '12px',
          padding: '0.95rem'
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', fontWeight: 800, color: '#6ee7b7', marginBottom: '0.5rem' }}>
            <ShieldCheck size={18} /> Datos para Transferencia Directa al Productor
          </div>
          <div style={{ fontSize: '0.84rem', color: '#e2e8f0', display: 'grid', gap: '0.35rem' }}>
            <div>Razón Social: <strong>{pago_productor.razon_social}</strong> · CUIT <strong>{pago_productor.cuit}</strong></div>
            <div>Banco: <strong>{pago_productor.banco_nombre || '-'}</strong> · Titular: {pago_productor.titular_cuenta || pago_productor.razon_social}</div>
            {pago_productor.referencia_transferencia && (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem', alignItems: 'center' }}>
                <span>Referencia sugerida: <code style={{ color: '#fde68a', fontWeight: 800 }}>{pago_productor.referencia_transferencia}</code></span>
                <button type="button" onClick={() => copyText(pago_productor.referencia_transferencia, 'ref')} style={{ background: 'rgba(255,255,255,0.1)', border: 'none', color: '#fff', borderRadius: '6px', padding: '3px 8px', cursor: 'pointer', fontSize: '0.75rem', display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                  <Copy size={12} /> {copiedKey === 'ref' ? 'Copiado' : 'Copiar Ref.'}
                </button>
              </div>
            )}
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem', alignItems: 'center' }}>
              <span>CBU: <code style={{ color: '#fff', fontWeight: 700 }}>{pago_productor.cbu}</code></span>
              <button type="button" onClick={() => copyText(pago_productor.cbu, 'cbu')} style={{ background: 'rgba(255,255,255,0.1)', border: 'none', color: '#fff', borderRadius: '6px', padding: '3px 8px', cursor: 'pointer', fontSize: '0.75rem', display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                <Copy size={12} /> {copiedKey === 'cbu' ? 'Copiado' : 'Copiar CBU'}
              </button>
            </div>
            {pago_productor.alias_bancario && (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem', alignItems: 'center' }}>
                <span>Alias: <code style={{ color: '#fff', fontWeight: 700 }}>{pago_productor.alias_bancario}</code></span>
                <button type="button" onClick={() => copyText(pago_productor.alias_bancario, 'alias')} style={{ background: 'rgba(255,255,255,0.1)', border: 'none', color: '#fff', borderRadius: '6px', padding: '3px 8px', cursor: 'pointer', fontSize: '0.75rem', display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                  <Copy size={12} /> {copiedKey === 'alias' ? 'Copiado' : 'Copiar Alias'}
                </button>
              </div>
            )}
            <div style={{ marginTop: '0.2rem', fontSize: '0.9rem' }}>
              Importe exacto a transferir: <strong style={{ color: '#6ee7b7' }}>{formatArs(pago_productor.monto_exacto_transferir)}</strong>
            </div>
          </div>

          {orden.motivo_rechazo_pago && (
            <div style={{ marginTop: '0.65rem', padding: '0.6rem', borderRadius: '8px', background: 'rgba(239,68,68,0.16)', color: '#fca5a5', fontSize: '0.82rem' }}>
              <strong>Observación del productor:</strong> {orden.motivo_rechazo_pago}. Por favor subí un nuevo comprobante.
            </div>
          )}

          {orden.comprobante_url && (
            <div style={{ marginTop: '0.65rem', fontSize: '0.8rem', color: '#cbd5e1' }}>
              Comprobante cargado: <a href={resolvePoolMediaUrl(orden.comprobante_url)} target="_blank" rel="noreferrer" style={{ color: '#93c5fd' }}>Ver archivo adjunto</a>
              {orden.estado === 'COMPROBANTE_EN_REVISION' && ' · Esperando validación del productor.'}
            </div>
          )}

          {puedeSubirComprobante && typeof onUploadComprobante === 'function' && (
            <form onSubmit={handleUpload} style={{ marginTop: '0.8rem', display: 'grid', gap: '0.55rem' }}>
              <input
                type="text"
                value={referencia}
                onChange={(e) => setReferencia(e.target.value)}
                placeholder="Nº de operación o banco emisor (opcional)"
                style={{ padding: '0.55rem 0.75rem', borderRadius: '8px', border: '1px solid rgba(255,255,255,0.15)', background: 'rgba(15,23,42,0.7)', color: '#fff', fontSize: '0.85rem' }}
              />
              <input
                type="file"
                accept="image/*,application/pdf"
                onChange={(e) => setFile(e.target.files?.[0] || null)}
                style={{ fontSize: '0.82rem', color: '#cbd5e1' }}
              />
              {errorMsg && <div style={{ color: '#fca5a5', fontSize: '0.8rem' }}>{errorMsg}</div>}
              <button type="submit" disabled={uploading} style={{
                background: 'linear-gradient(90deg, #059669, #10b981)',
                border: 'none',
                borderRadius: '8px',
                padding: '0.65rem 1rem',
                color: '#fff',
                fontWeight: 800,
                cursor: 'pointer',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: '0.45rem'
              }}>
                <Upload size={16} /> {uploading ? 'Subiendo comprobante...' : (orden.comprobante_url ? 'Reemplazar Comprobante' : 'Subir Comprobante de Transferencia')}
              </button>
            </form>
          )}
        </div>
      )}

      {/* Desglose Modo B: parte de servicio/logística facturada por LAMDA */}
      {tracking?.pago_lamda?.habilitado && Number(tracking.pago_lamda.monto_facturable_lamda_final || 0) > 0 && (
        <div style={{
          background: 'rgba(56, 189, 248, 0.08)',
          border: '1px solid rgba(56, 189, 248, 0.3)',
          borderRadius: '12px',
          padding: '0.8rem 0.95rem',
          fontSize: '0.8rem',
          color: '#e0f2fe'
        }}>
          <div style={{ fontWeight: 800, marginBottom: '0.25rem' }}>Facturación desdoblada transparente (Modo B)</div>
          <div>Mercadería (factura {pago_productor?.razon_social || 'Productor'}): <strong>{formatArs(tracking.pago_lamda.monto_facturable_productor_final)}</strong></div>
          <div>Logística y servicio (factura LAMDA · CUIT {tracking.pago_lamda.cuit}): <strong>{formatArs(tracking.pago_lamda.monto_facturable_lamda_final)}</strong> · Alias <code>{tracking.pago_lamda.alias_bancario}</code></div>
        </div>
      )}

      {/* Gestión de reserva abierta (modificar cantidad o cancelar) */}
      {(puedeModificar || puedeCancelar) && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.7rem', paddingTop: '0.25rem' }}>
          {editOpen && puedeModificar && (
            <div style={{
              background: 'rgba(124,58,237,0.12)',
              border: '1px solid rgba(167,139,250,0.4)',
              borderRadius: '12px',
              padding: '0.85rem',
              display: 'flex',
              flexDirection: 'column',
              gap: '0.65rem'
            }}>
              <div style={{ fontSize: '0.82rem', fontWeight: 700, color: '#e9d5ff' }}>
                Ajustá tu cantidad de cajas (máximo disponible: {maxEditable})
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.8rem' }}>
                <button
                  type="button"
                  onClick={() => setEditCajas(q => Math.max(1, q - 1))}
                  style={{ width: '40px', height: '40px', borderRadius: '10px', border: '1px solid var(--border-glass)', background: '#0f172a', color: '#fff', fontSize: '1.25rem', cursor: 'pointer' }}
                >
                  -
                </button>
                <div style={{ flex: 1, textAlign: 'center', fontWeight: 900, fontSize: '1.15rem' }}>
                  {editCajas} caja(s) <span style={{ fontSize: '0.82rem', fontWeight: 600, color: '#cbd5e1' }}>({Math.round(editCajas * pesoCajaKg)} kg)</span>
                </div>
                <button
                  type="button"
                  onClick={() => setEditCajas(q => Math.min(maxEditable, q + 1))}
                  style={{ width: '40px', height: '40px', borderRadius: '10px', border: '1px solid var(--border-glass)', background: '#0f172a', color: '#fff', fontSize: '1.25rem', cursor: 'pointer' }}
                >
                  +
                </button>
              </div>
              <div style={{ fontSize: '0.8rem', color: '#cbd5e1', display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: '0.4rem' }}>
                <span>Nuevo Neto: <strong>{formatArs(editCajas * Number(orden.precio_plano_unitario_neto))}</strong> + IVA {Number(orden.alicuota_iva)}%</span>
                <span style={{ color: '#6ee7b7', fontWeight: 800 }}>Total Final: {formatArs(editCajas * Number(orden.precio_plano_unitario_final))}</span>
              </div>
              {errorMsg && <div style={{ color: '#fca5a5', fontSize: '0.8rem' }}>{errorMsg}</div>}
              <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                <button
                  type="button"
                  disabled={savingEdit || Number(editCajas) === Number(orden.cantidad_cajas)}
                  onClick={handleGuardarEdicion}
                  style={{
                    background: 'linear-gradient(90deg, #7c3aed, #10b981)',
                    border: 'none',
                    color: '#fff',
                    borderRadius: '8px',
                    padding: '0.55rem 0.95rem',
                    fontSize: '0.82rem',
                    fontWeight: 800,
                    cursor: (savingEdit || Number(editCajas) === Number(orden.cantidad_cajas)) ? 'not-allowed' : 'pointer',
                    opacity: (savingEdit || Number(editCajas) === Number(orden.cantidad_cajas)) ? 0.6 : 1
                  }}
                >
                  {savingEdit ? 'Guardando...' : 'Guardar cambio'}
                </button>
                <button
                  type="button"
                  onClick={() => { setEditOpen(false); setEditCajas(Number(orden.cantidad_cajas)); setErrorMsg(''); }}
                  style={{
                    background: 'rgba(255,255,255,0.06)',
                    border: '1px solid var(--border-glass)',
                    color: '#cbd5e1',
                    borderRadius: '8px',
                    padding: '0.55rem 0.85rem',
                    fontSize: '0.8rem',
                    fontWeight: 700,
                    cursor: 'pointer'
                  }}
                >
                  Cerrar
                </button>
              </div>
            </div>
          )}

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.6rem', alignItems: 'center' }}>
            {puedeModificar && !editOpen && (
              <button
                type="button"
                onClick={() => { setEditCajas(Number(orden.cantidad_cajas)); setEditOpen(true); }}
                style={{
                  background: 'rgba(124,58,237,0.18)',
                  border: '1px solid rgba(167,139,250,0.45)',
                  color: '#e9d5ff',
                  borderRadius: '8px',
                  padding: '0.5rem 0.9rem',
                  fontSize: '0.8rem',
                  fontWeight: 700,
                  cursor: 'pointer',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '0.35rem'
                }}
              >
                <PencilLine size={14} /> Modificar cantidad
              </button>
            )}
            {puedeCancelar && (
              <button
                type="button"
                onClick={() => onCancelarReserva(orden)}
                style={{
                  background: 'rgba(239,68,68,0.12)',
                  border: '1px solid rgba(239,68,68,0.35)',
                  color: '#fca5a5',
                  borderRadius: '8px',
                  padding: '0.5rem 0.85rem',
                  fontSize: '0.8rem',
                  fontWeight: 700,
                  cursor: 'pointer'
                }}
              >
                Cancelar reserva
              </button>
            )}
          </div>
        </div>
      )}

      {timeline.length > 0 && (
        <div style={{ borderTop: '1px solid var(--border-glass)', paddingTop: '0.75rem' }}>
          <div style={{ fontSize: '0.76rem', fontWeight: 700, color: 'var(--text-muted)', marginBottom: '0.45rem', display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
            <PackageCheck size={14} /> Movimientos registrados
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem' }}>
            {timeline.map((ev) => (
              <div key={ev.id} style={{ fontSize: '0.79rem', color: 'var(--text-secondary)', display: 'flex', gap: '0.6rem' }}>
                <span style={{ color: 'var(--text-muted)', fontFamily: 'monospace', fontSize: '0.73rem', whiteSpace: 'nowrap' }}>
                  {new Date(ev.created_at).toLocaleString('es-AR', { dateStyle: 'short', timeStyle: 'short' })}
                </span>
                <span>{ev.titulo_visible_cliente}</span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
