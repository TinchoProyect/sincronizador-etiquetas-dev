import React, { useState, useRef } from 'react';
import { X, ShieldCheck, CheckCircle2, Lock, FileSpreadsheet, Upload, Zap, Download, Eye, Truck } from 'lucide-react';
import PoolMapaPalletSelector from './PoolMapaPalletSelector';
import { resolvePoolMediaUrl } from '../utils/poolApi';

const fmtArs = (n) => Number(n || 0).toLocaleString('es-AR', { style: 'currency', currency: 'ARS', maximumFractionDigits: 0 });
const fmtFecha = (d) => {
  if (!d) return '-';
  try {
    const dt = new Date(d);
    if (Number.isNaN(dt.getTime())) return String(d).slice(0, 10);
    return dt.toLocaleDateString('es-AR', { day: '2-digit', month: 'short', year: 'numeric' });
  } catch {
    return String(d).slice(0, 10);
  }
};

export function PanelCuentaYArca({
  prod,
  cuentaBloqueada,
  arcaConfig,
  saving,
  onGuardarCuenta,
  onGuardarArca,
  onProbarArca,
  onCerrar
}) {
  const [banco, setBanco] = useState(prod.banco_nombre || '');
  const [titular, setTitular] = useState(prod.titular_cuenta || prod.razon_social || '');
  const [cbu, setCbu] = useState(prod.cbu || '');
  const [alias, setAlias] = useState(prod.alias_bancario || '');
  const [ptoVta, setPtoVta] = useState(arcaConfig?.pto_vta_ws ? String(arcaConfig.pto_vta_ws) : '');
  const [iibb, setIibb] = useState(arcaConfig?.condicion_iibb || '');
  const [inicioAct, setInicioAct] = useState(arcaConfig?.inicio_actividades || '');

  const cbuDigits = String(cbu || '').replace(/\D+/g, '');
  const cuitLamda = String(arcaConfig?.cuit_representante || '23248921749').replace(/^(\d{2})(\d{8})(\d)$/, '$1-$2-$3');
  const arcaActiva = arcaConfig?.estado === 'ACTIVA';

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
      {/* BLOQUE 1: CUENTA BANCARIA */}
      <form
        className="pmprod-card"
        onSubmit={(e) => {
          e.preventDefault();
          onGuardarCuenta({ banco_nombre: banco, titular_cuenta: titular, cbu: cbuDigits, alias_bancario: alias });
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem' }}>
          <div>
            <div style={{ fontWeight: 900, fontSize: '0.96rem' }}>🏦 Mi Cuenta Bancaria</div>
            <div style={{ fontSize: '0.76rem', color: '#64748b' }}>
              A esta cuenta transfieren directo los comercios cuando se habilitan las señas y saldos.
            </div>
          </div>
          <button type="button" onClick={onCerrar} className="pmprod-btn" style={{ padding: '0.3rem 0.6rem' }}>
            Cerrar
          </button>
        </div>

        {cuentaBloqueada && (
          <div style={{ background: '#fef3c7', border: '1px solid #fcd34d', color: '#92400e', borderRadius: '8px', padding: '0.55rem 0.7rem', fontSize: '0.76rem', display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
            <Lock size={14} /> Cuenta protegida mientras tenés una ventana de cobros activa. Se desbloquea al cerrarse los pagos en curso.
          </div>
        )}

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: '0.45rem' }}>
          <label className="pmprod-lbl">Banco
            <input disabled={cuentaBloqueada} value={banco} onChange={(e) => setBanco(e.target.value)} className="pmprod-input" placeholder="Ej: Banco de Entre Ríos" />
          </label>
          <label className="pmprod-lbl">Razón Social / Titular
            <input disabled={cuentaBloqueada} required value={titular} onChange={(e) => setTitular(e.target.value)} className="pmprod-input" placeholder="Ej: JAHN S.A.S." />
          </label>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '0.45rem' }}>
          <label className="pmprod-lbl">CBU (22 dígitos) {cbuDigits.length > 0 && <span style={{ color: cbuDigits.length === 22 ? '#047857' : '#b45309' }}>({cbuDigits.length}/22)</span>}
            <input disabled={cuentaBloqueada} value={cbu} onChange={(e) => setCbu(e.target.value)} className="pmprod-input" placeholder="0000000000000000000000" style={{ fontFamily: 'monospace' }} />
          </label>
          <label className="pmprod-lbl">Alias bancario
            <input disabled={cuentaBloqueada} value={alias} onChange={(e) => setAlias(e.target.value)} className="pmprod-input" placeholder="EJ: HELNUTS.JAHN.PECAN" style={{ textTransform: 'uppercase' }} />
          </label>
        </div>

        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem' }}>
          <span style={{ fontSize: '0.72rem', color: '#64748b' }}>
            CUIT emisor: <strong>{prod.cuit || '-'}</strong>
          </span>
          <button type="submit" disabled={saving || cuentaBloqueada} className="pmprod-btn pmprod-btn-primary">
            Guardar cuenta bancaria
          </button>
        </div>
      </form>

      {/* BLOQUE 2: DELEGACIÓN OFICIAL ARCA wsfe (SIN CLAVE FISCAL) */}
      <div className="pmprod-card" style={{ borderColor: arcaActiva ? '#6ee7b7' : '#cbd5e1', background: arcaActiva ? '#f0fdf4' : '#fff' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.45rem' }}>
          <div>
            <div style={{ fontWeight: 900, fontSize: '0.96rem', color: '#0f172a' }}>⚡ Facturación Masiva ARCA (Sin Clave Fiscal)</div>
            <div style={{ fontSize: '0.75rem', color: '#475569' }}>
              Emití 10, 30 o 50 facturas A/B/C en 1 clic sin entregarnos jamás tu contraseña ni certificados.
            </div>
          </div>
          <span
            className="pmprod-pill"
            style={{
              background: arcaActiva ? '#d1fae5' : (arcaConfig?.estado === 'PENDIENTE_ACEPTACION' ? '#fef3c7' : '#f1f5f9'),
              color: arcaActiva ? '#065f46' : (arcaConfig?.estado === 'PENDIENTE_ACEPTACION' ? '#92400e' : '#475569')
            }}
          >
            {arcaActiva ? `✅ Activa · PV ${String(arcaConfig.pto_vta_ws || 0).padStart(5, '0')}` : (arcaConfig?.estado === 'PENDIENTE_ACEPTACION' ? 'Pendiente de prueba' : 'Sin configurar')}
          </span>
        </div>

        <details open={!arcaActiva} style={{ background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: '10px', padding: '0.6rem 0.75rem', fontSize: '0.76rem', color: '#334155' }}>
          <summary style={{ fontWeight: 800, cursor: 'pointer', color: '#0f172a' }}>
            📋 Cómo activarlo en 3 minutos (vos o tu contador, una sola vez)
          </summary>
          <ol style={{ margin: '0.45rem 0 0 1.15rem', display: 'flex', flexDirection: 'column', gap: '0.35rem', lineHeight: 1.4 }}>
            <li>
              Ingresá a <strong>ARCA con tu propia Clave Fiscal</strong> (nunca la compartís con LAMDA) → <strong>Administrador de Relaciones → Nueva Relación</strong> → Servicio: <em>ARCA → WebServices → Facturación Electrónica (wsfe)</em> → Representante: CUIT <strong>{cuitLamda}</strong> (LAMDA).
            </li>
            <li>
              En <strong>Puntos de Venta y Domicilios</strong>, creá un <strong>Punto de Venta Web Services exclusivo para el Pool</strong> (ej. <code>00004</code>, tipo <em>RECE para Aplicativo y Web Services</em>). No afecta tu facturación habitual de pallets.
            </li>
            <li>
              Cargá ese número de Punto de Venta abajo y tocá <strong>Guardar y probar conexión</strong>. Podés revocar la delegación en ARCA cuando quieras en 10 segundos.
            </li>
          </ol>
          {arcaConfig?.es_laboratorio && (
            <div style={{ marginTop: '0.45rem', background: '#fef3c7', color: '#92400e', borderRadius: '6px', padding: '0.35rem 0.55rem', fontSize: '0.72rem', fontWeight: 700 }}>
              🧪 Modo Laboratorio: la prueba y emisión simulan CAEs localmente (79999...) sin contactar a ARCA real.
            </div>
          )}
        </details>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: '0.45rem' }}>
          <label className="pmprod-lbl">Punto de Venta WS
            <input type="number" min="1" max="99998" value={ptoVta} onChange={(e) => setPtoVta(e.target.value)} className="pmprod-input" placeholder="Ej: 4" />
          </label>
          <label className="pmprod-lbl">Ingresos Brutos (opcional)
            <input value={iibb} onChange={(e) => setIibb(e.target.value)} className="pmprod-input" placeholder="Ej: 908-123456-7" />
          </label>
          <label className="pmprod-lbl">Inicio Act. (opcional)
            <input value={inicioAct} onChange={(e) => setInicioAct(e.target.value)} className="pmprod-input" placeholder="Ej: 01/03/2018" />
          </label>
        </div>

        {arcaConfig?.ultimo_test_msg && (
          <div style={{ fontSize: '0.74rem', color: arcaConfig.ultimo_test_ok ? '#065f46' : '#b91c1c', fontWeight: 600 }}>
            {arcaConfig.ultimo_test_ok ? '✅ ' : '⚠️ '}{arcaConfig.ultimo_test_msg}
          </div>
        )}

        <div style={{ display: 'flex', gap: '0.45rem', flexWrap: 'wrap' }}>
          <button
            type="button"
            disabled={saving || !ptoVta}
            onClick={async () => {
              const ok = await onGuardarArca({ pto_vta_ws: Number(ptoVta), condicion_iibb: iibb, inicio_actividades: inicioAct });
              if (ok) await onProbarArca();
            }}
            className="pmprod-btn pmprod-btn-primary"
          >
            <Zap size={14} /> Guardar y probar conexión
          </button>
          <button type="button" disabled={saving || !arcaConfig?.pto_vta_ws} onClick={onProbarArca} className="pmprod-btn">
            Probar conexión
          </button>
        </div>
        <div style={{ fontSize: '0.71rem', color: '#64748b' }}>
          Sin delegación igual podés usar <strong>Paquete Contable (.xlsx) + subir PDFs</strong> en cada lote desde el minuto cero.
        </div>
      </div>
    </div>
  );
}

export function PanelHistorialTransportes({ historial = [], onCerrar }) {
  return (
    <div className="pmprod-card">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem' }}>
        <div>
          <div style={{ fontWeight: 900, fontSize: '0.96rem' }}>📚 Mis Transportes e Historial</div>
          <div style={{ fontSize: '0.76rem', color: '#64748b' }}>
            Expresos con los que ya cotizaste o viajaste, sus últimas tarifas y confiabilidad.
          </div>
        </div>
        <button type="button" onClick={onCerrar} className="pmprod-btn" style={{ padding: '0.3rem 0.6rem' }}>
          Cerrar
        </button>
      </div>

      {historial.length === 0 ? (
        <div style={{ fontSize: '0.82rem', color: '#64748b', background: '#f8fafc', borderRadius: '10px', padding: '0.85rem', textAlign: 'center' }}>
          Todavía no registrás cotizaciones ni viajes previos. Cuando pidas presupuestos o viajes con un expreso, va a quedar guardado acá con su tarifa y cumplimiento.
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.45rem' }}>
          {historial.map((t, i) => (
            <div key={`${t.transportista_id || t.nombre_comercial}-${i}`} style={{ border: '1px solid #e2e8f0', borderRadius: '10px', padding: '0.6rem 0.75rem', background: '#f8fafc', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem' }}>
              <div style={{ minWidth: 0, flex: '1 1 200px' }}>
                <div style={{ fontWeight: 800, fontSize: '0.85rem' }}>
                  <Truck size={13} style={{ display: 'inline', verticalAlign: '-2px', marginRight: '4px' }} />
                  {t.nombre_comercial}
                </div>
                <div style={{ fontSize: '0.72rem', color: '#475569', marginTop: '2px' }}>
                  {t.viajes_aprobados_count} viaje{t.viajes_aprobados_count === 1 ? '' : 's'} · {t.cotizaciones_count} cotiz. · Últ.: {fmtFecha(t.ultima_fecha)}
                  {t.confiabilidad?.badge_texto && <> · {t.confiabilidad.badge_texto}</>}
                </div>
                {(t.telefono_whatsapp || t.telefono_fijo_comercial || t.email) && (
                  <div style={{ fontSize: '0.7rem', color: '#64748b', marginTop: '2px' }}>
                    {t.telefono_whatsapp ? `WA ${t.telefono_whatsapp}` : ''}{t.telefono_fijo_comercial ? ` · Tel ${t.telefono_fijo_comercial}` : ''}{t.email ? ` · ${t.email}` : ''}
                  </div>
                )}
              </div>
              <div style={{ textAlign: 'right' }}>
                {t.ultimo_flete_neto_caja ? (
                  <>
                    <div style={{ fontWeight: 900, fontSize: '0.88rem', color: '#047857' }}>{fmtArs(t.ultimo_flete_neto_caja)}/cj</div>
                    <div style={{ fontSize: '0.68rem', color: '#64748b' }}>último neto</div>
                  </>
                ) : (
                  <span style={{ fontSize: '0.72rem', color: '#64748b' }}>Sin tarifa aún</span>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export function ModalVistaComprador({ prod, vidriera, vidrieraMedia = [], viaje, ordenesActivas = [], comisionPct = 8, onCerrar }) {
  const videoMedia = vidrieraMedia.find(m => String(m.mime_type || '').startsWith('video/'))
    || (viaje?.archivos || []).find(a => String(a.mime_type || '').startsWith('video/'))
    || null;
  const fotoMedia = (viaje?.archivos || []).find(a => String(a.mime_type || '').startsWith('image/'))
    || vidrieraMedia.find(m => String(m.mime_type || '').startsWith('image/'))
    || null;

  const netoBase = Number(viaje?.precio_productor_neto_caja || viaje?.precio_prod_anticipado_neto || 0);
  const precioFinalPublicado = Number(viaje?.precio_plano_final_caja || 0);
  const ivaPct = Number(viaje?.alicuota_iva_producto ?? 10.5);
  const precioEstimadoEjemplo = netoBase > 0 ? Math.round(netoBase * (1 + comisionPct / 100) * (1 + ivaPct / 100)) : 0;
  const badges = Array.isArray(vidriera?.certificaciones_badges) ? vidriera.certificaciones_badges : [];

  return (
    <div className="pmprod-modal-backdrop" onClick={(e) => { if (e.target === e.currentTarget) onCerrar(); }}>
      <div className="pmprod-modal-card" style={{ maxWidth: '520px' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem' }}>
          <div>
            <div style={{ fontSize: '0.68rem', fontWeight: 800, color: '#0369a1', textTransform: 'uppercase' }}>
              <Eye size={12} style={{ display: 'inline', verticalAlign: '-2px', marginRight: '3px' }} /> Vista previa del otro lado del mostrador
            </div>
            <div style={{ fontWeight: 900, fontSize: '1rem' }}>Así ven tu lote los comercios de La Plata</div>
          </div>
          <button type="button" onClick={onCerrar} className="pmprod-btn" style={{ padding: '0.3rem 0.55rem' }}>
            <X size={15} />
          </button>
        </div>

        <div style={{ border: '1.5px solid #cbd5e1', borderRadius: '14px', overflow: 'hidden', background: '#fff' }}>
          {videoMedia ? (
            <video src={resolvePoolMediaUrl(videoMedia.url_publica)} controls playsInline style={{ width: '100%', maxHeight: '240px', background: '#0f172a', display: 'block' }} />
          ) : fotoMedia ? (
            <img src={resolvePoolMediaUrl(fotoMedia.url_publica)} alt="" style={{ width: '100%', height: '185px', objectFit: 'cover', display: 'block' }} />
          ) : (
            <div style={{ height: '110px', background: 'linear-gradient(135deg,#064e3b,#0f172a)', color: '#a7f3d0', display: 'flex', alignItems: 'center', justifyContent: 'center', fontWeight: 800, fontSize: '0.9rem' }}>
              {prod.nombre_marca} · {prod.localidad || 'Origen verificado'}
            </div>
          )}

          <div style={{ padding: '0.85rem', display: 'flex', flexDirection: 'column', gap: '0.55rem' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '0.5rem', flexWrap: 'wrap' }}>
              <div>
                <div style={{ fontSize: '0.7rem', fontWeight: 800, color: '#047857', textTransform: 'uppercase' }}>
                  Origen directo · {prod.nombre_marca} ({prod.localidad || prod.provincia || ''})
                </div>
                <div style={{ fontWeight: 900, fontSize: '1.02rem', color: '#0f172a' }}>
                  {viaje ? viaje.producto_nombre : (prod.nombre_marca || 'Tu próximo lote')}
                </div>
                {viaje && (
                  <div style={{ fontSize: '0.75rem', color: '#475569' }}>
                    {viaje.calibre_categoria ? `${viaje.calibre_categoria} · ` : ''}{viaje.tipo_envase}
                    {viaje.tratamiento_proceso ? ` · ${viaje.tratamiento_proceso}` : ''}
                    {viaje.vida_util_vencimiento ? ` · Vida útil: ${viaje.vida_util_vencimiento}` : ''}
                  </div>
                )}
              </div>
              <div style={{ textAlign: 'right' }}>
                <div style={{ fontSize: '0.65rem', color: '#64748b', fontWeight: 700 }}>
                  {precioFinalPublicado > 0 ? 'PRECIO FINAL EN LA PLATA' : 'REFERENCIA ESTIMADA*'}
                </div>
                <div style={{ fontSize: '1.15rem', fontWeight: 900, color: '#047857' }}>
                  {precioFinalPublicado > 0 ? fmtArs(precioFinalPublicado) : (precioEstimadoEjemplo > 0 ? fmtArs(precioEstimadoEjemplo) : 'A definir')}
                </div>
                <div style={{ fontSize: '0.66rem', color: '#64748b' }}>por caja puesta en depósito</div>
              </div>
            </div>

            {badges.length > 0 && (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.3rem' }}>
                {badges.map((b, i) => (
                  <span key={i} className="pmprod-pill" style={{ background: '#ecfdf5', color: '#065f46', fontSize: '0.67rem', padding: '2px 7px' }}>
                    ✓ {b}
                  </span>
                ))}
                {vidriera?.rne_numero && (
                  <span className="pmprod-pill" style={{ background: '#e0f2fe', color: '#0369a1', fontSize: '0.67rem', padding: '2px 7px' }}>
                    RNE {vidriera.rne_numero}
                  </span>
                )}
              </div>
            )}

            {vidriera?.descripcion_institucional && (
              <div style={{ fontSize: '0.75rem', color: '#334155', lineHeight: 1.4, background: '#f8fafc', borderRadius: '8px', padding: '0.5rem 0.65rem' }}>
                {vidriera.descripcion_institucional}
              </div>
            )}

            {viaje && (
              <PoolMapaPalletSelector
                variant="executive"
                campana={viaje}
                ordenesViaje={ordenesActivas}
              />
            )}

            <div style={{ fontSize: '0.69rem', color: '#64748b', display: 'flex', alignItems: 'center', gap: '0.3rem' }}>
              <ShieldCheck size={13} color="#059669" /> Vista previa informativa: tu precio neto nunca se muestra a los compradores.
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

export function BarraHerramientasCobrosYFacturacion({
  viaje,
  arcaConfig,
  saving,
  cruceResult,
  onSubirExtracto,
  onConfirmarCruce,
  onLimpiarCruce,
  onExportarPaquete,
  onSubirPdfsFacturas,
  onEmitirArcaLote,
  onDescargarZip,
  onAbrirCuentaArca
}) {
  const refExt = useRef(null);
  const refPdf = useRef(null);
  const [idsSel, setIdsSel] = useState([]);

  const arcaActiva = arcaConfig?.estado === 'ACTIVA';
  const emitidasCount = Array.isArray(viaje?.facturas_arca) ? viaje.facturas_arca.length : 0;
  const totalOrdenes = Number(viaje?.progreso_entregas?.ordenes_activas_count || (viaje?.ordenes || []).length || 0);
  const pendientesFact = Math.max(0, totalOrdenes - emitidasCount);

  return (
    <div className="pmprod-card" style={{ gap: '0.55rem' }}>
      <div style={{ fontSize: '0.74rem', fontWeight: 800, color: '#334155', textTransform: 'uppercase' }}>
        Conciliación rápida y facturación del lote
      </div>
      <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap' }}>
        <button type="button" disabled={saving} onClick={() => refExt.current?.click()} className="pmprod-btn" style={{ fontSize: '0.74rem', padding: '0.38rem 0.65rem' }}>
          <FileSpreadsheet size={13} /> Cruzar extracto banco
        </button>
        <input
          ref={refExt}
          type="file"
          accept=".xlsx,.xls,.csv"
          style={{ display: 'none' }}
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = '';
            if (f) onSubirExtracto(f, (res) => setIdsSel((res?.coincidencias || []).map(c => c.hito_id)));
          }}
        />

        <button type="button" disabled={saving} onClick={onExportarPaquete} className="pmprod-btn" style={{ fontSize: '0.74rem', padding: '0.38rem 0.65rem' }}>
          <Download size={13} /> Paquete Contable (.xlsx)
        </button>

        <button type="button" disabled={saving} onClick={() => refPdf.current?.click()} className="pmprod-btn" style={{ fontSize: '0.74rem', padding: '0.38rem 0.65rem' }}>
          <Upload size={13} /> Subir PDFs facturas
        </button>
        <input
          ref={refPdf}
          type="file"
          multiple
          accept="application/pdf"
          style={{ display: 'none' }}
          onChange={(e) => {
            const files = Array.from(e.target.files || []);
            e.target.value = '';
            if (files.length > 0) onSubirPdfsFacturas(files);
          }}
        />

        {arcaActiva ? (
          <button
            type="button"
            disabled={saving || pendientesFact === 0}
            onClick={onEmitirArcaLote}
            className="pmprod-btn pmprod-btn-primary"
            style={{ fontSize: '0.74rem', padding: '0.38rem 0.7rem' }}
          >
            <Zap size={13} /> {pendientesFact > 0 ? `Emitir ${pendientesFact} factura${pendientesFact === 1 ? '' : 's'} en ARCA` : 'Todo facturado ✓'}
          </button>
        ) : (
          <button type="button" onClick={onAbrirCuentaArca} className="pmprod-btn" style={{ fontSize: '0.74rem', padding: '0.38rem 0.65rem', borderColor: '#059669', color: '#065f46' }}>
            <Zap size={13} /> Activar ARCA 1 clic
          </button>
        )}

        {emitidasCount > 0 && (
          <button type="button" disabled={saving} onClick={onDescargarZip} className="pmprod-btn pmprod-btn-dark" style={{ fontSize: '0.74rem', padding: '0.38rem 0.65rem' }}>
            <Download size={13} /> ZIP ({emitidasCount}) + Libro IVA
          </button>
        )}
      </div>

      {/* Preview de coincidencias de extracto Home Banking */}
      {cruceResult && (
        <div style={{ background: '#f0fdf4', border: '1px solid #86efac', borderRadius: '10px', padding: '0.6rem 0.75rem', fontSize: '0.75rem', display: 'flex', flexDirection: 'column', gap: '0.45rem' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.35rem' }}>
            <strong style={{ color: '#065f46' }}>
              Cruce bancario: {cruceResult.coincidencias?.length || 0} coincidencia(s) de {cruceResult.creditos_detectados || 0} ingreso(s) leídos
            </strong>
            <button type="button" onClick={onLimpiarCruce} className="pmprod-btn" style={{ padding: '0.15rem 0.45rem', fontSize: '0.68rem' }}>Cerrar</button>
          </div>
          {(cruceResult.coincidencias || []).map((c) => {
            const checked = idsSel.includes(c.hito_id);
            return (
              <label key={c.hito_id} style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', background: '#fff', border: '1px solid #bbf7d0', borderRadius: '7px', padding: '0.38rem 0.55rem', cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={checked}
                  onChange={(e) => setIdsSel(prev => e.target.checked ? [...prev, c.hito_id] : prev.filter(id => id !== c.hito_id))}
                />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <strong>{c.comprador_razon_social}</strong> · CUIT {c.comprador_cuit}
                  <div style={{ fontSize: '0.68rem', color: '#475569' }}>
                    Banco: {c.fecha_banco || '-'} · {c.concepto_banco} ({c.confianza === 'ALTA' ? 'CUIT/Ref + Monto ✓' : 'Solo Monto'})
                  </div>
                </div>
                <strong style={{ color: '#047857' }}>{fmtArs(c.monto_banco)}</strong>
              </label>
            );
          })}
          {(cruceResult.coincidencias || []).length > 0 && (
            <button
              type="button"
              disabled={saving || idsSel.length === 0}
              onClick={() => onConfirmarCruce(idsSel)}
              className="pmprod-btn pmprod-btn-primary"
              style={{ alignSelf: 'flex-end', fontSize: '0.74rem' }}
            >
              <CheckCircle2 size={13} /> Confirmar {idsSel.length} pago(s) conciliado(s)
            </button>
          )}
        </div>
      )}
    </div>
  );
}
