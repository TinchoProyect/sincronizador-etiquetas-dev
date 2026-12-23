import React, { useState, useEffect, useCallback } from 'react';
import {
  Banknote,
  PackageCheck,
  ArrowLeft,
  Eye,
  Trash2,
  FileText,
  MessageSquare,
  RefreshCw,
  Loader2,
  Receipt,
  Filter,
  Users,
  Copy,
  QrCode
} from 'lucide-react';
import QRCode from 'qrcode';
import Swal from 'sweetalert2';
import { supabase, isSupabaseOfflineLab } from '../supabaseClient';
import { CANONICAL_PORTAL_URL, API_BASE_URL, esHostLaboratorioRed } from '../utils/portalConfig';
import { registrarAccesoTelemetria } from '../utils/telemetria';
import AsistenteEnsobradoAustero, {
  formatCurrencyArs,
  construirMensajeWhatsAppColaborador
} from '../components/AsistenteEnsobradoAustero';

const DRAFT_STORAGE_KEY = 'lamda_b2b_sobre_draft_v2';

function generarCodigoSobreNuevo() {
  const randomNum = Math.floor(100000 + Math.random() * 900000);
  return `SOB-${randomNum}`;
}

function leerBorradorSobre() {
  try {
    const raw = sessionStorage.getItem(DRAFT_STORAGE_KEY);
    if (!raw) return null;
    return JSON.parse(raw);
  } catch (_) {
    return null;
  }
}

function obtenerBaseUrlCompartible() {
  if (typeof window === 'undefined') return CANONICAL_PORTAL_URL;
  if (isSupabaseOfflineLab) return window.location.origin;
  return esHostLaboratorioRed(window.location.hostname) ? CANONICAL_PORTAL_URL : window.location.origin;
}

function construirLinkPublicoSobre(s, baseAppUrl) {
  if (!s) return '';
  if (s.token_colaborador) {
    return `${baseAppUrl}/#ensobrado/colab/${s.token_colaborador}`;
  }
  if (s.token_publico) {
    const qs = s.colaborador_nombre ? `?encargado=${encodeURIComponent(s.colaborador_nombre)}` : '';
    return `${baseAppUrl}/#ensobrado/abierto/${s.token_publico}${qs}`;
  }
  return '';
}

export default function PagosEfectivo({ profile, onNavigateToCC, onNavigateToHome }) {
  const borradorInicial = leerBorradorSobre();
  const esModoLocalOffline = isSupabaseOfflineLab || profile?.cliente_id === 'LAB-DEMO';

  const [activeTab, setActiveTab] = useState('nuevo'); // 'nuevo' | 'historial'
  const [step, setStep] = useState(borradorInicial?.step || 1);

  // Saldo de Cuenta Corriente (usado como sugerencia discreta en Paso 1 y visible en Mis Sobres)
  const [saldoActual, setSaldoActual] = useState(0);
  const [loadingSaldo, setLoadingSaldo] = useState(true);

  // Estado del asistente (persistido en sessionStorage ante apertura de cámara móvil)
  const [montoDeclarado, setMontoDeclarado] = useState(borradorInicial?.montoDeclarado || '');
  const [cantidadesBilletes, setCantidadesBilletes] = useState(borradorInicial?.cantidadesBilletes || {});
  const [codigoSobre, setCodigoSobre] = useState(() => borradorInicial?.codigoSobre || generarCodigoSobreNuevo());
  const [modalidadEntrega, setModalidadEntrega] = useState(borradorInicial?.modalidadEntrega || 'CHOFER');
  const [nombreColaborador, setNombreColaborador] = useState(borradorInicial?.nombreColaborador || '');
  const [observaciones, setObservaciones] = useState(borradorInicial?.observaciones || '');
  const [sobreDelegadoDraft, setSobreDelegadoDraft] = useState(borradorInicial?.sobreDelegadoDraft || null);

  const [subiendo, setSubiendo] = useState(false);
  const [sobreRecienCompletado, setSobreRecienCompletado] = useState(null);

  // Historial de Sobres
  const [sobres, setSobres] = useState([]);
  const [loadingSobres, setLoadingSobres] = useState(false);
  const [mostrarCancelados, setMostrarCancelados] = useState(false);

  const clienteTitulo =
    profile?.nombre_empresa ||
    profile?.nombre_completo ||
    (profile?.cliente_id ? `Cliente ${profile.cliente_id}` : 'Cliente');

  useEffect(() => {
    if (sobreRecienCompletado) return;
    try {
      sessionStorage.setItem(
        DRAFT_STORAGE_KEY,
        JSON.stringify({
          step,
          montoDeclarado,
          cantidadesBilletes,
          codigoSobre,
          modalidadEntrega,
          nombreColaborador,
          observaciones,
          sobreDelegadoDraft
        })
      );
    } catch (_) {}
  }, [step, montoDeclarado, cantidadesBilletes, codigoSobre, modalidadEntrega, nombreColaborador, observaciones, sobreDelegadoDraft, sobreRecienCompletado]);

  const fetchSaldoCuentaCorriente = useCallback(async () => {
    if (!profile?.cliente_id || esModoLocalOffline) {
      setLoadingSaldo(false);
      return;
    }
    try {
      setLoadingSaldo(true);
      const { data, error } = await supabase
        .from('clientes_b2b_cuentas_corrientes')
        .select('saldo')
        .eq('cliente_id', profile.cliente_id)
        .order('created_at', { ascending: false })
        .order('local_movimiento_id', { ascending: false })
        .limit(1);

      if (error) throw error;
      setSaldoActual(data && data.length > 0 ? (parseFloat(data[0].saldo) || 0) : 0);
    } catch (err) {
      console.error('Error al cargar saldo de cuenta corriente:', err.message);
    } finally {
      setLoadingSaldo(false);
    }
  }, [profile?.cliente_id, esModoLocalOffline]);

  const fetchHistorialSobres = useCallback(async () => {
    if (!profile?.cliente_id) return;
    try {
      setLoadingSobres(true);
      if (esModoLocalOffline) {
        const cid = profile.cliente_id === 'LAB-DEMO' ? '' : encodeURIComponent(profile.cliente_id);
        const res = await fetch(`${API_BASE_URL}/api/logistica/pagos-efectivo${cid ? `?cliente_id=${cid}` : ''}`);
        const json = await res.json();
        setSobres(Array.isArray(json?.sobres) ? json.sobres : []);
        return;
      }

      const { data, error } = await supabase
        .from('clientes_b2b_pagos_efectivo')
        .select('*')
        .eq('cliente_id', profile.cliente_id)
        .order('created_at', { ascending: false });

      if (error) throw error;
      setSobres(data || []);
    } catch (err) {
      console.error('Error al cargar historial de sobres:', err.message);
    } finally {
      setLoadingSobres(false);
    }
  }, [profile?.cliente_id, esModoLocalOffline]);

  useEffect(() => {
    fetchSaldoCuentaCorriente();
    fetchHistorialSobres();

    const clientIdent =
      profile?.nombre_empresa ||
      profile?.nombre_completo ||
      profile?.email ||
      (profile?.cliente_id ? `Cliente ${profile.cliente_id}` : null);
    registrarAccesoTelemetria('Gestión de Pagos en Efectivo', clientIdent);
  }, [profile?.cliente_id, fetchSaldoCuentaCorriente, fetchHistorialSobres]);

  const handleMontoChange = (val) => {
    if (val !== montoDeclarado) {
      setCantidadesBilletes({});
    }
    setMontoDeclarado(val);
  };

  const resetFormNuevoSobre = () => {
    try {
      sessionStorage.removeItem(DRAFT_STORAGE_KEY);
    } catch (_) {}
    setSobreRecienCompletado(null);
    setSobreDelegadoDraft(null);
    setStep(1);
    setMontoDeclarado('');
    setCantidadesBilletes({});
    setModalidadEntrega('CHOFER');
    setNombreColaborador('');
    setObservaciones('');
    setCodigoSobre(generarCodigoSobreNuevo());
  };

  // Subir imagen a Supabase Storage (con fallback local en modo Laboratorio offline)
  const uploadImageToStorage = async (file, previewDataUrl, codSobre, pathSuffix) => {
    if (esModoLocalOffline) {
      return previewDataUrl || `lab-local://${codSobre}_${pathSuffix}_${Date.now()}.jpg`;
    }
    const fileExt = file.name.split('.').pop() || 'jpg';
    const fileName = `${profile.cliente_id}/${codSobre}_${pathSuffix}_${Date.now()}.${fileExt}`;

    const { error } = await supabase.storage
      .from('sobres_efectivo')
      .upload(fileName, file, {
        cacheControl: '3600',
        upsert: true
      });

    if (error) throw error;

    const { data: publicUrlData } = supabase.storage
      .from('sobres_efectivo')
      .getPublicUrl(fileName);

    return publicUrlData.publicUrl;
  };

  // Delegación ágil desde Paso 1 (monto fijo o monto abierto, reutilizando el mismo sobre si cambia de opción)
  const handleGenerarDelegacionPortal = async ({ modoMonto, monto, colaboradorNombre }) => {
    const tieneMontoFijo = modoMonto === 'FIJO' && Number(monto) > 0;
    const montoNum = tieneMontoFijo ? Math.round(Number(monto) * 100) / 100 : null;
    const baseAppUrl = obtenerBaseUrlCompartible();
    const nowIso = new Date().toISOString();

    if (esModoLocalOffline) {
      let draft = sobreDelegadoDraft;
      if (!draft?.tokenPublico) {
        const cidEfectivo = profile?.cliente_id && profile.cliente_id !== 'LAB-DEMO' ? profile.cliente_id : 'CB-0070';
        const resCrear = await fetch(`${API_BASE_URL}/api/logistica/pagos-efectivo/crear-sobre-derivado`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            cliente_id: cidEfectivo,
            monto_declarado: montoNum,
            colaborador_nombre: colaboradorNombre || null,
            derivado_por: clienteTitulo
          })
        });
        const jsonCrear = await resCrear.json();
        if (!jsonCrear?.success || !jsonCrear?.token_publico) {
          return { ok: false, error: jsonCrear?.error || 'No se pudo iniciar el sobre derivado.' };
        }
        draft = {
          id: jsonCrear.sobre?.id || null,
          codigoSobre: jsonCrear.codigo_sobre,
          tokenPublico: jsonCrear.token_publico,
          tokenColaborador: null
        };
        setCodigoSobre(jsonCrear.codigo_sobre);
      }

      const resDel = await fetch(`${API_BASE_URL}/api/logistica/pagos-efectivo/publico/${encodeURIComponent(draft.tokenPublico)}/delegar`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          monto: montoNum,
          modo_abierto: !tieneMontoFijo,
          colaborador_nombre: colaboradorNombre || null,
          fijado_por: clienteTitulo
        })
      });
      const jsonDel = await resDel.json();
      if (!jsonDel?.ok) {
        return { ok: false, error: jsonDel?.error || 'No se pudo configurar la delegación.' };
      }

      const draftActualizado = {
        ...draft,
        tokenColaborador: jsonDel.token_colaborador || null
      };
      setSobreDelegadoDraft(draftActualizado);
      fetchHistorialSobres();

      const urlFinal = tieneMontoFijo && draftActualizado.tokenColaborador
        ? `${baseAppUrl}/#ensobrado/colab/${draftActualizado.tokenColaborador}`
        : `${baseAppUrl}/#ensobrado/abierto/${draftActualizado.tokenPublico}${colaboradorNombre ? `?encargado=${encodeURIComponent(colaboradorNombre)}` : ''}`;

      return {
        ok: true,
        url: urlFinal,
        codigoSobre: draftActualizado.codigoSobre
      };
    }

    // Modo Supabase B2B autenticado
    const tokenPublico =
      sobreDelegadoDraft?.tokenPublico ||
      (crypto.randomUUID ? crypto.randomUUID() : `${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`);
    const tokenColaborador = tieneMontoFijo
      ? (sobreDelegadoDraft?.tokenColaborador ||
          (crypto.randomUUID ? crypto.randomUUID() : `${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`))
      : null;
    const codUsar = sobreDelegadoDraft?.codigoSobre || codigoSobre;

    if (sobreDelegadoDraft?.id) {
      const { error: updErr } = await supabase
        .from('clientes_b2b_pagos_efectivo')
        .update({
          monto_declarado: montoNum,
          monto_sugerido_inicial: montoNum,
          monto_bloqueado: tieneMontoFijo,
          monto_fijado_por: tieneMontoFijo ? clienteTitulo : null,
          monto_fijado_at: tieneMontoFijo ? nowIso : null,
          token_colaborador: tokenColaborador,
          colaborador_nombre: colaboradorNombre || null,
          sincronizado_local: false,
          updated_at: nowIso
        })
        .eq('id', sobreDelegadoDraft.id)
        .eq('cliente_id', profile.cliente_id);

      if (updErr) {
        return { ok: false, error: updErr.message };
      }

      const nextDraft = {
        ...sobreDelegadoDraft,
        tokenColaborador
      };
      setSobreDelegadoDraft(nextDraft);
      fetchHistorialSobres();

      const urlFinal = tieneMontoFijo
        ? `${baseAppUrl}/#ensobrado/colab/${tokenColaborador}`
        : `${baseAppUrl}/#ensobrado/abierto/${tokenPublico}${colaboradorNombre ? `?encargado=${encodeURIComponent(colaboradorNombre)}` : ''}`;

      return { ok: true, url: urlFinal, codigoSobre: codUsar };
    }

    const nuevoSobreDerivado = {
      codigo_sobre: codUsar,
      cliente_id: profile.cliente_id,
      monto_declarado: montoNum,
      monto_sugerido_inicial: montoNum,
      monto_bloqueado: tieneMontoFijo,
      monto_fijado_por: tieneMontoFijo ? clienteTitulo : null,
      monto_fijado_at: tieneMontoFijo ? nowIso : null,
      delegado_at: nowIso,
      cliente_nombre_snapshot: clienteTitulo,
      desglose_billetes: {},
      foto_frente_url: null,
      foto_dorso_url: null,
      modalidad_entrega: 'CHOFER',
      estado: 'PENDIENTE_ENSOBRADO',
      observaciones_cliente: null,
      token_publico: tokenPublico,
      token_colaborador: tokenColaborador,
      colaborador_nombre: colaboradorNombre || null,
      derivado_por: clienteTitulo,
      fecha_derivacion: nowIso,
      sincronizado_local: false
    };

    const { data, error } = await supabase
      .from('clientes_b2b_pagos_efectivo')
      .insert([nuevoSobreDerivado])
      .select()
      .single();

    if (error) {
      return { ok: false, error: error.message };
    }

    setSobreDelegadoDraft({
      id: data?.id || null,
      codigoSobre: codUsar,
      tokenPublico,
      tokenColaborador
    });
    fetchHistorialSobres();

    const urlFinal = tieneMontoFijo
      ? `${baseAppUrl}/#ensobrado/colab/${tokenColaborador}`
      : `${baseAppUrl}/#ensobrado/abierto/${tokenPublico}${colaboradorNombre ? `?encargado=${encodeURIComponent(colaboradorNombre)}` : ''}`;

    return { ok: true, url: urlFinal, codigoSobre: codUsar };
  };

  // Confirmar sobre cerrado en Portal B2B (con protección anti-duplicado y confirmación automática sin WhatsApp manual)
  const handleConfirmarSobrePortal = async ({
    fotoFrente,
    fotoFrentePreview,
    fotoDorso,
    fotoDorsoPreview,
    monto,
    cantidadesBilletes: desglose,
    modalidadEntrega: modalidad,
    nombreColaborador: encargado,
    observaciones: nota
  }) => {
    try {
      // Control anti-duplicado: verificar si ya existe otro sobre PREPARADO o reciente con el mismo importe
      const hace12Horas = Date.now() - (12 * 60 * 60 * 1000);
      const sobreDuplicado = sobres.find((s) => {
        if (s.estado === 'CANCELADO' || s.estado === 'PENDIENTE_ENSOBRADO') return false;
        if (sobreDelegadoDraft?.id && s.id === sobreDelegadoDraft.id) return false;
        const mismoMonto = Math.abs(parseFloat(s.monto_declarado || 0) - monto) < 0.01;
        if (!mismoMonto) return false;
        const fechaCreacionMs = s.created_at ? new Date(s.created_at).getTime() : 0;
        return s.estado === 'PREPARADO' || fechaCreacionMs >= hace12Horas;
      });

      if (sobreDuplicado && !esModoLocalOffline) {
        const resDup = await Swal.fire({
          title: '¿Es otro sobre o el mismo?',
          html: `
            <div style="text-align: left; font-size: 0.9rem; color: #334155; line-height: 1.5;">
              Ya tenés registrado el sobre <strong style="color: #8e4785;">${sobreDuplicado.codigo_sobre}</strong> por <strong>${formatCurrencyArs(sobreDuplicado.monto_declarado)}</strong>.
            </div>
          `,
          icon: 'warning',
          showCancelButton: true,
          showDenyButton: true,
          confirmButtonText: sobreDuplicado.estado === 'PREPARADO'
            ? `Actualizar ${sobreDuplicado.codigo_sobre}`
            : 'Ir a Mis Sobres',
          denyButtonText: 'Es otro sobre nuevo',
          cancelButtonText: 'Volver',
          confirmButtonColor: '#8e4785',
          denyButtonColor: '#16a34a',
          cancelButtonColor: '#64748b'
        });

        if (resDup.isConfirmed) {
          if (sobreDuplicado.estado === 'PREPARADO') {
            setSubiendo(true);
            const urlFrente = await uploadImageToStorage(fotoFrente, fotoFrentePreview, sobreDuplicado.codigo_sobre, 'frente');
            const urlDorso = await uploadImageToStorage(fotoDorso, fotoDorsoPreview, sobreDuplicado.codigo_sobre, 'dorso');
            const { error: updErr } = await supabase
              .from('clientes_b2b_pagos_efectivo')
              .update({
                modalidad_entrega: modalidad,
                foto_frente_url: urlFrente,
                foto_dorso_url: urlDorso,
                observaciones_cliente: (nota || '').trim() || sobreDuplicado.observaciones_cliente || null,
                sincronizado_local: false,
                updated_at: new Date().toISOString()
              })
              .eq('id', sobreDuplicado.id)
              .eq('cliente_id', profile.cliente_id);

            if (updErr) throw updErr;
            try {
              sessionStorage.removeItem(DRAFT_STORAGE_KEY);
            } catch (_) {}
            setSobreRecienCompletado({
              codigoSobre: sobreDuplicado.codigo_sobre,
              clienteNombre: clienteTitulo,
              monto,
              modalidadEntrega: modalidad
            });
            fetchHistorialSobres();
            return;
          }
          resetFormNuevoSobre();
          setActiveTab('historial');
          fetchHistorialSobres();
          return;
        }

        if (!resDup.isDenied) {
          return;
        }
      }

      setSubiendo(true);
      const codFinal = sobreDelegadoDraft?.codigoSobre || codigoSobre;
      const urlFrente = await uploadImageToStorage(fotoFrente, fotoFrentePreview, codFinal, 'frente');
      const urlDorso = await uploadImageToStorage(fotoDorso, fotoDorsoPreview, codFinal, 'dorso');

      if (esModoLocalOffline) {
        let tokPub = sobreDelegadoDraft?.tokenPublico;
        let codReal = codFinal;
        if (!tokPub) {
          const cidEfectivo = profile?.cliente_id && profile.cliente_id !== 'LAB-DEMO' ? profile.cliente_id : 'CB-0070';
          const resCrear = await fetch(`${API_BASE_URL}/api/logistica/pagos-efectivo/crear-sobre-derivado`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              cliente_id: cidEfectivo,
              monto_declarado: monto,
              colaborador_nombre: (encargado || '').trim() || null,
              derivado_por: clienteTitulo
            })
          });
          const jsonCrear = await resCrear.json();
          if (!jsonCrear?.success || !jsonCrear?.token_publico) {
            throw new Error(jsonCrear?.error || 'No se pudo iniciar el sobre en Laboratorio.');
          }
          tokPub = jsonCrear.token_publico;
          codReal = jsonCrear.codigo_sobre;
        }

        const resComp = await fetch(`${API_BASE_URL}/api/logistica/pagos-efectivo/publico/${encodeURIComponent(tokPub)}/completar`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            monto,
            desglose_billetes: desglose,
            foto_frente_url: urlFrente,
            foto_dorso_url: urlDorso,
            modalidad_entrega: modalidad,
            colaborador_nombre: (encargado || '').trim() || null,
            observaciones: (nota || '').trim() || null
          })
        });
        const jsonComp = await resComp.json();
        if (!jsonComp?.ok) {
          throw new Error(jsonComp?.error || 'No se pudo completar el sobre.');
        }

        try {
          sessionStorage.removeItem(DRAFT_STORAGE_KEY);
        } catch (_) {}
        setSobreRecienCompletado({
          codigoSobre: codReal,
          clienteNombre: clienteTitulo,
          monto,
          modalidadEntrega: modalidad
        });
        fetchHistorialSobres();
        return;
      }

      // Si el titular había generado un link de delegación en esta sesión y luego eligió "Armarlo yo", actualizamos ese mismo registro
      if (sobreDelegadoDraft?.id) {
        const { error: updDraftErr } = await supabase
          .from('clientes_b2b_pagos_efectivo')
          .update({
            monto_declarado: monto,
            desglose_billetes: desglose,
            foto_frente_url: urlFrente,
            foto_dorso_url: urlDorso,
            modalidad_entrega: modalidad,
            estado: 'PREPARADO',
            colaborador_nombre: (encargado || '').trim() || null,
            observaciones_cliente: (nota || '').trim() || null,
            sincronizado_local: false,
            updated_at: new Date().toISOString()
          })
          .eq('id', sobreDelegadoDraft.id)
          .eq('cliente_id', profile.cliente_id);

        if (updDraftErr) throw updDraftErr;
      } else {
        const nuevoSobre = {
          codigo_sobre: codFinal,
          cliente_id: profile.cliente_id,
          cliente_nombre_snapshot: clienteTitulo,
          monto_declarado: monto,
          desglose_billetes: desglose,
          foto_frente_url: urlFrente,
          foto_dorso_url: urlDorso,
          modalidad_entrega: modalidad,
          estado: 'PREPARADO',
          colaborador_nombre: (encargado || '').trim() || null,
          observaciones_cliente: (nota || '').trim() || null,
          sincronizado_local: false
        };

        const { error } = await supabase
          .from('clientes_b2b_pagos_efectivo')
          .insert([nuevoSobre]);

        if (error) throw error;
      }

      try {
        sessionStorage.removeItem(DRAFT_STORAGE_KEY);
      } catch (_) {}

      setSobreRecienCompletado({
        codigoSobre: codFinal,
        clienteNombre: clienteTitulo,
        monto,
        modalidadEntrega: modalidad
      });
      fetchHistorialSobres();
      fetchSaldoCuentaCorriente();
    } catch (err) {
      console.error('Error al registrar sobre:', err);
      Swal.fire('Error', `No se pudo registrar el sobre: ${err.message}`, 'error');
    } finally {
      setSubiendo(false);
    }
  };

  // Ver detalle de un sobre del historial
  const handleVerDetalleSobre = (s) => {
    const desglose = s.desglose_billetes || {};
    const filasBilletes = Object.entries(desglose)
      .filter(([_, cant]) => cant > 0)
      .map(([den, cant]) => {
        const sub = parseInt(den, 10) * parseInt(cant, 10);
        return `
          <tr style="border-bottom: 1px solid #e2e8f0;">
            <td style="padding: 0.4rem; font-weight: 600;">$ ${parseInt(den, 10).toLocaleString('es-AR')}</td>
            <td style="padding: 0.4rem; text-align: center;">${cant} billete(s)</td>
            <td style="padding: 0.4rem; text-align: right; font-weight: 700;">$ ${sub.toLocaleString('es-AR')}</td>
          </tr>
        `;
      })
      .join('');

    const estadoLabels = {
      PENDIENTE_ENSOBRADO: '<span style="background: #fef3c7; color: #b45309; padding: 0.2rem 0.5rem; border-radius: 4px; font-weight: 700;">🟡 PENDIENTE</span>',
      PREPARADO: '<span style="background: #dcfce7; color: #15803d; padding: 0.2rem 0.5rem; border-radius: 4px; font-weight: 700;">🟢 LISTO</span>',
      EN_TRANSITO: '<span style="background: #e0f2fe; color: #0369a1; padding: 0.2rem 0.5rem; border-radius: 4px; font-weight: 700;">🔵 EN CHOFER</span>',
      RECIBIDO_LOCAL: '<span style="background: #f3e8ff; color: #7e22ce; padding: 0.2rem 0.5rem; border-radius: 4px; font-weight: 700;">🟣 EN CONTEO LAMDA</span>',
      ACREDITADO: '<span style="background: #dcfce7; color: #15803d; padding: 0.2rem 0.5rem; border-radius: 4px; font-weight: 700;">🟢 ACREDITADO</span>',
      OBSERVADO: '<span style="background: #fee2e2; color: #b91c1c; padding: 0.2rem 0.5rem; border-radius: 4px; font-weight: 700;">🔴 OBSERVADO</span>',
      CANCELADO: '<span style="background: #f1f5f9; color: #64748b; padding: 0.2rem 0.5rem; border-radius: 4px; font-weight: 700;">⚪ CANCELADO</span>'
    };

    const baseAppUrl = obtenerBaseUrlCompartible();
    const linkPublico = construirLinkPublicoSobre(s, baseAppUrl);

    Swal.fire({
      title: `<span style="color: #8e4785; font-weight: 800;">Sobre ${s.codigo_sobre}</span>`,
      html: `
        <div style="text-align: left; font-size: 0.86rem; color: #1e293b;">
          <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 0.75rem; background: #f8fafc; padding: 0.6rem; border-radius: 8px;">
            <div><strong>Monto:</strong> <span style="font-size: 1.15rem; font-weight: 800; color: #16a34a;">${parseFloat(s.monto_declarado) > 0 ? formatCurrencyArs(s.monto_declarado) : 'A definir'}</span></div>
            <div>${estadoLabels[s.estado] || s.estado}</div>
          </div>

          <div style="margin-bottom: 0.75rem;">
            <span style="font-weight: 600; color: #64748b;">Entrega:</span>
            <strong> ${s.modalidad_entrega === 'CHOFER' ? '🚚 Retiro por chofer' : '📦 En depósito'}</strong>
            ${s.colaborador_nombre ? `<span style="margin-left: 8px; color: #64748b;">(${s.colaborador_nombre})</span>` : ''}
          </div>

          ${linkPublico && s.estado === 'PENDIENTE_ENSOBRADO' ? `
            <div style="background: #fefce8; border: 1px dashed #eab308; border-radius: 6px; padding: 0.5rem; margin-bottom: 0.75rem; font-size: 0.76rem;">
              <strong>Link activo:</strong> <a href="${linkPublico}" target="_blank" style="color: #8e4785; word-break: break-all;">${linkPublico}</a>
            </div>
          ` : ''}

          ${Object.keys(desglose).length > 0 ? `
            <div style="font-weight: 700; color: #8e4785; margin: 0.75rem 0 0.25rem 0; text-transform: uppercase; font-size: 0.74rem;">Billetes declarados</div>
            <table style="width: 100%; border-collapse: collapse; font-size: 0.8rem; margin-bottom: 1rem; background: #ffffff;">
              <thead>
                <tr style="background: #f1f5f9; text-align: left;">
                  <th style="padding: 0.35rem;">Billete</th>
                  <th style="padding: 0.35rem; text-align: center;">Cant.</th>
                  <th style="padding: 0.35rem; text-align: right;">Subtotal</th>
                </tr>
              </thead>
              <tbody>
                ${filasBilletes || '<tr><td colspan="3" style="text-align:center; padding:0.5rem;">Sin desglose</td></tr>'}
              </tbody>
            </table>
          ` : ''}

          ${s.foto_frente_url && s.foto_dorso_url ? `
            <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 0.5rem; margin-bottom: 0.75rem;">
              <div>
                <span style="font-size: 0.7rem; color: #64748b; display: block; margin-bottom: 0.2rem; font-weight: 700;">FRENTE</span>
                <a href="${s.foto_frente_url}" target="_blank">
                  <img src="${s.foto_frente_url}" alt="Frente" style="width: 100%; height: 110px; object-fit: cover; border-radius: 6px; border: 1px solid #cbd5e1;" />
                </a>
              </div>
              <div>
                <span style="font-size: 0.7rem; color: #64748b; display: block; margin-bottom: 0.2rem; font-weight: 700;">DORSO</span>
                <a href="${s.foto_dorso_url}" target="_blank">
                  <img src="${s.foto_dorso_url}" alt="Dorso" style="width: 100%; height: 110px; object-fit: cover; border-radius: 6px; border: 1px solid #cbd5e1;" />
                </a>
              </div>
            </div>
          ` : ''}

          ${s.observaciones_admin ? `
            <div style="background: #f0fdf4; border-left: 3px solid #16a34a; border-radius: 4px; padding: 0.5rem; font-size: 0.8rem;">
              <span style="font-weight: 700; color: #16a34a;">Administración:</span> ${s.observaciones_admin}
            </div>
          ` : ''}
        </div>
      `,
      confirmButtonText: 'Cerrar',
      confirmButtonColor: '#8e4785',
      customClass: { popup: 'swal-b2b-popup' }
    });
  };

  const handleCambiarModalidadSobre = async (s) => {
    const nuevaModalidad = s.modalidad_entrega === 'CHOFER' ? 'LOCAL' : 'CHOFER';
    const labelNueva = nuevaModalidad === 'CHOFER' ? '🚚 Retiro por chofer' : '📦 Entrega en depósito';

    const confirm = await Swal.fire({
      title: '¿Cambiar modalidad?',
      html: `El sobre <strong>${s.codigo_sobre}</strong> pasará a <strong>${labelNueva}</strong>.`,
      icon: 'question',
      showCancelButton: true,
      confirmButtonText: 'Sí, cambiar',
      cancelButtonText: 'Cancelar',
      confirmButtonColor: '#8e4785',
      cancelButtonColor: '#64748b'
    });

    if (!confirm.isConfirmed) return;

    try {
      if (esModoLocalOffline) {
        const res = await fetch(`${API_BASE_URL}/api/logistica/pagos-efectivo/${encodeURIComponent(s.id)}/estado`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ estado: s.estado, modalidad_entrega: nuevaModalidad })
        });
        const json = await res.json();
        if (!json?.success) throw new Error(json?.error || 'No se pudo actualizar.');
      } else {
        const { error } = await supabase
          .from('clientes_b2b_pagos_efectivo')
          .update({
            modalidad_entrega: nuevaModalidad,
            sincronizado_local: false,
            updated_at: new Date().toISOString()
          })
          .eq('id', s.id)
          .eq('cliente_id', profile.cliente_id);

        if (error) throw error;
      }

      fetchHistorialSobres();
    } catch (err) {
      Swal.fire('Error', `No se pudo cambiar la modalidad: ${err.message}`, 'error');
    }
  };

  const handleCancelarSobre = async (s) => {
    const confirm = await Swal.fire({
      title: '¿Cancelar este sobre?',
      text: `Se cancelará el sobre ${s.codigo_sobre}.`,
      icon: 'warning',
      showCancelButton: true,
      confirmButtonText: 'Sí, cancelar',
      cancelButtonText: 'Volver',
      confirmButtonColor: '#e11d48',
      cancelButtonColor: '#64748b'
    });

    if (!confirm.isConfirmed) return;

    try {
      if (esModoLocalOffline) {
        const res = await fetch(`${API_BASE_URL}/api/logistica/pagos-efectivo/${encodeURIComponent(s.id)}/estado`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ estado: 'CANCELADO' })
        });
        const json = await res.json();
        if (!json?.success) throw new Error(json?.error || 'No se pudo cancelar.');
      } else {
        const { error } = await supabase
          .from('clientes_b2b_pagos_efectivo')
          .update({
            estado: 'CANCELADO',
            sincronizado_local: false,
            updated_at: new Date().toISOString()
          })
          .eq('id', s.id)
          .eq('cliente_id', profile.cliente_id);

        if (error) throw error;
      }

      if (sobreDelegadoDraft?.codigoSobre === s.codigo_sobre) {
        resetFormNuevoSobre();
      }
      fetchHistorialSobres();
    } catch (err) {
      Swal.fire('Error', `No se pudo cancelar: ${err.message}`, 'error');
    }
  };

  const handleMostrarQrSobre = async (s, linkPublico) => {
    if (!linkPublico) return;
    try {
      const qrDataUrl = await QRCode.toDataURL(linkPublico, { width: 260, margin: 2, errorCorrectionLevel: 'M' });
      const montoTxt = parseFloat(s.monto_declarado) > 0 ? formatCurrencyArs(s.monto_declarado) : 'Monto a completar';
      Swal.fire({
        title: `<span style="color:#8e4785; font-weight:800;">QR ${s.codigo_sobre}</span>`,
        html: `
          <div style="text-align:center; font-size:0.9rem; color:#334155;">
            <p style="margin-bottom:0.6rem;"><strong>${montoTxt}</strong></p>
            <div style="display:inline-block; background:#ffffff; padding:0.75rem; border-radius:12px; border:1px solid #cbd5e1;">
              <img src="${qrDataUrl}" alt="QR Sobre" style="width:236px; height:236px; display:block;" />
            </div>
          </div>
        `,
        confirmButtonText: 'Cerrar',
        confirmButtonColor: '#8e4785'
      });
    } catch (_) {
      Swal.fire('Error', 'No se pudo generar el QR.', 'error');
    }
  };

  const sobresCanceladosCount = sobres.filter((s) => s.estado === 'CANCELADO').length;
  const sobresVisibles = sobres.filter((s) => (mostrarCancelados ? true : s.estado !== 'CANCELADO'));

  return (
    <div style={{ maxWidth: activeTab === 'nuevo' ? '540px' : '1040px', margin: '0 auto', paddingBottom: '2.5rem' }}>
      {/* Barra superior austera: Inicio + Selector limpio entre "Preparar Sobre" y "Mis Sobres" */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '0.5rem',
          marginBottom: '0.9rem',
          flexWrap: 'wrap'
        }}
      >
        {onNavigateToHome ? (
          <button
            type="button"
            onClick={onNavigateToHome}
            style={{
              minHeight: '38px',
              background: 'rgba(255, 255, 255, 0.05)',
              border: '1px solid rgba(255, 255, 255, 0.12)',
              color: 'var(--text-secondary, #cbd5e1)',
              padding: '0.35rem 0.75rem',
              borderRadius: '9px',
              cursor: 'pointer',
              fontSize: '0.82rem',
              fontWeight: 700,
              display: 'inline-flex',
              alignItems: 'center',
              gap: '0.35rem'
            }}
          >
            <ArrowLeft size={14} /> Inicio
          </button>
        ) : (
          <span />
        )}

        <div
          style={{
            display: 'inline-flex',
            background: '#0f172a',
            border: '1px solid rgba(255,255,255,0.12)',
            borderRadius: '11px',
            padding: '0.22rem',
            gap: '0.2rem'
          }}
        >
          <button
            type="button"
            onClick={() => setActiveTab('nuevo')}
            style={{
              minHeight: '36px',
              padding: '0.35rem 0.85rem',
              background: activeTab === 'nuevo' ? '#8e4785' : 'transparent',
              color: activeTab === 'nuevo' ? '#ffffff' : '#94a3b8',
              border: 'none',
              borderRadius: '8px',
              fontWeight: '800',
              fontSize: '0.84rem',
              cursor: 'pointer',
              display: 'inline-flex',
              alignItems: 'center',
              gap: '0.35rem'
            }}
          >
            <PackageCheck size={15} /> Preparar Sobre
          </button>

          <button
            type="button"
            onClick={() => {
              setActiveTab('historial');
              fetchHistorialSobres();
            }}
            style={{
              minHeight: '36px',
              padding: '0.35rem 0.85rem',
              background: activeTab === 'historial' ? '#8e4785' : 'transparent',
              color: activeTab === 'historial' ? '#ffffff' : '#94a3b8',
              border: 'none',
              borderRadius: '8px',
              fontWeight: '800',
              fontSize: '0.84rem',
              cursor: 'pointer',
              display: 'inline-flex',
              alignItems: 'center',
              gap: '0.35rem'
            }}
          >
            <Receipt size={15} /> Mis Sobres {sobresVisibles.length > 0 ? `(${sobresVisibles.length})` : ''}
          </button>
        </div>
      </div>

      {/* ===================================================================== */}
      {/* PESTAÑA 1: PREPARAR SOBRE (ASISTENTE AUSTERO UNIFICADO DE 4 PASOS) */}
      {/* ===================================================================== */}
      {activeTab === 'nuevo' && (
        <AsistenteEnsobradoAustero
          mostrarLogoSuperior={false}
          clienteNombre={clienteTitulo}
          codigoSobre={sobreDelegadoDraft?.codigoSobre || codigoSobre}
          esColaboradorFijo={false}
          esColaboradorAbierto={false}
          montoSugerido={!loadingSaldo && saldoActual > 0 ? Math.round(saldoActual) : 0}
          etiquetaMontoSugerido="Usar saldo"
          step={step}
          setStep={setStep}
          montoDeclarado={montoDeclarado}
          onMontoChange={handleMontoChange}
          cantidadesBilletes={cantidadesBilletes}
          setCantidadesBilletes={setCantidadesBilletes}
          modalidadEntrega={modalidadEntrega}
          setModalidadEntrega={setModalidadEntrega}
          nombreColaborador={nombreColaborador}
          setNombreColaborador={setNombreColaborador}
          observaciones={observaciones}
          setObservaciones={setObservaciones}
          subiendo={subiendo}
          onConfirmarSobre={handleConfirmarSobrePortal}
          onGenerarDelegacion={handleGenerarDelegacionPortal}
          completado={Boolean(sobreRecienCompletado)}
          datosCompletado={sobreRecienCompletado}
          accionesFin={{
            labelPrimario: 'Ver Mis Sobres',
            onPrimario: () => {
              resetFormNuevoSobre();
              setActiveTab('historial');
              fetchHistorialSobres();
            },
            labelSecundario: 'Preparar otro sobre',
            onSecundario: () => {
              resetFormNuevoSobre();
            }
          }}
        />
      )}

      {/* ===================================================================== */}
      {/* PESTAÑA 2: MIS SOBRES (HISTORIAL Y SEGUIMIENTO) */}
      {/* ===================================================================== */}
      {activeTab === 'historial' && (
        <div>
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              marginBottom: '1rem',
              flexWrap: 'wrap',
              gap: '0.6rem'
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', flexWrap: 'wrap' }}>
              <span style={{ fontSize: '0.86rem', color: '#cbd5e1' }}>
                Sobres activos: <strong>{sobresVisibles.length}</strong>
              </span>
              {!esModoLocalOffline && !loadingSaldo && (
                <span style={{ fontSize: '0.82rem', color: '#94a3b8' }}>
                  · Saldo cuenta: <strong style={{ color: saldoActual > 0 ? '#fb7185' : '#4ade80' }}>{formatCurrencyArs(saldoActual)}</strong>
                </span>
              )}
              {onNavigateToCC && (
                <button
                  type="button"
                  onClick={onNavigateToCC}
                  style={{
                    background: 'rgba(255,255,255,0.07)',
                    border: '1px solid rgba(255,255,255,0.14)',
                    color: '#e2e8f0',
                    padding: '0.28rem 0.6rem',
                    borderRadius: '7px',
                    cursor: 'pointer',
                    fontSize: '0.76rem',
                    fontWeight: '700',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '0.25rem'
                  }}
                >
                  <FileText size={13} /> Ver CC
                </button>
              )}
            </div>

            {sobresCanceladosCount > 0 && (
              <button
                type="button"
                onClick={() => setMostrarCancelados(!mostrarCancelados)}
                style={{
                  background: 'none',
                  border: '1px solid rgba(255,255,255,0.15)',
                  color: '#94a3b8',
                  padding: '0.32rem 0.65rem',
                  borderRadius: '7px',
                  fontSize: '0.76rem',
                  cursor: 'pointer',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '0.3rem'
                }}
              >
                <Filter size={12} /> {mostrarCancelados ? 'Ocultar cancelados' : `Ver cancelados (${sobresCanceladosCount})`}
              </button>
            )}
          </div>

          {loadingSobres ? (
            <div className="spinner-container" style={{ padding: '2.5rem 0', textAlign: 'center' }}>
              <Loader2 className="spinner" />
              <p style={{ color: '#94a3b8', marginTop: '0.4rem', fontSize: '0.88rem' }}>Cargando sobres...</p>
            </div>
          ) : sobresVisibles.length === 0 ? (
            <div
              style={{
                background: '#1e293b',
                borderRadius: '14px',
                border: '1px solid rgba(255,255,255,0.08)',
                padding: '2.5rem 1.25rem',
                textAlign: 'center'
              }}
            >
              <Banknote size={42} style={{ color: '#94a3b8', margin: '0 auto 0.75rem auto' }} />
              <h3 style={{ fontSize: '1.12rem', color: '#ffffff', marginBottom: '0.4rem' }}>No tenés sobres activos</h3>
              <button
                type="button"
                onClick={() => setActiveTab('nuevo')}
                style={{
                  marginTop: '0.75rem',
                  background: '#8e4785',
                  color: '#ffffff',
                  border: 'none',
                  padding: '0.7rem 1.35rem',
                  borderRadius: '10px',
                  fontWeight: '800',
                  fontSize: '0.92rem',
                  cursor: 'pointer'
                }}
              >
                + Preparar Sobre
              </button>
            </div>
          ) : (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(280px, 1fr))', gap: '0.85rem' }}>
              {sobresVisibles.map((s) => {
                const estadoBadge = {
                  PENDIENTE_ENSOBRADO: { bg: 'rgba(234, 179, 8, 0.15)', color: '#facc15', border: '#eab308', label: '🟡 Pendiente armado' },
                  PREPARADO: { bg: 'rgba(22, 163, 74, 0.15)', color: '#4ade80', border: '#16a34a', label: '🟢 Listo' },
                  EN_TRANSITO: { bg: 'rgba(59, 130, 246, 0.15)', color: '#60a5fa', border: '#3b82f6', label: '🔵 En chofer' },
                  RECIBIDO_LOCAL: { bg: 'rgba(168, 85, 247, 0.15)', color: '#c084fc', border: '#a855f7', label: '🟣 En conteo' },
                  ACREDITADO: { bg: 'rgba(22, 163, 74, 0.15)', color: '#4ade80', border: '#16a34a', label: '🟢 Acreditado' },
                  OBSERVADO: { bg: 'rgba(239, 68, 68, 0.15)', color: '#f87171', border: '#ef4444', label: '🔴 Observado' },
                  CANCELADO: { bg: 'rgba(255, 255, 255, 0.05)', color: '#94a3b8', border: 'rgba(255,255,255,0.1)', label: '⚪ Cancelado' }
                }[s.estado] || { bg: 'rgba(255,255,255,0.05)', color: '#ffffff', border: 'transparent', label: s.estado };

                const baseAppUrl = obtenerBaseUrlCompartible();
                const linkPublico = construirLinkPublicoSobre(s, baseAppUrl);
                const fechaCreacion = s.created_at || s.fecha_creacion;

                return (
                  <div
                    key={s.id || s.codigo_sobre}
                    style={{
                      background: '#1e293b',
                      border: s.estado === 'PENDIENTE_ENSOBRADO' ? '1px dashed #eab308' : '1px solid rgba(255,255,255,0.08)',
                      borderRadius: '13px',
                      padding: '1rem',
                      display: 'flex',
                      flexDirection: 'column',
                      justifyContent: 'space-between',
                      opacity: s.estado === 'CANCELADO' ? 0.6 : 1
                    }}
                  >
                    <div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '0.65rem' }}>
                        <div>
                          <strong style={{ fontSize: '1.08rem', color: '#ffffff', display: 'block' }}>{s.codigo_sobre}</strong>
                          {fechaCreacion && (
                            <span style={{ fontSize: '0.73rem', color: '#94a3b8' }}>
                              {new Date(fechaCreacion).toLocaleString('es-AR', { dateStyle: 'short', timeStyle: 'short' })}
                            </span>
                          )}
                        </div>
                        <span
                          style={{
                            background: estadoBadge.bg,
                            color: estadoBadge.color,
                            border: `1px solid ${estadoBadge.border}`,
                            fontSize: '0.72rem',
                            fontWeight: '800',
                            padding: '0.2rem 0.55rem',
                            borderRadius: '6px'
                          }}
                        >
                          {estadoBadge.label}
                        </span>
                      </div>

                      <div
                        style={{
                          background: 'rgba(0,0,0,0.22)',
                          borderRadius: '9px',
                          padding: '0.65rem 0.75rem',
                          marginBottom: '0.75rem',
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'center'
                        }}
                      >
                        <div>
                          <span style={{ fontSize: '0.7rem', color: '#94a3b8', display: 'block' }}>Monto</span>
                          <strong style={{ fontSize: '1.15rem', color: '#4ade80' }}>
                            {parseFloat(s.monto_declarado) > 0 ? formatCurrencyArs(s.monto_declarado) : 'A completar'}
                          </strong>
                        </div>
                        <div style={{ textAlign: 'right' }}>
                          <span style={{ fontSize: '0.7rem', color: '#94a3b8', display: 'block' }}>Entrega</span>
                          <strong style={{ fontSize: '0.8rem', color: '#ffffff' }}>
                            {s.modalidad_entrega === 'CHOFER' ? '🚚 Chofer' : '📦 En depósito'}
                          </strong>
                        </div>
                      </div>

                      {s.colaborador_nombre && (
                        <div style={{ fontSize: '0.78rem', color: '#cbd5e1', marginBottom: '0.65rem', display: 'flex', alignItems: 'center', gap: '0.3rem' }}>
                          <Users size={13} style={{ color: '#e879f9' }} />
                          <span>{s.colaborador_nombre}</span>
                        </div>
                      )}
                    </div>

                    <div style={{ borderTop: '1px solid rgba(255,255,255,0.06)', paddingTop: '0.65rem', display: 'flex', gap: '0.35rem', flexWrap: 'wrap' }}>
                      <button
                        type="button"
                        onClick={() => handleVerDetalleSobre(s)}
                        style={{
                          flex: 1,
                          minHeight: '36px',
                          background: 'rgba(255,255,255,0.08)',
                          border: 'none',
                          color: '#ffffff',
                          padding: '0.45rem',
                          borderRadius: '7px',
                          fontSize: '0.78rem',
                          fontWeight: '700',
                          cursor: 'pointer',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          gap: '0.25rem'
                        }}
                      >
                        <Eye size={13} /> Detalle
                      </button>

                      {s.estado === 'PENDIENTE_ENSOBRADO' && linkPublico && (
                        <>
                          <button
                            type="button"
                            onClick={() => {
                              const esFijo = Boolean(s.token_colaborador) && parseFloat(s.monto_declarado) > 0;
                              const msg = construirMensajeWhatsAppColaborador({
                                url: linkPublico,
                                clienteNombre: clienteTitulo,
                                codigoSobre: s.codigo_sobre,
                                modoMonto: esFijo ? 'FIJO' : 'ABIERTO',
                                monto: esFijo ? parseFloat(s.monto_declarado) : null,
                                colaboradorNombre: s.colaborador_nombre
                              });
                              window.open(`https://api.whatsapp.com/send?text=${encodeURIComponent(msg)}`, '_blank');
                            }}
                            style={{
                              minHeight: '36px',
                              background: 'rgba(37, 211, 102, 0.16)',
                              border: '1px solid #25D366',
                              color: '#4ade80',
                              padding: '0.45rem 0.65rem',
                              borderRadius: '7px',
                              fontSize: '0.78rem',
                              cursor: 'pointer'
                            }}
                            title="Reenviar por WhatsApp al colaborador"
                          >
                            <MessageSquare size={14} />
                          </button>

                          <button
                            type="button"
                            onClick={() => handleMostrarQrSobre(s, linkPublico)}
                            style={{
                              minHeight: '36px',
                              background: 'rgba(13, 148, 136, 0.2)',
                              border: '1px solid #14b8a6',
                              color: '#5eead4',
                              padding: '0.45rem 0.65rem',
                              borderRadius: '7px',
                              fontSize: '0.78rem',
                              cursor: 'pointer'
                            }}
                            title="Ver QR"
                          >
                            <QrCode size={14} />
                          </button>

                          <button
                            type="button"
                            onClick={() => {
                              navigator.clipboard?.writeText(linkPublico);
                              Swal.fire('Copiado', 'Enlace copiado al portapapeles.', 'info');
                            }}
                            style={{
                              minHeight: '36px',
                              background: 'rgba(142, 71, 133, 0.2)',
                              border: '1px solid #8e4785',
                              color: '#ffffff',
                              padding: '0.45rem 0.65rem',
                              borderRadius: '7px',
                              fontSize: '0.78rem',
                              cursor: 'pointer'
                            }}
                            title="Copiar enlace"
                          >
                            <Copy size={14} />
                          </button>
                        </>
                      )}

                      {s.estado === 'PREPARADO' && (
                        <button
                          type="button"
                          onClick={() => handleCambiarModalidadSobre(s)}
                          style={{
                            minHeight: '36px',
                            background: 'rgba(142, 71, 133, 0.2)',
                            border: '1px solid #8e4785',
                            color: '#e879f9',
                            padding: '0.45rem 0.65rem',
                            borderRadius: '7px',
                            fontSize: '0.76rem',
                            fontWeight: '700',
                            cursor: 'pointer',
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '0.25rem'
                          }}
                          title="Cambiar modalidad de entrega"
                        >
                          <RefreshCw size={12} /> {s.modalidad_entrega === 'CHOFER' ? 'A depósito' : 'A chofer'}
                        </button>
                      )}

                      {(s.estado === 'PREPARADO' || s.estado === 'PENDIENTE_ENSOBRADO') && (
                        <button
                          type="button"
                          onClick={() => handleCancelarSobre(s)}
                          style={{
                            minHeight: '36px',
                            background: 'rgba(239, 68, 68, 0.15)',
                            border: '1px solid #ef4444',
                            color: '#f87171',
                            padding: '0.45rem 0.65rem',
                            borderRadius: '7px',
                            fontSize: '0.78rem',
                            cursor: 'pointer'
                          }}
                          title="Cancelar sobre"
                        >
                          <Trash2 size={14} />
                        </button>
                      )}

                      {s.recibo_url && (
                        <button
                          type="button"
                          onClick={() => window.open(s.recibo_url, '_blank')}
                          style={{
                            minHeight: '36px',
                            background: 'rgba(142, 71, 133, 0.2)',
                            border: '1px solid #8e4785',
                            color: '#ffffff',
                            padding: '0.45rem 0.65rem',
                            borderRadius: '7px',
                            fontSize: '0.78rem',
                            fontWeight: '700',
                            cursor: 'pointer',
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '0.25rem'
                          }}
                        >
                          <FileText size={13} /> Recibo
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
