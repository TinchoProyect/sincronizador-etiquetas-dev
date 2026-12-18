import React, { useState } from 'react';
import { ChevronDown, ChevronUp, MessageSquare, Pin, Send } from 'lucide-react';
import { resolvePoolMediaUrl } from '../utils/poolApi';

/**
 * Muro público ordenado de consultas y respuestas multimedia al productor.
 * SIEMPRE replegado por defecto para mantener la pantalla inicial limpia.
 */
export default function PoolConsultasAcordeon({
  consultas = [],
  onEnviarPregunta,
  submitting = false
}) {
  const [open, setOpen] = useState(false);
  const [pregunta, setPregunta] = useState('');

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!pregunta.trim() || !onEnviarPregunta) return;
    const ok = await onEnviarPregunta(pregunta.trim());
    if (ok !== false) setPregunta('');
  };

  return (
    <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
      <button
        type="button"
        onClick={() => setOpen(o => !o)}
        className="w-full px-3.5 py-2.5 flex items-center justify-between text-xs font-bold text-slate-700 hover:bg-slate-50 cursor-pointer"
      >
        <span className="flex items-center gap-2">
          <MessageSquare size={14} className="text-slate-500" />
          Preguntas y respuestas al productor ({consultas.length})
        </span>
        {open ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
      </button>

      {open && (
        <div className="p-3.5 pt-2 border-t border-slate-100 space-y-3">
          {consultas.length === 0 ? (
            <div className="text-xs text-slate-500">Todavía no hay preguntas en este envío. Podés hacer la primera consulta abajo.</div>
          ) : (
            <div className="space-y-2.5 max-h-96 overflow-y-auto pr-1">
              {consultas.map((q) => (
                <div key={q.id} className="rounded-xl border border-slate-200 bg-slate-50/70 p-3 space-y-2">
                  <div className="flex items-center justify-between gap-2 text-[11px] text-slate-500">
                    <span className="font-semibold">{q.autor_publico_alias}</span>
                    {q.fijada && (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 font-bold">
                        <Pin size={10} /> Destacada
                      </span>
                    )}
                  </div>
                  <p className="text-xs font-semibold text-slate-900">{q.pregunta_texto}</p>

                  {(q.respuestas || []).map((r) => (
                    <div key={r.id} className="rounded-lg bg-white border border-emerald-200 p-2.5 space-y-2">
                      <div className="text-[11px] font-bold text-emerald-800">{r.autor_label}</div>
                      {r.texto_respuesta && <p className="text-xs text-slate-700 whitespace-pre-line">{r.texto_respuesta}</p>}
                      {(r.media || []).length > 0 && (
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                          {r.media.map((m) => (
                            <div key={m.archivo_uid} className="rounded border border-slate-200 overflow-hidden bg-slate-50">
                              {m.mime_type?.startsWith('video/') ? (
                                <video controls preload="metadata" className="w-full max-h-44" src={resolvePoolMediaUrl(m.url_publica)} />
                              ) : m.mime_type?.startsWith('audio/') ? (
                                <audio controls className="w-full p-1" src={resolvePoolMediaUrl(m.url_publica)} />
                              ) : (
                                <img src={resolvePoolMediaUrl(m.url_publica)} alt="" className="w-full h-28 object-cover" loading="lazy" />
                              )}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              ))}
            </div>
          )}

          {onEnviarPregunta && (
            <form onSubmit={handleSubmit} className="flex gap-2 pt-1">
              <input
                type="text"
                minLength={6}
                value={pregunta}
                onChange={(e) => setPregunta(e.target.value)}
                placeholder="Preguntale al productor sobre calibre, cosecha o envase..."
                className="flex-1 px-3 py-2 rounded-xl border border-slate-300 text-xs focus:outline-none focus:border-emerald-600"
              />
              <button
                type="submit"
                disabled={submitting || pregunta.trim().length < 6}
                className="px-3.5 py-2 rounded-xl bg-slate-900 disabled:opacity-40 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Send size={13} /> Preguntar
              </button>
            </form>
          )}
        </div>
      )}
    </div>
  );
}
