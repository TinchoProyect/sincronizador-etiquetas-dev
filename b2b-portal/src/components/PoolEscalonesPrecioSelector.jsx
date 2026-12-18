import React from 'react';
import { Lock, Sparkles, Check } from 'lucide-react';
import { formatArs } from '../utils/poolApi';

/**
 * Selector austero de los 3 escalones finales al comprador (sin desglose de costos internos).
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
    <div className="space-y-2">
      <div className="text-xs font-bold text-slate-500 uppercase tracking-wide">Elegí cómo pagar</div>
      <div className="grid grid-cols-1 gap-2">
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
              className={`w-full text-left rounded-xl border p-3 transition flex items-center justify-between gap-3 ${
                disabled
                  ? 'bg-slate-100 border-slate-200 opacity-60 cursor-not-allowed'
                  : isSelected
                    ? 'bg-emerald-50 border-emerald-600 ring-2 ring-emerald-500/20 cursor-pointer'
                    : 'bg-white border-slate-200 hover:border-slate-300 cursor-pointer'
              }`}
            >
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className={`text-sm font-bold ${disabled ? 'line-through text-slate-500' : 'text-slate-900'}`}>
                    {e.titulo}
                  </span>
                  {e.key === 'PAGO_ANTICIPADO_TOTAL' && !disabled && (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-700 text-white text-[10px] font-bold">
                      <Sparkles size={10} /> Mejor precio
                    </span>
                  )}
                  {disabled && (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-slate-200 text-slate-600 text-[10px] font-bold">
                      <Lock size={10} /> No disponible
                    </span>
                  )}
                </div>
                <div className="text-xs text-slate-500 mt-0.5">{e.subtitulo}</div>
                {ahorroCaja > 0 && !disabled && (
                  <div className="text-[11px] font-bold text-emerald-700 mt-0.5">
                    Ahorrás {formatArs(ahorroCaja, 0)} por caja ({pesoCajaKg} kg) vs. pago al arribo
                  </div>
                )}
              </div>

              <div className="text-right shrink-0 flex items-center gap-2">
                <div>
                  <div className={`text-base font-extrabold ${disabled ? 'line-through text-slate-400' : 'text-slate-900'}`}>
                    {formatArs(e.final_caja)}
                  </div>
                  <div className="text-[11px] text-slate-500">
                    {formatArs(e.final_kg)} / kg · IVA inc.
                  </div>
                </div>
                {isSelected && !disabled && (
                  <div className="w-6 h-6 rounded-full bg-emerald-700 text-white flex items-center justify-center">
                    <Check size={14} />
                  </div>
                )}
              </div>
            </button>
          );
        })}
      </div>
    </div>
  );
}
