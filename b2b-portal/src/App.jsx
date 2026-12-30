import React, { useState, useEffect, useRef, Suspense, lazy } from 'react';
import { supabase, isSupabaseOfflineLab } from './supabaseClient';
import { fetchPoolB2B } from './utils/poolApi';
import { esOrdenActivaPool, ordenRequiereAccionCliente } from './utils/poolUiHelper';
import { sincronizarDirectorioCloud } from './utils/clientesB2B';
import { registrarAccesoTelemetria } from './utils/telemetria';
import Sidebar from './components/Sidebar';
import Login from './pages/Login';
import ActivarCuenta from './pages/ActivarCuenta';
import Home from './pages/Home';
import Articulos from './pages/Articulos';
import Pedidos from './pages/Pedidos';
import { Loader2, Menu, Home as HomeIcon, BookOpen, ClipboardList, Receipt, Truck, Banknote, Settings, MessageSquare, LogOut, Smartphone, Wrench, Layers } from 'lucide-react';
import Swal from 'sweetalert2';
import VincularDispositivoModal from './components/VincularDispositivoModal';
import PortalErrorBoundary from './components/PortalErrorBoundary';

const Onboarding = lazy(() => import('./pages/Onboarding'));
const CuentaCorriente = lazy(() => import('./pages/CuentaCorriente'));
const PagosEfectivo = lazy(() => import('./pages/PagosEfectivo'));
const Retiros = lazy(() => import('./pages/Retiros'));
const RecepcionPedido = lazy(() => import('./pages/RecepcionPedido'));
const CheckinPublico = lazy(() => import('./pages/CheckinPublico'));
const EnsobradoPublico = lazy(() => import('./pages/EnsobradoPublico'));
const PrePedidoPublico = lazy(() => import('./pages/PrePedidoPublico'));
const ServiciosColaborador = lazy(() => import('./pages/ServiciosColaborador'));
const PoolMayoristaB2B = lazy(() => import('./pages/PoolMayoristaB2B'));
const PoolProspectoPublico = lazy(() => import('./pages/PoolProspectoPublico'));
const PoolProductorPublico = lazy(() => import('./pages/PoolProductorPublico'));
const PoolTransportePublico = lazy(() => import('./pages/PoolTransportePublico'));

function esEntornoLocalLaboratorio() {
  if (typeof window === 'undefined') return false;
  const h = String(window.location.hostname || '').toLowerCase();
  return h === 'localhost' || h === '127.0.0.1' || h.startsWith('192.168.') || h.startsWith('10.') || h.startsWith('100.');
}

function solicitaAltaExplicitaEnUrl() {
  if (typeof window === 'undefined') return false;
  try {
    const sp = new URLSearchParams(window.location.search || '');
    if (String(sp.get('alta') || '').trim()) return true;
    const h = String(window.location.hash || '');
    if (h.includes('?')) {
      const hp = new URLSearchParams(h.split('?')[1]);
      if (String(hp.get('alta') || '').trim()) return true;
    }
    return false;
  } catch {
    return false;
  }
}

function solicitaLoginExplicitoEnUrl() {
  if (typeof window === 'undefined') return false;
  try {
    const sp = new URLSearchParams(window.location.search || '');
    return sp.get('login') === '1' || solicitaAltaExplicitaEnUrl();
  } catch {
    return false;
  }
}

function obtenerCondicionIvaPreviewLab() {
  if (typeof window === 'undefined') return 'Monotributo';
  try {
    const sp = new URLSearchParams(window.location.search || '');
    const raw = sp.get('lab_iva');
    return raw !== null ? raw : 'Monotributo';
  } catch {
    return 'Monotributo';
  }
}

function obtenerOverrideClienteLabUrl() {
  if (typeof window === 'undefined') return null;
  try {
    const sp = new URLSearchParams(window.location.search || '');
    const rawCid = String(sp.get('lab_cliente') || '').trim().toUpperCase();
    if (!rawCid) return null;
    const rawNom = String(sp.get('lab_cliente_nombre') || '').trim();
    return {
      cliente_id: rawCid,
      nombre_empresa: rawNom || `Cliente B2B (${rawCid})`,
      nombre_completo: rawNom || `Vista Directa ${rawCid}`,
      condicion_iva: sp.get('lab_iva') || null
    };
  } catch {
    return null;
  }
}

function crearPerfilVistaLabLocal() {
  const cliOv = obtenerOverrideClienteLabUrl();
  return {
    id: 'lab-preview',
    cliente_id: cliOv?.cliente_id || 'LAB-DEMO',
    email: 'laboratorio@lamda.local',
    condicion_iva: cliOv?.condicion_iva || obtenerCondicionIvaPreviewLab(),
    nombre_completo: cliOv?.nombre_completo || 'Vista Directa Laboratorio',
    nombre_empresa: cliOv?.nombre_empresa || 'Catálogo Mayorista B2B (Laboratorio)',
    rol: 'Dueno',
    permisos: ['ver_stock'],
    ver_stock: true
  };
}

export default function App() {
  const mountPerfRef = useRef(performance.now());
  const authPerfRef = useRef(0);
  const [session, setSession] = useState(null);
  const [labSessionProfile, setLabSessionProfile] = useState(() => {
    try {
      if (!esEntornoLocalLaboratorio()) return null;
      const raw = sessionStorage.getItem('b2b_lab_otp_profile');
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  });
  const [metrics, setMetrics] = useState({
    assetsMs: 0,
    authMs: 0,
    profileMs: 0,
    totalMs: 0
  });
  const [showTelemetryDetails, setShowTelemetryDetails] = useState(false);
  
  // 🚀 Instant Cold Start: Leer perfil guardado en localStorage para renderizar en 0ms
  const [profile, setProfile] = useState(() => {
    try {
      const cached = localStorage.getItem('b2b_cached_profile');
      return cached ? JSON.parse(cached) : null;
    } catch {
      return null;
    }
  });

  const [loadingSession, setLoadingSession] = useState(() => {
    try {
      const hash = window.location.hash || '';
      const search = window.location.search || '';
      const pathname = window.location.pathname || '';

      const hasAuthParamsInUrl = hash.includes('access_token') || 
                                 hash.includes('refresh_token') || 
                                 hash.includes('type=') || 
                                 search.includes('code=') ||
                                 search.includes('token=') ||
                                 pathname.includes('/activar') ||
                                 pathname.includes('/onboarding') ||
                                 pathname.includes('/checkin') ||
                                 hash.includes('/activar') ||
                                 hash.includes('/onboarding') ||
                                 hash.includes('/checkin');

      // 🚀 Si hay un token de acceso espejo (magiclink), invitación o activación en la URL, ESPERAR a Supabase Auth
      if (hasAuthParamsInUrl) {
        return true;
      }

      const hasCachedProfile = !!localStorage.getItem('b2b_cached_profile');
      const hasAuthToken = Object.keys(localStorage).some(k => k.includes('auth-token') || k.includes('sb-'));

      if (!hasCachedProfile && !hasAuthToken) {
        return false;
      }
      return !hasCachedProfile;
    } catch {
      return true;
    }
  });

  const [currentTab, setCurrentTab] = useState(() => {
    if (typeof window !== 'undefined') {
      try {
        const sp = new URLSearchParams(window.location.search || '');
        const reqTab = String(sp.get('lab_tab') || sp.get('tab') || '').trim().toLowerCase();
        if (esEntornoLocalLaboratorio() && ['home', 'articulos', 'pool_mayorista', 'pedidos', 'cc', 'pagos_efectivo', 'retiros'].includes(reqTab)) {
          return reqTab;
        }
      } catch {}
      const p = String(window.location.pathname || '').toLowerCase();
      const h = String(window.location.hash || '').toLowerCase();
      if (p.includes('/catalogo') || h.includes('catalogo') || esEntornoLocalLaboratorio()) {
        return 'articulos';
      }
    }
    return 'home';
  });
  const [cart, setCart] = useState(() => {
    try {
      const cachedProfRaw = localStorage.getItem('b2b_cached_profile');
      const cachedProf = cachedProfRaw ? JSON.parse(cachedProfRaw) : null;
      const cid = labSessionProfile?.cliente_id || cachedProf?.cliente_id || (esEntornoLocalLaboratorio() && !solicitaLoginExplicitoEnUrl() ? 'LAB-DEMO' : null);
      if (!cid) return [];
      const rawCart = localStorage.getItem(`b2b_cart_v1_${cid}`);
      const parsed = rawCart ? JSON.parse(rawCart) : [];
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  });
  const hydratedCartClienteRef = useRef(null);
  const activeCartClienteId = labSessionProfile?.cliente_id || profile?.cliente_id || ((!session && esEntornoLocalLaboratorio() && !solicitaLoginExplicitoEnUrl()) ? 'LAB-DEMO' : null);

  useEffect(() => {
    if (!activeCartClienteId) {
      hydratedCartClienteRef.current = null;
      return;
    }
    if (hydratedCartClienteRef.current === activeCartClienteId) return;
    try {
      const rawCart = localStorage.getItem(`b2b_cart_v1_${activeCartClienteId}`);
      const parsed = rawCart ? JSON.parse(rawCart) : [];
      if (Array.isArray(parsed)) {
        setCart(parsed);
      }
    } catch {
      // ignore storage error
    }
    hydratedCartClienteRef.current = activeCartClienteId;
  }, [activeCartClienteId]);

  useEffect(() => {
    if (!activeCartClienteId || hydratedCartClienteRef.current !== activeCartClienteId) return;
    try {
      if (Array.isArray(cart) && cart.length > 0) {
        localStorage.setItem(`b2b_cart_v1_${activeCartClienteId}`, JSON.stringify(cart));
      } else {
        localStorage.removeItem(`b2b_cart_v1_${activeCartClienteId}`);
      }
    } catch {
      // ignore quota error
    }
  }, [cart, activeCartClienteId]);

  const [pendingAction, setPendingAction] = useState(null);
  const [canToggleIva, setCanToggleIva] = useState(false);
  const [openIvaModalTrigger, setOpenIvaModalTrigger] = useState(0);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [showVincularModal, setShowVincularModal] = useState(false);
  const mobileMenuRef = useRef(null);

  // Alertas proactivas de pedidos activos, pedidos en standby y pre-pedidos pendientes
  const [tramitesAlerts, setTramitesAlerts] = useState({
    pedidosActivosCount: 0,
    pedidosStandbyCount: 0,
    pedidosArchivadosCount: 0,
    prepedidosPendientesCount: 0,
    poolAccionPendienteCount: 0
  });

  const poolPreviewProximamente = (() => {
    try {
      if (!esEntornoLocalLaboratorio() || typeof window === 'undefined') return false;
      const sp = new URLSearchParams(window.location.search || '');
      return sp.get('pool_preview') === 'proximamente';
    } catch {
      return false;
    }
  })();
  const [poolModoOperacion, setPoolModoOperacion] = useState(null);
  const poolModoEfectivo = poolPreviewProximamente ? 'PROXIMAMENTE' : (poolModoOperacion || 'PROXIMAMENTE');

  const fetchTramitesAlerts = async () => {
    if (!profile?.cliente_id) return;
    const sinSupabaseLab = isSupabaseOfflineLab || profile.cliente_id === 'LAB-DEMO' || profile.id === 'lab-preview';
    try {
      let activosConfirmados = 0;
      let standbyCount = 0;
      let archivadosCount = 0;
      let prepedidosCount = 0;

      if (!sinSupabaseLab) {
        const { data: pData } = await supabase
          .from('clientes_b2b_pedidos_cabecera')
          .select('id, estado, sync_mensaje, observaciones')
          .eq('cliente_id', profile.cliente_id)
          .not('estado', 'in', '("Cancelado","CANCELLED","Eliminado","Entregado")');

        for (const p of (pData || [])) {
          const est = String(p.estado || '').trim().toLowerCase();
          const syncMsg = String(p.sync_mensaje || '').toUpperCase();
          const obs = String(p.observaciones || '');
          const isArch = est === 'archivado' || syncMsg.includes('[ARCHIVADO_PORTAL]') || obs.includes('[Archivado por cliente]');
          const isStb = !isArch && (est === 'standby' || est === 'sin confirmar' || syncMsg.includes('[STANDBY_PORTAL]'));
          if (isArch) {
            archivadosCount += 1;
          } else if (isStb) {
            standbyCount += 1;
          } else {
            activosConfirmados += 1;
          }
        }

        const { data: prepData } = await supabase
          .from('clientes_b2b_prepedidos')
          .select('id')
          .eq('cliente_id', profile.cliente_id)
          .eq('estado', 'pendiente_revision');
        prepedidosCount = prepData ? prepData.length : 0;
      }

      let poolPendientes = 0;
      if (poolModoEfectivo === 'ACTIVO' && profile.cliente_id !== 'LAB-DEMO') {
        try {
          const rPool = await fetchPoolB2B('/b2b/mis-ordenes', profile);
          poolPendientes = (rPool.data || []).filter(tr => esOrdenActivaPool(tr.orden) && ordenRequiereAccionCliente(tr.orden)).length;
        } catch (_) {}
      }

      setTramitesAlerts({
        pedidosActivosCount: activosConfirmados,
        pedidosStandbyCount: standbyCount,
        pedidosArchivadosCount: archivadosCount,
        prepedidosPendientesCount: prepedidosCount,
        poolAccionPendienteCount: poolPendientes
      });
    } catch (e) {
      console.warn('Advertencia al consultar alertas de trámites:', e);
    }
  };

  useEffect(() => {
    if (profile?.cliente_id) {
      fetchTramitesAlerts();
      const interval = setInterval(fetchTramitesAlerts, 20000);
      return () => clearInterval(interval);
    }
  }, [profile?.cliente_id, currentTab, poolModoEfectivo]);

  const totalAlerts = tramitesAlerts.pedidosActivosCount + tramitesAlerts.pedidosStandbyCount + tramitesAlerts.prepedidosPendientesCount + tramitesAlerts.poolAccionPendienteCount + (cart.length > 0 ? 1 : 0);

  // Diagnostic timer for cold start + Precarga de directorio de clientes Cloud
  useEffect(() => {
    console.time('⏱️ [PWA_COLD_START]');
    sincronizarDirectorioCloud(supabase).catch(() => {});
  }, []);

  // Cerrar menu movil al hacer clic afuera
  useEffect(() => {
    function handleClickOutside(event) {
      if (mobileMenuRef.current && !mobileMenuRef.current.contains(event.target)) {
        setMobileMenuOpen(false);
      }
    }
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  const getRoutePath = () => {
    const hash = window.location.hash || '';
    if (hash.startsWith('#/')) {
      return hash.slice(1).split('?')[0];
    }
    const pathname = window.location.pathname || '';
    if (pathname.includes('/pre-pedido')) {
      return '/pre-pedido';
    }
    const search = window.location.search || '';
    if (search) {
      try {
        const params = new URLSearchParams(search);
        if (params.get('revisar')) {
          return '/pre-pedido';
        }
        const urlToken = params.get('token') || params.get('t');
        if (urlToken && /^[a-f0-9]{6,64}$/i.test(urlToken.trim())) {
          return '/onboarding';
        }
      } catch (e) {}
    }
    return pathname;
  };

  const [path, setPath] = useState(getRoutePath());

  // PWA beforeinstallprompt listener
  useEffect(() => {
    const handleBeforeInstallPrompt = (e) => {
      e.preventDefault();
      window.deferredPrompt = e;
      console.log('📌 [B2B-PORTAL] Evento beforeinstallprompt capturado y guardado en window.deferredPrompt');
      window.dispatchEvent(new Event('b2b-pwa-prompt-ready'));
    };
    window.addEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
    return () => window.removeEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
  }, []);

  // Sync route status with history buttons (back/forward) and hash changes
  useEffect(() => {
    const handleRouteChange = () => {
      setPath(getRoutePath());
    };
    window.addEventListener('popstate', handleRouteChange);
    window.addEventListener('hashchange', handleRouteChange);
    return () => {
      window.removeEventListener('popstate', handleRouteChange);
      window.removeEventListener('hashchange', handleRouteChange);
    };
  }, []);

  const navigateTo = (newPath) => {
    if (!newPath || newPath === '/' || newPath === '#/' || newPath === '/login') {
      try {
        const sp = new URLSearchParams(window.location.search || '');
        sp.delete('t');
        sp.delete('token');
        const qs = sp.toString();
        window.history.pushState({}, '', `${window.location.pathname || '/'}${qs ? `?${qs}` : ''}`);
      } catch {
        window.history.pushState({}, '', '/');
      }
      if (window.location.hash) window.location.hash = '';
      setPath('/');
      return;
    }
    const cleanRoute = newPath.startsWith('#/')
      ? newPath
      : `#/${newPath.replace(/^[#/]+/, '')}`;
    window.location.hash = cleanRoute;
    setPath('/' + cleanRoute.slice(2).split('?')[0]);
  };

  const addToCart = (product, quantity) => {
    if (quantity > 0 && (product?.requiere_cotizacion === true || !(parseFloat(product?.precio_final || 0) > 0))) {
      return;
    }
    const cleanCode = (product.producto_codigo || '').trim();
    const desc = (product.producto_descripcion || cleanCode).trim();
    if (quantity > 0) {
      registrarAccesoTelemetria(`🛒 Carrito: ${desc} (${cleanCode}) — Cant: ${quantity}`, profile, { dedupeMs: 1200 });
    } else {
      registrarAccesoTelemetria(`🗑️ Quitó del carrito: ${desc} (${cleanCode})`, profile, { dedupeMs: 1200 });
    }

    setCart(prev => {
      const idx = prev.findIndex(item => (item.producto_codigo || '').trim() === cleanCode);
      const unitPrice = parseFloat(product.precio_final ?? product.precio_unitario ?? 0);
      const ivaValRaw = parseFloat(product.iva_porcentaje);
      const hasExplicitIva = product.iva_porcentaje !== undefined && product.iva_porcentaje !== null && Number.isFinite(ivaValRaw);

      if (idx > -1) {
        if (quantity <= 0) {
          // Si se elimina el padre, se eliminan también automáticamente sus ítems de kit vinculados
          return prev.filter(item => (item.producto_codigo || '').trim() !== cleanCode && item.kit_parent !== cleanCode);
        }
        const newCart = [...prev];
        const prevQty = newCart[idx].cantidad;
        const unitEffective = unitPrice > 0 ? unitPrice : (newCart[idx].precio_unitario || 0);
        newCart[idx] = {
          ...newCart[idx],
          cantidad: quantity,
          precio_unitario: unitEffective,
          subtotal: quantity * unitEffective,
          iva_porcentaje: hasExplicitIva ? ivaValRaw : (Number.isFinite(parseFloat(newCart[idx].iva_porcentaje)) ? parseFloat(newCart[idx].iva_porcentaje) : 21),
          es_oferta: product.es_oferta !== undefined ? Boolean(product.es_oferta) : Boolean(newCart[idx].es_oferta),
          oferta_id: product.oferta_id !== undefined ? (product.oferta_id || null) : (newCart[idx].oferta_id || null),
          oferta_titulo: product.oferta_titulo !== undefined ? (product.oferta_titulo || null) : (newCart[idx].oferta_titulo || null),
          descuento_porcentaje: product.descuento_porcentaje !== undefined ? (parseFloat(product.descuento_porcentaje) || 0) : (parseFloat(newCart[idx].descuento_porcentaje) || 0)
        };

        // Si el artículo padre tiene insumos de kit vinculados, escalar sus cantidades proporcionalmente
        if (prevQty > 0 && prevQty !== quantity) {
          const ratio = quantity / prevQty;
          newCart.forEach(item => {
            if (item.kit_parent === cleanCode) {
              item.cantidad = Math.round(item.cantidad * ratio * 100) / 100;
              item.subtotal = Math.round(item.cantidad * item.precio_unitario * 100) / 100;
            }
          });
        }
        return newCart;
      } else {
        if (quantity <= 0) return prev;
        const newItems = [{
          producto_codigo: cleanCode,
          producto_descripcion: product.producto_descripcion,
          cantidad: quantity,
          precio_unitario: unitPrice,
          subtotal: quantity * unitPrice,
          iva_porcentaje: hasExplicitIva ? ivaValRaw : 21,
          es_oferta: Boolean(product.es_oferta),
          oferta_id: product.oferta_id || null,
          oferta_titulo: product.oferta_titulo || null,
          descuento_porcentaje: parseFloat(product.descuento_porcentaje) || 0
        }];

        // Si se agregó con kit activado
        if (Array.isArray(product.kit_items) && product.kit_items.length > 0) {
          product.kit_items.forEach(k => {
            const kQty = Math.round(quantity * parseFloat(k.cantidad_ratio) * 100) / 100;
            const kPrice = parseFloat(k.precio_unitario);
            const kIvaRaw = parseFloat(k.iva_porcentaje);
            newItems.push({
              producto_codigo: String(k.ingrediente_codigo || k.ingrediente_id),
              producto_descripcion: `${k.descripcion} (Kit Insumos)`,
              cantidad: kQty,
              precio_unitario: kPrice,
              subtotal: Math.round(kQty * kPrice * 100) / 100,
              iva_porcentaje: Number.isFinite(kIvaRaw) ? kIvaRaw : 21,
              es_oferta: false,
              kit_parent: cleanCode,
              is_kit_item: true
            });
          });
        }
        return [...prev, ...newItems];
      }
    });
  };

  const removeFromCart = (productCodigo) => {
    const cleanCode = (productCodigo || '').trim();
    registrarAccesoTelemetria(`🗑️ Quitó del carrito: ${cleanCode}`, profile, { dedupeMs: 1200 });
    setCart(prev => prev.filter(item => (item.producto_codigo || '').trim() !== cleanCode && item.kit_parent !== cleanCode));
  };

  const toggleKitInCart = (parentCodigo, isChecked, kitList = []) => {
    const cleanParent = (parentCodigo || '').trim();
    setCart(prev => {
      const parent = prev.find(item => (item.producto_codigo || '').trim() === cleanParent);
      if (!isChecked) {
        // Remover hijos del kit
        return prev.filter(item => item.kit_parent !== cleanParent);
      }
      if (!parent || parent.cantidad <= 0) return prev;

      // Limpiar existentes antes de inyectar
      const filtered = prev.filter(item => item.kit_parent !== cleanParent);
      const newKitItems = (kitList || []).map(k => {
        const kQty = Math.round(parent.cantidad * parseFloat(k.cantidad_ratio) * 100) / 100;
        const kPrice = parseFloat(k.precio_unitario);
        return {
          producto_codigo: String(k.ingrediente_codigo || k.ingrediente_id),
          producto_descripcion: `${k.descripcion} (Kit Insumos)`,
          cantidad: kQty,
          precio_unitario: kPrice,
          subtotal: Math.round(kQty * kPrice * 100) / 100,
          kit_parent: cleanParent,
          is_kit_item: true
        };
      });
      return [...filtered, ...newKitItems];
    });
  };

  const clearCart = () => {
    setCart([]);
    if (activeCartClienteId) {
      try {
        localStorage.removeItem(`b2b_cart_v1_${activeCartClienteId}`);
      } catch {}
    }
  };

  // Detectar parámetros de Deep Link en la URL al montar
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const action = params.get('action');
    const docId = params.get('doc_id');

    if (action === 'view-doc' && docId) {
      console.log('📌 [B2B-PORTAL] Deep Link detectado en URL:', { action, docId });
      localStorage.setItem('pending_action', JSON.stringify({ action, doc_id: docId }));
      // Limpiar URL para una navegación limpia
      window.history.replaceState({}, document.title, window.location.pathname);
    }

    // Detectar si el usuario ingresó por enlace de vinculación rápida de dispositivo (Magic Link)
    const hash = window.location.hash || '';
    const search = window.location.search || '';
    if (hash.includes('type=magiclink') || hash.includes('access_token=') || search.includes('type=magiclink')) {
      console.log('📱 [B2B-PORTAL] Ingreso detectado por enlace de vinculación de dispositivo');
      sessionStorage.setItem('b2b_device_paired', 'true');
    }
  }, []);

  // Verificar y ejecutar acciones pendientes cuando la sesión esté lista
  useEffect(() => {
    if (session && profile) {
      const stored = localStorage.getItem('pending_action');
      if (stored) {
        try {
          const parsed = JSON.parse(stored);
          if (parsed.action === 'view-doc' && parsed.doc_id) {
            console.log('🚀 [B2B-PORTAL] Ejecutando Deep Link pendiente para doc_id:', parsed.doc_id);
            setPendingAction(parsed);
            setCurrentTab('cc');
          }
        } catch (e) {
          console.error('Error al procesar pending_action de localStorage:', e);
        }
        localStorage.removeItem('pending_action');
      }
    }
  }, [session, profile]);

  // Registrar navegación entre pestañas del Portal B2B
  const prevTabRef = useRef(null);
  useEffect(() => {
    if (!session || !profile) return;
    if (prevTabRef.current === currentTab) return;
    const isInitialHome = prevTabRef.current === null && currentTab === 'home';
    prevTabRef.current = currentTab;

    if (isInitialHome) {
      registrarAccesoTelemetria('🏠 Sección: Inicio Portal B2B', profile, { dedupeMs: 15000 });
      return;
    }
    const labels = {
      home: '🏠 Sección: Inicio Portal B2B',
      pedidos: '📋 Sección: Mi Pedido y Carrito',
      retiros: '🚚 Sección: Devoluciones y Retiros',
      servicios_colaborador: '🛠️ Sección: Mis Servicios y Tarifas'
    };
    if (labels[currentTab]) {
      registrarAccesoTelemetria(labels[currentTab], profile, { dedupeMs: 4000 });
    }
  }, [currentTab, session, profile?.cliente_id]);

  useEffect(() => {
    // Escuchar cambios de autenticación (se dispara automáticamente con INITIAL_SESSION al iniciar)
    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, session) => {
      authPerfRef.current = performance.now();
      const authDuration = Math.round(authPerfRef.current - mountPerfRef.current);
      setMetrics(prev => ({
        ...prev,
        authMs: authDuration
      }));

      setSession(session);
      if (session) {
        fetchProfileAndClaims(session, _event);
      } else {
        if (_event === 'SIGNED_OUT') {
          setProfile(null);
          localStorage.removeItem('b2b_cached_profile');
        }
        setLoadingSession(false);
      }
    });

    return () => subscription.unsubscribe();
  }, []);

  const fetchProfileAndClaims = async (currSession, authEvent = 'INITIAL_SESSION') => {
    const user = currSession.user;
    const profileStart = performance.now();
    
    // Intentar leer las claims directamente del JWT (inyectadas por el Auth Hook)
    const jwtClienteId = user.app_metadata?.cliente_id || user.user_metadata?.cliente_id;
    const jwtRol = user.app_metadata?.rol || user.user_metadata?.rol;
    const jwtPermisos = user.app_metadata?.permisos || user.user_metadata?.permisos || [];
    const jwtListas = user.app_metadata?.listas_precios || user.user_metadata?.listas_precios || [];

    let prof = null;

    if (jwtClienteId) {
      prof = {
        id: user.id,
        email: user.email,
        cliente_id: jwtClienteId,
        rol: jwtRol || 'Dueno',
        permisos: jwtPermisos,
        listas_precios: jwtListas,
        nombre_completo: user.user_metadata?.nombre_completo || '',
        nombre_empresa: user.user_metadata?.nombre_empresa || '',
        ver_stock: user.app_metadata?.ver_stock || false
      };

      // Consultar en caliente clientes_b2b_perfiles para asegurar permisos y ver_stock actualizados
      try {
        const { data: dbProf } = await supabase
          .from('clientes_b2b_perfiles')
          .select('*')
          .eq('cliente_id', jwtClienteId)
          .maybeSingle();

        if (dbProf) {
          if (Array.isArray(dbProf.permisos)) {
            prof.permisos = dbProf.permisos;
            // La fuente de la verdad para ver_stock es la inclusión en el array permisos
            prof.ver_stock = dbProf.permisos.includes('ver_stock');
          } else if (dbProf.ver_stock !== undefined) {
            prof.ver_stock = Boolean(dbProf.ver_stock);
          } else {
            prof.ver_stock = false;
          }
          if (dbProf.nombre_completo) prof.nombre_completo = dbProf.nombre_completo;
          if (dbProf.nombre_empresa) prof.nombre_empresa = dbProf.nombre_empresa;
          prof.condicion_iva = dbProf.condicion_iva || user.app_metadata?.condicion_iva || user.user_metadata?.condicion_iva || null;
          prof.habilitar_kits_produccion = Boolean(dbProf.habilitar_kits_produccion) || 
            (Array.isArray(dbProf.permisos) && dbProf.permisos.includes('habilitar_kits_produccion')) || 
            dbProf.cliente_id === 'CB-0006';
        }

        // Asegurar que las listas de precios estén cargadas en caliente si aún no figuran en el JWT
        if (!Array.isArray(prof.listas_precios) || prof.listas_precios.length === 0) {
          const { data: dbLists } = await supabase
            .from('clientes_b2b_perfiles_listas')
            .select('lista_id, fecha_inicio');
          if (Array.isArray(dbLists) && dbLists.length > 0) {
            const hasRealLists = dbLists.some(l => l.fecha_inicio === null);
            const filteredLists = hasRealLists
              ? dbLists.filter(l => !(l.lista_id === 1 && l.fecha_inicio !== null))
              : dbLists;
            prof.listas_precios = filteredLists.map(l => l.lista_id);
          }
        }
      } catch (errDb) {
        console.warn('⚠️ [B2B-PROFILE] Error consultando perfil en caliente:', errDb);
      }
    } else {
      // Fallback: Si no están en el JWT (ej: primer login o hook no disparado aún), 
      // hacemos consulta directa a la base de datos de Supabase.
      try {
        const { data: dbProfile } = await supabase
          .from('clientes_b2b_perfiles')
          .select('*')
          .single();

        const { data: dbLists } = await supabase
          .from('clientes_b2b_perfiles_listas')
          .select('lista_id');

        prof = {
          ...dbProfile,
          email: user.email,
          condicion_iva: dbProfile?.condicion_iva || user.app_metadata?.condicion_iva || user.user_metadata?.condicion_iva || null,
          listas_precios: (dbLists || []).map(l => l.lista_id),
          habilitar_kits_produccion: Boolean(dbProfile?.habilitar_kits_produccion) || 
            (Array.isArray(dbProfile?.permisos) && dbProfile.permisos.includes('habilitar_kits_produccion')) || 
            dbProfile?.cliente_id === 'CB-0006'
        };
      } catch (err) {
        console.warn('Advertencia al cargar perfil localmente:', err.message);
        prof = {
          id: user.id,
          email: user.email,
          nombre_completo: user.user_metadata?.nombre_completo || user.email,
          nombre_empresa: 'Cliente Portal B2B',
          listas_precios: []
        };
      }
    }

    // Priorizar email real del usuario autenticado o su razón social
    const realEmail = user.email || user.user_metadata?.email;
    const realNombre = (user.user_metadata?.nombre_empresa && user.user_metadata.nombre_empresa !== 'Cliente Portal B2B') 
      ? user.user_metadata.nombre_empresa 
      : (user.user_metadata?.nombre_completo || realEmail || (prof.cliente_id ? `Cliente ${prof.cliente_id}` : 'Cliente PWA'));

    const clienteNombreStr = realNombre;
    setProfile(prev => {
      try {
        if (prev && JSON.stringify(prev) === JSON.stringify(prof)) return prev;
      } catch {}
      return prof;
    });
    
    try { 
      localStorage.setItem('b2b_cached_profile', JSON.stringify(prof));
      localStorage.setItem('b2b_cliente_nombre', clienteNombreStr);
      localStorage.setItem('b2b_user_email', realEmail || '');
    } catch {}
    
    setLoadingSession(false);

    // 📱 Notificación de bienvenida y sincronización de sesión si se ingresó mediante vinculación rápida
    try {
      if (sessionStorage.getItem('b2b_device_paired') === 'true') {
        sessionStorage.removeItem('b2b_device_paired');
        if (window.location.hash.includes('access_token')) {
          window.history.replaceState(null, '', window.location.pathname);
        }
        Swal.fire({
          title: '¡Dispositivo vinculado con éxito!',
          html: `Bienvenido, <b>${clienteNombreStr}</b>.<br><small style="color:var(--text-muted)">Sesión contable sincronizada correctamente en este equipo.</small>`,
          icon: 'success',
          toast: true,
          position: 'top-end',
          showConfirmButton: false,
          timer: 5000,
          timerProgressBar: true,
          background: 'hsl(222, 47%, 11%)',
          color: 'var(--text-primary)',
          iconColor: 'var(--success)'
        });
      }
    } catch (eToast) {
      console.warn('Advertencia toast vinculación:', eToast);
    }

    // ⚡ Registrar presencia real de usuario autenticado (evitando falsos pings por TOKEN_REFRESHED en segundo plano)
    try {
      const isBackgroundRefresh = authEvent === 'TOKEN_REFRESHED' || document.visibilityState === 'hidden';
      if (!isBackgroundRefresh) {
        registrarAccesoTelemetria('Sesión Activa PWA', realNombre, { dedupeMs: 120000 });
      }
    } catch (e) {}

    const profileDuration = Math.round(performance.now() - (profileStart || authPerfRef.current));
    const navStart = window.__PWA_NAV_START__ || Date.now();
    setMetrics(prev => ({
      ...prev,
      profileMs: profileDuration,
      totalMs: Date.now() - navStart
    }));
  };

  const handleLabLogin = (perfilLab) => {
    if (!esEntornoLocalLaboratorio() || !perfilLab) return;
    try {
      sessionStorage.setItem('b2b_lab_otp_profile', JSON.stringify(perfilLab));
      const sp = new URLSearchParams(window.location.search || '');
      sp.delete('t');
      sp.delete('token');
      sp.delete('login');
      const qs = sp.toString();
      window.history.replaceState({}, document.title, `${window.location.pathname || '/'}${qs ? `?${qs}` : ''}`);
    } catch {}
    setLabSessionProfile(perfilLab);
    setPath('/');
    setCurrentTab('articulos');
  };

  const labClienteUrlOverride = esEntornoLocalLaboratorio() ? obtenerOverrideClienteLabUrl() : null;
  const modoVistaLocalSinLogin = (!session || Boolean(labClienteUrlOverride)) && (!labSessionProfile || Boolean(labClienteUrlOverride)) && esEntornoLocalLaboratorio() && !solicitaLoginExplicitoEnUrl();
  const effectiveSession = (!labClienteUrlOverride && session)
    ? session
    : ((!labClienteUrlOverride && labSessionProfile)
      ? { user: { id: labSessionProfile.id || 'lab-otp', email: '' }, isLabOtp: true }
      : (modoVistaLocalSinLogin ? { user: { id: 'lab-preview', email: 'laboratorio@lamda.local' }, isLabPreview: true } : null));
  const effectiveProfile = (!labClienteUrlOverride && session)
    ? profile
    : ((!labClienteUrlOverride && labSessionProfile)
      ? labSessionProfile
      : (modoVistaLocalSinLogin ? crearPerfilVistaLabLocal() : profile));

  // Consultar modo operativo del módulo Pool Mayorista ("PROXIMAMENTE" | "ACTIVO") sin registrar visita en Home
  useEffect(() => {
    let cancelado = false;
    const pStr = `${window.location.pathname || ''} ${window.location.hash || ''}`;
    if (/\/pool\/(transporte|productor|campana|orden)\//i.test(pStr) || /\/ensobrado\//i.test(pStr)) {
      return undefined;
    }
    if (!effectiveProfile?.cliente_id) return undefined;
    fetchPoolB2B('/b2b/estado-modulo', effectiveProfile)
      .then((res) => {
        if (!cancelado && res?.data?.modo_operacion) {
          setPoolModoOperacion(res.data.modo_operacion);
        }
      })
      .catch(() => {
        if (!cancelado) setPoolModoOperacion(prev => prev || 'PROXIMAMENTE');
      });
    return () => { cancelado = true; };
  }, [effectiveProfile?.cliente_id, currentTab]);

  // Blindaje de links históricos /?t=... cuando el usuario ya tiene sesión activa
  useEffect(() => {
    if (!effectiveSession) return;
    try {
      const sp = new URLSearchParams(window.location.search || '');
      const hasTokenParam = sp.has('t') || sp.has('token');
      if (path === '/onboarding' || path.startsWith('/onboarding') || hasTokenParam) {
        sp.delete('t');
        sp.delete('token');
        const qs = sp.toString();
        window.history.replaceState({}, document.title, `${window.location.pathname || '/'}${qs ? `?${qs}` : ''}`);
        if (window.location.hash && window.location.hash.includes('onboarding')) {
          window.location.hash = '';
        }
        setPath('/');
        setCurrentTab('articulos');
      }
    } catch {}
  }, [effectiveSession, path]);

  // 🚀 RUTAS PÚBLICAS ULTRA-RÁPIDAS (Sin esperar verificación de sesión)
  const currentHash = window.location.hash || '';
  const currentPathname = window.location.pathname || '';
  const isEnsobradoRoute = path.startsWith('/ensobrado/') || 
                          path.startsWith('ensobrado/') || 
                          path.startsWith('/ensobrado') || 
                          currentHash.includes('/ensobrado/') || 
                          currentHash.includes('#ensobrado/') ||
                          currentPathname.includes('/ensobrado/');

  if (isEnsobradoRoute) {
    return (
      <Suspense fallback={
        <div className="spinner-container" style={{ minHeight: '100vh', width: '100vw' }}>
          <Loader2 className="spinner" />
          <p style={{ color: 'var(--text-secondary)' }}>Cargando asistente de ensobrado...</p>
        </div>
      }>
        <EnsobradoPublico path={currentHash || currentPathname || path} />
      </Suspense>
    );
  }

  const isCheckinRoute = path.startsWith('/checkin/') || 
                        path.startsWith('checkin/') || 
                        path.startsWith('/checkin') || 
                        currentHash.includes('/checkin/') ||
                        currentPathname.includes('/checkin/');

  if (isCheckinRoute) {
    return (
      <Suspense fallback={
        <div className="spinner-container" style={{ minHeight: '100vh', width: '100vw' }}>
          <Loader2 className="spinner" />
          <p style={{ color: 'var(--text-secondary)' }}>Cargando asistente de retiro...</p>
        </div>
      }>
        <CheckinPublico path={path} />
      </Suspense>
    );
  }

  const isPrePedidoRoute = path.startsWith('/pre-pedido') || 
                          path.startsWith('pre-pedido') || 
                          currentHash.includes('pre-pedido') || 
                          currentPathname.includes('/pre-pedido');

  if (isPrePedidoRoute) {
    return (
      <Suspense fallback={
        <div className="spinner-container" style={{ minHeight: '100vh', width: '100vw' }}>
          <Loader2 className="spinner" />
          <p style={{ color: 'var(--text-secondary)' }}>Cargando lista de reposición...</p>
        </div>
      }>
        <PrePedidoPublico path={currentHash || currentPathname || path} />
      </Suspense>
    );
  }

  const fullPoolRouteStr = `${currentPathname} ${currentHash} ${path}`;
  if (/\/pool\/transporte\//i.test(fullPoolRouteStr)) {
    return (
      <Suspense fallback={<div className="spinner-container" style={{ minHeight: '100vh', width: '100vw' }}><Loader2 className="spinner" /></div>}>
        <PoolTransportePublico path={currentHash || currentPathname || path} />
      </Suspense>
    );
  }
  if (/\/pool\/productor\//i.test(fullPoolRouteStr)) {
    return (
      <Suspense fallback={<div className="spinner-container" style={{ minHeight: '100vh', width: '100vw' }}><Loader2 className="spinner" /></div>}>
        <PoolProductorPublico path={currentHash || currentPathname || path} />
      </Suspense>
    );
  }
  if (/\/pool\/(?:campana|orden)\//i.test(fullPoolRouteStr)) {
    return (
      <Suspense fallback={<div className="spinner-container" style={{ minHeight: '100vh', width: '100vw' }}><Loader2 className="spinner" /></div>}>
        <PoolProspectoPublico path={currentHash || currentPathname || path} />
      </Suspense>
    );
  }

  if (loadingSession) {
    return (
      <div className="spinner-container" style={{ minHeight: '100vh', width: '100vw' }}>
        <Loader2 className="spinner" />
        <p style={{ color: 'var(--text-secondary)' }}>Verificando sesión contable...</p>
      </div>
    );
  }

  // Lightweight routing logic for Onboarding and Account Activation
  if (!effectiveSession && (path === '/onboarding' || path.startsWith('/onboarding'))) {
    return (
      <Suspense fallback={
        <div className="spinner-container" style={{ minHeight: '100vh', width: '100vw' }}>
          <Loader2 className="spinner" />
        </div>
      }>
        <Onboarding onNavigate={navigateTo} />
      </Suspense>
    );
  }

  if (path === '/activar' || path.startsWith('/activar')) {
    return <ActivarCuenta onNavigate={navigateTo} />;
  }

  if (path.startsWith('/recepcion/') || path.startsWith('recepcion/')) {
    return <RecepcionPedido path={path} onNavigate={navigateTo} />;
  }

  if (!effectiveSession || solicitaAltaExplicitaEnUrl()) {
    return <Login onNavigate={navigateTo} onLabLogin={handleLabLogin} />;
  }

  return (
    <div className="app-container">
      {/* Mobile Top Header (visible solo en celulares/tablets fuera de la Home) */}
      {currentTab !== 'home' && (
        <header className="mobile-header" ref={mobileMenuRef}>
          <div style={{ display: 'flex', alignItems: 'center', width: '32px' }}>
            <img 
              src="/isotipo_L_LAMDA.png?v=5" 
              alt="L" 
              className="mobile-header-logo" 
              onClick={() => setCurrentTab('home')} 
              style={{ maxHeight: '26px', maxWidth: '26px', cursor: 'pointer', objectFit: 'contain' }}
            />
          </div>

          <span className="mobile-header-title" style={{ fontWeight: '750', fontSize: '1.15rem', color: 'var(--text-primary)', textAlign: 'center', flex: 1, letterSpacing: '-0.01em', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '0.45rem' }}>
            {canToggleIva && currentTab === 'articulos' && (
              <button 
                onClick={() => setOpenIvaModalTrigger(prev => prev + 1)}
                className="b2b-mobile-header-gear-btn"
                title="Configurar modalidad de precios (Con IVA / Sin IVA)"
                aria-label="Configurar IVA"
              >
                <Settings size={16} />
              </button>
            )}
            <span>
              {currentTab === 'articulos' ? 'Artículos' : (currentTab === 'pool_mayorista' ? 'Pool Mayorista' : (currentTab === 'pedidos' ? 'Mi Pedido' : (currentTab === 'cc' ? 'Cta. Corriente' : (currentTab === 'retiros' ? 'Devoluciones' : ''))))}
            </span>
          </span>

          <div style={{ position: 'relative', width: '32px', display: 'flex', justifyContent: 'flex-end' }}>
            <button 
              onClick={() => setMobileMenuOpen(!mobileMenuOpen)}
              style={{
                background: 'rgba(255, 255, 255, 0.05)',
                border: '1px solid var(--border-glass)',
                borderRadius: '6px',
                padding: '0.4rem 0.5rem',
                color: 'var(--text-primary)',
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                transition: 'var(--transition-smooth)'
              }}
            >
              <Menu size={18} />
            </button>
            
            {mobileMenuOpen && (
              <div style={{
                position: 'absolute',
                top: 'calc(100% + 0.5rem)',
                right: 0,
                background: 'var(--bg-sidebar)',
                border: '1px solid var(--border-glass)',
                borderRadius: '8px',
                padding: '0.4rem',
                zIndex: 1000,
                width: '180px',
                boxShadow: '0 10px 25px rgba(0,0,0,0.5)',
                display: 'flex',
                flexDirection: 'column',
                gap: '0.2rem'
              }}>
                <button 
                  onClick={() => { setCurrentTab('home'); setMobileMenuOpen(false); }} 
                  className={`mobile-menu-item ${currentTab === 'home' ? 'active' : ''}`}
                >
                  <HomeIcon size={14} />
                  <span>Inicio</span>
                </button>
                <button 
                  onClick={() => { setCurrentTab('articulos'); setMobileMenuOpen(false); }} 
                  className={`mobile-menu-item ${currentTab === 'articulos' ? 'active' : ''}`}
                >
                  <BookOpen size={14} />
                  <span>Artículos</span>
                </button>
                <button 
                  onClick={() => { setCurrentTab('pool_mayorista'); setMobileMenuOpen(false); }} 
                  className={`mobile-menu-item ${currentTab === 'pool_mayorista' ? 'active' : ''}`}
                >
                  <Layers size={14} />
                  <span>Pool Mayorista</span>
                </button>
                <button 
                  onClick={() => { setCurrentTab('pedidos'); setMobileMenuOpen(false); }} 
                  className={`mobile-menu-item ${currentTab === 'pedidos' ? 'active' : ''}`}
                  style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', width: '100%' }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                    <ClipboardList size={14} />
                    <span>Mi Pedido</span>
                  </div>
                  {totalAlerts > 0 && (
                    <span className="b2b-nav-badge" style={{ fontSize: '0.68rem', minWidth: '18px', height: '18px' }}>
                      {totalAlerts}
                    </span>
                  )}
                </button>
                <button 
                  onClick={() => { setCurrentTab('cc'); setMobileMenuOpen(false); }} 
                  className={`mobile-menu-item ${currentTab === 'cc' ? 'active' : ''}`}
                >
                  <Receipt size={14} />
                  <span>Cta. Corriente</span>
                </button>
                <button 
                  onClick={() => { setCurrentTab('pagos_efectivo'); setMobileMenuOpen(false); }} 
                  className={`mobile-menu-item ${currentTab === 'pagos_efectivo' ? 'active' : ''}`}
                >
                  <Banknote size={14} />
                  <span>Aviso de Ensobrado (Efectivo)</span>
                </button>
                <button 
                  onClick={() => { setCurrentTab('retiros'); setMobileMenuOpen(false); }} 
                  className={`mobile-menu-item ${currentTab === 'retiros' ? 'active' : ''}`}
                >
                  <Truck size={14} />
                  <span>Devoluciones</span>
                </button>
                {(profile?.permisos?.includes('servicios_colaborador') || profile?.cliente_id === 'CB-0006') && (
                  <button 
                    onClick={() => { setCurrentTab('servicios_colaborador'); setMobileMenuOpen(false); }} 
                    className={`mobile-menu-item ${currentTab === 'servicios_colaborador' ? 'active' : ''}`}
                    style={{ color: '#fbbf24' }}
                  >
                    <Wrench size={14} />
                    <span>Mis Servicios y Tarifas</span>
                  </button>
                )}
                <button 
                  onClick={() => {
                    setMobileMenuOpen(false);
                    setShowVincularModal(true);
                  }} 
                  className="mobile-menu-item"
                  style={{ color: 'var(--text-primary)', borderTop: '1px solid rgba(255,255,255,0.08)', marginTop: '4px', paddingTop: '8px' }}
                >
                  <Smartphone size={14} style={{ color: 'var(--accent)' }} />
                  <span>Vincular otro equipo</span>
                </button>
                <button 
                  onClick={async () => {
                    setMobileMenuOpen(false);
                    localStorage.removeItem('b2b_cached_profile');
                    try { sessionStorage.removeItem('b2b_lab_otp_profile'); } catch {}
                    setLabSessionProfile(null);
                    await supabase.auth.signOut();
                  }} 
                  className="mobile-menu-item"
                  style={{ color: '#ef4444' }}
                >
                  <LogOut size={14} />
                  <span>Cerrar Sesión</span>
                </button>
              </div>
            )}
          </div>
        </header>
      )}

      <Sidebar 
        profile={effectiveProfile} 
        currentTab={currentTab} 
        setCurrentTab={setCurrentTab} 
        totalAlerts={totalAlerts}
        onOpenVincularModal={() => setShowVincularModal(true)}
        onSignedOut={() => {
          try { sessionStorage.removeItem('b2b_lab_otp_profile'); } catch {}
          setLabSessionProfile(null);
        }}
      />
      
      <main className="main-content">
        <PortalErrorBoundary resetKey={currentTab} onGoHome={() => setCurrentTab('home')}>
          <Suspense fallback={
          <div className="spinner-container">
            <Loader2 className="spinner" />
            <p style={{ color: 'var(--text-secondary)' }}>Cargando módulo...</p>
          </div>
        }>
          {currentTab === 'home' && (
            <Home 
              setCurrentTab={setCurrentTab} 
              profile={effectiveProfile} 
              tramitesAlerts={tramitesAlerts}
              cart={cart}
              totalAlerts={totalAlerts}
              onOpenVincularModal={() => setShowVincularModal(true)}
              poolModoOperacion={poolModoEfectivo}
            />
          )}
          {currentTab === 'articulos' && (
            <Articulos 
              profile={effectiveProfile} 
              cart={cart}
              addToCart={addToCart}
              removeFromCart={removeFromCart}
              toggleKitInCart={toggleKitInCart}
              clearCart={clearCart}
              setCurrentTab={setCurrentTab}
              onCanToggleIvaChanged={setCanToggleIva}
              openIvaModalTrigger={openIvaModalTrigger}
            />
          )}
          {currentTab === 'pedidos' && (
            <Pedidos 
              profile={effectiveProfile}
              cart={cart}
              addToCart={addToCart}
              removeFromCart={removeFromCart}
              clearCart={clearCart}
              setCurrentTab={setCurrentTab}
              poolModoOperacion={poolModoEfectivo}
            />
          )}
          {currentTab === 'cc' && (
            <CuentaCorriente 
              profile={effectiveProfile} 
              highlightDocId={pendingAction?.doc_id} 
              onClearHighlight={() => setPendingAction(null)} 
            />
          )}
          {currentTab === 'pagos_efectivo' && (
            <PagosEfectivo 
              profile={effectiveProfile}
              onNavigateToCC={() => setCurrentTab('cc')}
              onNavigateToHome={() => setCurrentTab('home')}
            />
          )}
          {currentTab === 'retiros' && (
            <Retiros 
              profile={effectiveProfile} 
            />
          )}
          {currentTab === 'servicios_colaborador' && (
            <ServiciosColaborador 
              profile={effectiveProfile} 
              setCurrentTab={setCurrentTab}
            />
          )}
          {currentTab === 'pool_mayorista' && (
            <PoolMayoristaB2B 
              profile={effectiveProfile}
              poolModoOperacion={poolModoEfectivo}
              onModoOperacionChange={(m) => { if (m) setPoolModoOperacion(m); }}
            />
          )}
        </Suspense>
        </PortalErrorBoundary>
      </main>

      {/* Botón Flotante de WhatsApp para Atención Comercial Directa */}
      <a
        href="https://wa.me/5492216615746?text=Hola!%20Quisiera%20hacer%20una%20consulta%20desde%20el%20Portal%20B2B"
        target="_blank"
        rel="noopener noreferrer"
        onClick={() => registrarAccesoTelemetria('💬 Clic en Botón WhatsApp de Consulta Comercial', profile)}
        title="Enviar consulta por WhatsApp al 221 661-5746"
        style={{
          position: 'fixed',
          bottom: '22px',
          right: '22px',
          width: '54px',
          height: '54px',
          borderRadius: '50%',
          background: 'linear-gradient(135deg, #25D366 0%, #128C7E 100%)',
          color: '#ffffff',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          boxShadow: '0 6px 24px rgba(37, 211, 102, 0.4)',
          zIndex: 999,
          transition: 'all 0.3s cubic-bezier(0.16, 1, 0.3, 1)',
          textDecoration: 'none'
        }}
        className="whatsapp-float-btn"
      >
        <MessageSquare size={26} />
      </a>
      <style>{`
        .whatsapp-float-btn:hover {
          transform: scale(1.1);
          box-shadow: 0 8px 30px rgba(37, 211, 102, 0.6);
        }
      `}</style>

      {/* Modal de Vinculación Rápida de Dispositivo (QR + WhatsApp) */}
      <VincularDispositivoModal 
        isOpen={showVincularModal}
        onClose={() => setShowVincularModal(false)}
        profile={effectiveProfile}
        session={session}
      />
    </div>
  );
}
