import React, { useState, useEffect } from 'react';
import {
  Mail,
  Lock,
  Loader2,
  MessageSquare,
  Smartphone,
  ArrowLeft,
  ChevronDown,
  ChevronUp,
  RefreshCw,
  CheckCircle2
} from 'lucide-react';
import Swal from 'sweetalert2';
import { supabase } from '../supabaseClient';
import { encontrarClienteB2BAsync, buscarInvitacionActivaCloud } from '../utils/clientesB2B';
import { API_BASE_URL, esEmailSintetico } from '../utils/portalConfig';

export default function Login({ onNavigate, onLabLogin }) {
  // Flujo principal: Acceso sin contraseña por WhatsApp (multi-contacto)
  const [waStep, setWaStep] = useState('IDENTIFICAR'); // IDENTIFICAR | ELEGIR_EMPRESA | ELEGIR_CONTACTO | VERIFICAR_CODIGO
  const [waIdentificador, setWaIdentificador] = useState('');
  const [waLoading, setWaLoading] = useState(false);
  const [waError, setWaError] = useState('');
  const [waNotice, setWaNotice] = useState(null);
  const [waClienteInfo, setWaClienteInfo] = useState({ cliente_id: '', nombre_empresa: '' });
  const [waEmpresas, setWaEmpresas] = useState([]);
  const [waContactos, setWaContactos] = useState([]);
  const [waContactoSeleccionado, setWaContactoSeleccionado] = useState(null);
  const [waCodigo, setWaCodigo] = useState('');
  const [waCooldown, setWaCooldown] = useState(0);

  // Flujo secundario (acordeón clásico con usuario y contraseña)
  const [showPasswordLogin, setShowPasswordLogin] = useState(false);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    try {
      const noticeRaw = sessionStorage.getItem('b2b_login_notice');
      if (noticeRaw) {
        const parsedNotice = JSON.parse(noticeRaw);
        setWaNotice(parsedNotice);
        if (parsedNotice?.cliente_id) {
          setWaIdentificador(parsedNotice.cliente_id);
        }
        sessionStorage.removeItem('b2b_login_notice');
      }
    } catch {}

    const prefilledId = localStorage.getItem('prefilled_identifier');
    if (prefilledId) {
      setWaIdentificador((prev) => prev || prefilledId);
      setEmail((prev) => prev || (!esEmailSintetico(prefilledId) ? prefilledId : ''));
      localStorage.removeItem('prefilled_identifier');
    }

    const prefilledEmail = localStorage.getItem('prefilled_email');
    if (prefilledEmail) {
      if (!esEmailSintetico(prefilledEmail)) {
        setEmail(prefilledEmail);
      }
      localStorage.removeItem('prefilled_email');
    }
  }, []);

  useEffect(() => {
    if (waCooldown <= 0) return;
    const t = setTimeout(() => setWaCooldown((s) => Math.max(0, s - 1)), 1000);
    return () => clearTimeout(t);
  }, [waCooldown]);

  const solicitarAccesoWhatsapp = async ({
    identificadorOverride = null,
    contactoId = '',
    clienteId = ''
  } = {}) => {
    const targetIdent = String(identificadorOverride !== null ? identificadorOverride : waIdentificador).trim();
    if (!targetIdent && !clienteId) {
      setWaError('Ingresá tu número de WhatsApp, Nº de cliente o CUIT.');
      return;
    }

    setWaLoading(true);
    setWaError('');
    try {
      const res = await fetch(`${API_BASE_URL}/api/b2b/auth-whatsapp/solicitar`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          identificador: targetIdent,
          contacto_id: contactoId || undefined,
          cliente_id: clienteId || undefined
        })
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json.message || 'No pudimos enviar el acceso por WhatsApp.');
      }

      if (json.requiere_seleccion_empresa && Array.isArray(json.empresas)) {
        setWaEmpresas(json.empresas);
        setWaStep('ELEGIR_EMPRESA');
        return;
      }

      if (json.requiere_seleccion_contacto && Array.isArray(json.contactos)) {
        setWaClienteInfo({
          cliente_id: json.cliente_id || '',
          nombre_empresa: json.nombre_empresa || ''
        });
        setWaContactos(json.contactos);
        setWaStep('ELEGIR_CONTACTO');
        return;
      }

      if (json.enviado) {
        setWaClienteInfo({
          cliente_id: json.cliente_id || clienteId || '',
          nombre_empresa: json.nombre_empresa || ''
        });
        setWaContactoSeleccionado({
          contacto_id: json.contacto_id || contactoId || '',
          nombre: json.contacto_nombre || 'tu celular',
          mascara: json.telefono_mascara || ''
        });
        setWaCodigo('');
        setWaCooldown(30);
        setWaStep('VERIFICAR_CODIGO');
      }
    } catch (err) {
      setWaError(err.message || 'No se pudo procesar tu solicitud.');
    } finally {
      setWaLoading(false);
    }
  };

  const handleWaSubmitIdentificador = async (e) => {
    e.preventDefault();
    await solicitarAccesoWhatsapp();
  };

  const handleWaVerificarCodigo = async (e) => {
    e.preventDefault();
    const cleanCode = String(waCodigo || '').replace(/\D/g, '').trim();
    if (!/^\d{4}$/.test(cleanCode)) {
      setWaError('Ingresá los 4 números del código que recibiste por WhatsApp.');
      return;
    }

    setWaLoading(true);
    setWaError('');
    try {
      const res = await fetch(`${API_BASE_URL}/api/b2b/auth-whatsapp/verificar`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          cliente_id: waClienteInfo.cliente_id || undefined,
          contacto_id: waContactoSeleccionado?.contacto_id || undefined,
          identificador: waIdentificador.trim() || undefined,
          codigo: cleanCode
        })
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json.message || 'Código incorrecto o vencido.');
      }

      if (json.token_hash) {
        const { error: verifyErr } = await supabase.auth.verifyOtp({
          token_hash: json.token_hash,
          type: json.verification_type || 'magiclink'
        });
        if (verifyErr) {
          throw new Error(verifyErr.message || 'No se pudo completar el inicio de sesión.');
        }
      } else if (json.modo_laboratorio && json.perfil_lab && onLabLogin) {
        onLabLogin(json.perfil_lab);
      } else {
        throw new Error('Respuesta de autenticación incompleta.');
      }

      Swal.fire({
        title: `¡Bienvenido${json.nombre_empresa ? `, ${json.nombre_empresa}` : ''}!`,
        text: 'Ingreso exitoso.',
        icon: 'success',
        toast: true,
        position: 'top-end',
        showConfirmButton: false,
        timer: 2500,
        background: 'hsl(222, 47%, 11%)',
        color: 'var(--text-primary)',
        iconColor: 'var(--success)'
      });
    } catch (err) {
      setWaError(err.message || 'No pudimos verificar el código.');
    } finally {
      setWaLoading(false);
    }
  };

  // --- Flujo clásico con usuario y contraseña ---
  const resolveEmailFromIdentifier = async (rawInput) => {
    if (!rawInput) return '';
    const clean = rawInput.trim();
    if (clean.includes('@')) return clean.toLowerCase();

    const found = await encontrarClienteB2BAsync(clean, supabase);
    if (found) {
      try {
        const { data: prof } = await supabase
          .from('clientes_b2b_perfiles')
          .select('email')
          .eq('cliente_id', found.bunker_id)
          .maybeSingle();

        if (prof && prof.email) {
          return prof.email.toLowerCase();
        }
      } catch (e) {}

      if (found.email) {
        return found.email.toLowerCase();
      }
      return `${found.bunker_id.toLowerCase()}@lamdaclientes.com`;
    }

    try {
      const { data } = await supabase
        .from('clientes_b2b_perfiles')
        .select('email')
        .or(`email.ilike.%${clean}%,cliente_id.ilike.%${clean}%`)
        .maybeSingle();

      if (data && data.email) return data.email.toLowerCase();
    } catch (e) {}

    if (/^\d+$/.test(clean)) {
      return `cb-${clean.padStart(4, '0')}@lamdaclientes.com`;
    }
    if (/^cb-\d+/i.test(clean)) {
      return `${clean.toLowerCase()}@lamdaclientes.com`;
    }

    return clean;
  };

  const handleLogin = async (e) => {
    e.preventDefault();
    if (!email || !password) return;

    setLoading(true);
    try {
      const cleanUser = email.trim();
      const cleanPass = password.trim();

      if (/^[0-9a-f]{6}$/i.test(cleanUser) || /^[0-9a-f]{6}$/i.test(cleanPass)) {
        const codeCandidate = /^[0-9a-f]{6}$/i.test(cleanUser) ? cleanUser : cleanPass;
        const inv = await buscarInvitacionActivaCloud(codeCandidate, supabase);
        if (inv && !inv.usado) {
          await Swal.fire({
            title: 'Invitación Detectada',
            text: `Bienvenido ${inv.cliente_nombre || inv.cliente_id}. Vamos a activar su contraseña por primera vez.`,
            icon: 'info',
            confirmButtonText: 'Activar mi Cuenta',
            confirmButtonColor: 'var(--accent)',
            background: 'hsl(222, 47%, 11%)',
            color: 'var(--text-primary)',
          });
          onNavigate(`#/onboarding?token=${inv.token}`);
          return;
        }
      }

      const targetEmail = await resolveEmailFromIdentifier(cleanUser);

      const { error } = await supabase.auth.signInWithPassword({
        email: targetEmail,
        password: password,
      });

      if (error) {
        const foundClient = await encontrarClienteB2BAsync(cleanUser, supabase);
        if (foundClient) {
          const fallbackSynthetic = `${foundClient.bunker_id.toLowerCase()}@lamdaclientes.com`;
          if (fallbackSynthetic !== targetEmail) {
            const retry = await supabase.auth.signInWithPassword({
              email: fallbackSynthetic,
              password: password,
            });
            if (!retry.error && retry.data?.session) {
              Swal.fire({
                title: '¡Bienvenido!',
                text: 'Inicio de sesión exitoso.',
                icon: 'success',
                toast: true,
                position: 'top-end',
                showConfirmButton: false,
                timer: 2000,
                background: 'hsl(222, 47%, 11%)',
                color: 'var(--text-primary)',
                iconColor: 'var(--success)',
              });
              return;
            }
          }
        }
        throw error;
      }

      Swal.fire({
        title: '¡Bienvenido!',
        text: 'Inicio de sesión exitoso.',
        icon: 'success',
        toast: true,
        position: 'top-end',
        showConfirmButton: false,
        timer: 2000,
        background: 'hsl(222, 47%, 11%)',
        color: 'var(--text-primary)',
        iconColor: 'var(--success)',
      });
    } catch (err) {
      console.error('Error de autenticación:', err.message);
      Swal.fire({
        title: 'Error de Acceso',
        text: err.message === 'Invalid login credentials'
          ? 'Las credenciales proporcionadas no son válidas. Podés ingresar sin clave arriba con tu WhatsApp.'
          : err.message,
        icon: 'error',
        confirmButtonText: 'Entendido',
        confirmButtonColor: 'var(--accent)',
        background: 'hsl(222, 47%, 11%)',
        color: 'var(--text-primary)',
      });
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="login-wrapper">
      <div className="login-card">
        <div className="login-header" style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '0.5rem', marginBottom: '1.75rem' }}>
          <img src="/logo_LAMDA.png?v=4" alt="LAMDA Logo" style={{ maxHeight: '54px', maxWidth: '100%', width: 'auto', height: 'auto', objectFit: 'contain' }} />
          <span style={{ fontSize: '0.875rem', fontWeight: '600', color: 'var(--accent)', letterSpacing: '0.05em', marginTop: '-0.25rem', textTransform: 'lowercase' }}>portal clientes</span>
        </div>

        {waNotice && waNotice.mensaje && (
          <div
            data-testid="b2b-login-notice"
            style={{
              background: 'rgba(16, 185, 129, 0.12)',
              border: '1px solid rgba(16, 185, 129, 0.35)',
              borderRadius: '12px',
              padding: '0.85rem 1rem',
              marginBottom: '1.25rem',
              display: 'flex',
              alignItems: 'flex-start',
              gap: '0.6rem',
              color: '#a7f3d0',
              fontSize: '0.84rem',
              lineHeight: 1.4
            }}
          >
            <CheckCircle2 size={18} style={{ color: '#34d399', flexShrink: 0, marginTop: '2px' }} />
            <span>{waNotice.mensaje}</span>
          </div>
        )}

        {/* FLUJO PRINCIPAL: INGRESO RÁPIDO SIN CONTRASEÑA POR WHATSAPP */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', color: 'var(--text-primary)', fontWeight: 700, fontSize: '0.98rem' }}>
            <MessageSquare size={18} style={{ color: '#25D366' }} />
            <span>Ingresar con WhatsApp (sin contraseña)</span>
          </div>

          {waError && (
            <div
              data-testid="b2b-wa-error"
              style={{
                background: 'rgba(239, 68, 68, 0.12)',
                border: '1px solid rgba(239, 68, 68, 0.35)',
                borderRadius: '10px',
                padding: '0.7rem 0.9rem',
                color: '#fca5a5',
                fontSize: '0.82rem'
              }}
            >
              {waError}
            </div>
          )}

          {waStep === 'IDENTIFICAR' && (
            <form onSubmit={handleWaSubmitIdentificador} style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
              <div className="form-group">
                <label className="form-label" htmlFor="wa-identificador">
                  Tu WhatsApp, Nº de Cliente o CUIT
                </label>
                <div className="input-wrapper">
                  <Smartphone className="input-icon" size={18} />
                  <input
                    id="wa-identificador"
                    data-testid="wa-identificador-input"
                    type="text"
                    required
                    disabled={waLoading}
                    className="form-input"
                    placeholder="Ej: 221 585-7740, 636 o CUIT"
                    value={waIdentificador}
                    onChange={(e) => setWaIdentificador(e.target.value)}
                  />
                </div>
                <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)', marginTop: '0.35rem', display: 'block' }}>
                  Podés entrar desde la PC o tu celular usando cualquier número autorizado del local.
                </span>
              </div>

              <button
                type="submit"
                data-testid="wa-continuar-btn"
                className="btn-primary"
                disabled={waLoading}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: '0.5rem',
                  background: 'linear-gradient(135deg, #16a34a 0%, #15803d 100%)'
                }}
              >
                {waLoading ? (
                  <>
                    <Loader2 className="spinner" style={{ width: '18px', height: '18px' }} />
                    <span>Buscando cuenta...</span>
                  </>
                ) : (
                  <>
                    <MessageSquare size={17} />
                    <span>Enviar acceso por WhatsApp</span>
                  </>
                )}
              </button>
            </form>
          )}

          {waStep === 'ELEGIR_EMPRESA' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
              <p style={{ margin: 0, fontSize: '0.84rem', color: 'var(--text-secondary)' }}>
                Ese número está autorizado en más de una cuenta. Elegí con cuál querés ingresar:
              </p>
              {waEmpresas.map((emp) => (
                <button
                  key={`${emp.cliente_id}_${emp.contacto_id}`}
                  type="button"
                  disabled={waLoading}
                  onClick={() => solicitarAccesoWhatsapp({ clienteId: emp.cliente_id, contactoId: emp.contacto_id })}
                  style={{
                    padding: '0.85rem 1rem',
                    borderRadius: '12px',
                    border: '1px solid var(--border-glass)',
                    background: 'rgba(255, 255, 255, 0.04)',
                    color: 'var(--text-primary)',
                    textAlign: 'left',
                    cursor: 'pointer',
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center'
                  }}
                >
                  <span style={{ fontWeight: 700 }}>{emp.nombre_empresa}</span>
                  <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>{emp.cliente_id}</span>
                </button>
              ))}
              <button
                type="button"
                onClick={() => { setWaStep('IDENTIFICAR'); setWaError(''); }}
                style={{ background: 'none', border: 'none', color: 'var(--text-secondary)', cursor: 'pointer', fontSize: '0.82rem', display: 'inline-flex', alignItems: 'center', gap: '0.35rem', padding: '0.25rem 0' }}
              >
                <ArrowLeft size={14} /> Volver
              </button>
            </div>
          )}

          {waStep === 'ELEGIR_CONTACTO' && (
            <div data-testid="wa-contactos-selector" style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
              <p style={{ margin: 0, fontSize: '0.85rem', color: 'var(--text-secondary)', lineHeight: 1.4 }}>
                <strong style={{ color: 'var(--text-primary)' }}>{waClienteInfo.nombre_empresa}</strong> tiene varios contactos autorizados. ¿A qué WhatsApp enviamos el acceso?
              </p>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.55rem' }}>
                {waContactos.map((c) => (
                  <button
                    key={c.contacto_id}
                    type="button"
                    data-testid={`wa-contacto-${c.contacto_id}`}
                    disabled={waLoading}
                    onClick={() => solicitarAccesoWhatsapp({
                      clienteId: waClienteInfo.cliente_id,
                      contactoId: c.contacto_id
                    })}
                    style={{
                      padding: '0.85rem 1rem',
                      borderRadius: '12px',
                      border: '1px solid rgba(37, 211, 102, 0.35)',
                      background: 'rgba(37, 211, 102, 0.08)',
                      color: 'var(--text-primary)',
                      cursor: 'pointer',
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      textAlign: 'left'
                    }}
                  >
                    <div>
                      <div style={{ fontWeight: 700, fontSize: '0.92rem' }}>{c.nombre}</div>
                      {c.cargo && <div style={{ fontSize: '0.74rem', color: 'var(--text-muted)' }}>{c.cargo}</div>}
                    </div>
                    <span style={{ fontSize: '0.84rem', fontWeight: 700, color: '#4ade80', fontFamily: 'monospace' }}>
                      {c.mascara}
                    </span>
                  </button>
                ))}
              </div>
              <button
                type="button"
                onClick={() => { setWaStep('IDENTIFICAR'); setWaError(''); }}
                style={{ background: 'none', border: 'none', color: 'var(--text-secondary)', cursor: 'pointer', fontSize: '0.82rem', display: 'inline-flex', alignItems: 'center', gap: '0.35rem', padding: '0.25rem 0' }}
              >
                <ArrowLeft size={14} /> Cambiar cliente o número
              </button>
            </div>
          )}

          {waStep === 'VERIFICAR_CODIGO' && (
            <form onSubmit={handleWaVerificarCodigo} style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
              <div style={{
                background: 'rgba(37, 211, 102, 0.09)',
                border: '1px solid rgba(37, 211, 102, 0.28)',
                borderRadius: '12px',
                padding: '0.85rem 1rem',
                fontSize: '0.82rem',
                color: 'var(--text-secondary)',
                lineHeight: 1.45
              }}>
                Enviamos el acceso por WhatsApp a <strong style={{ color: 'var(--text-primary)' }}>{waContactoSeleccionado?.nombre}</strong> ({waContactoSeleccionado?.mascara}).
                <br />
                <span style={{ color: '#86efac' }}>En el celu tocá el link del mensaje, o en la PC ingresá el código de 4 números:</span>
              </div>

              <div className="form-group">
                <label className="form-label" htmlFor="wa-otp-codigo">Código de 4 dígitos</label>
                <input
                  id="wa-otp-codigo"
                  data-testid="wa-otp-input"
                  type="text"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={4}
                  autoFocus
                  required
                  disabled={waLoading}
                  className="form-input"
                  placeholder="• • • •"
                  value={waCodigo}
                  onChange={(e) => setWaCodigo(e.target.value.replace(/\D/g, '').slice(0, 4))}
                  style={{
                    textAlign: 'center',
                    fontSize: '1.6rem',
                    fontWeight: 800,
                    letterSpacing: '0.55rem',
                    paddingLeft: '1rem'
                  }}
                />
              </div>

              <button
                type="submit"
                data-testid="wa-verificar-btn"
                className="btn-primary"
                disabled={waLoading || waCodigo.length < 4}
                style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '0.5rem' }}
              >
                {waLoading ? (
                  <>
                    <Loader2 className="spinner" style={{ width: '18px', height: '18px' }} />
                    <span>Verificando...</span>
                  </>
                ) : (
                  <span>Ingresar ahora</span>
                )}
              </button>

              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
                <button
                  type="button"
                  onClick={() => { setWaStep('IDENTIFICAR'); setWaError(''); setWaCodigo(''); }}
                  style={{ background: 'none', border: 'none', color: 'var(--text-secondary)', cursor: 'pointer', fontSize: '0.8rem', display: 'inline-flex', alignItems: 'center', gap: '0.3rem', padding: 0 }}
                >
                  <ArrowLeft size={14} /> Cambiar número
                </button>
                <button
                  type="button"
                  disabled={waLoading || waCooldown > 0}
                  onClick={() => solicitarAccesoWhatsapp({
                    clienteId: waClienteInfo.cliente_id,
                    contactoId: waContactoSeleccionado?.contacto_id || ''
                  })}
                  style={{
                    background: 'none',
                    border: 'none',
                    color: waCooldown > 0 ? 'var(--text-muted)' : 'var(--accent)',
                    cursor: waCooldown > 0 ? 'not-allowed' : 'pointer',
                    fontSize: '0.8rem',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '0.3rem',
                    padding: 0
                  }}
                >
                  <RefreshCw size={13} />
                  <span>{waCooldown > 0 ? `Reenviar en ${waCooldown}s` : 'Reenviar código'}</span>
                </button>
              </div>
            </form>
          )}
        </div>

        {/* FLUJO SECUNDARIO DESPLEGABLE: INGRESO CLÁSICO CON CONTRASEÑA */}
        <div style={{ marginTop: '1.5rem', borderTop: '1px solid var(--border-glass)', paddingTop: '1.1rem' }}>
          <button
            type="button"
            onClick={() => setShowPasswordLogin(!showPasswordLogin)}
            style={{
              width: '100%',
              background: 'rgba(255, 255, 255, 0.03)',
              border: '1px solid var(--border-glass)',
              borderRadius: '10px',
              padding: '0.6rem 0.85rem',
              color: 'var(--text-secondary)',
              fontSize: '0.82rem',
              fontWeight: 600,
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between'
            }}
          >
            <span>Ingresar con usuario y contraseña</span>
            {showPasswordLogin ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
          </button>

          {showPasswordLogin && (
            <form onSubmit={handleLogin} style={{ display: 'flex', flexDirection: 'column', gap: '1.1rem', marginTop: '1.1rem' }}>
              <div className="form-group">
                <label className="form-label" htmlFor="email">Correo Electrónico, CUIT o Código de Cliente</label>
                <div className="input-wrapper">
                  <Mail className="input-icon" size={18} />
                  <input
                    id="email"
                    type="text"
                    required
                    disabled={loading}
                    className="form-input"
                    placeholder="Ej: 636, CB-0028, CUIT o correo"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                  />
                </div>
              </div>

              <div className="form-group">
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.25rem' }}>
                  <label className="form-label" htmlFor="password" style={{ marginBottom: 0 }}>Contraseña</label>
                  <a
                    href="#/activar"
                    onClick={(e) => {
                      e.preventDefault();
                      if (email.trim()) localStorage.setItem('prefilled_identifier', email.trim());
                      onNavigate('#/activar');
                    }}
                    style={{ fontSize: '0.75rem', color: 'var(--accent)', textDecoration: 'none', fontWeight: '500' }}
                  >
                    ¿Olvidó su contraseña?
                  </a>
                </div>
                <div className="input-wrapper">
                  <Lock className="input-icon" size={18} />
                  <input
                    id="password"
                    type="password"
                    required
                    disabled={loading}
                    className="form-input"
                    placeholder="••••••••"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                  />
                </div>
              </div>

              <button
                type="submit"
                className="btn-primary"
                disabled={loading}
                style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '0.5rem' }}
              >
                {loading ? (
                  <>
                    <Loader2 className="spinner" style={{ width: '18px', height: '18px', borderTopColor: 'var(--text-primary)' }} />
                    <span>Ingresando...</span>
                  </>
                ) : (
                  <span>Ingresar con clave</span>
                )}
              </button>

              <div style={{ textAlign: 'center', paddingTop: '0.25rem' }}>
                <a
                  href="#/onboarding"
                  onClick={(e) => {
                    e.preventDefault();
                    if (email.trim()) localStorage.setItem('prefilled_identifier', email.trim());
                    onNavigate('#/onboarding');
                  }}
                  style={{ fontSize: '0.82rem', color: 'var(--text-secondary)', textDecoration: 'none', fontWeight: '500' }}
                >
                  ¿Primera vez aquí? Activar mi cuenta B2B
                </a>
              </div>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
