import React, { useState } from 'react';
import { ChevronDown, ChevronUp, MessageSquare, Pin, Send } from 'lucide-react';
import { resolvePoolMediaUrl } from '../utils/poolApi';

/**
 * Muro público ordenado de consultas al productor (CSS nativo oscuro).
 * Siempre replegado por defecto.
 */
export default function PoolConsultasAcordeon({
  consultas = [],
  onEnviarPregunta,
  submitting = false,
  defaultOpen = false
}) {
  const [open, setOpen] = useState(Boolean(defaultOpen));
  const [pregunta, setPregunta] = useState('');

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!pregunta.trim() || !onEnviarPregunta) return;
    const ok = await onEnviarPregunta(pregunta.trim());
    if (ok !== false) setPregunta('');
  };

  return (
    <div className="pmv2-acc">
      <button type="button" onClick={() => setOpen(o => !o)} className="pmv2-acc-btn">
        <span className="pmv2-acc-btn-label">
          <MessageSquare size={14} style={{ color: '#94a3b8' }} />
          Preguntas y respuestas al productor ({consultas.length})
        </span>
        {open ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
      </button>

      {open && (
        <div className="pmv2-acc-panel">
          {consultas.length === 0 ? (
            <div style={{ fontSize: '0.78rem', color: '#94a3b8' }}>
              Todavía no hay preguntas. Podés hacer la primera consulta abajo.
            </div>
          ) : (
            <div className="pmv2-qa-list">
              {consultas.map((q) => (
                <div key={q.id} className="pmv2-qa-item">
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '0.7rem', color: '#94a3b8' }}>
                    <span style={{ fontWeight: 700 }}>{q.autor_publico_alias}</span>
                    {q.fijada && (
                      <span style={{
                        display: 'inline-flex', alignItems: 'center', gap: '3px',
                        padding: '1px 7px', borderRadius: '999px',
                        background: 'rgba(245,158,11,0.18)', color: '#fcd34d', fontWeight: 700
                      }}>
                        <Pin size={10} /> Destacada
                      </span>
                    )}
                  </div>
                  <div style={{ fontSize: '0.8rem', fontWeight: 700, color: '#f8fafc' }}>{q.pregunta_texto}</div>

                  {(q.respuestas || []).map((r) => (
                    <div key={r.id} className="pmv2-qa-reply">
                      <div style={{ fontSize: '0.72rem', fontWeight: 800, color: '#6ee7b7' }}>{r.autor_label}</div>
                      {r.texto_respuesta && (
                        <div style={{ fontSize: '0.78rem', color: '#e2e8f0', whiteSpace: 'pre-line' }}>{r.texto_respuesta}</div>
                      )}
                      {(r.media || []).map((m) => (
                        <div key={m.archivo_uid} style={{ marginTop: '4px' }}>
                          {m.mime_type?.startsWith('video/') ? (
                            <video controls preload="metadata" style={{ width: '100%', maxHeight: '180px', borderRadius: '6px' }} src={resolvePoolMediaUrl(m.url_publica)} />
                          ) : m.mime_type?.startsWith('audio/') ? (
                            <audio controls style={{ width: '100%' }} src={resolvePoolMediaUrl(m.url_publica)} />
                          ) : (
                            <img src={resolvePoolMediaUrl(m.url_publica)} alt="" style={{ width: '100%', maxHeight: '130px', objectFit: 'cover', borderRadius: '6px' }} loading="lazy" />
                          )}
                        </div>
                      ))}
                    </div>
                  ))}
                </div>
              ))}
            </div>
          )}

          {onEnviarPregunta && (
            <form onSubmit={handleSubmit} className="pmv2-qa-form">
              <input
                type="text"
                minLength={6}
                value={pregunta}
                onChange={(e) => setPregunta(e.target.value)}
                placeholder="Preguntá sobre calibre, cosecha o envase..."
                className="pmv2-input"
              />
              <button
                type="submit"
                disabled={submitting || pregunta.trim().length < 6}
                className="pmv2-tab-btn is-active"
                style={{ flexShrink: 0 }}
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
