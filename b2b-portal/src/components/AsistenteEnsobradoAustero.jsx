import React, { useState, useEffect } from 'react';
import QRCode from 'qrcode';
import Swal from 'sweetalert2';
import {
  DollarSign,
  Camera,
  Truck,
  Store,
  CheckCircle2,
  ArrowRight,
  ArrowLeft,
  Trash2,
  Plus,
  Minus,
  Loader2,
  Lock,
  Edit3,
  Copy,
  RefreshCw,
  HelpCircle,
  QrCode,
  X,
  FileText,
  Users
} from 'lucide-react';
import { API_BASE_URL } from '../utils/portalConfig';

export const DENOMINACIONES_BILLETES = [
  { valor: 20000, label: '$ 20.000', subtitulo: 'Alberdi' },
  { valor: 10000, label: '$ 10.000', subtitulo: 'Belgrano / Remedios' },
  { valor: 2000,  label: '$ 2.000',  subtitulo: 'Carrillo / Grierson' },
  { valor: 1000,  label: '$ 1.000',  subtitulo: 'Hornero / San Martín' },
  { valor: 500,   label: '$ 500',    subtitulo: 'Yaguareté' },
  { valor: 200,   label: '$ 200',    subtitulo: 'Ballena franca' },
  { valor: 100,   label: '$ 100',    subtitulo: 'Roca / Evita / Taruca' },
  { valor: 50,    label: '$ 50',     subtitulo: 'Cóndor / Malvinas' },
  { valor: 20,    label: '$ 20',     subtitulo: 'Guanaco' },
  { valor: 10,    label: '$ 10',     subtitulo: 'Manuel Belgrano' }
];

export function formatCurrencyArs(val, { decimals = 0 } = {}) {
  const num = Number(val) || 0;
  const hasCents = Math.abs(num - Math.round(num)) > 0.009;
  const digits = hasCents ? 2 : decimals;
  return new Intl.NumberFormat('es-AR', {
    style: 'currency',
    currency: 'ARS',
    minimumFractionDigits: digits,
    maximumFractionDigits: Math.max(digits, 2)
  }).format(num);
}

export function construirMensajeWhatsAppColaborador({
  url,
  clienteNombre,
  codigoSobre,
  modoMonto,
  monto,
  colaboradorNombre
}) {
  const saludo = colaboradorNombre ? `Hola *${colaboradorNombre}*!` : 'Hola!';
  const esFijo = modoMonto === 'FIJO' && Number(monto) > 0;
  const lineaMonto = esFijo
    ? `• Monto a ensobrar: *${formatCurrencyArs(monto)}*\n`
    : '';
  const instruccion = esFijo
    ? 'Abrí este link para contar los billetes y sacar las 2 fotos del sobre:'
    : 'Abrí este link para ingresar el monto, contar los billetes y sacar las 2 fotos del sobre:';

  return (
    `${saludo} Armá por favor este sobre de efectivo para LAMDA:\n` +
    `• Comercio: *${clienteNombre || 'Cliente'}*\n` +
    lineaMonto +
    `• Código: *${codigoSobre}*\n\n` +
    `${instruccion}\n${url}`
  );
}

/**
 * Asistente unificado y austero de armado de sobres (1 tarea = 1 pantalla).
 * Compartido entre EnsobradoPublico (/#ensobrado/:token) y PagosEfectivo ("Preparar Sobre" en Portal B2B).
 */
export default function AsistenteEnsobradoAustero({
  clienteNombre,
  codigoSobre,
  esColaboradorFijo = false,
  esColaboradorAbierto = false,
  montoFijadoPor = null,
  montoSugerido = 0,
  etiquetaMontoSugerido = 'Usar sugerido',
  step,
  setStep,
  montoDeclarado,
  onMontoChange,
  cantidadesBilletes,
  setCantidadesBilletes,
  modalidadEntrega,
  setModalidadEntrega,
  nombreColaborador,
  setNombreColaborador,
  observaciones,
  setObservaciones,
  subiendo = false,
  onConfirmarSobre,
  // Delegación (solo Titular: !esColaboradorFijo && !esColaboradorAbierto)
  delegacionInicial = null,
  onGenerarDelegacion = null,
  onRefrescarDelegacion = null,
  // Confirmación exitosa
  completado = false,
  datosCompletado = null,
  accionesFin = null,
  mostrarLogoSuperior = false
}) {
  const puedeDelegar = !esColaboradorFijo && !esColaboradorAbierto && typeof onGenerarDelegacion === 'function';

  // Ayuda bajo demanda ("¿Cómo se arma el sobre?")
  const [mostrarAyuda, setMostrarAyuda] = useState(false);

  // Vista ágil de delegación
  const [vistaDelegar, setVistaDelegar] = useState(Boolean(delegacionInicial?.url));
  const [modoMontoDelegar, setModoMontoDelegar] = useState('ABIERTO'); // 'FIJO' | 'ABIERTO'
  const [montoFijoInputDelegar, setMontoFijoInputDelegar] = useState('');
  const [colabNombreDelegar, setColabNombreDelegar] = useState(delegacionInicial?.colaboradorNombre || '');
  const [delegacionLista, setDelegacionLista] = useState(delegacionInicial || null);
  const [mostrarQrDelegar, setMostrarQrDelegar] = useState(Boolean(delegacionInicial?.url));
  const [qrDataUrl, setQrDataUrl] = useState('');
  const [procesandoDelegacion, setProcesandoDelegacion] = useState(false);
  const [copiadoLink, setCopiadoLink] = useState(false);

  // Fotos y opciones secundarias colapsadas del Paso 4
  const [fotoFrente, setFotoFrente] = useState(null);
  const [fotoFrentePreview, setFotoFrentePreview] = useState(null);
  const [fotoDorso, setFotoDorso] = useState(null);
  const [fotoDorsoPreview, setFotoDorsoPreview] = useState(null);
  const [mostrarSelectorModalidad, setMostrarSelectorModalidad] = useState(false);
  const [mostrarExtrasPaso4, setMostrarExtrasPaso4] = useState(false);

  // Sincronizar si llega delegación activa desde el padre (ej. titular reabre su propio link ya delegado)
  useEffect(() => {
    if (delegacionInicial?.url) {
      setDelegacionLista(delegacionInicial);
      setVistaDelegar(true);
      if (delegacionInicial.modoMonto) {
        setModoMontoDelegar(delegacionInicial.modoMonto);
      }
      if (delegacionInicial.monto > 0) {
        setMontoFijoInputDelegar(String(delegacionInicial.monto));
      }
      if (delegacionInicial.colaboradorNombre) {
        setColabNombreDelegar(delegacionInicial.colaboradorNombre);
      }
    }
  }, [delegacionInicial?.url, delegacionInicial?.monto, delegacionInicial?.modoMonto, delegacionInicial?.colaboradorNombre]);

  // Generar imagen QR cada vez que hay URL de delegación lista
  useEffect(() => {
    let cancelado = false;
    if (!delegacionLista?.url) {
      setQrDataUrl('');
      return undefined;
    }
    QRCode.toDataURL(delegacionLista.url, {
      width: 280,
      margin: 2,
      errorCorrectionLevel: 'M'
    })
      .then((urlImg) => {
        if (!cancelado) setQrDataUrl(urlImg);
      })
      .catch(() => {
        if (!cancelado) setQrDataUrl('');
      });
    return () => {
      cancelado = true;
    };
  }, [delegacionLista?.url]);

  const montoDeclaradoNum = parseFloat(montoDeclarado) || 0;

  const totalBilletes = DENOMINACIONES_BILLETES.reduce((acc, curr) => {
    const cant = parseInt(cantidadesBilletes?.[curr.valor] || 0, 10);
    return acc + (cant * curr.valor);
  }, 0);

  const diferenciaArqueo = totalBilletes - montoDeclaradoNum;
  const arqueoExacto = montoDeclaradoNum > 0 && Math.abs(diferenciaArqueo) < 0.01;

  // Paso visible ("Paso X de 4" o "Paso X de 3" para colaborador con monto fijo)
  const totalPasosVisibles = esColaboradorFijo ? 3 : 4;
  const pasoActualVisible = esColaboradorFijo ? Math.max(1, step - 1) : step;
  const porcentajeProgreso = Math.min(100, Math.round((pasoActualVisible / totalPasosVisibles) * 100));

  const puedeVolverPaso = !vistaDelegar && (esColaboradorFijo ? step > 2 : step > 1);

  const handleVolver = () => {
    if (subiendo || procesandoDelegacion) return;
    if (vistaDelegar) {
      setVistaDelegar(false);
      return;
    }
    if (esColaboradorFijo) {
      if (step > 2) setStep(step - 1);
    } else if (step > 1) {
      setStep(step - 1);
    }
  };

  // Abrir vista de delegación desde Paso 1 con el default inteligente acordado:
  // - Si ya escribió monto > 0 -> arranca seleccionado "Monto fijo" (con opción a 1 toque de "Monto abierto")
  // - Si no escribió monto -> arranca seleccionado "Monto abierto"
  const handleAbrirDelegacion = () => {
    if (delegacionLista?.url) {
      setVistaDelegar(true);
      return;
    }
    if (montoDeclaradoNum > 0) {
      setModoMontoDelegar('FIJO');
      setMontoFijoInputDelegar(String(montoDeclaradoNum));
    } else {
      setModoMontoDelegar('ABIERTO');
      setMontoFijoInputDelegar('');
    }
    setMostrarQrDelegar(false);
    setVistaDelegar(true);
  };

  const handleEjecutarDelegacion = async ({ destino }) => {
    if (!onGenerarDelegacion) return;
    const montoFijoVal = parseFloat(montoFijoInputDelegar) || 0;
    if (modoMontoDelegar === 'FIJO' && montoFijoVal <= 0) {
      Swal.fire('Ingresá el monto fijo', 'Escribí el importe o elegí "Lo ingresa quien arma".', 'warning');
      return;
    }

    try {
      setProcesandoDelegacion(true);
      if (modoMontoDelegar === 'FIJO' && montoFijoVal !== montoDeclaradoNum) {
        onMontoChange(String(montoFijoVal));
      }

      const res = await onGenerarDelegacion({
        modoMonto: modoMontoDelegar,
        monto: modoMontoDelegar === 'FIJO' ? montoFijoVal : null,
        colaboradorNombre: colabNombreDelegar.trim() || null
      });

      if (!res || !res.ok || !res.url) {
        throw new Error(res?.error || 'No se pudo preparar el enlace para delegar.');
      }

      const nuevaDelegacion = {
        url: res.url,
        codigoSobre: res.codigoSobre || codigoSobre,
        modoMonto: modoMontoDelegar,
        monto: modoMontoDelegar === 'FIJO' ? montoFijoVal : null,
        colaboradorNombre: colabNombreDelegar.trim() || ''
      };

      setDelegacionLista(nuevaDelegacion);

      if (destino === 'QR') {
        setMostrarQrDelegar(true);
      } else if (destino === 'WHATSAPP') {
        setMostrarQrDelegar(false);
        const msg = construirMensajeWhatsAppColaborador({
          url: nuevaDelegacion.url,
          clienteNombre,
          codigoSobre: nuevaDelegacion.codigoSobre,
          modoMonto: nuevaDelegacion.modoMonto,
          monto: nuevaDelegacion.monto,
          colaboradorNombre: nuevaDelegacion.colaboradorNombre
        });
        const waUrl = `https://api.whatsapp.com/send?text=${encodeURIComponent(msg)}`;
        const win = window.open(waUrl, '_blank');
        if (!win) {
          // Si el navegador móvil bloqueó window.open tras el await, dejamos visible el botón directo <a>
          setMostrarQrDelegar(true);
        }
      }
    } catch (err) {
      console.error('Error al delegar armado:', err);
      Swal.fire('No se pudo delegar', err.message || 'Intentá nuevamente.', 'error');
    } finally {
      setProcesandoDelegacion(false);
    }
  };

  // Manejo de billetes con bloqueo automático de exceso
  const handleCantidadChange = (valor, cantidadRaw) => {
    const cantIngresada = Math.max(0, parseInt(cantidadRaw || 0, 10));
    const cantActual = cantidadesBilletes?.[valor] || 0;
    const subtotalSinEste = totalBilletes - (cantActual * valor);
    const espacioDisponible = montoDeclaradoNum - subtotalSinEste;
    const maxPermitido = Math.floor(Math.max(0, espacioDisponible) / valor);
    const cantFinal = Math.min(cantIngresada, maxPermitido);

    setCantidadesBilletes((prev) => ({
      ...prev,
      [valor]: cantFinal
    }));
  };

  const incrementarBillete = (valor) => {
    const actual = cantidadesBilletes?.[valor] || 0;
    if (totalBilletes + valor > montoDeclaradoNum + 0.001) return;
    setCantidadesBilletes((prev) => ({
      ...prev,
      [valor]: actual + 1
    }));
  };

  const decrementarBillete = (valor) => {
    setCantidadesBilletes((prev) => ({
      ...prev,
      [valor]: Math.max(0, (prev?.[valor] || 0) - 1)
    }));
  };

  // Manejo de fotos Frente y Dorso
  const handleFotoChange = (tipo, e) => {
    const file = e.target.files?.[0];
    if (!file) return;

    if (!file.type.startsWith('image/')) {
      Swal.fire('Formato inválido', 'Seleccioná una imagen (JPG o PNG).', 'warning');
      return;
    }

    const reader = new FileReader();
    reader.onloadend = () => {
      if (tipo === 'frente') {
        setFotoFrente(file);
        setFotoFrentePreview(reader.result);
      } else {
        setFotoDorso(file);
        setFotoDorsoPreview(reader.result);
      }
    };
    reader.readAsDataURL(file);
  };

  const handleSubmitFinal = () => {
    if (!fotoFrente || !fotoDorso) {
      Swal.fire('Faltan las fotos', 'Sacá las 2 fotos del sobre cerrado (Frente y Dorso).', 'warning');
      return;
    }
    onConfirmarSobre({
      fotoFrente,
      fotoFrentePreview,
      fotoDorso,
      fotoDorsoPreview,
      monto: montoDeclaradoNum,
      cantidadesBilletes,
      modalidadEntrega,
      nombreColaborador,
      observaciones
    });
  };

  // =========================================================================
  // PANTALLA FINAL DE CERTEZA AUTOMÁTICA (SIN WHATSAPP MANUAL OBLIGATORIO)
  // =========================================================================
  if (completado) {
    const codFinal = datosCompletado?.codigoSobre || codigoSobre;
    const cliFinal = datosCompletado?.clienteNombre || clienteNombre || 'Cliente';
    const montoFinal = Number(datosCompletado?.monto ?? montoDeclaradoNum) || 0;
    const modFinal = datosCompletado?.modalidadEntrega || modalidadEntrega || 'CHOFER';

    return (
      <div style={{ maxWidth: '480px', width: '100%', margin: '0 auto' }}>
        {mostrarLogoSuperior && (
          <div style={{ textAlign: 'center', marginBottom: '0.9rem' }}>
            <img src="/logo_LAMDA.png?v=4" alt="LAMDA" style={{ maxHeight: '36px', margin: '0 auto' }} />
          </div>
        )}

        <div
          data-testid="confirmacion-sobre-listo"
          style={{
            background: '#1e293b',
            border: '1px solid rgba(74, 222, 128, 0.35)',
            borderRadius: '16px',
            padding: '1.75rem 1.35rem',
            textAlign: 'center',
            boxShadow: '0 12px 32px rgba(0,0,0,0.38)'
          }}
        >
          <CheckCircle2 size={56} style={{ color: '#22c55e', margin: '0 auto 0.75rem auto' }} />

          <div style={{ fontSize: '0.82rem', fontWeight: '800', color: '#86efac', letterSpacing: '0.04em', textTransform: 'uppercase', marginBottom: '0.25rem' }}>
            Sobre registrado en LAMDA
          </div>

          <h2 style={{ fontSize: '1.5rem', fontWeight: '900', color: '#ffffff', margin: '0 0 0.25rem 0' }}>
            #{codFinal}
          </h2>

          <div style={{ fontSize: '1.55rem', fontWeight: '900', color: '#4ade80', marginBottom: '0.35rem' }}>
            {formatCurrencyArs(montoFinal)}
          </div>

          <div style={{ fontSize: '0.95rem', color: '#cbd5e1', fontWeight: '700', marginBottom: '1.15rem' }}>
            {cliFinal}
          </div>

          <div
            style={{
              background: 'rgba(22, 163, 74, 0.14)',
              border: '1px solid rgba(74, 222, 128, 0.35)',
              borderRadius: '12px',
              padding: '0.9rem 1rem',
              marginBottom: accionesFin ? '1.25rem' : '0.25rem',
              textAlign: 'left',
              fontSize: '0.9rem',
              color: '#e2e8f0',
              lineHeight: 1.45
            }}
          >
            <div style={{ fontWeight: '800', color: '#86efac', marginBottom: '0.25rem' }}>
              {modFinal === 'CHOFER' ? '🚚 Listo para retiro por chofer' : '📦 Listo para entrega en depósito'}
            </div>
            <div style={{ color: '#cbd5e1', fontSize: '0.85rem' }}>
              {modFinal === 'CHOFER'
                ? 'El chofer y administración ya lo tienen visible en sistema. No hace falta enviar aviso aparte por WhatsApp.'
                : 'Administración y depósito ya lo tienen visible en sistema. No hace falta enviar aviso aparte por WhatsApp.'}
            </div>
          </div>

          {accionesFin && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.55rem' }}>
              {accionesFin.onPrimario && (
                <button
                  type="button"
                  onClick={accionesFin.onPrimario}
                  style={{
                    width: '100%',
                    minHeight: '50px',
                    background: '#8e4785',
                    color: '#ffffff',
                    border: 'none',
                    borderRadius: '11px',
                    fontWeight: '800',
                    fontSize: '0.98rem',
                    cursor: 'pointer'
                  }}
                >
                  {accionesFin.labelPrimario || 'Ver Mis Sobres'}
                </button>
              )}
              {accionesFin.onSecundario && (
                <button
                  type="button"
                  onClick={accionesFin.onSecundario}
                  style={{
                    width: '100%',
                    minHeight: '44px',
                    background: 'transparent',
                    color: '#cbd5e1',
                    border: '1px solid rgba(255,255,255,0.18)',
                    borderRadius: '10px',
                    fontWeight: '700',
                    fontSize: '0.88rem',
                    cursor: 'pointer'
                  }}
                >
                  {accionesFin.labelSecundario || 'Preparar otro sobre'}
                </button>
              )}
            </div>
          )}
        </div>
      </div>
    );
  }

  const codigoefectivoDelegado = delegacionLista?.codigoSobre || codigoSobre;
  const waHrefDelegadoListo = delegacionLista?.url
    ? `https://api.whatsapp.com/send?text=${encodeURIComponent(
        construirMensajeWhatsAppColaborador({
          url: delegacionLista.url,
          clienteNombre,
          codigoSobre: codigoefectivoDelegado,
          modoMonto: delegacionLista.modoMonto,
          monto: delegacionLista.monto,
          colaboradorNombre: delegacionLista.colaboradorNombre
        })
      )}`
    : '';

  const montoSugeridoNum = Number(montoSugerido) > 0 ? Math.round(Number(montoSugerido)) : 0;

  return (
    <div style={{ maxWidth: '520px', width: '100%', margin: '0 auto' }}>
      {mostrarLogoSuperior && (
        <div style={{ textAlign: 'center', marginBottom: '0.65rem' }}>
          <img src="/logo_LAMDA.png?v=4" alt="LAMDA" style={{ maxHeight: '34px', margin: '0 auto' }} />
        </div>
      )}

      {/* CONTENEDOR PRINCIPAL AUSTERO */}
      <div
        style={{
          background: '#1e293b',
          borderRadius: '16px',
          border: '1px solid rgba(255,255,255,0.1)',
          padding: '1.1rem',
          boxShadow: '0 10px 28px rgba(0,0,0,0.32)'
        }}
      >
        {/* CABECERA MÍNIMA FIJA: Volver | Paso X de N | ? Ayuda */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '0.5rem',
            marginBottom: '0.65rem'
          }}
        >
          <div style={{ minWidth: '84px' }}>
            {(puedeVolverPaso || vistaDelegar) ? (
              <button
                type="button"
                onClick={handleVolver}
                style={{
                  minHeight: '38px',
                  background: 'rgba(255,255,255,0.06)',
                  border: '1px solid rgba(255,255,255,0.16)',
                  color: '#e2e8f0',
                  padding: '0.35rem 0.7rem',
                  borderRadius: '9px',
                  fontSize: '0.84rem',
                  fontWeight: '700',
                  cursor: 'pointer',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '0.3rem'
                }}
              >
                <ArrowLeft size={15} /> Volver
              </button>
            ) : (
              <span style={{ fontSize: '0.78rem', color: '#94a3b8', fontWeight: '700' }}>
                {codigoSobre}
              </span>
            )}
          </div>

          <div
            data-testid="indicador-paso-sobre"
            style={{
              background: 'rgba(142, 71, 133, 0.25)',
              border: '1px solid rgba(216, 180, 254, 0.38)',
              borderRadius: '999px',
              padding: '0.28rem 0.85rem',
              fontSize: '0.82rem',
              fontWeight: '800',
              color: '#ffffff',
              whiteSpace: 'nowrap'
            }}
          >
            {vistaDelegar ? 'Delegar armado' : `Paso ${pasoActualVisible} de ${totalPasosVisibles}`}
          </div>

          <div style={{ minWidth: '84px', textAlign: 'right' }}>
            <button
              type="button"
              onClick={() => setMostrarAyuda(true)}
              style={{
                minHeight: '38px',
                background: 'rgba(255,255,255,0.06)',
                border: '1px solid rgba(255,255,255,0.16)',
                color: '#cbd5e1',
                padding: '0.35rem 0.7rem',
                borderRadius: '9px',
                fontSize: '0.82rem',
                fontWeight: '700',
                cursor: 'pointer',
                display: 'inline-flex',
                alignItems: 'center',
                gap: '0.3rem'
              }}
            >
              <HelpCircle size={15} /> Ayuda
            </button>
          </div>
        </div>

        {/* Barra fina de progreso visual */}
        {!vistaDelegar && (
          <div
            style={{
              height: '4px',
              width: '100%',
              background: 'rgba(255,255,255,0.08)',
              borderRadius: '999px',
              overflow: 'hidden',
              marginBottom: '0.9rem'
            }}
          >
            <div
              style={{
                height: '100%',
                width: `${porcentajeProgreso}%`,
                background: 'linear-gradient(90deg, #a855f7, #22c55e)',
                transition: 'width 0.25s ease'
              }}
            />
          </div>
        )}

        {/* Identidad limpia del Comercio + Código */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '0.5rem',
            paddingBottom: '0.85rem',
            marginBottom: '1rem',
            borderBottom: '1px solid rgba(255,255,255,0.08)'
          }}
        >
          <div style={{ fontSize: '1.08rem', fontWeight: '800', color: '#ffffff', lineHeight: 1.25 }}>
            {clienteNombre || 'Cliente'}
          </div>
          <span
            style={{
              background: 'rgba(15, 23, 42, 0.7)',
              border: '1px solid rgba(255,255,255,0.14)',
              borderRadius: '7px',
              padding: '0.2rem 0.55rem',
              fontSize: '0.78rem',
              fontWeight: '800',
              color: '#e2e8f0',
              whiteSpace: 'nowrap'
            }}
          >
            {codigoefectivoDelegado}
          </span>
        </div>

        {/* =================================================================== */}
        {/* SUB-VISTA ÁGIL DE DELEGACIÓN (MONTO FIJO O ABIERTO, SIN EMAILS) */}
        {/* =================================================================== */}
        {vistaDelegar && puedeDelegar && (
          <div>
            {!delegacionLista?.url ? (
              <div>
                <h2 style={{ fontSize: '1.22rem', fontWeight: '800', color: '#ffffff', margin: '0 0 0.85rem 0' }}>
                  Delegar armado del sobre
                </h2>

                {/* Selector simple en 1 toque: Monto abierto vs Monto fijo */}
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.55rem', marginBottom: '0.9rem' }}>
                  <button
                    type="button"
                    onClick={() => setModoMontoDelegar('ABIERTO')}
                    style={{
                      textAlign: 'left',
                      padding: '0.8rem',
                      borderRadius: '11px',
                      cursor: 'pointer',
                      background: modoMontoDelegar === 'ABIERTO' ? 'rgba(142, 71, 133, 0.25)' : 'rgba(15, 23, 42, 0.55)',
                      border: modoMontoDelegar === 'ABIERTO' ? '2px solid #c084fc' : '1px solid rgba(255,255,255,0.14)',
                      color: '#ffffff'
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.35rem', fontWeight: '800', fontSize: '0.92rem', marginBottom: '0.2rem' }}>
                      <Edit3 size={15} style={{ color: '#e879f9' }} /> Monto abierto
                    </div>
                    <div style={{ fontSize: '0.76rem', color: '#cbd5e1', lineHeight: 1.3 }}>
                      Lo ingresa quien arma el sobre
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setModoMontoDelegar('FIJO');
                      if (!montoFijoInputDelegar && montoDeclaradoNum > 0) {
                        setMontoFijoInputDelegar(String(montoDeclaradoNum));
                      }
                    }}
                    style={{
                      textAlign: 'left',
                      padding: '0.8rem',
                      borderRadius: '11px',
                      cursor: 'pointer',
                      background: modoMontoDelegar === 'FIJO' ? 'rgba(13, 148, 136, 0.24)' : 'rgba(15, 23, 42, 0.55)',
                      border: modoMontoDelegar === 'FIJO' ? '2px solid #2dd4bf' : '1px solid rgba(255,255,255,0.14)',
                      color: '#ffffff'
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.35rem', fontWeight: '800', fontSize: '0.92rem', marginBottom: '0.2rem' }}>
                      <Lock size={15} style={{ color: '#5eead4' }} /> Monto fijo
                    </div>
                    <div style={{ fontSize: '0.76rem', color: '#cbd5e1', lineHeight: 1.3 }}>
                      {parseFloat(montoFijoInputDelegar) > 0
                        ? formatCurrencyArs(parseFloat(montoFijoInputDelegar))
                        : 'Fijar importe exacto'}
                    </div>
                  </button>
                </div>

                {modoMontoDelegar === 'FIJO' && (
                  <div style={{ marginBottom: '0.9rem' }}>
                    <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
                      <DollarSign size={22} style={{ position: 'absolute', left: '0.85rem', color: '#5eead4' }} />
                      <input
                        type="number"
                        inputMode="decimal"
                        min="1"
                        placeholder="Importe fijo en pesos"
                        value={montoFijoInputDelegar}
                        onChange={(e) => setMontoFijoInputDelegar(e.target.value)}
                        style={{
                          width: '100%',
                          boxSizing: 'border-box',
                          height: '54px',
                          padding: '0 0.9rem 0 2.5rem',
                          fontSize: '1.35rem',
                          fontWeight: '900',
                          borderRadius: '11px',
                          background: '#0f172a',
                          border: '2px solid #14b8a6',
                          color: '#ffffff',
                          outline: 'none'
                        }}
                      />
                    </div>
                  </div>
                )}

                <div style={{ marginBottom: '1.1rem' }}>
                  <input
                    type="text"
                    placeholder="Nombre de quien lo arma (opcional, ej: Lucas)"
                    value={colabNombreDelegar}
                    onChange={(e) => setColabNombreDelegar(e.target.value)}
                    style={{
                      width: '100%',
                      boxSizing: 'border-box',
                      height: '48px',
                      padding: '0 0.9rem',
                      borderRadius: '10px',
                      background: '#0f172a',
                      border: '1px solid rgba(255,255,255,0.18)',
                      color: '#ffffff',
                      fontSize: '0.95rem'
                    }}
                  />
                </div>

                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.6rem' }}>
                  <button
                    type="button"
                    disabled={procesandoDelegacion || (modoMontoDelegar === 'FIJO' && !(parseFloat(montoFijoInputDelegar) > 0))}
                    onClick={() => handleEjecutarDelegacion({ destino: 'WHATSAPP' })}
                    style={{
                      width: '100%',
                      minHeight: '54px',
                      background: (modoMontoDelegar === 'ABIERTO' || parseFloat(montoFijoInputDelegar) > 0) ? '#25D366' : 'rgba(255,255,255,0.1)',
                      color: (modoMontoDelegar === 'ABIERTO' || parseFloat(montoFijoInputDelegar) > 0) ? '#052e16' : '#64748b',
                      border: 'none',
                      borderRadius: '12px',
                      fontWeight: '900',
                      fontSize: '1.02rem',
                      cursor: (modoMontoDelegar === 'ABIERTO' || parseFloat(montoFijoInputDelegar) > 0) ? 'pointer' : 'not-allowed',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: '0.5rem'
                    }}
                  >
                    {procesandoDelegacion ? <Loader2 size={18} className="spinner" /> : '📲 Enviar por WhatsApp'}
                  </button>

                  <button
                    type="button"
                    disabled={procesandoDelegacion || (modoMontoDelegar === 'FIJO' && !(parseFloat(montoFijoInputDelegar) > 0))}
                    onClick={() => handleEjecutarDelegacion({ destino: 'QR' })}
                    style={{
                      width: '100%',
                      minHeight: '46px',
                      background: 'rgba(255,255,255,0.06)',
                      color: '#e2e8f0',
                      border: '1px solid rgba(255,255,255,0.18)',
                      borderRadius: '11px',
                      fontWeight: '700',
                      fontSize: '0.9rem',
                      cursor: 'pointer',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: '0.45rem'
                    }}
                  >
                    <QrCode size={16} /> Mostrar QR en pantalla
                  </button>
                </div>
              </div>
            ) : (
              <div style={{ textAlign: 'center' }}>
                <div
                  style={{
                    background: '#0f172a',
                    border: '1px solid rgba(45, 212, 191, 0.45)',
                    borderRadius: '12px',
                    padding: '0.8rem 0.95rem',
                    marginBottom: '0.95rem',
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    gap: '0.5rem'
                  }}
                >
                  <div style={{ textAlign: 'left' }}>
                    <div style={{ fontSize: '0.75rem', color: '#5eead4', fontWeight: '800' }}>
                      {delegacionLista.modoMonto === 'FIJO' ? '🔒 Monto fijo delegado' : '✏️ Monto abierto delegado'}
                    </div>
                    <div style={{ fontSize: '0.84rem', color: '#cbd5e1', fontWeight: '700' }}>
                      {delegacionLista.colaboradorNombre || 'Listo para compartir'}
                    </div>
                  </div>
                  <strong style={{ fontSize: '1.2rem', color: '#4ade80', whiteSpace: 'nowrap' }}>
                    {delegacionLista.modoMonto === 'FIJO' && delegacionLista.monto > 0
                      ? formatCurrencyArs(delegacionLista.monto)
                      : 'A completar'}
                  </strong>
                </div>

                {mostrarQrDelegar && qrDataUrl && (
                  <div
                    style={{
                      display: 'inline-block',
                      background: '#ffffff',
                      padding: '0.85rem',
                      borderRadius: '14px',
                      marginBottom: '0.9rem',
                      boxShadow: '0 8px 24px rgba(0,0,0,0.35)'
                    }}
                  >
                    <img
                      data-testid="qr-colaborador-delegado"
                      src={qrDataUrl}
                      alt="QR para colaborador"
                      style={{ width: '240px', height: '240px', display: 'block' }}
                    />
                  </div>
                )}

                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.55rem', marginBottom: '0.85rem' }}>
                  <a
                    href={waHrefDelegadoListo}
                    target="_blank"
                    rel="noreferrer"
                    style={{
                      minHeight: '52px',
                      background: '#25D366',
                      color: '#052e16',
                      textDecoration: 'none',
                      borderRadius: '12px',
                      fontWeight: '900',
                      fontSize: '1rem',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: '0.5rem'
                    }}
                  >
                    📲 Enviar por WhatsApp
                  </a>

                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.5rem' }}>
                    <button
                      type="button"
                      onClick={() => setMostrarQrDelegar((v) => !v)}
                      style={{
                        minHeight: '44px',
                        background: 'rgba(255,255,255,0.07)',
                        color: '#ffffff',
                        border: '1px solid rgba(255,255,255,0.16)',
                        borderRadius: '10px',
                        fontWeight: '700',
                        fontSize: '0.84rem',
                        cursor: 'pointer',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        gap: '0.35rem'
                      }}
                    >
                      <QrCode size={15} /> {mostrarQrDelegar ? 'Ocultar QR' : 'Ver QR'}
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        navigator.clipboard?.writeText(delegacionLista.url);
                        setCopiadoLink(true);
                        setTimeout(() => setCopiadoLink(false), 2400);
                      }}
                      style={{
                        minHeight: '44px',
                        background: copiadoLink ? '#059669' : 'rgba(255,255,255,0.07)',
                        color: '#ffffff',
                        border: '1px solid rgba(255,255,255,0.16)',
                        borderRadius: '10px',
                        fontWeight: '700',
                        fontSize: '0.84rem',
                        cursor: 'pointer',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        gap: '0.35rem'
                      }}
                    >
                      <Copy size={15} /> {copiadoLink ? '¡Copiado!' : 'Copiar link'}
                    </button>
                  </div>
                </div>

                {onRefrescarDelegacion && (
                  <div
                    style={{
                      background: 'rgba(245, 158, 11, 0.1)',
                      border: '1px dashed rgba(245, 158, 11, 0.45)',
                      borderRadius: '10px',
                      padding: '0.6rem 0.8rem',
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      fontSize: '0.8rem',
                      color: '#fde68a',
                      marginBottom: '0.8rem'
                    }}
                  >
                    <span>⏳ Esperando que completen el sobre...</span>
                    <button
                      type="button"
                      onClick={onRefrescarDelegacion}
                      style={{
                        background: 'rgba(255,255,255,0.1)',
                        border: 'none',
                        color: '#ffffff',
                        borderRadius: '6px',
                        padding: '0.3rem 0.55rem',
                        fontSize: '0.75rem',
                        fontWeight: '700',
                        cursor: 'pointer',
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '0.25rem'
                      }}
                    >
                      <RefreshCw size={12} /> Actualizar
                    </button>
                  </div>
                )}

                <div style={{ display: 'flex', justifyContent: 'space-between', gap: '0.5rem' }}>
                  <button
                    type="button"
                    onClick={() => setDelegacionLista(null)}
                    style={{
                      flex: 1,
                      minHeight: '42px',
                      background: 'transparent',
                      border: '1px solid rgba(255,255,255,0.16)',
                      color: '#cbd5e1',
                      borderRadius: '9px',
                      fontSize: '0.82rem',
                      fontWeight: '700',
                      cursor: 'pointer'
                    }}
                  >
                    Cambiar opción
                  </button>
                  <button
                    type="button"
                    onClick={() => setVistaDelegar(false)}
                    style={{
                      flex: 1,
                      minHeight: '42px',
                      background: 'transparent',
                      border: '1px solid rgba(255,255,255,0.16)',
                      color: '#cbd5e1',
                      borderRadius: '9px',
                      fontSize: '0.82rem',
                      fontWeight: '700',
                      cursor: 'pointer'
                    }}
                  >
                    Armarlo yo
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {/* =================================================================== */}
        {/* PASO 1: MONTO ULTRA LIMPIO + OPCIÓN CLARA DE DELEGAR */}
        {/* =================================================================== */}
        {!vistaDelegar && !esColaboradorFijo && step === 1 && (
          <div>
            <h2
              style={{
                fontSize: '1.3rem',
                fontWeight: '800',
                color: '#ffffff',
                textAlign: 'center',
                margin: '0.25rem 0 1rem 0',
                lineHeight: 1.3
              }}
            >
              ¿Cuánto efectivo vas a ensobrar?
            </h2>

            <div style={{ marginBottom: '1.15rem' }}>
              <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
                <DollarSign size={24} style={{ position: 'absolute', left: '0.95rem', color: '#e879f9' }} />
                <input
                  id="input-monto-dueno"
                  type="number"
                  inputMode="decimal"
                  min="1"
                  step="1"
                  placeholder="0"
                  value={montoDeclarado}
                  onChange={(e) => onMontoChange(e.target.value)}
                  style={{
                    width: '100%',
                    boxSizing: 'border-box',
                    height: '62px',
                    padding: '0 1rem 0 2.75rem',
                    fontSize: '1.65rem',
                    fontWeight: '900',
                    borderRadius: '13px',
                    background: '#0f172a',
                    border: '2px solid #a855f7',
                    color: '#ffffff',
                    outline: 'none'
                  }}
                />
              </div>

              <div
                style={{
                  minHeight: '30px',
                  marginTop: '0.55rem',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  flexWrap: 'wrap',
                  gap: '0.4rem'
                }}
              >
                {montoDeclaradoNum > 0 ? (
                  <span style={{ fontSize: '0.92rem', fontWeight: '800', color: '#4ade80' }}>
                    {formatCurrencyArs(montoDeclaradoNum)}
                  </span>
                ) : (
                  <span />
                )}

                {montoSugeridoNum > 0 && Math.abs(montoDeclaradoNum - montoSugeridoNum) > 0.5 && (
                  <button
                    type="button"
                    onClick={() => onMontoChange(String(montoSugeridoNum))}
                    style={{
                      background: 'rgba(142, 71, 133, 0.22)',
                      border: '1px solid rgba(216, 180, 254, 0.45)',
                      color: '#f5d0fe',
                      padding: '0.32rem 0.7rem',
                      borderRadius: '999px',
                      fontSize: '0.8rem',
                      fontWeight: '800',
                      cursor: 'pointer'
                    }}
                  >
                    {etiquetaMontoSugerido}: {formatCurrencyArs(montoSugeridoNum)}
                  </button>
                )}
              </div>
            </div>

            <button
              type="button"
              disabled={montoDeclaradoNum <= 0}
              onClick={() => setStep(2)}
              style={{
                width: '100%',
                minHeight: '54px',
                background: montoDeclaradoNum > 0 ? '#8e4785' : 'rgba(255,255,255,0.08)',
                color: montoDeclaradoNum > 0 ? '#ffffff' : '#64748b',
                border: 'none',
                borderRadius: '12px',
                fontWeight: '800',
                fontSize: '1.04rem',
                cursor: montoDeclaradoNum > 0 ? 'pointer' : 'not-allowed',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: '0.45rem'
              }}
            >
              Contar billetes <ArrowRight size={18} />
            </button>

            {puedeDelegar && (
              <div style={{ marginTop: '1rem', paddingTop: '1rem', borderTop: '1px solid rgba(255,255,255,0.08)' }}>
                <button
                  type="button"
                  data-testid="btn-abrir-delegar"
                  onClick={handleAbrirDelegacion}
                  style={{
                    width: '100%',
                    minHeight: '48px',
                    background: 'rgba(13, 148, 136, 0.16)',
                    color: '#5eead4',
                    border: '1.5px solid rgba(45, 212, 191, 0.5)',
                    borderRadius: '11px',
                    fontWeight: '800',
                    fontSize: '0.94rem',
                    cursor: 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: '0.45rem'
                  }}
                >
                  <Users size={17} /> Delegar armado por WhatsApp
                </button>
              </div>
            )}
          </div>
        )}

        {/* =================================================================== */}
        {/* PASO 2: CONTEO DE DENOMINACIONES (TODAS JUNTAS + BOTONES CÓMODOS) */}
        {/* =================================================================== */}
        {!vistaDelegar && step === 2 && (
          <div>
            {/* Barra superior fija en vivo */}
            <div
              data-testid={esColaboradorFijo ? 'banner-monto-bloqueado' : 'barra-arqueo-vivo'}
              style={{
                position: 'sticky',
                top: '0',
                zIndex: 50,
                background: '#0f172a',
                border: arqueoExacto ? '2px solid #22c55e' : '2px solid #a855f7',
                borderRadius: '12px',
                padding: '0.8rem 0.95rem',
                marginBottom: '0.85rem',
                boxShadow: '0 8px 20px rgba(0,0,0,0.55)',
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: '0.5rem'
              }}
            >
              <div>
                <div style={{ fontSize: '0.76rem', color: '#cbd5e1', fontWeight: '700', display: 'flex', alignItems: 'center', gap: '0.3rem' }}>
                  {esColaboradorFijo && <Lock size={12} style={{ color: '#fde68a' }} />}
                  <span>
                    Sobre: <strong style={{ color: '#ffffff' }}>{formatCurrencyArs(montoDeclaradoNum)}</strong>
                    {esColaboradorFijo && montoFijadoPor ? ` · Fijo` : ''}
                  </span>
                </div>
                <div style={{ display: 'flex', alignItems: 'baseline', gap: '0.35rem', marginTop: '0.15rem' }}>
                  <span style={{ fontSize: '0.8rem', color: '#94a3b8' }}>Contado:</span>
                  <strong style={{ fontSize: '1.28rem', fontWeight: '900', color: arqueoExacto ? '#4ade80' : '#ffffff' }}>
                    {formatCurrencyArs(totalBilletes)}
                  </strong>
                </div>
              </div>

              <div style={{ textAlign: 'right' }}>
                <strong
                  style={{
                    fontSize: '0.95rem',
                    fontWeight: '800',
                    color: arqueoExacto ? '#4ade80' : (diferenciaArqueo < 0 ? '#fde047' : '#fca5a5'),
                    background: arqueoExacto ? 'rgba(22, 163, 74, 0.24)' : 'rgba(234, 179, 8, 0.18)',
                    border: arqueoExacto ? '1px solid rgba(74, 222, 128, 0.5)' : '1px solid rgba(250, 204, 21, 0.35)',
                    padding: '0.32rem 0.65rem',
                    borderRadius: '8px',
                    display: 'inline-block',
                    whiteSpace: 'nowrap'
                  }}
                >
                  {arqueoExacto
                    ? '✓ Exacto'
                    : (diferenciaArqueo < 0
                        ? `Faltan ${formatCurrencyArs(Math.abs(diferenciaArqueo))}`
                        : `+ ${formatCurrencyArs(diferenciaArqueo)}`)}
                </strong>
              </div>
            </div>

            {/* Grilla limpia de todas las denominaciones (sin avisos repetidos por renglón) */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.45rem', marginBottom: '1.1rem' }}>
              {DENOMINACIONES_BILLETES.map((den) => {
                const cant = cantidadesBilletes?.[den.valor] || 0;
                const subtotalDen = cant * den.valor;
                const puedeSumar = (totalBilletes + den.valor) <= (montoDeclaradoNum + 0.001);

                return (
                  <div
                    key={den.valor}
                    style={{
                      background: cant > 0 ? 'rgba(142, 71, 133, 0.18)' : 'rgba(255,255,255,0.03)',
                      border: cant > 0 ? '1.5px solid #c084fc' : '1px solid rgba(255,255,255,0.08)',
                      borderRadius: '11px',
                      padding: '0.5rem 0.7rem',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: '0.5rem'
                    }}
                  >
                    <div style={{ minWidth: 0 }}>
                      <div style={{ display: 'flex', alignItems: 'baseline', gap: '0.4rem', flexWrap: 'wrap' }}>
                        <strong style={{ fontSize: '1.1rem', fontWeight: '800', color: '#ffffff' }}>
                          {den.label}
                        </strong>
                        {subtotalDen > 0 && (
                          <span style={{ fontSize: '0.86rem', fontWeight: '800', color: '#4ade80' }}>
                            = {formatCurrencyArs(subtotalDen)}
                          </span>
                        )}
                      </div>
                    </div>

                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.35rem', flexShrink: 0 }}>
                      <button
                        type="button"
                        disabled={cant === 0}
                        onClick={() => decrementarBillete(den.valor)}
                        aria-label={`Restar billete de ${den.label}`}
                        style={{
                          width: '42px',
                          height: '42px',
                          borderRadius: '9px',
                          background: cant > 0 ? 'rgba(255,255,255,0.12)' : 'rgba(255,255,255,0.03)',
                          border: '1px solid rgba(255,255,255,0.18)',
                          color: cant > 0 ? '#ffffff' : '#64748b',
                          cursor: cant > 0 ? 'pointer' : 'not-allowed',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center'
                        }}
                      >
                        <Minus size={17} />
                      </button>

                      <input
                        type="number"
                        inputMode="numeric"
                        min="0"
                        data-denom={den.valor}
                        value={cant === 0 ? '' : cant}
                        placeholder="0"
                        onChange={(e) => handleCantidadChange(den.valor, e.target.value)}
                        style={{
                          width: '56px',
                          height: '42px',
                          boxSizing: 'border-box',
                          textAlign: 'center',
                          fontSize: '1.08rem',
                          fontWeight: '800',
                          borderRadius: '9px',
                          background: '#0f172a',
                          border: '1px solid rgba(255,255,255,0.22)',
                          color: '#ffffff',
                          outline: 'none'
                        }}
                      />

                      <button
                        type="button"
                        disabled={!puedeSumar}
                        onClick={() => incrementarBillete(den.valor)}
                        aria-label={`Sumar billete de ${den.label}`}
                        style={{
                          width: '42px',
                          height: '42px',
                          borderRadius: '9px',
                          background: puedeSumar ? 'rgba(142, 71, 133, 0.5)' : 'rgba(255,255,255,0.03)',
                          border: puedeSumar ? '1px solid #c084fc' : '1px solid rgba(255,255,255,0.08)',
                          color: '#ffffff',
                          opacity: puedeSumar ? 1 : 0.3,
                          cursor: puedeSumar ? 'pointer' : 'not-allowed',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center'
                        }}
                      >
                        <Plus size={17} />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>

            <button
              type="button"
              disabled={!arqueoExacto}
              onClick={() => setStep(3)}
              style={{
                width: '100%',
                minHeight: '54px',
                background: arqueoExacto ? '#16a34a' : 'rgba(255,255,255,0.08)',
                color: arqueoExacto ? '#ffffff' : '#64748b',
                border: 'none',
                borderRadius: '12px',
                fontWeight: '800',
                fontSize: '1.04rem',
                cursor: arqueoExacto ? 'pointer' : 'not-allowed',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: '0.45rem'
              }}
            >
              Listo el conteo <ArrowRight size={18} />
            </button>
          </div>
        )}

        {/* =================================================================== */}
        {/* PASO 3: CERRAR Y ROTULAR EL SOBRE (TARJETA VISUAL TIPO RÓTULO) */}
        {/* =================================================================== */}
        {!vistaDelegar && step === 3 && (
          <div>
            <h2
              style={{
                fontSize: '1.26rem',
                fontWeight: '800',
                color: '#ffffff',
                textAlign: 'center',
                margin: '0.15rem 0 0.95rem 0'
              }}
            >
              Cerrá el sobre y escribí este código
            </h2>

            {/* Tarjeta visual tipo rótulo de sobre */}
            <div
              data-testid="rotulo-visual-sobre"
              style={{
                background: '#0f172a',
                border: '2px dashed #c084fc',
                borderRadius: '14px',
                padding: '1.25rem 1rem',
                textAlign: 'center',
                marginBottom: '1.05rem'
              }}
            >
              <div
                style={{
                  fontSize: '0.74rem',
                  fontWeight: '800',
                  color: '#cbd5e1',
                  letterSpacing: '0.06em',
                  textTransform: 'uppercase',
                  marginBottom: '0.45rem'
                }}
              >
                Escribí con fibrón en el frente
              </div>

              <div
                style={{
                  fontSize: '1.9rem',
                  fontWeight: '900',
                  color: '#f0abfc',
                  letterSpacing: '0.04em',
                  lineHeight: 1.15,
                  marginBottom: '0.35rem'
                }}
              >
                {codigoSobre}
              </div>

              <div style={{ fontSize: '1.12rem', fontWeight: '800', color: '#ffffff' }}>
                {clienteNombre || 'Cliente'}
              </div>
            </div>

            {/* 3 viñetas cortas y directas */}
            <div
              style={{
                background: 'rgba(255,255,255,0.03)',
                border: '1px solid rgba(255,255,255,0.08)',
                borderRadius: '12px',
                padding: '0.85rem 1rem',
                marginBottom: '1.15rem',
                display: 'flex',
                flexDirection: 'column',
                gap: '0.55rem',
                fontSize: '0.95rem',
                color: '#e2e8f0',
                fontWeight: '600'
              }}
            >
              <div>1. Guardá los <strong style={{ color: '#4ade80' }}>{formatCurrencyArs(montoDeclaradoNum)}</strong></div>
              <div>2. Cerrá bien con <strong>cinta adhesiva</strong></div>
              <div>3. Escribí <strong style={{ color: '#f0abfc' }}>{codigoSobre}</strong> en el frente</div>
            </div>

            <button
              type="button"
              onClick={() => setStep(4)}
              style={{
                width: '100%',
                minHeight: '54px',
                background: '#8e4785',
                color: '#ffffff',
                border: 'none',
                borderRadius: '12px',
                fontWeight: '800',
                fontSize: '1.04rem',
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: '0.45rem'
              }}
            >
              Ya lo cerré y rotulé <ArrowRight size={18} />
            </button>
          </div>
        )}

        {/* =================================================================== */}
        {/* PASO 4: LAS 2 FOTOS PROTAGONISTAS Y CONFIRMAR */}
        {/* =================================================================== */}
        {!vistaDelegar && step === 4 && (
          <div>
            <h2
              style={{
                fontSize: '1.26rem',
                fontWeight: '800',
                color: '#ffffff',
                textAlign: 'center',
                margin: '0.15rem 0 0.95rem 0'
              }}
            >
              Sacá 2 fotos del sobre cerrado
            </h2>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.7rem', marginBottom: '1rem' }}>
              {/* FOTO FRENTE */}
              <div
                style={{
                  background: fotoFrentePreview ? 'rgba(22, 163, 74, 0.12)' : '#0f172a',
                  border: fotoFrentePreview ? '2px solid #22c55e' : '2px dashed rgba(216, 180, 254, 0.45)',
                  borderRadius: '13px',
                  padding: '0.65rem',
                  textAlign: 'center'
                }}
              >
                <div style={{ fontSize: '0.84rem', fontWeight: '800', color: '#ffffff', marginBottom: '0.4rem' }}>
                  1. Frente (código)
                </div>

                {fotoFrentePreview ? (
                  <div style={{ position: 'relative' }}>
                    <img
                      src={fotoFrentePreview}
                      alt="Frente del sobre"
                      style={{ width: '100%', height: '138px', objectFit: 'cover', borderRadius: '9px', display: 'block' }}
                    />
                    <button
                      type="button"
                      onClick={() => {
                        setFotoFrente(null);
                        setFotoFrentePreview(null);
                      }}
                      aria-label="Borrar foto frente"
                      style={{
                        position: 'absolute',
                        top: '6px',
                        right: '6px',
                        background: 'rgba(239, 68, 68, 0.95)',
                        border: 'none',
                        color: '#ffffff',
                        width: '32px',
                        height: '32px',
                        borderRadius: '8px',
                        cursor: 'pointer',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center'
                      }}
                    >
                      <Trash2 size={15} />
                    </button>
                  </div>
                ) : (
                  <label
                    style={{
                      display: 'flex',
                      flexDirection: 'column',
                      alignItems: 'center',
                      justifyContent: 'center',
                      height: '138px',
                      background: 'rgba(255,255,255,0.03)',
                      borderRadius: '9px',
                      cursor: 'pointer',
                      gap: '0.35rem'
                    }}
                  >
                    <Camera size={32} style={{ color: '#e879f9' }} />
                    <span style={{ fontSize: '0.88rem', fontWeight: '800', color: '#ffffff' }}>Sacar foto</span>
                    <span style={{ fontSize: '0.73rem', color: '#94a3b8' }}>Con {codigoSobre}</span>
                    <input
                      id="input-foto-frente"
                      type="file"
                      accept="image/*"
                      capture="environment"
                      onChange={(e) => handleFotoChange('frente', e)}
                      style={{ display: 'none' }}
                    />
                  </label>
                )}
              </div>

              {/* FOTO DORSO */}
              <div
                style={{
                  background: fotoDorsoPreview ? 'rgba(22, 163, 74, 0.12)' : '#0f172a',
                  border: fotoDorsoPreview ? '2px solid #22c55e' : '2px dashed rgba(216, 180, 254, 0.45)',
                  borderRadius: '13px',
                  padding: '0.65rem',
                  textAlign: 'center'
                }}
              >
                <div style={{ fontSize: '0.84rem', fontWeight: '800', color: '#ffffff', marginBottom: '0.4rem' }}>
                  2. Dorso (cinta)
                </div>

                {fotoDorsoPreview ? (
                  <div style={{ position: 'relative' }}>
                    <img
                      src={fotoDorsoPreview}
                      alt="Dorso del sobre"
                      style={{ width: '100%', height: '138px', objectFit: 'cover', borderRadius: '9px', display: 'block' }}
                    />
                    <button
                      type="button"
                      onClick={() => {
                        setFotoDorso(null);
                        setFotoDorsoPreview(null);
                      }}
                      aria-label="Borrar foto dorso"
                      style={{
                        position: 'absolute',
                        top: '6px',
                        right: '6px',
                        background: 'rgba(239, 68, 68, 0.95)',
                        border: 'none',
                        color: '#ffffff',
                        width: '32px',
                        height: '32px',
                        borderRadius: '8px',
                        cursor: 'pointer',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center'
                      }}
                    >
                      <Trash2 size={15} />
                    </button>
                  </div>
                ) : (
                  <label
                    style={{
                      display: 'flex',
                      flexDirection: 'column',
                      alignItems: 'center',
                      justifyContent: 'center',
                      height: '138px',
                      background: 'rgba(255,255,255,0.03)',
                      borderRadius: '9px',
                      cursor: 'pointer',
                      gap: '0.35rem'
                    }}
                  >
                    <Camera size={32} style={{ color: '#e879f9' }} />
                    <span style={{ fontSize: '0.88rem', fontWeight: '800', color: '#ffffff' }}>Sacar foto</span>
                    <span style={{ fontSize: '0.73rem', color: '#94a3b8' }}>Cierre sellado</span>
                    <input
                      id="input-foto-dorso"
                      type="file"
                      accept="image/*"
                      capture="environment"
                      onChange={(e) => handleFotoChange('dorso', e)}
                      style={{ display: 'none' }}
                    />
                  </label>
                )}
              </div>
            </div>

            {/* Modalidad preseleccionada en una sola línea compacta */}
            <div
              style={{
                background: 'rgba(255,255,255,0.04)',
                border: '1px solid rgba(255,255,255,0.1)',
                borderRadius: '10px',
                padding: '0.65rem 0.85rem',
                marginBottom: '0.65rem'
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem' }}>
                <span style={{ fontSize: '0.86rem', color: '#e2e8f0', fontWeight: '700' }}>
                  {modalidadEntrega === 'CHOFER' ? '🚚 Lo retira el chofer' : '📦 Lo entrego en depósito'}
                </span>
                <button
                  type="button"
                  onClick={() => setMostrarSelectorModalidad((v) => !v)}
                  style={{
                    background: 'none',
                    border: 'none',
                    color: '#e879f9',
                    fontSize: '0.8rem',
                    fontWeight: '800',
                    cursor: 'pointer',
                    padding: '0.15rem 0.3rem'
                  }}
                >
                  {mostrarSelectorModalidad ? 'Listo' : 'Cambiar'}
                </button>
              </div>

              {mostrarSelectorModalidad && (
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.5rem', marginTop: '0.6rem' }}>
                  <button
                    type="button"
                    onClick={() => {
                      setModalidadEntrega('CHOFER');
                      setMostrarSelectorModalidad(false);
                    }}
                    style={{
                      padding: '0.55rem',
                      borderRadius: '8px',
                      cursor: 'pointer',
                      background: modalidadEntrega === 'CHOFER' ? 'rgba(142, 71, 133, 0.25)' : '#0f172a',
                      border: modalidadEntrega === 'CHOFER' ? '1.5px solid #c084fc' : '1px solid rgba(255,255,255,0.14)',
                      color: '#ffffff',
                      fontSize: '0.82rem',
                      fontWeight: '700',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: '0.35rem'
                    }}
                  >
                    <Truck size={15} /> Chofer
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setModalidadEntrega('LOCAL');
                      setMostrarSelectorModalidad(false);
                    }}
                    style={{
                      padding: '0.55rem',
                      borderRadius: '8px',
                      cursor: 'pointer',
                      background: modalidadEntrega === 'LOCAL' ? 'rgba(142, 71, 133, 0.25)' : '#0f172a',
                      border: modalidadEntrega === 'LOCAL' ? '1.5px solid #c084fc' : '1px solid rgba(255,255,255,0.14)',
                      color: '#ffffff',
                      fontSize: '0.82rem',
                      fontWeight: '700',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: '0.35rem'
                    }}
                  >
                    <Store size={15} /> En depósito
                  </button>
                </div>
              )}
            </div>

            {/* Datos opcionales colapsados para no ensuciar la toma de fotos */}
            <div style={{ marginBottom: '1rem' }}>
              {!mostrarExtrasPaso4 ? (
                <button
                  type="button"
                  onClick={() => setMostrarExtrasPaso4(true)}
                  style={{
                    background: 'none',
                    border: 'none',
                    color: '#94a3b8',
                    fontSize: '0.8rem',
                    fontWeight: '700',
                    cursor: 'pointer',
                    padding: '0.25rem 0'
                  }}
                >
                  + Agregar quién lo armó o una nota (opcional)
                </button>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem', marginTop: '0.3rem' }}>
                  {typeof setNombreColaborador === 'function' && (
                    <input
                      id="input-nombre-encargado"
                      type="text"
                      placeholder="Quién armó el sobre (opcional)"
                      value={nombreColaborador || ''}
                      onChange={(e) => setNombreColaborador(e.target.value)}
                      style={{
                        width: '100%',
                        boxSizing: 'border-box',
                        height: '42px',
                        padding: '0 0.75rem',
                        borderRadius: '9px',
                        background: '#0f172a',
                        border: '1px solid rgba(255,255,255,0.16)',
                        color: '#ffffff',
                        fontSize: '0.88rem'
                      }}
                    />
                  )}
                  <input
                    type="text"
                    placeholder="Nota breve (opcional)"
                    value={observaciones || ''}
                    onChange={(e) => setObservaciones(e.target.value)}
                    style={{
                      width: '100%',
                      boxSizing: 'border-box',
                      height: '42px',
                      padding: '0 0.75rem',
                      borderRadius: '9px',
                      background: '#0f172a',
                      border: '1px solid rgba(255,255,255,0.16)',
                      color: '#ffffff',
                      fontSize: '0.88rem'
                    }}
                  />
                </div>
              )}
            </div>

            <button
              id="btn-declarar-sobre-listo"
              type="button"
              disabled={subiendo || !fotoFrente || !fotoDorso}
              onClick={handleSubmitFinal}
              style={{
                width: '100%',
                minHeight: '56px',
                background: (!subiendo && fotoFrente && fotoDorso) ? '#16a34a' : 'rgba(255,255,255,0.08)',
                color: (!subiendo && fotoFrente && fotoDorso) ? '#ffffff' : '#64748b',
                border: 'none',
                borderRadius: '12px',
                fontWeight: '900',
                fontSize: '1.05rem',
                cursor: (!subiendo && fotoFrente && fotoDorso) ? 'pointer' : 'not-allowed',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: '0.5rem',
                boxShadow: (!subiendo && fotoFrente && fotoDorso) ? '0 6px 18px rgba(22, 163, 74, 0.38)' : 'none'
              }}
            >
              {subiendo ? (
                <>
                  <Loader2 size={18} className="spinner" /> Registrando sobre...
                </>
              ) : (
                <>
                  <CheckCircle2 size={19} /> Confirmar Sobre Listo
                </>
              )}
            </button>
          </div>
        )}
      </div>

      {/* =================================================================== */}
      {/* MODAL DE AYUDA BAJO DEMANDA ("¿CÓMO SE ARMA EL SOBRE?") */}
      {/* =================================================================== */}
      {mostrarAyuda && (
        <div
          onClick={() => setMostrarAyuda(false)}
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 9999,
            background: 'rgba(2, 6, 23, 0.78)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '1rem'
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              background: '#1e293b',
              border: '1px solid rgba(255,255,255,0.16)',
              borderRadius: '16px',
              maxWidth: '480px',
              width: '100%',
              maxHeight: '86vh',
              overflowY: 'auto',
              padding: '1.25rem',
              color: '#ffffff',
              boxShadow: '0 16px 40px rgba(0,0,0,0.6)'
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.9rem' }}>
              <h3 style={{ fontSize: '1.1rem', fontWeight: '800', margin: 0 }}>
                ¿Cómo se arma el sobre?
              </h3>
              <button
                type="button"
                onClick={() => setMostrarAyuda(false)}
                style={{
                  background: 'rgba(255,255,255,0.08)',
                  border: 'none',
                  color: '#ffffff',
                  width: '34px',
                  height: '34px',
                  borderRadius: '8px',
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center'
                }}
              >
                <X size={18} />
              </button>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.7rem', fontSize: '0.88rem', color: '#cbd5e1', lineHeight: 1.48 }}>
              <div style={{ background: '#0f172a', borderRadius: '10px', padding: '0.8rem' }}>
                <div style={{ fontWeight: '800', color: '#ffffff', marginBottom: '0.35rem' }}>Los 4 pasos</div>
                <div><strong>1. Monto o delegar:</strong> Indicás cuánto efectivo vas a entregar, o se lo reenviás por WhatsApp a quien arma la caja (con monto fijo o abierto).</div>
                <div style={{ marginTop: '0.35rem' }}><strong>2. Conteo:</strong> Sumás los billetes por denominación hasta que arriba figure <strong style={{ color: '#4ade80' }}>✓ Exacto</strong>.</div>
                <div style={{ marginTop: '0.35rem' }}><strong>3. Cerrado y rótulo:</strong> Guardás el dinero en un sobre o paquete, sellás las solapas con cinta adhesiva firme y escribís con fibrón el código <strong>{codigoSobre}</strong> y el nombre de tu comercio.</div>
                <div style={{ marginTop: '0.35rem' }}><strong>4. Dos fotos:</strong> Sacás una foto del frente con el código y otra del dorso con la cinta, y confirmás.</div>
              </div>

              <div style={{ background: '#0f172a', borderRadius: '10px', padding: '0.8rem' }}>
                <div style={{ fontWeight: '800', color: '#ffffff', marginBottom: '0.35rem' }}>Importante</div>
                <div>• <strong>Sin avisos manuales:</strong> al confirmar, el sobre ya queda visible para el chofer en su hoja de ruta y para administración.</div>
                <div style={{ marginTop: '0.3rem' }}>• <strong>Seguridad de retiro:</strong> los choferes solo retiran sobres cerrados con cinta y registrados con sus 2 fotos, enviándote confirmación automática por WhatsApp al levantarlo.</div>
                <div style={{ marginTop: '0.3rem' }}>• <strong>Acreditación:</strong> cuando el sobre cerrado llega a LAMDA y se realiza el arqueo, se acredita en tu cuenta corriente.</div>
              </div>

              <a
                href={`${API_BASE_URL}/api/logistica/pagos-efectivo/instructivo-pdf`}
                target="_blank"
                rel="noreferrer"
                style={{
                  color: '#e879f9',
                  fontSize: '0.84rem',
                  fontWeight: '700',
                  textDecoration: 'none',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '0.35rem',
                  marginTop: '0.15rem'
                }}
              >
                <FileText size={15} /> Ver guía imprimible (PDF)
              </a>
            </div>

            <button
              type="button"
              onClick={() => setMostrarAyuda(false)}
              style={{
                width: '100%',
                minHeight: '46px',
                marginTop: '1rem',
                background: '#8e4785',
                color: '#ffffff',
                border: 'none',
                borderRadius: '10px',
                fontWeight: '800',
                fontSize: '0.94rem',
                cursor: 'pointer'
              }}
            >
              Entendido
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
