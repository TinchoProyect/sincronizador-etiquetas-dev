import React from 'react';
import { formatArs } from '../utils/poolApi';

/**
 * Exhibición comercial clara del precio puesto en el local del comprador:
 * - Valor principal: Precio Neto por kg y por caja + IVA (alícuota explícita)
 * - Debajo: Total Final (IVA incl.) por caja a transferir al productor.
 */
export default function PoolPrecioPlanoCard({ precioPlano, compact = false }) {
  if (!precioPlano) return null;
  const ivaTxt = Number(precioPlano.alicuota_iva || 0) === 10.5 ? '10,5%' : `${Number(precioPlano.alicuota_iva || 0)}%`;

  return (
    <div style={{
      background: 'linear-gradient(135deg, rgba(124,58,237,0.16), rgba(16,185,129,0.10))',
      border: '1px solid rgba(167,139,250,0.35)',
      borderRadius: '12px',
      padding: compact ? '0.75rem 0.9rem' : '1rem 1.15rem'
    }}>
      <div style={{ fontSize: '0.72rem', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.04em', color: '#c4b5fd' }}>
        Precio puesto en tu local (flete incluido)
      </div>

      <div style={{ fontSize: compact ? '1.05rem' : '1.22rem', fontWeight: 800, color: '#f8fafc', marginTop: '0.25rem' }}>
        {formatArs(precioPlano.neto_kg)} <span style={{ fontSize: '0.82rem', fontWeight: 600, color: '#cbd5e1' }}>/kg</span>
        {' · '}
        {formatArs(precioPlano.neto_caja)} <span style={{ fontSize: '0.82rem', fontWeight: 600, color: '#cbd5e1' }}>/caja + IVA ({ivaTxt})</span>
      </div>

      <div style={{
        marginTop: '0.45rem',
        paddingTop: '0.45rem',
        borderTop: '1px dashed rgba(255,255,255,0.14)',
        display: 'flex',
        flexWrap: 'wrap',
        alignItems: 'baseline',
        justifyContent: 'space-between',
        gap: '0.4rem'
      }}>
        <span style={{ fontSize: '0.82rem', color: '#94a3b8' }}>
          Total final a transferir al productor (IVA incl.):
        </span>
        <span style={{ fontSize: compact ? '1.08rem' : '1.25rem', fontWeight: 900, color: '#6ee7b7' }}>
          {formatArs(precioPlano.final_caja)}
        </span>
      </div>
    </div>
  );
}
