import React, { useEffect, useRef, useState } from 'react';
import { MapPin, Navigation, Search, Loader2, ExternalLink } from 'lucide-react';
import { fetchPoolPublic } from '../utils/poolApi';

const DEFAULT_LAMDA = {
  direccion: 'Av. 19 N° 406, La Plata, Buenos Aires',
  lat: -34.9185940,
  lng: -57.9717865,
  horario: 'Lunes a Viernes de 08:00 a 15:00 hs',
  referencia: 'Depósito central LAMDA · Av. 19 entre 40 y 41 (descarga directa en portón)'
};

let leafletLoadPromise = null;
function ensureLeafletLoaded() {
  if (typeof window === 'undefined') return Promise.reject(new Error('No window'));
  if (window.L && window.L.map) return Promise.resolve(window.L);
  if (leafletLoadPromise) return leafletLoadPromise;

  leafletLoadPromise = new Promise((resolve, reject) => {
    if (!document.getElementById('lamda-leaflet-css')) {
      const link = document.createElement('link');
      link.id = 'lamda-leaflet-css';
      link.rel = 'stylesheet';
      link.href = 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.css';
      document.head.appendChild(link);
    }
    const existingScript = document.getElementById('lamda-leaflet-js');
    if (existingScript) {
      existingScript.addEventListener('load', () => resolve(window.L));
      existingScript.addEventListener('error', reject);
      return;
    }
    const script = document.createElement('script');
    script.id = 'lamda-leaflet-js';
    script.src = 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.js';
    script.async = true;
    script.onload = () => resolve(window.L);
    script.onerror = (e) => {
      leafletLoadPromise = null;
      reject(e);
    };
    document.head.appendChild(script);
  });
  return leafletLoadPromise;
}

function makePinIcon(L, bg, emoji) {
  return L.divIcon({
    className: 'pool-leaflet-pin',
    html: `<div style="width:30px;height:30px;border-radius:999px;background:${bg};color:#fff;display:flex;align-items:center;justify-content:center;font-size:15px;border:2px solid #fff;box-shadow:0 2px 8px rgba(15,23,42,0.35);">${emoji}</div>`,
    iconSize: [30, 30],
    iconAnchor: [15, 15]
  });
}

function urlGoogleMapsPin(lat, lng, fallbackText = '') {
  if (Number.isFinite(Number(lat)) && Number.isFinite(Number(lng)) && (Number(lat) !== 0 || Number(lng) !== 0)) {
    return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${lat},${lng}`)}`;
  }
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(fallbackText || DEFAULT_LAMDA.direccion)}`;
}

/**
 * Mapa 2D liviano (Leaflet 1.9.4 + OpenStreetMap bajo demanda, 0 API keys pagas).
 * - mode='picker': el productor marca/arrastra el pin verde de retiro y ve el pin azul de Depósito LAMDA.
 * - mode='readonly-route': el transportista visualiza ambos pines exactos + accesos y links GPS.
 */
export default function PoolMapaRutaCompulsa({
  mode = 'picker',
  origenDireccion = '',
  origenLocalidad = '',
  origenProvincia = '',
  origenLat = null,
  origenLng = null,
  origenReferencia = '',
  origenHorario = '',
  onChangeOrigen,
  destinoDireccion = DEFAULT_LAMDA.direccion,
  destinoLat = DEFAULT_LAMDA.lat,
  destinoLng = DEFAULT_LAMDA.lng,
  destinoHorario = DEFAULT_LAMDA.horario,
  destinoReferencia = DEFAULT_LAMDA.referencia,
  height = 220
}) {
  const mapElRef = useRef(null);
  const mapInstanceRef = useRef(null);
  const origenMarkerRef = useRef(null);
  const destinoMarkerRef = useRef(null);
  const lineRef = useRef(null);

  const [leafletFailed, setLeafletFailed] = useState(false);
  const [mapReady, setMapReady] = useState(false);
  const [buscando, setBuscando] = useState(false);
  const [gpsLoading, setGpsLoading] = useState(false);
  const [msgMapa, setMsgMapa] = useState('');

  const oLat = Number.isFinite(Number(origenLat)) && origenLat !== null && origenLat !== '' ? Number(origenLat) : null;
  const oLng = Number.isFinite(Number(origenLng)) && origenLng !== null && origenLng !== '' ? Number(origenLng) : null;
  const dLat = Number.isFinite(Number(destinoLat)) && destinoLat !== null ? Number(destinoLat) : DEFAULT_LAMDA.lat;
  const dLng = Number.isFinite(Number(destinoLng)) && destinoLng !== null ? Number(destinoLng) : DEFAULT_LAMDA.lng;

  const emitirPin = (lat, lng) => {
    if (!onChangeOrigen) return;
    onChangeOrigen({
      lat: Math.round(Number(lat) * 1e6) / 1e6,
      lng: Math.round(Number(lng) * 1e6) / 1e6
    });
  };

  useEffect(() => {
    let active = true;
    ensureLeafletLoaded()
      .then((L) => {
        if (!active || !mapElRef.current) return;
        if (mapInstanceRef.current) return;

        const initLat = oLat ?? dLat;
        const initLng = oLng ?? dLng;
        const map = L.map(mapElRef.current, { scrollWheelZoom: false }).setView([initLat, initLng], oLat ? 10 : 7);
        L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
          attribution: '&copy; OpenStreetMap'
        }).addTo(map);

        mapInstanceRef.current = map;
        setMapReady(true);

        if (mode === 'picker') {
          map.on('click', (ev) => {
            emitirPin(ev.latlng.lat, ev.latlng.lng);
            setMsgMapa('Pin de retiro actualizado. Podés arrastrarlo hasta el portón exacto.');
          });
        }

        setTimeout(() => map.invalidateSize(), 180);
      })
      .catch(() => {
        if (active) setLeafletFailed(true);
      });

    return () => {
      active = false;
      if (mapInstanceRef.current) {
        mapInstanceRef.current.remove();
        mapInstanceRef.current = null;
        origenMarkerRef.current = null;
        destinoMarkerRef.current = null;
        lineRef.current = null;
        setMapReady(false);
      }
    };
  }, []);

  useEffect(() => {
    const map = mapInstanceRef.current;
    const L = window.L;
    if (!map || !L) return;

    if (origenMarkerRef.current) {
      map.removeLayer(origenMarkerRef.current);
      origenMarkerRef.current = null;
    }
    if (destinoMarkerRef.current) {
      map.removeLayer(destinoMarkerRef.current);
      destinoMarkerRef.current = null;
    }
    if (lineRef.current) {
      map.removeLayer(lineRef.current);
      lineRef.current = null;
    }

    const pts = [];
    if (oLat !== null && oLng !== null) {
      const mOrig = L.marker([oLat, oLng], {
        draggable: mode === 'picker',
        icon: makePinIcon(L, '#047857', '🏭')
      }).addTo(map);
      mOrig.bindPopup(`<strong>Retiro en origen</strong><br/>${origenDireccion || 'Punto de carga'}`);
      if (mode === 'picker') {
        mOrig.on('dragend', () => {
          const p = mOrig.getLatLng();
          emitirPin(p.lat, p.lng);
        });
      }
      origenMarkerRef.current = mOrig;
      pts.push([oLat, oLng]);
    }

    if (Number.isFinite(dLat) && Number.isFinite(dLng)) {
      const mDest = L.marker([dLat, dLng], {
        draggable: false,
        icon: makePinIcon(L, '#0284c7', '📍')
      }).addTo(map);
      mDest.bindPopup(`<strong>Entrega LAMDA La Plata</strong><br/>${destinoDireccion}<br/>${destinoHorario}`);
      destinoMarkerRef.current = mDest;
      pts.push([dLat, dLng]);
    }

    if (pts.length === 2) {
      lineRef.current = L.polyline(pts, { color: '#0284c7', weight: 3, dashArray: '6 6', opacity: 0.75 }).addTo(map);
      map.fitBounds(pts, { padding: [36, 36], maxZoom: 14 });
    } else if (pts.length === 1) {
      map.setView(pts[0], 14);
    }
  }, [mapReady, oLat, oLng, dLat, dLng, origenDireccion, destinoDireccion, destinoHorario, mode]);

  const buscarDireccion = async () => {
    const q = [origenDireccion, origenLocalidad, origenProvincia].filter(Boolean).join(', ').trim();
    if (q.length < 4) {
      setMsgMapa('Escribí la dirección y localidad antes de buscar.');
      return;
    }
    try {
      setBuscando(true);
      setMsgMapa('');
      const params = new URLSearchParams({ q, nacional: '1' });
      if (origenProvincia) params.set('provincia', origenProvincia);
      if (origenLocalidad) params.set('localidad', origenLocalidad);
      const res = await fetchPoolPublic(`/prospecto/geocodificar?${params.toString()}`);
      const first = res?.data?.resultados?.[0] || res?.data;
      if (first && Number.isFinite(Number(first.lat)) && Number.isFinite(Number(first.lng ?? first.lon))) {
        emitirPin(first.lat, first.lng ?? first.lon);
        setMsgMapa('Ubicación encontrada. Ajustá el pin si necesitás marcar el portón exacto.');
      } else {
        setMsgMapa('No encontramos coordenadas exactas. Podés tocar el mapa para marcar el punto.');
      }
    } catch (_) {
      setMsgMapa('No se pudo buscar la dirección ahora. Tocá el mapa o usá GPS.');
    } finally {
      setBuscando(false);
    }
  };

  const usarMiGps = () => {
    if (!navigator?.geolocation) {
      setMsgMapa('GPS no disponible en este dispositivo.');
      return;
    }
    setGpsLoading(true);
    setMsgMapa('');
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        emitirPin(pos.coords.latitude, pos.coords.longitude);
        setMsgMapa('¡Ubicación GPS marcada! Podés arrastrar el pin si hiciera falta.');
        setGpsLoading(false);
      },
      () => {
        setMsgMapa('No obtuvimos permiso de ubicación GPS. Tocá el mapa o buscá tu dirección.');
        setGpsLoading(false);
      },
      { enableHighAccuracy: true, timeout: 9000 }
    );
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.45rem' }}>
      {mode === 'picker' && (
        <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap', alignItems: 'center' }}>
          <button type="button" disabled={gpsLoading} onClick={usarMiGps} className="pmprod-btn" style={{ padding: '0.35rem 0.65rem', fontSize: '0.74rem' }}>
            {gpsLoading ? <Loader2 size={13} className="spinner" /> : <Navigation size={13} />} Usar mi ubicación GPS
          </button>
          <button type="button" disabled={buscando} onClick={buscarDireccion} className="pmprod-btn" style={{ padding: '0.35rem 0.65rem', fontSize: '0.74rem' }}>
            {buscando ? <Loader2 size={13} className="spinner" /> : <Search size={13} />} Buscar dirección en mapa
          </button>
          {oLat !== null && oLng !== null && (
            <span style={{ fontSize: '0.71rem', color: '#047857', fontWeight: 700, fontFamily: 'monospace' }}>
              {oLat.toFixed(5)}, {oLng.toFixed(5)}
            </span>
          )}
        </div>
      )}

      {!leafletFailed ? (
        <div
          ref={mapElRef}
          style={{
            width: '100%',
            height: `${height}px`,
            borderRadius: '10px',
            border: '1px solid #cbd5e1',
            background: '#e2e8f0',
            overflow: 'hidden',
            zIndex: 1
          }}
        />
      ) : (
        <div style={{ padding: '0.7rem', borderRadius: '10px', border: '1px dashed #cbd5e1', background: '#f8fafc', fontSize: '0.76rem', color: '#475569' }}>
          Mapa interactivo no disponible sin conexión externa. Las coordenadas y enlaces de GPS siguen activos abajo.
        </div>
      )}

      {msgMapa && (
        <div style={{ fontSize: '0.73rem', color: '#065f46', fontWeight: 600 }}>{msgMapa}</div>
      )}

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: '0.45rem', fontSize: '0.74rem' }}>
        <div style={{ background: '#f0fdf4', border: '1px solid #bbf7d0', borderRadius: '8px', padding: '0.45rem 0.6rem' }}>
          <div style={{ fontWeight: 800, color: '#065f46', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '4px' }}>
            <span>🏭 Retiro en origen</span>
            <a href={urlGoogleMapsPin(oLat, oLng, origenDireccion)} target="_blank" rel="noreferrer" style={{ color: '#047857', textDecoration: 'none', display: 'inline-flex', alignItems: 'center', gap: '2px', fontSize: '0.7rem' }}>
              Maps <ExternalLink size={11} />
            </a>
          </div>
          <div style={{ color: '#1e293b', marginTop: '2px' }}>{origenDireccion || 'Pendiente de indicar'}</div>
          {origenHorario && <div style={{ color: '#065f46', marginTop: '1px' }}>Horario: {origenHorario}</div>}
          {origenReferencia && <div style={{ color: '#475569', marginTop: '1px' }}>{origenReferencia}</div>}
        </div>

        <div style={{ background: '#f0f9ff', border: '1px solid #bae6fd', borderRadius: '8px', padding: '0.45rem 0.6rem' }}>
          <div style={{ fontWeight: 800, color: '#0369a1', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '4px' }}>
            <span><MapPin size={12} style={{ display: 'inline', verticalAlign: '-2px' }} /> Entrega Depósito LAMDA</span>
            <a href={urlGoogleMapsPin(dLat, dLng, destinoDireccion)} target="_blank" rel="noreferrer" style={{ color: '#0284c7', textDecoration: 'none', display: 'inline-flex', alignItems: 'center', gap: '2px', fontSize: '0.7rem' }}>
              Maps <ExternalLink size={11} />
            </a>
          </div>
          <div style={{ color: '#1e293b', marginTop: '2px' }}>{destinoDireccion}</div>
          <div style={{ color: '#0369a1', marginTop: '1px' }}>Recepción: {destinoHorario}</div>
          {destinoReferencia && <div style={{ color: '#475569', marginTop: '1px' }}>{destinoReferencia}</div>}
        </div>
      </div>
    </div>
  );
}
