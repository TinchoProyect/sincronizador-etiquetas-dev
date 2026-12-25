import React, { useState } from 'react';
import { ChevronDown, ChevronUp, Camera, FileText } from 'lucide-react';
import { resolvePoolMediaUrl } from '../utils/poolApi';

/**
 * Acordeón nativo oscuro para fotos, videos, audios y certificados.
 * Siempre replegado por defecto.
 */
export default function PoolMediaAcordeon({
  fotos = [],
  videos = [],
  audios = [],
  certificados = [],
  defaultOpen = false
}) {
  const [open, setOpen] = useState(Boolean(defaultOpen));
  const total = fotos.length + videos.length + audios.length + certificados.length;
  if (total === 0) return null;

  return (
    <div className="pmv2-acc">
      <button type="button" onClick={() => setOpen(o => !o)} className="pmv2-acc-btn">
        <span className="pmv2-acc-btn-label">
          <Camera size={14} style={{ color: '#94a3b8' }} />
          Ver fotos, videos y audios del productor ({total})
        </span>
        {open ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
      </button>

      {open && (
        <div className="pmv2-acc-panel">
          {fotos.length > 0 && (
            <div className="pmv2-media-grid">
              {fotos.map((f) => (
                <a
                  key={f.archivo_uid}
                  href={resolvePoolMediaUrl(f.url || f.archivo_uid)}
                  target="_blank"
                  rel="noreferrer"
                >
                  <img
                    src={resolvePoolMediaUrl(f.url || f.archivo_uid)}
                    alt={f.nombre_original || 'Foto del lote'}
                    className="pmv2-media-img"
                    loading="lazy"
                  />
                </a>
              ))}
            </div>
          )}

          {videos.length > 0 && videos.map((v) => (
            <video
              key={v.archivo_uid}
              controls
              preload="metadata"
              style={{ width: '100%', maxHeight: '220px', borderRadius: '8px', background: '#000' }}
              src={resolvePoolMediaUrl(v.url || v.archivo_uid)}
            />
          ))}

          {audios.length > 0 && audios.map((a) => (
            <div key={a.archivo_uid} style={{ padding: '0.5rem', borderRadius: '8px', background: 'rgba(255,255,255,0.03)' }}>
              <div style={{ fontSize: '0.72rem', color: '#94a3b8', marginBottom: '4px' }}>
                {a.nombre_original || 'Audio del productor'}
              </div>
              <audio controls style={{ width: '100%' }} src={resolvePoolMediaUrl(a.url || a.archivo_uid)} />
            </div>
          ))}

          {certificados.length > 0 && (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.45rem' }}>
              {certificados.map((c) => (
                <a
                  key={c.archivo_uid}
                  href={resolvePoolMediaUrl(c.url || c.archivo_uid)}
                  target="_blank"
                  rel="noreferrer"
                  style={{
                    display: 'inline-flex', alignItems: 'center', gap: '0.35rem',
                    padding: '0.4rem 0.65rem', borderRadius: '8px',
                    background: 'rgba(255,255,255,0.08)', color: '#e2e8f0',
                    fontSize: '0.75rem', fontWeight: 600, textDecoration: 'none'
                  }}
                >
                  <FileText size={13} /> {c.nombre_original || 'Certificado'}
                </a>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
