import React, { useState, useEffect, useRef } from 'react';
import {
  Loader2,
  Factory,
  Plus,
  CheckCircle2,
  XCircle,
  Truck,
  MessageSquare,
  Wallet,
  Package,
  Pin,
  Mic,
  Square,
  Upload,
  Copy,
  X,
  Trash2,
  Pencil,
  ShieldCheck,
  ChevronDown,
  ChevronUp,
  RotateCcw
} from 'lucide-react';
import Swal from 'sweetalert2';
import { fetchPoolPublic, formatArs, resolvePoolMediaUrl } from '../utils/poolApi';
import PoolMapaPalletSelector from '../components/PoolMapaPalletSelector';
import PoolMediaCaptureBar from '../components/PoolMediaCaptureBar';
import PoolMapaRutaCompulsa from '../components/PoolMapaRutaCompulsa';
import {
  PanelCuentaYArca,
  PanelHistorialTransportes,
  ModalVistaComprador,
  BarraHerramientasCobrosYFacturacion
} from '../components/PoolProductorPanelesOla6';

const PASOS_VIAJE = [
  { num: 1, corto: 'Condiciones' },
  { num: 2, corto: 'Reservas' },
  { num: 3, corto: 'Señas y Despacho' },
  { num: 4, corto: 'Viaje y Recepción' },
  { num: 5, corto: 'Liquidado' }
];

function fmtFechaCorta(iso) {
  if (!iso) return 'A confirmar';
  const s = String(iso);
  const soloFecha = s.match(/^(\d{4})-(\d{2})-(\d{2})(?:$|T00:00:00(?:\.0+)?Z$)/);
  if (soloFecha) {
    const dLocal = new Date(Number(soloFecha[1]), Number(soloFecha[2]) - 1, Number(soloFecha[3]));
    return dLocal.toLocaleDateString('es-AR', { day: '2-digit', month: 'short' });
  }
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'A confirmar';
  return d.toLocaleDateString('es-AR', { day: '2-digit', month: 'short' });
}

function fmtArsEntero(n) {
  const v = Number(n || 0);
  if (!Number.isFinite(v)) return '$ 0';
  return formatArs(Math.round(v));
}

function calcularEtapaFallback(v) {
  if (!v) return 1;
  if (Number(v.etapa_productor) >= 1 && Number(v.etapa_productor) <= 5) {
    return Number(v.etapa_productor);
  }
  const est = String(v.estado || '').toUpperCase();
  const resv = Number(v.cajas_reservadas_activas || 0);
  const minC = Math.max(1, Number(v.cupo_minimo_cajas || 1));
  if (est === 'CERRADA_LIQUIDADA') return 5;
  if (['EN_TRANSITO', 'CERRADA_PREVENTA_EN_TRANSITO', 'EN_TRANSITO_ORIGEN', 'EN_DEPOSITO_LAMDA', 'EN_REPARTO_LOCAL', 'FINALIZADA_PENDIENTE_LIQUIDACION'].includes(est)) {
    return 4;
  }
  if (!v.snapshot_congelado_at) return 1;
  if (String(v.visibilidad_campana || '') === 'ENSAYO_PRIVADO' && !v.conformidad_lote_productor_at && resv === 0) {
    return 1;
  }
  if (Boolean(v.despacho_garantizado_autorizado_at)
      || ['CUPO_ALCANZADO_ABIERTA', 'CONFIRMADA_EN_COBRO', 'CUPO_CONFIRMADO_INTEGRANDO_SENAS', 'LISTA_PARA_DESPACHO', 'DESPACHO_GARANTIZADO_AUTORIZADO'].includes(est)
      || (minC > 1 && resv >= minC)) {
    return 3;
  }
  return 2;
}

function labelEstadoLoteHumano(v) {
  const etapa = calcularEtapaFallback(v);
  const est = String(v?.estado || '').toUpperCase();
  if (etapa === 1) {
    if (v?.snapshot_congelado_at) return 'Listo para tu conformidad';
    return 'Borrador en armado con LAMDA';
  }
  if (etapa === 2) return `Sumando reservas (${v.cajas_reservadas_activas || 0}/${v.cupo_minimo_cajas || v.cupo_maximo_cajas || '-'})`;
  if (etapa === 3) {
    if (v?.despacho_garantizado_autorizado_at || est === 'DESPACHO_GARANTIZADO_AUTORIZADO') return 'Luz verde para despachar';
    return 'Conciliando señas';
  }
  if (etapa === 4) {
    if (est === 'EN_DEPOSITO_LAMDA' || est === 'EN_REPARTO_LOCAL' || est === 'FINALIZADA_PENDIENTE_LIQUIDACION') {
      return 'Recibido en La Plata';
    }
    return 'En viaje a La Plata';
  }
  return 'Liquidado';
}

function labelHitoHumano(h) {
  const tipo = String(h?.tipo_hito || '').toUpperCase();
  const est = String(h?.estado || '').toUpperCase();
  const tipoTxt = tipo === 'SENA'
    ? 'Seña'
    : tipo === 'SALDO_ARRIBO'
      ? 'Saldo al arribo'
      : tipo === 'ANTICIPADO_100'
        ? 'Pago 100% anticipado'
        : tipo === 'PAGO_ARRIBO'
          ? 'Pago al arribo'
          : 'Pago';
  const estTxt = est === 'PREAUDITADO_LAMDA'
    ? 'Controlado por LAMDA ✓'
    : est === 'COMPROBANTE_SUBIDO'
      ? 'Comprobante recibido'
      : est === 'ACREDITADO'
        ? 'Acreditado ✓'
        : est === 'CTA_CTE_AUTORIZADA'
          ? 'Autorizado en Cta. Cte.'
          : est === 'RECHAZADO'
            ? 'Observado'
            : est === 'EXIGIBLE'
              ? 'Esperando transferencia'
              : est === 'BLOQUEADO_ESPERANDO_CUPO'
                ? 'Se habilita al completar el cupo'
                : est === 'BLOQUEADO_ESPERANDO_ARRIBO'
                  ? 'Se habilita al llegar a La Plata'
                  : 'Pendiente';
  return { tipoTxt, estTxt };
}

function labelLogisticaModo(modo) {
  if (modo === 'ASUME_PRODUCTOR_PUESTO_LAMDA') return 'Entrega propia en Depósito LAMDA La Plata';
  if (modo === 'CONTRATA_PRODUCTOR_CON_COMPULSA') return 'Expreso habitual / Pedir presupuestos';
  if (modo === 'COMBINADA_TRAMOS') return 'Logística combinada por tramos';
  return 'LAMDA cotiza y coordina el traslado';
}

function nombreFiscalComprador(obj) {
  const rz = String(obj?.comprador_razon_social || '').trim();
  const nf = String(obj?.comprador_nombre_fantasia || '').trim();
  if (rz && nf && rz.toLowerCase() !== nf.toLowerCase()) return `${rz} (${nf})`;
  return rz || nf || 'Comercio comprador';
}

function crearFormVacio(prod = {}) {
  return {
    producto_nombre: '',
    calibre_categoria: '',
    cosecha: String(new Date().getFullYear()),
    tratamiento_proceso: '',
    vida_util_vencimiento: '',
    tipo_envase: 'Caja 10 kg',
    peso_neto_caja_kg: '10',
    cupo_maximo_cajas: '10',
    cupo_minimo_cajas: '10',
    minimo_sincronizado: true,
    fecha_salida_comprometida: new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10),
    fecha_llegada_estimada: new Date(Date.now() + 10 * 86400000).toISOString().slice(0, 10),
    precio_productor_neto_caja: '',
    alicuota_iva_producto: '10.5',
    porcentaje_sena: String(Number(prod.porcentaje_sena_default || 50)),
    atencion_prod_anticipado_pct: '',
    atencion_prod_vol_min: '',
    atencion_prod_vol_pct: '',
    usar_escalones_avanzados: false,
    precio_prod_anticipado_neto: '',
    precio_prod_sena_neto: '',
    precio_prod_arribo_neto: '',
    modo_contratacion_logistica: 'CONTRATA_LAMDA_INTEGRAL',
    notas_transporte_productor: ''
  };
}

export default function PoolProductorPublico({ path }) {
  const rawPath = path || window.location.pathname || window.location.hash || '';
  const match = rawPath.match(/\/pool\/productor\/([^/?#]+)/i);
  const token = match ? match[1] : '';

  const [loading, setLoading] = useState(true);
  const [portal, setPortal] = useState(null);
  const [errorMsg, setErrorMsg] = useState('');
  const [saving, setSaving] = useState(false);

  const [selectedViajeId, setSelectedViajeId] = useState(null);
  const [verGarantia, setVerGarantia] = useState(false);
  const [verVidriera, setVerVidriera] = useState(false);
  const [verCuentaArca, setVerCuentaArca] = useState(false);
  const [verHistorialTransp, setVerHistorialTransp] = useState(false);
  const [verVistaComprador, setVerVistaComprador] = useState(false);
  const [cruceExtractoRes, setCruceExtractoRes] = useState(null);
  const [verHistorialLiquidados, setVerHistorialLiquidados] = useState(false);
  const [verCondicionesEnEtapa, setVerCondicionesEnEtapa] = useState(false);
  const [verPalletEnEtapa4, setVerPalletEnEtapa4] = useState(false);
  const [expandedHitoId, setExpandedHitoId] = useState(null);

  // Modal de propuesta de lote (Crear / Editar / Duplicar)
  const [modalPropuestaOpen, setModalPropuestaOpen] = useState(false);
  const [editCampanaId, setEditCampanaId] = useState(null);
  const [propForm, setPropForm] = useState(() => crearFormVacio());
  const [propMediaQueue, setPropMediaQueue] = useState([]);

  // Subida de archivos y compulsa directa sobre un lote en Etapa 1
  const [subiendoMediaViaje, setSubiendoMediaViaje] = useState(false);
  const [subiendoMediaVidriera, setSubiendoMediaVidriera] = useState(false);
  const [transpSeleccionados, setTranspSeleccionados] = useState([]);
  const [transpHabitualNombre, setTranspHabitualNombre] = useState('');
  const [transpHabitualContacto, setTranspHabitualContacto] = useState('');
  const [transpHabitualesExtras, setTranspHabitualesExtras] = useState([]);
  const [transpInfoOpenId, setTranspInfoOpenId] = useState(null);
  const [transpEditId, setTranspEditId] = useState(null);
  const [transpEditWa, setTranspEditWa] = useState('');
  const [transpEditEmail, setTranspEditEmail] = useState('');
  const [transpContactoOverrides, setTranspContactoOverrides] = useState({});
  const [compulsaLinks, setCompulsaLinks] = useState([]);
  const [compRetiroForm, setCompRetiroForm] = useState({
    origen_direccion: '',
    origen_lat: null,
    origen_lng: null,
    origen_referencia_acceso: '',
    ventana_retiro_desde: '',
    ventana_retiro_hasta: '',
    ventana_retiro_horario: 'Lunes a Viernes de 08:00 a 16:00 hs'
  });

  // Consultas
  const [replyDrafts, setReplyDrafts] = useState({});
  const [replyFiles, setReplyFiles] = useState({});
  const [recordingForId, setRecordingForId] = useState(null);
  const mediaRecRef = useRef(null);
  const audioChunksRef = useRef([]);

  // Vidriera institucional
  const [vidForm, setVidForm] = useState({
    descripcion_institucional: '',
    planta_proceso_resumen: '',
    rne_numero: '',
    rnpa_resumen: '',
    certificaciones_badges: '',
    video_institucional_url: '',
    sitio_web_instagram: '',
    anos_trayectoria: '',
    direccion_planta: '',
    planta_lat: null,
    planta_lng: null,
    planta_referencia_acceso: '',
    planta_horario_retiro_default: 'Lunes a Viernes de 08:00 a 16:00 hs'
  });
  const [facturasPorOrden, setFacturasPorOrden] = useState({});

  const cargar = async () => {
    try {
      setLoading(true);
      setErrorMsg('');
      const res = await fetchPoolPublic(`/productor/${encodeURIComponent(token)}`);
      const d = res.data || {};
      setPortal(d);
      const vp = d.vidriera || d.productor || {};
      setVidForm({
        descripcion_institucional: vp.descripcion_institucional || '',
        planta_proceso_resumen: vp.planta_proceso_resumen || '',
        rne_numero: vp.rne_numero || '',
        rnpa_resumen: vp.rnpa_resumen || '',
        certificaciones_badges: Array.isArray(vp.certificaciones_badges) ? vp.certificaciones_badges.join(', ') : '',
        video_institucional_url: vp.video_institucional_url || '',
        sitio_web_instagram: vp.sitio_web_instagram || '',
        anos_trayectoria: vp.anos_trayectoria ? String(vp.anos_trayectoria) : '',
        direccion_planta: d.productor?.direccion_planta || '',
        planta_lat: d.productor?.planta_lat !== null && d.productor?.planta_lat !== undefined ? Number(d.productor.planta_lat) : null,
        planta_lng: d.productor?.planta_lng !== null && d.productor?.planta_lng !== undefined ? Number(d.productor.planta_lng) : null,
        planta_referencia_acceso: d.productor?.planta_referencia_acceso || '',
        planta_horario_retiro_default: d.productor?.planta_horario_retiro_default || 'Lunes a Viernes de 08:00 a 16:00 hs'
      });
      setCompRetiroForm((prev) => ({
        origen_direccion: prev.origen_direccion || [d.productor?.direccion_planta, d.productor?.localidad, d.productor?.provincia].filter(Boolean).join(', '),
        origen_lat: prev.origen_lat ?? (d.productor?.planta_lat !== null && d.productor?.planta_lat !== undefined ? Number(d.productor.planta_lat) : null),
        origen_lng: prev.origen_lng ?? (d.productor?.planta_lng !== null && d.productor?.planta_lng !== undefined ? Number(d.productor.planta_lng) : null),
        origen_referencia_acceso: prev.origen_referencia_acceso || d.productor?.planta_referencia_acceso || '',
        ventana_retiro_desde: prev.ventana_retiro_desde || new Date(Date.now() + 3 * 86400000).toISOString().slice(0, 10),
        ventana_retiro_hasta: prev.ventana_retiro_hasta || new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10),
        ventana_retiro_horario: prev.ventana_retiro_horario || d.productor?.planta_horario_retiro_default || 'Lunes a Viernes de 08:00 a 16:00 hs'
      }));
      const viajesLista = d.viajes || [];
      if (viajesLista.length > 0) {
        const focusId = d.focus_campana_id || viajesLista[0].id;
        setSelectedViajeId((prev) => {
          if (prev && viajesLista.some(v => Number(v.id) === Number(prev))) return prev;
          return focusId;
        });
      } else {
        setSelectedViajeId(null);
      }
    } catch (err) {
      setErrorMsg(err.message || 'No se pudo abrir el portal del productor.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (token) cargar();
  }, [token]);

  const prod = portal?.productor || {};
  const depositoLamda = portal?.deposito_lamda || {
    direccion: 'Av. 19 N° 406, La Plata, Buenos Aires',
    lat: -34.9185940,
    lng: -57.9717865,
    horario_recepcion: 'Lunes a Viernes de 08:00 a 15:00 hs',
    referencia_acceso: 'Depósito central LAMDA · Av. 19 entre 40 y 41 (descarga directa en portón)'
  };
  const vidriera = portal?.vidriera || {};
  const vidrieraMedia = portal?.vidriera_media || [];
  const transportistas = portal?.transportistas || [];
  const transportistasCorredor = Array.isArray(portal?.transportistas_corredor)
    ? portal.transportistas_corredor
    : transportistas;
  const transportistasOtros = Array.isArray(portal?.transportistas_otros)
    ? portal.transportistas_otros
    : [];

  const normRaizTransp = (s) => String(s || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\([^)]*\)/g, ' ')
    .replace(/\b(transporte|transportes|expreso|expresos|logistica|cargas|carga|envios|encomiendas|fletes|sucursal|suc|central|de|del|la|las|el|los|y|hijos|s\.?r\.?l\.?|s\.?a\.?s\.?|s\.?a\.?)\b/gi, ' ')
    .replace(/[^a-z0-9]+/g, '');

  const coincidenciaTranspExistente = (() => {
    const qRoot = normRaizTransp(transpHabitualNombre);
    if (!qRoot || qRoot.length < 3) return null;
    for (const t of transportistas) {
      const tRoot = String(t.nombre_normalizado || '').trim().toLowerCase() || normRaizTransp(t.nombre_comercial);
      if (tRoot === qRoot) return t;
      if (qRoot.length >= 4 && tRoot.length >= 4 && (tRoot.includes(qRoot) || qRoot.includes(tRoot))) return t;
    }
    return null;
  })();

  const badgeRolRutaTransp = (t) => {
    const rol = String(t?.rol_ruta || '').toUpperCase();
    if (rol === 'DIRECTO_A_LA_PLATA' || (t?.llega_puerta_la_plata && rol !== 'MULTIRUTA_NACIONAL' && rol !== 'ULTIMA_MILLA_CABA_LP')) {
      return { txt: '📍 Llega a La Plata', bg: '#dcfce7', color: '#166534' };
    }
    if (rol === 'MULTIRUTA_NACIONAL') {
      return { txt: '📍 Red Nacional → LP', bg: '#dbeafe', color: '#1e40af' };
    }
    if (rol === 'TRONCAL_HASTA_CABECERA_CABA') {
      const cab = t?.direccion_cabecera_intermedia ? String(t.direccion_cabecera_intermedia).split('(')[0].trim() : 'CABA';
      return { txt: `🔀 Hasta ${cab}`, bg: '#fef3c7', color: '#92400e' };
    }
    if (rol === 'ULTIMA_MILLA_CABA_LP') {
      return { txt: '🔁 CABA → La Plata', bg: '#ede9fe', color: '#5b21b6' };
    }
    return { txt: 'Ruta a confirmar', bg: '#f1f5f9', color: '#475569' };
  };
  const viajesTodos = portal?.viajes || [];
  const viajesActivos = viajesTodos.filter(v => String(v.estado || '').toUpperCase() !== 'CERRADA_LIQUIDADA');
  const viajesLiquidados = viajesTodos.filter(v => String(v.estado || '').toUpperCase() === 'CERRADA_LIQUIDADA');
  const viajeActivo = viajesTodos.find(v => Number(v.id) === Number(selectedViajeId))
    || viajesActivos[0]
    || (verHistorialLiquidados ? viajesLiquidados[0] : null)
    || null;

  const comisionPct = Number(prod.comision_default_porcentaje || 8);

  const abrirModalCrear = (baseViaje = null) => {
    setEditCampanaId(null);
    setPropMediaQueue([]);
    if (baseViaje) {
      const pBase = Number(baseViaje.precio_productor_neto_caja || baseViaje.precio_prod_anticipado_neto || 0);
      setPropForm({
        ...crearFormVacio(prod),
        producto_nombre: baseViaje.producto_nombre || '',
        calibre_categoria: baseViaje.calibre_categoria || '',
        cosecha: baseViaje.cosecha || String(new Date().getFullYear()),
        tipo_envase: baseViaje.tipo_envase || 'Caja 10 kg',
        peso_neto_caja_kg: String(baseViaje.peso_neto_caja_kg || 10),
        cupo_maximo_cajas: String(baseViaje.cupo_maximo_cajas || 10),
        cupo_minimo_cajas: String(baseViaje.cupo_minimo_cajas || baseViaje.cupo_maximo_cajas || 10),
        minimo_sincronizado: Number(baseViaje.cupo_minimo_cajas || 0) === Number(baseViaje.cupo_maximo_cajas || 0),
        precio_productor_neto_caja: pBase > 0 ? String(pBase) : '',
        alicuota_iva_producto: String(baseViaje.alicuota_iva_producto ?? '10.5'),
        porcentaje_sena: String(Number(baseViaje.porcentaje_sena || 50)),
        modo_contratacion_logistica: baseViaje.modo_contratacion_logistica || 'CONTRATA_LAMDA_INTEGRAL',
        notas_transporte_productor: baseViaje.notas_transporte_productor || ''
      });
    } else {
      setPropForm(crearFormVacio(prod));
    }
    setModalPropuestaOpen(true);
  };

  const abrirModalEditar = (v) => {
    setEditCampanaId(v.id);
    setPropMediaQueue([]);
    const pBase = Number(v.precio_productor_neto_caja || v.precio_prod_anticipado_neto || 0);
    const pAnt = Number(v.precio_prod_anticipado_neto || pBase || 0);
    const pSena = Number(v.precio_prod_sena_neto || pBase || 0);
    const pArr = Number(v.precio_prod_arribo_neto || pBase || 0);
    const tieneEscalonesDiff = pBase > 0 && (pAnt !== pBase || pSena !== pBase || pArr !== pBase);
    setPropForm({
      producto_nombre: v.producto_nombre || '',
      calibre_categoria: v.calibre_categoria || '',
      cosecha: v.cosecha || String(new Date().getFullYear()),
      tratamiento_proceso: v.tratamiento_proceso || '',
      vida_util_vencimiento: v.vida_util_vencimiento || '',
      tipo_envase: v.tipo_envase || 'Caja 10 kg',
      peso_neto_caja_kg: String(v.peso_neto_caja_kg || 10),
      cupo_maximo_cajas: String(v.cupo_maximo_cajas || 10),
      cupo_minimo_cajas: String(v.cupo_minimo_cajas || v.cupo_maximo_cajas || 10),
      minimo_sincronizado: Number(v.cupo_minimo_cajas || 0) === Number(v.cupo_maximo_cajas || 0),
      fecha_salida_comprometida: v.fecha_salida_comprometida ? new Date(v.fecha_salida_comprometida).toISOString().slice(0, 10) : crearFormVacio(prod).fecha_salida_comprometida,
      fecha_llegada_estimada: v.fecha_llegada_estimada ? new Date(v.fecha_llegada_estimada).toISOString().slice(0, 10) : crearFormVacio(prod).fecha_llegada_estimada,
      precio_productor_neto_caja: pBase > 0 ? String(pBase) : '',
      alicuota_iva_producto: String(v.alicuota_iva_producto ?? '10.5'),
      porcentaje_sena: String(Number(v.porcentaje_sena || 50)),
      atencion_prod_anticipado_pct: Number(v.atencion_prod_anticipado_pct || 0) > 0 ? String(v.atencion_prod_anticipado_pct) : '',
      atencion_prod_vol_min: Array.isArray(v.atencion_prod_volumen_json) && v.atencion_prod_volumen_json[0]?.min_cajas
        ? String(v.atencion_prod_volumen_json[0].min_cajas)
        : '',
      atencion_prod_vol_pct: Array.isArray(v.atencion_prod_volumen_json) && v.atencion_prod_volumen_json[0]?.descuento_neto_pct
        ? String(v.atencion_prod_volumen_json[0].descuento_neto_pct)
        : '',
      usar_escalones_avanzados: tieneEscalonesDiff,
      precio_prod_anticipado_neto: pAnt > 0 ? String(pAnt) : '',
      precio_prod_sena_neto: pSena > 0 ? String(pSena) : '',
      precio_prod_arribo_neto: pArr > 0 ? String(pArr) : '',
      modo_contratacion_logistica: v.modo_contratacion_logistica || 'CONTRATA_LAMDA_INTEGRAL',
      notas_transporte_productor: v.notas_transporte_productor || ''
    });
    setModalPropuestaOpen(true);
  };

  const guardarPropuestaSubmit = async (e) => {
    e.preventDefault();
    const cajasTot = Math.max(1, parseInt(propForm.cupo_maximo_cajas, 10) || 10);
    const cajasMin = propForm.minimo_sincronizado
      ? cajasTot
      : Math.min(cajasTot, Math.max(1, parseInt(propForm.cupo_minimo_cajas, 10) || cajasTot));
    const pUnico = Number(propForm.precio_productor_neto_caja || 0);
    if (pUnico <= 0) {
      Swal.fire('Completá tu precio', 'Ingresá cuánto querés recibir limpio (neto sin IVA) por caja.', 'warning');
      return;
    }

    const atAntPct = Math.min(35, Math.max(0, Number(propForm.atencion_prod_anticipado_pct || 0)));
    const atVolMin = parseInt(propForm.atencion_prod_vol_min || 0, 10);
    const atVolPct = Math.min(35, Math.max(0, Number(propForm.atencion_prod_vol_pct || 0)));
    const atVolArr = (atVolMin >= 2 && atVolPct > 0)
      ? [{ min_cajas: atVolMin, descuento_neto_pct: atVolPct }]
      : [];

    const payload = {
      accion: editCampanaId ? 'EDITAR_PROPUESTA_LOTE' : 'CREAR_VIAJE',
      ...(editCampanaId ? { campana_id: editCampanaId } : {}),
      producto_nombre: propForm.producto_nombre.trim(),
      titulo_comercial: `${propForm.producto_nombre.trim()}${propForm.calibre_categoria ? ` · ${propForm.calibre_categoria.trim()}` : ''}`,
      calibre_categoria: propForm.calibre_categoria.trim() || null,
      cosecha: propForm.cosecha.trim() || String(new Date().getFullYear()),
      tratamiento_proceso: propForm.tratamiento_proceso ? propForm.tratamiento_proceso.trim() : '',
      vida_util_vencimiento: propForm.vida_util_vencimiento ? propForm.vida_util_vencimiento.trim() : '',
      tipo_envase: propForm.tipo_envase.trim() || 'Caja 10 kg',
      peso_neto_caja_kg: Number(propForm.peso_neto_caja_kg || 10),
      cupo_maximo_cajas: cajasTot,
      cupo_minimo_cajas: cajasMin,
      fecha_salida_comprometida: propForm.fecha_salida_comprometida,
      fecha_llegada_estimada: propForm.fecha_llegada_estimada,
      precio_productor_neto_caja: pUnico,
      precio_prod_anticipado_neto: propForm.usar_escalones_avanzados && Number(propForm.precio_prod_anticipado_neto) > 0
        ? Number(propForm.precio_prod_anticipado_neto)
        : (atAntPct > 0 ? Math.round(pUnico * (1 - atAntPct / 100) * 100) / 100 : pUnico),
      precio_prod_sena_neto: propForm.usar_escalones_avanzados && Number(propForm.precio_prod_sena_neto) > 0
        ? Number(propForm.precio_prod_sena_neto)
        : pUnico,
      precio_prod_arribo_neto: propForm.usar_escalones_avanzados && Number(propForm.precio_prod_arribo_neto) > 0
        ? Number(propForm.precio_prod_arribo_neto)
        : pUnico,
      atencion_prod_anticipado_pct: atAntPct,
      atencion_prod_volumen_json: atVolArr,
      alicuota_iva_producto: Number(propForm.alicuota_iva_producto),
      porcentaje_sena: Number(propForm.porcentaje_sena || 50),
      regla_activacion_sena: 'AL_COMPLETAR_CUPO',
      modo_contratacion_logistica: propForm.modo_contratacion_logistica,
      notas_transporte_productor: propForm.notas_transporte_productor.trim() || null,
      ...(!editCampanaId ? { visibilidad_campana: 'ENSAYO_PRIVADO' } : {})
    };

    try {
      setSaving(true);
      const r = await fetchPoolPublic(`/productor/${encodeURIComponent(token)}/ficha`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const campIdRes = r.data?.id || editCampanaId;

      if (campIdRes && propMediaQueue.length > 0) {
        for (const item of propMediaQueue) {
          const fd = new FormData();
          fd.append('archivo', item.file);
          fd.append('categoria', item.categoria);
          fd.append('campana_id', String(campIdRes));
          await fetchPoolPublic(`/productor/${encodeURIComponent(token)}/fotos`, {
            method: 'POST',
            body: fd
          });
        }
      }

      setModalPropuestaOpen(false);
      setPropMediaQueue([]);
      setVerVidriera(false);
      if (campIdRes) setSelectedViajeId(campIdRes);
      await cargar();
      Swal.fire({
        icon: 'success',
        title: editCampanaId ? 'Propuesta actualizada' : 'Propuesta guardada en Modo Prueba',
        text: editCampanaId
          ? 'Los cambios quedaron listos para revisar con LAMDA.'
          : 'Solo la ven vos y LAMDA hasta que definan el flete y den el OK para ofrecerla.',
        timer: 2600,
        showConfirmButton: false
      });
    } catch (err) {
      Swal.fire('Revisá los datos', err.message, 'warning');
    } finally {
      setSaving(false);
    }
  };

  const descartarBorrador = async (v) => {
    if (!v) return;
    const conf = await Swal.fire({
      title: `¿Descartar "${v.producto_nombre}"?`,
      text: 'Se quitará de tu panel al instante. No afecta tu presentación de planta ni tus datos.',
      icon: 'warning',
      showCancelButton: true,
      confirmButtonText: 'Sí, descartar',
      cancelButtonText: 'Cancelar',
      confirmButtonColor: '#be123c'
    });
    if (!conf.isConfirmed) return;
    try {
      setSaving(true);
      await fetchPoolPublic(`/productor/${encodeURIComponent(token)}/ficha`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          accion: 'DESCARTAR_BORRADOR_PRODUCTOR',
          campana_id: v.id,
          motivo: 'Descartado por el productor desde su portal'
        })
      });
      setSelectedViajeId(null);
      await cargar();
      Swal.fire({ icon: 'success', title: 'Propuesta descartada', timer: 1600, showConfirmButton: false });
    } catch (err) {
      Swal.fire('No se pudo descartar', err.message, 'error');
    } finally {
      setSaving(false);
    }
  };

  const confirmarConformidadLote = async () => {
    if (!viajeActivo) return;
    try {
      setSaving(true);
      await fetchPoolPublic(`/productor/${encodeURIComponent(token)}/ficha`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ accion: 'CONFORMIDAD_LOTE', campana_id: viajeActivo.id })
      });
      await cargar();
      Swal.fire({
        icon: 'success',
        title: '¡Conformidad registrada!',
        text: 'LAMDA ya sabe que estás de acuerdo con las condiciones de este lote.',
        timer: 2200,
        showConfirmButton: false
      });
    } catch (err) {
      Swal.fire('Error', err.message, 'error');
    } finally {
      setSaving(false);
    }
  };

  const agregarTransporteHabitual = () => {
    const nombre = String(transpHabitualNombre || '').trim();
    if (!nombre) return;
    if (coincidenciaTranspExistente) {
      const idNum = Number(coincidenciaTranspExistente.id);
      setTranspSeleccionados(prev => prev.includes(idNum) ? prev : [...prev, idNum]);
      const waNew = String(transpHabitualContacto || '').trim();
      if (waNew) {
        setTranspContactoOverrides(prev => ({
          ...prev,
          [idNum]: { ...(prev[idNum] || {}), telefono_whatsapp: waNew }
        }));
        guardarAporteContactoTransporte(coincidenciaTranspExistente, { telefono_whatsapp: waNew });
      }
      setTranspHabitualNombre('');
      setTranspHabitualContacto('');
      return;
    }
    setTranspHabitualesExtras((prev) => [
      ...prev,
      {
        nombre_transporte: nombre,
        telefono_whatsapp: String(transpHabitualContacto || '').trim(),
        crear_en_padron: true
      }
    ]);
    setTranspHabitualNombre('');
    setTranspHabitualContacto('');
  };

  const guardarAporteContactoTransporte = async (t, overrideData = null) => {
    const waVal = overrideData ? String(overrideData.telefono_whatsapp || '').trim() : String(transpEditWa || '').trim();
    const emVal = overrideData ? String(overrideData.email || '').trim() : String(transpEditEmail || '').trim();
    if (!waVal && !emVal) return;
    const tId = Number(t.id);
    // Aplicación inmediata en la compulsa actual del productor
    setTranspContactoOverrides(prev => ({
      ...prev,
      [tId]: {
        telefono_whatsapp: waVal || prev[tId]?.telefono_whatsapp || t.telefono_whatsapp || '',
        email: emVal || prev[tId]?.email || t.email || ''
      }
    }));
    setTranspSeleccionados(prev => prev.includes(tId) ? prev : [...prev, tId]);
    try {
      await fetchPoolPublic(`/productor/${encodeURIComponent(token)}/ficha`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          accion: 'APORTAR_CONTACTO_TRANSPORTE',
          transportista_id: tId,
          campana_id: viajeActivo?.id || null,
          compulsa_id: viajeActivo?.compulsa_flete?.compulsa?.id || null,
          telefono_whatsapp: waVal,
          email: emVal
        })
      });
      if (!overrideData) {
        setTranspEditId(null);
        setTranspEditWa('');
        setTranspEditEmail('');
        Swal.fire({
          toast: true,
          position: 'top-end',
          icon: 'success',
          title: 'Contacto aplicado a tu pedido (LAMDA lo revisa para el padrón)',
          timer: 2600,
          showConfirmButton: false
        });
      }
    } catch (err) {
      if (!overrideData) Swal.fire('Error', err.message, 'error');
    }
  };

  const compartirLinkTransporte = async (inv) => {
    const url = inv?.acceso_transporte?.url_portal || '';
    const nom = inv?.cotizacion?.nombre_transporte_snapshot || 'Transporte';
    const texto = `Hola ${nom}! Te compartimos el link con la ubicación exacta de retiro, ventana horaria y datos de la carga para enviarnos tu cotización y fechas de retiro/entrega:\n${url}`;
    if (navigator?.share) {
      try {
        await navigator.share({ title: `Pedido de cotización · ${nom}`, text: texto, url });
        return;
      } catch (_) {}
    }
    try {
      await navigator.clipboard?.writeText(texto);
      Swal.fire({ toast: true, position: 'top-end', icon: 'success', title: 'Invitación copiada', timer: 1800, showConfirmButton: false });
    } catch (_) {}
  };

  const pedirPresupuestosTransporte = async () => {
    if (!viajeActivo) return;
    const lista = [
      ...transpSeleccionados.map(id => {
        const ov = transpContactoOverrides[Number(id)] || {};
        return {
          transportista_id: Number(id),
          ...(ov.telefono_whatsapp ? { contacto_aportado_whatsapp: ov.telefono_whatsapp } : {}),
          ...(ov.email ? { contacto_aportado_email: ov.email } : {})
        };
      }),
      ...transpHabitualesExtras
    ];
    if (String(transpHabitualNombre || '').trim()) {
      lista.push({
        nombre_transporte: String(transpHabitualNombre).trim(),
        telefono_whatsapp: String(transpHabitualContacto || '').trim(),
        crear_en_padron: true
      });
    }
    if (lista.length === 0) {
      lista.push({ nombre_transporte: viajeActivo.notas_transporte_productor || 'Transporte habitual' });
    }
    try {
      setSaving(true);
      const compRes = await fetchPoolPublic(`/productor/${encodeURIComponent(token)}/ficha`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          accion: 'ABRIR_COMPULSA_FLETE',
          campana_id: viajeActivo.id,
          modo_contratacion_logistica: 'CONTRATA_PRODUCTOR_CON_COMPULSA',
          origen_direccion: compRetiroForm.origen_direccion,
          origen_lat: compRetiroForm.origen_lat,
          origen_lng: compRetiroForm.origen_lng,
          origen_referencia_acceso: compRetiroForm.origen_referencia_acceso,
          ventana_retiro_desde: compRetiroForm.ventana_retiro_desde || null,
          ventana_retiro_hasta: compRetiroForm.ventana_retiro_hasta || null,
          ventana_retiro_horario: compRetiroForm.ventana_retiro_horario || null
        })
      });
      const compId = compRes.data?.compulsa?.id;
      const invRes = await fetchPoolPublic(`/productor/${encodeURIComponent(token)}/ficha`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          accion: 'INVITAR_TRANSPORTES_COMPULSA',
          compulsa_id: compId,
          transportistas: lista,
          tramo_cotizado: 'RUTA_COMPLETA'
        })
      });
      setCompulsaLinks(invRes.data?.invitaciones || []);
      setTranspHabitualNombre('');
      setTranspHabitualContacto('');
      setTranspHabitualesExtras([]);
      await cargar();
    } catch (err) {
      Swal.fire('Error', err.message, 'error');
    } finally {
      setSaving(false);
    }
  };

  const elegirOfertaCompulsaProductor = async (compId, opcion) => {
    try {
      setSaving(true);
      await fetchPoolPublic(`/productor/${encodeURIComponent(token)}/ficha`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          accion: 'ADJUDICAR_COMPULSA_FLETE',
          compulsa_id: compId,
          tipo_adjudicacion: opcion.tipo,
          cotizacion_tramo1_id: opcion.cotizacion_tramo1_id,
          cotizacion_tramo2_id: opcion.cotizacion_tramo2_id
        })
      });
      await cargar();
      Swal.fire({ icon: 'success', title: 'Transporte elegido', text: opcion.label, timer: 2000, showConfirmButton: false });
    } catch (err) {
      Swal.fire('Error', err.message, 'error');
    } finally {
      setSaving(false);
    }
  };

  const subirMediaViajeDirecto = async (file, categoria) => {
    if (!viajeActivo || !file) return;
    try {
      setSubiendoMediaViaje(true);
      const fd = new FormData();
      fd.append('archivo', file);
      fd.append('categoria', categoria || 'FOTO_LOTE');
      fd.append('campana_id', String(viajeActivo.id));
      await fetchPoolPublic(`/productor/${encodeURIComponent(token)}/fotos`, {
        method: 'POST',
        body: fd
      });
      await cargar();
      Swal.fire({ toast: true, position: 'top-end', icon: 'success', title: 'Archivo agregado al lote', timer: 1600, showConfirmButton: false });
    } catch (err) {
      Swal.fire('Error al subir archivo', err.message, 'error');
    } finally {
      setSubiendoMediaViaje(false);
    }
  };

  const ampliarCupoViaje = async () => {
    if (!viajeActivo) return;
    const r = await Swal.fire({
      title: 'Sumar más cajas al mismo envío',
      html: '<p style="font-size:0.85rem;color:#475569">Indicá cuántas cajas adicionales querés ofrecer dentro de este mismo viaje.</p>',
      input: 'number',
      inputValue: 5,
      inputAttributes: { min: 1, step: 1 },
      showCancelButton: true,
      confirmButtonText: 'Sumar cajas',
      cancelButtonText: 'Cancelar'
    });
    if (!r.isConfirmed || !Number(r.value)) return;
    try {
      setSaving(true);
      await fetchPoolPublic(`/productor/${encodeURIComponent(token)}/ficha`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          accion: 'AMPLIAR_CUPO',
          campana_id: viajeActivo.id,
          cantidad_cajas_adicionales: Number(r.value),
          descripcion_tramo: 'Cajas adicionales acopladas al viaje'
        })
      });
      await cargar();
      Swal.fire('¡Cupo ampliado!', `Se sumaron ${r.value} caja(s) al lote.`, 'success');
    } catch (err) {
      Swal.fire('Error', err.message, 'error');
    } finally {
      setSaving(false);
    }
  };

  const entregarATransporte = async () => {
    if (!viajeActivo) return;
    const conf = await Swal.fire({
      title: '¿Confirmar entrega al transporte?',
      text: 'Se avisará a LAMDA que las cajas ya salieron de tu planta hacia La Plata.',
      icon: 'question',
      showCancelButton: true,
      confirmButtonText: 'Sí, ya entregué la carga',
      cancelButtonText: 'Todavía no'
    });
    if (!conf.isConfirmed) return;
    try {
      setSaving(true);
      await fetchPoolPublic(`/productor/${encodeURIComponent(token)}/entregar-transporte`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          campana_id: viajeActivo.id,
          cajas_declaradas: viajeActivo.cajas_reservadas_activas || viajeActivo.cupo_maximo_cajas
        })
      });
      await cargar();
      Swal.fire('Despacho registrado', 'Avisamos a LAMDA que la mercadería está en camino.', 'success');
    } catch (err) {
      Swal.fire('Error', err.message, 'error');
    } finally {
      setSaving(false);
    }
  };

  const aprobarPlanillaEnUnClic = async (hitosIdsConfirmados = null) => {
    if (!viajeActivo) return;
    try {
      setSaving(true);
      const r = await fetchPoolPublic(`/productor/${encodeURIComponent(token)}/ficha`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          accion: 'CONFORMIDAD_PLANILLA_PAGOS',
          campana_id: viajeActivo.id,
          facturas_por_orden: facturasPorOrden,
          ...(Array.isArray(hitosIdsConfirmados) && hitosIdsConfirmados.length > 0 ? { hitos_ids_confirmados: hitosIdsConfirmados } : {})
        })
      });
      setCruceExtractoRes(null);
      await cargar();
      Swal.fire('Planilla confirmada', `Se acreditaron ${r.data?.hitos_acreditados || 0} pago(s) y se guardaron los números de factura cargados.`, 'success');
    } catch (err) {
      Swal.fire('Error', err.message, 'error');
    } finally {
      setSaving(false);
    }
  };

  const guardarCuentaBancaria = async (datosCuenta) => {
    try {
      setSaving(true);
      await fetchPoolPublic(`/productor/${encodeURIComponent(token)}/ficha`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ accion: 'ACTUALIZAR_CUENTA_BANCARIA', ...datosCuenta })
      });
      await cargar();
      Swal.fire({ icon: 'success', title: 'Cuenta bancaria guardada', timer: 1800, showConfirmButton: false });
    } catch (err) {
      Swal.fire('No se pudo actualizar', err.message, 'error');
    } finally {
      setSaving(false);
    }
  };

  const guardarArcaDelegado = async (datosArca) => {
    try {
      setSaving(true);
      await fetchPoolPublic(`/productor/${encodeURIComponent(token)}/ficha`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ accion: 'CONFIGURAR_ARCA_DELEGADO', ...datosArca })
      });
      await cargar();
      return true;
    } catch (err) {
      Swal.fire('Error configurando ARCA', err.message, 'error');
      return false;
    } finally {
      setSaving(false);
    }
  };

  const probarArcaDelegado = async () => {
    try {
      setSaving(true);
      const r = await fetchPoolPublic(`/productor/${encodeURIComponent(token)}/ficha`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ accion: 'PROBAR_ARCA_DELEGADO' })
      });
      await cargar();
      Swal.fire(r.data?.ok ? 'Conexión verificada' : 'Revisar delegación', r.data?.mensaje || '', r.data?.ok ? 'success' : 'warning');
    } catch (err) {
      Swal.fire('Error probando ARCA', err.message, 'error');
    } finally {
      setSaving(false);
    }
  };

  const subirExtractoBancario = async (file, onLoaded) => {
    if (!viajeActivo || !file) return;
    try {
      setSaving(true);
      const fd = new FormData();
      fd.append('tipo_upload', 'EXTRACTO_BANCARIO');
      fd.append('campana_id', String(viajeActivo.id));
      fd.append('archivo', file);
      const r = await fetchPoolPublic(`/productor/${encodeURIComponent(token)}/fotos`, { method: 'POST', body: fd });
      setCruceExtractoRes(r.data || null);
      if (typeof onLoaded === 'function') onLoaded(r.data);
    } catch (err) {
      Swal.fire('Error leyendo extracto', err.message, 'error');
    } finally {
      setSaving(false);
    }
  };

  const exportarPaqueteContable = async () => {
    if (!viajeActivo) return;
    try {
      setSaving(true);
      const r = await fetchPoolPublic(`/productor/${encodeURIComponent(token)}/ficha`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ accion: 'EXPORTAR_PAQUETE_CONTABLE', campana_id: viajeActivo.id })
      });
      const url = `${resolvePoolMediaUrl(r.data?.url_publica)}?token=${encodeURIComponent(token)}`;
      window.open(url, '_blank', 'noreferrer');
    } catch (err) {
      Swal.fire('Error exportando Excel', err.message, 'error');
    } finally {
      setSaving(false);
    }
  };

  const subirPdfsFacturasLote = async (files) => {
    if (!viajeActivo || !files?.length) return;
    try {
      setSaving(true);
      let okCount = 0;
      let errCount = 0;
      for (const f of files) {
        const fd = new FormData();
        fd.append('tipo_upload', 'FACTURAS_PDF_LOTE');
        fd.append('campana_id', String(viajeActivo.id));
        fd.append('archivo', f);
        const r = await fetchPoolPublic(`/productor/${encodeURIComponent(token)}/fotos`, { method: 'POST', body: fd });
        okCount += (r.data?.vinculadas || []).length;
        errCount += (r.data?.no_vinculadas || []).length;
      }
      await cargar();
      Swal.fire('Facturas procesadas', `Vinculadas automáticamente: ${okCount}${errCount > 0 ? ` · Sin coincidencia: ${errCount}` : ''}`, okCount > 0 ? 'success' : 'warning');
    } catch (err) {
      Swal.fire('Error subiendo facturas', err.message, 'error');
    } finally {
      setSaving(false);
    }
  };

  const emitirFacturasArcaLote = async () => {
    if (!viajeActivo) return;
    const emitidasIds = new Set((viajeActivo.facturas_arca || []).map(f => Number(f.orden_id)));
    const pend = ordenesActivas.filter(o => !emitidasIds.has(Number(o.id)));
    if (pend.length === 0) return;
    const isLab = Boolean(portal?.arca_config?.es_laboratorio);
    const conf = await Swal.fire({
      title: `⚡ Emitir ${pend.length} factura${pend.length === 1 ? '' : 's'} en ARCA`,
      html: `<div style="text-align:left;font-size:0.82rem;">Se emitirán comprobantes oficiales usando tu Punto de Venta Web Services <strong>PV ${String(portal?.arca_config?.pto_vta_ws || 0).padStart(5, '0')}</strong> (sin pedirte Clave Fiscal):<ul style="margin:6px 0 0 18px;">${pend.slice(0, 6).map(o => `<li>${nombreFiscalComprador(o)} · CUIT ${o.comprador_cuit}</li>`).join('')}${pend.length > 6 ? `<li>...y ${pend.length - 6} más</li>` : ''}</ul>${isLab ? '<div style="margin-top:8px;background:#fef3c7;color:#92400e;padding:5px 8px;border-radius:6px;font-weight:700;">🧪 Modo Laboratorio: se simularán CAEs 79999... sin contactar a ARCA real.</div>' : ''}</div>`,
      showCancelButton: true,
      confirmButtonText: 'Sí, emitir en ARCA',
      cancelButtonText: 'Cancelar',
      confirmButtonColor: '#059669'
    });
    if (!conf.isConfirmed) return;
    try {
      setSaving(true);
      const r = await fetchPoolPublic(`/productor/${encodeURIComponent(token)}/ficha`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ accion: 'EMITIR_FACTURAS_LOTE_ARCA', campana_id: viajeActivo.id, confirmacion_expresa: true })
      });
      await cargar();
      Swal.fire('Emisión completada', r.data?.mensaje || '', (r.data?.emitidas || []).length > 0 ? 'success' : 'warning');
    } catch (err) {
      Swal.fire('No se pudo emitir', err.message, 'error');
    } finally {
      setSaving(false);
    }
  };

  const descargarZipFacturasLote = async () => {
    if (!viajeActivo) return;
    try {
      setSaving(true);
      const r = await fetchPoolPublic(`/productor/${encodeURIComponent(token)}/ficha`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ accion: 'GENERAR_ZIP_FACTURAS_LOTE', campana_id: viajeActivo.id })
      });
      const url = `${resolvePoolMediaUrl(r.data?.url_publica)}?token=${encodeURIComponent(token)}`;
      window.open(url, '_blank', 'noreferrer');
    } catch (err) {
      Swal.fire('Error generando ZIP', err.message, 'error');
    } finally {
      setSaving(false);
    }
  };

  const descargarPdfLiquidacion = async () => {
    if (!viajeActivo) return;
    try {
      setSaving(true);
      const r = await fetchPoolPublic(`/productor/${encodeURIComponent(token)}/ficha`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ accion: 'GENERAR_PDF_LIQUIDACION_PRODUCTOR', campana_id: viajeActivo.id })
      });
      const url = `${resolvePoolMediaUrl(r.data?.url_publica)}?token=${encodeURIComponent(token)}`;
      window.open(url, '_blank', 'noreferrer');
    } catch (err) {
      Swal.fire('Error generando Liquidación PDF', err.message, 'error');
    } finally {
      setSaving(false);
    }
  };

  const validarHito = async (hito, accion) => {
    if (!viajeActivo) return;
    let motivo = '';
    let facturaNro = facturasPorOrden[String(hito.orden_id)] || '';
    if (accion === 'RECHAZAR') {
      const r = await Swal.fire({
        title: 'Contanos qué hay que revisar',
        input: 'text',
        inputPlaceholder: 'Ej: El monto no coincide con lo que ingresó en la cuenta...',
        showCancelButton: true,
        confirmButtonText: 'Enviar observación',
        cancelButtonText: 'Cancelar'
      });
      if (!r.isConfirmed || !r.value || String(r.value).trim().length < 5) return;
      motivo = r.value.trim();
    } else if (accion === 'LIBERAR_PAGO' && !facturaNro) {
      const r = await Swal.fire({
        title: 'N° de factura emitida al comprador (opcional)',
        input: 'text',
        inputPlaceholder: 'Ej: FC-A-0003-00001890',
        showCancelButton: true,
        confirmButtonText: 'Acreditar pago',
        cancelButtonText: 'Cancelar'
      });
      if (!r.isConfirmed) return;
      facturaNro = r.value || '';
    }
    try {
      setSaving(true);
      await fetchPoolPublic(`/productor/${encodeURIComponent(token)}/ordenes/${hito.orden_id}/validar-pago`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ accion, hito_id: hito.id, motivo, factura_productor_nro: facturaNro })
      });
      await cargar();
    } catch (err) {
      Swal.fire('Error', err.message, 'error');
    } finally {
      setSaving(false);
    }
  };

  const toggleGrabacionAudio = async (consultaId) => {
    if (recordingForId === consultaId && mediaRecRef.current) {
      mediaRecRef.current.stop();
      setRecordingForId(null);
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const recorder = new MediaRecorder(stream);
      audioChunksRef.current = [];
      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) audioChunksRef.current.push(ev.data);
      };
      recorder.onstop = () => {
        stream.getTracks().forEach(t => t.stop());
        const blob = new Blob(audioChunksRef.current, { type: recorder.mimeType || 'audio/webm' });
        const file = new File([blob], `audio_productor_${Date.now()}.webm`, { type: blob.type });
        setReplyFiles(prev => ({ ...prev, [consultaId]: file }));
      };
      recorder.start();
      mediaRecRef.current = recorder;
      setRecordingForId(consultaId);
    } catch (_) {
      Swal.fire('Micrófono no disponible', 'Podés adjuntar un audio, foto o video desde tu dispositivo.', 'info');
    }
  };

  const responderConsulta = async (consultaId) => {
    if (!viajeActivo) return;
    const texto = String(replyDrafts[consultaId] || '').trim();
    const file = replyFiles[consultaId] || null;
    if (!texto && !file) return;
    try {
      setSaving(true);
      if (file) {
        const fd = new FormData();
        fd.append('campana_id', String(viajeActivo.id));
        fd.append('consulta_id', String(consultaId));
        fd.append('texto_respuesta', texto);
        fd.append('archivo', file);
        await fetchPoolPublic(`/productor/${encodeURIComponent(token)}/fotos`, { method: 'POST', body: fd });
      } else {
        await fetchPoolPublic(`/productor/${encodeURIComponent(token)}/ficha`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            accion: 'RESPONDER_CONSULTA',
            campana_id: viajeActivo.id,
            consulta_id: consultaId,
            texto_respuesta: texto
          })
        });
      }
      setReplyDrafts(prev => ({ ...prev, [consultaId]: '' }));
      setReplyFiles(prev => ({ ...prev, [consultaId]: null }));
      await cargar();
    } catch (err) {
      Swal.fire('Error', err.message, 'error');
    } finally {
      setSaving(false);
    }
  };

  const toggleFijarConsulta = async (q) => {
    if (!viajeActivo) return;
    try {
      setSaving(true);
      await fetchPoolPublic(`/productor/${encodeURIComponent(token)}/ficha`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          accion: 'FIJAR_CONSULTA',
          campana_id: viajeActivo.id,
          consulta_id: q.id,
          fijada: !q.fijada
        })
      });
      await cargar();
    } catch (err) {
      Swal.fire('Error', err.message, 'error');
    } finally {
      setSaving(false);
    }
  };

  const guardarVidriera = async (e) => {
    e.preventDefault();
    try {
      setSaving(true);
      await fetchPoolPublic(`/productor/${encodeURIComponent(token)}/ficha`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          accion: 'ACTUALIZAR_VIDRIERA',
          ...vidForm,
          anos_trayectoria: vidForm.anos_trayectoria ? Number(vidForm.anos_trayectoria) : null
        })
      });
      await cargar();
      Swal.fire({ icon: 'success', title: 'Presentación guardada', timer: 1600, showConfirmButton: false });
    } catch (err) {
      Swal.fire('Error guardando presentación', err.message, 'error');
    } finally {
      setSaving(false);
    }
  };

  const subirMediaVidrieraDirecto = async (file, categoria) => {
    if (!file) return;
    try {
      setSubiendoMediaVidriera(true);
      const fd = new FormData();
      fd.append('archivo', file);
      fd.append('categoria', categoria || 'FOTO_PLANTA_PRODUCTOR');
      fd.append('es_vidriera_productor', '1');
      await fetchPoolPublic(`/productor/${encodeURIComponent(token)}/fotos`, { method: 'POST', body: fd });
      await cargar();
      Swal.fire({ toast: true, position: 'top-end', icon: 'success', title: 'Archivo agregado a tu planta', timer: 1600, showConfirmButton: false });
    } catch (err) {
      Swal.fire('Error subiendo archivo', err.message, 'error');
    } finally {
      setSubiendoMediaVidriera(false);
    }
  };

  if (loading && !portal) {
    return (
      <div className="pmprod-page" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
        <Loader2 className="spinner" size={32} style={{ color: '#047857' }} />
      </div>
    );
  }

  if (errorMsg) {
    return (
      <div className="pmprod-page" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
        <div className="pmprod-card" style={{ maxWidth: '420px', width: '100%', textAlign: 'center', borderColor: '#fecdd3' }}>
          <XCircle size={36} style={{ margin: '0 auto', color: '#e11d48' }} />
          <div style={{ fontWeight: 800, fontSize: '1.05rem' }}>No pudimos abrir tu espacio</div>
          <div style={{ fontSize: '0.86rem', color: '#475569' }}>{errorMsg}</div>
        </div>
      </div>
    );
  }

  // Cálculos en vivo para el asistente de propuesta
  const propCajasTot = Math.max(1, parseInt(propForm.cupo_maximo_cajas, 10) || 10);
  const propCajasMin = propForm.minimo_sincronizado
    ? propCajasTot
    : Math.min(propCajasTot, Math.max(1, parseInt(propForm.cupo_minimo_cajas, 10) || propCajasTot));
  const propKgCaja = Math.max(0.1, Number(propForm.peso_neto_caja_kg || 10));
  const propKgTot = Math.round(propCajasTot * propKgCaja * 10) / 10;
  const propNetoCaja = Number(propForm.precio_productor_neto_caja || 0);
  const propIvaPct = Number(propForm.alicuota_iva_producto || 0);
  const propSenaPct = Math.min(95, Math.max(5, Number(propForm.porcentaje_sena || 50)));
  const propNetoLote = propNetoCaja * propCajasTot;
  const propFinalLoteMin = (propNetoCaja * propCajasMin) * (1 + propIvaPct / 100);
  const propSenaGarantizada = propFinalLoteMin * (propSenaPct / 100);

  // Datos del viaje activo
  const etapaActual = viajeActivo ? calcularEtapaFallback(viajeActivo) : 0;
  const esEnsayoPrivado = viajeActivo?.visibilidad_campana === 'ENSAYO_PRIVADO';
  const despachoAutorizado = Boolean(
    viajeActivo?.despacho_garantizado_autorizado_at
    || viajeActivo?.estado === 'DESPACHO_GARANTIZADO_AUTORIZADO'
  );
  const congelado = Boolean(viajeActivo?.snapshot_congelado_at);
  const ordenesActivas = (viajeActivo?.ordenes || []).filter(o => !String(o.estado || '').startsWith('CANCELADA'));
  const hitosTodos = viajeActivo?.hitos_pago || [];
  const hitosPreauditados = hitosTodos.filter(h => h.estado === 'PREAUDITADO_LAMDA');
  const hitosPendientes = hitosTodos.filter(h => ['COMPROBANTE_SUBIDO', 'PREAUDITADO_LAMDA', 'EXIGIBLE', 'RECHAZADO'].includes(h.estado));
  const hitosAcreditados = hitosTodos.filter(h => ['ACREDITADO', 'CTA_CTE_AUTORIZADA'].includes(h.estado));
  const tienePagosAcreditados = hitosAcreditados.length > 0 || ordenesActivas.some(o => Boolean(o.liberado_para_despacho));
  const consultasViaje = viajeActivo?.consultas || [];
  const netoCajaViaje = Number(viajeActivo?.precio_productor_neto_caja || viajeActivo?.precio_prod_anticipado_neto || 0);
  const cajasTotViaje = Number(viajeActivo?.cupo_maximo_cajas || viajeActivo?.cupo_minimo_cajas || 10);
  const cajasMinViaje = Number(viajeActivo?.cupo_minimo_cajas || cajasTotViaje);
  const ivaViaje = Number(viajeActivo?.alicuota_iva_producto ?? 10.5);
  const pctSenaViaje = Number(viajeActivo?.porcentaje_sena || 50);
  const kgTotViaje = Math.round(cajasTotViaje * Number(viajeActivo?.peso_neto_caja_kg || 10) * 10) / 10;
  const esModoAFacturaUnica = viajeActivo?.modo_facturacion_pool !== 'MODO_B_DESDOBLADA_PRODUCTOR_LAMDA';

  const renderPlanillaPagos = (tituloSeccion = 'Planilla de cobros y facturas') => {
    const facPorOrd = new Map((viajeActivo?.facturas_arca || []).map(f => [Number(f.orden_id), f]));
    return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.65rem' }}>
      <BarraHerramientasCobrosYFacturacion
        viaje={viajeActivo}
        arcaConfig={portal?.arca_config}
        saving={saving}
        cruceResult={cruceExtractoRes}
        onSubirExtracto={subirExtractoBancario}
        onConfirmarCruce={(ids) => aprobarPlanillaEnUnClic(ids)}
        onLimpiarCruce={() => setCruceExtractoRes(null)}
        onExportarPaquete={exportarPaqueteContable}
        onSubirPdfsFacturas={subirPdfsFacturasLote}
        onEmitirArcaLote={emitirFacturasArcaLote}
        onDescargarZip={descargarZipFacturasLote}
        onAbrirCuentaArca={() => { setVerCuentaArca(true); setVerVidriera(false); setVerHistorialTransp(false); }}
      />

      {hitosPreauditados.length > 0 && (
        <div className="pmprod-card" style={{ background: '#f5f3ff', borderColor: '#c4b5fd' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem' }}>
            <div>
              <div style={{ fontWeight: 800, fontSize: '0.88rem', color: '#4c1d95' }}>
                Planilla controlada por LAMDA ({hitosPreauditados.length} pago{hitosPreauditados.length === 1 ? '' : 's'})
              </div>
              <div style={{ fontSize: '0.76rem', color: '#5b21b6' }}>
                Ya verificamos montos, CUIT y comprobantes. Podés cargar el N° de factura y confirmar todo en 1 clic.
              </div>
            </div>
            <button type="button" disabled={saving} onClick={() => aprobarPlanillaEnUnClic()} className="pmprod-btn pmprod-btn-primary">
              <CheckCircle2 size={14} /> Confirmar planilla en 1 clic
            </button>
          </div>
        </div>
      )}

      {hitosPendientes.length === 0 && hitosAcreditados.length === 0 && (
        <div className="pmprod-card" style={{ color: '#64748b', fontSize: '0.84rem', textAlign: 'center' }}>
          Aún no hay transferencias cargadas en esta instancia. LAMDA te avisará apenas entren comprobantes verificados.
        </div>
      )}

      {hitosPendientes.length > 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
          <div style={{ fontSize: '0.74rem', fontWeight: 800, color: '#475569', textTransform: 'uppercase' }}>{tituloSeccion}</div>
          {hitosPendientes.map((h) => {
            const { tipoTxt, estTxt } = labelHitoHumano(h);
            const isOpen = expandedHitoId === h.id;
            return (
              <div key={h.id} className="pmprod-order-row">
                <button
                  type="button"
                  onClick={() => setExpandedHitoId(prev => prev === h.id ? null : h.id)}
                  className="pmprod-order-row-head"
                >
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div style={{ fontWeight: 800, fontSize: '0.84rem', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {nombreFiscalComprador(h)}
                    </div>
                    <div style={{ fontSize: '0.72rem', color: '#64748b' }}>
                      CUIT {h.comprador_cuit || '-'} · {h.cantidad_cajas} cj · {tipoTxt}
                    </div>
                  </div>
                  <div style={{ textAlign: 'right', flexShrink: 0, display: 'flex', alignItems: 'center', gap: '0.45rem' }}>
                    <div>
                      <div style={{ fontWeight: 900, fontSize: '0.88rem' }}>{formatArs(h.monto_final)}</div>
                      <span
                        className="pmprod-pill"
                        style={{
                          fontSize: '0.66rem',
                          padding: '1px 7px',
                          background: h.estado === 'PREAUDITADO_LAMDA' ? '#ede9fe' : (h.estado === 'COMPROBANTE_SUBIDO' ? '#fef3c7' : '#f1f5f9'),
                          color: h.estado === 'PREAUDITADO_LAMDA' ? '#5b21b6' : (h.estado === 'COMPROBANTE_SUBIDO' ? '#92400e' : '#475569')
                        }}
                      >
                        {estTxt}
                      </span>
                    </div>
                    <span style={{ fontSize: '0.72rem', color: '#64748b', fontWeight: 700 }}>{isOpen ? '▴' : '▾'}</span>
                  </div>
                </button>

                {isOpen && (
                  <div className="pmprod-order-row-body">
                    <div style={{ fontSize: '0.76rem', color: '#475569' }}>
                      Orden <strong>{h.codigo_orden}</strong> · {h.comprador_condicion_iva || 'RI'}
                      {Number(h.monto_facturable_productor_final || 0) > 0 && (
                        <> · Monto a facturar por vos: <strong style={{ color: '#0369a1' }}>{formatArs(h.monto_facturable_productor_final)}</strong></>
                      )}
                    </div>
                    {h.comprobante_url && (
                      <div style={{ fontSize: '0.76rem' }}>
                        <a href={`${resolvePoolMediaUrl(h.comprobante_url)}?token=${encodeURIComponent(token)}`} target="_blank" rel="noreferrer" style={{ color: '#0369a1', fontWeight: 700 }}>
                          Ver comprobante adjunto →
                        </a>
                        {h.comprobante_referencia && <span style={{ marginLeft: '8px', color: '#64748b' }}>Ref: {h.comprobante_referencia}</span>}
                      </div>
                    )}
                    <div style={{ display: 'flex', gap: '0.45rem', flexWrap: 'wrap', alignItems: 'center' }}>
                      <input
                        type="text"
                        placeholder="N° factura emitida (opcional)"
                        value={facturasPorOrden[String(h.orden_id)] ?? h.factura_productor_nro ?? ''}
                        onChange={(e) => setFacturasPorOrden(prev => ({ ...prev, [String(h.orden_id)]: e.target.value }))}
                        className="pmprod-input"
                        style={{ maxWidth: '215px', padding: '0.4rem 0.6rem', fontSize: '0.78rem' }}
                      />
                      <button type="button" disabled={saving} onClick={() => validarHito(h, 'LIBERAR_PAGO')} className="pmprod-btn pmprod-btn-primary" style={{ flex: 1 }}>
                        <CheckCircle2 size={14} /> Confirmar acreditación
                      </button>
                      <button type="button" disabled={saving} onClick={() => validarHito(h, 'RECHAZAR')} className="pmprod-btn pmprod-btn-danger">
                        Observar
                      </button>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {hitosAcreditados.length > 0 && (
        <div className="pmprod-card">
          <div style={{ fontSize: '0.74rem', fontWeight: 800, color: '#065f46', textTransform: 'uppercase' }}>
            Pagos ya acreditados ({hitosAcreditados.length})
          </div>
          {hitosAcreditados.map((h) => {
            const { tipoTxt } = labelHitoHumano(h);
            const facObj = facPorOrd.get(Number(h.orden_id));
            return (
              <div key={h.id} style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.8rem', paddingTop: '6px', borderTop: '1px solid #f1f5f9', gap: '0.5rem', flexWrap: 'wrap' }}>
                <span>
                  <strong>{nombreFiscalComprador(h)}</strong> · CUIT {h.comprador_cuit || '-'} · {tipoTxt} ({h.cantidad_cajas} cj)
                  {(facObj?.numero_comprobante_fmt || h.factura_productor_nro) ? ` · FC ${facObj?.numero_comprobante_fmt || h.factura_productor_nro}` : ''}
                  {facObj?.pdf_url && (
                    <> · <a href={`${resolvePoolMediaUrl(facObj.pdf_url)}?token=${encodeURIComponent(token)}`} target="_blank" rel="noreferrer" style={{ color: '#0369a1', fontWeight: 700 }}>Ver PDF</a></>
                  )}
                </span>
                <span style={{ fontWeight: 800, color: '#047857', whiteSpace: 'nowrap' }}>{formatArs(h.monto_final)} ✓</span>
              </div>
            );
          })}
        </div>
      )}
    </div>
    );
  };

  const renderBloqueCondiciones = () => (
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(230px, 1fr))', gap: '0.7rem' }}>
      <div className="pmprod-card" style={{ background: '#f8fafc' }}>
        <div style={{ fontSize: '0.72rem', fontWeight: 800, color: '#64748b', textTransform: 'uppercase' }}>Mercadería ofrecida</div>
        <div style={{ fontWeight: 800, fontSize: '0.95rem' }}>{viajeActivo.producto_nombre}</div>
        <div style={{ fontSize: '0.8rem', color: '#475569' }}>
          {viajeActivo.calibre_categoria ? `${viajeActivo.calibre_categoria} · ` : ''}{viajeActivo.tipo_envase} ({Number(viajeActivo.peso_neto_caja_kg || 10)} kg)
        </div>
        <div style={{ fontSize: '0.8rem', color: '#334155' }}>
          <strong>{cajasTotViaje} cajas ({kgTotViaje} kg)</strong> · Mínimo para activar salida: <strong>{cajasMinViaje} cj</strong>
        </div>
        <div style={{ fontSize: '0.78rem', color: '#64748b' }}>
          Salida estimada: {fmtFechaCorta(viajeActivo.fecha_salida_comprometida)} · Arribo La Plata: {fmtFechaCorta(viajeActivo.fecha_llegada_estimada)}
        </div>
      </div>

      <div className="pmprod-card" style={{ background: '#ecfdf5', borderColor: '#a7f3d0' }}>
        <div style={{ fontSize: '0.72rem', fontWeight: 800, color: '#065f46', textTransform: 'uppercase' }}>Tu neto limpio en mano</div>
        {netoCajaViaje > 0 ? (
          <>
            <div style={{ fontWeight: 900, fontSize: '1.15rem', color: '#064e3b' }}>
              {fmtArsEntero(netoCajaViaje)} <span style={{ fontSize: '0.78rem', fontWeight: 700 }}>+ IVA {ivaViaje}% / caja</span>
            </div>
            <div style={{ fontSize: '0.8rem', color: '#065f46' }}>
              Lote completo ({cajasTotViaje} cj): <strong>{fmtArsEntero(netoCajaViaje * cajasTotViaje)} netos + IVA</strong>
            </div>
            <div style={{ fontSize: '0.74rem', color: '#047857' }}>
              El flete a La Plata y la gestión LAMDA ({comisionPct}%) se suman arriba al comprador; no se descuentan de tu mano.
            </div>
          </>
        ) : (
          <div style={{ fontSize: '0.82rem', color: '#065f46' }}>Pendiente de definir tu valor neto por caja.</div>
        )}
      </div>

      <div className="pmprod-card" style={{ background: '#f8fafc' }}>
        <div style={{ fontSize: '0.72rem', fontWeight: 800, color: '#64748b', textTransform: 'uppercase' }}>Cómo viaja y cómo se factura</div>
        <div style={{ fontSize: '0.82rem', fontWeight: 700, color: '#0f172a' }}>
          {labelLogisticaModo(viajeActivo.modo_contratacion_logistica)}
        </div>
        {viajeActivo.notas_transporte_productor && (
          <div style={{ fontSize: '0.76rem', color: '#0369a1' }}>Nota: {viajeActivo.notas_transporte_productor}</div>
        )}
        {(viajeActivo.flete_tramos || []).length > 0 && (
          <div style={{ fontSize: '0.76rem', color: '#334155', display: 'flex', flexDirection: 'column', gap: '2px' }}>
            {viajeActivo.flete_tramos.map((t) => (
              <div key={t.id}>• {t.nombre_transporte}: {t.origen_texto} → {t.destino_texto}</div>
            ))}
          </div>
        )}
        <div style={{ fontSize: '0.76rem', color: '#475569', borderTop: '1px solid #e2e8f0', paddingTop: '6px' }}>
          Facturación: <strong>{esModoAFacturaUnica ? 'Directa tuya (100% al comprador)' : 'Desdoblada (Vos tu mercadería · LAMDA logística)'}</strong>
        </div>
      </div>

      <div className="pmprod-card" style={{ background: '#f8fafc' }}>
        <div style={{ fontSize: '0.72rem', fontWeight: 800, color: '#64748b', textTransform: 'uppercase' }}>Tus garantías de cobro</div>
        <div style={{ fontSize: '0.8rem', color: '#334155', lineHeight: 1.45 }}>
          • Primero se reúnen <strong>{cajasMinViaje} cajas</strong> con reservas firmes y CUIT.<br />
          • Antes de mover una caja, LAMDA concilia el <strong>{pctSenaViaje}% de seña</strong>.<br />
          • El saldo restante se cobra antes de entregar en La Plata.
        </div>
      </div>
    </div>
  );

  const renderBloqueConsultas = () => {
    if (consultasViaje.length === 0) return null;
    return (
      <div className="pmprod-card">
        <div style={{ fontWeight: 800, fontSize: '0.9rem', display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
          <MessageSquare size={15} style={{ color: '#047857' }} /> Consultas de comercios ({consultasViaje.length})
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.65rem' }}>
          {consultasViaje.map((q) => (
            <div key={q.id} style={{ border: '1px solid #e2e8f0', borderRadius: '10px', padding: '0.7rem', display: 'flex', flexDirection: 'column', gap: '0.45rem' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '0.5rem' }}>
                <div>
                  <div style={{ fontSize: '0.72rem', fontWeight: 700, color: '#64748b', display: 'flex', gap: '6px', alignItems: 'center' }}>
                    <span>{q.autor_publico_alias}</span>
                    {q.fijada && <span className="pmprod-pill" style={{ background: '#fef3c7', color: '#92400e' }}>Destacada</span>}
                  </div>
                  <div style={{ fontSize: '0.88rem', fontWeight: 700, marginTop: '2px' }}>{q.pregunta_texto}</div>
                </div>
                <button type="button" onClick={() => toggleFijarConsulta(q)} className="pmprod-btn" style={{ padding: '0.3rem 0.6rem', fontSize: '0.72rem' }}>
                  <Pin size={12} /> {q.fijada ? 'Quitar' : 'Destacar'}
                </button>
              </div>
              {(q.respuestas || []).map((r) => (
                <div key={r.id} style={{ background: '#ecfdf5', border: '1px solid #a7f3d0', borderRadius: '8px', padding: '0.55rem 0.7rem', fontSize: '0.8rem' }}>
                  <div style={{ fontSize: '0.72rem', fontWeight: 800, color: '#065f46' }}>{r.autor_label}</div>
                  {r.texto_respuesta && <div style={{ color: '#1e293b', whiteSpace: 'pre-line' }}>{r.texto_respuesta}</div>}
                </div>
              ))}
              <textarea
                rows={2}
                value={replyDrafts[q.id] || ''}
                onChange={(e) => setReplyDrafts(prev => ({ ...prev, [q.id]: e.target.value }))}
                placeholder="Respondé con claridad para todos los compradores..."
                className="pmprod-textarea"
              />
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.45rem' }}>
                <div style={{ display: 'flex', gap: '0.4rem', alignItems: 'center', flexWrap: 'wrap' }}>
                  <label className="pmprod-btn" style={{ padding: '0.35rem 0.6rem', fontSize: '0.74rem' }}>
                    <Upload size={12} /> Adjuntar
                    <input type="file" accept="image/*,video/*,audio/*" style={{ display: 'none' }} onChange={(e) => setReplyFiles(prev => ({ ...prev, [q.id]: e.target.files?.[0] || null }))} />
                  </label>
                  <button
                    type="button"
                    onClick={() => toggleGrabacionAudio(q.id)}
                    className={`pmprod-btn ${recordingForId === q.id ? 'pmprod-btn-danger' : ''}`}
                    style={{ padding: '0.35rem 0.6rem', fontSize: '0.74rem' }}
                  >
                    {recordingForId === q.id ? <><Square size={11} /> Detener</> : <><Mic size={11} /> Audio</>}
                  </button>
                  {replyFiles[q.id] && <span style={{ fontSize: '0.72rem', color: '#047857', fontWeight: 700 }}>{replyFiles[q.id].name}</span>}
                </div>
                <button
                  type="button"
                  disabled={saving || (!replyDrafts[q.id] && !replyFiles[q.id])}
                  onClick={() => responderConsulta(q.id)}
                  className="pmprod-btn pmprod-btn-primary"
                  style={{ padding: '0.4rem 0.8rem', fontSize: '0.78rem' }}
                >
                  Responder
                </button>
              </div>
            </div>
          ))}
        </div>
      </div>
    );
  };

  return (
    <div className="pmprod-page">
      <div className="pmprod-container">
        {/* Cabecera sobria en idioma de productor */}
        <header className="pmprod-header">
          <div className="pmprod-brand-wrap">
            <div className="pmprod-icon-box">
              <Factory size={20} />
            </div>
            <div>
              <div className="pmprod-brand-title">{prod.nombre_marca || prod.razon_social}</div>
              <div className="pmprod-meta-pills">
                <span>{prod.razon_social}{prod.localidad ? ` · ${prod.localidad}${prod.provincia ? `, ${prod.provincia}` : ''}` : ''}</span>
              </div>
            </div>
          </div>

          <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap', alignItems: 'center' }}>
            <button
              type="button"
              onClick={() => setVerGarantia(v => !v)}
              className={`pmprod-btn ${verGarantia ? 'pmprod-btn-dark' : ''}`}
              style={{ fontSize: '0.78rem', padding: '0.42rem 0.7rem' }}
            >
              <ShieldCheck size={14} /> Garantía
            </button>
            <button
              type="button"
              onClick={() => { setVerVidriera(v => !v); setVerCuentaArca(false); setVerHistorialTransp(false); }}
              className={`pmprod-btn ${verVidriera ? 'pmprod-btn-dark' : ''}`}
              style={{ fontSize: '0.78rem', padding: '0.42rem 0.7rem' }}
            >
              🏛️ Mi Planta
            </button>
            <button
              type="button"
              onClick={() => { setVerCuentaArca(v => !v); setVerVidriera(false); setVerHistorialTransp(false); }}
              className={`pmprod-btn ${verCuentaArca ? 'pmprod-btn-dark' : ''}`}
              style={{ fontSize: '0.78rem', padding: '0.42rem 0.7rem' }}
            >
              🏦 Cuenta y ARCA
            </button>
            <button
              type="button"
              onClick={() => { setVerHistorialTransp(v => !v); setVerVidriera(false); setVerCuentaArca(false); }}
              className={`pmprod-btn ${verHistorialTransp ? 'pmprod-btn-dark' : ''}`}
              style={{ fontSize: '0.78rem', padding: '0.42rem 0.7rem' }}
            >
              📚 Transportes
            </button>
            <button
              type="button"
              onClick={() => setVerVistaComprador(true)}
              className="pmprod-btn"
              style={{ fontSize: '0.78rem', padding: '0.42rem 0.7rem', borderColor: '#0284c7', color: '#0369a1' }}
            >
              👁️ Vista Comprador
            </button>
            {viajesActivos.length > 0 && prod.puede_publicar_autonomo !== false && (
              <button type="button" onClick={() => abrirModalCrear(null)} className="pmprod-btn pmprod-btn-primary">
                <Plus size={16} /> Nuevo lote
              </button>
            )}
          </div>
        </header>

        {/* Tarjeta explicativa: Cómo funciona tu garantía (bajo demanda) */}
        {verGarantia && (
          <div className="pmprod-card" style={{ background: '#f0fdf4', borderColor: '#bbf7d0' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div style={{ fontWeight: 800, fontSize: '0.92rem', color: '#14532d' }}>
                🛡️ Cómo te protegemos en cada lote con LAMDA
              </div>
              <button type="button" onClick={() => setVerGarantia(false)} className="pmprod-btn" style={{ padding: '0.25rem 0.5rem' }}>
                <X size={14} />
              </button>
            </div>
            <div className="pmprod-garantia-grid">
              <div><strong>1. Cupo mínimo con CUIT</strong><span>Reunimos comercios reales verificados antes de activar el lote.</span></div>
              <div><strong>2. Seña del {Number(prod.porcentaje_sena_default || 50)}% antes de despachar</strong><span>LAMDA audita y concilia cada transferencia antes de darte Luz Verde.</span></div>
              <div><strong>3. Recepción en La Plata</strong><span>Recibimos y controlamos las cajas en nuestro depósito.</span></div>
              <div><strong>4. Saldo y planilla limpia</strong><span>Cobramos el saldo restante antes de entregar y te damos todo ordenado para facturar sin perseguir clientes.</span></div>
            </div>
            <div style={{ fontSize: '0.75rem', color: '#166534', borderTop: '1px solid #bbf7d0', paddingTop: '0.45rem' }}>
              Tu cuenta bancaria registrada: <strong>{prod.alias_bancario || prod.cbu || 'Pendiente de cargar con LAMDA'}</strong> · Comisión de gestión LAMDA: <strong>{comisionPct}%</strong> (se agrega al comprador arriba de tu neto).
            </div>
          </div>
        )}

        {/* Panel de Mi Planta / Presentación (bajo demanda, nunca volcado de entrada) */}
        {verVidriera && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
            <form onSubmit={guardarVidriera} className="pmprod-card">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <div>
                  <div style={{ fontWeight: 800, fontSize: '0.96rem' }}>🏛️ Mi Planta y Certificaciones</div>
                  <div style={{ fontSize: '0.78rem', color: '#64748b' }}>
                    Así te ven los comercios de La Plata en todos tus lotes.
                  </div>
                </div>
                <button type="button" onClick={() => setVerVidriera(false)} className="pmprod-btn" style={{ padding: '0.3rem 0.6rem' }}>
                  Cerrar
                </button>
              </div>
              <label style={{ fontSize: '0.74rem', fontWeight: 700 }}>Presentación de tu establecimiento
                <textarea rows={3} value={vidForm.descripcion_institucional} onChange={(e) => setVidForm(p => ({ ...p, descripcion_institucional: e.target.value }))} className="pmprod-textarea" placeholder="Historia, origen, trayectoria..." />
              </label>
              <label style={{ fontSize: '0.74rem', fontWeight: 700 }}>Planta, maquinaria y proceso
                <textarea rows={2} value={vidForm.planta_proceso_resumen} onChange={(e) => setVidForm(p => ({ ...p, planta_proceso_resumen: e.target.value }))} className="pmprod-textarea" placeholder="Secado, partido, selección, vacío..." />
              </label>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))', gap: '0.45rem' }}>
                <label style={{ fontSize: '0.72rem', fontWeight: 700 }}>RNE N°
                  <input value={vidForm.rne_numero} onChange={(e) => setVidForm(p => ({ ...p, rne_numero: e.target.value }))} className="pmprod-input" />
                </label>
                <label style={{ fontSize: '0.72rem', fontWeight: 700 }}>RNPA
                  <input value={vidForm.rnpa_resumen} onChange={(e) => setVidForm(p => ({ ...p, rnpa_resumen: e.target.value }))} className="pmprod-input" />
                </label>
                <label style={{ fontSize: '0.72rem', fontWeight: 700 }}>Años trayectoria
                  <input type="number" min="0" value={vidForm.anos_trayectoria} onChange={(e) => setVidForm(p => ({ ...p, anos_trayectoria: e.target.value }))} className="pmprod-input" />
                </label>
              </div>
              <label style={{ fontSize: '0.74rem', fontWeight: 700 }}>Sellos y certificaciones (separados por coma)
                <input value={vidForm.certificaciones_badges} onChange={(e) => setVidForm(p => ({ ...p, certificaciones_badges: e.target.value }))} className="pmprod-input" placeholder="Sin TACC, RNE Vigente, Exportación..." />
              </label>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: '0.45rem' }}>
                <label style={{ fontSize: '0.72rem', fontWeight: 700 }}>Video institucional (link)
                  <input value={vidForm.video_institucional_url} onChange={(e) => setVidForm(p => ({ ...p, video_institucional_url: e.target.value }))} className="pmprod-input" placeholder="https://..." />
                </label>
                <label style={{ fontSize: '0.72rem', fontWeight: 700 }}>Web / Instagram
                  <input value={vidForm.sitio_web_instagram} onChange={(e) => setVidForm(p => ({ ...p, sitio_web_instagram: e.target.value }))} className="pmprod-input" placeholder="@marca" />
                </label>
              </div>

              <div style={{ borderTop: '1px solid #e2e8f0', paddingTop: '0.65rem', display: 'flex', flexDirection: 'column', gap: '0.45rem' }}>
                <div style={{ fontWeight: 800, fontSize: '0.84rem', color: '#065f46' }}>📍 Ubicación exacta de retiro (se precarga en tus lotes)</div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '0.45rem' }}>
                  <label style={{ fontSize: '0.72rem', fontWeight: 700 }}>Dirección de la planta
                    <input value={vidForm.direccion_planta} onChange={(e) => setVidForm(p => ({ ...p, direccion_planta: e.target.value }))} className="pmprod-input" placeholder="Ej: Ruta 14 Km 58 / Urquiza 2892" />
                  </label>
                  <label style={{ fontSize: '0.72rem', fontWeight: 700 }}>Franja horaria habitual de carga
                    <input value={vidForm.planta_horario_retiro_default} onChange={(e) => setVidForm(p => ({ ...p, planta_horario_retiro_default: e.target.value }))} className="pmprod-input" placeholder="Ej: Lun a Vie 08:00 a 16:00 hs" />
                  </label>
                </div>
                <label style={{ fontSize: '0.72rem', fontWeight: 700 }}>Referencia de acceso (opcional)
                  <input value={vidForm.planta_referencia_acceso} onChange={(e) => setVidForm(p => ({ ...p, planta_referencia_acceso: e.target.value }))} className="pmprod-input" placeholder="Ej: Portón verde · Acceso camión chasis y acoplado · Autoelevador" />
                </label>
                <PoolMapaRutaCompulsa
                  mode="picker"
                  height={200}
                  origenDireccion={vidForm.direccion_planta}
                  origenLocalidad={prod.localidad}
                  origenProvincia={prod.provincia}
                  origenLat={vidForm.planta_lat}
                  origenLng={vidForm.planta_lng}
                  origenHorario={vidForm.planta_horario_retiro_default}
                  origenReferencia={vidForm.planta_referencia_acceso}
                  onChangeOrigen={({ lat, lng }) => setVidForm(p => ({ ...p, planta_lat: lat, planta_lng: lng }))}
                  destinoDireccion={depositoLamda.direccion}
                  destinoLat={depositoLamda.lat}
                  destinoLng={depositoLamda.lng}
                  destinoHorario={depositoLamda.horario_recepcion}
                  destinoReferencia={depositoLamda.referencia_acceso}
                />
              </div>

              <button type="submit" disabled={saving} className="pmprod-btn pmprod-btn-primary">
                Guardar presentación y ubicación
              </button>
            </form>

            <div className="pmprod-card">
              <div style={{ fontWeight: 800, fontSize: '0.88rem' }}>Fotos, videos y certificados ({vidrieraMedia.length})</div>
              <PoolMediaCaptureBar
                scope="VIDRIERA"
                uploading={subiendoMediaVidriera}
                onCaptureFile={subirMediaVidrieraDirecto}
                hint="Sacá fotos o video corto de tu planta directo con la cámara, o adjuntá tus certificados RNE / RNPA / Sin TACC en PDF."
              />
              {vidrieraMedia.length > 0 && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem', marginTop: '0.25rem' }}>
                  {vidrieraMedia.filter(m => String(m.mime_type || '').startsWith('video/')).map((m) => (
                    <div key={m.archivo_uid} style={{ borderRadius: '10px', overflow: 'hidden', border: '1px solid #cbd5e1', background: '#0f172a' }}>
                      <video src={resolvePoolMediaUrl(m.url_publica)} controls playsInline style={{ width: '100%', maxHeight: '260px', display: 'block' }} />
                      <div style={{ padding: '0.3rem 0.6rem', fontSize: '0.7rem', color: '#e2e8f0' }}>{m.nombre_original}</div>
                    </div>
                  ))}
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.45rem' }}>
                    {vidrieraMedia.filter(m => !String(m.mime_type || '').startsWith('video/')).map((m) => (
                      <a
                        key={m.archivo_uid}
                        href={resolvePoolMediaUrl(m.url_publica)}
                        target="_blank"
                        rel="noreferrer"
                        style={{ textDecoration: 'none', color: '#0f172a', display: 'inline-flex', alignItems: 'center', gap: '0.35rem', border: '1px solid #cbd5e1', borderRadius: '8px', padding: '0.25rem 0.5rem', background: '#f8fafc', fontSize: '0.73rem' }}
                      >
                        {String(m.mime_type || '').startsWith('image/') && (
                          <img src={resolvePoolMediaUrl(m.url_publica)} alt="" style={{ width: '28px', height: '28px', objectFit: 'cover', borderRadius: '5px' }} />
                        )}
                        <span>{m.nombre_original}</span>
                      </a>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>
        )}

        {/* Panel: Mi Cuenta Bancaria y Delegación ARCA wsfe */}
        {verCuentaArca && (
          <PanelCuentaYArca
            prod={prod}
            cuentaBloqueada={Boolean(portal?.cuenta_bancaria_bloqueada)}
            arcaConfig={portal?.arca_config}
            saving={saving}
            onGuardarCuenta={guardarCuentaBancaria}
            onGuardarArca={guardarArcaDelegado}
            onProbarArca={probarArcaDelegado}
            onCerrar={() => setVerCuentaArca(false)}
          />
        )}

        {/* Panel: Mis Transportes e Historial */}
        {verHistorialTransp && (
          <PanelHistorialTransportes
            historial={portal?.historial_transportes || []}
            onCerrar={() => setVerHistorialTransp(false)}
          />
        )}

        {/* Modal: Vista previa del otro lado del mostrador */}
        {verVistaComprador && (
          <ModalVistaComprador
            prod={prod}
            vidriera={vidriera}
            vidrieraMedia={vidrieraMedia}
            viaje={viajeActivo}
            ordenesActivas={ordenesActivas}
            comisionPct={comisionPct}
            onCerrar={() => setVerVistaComprador(false)}
          />
        )}

        {/* ESTADO CERO: Bienvenida limpia en 2 tarjetas sin formularios volcados */}
        {!verVidriera && !verCuentaArca && !verHistorialTransp && viajesActivos.length === 0 && !viajeActivo && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.85rem' }}>
            <div className="pmprod-welcome-banner">
              <div style={{ fontSize: '1.15rem', fontWeight: 900, color: '#0f172a' }}>
                Hola{prod.contacto_nombre ? `, ${prod.contacto_nombre}` : ''} · {prod.nombre_marca}
              </div>
              <div style={{ fontSize: '0.88rem', color: '#475569', marginTop: '4px' }}>
                Desde este espacio ofrecés tu mercadería directo a comercios de La Plata, con señas verificadas antes de despachar y cero carga administrativa.
              </div>
            </div>

            <div className="pmprod-zero-grid">
              <div className="pmprod-card pmprod-zero-card">
                <div className="pmprod-zero-step">Paso 1 · Una sola vez</div>
                <div style={{ fontWeight: 800, fontSize: '1rem' }}>🏛️ Tu Presentación de Planta</div>
                <div style={{ fontSize: '0.82rem', color: '#475569', lineHeight: 1.45 }}>
                  {vidriera.descripcion_institucional
                    ? vidriera.descripcion_institucional
                    : 'Cargá quiénes son, cómo procesan la mercadería y sus habilitaciones para generar confianza en los comercios.'}
                </div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.35rem' }}>
                  {vidriera.rne_numero && <span className="pmprod-pill">RNE {vidriera.rne_numero}</span>}
                  {vidriera.anos_trayectoria && <span className="pmprod-pill">{vidriera.anos_trayectoria} años</span>}
                  {(Array.isArray(vidriera.certificaciones_badges) ? vidriera.certificaciones_badges : []).slice(0, 3).map((b, i) => (
                    <span key={i} className="pmprod-pill" style={{ background: '#ecfdf5', color: '#065f46' }}>{b}</span>
                  ))}
                  {vidrieraMedia.length > 0 && <span className="pmprod-pill">{vidrieraMedia.length} archivo(s)</span>}
                </div>
                <div style={{ marginTop: 'auto', paddingTop: '0.35rem' }}>
                  <button type="button" onClick={() => setVerVidriera(true)} className="pmprod-btn" style={{ width: '100%' }}>
                    Revisar o editar mi presentación
                  </button>
                </div>
              </div>

              <div className="pmprod-card pmprod-zero-card" style={{ borderColor: '#6ee7b7', background: '#f0fdf4' }}>
                <div className="pmprod-zero-step" style={{ color: '#047857' }}>Paso 2 · Cuando quieras probar</div>
                <div style={{ fontWeight: 800, fontSize: '1rem', color: '#064e3b' }}>📦 Proponer mi Primer Lote</div>
                <div style={{ fontSize: '0.82rem', color: '#166534', lineHeight: 1.45 }}>
                  Indicás producto, cajas y cuánto querés recibir limpio en mano. Se guarda como <strong>borrador privado</strong> para revisarlo juntos con LAMDA antes de ofrecerlo.
                </div>
                <div style={{ marginTop: 'auto', paddingTop: '0.35rem' }}>
                  <button type="button" onClick={() => abrirModalCrear(null)} className="pmprod-btn pmprod-btn-primary" style={{ width: '100%' }}>
                    📦 Armar propuesta de lote
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Selector de lotes SOLO si hay 2 o más activos */}
        {!verVidriera && viajesActivos.length >= 2 && (
          <div className="pmprod-trips-strip">
            {viajesActivos.map((v) => {
              const active = Number(v.id) === Number(viajeActivo?.id);
              return (
                <button
                  key={v.id}
                  type="button"
                  onClick={() => { setSelectedViajeId(v.id); setVerCondicionesEnEtapa(false); setCompulsaLinks([]); }}
                  className={`pmprod-trip-chip ${active ? 'is-active' : ''}`}
                >
                  <div className="pmprod-trip-chip-title">
                    <span>{v.producto_nombre}</span>
                    {v.visibilidad_campana === 'ENSAYO_PRIVADO' && (
                      <span style={{ fontSize: '0.62rem', padding: '1px 6px', borderRadius: '999px', background: '#ede9fe', color: '#5b21b6' }}>Prueba</span>
                    )}
                  </div>
                  <div className="pmprod-trip-chip-sub">
                    {labelEstadoLoteHumano(v)}
                  </div>
                </button>
              );
            })}
          </div>
        )}

        {/* VISTA DE UN LOTE: Camino de 5 pasos + 1 sola etapa activa a la vez */}
        {!verVidriera && viajeActivo && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
            {/* Banda de Modo Prueba Privado */}
            {esEnsayoPrivado && (
              <div className="pmprod-ensayo-banner">
                <div>
                  <strong>🧪 Modo Prueba Privado</strong>
                  <span> · Solo visible para vos y LAMDA</span>
                </div>
                {!tienePagosAcreditados && (
                  <button type="button" disabled={saving} onClick={() => descartarBorrador(viajeActivo)} className="pmprod-btn pmprod-btn-danger" style={{ padding: '0.32rem 0.65rem', fontSize: '0.74rem' }}>
                    <Trash2 size={13} /> Descartar prueba
                  </button>
                )}
              </div>
            )}

            {/* Camino de 5 pasos */}
            <div className="pmprod-stepper" role="list" aria-label="Etapas del lote">
              {PASOS_VIAJE.map((p) => {
                const isDone = p.num < etapaActual;
                const isCur = p.num === etapaActual;
                return (
                  <div key={p.num} role="listitem" className={`pmprod-step ${isDone ? 'is-done' : ''} ${isCur ? 'is-current' : ''}`}>
                    <span className="pmprod-step-dot">{isDone ? '✓' : p.num}</span>
                    <span className="pmprod-step-label">{p.corto}</span>
                  </div>
                );
              })}
            </div>

            {/* ================= ETAPA 1: CONDICIONES DEL LOTE ================= */}
            {etapaActual === 1 && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
                <div className="pmprod-card" style={{ background: congelado ? '#ecfdf5' : '#fffbeb', borderColor: congelado ? '#6ee7b7' : '#fde68a' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: '0.6rem' }}>
                    <div>
                      <div style={{ fontWeight: 900, fontSize: '0.96rem', color: congelado ? '#064e3b' : '#78350f' }}>
                        {congelado
                          ? 'LAMDA ya cerró flete y precio final · Revisá y confirmá'
                          : 'Propuesta de lote en preparación con LAMDA'}
                      </div>
                      <div style={{ fontSize: '0.8rem', color: congelado ? '#065f46' : '#92400e', marginTop: '2px' }}>
                        {congelado
                          ? 'Si estás de acuerdo con tu neto limpio, el traslado y las garantías, confirmalo abajo para salir a ofrecer.'
                          : 'Todavía no se ofrece a ningún comercio. Podés editar datos, sumar fotos/videos o descartar este borrador cuando quieras.'}
                      </div>
                    </div>
                    <div style={{ display: 'flex', gap: '0.45rem', flexWrap: 'wrap' }}>
                      {!congelado && (
                        <>
                          <button type="button" onClick={() => abrirModalEditar(viajeActivo)} className="pmprod-btn">
                            <Pencil size={14} /> Editar propuesta
                          </button>
                          <button type="button" disabled={saving} onClick={() => descartarBorrador(viajeActivo)} className="pmprod-btn pmprod-btn-danger">
                            <Trash2 size={14} /> Descartar borrador
                          </button>
                        </>
                      )}
                      {congelado && !viajeActivo.conformidad_lote_productor_at && (
                        <button type="button" disabled={saving} onClick={confirmarConformidadLote} className="pmprod-btn pmprod-btn-primary">
                          <CheckCircle2 size={15} /> Estoy de acuerdo con estas condiciones
                        </button>
                      )}
                    </div>
                  </div>
                </div>

                {renderBloqueCondiciones()}

                {/* Gestión opcional de compulsa de transporte (con pin exacto, ventana y transporte habitual) */}
                {!congelado && viajeActivo.modo_contratacion_logistica === 'CONTRATA_PRODUCTOR_CON_COMPULSA' && (
                  <div className="pmprod-card" style={{ gap: '0.65rem' }}>
                    <div>
                      <div style={{ fontWeight: 800, fontSize: '0.9rem' }}>🚛 Pedir presupuestos a tu expreso y comparar opciones</div>
                      <div style={{ fontSize: '0.75rem', color: '#64748b' }}>
                        Indicá el punto exacto y ventana de retiro. Cada transporte que reciba el link verá los dos pines y te cotizará tarifa, fecha de retiro y fecha de entrega.
                      </div>
                    </div>

                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: '0.45rem' }}>
                      <label style={{ fontSize: '0.71rem', fontWeight: 700 }}>Dirección de retiro
                        <input value={compRetiroForm.origen_direccion} onChange={(e) => setCompRetiroForm(p => ({ ...p, origen_direccion: e.target.value }))} className="pmprod-input" placeholder="Dirección exacta de carga" />
                      </label>
                      <label style={{ fontSize: '0.71rem', fontWeight: 700 }}>Retiro desde
                        <input type="date" value={compRetiroForm.ventana_retiro_desde} onChange={(e) => setCompRetiroForm(p => ({ ...p, ventana_retiro_desde: e.target.value }))} className="pmprod-input" />
                      </label>
                      <label style={{ fontSize: '0.71rem', fontWeight: 700 }}>Hasta
                        <input type="date" value={compRetiroForm.ventana_retiro_hasta} onChange={(e) => setCompRetiroForm(p => ({ ...p, ventana_retiro_hasta: e.target.value }))} className="pmprod-input" />
                      </label>
                    </div>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: '0.45rem' }}>
                      <label style={{ fontSize: '0.71rem', fontWeight: 700 }}>Horario de carga disponible
                        <input value={compRetiroForm.ventana_retiro_horario} onChange={(e) => setCompRetiroForm(p => ({ ...p, ventana_retiro_horario: e.target.value }))} className="pmprod-input" placeholder="Ej: Lun a Vie 08:00 a 16:00 hs" />
                      </label>
                      <label style={{ fontSize: '0.71rem', fontWeight: 700 }}>Referencia de acceso (opcional)
                        <input value={compRetiroForm.origen_referencia_acceso} onChange={(e) => setCompRetiroForm(p => ({ ...p, origen_referencia_acceso: e.target.value }))} className="pmprod-input" placeholder="Ej: Autoelevador / portón lateral" />
                      </label>
                    </div>

                    <PoolMapaRutaCompulsa
                      mode="picker"
                      height={195}
                      origenDireccion={compRetiroForm.origen_direccion}
                      origenLocalidad={prod.localidad}
                      origenProvincia={prod.provincia}
                      origenLat={compRetiroForm.origen_lat}
                      origenLng={compRetiroForm.origen_lng}
                      origenHorario={compRetiroForm.ventana_retiro_horario}
                      origenReferencia={compRetiroForm.origen_referencia_acceso}
                      onChangeOrigen={({ lat, lng }) => setCompRetiroForm(p => ({ ...p, origen_lat: lat, origen_lng: lng }))}
                      destinoDireccion={depositoLamda.direccion}
                      destinoLat={depositoLamda.lat}
                      destinoLng={depositoLamda.lng}
                      destinoHorario={depositoLamda.horario_recepcion}
                      destinoReferencia={depositoLamda.referencia_acceso}
                    />

                    <div style={{ borderTop: '1px solid #e2e8f0', paddingTop: '0.5rem', display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.35rem' }}>
                        <span style={{ fontSize: '0.74rem', fontWeight: 800, color: '#334155' }}>
                          Expresos de tu zona {prod.localidad || prod.provincia ? `(${[prod.localidad, prod.provincia].filter(Boolean).join(', ')})` : ''}
                        </span>
                        <span style={{ fontSize: '0.69rem', color: '#64748b' }}>
                          {transportistasCorredor.length} disponibles
                        </span>
                      </div>

                      <div style={{ display: 'flex', flexDirection: 'column', gap: '0.38rem' }}>
                        {transportistasCorredor.map((t) => {
                          const tId = Number(t.id);
                          const checked = transpSeleccionados.includes(tId);
                          const badge = badgeRolRutaTransp(t);
                          const infoOpen = transpInfoOpenId === tId;
                          const editOpen = transpEditId === tId;
                          const ov = transpContactoOverrides[tId] || {};
                          const waVisible = ov.telefono_whatsapp || t.telefono_whatsapp || '';
                          const emVisible = ov.email || t.email || '';
                          return (
                            <div key={tId} style={{ border: checked ? '1.5px solid #047857' : '1px solid #cbd5e1', background: checked ? '#f0fdf4' : '#fff', borderRadius: '8px', padding: '0.42rem 0.55rem', display: 'flex', flexDirection: 'column', gap: '0.35rem' }}>
                              <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', flexWrap: 'wrap' }}>
                                <label style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', cursor: 'pointer', flex: '1 1 170px', minWidth: 0 }}>
                                  <input
                                    type="checkbox"
                                    checked={checked}
                                    onChange={(e) => setTranspSeleccionados(prev => e.target.checked ? [...prev, tId] : prev.filter(x => x !== tId))}
                                  />
                                  <span style={{ fontWeight: 700, fontSize: '0.8rem', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                    {t.nombre_comercial}
                                  </span>
                                </label>
                                <span style={{ fontSize: '0.68rem', fontWeight: 700, padding: '2px 7px', borderRadius: '999px', background: badge.bg, color: badge.color, whiteSpace: 'nowrap' }}>
                                  {badge.txt}
                                </span>
                                <div style={{ display: 'flex', alignItems: 'center', gap: '0.25rem' }}>
                                  <button
                                    type="button"
                                    onClick={() => { setTranspInfoOpenId(prev => prev === tId ? null : tId); setTranspEditId(null); }}
                                    className="pmprod-btn"
                                    style={{ padding: '0.18rem 0.45rem', fontSize: '0.69rem' }}
                                  >
                                    ⓘ Datos
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      if (editOpen) {
                                        setTranspEditId(null);
                                      } else {
                                        setTranspEditId(tId);
                                        setTranspInfoOpenId(null);
                                        setTranspEditWa(waVisible);
                                        setTranspEditEmail(emVisible);
                                      }
                                    }}
                                    className="pmprod-btn"
                                    style={{ padding: '0.18rem 0.45rem', fontSize: '0.69rem', borderColor: ov.telefono_whatsapp ? '#059669' : undefined }}
                                  >
                                    ✏️ {waVisible ? 'Contacto' : 'Sumar WA'}
                                  </button>
                                </div>
                              </div>

                              {infoOpen && (
                                <div style={{ borderTop: '1px solid #e2e8f0', paddingTop: '0.35rem', fontSize: '0.73rem', color: '#334155', display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '0.25rem 0.7rem' }}>
                                  {t.deposito_origen_direccion && <div><strong>Depósito origen:</strong> {t.deposito_origen_direccion}</div>}
                                  {t.direccion_cabecera_intermedia && <div><strong>Cabecera:</strong> {t.direccion_cabecera_intermedia}</div>}
                                  {t.telefono_fijo_comercial && <div><strong>Tel. comercial:</strong> {t.telefono_fijo_comercial}</div>}
                                  {waVisible && <div><strong>WhatsApp:</strong> {waVisible}{ov.telefono_whatsapp ? ' (aplicado a este pedido)' : ''}</div>}
                                  {emVisible && <div><strong>Email:</strong> {emVisible}</div>}
                                  {t.horario_publico && <div><strong>Horario:</strong> {t.horario_publico}</div>}
                                  {t.frecuencia_habitual_texto && <div><strong>Frecuencia:</strong> {t.frecuencia_habitual_texto}</div>}
                                  {t.sitio_web && /^https?:\/\//i.test(t.sitio_web) && (
                                    <div><a href={t.sitio_web} target="_blank" rel="noreferrer" style={{ color: '#0369a1', fontWeight: 700 }}>🌐 Sitio web ↗</a></div>
                                  )}
                                </div>
                              )}

                              {editOpen && (
                                <div style={{ borderTop: '1px solid #e2e8f0', paddingTop: '0.38rem', display: 'flex', flexDirection: 'column', gap: '0.35rem' }}>
                                  <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap' }}>
                                    <input
                                      value={transpEditWa}
                                      onChange={(e) => setTranspEditWa(e.target.value)}
                                      placeholder="WhatsApp (ej: 3446-123456)"
                                      className="pmprod-input"
                                      style={{ flex: '1 1 150px', fontSize: '0.75rem', padding: '0.32rem 0.5rem' }}
                                    />
                                    <input
                                      value={transpEditEmail}
                                      onChange={(e) => setTranspEditEmail(e.target.value)}
                                      placeholder="Email (opcional)"
                                      className="pmprod-input"
                                      style={{ flex: '1 1 160px', fontSize: '0.75rem', padding: '0.32rem 0.5rem' }}
                                    />
                                    <button
                                      type="button"
                                      onClick={() => guardarAporteContactoTransporte(t)}
                                      className="pmprod-btn pmprod-btn-primary"
                                      style={{ padding: '0.3rem 0.6rem', fontSize: '0.72rem' }}
                                    >
                                      Usar ya
                                    </button>
                                  </div>
                                  <div style={{ fontSize: '0.68rem', color: '#64748b' }}>
                                    Se aplica de inmediato a tu pedido actual. No pisa el dato público hasta que LAMDA lo confirme.
                                  </div>
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>

                      {transportistasOtros.length > 0 && (
                        <details style={{ fontSize: '0.74rem', color: '#475569' }}>
                          <summary style={{ cursor: 'pointer', fontWeight: 700, padding: '2px 0' }}>
                            Ver otros expresos de otras zonas ({transportistasOtros.length})
                          </summary>
                          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem', marginTop: '0.35rem' }}>
                            {transportistasOtros.map((t) => {
                              const tId = Number(t.id);
                              const checked = transpSeleccionados.includes(tId);
                              return (
                                <label key={tId} style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem', border: '1px solid #cbd5e1', borderRadius: '6px', padding: '0.25rem 0.5rem', cursor: 'pointer', background: '#fff' }}>
                                  <input
                                    type="checkbox"
                                    checked={checked}
                                    onChange={(e) => setTranspSeleccionados(prev => e.target.checked ? [...prev, tId] : prev.filter(x => x !== tId))}
                                  />
                                  <span>{t.nombre_comercial}</span>
                                </label>
                              );
                            })}
                          </div>
                        </details>
                      )}

                      <div style={{ borderTop: '1px dashed #cbd5e1', paddingTop: '0.45rem', display: 'flex', flexDirection: 'column', gap: '0.35rem' }}>
                        <div style={{ fontSize: '0.73rem', fontWeight: 800, color: '#334155' }}>+ Sumar otro transporte que conozcas</div>
                        <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap' }}>
                          <input value={transpHabitualNombre} onChange={(e) => setTranspHabitualNombre(e.target.value)} placeholder="Nombre del expreso" className="pmprod-input" style={{ flex: '1 1 160px' }} />
                          <input value={transpHabitualContacto} onChange={(e) => setTranspHabitualContacto(e.target.value)} placeholder="WhatsApp / teléfono (opcional)" className="pmprod-input" style={{ flex: '1 1 140px' }} />
                          <button type="button" onClick={agregarTransporteHabitual} className="pmprod-btn" style={{ padding: '0.42rem 0.7rem', fontSize: '0.75rem' }}>
                            <Plus size={13} /> Sumar
                          </button>
                        </div>
                        {coincidenciaTranspExistente && (
                          <div style={{ fontSize: '0.72rem', background: '#fef3c7', border: '1px solid #fde68a', color: '#92400e', borderRadius: '7px', padding: '0.35rem 0.55rem', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.4rem', flexWrap: 'wrap' }}>
                            <span>Ya está en tu lista: <strong>{coincidenciaTranspExistente.nombre_comercial}</strong>. No hace falta duplicarlo.</span>
                            <button type="button" onClick={agregarTransporteHabitual} className="pmprod-btn" style={{ padding: '0.18rem 0.5rem', fontSize: '0.7rem', background: '#fff' }}>
                              Usar existente
                            </button>
                          </div>
                        )}
                        {transpHabitualesExtras.length > 0 && (
                          <div style={{ display: 'flex', gap: '0.35rem', flexWrap: 'wrap' }}>
                            {transpHabitualesExtras.map((ex, i) => (
                              <span key={i} className="pmprod-pill" style={{ background: '#e0f2fe', color: '#0369a1', display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                                {ex.nombre_transporte}
                                <button type="button" onClick={() => setTranspHabitualesExtras(prev => prev.filter((_, idx) => idx !== i))} style={{ background: 'none', border: 'none', cursor: 'pointer', padding: 0, color: '#0369a1' }}>×</button>
                              </span>
                            ))}
                          </div>
                        )}
                      </div>
                    </div>

                    <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                      <button type="button" disabled={saving} onClick={pedirPresupuestosTransporte} className="pmprod-btn pmprod-btn-dark">
                        📨 Generar solicitudes de cotización
                      </button>
                    </div>
                    {compulsaLinks.map((inv, idx) => (
                      <div key={idx} style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', background: '#f8fafc', border: '1px solid #cbd5e1', borderRadius: '8px', padding: '0.4rem 0.6rem', fontSize: '0.74rem', flexWrap: 'wrap' }}>
                        <strong>{inv.cotizacion?.nombre_transporte_snapshot}:</strong>
                        <span style={{ flex: 1, minWidth: '120px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontFamily: 'monospace' }}>{inv.acceso_transporte?.url_portal}</span>
                        <button type="button" onClick={() => navigator.clipboard?.writeText(inv.acceso_transporte?.url_portal || '')} className="pmprod-btn" style={{ padding: '0.2rem 0.45rem', fontSize: '0.7rem' }}>
                          <Copy size={11} /> Copiar
                        </button>
                        <button type="button" onClick={() => compartirLinkTransporte(inv)} className="pmprod-btn pmprod-btn-primary" style={{ padding: '0.2rem 0.5rem', fontSize: '0.7rem' }}>
                          📲 Compartir
                        </button>
                      </div>
                    ))}
                    {(viajeActivo.compulsa_flete?.opciones_comparadas || []).map((op) => (
                      <div key={op.id_opcion} style={{ border: op.es_adjudicada ? '2px solid #059669' : '1px solid #cbd5e1', borderRadius: '8px', padding: '0.55rem', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap', fontSize: '0.78rem' }}>
                        <div>
                          <strong>{op.label}</strong>
                          <div style={{ color: '#334155', fontSize: '0.73rem', marginTop: '2px' }}>
                            <strong>{formatArs(op.costo_neto_por_caja)}/cj neto</strong>
                            {op.fecha_retiro_comprometida && ` · 📅 Retira: ${fmtFechaCorta(op.fecha_retiro_comprometida)}`}
                            {op.fecha_entrega_estimada && ` · 🏁 Entrega est.: ${fmtFechaCorta(op.fecha_entrega_estimada)}`}
                            {!op.fecha_retiro_comprometida && op.plazo_total_dias ? ` · ${op.plazo_total_dias}d` : ''}
                          </div>
                          {op.cumple_ventana_retiro === false && (
                            <div style={{ fontSize: '0.7rem', color: '#b45309', fontWeight: 700 }}>⚠️ Fecha de retiro fuera de la ventana pedida</div>
                          )}
                        </div>
                        {!op.es_adjudicada && (
                          <button type="button" disabled={saving} onClick={() => elegirOfertaCompulsaProductor(viajeActivo.compulsa_flete.compulsa.id, op)} className="pmprod-btn pmprod-btn-primary" style={{ padding: '0.32rem 0.65rem', fontSize: '0.74rem' }}>
                            Elegir
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                )}

                {/* Fotos / video reales del lote */}
                <div className="pmprod-card">
                  <div style={{ fontWeight: 800, fontSize: '0.86rem' }}>
                    📷 Fotos o video real del lote ({(viajeActivo.archivos || []).length})
                  </div>
                  <div style={{ fontSize: '0.76rem', color: '#64748b' }}>
                    Sumar al menos 1 foto real ayuda a cerrar reservas más rápido (es obligatoria antes de abrirlo a comercios).
                  </div>
                  <PoolMediaCaptureBar
                    scope="LOTE"
                    uploading={subiendoMediaViaje}
                    onCaptureFile={subirMediaViajeDirecto}
                  />
                  {(viajeActivo.archivos || []).length > 0 && (
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.45rem' }}>
                      {viajeActivo.archivos.map((a) => (
                        <a
                          key={a.archivo_uid}
                          href={resolvePoolMediaUrl(a.url_publica)}
                          target="_blank"
                          rel="noreferrer"
                          style={{ textDecoration: 'none', color: '#0f172a', display: 'inline-flex', alignItems: 'center', gap: '0.35rem', border: '1px solid #cbd5e1', borderRadius: '8px', padding: '0.25rem 0.5rem', background: '#f8fafc', fontSize: '0.73rem' }}
                        >
                          {String(a.mime_type || '').startsWith('image/') && (
                            <img src={resolvePoolMediaUrl(a.url_publica)} alt="" style={{ width: '28px', height: '28px', objectFit: 'cover', borderRadius: '5px' }} />
                          )}
                          <span>{a.nombre_original}</span>
                        </a>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* ================= ETAPA 2: SUMANDO RESERVAS ================= */}
            {etapaActual === 2 && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
                <div className="pmprod-card" style={{ background: '#eff6ff', borderColor: '#bfdbfe' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem' }}>
                    <div>
                      <div style={{ fontWeight: 900, fontSize: '0.96rem', color: '#1e3a8a' }}>
                        🔵 Sumando reservas firmes · {viajeActivo.cajas_reservadas_activas || 0} de {cajasMinViaje} cajas mínimas
                      </div>
                      <div style={{ fontSize: '0.8rem', color: '#1d4ed8', marginTop: '2px' }}>
                        Todavía no tenés que despachar nada. Te avisamos apenas se complete el cupo y se concilien las señas.
                      </div>
                    </div>
                    <button type="button" onClick={() => setVerCondicionesEnEtapa(v => !v)} className="pmprod-btn" style={{ padding: '0.38rem 0.7rem', fontSize: '0.76rem' }}>
                      {verCondicionesEnEtapa ? <>Ocultar condiciones <ChevronUp size={14} /></> : <>Ver condiciones <ChevronDown size={14} /></>}
                    </button>
                  </div>
                </div>

                {verCondicionesEnEtapa && renderBloqueCondiciones()}

                <PoolMapaPalletSelector
                  variant="executive"
                  campana={viajeActivo}
                  ordenesViaje={ordenesActivas}
                />

                {ordenesActivas.length > 0 && (
                  <div className="pmprod-card">
                    <div style={{ fontWeight: 800, fontSize: '0.88rem' }}>Comercios que ya reservaron ({ordenesActivas.length})</div>
                    {ordenesActivas.map((o) => (
                      <div key={o.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem', paddingTop: '6px', borderTop: '1px solid #f1f5f9', fontSize: '0.8rem' }}>
                        <div>
                          <strong>{nombreFiscalComprador(o)}</strong>
                          <div style={{ fontSize: '0.72rem', color: '#64748b' }}>CUIT {o.comprador_cuit || '-'}{o.entrega_localidad ? ` · ${o.entrega_localidad}` : ''}</div>
                        </div>
                        <span className="pmprod-pill">{o.cantidad_cajas} cj</span>
                      </div>
                    ))}
                  </div>
                )}

                <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                  <button type="button" disabled={saving} onClick={ampliarCupoViaje} className="pmprod-btn">
                    <Plus size={14} /> Ampliar cajas del lote
                  </button>
                </div>

                {renderBloqueConsultas()}
              </div>
            )}

            {/* ================= ETAPA 3: SEÑAS Y LUZ VERDE DE DESPACHO ================= */}
            {etapaActual === 3 && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
                <div className="pmprod-card" style={{ background: despachoAutorizado ? '#ecfdf5' : '#f5f3ff', borderColor: despachoAutorizado ? '#34d399' : '#c4b5fd' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.6rem' }}>
                    <div>
                      <div style={{ fontWeight: 900, fontSize: '1rem', color: despachoAutorizado ? '#064e3b' : '#4c1d95' }}>
                        {despachoAutorizado
                          ? '🟢 LUZ VERDE PARA DESPACHAR · Señas 100% garantizadas'
                          : `🟣 Cupo completo · Conciliando el ${pctSenaViaje}% de las señas`}
                      </div>
                      <div style={{ fontSize: '0.8rem', color: despachoAutorizado ? '#065f46' : '#5b21b6', marginTop: '2px' }}>
                        {despachoAutorizado
                          ? 'Ya podés entregar las cajas al transporte y confirmar tu planilla de facturas abajo.'
                          : 'LAMDA está verificando cada transferencia antes de darte la Luz Verde para despachar.'}
                      </div>
                      {viajeActivo.fecha_retiro_confirmada && (
                        <div style={{ marginTop: '6px', display: 'inline-flex', alignItems: 'center', gap: '6px', background: '#d1fae5', color: '#064e3b', padding: '4px 10px', borderRadius: '999px', fontSize: '0.75rem', fontWeight: 800 }}>
                          📅 Retiro confirmado: {fmtFechaCorta(viajeActivo.fecha_retiro_confirmada)}{viajeActivo.franja_retiro_confirmada ? ` · ${viajeActivo.franja_retiro_confirmada}` : ''}
                        </div>
                      )}
                    </div>
                    {despachoAutorizado && (
                      <button type="button" disabled={saving} onClick={entregarATransporte} className="pmprod-btn pmprod-btn-primary">
                        <Truck size={15} /> Informar entrega al transporte
                      </button>
                    )}
                  </div>
                </div>

                {renderPlanillaPagos('Señas y comprobantes del lote')}

                <PoolMapaPalletSelector
                  variant="executive"
                  campana={viajeActivo}
                  ordenesViaje={ordenesActivas}
                />

                {renderBloqueConsultas()}
              </div>
            )}

            {/* ================= ETAPA 4: EN VIAJE Y RECEPCIÓN LA PLATA ================= */}
            {etapaActual === 4 && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
                {(() => {
                  const yaEnDeposito = ['EN_DEPOSITO_LAMDA', 'EN_REPARTO_LOCAL', 'FINALIZADA_PENDIENTE_LIQUIDACION'].includes(String(viajeActivo.estado || '').toUpperCase());
                  const env = viajeActivo.envio_troncal || {};
                  const prog = viajeActivo.progreso_entregas || {};
                  const totCj = Math.max(1, Number(prog.total_cajas || cajasTotViaje || 1));
                  const pctEnt = Math.min(100, Math.round((Number(prog.entregadas_cajas || 0) / totCj) * 100));
                  return (
                    <div className="pmprod-card" style={{ background: yaEnDeposito ? '#ecfdf5' : '#eff6ff', borderColor: yaEnDeposito ? '#6ee7b7' : '#bfdbfe' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem' }}>
                        <div>
                          <div style={{ fontWeight: 900, fontSize: '0.98rem', color: yaEnDeposito ? '#064e3b' : '#1e3a8a' }}>
                            {yaEnDeposito
                              ? '🏬 Recibido en Depósito LAMDA La Plata'
                              : '🚚 En viaje hacia Depósito LAMDA La Plata'}
                          </div>
                          <div style={{ fontSize: '0.8rem', color: yaEnDeposito ? '#065f46' : '#1d4ed8', marginTop: '2px' }}>
                            {yaEnDeposito
                              ? 'Control físico realizado. Ninguna caja se entrega sin el saldo 100% conciliado y facturado.'
                              : `Arribo estimado: ${fmtFechaCorta(viajeActivo.fecha_llegada_estimada)}.`}
                          </div>
                        </div>
                        <button type="button" onClick={() => setVerPalletEnEtapa4(v => !v)} className="pmprod-btn" style={{ padding: '0.35rem 0.65rem', fontSize: '0.75rem' }}>
                          {verPalletEnEtapa4 ? 'Ocultar mapa' : 'Ver mapa del lote'}
                        </button>
                      </div>

                      {(env.transportista_nombre || env.numero_guia_remito || env.patente_vehiculo || env.chofer_troncal_nombre) && (
                        <div style={{ fontSize: '0.75rem', color: '#334155', background: 'rgba(255,255,255,0.75)', borderRadius: '8px', padding: '0.5rem 0.65rem', display: 'flex', flexWrap: 'wrap', gap: '0.4rem 0.9rem' }}>
                          {env.transportista_nombre && <span><strong>Expreso:</strong> {env.transportista_nombre}</span>}
                          {env.numero_guia_remito && <span><strong>Guía:</strong> {env.numero_guia_remito}</span>}
                          {env.patente_vehiculo && <span><strong>Patente:</strong> {env.patente_vehiculo}</span>}
                          {env.chofer_troncal_nombre && <span><strong>Chofer:</strong> {env.chofer_troncal_nombre}</span>}
                          {env.remito_url && <a href={`${resolvePoolMediaUrl(env.remito_url)}?token=${encodeURIComponent(token)}`} target="_blank" rel="noreferrer" style={{ color: '#0369a1', fontWeight: 700 }}>Ver remito →</a>}
                          {env.foto_recepcion_url && <a href={`${resolvePoolMediaUrl(env.foto_recepcion_url)}?token=${encodeURIComponent(token)}`} target="_blank" rel="noreferrer" style={{ color: '#047857', fontWeight: 700 }}>Foto recepción →</a>}
                        </div>
                      )}

                      <div style={{ display: 'flex', flexDirection: 'column', gap: '0.28rem', fontSize: '0.75rem' }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: '0.35rem', color: '#0f172a', fontWeight: 700 }}>
                          <span>Saldos acreditados: {prog.saldos_acreditados_cajas || 0}/{totCj} cj</span>
                          <span>QC OK: {prog.aprobadas_qc_cajas || 0}/{totCj} cj</span>
                          <span>Entregadas: {prog.entregadas_cajas || 0}/{totCj} cj ({pctEnt}%)</span>
                        </div>
                        <div style={{ height: '7px', background: '#e2e8f0', borderRadius: '99px', overflow: 'hidden' }}>
                          <div style={{ height: '100%', width: `${pctEnt}%`, background: '#059669', borderRadius: '99px' }} />
                        </div>
                      </div>
                    </div>
                  );
                })()}

                {renderPlanillaPagos('Saldos y facturas pendientes')}

                {verPalletEnEtapa4 && (
                  <PoolMapaPalletSelector
                    variant="executive"
                    campana={viajeActivo}
                    ordenesViaje={ordenesActivas}
                  />
                )}
              </div>
            )}

            {/* ================= ETAPA 5: LOTE LIQUIDADO ================= */}
            {etapaActual === 5 && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
                <div className="pmprod-card" style={{ background: '#ecfdf5', borderColor: '#6ee7b7' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.6rem' }}>
                    <div>
                      <div style={{ fontWeight: 900, fontSize: '1rem', color: '#064e3b' }}>✅ Lote cerrado y liquidado</div>
                      <div style={{ fontSize: '0.8rem', color: '#065f46' }}>
                        {viajeActivo.producto_nombre} · {viajeActivo.progreso_entregas?.entregadas_cajas || viajeActivo.cajas_reservadas_activas || 0} cajas entregadas y cobradas.
                      </div>
                    </div>
                    <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap' }}>
                      <button type="button" disabled={saving} onClick={descargarPdfLiquidacion} className="pmprod-btn">
                        📄 Descargar Liquidación PDF
                      </button>
                      {(viajeActivo.facturas_arca || []).length > 0 && (
                        <button type="button" disabled={saving} onClick={descargarZipFacturasLote} className="pmprod-btn">
                          📦 ZIP Facturas + Libro IVA
                        </button>
                      )}
                      <button type="button" onClick={() => abrirModalCrear(viajeActivo)} className="pmprod-btn pmprod-btn-primary">
                        <RotateCcw size={14} /> Nuevo lote similar
                      </button>
                    </div>
                  </div>
                </div>
                {renderPlanillaPagos('Resumen de facturación')}
              </div>
            )}
          </div>
        )}

        {/* Historial colapsado de lotes liquidados */}
        {!verVidriera && viajesLiquidados.length > 0 && (
          <div style={{ textAlign: 'center' }}>
            <button
              type="button"
              onClick={() => setVerHistorialLiquidados(v => !v)}
              className="pmprod-btn"
              style={{ fontSize: '0.76rem' }}
            >
              📁 {verHistorialLiquidados ? 'Ocultar' : 'Ver'} historial de lotes liquidados ({viajesLiquidados.length})
            </button>
            {verHistorialLiquidados && (
              <div className="pmprod-card" style={{ marginTop: '0.5rem', textAlign: 'left' }}>
                {viajesLiquidados.map((v) => (
                  <button
                    key={v.id}
                    type="button"
                    onClick={() => setSelectedViajeId(v.id)}
                    className="pmprod-btn"
                    style={{ justifyContent: 'space-between', width: '100%' }}
                  >
                    <span>{v.producto_nombre} ({v.codigo})</span>
                    <span style={{ color: '#047857' }}>Liquidado →</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* ================= MODAL: PROPUESTA DE LOTE (3 PREGUNTAS CLARAS) ================= */}
      {modalPropuestaOpen && (
        <div className="pmprod-modal-backdrop" onClick={(e) => { if (e.target === e.currentTarget) setModalPropuestaOpen(false); }}>
          <div className="pmprod-modal-card">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '0.5rem' }}>
              <div>
                <div style={{ fontSize: '0.7rem', fontWeight: 800, color: '#047857', textTransform: 'uppercase' }}>
                  {editCampanaId ? 'Editar borrador privado' : 'Propuesta en Modo Prueba Privado'}
                </div>
                <div style={{ fontWeight: 900, fontSize: '1.05rem' }}>
                  {editCampanaId ? 'Ajustá tu propuesta de lote' : 'Armá tu propuesta de lote'}
                </div>
              </div>
              <button type="button" onClick={() => setModalPropuestaOpen(false)} className="pmprod-btn" style={{ padding: '0.35rem' }}>
                <X size={16} />
              </button>
            </div>

            <form onSubmit={guardarPropuestaSubmit} style={{ display: 'flex', flexDirection: 'column', gap: '0.85rem' }}>
              {/* Pregunta 1 */}
              <div className="pmprod-prop-section">
                <div className="pmprod-prop-title">1. ¿Qué mercadería y cuántas cajas ofrecés?</div>
                <div>
                  <label className="pmprod-lbl">Producto</label>
                  <input required value={propForm.producto_nombre} onChange={(e) => setPropForm(p => ({ ...p, producto_nombre: e.target.value }))} placeholder="Ej: Nuez Pecán Pelada Mariposa (Mitades)" className="pmprod-input" />
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: '1.5fr 1fr', gap: '0.45rem' }}>
                  <div>
                    <label className="pmprod-lbl">Calibre / calidad (opcional)</label>
                    <input value={propForm.calibre_categoria} onChange={(e) => setPropForm(p => ({ ...p, calibre_categoria: e.target.value }))} placeholder="Ej: Primera · Mitades" className="pmprod-input" />
                  </div>
                  <div>
                    <label className="pmprod-lbl">Cosecha</label>
                    <input value={propForm.cosecha} onChange={(e) => setPropForm(p => ({ ...p, cosecha: e.target.value }))} className="pmprod-input" />
                  </div>
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: '1.3fr 0.85fr 0.85fr', gap: '0.45rem' }}>
                  <div>
                    <label className="pmprod-lbl">Envase</label>
                    <input required value={propForm.tipo_envase} onChange={(e) => setPropForm(p => ({ ...p, tipo_envase: e.target.value }))} className="pmprod-input" />
                  </div>
                  <div>
                    <label className="pmprod-lbl">Kg / caja</label>
                    <input required type="number" step="0.1" min="0.5" value={propForm.peso_neto_caja_kg} onChange={(e) => setPropForm(p => ({ ...p, peso_neto_caja_kg: e.target.value }))} className="pmprod-input" />
                  </div>
                  <div>
                    <label className="pmprod-lbl">Cajas lote</label>
                    <input
                      required
                      type="number"
                      min="1"
                      value={propForm.cupo_maximo_cajas}
                      onChange={(e) => {
                        const val = e.target.value;
                        setPropForm(p => ({
                          ...p,
                          cupo_maximo_cajas: val,
                          cupo_minimo_cajas: p.minimo_sincronizado ? val : p.cupo_minimo_cajas
                        }));
                      }}
                      className="pmprod-input"
                    />
                  </div>
                </div>

                <label style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', fontSize: '0.78rem', color: '#334155', cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={!propForm.minimo_sincronizado}
                    onChange={(e) => setPropForm(p => ({
                      ...p,
                      minimo_sincronizado: !e.target.checked,
                      cupo_minimo_cajas: p.cupo_maximo_cajas
                    }))}
                  />
                  Permitir despachar con un mínimo menor al total de {propCajasTot} cajas
                </label>
                {!propForm.minimo_sincronizado && (
                  <div>
                    <label className="pmprod-lbl">Mínimo de cajas para confirmar salida</label>
                    <input type="number" min="1" max={propCajasTot} value={propForm.cupo_minimo_cajas} onChange={(e) => setPropForm(p => ({ ...p, cupo_minimo_cajas: e.target.value }))} className="pmprod-input" />
                  </div>
                )}

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.45rem' }}>
                  <div>
                    <label className="pmprod-lbl">Salida estimada</label>
                    <input required type="date" value={propForm.fecha_salida_comprometida} onChange={(e) => setPropForm(p => ({ ...p, fecha_salida_comprometida: e.target.value }))} className="pmprod-input" />
                  </div>
                  <div>
                    <label className="pmprod-lbl">Arribo est. La Plata</label>
                    <input required type="date" value={propForm.fecha_llegada_estimada} onChange={(e) => setPropForm(p => ({ ...p, fecha_llegada_estimada: e.target.value }))} className="pmprod-input" />
                  </div>
                </div>

                <details style={{ border: '1px solid #e2e8f0', borderRadius: '8px', background: '#fff', padding: '0.45rem 0.65rem' }}>
                  <summary style={{ fontSize: '0.74rem', fontWeight: 700, cursor: 'pointer', color: '#475569' }}>
                    📋 Detalle técnico opcional (tratamiento / vida útil)
                  </summary>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.45rem', marginTop: '0.45rem' }}>
                    <div>
                      <label className="pmprod-lbl">Tratamiento / proceso</label>
                      <input value={propForm.tratamiento_proceso} onChange={(e) => setPropForm(p => ({ ...p, tratamiento_proceso: e.target.value }))} placeholder="Ej: Cruda, secado controlado" className="pmprod-input" />
                    </div>
                    <div>
                      <label className="pmprod-lbl">Vida útil / vencimiento</label>
                      <input value={propForm.vida_util_vencimiento} onChange={(e) => setPropForm(p => ({ ...p, vida_util_vencimiento: e.target.value }))} placeholder="Ej: 12 meses al vacío" className="pmprod-input" />
                    </div>
                  </div>
                </details>

                <div>
                  <label className="pmprod-lbl">Fotos o video real del lote (opcional ahora)</label>
                  <PoolMediaCaptureBar
                    scope="LOTE"
                    allowPdf={false}
                    onCaptureFile={(file, categoria) => {
                      setPropMediaQueue(prev => [...prev, { file, categoria }]);
                    }}
                  />
                  {propMediaQueue.length > 0 && (
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.35rem', marginTop: '6px' }}>
                      {propMediaQueue.map((item, idx) => (
                        <span key={idx} className="pmprod-pill" style={{ background: '#ecfdf5', color: '#065f46', display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                          {item.file.name}
                          <button type="button" onClick={() => setPropMediaQueue(prev => prev.filter((_, i) => i !== idx))} style={{ background: 'none', border: 'none', cursor: 'pointer', padding: 0, color: '#065f46' }}>×</button>
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              {/* Pregunta 2: 1 único precio neto en mano */}
              <div className="pmprod-prop-section">
                <div className="pmprod-prop-title">2. ¿Cuánto querés recibir limpio en mano?</div>
                <div style={{ display: 'grid', gridTemplateColumns: '1.4fr 1fr 0.7fr', gap: '0.45rem' }}>
                  <div>
                    <label className="pmprod-lbl">Neto tuyo por caja ($ sin IVA)</label>
                    <input
                      required
                      type="number"
                      min="1"
                      step="any"
                      value={propForm.precio_productor_neto_caja}
                      onChange={(e) => setPropForm(p => ({ ...p, precio_productor_neto_caja: e.target.value }))}
                      placeholder="Ej: 150000"
                      className="pmprod-input"
                      style={{ fontWeight: 800 }}
                    />
                  </div>
                  <div>
                    <label className="pmprod-lbl">Alícuota IVA</label>
                    <select value={propForm.alicuota_iva_producto} onChange={(e) => setPropForm(p => ({ ...p, alicuota_iva_producto: e.target.value }))} className="pmprod-select">
                      <option value="10.5">10,5% (Agro)</option>
                      <option value="21">21% (General)</option>
                      <option value="0">0% (Exento)</option>
                    </select>
                  </div>
                  <div>
                    <label className="pmprod-lbl">% Seña</label>
                    <input type="number" min="10" max="90" value={propForm.porcentaje_sena} onChange={(e) => setPropForm(p => ({ ...p, porcentaje_sena: e.target.value }))} className="pmprod-input" />
                  </div>
                </div>

                <div className="pmprod-neto-box">
                  {propNetoCaja > 0 ? (
                    <>
                      <div>
                        Te quedan limpios <strong>{fmtArsEntero(propNetoCaja)} + IVA ({propIvaPct}%) por caja</strong> →{' '}
                        <strong>{fmtArsEntero(propNetoLote)} netos + IVA</strong> por las {propCajasTot} cajas ({propKgTot} kg).
                      </div>
                      <div style={{ fontSize: '0.76rem', color: '#047857', marginTop: '4px' }}>
                        Seña garantizada antes de despachar ({propSenaPct}% s/ {propCajasMin} cj): <strong>{fmtArsEntero(propSenaGarantizada)}</strong> (IVA incl.).
                      </div>
                      <div style={{ fontSize: '0.72rem', color: '#065f46', marginTop: '4px' }}>
                        El flete hasta La Plata y la gestión de LAMDA ({comisionPct}%) se agregan arriba para armar el precio final al comprador; no se descuentan de tu neto.
                      </div>
                    </>
                  ) : (
                    <div style={{ fontSize: '0.78rem', color: '#047857' }}>
                      Ingresá tu valor neto por caja para ver cuánto te queda limpio por el lote completo y la seña garantizada.
                    </div>
                  )}
                </div>

                <details style={{ border: '1px solid #e2e8f0', borderRadius: '8px', background: '#fff', padding: '0.55rem 0.65rem' }}>
                  <summary style={{ fontSize: '0.76rem', fontWeight: 700, cursor: 'pointer', color: '#475569' }}>
                    ⚙️ Opcional: ofrecer una atención comercial sobre mi neto
                  </summary>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '0.55rem', marginTop: '0.55rem', fontSize: '0.75rem' }}>
                    <div style={{ color: '#64748b', lineHeight: 1.35 }}>
                      Totalmente opcional. Solo afecta tu neto si vos decidís premiar el pago anticipado o la compra en cantidad.
                    </div>
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr', gap: '0.3rem' }}>
                      <label style={{ fontSize: '0.72rem', fontWeight: 700 }}>Atención por pago 100% anticipado antes de salir (% sobre mi neto)</label>
                      <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center' }}>
                        <input
                          type="number"
                          min="0"
                          max="35"
                          step="0.5"
                          placeholder="Ej: 3"
                          value={propForm.atencion_prod_anticipado_pct}
                          onChange={(e) => setPropForm(p => ({ ...p, atencion_prod_anticipado_pct: e.target.value }))}
                          className="pmprod-input"
                          style={{ maxWidth: '110px', padding: '0.35rem 0.5rem' }}
                        />
                        {propNetoCaja > 0 && Number(propForm.atencion_prod_anticipado_pct || 0) > 0 && (
                          <span style={{ fontSize: '0.73rem', color: '#047857', fontWeight: 700 }}>
                            Te quedarían {fmtArsEntero(propNetoCaja * (1 - Number(propForm.atencion_prod_anticipado_pct) / 100))} + IVA / caja
                          </span>
                        )}
                      </div>
                    </div>
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.45rem' }}>
                      <label style={{ fontSize: '0.71rem', fontWeight: 700 }}>Atención por volumen: desde (cajas)
                        <input
                          type="number"
                          min="2"
                          placeholder="Ej: 6"
                          value={propForm.atencion_prod_vol_min}
                          onChange={(e) => setPropForm(p => ({ ...p, atencion_prod_vol_min: e.target.value }))}
                          className="pmprod-input"
                          style={{ padding: '0.35rem 0.5rem' }}
                        />
                      </label>
                      <label style={{ fontSize: '0.71rem', fontWeight: 700 }}>% mejora sobre mi neto
                        <input
                          type="number"
                          min="0"
                          max="35"
                          step="0.5"
                          placeholder="Ej: 2.5"
                          value={propForm.atencion_prod_vol_pct}
                          onChange={(e) => setPropForm(p => ({ ...p, atencion_prod_vol_pct: e.target.value }))}
                          className="pmprod-input"
                          style={{ padding: '0.35rem 0.5rem' }}
                        />
                      </label>
                    </div>
                  </div>
                </details>
              </div>

              {/* Pregunta 3: Traslado */}
              <div className="pmprod-prop-section">
                <div className="pmprod-prop-title">3. ¿Cómo resolvemos el traslado a La Plata?</div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.4rem' }}>
                  {[
                    { id: 'CONTRATA_LAMDA_INTEGRAL', label: '🤝 Que LAMDA cotice y coordine el transporte', desc: 'La opción más simple: buscamos la mejor tarifa hasta La Plata.' },
                    { id: 'CONTRATA_PRODUCTOR_CON_COMPULSA', label: '🚛 Tengo un expreso habitual / pedir presupuestos', desc: 'Ej: Transporte Mostto u otra opción que quieras sumar.' },
                    { id: 'ASUME_PRODUCTOR_PUESTO_LAMDA', label: '🏭 Lo entrego yo puesto en Depósito LAMDA La Plata', desc: 'Traés las cajas con tus propios medios o transporte ya incluido.' }
                  ].map((op) => {
                    const active = propForm.modo_contratacion_logistica === op.id;
                    return (
                      <button
                        key={op.id}
                        type="button"
                        onClick={() => setPropForm(p => ({ ...p, modo_contratacion_logistica: op.id }))}
                        className={`pmprod-log-option ${active ? 'is-active' : ''}`}
                      >
                        <div style={{ fontWeight: 800, fontSize: '0.82rem' }}>{op.label}</div>
                        <div style={{ fontSize: '0.72rem', color: active ? '#065f46' : '#64748b' }}>{op.desc}</div>
                      </button>
                    );
                  })}
                </div>
                {propForm.modo_contratacion_logistica !== 'CONTRATA_LAMDA_INTEGRAL' && (
                  <div>
                    <label className="pmprod-lbl">Contanos qué transporte o referencia usás (opcional)</label>
                    <input value={propForm.notas_transporte_productor} onChange={(e) => setPropForm(p => ({ ...p, notas_transporte_productor: e.target.value }))} placeholder="Ej: Transporte Mostto hasta Soldati" className="pmprod-input" />
                  </div>
                )}
              </div>

              <button type="submit" disabled={saving} className="pmprod-btn pmprod-btn-primary" style={{ padding: '0.72rem', fontSize: '0.9rem' }}>
                {saving ? 'Guardando...' : (editCampanaId ? '💾 Guardar cambios' : '💾 Guardar propuesta de lote')}
              </button>
              {!editCampanaId && (
                <div style={{ fontSize: '0.72rem', color: '#64748b', textAlign: 'center', marginTop: '-0.35rem' }}>
                  Se guarda como borrador privado para vos y LAMDA. No se publica a ningún comercio.
                </div>
              )}
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
