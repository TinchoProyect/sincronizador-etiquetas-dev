import React, { useState, useEffect, useMemo, useRef } from 'react';
import QRCode from 'qrcode';
import {
  Package, User, Phone, CheckCircle2, ArrowLeft, ArrowRight,
  RotateCcw, Tag, AlertTriangle, ArrowLeftRight, QrCode,
  Printer, MessageCircle, Copy, X, Camera, Video, Trash2
} from 'lucide-react';
import { abrirRotuloRetiroImprimible } from '../utils/rotuloRetiroPrint';

const TOTAL_STEPS = 5;

const CARGOS = [
  'Titular / Dueño',
  'Encargado/a',
  'Depósito / Recepción',
  'Empleado/a',
  'Administración',
  'Mostrador',
  'Otro'
];

const TIPOS_BULTO = ['Bolsa', 'Caja', 'Paquete', 'Balde'];

const MOTIVOS_FRECUENTES = [
  { id: 'plaga', label: '🐛 Plaga / Bichos', valor: 'Mal estado / Plaga' },
  { id: 'mal_estado', label: '⚠️ Mal estado / Calidad', valor: 'Mal estado / Calidad' },
  { id: 'humedad', label: '💧 Humedad u Olor', valor: 'Humedad u Olor' },
  { id: 'excedente', label: '📦 Excedente de pedido', valor: 'Excedente de pedido' },
  { id: 'error_despacho', label: '🔄 Error en despacho', valor: 'Error en despacho' },
  { id: 'vencimiento', label: '⏳ Próximo a vencer', valor: 'Próximo a vencer' },
  { id: 'otros', label: '✏️ Otro motivo', valor: 'Otro motivo' }
];

const MOTIVOS_SIN_ETIQUETA = [
  'Se borró o rompió la etiqueta',
  'Ya se abrió / trasvasó la mercadería',
  'No tiene etiqueta visible',
  'No logro identificar el número',
  'Otro motivo'
];

export const WHATSAPP_LAMDA_RETIROS = '5492216615746';

export const formatCelularArg = (val) => {
  if (!val) return '';
  let d = String(val).replace(/\D/g, '').slice(0, 13);
  if (!d) return '';
  if (d.startsWith('549') && d.length > 3) d = d.slice(3);
  else if (d.startsWith('54') && d.length > 2) d = d.slice(2);
  if (d.startsWith('0') && d.length > 1) d = d.slice(1);
  d = d.slice(0, 11);
  if (d.startsWith('11')) {
    if (d.length <= 2) return d;
    if (d.length <= 6) return `${d.slice(0, 2)} ${d.slice(2)}`;
    return `${d.slice(0, 2)} ${d.slice(2, 6)}-${d.slice(6)}`;
  }
  if (d.length <= 3) return d;
  if (d.length <= 6) return `${d.slice(0, 3)} ${d.slice(3)}`;
  return `${d.slice(0, 3)} ${d.slice(3, 6)}-${d.slice(6)}`;
};

const pluralUnidad = (tipo, cant) => {
  const t = String(tipo || 'Bolsa').toLowerCase();
  if (Number(cant) === 1) return t;
  return t.endsWith('s') ? t : `${t}s`;
};

const parseNum = (v) => {
  const n = parseFloat(String(v || '').replace(',', '.'));
  return Number.isFinite(n) ? n : 0;
};

export function buscarArticuloEnCatalogoLocal(catalogo, codigoRaw) {
  const clean = String(codigoRaw || '').trim();
  if (clean.length < 2 || !Array.isArray(catalogo) || catalogo.length === 0) {
    return null;
  }
  const cleanUpper = clean.toUpperCase();

  // 1. Coincidencia exacta por SKU/código
  const exactSku = catalogo.find(it => String(it.producto_codigo || '').trim().toUpperCase() === cleanUpper);
  if (exactSku) {
    return {
      found: true,
      articulo_numero: exactSku.producto_codigo,
      descripcion: exactSku.producto_descripcion_completa || exactSku.producto_descripcion,
      origen: 'CHECKIN_SKU'
    };
  }

  // 2. Coincidencia exacta por código de barras embebido en busqueda_metadata
  const exactBarcode = catalogo.find(it => {
    const meta = String(it.busqueda_metadata || '').trim();
    if (!meta) return false;
    return meta.split(/\s+/).some(tok => tok.toUpperCase() === cleanUpper);
  });
  if (exactBarcode) {
    return {
      found: true,
      articulo_numero: exactBarcode.producto_codigo,
      descripcion: exactBarcode.producto_descripcion_completa || exactBarcode.producto_descripcion,
      origen: 'CHECKIN_CODIGO_BARRAS'
    };
  }

  return null;
}

export default function RetiroCheckinWizard({
  retiro = {},
  catalogo = [],
  responsablesFrecuentes = [],
  clienteNombre = '',
  qrUrl = '',
  apiBaseUrl = '',
  authToken = '',
  esCreacionAutonoma = false,
  onSave,
  onClose,
  onPrepararQrAutonomo
}) {
  const rootRef = useRef(null);
  const [step, setStep] = useState(1);
  const [submitting, setSubmitting] = useState(false);
  const [completado, setCompletado] = useState(false);
  const [modoEdicionRapida, setModoEdicionRapida] = useState(() => !esCreacionAutonoma && Boolean(retiro?.descripcion_externa));
  const [seccionesAbiertas, setSeccionesAbiertas] = useState({ 1: true, 2: true, 3: true, 4: true, 5: true });
  const [savedRecord, setSavedRecord] = useState(retiro);

  const [evidencias, setEvidencias] = useState(() => Array.isArray(retiro?.evidencias) ? retiro.evidencias : []);
  const [evCategoria, setEvCategoria] = useState('defecto');
  const [uploadingCount, setUploadingCount] = useState(0);
  const [uploadPct, setUploadPct] = useState(0);
  const [uploadNotice, setUploadNotice] = useState('');

  const [showQrModal, setShowQrModal] = useState(false);
  const [qrDataUrl, setQrDataUrl] = useState('');
  const [qrUrlActivo, setQrUrlActivo] = useState(qrUrl || '');
  const [copiedQr, setCopiedQr] = useState(false);
  const [esMovilViewport, setEsMovilViewport] = useState(() => {
    if (typeof window === 'undefined') return false;
    const coarse = window.matchMedia && window.matchMedia('(pointer: coarse)').matches;
    return window.innerWidth < 768 || (coarse && window.innerWidth < 1024);
  });

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onResize = () => {
      const coarse = window.matchMedia && window.matchMedia('(pointer: coarse)').matches;
      setEsMovilViewport(window.innerWidth < 768 || (coarse && window.innerWidth < 1024));
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const prevRetiroIdRef = useRef(retiro?.id ?? null);
  const prevRetiroHashRef = useRef(retiro?.codigo_qr_hash ?? '');
  const stagingHashRef = useRef(retiro?.codigo_qr_hash || `b2b${Date.now().toString(16)}${Math.random().toString(16).slice(2, 14)}`);
  const activeHash = savedRecord?.codigo_qr_hash || retiro?.codigo_qr_hash || stagingHashRef.current;

  const [showNombreDropdown, setShowNombreDropdown] = useState(false);
  const [modoNuevoContacto, setModoNuevoContacto] = useState(false);
  const [enriquecerContactoHint, setEnriquecerContactoHint] = useState(false);
  const [lookupResult, setLookupResult] = useState(() => {
    if (!retiro?.sin_datos_etiqueta && retiro.articulo_numero_sugerido) {
      return {
        found: true,
        articulo_numero: retiro.articulo_numero_sugerido,
        descripcion: retiro.articulo_descripcion_sugerida || retiro.articulo_numero_sugerido,
        origen: retiro.articulo_origen_sugerencia || 'CHECKIN_SKU'
      };
    }
    return null;
  });

  const buildInitialForm = (r) => {
    let cargoPreset = '';
    let cargoOtro = '';
    if (r?.responsable_cargo) {
      if (CARGOS.includes(r.responsable_cargo) && r.responsable_cargo !== 'Otro') {
        cargoPreset = r.responsable_cargo;
      } else {
        cargoPreset = 'Otro';
        cargoOtro = r.responsable_cargo;
      }
    }

    let motivoBase = '';
    let motivoDetalle = '';
    if (r?.motivo) {
      const matchMot = MOTIVOS_FRECUENTES.find(m => r.motivo.startsWith(m.valor));
      if (matchMot) {
        motivoBase = matchMot.valor;
        motivoDetalle = r.motivo.slice(matchMot.valor.length).replace(/^\s*[—-]\s*/, '').trim();
      } else {
        motivoBase = 'Otro motivo';
        motivoDetalle = r.motivo;
      }
    }

    const kilosInit = r?.kilos ? String(r.kilos) : '';
    const refInit = r?.responsable_contacto_ref || '';
    const maskInit = r?.responsable_celular_mascara || '';
    const rawCelInit = formatCelularArg(r?.responsable_celular || '');
    return {
      nombre: r?.responsable_nombre || '',
      apellido: r?.responsable_apellido || '',
      cargoPreset,
      cargoOtro,
      celular: refInit ? '' : rawCelInit,
      contactoRef: refInit,
      celularMascara: maskInit,
      editandoCelular: !refInit,
      descripcionExterna: r?.descripcion_externa || '',
      motivoBase,
      motivoDetalle,
      bultos: Math.max(1, parseInt(r?.bultos || '1', 10) || 1),
      tipoBulto: TIPOS_BULTO.includes(r?.tipo_bulto) ? r.tipo_bulto : 'Bolsa',
      modoPeso: kilosInit ? 'TOTAL' : 'CADA',
      kilosInput: kilosInit,
      codigoArticulo: r?.codigo_articulo_informado || '',
      numeroLote: r?.numero_lote_informado || '',
      sinDatosEtiqueta: Boolean(r?.sin_datos_etiqueta),
      motivoSinEtiquetaChip: MOTIVOS_SIN_ETIQUETA.includes(r?.motivo_sin_etiqueta) ? r.motivo_sin_etiqueta : '',
      motivoSinEtiqueta: r?.motivo_sin_etiqueta || ''
    };
  };

  const [formData, setFormData] = useState(() => buildInitialForm(retiro));

  useEffect(() => {
    if (completado) return;
    const prevId = prevRetiroIdRef.current;
    const prevHash = prevRetiroHashRef.current;
    const nextId = retiro?.id ?? null;
    const nextHash = retiro?.codigo_qr_hash ?? '';

    if (qrUrl) setQrUrlActivo(qrUrl);
    setSavedRecord(prev => ({ ...prev, ...retiro }));

    // Bonus fix: si pasó de nueva devolución autónoma (id null) a borrador QR (id generado),
    // NO pisar los campos tipeados por el usuario ni resetear al Paso 1.
    const esTransicionBorradorQr = (prevId === null && nextId !== null);
    if (esTransicionBorradorQr) {
      prevRetiroIdRef.current = nextId;
      prevRetiroHashRef.current = nextHash;
      return;
    }

    if (prevId !== nextId || prevHash !== nextHash) {
      prevRetiroIdRef.current = nextId;
      prevRetiroHashRef.current = nextHash;
      setFormData(buildInitialForm(retiro));
      setModoEdicionRapida(!esCreacionAutonoma && Boolean(retiro?.descripcion_externa));
      setSeccionesAbiertas({ 1: true, 2: true, 3: true, 4: true, 5: true });
      setQrDataUrl('');
      setEvidencias(Array.isArray(retiro?.evidencias) ? retiro.evidencias : []);
    }
  }, [retiro?.id, retiro?.codigo_qr_hash, qrUrl, completado]);

  useEffect(() => {
    const cleanApi = String(apiBaseUrl || '').replace(/\/+$/, '');
    if (!cleanApi || !activeHash) return;
    let cancelado = false;
    (async () => {
      try {
        const res = await fetch(`${cleanApi}/api/public/retiro/${encodeURIComponent(activeHash)}/evidencias`);
        const json = await res.json();
        if (!cancelado && res.ok && json.success && Array.isArray(json.items)) {
          setEvidencias(prev => (prev.length > 0 ? prev : json.items));
        }
      } catch (_) {}
    })();
    return () => { cancelado = true; };
  }, [apiBaseUrl, activeHash]);

  // Live lookup en Paso 4: catálogo local -> fallback API pública si disponible
  useEffect(() => {
    const clean = formData.codigoArticulo.trim();
    if (clean.length < 2) {
      setLookupResult(null);
      return;
    }

    const localMatch = buscarArticuloEnCatalogoLocal(catalogo, clean);
    if (localMatch) {
      setLookupResult(localMatch);
      return;
    }

    const hashRef = savedRecord?.codigo_qr_hash || retiro?.codigo_qr_hash;
    if (!apiBaseUrl || !hashRef) {
      setLookupResult({ found: false, codigo_buscado: clean });
      return;
    }

    let cancelled = false;
    const t = setTimeout(async () => {
      try {
        const res = await fetch(`${apiBaseUrl.replace(/\/+$/, '')}/api/public/retiro/${encodeURIComponent(hashRef)}/buscar-articulo?codigo=${encodeURIComponent(clean)}`);
        const json = await res.json();
        if (!cancelled) {
          if (json?.success && json?.found) {
            setLookupResult(json);
          } else {
            setLookupResult({ found: false, codigo_buscado: clean });
          }
        }
      } catch (_) {
        if (!cancelled) setLookupResult({ found: false, codigo_buscado: clean });
      }
    }, 280);

    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [formData.codigoArticulo, catalogo, apiBaseUrl, savedRecord?.codigo_qr_hash, retiro?.codigo_qr_hash]);

  const cargoFinal = formData.cargoPreset === 'Otro'
    ? formData.cargoOtro.trim()
    : formData.cargoPreset.trim();

  const motivoFinal = (() => {
    const det = formData.motivoDetalle.trim();
    if (!formData.motivoBase) return '';
    if (formData.motivoBase === 'Otro motivo') return det;
    return det ? `${formData.motivoBase} — ${det}` : formData.motivoBase;
  })();

  const kilosTotales = useMemo(() => {
    const n = parseNum(formData.kilosInput);
    if (!(n > 0)) return 0;
    const raw = (formData.bultos >= 2 && formData.modoPeso === 'CADA') ? (n * formData.bultos) : n;
    return Math.round(raw * 100) / 100;
  }, [formData.bultos, formData.modoPeso, formData.kilosInput]);

  const sospechaInversion = useMemo(() => {
    const b = Number(formData.bultos || 1);
    const kgRaw = parseNum(formData.kilosInput);
    if (!(b > 1 && kgRaw > 0)) return false;
    if (formData.modoPeso === 'TOTAL') {
      return (b >= 4 && kgRaw <= 2) || (b >= 5 && kgRaw < b * 0.35);
    }
    return (b >= 4 && kgRaw <= 1) || (b >= 5 && kgRaw <= 1.5 && kilosTotales <= b * 1.5);
  }, [formData.bultos, formData.modoPeso, formData.kilosInput, kilosTotales]);

  const pasoValido = (num) => {
    if (num === 1) {
      const celDigits = formData.celular.replace(/\D/g, '');
      const celOk = (Boolean(formData.contactoRef) && !formData.editandoCelular) || celDigits.length >= 8;
      return formData.nombre.trim().length >= 2 && formData.apellido.trim().length >= 2 && cargoFinal.length >= 2 && celOk;
    }
    if (num === 2) {
      return formData.descripcionExterna.trim().length >= 2 && motivoFinal.length >= 3;
    }
    if (num === 3) {
      return Number(formData.bultos) >= 1 && kilosTotales > 0;
    }
    if (num === 4) {
      const cod = formData.codigoArticulo.trim();
      const lote = formData.numeroLote.trim();
      if (!formData.sinDatosEtiqueta && cod.length >= 1 && lote.length >= 1) return true;
      if (!formData.sinDatosEtiqueta) return false;
      return formData.motivoSinEtiqueta.trim().length >= 3;
    }
    if (num === 5) return !submitting && uploadingCount === 0;
    return false;
  };

  const todosLosPasosValidos = pasoValido(1) && pasoValido(2) && pasoValido(3) && pasoValido(4) && pasoValido(5);
  const pasoActualValido = modoEdicionRapida ? todosLosPasosValidos : pasoValido(step);

  const leerDuracionVideo = (file) => new Promise((resolve) => {
    try {
      const objUrl = URL.createObjectURL(file);
      const vid = document.createElement('video');
      vid.preload = 'metadata';
      vid.onloadedmetadata = () => {
        const d = Number(vid.duration || 0);
        URL.revokeObjectURL(objUrl);
        resolve(Number.isFinite(d) ? d : 0);
      };
      vid.onerror = () => {
        URL.revokeObjectURL(objUrl);
        resolve(0);
      };
      vid.src = objUrl;
    } catch (_) {
      resolve(0);
    }
  });

  const subirArchivoEvidencia = (file) => new Promise((resolve) => {
    const cleanApi = String(apiBaseUrl || '').replace(/\/+$/, '');
    if (!cleanApi) {
      setUploadNotice('No hay URL de servidor configurada para subir archivos.');
      resolve();
      return;
    }

    const enviarXhr = (url, conJwt) => new Promise((resXhr) => {
      const fd = new FormData();
      fd.append('archivo', file);
      fd.append('categoria', evCategoria || 'defecto');
      if (esCreacionAutonoma || conJwt) {
        fd.append('codigo_qr_hash', activeHash);
      }
      if (lookupResult?.found || formData.codigoArticulo.trim()) {
        fd.append('articulo_numero', lookupResult?.found ? lookupResult.articulo_numero : formData.codigoArticulo.trim());
      }
      if (formData.numeroLote.trim()) {
        fd.append('numero_lote', formData.numeroLote.trim());
      }
      if (motivoFinal) {
        fd.append('motivo_tecnico', motivoFinal);
      }

      const xhr = new XMLHttpRequest();
      xhr.open('POST', url, true);
      if (conJwt && authToken) {
        xhr.setRequestHeader('Authorization', `Bearer ${authToken}`);
      }
      xhr.upload.onprogress = (ev) => {
        if (ev.lengthComputable) {
          setUploadPct(Math.min(95, Math.max(8, Math.round((ev.loaded / ev.total) * 100))));
        }
      };
      xhr.onload = () => {
        let json = {};
        try { json = JSON.parse(xhr.responseText || '{}'); } catch (_) {}
        resXhr({ status: xhr.status, json });
      };
      xhr.onerror = () => resXhr({ status: 0, json: { error: 'Error de red al subir evidencia.' } });
      xhr.send(fd);
    });

    (async () => {
      setUploadingCount(c => c + 1);
      setUploadPct(6);
      try {
        let resp;
        if (esCreacionAutonoma && authToken) {
          resp = await enviarXhr(`${cleanApi}/api/public/retiro/b2b-evidencia`, true);
        } else {
          resp = await enviarXhr(`${cleanApi}/api/public/retiro/${encodeURIComponent(activeHash)}/evidencia`, false);
          if (resp.status === 404 && authToken) {
            resp = await enviarXhr(`${cleanApi}/api/public/retiro/b2b-evidencia`, true);
          }
        }

        if (resp.status >= 200 && resp.status < 300 && resp.json?.success && resp.json?.evidencia) {
          setEvidencias(prev => [...prev, resp.json.evidencia]);
          if (resp.json.evidencia.recortado_max_sec) {
            setUploadNotice('El video superaba los 15 seg y fue recortado automáticamente a los primeros 15 segundos.');
          }
        } else {
          setUploadNotice(resp.json?.error || 'No se pudo subir la evidencia.');
        }
      } finally {
        setUploadingCount(c => Math.max(0, c - 1));
        setUploadPct(0);
        resolve();
      }
    })();
  });

  const handleSeleccionarFotos = async (e) => {
    const files = Array.from(e.target.files || []);
    e.target.value = '';
    setUploadNotice('');
    let fotosCount = evidencias.filter(ev => ev.tipo_media === 'foto').length;
    for (const file of files) {
      if (fotosCount >= 4) {
        setUploadNotice('Máximo 4 fotos por retiro alcanzado.');
        break;
      }
      if (file.size > 12 * 1024 * 1024) {
        setUploadNotice(`La foto "${file.name}" supera los 12 MB permitidos.`);
        continue;
      }
      fotosCount += 1;
      await subirArchivoEvidencia(file);
    }
  };

  const handleSeleccionarVideo = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    setUploadNotice('');
    if (!file) return;
    if (evidencias.some(ev => ev.tipo_media === 'video')) {
      setUploadNotice('Ya cargaste 1 video. Eliminá el actual si querés subir otro.');
      return;
    }
    if (file.size > 35 * 1024 * 1024) {
      setUploadNotice('El video supera los 35 MB permitidos.');
      return;
    }
    const dur = await leerDuracionVideo(file);
    if (dur > 15.4) {
      setUploadNotice(`El video dura ${Math.round(dur)}s: se conservarán automáticamente los primeros 15 segundos.`);
    }
    await subirArchivoEvidencia(file);
  };

  const handleEliminarEvidencia = async (uid) => {
    const cleanApi = String(apiBaseUrl || '').replace(/\/+$/, '');
    try {
      let res = await fetch(`${cleanApi}/api/public/retiro/${encodeURIComponent(activeHash)}/evidencia/${encodeURIComponent(uid)}`, {
        method: 'DELETE'
      });
      if ((res.status === 404 || res.status === 403) && authToken) {
        res = await fetch(`${cleanApi}/api/public/retiro/b2b-evidencia/${encodeURIComponent(activeHash)}/${encodeURIComponent(uid)}`, {
          method: 'DELETE',
          headers: { 'Authorization': `Bearer ${authToken}` }
        });
      }
      if (res.ok) {
        setEvidencias(prev => prev.filter(ev => ev.evidencia_uid !== uid));
      }
    } catch (_) {}
  };

  const toggleSeccion = (num) => {
    setSeccionesAbiertas(prev => ({ ...prev, [num]: !prev[num] }));
  };

  const handleIntercambiarBultosKilos = () => {
    const bActual = Number(formData.bultos || 1);
    const kActual = parseNum(formData.kilosInput);
    if (kActual > 0) {
      setFormData(prev => ({
        ...prev,
        bultos: Math.max(1, Math.round(kActual)),
        kilosInput: String(bActual),
        modoPeso: 'TOTAL'
      }));
    }
  };

  const handleOpenQrHandoff = async () => {
    let urlToShow = qrUrlActivo;
    if (!urlToShow && esCreacionAutonoma && typeof onPrepararQrAutonomo === 'function') {
      const creado = await onPrepararQrAutonomo(activeHash);
      if (creado?.url) {
        urlToShow = creado.url;
        setQrUrlActivo(urlToShow);
      }
    }
    if (!urlToShow) {
      urlToShow = window.location.href;
      setQrUrlActivo(urlToShow);
    }
    try {
      const img = await QRCode.toDataURL(urlToShow, { margin: 2, width: 260, color: { dark: '#0f172a', light: '#ffffff' } });
      setQrDataUrl(img);
    } catch (_) {}
    setShowQrModal(true);
  };

  const handleConfirmar = async () => {
    if (!pasoActualValido || typeof onSave !== 'function') return;

    const sinEtiqExplicit = Boolean(formData.sinDatosEtiqueta);
    const cod = sinEtiqExplicit ? '' : formData.codigoArticulo.trim();
    const lote = sinEtiqExplicit ? '' : formData.numeroLote.trim();
    const sinEtiq = sinEtiqExplicit || !cod || !lote;
    const motSin = sinEtiq ? formData.motivoSinEtiqueta.trim() : null;
    if (sinEtiq && (!motSin || motSin.length < 3)) {
      if (modoEdicionRapida) {
        setSeccionesAbiertas(p => ({ ...p, 4: true }));
      } else {
        setStep(4);
      }
      return;
    }

    try {
      setSubmitting(true);
      const artSug = (!sinEtiq && lookupResult && lookupResult.found) ? lookupResult : null;
      const usarRef = Boolean(formData.contactoRef) && !formData.editandoCelular;
      const result = await onSave({
        responsable_nombre: formData.nombre.trim(),
        responsable_apellido: formData.apellido.trim(),
        responsable_cargo: cargoFinal,
        responsable_celular: usarRef ? '' : formData.celular.trim(),
        contacto_ref: usarRef ? formData.contactoRef : null,
        descripcion_externa: formData.descripcionExterna.trim(),
        motivo: motivoFinal || 'Excedente de pedido',
        bultos: Number(formData.bultos || 1),
        tipo_bulto: formData.tipoBulto,
        kilos: kilosTotales,
        codigo_articulo_informado: sinEtiq ? null : (cod || null),
        numero_lote_informado: sinEtiq ? null : (lote || null),
        sin_datos_etiqueta: sinEtiq,
        motivo_sin_etiqueta: motSin,
        articulo_numero_sugerido: artSug?.articulo_numero || null,
        articulo_descripcion_sugerida: artSug?.descripcion || null,
        articulo_origen_sugerencia: artSug?.origen || null,
        codigo_qr_hash: activeHash
      });
      if (result) {
        setSavedRecord(prev => ({ ...prev, ...result }));
        if (result.qrUrl) setQrUrlActivo(result.qrUrl);
      }
      setModoEdicionRapida(false);
      setCompletado(true);
      try {
        rootRef.current?.closest('[data-retiro-modal-scroll]')?.scrollTo({ top: 0, behavior: 'smooth' });
        if (typeof window !== 'undefined') window.scrollTo({ top: 0, behavior: 'smooth' });
      } catch (_) {}
    } finally {
      setSubmitting(false);
    }
  };

  const handleImprimirRotulo = async () => {
    const rec = savedRecord || retiro || {};
    const hashRef = rec.codigo_qr_hash || '';
    if (apiBaseUrl && hashRef && !esCreacionAutonoma) {
      window.open(`${apiBaseUrl.replace(/\/+$/, '')}/api/public/retiro/${encodeURIComponent(hashRef)}/rotulo-pdf`, '_blank', 'noopener');
      return;
    }
    await abrirRotuloRetiroImprimible({
      id: rec.id || retiro?.id || 'NUEVO',
      clienteNombre,
      producto: formData.descripcionExterna,
      articuloSugerido: lookupResult?.found ? lookupResult : null,
      bultos: formData.bultos,
      tipoBulto: formData.tipoBulto,
      kilos: kilosTotales,
      codigoArticulo: formData.codigoArticulo.trim(),
      numeroLote: formData.numeroLote.trim(),
      sinDatosEtiqueta: formData.sinDatosEtiqueta || !formData.codigoArticulo.trim() || !formData.numeroLote.trim(),
      motivoSinEtiqueta: formData.motivoSinEtiqueta.trim(),
      motivo: motivoFinal,
      responsableNombre: `${formData.nombre} ${formData.apellido}`.trim(),
      responsableCargo: cargoFinal,
      responsableCelular: formData.celular,
      qrUrl: qrUrlActivo || window.location.href
    });
  };

  const etiquetaResumen = (!formData.sinDatosEtiqueta && formData.codigoArticulo.trim() && formData.numeroLote.trim())
    ? `Art. ${formData.codigoArticulo.trim()} · Lote ${formData.numeroLote.trim()}`
    : ((formData.codigoArticulo.trim() || formData.numeroLote.trim())
      ? `${[formData.codigoArticulo.trim() ? `Art. ${formData.codigoArticulo.trim()}` : null, formData.numeroLote.trim() ? `Lote ${formData.numeroLote.trim()}` : null].filter(Boolean).join(' · ')} (Incompleto: ${formData.motivoSinEtiqueta.trim() || 'Sin dato'})`
      : `Sin etiqueta completa (${formData.motivoSinEtiqueta.trim() || 'No especificado'})`);

  const waTextoOpcional = `Hola LAMDA! Dejé cargado y separado el retiro #RT-${savedRecord?.id || retiro?.id || 'B2B'}${clienteNombre ? ` (${clienteNombre})` : ''}: ${formData.bultos} ${pluralUnidad(formData.tipoBulto, formData.bultos)} · ${kilosTotales} kg de ${formData.descripcionExterna}.`;
  const waHrefOpcional = `https://wa.me/${WHATSAPP_LAMDA_RETIROS}?text=${encodeURIComponent(waTextoOpcional)}`;

  if (completado) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
        <div style={{ textAlign: 'center' }}>
          <div style={{ width: '56px', height: '56px', background: 'rgba(34, 197, 94, 0.15)', border: '2px solid #22c55e', borderRadius: '50%', display: 'flex', alignItems: 'center', justifyContent: 'center', margin: '0 auto 0.75rem' }}>
            <CheckCircle2 size={32} color="#22c55e" />
          </div>
          <h3 style={{ fontSize: '1.28rem', fontWeight: '800', color: '#f8fafc', margin: '0 0 0.25rem' }}>
            ¡Pre-retiro registrado!
          </h3>
          <p style={{ color: '#94a3b8', fontSize: '0.86rem', margin: 0 }}>
            Retiro #{savedRecord?.id || retiro?.id || 'B2B'} · Ya quedó visible para logística y chofer.
          </p>
        </div>

        <div style={{ background: '#0f172a', borderRadius: '0.85rem', padding: '1rem', border: '1px solid #334155', display: 'flex', flexDirection: 'column', gap: '0.45rem', fontSize: '0.86rem' }}>
          <div><span style={{ color: '#64748b' }}>Preparó:</span> <strong style={{ color: '#f8fafc' }}>{formData.nombre} {formData.apellido} ({cargoFinal})</strong></div>
          <div><span style={{ color: '#64748b' }}>Celular:</span> <strong style={{ color: '#f8fafc' }}>{(!formData.editandoCelular && formData.contactoRef && formData.celularMascara) ? formData.celularMascara : formData.celular}</strong></div>
          <div><span style={{ color: '#64748b' }}>Producto:</span> <strong style={{ color: '#38bdf8' }}>{formData.descripcionExterna}</strong></div>
          {lookupResult?.found && (
            <div><span style={{ color: '#64748b' }}>Art. detectado:</span> <strong style={{ color: '#34d399' }}>[{lookupResult.articulo_numero}] {lookupResult.descripcion}</strong></div>
          )}
          <div><span style={{ color: '#64748b' }}>Cantidad:</span> <strong style={{ color: '#f8fafc' }}>{formData.bultos} {pluralUnidad(formData.tipoBulto, formData.bultos)} · {kilosTotales} kg totales</strong></div>
          <div><span style={{ color: '#64748b' }}>Motivo:</span> <strong style={{ color: '#f8fafc' }}>{motivoFinal}</strong></div>
          <div><span style={{ color: '#64748b' }}>Art. y Lote:</span> <strong style={{ color: '#f8fafc' }}>{etiquetaResumen}</strong></div>
        </div>

        <div style={{ background: 'rgba(245, 158, 11, 0.1)', border: '1px solid #f59e0b', borderRadius: '0.85rem', padding: '0.9rem 1rem', fontSize: '0.82rem', color: '#fde68a' }}>
          <div style={{ fontWeight: '800', marginBottom: '0.35rem' }}>📋 Antes de que pase el chofer</div>
          <ul style={{ margin: 0, paddingLeft: '1.15rem', display: 'flex', flexDirection: 'column', gap: '0.3rem' }}>
            <li><strong>Cerralo o sellalo bien:</strong> usá cinta o una bolsa cerrada para evitar derrames o contaminación.</li>
            <li><strong>Separalo de la venta:</strong> apartalo e identificalo para que cualquier turno del local ubique rápido la devolución.</li>
          </ul>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.55rem' }}>
          <button
            type="button"
            onClick={handleImprimirRotulo}
            style={{ width: '100%', padding: '0.85rem', background: '#c2410c', color: '#fff', border: 'none', borderRadius: '0.75rem', fontWeight: '800', fontSize: '0.94rem', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '0.45rem' }}
          >
            <Printer size={17} /> Descargar / Imprimir PDF Rótulo
          </button>

          <a
            href={waHrefOpcional}
            target="_blank"
            rel="noopener noreferrer"
            style={{ width: '100%', padding: '0.78rem', background: 'rgba(16, 185, 129, 0.14)', border: '1px solid #10b981', color: '#6ee7b7', borderRadius: '0.75rem', fontWeight: '700', fontSize: '0.86rem', textDecoration: 'none', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '0.45rem', boxSizing: 'border-box' }}
          >
            <MessageCircle size={16} /> Avisar a LAMDA por WhatsApp (opcional)
          </a>

          <div style={{ display: 'flex', gap: '0.55rem' }}>
            <button
              type="button"
              onClick={() => {
                setCompletado(false);
                setModoEdicionRapida(true);
                setSeccionesAbiertas({ 1: true, 2: true, 3: true, 4: true, 5: true });
              }}
              style={{ flex: 1, padding: '0.75rem', background: '#334155', color: '#f8fafc', border: 'none', borderRadius: '0.75rem', fontWeight: '600', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '0.4rem' }}
            >
              <RotateCcw size={15} /> Modificar dato
            </button>
            {onClose && (
              <button
                type="button"
                onClick={onClose}
                style={{ flex: 1, padding: '0.75rem', background: '#1e293b', color: '#cbd5e1', border: '1px solid #475569', borderRadius: '0.75rem', fontWeight: '700', cursor: 'pointer' }}
              >
                Listo
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }

  const fotosCount = evidencias.filter(e => e.tipo_media === 'foto').length;
  const videosCount = evidencias.filter(e => e.tipo_media === 'video').length;
  const resumenS1 = formData.nombre.trim() ? `${formData.nombre.trim()} ${formData.apellido.trim()}`.trim() + (cargoFinal ? ` (${cargoFinal})` : '') : 'Sin completar';
  const resumenS2 = formData.descripcionExterna.trim() ? `${formData.descripcionExterna.trim()}${motivoFinal ? ` · ${motivoFinal}` : ''}` : 'Sin completar';
  const resumenS3 = kilosTotales > 0 ? `${formData.bultos} ${pluralUnidad(formData.tipoBulto, formData.bultos)} · ${kilosTotales} kg` : 'Sin completar';
  const resumenS4 = (!formData.sinDatosEtiqueta && formData.codigoArticulo.trim() && formData.numeroLote.trim())
    ? `Art. ${formData.codigoArticulo.trim()} · Lote ${formData.numeroLote.trim()}`
    : (formData.sinDatosEtiqueta ? `Sin códigos (${formData.motivoSinEtiqueta.trim() || 'pendiente'})` : 'Sin completar');
  const resumenS5 = (fotosCount + videosCount) > 0 ? `${fotosCount} foto(s) · ${videosCount} video` : 'Sin archivos adjuntos';

  const renderBloqueEvidencia = () => (
    <div style={{ background: '#0f172a', border: '1px solid #334155', borderRadius: '0.85rem', padding: '0.9rem', display: 'flex', flexDirection: 'column', gap: '0.65rem' }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '0.4rem' }}>
        <div style={{ fontSize: '0.88rem', fontWeight: '800', color: '#f8fafc' }}>
          📸 Evidencia visual <span style={{ fontSize: '0.72rem', color: '#34d399', background: 'rgba(16, 185, 129, 0.14)', padding: '2px 7px', borderRadius: '999px', marginLeft: '4px' }}>100% opcional</span>
        </div>
      </div>
      <p style={{ margin: 0, fontSize: '0.76rem', color: '#94a3b8', lineHeight: 1.35 }}>
        Podés sacar o elegir fotos del producto/etiqueta y hasta 1 video corto de 15 seg para acelerar el análisis.
      </p>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.35rem' }}>
        {[
          { id: 'defecto', label: '🐛 Defecto / Producto' },
          { id: 'etiqueta_lote', label: '🏷️ Etiqueta / Lote' },
          { id: 'envase', label: '📦 Envase' }
        ].map(cat => (
          <button
            key={cat.id}
            type="button"
            onClick={() => setEvCategoria(cat.id)}
            style={{
              padding: '0.3rem 0.6rem',
              borderRadius: '999px',
              border: '1px solid',
              borderColor: evCategoria === cat.id ? '#38bdf8' : '#334155',
              background: evCategoria === cat.id ? 'rgba(56, 189, 248, 0.16)' : '#1e293b',
              color: evCategoria === cat.id ? '#e0f2fe' : '#94a3b8',
              fontSize: '0.72rem',
              fontWeight: '700',
              cursor: 'pointer'
            }}
          >
            {cat.label}
          </button>
        ))}
      </div>

      {esMovilViewport ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
          <div style={{ display: 'grid', gridTemplateColumns: '1.65fr 1fr', gap: '0.5rem' }}>
            <label
              style={{
                display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '0.35rem',
                padding: '0.72rem 0.5rem', borderRadius: '0.65rem',
                background: 'rgba(56, 189, 248, 0.16)', border: '1px solid rgba(56, 189, 248, 0.5)',
                color: '#7dd3fc', fontSize: '0.8rem', fontWeight: '800',
                cursor: (fotosCount >= 4 || uploadingCount > 0) ? 'not-allowed' : 'pointer',
                opacity: (fotosCount >= 4 || uploadingCount > 0) ? 0.45 : 1
              }}
            >
              <Camera size={16} /> 📸 Sacar foto ({fotosCount}/4)
              <input
                type="file"
                accept="image/*"
                capture="environment"
                disabled={fotosCount >= 4 || uploadingCount > 0}
                onChange={handleSeleccionarFotos}
                style={{ display: 'none' }}
              />
            </label>
            <label
              style={{
                display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '0.3rem',
                padding: '0.72rem 0.45rem', borderRadius: '0.65rem',
                background: '#1e293b', border: '1px solid #475569',
                color: '#cbd5e1', fontSize: '0.77rem', fontWeight: '700',
                cursor: (fotosCount >= 4 || uploadingCount > 0) ? 'not-allowed' : 'pointer',
                opacity: (fotosCount >= 4 || uploadingCount > 0) ? 0.45 : 1
              }}
            >
              🖼️ Galería
              <input
                type="file"
                accept="image/*"
                multiple
                disabled={fotosCount >= 4 || uploadingCount > 0}
                onChange={handleSeleccionarFotos}
                style={{ display: 'none' }}
              />
            </label>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1.65fr 1fr', gap: '0.5rem' }}>
            <label
              style={{
                display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '0.35rem',
                padding: '0.72rem 0.5rem', borderRadius: '0.65rem',
                background: 'rgba(139, 92, 246, 0.18)', border: '1px solid rgba(167, 139, 250, 0.5)',
                color: '#ddd6fe', fontSize: '0.8rem', fontWeight: '800',
                cursor: (videosCount >= 1 || uploadingCount > 0) ? 'not-allowed' : 'pointer',
                opacity: (videosCount >= 1 || uploadingCount > 0) ? 0.45 : 1
              }}
            >
              <Video size={16} /> 🎥 Grabar video ({videosCount}/1 · 15s)
              <input
                type="file"
                accept="video/*"
                capture="environment"
                disabled={videosCount >= 1 || uploadingCount > 0}
                onChange={handleSeleccionarVideo}
                style={{ display: 'none' }}
              />
            </label>
            <label
              style={{
                display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '0.3rem',
                padding: '0.72rem 0.45rem', borderRadius: '0.65rem',
                background: '#1e293b', border: '1px solid #475569',
                color: '#cbd5e1', fontSize: '0.77rem', fontWeight: '700',
                cursor: (videosCount >= 1 || uploadingCount > 0) ? 'not-allowed' : 'pointer',
                opacity: (videosCount >= 1 || uploadingCount > 0) ? 0.45 : 1
              }}
            >
              📁 Galería
              <input
                type="file"
                accept="video/*"
                disabled={videosCount >= 1 || uploadingCount > 0}
                onChange={handleSeleccionarVideo}
                style={{ display: 'none' }}
              />
            </label>
          </div>
        </div>
      ) : (
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.5rem' }}>
          <label
            style={{
              display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '0.4rem',
              padding: '0.68rem 0.5rem', borderRadius: '0.65rem',
              background: 'rgba(56, 189, 248, 0.14)', border: '1px solid rgba(56, 189, 248, 0.45)',
              color: '#7dd3fc', fontSize: '0.8rem', fontWeight: '800',
              cursor: (fotosCount >= 4 || uploadingCount > 0) ? 'not-allowed' : 'pointer',
              opacity: (fotosCount >= 4 || uploadingCount > 0) ? 0.45 : 1
            }}
          >
            <Camera size={16} /> Subir fotos ({fotosCount}/4)
            <input
              type="file"
              accept="image/*"
              multiple
              disabled={fotosCount >= 4 || uploadingCount > 0}
              onChange={handleSeleccionarFotos}
              style={{ display: 'none' }}
            />
          </label>

          <label
            style={{
              display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '0.4rem',
              padding: '0.68rem 0.5rem', borderRadius: '0.65rem',
              background: 'rgba(139, 92, 246, 0.16)', border: '1px solid rgba(167, 139, 250, 0.45)',
              color: '#ddd6fe', fontSize: '0.8rem', fontWeight: '800',
              cursor: (videosCount >= 1 || uploadingCount > 0) ? 'not-allowed' : 'pointer',
              opacity: (videosCount >= 1 || uploadingCount > 0) ? 0.45 : 1
            }}
          >
            <Video size={16} /> Subir video ({videosCount}/1 · 15s)
            <input
              type="file"
              accept="video/*"
              disabled={videosCount >= 1 || uploadingCount > 0}
              onChange={handleSeleccionarVideo}
              style={{ display: 'none' }}
            />
          </label>
        </div>
      )}

      {uploadingCount > 0 && (
        <div style={{ background: 'rgba(37, 99, 235, 0.16)', border: '1px solid #3b82f6', borderRadius: '0.6rem', padding: '0.5rem 0.7rem' }}>
          <div style={{ fontSize: '0.74rem', fontWeight: '700', color: '#93c5fd', marginBottom: '0.3rem' }}>
            {uploadPct >= 95 ? 'Procesando archivo en servidor...' : `Subiendo evidencia... ${uploadPct}%`}
          </div>
          <div style={{ height: '6px', background: '#1e293b', borderRadius: '999px', overflow: 'hidden' }}>
            <div style={{ width: `${uploadPct}%`, height: '100%', background: '#38bdf8', transition: 'width 0.2s ease' }} />
          </div>
        </div>
      )}

      {uploadNotice && (
        <div style={{ background: 'rgba(245, 158, 11, 0.14)', border: '1px solid #f59e0b', borderRadius: '0.6rem', padding: '0.5rem 0.65rem', fontSize: '0.75rem', color: '#fde68a', fontWeight: '600' }}>
          {uploadNotice}
        </div>
      )}

      {evidencias.length > 0 && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(96px, 1fr))', gap: '0.5rem' }}>
          {evidencias.map(ev => {
            const cleanApi = String(apiBaseUrl || '').replace(/\/+$/, '');
            const mediaSrc = `${cleanApi}/api/public/retiro/${encodeURIComponent(activeHash)}/evidencia/${encodeURIComponent(ev.evidencia_uid)}`;
            const posterSrc = `${cleanApi}/api/public/retiro/${encodeURIComponent(activeHash)}/evidencia/${encodeURIComponent(ev.evidencia_uid)}/poster`;
            return (
              <div key={ev.evidencia_uid} style={{ position: 'relative', borderRadius: '0.6rem', overflow: 'hidden', border: '1px solid #334155', background: '#1e293b' }}>
                {ev.tipo_media === 'video' ? (
                  <video controls playsInline preload="metadata" poster={posterSrc} src={mediaSrc} style={{ width: '100%', height: '76px', objectFit: 'cover', display: 'block' }} />
                ) : (
                  <img src={mediaSrc} alt="Evidencia" style={{ width: '100%', height: '76px', objectFit: 'cover', display: 'block' }} />
                )}
                <button
                  type="button"
                  onClick={() => handleEliminarEvidencia(ev.evidencia_uid)}
                  title="Quitar evidencia"
                  style={{ position: 'absolute', top: '4px', right: '4px', width: '22px', height: '22px', borderRadius: '999px', border: 'none', background: 'rgba(15, 23, 42, 0.85)', color: '#fff', display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer' }}
                >
                  <Trash2 size={11} />
                </button>
                <div style={{ padding: '0.22rem 0.38rem', fontSize: '0.66rem', color: '#cbd5e1', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                  {ev.tipo_media === 'video' ? `🎥 ${ev.duration_sec || 0}s` : `📷 ${ev.categoria === 'etiqueta_lote' ? 'Etiqueta' : 'Producto'}`}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );

  const renderAccSection = (num, titulo, resumen, contenido) => {
    const abierta = Boolean(seccionesAbiertas[num]);
    return (
      <div style={{ background: '#0f172a', border: '1px solid #334155', borderRadius: '0.85rem', overflow: 'hidden' }}>
        <button
          type="button"
          onClick={() => toggleSeccion(num)}
          style={{
            width: '100%', padding: '0.75rem 0.9rem', background: '#172554', border: 'none',
            borderBottom: abierta ? '1px solid #334155' : 'none', color: '#f8fafc',
            display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.5rem',
            cursor: 'pointer', textAlign: 'left'
          }}
        >
          <div style={{ minWidth: 0 }}>
            <div style={{ fontSize: '0.88rem', fontWeight: '800', color: '#f8fafc' }}>{titulo}</div>
            <div style={{ fontSize: '0.73rem', color: '#94a3b8', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{resumen}</div>
          </div>
          <span style={{ fontSize: '0.9rem', color: '#cbd5e1', flexShrink: 0 }}>{abierta ? '▾' : '▸'}</span>
        </button>
        {abierta && (
          <div style={{ padding: '0.85rem' }}>
            {contenido}
          </div>
        )}
      </div>
    );
  };

  return (
    <div ref={rootRef} style={{ display: 'flex', flexDirection: 'column', gap: '0.9rem' }}>
      {/* Header Paso X de 5 / Edición rápida + QR Celular */}
      <div style={{ background: '#0f172a', border: '1px solid #334155', borderRadius: '0.9rem', padding: '0.8rem 0.95rem' }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.5rem', marginBottom: modoEdicionRapida ? 0 : '0.55rem' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
            {!modoEdicionRapida && step > 1 && (
              <button
                type="button"
                onClick={() => setStep(s => Math.max(1, s - 1))}
                style={{ background: '#334155', color: '#f8fafc', border: 'none', borderRadius: '0.55rem', padding: '0.38rem 0.65rem', fontSize: '0.8rem', fontWeight: '700', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '0.25rem' }}
              >
                <ArrowLeft size={14} /> Volver
              </button>
            )}
            <span style={{ fontSize: '0.78rem', color: modoEdicionRapida ? '#fbbf24' : '#38bdf8', fontWeight: '800' }}>
              {modoEdicionRapida ? '✏️ Edición rápida' : `Paso ${step} de ${TOTAL_STEPS}`}
            </span>
          </div>

          <button
            type="button"
            onClick={handleOpenQrHandoff}
            style={{ background: '#1e293b', border: '1px solid #475569', color: '#e2e8f0', borderRadius: '999px', padding: '0.35rem 0.7rem', fontSize: '0.74rem', fontWeight: '700', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '0.3rem' }}
          >
            <QrCode size={14} /> {esMovilViewport ? 'Abrir en otro celular (QR)' : '¿Estás en la PC? Pasar al celular (QR)'}
          </button>
        </div>

        {!modoEdicionRapida && (
          <div style={{ height: '6px', background: '#1e293b', borderRadius: '999px', overflow: 'hidden' }}>
            <div style={{ width: `${(step / TOTAL_STEPS) * 100}%`, height: '100%', background: '#38bdf8', transition: 'width 0.25s ease' }} />
          </div>
        )}
      </div>

      {/* CONTENIDO DE PASOS (1..5), reutilizable en wizard secuencial o acordeón único */}
      {(modoEdicionRapida || step === 1) && (() => {
        const s1Body = (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.85rem' }}>
          {!modoEdicionRapida && (
          <div>
            <h3 style={{ fontSize: '1.1rem', fontWeight: '800', color: '#f8fafc', margin: '0 0 0.2rem', display: 'flex', alignItems: 'center', gap: '0.45rem' }}>
              <User size={18} color="#38bdf8" /> ¿Quién prepara la devolución?
            </h3>
            <p style={{ fontSize: '0.8rem', color: '#94a3b8', margin: 0 }}>
              Para dejar identificada la devolución y registrar tu contacto ante cualquier consulta.
            </p>
          </div>
          )}

          {responsablesFrecuentes.length > 0 && (
            <div style={{ background: '#0f172a', border: '1px solid #334155', borderRadius: '0.75rem', padding: '0.7rem' }}>
              <div style={{ fontSize: '0.75rem', fontWeight: '700', color: '#94a3b8', marginBottom: '0.45rem' }}>
                ¿Ya cargaste alguna vez? Elegite en 1 toque:
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.38rem' }}>
                {responsablesFrecuentes.map((resp, idx) => {
                  const activo = Boolean(
                    !modoNuevoContacto && (
                      (resp.contacto_ref && formData.contactoRef === resp.contacto_ref) ||
                      (!resp.contacto_ref && formData.nombre && formData.nombre === resp.nombre && formData.apellido === (resp.apellido || ''))
                    )
                  );
                  return (
                    <button
                      key={resp.contacto_ref || idx}
                      type="button"
                      onClick={() => {
                        setModoNuevoContacto(false);
                        setShowNombreDropdown(false);
                        setEnriquecerContactoHint(Boolean(resp.incompleto || !resp.nombre || !resp.apellido || !resp.cargo));
                        setFormData(p => ({
                          ...p,
                          nombre: resp.nombre || '',
                          apellido: resp.apellido || '',
                          cargoPreset: resp.cargo ? (CARGOS.includes(resp.cargo) && resp.cargo !== 'Otro' ? resp.cargo : 'Otro') : '',
                          cargoOtro: resp.cargo && !CARGOS.includes(resp.cargo) ? resp.cargo : '',
                          celular: resp.contacto_ref ? '' : (resp.celular || p.celular),
                          contactoRef: resp.contacto_ref || '',
                          celularMascara: resp.celular_mascara || '',
                          editandoCelular: !resp.contacto_ref
                        }));
                      }}
                      style={{
                        padding: '0.36rem 0.68rem',
                        borderRadius: '999px',
                        border: '1px solid',
                        borderColor: activo ? '#38bdf8' : 'rgba(56, 189, 248, 0.35)',
                        background: activo ? 'rgba(56, 189, 248, 0.25)' : 'rgba(56, 189, 248, 0.1)',
                        color: activo ? '#e0f2fe' : '#7dd3fc',
                        fontSize: '0.75rem',
                        fontWeight: '700',
                        cursor: 'pointer'
                      }}
                    >
                      {resp.es_linea_empresa ? '🏪' : '⚡'} {resp.label}
                    </button>
                  );
                })}
                <button
                  type="button"
                  onClick={() => {
                    setModoNuevoContacto(true);
                    setEnriquecerContactoHint(false);
                    setShowNombreDropdown(false);
                    setFormData(p => ({
                      ...p,
                      nombre: '',
                      apellido: '',
                      cargoPreset: '',
                      cargoOtro: '',
                      celular: '',
                      contactoRef: '',
                      celularMascara: '',
                      editandoCelular: true
                    }));
                  }}
                  style={{
                    padding: '0.36rem 0.68rem',
                    borderRadius: '999px',
                    border: '1px dashed #64748b',
                    background: modoNuevoContacto ? 'rgba(14, 165, 233, 0.22)' : '#1e293b',
                    color: '#e2e8f0',
                    fontSize: '0.75rem',
                    fontWeight: '700',
                    cursor: 'pointer'
                  }}
                >
                  ➕ Otra persona / Nuevo
                </button>
              </div>
              {enriquecerContactoHint && (
                <div style={{ marginTop: '0.5rem', background: 'rgba(245, 158, 11, 0.14)', border: '1px solid #f59e0b', borderRadius: '0.55rem', padding: '0.45rem 0.65rem', fontSize: '0.74rem', color: '#fde68a' }}>
                  Completá los datos faltantes por única vez y quedarán guardados para la próxima.
                </div>
              )}
            </div>
          )}

          <div>
            <label style={{ display: 'block', fontSize: '0.78rem', fontWeight: '700', color: '#cbd5e1', marginBottom: '0.28rem' }}>Nombre *</label>
            <input
              type="text"
              placeholder="Ej: Paula"
              value={formData.nombre}
              onChange={(e) => {
                const v = e.target.value;
                setFormData(p => ({ ...p, nombre: v }));
                setShowNombreDropdown(v.trim().length >= 2 && responsablesFrecuentes.length > 0 && !modoNuevoContacto);
              }}
              style={{ width: '100%', padding: '0.7rem 0.85rem', background: '#0f172a', border: '1px solid #334155', borderRadius: '0.65rem', color: '#fff', fontSize: '0.94rem', boxSizing: 'border-box' }}
            />
            {showNombreDropdown && (() => {
              const q = formData.nombre.trim().toLowerCase();
              const matches = responsablesFrecuentes.filter(r =>
                (`${r.nombre || ''} ${r.apellido || ''} ${r.label || ''}`).toLowerCase().includes(q) &&
                r.contacto_ref !== formData.contactoRef
              );
              if (matches.length === 0) return null;
              return (
                <div style={{ marginTop: '6px', background: '#1e293b', border: '1px solid #475569', borderRadius: '0.65rem', overflow: 'hidden' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '0.35rem 0.7rem', background: '#0f172a', borderBottom: '1px solid #334155', fontSize: '0.72rem', color: '#94a3b8', fontWeight: '700' }}>
                    <span>Contactos guardados del local</span>
                    <button type="button" onClick={() => setShowNombreDropdown(false)} style={{ background: 'transparent', border: 'none', color: '#cbd5e1', cursor: 'pointer', fontWeight: '800' }}>✕</button>
                  </div>
                  {matches.map((r, i) => (
                    <div
                      key={r.contacto_ref || i}
                      onClick={() => {
                        setShowNombreDropdown(false);
                        setEnriquecerContactoHint(Boolean(r.incompleto || !r.nombre || !r.apellido || !r.cargo));
                        setFormData(p => ({
                          ...p,
                          nombre: r.nombre || '',
                          apellido: r.apellido || '',
                          cargoPreset: r.cargo ? (CARGOS.includes(r.cargo) && r.cargo !== 'Otro' ? r.cargo : 'Otro') : '',
                          cargoOtro: r.cargo && !CARGOS.includes(r.cargo) ? r.cargo : '',
                          celular: r.contacto_ref ? '' : (r.celular || p.celular),
                          contactoRef: r.contacto_ref || '',
                          celularMascara: r.celular_mascara || '',
                          editandoCelular: !r.contacto_ref
                        }));
                      }}
                      style={{ padding: '0.55rem 0.8rem', borderBottom: '1px solid #334155', cursor: 'pointer', fontSize: '0.84rem', color: '#f8fafc' }}
                    >
                      {r.label}
                    </div>
                  ))}
                </div>
              );
            })()}
          </div>

          <div>
            <label style={{ display: 'block', fontSize: '0.78rem', fontWeight: '700', color: '#cbd5e1', marginBottom: '0.28rem' }}>Apellido *</label>
            <input
              type="text"
              placeholder="Ej: Gómez"
              value={formData.apellido}
              onChange={(e) => setFormData(p => ({ ...p, apellido: e.target.value }))}
              style={{ width: '100%', padding: '0.7rem 0.85rem', background: '#0f172a', border: '1px solid #334155', borderRadius: '0.65rem', color: '#fff', fontSize: '0.94rem', boxSizing: 'border-box' }}
            />
          </div>

          <div>
            <label style={{ display: 'block', fontSize: '0.78rem', fontWeight: '700', color: '#cbd5e1', marginBottom: '0.32rem' }}>Cargo o rol en el local *</label>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.38rem' }}>
              {CARGOS.map(c => (
                <button
                  key={c}
                  type="button"
                  onClick={() => setFormData(p => ({ ...p, cargoPreset: c }))}
                  style={{
                    padding: '0.4rem 0.7rem',
                    borderRadius: '999px',
                    border: '1px solid',
                    borderColor: formData.cargoPreset === c ? '#38bdf8' : '#334155',
                    background: formData.cargoPreset === c ? 'rgba(56, 189, 248, 0.2)' : '#0f172a',
                    color: formData.cargoPreset === c ? '#38bdf8' : '#cbd5e1',
                    fontSize: '0.77rem',
                    fontWeight: formData.cargoPreset === c ? '700' : '500',
                    cursor: 'pointer'
                  }}
                >
                  {c}
                </button>
              ))}
            </div>
            {formData.cargoPreset === 'Otro' && (
              <input
                type="text"
                placeholder="Escribí tu cargo o rol"
                value={formData.cargoOtro}
                onChange={(e) => setFormData(p => ({ ...p, cargoOtro: e.target.value }))}
                style={{ width: '100%', marginTop: '0.45rem', padding: '0.65rem 0.85rem', background: '#0f172a', border: '1px solid #334155', borderRadius: '0.65rem', color: '#fff', fontSize: '0.9rem', boxSizing: 'border-box' }}
              />
            )}
          </div>

          <div>
            <label style={{ display: 'block', fontSize: '0.78rem', fontWeight: '700', color: '#cbd5e1', marginBottom: '0.28rem' }}>Celular / WhatsApp *</label>
            {formData.contactoRef && !formData.editandoCelular ? (
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.6rem', padding: '0.65rem 0.85rem', borderRadius: '0.65rem', border: '1px solid #10b981', background: 'rgba(16, 185, 129, 0.12)', color: '#a7f3d0' }}>
                <div>
                  <div style={{ fontSize: '0.7rem', color: '#6ee7b7' }}>📱 Celular registrado</div>
                  <strong style={{ fontSize: '0.94rem' }}>{formData.celularMascara || '••• ****'}</strong>
                </div>
                <button
                  type="button"
                  onClick={() => setFormData(p => ({ ...p, editandoCelular: true, contactoRef: '', celularMascara: '', celular: '' }))}
                  style={{ padding: '0.35rem 0.6rem', borderRadius: '0.45rem', border: '1px solid #10b981', background: '#0f172a', color: '#6ee7b7', fontSize: '0.75rem', fontWeight: '700', cursor: 'pointer' }}
                >
                  ✏️ Cambiar número
                </button>
              </div>
            ) : (
              <div style={{ position: 'relative' }}>
                <Phone size={16} color="#64748b" style={{ position: 'absolute', left: '0.85rem', top: '50%', transform: 'translateY(-50%)' }} />
                <input
                  type="tel"
                  placeholder="Ej: 221 555-1234"
                  value={formData.celular}
                  onChange={(e) => setFormData(p => ({ ...p, celular: formatCelularArg(e.target.value) }))}
                  style={{ width: '100%', padding: '0.7rem 0.85rem 0.7rem 2.4rem', background: '#0f172a', border: '1px solid #334155', borderRadius: '0.65rem', color: '#fff', fontSize: '0.94rem', boxSizing: 'border-box' }}
                />
              </div>
            )}
          </div>
        </div>
        );
        return modoEdicionRapida ? renderAccSection(1, '1. Quién prepara la devolución', resumenS1, s1Body) : s1Body;
      })()}

      {/* PASO 2 */}
      {(modoEdicionRapida || step === 2) && (() => {
        const s2Body = (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.9rem' }}>
          {!modoEdicionRapida && (
          <div>
            <h3 style={{ fontSize: '1.1rem', fontWeight: '800', color: '#f8fafc', margin: '0 0 0.2rem', display: 'flex', alignItems: 'center', gap: '0.45rem' }}>
              <Package size={18} color="#38bdf8" /> ¿Qué producto devolvés y por qué?
            </h3>
            <p style={{ fontSize: '0.8rem', color: '#94a3b8', margin: 0 }}>
              Escribilo con tus palabras. Si tenés la etiqueta del envase, el código exacto te lo pedimos en el Paso 4.
            </p>
          </div>
          )}

          <div>
            <label style={{ display: 'block', fontSize: '0.78rem', fontWeight: '700', color: '#cbd5e1', marginBottom: '0.28rem' }}>Producto *</label>
            <input
              type="text"
              placeholder="Ej: Nuez mariposa extra light, Almendra pelada, Mix frutos secos..."
              value={formData.descripcionExterna}
              onChange={(e) => {
                setFormData(p => ({ ...p, descripcionExterna: e.target.value }));
              }}
              style={{ width: '100%', padding: '0.7rem 0.85rem', background: '#0f172a', border: '1px solid #334155', borderRadius: '0.65rem', color: '#fff', fontSize: '0.94rem', boxSizing: 'border-box' }}
            />
            <div style={{ fontSize: '0.72rem', color: '#94a3b8', marginTop: '0.28rem' }}>
              No hace falta buscar códigos ni gramajes acá; contanos qué mercadería es.
            </div>
          </div>

          <div>
            <label style={{ display: 'block', fontSize: '0.78rem', fontWeight: '700', color: '#cbd5e1', marginBottom: '0.32rem' }}>Motivo *</label>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.38rem' }}>
              {MOTIVOS_FRECUENTES.map(m => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => setFormData(p => ({ ...p, motivoBase: m.valor }))}
                  style={{
                    padding: '0.4rem 0.7rem',
                    borderRadius: '999px',
                    border: '1px solid',
                    borderColor: formData.motivoBase === m.valor ? '#38bdf8' : '#334155',
                    background: formData.motivoBase === m.valor ? 'rgba(56, 189, 248, 0.2)' : '#0f172a',
                    color: formData.motivoBase === m.valor ? '#38bdf8' : '#cbd5e1',
                    fontSize: '0.77rem',
                    fontWeight: formData.motivoBase === m.valor ? '700' : '500',
                    cursor: 'pointer'
                  }}
                >
                  {m.label}
                </button>
              ))}
            </div>
            <input
              type="text"
              placeholder="Aclaración breve (opcional)"
              value={formData.motivoDetalle}
              onChange={(e) => setFormData(p => ({ ...p, motivoDetalle: e.target.value }))}
              style={{ width: '100%', marginTop: '0.5rem', padding: '0.65rem 0.85rem', background: '#0f172a', border: '1px solid #334155', borderRadius: '0.65rem', color: '#fff', fontSize: '0.88rem', boxSizing: 'border-box' }}
            />
          </div>
        </div>
        );
        return modoEdicionRapida ? renderAccSection(2, '2. Producto y Motivo', resumenS2, s2Body) : s2Body;
      })()}

      {/* PASO 3 */}
      {(modoEdicionRapida || step === 3) && (() => {
        const s3Body = (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.85rem' }}>
          {!modoEdicionRapida && (
          <div>
            <h3 style={{ fontSize: '1.1rem', fontWeight: '800', color: '#f8fafc', margin: '0 0 0.2rem' }}>
              ¿Cuántos envases y cuánto pesan?
            </h3>
            <p style={{ fontSize: '0.8rem', color: '#94a3b8', margin: 0 }}>
              Separamos envases físicos de los kilos para evitar errores.
            </p>
          </div>
          )}

          <div style={{ background: '#0f172a', border: '1px solid #334155', borderRadius: '0.75rem', padding: '0.85rem' }}>
            <div style={{ fontSize: '0.79rem', fontWeight: '700', color: '#cbd5e1', marginBottom: '0.45rem' }}>1) Cantidad física que carga el chofer</div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.35rem', marginBottom: '0.55rem' }}>
              {TIPOS_BULTO.map(tb => (
                <button
                  key={tb}
                  type="button"
                  onClick={() => setFormData(p => ({ ...p, tipoBulto: tb }))}
                  style={{
                    padding: '0.35rem 0.68rem',
                    borderRadius: '999px',
                    border: '1px solid',
                    borderColor: formData.tipoBulto === tb ? '#38bdf8' : '#334155',
                    background: formData.tipoBulto === tb ? 'rgba(56, 189, 248, 0.2)' : '#1e293b',
                    color: formData.tipoBulto === tb ? '#38bdf8' : '#cbd5e1',
                    fontSize: '0.78rem',
                    cursor: 'pointer'
                  }}
                >
                  {tb}
                </button>
              ))}
            </div>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', background: '#1e293b', border: '1px solid #334155', borderRadius: '0.65rem', padding: '0.3rem' }}>
              <button type="button" onClick={() => setFormData(p => { const nb = Math.max(1, p.bultos - 1); return { ...p, bultos: nb, modoPeso: nb === 1 ? 'TOTAL' : p.modoPeso }; })} style={{ width: '44px', height: '40px', background: '#334155', color: '#fff', border: 'none', borderRadius: '0.5rem', fontSize: '1.25rem', fontWeight: '800', cursor: 'pointer' }}>−</button>
              <div style={{ textAlign: 'center' }}>
                <input
                  type="number"
                  min="1"
                  value={formData.bultos}
                  onChange={(e) => { const v = Math.max(1, parseInt(e.target.value, 10) || 1); setFormData(p => ({ ...p, bultos: v, modoPeso: v === 1 ? 'TOTAL' : p.modoPeso })); }}
                  style={{ width: '60px', textAlign: 'center', background: 'transparent', border: 'none', color: '#fff', fontSize: '1.15rem', fontWeight: '800', outline: 'none' }}
                />
                <span style={{ fontSize: '0.84rem', color: '#94a3b8' }}>{pluralUnidad(formData.tipoBulto, formData.bultos)}</span>
              </div>
              <button type="button" onClick={() => setFormData(p => ({ ...p, bultos: p.bultos + 1 }))} style={{ width: '44px', height: '40px', background: '#334155', color: '#fff', border: 'none', borderRadius: '0.5rem', fontSize: '1.25rem', fontWeight: '800', cursor: 'pointer' }}>+</button>
            </div>
          </div>

          <div style={{ background: '#0f172a', border: '1px solid #334155', borderRadius: '0.75rem', padding: '0.85rem' }}>
            <div style={{ fontSize: '0.79rem', fontWeight: '700', color: '#cbd5e1', marginBottom: '0.45rem' }}>
              {formData.bultos < 2
                ? `2) ¿Cuánto pesa esa ${formData.tipoBulto.toLowerCase()} (en kg)?`
                : (formData.modoPeso === 'CADA'
                  ? `2) ¿Cuánto pesa CADA ${formData.tipoBulto.toLowerCase()} (en kg)?`
                  : `2) ¿Cuánto pesan los ${formData.bultos} envases EN TOTAL (en kg)?`)}
            </div>
            {formData.bultos >= 2 && (
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.4rem', marginBottom: '0.5rem' }}>
                <button type="button" onClick={() => setFormData(p => ({ ...p, modoPeso: 'CADA' }))} style={{ padding: '0.42rem', borderRadius: '0.5rem', border: '1px solid', borderColor: formData.modoPeso === 'CADA' ? '#38bdf8' : '#334155', background: formData.modoPeso === 'CADA' ? 'rgba(56, 189, 248, 0.2)' : '#1e293b', color: '#f8fafc', fontSize: '0.76rem', fontWeight: '700', cursor: 'pointer' }}>Peso de CADA envase</button>
                <button type="button" onClick={() => setFormData(p => ({ ...p, modoPeso: 'TOTAL' }))} style={{ padding: '0.42rem', borderRadius: '0.5rem', border: '1px solid', borderColor: formData.modoPeso === 'TOTAL' ? '#38bdf8' : '#334155', background: formData.modoPeso === 'TOTAL' ? 'rgba(56, 189, 248, 0.2)' : '#1e293b', color: '#f8fafc', fontSize: '0.76rem', fontWeight: '700', cursor: 'pointer' }}>Peso TOTAL juntos</button>
              </div>
            )}
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.35rem', marginBottom: '0.5rem' }}>
              {[1, 2, 5, 10, 20].map(kg => (
                <button key={kg} type="button" onClick={() => setFormData(p => ({ ...p, kilosInput: String(kg) }))} style={{ padding: '0.34rem 0.65rem', borderRadius: '999px', border: '1px solid', borderColor: parseNum(formData.kilosInput) === kg ? '#38bdf8' : '#334155', background: parseNum(formData.kilosInput) === kg ? 'rgba(56, 189, 248, 0.2)' : '#1e293b', color: '#cbd5e1', fontSize: '0.78rem', cursor: 'pointer' }}>
                  {kg} kg
                </button>
              ))}
            </div>
            <div style={{ position: 'relative' }}>
              <input
                type="text"
                inputMode="decimal"
                placeholder="Ej: 5"
                value={formData.kilosInput}
                onChange={(e) => setFormData(p => ({ ...p, kilosInput: e.target.value }))}
                style={{ width: '100%', padding: '0.7rem 2.8rem 0.7rem 0.85rem', background: '#1e293b', border: '1px solid #334155', borderRadius: '0.65rem', color: '#fff', fontSize: '1.08rem', fontWeight: '800', boxSizing: 'border-box' }}
              />
              <span style={{ position: 'absolute', right: '0.85rem', top: '50%', transform: 'translateY(-50%)', color: '#94a3b8', fontWeight: '700' }}>kg</span>
            </div>
          </div>

          {sospechaInversion && (
            <div style={{ background: 'rgba(245, 158, 11, 0.14)', border: '1px solid #f59e0b', borderRadius: '0.75rem', padding: '0.75rem', display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
              <div style={{ fontSize: '0.8rem', color: '#fde68a', display: 'flex', alignItems: 'flex-start', gap: '0.45rem' }}>
                <AlertTriangle size={17} style={{ flexShrink: 0, marginTop: '2px' }} />
                <span>
                  {formData.modoPeso === 'TOTAL'
                    ? `¿Seguro son ${formData.bultos} ${pluralUnidad(formData.tipoBulto, formData.bultos)} que pesan ${parseNum(formData.kilosInput)} kg en total, o es ${Math.max(1, Math.round(parseNum(formData.kilosInput)))} ${pluralUnidad(formData.tipoBulto, Math.max(1, Math.round(parseNum(formData.kilosInput))))} de ${formData.bultos} kg?`
                    : `Cargaste ${formData.bultos} ${pluralUnidad(formData.tipoBulto, formData.bultos)} de ${parseNum(formData.kilosInput)} kg c/u (${kilosTotales} kg totales). ¿Seguro no están invertidos?`}
                </span>
              </div>
              <button type="button" onClick={handleIntercambiarBultosKilos} style={{ alignSelf: 'flex-start', background: '#d97706', color: '#fff', border: 'none', borderRadius: '0.5rem', padding: '0.4rem 0.75rem', fontSize: '0.8rem', fontWeight: '700', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '0.3rem' }}>
                <ArrowLeftRight size={14} /> Intercambiar
              </button>
            </div>
          )}

          <div style={{ background: 'rgba(56, 189, 248, 0.1)', border: '1px solid rgba(56, 189, 248, 0.35)', borderRadius: '0.75rem', padding: '0.75rem', fontSize: '0.83rem', color: '#e0f2fe' }}>
            {kilosTotales > 0
              ? <>El chofer va a retirar: <strong>{formData.bultos} {pluralUnidad(formData.tipoBulto, formData.bultos)}</strong> de <strong>{formData.descripcionExterna || 'mercadería'}</strong> — <strong>{kilosTotales} kg totales</strong>.</>
              : 'Indicá cuántos kilos pesa para completar este paso.'}
          </div>
        </div>
        );
        return modoEdicionRapida ? renderAccSection(3, '3. Envases y Peso', resumenS3, s3Body) : s3Body;
      })()}

      {/* PASO 4 */}
      {(modoEdicionRapida || step === 4) && (() => {
        const s4Body = (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.85rem' }}>
          {!modoEdicionRapida && (
          <div>
            <h3 style={{ fontSize: '1.1rem', fontWeight: '800', color: '#f8fafc', margin: '0 0 0.2rem', display: 'flex', alignItems: 'center', gap: '0.45rem' }}>
              <Tag size={18} color="#38bdf8" /> Código de Artículo y Nº de Lote
            </h3>
            <p style={{ fontSize: '0.8rem', color: '#94a3b8', margin: 0 }}>
              Al escribir el código te mostramos el producto que corresponde para evitar errores.
            </p>
          </div>
          )}

          {!formData.sinDatosEtiqueta && (
            <>
              <div style={{ background: '#0f172a', border: '1px solid #334155', borderRadius: '0.75rem', padding: '0.75rem', display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.75rem', alignItems: 'center' }}>
                <div style={{ background: '#f8fafc', color: '#0f172a', borderRadius: '0.5rem', padding: '0.5rem', fontSize: '0.72rem' }}>
                  <div style={{ fontWeight: '900', borderBottom: '1px solid #cbd5e1', paddingBottom: '2px', marginBottom: '4px', fontSize: '0.66rem' }}>ETIQUETA LAMDA</div>
                  <div>Art. / Cód: <strong>NCECAMX5</strong></div>
                  <div>Nº de Lote: <strong>L-2026-0412</strong></div>
                </div>
                <div style={{ fontSize: '0.75rem', color: '#94a3b8', lineHeight: 1.35 }}>
                  Buscá estos dos datos en las etiquetas térmicas pegadas al envase.
                </div>
              </div>

              <div>
                <label style={{ display: 'block', fontSize: '0.78rem', fontWeight: '700', color: '#cbd5e1', marginBottom: '0.28rem' }}>Código / Nº de Artículo</label>
                <input
                  type="text"
                  placeholder="Ej: NCECAMX5 o 1111631478"
                  value={formData.codigoArticulo}
                  onChange={(e) => setFormData(p => ({ ...p, codigoArticulo: e.target.value }))}
                  style={{ width: '100%', padding: '0.7rem 0.85rem', background: '#0f172a', border: '1px solid #334155', borderRadius: '0.65rem', color: '#fff', fontSize: '0.92rem', boxSizing: 'border-box' }}
                />
                {formData.codigoArticulo.trim().length >= 2 && lookupResult && (
                  lookupResult.found ? (
                    <div style={{ marginTop: '0.45rem', background: 'rgba(16, 185, 129, 0.14)', border: '1px solid #10b981', borderRadius: '0.65rem', padding: '0.65rem 0.8rem', fontSize: '0.8rem', color: '#a7f3d0' }}>
                      <div style={{ fontWeight: '800' }}>✅ Artículo encontrado: [{lookupResult.articulo_numero}] {lookupResult.descripcion}</div>
                      <div style={{ fontSize: '0.76rem', color: '#d1fae5', marginTop: '2px' }}>Verificá que coincida con lo que devolvés.</div>
                      {formData.descripcionExterna.trim().toLowerCase() !== String(lookupResult.descripcion || '').trim().toLowerCase() && (
                        <button
                          type="button"
                          onClick={() => {
                            setFormData(p => ({ ...p, descripcionExterna: lookupResult.descripcion }));
                          }}
                          style={{ marginTop: '0.4rem', background: '#0f172a', border: '1px solid #10b981', color: '#6ee7b7', borderRadius: '0.45rem', padding: '0.3rem 0.6rem', fontSize: '0.74rem', fontWeight: '700', cursor: 'pointer' }}
                        >
                          Usar "{lookupResult.descripcion}"
                        </button>
                      )}
                    </div>
                  ) : (
                    formData.codigoArticulo.trim().length >= 3 && (
                      <div style={{ marginTop: '0.45rem', background: 'rgba(245, 158, 11, 0.12)', border: '1px solid #f59e0b', borderRadius: '0.65rem', padding: '0.6rem 0.8rem', fontSize: '0.78rem', color: '#fde68a' }}>
                        <strong>ℹ️ No encontramos un artículo exacto con "{formData.codigoArticulo.trim()}"</strong>. Revisá si hay algún número mal tipeado; si así figura en tu envase, podés seguir igual.
                      </div>
                    )
                  )
                )}
              </div>

              <div>
                <label style={{ display: 'block', fontSize: '0.78rem', fontWeight: '700', color: '#cbd5e1', marginBottom: '0.28rem' }}>Nº de Lote</label>
                <input
                  type="text"
                  placeholder="Ej: L-2026-0412 o 12345"
                  value={formData.numeroLote}
                  onChange={(e) => setFormData(p => ({ ...p, numeroLote: e.target.value }))}
                  style={{ width: '100%', padding: '0.7rem 0.85rem', background: '#0f172a', border: '1px solid #334155', borderRadius: '0.65rem', color: '#fff', fontSize: '0.92rem', boxSizing: 'border-box' }}
                />
              </div>
            </>
          )}

          <button
            type="button"
            onClick={() => {
              const nextVal = !formData.sinDatosEtiqueta;
              if (nextVal) setLookupResult(null);
              setFormData(p => ({
                ...p,
                sinDatosEtiqueta: nextVal,
                ...(nextVal ? { codigoArticulo: '', numeroLote: '' } : {})
              }));
            }}
            style={{
              padding: '0.62rem 0.85rem',
              borderRadius: '0.65rem',
              border: '1px solid',
              borderColor: formData.sinDatosEtiqueta ? '#f59e0b' : '#475569',
              background: formData.sinDatosEtiqueta ? 'rgba(245, 158, 11, 0.16)' : '#0f172a',
              color: formData.sinDatosEtiqueta ? '#fde68a' : '#cbd5e1',
              fontSize: '0.82rem',
              fontWeight: '700',
              cursor: 'pointer'
            }}
          >
            {formData.sinDatosEtiqueta ? '🏷️ Tengo los códigos de la etiqueta' : '❓ No tengo o no encuentro estos códigos'}
          </button>

          {formData.sinDatosEtiqueta && (
            <div style={{ background: 'rgba(245, 158, 11, 0.08)', border: '1px solid #f59e0b', borderRadius: '0.75rem', padding: '0.75rem' }}>
              <div style={{ fontSize: '0.78rem', fontWeight: '700', color: '#fde68a', marginBottom: '0.45rem' }}>
                Contanos brevemente el motivo para poder avanzar: *
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.35rem', marginBottom: '0.5rem' }}>
                {MOTIVOS_SIN_ETIQUETA.map(ms => (
                  <button
                    key={ms}
                    type="button"
                    onClick={() => setFormData(p => ({
                      ...p,
                      motivoSinEtiquetaChip: ms,
                      motivoSinEtiqueta: ms === 'Otro motivo' ? '' : ms
                    }))}
                    style={{
                      padding: '0.35rem 0.65rem',
                      borderRadius: '999px',
                      border: '1px solid',
                      borderColor: formData.motivoSinEtiquetaChip === ms ? '#f59e0b' : '#475569',
                      background: formData.motivoSinEtiquetaChip === ms ? 'rgba(245, 158, 11, 0.25)' : '#0f172a',
                      color: '#f8fafc',
                      fontSize: '0.75rem',
                      cursor: 'pointer'
                    }}
                  >
                    {ms}
                  </button>
                ))}
              </div>
              <textarea
                rows="2"
                placeholder="Ej: Se borró la etiqueta / ya trasvasamos la mercadería..."
                value={formData.motivoSinEtiqueta}
                onChange={(e) => setFormData(p => ({ ...p, motivoSinEtiqueta: e.target.value }))}
                style={{ width: '100%', padding: '0.6rem 0.75rem', background: '#0f172a', border: '1px solid #f59e0b', borderRadius: '0.55rem', color: '#fff', fontSize: '0.86rem', boxSizing: 'border-box' }}
              />
            </div>
          )}
        </div>
        );
        return modoEdicionRapida ? renderAccSection(4, '4. Código de Artículo y Lote', resumenS4, s4Body) : s4Body;
      })()}

      {/* PASO 5 / SECCIÓN 5 */}
      {(modoEdicionRapida || step === 5) && (
        modoEdicionRapida
          ? renderAccSection(5, '5. Fotos y Video (opcional)', resumenS5, renderBloqueEvidencia())
          : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.8rem' }}>
              <div>
                <h3 style={{ fontSize: '1.1rem', fontWeight: '800', color: '#f8fafc', margin: '0 0 0.2rem' }}>Revisá y Confirmá</h3>
                <p style={{ fontSize: '0.8rem', color: '#94a3b8', margin: 0 }}>
                  Verificá que los datos estén bien antes de confirmar el retiro.
                </p>
              </div>
              <div style={{ background: '#0f172a', border: '1px solid #334155', borderRadius: '0.85rem', padding: '1rem', display: 'flex', flexDirection: 'column', gap: '0.5rem', fontSize: '0.86rem' }}>
                <div><span style={{ color: '#64748b' }}>Preparó:</span> <strong>{formData.nombre} {formData.apellido} ({cargoFinal})</strong></div>
                <div><span style={{ color: '#64748b' }}>Celular:</span> <strong>{(!formData.editandoCelular && formData.contactoRef && formData.celularMascara) ? formData.celularMascara : formData.celular}</strong></div>
                <div><span style={{ color: '#64748b' }}>Producto:</span> <strong style={{ color: '#38bdf8' }}>{formData.descripcionExterna}</strong></div>
                {lookupResult?.found && (
                  <div><span style={{ color: '#64748b' }}>Art. detectado:</span> <strong style={{ color: '#34d399' }}>[{lookupResult.articulo_numero}] {lookupResult.descripcion}</strong></div>
                )}
                <div><span style={{ color: '#64748b' }}>Motivo:</span> <strong>{motivoFinal}</strong></div>
                <div><span style={{ color: '#64748b' }}>Cantidad:</span> <strong>{formData.bultos} {pluralUnidad(formData.tipoBulto, formData.bultos)} · {kilosTotales} kg totales</strong></div>
                <div><span style={{ color: '#64748b' }}>Art. y Lote:</span> <strong>{etiquetaResumen}</strong></div>
                {evidencias.length > 0 && (
                  <div><span style={{ color: '#64748b' }}>Evidencia adjunta:</span> <strong style={{ color: '#38bdf8' }}>📎 {fotosCount} foto(s) · {videosCount} video</strong></div>
                )}
              </div>

              {renderBloqueEvidencia()}
            </div>
          )
      )}

      {/* Footer CTA */}
      <button
        type="button"
        disabled={!pasoActualValido}
        onClick={() => {
          if (!pasoActualValido) return;
          if (modoEdicionRapida || step >= TOTAL_STEPS) {
            handleConfirmar();
          } else {
            setStep(s => s + 1);
          }
        }}
        style={{
          width: '100%',
          marginTop: '0.35rem',
          padding: '0.88rem',
          background: !pasoActualValido ? '#334155' : ((modoEdicionRapida || step === TOTAL_STEPS) ? '#10b981' : '#2563eb'),
          color: !pasoActualValido ? '#64748b' : '#fff',
          border: 'none',
          borderRadius: '0.75rem',
          fontWeight: '800',
          fontSize: '0.96rem',
          cursor: !pasoActualValido ? 'not-allowed' : 'pointer',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          gap: '0.45rem'
        }}
      >
        {modoEdicionRapida
          ? (uploadingCount > 0 ? 'Subiendo evidencia...' : (submitting ? 'Guardando cambios...' : '💾 Guardar cambios'))
          : (step === TOTAL_STEPS ? (uploadingCount > 0 ? 'Subiendo evidencia...' : (submitting ? 'Guardando...' : '✅ Confirmar Pre-retiro')) : (<>Continuar <ArrowRight size={17} /></>))}
      </button>

      {/* Modal QR Handoff */}
      {showQrModal && (
        <div
          onClick={(e) => { if (e.target === e.currentTarget) setShowQrModal(false); }}
          style={{ position: 'fixed', inset: 0, background: 'rgba(15, 23, 42, 0.78)', zIndex: 1300, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '1rem' }}
        >
          <div style={{ background: '#ffffff', color: '#0f172a', borderRadius: '1rem', padding: '1.25rem', maxWidth: '370px', width: '100%', textAlign: 'center' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.5rem' }}>
              <h4 style={{ margin: 0, fontSize: '1.02rem', fontWeight: '800' }}>📱 Seguir desde otro celular</h4>
              <button type="button" onClick={() => setShowQrModal(false)} style={{ background: '#f1f5f9', border: 'none', borderRadius: '50%', width: '30px', height: '30px', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                <X size={16} />
              </button>
            </div>
            <p style={{ fontSize: '0.82rem', color: '#475569', margin: '0 0 0.85rem' }}>
              Escaneá este QR con la cámara del celular de depósito para cargar kilos y lote directamente frente al bulto.
            </p>
            <div style={{ background: '#f8fafc', border: '1px solid #cbd5e1', borderRadius: '0.75rem', padding: '0.75rem', display: 'flex', justifyContent: 'center', marginBottom: '0.85rem' }}>
              {qrDataUrl
                ? <img src={qrDataUrl} alt="QR Retiro" style={{ width: '210px', height: '210px', display: 'block' }} />
                : <span style={{ fontSize: '0.82rem', color: '#64748b' }}>Generando QR...</span>}
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.5rem' }}>
              <button
                type="button"
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(qrUrlActivo || window.location.href);
                    setCopiedQr(true);
                    setTimeout(() => setCopiedQr(false), 2000);
                  } catch (_) {}
                }}
                style={{ padding: '0.65rem', borderRadius: '0.65rem', border: '1px solid #cbd5e1', background: '#fff', color: '#0f172a', fontWeight: '700', fontSize: '0.82rem', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '0.35rem' }}
              >
                <Copy size={14} /> {copiedQr ? 'Copiado' : 'Copiar link'}
              </button>
              <button
                type="button"
                onClick={() => setShowQrModal(false)}
                style={{ padding: '0.65rem', borderRadius: '0.65rem', border: 'none', background: '#2563eb', color: '#fff', fontWeight: '700', fontSize: '0.82rem', cursor: 'pointer' }}
              >
                Cerrar
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
