import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { supabaseAnonimaPublica, isSupabaseOfflineLab } from '../supabaseClient';
import { AlertTriangle, Loader2 } from 'lucide-react';
import Swal from 'sweetalert2';
import AsistenteEnsobradoAustero from '../components/AsistenteEnsobradoAustero';
import { API_BASE_URL } from '../utils/portalConfig';

function analizarContextoEnsobradoUrl(rawPathProp = '') {
  const hash = typeof window !== 'undefined' ? (window.location.hash || '') : '';
  const pathname = typeof window !== 'undefined' ? (window.location.pathname || '') : '';
  const search = typeof window !== 'undefined' ? (window.location.search || '') : '';
  const rawP = rawPathProp || '';
  const combinado = `${hash} ${pathname} ${rawP}`;

  const esRutaAbierto =
    /ensobrado[\/]+abierto[\/]+/i.test(combinado) ||
    /[?&](?:abierto|colab)=1\b/i.test(`${hash}&${search}`);

  let encargadoUrl = '';
  try {
    const spSearch = new URLSearchParams(search);
    if (spSearch.get('encargado')) encargadoUrl = spSearch.get('encargado').trim();
    if (!encargadoUrl && hash.includes('?')) {
      const spHash = new URLSearchParams(hash.slice(hash.indexOf('?') + 1));
      if (spHash.get('encargado')) encargadoUrl = spHash.get('encargado').trim();
    }
  } catch (_) {}

  let token = '';
  try {
    const sp = new URLSearchParams(search);
    if (sp.get('token')) token = sp.get('token').trim();
  } catch (_) {}

  if (!token) {
    const regexToken = /ensobrado[\/]+(?:(?:colab|abierto)[\/]+)?([a-zA-Z0-9_\-]+)/i;
    for (const fuente of [hash, pathname, rawP]) {
      const m = (fuente || '').match(regexToken);
      if (m && m[1]) {
        token = m[1].trim();
        break;
      }
    }
  }

  if (!token) {
    const parts = (hash || pathname || rawP).split(/ensobrado[\/#]/i);
    if (parts.length > 1) {
      const candidate = parts[parts.length - 1]
        .replace(/^(?:colab|abierto)[\/]+/i, '')
        .split('?')[0]
        .split('/')[0]
        .trim();
      if (candidate) token = candidate;
    }
  }

  return { token, esRutaAbierto, encargadoUrl };
}

function leerBorradorPublico(token) {
  if (!token || typeof window === 'undefined') return null;
  try {
    const raw = sessionStorage.getItem(`lamda_ensobrado_pub_${token}`);
    return raw ? JSON.parse(raw) : null;
  } catch (_) {
    return null;
  }
}

export default function EnsobradoPublico({ path }) {
  const { token: targetToken, esRutaAbierto, encargadoUrl } = useMemo(
    () => analizarContextoEnsobradoUrl(path),
    [path]
  );

  const borradorInicial = useMemo(() => leerBorradorPublico(targetToken), [targetToken]);

  const [loading, setLoading] = useState(true);
  const [sobre, setSobre] = useState(null);
  const [rolAcceso, setRolAcceso] = useState('DUENO'); // 'DUENO' | 'COLABORADOR'
  const [errorMsg, setErrorMsg] = useState('');

  const [step, setStep] = useState(borradorInicial?.step || 1);
  const [montoDeclarado, setMontoDeclarado] = useState(borradorInicial?.montoDeclarado || '');
  const [cantidadesBilletes, setCantidadesBilletes] = useState(borradorInicial?.cantidadesBilletes || {});
  const [modalidadEntrega, setModalidadEntrega] = useState(borradorInicial?.modalidadEntrega || 'CHOFER');
  const [nombreColaborador, setNombreColaborador] = useState(borradorInicial?.nombreColaborador || encargadoUrl || '');
  const [observaciones, setObservaciones] = useState(borradorInicial?.observaciones || '');

  const [subiendo, setSubiendo] = useState(false);
  const [completadoExitoso, setCompletadoExitoso] = useState(false);

  const esColaboradorFijo = rolAcceso === 'COLABORADOR';
  const esColaboradorAbierto = !esColaboradorFijo && esRutaAbierto;

  // Persistir borrador por token en sessionStorage para proteger el conteo al abrir la cámara en móviles
  useEffect(() => {
    if (!targetToken || completadoExitoso) return;
    try {
      sessionStorage.setItem(
        `lamda_ensobrado_pub_${targetToken}`,
        JSON.stringify({
          step,
          montoDeclarado,
          cantidadesBilletes,
          modalidadEntrega,
          nombreColaborador,
          observaciones
        })
      );
    } catch (_) {}
  }, [targetToken, completadoExitoso, step, montoDeclarado, cantidadesBilletes, modalidadEntrega, nombreColaborador, observaciones]);

  const construirUrlColaboradorFijo = useCallback((tokColab) => {
    if (!tokColab) return '';
    return `${window.location.origin}/#ensobrado/colab/${tokColab}`;
  }, []);

  const construirUrlColaboradorAbierto = useCallback((tokPublico, nombreEncargado) => {
    if (!tokPublico) return '';
    const qs = nombreEncargado ? `?encargado=${encodeURIComponent(nombreEncargado)}` : '';
    return `${window.location.origin}/#ensobrado/abierto/${tokPublico}${qs}`;
  }, []);

  const fetchSobrePublico = useCallback(async () => {
    if (isSupabaseOfflineLab) {
      const res = await fetch(`${API_BASE_URL}/api/logistica/pagos-efectivo/publico/${encodeURIComponent(targetToken)}`);
      return await res.json();
    }
    const { data, error } = await supabaseAnonimaPublica.rpc('ensobrado_publico_obtener', {
      p_token: targetToken
    });
    if (error) throw error;
    return data;
  }, [targetToken]);

  const cargarSobrePorToken = useCallback(async ({ silencioso = false } = {}) => {
    try {
      if (!silencioso) {
        setLoading(true);
        setErrorMsg('');
      }

      const resp = await fetchSobrePublico();
      if (!resp || !resp.ok || !resp.sobre) {
        throw new Error(resp?.error || 'El enlace es inválido o el sobre ya no se encuentra disponible.');
      }

      const data = resp.sobre;
      const rol = resp.rol_acceso || 'DUENO';

      setSobre(data);
      setRolAcceso(rol);

      if (!silencioso) {
        const draft = leerBorradorPublico(targetToken);

        if (rol === 'COLABORADOR') {
          const montoFijo = parseFloat(data.monto_declarado);
          if (!montoFijo || montoFijo <= 0) {
            setErrorMsg('El titular aún no definió el monto fijo para este sobre.');
          } else {
            setMontoDeclarado(String(montoFijo));
            setStep(draft?.step >= 2 ? draft.step : 2);
          }
        } else if (esRutaAbierto) {
          // Enlace abierto delegado: quien arma ingresa el monto real desde cero (salvo borrador propio en curso)
          setMontoDeclarado(draft?.montoDeclarado || '');
          setStep(draft?.step >= 1 ? draft.step : 1);
        } else {
          // Titular
          if (draft?.montoDeclarado) {
            setMontoDeclarado(draft.montoDeclarado);
          } else if (data.monto_declarado !== null && data.monto_declarado !== undefined && parseFloat(data.monto_declarado) > 0) {
            setMontoDeclarado(String(parseFloat(data.monto_declarado)));
          } else {
            setMontoDeclarado('');
          }
          setStep(draft?.step >= 1 ? draft.step : 1);
        }

        if (!draft?.modalidadEntrega && data.modalidad_entrega) {
          setModalidadEntrega(data.modalidad_entrega);
        }

        if (!draft?.nombreColaborador) {
          if (encargadoUrl) {
            setNombreColaborador(encargadoUrl);
          } else if (data.colaborador_nombre && data.colaborador_nombre !== 'Titular / Encargado' && data.colaborador_nombre !== 'Colaborador') {
            setNombreColaborador(data.colaborador_nombre);
          }
        }
      } else if (rol === 'COLABORADOR' && data.monto_declarado > 0) {
        setMontoDeclarado(String(parseFloat(data.monto_declarado)));
      }

      if (data.estado !== 'PENDIENTE_ENSOBRADO') {
        if (['PREPARADO', 'ACREDITADO', 'EN_TRANSITO', 'RECIBIDO_LOCAL'].includes(data.estado)) {
          try {
            sessionStorage.removeItem(`lamda_ensobrado_pub_${targetToken}`);
          } catch (_) {}
          setCompletadoExitoso(true);
        } else if (!silencioso) {
          setErrorMsg(`Este sobre se encuentra en estado ${data.estado}.`);
        }
      }
    } catch (err) {
      console.error('Error al cargar sobre:', err);
      if (!silencioso) setErrorMsg(err.message || 'No se pudo cargar el sobre.');
    } finally {
      if (!silencioso) setLoading(false);
    }
  }, [fetchSobrePublico, targetToken, esRutaAbierto, encargadoUrl]);

  useEffect(() => {
    if (targetToken) {
      cargarSobrePorToken();
    } else {
      setLoading(false);
      setErrorMsg('No se proporcionó un enlace válido.');
    }
  }, [targetToken, cargarSobrePorToken]);

  // Polling silencioso cuando el titular dejó el sobre pendiente esperando que lo arme su colaborador
  useEffect(() => {
    if (rolAcceso !== 'DUENO' || esRutaAbierto || sobre?.estado !== 'PENDIENTE_ENSOBRADO' || completadoExitoso) {
      return undefined;
    }
    const timer = setInterval(() => {
      cargarSobrePorToken({ silencioso: true });
    }, 8000);
    return () => clearInterval(timer);
  }, [rolAcceso, esRutaAbierto, sobre?.estado, completadoExitoso, cargarSobrePorToken]);

  const handleMontoChange = (val) => {
    if (esColaboradorFijo) return;
    if (val !== montoDeclarado) {
      setCantidadesBilletes({});
    }
    setMontoDeclarado(val);
  };

  const uploadImageToStorage = async (file, previewDataUrl, pathSuffix) => {
    if (isSupabaseOfflineLab) {
      return previewDataUrl || `lab-local://${sobre.codigo_sobre}_${pathSuffix}_${Date.now()}.jpg`;
    }
    const fileExt = file.name.split('.').pop() || 'jpg';
    const fileName = `${sobre.cliente_id}/${sobre.codigo_sobre}_${pathSuffix}_${Date.now()}.${fileExt}`;

    const { error } = await supabaseAnonimaPublica.storage
      .from('sobres_efectivo')
      .upload(fileName, file, { cacheControl: '3600', upsert: true });

    if (error) throw error;

    const { data: publicUrlData } = supabaseAnonimaPublica.storage
      .from('sobres_efectivo')
      .getPublicUrl(fileName);

    return publicUrlData.publicUrl;
  };

  // Delegar armado desde el link del titular (soporta tanto Monto Fijo como Monto Abierto)
  const handleGenerarDelegacion = async ({ modoMonto, monto, colaboradorNombre }) => {
    if (esColaboradorFijo || esColaboradorAbierto) {
      return { ok: false, error: 'Enlace de colaborador no delegable.' };
    }

    if (modoMonto === 'ABIERTO') {
      if (isSupabaseOfflineLab) {
        try {
          await fetch(`${API_BASE_URL}/api/logistica/pagos-efectivo/publico/${encodeURIComponent(targetToken)}/delegar`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              monto: null,
              modo_abierto: true,
              colaborador_nombre: colaboradorNombre || null,
              fijado_por: sobre?.cliente_nombre || null
            })
          });
        } catch (_) {}
      }
      const urlAbierta = construirUrlColaboradorAbierto(targetToken, colaboradorNombre);
      return {
        ok: true,
        url: urlAbierta,
        codigoSobre: sobre?.codigo_sobre
      };
    }

    // Modo MONTO FIJO bloqueado sobre token_colaborador
    const montoNum = parseFloat(monto) || 0;
    if (montoNum <= 0) {
      return { ok: false, error: 'Ingresá un monto mayor a $0.' };
    }

    let resp;
    if (isSupabaseOfflineLab) {
      const res = await fetch(`${API_BASE_URL}/api/logistica/pagos-efectivo/publico/${encodeURIComponent(targetToken)}/delegar`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          monto: montoNum,
          modo_abierto: false,
          colaborador_nombre: colaboradorNombre || null,
          fijado_por: sobre?.cliente_nombre || null
        })
      });
      resp = await res.json();
    } else {
      const { data, error } = await supabaseAnonimaPublica.rpc('ensobrado_dueno_delegar', {
        p_token_dueno: targetToken,
        p_monto: montoNum,
        p_colaborador_nombre: colaboradorNombre || null,
        p_nota: '',
        p_fijado_por: sobre?.cliente_nombre || null
      });
      if (error) throw error;
      resp = data;
    }

    if (!resp || !resp.ok) {
      if (resp?.code === 'YA_PROCESADO') {
        await cargarSobrePorToken();
      }
      return { ok: false, error: resp?.error || 'No se pudo generar el enlace de delegación.' };
    }

    setSobre((prev) => ({
      ...prev,
      monto_declarado: resp.monto_declarado,
      monto_bloqueado: true,
      monto_fijado_por: resp.monto_fijado_por,
      delegado_at: resp.delegado_at,
      colaborador_nombre: resp.colaborador_nombre,
      token_colaborador: resp.token_colaborador
    }));

    return {
      ok: true,
      url: construirUrlColaboradorFijo(resp.token_colaborador),
      codigoSobre: sobre?.codigo_sobre
    };
  };

  // Confirmar sobre cerrado con conteo exacto y 2 fotos
  const handleConfirmarSobre = async ({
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
      setSubiendo(true);

      const urlFrente = await uploadImageToStorage(fotoFrente, fotoFrentePreview, 'frente');
      const urlDorso = await uploadImageToStorage(fotoDorso, fotoDorsoPreview, 'dorso');

      let resp;
      if (isSupabaseOfflineLab) {
        const res = await fetch(`${API_BASE_URL}/api/logistica/pagos-efectivo/publico/${encodeURIComponent(targetToken)}/completar`, {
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
        resp = await res.json();
      } else {
        const { data, error } = await supabaseAnonimaPublica.rpc('ensobrado_publico_completar', {
          p_token: targetToken,
          p_monto: monto,
          p_desglose: desglose,
          p_foto_frente_url: urlFrente,
          p_foto_dorso_url: urlDorso,
          p_modalidad_entrega: modalidad,
          p_colaborador_nombre: (encargado || '').trim() || null,
          p_observaciones: (nota || '').trim() || null
        });
        if (error) throw error;
        resp = data;
      }

      if (!resp || !resp.ok) {
        if (resp?.code === 'YA_PROCESADO' || resp?.code === 'MONTO_BLOQUEADO') {
          await cargarSobrePorToken();
        }
        throw new Error(resp?.error || 'No se pudo registrar el sobre.');
      }

      try {
        sessionStorage.removeItem(`lamda_ensobrado_pub_${targetToken}`);
      } catch (_) {}

      setSobre((prev) => ({
        ...prev,
        estado: 'PREPARADO',
        monto_declarado: resp.monto_declarado ?? monto,
        modalidad_entrega: resp.modalidad_entrega || modalidad,
        colaborador_nombre: resp.colaborador_nombre || encargado
      }));
      setCompletadoExitoso(true);
    } catch (err) {
      console.error('Error al completar sobre:', err);
      Swal.fire('Atención', `No se pudo registrar el sobre: ${err.message}`, 'error');
    } finally {
      setSubiendo(false);
    }
  };

  if (loading) {
    return (
      <div style={{ minHeight: '100vh', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', background: '#0f172a', color: '#ffffff', padding: '1rem' }}>
        <Loader2 className="spinner" size={36} style={{ color: '#8e4785', marginBottom: '0.85rem' }} />
        <p style={{ color: '#94a3b8', fontSize: '0.92rem' }}>Abriendo sobre...</p>
      </div>
    );
  }

  if (errorMsg) {
    return (
      <div style={{ minHeight: '100vh', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', background: '#0f172a', color: '#ffffff', padding: '1.5rem', textAlign: 'center' }}>
        <AlertTriangle size={48} style={{ color: '#ef4444', marginBottom: '1rem' }} />
        <h2 style={{ fontSize: '1.3rem', fontWeight: '800', marginBottom: '0.5rem' }}>No se pudo abrir el sobre</h2>
        <p style={{ color: '#94a3b8', fontSize: '0.9rem', maxWidth: '400px', marginBottom: '1.5rem' }}>{errorMsg}</p>
        <button
          type="button"
          onClick={() => { window.location.href = '/'; }}
          style={{ background: '#8e4785', color: '#ffffff', border: 'none', padding: '0.7rem 1.35rem', borderRadius: '10px', fontWeight: '800', cursor: 'pointer' }}
        >
          Ir al Inicio
        </button>
      </div>
    );
  }

  const clienteTitulo = sobre?.cliente_nombre || sobre?.cliente_id || 'Cliente';
  const delegacionActivaInicial =
    !esColaboradorFijo && !esColaboradorAbierto && sobre?.token_colaborador && sobre?.estado === 'PENDIENTE_ENSOBRADO'
      ? {
          url: construirUrlColaboradorFijo(sobre.token_colaborador),
          codigoSobre: sobre.codigo_sobre,
          modoMonto: 'FIJO',
          monto: parseFloat(sobre.monto_declarado) || 0,
          colaboradorNombre: sobre.colaborador_nombre && sobre.colaborador_nombre !== 'Colaborador' ? sobre.colaborador_nombre : ''
        }
      : null;

  const montoefectivoActual = esColaboradorFijo
    ? (parseFloat(sobre?.monto_declarado || 0) || 0)
    : (parseFloat(montoDeclarado) || 0);

  return (
    <div style={{ minHeight: '100vh', background: '#0f172a', color: '#ffffff', padding: '1rem', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'flex-start' }}>
      <div style={{ width: '100%', paddingTop: '0.35rem', paddingBottom: '2rem' }}>
        <AsistenteEnsobradoAustero
          mostrarLogoSuperior={true}
          clienteNombre={clienteTitulo}
          codigoSobre={sobre?.codigo_sobre || 'SOB'}
          esColaboradorFijo={esColaboradorFijo}
          esColaboradorAbierto={esColaboradorAbierto}
          montoFijadoPor={sobre?.monto_fijado_por || clienteTitulo}
          montoSugerido={parseFloat(sobre?.monto_sugerido_inicial) || 0}
          etiquetaMontoSugerido="Usar sugerido"
          step={step}
          setStep={setStep}
          montoDeclarado={esColaboradorFijo ? String(montoefectivoActual) : montoDeclarado}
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
          onConfirmarSobre={handleConfirmarSobre}
          delegacionInicial={delegacionActivaInicial}
          onGenerarDelegacion={handleGenerarDelegacion}
          onRefrescarDelegacion={() => cargarSobrePorToken({ silencioso: true })}
          completado={completadoExitoso}
          datosCompletado={{
            codigoSobre: sobre?.codigo_sobre,
            clienteNombre: clienteTitulo,
            monto: parseFloat(sobre?.monto_declarado || montoefectivoActual || 0),
            modalidadEntrega: sobre?.modalidad_entrega || modalidadEntrega
          }}
        />
      </div>
    </div>
  );
}
