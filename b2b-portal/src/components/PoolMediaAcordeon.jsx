import React, { useState } from 'react';
import { ChevronDown, ChevronUp, Camera, FileText } from 'lucide-react';
import { resolvePoolMediaUrl } from '../utils/poolApi';

/**
 * Acordeón de fotos, videos, audios y certificados del productor.
 * SIEMPRE replegado por defecto para mantener la pantalla austera.
 */
export default function PoolMediaAcordeon({
  fotos = [],
  videos = [],
  audios = [],
  certificados = []
}) {
  const [open, setOpen] = useState(false);
  const total = fotos.length + videos.length + audios.length + certificados.length;
  if (total === 0) return null;

  return (
    <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
      <button
        type="button"
        onClick={() => setOpen(o => !o)}
        className="w-full px-3.5 py-2.5 flex items-center justify-between text-xs font-bold text-slate-700 hover:bg-slate-50 cursor-pointer"
      >
        <span className="flex items-center gap-2">
          <Camera size={14} className="text-slate-500" />
          Ver fotos, videos y audios del productor ({total})
        </span>
        {open ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
      </button>

      {open && (
        <div className="p-3.5 pt-1 border-t border-slate-100 space-y-3">
          {fotos.length > 0 && (
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
              {fotos.map((f) => (
                <a
                  key={f.archivo_uid}
                  href={resolvePoolMediaUrl(f.url || f.archivo_uid)}
                  target="_blank"
                  rel="noreferrer"
                  className="block rounded-lg overflow-hidden border border-slate-200 bg-slate-50"
                >
                  <img
                    src={resolvePoolMediaUrl(f.url || f.archivo_uid)}
                    alt={f.nombre_original || 'Foto del lote'}
                    className="w-full h-28 object-cover"
                    loading="lazy"
                  />
                </a>
              ))}
            </div>
          )}

          {videos.length > 0 && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {videos.map((v) => (
                <div key={v.archivo_uid} className="rounded-lg border border-slate-200 bg-black overflow-hidden">
                  <video
                    controls
                    preload="metadata"
                    className="w-full max-h-56"
                    src={resolvePoolMediaUrl(v.url || v.archivo_uid)}
                  />
                </div>
              ))}
            </div>
          )}

          {audios.length > 0 && (
            <div className="space-y-1.5">
              {audios.map((a) => (
                <div key={a.archivo_uid} className="p-2 rounded-lg bg-slate-50 border border-slate-200">
                  <div className="text-[11px] font-semibold text-slate-600 mb-1">
                    {a.nombre_original || 'Audio del productor'}
                  </div>
                  <audio controls className="w-full" src={resolvePoolMediaUrl(a.url || a.archivo_uid)} />
                </div>
              ))}
            </div>
          )}

          {certificados.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {certificados.map((c) => (
                <a
                  key={c.archivo_uid}
                  href={resolvePoolMediaUrl(c.url || c.archivo_uid)}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-xs font-semibold text-slate-700"
                >
                  <FileText size={13} /> {c.nombre_original || 'Certificado técnico'}
                </a>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
