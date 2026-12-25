import React, { useState } from 'react';
import { Lock, Info } from 'lucide-react';
import { formatArs } from '../utils/poolApi';

function labelCortoEscalon(key, titulo) {
  if (key === 'PAGO_ANTICIPADO_TOTAL') return '⚡ Anticipado';
  if (key === 'RESERVA_CON_SENA') {
    const m = String(titulo || '').match(/(\d+\s*%)/);
    return m ? `🛡️ Seña ${m[1].replace(/\s+/g, '')}` : '🛡️ Seña';
  }
  if (key === 'RESERVA_PAGO_AL_ARRIBO') return '🚚 Al arribo';
  return String(titulo || '').split('·')[0].trim().slice(0, 16) || 'Modalidad';
}

/**
 * Selector "Directo al Hueso" en 1 sola fila de píldoras segmentadas + popover [ⓘ Condiciones].
 */
export default function PoolEscalonesPrecioSelector({
  escalones = [],
  selectedModalidad,
  onSelect,
  pesoCajaKg = 10
}) {
  const [verInfo, setVerInfo] = useState(false);

  if (!Array.isArray(escalones) || escalones.length === 0) return null;

  const escArribo = escalones.find((e) => e.key === 'RESERVA_PAGO_AL_ARRIBO');
  const precioRefArribo = escArribo ? Number(escArribo.final_caja || 0) : 0;
  const escSel = escalones.find((e) => e.key === selectedModalidad) || escalones[0];
  const ahorroCajaSel = escSel && precioRefArribo > 0 && Number(escSel.final_caja) < precioRefArribo
    ? Math.round(precioRefArribo - Number(escSel.final_caja))
    : 0;

  return (
    <div className="pmv2-tiers-wrap">
      <div className="pmv2-tiers-top">
        <span className="pmv2-tiers-heading">Modalidad de pago</span>
        <button
          type="button"
          onClick={() => setVerInfo((v) => !v)}
          className={`pmv2-info-toggle ${verInfo ? 'is-active' : ''}`}
        >
          <Info size={11} /> Condiciones
        </button>
      </div>

      <div
        className="pmv2-tiers-seg"
        style={{ gridTemplateColumns: `repeat(${Math.min(escalones.length, 3)}, minmax(0, 1fr))` }}
      >
        {escalones.map((e) => {
          const isSelected = selectedModalidad === e.key;
          const disabled = !e.habilitado;
          return (
            <button
              key={e.key}
              type="button"
              disabled={disabled}
              onClick={() => !disabled && onSelect(e.key)}
              className={`pmv2-tier-pill ${disabled ? 'is-disabled' : (isSelected ? 'is-selected' : '')}`}
              aria-pressed={isSelected}
            >
              <span className="pmv2-tier-pill-lbl">
                {disabled && <Lock size={9} style={{ verticalAlign: 'middle', marginRight: 2 }} />}
                {labelCortoEscalon(e.key, e.titulo)}
              </span>
              <span className="pmv2-tier-pill-val">
                {formatArs(e.final_kg, 0)}/kg
              </span>
              <span className="pmv2-tier-pill-sub">
                {disabled ? 'Cerrado' : `${formatArs(e.final_caja, 0)}/cj`}
              </span>
            </button>
          );
        })}
      </div>

      {verInfo && escSel && (
        <div className="pmv2-tier-popover">
          <strong style={{ color: '#f8fafc' }}>{escSel.titulo}:</strong> {escSel.subtitulo}
          {ahorroCajaSel > 0 && (
            <div style={{ color: '#6ee7b7', fontWeight: 700, marginTop: '3px' }}>
              Ahorrás {formatArs(ahorroCajaSel, 0)} por caja ({pesoCajaKg} kg) frente a pagar al arribo.
            </div>
          )}
          <div style={{ color: '#94a3b8', marginTop: '3px' }}>
            Precios finales puestos en La Plata con IVA incluido.
          </div>
        </div>
      )}
    </div>
  );
}
