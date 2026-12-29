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
  CheckCircle2,
  Building2,
  UserPlus,
  Store,
  MapPin,
  Sparkles,
  ExternalLink
} from 'lucide-react';
import Swal from 'sweetalert2';
import { supabase } from '../supabaseClient';
import { encontrarClienteB2BAsync, buscarInvitacionActivaCloud } from '../utils/clientesB2B';
import { API_BASE_URL, esEmailSintetico } from '../utils/portalConfig';
import AltaMapaHorarioOpcional from '../components/AltaMapaHorarioOpcional';

const TIPOS_NEGOCIO_PORTAL = [
  'Dietética',
  'Panadería / Pastelería',
  'Heladería',
  'Autoservicio / Supermercado',
  'Gastronomía',
  'Elaborador',
  'Otro'
];

function validarCuitLocal(raw) {
  const cuit = String(raw || '').replace(/\D/g, '').trim();
  if (cuit.length !== 11 || /^(\d)\1{10}$/.test(cuit)) return false;
  const pesos = [5, 4, 3, 2, 7, 6, 5, 4, 3, 2];
  let suma = 0;
  for (let i = 0; i < 10; i++) suma += parseInt(cuit[i], 10) * pesos[i];
  const resto = suma % 11;
  let dv = 11 - resto;
  if (dv === 11) dv = 0;
  if (dv === 10) dv = 9;
  return dv === parseInt(cuit[10], 10);
}

function formatearCuitDisplay(raw) {
  const d = String(raw || '').replace(/\D/g, '').slice(0, 11);
  if (d.length <= 2) return d;
  if (d.length <= 8) return d.replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  if (d.length <= 10) return `${d.slice(0, 2)}-${d.slice(2)}`;
  return `${d.slice(0, 2)}-${d.slice(2, 10)}-${d.slice(10)}`;
}

function validarDocumentoAltaLocal(raw) {
  const d = String(raw || '').replace(/\D/g, '').trim();
  if (d.length === 11) {
    return { valido: validarCuitLocal(d), tipo: 'CUIT', numero: d };
  }
  if ((d.length === 7 || d.length === 8) && !/^0+$/.test(d) && !/^(\d)\1+$/.test(d)) {
    return { valido: true, tipo: 'DNI', numero: d };
  }
  return { valido: false, tipo: 'INVALIDO', numero: d };
}

function limpiarAltaDeUrl() {
  try {
    const sp = new URLSearchParams(window.location.search || '');
    if (sp.has('alta')) {
      sp.delete('alta');
      const qs = sp.toString();
      window.history.replaceState({}, document.title, `${window.location.pathname || '/'}${qs ? `?${qs}` : ''}${window.location.hash || ''}`);
    }
  } catch {}
}

export default function Login({ onNavigate, onLabLogin }) {
  // Flujo principal: Acceso sin contraseña por WhatsApp (multi-contacto) + Pre-Alta B2B
  const [waStep, setWaStep] = useState('IDENTIFICAR'); // IDENTIFICAR | NO_ENCONTRADO | SOLICITAR_ALTA | ALTA_ENVIADA | ELEGIR_EMPRESA | ELEGIR_CONTACTO | VERIFICAR_CODIGO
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

  // Estado de solicitud pendiente en revisión (PROSP-XXX)
  const [prospectoPendiente, setProspectoPendiente] = useState(null);

  // Estado de Pre-Alta Comercial (Opción 1)
  const [noEncontradoInfo, setNoEncontradoInfo] = useState({ tipo: '', valor: '' });
  const [altaForm, setAltaForm] = useState({
    cuit: '',
    tipo_negocio: '',
    nombre_fantasia: '',
    contacto_nombre: '',
    telefono_whatsapp: '',
    localidad: '',
    email: '',
    razon_social: '',
    condicion_iva: '',
    domicilio_fiscal: '',
    direccion_entrega: '',
    entre_calles: '',
    latitud: null,
    longitud: null,
    horario_recepcion_desde: '',
    horario_recepcion_hasta: '',
    instrucciones_entrega: '',
    _dir_auto: false,
    lamda_hp_b2b_9k: ''
  });
  const [cuitLookupLoading, setCuitLookupLoading] = useState(false);
  const [cuitLookupState, setCuitLookupState] = useState(null); // null | { status: 'OK_ARCA' | 'YA_EXISTE' | 'NO_ARCA' | 'INVALIDO', ... }
  const [altaSubmitting, setAltaSubmitting] = useState(false);
  const [altaError, setAltaError] = useState('');
  const [altaResultado, setAltaResultado] = useState(null);
  const [altaToken, setAltaToken] = useState('');
  const [prefillCargadoNombre, setPrefillCargadoNombre] = useState('');
  const [prefillCargando, setPrefillCargando] = useState(false);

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

    // Apertura directa del formulario de Alta Mayorista vía ?alta=1 o ?alta=<token>
    try {
      const sp = new URLSearchParams(window.location.search || '');
      const hashStr = String(window.location.hash || '');
      const hp = hashStr.includes('?') ? new URLSearchParams(hashStr.split('?')[1]) : null;
      const altaVal = String(sp.get('alta') || (hp && hp.get('alta')) || '').trim();
      if (altaVal) {
        const telParam = sp.get('tel') || (hp && hp.get('tel')) || '';
        const nomParam = sp.get('nombre') || (hp && hp.get('nombre')) || '';
        const comParam = sp.get('comercio') || (hp && hp.get('comercio')) || '';
        const rubParam = sp.get('rubro') || (hp && hp.get('rubro')) || '';
        const locParam = sp.get('loc') || (hp && hp.get('loc')) || '';
        setAltaForm((prev) => ({
          ...prev,
          telefono_whatsapp: telParam || prev.telefono_whatsapp,
          contacto_nombre: nomParam || prev.contacto_nombre,
          nombre_fantasia: comParam || prev.nombre_fantasia,
          tipo_negocio: rubParam || prev.tipo_negocio,
          localidad: locParam || prev.localidad,
          lamda_hp_b2b_9k: ''
        }));
        setWaStep('SOLICITAR_ALTA');

        if (altaVal !== '1' && /^[a-z0-9]{6,32}$/i.test(altaVal)) {
          setAltaToken(altaVal);
          setPrefillCargando(true);
          fetch(`${API_BASE_URL}/api/b2b/solicitud-alta-prefill/${encodeURIComponent(altaVal)}`)
            .then((r) => r.json().then((j) => ({ ok: r.ok, json: j })))
            .then(({ ok, json }) => {
              if (!ok || !json?.success) return;
              if (json.ya_convertido) {
                limpiarAltaDeUrl();
                setWaNotice({
                  tipo: 'EXITO',
                  mensaje: json.mensaje || 'Tu cuenta mayorista ya fue habilitada. Ingresá directamente con tu número de WhatsApp.'
                });
                setWaStep('IDENTIFICAR');
                return;
              }
              const pf = json.prefill;
              if (!pf) return;
              setAltaForm((prev) => ({
                ...prev,
                cuit: pf.documento || prev.cuit,
                tipo_negocio: pf.tipo_negocio || prev.tipo_negocio,
                nombre_fantasia: pf.nombre_fantasia || prev.nombre_fantasia,
                contacto_nombre: pf.contacto_nombre || prev.contacto_nombre,
                telefono_whatsapp: pf.telefono_whatsapp || prev.telefono_whatsapp,
                localidad: pf.localidad || prev.localidad,
                email: pf.email || prev.email,
                direccion_entrega: pf.direccion_entrega || prev.direccion_entrega,
                entre_calles: pf.entre_calles || prev.entre_calles,
                latitud: pf.latitud !== null && pf.latitud !== undefined ? pf.latitud : prev.latitud,
                longitud: pf.longitud !== null && pf.longitud !== undefined ? pf.longitud : prev.longitud,
                horario_recepcion_desde: pf.horario_recepcion_desde || prev.horario_recepcion_desde,
                horario_recepcion_hasta: pf.horario_recepcion_hasta || prev.horario_recepcion_hasta,
                instrucciones_entrega: pf.instrucciones_entrega || prev.instrucciones_entrega,
                _dir_auto: false,
                lamda_hp_b2b_9k: ''
              }));
              const primerNom = String(pf.contacto_nombre || '').trim().split(/\s+/)[0] || '';
              setPrefillCargadoNombre(primerNom);
              if (pf.documento) {
                setTimeout(() => consultarCuitPadron(pf.documento), 100);
              }
            })
            .catch(() => {})
            .finally(() => setPrefillCargando(false));
        }
      }
    } catch {}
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
      if (res.status === 409 && json.code === 'PROSPECTO_PENDIENTE') {
        setWaError('');
        setProspectoPendiente({
          nombre: json.prospecto_nombre || '',
          codigo: json.codigo_prospecto || '',
          mensaje: json.message || 'Tu solicitud de alta fue recibida y está en revisión.'
        });
        setWaStep('SOLICITUD_EN_REVISION');
        return;
      }
      if (res.status === 404 && (json.code === 'CLIENTE_NO_ENCONTRADO' || String(json.message || '').toLowerCase().includes('no encontramos una cuenta'))) {
        setWaError('');
        setNoEncontradoInfo({
          tipo: json.tipo_identificador || '',
          valor: json.identificador_normalizado || targetIdent
        });
        setWaStep('NO_ENCONTRADO');
        return;
      }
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

  const consultarCuitPadron = async (cuitRaw) => {
    const digits = String(cuitRaw || '').replace(/\D/g, '').trim();
    if (digits.length < 7) {
      setCuitLookupState(null);
      setAltaForm((prev) => ({ ...prev, razon_social: '', condicion_iva: '', domicilio_fiscal: '' }));
      return;
    }
    const docCheck = validarDocumentoAltaLocal(digits);
    if (!docCheck.valido) {
      setCuitLookupState({
        status: 'INVALIDO',
        mensaje: digits.length === 11
          ? 'El dígito verificador del CUIT/CUIL no coincide. Revisá los 11 números.'
          : 'Ingresá un CUIT/CUIL (11 dígitos) o un DNI válido (7 u 8 dígitos).'
      });
      setAltaForm((prev) => ({ ...prev, razon_social: '', condicion_iva: '', domicilio_fiscal: '' }));
      return;
    }

    setCuitLookupLoading(true);
    setCuitLookupState(null);
    try {
      const resp = await fetch(`${API_BASE_URL}/api/b2b/lookup-cuit/${digits}`);
      const json = await resp.json();
      if (!resp.ok || !json.success) {
        setCuitLookupState({
          status: 'NO_ARCA',
          mensaje: docCheck.tipo === 'DNI'
            ? '✓ DNI válido (podrás sumar tu CUIT más adelante).'
            : 'No pudimos consultar el padrón ahora, igual podés enviar tu solicitud.'
        });
        return;
      }
      if (json.es_cliente_b2b_existente) {
        setCuitLookupState({
          status: 'YA_EXISTE',
          mensaje: `Este ${docCheck.tipo === 'DNI' ? 'DNI' : 'CUIT/CUIL'} ya tiene una cuenta mayorista registrada en LAMDA. Escribinos por WhatsApp para vincular tu número de celular.`
        });
        setAltaForm((prev) => ({ ...prev, razon_social: '', condicion_iva: '', domicilio_fiscal: '' }));
        return;
      }
      if (docCheck.tipo === 'DNI') {
        setAltaForm((prev) => ({ ...prev, razon_social: '', condicion_iva: 'Consumidor Final', domicilio_fiscal: '' }));
        setCuitLookupState({
          status: 'OK_DNI',
          mensaje: '✓ DNI válido. Podrás sumar tu CUIT más adelante cuando lo tengas.'
        });
        return;
      }
      if (json.arca && json.arca.razon_social) {
        setAltaForm((prev) => ({
          ...prev,
          razon_social: json.arca.razon_social || '',
          condicion_iva: json.arca.condicion_iva || '',
          domicilio_fiscal: json.arca.domicilio_fiscal || ''
        }));
        setCuitLookupState({
          status: 'OK_ARCA',
          razon_social: json.arca.razon_social,
          condicion_iva: json.arca.condicion_iva || ''
        });
      } else {
        setCuitLookupState({
          status: 'NO_ARCA',
          mensaje: 'CUIT/CUIL válido. Validaremos los datos fiscales al aprobar tu solicitud.'
        });
      }
    } catch (_) {
      setCuitLookupState({
        status: 'NO_ARCA',
        mensaje: docCheck.tipo === 'DNI'
          ? '✓ DNI válido (podrás sumar tu CUIT más adelante).'
          : 'CUIT/CUIL válido. Validaremos los datos fiscales al aprobar tu solicitud.'
      });
    } finally {
      setCuitLookupLoading(false);
    }
  };

  const abrirFormularioAlta = (prefillTipo = '', prefillValor = '') => {
    const raw = String(prefillValor || waIdentificador || '').trim();
    const digits = raw.replace(/\D/g, '');
    const esCuit = prefillTipo === 'CUIT' || (digits.length === 11 && validarCuitLocal(digits));
    const esTel = prefillTipo === 'TELEFONO' || (!esCuit && digits.length >= 8 && digits.length <= 15);
    const esMail = prefillTipo === 'EMAIL' || raw.includes('@');

    setAltaError('');
    setAltaResultado(null);
    setWaError('');
    setAltaForm((prev) => ({
      ...prev,
      cuit: esCuit ? digits : prev.cuit,
      telefono_whatsapp: esTel ? raw : prev.telefono_whatsapp,
      email: esMail ? raw : prev.email,
      lamda_hp_b2b_9k: ''
    }));
    setWaStep('SOLICITAR_ALTA');
    if (esCuit) {
      setTimeout(() => consultarCuitPadron(digits), 50);
    }
  };

  const handleAltaSubmit = async (e) => {
    e.preventDefault();
    setAltaError('');
    const docDigits = String(altaForm.cuit || '').replace(/\D/g, '').trim();
    const docCheck = validarDocumentoAltaLocal(docDigits);
    if (!docCheck.valido) {
      setAltaError('Ingresá un CUIT/CUIL válido (11 dígitos) o un DNI válido (7 u 8 dígitos).');
      return;
    }
    if (!altaForm.tipo_negocio) {
      setAltaError('Seleccioná el tipo de negocio de tu comercio.');
      return;
    }
    if (cuitLookupState?.status === 'YA_EXISTE') {
      setAltaError('Este documento ya tiene una cuenta activa. Usá el botón de WhatsApp para vincular tu celular.');
      return;
    }

    setAltaSubmitting(true);
    try {
      const resp = await fetch(`${API_BASE_URL}/api/b2b/solicitud-alta-prospecto`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          cuit: docDigits,
          documento: docDigits,
          tipo_negocio: altaForm.tipo_negocio,
          nombre_fantasia: altaForm.nombre_fantasia.trim(),
          contacto_nombre: altaForm.contacto_nombre.trim(),
          telefono_whatsapp: altaForm.telefono_whatsapp.trim(),
          localidad: altaForm.localidad.trim(),
          email: altaForm.email.trim(),
          razon_social: altaForm.razon_social,
          condicion_iva: altaForm.condicion_iva,
          domicilio_fiscal: altaForm.domicilio_fiscal,
          direccion_entrega: altaForm.direccion_entrega.trim(),
          entre_calles: altaForm.entre_calles.trim(),
          latitud: altaForm.latitud,
          longitud: altaForm.longitud,
          horario_recepcion_desde: altaForm.horario_recepcion_desde,
          horario_recepcion_hasta: altaForm.horario_recepcion_hasta,
          instrucciones_entrega: altaForm.instrucciones_entrega.trim(),
          token_alta: altaToken || undefined,
          lamda_hp_b2b_9k: altaForm.lamda_hp_b2b_9k
        })
      });
      const json = await resp.json();
      if (!resp.ok || !json.success) {
        throw new Error(json.message || 'No pudimos registrar tu solicitud.');
      }
      if (json.ya_es_cliente) {
        setCuitLookupState({
          status: 'YA_EXISTE',
          mensaje: json.mensaje,
          whatsapp_texto: json.whatsapp_contacto_texto
        });
        return;
      }
      setAltaResultado(json);
      setWaStep('ALTA_ENVIADA');
    } catch (err) {
      setAltaError(err.message || 'Ocurrió un error al enviar tu solicitud.');
    } finally {
      setAltaSubmitting(false);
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

      if (/^prosp[-_\s]?\d+$/i.test(cleanUser) || /^prosp[-_\s]?\d+$/i.test(cleanPass)) {
        const refProsp = /^prosp[-_\s]?\d+$/i.test(cleanUser) ? cleanUser.toUpperCase() : cleanPass.toUpperCase();
        setProspectoPendiente({
          nombre: '',
          codigo: refProsp,
          mensaje: 'Ese número es una referencia de seguimiento de tu solicitud de alta, no un código de acceso. En cuanto aprobemos tu comercio te avisamos por WhatsApp.'
        });
        setWaStep('SOLICITUD_EN_REVISION');
        setLoading(false);
        return;
      }

      if (/^[0-9a-f]{6}$/i.test(cleanUser) || /^[0-9a-f]{6}$/i.test(cleanPass)) {
        const codeCandidate = /^[0-9a-f]{6}$/i.test(cleanUser) ? cleanUser : cleanPass;
        const inv = await buscarInvitacionActivaCloud(codeCandidate, supabase);
        if (inv && !inv.usado) {
          await Swal.fire({
            title: 'Invitación Detectada',
            text: `Bienvenido ${inv.razon_social || inv.cliente_id}. Vamos a activar tu cuenta por primera vez.`,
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
            {waStep === 'SOLICITAR_ALTA' || waStep === 'ALTA_ENVIADA' ? (
              <>
                <UserPlus size={18} style={{ color: 'var(--accent)' }} />
                <span>{waStep === 'ALTA_ENVIADA' ? 'Solicitud recibida' : 'Solicitud de alta mayorista'}</span>
              </>
            ) : (
              <>
                <MessageSquare size={18} style={{ color: '#25D366' }} />
                <span>Ingresar con WhatsApp (sin contraseña)</span>
              </>
            )}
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

              <div
                style={{
                  marginTop: '0.2rem',
                  padding: '0.75rem 0.9rem',
                  borderRadius: '10px',
                  border: '1px solid rgba(56, 189, 248, 0.22)',
                  background: 'rgba(56, 189, 248, 0.06)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: '0.5rem',
                  flexWrap: 'wrap'
                }}
              >
                <span style={{ fontSize: '0.79rem', color: 'var(--text-secondary)' }}>
                  ¿Todavía no sos cliente mayorista?
                </span>
                <button
                  type="button"
                  data-testid="abrir-solicitar-alta-btn"
                  onClick={() => abrirFormularioAlta('', waIdentificador)}
                  style={{
                    background: 'none',
                    border: 'none',
                    color: '#38bdf8',
                    fontSize: '0.8rem',
                    fontWeight: 700,
                    cursor: 'pointer',
                    padding: 0
                  }}
                >
                  Solicitar alta comercial →
                </button>
              </div>
            </form>
          )}

          {waStep === 'SOLICITUD_EN_REVISION' && (
            <div
              data-testid="b2b-solicitud-en-revision-card"
              style={{
                background: 'rgba(14, 165, 233, 0.08)',
                border: '1px solid rgba(56, 189, 248, 0.35)',
                borderRadius: '14px',
                padding: '1.15rem',
                display: 'flex',
                flexDirection: 'column',
                gap: '0.85rem',
                textAlign: 'center'
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'center' }}>
                <CheckCircle2 size={34} style={{ color: '#38bdf8' }} />
              </div>
              <div style={{ fontSize: '0.96rem', color: '#e0f2fe', fontWeight: 700 }}>
                {prospectoPendiente?.nombre
                  ? `Tu solicitud (${prospectoPendiente.nombre}) está en revisión`
                  : 'Tu solicitud de alta está en revisión'}
              </div>
              <p style={{ margin: 0, fontSize: '0.83rem', color: 'var(--text-secondary)', lineHeight: 1.5 }}>
                {prospectoPendiente?.mensaje || 'Estamos verificando los datos de tu comercio. Te avisaremos por WhatsApp en cuanto habilitemos tu cuenta.'}
              </p>
              {prospectoPendiente?.codigo && (
                <div style={{ fontSize: '0.76rem', color: '#7dd3fc', background: 'rgba(15, 23, 42, 0.5)', borderRadius: '8px', padding: '0.45rem 0.7rem', border: '1px solid rgba(56, 189, 248, 0.2)' }}>
                  Nº de trámite interno: <strong style={{ fontFamily: 'monospace' }}>{prospectoPendiente.codigo}</strong>
                  <div style={{ fontSize: '0.71rem', color: 'var(--text-muted)', marginTop: '0.2rem' }}>
                    Es solo una referencia de seguimiento, no un código de acceso.
                  </div>
                </div>
              )}
              <a
                href={`https://wa.me/5492216615746?text=${encodeURIComponent(`Hola LAMDA, consulto por el estado de mi solicitud de alta${prospectoPendiente?.codigo ? ` (${prospectoPendiente.codigo})` : ''}${prospectoPendiente?.nombre ? ` - ${prospectoPendiente.nombre}` : ''}.`)}`}
                target="_blank"
                rel="noopener noreferrer"
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: '0.45rem',
                  padding: '0.68rem 1rem',
                  borderRadius: '10px',
                  background: 'linear-gradient(135deg, #16a34a 0%, #15803d 100%)',
                  color: '#fff',
                  textDecoration: 'none',
                  fontSize: '0.83rem',
                  fontWeight: 700
                }}
              >
                <MessageSquare size={16} />
                <span>Consultar por WhatsApp</span>
              </a>
              <button
                type="button"
                onClick={() => { setWaStep('IDENTIFICAR'); setWaError(''); setProspectoPendiente(null); }}
                style={{
                  background: 'none',
                  border: 'none',
                  color: 'var(--text-secondary)',
                  cursor: 'pointer',
                  fontSize: '0.8rem',
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: '0.3rem',
                  padding: '0.15rem 0'
                }}
              >
                <ArrowLeft size={14} /> Volver al ingreso
              </button>
            </div>
          )}

          {waStep === 'NO_ENCONTRADO' && (
            <div
              data-testid="b2b-no-encontrado-card"
              style={{
                background: 'rgba(14, 165, 233, 0.08)',
                border: '1px solid rgba(56, 189, 248, 0.32)',
                borderRadius: '14px',
                padding: '1.1rem',
                display: 'flex',
                flexDirection: 'column',
                gap: '0.85rem'
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', color: '#e0f2fe', fontWeight: 700, fontSize: '0.96rem' }}>
                <Sparkles size={18} style={{ color: '#38bdf8', flexShrink: 0 }} />
                <span>¡Todavía no encontramos una cuenta con ese dato!</span>
              </div>
              <p style={{ margin: 0, fontSize: '0.83rem', color: 'var(--text-secondary)', lineHeight: 1.5 }}>
                Si tenés una dietética, panadería, heladería, gastronomía o comercio y querés operar con LAMDA, completá tus datos en 1 minuto para solicitar el alta mayorista.
              </p>

              <button
                type="button"
                data-testid="no-encontrado-solicitar-alta-btn"
                className="btn-primary"
                onClick={() => abrirFormularioAlta(noEncontradoInfo.tipo, noEncontradoInfo.valor)}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: '0.5rem'
                }}
              >
                <UserPlus size={17} />
                <span>Solicitar alta comercial</span>
              </button>

              <a
                href={`https://wa.me/5492216615746?text=${encodeURIComponent(`Hola LAMDA, necesito habilitar mi celular en Portal lamdaser.com. Intenté ingresar con: ${noEncontradoInfo.valor || waIdentificador}.`)}`}
                target="_blank"
                rel="noopener noreferrer"
                style={{
                  fontSize: '0.79rem',
                  color: '#86efac',
                  textDecoration: 'none',
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: '0.35rem',
                  fontWeight: 600
                }}
              >
                <span>¿Ya sos cliente y cambiaste de celular? Escribinos</span>
                <ExternalLink size={13} />
              </a>

              <button
                type="button"
                onClick={() => { setWaStep('IDENTIFICAR'); setWaError(''); }}
                style={{
                  background: 'none',
                  border: 'none',
                  color: 'var(--text-secondary)',
                  cursor: 'pointer',
                  fontSize: '0.8rem',
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: '0.3rem',
                  padding: '0.15rem 0'
                }}
              >
                <ArrowLeft size={14} /> Probar con otro número o CUIT
              </button>
            </div>
          )}

          {waStep === 'SOLICITAR_ALTA' && (
            <form
              data-testid="b2b-solicitar-alta-form"
              onSubmit={handleAltaSubmit}
              style={{ display: 'flex', flexDirection: 'column', gap: '0.8rem' }}
            >
              {prefillCargando ? (
                <div style={{ fontSize: '0.78rem', color: '#7dd3fc', display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                  <Loader2 className="spinner" style={{ width: '14px', height: '14px' }} />
                  <span>Cargando tus datos básicos...</span>
                </div>
              ) : prefillCargadoNombre ? (
                <div
                  data-testid="b2b-prefill-banner"
                  style={{
                    background: 'rgba(16, 185, 129, 0.12)',
                    border: '1px solid rgba(52, 211, 153, 0.35)',
                    borderRadius: '10px',
                    padding: '0.6rem 0.8rem',
                    fontSize: '0.8rem',
                    color: '#d1fae5',
                    lineHeight: 1.4
                  }}
                >
                  👋 Hola <strong>{prefillCargadoNombre}</strong>, ya completamos tus datos básicos. Solo sumá tu <strong>CUIT, CUIL o DNI</strong> para habilitar tu acceso.
                </div>
              ) : (
                <p style={{ margin: 0, fontSize: '0.8rem', color: 'var(--text-secondary)', lineHeight: 1.4 }}>
                  Completá los datos de tu comercio con tu CUIT, CUIL o DNI (si todavía no tenés CUIT).
                </p>
              )}

              {altaError && (
                <div
                  data-testid="b2b-alta-error"
                  style={{
                    background: 'rgba(239, 68, 68, 0.12)',
                    border: '1px solid rgba(239, 68, 68, 0.35)',
                    borderRadius: '10px',
                    padding: '0.65rem 0.85rem',
                    color: '#fca5a5',
                    fontSize: '0.8rem'
                  }}
                >
                  {altaError}
                </div>
              )}

              {/* Honeypot anti-spam oculto (nombre no semántico anti-autofill) */}
              <input
                type="text"
                name="lamda_hp_b2b_9k"
                tabIndex={-1}
                autoComplete="new-password"
                data-lpignore="true"
                data-1p-ignore="true"
                value={altaForm.lamda_hp_b2b_9k}
                onChange={(e) => setAltaForm((p) => ({ ...p, lamda_hp_b2b_9k: e.target.value }))}
                style={{ position: 'fixed', left: '-9999px', top: '-9999px', opacity: 0, height: 1, width: 1, pointerEvents: 'none' }}
                aria-hidden="true"
              />

              <div className="form-group" style={{ marginBottom: 0 }}>
                <label className="form-label" htmlFor="alta-cuit">CUIT, CUIL o DNI (mínimo DNI) *</label>
                <div className="input-wrapper">
                  <Building2 className="input-icon" size={17} />
                  <input
                    id="alta-cuit"
                    data-testid="alta-cuit-input"
                    type="text"
                    inputMode="numeric"
                    required
                    disabled={altaSubmitting}
                    className="form-input"
                    placeholder="20-12345678-9 o tu DNI"
                    value={formatearCuitDisplay(altaForm.cuit)}
                    onChange={(e) => {
                      const d = e.target.value.replace(/\D/g, '').slice(0, 11);
                      setAltaForm((prev) => ({ ...prev, cuit: d }));
                      if (d.length === 11) {
                        consultarCuitPadron(d);
                      } else {
                        setCuitLookupState(null);
                      }
                    }}
                    onBlur={() => {
                      if (altaForm.cuit.length >= 7 && !cuitLookupState) {
                        consultarCuitPadron(altaForm.cuit);
                      }
                    }}
                  />
                </div>
                {cuitLookupLoading && (
                  <span style={{ fontSize: '0.73rem', color: '#7dd3fc', marginTop: '0.25rem', display: 'block' }}>
                    Verificando documento...
                  </span>
                )}
                {cuitLookupState?.status === 'OK_DNI' && (
                  <div
                    data-testid="alta-dni-ok"
                    style={{
                      marginTop: '0.35rem',
                      padding: '0.45rem 0.65rem',
                      borderRadius: '8px',
                      background: 'rgba(16, 185, 129, 0.1)',
                      border: '1px solid rgba(16, 185, 129, 0.3)',
                      fontSize: '0.74rem',
                      color: '#a7f3d0',
                      lineHeight: 1.35
                    }}
                  >
                    {cuitLookupState.mensaje}
                  </div>
                )}
                {cuitLookupState?.status === 'OK_ARCA' && (
                  <div
                    data-testid="alta-padron-ok"
                    style={{
                      marginTop: '0.35rem',
                      padding: '0.5rem 0.65rem',
                      borderRadius: '8px',
                      background: 'rgba(16, 185, 129, 0.12)',
                      border: '1px solid rgba(16, 185, 129, 0.35)',
                      fontSize: '0.74rem',
                      color: '#a7f3d0',
                      lineHeight: 1.35
                    }}
                  >
                    <strong>{cuitLookupState.razon_social}</strong>
                    {cuitLookupState.condicion_iva ? ` · ${cuitLookupState.condicion_iva}` : ''}
                  </div>
                )}
                {cuitLookupState?.status === 'YA_EXISTE' && (
                  <div
                    data-testid="alta-cuit-ya-existe"
                    style={{
                      marginTop: '0.35rem',
                      padding: '0.6rem 0.7rem',
                      borderRadius: '8px',
                      background: 'rgba(245, 158, 11, 0.12)',
                      border: '1px solid rgba(245, 158, 11, 0.4)',
                      fontSize: '0.75rem',
                      color: '#fde68a',
                      lineHeight: 1.4
                    }}
                  >
                    <div>{cuitLookupState.mensaje}</div>
                    <a
                      href={`https://wa.me/5492216615746?text=${encodeURIComponent(cuitLookupState.whatsapp_texto || `Hola LAMDA, necesito habilitar mi celular en Portal lamdaser.com para la cuenta con CUIT ${formatearCuitDisplay(altaForm.cuit)}.`)}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      style={{ color: '#4ade80', fontWeight: 700, textDecoration: 'none', display: 'inline-flex', alignItems: 'center', gap: '0.3rem', marginTop: '0.35rem' }}
                    >
                      Vincular mi celular por WhatsApp <ExternalLink size={12} />
                    </a>
                  </div>
                )}
                {cuitLookupState?.status === 'INVALIDO' && (
                  <span style={{ fontSize: '0.73rem', color: '#fca5a5', marginTop: '0.25rem', display: 'block' }}>
                    {cuitLookupState.mensaje}
                  </span>
                )}
                {cuitLookupState?.status === 'NO_ARCA' && (
                  <span style={{ fontSize: '0.73rem', color: 'var(--text-muted)', marginTop: '0.25rem', display: 'block' }}>
                    {cuitLookupState.mensaje}
                  </span>
                )}
              </div>

              <div className="form-group" style={{ marginBottom: 0 }}>
                <label className="form-label" htmlFor="alta-tipo-negocio">Tipo de negocio *</label>
                <select
                  id="alta-tipo-negocio"
                  data-testid="alta-tipo-negocio-select"
                  required
                  disabled={altaSubmitting}
                  className="form-input"
                  value={altaForm.tipo_negocio}
                  onChange={(e) => setAltaForm((p) => ({ ...p, tipo_negocio: e.target.value }))}
                  style={{ paddingLeft: '0.85rem', backgroundColor: 'rgba(15, 23, 42, 0.85)', color: 'var(--text-primary)' }}
                >
                  <option value="">Seleccioná tu rubro...</option>
                  {TIPOS_NEGOCIO_PORTAL.map((t) => (
                    <option key={t} value={t} style={{ background: '#0f172a', color: '#f8fafc' }}>{t}</option>
                  ))}
                </select>
              </div>

              <div className="form-group" style={{ marginBottom: 0 }}>
                <label className="form-label" htmlFor="alta-fantasia">Nombre del comercio <span style={{ color: 'var(--text-muted)', fontWeight: 400 }}>(opcional si estás por abrir)</span></label>
                <div className="input-wrapper">
                  <Store className="input-icon" size={17} />
                  <input
                    id="alta-fantasia"
                    data-testid="alta-fantasia-input"
                    type="text"
                    disabled={altaSubmitting}
                    className="form-input"
                    placeholder="Ej: Dietética Raíces (o dejalo vacío si aún no tiene nombre)"
                    value={altaForm.nombre_fantasia}
                    onChange={(e) => setAltaForm((p) => ({ ...p, nombre_fantasia: e.target.value }))}
                  />
                </div>
              </div>

              <div className="form-group" style={{ marginBottom: 0 }}>
                <label className="form-label" htmlFor="alta-contacto">Persona de contacto *</label>
                <input
                  id="alta-contacto"
                  data-testid="alta-contacto-input"
                  type="text"
                  required
                  disabled={altaSubmitting}
                  className="form-input"
                  style={{ paddingLeft: '0.85rem' }}
                  placeholder="Tu nombre y apellido"
                  value={altaForm.contacto_nombre}
                  onChange={(e) => setAltaForm((p) => ({ ...p, contacto_nombre: e.target.value }))}
                />
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.6rem' }}>
                <div className="form-group" style={{ marginBottom: 0 }}>
                  <label className="form-label" htmlFor="alta-whatsapp">WhatsApp *</label>
                  <input
                    id="alta-whatsapp"
                    data-testid="alta-whatsapp-input"
                    type="tel"
                    required
                    disabled={altaSubmitting}
                    className="form-input"
                    style={{ paddingLeft: '0.85rem' }}
                    placeholder="221 555-1234"
                    value={altaForm.telefono_whatsapp}
                    onChange={(e) => setAltaForm((p) => ({ ...p, telefono_whatsapp: e.target.value }))}
                  />
                </div>
                <div className="form-group" style={{ marginBottom: 0 }}>
                  <label className="form-label" htmlFor="alta-localidad">Localidad *</label>
                  <div className="input-wrapper">
                    <MapPin className="input-icon" size={16} />
                    <input
                      id="alta-localidad"
                      data-testid="alta-localidad-input"
                      type="text"
                      required
                      disabled={altaSubmitting}
                      className="form-input"
                      placeholder="La Plata"
                      value={altaForm.localidad}
                      onChange={(e) => setAltaForm((p) => ({ ...p, localidad: e.target.value }))}
                    />
                  </div>
                </div>
              </div>

              <div className="form-group" style={{ marginBottom: 0 }}>
                <label className="form-label" htmlFor="alta-email">Email <span style={{ color: 'var(--text-muted)', fontWeight: 400 }}>(opcional — para comprobantes y avisos)</span></label>
                <div className="input-wrapper">
                  <Mail className="input-icon" size={17} />
                  <input
                    id="alta-email"
                    data-testid="alta-email-input"
                    type="email"
                    disabled={altaSubmitting}
                    className="form-input"
                    placeholder="compras@tucomercio.com"
                    value={altaForm.email}
                    onChange={(e) => setAltaForm((p) => ({ ...p, email: e.target.value }))}
                  />
                </div>
              </div>

              <AltaMapaHorarioOpcional
                value={altaForm}
                onChange={(next) => setAltaForm(next)}
                localidadActual={altaForm.localidad}
                onAutoLocalidad={(loc) => setAltaForm((p) => ({ ...p, localidad: p.localidad || loc }))}
                disabled={altaSubmitting}
              />

              <button
                type="submit"
                data-testid="alta-enviar-btn"
                className="btn-primary"
                disabled={altaSubmitting || cuitLookupState?.status === 'YA_EXISTE' || cuitLookupState?.status === 'INVALIDO'}
                style={{ marginTop: '0.25rem', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '0.5rem' }}
              >
                {altaSubmitting ? (
                  <>
                    <Loader2 className="spinner" style={{ width: '18px', height: '18px' }} />
                    <span>Enviando solicitud...</span>
                  </>
                ) : (
                  <>
                    <CheckCircle2 size={17} />
                    <span>Enviar solicitud de alta</span>
                  </>
                )}
              </button>

              <button
                type="button"
                onClick={() => { limpiarAltaDeUrl(); setWaStep('IDENTIFICAR'); setAltaError(''); }}
                style={{
                  background: 'none',
                  border: 'none',
                  color: 'var(--text-secondary)',
                  cursor: 'pointer',
                  fontSize: '0.8rem',
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: '0.3rem',
                  padding: '0.15rem 0'
                }}
              >
                <ArrowLeft size={14} /> Volver al ingreso
              </button>
            </form>
          )}

          {waStep === 'ALTA_ENVIADA' && (
            <div
              data-testid="b2b-alta-enviada-card"
              style={{
                background: 'rgba(16, 185, 129, 0.1)',
                border: '1px solid rgba(16, 185, 129, 0.35)',
                borderRadius: '14px',
                padding: '1.25rem 1.1rem',
                display: 'flex',
                flexDirection: 'column',
                gap: '0.85rem',
                textAlign: 'center'
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'center' }}>
                <CheckCircle2 size={38} style={{ color: '#34d399' }} />
              </div>
              <p style={{ margin: 0, fontSize: '0.93rem', color: '#ecfdf5', fontWeight: 600, lineHeight: 1.5 }}>
                Recibimos tu solicitud. Estamos verificando los datos para habilitar tu acceso mayorista al Portal B2B.
              </p>
              {altaResultado?.codigo_prospecto && (
                <div style={{ fontSize: '0.77rem', color: '#a7f3d0', background: 'rgba(6, 78, 59, 0.35)', padding: '0.55rem 0.75rem', borderRadius: '8px', border: '1px solid rgba(52, 211, 153, 0.25)', lineHeight: 1.45 }}>
                  <div>Nº de trámite interno: <strong style={{ fontFamily: 'monospace' }}>{altaResultado.codigo_prospecto}</strong></div>
                  <div style={{ fontSize: '0.72rem', color: '#d1fae5', marginTop: '0.2rem' }}>
                    Guardalo solo como referencia. Cuando habilitemos tu cuenta te avisamos por WhatsApp y vas a entrar directamente con tu celular.
                  </div>
                </div>
              )}
              <a
                href={`https://wa.me/5492216615746?text=${encodeURIComponent(altaResultado?.whatsapp_contacto_texto || 'Hola LAMDA, solicite el alta mayorista en Portal lamdaser.com.')}`}
                target="_blank"
                rel="noopener noreferrer"
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: '0.45rem',
                  padding: '0.7rem 1rem',
                  borderRadius: '10px',
                  background: 'linear-gradient(135deg, #16a34a 0%, #15803d 100%)',
                  color: '#fff',
                  textDecoration: 'none',
                  fontSize: '0.84rem',
                  fontWeight: 700
                }}
              >
                <MessageSquare size={16} />
                <span>Avisarnos por WhatsApp</span>
              </a>
              <button
                type="button"
                onClick={() => { limpiarAltaDeUrl(); setWaStep('IDENTIFICAR'); setWaError(''); setAltaResultado(null); }}
                style={{
                  background: 'none',
                  border: 'none',
                  color: 'var(--text-secondary)',
                  cursor: 'pointer',
                  fontSize: '0.8rem',
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: '0.3rem',
                  padding: '0.15rem 0'
                }}
              >
                <ArrowLeft size={14} /> Volver al inicio de sesión
              </button>
            </div>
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
