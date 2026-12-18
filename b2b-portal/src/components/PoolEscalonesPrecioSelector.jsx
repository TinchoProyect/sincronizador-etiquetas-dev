import React from 'react';
import { Lock, Sparkles, Check } from 'lucide-react';
import { formatArs } from '../utils/poolApi';

/**
 * Selector austero en CSS nativo oscuro de los 3 escalones finales al comprador
 * (cero desglose de costos internos ni flete/comisión).
 */
export default function PoolEscalonesPrecioSelector({
  escalones = [],
  selectedModalidad,
  onSelect,
  pesoCajaKg = 10
}) {
  if (!Array.isArray(escalones) || escalones.length === 0) return null;

  const escArribo = escalones.find(e => e.key === 'RESERVA_PAGO_AL_ARRIBO');
  const precioRefArribo = escArribo ? Number(escArribo.final_caja || 0) : 0;

  return (
    <div className="pmv2-tiers-wrap">
      <div className="pmv2-tiers-heading">Elegí cómo pagar</div>
      {escalones.map((e) => {
        const isSelected = selectedModalidad === e.key;
        const disabled = !e.habilitado;
        const ahorroCaja = precioRefArribo > 0 && Number(e.final_caja) < precioRefArribo
          ? Math.round(precioRefArribo - Number(e.final_caja))
          : 0;

        return (
          <button
            key={e.key}
            type="button"
            disabled={disabled}
            onClick={() => !disabled && onSelect(e.key)}
            className={`pmv2-tier ${disabled ? 'is-disabled' : (isSelected ? 'is-selected' : '')}`}
          >
            <div className="pmv2-tier-left">
              <div className="pmv2-tier-title-row">
                <span className="pmv2-tier-title">{e.titulo}</span>
                {e.key === 'PAGO_ANTICIPADO_TOTAL' && !disabled && (
                  <span className="pmv2-tier-badge">
                    <Sparkles size={10} style={{ verticalAlign: 'middle', marginRight: 3 }} />
                    Mejor precio
                  </span>
                )}
                {disabled && (
                  <span className="pmv2-tier-badge is-locked">
                    <Lock size={10} style={{ verticalAlign: 'middle', marginRight: 3 }} />
                    Cerrado
                  </span>
                )}
              </div>
              <div className="pmv2-tier-sub">{e.subtitulo}</div>
              {ahorroCaja > 0 && !disabled && (
                <div className="pmv2-tier-saving">
                  Ahorrás {formatArs(ahorroCaja, 0)} por caja ({pesoCajaKg} kg) vs. arribo
                </div>
              )}
            </div>

            <div className="pmv2-tier-right">
              <div>
                <div className="pmv2-tier-price">{formatArs(e.final_caja)}</div>
                <div className="pmv2-tier-kg">{formatArs(e.final_kg)}/kg · IVA inc.</div>
              </div>
              {isSelected && !disabled && (
                <div className="pmv2-tier-check">
                  <Check size={13} />
                </div>
              )}
            </div>
          </button>
        );
      })}
    </div>
  );
}
