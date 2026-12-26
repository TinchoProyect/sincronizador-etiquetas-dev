import React, { useMemo, useState } from 'react';
import { Check, Lock, ShieldCheck, Target, ChevronDown, ChevronUp } from 'lucide-react';

function normalizarEscalaVolumenLocal(raw) {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((item) => ({
      min_cajas: parseInt(item?.min_cajas, 10) || 0,
      descuento_pct: Number(item?.descuento_pct || 0)
    }))
    .filter((item) => item.min_cajas >= 2 && item.descuento_pct > 0)
    .sort((a, b) => a.min_cajas - b.min_cajas);
}

/**
 * Mapa 2D plano de cajas / pallet ("butacas") con llenado contiguo fungible.
 * Variantes:
 *  - 'mini-strip': lectura rápida en tarjeta de cartelera / landing
 *  - 'interactive': selector táctil sincronizado con [- cantidad +]
 *  - 'executive': vista clara por estado real para el Productor
 */
export default function PoolMapaPalletSelector({
  variant = 'interactive',
  campana,
  cantidadSeleccionada = 1,
  onChangeCantidad,
  misCajasReservadasPrevias = 0,
  maxSeleccionable = 99,
  ordenesViaje = []
}) {
  const [palletAbiertos, setPalletAbiertos] = useState({});
  const [cajaInspeccionada, setCajaInspeccionada] = useState(null);

  const meta = useMemo(() => {
    const cupoMin = Math.max(1, Number(campana?.cupo_minimo_cajas || 1));
    const reservadasTotal = Math.max(0, Number(campana?.cajas_reservadas_activas || 0));
    const totalSlots = Math.max(
      cupoMin,
      Number(campana?.cupo_maximo_cajas || campana?.cupo_minimo_cajas || 10),
      reservadasTotal
    );
    const misPrevias = Math.max(0, Number(misCajasReservadasPrevias || 0));
    const ocupadasAjenas = Math.max(0, reservadasTotal - misPrevias);
    const preventaCupo = Math.max(
      0,
      Number(campana?.preventa?.cupo_primeras_cajas ?? campana?.preventa_primeras_cajas_cupo ?? 0)
    );
    const preventaDto = Number(
      campana?.preventa?.descuento_pct ?? campana?.preventa_primeras_cajas_descuento_pct ?? 0
    );
    let escalaVolumen = normalizarEscalaVolumenLocal(
      campana?.escala_volumen ?? campana?.escala_volumen_json ?? []
    );
    if (escalaVolumen.length === 0 && Array.isArray(campana?.precios_por_cantidad)) {
      escalaVolumen = campana.precios_por_cantidad
        .map((t) => ({
          min_cajas: parseInt(t?.min_cajas, 10) || 0,
          descuento_pct: Number(t?.ahorro_pct || 0)
        }))
        .filter((t) => t.min_cajas >= 2 && t.descuento_pct > 0)
        .sort((a, b) => a.min_cajas - b.min_cajas);
    }
    const pesoCajaKg = Number(campana?.peso_neto_caja_kg || 10);
    const qtySel = Math.max(1, Number(cantidadSeleccionada || 1));
    const maxSel = Math.max(1, Number(maxSeleccionable || Math.max(1, totalSlots - ocupadasAjenas)));
    const absorcionLamda = Math.max(0, Number(campana?.cajas_garantizadas_absorcion_lamda || 0));

    return {
      cupoMin,
      reservadasTotal,
      totalSlots,
      misPrevias,
      ocupadasAjenas,
      preventaCupo,
      preventaDto,
      escalaVolumen,
      pesoCajaKg,
      qtySel,
      maxSel,
      absorcionLamda
    };
  }, [campana, misCajasReservadasPrevias, cantidadSeleccionada, maxSeleccionable]);

  const executiveSlots = useMemo(() => {
    if (variant !== 'executive') return [];
    const activas = (Array.isArray(ordenesViaje) ? ordenesViaje : [])
      .filter((o) => !String(o?.estado || '').startsWith('CANCELADA'))
      .slice()
      .sort((a, b) => Number(a.id || 0) - Number(b.id || 0));

    const arr = [];
    for (const o of activas) {
      const qty = Math.max(1, Number(o.cantidad_cajas || 1));
      const hitos = Array.isArray(o.hitos_pago) ? o.hitos_pago : [];
      const hitoInit = hitos.find((h) => h.tipo_hito === 'SENA' || h.tipo_hito === 'ANTICIPADO_100');
      const esAcreditada = Boolean(o.liberado_para_despacho)
        || (hitoInit && ['ACREDITADO', 'CTA_CTE_AUTORIZADA'].includes(hitoInit.estado))
        || ['PAGO_LIBERADO', 'PAGO_TOTAL_ACREDITADO', 'SENA_ACREDITADA_PENDIENTE_SALDO', 'ENTREGADA'].includes(o.estado);
      const esPreauditada = !esAcreditada && (
        hitos.some((h) => ['PREAUDITADO_LAMDA', 'COMPROBANTE_SUBIDO'].includes(h.estado))
        || o.estado === 'COMPROBANTE_EN_REVISION'
      );
      const estado = esAcreditada ? 'acreditada' : (esPreauditada ? 'preauditada' : 'reservada_cuit');
      const estadoLabel = esAcreditada
        ? 'Seña/Pago acreditado'
        : (esPreauditada ? 'Pre-auditada / Comprobante' : 'Reserva firme c/ CUIT');

      const rz = String(o.comprador_razon_social || '').trim();
      const nf = String(o.comprador_nombre_fantasia || '').trim();
      const compradorLabel = rz && nf && rz.toLowerCase() !== nf.toLowerCase()
        ? `${rz} (${nf})`
        : (rz || nf || 'Comprador B2B');

      for (let i = 0; i < qty; i++) {
        arr.push({
          idx: arr.length + 1,
          estado,
          estadoLabel,
          comprador: compradorLabel,
          cuit: o.comprador_cuit || '',
          codigo_orden: o.codigo_orden || '',
          cantidad_orden: qty
        });
      }
    }

    for (let i = 0; i < meta.absorcionLamda; i++) {
      arr.push({
        idx: arr.length + 1,
        estado: 'absorcion_lamda',
        estadoLabel: 'Absorción garantizada LAMDA (0% comisión)',
        comprador: 'LAMDA Stock Propio',
        cuit: '',
        codigo_orden: 'GARANTIA-LAMDA',
        cantidad_orden: meta.absorcionLamda
      });
    }

    while (arr.length < meta.totalSlots) {
      arr.push({
        idx: arr.length + 1,
        estado: 'libre',
        estadoLabel: 'Disponible',
        comprador: null,
        cuit: '',
        codigo_orden: '',
        cantidad_orden: 0
      });
    }
    return arr;
  }, [variant, ordenesViaje, meta.absorcionLamda, meta.totalSlots]);

  if (!campana) return null;

  const {
    cupoMin,
    reservadasTotal,
    totalSlots,
    misPrevias,
    ocupadasAjenas,
    preventaCupo,
    preventaDto,
    escalaVolumen,
    pesoCajaKg,
    qtySel,
    maxSel
  } = meta;

  const handleSelectSlot = (k) => {
    if (typeof onChangeCantidad !== 'function') return;
    const clampedK = Math.min(maxSel, Math.max(1, k));
    if (clampedK === qtySel && qtySel > 1) {
      onChangeCantidad(clampedK - 1);
    } else {
      onChangeCantidad(clampedK);
    }
  };

  // ========================================================================
  // VARIANTE 1: MINI-STRIP (Cartelera B2B Nivel 1 y Landing Prospecto Paso 0)
  // ========================================================================
  if (variant === 'mini-strip') {
    const showGoal = cupoMin > 1 && cupoMin < totalSlots;
    const freeEarlyCount = preventaDto > 0 ? Math.max(0, Math.min(preventaCupo, totalSlots) - reservadasTotal) : 0;

    return (
      <div className="pmv2-pallet-mini">
        <div className="pmv2-pallet-mini-head">
          <span>
            <strong>{reservadasTotal}/{totalSlots}</strong> cajas
            {cupoMin > 1 ? ` · Mín. ${cupoMin}` : ''}
          </span>
          {preventaDto > 0 && freeEarlyCount > 0 ? (
            <span className="pmv2-pallet-mini-early-pill">
              🚀 -{preventaDto}% ({freeEarlyCount} disp.)
            </span>
          ) : (
            cupoMin > 1 && reservadasTotal >= cupoMin && (
              <span className="pmv2-pallet-mini-goal">✓ Salida OK</span>
            )
          )}
        </div>

        {totalSlots <= 30 ? (
          <div
            className="pmv2-pallet-mini-strip"
            style={{ '--mini-cols': Math.min(totalSlots, 15) }}
            role="img"
            aria-label={`${reservadasTotal} de ${totalSlots} cajas reservadas`}
          >
            {Array.from({ length: totalSlots }, (_, i) => {
              const idx = i + 1;
              const isTakenOther = idx <= ocupadasAjenas;
              const isMine = !isTakenOther && idx <= ocupadasAjenas + misPrevias;
              const isEarly = !isTakenOther && !isMine && preventaDto > 0 && idx <= preventaCupo;
              const isMinGoal = showGoal && idx === cupoMin;
              const cls = [
                'pmv2-pallet-mini-cell',
                isTakenOther ? 'is-taken' : (isMine ? 'is-mine' : (isEarly ? 'is-early' : 'is-free')),
                isMinGoal ? 'is-min-goal' : ''
              ].filter(Boolean).join(' ');
              const title = isTakenOther
                ? `Caja #${idx}: ocupada`
                : isMine
                  ? `Caja #${idx}: tu reserva`
                  : isEarly
                    ? `Caja #${idx}: preventa -${preventaDto}%`
                    : `Caja #${idx}: disponible`;
              return <span key={idx} className={cls} title={isMinGoal ? `${title} · Activa salida` : title} />;
            })}
          </div>
        ) : (
          <div className="pmv2-pallet-mini-bar" role="img" aria-label={`${reservadasTotal} de ${totalSlots} cajas reservadas`}>
            <span className="pmv2-pallet-mini-seg is-taken" style={{ width: `${Math.min(100, (ocupadasAjenas / totalSlots) * 100)}%` }} />
            {misPrevias > 0 && (
              <span className="pmv2-pallet-mini-seg is-mine" style={{ width: `${Math.min(100, (misPrevias / totalSlots) * 100)}%` }} />
            )}
            {freeEarlyCount > 0 && (
              <span className="pmv2-pallet-mini-seg is-early" style={{ width: `${Math.min(100, (freeEarlyCount / totalSlots) * 100)}%` }} />
            )}
            {showGoal && (
              <span
                className="pmv2-pallet-mini-marker"
                style={{ left: `${(cupoMin / totalSlots) * 100}%` }}
                title={`Cupo mínimo: ${cupoMin} cajas`}
              />
            )}
          </div>
        )}
      </div>
    );
  }

  // ========================================================================
  // VARIANTE 3: EXECUTIVE (Tema claro para Portal del Productor)
  // ========================================================================
  if (variant === 'executive') {
    const counts = executiveSlots.reduce(
      (acc, s) => {
        acc[s.estado] = (acc[s.estado] || 0) + 1;
        return acc;
      },
      { acreditada: 0, preauditada: 0, reservada_cuit: 0, absorcion_lamda: 0, libre: 0 }
    );
    const showGoal = cupoMin > 1 && cupoMin < totalSlots;
    const isLarge = totalSlots > 80;
    const isMedium = totalSlots > 24 && totalSlots <= 80;

    const renderExecCell = (slot) => {
      const isGoal = showGoal && slot.idx === cupoMin;
      const isActive = cajaInspeccionada?.idx === slot.idx;
      return (
        <button
          key={slot.idx}
          type="button"
          onClick={() => setCajaInspeccionada(slot)}
          className={`pmprod-pallet-cell is-${slot.estado} ${isGoal ? 'is-min-goal' : ''} ${isActive ? 'is-inspected' : ''}`}
          title={`Caja #${slot.idx} · ${slot.comprador ? `${slot.comprador} (${slot.codigo_orden})` : 'Libre'} · ${slot.estadoLabel}`}
        >
          <span className="pmprod-pallet-num">#{slot.idx}</span>
          {!isLarge && (
            <span className="pmprod-pallet-tag">
              {slot.estado === 'acreditada' && 'Pagada'}
              {slot.estado === 'preauditada' && 'Auditada'}
              {slot.estado === 'reservada_cuit' && 'Reserv.'}
              {slot.estado === 'absorcion_lamda' && 'LAMDA'}
              {slot.estado === 'libre' && 'Libre'}
            </span>
          )}
          {isGoal && !isLarge && <span className="pmprod-pallet-goal-dot" title={`Cupo mínimo: ${cupoMin} cj`}>Mín</span>}
        </button>
      );
    };

    const chunks = [];
    if (isMedium) {
      for (let i = 0; i < executiveSlots.length; i += 20) {
        chunks.push({ num: Math.floor(i / 20) + 1, items: executiveSlots.slice(i, i + 20) });
      }
    }

    return (
      <div className="pmprod-pallet-wrap">
        <div className="pmprod-pallet-head">
          <div>
            <strong>Mapa del Lote ({reservadasTotal}/{totalSlots} cajas)</strong>
            <div className="pmprod-pallet-sub">
              Tocá cualquier caja para ver a qué comercio y orden corresponde.
              {cupoMin > 1 ? ` · Mínimo para despachar: caja #${cupoMin}.` : ''}
            </div>
          </div>
          <div className="pmprod-pallet-legend">
            <span className="is-acreditada">● Seña/Pago acreditado ({counts.acreditada})</span>
            <span className="is-preauditada">● Seña auditada LAMDA ({counts.preauditada})</span>
            <span className="is-reservada_cuit">● Reservada con CUIT ({counts.reservada_cuit})</span>
            {counts.absorcion_lamda > 0 && <span className="is-absorcion_lamda">● Garantía LAMDA ({counts.absorcion_lamda})</span>}
            <span className="is-libre">○ Disponible ({counts.libre})</span>
          </div>
        </div>

        {isMedium ? (
          <div className="pmprod-pallet-groups">
            {chunks.map((p) => {
              const ocup = p.items.filter((x) => x.estado !== 'libre').length;
              const startIdx = p.items[0]?.idx;
              const endIdx = p.items[p.items.length - 1]?.idx;
              return (
                <div key={p.num} className="pmprod-pallet-group">
                  <div className="pmprod-pallet-group-title">
                    Pallet {p.num} · Cajas {startIdx}–{endIdx} ({ocup}/{p.items.length} asignadas)
                  </div>
                  <div className="pmprod-pallet-grid">{p.items.map(renderExecCell)}</div>
                </div>
              );
            })}
          </div>
        ) : (
          <div className={isLarge ? 'pmprod-pallet-mosaic' : 'pmprod-pallet-grid'}>
            {executiveSlots.map(renderExecCell)}
          </div>
        )}

        {cajaInspeccionada && (
          <div className={`pmprod-pallet-detail is-${cajaInspeccionada.estado}`}>
            {cajaInspeccionada.estado === 'absorcion_lamda' && <ShieldCheck size={14} />}
            <span>
              <strong>Caja #{cajaInspeccionada.idx}</strong>
              {cajaInspeccionada.comprador ? (
                <>
                  {' '}· <strong>{cajaInspeccionada.comprador}</strong>
                  {cajaInspeccionada.cuit ? ` (CUIT ${cajaInspeccionada.cuit})` : ''}
                  {' '}· Orden {cajaInspeccionada.codigo_orden} ({cajaInspeccionada.cantidad_orden} cj)
                  {' '}· <em>{cajaInspeccionada.estadoLabel}</em>
                </>
              ) : (
                <> · Disponible para reserva B2B</>
              )}
            </span>
          </div>
        )}
      </div>
    );
  }

  // ========================================================================
  // VARIANTE 2: INTERACTIVE (Modal Reserva B2B y Paso 3 Prospecto)
  // ========================================================================
  const showGoal = cupoMin > 1;
  const totalConSel = ocupadasAjenas + qtySel;
  const alcanzoAhora = showGoal && ocupadasAjenas < cupoMin && totalConSel >= cupoMin;
  const yaEstabaAlcanzado = showGoal && ocupadasAjenas >= cupoMin;
  const isLarge = totalSlots > 80;
  const isMedium = totalSlots > 24 && totalSlots <= 80;
  const quickChips = [1, 3, 5, 10, 20].filter((n) => n <= maxSel);

  const renderInteractiveCell = (idx) => {
    const isTaken = idx <= ocupadasAjenas;
    const k = idx - ocupadasAjenas;
    const isSelectable = !isTaken && k >= 1 && k <= maxSel;
    const isSelected = isSelectable && k <= qtySel;
    const isEarly = !isTaken && preventaDto > 0 && idx <= preventaCupo;
    const volMatch = !isTaken && !isSelected
      ? escalaVolumen.find((tr) => tr.min_cajas === k)
      : null;
    const isGoal = showGoal && cupoMin < totalSlots && idx === cupoMin;

    const cls = [
      'pmv2-pallet-cell',
      isTaken ? 'is-taken' : (isSelected ? 'is-selected' : (isEarly ? 'is-early' : 'is-free')),
      isGoal ? 'is-min-goal' : ''
    ].filter(Boolean).join(' ');

    return (
      <button
        key={idx}
        type="button"
        disabled={!isSelectable}
        onClick={() => isSelectable && handleSelectSlot(k)}
        className={cls}
        aria-pressed={isSelected}
        title={
          isTaken
            ? `Caja #${idx}: ocupada`
            : isSelected
              ? `Tu selección: ${qtySel} caja(s) (clic para ajustar)`
              : `Seleccionar ${k} caja(s) (${Math.round(k * pesoCajaKg)} kg)`
        }
      >
        <div className="pmv2-pallet-cell-top">
          <span className="pmv2-pallet-num">#{idx}</span>
          {isTaken && <Lock size={10} />}
          {isSelected && <Check size={11} />}
        </div>

        {!isLarge && (
          <div className="pmv2-pallet-cell-bot">
            {isTaken && <span>Ocup.</span>}
            {isSelected && isEarly && <span className="pmv2-pallet-pill-early">-{preventaDto}%</span>}
            {isSelected && !isEarly && <span>{pesoCajaKg}kg</span>}
            {!isTaken && !isSelected && isEarly && <span className="pmv2-pallet-pill-early">-{preventaDto}%</span>}
            {!isTaken && !isSelected && !isEarly && volMatch && (
              <span className="pmv2-pallet-pill-vol">-{volMatch.descuento_pct}% vol</span>
            )}
            {!isTaken && !isSelected && !isEarly && !volMatch && <span>Libre</span>}
          </div>
        )}

        {isGoal && !isLarge && (
          <span className="pmv2-pallet-goal-tag" title={`Activa salida del camión (${cupoMin} cajas)`}>
            🎯 Mín
          </span>
        )}
      </button>
    );
  };

  const renderPalletGroups = () => {
    const groups = [];
    for (let start = 1; start <= totalSlots; start += 20) {
      const end = Math.min(totalSlots, start + 19);
      const items = [];
      for (let i = start; i <= end; i++) items.push(i);
      const allTaken = items.every((i) => i <= ocupadasAjenas);
      const num = Math.floor((start - 1) / 20) + 1;
      groups.push({ num, start, end, items, allTaken });
    }

    return (
      <div className="pmv2-pallet-groups">
        {groups.map((g) => {
          const open = g.allTaken ? Boolean(palletAbiertos[g.num]) : true;
          return (
            <div key={g.num} className="pmv2-pallet-group">
              <button
                type="button"
                className="pmv2-pallet-group-head"
                onClick={() => g.allTaken && setPalletAbiertos((p) => ({ ...p, [g.num]: !p[g.num] }))}
              >
                <span>
                  Pallet {g.num} · Cajas {g.start}–{g.end}{' '}
                  {g.allTaken ? '(Completo)' : `(${g.items.filter((i) => i > ocupadasAjenas).length} disp.)`}
                </span>
                {g.allTaken && (open ? <ChevronUp size={14} /> : <ChevronDown size={14} />)}
              </button>
              {open && (
                <div className="pmv2-pallet-grid">
                  {g.items.map(renderInteractiveCell)}
                </div>
              )}
            </div>
          );
        })}
      </div>
    );
  };

  return (
    <div className="pmv2-pallet-wrap">
      <div className="pmv2-pallet-head">
        <div>
          <span className="pmv2-pallet-title">Elegí tus cajas</span>
          <span className="pmv2-pallet-sub" style={{ marginLeft: '0.45rem' }}>
            {totalSlots - ocupadasAjenas} libres
          </span>
        </div>
        <div className="pmv2-pallet-stepper-inline" aria-label="Cantidad de cajas">
          <button
            type="button"
            className="pmv2-pallet-step-btn"
            disabled={qtySel <= 1}
            onClick={() => handleSelectSlot(qtySel - 1)}
          >
            -
          </button>
          <span className="pmv2-pallet-step-val">
            {qtySel} cj · {Math.round(qtySel * pesoCajaKg)} kg
          </span>
          <button
            type="button"
            className="pmv2-pallet-step-btn"
            disabled={qtySel >= maxSel}
            onClick={() => handleSelectSlot(qtySel + 1)}
          >
            +
          </button>
        </div>
      </div>

      {(isMedium || isLarge) && quickChips.length > 0 && (
        <div className="pmv2-pallet-chips">
          <span className="pmv2-pallet-chips-lbl">Rápido:</span>
          {quickChips.map((n) => (
            <button
              key={n}
              type="button"
              onClick={() => handleSelectSlot(n)}
              className={`pmv2-pallet-chip ${qtySel === n ? 'is-active' : ''}`}
            >
              {n} cj
            </button>
          ))}
        </div>
      )}

      {isMedium ? renderPalletGroups() : (
        <div className={isLarge ? 'pmv2-pallet-mosaic' : 'pmv2-pallet-grid'}>
          {Array.from({ length: totalSlots }, (_, i) => renderInteractiveCell(i + 1))}
        </div>
      )}

      <div className="pmv2-pallet-foot-row">
        <div className="pmv2-pallet-legend" style={{ paddingTop: 0, gap: '0.48rem' }}>
          <span><i className="pmv2-dot is-taken" /> Ocup.</span>
          {preventaDto > 0 && preventaCupo > 0 && (
            <span><i className="pmv2-dot is-early" /> -{preventaDto}%</span>
          )}
          <span><i className="pmv2-dot is-free" /> Libre</span>
          <span><i className="pmv2-dot is-selected" /> Tu sel.</span>
        </div>
        {showGoal && (
          <span className={`pmv2-pallet-goal-pill ${yaEstabaAlcanzado || alcanzoAhora ? 'is-ok' : ''}`}>
            <Target size={10} style={{ verticalAlign: 'middle', marginRight: 2 }} />
            {yaEstabaAlcanzado || alcanzoAhora ? `OK ${totalConSel}/${cupoMin}` : `${totalConSel}/${cupoMin} p/salida`}
          </span>
        )}
      </div>
    </div>
  );
}
