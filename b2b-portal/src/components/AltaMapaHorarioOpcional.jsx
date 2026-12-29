import React, { useState, useEffect, useRef } from 'react';
import { MapPin, Navigation, Search, ChevronDown, ChevronUp, X, Clock } from 'lucide-react';
import { API_BASE_URL } from '../utils/portalConfig';

const DEFAULT_CENTER = { lat: -34.9205, lng: -57.9536 }; // La Plata

const CHIPS_HORARIO = [
  { id: 'manana', label: '🌅 Mañana (08 a 13)', desde: '08:00', hasta: '13:00', mode: 'preset' },
  { id: 'tarde', label: '🌇 Tarde (13 a 18)', desde: '13:00', hasta: '18:00', mode: 'preset' },
  { id: 'corrido', label: '🕘 Corrido (09 a 18)', desde: '09:00', hasta: '18:00', mode: 'preset' },
  { id: 'custom', label: '⏱️ Otro horario', desde: '', hasta: '', mode: 'custom' },
  { id: 'none', label: '👌 Sin preferencia', desde: '', hasta: '', mode: 'none' }
];

let leafletPromise = null;
function cargarLeafletCdn() {
  if (typeof window === 'undefined') return Promise.reject(new Error('No window'));
  if (window.L) return Promise.resolve(window.L);
  if (leafletPromise) return leafletPromise;

  leafletPromise = new Promise((resolve, reject) => {
    if (!document.querySelector('link[data-leaflet-css="1"]')) {
      const link = document.createElement('link');
      link.rel = 'stylesheet';
      link.href = 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.css';
      link.setAttribute('data-leaflet-css', '1');
      link.crossOrigin = '';
      document.head.appendChild(link);
    }

    const existingScript = document.querySelector('script[data-leaflet-js="1"]');
    if (existingScript) {
      existingScript.addEventListener('load', () => resolve(window.L));
      existingScript.addEventListener('error', () => reject(new Error('No se pudo cargar el mapa')));
      return;
    }

    const script = document.createElement('script');
    script.src = 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.js';
    script.async = true;
    script.crossOrigin = '';
    script.setAttribute('data-leaflet-js', '1');
    script.onload = () => {
      if (window.L) resolve(window.L);
      else reject(new Error('Leaflet no inicializó'));
    };
    script.onerror = () => {
      leafletPromise = null;
      reject(new Error('No se pudo cargar el mapa'));
    };
    document.head.appendChild(script);
  });

  return leafletPromise;
}

export default function AltaMapaHorarioOpcional({
  value,
  onChange,
  localidadActual = '',
  onAutoLocalidad = null,
  disabled = false,
  defaultExpanded = false
}) {
  const [expanded, setExpanded] = useState(Boolean(defaultExpanded));
  const [mapError, setMapError] = useState('');
  const [mapLoading, setMapLoading] = useState(false);
  const [capa, setCapa] = useState('calle'); // calle | satelite
  const [gpsStatus, setGpsStatus] = useState('');
  const [gpsLoading, setGpsLoading] = useState(false);
  const [searchText, setSearchText] = useState('');
  const [searchLoading, setSearchLoading] = useState(false);
  const [searchResults, setSearchResults] = useState([]);
  const [pinInfo, setPinInfo] = useState('');
  const [horarioMode, setHorarioMode] = useState('none');

  const mapContainerRef = useRef(null);
  const mapRef = useRef(null);
  const layersRef = useRef({ calle: null, sat: null, labels: null });
  const reverseTimerRef = useRef(null);
  const ignoreNextMoveRef = useRef(false);
  const autoGeoDoneRef = useRef(false);
  const autoExpandedDoneRef = useRef(false);
  const onChangeRef = useRef(onChange);
  const valueRef = useRef(value);
  const onAutoLocRef = useRef(onAutoLocalidad);
  const locRef = useRef(localidadActual);

  onChangeRef.current = onChange;
  valueRef.current = value;
  onAutoLocRef.current = onAutoLocalidad;
  locRef.current = localidadActual;

  const tienePin = value?.latitud !== null && value?.latitud !== undefined && value?.longitud !== null && value?.longitud !== undefined;
  const tieneHorario = Boolean(value?.horario_recepcion_desde || value?.horario_recepcion_hasta);
  const tieneAlgunDato = Boolean(tienePin || tieneHorario || value?.direccion_entrega || value?.entre_calles || value?.instrucciones_entrega);

  const patchValue = (partial) => {
    onChangeRef.current({ ...valueRef.current, ...partial });
  };

  const ejecutarReverse = (lat, lng) => {
    clearTimeout(reverseTimerRef.current);
    reverseTimerRef.current = setTimeout(async () => {
      try {
        const resp = await fetch(`${API_BASE_URL}/api/b2b/geocodificar-inverso?lat=${encodeURIComponent(lat)}&lng=${encodeURIComponent(lng)}`);
        const data = await resp.json();
        if (!resp.ok || !data?.ok) return;

        const dirSug = [data.calle, data.altura].filter(Boolean).join(' ').trim();
        const locSug = String(data.localidad || data.partido || '').trim();
        const cur = valueRef.current || {};
        const updates = {};
        if (dirSug && (!cur.direccion_entrega || cur._dir_auto)) {
          updates.direccion_entrega = dirSug;
          updates._dir_auto = true;
        }
        if (Object.keys(updates).length > 0) {
          patchValue(updates);
        }
        if (locSug && !String(locRef.current || '').trim() && typeof onAutoLocRef.current === 'function') {
          onAutoLocRef.current(locSug);
        }
        if (data.resumen_corto || data.display_name) {
          setPinInfo(`Pin en: ${data.resumen_corto || data.display_name}`);
        }
      } catch (_) {}
    }, 500);
  };

  const fijarPin = (lat, lng, { zoom = null, pan = true, reverse = true } = {}) => {
    const latNum = Number(Number(lat).toFixed(7));
    const lngNum = Number(Number(lng).toFixed(7));
    patchValue({ latitud: latNum, longitud: lngNum });
    setPinInfo(`Pin fijado (${latNum.toFixed(5)}, ${lngNum.toFixed(5)})`);
    if (mapRef.current && pan) {
      ignoreNextMoveRef.current = true;
      mapRef.current.setView([latNum, lngNum], zoom || mapRef.current.getZoom(), { animate: true });
    }
    if (reverse) ejecutarReverse(latNum, lngNum);
  };

  useEffect(() => {
    if (!expanded) return;
    let cancelado = false;

    const iniciar = async () => {
      if (mapRef.current) {
        setTimeout(() => mapRef.current && mapRef.current.invalidateSize(), 120);
        return;
      }
      setMapLoading(true);
      setMapError('');
      try {
        const L = await cargarLeafletCdn();
        if (cancelado || !mapContainerRef.current) return;

        const initLat = tienePin ? Number(valueRef.current.latitud) : DEFAULT_CENTER.lat;
        const initLng = tienePin ? Number(valueRef.current.longitud) : DEFAULT_CENTER.lng;
        const initZoom = tienePin ? 16 : 13;

        const map = L.map(mapContainerRef.current, {
          center: [initLat, initLng],
          zoom: initZoom,
          zoomControl: true
        });

        const calle = L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
          maxZoom: 19,
          attribution: '&copy; OpenStreetMap'
        });
        const sat = L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', {
          maxZoom: 19,
          attribution: '&copy; Esri'
        });
        const labels = L.tileLayer('https://{s}.basemaps.cartocdn.com/light_only_labels/{z}/{x}/{y}{r}.png', {
          maxZoom: 19,
          subdomains: 'abcd'
        });

        calle.addTo(map);
        layersRef.current = { calle, sat, labels };
        mapRef.current = map;

        map.on('moveend', () => {
          if (ignoreNextMoveRef.current) {
            ignoreNextMoveRef.current = false;
            return;
          }
          const c = map.getCenter();
          fijarPin(c.lat, c.lng, { pan: false, reverse: true });
        });

        map.on('click', (e) => {
          if (e && e.latlng) {
            fijarPin(e.latlng.lat, e.latlng.lng, { zoom: Math.max(map.getZoom(), 16), pan: true, reverse: true });
          }
        });

        setTimeout(() => map.invalidateSize(), 150);
      } catch (_) {
        if (!cancelado) setMapError('No se pudo cargar el mapa. Igual podés escribir la dirección abajo.');
      } finally {
        if (!cancelado) setMapLoading(false);
      }
    };

    iniciar();
    return () => {
      cancelado = true;
    };
  }, [expanded]);

  useEffect(() => {
    const dirPrefill = String(value?.direccion_entrega || '').trim();
    if (!autoExpandedDoneRef.current && (tienePin || dirPrefill)) {
      autoExpandedDoneRef.current = true;
      setExpanded(true);
    }
    if (dirPrefill && !searchText) {
      setSearchText(dirPrefill);
    }
  }, [tienePin, value?.direccion_entrega]);

  useEffect(() => {
    if (!expanded || !mapRef.current || autoGeoDoneRef.current) return;
    if (tienePin) {
      autoGeoDoneRef.current = true;
      return;
    }
    const dirPrefill = String(value?.direccion_entrega || '').trim();
    if (dirPrefill.length < 4) return;
    autoGeoDoneRef.current = true;
    const qFinal = (localidadActual && !dirPrefill.toLowerCase().includes(localidadActual.toLowerCase()))
      ? `${dirPrefill}, ${localidadActual}`
      : dirPrefill;
    fetch(`${API_BASE_URL}/api/b2b/geocodificar?q=${encodeURIComponent(qFinal)}`)
      .then((r) => r.json())
      .then((data) => {
        if (!data?.ok) return;
        const list = Array.isArray(data.resultados) && data.resultados.length > 0
          ? data.resultados
          : (data.lat && data.lng ? [data] : []);
        if (list.length > 0 && mapRef.current) {
          const it = list[0];
          fijarPin(Number(it.lat), Number(it.lng), { zoom: 16, pan: true, reverse: false });
          setPinInfo(`📍 Pin aproximado en ${it.resumen_corto || dirPrefill}. Mové el mapa o tocá tu puerta/local para ajustar las coordenadas exactas.`);
        }
      })
      .catch(() => {});
  }, [expanded, mapLoading, value?.direccion_entrega, tienePin, localidadActual]);

  useEffect(() => {
    return () => {
      clearTimeout(reverseTimerRef.current);
      if (mapRef.current) {
        try { mapRef.current.remove(); } catch (_) {}
        mapRef.current = null;
      }
    };
  }, []);

  const cambiarCapa = (modo) => {
    setCapa(modo);
    const map = mapRef.current;
    const { calle, sat, labels } = layersRef.current;
    if (!map || !calle || !sat) return;
    if (modo === 'satelite') {
      if (map.hasLayer(calle)) map.removeLayer(calle);
      if (!map.hasLayer(sat)) sat.addTo(map);
      if (labels && !map.hasLayer(labels)) labels.addTo(map);
    } else {
      if (map.hasLayer(sat)) map.removeLayer(sat);
      if (labels && map.hasLayer(labels)) map.removeLayer(labels);
      if (!map.hasLayer(calle)) calle.addTo(map);
    }
  };

  const usarGps = () => {
    if (!navigator.geolocation) {
      setGpsStatus('Tu navegador no soporta GPS. Buscá la dirección arriba.');
      return;
    }
    setGpsLoading(true);
    setGpsStatus('');
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setGpsLoading(false);
        setGpsStatus('GPS fijado. Podés ajustar el pin si hace falta.');
        fijarPin(pos.coords.latitude, pos.coords.longitude, { zoom: 17, pan: true, reverse: true });
      },
      () => {
        setGpsLoading(false);
        setGpsStatus('No pudimos obtener tu ubicación. Buscá tu calle o esquina arriba.');
      },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 30000 }
    );
  };

  const buscarDireccion = async () => {
    const qBase = searchText.trim();
    if (qBase.length < 3) return;
    const qFinal = (localidadActual && !qBase.toLowerCase().includes(localidadActual.toLowerCase()))
      ? `${qBase}, ${localidadActual}`
      : qBase;
    setSearchLoading(true);
    setSearchResults([]);
    try {
      const resp = await fetch(`${API_BASE_URL}/api/b2b/geocodificar?q=${encodeURIComponent(qFinal)}`);
      const data = await resp.json();
      if (resp.ok && data?.ok) {
        const list = Array.isArray(data.resultados) && data.resultados.length > 0
          ? data.resultados
          : (data.lat && data.lng ? [data] : []);
        if (list.length === 1) {
          const it = list[0];
          fijarPin(it.lat, it.lng, { zoom: 17, pan: true, reverse: true });
          setSearchResults([]);
        } else {
          setSearchResults(list.slice(0, 5));
        }
      }
    } catch (_) {
    } finally {
      setSearchLoading(false);
    }
  };

  const seleccionarChipHorario = (chip) => {
    setHorarioMode(chip.mode);
    if (chip.mode === 'preset') {
      patchValue({ horario_recepcion_desde: chip.desde, horario_recepcion_hasta: chip.hasta });
    } else if (chip.mode === 'none') {
      patchValue({ horario_recepcion_desde: '', horario_recepcion_hasta: '' });
    }
  };

  return (
    <div
      data-testid="alta-mapa-opcional-box"
      style={{
        border: tieneAlgunDato ? '1px solid rgba(56, 189, 248, 0.45)' : '1px solid var(--border-glass)',
        borderRadius: '12px',
        background: 'rgba(15, 23, 42, 0.45)',
        overflow: 'hidden'
      }}
    >
      <button
        type="button"
        data-testid="alta-mapa-toggle-btn"
        disabled={disabled}
        onClick={() => setExpanded((prev) => !prev)}
        style={{
          width: '100%',
          background: 'none',
          border: 'none',
          color: '#e0f2fe',
          padding: '0.68rem 0.85rem',
          cursor: 'pointer',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '0.5rem',
          textAlign: 'left',
          fontSize: '0.8rem',
          fontWeight: 600
        }}
      >
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.45rem' }}>
          <MapPin size={15} style={{ color: '#38bdf8', flexShrink: 0 }} />
          <span>
            Marcar punto del local y horario de recepción{' '}
            <span style={{ color: 'var(--text-muted)', fontWeight: 400 }}>(opcional)</span>
          </span>
        </span>
        {expanded ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
      </button>

      {tieneAlgunDato && !expanded && (
        <div style={{ padding: '0 0.85rem 0.6rem', fontSize: '0.73rem', color: '#7dd3fc', display: 'flex', flexWrap: 'wrap', gap: '0.45rem' }}>
          {tienePin && <span>📍 Pin fijado</span>}
          {value?.direccion_entrega && <span>· {value.direccion_entrega}</span>}
          {tieneHorario && <span>· 🕒 {value.horario_recepcion_desde || '--:--'} a {value.horario_recepcion_hasta || '--:--'}</span>}
        </div>
      )}

      {expanded && (
        <div style={{ padding: '0 0.8rem 0.85rem', display: 'flex', flexDirection: 'column', gap: '0.65rem', borderTop: '1px solid rgba(148, 163, 184, 0.16)' }}>
          <div style={{ display: 'flex', gap: '0.4rem', marginTop: '0.65rem' }}>
            <input
              type="text"
              data-testid="alta-mapa-search-input"
              disabled={disabled}
              className="form-input"
              placeholder="Buscar calle o esquina (ej: 155 y 60, La Plata)"
              style={{ paddingLeft: '0.75rem', fontSize: '0.8rem', paddingTop: '0.5rem', paddingBottom: '0.5rem' }}
              value={searchText}
              onChange={(e) => setSearchText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  buscarDireccion();
                }
              }}
            />
            <button
              type="button"
              disabled={disabled || searchLoading}
              onClick={buscarDireccion}
              style={{
                background: 'rgba(56, 189, 248, 0.18)',
                border: '1px solid rgba(56, 189, 248, 0.4)',
                color: '#e0f2fe',
                borderRadius: '10px',
                padding: '0 0.7rem',
                cursor: 'pointer',
                display: 'inline-flex',
                alignItems: 'center',
                gap: '0.3rem',
                fontSize: '0.76rem',
                fontWeight: 700,
                flexShrink: 0
              }}
            >
              <Search size={14} />
              <span>{searchLoading ? '...' : 'Ir'}</span>
            </button>
          </div>

          {searchResults.length > 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.25rem', background: 'rgba(2, 6, 23, 0.85)', border: '1px solid var(--border-glass)', borderRadius: '8px', padding: '0.35rem' }}>
              {searchResults.map((res, idx) => (
                <button
                  key={`${res.lat}-${res.lng}-${idx}`}
                  type="button"
                  onClick={() => {
                    fijarPin(res.lat, res.lng, { zoom: 17, pan: true, reverse: true });
                    setSearchResults([]);
                  }}
                  style={{
                    background: 'none',
                    border: 'none',
                    color: '#e2e8f0',
                    textAlign: 'left',
                    fontSize: '0.75rem',
                    padding: '0.35rem 0.5rem',
                    borderRadius: '6px',
                    cursor: 'pointer'
                  }}
                >
                  📍 {res.display_name || res.resumen_corto || `${res.lat}, ${res.lng}`}
                </button>
              ))}
            </div>
          )}

          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.4rem', flexWrap: 'wrap' }}>
            <button
              type="button"
              disabled={disabled || gpsLoading}
              onClick={usarGps}
              style={{
                background: 'rgba(16, 185, 129, 0.14)',
                border: '1px solid rgba(16, 185, 129, 0.35)',
                color: '#a7f3d0',
                borderRadius: '8px',
                padding: '0.35rem 0.65rem',
                fontSize: '0.74rem',
                fontWeight: 700,
                cursor: 'pointer',
                display: 'inline-flex',
                alignItems: 'center',
                gap: '0.3rem'
              }}
            >
              <Navigation size={13} />
              <span>{gpsLoading ? 'Ubicando...' : 'Usar mi GPS'}</span>
            </button>

            <div style={{ display: 'inline-flex', gap: '0.25rem' }}>
              <button
                type="button"
                onClick={() => cambiarCapa('calle')}
                style={{
                  padding: '0.28rem 0.55rem',
                  borderRadius: '7px',
                  fontSize: '0.71rem',
                  fontWeight: 600,
                  cursor: 'pointer',
                  border: capa === 'calle' ? '1px solid #38bdf8' : '1px solid var(--border-glass)',
                  background: capa === 'calle' ? 'rgba(56, 189, 248, 0.2)' : 'rgba(255,255,255,0.03)',
                  color: capa === 'calle' ? '#e0f2fe' : 'var(--text-secondary)'
                }}
              >
                🗺️ Callejero
              </button>
              <button
                type="button"
                onClick={() => cambiarCapa('satelite')}
                style={{
                  padding: '0.28rem 0.55rem',
                  borderRadius: '7px',
                  fontSize: '0.71rem',
                  fontWeight: 600,
                  cursor: 'pointer',
                  border: capa === 'satelite' ? '1px solid #38bdf8' : '1px solid var(--border-glass)',
                  background: capa === 'satelite' ? 'rgba(56, 189, 248, 0.2)' : 'rgba(255,255,255,0.03)',
                  color: capa === 'satelite' ? '#e0f2fe' : 'var(--text-secondary)'
                }}
              >
                🛰️ Satélite
              </button>
            </div>
          </div>

          {gpsStatus && (
            <div style={{ fontSize: '0.72rem', color: '#7dd3fc' }}>{gpsStatus}</div>
          )}

          <div style={{ position: 'relative', height: '210px', borderRadius: '10px', overflow: 'hidden', border: '1px solid var(--border-glass)', background: '#0f172a' }}>
            <div ref={mapContainerRef} style={{ width: '100%', height: '100%' }} />
            <div
              aria-hidden="true"
              style={{
                position: 'absolute',
                left: '50%',
                top: '50%',
                transform: 'translate(-50%, -100%)',
                pointerEvents: 'none',
                fontSize: '1.65rem',
                lineHeight: 1,
                filter: 'drop-shadow(0 2px 3px rgba(0,0,0,0.65))',
                zIndex: 500
              }}
            >
              📍
            </div>
            {(mapLoading || mapError) && (
              <div style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '0.75rem', textAlign: 'center', fontSize: '0.76rem', color: mapError ? '#fca5a5' : 'var(--text-secondary)', background: 'rgba(15, 23, 42, 0.85)', zIndex: 600 }}>
                {mapError || 'Cargando mapa...'}
              </div>
            )}
          </div>

          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
            <span style={{ fontSize: '0.72rem', color: tienePin ? '#86efac' : '#fde68a', fontWeight: tienePin ? 600 : 500 }}>
              {tienePin
                ? (pinInfo || `✅ Coordenadas listas (${Number(value.latitud).toFixed(5)}, ${Number(value.longitud).toFixed(5)}). Podés mover el mapa para afinar justo sobre tu local.`)
                : '⚠️ Mové el mapa, tocá tu local o usá tu GPS para marcar las coordenadas exactas de entrega.'}
            </span>
            {tienePin && (
              <button
                type="button"
                onClick={() => {
                  patchValue({ latitud: null, longitud: null });
                  setPinInfo('');
                }}
                style={{
                  background: 'none',
                  border: 'none',
                  color: '#fca5a5',
                  fontSize: '0.72rem',
                  cursor: 'pointer',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '0.2rem',
                  padding: 0
                }}
              >
                <X size={12} /> Quitar pin
              </button>
            )}
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.5rem' }}>
            <div className="form-group" style={{ marginBottom: 0 }}>
              <label className="form-label" htmlFor="alta-dir-entrega" style={{ fontSize: '0.73rem' }}>Dirección / esquina</label>
              <input
                id="alta-dir-entrega"
                data-testid="alta-dir-entrega-input"
                type="text"
                disabled={disabled}
                className="form-input"
                style={{ paddingLeft: '0.7rem', fontSize: '0.79rem', paddingTop: '0.48rem', paddingBottom: '0.48rem' }}
                placeholder="Ej: 155 y 60"
                value={value?.direccion_entrega || ''}
                onChange={(e) => patchValue({ direccion_entrega: e.target.value, _dir_auto: false })}
              />
            </div>
            <div className="form-group" style={{ marginBottom: 0 }}>
              <label className="form-label" htmlFor="alta-entre-calles" style={{ fontSize: '0.73rem' }}>Entre calles</label>
              <input
                id="alta-entre-calles"
                type="text"
                disabled={disabled}
                className="form-input"
                style={{ paddingLeft: '0.7rem', fontSize: '0.79rem', paddingTop: '0.48rem', paddingBottom: '0.48rem' }}
                placeholder="Ej: 59 y 61"
                value={value?.entre_calles || ''}
                onChange={(e) => patchValue({ entre_calles: e.target.value })}
              />
            </div>
          </div>

          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.35rem', fontSize: '0.73rem', color: 'var(--text-secondary)', fontWeight: 600, marginBottom: '0.35rem' }}>
              <Clock size={13} style={{ color: '#38bdf8' }} />
              <span>Ventana horaria para recibir mercadería</span>
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.35rem' }}>
              {CHIPS_HORARIO.map((ch) => {
                const active = horarioMode === ch.mode && (ch.mode !== 'preset' || (value?.horario_recepcion_desde === ch.desde && value?.horario_recepcion_hasta === ch.hasta));
                return (
                  <button
                    key={ch.id}
                    type="button"
                    disabled={disabled}
                    onClick={() => seleccionarChipHorario(ch)}
                    style={{
                      padding: '0.32rem 0.55rem',
                      borderRadius: '8px',
                      fontSize: '0.72rem',
                      fontWeight: 600,
                      cursor: 'pointer',
                      border: active ? '1px solid #38bdf8' : '1px solid var(--border-glass)',
                      background: active ? 'rgba(56, 189, 248, 0.22)' : 'rgba(255,255,255,0.03)',
                      color: active ? '#e0f2fe' : 'var(--text-secondary)'
                    }}
                  >
                    {ch.label}
                  </button>
                );
              })}
            </div>
          </div>

          {horarioMode === 'custom' && (
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.5rem' }}>
              <div className="form-group" style={{ marginBottom: 0 }}>
                <label className="form-label" htmlFor="alta-hora-desde" style={{ fontSize: '0.72rem' }}>Desde</label>
                <input
                  id="alta-hora-desde"
                  type="time"
                  disabled={disabled}
                  className="form-input"
                  style={{ paddingLeft: '0.65rem', fontSize: '0.8rem' }}
                  value={value?.horario_recepcion_desde || ''}
                  onChange={(e) => patchValue({ horario_recepcion_desde: e.target.value })}
                />
              </div>
              <div className="form-group" style={{ marginBottom: 0 }}>
                <label className="form-label" htmlFor="alta-hora-hasta" style={{ fontSize: '0.72rem' }}>Hasta</label>
                <input
                  id="alta-hora-hasta"
                  type="time"
                  disabled={disabled}
                  className="form-input"
                  style={{ paddingLeft: '0.65rem', fontSize: '0.8rem' }}
                  value={value?.horario_recepcion_hasta || ''}
                  onChange={(e) => patchValue({ horario_recepcion_hasta: e.target.value })}
                />
              </div>
            </div>
          )}

          <div className="form-group" style={{ marginBottom: 0 }}>
            <label className="form-label" htmlFor="alta-ref-entrega" style={{ fontSize: '0.73rem' }}>Referencias para el chofer</label>
            <input
              id="alta-ref-entrega"
              type="text"
              disabled={disabled}
              className="form-input"
              style={{ paddingLeft: '0.7rem', fontSize: '0.79rem', paddingTop: '0.48rem', paddingBottom: '0.48rem' }}
              placeholder="Ej: Portón gris, timbre lateral..."
              maxLength={350}
              value={value?.instrucciones_entrega || ''}
              onChange={(e) => patchValue({ instrucciones_entrega: e.target.value })}
            />
          </div>
        </div>
      )}
    </div>
  );
}
