import React, { useState, useEffect } from 'react';
import { User, Key, ArrowLeft, Loader2, Lock, Eye, EyeOff, Mail, MessageSquare, ShieldCheck } from 'lucide-react';
import Swal from 'sweetalert2';
import { supabase, isSupabaseOfflineLab } from '../supabaseClient';
import { API_BASE_URL } from '../utils/portalConfig';

export default function ActivarCuenta({ onNavigate }) {
  // Step 1: Identificación y canal, Step 2: OTP 4 dígitos (validado server-side), Step 3: Nueva Clave
  const [step, setStep] = useState(1);
  const [identifier, setIdentifier] = useState('');
  const [channel, setChannel] = useState('whatsapp'); // 'whatsapp' | 'email'
  const [contactos, setContactos] = useState([]);
  const [contactoId, setContactoId] = useState('');
  const [clienteInfo, setClienteInfo] = useState(null); // { cliente_id, nombre_empresa, destino_mascara, email_mascara }
  const [resetToken, setResetToken] = useState('');

  const [otp, setOtp] = useState('');
  const [loading, setLoading] = useState(false);

  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [timeLeft, setTimeLeft] = useState(300);
  const [timerActive, setTimerActive] = useState(false);

  useEffect(() => {
    const prefilled = localStorage.getItem('prefilled_identifier');
    if (prefilled) {
      localStorage.removeItem('prefilled_identifier');
      setIdentifier(prefilled);
    }
  }, []);

  useEffect(() => {
    if (!timerActive || timeLeft <= 0) {
      if (timeLeft === 0) setTimerActive(false);
      return;
    }
    const interval = setInterval(() => {
      setTimeLeft((prev) => Math.max(0, prev - 1));
    }, 1000);
    return () => clearInterval(interval);
  }, [timerActive, timeLeft]);

  const formatTime = (seconds) => {
    const mins = Math.floor(seconds / 60);
    const secs = seconds % 60;
    return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  };

  // PASO 1: Solicitar código OTP de 4 dígitos por backend HTTPS seguro (scrypt + rate limit)
  const handleRequestOtp = async (e, overrideContactoId = '') => {
    if (e && e.preventDefault) e.preventDefault();
    const clean = String(identifier || '').trim();
    if (!clean) {
      Swal.fire({
        title: 'Dato requerido',
        text: 'Ingresá tu WhatsApp, Nº de cliente, CUIT o correo electrónico.',
        icon: 'warning',
        confirmButtonColor: 'var(--accent)',
        background: 'hsl(222, 47%, 11%)',
        color: 'var(--text-primary)',
      });
      return;
    }

    setLoading(true);
    try {
      const resp = await fetch(`${API_BASE_URL}/api/b2b/recuperar-clave/solicitar`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          identificador: clean,
          canal: channel,
          contacto_id: overrideContactoId || contactoId || undefined
        })
      });
      const json = await resp.json().catch(() => ({}));

      if (resp.status === 409 && json.code === 'PROSPECTO_PENDIENTE') {
        await Swal.fire({
          title: 'Solicitud en revisión',
          text: json.message || 'Tu solicitud de alta fue recibida y está en revisión. Te avisaremos por WhatsApp en cuanto habilitemos tu cuenta.',
          icon: 'info',
          confirmButtonText: 'Entendido',
          confirmButtonColor: 'var(--accent)',
          background: 'hsl(222, 47%, 11%)',
          color: 'var(--text-primary)',
        });
        return;
      }

      if (!resp.ok || !json.success) {
        throw new Error(json.message || 'No pudimos enviar el código de verificación.');
      }

      if (json.requiere_seleccion_empresa && Array.isArray(json.empresas)) {
        setClienteInfo({ empresas: json.empresas });
        return;
      }

      if (json.requiere_seleccion_contacto && Array.isArray(json.contactos)) {
        setClienteInfo({
          cliente_id: json.cliente_id,
          nombre_empresa: json.nombre_empresa,
          email_mascara: json.email_mascara || ''
        });
        setContactos(json.contactos);
        return;
      }

      setClienteInfo({
        cliente_id: json.cliente_id,
        nombre_empresa: json.nombre_empresa,
        destino_mascara: json.destino_mascara || '',
        canal: json.canal || channel
      });
      setContactoId(json.contacto_id || overrideContactoId || '');
      setContactos([]);
      setOtp('');
      setStep(2);
      setTimeLeft(json.expires_in_seconds || 300);
      setTimerActive(true);

      await Swal.fire({
        title: 'Código enviado',
        html: json.canal === 'email'
          ? `Enviamos un código de 4 dígitos a tu correo <b>${json.destino_mascara || 'registrado'}</b>.`
          : `Enviamos un código de 4 dígitos a tu WhatsApp <b>${json.destino_mascara || 'registrado'}</b>.`,
        icon: 'success',
        timer: 2200,
        showConfirmButton: false,
        background: 'hsl(222, 47%, 11%)',
        color: 'var(--text-primary)',
      });
    } catch (err) {
      Swal.fire({
        title: 'No se pudo enviar el código',
        text: err.message,
        icon: 'error',
        confirmButtonColor: 'var(--accent)',
        background: 'hsl(222, 47%, 11%)',
        color: 'var(--text-primary)',
      });
    } finally {
      setLoading(false);
    }
  };

  // PASO 2: Verificar OTP server-side y obtener reset_token efímero de un solo uso
  const handleVerifyOtp = async (e) => {
    e.preventDefault();
    const cleanOtp = String(otp || '').replace(/\D/g, '').trim();
    if (!/^\d{4}$/.test(cleanOtp)) {
      Swal.fire({
        title: 'Código de 4 dígitos',
        text: 'Ingresá los 4 números que recibiste.',
        icon: 'warning',
        confirmButtonColor: 'var(--accent)',
        background: 'hsl(222, 47%, 11%)',
        color: 'var(--text-primary)',
      });
      return;
    }

    setLoading(true);
    try {
      const resp = await fetch(`${API_BASE_URL}/api/b2b/recuperar-clave/verificar`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          cliente_id: clienteInfo?.cliente_id || undefined,
          identificador: identifier.trim(),
          codigo: cleanOtp
        })
      });
      const json = await resp.json().catch(() => ({}));
      if (!resp.ok || !json.success || !json.reset_token) {
        throw new Error(json.message || 'El código ingresado es incorrecto o venció.');
      }

      setResetToken(json.reset_token);
      setTimerActive(false);
      setStep(3);
    } catch (err) {
      Swal.fire({
        title: 'Código inválido',
        text: err.message,
        icon: 'error',
        confirmButtonColor: 'var(--accent)',
        background: 'hsl(222, 47%, 11%)',
        color: 'var(--text-primary)',
      });
    } finally {
      setLoading(false);
    }
  };

  // PASO 3: Consumir reset_token atómicamente y actualizar contraseña en servidor
  const handleSaveNewPassword = async (e) => {
    e.preventDefault();
    if (!newPassword || newPassword.length < 6) {
      Swal.fire({
        title: 'Contraseña muy corta',
        text: 'La nueva contraseña debe tener al menos 6 caracteres.',
        icon: 'warning',
        confirmButtonColor: 'var(--accent)',
        background: 'hsl(222, 47%, 11%)',
        color: 'var(--text-primary)',
      });
      return;
    }
    if (newPassword !== confirmPassword) {
      Swal.fire({
        title: 'Las claves no coinciden',
        text: 'La contraseña y su confirmación deben ser idénticas.',
        icon: 'warning',
        confirmButtonColor: 'var(--accent)',
        background: 'hsl(222, 47%, 11%)',
        color: 'var(--text-primary)',
      });
      return;
    }

    setLoading(true);
    try {
      const resp = await fetch(`${API_BASE_URL}/api/b2b/recuperar-clave/confirmar`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          reset_token: resetToken,
          password: newPassword
        })
      });
      const json = await resp.json().catch(() => ({}));
      if (!resp.ok || !json.success) {
        throw new Error(json.message || 'No pudimos actualizar tu contraseña.');
      }

      if (!json.modo_laboratorio && !isSupabaseOfflineLab) {
        if (json.token_hash) {
          await supabase.auth.verifyOtp({
            token_hash: json.token_hash,
            type: json.verification_type || 'magiclink'
          }).catch(() => {});
        } else if (json.email_login) {
          await supabase.auth.signInWithPassword({
            email: json.email_login,
            password: newPassword
          }).catch(() => {});
        }
      }

      await Swal.fire({
        title: 'Contraseña actualizada',
        text: json.modo_laboratorio
          ? 'Cambio de clave verificado correctamente en Modo Laboratorio.'
          : 'Tu nueva contraseña se guardó correctamente.',
        icon: 'success',
        confirmButtonText: 'Ir al Portal',
        confirmButtonColor: 'var(--accent)',
        background: 'hsl(222, 47%, 11%)',
        color: 'var(--text-primary)',
      });
      onNavigate('/');
    } catch (err) {
      Swal.fire({
        title: 'Error de actualización',
        text: err.message,
        icon: 'error',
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
      <div className="login-card" style={{ maxWidth: '450px' }}>
        <button
          type="button"
          onClick={() => {
            if (step > 1) setStep(step - 1);
            else onNavigate('#/');
          }}
          style={{
            background: 'none',
            border: 'none',
            color: 'var(--text-secondary)',
            display: 'flex',
            alignItems: 'center',
            gap: '0.5rem',
            fontSize: '0.875rem',
            cursor: 'pointer',
            marginBottom: '1.25rem',
            padding: 0
          }}
        >
          <ArrowLeft size={16} />
          <span>{step === 1 ? 'Volver al inicio' : 'Paso anterior'}</span>
        </button>

        {/* Recomendación principal: acceso sin clave por WhatsApp */}
        {step === 1 && (
          <div
            style={{
              background: 'rgba(37, 211, 102, 0.08)',
              border: '1px solid rgba(37, 211, 102, 0.28)',
              borderRadius: '10px',
              padding: '0.75rem 0.9rem',
              marginBottom: '1.15rem',
              fontSize: '0.79rem',
              color: '#bbf7d0',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '0.6rem',
              flexWrap: 'wrap'
            }}
          >
            <span>¿Solo querés entrar? No necesitás contraseña.</span>
            <button
              type="button"
              onClick={() => onNavigate('#/')}
              style={{
                background: 'none',
                border: 'none',
                color: '#4ade80',
                fontWeight: 700,
                cursor: 'pointer',
                fontSize: '0.79rem',
                padding: 0,
                textDecoration: 'underline'
              }}
            >
              Entrar por WhatsApp
            </button>
          </div>
        )}

        <div className="login-header" style={{ marginBottom: '1.5rem', textAlign: 'center' }}>
          <h2 style={{ fontSize: '1.4rem', fontWeight: '700', color: 'var(--text-primary)', marginBottom: '0.35rem' }}>
            {step === 1 && 'Recuperar Contraseña'}
            {step === 2 && 'Ingresar Código de 4 Dígitos'}
            {step === 3 && 'Establecer Nueva Contraseña'}
          </h2>
          <p style={{ fontSize: '0.84rem', color: 'var(--text-secondary)', margin: 0 }}>
            {step === 1 && 'Ingresá tu WhatsApp, Nº de cliente, CUIT o correo registrado.'}
            {step === 2 && `Enviamos el código a ${clienteInfo?.destino_mascara || 'tu contacto registrado'}.`}
            {step === 3 && 'Creá una nueva contraseña personal (mínimo 6 caracteres).'}
          </p>
        </div>

        {/* PASO 1 */}
        {step === 1 && (
          <form onSubmit={handleRequestOtp} style={{ display: 'flex', flexDirection: 'column', gap: '1.1rem' }}>
            <div className="form-group" style={{ marginBottom: 0 }}>
              <label className="form-label" htmlFor="identifier">WhatsApp, Nº de Cliente, CUIT o Correo</label>
              <div className="input-wrapper">
                <User className="input-icon" size={18} />
                <input
                  id="identifier"
                  type="text"
                  required
                  disabled={loading}
                  className="form-input"
                  placeholder="Ej: 221 555-1234, 636, CB-0028 o CUIT"
                  value={identifier}
                  onChange={(e) => {
                    setIdentifier(e.target.value);
                    setContactos([]);
                    setContactoId('');
                  }}
                />
              </div>
            </div>

            <div className="form-group" style={{ marginBottom: 0, background: 'rgba(255,255,255,0.03)', border: '1px solid var(--border-glass)', borderRadius: '8px', padding: '12px' }}>
              <label className="form-label" style={{ fontSize: '0.82rem', marginBottom: '0.5rem' }}>
                ¿Dónde querés recibir el código de 4 dígitos?
              </label>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: '10px', fontSize: '0.82rem', cursor: 'pointer', color: 'var(--text-primary)' }}>
                  <input type="radio" name="channel" value="whatsapp" checked={channel === 'whatsapp'} onChange={() => setChannel('whatsapp')} />
                  <MessageSquare size={16} style={{ color: '#25D366' }} />
                  <span>WhatsApp registrado</span>
                </label>
                <label style={{ display: 'flex', alignItems: 'center', gap: '10px', fontSize: '0.82rem', cursor: 'pointer', color: 'var(--text-primary)' }}>
                  <input type="radio" name="channel" value="email" checked={channel === 'email'} onChange={() => setChannel('email')} />
                  <Mail size={16} style={{ color: '#3b82f6' }} />
                  <span>Correo electrónico registrado</span>
                </label>
              </div>
            </div>

            {contactos.length > 0 && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                <span style={{ fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
                  Elegí a qué contacto de <strong>{clienteInfo?.nombre_empresa}</strong> enviar el código:
                </span>
                {contactos.map((c) => (
                  <button
                    key={c.contacto_id}
                    type="button"
                    disabled={loading}
                    onClick={() => handleRequestOtp(null, c.contacto_id)}
                    style={{
                      textAlign: 'left',
                      background: 'rgba(255,255,255,0.04)',
                      border: '1px solid var(--border-glass)',
                      borderRadius: '10px',
                      padding: '0.65rem 0.85rem',
                      color: 'var(--text-primary)',
                      cursor: 'pointer',
                      fontSize: '0.83rem'
                    }}
                  >
                    <strong>{c.nombre}</strong> {c.cargo ? `· ${c.cargo}` : ''} ({c.mascara})
                  </button>
                ))}
              </div>
            )}

            <button
              type="submit"
              className="btn-primary"
              disabled={loading || !identifier.trim()}
              style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '0.5rem' }}
            >
              {loading ? (
                <>
                  <Loader2 className="spinner" style={{ width: '18px', height: '18px' }} />
                  <span>Enviando código...</span>
                </>
              ) : (
                <span>Enviar código de 4 dígitos</span>
              )}
            </button>
          </form>
        )}

        {/* PASO 2 */}
        {step === 2 && (
          <form onSubmit={handleVerifyOtp} style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
            <div className="form-group">
              <label className="form-label" htmlFor="otp" style={{ textAlign: 'center', display: 'block' }}>
                Código de 4 cifras
              </label>
              <div className="input-wrapper">
                <Key className="input-icon" size={18} />
                <input
                  id="otp"
                  type="text"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={4}
                  required
                  autoFocus
                  disabled={loading}
                  className="form-input"
                  placeholder="••••"
                  style={{ letterSpacing: '0.5em', fontSize: '1.5rem', textAlign: 'center', fontWeight: '900', color: 'var(--accent)' }}
                  value={otp}
                  onChange={(e) => setOtp(e.target.value.replace(/\D/g, '').slice(0, 4))}
                />
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: '0.6rem', fontSize: '0.78rem' }}>
                <span style={{ color: 'var(--text-secondary)' }}>Vence en:</span>
                <span style={{ color: timeLeft < 60 ? '#ef4444' : 'var(--accent)', fontWeight: '700' }}>
                  {formatTime(timeLeft)}
                </span>
              </div>
            </div>

            <button
              type="submit"
              className="btn-primary"
              disabled={loading || otp.length !== 4}
              style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '0.5rem' }}
            >
              {loading ? (
                <>
                  <Loader2 className="spinner" style={{ width: '18px', height: '18px' }} />
                  <span>Verificando...</span>
                </>
              ) : (
                <span>Confirmar código</span>
              )}
            </button>
          </form>
        )}

        {/* PASO 3 */}
        {step === 3 && (
          <form onSubmit={handleSaveNewPassword} style={{ display: 'flex', flexDirection: 'column', gap: '1.15rem' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', justifyContent: 'center', fontSize: '0.8rem', color: '#34d399' }}>
              <ShieldCheck size={16} />
              <span>Identidad verificada · {clienteInfo?.nombre_empresa || clienteInfo?.cliente_id}</span>
            </div>

            <div className="form-group">
              <label className="form-label" htmlFor="newPassword">Nueva Contraseña</label>
              <div className="input-wrapper" style={{ position: 'relative' }}>
                <Lock className="input-icon" size={18} />
                <input
                  id="newPassword"
                  type={showPassword ? 'text' : 'password'}
                  required
                  disabled={loading}
                  className="form-input"
                  placeholder="Mínimo 6 caracteres"
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  style={{ paddingRight: '2.5rem' }}
                />
                <button
                  type="button"
                  onClick={() => setShowPassword(!showPassword)}
                  style={{ position: 'absolute', right: '10px', top: '50%', transform: 'translateY(-50%)', background: 'none', border: 'none', color: 'var(--text-secondary)', cursor: 'pointer', display: 'flex' }}
                >
                  {showPassword ? <EyeOff size={18} /> : <Eye size={18} />}
                </button>
              </div>
            </div>

            <div className="form-group">
              <label className="form-label" htmlFor="confirmPassword">Confirmar Nueva Contraseña</label>
              <div className="input-wrapper" style={{ position: 'relative' }}>
                <Lock className="input-icon" size={18} />
                <input
                  id="confirmPassword"
                  type={showPassword ? 'text' : 'password'}
                  required
                  disabled={loading}
                  className="form-input"
                  placeholder="Repetí tu nueva contraseña"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  style={{ paddingRight: '2.5rem' }}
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
                  <Loader2 className="spinner" style={{ width: '18px', height: '18px' }} />
                  <span>Guardando...</span>
                </>
              ) : (
                <span>Guardar contraseña e ingresar</span>
              )}
            </button>
          </form>
        )}
      </div>
    </div>
  );
}
