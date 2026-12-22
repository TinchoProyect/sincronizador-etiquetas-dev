import React, { useState, useEffect } from 'react';
import { Mail, Lock, Loader2, ArrowLeft, User, Eye, EyeOff, ShieldCheck } from 'lucide-react';
import Swal from 'sweetalert2';
import { supabase, isSupabaseOfflineLab } from '../supabaseClient';
import { buscarInvitacionActivaCloud } from '../utils/clientesB2B';
import { API_BASE_URL, esEmailSintetico } from '../utils/portalConfig';

export default function Onboarding({ onNavigate }) {
  const [tokenInput, setTokenInput] = useState(''); // Código secreto de invitación (6 o 64 chars hex)
  const [token, setToken] = useState('');
  const [validating, setValidating] = useState(false);
  const [isValid, setIsValid] = useState(false);
  const [clientData, setClientData] = useState(null);
  const [step, setStep] = useState(1);

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [nombreContacto, setNombreContacto] = useState('');
  const [identidadConfirmada, setIdentidadConfirmada] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  // Leer token o código corto (?t=...) de la URL en el montaje
  useEffect(() => {
    let urlToken = null;
    const params = new URLSearchParams(window.location.search);
    urlToken = params.get('token');

    if (!urlToken && window.location.hash.includes('?')) {
      const hashQuery = window.location.hash.split('?')[1];
      const hashParams = new URLSearchParams(hashQuery);
      urlToken = hashParams.get('token') || hashParams.get('t');
    }

    if (!urlToken) {
      const shortT = params.get('t');
      if (shortT && /^[a-f0-9]{6,64}$/i.test(shortT.trim())) {
        urlToken = shortT.trim();
      }
    }

    if (urlToken) {
      const cleanToken = urlToken.trim();
      setTokenInput(cleanToken.substring(0, 6));
      validarTokenInvitacion(cleanToken);
    }
  }, []);

  const limpiarParametrosTokenDeUrl = () => {
    try {
      const sp = new URLSearchParams(window.location.search || '');
      sp.delete('t');
      sp.delete('token');
      const qs = sp.toString();
      window.history.replaceState({}, document.title, `${window.location.pathname || '/'}${qs ? `?${qs}` : ''}`);
    } catch {}
  };

  const consultarEstadoTokenSeguro = async (codigo) => {
    // 1. Endpoint backend seguro
    try {
      const controller = new AbortController();
      const tid = setTimeout(() => controller.abort(), 3500);
      const res = await fetch(`${API_BASE_URL}/api/b2b/invitacion-estado/${encodeURIComponent(codigo)}`, {
        cache: 'no-store',
        signal: controller.signal
      });
      clearTimeout(tid);
      if (res.ok) {
        const json = await res.json();
        if (json && json.estado) return json;
      }
    } catch {}

    // 2. Fallback RPC en Supabase Cloud (producción offline de backend local)
    try {
      const { data: rpcRows, error: rpcErr } = await supabase.rpc('obtener_estado_invitacion_b2b', {
        p_codigo: codigo
      });
      if (!rpcErr && Array.isArray(rpcRows) && rpcRows.length > 0) {
        return rpcRows[0];
      }
    } catch {}

    return null;
  };

  const redirigirALoginConAviso = (tipo, clienteId, nombreEmpresa, mensaje) => {
    limpiarParametrosTokenDeUrl();
    if (clienteId) {
      localStorage.setItem('prefilled_identifier', clienteId);
    }
    sessionStorage.setItem('b2b_login_notice', JSON.stringify({
      tipo,
      cliente_id: clienteId || '',
      nombre_empresa: nombreEmpresa || '',
      mensaje
    }));
    setValidating(false);
    onNavigate('#/');
  };

  const validarTokenInvitacion = async (tokenParaValidar) => {
    setValidating(true);
    try {
      const cleanInput = String(tokenParaValidar || '').trim();
      const lowerInput = cleanInput.toLowerCase();

      // Aviso calmo si el usuario ingresa una referencia de solicitud PROSP-XXX
      if (/^prosp[-_\s]?\d+$/i.test(cleanInput)) {
        setValidating(false);
        await Swal.fire({
          title: 'Solicitud en revisión',
          text: `${cleanInput.toUpperCase()} es tu número de trámite interno, no un código de activación. Te avisaremos por WhatsApp en cuanto habilitemos tu cuenta.`,
          icon: 'info',
          confirmButtonText: 'Volver al ingreso',
          confirmButtonColor: 'var(--accent)',
          background: 'hsl(222, 47%, 11%)',
          color: 'var(--text-primary)',
        });
        onNavigate('#/');
        return;
      }

      // Exigir estrictamente token secreto hexadecimal de 6 o 64 caracteres (jamás Nº cliente/CUIT/nombre)
      if (!(/^[a-f0-9]{6}$/.test(lowerInput) || /^[a-f0-9]{64}$/.test(lowerInput))) {
        setValidating(false);
        const resFormato = await Swal.fire({
          title: 'Ingresá con tu WhatsApp',
          text: 'Para activar una cuenta nueva necesitás el código de 6 letras/números enviado por WhatsApp o Email. Si ya sos cliente, entrá directo con tu celular.',
          icon: 'info',
          showCancelButton: true,
          confirmButtonText: 'Entrar con WhatsApp',
          cancelButtonText: 'Ingresar código',
          confirmButtonColor: 'var(--accent)',
          background: 'hsl(222, 47%, 11%)',
          color: 'var(--text-primary)',
        });
        if (resFormato.isConfirmed) {
          limpiarParametrosTokenDeUrl();
          onNavigate('#/');
        }
        return;
      }

      // 1. Validación autoritativa contra backend HTTPS seguro (GET /api/b2b/validar-token)
      let validatedData = null;
      let networkError = false;
      try {
        const controller = new AbortController();
        const tid = setTimeout(() => controller.abort(), 5000);
        const resVal = await fetch(`${API_BASE_URL}/api/b2b/validar-token?token=${encodeURIComponent(lowerInput)}`, {
          cache: 'no-store',
          signal: controller.signal
        });
        clearTimeout(tid);
        const jsonVal = await resVal.json().catch(() => ({}));

        if (resVal.status === 409 && jsonVal.code === 'ACCOUNT_ALREADY_ACTIVE') {
          redirigirALoginConAviso(
            'cuenta_activa',
            jsonVal.cliente_id || '',
            jsonVal.nombre_empresa || '',
            `¡Hola${jsonVal.nombre_empresa ? ` ${jsonVal.nombre_empresa}` : ''}! Tu cuenta ya está activa. Ingresá directo con tu WhatsApp.`
          );
          return;
        }
        if (resVal.ok && jsonVal.success && jsonVal.data) {
          validatedData = jsonVal.data;
        }
      } catch (_) {
        networkError = true;
      }

      // 2. Fallback de lectura si el backend HTTP tuvo un error de red transitorio (solo token hex válido)
      if (!validatedData && networkError && !isSupabaseOfflineLab) {
        const invCloud = await buscarInvitacionActivaCloud(lowerInput, supabase);
        if (invCloud) {
          let phoneMasked = '';
          let contactName = invCloud.email_portal_nombre || '';
          if (invCloud.email_portal_cargo && String(invCloud.email_portal_cargo).trim().startsWith('{')) {
            try {
              const meta = JSON.parse(invCloud.email_portal_cargo);
              phoneMasked = meta.phone_masked || '';
              if (!contactName && meta.contact_name) contactName = meta.contact_name;
            } catch {}
          }
          validatedData = {
            token: invCloud.token,
            cliente_id: invCloud.cliente_id,
            razon_social: invCloud.razon_social || invCloud.cliente_id,
            email_portal: esEmailSintetico(invCloud.email_portal) ? '' : (invCloud.email_portal || ''),
            email_portal_nombre: contactName,
            telefono_mascara: phoneMasked
          };
        }
      }

      if (!validatedData) {
        const estadoInfo = await consultarEstadoTokenSeguro(lowerInput);
        if (estadoInfo && (estadoInfo.estado === 'USADO' || estadoInfo.estado === 'EXPIRADO')) {
          const esUsado = estadoInfo.estado === 'USADO';
          redirigirALoginConAviso(
            esUsado ? 'cuenta_activa' : 'enlace_expirado',
            estadoInfo.cliente_id || '',
            estadoInfo.nombre_empresa || '',
            esUsado
              ? `¡Hola${estadoInfo.nombre_empresa ? ` ${estadoInfo.nombre_empresa}` : ''}! Tu cuenta ya está activa. Ingresá directo con tu WhatsApp en un toque.`
              : `Ese enlace venció${estadoInfo.nombre_empresa ? ` (${estadoInfo.nombre_empresa})` : ''}. Solicitá un acceso nuevo directo por WhatsApp aquí.`
          );
          return;
        }

        setValidating(false);
        const resNoEncontrado = await Swal.fire({
          title: 'Enlace no vigente',
          text: 'Este código ya fue utilizado o no se encuentra vigente. Podés ingresar directamente con tu número de WhatsApp.',
          icon: 'info',
          showCancelButton: true,
          confirmButtonText: 'Ingresar con WhatsApp',
          cancelButtonText: 'Probar otro código',
          confirmButtonColor: 'var(--accent)',
          background: 'hsl(222, 47%, 11%)',
          color: 'var(--text-primary)',
        });
        if (resNoEncontrado.isConfirmed) {
          limpiarParametrosTokenDeUrl();
          onNavigate('#/');
        }
        return;
      }

      setClientData(validatedData);
      setToken(validatedData.token || lowerInput);
      setEmail(validatedData.email_portal && !esEmailSintetico(validatedData.email_portal) ? validatedData.email_portal.trim() : '');

      const inferredName = String(validatedData.email_portal_nombre || '').trim();
      if (
        inferredName &&
        !inferredName.includes('@') &&
        !inferredName.toLowerCase().endsWith('.com') &&
        !inferredName.toLowerCase().endsWith('.com.ar') &&
        inferredName.toLowerCase() !== 'cliente b2b'
      ) {
        setNombreContacto(inferredName);
      } else {
        setNombreContacto('');
      }

      setIdentidadConfirmada(false);
      setIsValid(true);
      setStep(2);

    } catch (err) {
      console.error('Error validando token:', err.message);
      Swal.fire({
        title: 'Código Inválido',
        text: err.message,
        icon: 'error',
        confirmButtonText: 'Entendido',
        confirmButtonColor: 'var(--accent)',
        background: 'hsl(222, 47%, 11%)',
        color: 'var(--text-primary)',
      });
      setIsValid(false);
    } finally {
      setValidating(false);
    }
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    const cleanEmail = email.trim().toLowerCase();
    const cleanNombre = nombreContacto.trim();

    if (!cleanEmail || !password || !confirmPassword || !cleanNombre) {
      Swal.fire({
        title: 'Campos Incompletos',
        text: 'Por favor, ingrese su nombre, correo y contraseña.',
        icon: 'warning',
        confirmButtonText: 'Entendido',
        confirmButtonColor: 'var(--accent)',
        background: 'hsl(222, 47%, 11%)',
        color: 'var(--text-primary)',
      });
      return;
    }

    if (password !== confirmPassword) {
      Swal.fire({
        title: 'Claves Diferentes',
        text: 'La contraseña y su confirmación no coinciden.',
        icon: 'warning',
        confirmButtonText: 'Entendido',
        confirmButtonColor: 'var(--accent)',
        background: 'hsl(222, 47%, 11%)',
        color: 'var(--text-primary)',
      });
      return;
    }

    if (password.length < 6) {
      Swal.fire({
        title: 'Clave Corta',
        text: 'La contraseña de seguridad debe poseer al menos 6 caracteres.',
        icon: 'warning',
        confirmButtonText: 'Entendido',
        confirmButtonColor: 'var(--accent)',
        background: 'hsl(222, 47%, 11%)',
        color: 'var(--text-primary)',
      });
      return;
    }

    if (!identidadConfirmada) {
      Swal.fire({
        title: 'Confirmá tu comercio',
        text: 'Marcá la casilla confirmando que los datos mostrados corresponden a tu comercio antes de activar la cuenta.',
        icon: 'warning',
        confirmButtonText: 'Entendido',
        confirmButtonColor: 'var(--accent)',
        background: 'hsl(222, 47%, 11%)',
        color: 'var(--text-primary)',
      });
      return;
    }

    setSubmitting(true);
    try {
      const cargoFinal = 'Dueño / Titular';
      const response = await fetch(`${API_BASE_URL}/api/b2b/completar-onboarding`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          token,
          email: cleanEmail,
          password,
          nombre_contacto: cleanNombre,
          cargo_contacto: cargoFinal,
          confirmacion_identidad: true
        })
      });
      const resJson = await response.json().catch(() => ({}));

      if (response.status === 409) {
        await Swal.fire({
          title: resJson.code === 'ACCOUNT_ALREADY_ACTIVE' ? 'Tu cuenta ya está activa' : 'Correo ya registrado',
          text: resJson.message || 'No pudimos completar la activación con esos datos.',
          icon: 'info',
          confirmButtonText: 'Ingresar con WhatsApp',
          confirmButtonColor: 'var(--accent)',
          background: 'hsl(222, 47%, 11%)',
          color: 'var(--text-primary)',
        });
        limpiarParametrosTokenDeUrl();
        onNavigate('#/');
        return;
      }

      if (!response.ok || !resJson.success) {
        throw new Error(resJson.message || 'No pudimos activar tu cuenta en este momento. Intentá nuevamente.');
      }

      localStorage.setItem('prefilled_email', cleanEmail);

      // En Modo Laboratorio no hay Auth Cloud real
      if (resJson.modo_laboratorio || isSupabaseOfflineLab) {
        await Swal.fire({
          title: '¡Cuenta Activada (Lab)!',
          text: resJson.message || 'Activación validada correctamente en Modo Laboratorio.',
          icon: 'success',
          confirmButtonText: 'Ir al Ingreso',
          confirmButtonColor: 'var(--accent)',
          background: 'hsl(222, 47%, 11%)',
          color: 'var(--text-primary)',
        });
        limpiarParametrosTokenDeUrl();
        onNavigate('#/');
        return;
      }

      // Autologin en Supabase Auth
      let loginSuccess = false;
      try {
        const { error: authError } = await supabase.auth.signInWithPassword({
          email: cleanEmail,
          password: password,
        });
        if (authError) throw authError;
        await supabase.auth.refreshSession().catch(() => {});
        loginSuccess = true;
      } catch (authErr) {
        console.warn('⚠️ Autologin falló, redirigiendo a login manual:', authErr.message);
      }

      if (loginSuccess) {
        sessionStorage.setItem('just_activated', 'true');
        localStorage.removeItem('pwa_install_dismissed');
        await Swal.fire({
          title: '¡Cuenta Activada!',
          text: 'Tu cuenta ha sido activada con éxito. Ingresando al portal...',
          icon: 'success',
          timer: 1500,
          showConfirmButton: false,
          background: 'hsl(222, 47%, 11%)',
          color: 'var(--text-primary)',
          iconColor: 'var(--success)'
        });
        onNavigate('/');
      } else {
        sessionStorage.setItem('just_activated', 'true');
        localStorage.removeItem('pwa_install_dismissed');
        Swal.fire({
          title: '¡Activación Exitosa!',
          text: 'Su cuenta ha sido vinculada correctamente. Ingrese con su WhatsApp o correo y contraseña.',
          icon: 'success',
          confirmButtonText: 'Ingresar al Portal',
          confirmButtonColor: 'var(--accent)',
          background: 'hsl(222, 47%, 11%)',
          color: 'var(--text-primary)',
        }).then(() => {
          onNavigate('/');
        });
      }

    } catch (err) {
      console.error('Error al registrar usuario:', err.message);
      Swal.fire({
        title: 'Error de Registro',
        text: err.message,
        icon: 'error',
        confirmButtonText: 'Volver a intentar',
        confirmButtonColor: 'var(--accent)',
        background: 'hsl(222, 47%, 11%)',
        color: 'var(--text-primary)',
      });
    } finally {
      setSubmitting(false);
    }
  };

  if (validating) {
    return (
      <div className="login-wrapper">
        <div className="login-card" style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', padding: '4rem' }}>
          <Loader2 className="spinner" style={{ width: '40px', height: '40px', color: 'var(--accent)', marginBottom: '1.5rem' }} />
          <p style={{ color: 'var(--text-secondary)', textAlign: 'center' }}>Procesando código de activación...</p>
        </div>
      </div>
    );
  }

  // Paso 1: Introducir / Confirmar el Código de Acceso o Nº de Cliente
  if (step === 1) {
    return (
      <div className="login-wrapper">
        <div className="login-card">
          <div className="login-header" style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '0.5rem', marginBottom: '2.5rem' }}>
            <img src="/logo_LAMDA.png?v=4" alt="LAMDA Logo" style={{ maxHeight: '54px', maxWidth: '100%', width: 'auto', height: 'auto', objectFit: 'contain' }} />
            <span style={{ fontSize: '0.875rem', fontWeight: '600', color: 'var(--accent)', letterSpacing: '0.05em', marginTop: '-0.25rem', textTransform: 'lowercase' }}>activación de cuenta</span>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
            <div style={{ textAlign: 'center', marginBottom: '0.5rem' }}>
              <h3 style={{ color: 'var(--text-primary)', fontSize: '1.25rem', fontWeight: '700' }}>
                Activá tu Cuenta Comercial
              </h3>
              <p style={{ fontSize: '0.875rem', color: 'var(--text-secondary)', marginTop: '0.25rem' }}>
                Ingresá el código secreto de 6 caracteres recibido por WhatsApp o Email.
              </p>
            </div>

            <div className="form-group">
              <label className="form-label" htmlFor="token-input">Código de Activación</label>
              <div className="input-wrapper">
                <Lock className="input-icon" size={18} />
                <input
                  id="token-input"
                  type="text"
                  required
                  className="form-input"
                  placeholder="Ej: 9f55cc"
                  value={tokenInput}
                  onChange={(e) => setTokenInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && tokenInput.trim()) {
                      e.preventDefault();
                      validarTokenInvitacion(tokenInput.trim());
                    }
                  }}
                  style={{ textTransform: 'none' }}
                />
              </div>
            </div>

            <button
              type="button"
              onClick={() => {
                if (!tokenInput.trim()) {
                  Swal.fire({
                    title: 'Código Requerido',
                    text: 'Por favor, ingrese su código de activación o número de cliente.',
                    icon: 'warning',
                    confirmButtonColor: 'var(--accent)',
                    background: 'hsl(222, 47%, 11%)',
                    color: 'var(--text-primary)',
                  });
                  return;
                }
                validarTokenInvitacion(tokenInput.trim());
              }}
              className="btn-primary"
              style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '0.5rem', marginTop: '0.5rem' }}
            >
              <span>Validar y Continuar</span>
            </button>

            <button
              type="button"
              onClick={() => onNavigate('/')}
              style={{
                background: 'transparent',
                border: 'none',
                color: 'var(--text-secondary)',
                fontSize: '0.875rem',
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: '0.5rem',
                marginTop: '0.5rem',
                textDecoration: 'none'
              }}
              onMouseOver={(e) => e.target.style.color = 'var(--text-primary)'}
              onMouseOut={(e) => e.target.style.color = 'var(--text-secondary)'}
            >
              <ArrowLeft size={16} />
              Cancelar y volver
            </button>
          </div>
        </div>
      </div>
    );
  }

  // Paso 2: Completar Datos y Crear Contraseña
  return (
    <div className="login-wrapper">
      <div className="login-card">
        {/* Encabezado */}
        <div className="login-header" style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '0.4rem', marginBottom: '1.75rem' }}>
          <img src="/logo_LAMDA.png?v=4" alt="LAMDA Logo" style={{ maxHeight: '48px', maxWidth: '100%', width: 'auto', height: 'auto', objectFit: 'contain' }} />
          <span style={{ fontSize: '0.85rem', fontWeight: '600', color: 'var(--accent)', letterSpacing: '0.04em' }}>
            activar cuenta comercial
          </span>
        </div>

        <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: '1.15rem' }}>
          <div
            data-testid="onboarding-identity-card"
            style={{
              background: 'rgba(16, 185, 129, 0.08)',
              border: '1px solid rgba(16, 185, 129, 0.3)',
              borderRadius: '12px',
              padding: '0.85rem 1rem',
              display: 'flex',
              flexDirection: 'column',
              gap: '0.35rem',
              textAlign: 'center'
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '0.35rem', fontSize: '0.72rem', fontWeight: 700, color: '#34d399', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
              <ShieldCheck size={14} />
              <span>Verificá que sea tu comercio</span>
            </div>
            <h3 style={{ color: 'var(--text-primary)', fontSize: '1.15rem', fontWeight: '700', margin: 0 }}>
              {clientData?.razon_social || 'Cliente Comercial'}
            </h3>
            <span style={{ fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
              Código: <strong>{clientData?.cliente_id}</strong>
              {clientData?.telefono_mascara ? ` · WhatsApp: ${clientData.telefono_mascara}` : ''}
            </span>
          </div>

          <div className="form-group">
            <label className="form-label" htmlFor="nombreContacto">Nombre y Apellido</label>
            <div className="input-wrapper">
              <User className="input-icon" size={18} />
              <input
                id="nombreContacto"
                type="text"
                required
                disabled={submitting}
                className="form-input"
                placeholder="Tu nombre y apellido"
                value={nombreContacto}
                onChange={(e) => setNombreContacto(e.target.value)}
                autoComplete="name"
              />
            </div>
          </div>

          <div className="form-group">
            <label className="form-label" htmlFor="email">Correo Electrónico</label>
            <div className="input-wrapper">
              <Mail className="input-icon" size={18} />
              <input
                id="email"
                type="email"
                required
                disabled={submitting}
                className="form-input"
                placeholder="tu@correo.com"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                autoComplete="email"
              />
            </div>
          </div>

          <div className="form-group">
            <label className="form-label" htmlFor="password">Contraseña</label>
            <div className="input-wrapper" style={{ position: 'relative' }}>
              <Lock className="input-icon" size={18} />
              <input
                id="password"
                type={showPassword ? 'text' : 'password'}
                required
                disabled={submitting}
                className="form-input"
                style={{ paddingRight: '40px' }}
                placeholder="Mínimo 6 caracteres"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoComplete="new-password"
              />
              <button
                type="button"
                onClick={() => setShowPassword(!showPassword)}
                style={{
                  position: 'absolute',
                  right: '12px',
                  top: '50%',
                  transform: 'translateY(-50%)',
                  background: 'transparent',
                  border: 'none',
                  color: 'var(--text-muted)',
                  cursor: 'pointer',
                  padding: 0,
                  display: 'flex',
                  alignItems: 'center',
                  outline: 'none'
                }}
              >
                {showPassword ? <EyeOff size={18} /> : <Eye size={18} />}
              </button>
            </div>
          </div>

          <div className="form-group">
            <label className="form-label" htmlFor="confirmPassword">Confirmar Contraseña</label>
            <div className="input-wrapper" style={{ position: 'relative' }}>
              <Lock className="input-icon" size={18} />
              <input
                id="confirmPassword"
                type={showConfirmPassword ? 'text' : 'password'}
                required
                disabled={submitting}
                className="form-input"
                style={{ paddingRight: '40px' }}
                placeholder="Repetí tu contraseña"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                autoComplete="new-password"
              />
              <button
                type="button"
                onClick={() => setShowConfirmPassword(!showConfirmPassword)}
                style={{
                  position: 'absolute',
                  right: '12px',
                  top: '50%',
                  transform: 'translateY(-50%)',
                  background: 'transparent',
                  border: 'none',
                  color: 'var(--text-muted)',
                  cursor: 'pointer',
                  padding: 0,
                  display: 'flex',
                  alignItems: 'center',
                  outline: 'none'
                }}
              >
                {showConfirmPassword ? <EyeOff size={18} /> : <Eye size={18} />}
              </button>
            </div>
          </div>

          <label
            style={{
              display: 'flex',
              alignItems: 'flex-start',
              gap: '0.55rem',
              fontSize: '0.81rem',
              color: 'var(--text-secondary)',
              background: 'rgba(255, 255, 255, 0.03)',
              border: '1px solid var(--border-glass)',
              borderRadius: '10px',
              padding: '0.65rem 0.8rem',
              cursor: 'pointer',
              lineHeight: 1.4
            }}
          >
            <input
              type="checkbox"
              data-testid="onboarding-confirm-identity"
              checked={identidadConfirmada}
              onChange={(e) => setIdentidadConfirmada(e.target.checked)}
              style={{ marginTop: '2px', accentColor: '#10b981' }}
            />
            <span>Confirmo que estos datos corresponden a mi comercio.</span>
          </label>

          <button
            type="submit"
            className="btn-primary"
            disabled={submitting || !identidadConfirmada}
            style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '0.5rem', marginTop: '0.25rem' }}
          >
            {submitting ? (
              <>
                <Loader2 className="spinner" style={{ width: '18px', height: '18px', borderTopColor: 'var(--text-primary)' }} />
                <span>Activando cuenta...</span>
              </>
            ) : (
              <span>Activar mi Cuenta</span>
            )}
          </button>

          <button
            type="button"
            onClick={() => {
              limpiarParametrosTokenDeUrl();
              onNavigate('#/');
            }}
            style={{
              background: 'transparent',
              border: 'none',
              color: 'var(--text-secondary)',
              fontSize: '0.83rem',
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: '0.4rem',
              marginTop: '0.2rem'
            }}
          >
            <ArrowLeft size={15} />
            <span>¿No es tu comercio? Volver al inicio</span>
          </button>
        </form>
      </div>
    </div>
  );
}
