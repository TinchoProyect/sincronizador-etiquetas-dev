/**
 * Servicio de Composición de Saldo y Envejecimiento FIFO (Factor Tiempo)
 * Módulo: Logística / Cuentas Corrientes Búnker
 * 
 * Determina con precisión matemática de centavos:
 * 1. Qué comprobantes componen la deuda activa del cliente.
 * 2. Qué monto y porcentaje permanece impago en cada uno.
 * 3. El "Punto Cero" de cada factura: día y hora exacta en que se entregó (reparto) o retiró (depósito).
 * 4. La antigüedad exacta (días y horas) y la clasificación comercial (para políticas de descuentos).
 */

const { pool } = require('../config/database');
const {
  resolverFechaValorRetiroNotaCredito,
  obtenerDevolucionesPendientesNCCliente
} = require('../../shared/devolucionFechaValorHelper');

const UMBRAL_MINIMO_FACTURACION_FINANCIACION = 500.00;
const VENTANA_CIERRE_REMANENTE_DIAS = 4;
const FECHA_VIGENCIA_COMODINES_DEFAULT = '2026-09-27';

/**
 * Normaliza una fecha de vigencia de comodines a string YYYY-MM-DD (huso Argentina).
 */
function normalizarFechaVigenciaYmd(val) {
  if (!val) return FECHA_VIGENCIA_COMODINES_DEFAULT;
  if (typeof val === 'string') {
    const s = val.trim();
    const m = s.match(/^(\d{4}-\d{2}-\d{2})/);
    if (m) return m[1];
  }
  const dt = val instanceof Date ? val : new Date(val);
  if (isNaN(dt.getTime())) return FECHA_VIGENCIA_COMODINES_DEFAULT;
  return dt.toLocaleDateString('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' });
}

/**
 * Fuente única de verdad para el estado de comodines de cortesía en el año calendario.
 * Garantiza 0 <= usadas <= cupo y soporta override manual explícito por año (incluyendo 0).
 */
function resolverEstadoComodinesAnio({
  cupoAnual = 3,
  usadasFifo = 0,
  overrideValor = null,
  overrideAnio = null,
  anioRef = null
} = {}) {
  const cupo = Math.max(0, Number.isFinite(parseInt(cupoAnual, 10)) ? parseInt(cupoAnual, 10) : 3);
  const tieneOverride = (
    overrideValor !== null &&
    overrideValor !== undefined &&
    overrideValor !== '' &&
    Number.isFinite(parseInt(overrideValor, 10)) &&
    overrideAnio !== null &&
    overrideAnio !== undefined &&
    anioRef !== null &&
    anioRef !== undefined &&
    Number(overrideAnio) === Number(anioRef)
  );
  const usadasRaw = tieneOverride
    ? parseInt(overrideValor, 10)
    : (parseInt(usadasFifo, 10) || 0);
  const usadas = Math.min(cupo, Math.max(0, usadasRaw));
  const disponibles = Math.max(0, cupo - usadas);
  return {
    cupo_anual: cupo,
    usadas,
    disponibles,
    origen: tieneOverride ? 'MANUAL' : 'FIFO'
  };
}

/**
 * Convierte una fecha a medianoche UTC del día calendario en huso horario Argentina (UTC-3).
 */
function aFechaCalendarioAR(d) {
  if (typeof d === 'string') {
    const m = d.trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (m) return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  }
  const dt = d instanceof Date ? d : new Date(d);
  if (isNaN(dt.getTime())) return Date.UTC(1970, 0, 1);
  const str = dt.toLocaleDateString('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' }); // YYYY-MM-DD
  const [y, m, day] = str.split('-').map(Number);
  return Date.UTC(y, m - 1, day);
}

/**
 * Obtiene el año calendario en huso horario Argentina (UTC-3).
 */
function anioCalendarioAR(d) {
  if (typeof d === 'string') {
    const m = d.trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (m) return Number(m[1]);
  }
  const dt = d instanceof Date ? d : new Date(d);
  if (isNaN(dt.getTime())) return new Date().getFullYear();
  const str = dt.toLocaleDateString('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' });
  return parseInt(str.slice(0, 4), 10);
}

/**
 * Normaliza una fecha de corte (string YYYY-MM-DD, ISO bancario T00:00:00, medianoche ART T03:00:00Z,
 * datetime-local o Date) preservando el día calendario en Argentina (23:59:00-03:00 para fechas puras).
 */
function normalizarFechaCorteAR(input) {
  if (!input) return new Date();
  if (input instanceof Date) {
    if (isNaN(input.getTime())) return new Date();
    if (input.getUTCHours() === 3 && input.getUTCMinutes() === 0 && input.getUTCSeconds() === 0 && input.getUTCMilliseconds() === 0) {
      return new Date(input.getTime() + (23 * 3600 + 59 * 60) * 1000);
    }
    if (input.getUTCHours() === 0 && input.getUTCMinutes() === 0 && input.getUTCSeconds() === 0 && input.getUTCMilliseconds() === 0) {
      return new Date(Date.UTC(input.getUTCFullYear(), input.getUTCMonth(), input.getUTCDate(), 26, 59, 0));
    }
    return new Date(input.getTime());
  }

  const s = String(input).trim();
  if (!s) return new Date();

  const mDateOnly = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (mDateOnly) {
    const [, y, mo, da] = mDateOnly.map(Number);
    return new Date(Date.UTC(y, mo - 1, da, 26, 59, 0));
  }

  const mLocalSinTz = s.match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?(?:\.(\d+))?$/);
  if (mLocalSinTz) {
    const y = Number(mLocalSinTz[1]);
    const mo = Number(mLocalSinTz[2]);
    const da = Number(mLocalSinTz[3]);
    const hh = Number(mLocalSinTz[4]);
    const mm = Number(mLocalSinTz[5]);
    const ss = Number(mLocalSinTz[6] || 0);
    if (hh === 0 && mm === 0 && ss === 0) {
      return new Date(Date.UTC(y, mo - 1, da, 26, 59, 0));
    }
    return new Date(Date.UTC(y, mo - 1, da, hh + 3, mm, ss));
  }

  const mUtcMidnight = s.match(/^(\d{4})-(\d{2})-(\d{2})T00:00:00(?:\.0+)?Z$/i);
  if (mUtcMidnight) {
    const [, y, mo, da] = mUtcMidnight.map(Number);
    return new Date(Date.UTC(y, mo - 1, da, 26, 59, 0));
  }

  const parsed = new Date(s);
  if (isNaN(parsed.getTime())) return new Date();
  if (parsed.getUTCHours() === 3 && parsed.getUTCMinutes() === 0 && parsed.getUTCSeconds() === 0 && parsed.getUTCMilliseconds() === 0) {
    return new Date(parsed.getTime() + (23 * 3600 + 59 * 60) * 1000);
  }
  return parsed;
}

/**
 * Clasifica de forma determinista si un comprobante de deuda pertenece al circuito
 * fiscal ARCA (pto_vta 32 / CAE / requiere_afip) o al circuito interno X0090.
 *
 * @param {Object|null} facturaRow - Fila de public.factura_facturas si existe
 * @param {string} [descripcion=''] - Descripción del movimiento como fallback
 * @returns {{ es_fiscal_arca: boolean|null, pto_vta: number|null, tipo_cbte: number|null, tiene_cae: boolean }}
 */
function clasificarOrigenFiscalCapa(facturaRow, descripcion = '') {
  if (facturaRow) {
    const ptoVta = facturaRow.pto_vta !== null && facturaRow.pto_vta !== undefined
      ? parseInt(facturaRow.pto_vta, 10)
      : null;
    const tipoCbte = facturaRow.tipo_cbte !== null && facturaRow.tipo_cbte !== undefined
      ? parseInt(facturaRow.tipo_cbte, 10)
      : null;
    const serieInt = String(facturaRow.serie_interna || '').trim().toUpperCase();
    const tieneCae = Boolean(facturaRow.cae && String(facturaRow.cae).trim());

    if (ptoVta === 90 || serieInt === 'X' || facturaRow.requiere_afip === false) {
      return {
        es_fiscal_arca: false,
        pto_vta: Number.isFinite(ptoVta) ? ptoVta : null,
        tipo_cbte: Number.isFinite(tipoCbte) ? tipoCbte : null,
        tiene_cae: tieneCae
      };
    }

    if (
      tieneCae ||
      facturaRow.requiere_afip === true ||
      (Number.isFinite(ptoVta) && ptoVta !== 90 && [1, 2, 3, 6, 7, 8, 11, 12, 13].includes(tipoCbte))
    ) {
      return {
        es_fiscal_arca: true,
        pto_vta: Number.isFinite(ptoVta) ? ptoVta : null,
        tipo_cbte: Number.isFinite(tipoCbte) ? tipoCbte : null,
        tiene_cae: tieneCae
      };
    }

    return {
      es_fiscal_arca: null,
      pto_vta: Number.isFinite(ptoVta) ? ptoVta : null,
      tipo_cbte: Number.isFinite(tipoCbte) ? tipoCbte : null,
      tiene_cae: tieneCae
    };
  }

  const desc = String(descripcion || '');
  if (/\b(CAE:|Factura\s+[ABC]\s+0032|0032-\d)/i.test(desc)) {
    return { es_fiscal_arca: true, pto_vta: 32, tipo_cbte: null, tiene_cae: true };
  }
  if (/\b(X0090|Fac\s+X|Rem\s+X|Interna)/i.test(desc)) {
    return { es_fiscal_arca: false, pto_vta: 90, tipo_cbte: null, tiene_cae: false };
  }
  return { es_fiscal_arca: null, pto_vta: null, tipo_cbte: null, tiene_cae: false };
}

/**
 * Determina el modo de imputación por defecto al registrar un cobro según
 * `salvavidas_modo`, financiación exigible y origen fiscal de las capas abiertas.
 *
 * @param {Object} params
 * @returns {Object} Política determinista por canal (banco, cc, efectivo)
 */
function resolverModoFinanciacionDefault({
  salvavidasModo = 'HEREDAR_LISTA',
  financiacionConIva = 0,
  capasAbiertas = [],
  preferenciaFacturacion = 'PREGUNTAR',
  umbralMinimoFinanciacion = UMBRAL_MINIMO_FACTURACION_FINANCIACION,
  motivoAntiCascada = null
} = {}) {
  const modoNorm = String(salvavidasModo || 'HEREDAR_LISTA').trim().toUpperCase();
  const esActivo = (modoNorm === 'ACTIVO' || modoNorm === 'HABILITADO');
  const finNum = Number(financiacionConIva || 0);
  const umbralMin = Number.isFinite(Number(umbralMinimoFinanciacion))
    ? Number(umbralMinimoFinanciacion)
    : UMBRAL_MINIMO_FACTURACION_FINANCIACION;

  if (!esActivo || finNum <= 0.005 || finNum < umbralMin) {
    const esBajoUmbral = Boolean(esActivo && finNum > 0.005 && finNum < umbralMin);
    const esCierreRem = Boolean(esActivo && finNum <= 0.005 && motivoAntiCascada === 'CIERRE_REMANENTE_POST_DESGLOSE');
    return {
      salvavidas_modo: modoNorm,
      debe_cobrar_financiacion: false,
      destino_fiscal: null,
      modo_banco: 'BONIFICAR',
      modo_cc: 'BONIFICAR',
      modo_efectivo: 'BONIFICAR',
      motivo: esBajoUmbral
        ? (motivoAntiCascada || 'FINANCIACION_BAJO_UMBRAL_MINIMO')
        : (esCierreRem
          ? 'CIERRE_REMANENTE_POST_DESGLOSE'
          : (!esActivo ? 'SALVAVIDAS_NO_ACTIVO' : 'SIN_FINANCIACION_EXIGIBLE')),
      anti_cascada_activa: Boolean(esBajoUmbral || esCierreRem),
      umbral_minimo_financiacion: umbralMin,
      financiacion_omitida_con_iva: esBajoUmbral ? finNum : 0,
      tiene_capas_arca: false,
      todas_capas_internas: false
    };
  }

  const capasConSaldo = (Array.isArray(capasAbiertas) ? capasAbiertas : [])
    .filter(c => Number(c?.monto_pendiente ?? c?.capital_pendiente ?? 0) > 0.005);

  const flags = capasConSaldo.map(c => {
    if (c.es_fiscal_arca === true || c.es_fiscal_arca === false) return c.es_fiscal_arca;
    const desc = String(c.descripcion || c.comprobante_descripcion || '');
    if (/\b(CAE:|Factura\s+[ABC]\s+0032|0032-\d)/i.test(desc)) return true;
    if (/\b(X0090|Fac\s+X|Rem\s+X|Interna)/i.test(desc)) return false;
    return null;
  });

  const tieneCapasArca = flags.some(v => v === true);
  const todasCapasInternas = flags.length > 0 && flags.every(v => v === false);
  const prefNorm = String(preferenciaFacturacion || 'PREGUNTAR').trim().toUpperCase();

  let destinoFiscal = 'INTERNA';
  let motivo = 'PREFERENCIA_CLIENTE_O_INTERNA';
  if (tieneCapasArca) {
    destinoFiscal = 'ARCA';
    motivo = 'DEUDA_CON_COMPROBANTES_ARCA';
  } else if (todasCapasInternas) {
    destinoFiscal = 'INTERNA';
    motivo = 'DEUDA_100_INTERNA';
  } else if (prefNorm === 'ARCA') {
    destinoFiscal = 'ARCA';
    motivo = 'PREFERENCIA_FACTURACION_ARCA';
  }

  return {
    salvavidas_modo: modoNorm,
    debe_cobrar_financiacion: true,
    destino_fiscal: destinoFiscal,
    modo_banco: destinoFiscal === 'ARCA' ? 'DESGLOSAR_ARCA' : 'DESGLOSAR_INTERNA',
    modo_cc: destinoFiscal === 'ARCA' ? 'ARCA' : 'INTERNA',
    modo_efectivo: destinoFiscal === 'ARCA' ? 'APROBACION_ARCA' : 'APROBACION_INTERNA',
    motivo,
    tiene_capas_arca: tieneCapasArca,
    todas_capas_internas: todasCapasInternas
  };
}

/**
 * Resuelve el "Punto Cero" (marca de tiempo inicial real) para un movimiento de débito.
 * Jerarquía determinista:
 *  1. Confirmación de entrega por chofer / QR (entregas_eventos.fecha_entrega)
 *  2. Fecha de entrega real registrada en logística (presupuestos.fecha_entrega_real)
 *  3. Retiro por depósito central (presupuestos.fecha_actualizacion cuando estado_logistico = ENTREGADO_DEPOSITO)
 *  4. Emisión electrónica autorizada con hora (factura_facturas.emitida_en)
 *  5. Fecha de comprobante / movimiento (factura_cuenta_corriente_movimientos.fecha_movimiento)
 * 
 * @param {Object} m - Movimiento de cuenta corriente
 * @param {Object} db - Cliente o pool de PostgreSQL
 * @returns {Promise<Object>} Información de punto cero
 */
async function resolverPuntoCero(m, db = pool) {
  // Ajustes de apertura o movimientos sin comprobante formal
  if (!m.comprobante_id && !m.presupuesto_id) {
    const origenFiscal = clasificarOrigenFiscalCapa(null, m.descripcion);
    return {
      punto_cero: new Date(m.fecha_movimiento),
      tipo_punto_cero: m.es_apertura ? 'APERTURA' : 'FECHA_MOVIMIENTO',
      canal_logistico: 'Administrativo',
      icono: '🔑',
      detalles: m.es_apertura ? 'Saldo Inicial de Cuenta' : 'Ajuste Interno',
      ...origenFiscal
    };
  }

  // 1. Obtener datos de la factura si existe
  let f = null;
  if (m.comprobante_id) {
    const fRes = await db.query(
      `SELECT id, pto_vta, cbte_nro, tipo_cbte, fecha_emision, emitida_en, presupuesto_id, factura_asociada_id,
              cae, estado, requiere_afip, serie_interna
       FROM public.factura_facturas 
       WHERE id = $1`,
      [m.comprobante_id]
    );
    if (fRes.rows.length > 0) f = fRes.rows[0];
  }
  const origenFiscal = clasificarOrigenFiscalCapa(f, m.descripcion);

  const presupuestoId = m.presupuesto_id || (f ? f.presupuesto_id : null);
  let p = null;
  let ee = null;

  // 2. Buscar datos en presupuestos y eventos logísticos
  if (presupuestoId) {
    const pRes = await db.query(
      `SELECT id, punto_entrega, estado_logistico, fecha_entrega_real, fecha_actualizacion, secuencia 
       FROM public.presupuestos 
       WHERE id = $1`,
      [presupuestoId]
    );
    if (pRes.rows.length > 0) p = pRes.rows[0];

    const eeRes = await db.query(
      `SELECT fecha_entrega, tipo_evento, receptor_nombre, dni_receptor, receptor_vinculo 
       FROM public.entregas_eventos 
       WHERE id_presupuesto = $1 
       ORDER BY id DESC LIMIT 1`,
      [presupuestoId]
    );
    if (eeRes.rows.length > 0) ee = eeRes.rows[0];
  } else if (m.comprobante_id) {
    // Si la factura no tenía presupuesto_id explícito, buscar presupuesto por factura_id
    const pRes = await db.query(
      `SELECT id, punto_entrega, estado_logistico, fecha_entrega_real, fecha_actualizacion, secuencia 
       FROM public.presupuestos 
       WHERE factura_id = $1 LIMIT 1`,
      [m.comprobante_id]
    );
    if (pRes.rows.length > 0) {
      p = pRes.rows[0];
      const eeRes = await db.query(
        `SELECT fecha_entrega, tipo_evento, canal_entrega, receptor_nombre, dni_receptor, receptor_vinculo 
         FROM public.entregas_eventos 
         WHERE id_presupuesto = $1 
         ORDER BY id DESC LIMIT 1`,
        [p.id]
      );
      if (eeRes.rows.length > 0) ee = eeRes.rows[0];
    }
  }

  // 3. Evaluar jerarquía determinista de Punto Cero
  if (ee && ee.fecha_entrega) {
    const esRetiroDep = ee.tipo_evento === 'RETIRO_DEPOSITO' || ee.canal_entrega === 'DEPOSITO' || p?.estado_logistico === 'ENTREGADO_DEPOSITO';
    if (esRetiroDep) {
      const receptor = ee.receptor_nombre ? `${ee.receptor_nombre}${ee.receptor_vinculo ? ` (${ee.receptor_vinculo})` : ''}` : '';
      return {
        punto_cero: new Date(ee.fecha_entrega),
        tipo_punto_cero: 'RETIRO_DEPOSITO',
        canal_logistico: 'Retiro por Depósito',
        icono: '🏬',
        detalles: receptor ? `Retirado en depósito (${receptor})` : 'Retirado en depósito central',
        ...origenFiscal
      };
    }
    const receptor = ee.receptor_nombre ? `${ee.receptor_nombre}${ee.receptor_vinculo ? ` (${ee.receptor_vinculo})` : ''}` : 'Chofer QR';
    return {
      punto_cero: new Date(ee.fecha_entrega),
      tipo_punto_cero: 'REPARTO_CONFIRMADO',
      canal_logistico: 'Reparto a Domicilio',
      icono: '🚚',
      detalles: `Entregado en destino (${receptor})`,
      ...origenFiscal
    };
  }

  if (p && p.fecha_entrega_real) {
    const esDeposito = p.estado_logistico === 'ENTREGADO_DEPOSITO' || p.secuencia === 'Retira_Deposito';
    return {
      punto_cero: new Date(p.fecha_entrega_real),
      tipo_punto_cero: esDeposito ? 'RETIRO_DEPOSITO' : 'REPARTO_REAL',
      canal_logistico: esDeposito ? 'Retiro por Depósito' : 'Reparto Logístico',
      icono: esDeposito ? '🏬' : '🚚',
      detalles: esDeposito ? 'Retirado por Depósito Central' : `Entregado (${p.punto_entrega || 'S/D'})`,
      ...origenFiscal
    };
  }

  if (p && (p.estado_logistico === 'ENTREGADO_DEPOSITO' || p.secuencia === 'Retira_Deposito') && p.fecha_actualizacion) {
    return {
      punto_cero: new Date(p.fecha_actualizacion),
      tipo_punto_cero: 'RETIRO_DEPOSITO',
      canal_logistico: 'Retiro por Depósito',
      icono: '🏬',
      detalles: 'Retirado por Depósito Central',
      ...origenFiscal
    };
  }

  if (f && f.emitida_en) {
    return {
      punto_cero: new Date(f.emitida_en),
      tipo_punto_cero: 'EMISION_ELECTRONICA',
      canal_logistico: 'Facturación ARCA',
      icono: '🧾',
      detalles: 'Autorización electrónica de comprobante',
      ...origenFiscal
    };
  }

  return {
    punto_cero: new Date(m.fecha_movimiento),
    tipo_punto_cero: 'FECHA_COMPROBANTE',
    canal_logistico: 'Comprobante Administrativo',
    icono: '📅',
    detalles: 'Fecha administrativa del comprobante',
    ...origenFiscal
  };
}

/**
 * Resuelve de forma ligera los parámetros de financiación aplicables a un cliente para el motor FIFO
 */
async function obtenerReglasFinanciacionFIFO(codigoBunkerCliente, db = pool) {
  let cfg = {
    dias_ventana_estandar: 7,
    dias_gracia_natural: 3,
    dias_ventana_cortesia: 7,
    cupo_cortesias_anual: 3,
    tasa_servicio_financiero: 3.0,
    iva_porcentaje: 21.0,
    umbral_minimo_facturacion_financiacion: UMBRAL_MINIMO_FACTURACION_FINANCIACION,
    ventana_cierre_remanente_dias: VENTANA_CIERRE_REMANENTE_DIAS,
    fecha_vigencia_comodines: FECHA_VIGENCIA_COMODINES_DEFAULT
  };
  try {
    const resCfg = await db.query(
      `SELECT *
       FROM public.bunker_financiacion_config
       WHERE activo = TRUE ORDER BY id ASC LIMIT 1`
    );
    if (resCfg.rows.length > 0) {
      const r = resCfg.rows[0];
      cfg.dias_ventana_estandar = parseInt(r.dias_ventana_estandar) || 7;
      cfg.dias_gracia_natural = parseInt(r.dias_gracia_estandar) || 3;
      cfg.dias_ventana_cortesia = parseInt(r.dias_ventana_cortesia) || 7;
      cfg.cupo_cortesias_anual = parseInt(r.cupo_cortesias_anual) || 3;
      cfg.tasa_servicio_financiero = parseFloat(r.tasa_servicio_financiero || r.tasa_efectiva_mensual_base) || 3.0;
      if (r.umbral_minimo_facturacion_financiacion !== undefined && r.umbral_minimo_facturacion_financiacion !== null && !isNaN(parseFloat(r.umbral_minimo_facturacion_financiacion))) {
        cfg.umbral_minimo_facturacion_financiacion = parseFloat(r.umbral_minimo_facturacion_financiacion);
      }
      if (r.ventana_cierre_remanente_dias !== undefined && r.ventana_cierre_remanente_dias !== null && !isNaN(parseInt(r.ventana_cierre_remanente_dias, 10))) {
        cfg.ventana_cierre_remanente_dias = parseInt(r.ventana_cierre_remanente_dias, 10);
      }
      if (r.fecha_vigencia_comodines !== undefined && r.fecha_vigencia_comodines !== null) {
        cfg.fecha_vigencia_comodines = normalizarFechaVigenciaYmd(r.fecha_vigencia_comodines);
      }
    }

    let resCli;
    try {
      resCli = await db.query(
        `SELECT c.salvavidas_modo, c.preferencia_facturacion, c.salvavidas_tasa_tem, c.salvavidas_dias_estandar,
                c.salvavidas_dias_cortesia, c.salvavidas_dias_gracia,
                COALESCE(c.salvavidas_cupo_cortesias_anual, $2) as cupo_cortesias_anual,
                c.salvavidas_cortesias_override_valor,
                c.salvavidas_cortesias_override_anio,
                lp.salvavidas_habilitado as lista_salvavidas_habilitado,
                lp.salvavidas_tasa_tem as lista_salvavidas_tasa_tem,
                lp.salvavidas_dias_estandar as lista_salvavidas_dias_estandar,
                lp.salvavidas_dias_cortesia as lista_salvavidas_dias_cortesia
         FROM public.bunker_clientes c
         LEFT JOIN public.bunker_cliente_listas_precios clp ON clp.bunker_cliente_id = c.id
         LEFT JOIN public.bunker_listas_precios lp ON lp.id = clp.bunker_lista_precio_id
         WHERE c.codigo_bunker_cliente = $1
         LIMIT 1`,
        [codigoBunkerCliente, cfg.cupo_cortesias_anual]
      );
    } catch (_errCol) {
      resCli = await db.query(
        `SELECT c.salvavidas_modo, c.preferencia_facturacion, c.salvavidas_tasa_tem, c.salvavidas_dias_estandar,
                c.salvavidas_dias_cortesia, c.salvavidas_dias_gracia,
                COALESCE(c.salvavidas_cupo_cortesias_anual, $2) as cupo_cortesias_anual,
                lp.salvavidas_habilitado as lista_salvavidas_habilitado,
                lp.salvavidas_tasa_tem as lista_salvavidas_tasa_tem,
                lp.salvavidas_dias_estandar as lista_salvavidas_dias_estandar,
                lp.salvavidas_dias_cortesia as lista_salvavidas_dias_cortesia
         FROM public.bunker_clientes c
         LEFT JOIN public.bunker_cliente_listas_precios clp ON clp.bunker_cliente_id = c.id
         LEFT JOIN public.bunker_listas_precios lp ON lp.id = clp.bunker_lista_precio_id
         WHERE c.codigo_bunker_cliente = $1
         LIMIT 1`,
        [codigoBunkerCliente, cfg.cupo_cortesias_anual]
      );
    }

    if (resCli.rows.length > 0) {
      const c = resCli.rows[0];
      const salvavidasModo = c.salvavidas_modo || 'HEREDAR_LISTA';
      const preferenciaFacturacion = c.preferencia_facturacion || 'PREGUNTAR';
      const overrideVal = (c.salvavidas_cortesias_override_valor !== undefined && c.salvavidas_cortesias_override_valor !== null)
        ? parseInt(c.salvavidas_cortesias_override_valor, 10)
        : null;
      const overrideAnio = (c.salvavidas_cortesias_override_anio !== undefined && c.salvavidas_cortesias_override_anio !== null)
        ? parseInt(c.salvavidas_cortesias_override_anio, 10)
        : null;
      if (c.salvavidas_modo === 'EXCLUIDO' || (c.salvavidas_modo === 'HEREDAR_LISTA' && c.lista_salvavidas_habilitado === false)) {
        return {
          habilitado: false,
          salvavidas_modo: salvavidasModo,
          preferencia_facturacion: preferenciaFacturacion,
          dias_ventana_estandar: cfg.dias_ventana_estandar,
          dias_gracia_natural: cfg.dias_gracia_natural,
          dias_tope_sin_comodin: cfg.dias_ventana_estandar + cfg.dias_gracia_natural,
          dias_total_cortesia: cfg.dias_ventana_estandar + cfg.dias_ventana_cortesia,
          cupo_cortesias_anual: parseInt(c.cupo_cortesias_anual) || 3,
          cortesias_override_valor: overrideVal,
          cortesias_override_anio: overrideAnio,
          fecha_vigencia_comodines: cfg.fecha_vigencia_comodines,
          tasa_servicio_financiero: 0,
          tasa_diaria: 0,
          iva_porcentaje: 21.0,
          umbral_minimo_facturacion_financiacion: cfg.umbral_minimo_facturacion_financiacion,
          ventana_cierre_remanente_dias: cfg.ventana_cierre_remanente_dias
        };
      }
      const vEst = (c.salvavidas_dias_estandar !== null && !isNaN(parseInt(c.salvavidas_dias_estandar)))
        ? parseInt(c.salvavidas_dias_estandar)
        : ((c.lista_salvavidas_dias_estandar !== null && !isNaN(parseInt(c.lista_salvavidas_dias_estandar)))
          ? parseInt(c.lista_salvavidas_dias_estandar)
          : cfg.dias_ventana_estandar);
      const vGracia = (c.salvavidas_dias_gracia !== null && !isNaN(parseInt(c.salvavidas_dias_gracia)))
        ? parseInt(c.salvavidas_dias_gracia)
        : cfg.dias_gracia_natural;
      const vCort = (c.salvavidas_dias_cortesia !== null && !isNaN(parseInt(c.salvavidas_dias_cortesia)))
        ? parseInt(c.salvavidas_dias_cortesia)
        : ((c.lista_salvavidas_dias_cortesia !== null && !isNaN(parseInt(c.lista_salvavidas_dias_cortesia)))
          ? parseInt(c.lista_salvavidas_dias_cortesia)
          : cfg.dias_ventana_cortesia);
      const tasa = (c.salvavidas_tasa_tem !== null && !isNaN(parseFloat(c.salvavidas_tasa_tem)))
        ? parseFloat(c.salvavidas_tasa_tem)
        : ((c.lista_salvavidas_tasa_tem !== null && !isNaN(parseFloat(c.lista_salvavidas_tasa_tem)))
          ? parseFloat(c.lista_salvavidas_tasa_tem)
          : cfg.tasa_servicio_financiero);

      return {
        habilitado: true,
        salvavidas_modo: salvavidasModo,
        preferencia_facturacion: preferenciaFacturacion,
        dias_ventana_estandar: vEst,
        dias_gracia_natural: vGracia,
        dias_tope_sin_comodin: vEst + vGracia,
        dias_total_cortesia: vEst + vCort,
        cupo_cortesias_anual: parseInt(c.cupo_cortesias_anual) || 3,
        cortesias_override_valor: overrideVal,
        cortesias_override_anio: overrideAnio,
        fecha_vigencia_comodines: cfg.fecha_vigencia_comodines,
        tasa_servicio_financiero: tasa,
        tasa_diaria: parseFloat((tasa / 30 / 100).toFixed(6)),
        iva_porcentaje: 21.0,
        umbral_minimo_facturacion_financiacion: cfg.umbral_minimo_facturacion_financiacion,
        ventana_cierre_remanente_dias: cfg.ventana_cierre_remanente_dias
      };
    }
  } catch (err) {
    console.warn('⚠️ [COMPOSICION-SALDO] Fallback de reglas financiación FIFO:', err.message);
  }
  return {
    habilitado: true,
    salvavidas_modo: 'HEREDAR_LISTA',
    preferencia_facturacion: 'PREGUNTAR',
    dias_ventana_estandar: cfg.dias_ventana_estandar,
    dias_gracia_natural: cfg.dias_gracia_natural,
    dias_tope_sin_comodin: cfg.dias_ventana_estandar + cfg.dias_gracia_natural,
    dias_total_cortesia: cfg.dias_ventana_estandar + cfg.dias_ventana_cortesia,
    cupo_cortesias_anual: cfg.cupo_cortesias_anual,
    cortesias_override_valor: null,
    cortesias_override_anio: null,
    fecha_vigencia_comodines: cfg.fecha_vigencia_comodines,
    tasa_servicio_financiero: cfg.tasa_servicio_financiero,
    tasa_diaria: parseFloat((cfg.tasa_servicio_financiero / 30 / 100).toFixed(6)),
    iva_porcentaje: 21.0,
    umbral_minimo_facturacion_financiacion: cfg.umbral_minimo_facturacion_financiacion,
    ventana_cierre_remanente_dias: cfg.ventana_cierre_remanente_dias
  };
}

/**
 * Calcula la composición de saldo y el envejecimiento de deuda mediante FIFO determinista
 * con Imputación Proporcional de Capital + Financiación (con IVA) cuando un pago se aplica
 * a comprobantes que han superado el período de cortesía/comodín (Etapa 4: Día 15+).
 * 
 * @param {number} cuentaId - ID de la cuenta corriente
 * @param {Object} db - Cliente o pool de PostgreSQL (opcional)
 * @returns {Promise<Object>} Composición completa de deuda, capas, pagos imputados y métricas comerciales
 */
async function calcularComposicionSaldo(cuentaId, db = pool, opciones = {}) {
  const esCortePersonalizado = Boolean(opciones && opciones.fechaCorte);
  const fechaRef = esCortePersonalizado ? normalizarFechaCorteAR(opciones.fechaCorte) : new Date();
  const anioRef = anioCalendarioAR(fechaRef);

  // 1. Obtener la cuenta corriente
  const ccRes = await db.query(
    `SELECT cc.*, bc.cliente_nombre, bc.lomas_soft_id, bc.whatsapp_facturas
     FROM public.factura_cuentas_corrientes cc 
     LEFT JOIN public.bunker_clientes bc ON bc.codigo_bunker_cliente = cc.codigo_bunker_cliente 
     WHERE cc.id = $1`,
    [cuentaId]
  );

  if (ccRes.rows.length === 0) return null;
  const cc = ccRes.rows[0];
  const saldoContableTabla = parseFloat(cc.saldo) || 0;
  const reglasFin = await obtenerReglasFinanciacionFIFO(cc.codigo_bunker_cliente, db);

  // 2. Obtener movimientos cronológicos únicos (incluyendo metadatos)
  const movsRes = await db.query(
    `SELECT id, cuenta_corriente_id, tipo_movimiento, monto, saldo_resultante, 
            tipo_comprobante, comprobante_id, presupuesto_id, descripcion, fecha_movimiento, creado_en, metadatos
     FROM public.factura_cuenta_corriente_movimientos
     WHERE cuenta_corriente_id = $1
     ORDER BY fecha_movimiento ASC, id ASC`,
    [cuentaId]
  );

  let movs = movsRes.rows;

  // 3. Inyectar fila virtual para Saldo de Apertura si existe y es distinta de cero
  const saldoApertura = parseFloat(cc.saldo_apertura) || 0;
  if (saldoApertura !== 0) {
    let fechaApertura = cc.creada_en ? new Date(cc.creada_en) : new Date();
    if (movs.length > 0) {
      const minFecha = new Date(movs[0].fecha_movimiento);
      if (minFecha <= fechaApertura) {
        fechaApertura = new Date(minFecha.getTime() - 1000);
      }
    }
    movs.unshift({
      id: `apertura-${cuentaId}`,
      tipo_movimiento: saldoApertura > 0 ? 'DEBITO' : 'CREDITO',
      monto: Math.abs(saldoApertura),
      saldo_resultante: saldoApertura,
      tipo_comprobante: 'AJUSTE_APERTURA',
      comprobante_id: null,
      presupuesto_id: null,
      descripcion: 'Saldo Inicial / Apertura de Cuenta',
      fecha_movimiento: fechaApertura,
      creado_en: fechaApertura,
      es_apertura: true,
      metadatos: null
    });
  }

  const sumarDiasIso = (d, dias) => {
    const dt = new Date(d instanceof Date ? d.getTime() : new Date(d).getTime());
    dt.setTime(dt.getTime() + dias * 24 * 60 * 60 * 1000);
    return dt.toISOString();
  };

  // Pre-escanear débitos que corresponden a facturas de financiación emitidas por pagos parciales
  const cargosFinanciacionPorPago = {};
  for (const m of movs) {
    if (m.tipo_movimiento === 'DEBITO' && m.metadatos) {
      const meta = typeof m.metadatos === 'string' ? JSON.parse(m.metadatos) : m.metadatos;
      if (meta && meta.es_cargo_financiacion && (meta.pago_origen_id || meta.codigo_sobre)) {
        const infoCargo = {
          mov_id: m.id,
          comprobante_id: m.comprobante_id,
          tipo_comprobante: m.tipo_comprobante,
          monto: parseFloat(m.monto) || 0,
          descripcion: m.descripcion,
          modo_facturacion: meta.modo_facturacion || 'INTERNA',
          fecha_movimiento: m.fecha_movimiento
        };
        if (meta.pago_origen_id) {
          cargosFinanciacionPorPago[String(meta.pago_origen_id)] = infoCargo;
        }
        if (meta.codigo_sobre) {
          cargosFinanciacionPorPago[`sobre:${meta.codigo_sobre}`] = infoCargo;
        }
      }
    }
  }

  // Pre-resolver Notas de Crédito (Fecha Valor Retiro + factura asociada) y ordenar financieramente
  const debitosPorComprobanteId = new Map();
  for (const m of movs) {
    if (m.tipo_movimiento === 'DEBITO' && m.comprobante_id) {
      debitosPorComprobanteId.set(String(m.comprobante_id), m);
    }
  }
  for (const m of movs) {
    if (m.es_apertura) {
      m._ordenFinancieroMs = Number.NEGATIVE_INFINITY;
      continue;
    }
    const baseMs = new Date(m.fecha_movimiento || m.creado_en).getTime();
    m._ordenFinancieroMs = Number.isFinite(baseMs) ? baseMs : 0;
    if (m.tipo_movimiento === 'CREDITO' && m.tipo_comprobante === 'NOTA_CREDITO') {
      try {
        const infoFechaValor = await resolverFechaValorRetiroNotaCredito(db, {
          facturaId: m.comprobante_id,
          presupuestoId: m.presupuesto_id,
          fechaEmisionFallback: m.fecha_movimiento,
          metadatosExistentes: m.metadatos
        });
        m._infoFechaValorRetiro = infoFechaValor;
        m._facturaAsociadaId = infoFechaValor.factura_asociada_id || null;
        if (infoFechaValor.fecha_valor_retiro) {
          let tsEf = infoFechaValor.fecha_valor_retiro.getTime();
          if (m._facturaAsociadaId && debitosPorComprobanteId.has(String(m._facturaAsociadaId))) {
            const movAsoc = debitosPorComprobanteId.get(String(m._facturaAsociadaId));
            const tsAsoc = new Date(movAsoc.fecha_movimiento || movAsoc.creado_en).getTime();
            if (Number.isFinite(tsAsoc) && tsEf <= tsAsoc) {
              tsEf = tsAsoc + 1;
            }
          }
          m._ordenFinancieroMs = tsEf;
        }
      } catch (errNcFv) {
        console.warn('⚠️ [COMPOSICION-SALDO] Advertencia resolviendo fecha_valor_retiro NC:', errNcFv.message);
      }
    }
  }
  movs.sort((a, b) => {
    if (a.es_apertura && !b.es_apertura) return -1;
    if (!a.es_apertura && b.es_apertura) return 1;
    const diff = (a._ordenFinancieroMs || 0) - (b._ordenFinancieroMs || 0);
    if (diff !== 0) return diff;
    return (Number(a.id) || 0) - (Number(b.id) || 0);
  });

  // --- MOTOR FIFO DETERMINISTA CON IMPUTACIÓN PROPORCIONAL CAPITAL + FINANCIACIÓN ---
  const debitosAbiertos = [];
  const pagosConFinanciacion = [];
  const pagosConFinanciacionBonificada = [];
  const imputacionesPorMovimiento = {};
  const comodinesUsadosPorAnio = {};
  let creditoAcumuladoRemanente = 0;
  let ultimaFechaCredito = null;

  const diasEst = reglasFin.dias_ventana_estandar || 7;
  const diasTopeSinComodin = reglasFin.dias_tope_sin_comodin || 10;
  const diasTopeComodin = reglasFin.dias_total_cortesia || 14;
  const cupoCortesiasAnual = reglasFin.cupo_cortesias_anual ?? 3;
  const fechaVigenciaComodines = normalizarFechaVigenciaYmd(reglasFin.fecha_vigencia_comodines);
  const fechaVigenciaMs = aFechaCalendarioAR(`${fechaVigenciaComodines}T12:00:00-03:00`);

  for (const m of movs) {
    const monto = parseFloat(m.monto) || 0;
    const meta = m.metadatos ? (typeof m.metadatos === 'string' ? JSON.parse(m.metadatos) : m.metadatos) : {};

    if (m.tipo_movimiento === 'DEBITO') {
      // Si es el comprobante (Interno, En Aprobación o ARCA) de la financiación ya cobrada dentro de un pago,
      // no se apila como nueva factura de mercadería (ya fue cancelado por el propio pago origen).
      if (meta && meta.es_cargo_financiacion && (meta.pago_origen_id || meta.codigo_sobre)) {
        continue;
      }

      const puntoCeroInfo = await resolverPuntoCero(m, db);
      let debitoPendiente = monto;
      let capitalPagado = 0;
      let fechaCancelacion = null;

      // Si existía crédito acumulado previo sin asignar, absorberlo
      if (creditoAcumuladoRemanente > 0.005) {
        const absorb = Math.min(creditoAcumuladoRemanente, debitoPendiente);
        debitoPendiente = Math.round((debitoPendiente - absorb) * 100) / 100;
        capitalPagado = Math.round((capitalPagado + absorb) * 100) / 100;
        creditoAcumuladoRemanente = Math.round((creditoAcumuladoRemanente - absorb) * 100) / 100;
        if (debitoPendiente <= 0.005) {
          debitoPendiente = 0;
          fechaCancelacion = ultimaFechaCredito || new Date(m.fecha_movimiento);
        }
      }

      debitosAbiertos.push({
        mov_id: m.id,
        tipo_comprobante: m.tipo_comprobante,
        descripcion: m.descripcion,
        monto_original: monto,
        monto_pendiente: debitoPendiente,
        capital_pagado: capitalPagado,
        financiacion_pagada_neta: 0,
        financiacion_pagada_iva: 0,
        financiacion_pagada_con_iva: 0,
        pagos_aplicados: [],
        punto_cero: puntoCeroInfo.punto_cero,
        tipo_punto_cero: puntoCeroInfo.tipo_punto_cero,
        canal_logistico: puntoCeroInfo.canal_logistico,
        icono: puntoCeroInfo.icono,
        detalles_punto_cero: puntoCeroInfo.detalles,
        es_fiscal_arca: puntoCeroInfo.es_fiscal_arca ?? null,
        pto_vta: puntoCeroInfo.pto_vta ?? null,
        tipo_cbte: puntoCeroInfo.tipo_cbte ?? null,
        tiene_cae: Boolean(puntoCeroInfo.tiene_cae),
        comprobante_id: m.comprobante_id,
        fecha_cancelacion: fechaCancelacion,
        fecha_ultimo_desglose_financiacion: null,
        uso_comodin_efectivo: false,
        numero_comodin_anio: null
      });

    } else if (m.tipo_movimiento === 'CREDITO') {
      let creditoRestante = monto;
      const esNotaCredito = (m.tipo_comprobante === 'NOTA_CREDITO');
      const fechaFiscalMov = new Date(m.fecha_movimiento || m.creado_en);
      const fechaCred = (esNotaCredito && m._infoFechaValorRetiro?.fecha_valor_retiro)
        ? m._infoFechaValorRetiro.fecha_valor_retiro
        : fechaFiscalMov;
      ultimaFechaCredito = fechaCred;

      // CASO ESPECIAL 1: Movimiento de crédito separado que cancela específicamente el Interés de Financiación
      if (meta && meta.es_pago_financiacion) {
        const cargoFacturado = cargosFinanciacionPorPago[String(m.id)]
          || (meta.pago_capital_mov_id ? cargosFinanciacionPorPago[String(meta.pago_capital_mov_id)] : null)
          || (meta.codigo_sobre ? cargosFinanciacionPorPago[`sobre:${meta.codigo_sobre}`] : null)
          || null;
        const desgloseInteres = {
          pago_mov_id: m.id,
          pago_descripcion: m.descripcion,
          tipo_comprobante: m.tipo_comprobante,
          codigo_sobre: meta.codigo_sobre || null,
          fecha_pago: fechaCred.toISOString(),
          es_pago_financiacion: true,
          es_desglose_separado_en_cc: true,
          pago_capital_mov_id: meta.pago_capital_mov_id || null,
          pago_interes_mov_id: m.id,
          monto_pago_total: Math.round((parseFloat(meta.monto_total_sobre) || monto) * 100) / 100,
          capital_cancelado_total: Math.round((parseFloat(meta.capital_cancelado_sobre) || 0) * 100) / 100,
          financiacion_neta_cancelada: Math.round((parseFloat(meta.financiacion_neta_sobre) || 0) * 100) / 100,
          financiacion_iva_cancelada: Math.round((parseFloat(meta.financiacion_iva_sobre) || 0) * 100) / 100,
          financiacion_con_iva_cancelada: Math.round((parseFloat(meta.financiacion_con_iva_sobre) || monto) * 100) / 100,
          tiene_financiacion_imputada: true,
          financiacion_facturada: Boolean(cargoFacturado || meta.financiacion_facturada_id),
          factura_financiacion_id: cargoFacturado?.comprobante_id || meta.financiacion_facturada_id || null,
          factura_financiacion_mov_id: cargoFacturado?.mov_id || meta.financiacion_facturada_mov_id || null,
          factura_financiacion_descripcion: cargoFacturado?.descripcion || meta.financiacion_facturada_nro || null,
          modo_facturacion: cargoFacturado?.modo_facturacion || meta.financiacion_facturada_modo || 'INTERNA',
          detalles_comprobantes: Array.isArray(meta.detalles_comprobantes) ? meta.detalles_comprobantes : []
        };
        imputacionesPorMovimiento[String(m.id)] = desgloseInteres;
        continue;
      }

      // CASO ESPECIAL 2: Movimiento de crédito separado que cancela exclusivamente Capital ya facturado
      if (meta && meta.es_pago_capital_separado) {
        const finNetaSobre = Math.round((parseFloat(meta.financiacion_neta_sobre) || 0) * 100) / 100;
        const finIvaSobre = Math.round((parseFloat(meta.financiacion_iva_sobre) || 0) * 100) / 100;
        const finConIvaSobre = Math.round((parseFloat(meta.financiacion_con_iva_sobre) || 0) * 100) / 100;
        const montoTotalSobre = Math.round((parseFloat(meta.monto_total_sobre) || (monto + finConIvaSobre)) * 100) / 100;
        const detallesGuardados = Array.isArray(meta.detalles_comprobantes) ? meta.detalles_comprobantes : [];

        const desgloseCapitalSeparado = {
          pago_mov_id: m.id,
          pago_descripcion: m.descripcion,
          tipo_comprobante: m.tipo_comprobante,
          codigo_sobre: meta.codigo_sobre || null,
          fecha_pago: fechaCred.toISOString(),
          es_pago_capital_separado: true,
          es_desglose_separado_en_cc: true,
          pago_capital_mov_id: m.id,
          pago_interes_mov_id: meta.pago_interes_mov_id || null,
          monto_pago_total: montoTotalSobre,
          capital_cancelado_total: 0,
          financiacion_neta_cancelada: finNetaSobre,
          financiacion_iva_cancelada: finIvaSobre,
          financiacion_con_iva_cancelada: finConIvaSobre,
          tiene_financiacion_imputada: finConIvaSobre > 0,
          detalles_comprobantes: []
        };

        let finAsignadaPrimeraCapa = false;
        for (const d of debitosAbiertos) {
          if (creditoRestante <= 0.005) break;
          if (d.monto_pendiente <= 0.005) continue;

          const diasAlPago = Math.max(0, Math.round((aFechaCalendarioAR(fechaCred) - aFechaCalendarioAR(d.punto_cero)) / (1000 * 60 * 60 * 24)));
          const aplicar = Math.min(d.monto_pendiente, creditoRestante);
          d.monto_pendiente = Math.round((d.monto_pendiente - aplicar) * 100) / 100;
          d.capital_pagado = Math.round(((d.capital_pagado || 0) + aplicar) * 100) / 100;
          creditoRestante = Math.round((creditoRestante - aplicar) * 100) / 100;
          desgloseCapitalSeparado.capital_cancelado_total = Math.round((desgloseCapitalSeparado.capital_cancelado_total + aplicar) * 100) / 100;

          if (d.monto_pendiente <= 0.005) {
            d.monto_pendiente = 0;
            d.fecha_cancelacion = fechaCred;
          }

          const detGuardado = detallesGuardados.find(x => String(x.debito_mov_id) === String(d.mov_id) || (d.comprobante_id && String(x.comprobante_id) === String(d.comprobante_id)));
          const fNet = detGuardado ? (parseFloat(detGuardado.financiacion_neta_cancelada) || 0) : (!finAsignadaPrimeraCapa ? finNetaSobre : 0);
          const fIva = detGuardado ? (parseFloat(detGuardado.financiacion_iva_cancelada) || 0) : (!finAsignadaPrimeraCapa ? finIvaSobre : 0);
          const fConIva = detGuardado ? (parseFloat(detGuardado.financiacion_con_iva_cancelada) || 0) : (!finAsignadaPrimeraCapa ? finConIvaSobre : 0);
          finAsignadaPrimeraCapa = true;

          d.financiacion_pagada_neta = Math.round(((d.financiacion_pagada_neta || 0) + fNet) * 100) / 100;
          d.financiacion_pagada_iva = Math.round(((d.financiacion_pagada_iva || 0) + fIva) * 100) / 100;
          d.financiacion_pagada_con_iva = Math.round(((d.financiacion_pagada_con_iva || 0) + fConIva) * 100) / 100;
          if (fConIva > 0.005) {
            d.fecha_ultimo_desglose_financiacion = fechaCred;
          }

          const detItem = {
            debito_mov_id: d.mov_id,
            comprobante_id: d.comprobante_id,
            comprobante_descripcion: d.descripcion,
            dias_al_pago: detGuardado?.dias_al_pago || diasAlPago,
            tasa_tem: detGuardado?.tasa_tem || reglasFin.tasa_servicio_financiero,
            tasa_neta_pct: detGuardado?.tasa_neta_pct || Math.round((reglasFin.tasa_diaria * Math.max(1, diasAlPago)) * 10000) / 100,
            con_financiacion: fConIva > 0,
            monto_total_aplicado: Math.round((aplicar + fConIva) * 100) / 100,
            capital_cancelado: Math.round(aplicar * 100) / 100,
            financiacion_neta_cancelada: fNet,
            financiacion_iva_cancelada: fIva,
            financiacion_con_iva_cancelada: fConIva,
            capital_remanente_comprobante: d.monto_pendiente
          };
          d.pagos_aplicados.push({ ...detItem, pago_mov_id: m.id, fecha_pago: fechaCred.toISOString(), codigo_sobre: meta?.codigo_sobre || null });
          desgloseCapitalSeparado.detalles_comprobantes.push(detItem);
        }

        if (creditoRestante > 0.005) {
          creditoAcumuladoRemanente = Math.round((creditoAcumuladoRemanente + creditoRestante) * 100) / 100;
        }

        const cargoFacturado = cargosFinanciacionPorPago[String(m.id)]
          || (meta.pago_interes_mov_id ? cargosFinanciacionPorPago[String(meta.pago_interes_mov_id)] : null)
          || (meta.codigo_sobre ? cargosFinanciacionPorPago[`sobre:${meta.codigo_sobre}`] : null)
          || null;
        desgloseCapitalSeparado.financiacion_facturada = Boolean(cargoFacturado || meta?.financiacion_facturada_id);
        desgloseCapitalSeparado.factura_financiacion_id = cargoFacturado?.comprobante_id || meta?.financiacion_facturada_id || null;
        desgloseCapitalSeparado.factura_financiacion_mov_id = cargoFacturado?.mov_id || meta?.financiacion_facturada_mov_id || null;
        desgloseCapitalSeparado.factura_financiacion_descripcion = cargoFacturado?.descripcion || meta?.financiacion_facturada_nro || null;
        desgloseCapitalSeparado.modo_facturacion = cargoFacturado?.modo_facturacion || meta?.financiacion_facturada_modo || (desgloseCapitalSeparado.financiacion_facturada ? 'INTERNA' : 'PENDIENTE');

        imputacionesPorMovimiento[String(m.id)] = desgloseCapitalSeparado;
        if (meta.pago_interes_mov_id && imputacionesPorMovimiento[String(meta.pago_interes_mov_id)]) {
          imputacionesPorMovimiento[String(meta.pago_interes_mov_id)].detalles_comprobantes = desgloseCapitalSeparado.detalles_comprobantes;
          imputacionesPorMovimiento[String(meta.pago_interes_mov_id)].financiacion_facturada = desgloseCapitalSeparado.financiacion_facturada;
          imputacionesPorMovimiento[String(meta.pago_interes_mov_id)].factura_financiacion_id = desgloseCapitalSeparado.factura_financiacion_id;
          imputacionesPorMovimiento[String(meta.pago_interes_mov_id)].factura_financiacion_mov_id = desgloseCapitalSeparado.factura_financiacion_mov_id;
          imputacionesPorMovimiento[String(meta.pago_interes_mov_id)].factura_financiacion_descripcion = desgloseCapitalSeparado.factura_financiacion_descripcion;
          imputacionesPorMovimiento[String(meta.pago_interes_mov_id)].modo_facturacion = desgloseCapitalSeparado.modo_facturacion;
        }
        if (desgloseCapitalSeparado.tiene_financiacion_imputada) {
          pagosConFinanciacion.push(desgloseCapitalSeparado);
        }
        continue;
      }

      const esNotaCreditoOAjuste = ['NOTA_CREDITO', 'AJUSTE_REDONDEO', 'AJUSTE_AUTOMATICO', 'AJUSTE_MANUAL', 'AJUSTE_APERTURA'].includes(m.tipo_comprobante);

      // A) Si es Nota de Crédito con factura asociada directa, imputar prioritariamente a esa factura (100% capital)
      let facturaAsociadaId = esNotaCredito ? (m._facturaAsociadaId || null) : null;
      if (m.comprobante_id && !esNotaCredito) {
        const ncRes = await db.query(
          `SELECT factura_asociada_id FROM public.factura_facturas WHERE id = $1`,
          [m.comprobante_id]
        );
        if (ncRes.rows.length > 0) facturaAsociadaId = ncRes.rows[0].factura_asociada_id;
      }

      const tieneCargoFinanciacionExplicito = Boolean(
        cargosFinanciacionPorPago[String(m.id)] ||
        meta?.financiacion_facturada_id ||
        meta?.imputar_con_financiacion === true
      );

      const desgloseEstePago = {
        pago_mov_id: m.id,
        pago_descripcion: m.descripcion,
        tipo_comprobante: m.tipo_comprobante,
        codigo_sobre: meta?.codigo_sobre || null,
        fecha_pago: fechaCred.toISOString(),
        ...(esNotaCredito ? {
          es_nota_credito: true,
          fecha_emision_fiscal: fechaFiscalMov.toISOString(),
          fecha_valor_retiro: fechaCred.toISOString(),
          tipo_fecha_valor_retiro: m._infoFechaValorRetiro?.tipo_fecha_valor_retiro || 'FECHA_EMISION_NC',
          detalle_fecha_valor_retiro: m._infoFechaValorRetiro?.detalle || null
        } : {}),
        monto_pago_total: Math.round(monto * 100) / 100,
        capital_cancelado_total: 0,
        financiacion_neta_cancelada: 0,
        financiacion_iva_cancelada: 0,
        financiacion_con_iva_cancelada: 0,
        tiene_financiacion_imputada: false,
        financiacion_bonificada_neta: 0,
        financiacion_bonificada_iva: 0,
        financiacion_bonificada_con_iva: 0,
        tiene_financiacion_bonificada: false,
        detalles_comprobantes: []
      };

      if (facturaAsociadaId) {
        const debitoAsociado = debitosAbiertos.find(d => String(d.comprobante_id) === String(facturaAsociadaId) && d.monto_pendiente > 0.005);
        if (debitoAsociado) {
          const aplicar = Math.min(debitoAsociado.monto_pendiente, creditoRestante);
          debitoAsociado.monto_pendiente = Math.round((debitoAsociado.monto_pendiente - aplicar) * 100) / 100;
          debitoAsociado.capital_pagado = Math.round(((debitoAsociado.capital_pagado || 0) + aplicar) * 100) / 100;
          creditoRestante = Math.round((creditoRestante - aplicar) * 100) / 100;
          desgloseEstePago.capital_cancelado_total = Math.round((desgloseEstePago.capital_cancelado_total + aplicar) * 100) / 100;
          if (debitoAsociado.monto_pendiente <= 0.005) {
            debitoAsociado.monto_pendiente = 0;
            debitoAsociado.fecha_cancelacion = fechaCred;
          }
          const diasAlRetiro = Math.max(0, Math.round((aFechaCalendarioAR(fechaCred) - aFechaCalendarioAR(debitoAsociado.punto_cero)) / (1000 * 60 * 60 * 24)));
          const detItemAsoc = {
            debito_mov_id: debitoAsociado.mov_id,
            comprobante_id: debitoAsociado.comprobante_id,
            comprobante_descripcion: debitoAsociado.descripcion,
            dias_al_pago: diasAlRetiro,
            es_nota_credito: true,
            imputacion_directa_factura_asociada: true,
            fecha_valor_retiro: fechaCred.toISOString(),
            fecha_emision_fiscal: fechaFiscalMov.toISOString(),
            tipo_fecha_valor_retiro: m._infoFechaValorRetiro?.tipo_fecha_valor_retiro || 'FECHA_EMISION_NC',
            con_financiacion: false,
            con_financiacion_bonificada: false,
            monto_total_aplicado: Math.round(aplicar * 100) / 100,
            capital_cancelado: Math.round(aplicar * 100) / 100,
            financiacion_neta_cancelada: 0,
            financiacion_iva_cancelada: 0,
            financiacion_con_iva_cancelada: 0,
            capital_remanente_comprobante: debitoAsociado.monto_pendiente
          };
          debitoAsociado.pagos_aplicados.push({
            ...detItemAsoc,
            pago_mov_id: m.id,
            fecha_pago: fechaCred.toISOString(),
            codigo_sobre: null
          });
          desgloseEstePago.detalles_comprobantes.push(detItemAsoc);
        }
      }

      // B) Imputar crédito restante por orden cronológico estricto (FIFO) a la deuda más antigua
      for (const d of debitosAbiertos) {
        if (creditoRestante <= 0.005) break;
        if (d.monto_pendiente <= 0.005) continue;

        const diasAlPago = Math.max(0, Math.round((aFechaCalendarioAR(fechaCred) - aFechaCalendarioAR(d.punto_cero)) / (1000 * 60 * 60 * 24)));
        const anioPago = anioCalendarioAR(fechaCred);
        const esPostVigencia = aFechaCalendarioAR(fechaCred) >= fechaVigenciaMs;
        const usadosEnAnio = comodinesUsadosPorAnio[anioPago] || 0;
        const estadoComAlPago = resolverEstadoComodinesAnio({
          cupoAnual: cupoCortesiasAnual,
          usadasFifo: usadosEnAnio,
          overrideValor: anioPago === anioRef ? reglasFin.cortesias_override_valor : null,
          overrideAnio: anioPago === anioRef ? reglasFin.cortesias_override_anio : null,
          anioRef: anioPago
        });
        const comodinesDispAlPago = estadoComAlPago.disponibles;
        const esFacturaComercial = ['FACTURA', 'FACTURA_A', 'FACTURA_B', 'FACTURA_C', 'PENDIENTE_FACTURACION'].includes(d.tipo_comprobante);

        // Si el pago ocurre en Etapa 4 (superados los 14 días, o >10 días post-vigencia sin comodines disponibles),
        // se evalúa la financiación devengada durante esos días.
        const aplicaFinanciacion = Boolean(
          !esNotaCreditoOAjuste &&
          reglasFin.habilitado &&
          esFacturaComercial &&
          (diasAlPago > diasTopeComodin || (esPostVigencia && diasAlPago > diasTopeSinComodin && comodinesDispAlPago <= 0))
        );

        if (!aplicaFinanciacion || !tieneCargoFinanciacionExplicito) {
          // Pagos en término, con comodín, o pagos históricos / bonificados que imputaron 100% a Capital en el libro contable
          const aplicar = Math.min(d.monto_pendiente, creditoRestante);
          d.monto_pendiente = Math.round((d.monto_pendiente - aplicar) * 100) / 100;
          d.capital_pagado = Math.round(((d.capital_pagado || 0) + aplicar) * 100) / 100;
          creditoRestante = Math.round((creditoRestante - aplicar) * 100) / 100;
          desgloseEstePago.capital_cancelado_total = Math.round((desgloseEstePago.capital_cancelado_total + aplicar) * 100) / 100;

          if (d.monto_pendiente <= 0.005) {
            d.monto_pendiente = 0;
            d.fecha_cancelacion = fechaCred;
            if (!esNotaCredito && esFacturaComercial && esPostVigencia && diasAlPago > diasTopeSinComodin && diasAlPago <= diasTopeComodin && usadosEnAnio < cupoCortesiasAnual) {
              comodinesUsadosPorAnio[anioPago] = usadosEnAnio + 1;
              d.uso_comodin_efectivo = true;
              d.numero_comodin_anio = usadosEnAnio + 1;
            }
          }

          let finBonifNeta = 0;
          let finBonifIva = 0;
          let finBonifConIva = 0;
          if (aplicaFinanciacion && aplicar > 0.005) {
            const diasFin = Math.max(1, diasAlPago);
            const tasaNeta = reglasFin.tasa_diaria * diasFin;
            finBonifNeta = Math.round(aplicar * tasaNeta * 100) / 100;
            finBonifIva = Math.round(finBonifNeta * 0.21 * 100) / 100;
            finBonifConIva = Math.round((finBonifNeta + finBonifIva) * 100) / 100;

            d.financiacion_bonificada_neta = Math.round(((d.financiacion_bonificada_neta || 0) + finBonifNeta) * 100) / 100;
            d.financiacion_bonificada_iva = Math.round(((d.financiacion_bonificada_iva || 0) + finBonifIva) * 100) / 100;
            d.financiacion_bonificada_con_iva = Math.round(((d.financiacion_bonificada_con_iva || 0) + finBonifConIva) * 100) / 100;

            desgloseEstePago.tiene_financiacion_bonificada = true;
            desgloseEstePago.financiacion_bonificada_neta = Math.round((desgloseEstePago.financiacion_bonificada_neta + finBonifNeta) * 100) / 100;
            desgloseEstePago.financiacion_bonificada_iva = Math.round((desgloseEstePago.financiacion_bonificada_iva + finBonifIva) * 100) / 100;
            desgloseEstePago.financiacion_bonificada_con_iva = Math.round((desgloseEstePago.financiacion_bonificada_con_iva + finBonifConIva) * 100) / 100;
          }

          const detItem = {
            debito_mov_id: d.mov_id,
            comprobante_id: d.comprobante_id,
            comprobante_descripcion: d.descripcion,
            dias_al_pago: diasAlPago,
            ...(esNotaCredito ? {
              es_nota_credito: true,
              fecha_valor_retiro: fechaCred.toISOString(),
              fecha_emision_fiscal: fechaFiscalMov.toISOString(),
              tipo_fecha_valor_retiro: m._infoFechaValorRetiro?.tipo_fecha_valor_retiro || 'FECHA_EMISION_NC'
            } : {}),
            con_financiacion: false,
            con_financiacion_bonificada: finBonifConIva > 0,
            monto_total_aplicado: Math.round(aplicar * 100) / 100,
            capital_cancelado: Math.round(aplicar * 100) / 100,
            financiacion_neta_cancelada: 0,
            financiacion_iva_cancelada: 0,
            financiacion_con_iva_cancelada: 0,
            financiacion_bonificada_neta: finBonifNeta,
            financiacion_bonificada_iva: finBonifIva,
            financiacion_bonificada_con_iva: finBonifConIva,
            capital_remanente_comprobante: d.monto_pendiente
          };
          d.pagos_aplicados.push({ ...detItem, pago_mov_id: m.id, fecha_pago: fechaCred.toISOString(), codigo_sobre: meta?.codigo_sobre || null });
          desgloseEstePago.detalles_comprobantes.push(detItem);
        } else {
          // IMPUTACIÓN PROPORCIONAL: Capital + Financiación (16 días al 0,1%/d + 21% IVA) contenidos dentro del pago
          const diasFin = Math.max(1, diasAlPago);
          const tasaNeta = reglasFin.tasa_diaria * diasFin; // ej: 0.001 * 16 = 0.016 (1,6%)
          const factorIva = 1 + ((reglasFin.iva_porcentaje || 21) / 100); // 1.21
          const tasaConIva = tasaNeta * factorIva; // ej: 0.01936 (1,936%)

          const intNetoTotalCapa = Math.round(d.monto_pendiente * tasaNeta * 100) / 100;
          const ivaIntTotalCapa = Math.round(intNetoTotalCapa * 0.21 * 100) / 100;
          const intConIvaTotalCapa = Math.round((intNetoTotalCapa + ivaIntTotalCapa) * 100) / 100;
          const totalExigibleCapa = Math.round((d.monto_pendiente + intConIvaTotalCapa) * 100) / 100;

          let montoAplicado = 0;
          let capitalCancelado = 0;
          let intNetoCancelado = 0;
          let ivaIntCancelado = 0;
          let intConIvaCancelado = 0;

          if (creditoRestante < totalExigibleCapa - 0.01) {
            // Pago parcial sobre el comprobante financiado
            montoAplicado = Math.round(creditoRestante * 100) / 100;
            capitalCancelado = Math.round((montoAplicado / (1 + tasaConIva)) * 100) / 100;
            intConIvaCancelado = Math.round((montoAplicado - capitalCancelado) * 100) / 100;
            intNetoCancelado = Math.round(capitalCancelado * tasaNeta * 100) / 100;
            ivaIntCancelado = Math.round((intConIvaCancelado - intNetoCancelado) * 100) / 100;

            d.monto_pendiente = Math.round((d.monto_pendiente - capitalCancelado) * 100) / 100;
            creditoRestante = 0;
          } else {
            // Pago que cubre el 100% del comprobante (Capital + Financiación c/IVA)
            capitalCancelado = Math.round(d.monto_pendiente * 100) / 100;
            intNetoCancelado = intNetoTotalCapa;
            ivaIntCancelado = ivaIntTotalCapa;
            intConIvaCancelado = intConIvaTotalCapa;
            montoAplicado = totalExigibleCapa;

            d.monto_pendiente = 0;
            d.fecha_cancelacion = fechaCred;
            creditoRestante = Math.round(Math.max(0, creditoRestante - montoAplicado) * 100) / 100;
          }

          d.capital_pagado = Math.round(((d.capital_pagado || 0) + capitalCancelado) * 100) / 100;
          d.financiacion_pagada_neta = Math.round(((d.financiacion_pagada_neta || 0) + intNetoCancelado) * 100) / 100;
          d.financiacion_pagada_iva = Math.round(((d.financiacion_pagada_iva || 0) + ivaIntCancelado) * 100) / 100;
          d.financiacion_pagada_con_iva = Math.round(((d.financiacion_pagada_con_iva || 0) + intConIvaCancelado) * 100) / 100;
          if (intConIvaCancelado > 0.005) {
            d.fecha_ultimo_desglose_financiacion = fechaCred;
          }

          desgloseEstePago.tiene_financiacion_imputada = true;
          desgloseEstePago.capital_cancelado_total = Math.round((desgloseEstePago.capital_cancelado_total + capitalCancelado) * 100) / 100;
          desgloseEstePago.financiacion_neta_cancelada = Math.round((desgloseEstePago.financiacion_neta_cancelada + intNetoCancelado) * 100) / 100;
          desgloseEstePago.financiacion_iva_cancelada = Math.round((desgloseEstePago.financiacion_iva_cancelada + ivaIntCancelado) * 100) / 100;
          desgloseEstePago.financiacion_con_iva_cancelada = Math.round((desgloseEstePago.financiacion_con_iva_cancelada + intConIvaCancelado) * 100) / 100;

          const detItem = {
            debito_mov_id: d.mov_id,
            comprobante_id: d.comprobante_id,
            comprobante_descripcion: d.descripcion,
            dias_al_pago: diasFin,
            tasa_tem: reglasFin.tasa_servicio_financiero,
            tasa_neta_pct: Math.round(tasaNeta * 10000) / 100,
            con_financiacion: true,
            monto_total_aplicado: montoAplicado,
            capital_cancelado: capitalCancelado,
            financiacion_neta_cancelada: intNetoCancelado,
            financiacion_iva_cancelada: ivaIntCancelado,
            financiacion_con_iva_cancelada: intConIvaCancelado,
            capital_remanente_comprobante: d.monto_pendiente
          };
          d.pagos_aplicados.push({ ...detItem, pago_mov_id: m.id, fecha_pago: fechaCred.toISOString(), codigo_sobre: meta?.codigo_sobre || null });
          desgloseEstePago.detalles_comprobantes.push(detItem);
        }
      }

      // C) Si aún queda crédito tras cubrir todos los débitos previos, acumular para futuros débitos
      if (creditoRestante > 0.005) {
        creditoAcumuladoRemanente = Math.round((creditoAcumuladoRemanente + creditoRestante) * 100) / 100;
      }

      // Vincular información de facturación del interés cobrado (si ya fue facturado internamente o por ARCA)
      const cargoFacturado = cargosFinanciacionPorPago[String(m.id)] || null;
      desgloseEstePago.financiacion_facturada = Boolean(cargoFacturado || meta?.financiacion_facturada_id);
      desgloseEstePago.factura_financiacion_id = cargoFacturado?.comprobante_id || meta?.financiacion_facturada_id || null;
      desgloseEstePago.factura_financiacion_mov_id = cargoFacturado?.mov_id || meta?.financiacion_facturada_mov_id || null;
      desgloseEstePago.factura_financiacion_descripcion = cargoFacturado?.descripcion || meta?.financiacion_facturada_nro || null;
      desgloseEstePago.modo_facturacion = cargoFacturado?.modo_facturacion || meta?.financiacion_facturada_modo || (desgloseEstePago.financiacion_facturada ? 'INTERNA' : 'PENDIENTE');

      imputacionesPorMovimiento[String(m.id)] = desgloseEstePago;
      if (desgloseEstePago.tiene_financiacion_imputada) {
        pagosConFinanciacion.push(desgloseEstePago);
      }
      if (desgloseEstePago.tiene_financiacion_bonificada) {
        pagosConFinanciacionBonificada.push(desgloseEstePago);
      }
    }
  }

  // Construir traza histórica de comprobantes ya cancelados (respetando vigencia formal de comodines y tope anual)
  const comprobantesCancelados = debitosAbiertos
    .filter(d => d.monto_pendiente <= 0.005 && d.tipo_comprobante === 'FACTURA')
    .map(d => {
      const fCan = d.fecha_cancelacion || new Date();
      const diasCalendario = Math.max(0, Math.round((aFechaCalendarioAR(fCan) - aFechaCalendarioAR(d.punto_cero)) / (1000 * 60 * 60 * 24)));
      const esPostVigCan = aFechaCalendarioAR(fCan) >= fechaVigenciaMs;
      let tramoCancelacion = 'PLAZO_HABITUAL'; // 1 a 7 días
      if (d.uso_comodin_efectivo === true) {
        tramoCancelacion = 'COMODIN_USADO';
      } else if (diasCalendario > diasTopeComodin) {
        tramoCancelacion = 'SALVAVIDAS_FINANCIADO';
      } else if (diasCalendario > diasTopeSinComodin) {
        tramoCancelacion = esPostVigCan ? 'FINANCIACION_SIN_COMODIN' : 'HISTORICO_PREVIO_VIGENCIA';
      } else if (diasCalendario > diasEst) {
        tramoCancelacion = 'GRACIA_NATURAL'; // 8 a 10 días (+3 días de gracia naturales sin comodín)
      }
      return {
        mov_id: d.mov_id,
        comprobante_id: d.comprobante_id,
        tipo_comprobante: d.tipo_comprobante,
        descripcion: d.descripcion,
        monto_original: Math.round(d.monto_original * 100) / 100,
        capital_pagado: Math.round((d.capital_pagado || d.monto_original) * 100) / 100,
        financiacion_pagada_neta: Math.round((d.financiacion_pagada_neta || 0) * 100) / 100,
        financiacion_pagada_iva: Math.round((d.financiacion_pagada_iva || 0) * 100) / 100,
        financiacion_pagada_con_iva: Math.round((d.financiacion_pagada_con_iva || 0) * 100) / 100,
        financiacion_bonificada_neta: Math.round((d.financiacion_bonificada_neta || 0) * 100) / 100,
        financiacion_bonificada_iva: Math.round((d.financiacion_bonificada_iva || 0) * 100) / 100,
        financiacion_bonificada_con_iva: Math.round((d.financiacion_bonificada_con_iva || 0) * 100) / 100,
        punto_cero: d.punto_cero.toISOString(),
        fecha_vto_compromiso: sumarDiasIso(d.punto_cero, diasEst),
        fecha_vto_gracia_natural: sumarDiasIso(d.punto_cero, diasTopeSinComodin),
        fecha_vto_comodin: sumarDiasIso(d.punto_cero, diasTopeComodin),
        fecha_cancelacion: fCan.toISOString(),
        dias_hasta_cancelacion: diasCalendario,
        dias_al_cancelar: diasCalendario,
        tramo_cancelacion: tramoCancelacion,
        uso_comodin: tramoCancelacion === 'COMODIN_USADO',
        numero_comodin_anio: d.uso_comodin_efectivo ? (d.numero_comodin_anio || null) : null,
        en_gracia_natural: tramoCancelacion === 'GRACIA_NATURAL'
      };
    });

  // Estado efectivo de comodines en el año de referencia (fuente única de verdad)
  const estadoComodinesRef = resolverEstadoComodinesAnio({
    cupoAnual: cupoCortesiasAnual,
    usadasFifo: comodinesUsadosPorAnio[anioRef] || 0,
    overrideValor: reglasFin.cortesias_override_valor,
    overrideAnio: reglasFin.cortesias_override_anio,
    anioRef
  });

  // Filtrar capas efectivamente impagas evaluadas contra la fecha de corte (Real del Pago o Ahora)
  const ahora = fechaRef;
  const ventanaCierreRem = reglasFin.ventana_cierre_remanente_dias ?? VENTANA_CIERRE_REMANENTE_DIAS;
  const capasPendientes = debitosAbiertos
    .filter(d => d.monto_pendiente > 0.005)
    .map(d => {
      const msDiff = Math.max(0, ahora.getTime() - d.punto_cero.getTime());
      const horasTotal = Math.floor(msDiff / (1000 * 60 * 60));
      const diasCalendarioAR = Math.max(0, Math.round((aFechaCalendarioAR(ahora) - aFechaCalendarioAR(d.punto_cero)) / (1000 * 60 * 60 * 24)));
      const dias = esCortePersonalizado ? diasCalendarioAR : Math.max(Math.floor(horasTotal / 24), diasCalendarioAR);
      const horas = horasTotal % 24;

      const esRemanentePostDesglose = Boolean(
        (d.financiacion_pagada_con_iva || 0) > 0.005 &&
        d.monto_pendiente <= ((d.financiacion_pagada_con_iva * 1.05) + 5.00)
      );
      const diasDesdeUltimoDesglose = d.fecha_ultimo_desglose_financiacion
        ? Math.max(0, Math.round((aFechaCalendarioAR(ahora) - aFechaCalendarioAR(d.fecha_ultimo_desglose_financiacion)) / (1000 * 60 * 60 * 24)))
        : null;
      const exentaPorCierreRemanente = Boolean(
        esRemanentePostDesglose &&
        diasDesdeUltimoDesglose !== null &&
        diasDesdeUltimoDesglose <= ventanaCierreRem
      );
      const diasFinanciablesEfectivos = exentaPorCierreRemanente
        ? 0
        : (esRemanentePostDesglose && diasDesdeUltimoDesglose !== null && diasDesdeUltimoDesglose > ventanaCierreRem
          ? diasDesdeUltimoDesglose
          : dias);

      let antiguedadTexto = '';
      if (dias === 0) {
        antiguedadTexto = `Hace ${horas} hs`;
      } else if (dias === 1) {
        antiguedadTexto = `Hace 1 día y ${horas} hs`;
      } else {
        antiguedadTexto = `Hace ${dias} días y ${horas} hs`;
      }

      // Semáforo individual de factura
      let estadoSemaforo = 'OPTIMO'; // 0-7 días
      if (dias > diasTopeComodin) {
        estadoSemaforo = 'VENCIDO';
      } else if (dias > diasEst) {
        estadoSemaforo = 'ALERTA';
      }

      const esFacturaComercialCapa = ['FACTURA', 'FACTURA_A', 'FACTURA_B', 'FACTURA_C', 'PENDIENTE_FACTURACION'].includes(d.tipo_comprobante);
      let motivoFinanciacion = null;
      if (reglasFin.habilitado && esFacturaComercialCapa && !exentaPorCierreRemanente) {
        if (esRemanentePostDesglose && (diasFinanciablesEfectivos || 0) > 0) {
          motivoFinanciacion = 'REMANENTE_POST_DESGLOSE';
        } else if (dias > diasTopeComodin) {
          motivoFinanciacion = 'SUPERADO_14D';
        } else if (dias > diasTopeSinComodin && estadoComodinesRef.disponibles <= 0) {
          motivoFinanciacion = 'SIN_COMODINES_11_14D';
        }
      }

      return {
        mov_id: d.mov_id,
        comprobante_id: d.comprobante_id,
        tipo_comprobante: d.tipo_comprobante,
        descripcion: d.descripcion,
        monto_original: Math.round(d.monto_original * 100) / 100,
        capital_pagado: Math.round((d.capital_pagado || 0) * 100) / 100,
        financiacion_pagada_neta: Math.round((d.financiacion_pagada_neta || 0) * 100) / 100,
        financiacion_pagada_iva: Math.round((d.financiacion_pagada_iva || 0) * 100) / 100,
        financiacion_pagada_con_iva: Math.round((d.financiacion_pagada_con_iva || 0) * 100) / 100,
        pagos_aplicados: d.pagos_aplicados || [],
        monto_pendiente: Math.round(d.monto_pendiente * 100) / 100,
        porcentaje_impago: Math.round((d.monto_pendiente / d.monto_original) * 1000) / 10,
        punto_cero: d.punto_cero.toISOString(),
        fecha_vto_compromiso: sumarDiasIso(d.punto_cero, diasEst),
        fecha_vto_gracia_natural: sumarDiasIso(d.punto_cero, diasTopeSinComodin),
        fecha_vto_comodin: sumarDiasIso(d.punto_cero, diasTopeComodin),
        tipo_punto_cero: d.tipo_punto_cero,
        canal_logistico: d.canal_logistico,
        icono: d.icono,
        detalles_punto_cero: d.detalles_punto_cero,
        es_fiscal_arca: d.es_fiscal_arca ?? null,
        pto_vta: d.pto_vta ?? null,
        tipo_cbte: d.tipo_cbte ?? null,
        tiene_cae: Boolean(d.tiene_cae),
        antiguedad_dias: dias,
        antiguedad_horas: horas,
        antiguedad_texto: antiguedadTexto,
        estado_semaforo: estadoSemaforo,
        motivo_financiacion: motivoFinanciacion,
        fecha_ultimo_desglose_financiacion: d.fecha_ultimo_desglose_financiacion ? d.fecha_ultimo_desglose_financiacion.toISOString() : null,
        es_remanente_post_desglose: esRemanentePostDesglose,
        dias_desde_ultimo_desglose: diasDesdeUltimoDesglose,
        exenta_por_cierre_remanente: exentaPorCierreRemanente,
        dias_financiables_efectivos: diasFinanciablesEfectivos
      };
    });

  const sumaPendiente = Math.round(capasPendientes.reduce((acc, c) => acc + c.monto_pendiente, 0) * 100) / 100;
  const financiacionCobradaPendienteFacturar = Math.round(
    pagosConFinanciacion
      .filter(p => !p.financiacion_facturada)
      .reduce((acc, p) => acc + p.financiacion_con_iva_cancelada, 0) * 100
  ) / 100;

  const financiacionHistoricaBonificadaNeta = Math.round(
    pagosConFinanciacionBonificada.reduce((acc, p) => acc + (p.financiacion_bonificada_neta || 0), 0) * 100
  ) / 100;
  const financiacionHistoricaBonificadaIva = Math.round(
    pagosConFinanciacionBonificada.reduce((acc, p) => acc + (p.financiacion_bonificada_iva || 0), 0) * 100
  ) / 100;
  const financiacionHistoricaBonificadaTotal = Math.round(
    pagosConFinanciacionBonificada.reduce((acc, p) => acc + (p.financiacion_bonificada_con_iva || 0), 0) * 100
  ) / 100;

  // El saldo de capital real pendiente es sumaPendiente (si no hay saldo a favor)
  const saldoFinal = capasPendientes.length > 0 ? sumaPendiente : saldoContableTabla;

  // Devoluciones físicas activas en Mantenimiento pendientes de Nota de Crédito (resguardo preventivo)
  let devolucionesPendientesNc = {
    tiene_pendientes: false,
    cantidad_items: 0,
    tiene_monto_estimado: false,
    monto_estimado_total_con_iva: 0,
    saldo_capital_estimado_post_nc: Math.round(Math.max(0, saldoFinal) * 100) / 100,
    items: []
  };
  if (opciones.omitirDevolucionesPendientes !== true) {
    try {
      devolucionesPendientesNc = await obtenerDevolucionesPendientesNCCliente(db, {
        codigoBunkerCliente: cc.codigo_bunker_cliente,
        lomasSoftId: cc.lomas_soft_id,
        saldoActual: saldoFinal
      });
    } catch (errDevPend) {
      console.warn('⚠️ [COMPOSICION-SALDO] Advertencia consultando devoluciones pendientes NC:', errDevPend.message);
    }
  }

  // Si la cuenta no tiene deuda (está al día o tiene saldo a favor)
  if (saldoFinal <= 0.005 && capasPendientes.length === 0) {
    return {
      cuenta_id: cc.id,
      codigo: cc.codigo_bunker_cliente,
      cliente: cc.cliente_nombre,
      salvavidas_modo: reglasFin.salvavidas_modo || 'HEREDAR_LISTA',
      preferencia_facturacion: reglasFin.preferencia_facturacion || 'PREGUNTAR',
      fecha_corte_evaluada: fechaRef.toISOString(),
      es_corte_personalizado: esCortePersonalizado,
      umbral_minimo_financiacion: reglasFin.umbral_minimo_facturacion_financiacion ?? UMBRAL_MINIMO_FACTURACION_FINANCIACION,
      ventana_cierre_remanente_dias: ventanaCierreRem,
      fecha_vigencia_comodines: fechaVigenciaComodines,
      comodines_cupo_anual: estadoComodinesRef.cupo_anual,
      comodines_usados_anio: estadoComodinesRef.usadas,
      comodines_disponibles_anio: estadoComodinesRef.disponibles,
      comodines_origen: estadoComodinesRef.origen,
      politica_imputacion_default: resolverModoFinanciacionDefault({
        salvavidasModo: reglasFin.salvavidas_modo,
        financiacionConIva: 0,
        capasAbiertas: [],
        preferenciaFacturacion: reglasFin.preferencia_facturacion,
        umbralMinimoFinanciacion: reglasFin.umbral_minimo_facturacion_financiacion
      }),
      saldo_actual: saldoFinal,
      saldo_contable_tabla: saldoContableTabla,
      financiacion_cobrada_pendiente_facturar: financiacionCobradaPendienteFacturar,
      pagos_con_financiacion: pagosConFinanciacion,
      pagos_con_financiacion_bonificada: pagosConFinanciacionBonificada,
      financiacion_historica_bonificada_neta: financiacionHistoricaBonificadaNeta,
      financiacion_historica_bonificada_iva: financiacionHistoricaBonificadaIva,
      financiacion_historica_bonificada_total: financiacionHistoricaBonificadaTotal,
      imputaciones_por_movimiento: imputacionesPorMovimiento,
      estado_cuenta: saldoFinal < -0.005 ? 'SALDO_A_FAVOR' : 'AL_DIA',
      estado_texto: saldoFinal < -0.005 ? 'Saldo a favor del cliente' : 'Cuenta al día / Sin deuda',
      cantidad_comprobantes_abiertos: 0,
      antiguedad_maxima_dias: 0,
      antiguedad_promedio_dias: 0,
      condicion_comercial: 'AL_DIA_OPTIMO',
      capas: [],
      comprobantes_cancelados: comprobantesCancelados,
      devoluciones_pendientes_nc: devolucionesPendientesNc,
      texto_whatsapp_composicion: ''
    };
  }

  // Métricas agregadas de antigüedad
  const antiguedadMaximaDias = capasPendientes.length > 0 
    ? Math.max(...capasPendientes.map(c => c.antiguedad_dias)) 
    : 0;

  const ponderacionTotal = capasPendientes.reduce((acc, c) => acc + (c.monto_pendiente * c.antiguedad_dias), 0);
  const antiguedadPromedioDias = sumaPendiente > 0 ? Math.round((ponderacionTotal / sumaPendiente) * 10) / 10 : 0;

  // Clasificación comercial para políticas de descuento
  let condicionComercial = 'AL_DIA_OPTIMO';
  let condicionComercialTexto = 'Al día / Descuentos Habilitados';
  if (antiguedadMaximaDias > diasTopeComodin) {
    condicionComercial = 'MORA_ATRASO';
    condicionComercialTexto = 'Atrasado (+15 días) / Descuentos Suspendidos';
  } else if (antiguedadMaximaDias > diasEst) {
    condicionComercial = 'REGULAR_ALERTA';
    condicionComercialTexto = 'Regular (8-14 días) / Condición en Alerta';
  }

  // Redacción del texto enriquecido para WhatsApp
  let textoWhatsapp = '';
  if (capasPendientes.length > 0) {
    const cantTexto = capasPendientes.length === 1 ? '1 comprobante pendiente' : `${capasPendientes.length} comprobantes pendientes`;
    textoWhatsapp += `\n📋 *Composición de Saldo (${cantTexto}):*\n`;
    
    capasPendientes.forEach(c => {
      const fechaObj = new Date(c.punto_cero);
      const fechaFormateada = fechaObj.toLocaleDateString('es-AR', { timeZone: 'America/Argentina/Buenos_Aires', day: '2-digit', month: '2-digit' });
      const horaFormateada = fechaObj.toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit' });
      
      const partsPend = c.monto_pendiente.toFixed(2).split('.');
      const fmtPend = `$${partsPend[0].replace(/\B(?=(\d{3})+(?!\d))/g, ".")},${partsPend[1]}`;

      if (c.porcentaje_impago >= 99.9) {
        textoWhatsapp += `• ${c.descripcion}: *${fmtPend}* (100%)\n`;
      } else {
        const partsOrig = c.monto_original.toFixed(2).split('.');
        const fmtOrig = `$${partsOrig[0].replace(/\B(?=(\d{3})+(?!\d))/g, ".")},${partsOrig[1]}`;
        textoWhatsapp += `• ${c.descripcion}: *${fmtPend}* (saldo de ${fmtOrig})\n`;
      }
      textoWhatsapp += `  ${c.icono} ${c.canal_logistico}: ${fechaFormateada} ${horaFormateada} hs (${c.antiguedad_texto})\n`;
    });

    if (antiguedadMaximaDias > 7) {
      textoWhatsapp += `\n⚠️ *Antigüedad máxima de deuda:* ${antiguedadMaximaDias} días.\n`;
    }
  }

  let finActivaProyectadaConIva = 0;
  let tieneCapaExentaCierre = false;
  for (const cp of capasPendientes) {
    const esFact = ['FACTURA', 'FACTURA_A', 'FACTURA_B', 'FACTURA_C', 'PENDIENTE_FACTURACION'].includes(cp.tipo_comprobante);
    if (cp.exenta_por_cierre_remanente) {
      tieneCapaExentaCierre = true;
      continue;
    }
    const sup = cp.es_remanente_post_desglose
      ? Boolean(reglasFin.habilitado && esFact && (cp.dias_financiables_efectivos || 0) > 0)
      : Boolean(reglasFin.habilitado && esFact && (cp.antiguedad_dias > diasTopeComodin || (cp.antiguedad_dias > diasTopeSinComodin && estadoComodinesRef.disponibles <= 0)));
    if (sup) {
      const diasCalcFin = cp.es_remanente_post_desglose
        ? Math.max(1, cp.dias_financiables_efectivos || 1)
        : Math.max(1, cp.antiguedad_dias);
      const iNeto = Math.round(cp.monto_pendiente * reglasFin.tasa_diaria * diasCalcFin * 100) / 100;
      const iIva = Math.round(iNeto * 0.21 * 100) / 100;
      finActivaProyectadaConIva = Math.round((finActivaProyectadaConIva + iNeto + iIva) * 100) / 100;
    }
  }

  const umbralMinComp = reglasFin.umbral_minimo_facturacion_financiacion ?? UMBRAL_MINIMO_FACTURACION_FINANCIACION;
  const motivoAntiCascadaComp = (finActivaProyectadaConIva > 0.005 && finActivaProyectadaConIva < umbralMinComp)
    ? 'BAJO_UMBRAL_MINIMO'
    : (tieneCapaExentaCierre && finActivaProyectadaConIva <= 0.005 ? 'CIERRE_REMANENTE_POST_DESGLOSE' : null);

  return {
    cuenta_id: cc.id,
    codigo: cc.codigo_bunker_cliente,
    cliente: cc.cliente_nombre,
    salvavidas_modo: reglasFin.salvavidas_modo || 'HEREDAR_LISTA',
    preferencia_facturacion: reglasFin.preferencia_facturacion || 'PREGUNTAR',
    fecha_corte_evaluada: fechaRef.toISOString(),
    es_corte_personalizado: esCortePersonalizado,
    umbral_minimo_financiacion: umbralMinComp,
    ventana_cierre_remanente_dias: ventanaCierreRem,
    fecha_vigencia_comodines: fechaVigenciaComodines,
    comodines_cupo_anual: estadoComodinesRef.cupo_anual,
    comodines_usados_anio: estadoComodinesRef.usadas,
    comodines_disponibles_anio: estadoComodinesRef.disponibles,
    comodines_origen: estadoComodinesRef.origen,
    politica_imputacion_default: resolverModoFinanciacionDefault({
      salvavidasModo: reglasFin.salvavidas_modo,
      financiacionConIva: finActivaProyectadaConIva,
      capasAbiertas: capasPendientes,
      preferenciaFacturacion: reglasFin.preferencia_facturacion,
      umbralMinimoFinanciacion: umbralMinComp,
      motivoAntiCascada: motivoAntiCascadaComp
    }),
    saldo_actual: saldoFinal,
    saldo_contable_tabla: saldoContableTabla,
    suma_capas_pendientes: sumaPendiente,
    financiacion_cobrada_pendiente_facturar: financiacionCobradaPendienteFacturar,
    pagos_con_financiacion: pagosConFinanciacion,
    pagos_con_financiacion_bonificada: pagosConFinanciacionBonificada,
    financiacion_historica_bonificada_neta: financiacionHistoricaBonificadaNeta,
    financiacion_historica_bonificada_iva: financiacionHistoricaBonificadaIva,
    financiacion_historica_bonificada_total: financiacionHistoricaBonificadaTotal,
    imputaciones_por_movimiento: imputacionesPorMovimiento,
    discrepancia_matematica: Math.abs(Math.round((saldoContableTabla + financiacionCobradaPendienteFacturar - sumaPendiente) * 100) / 100),
    cantidad_comprobantes_abiertos: capasPendientes.length,
    antiguedad_maxima_dias: antiguedadMaximaDias,
    antiguedad_promedio_dias: antiguedadPromedioDias,
    condicion_comercial: condicionComercial,
    condicion_comercial_texto: condicionComercialTexto,
    capas: capasPendientes,
    comprobantes_cancelados: comprobantesCancelados,
    devoluciones_pendientes_nc: devolucionesPendientesNc,
    texto_whatsapp_composicion: textoWhatsapp
  };
}

/**
 * Simula la imputación exacta de un monto de pago entrante (ej. Sobre en efectivo o Transferencia Bancaria)
 * contra las capas de deuda abiertas de la cuenta corriente, separando Capital vs. Interés de Financiación.
 */
async function simularImputacionPago(cuentaId, montoPago, db = pool, opciones = {}) {
  const fechaCorteOpt = opciones && opciones.fechaCorte ? opciones.fechaCorte : null;
  const comp = await calcularComposicionSaldo(cuentaId, db, { fechaCorte: fechaCorteOpt });
  if (!comp) return null;

  const reglasFin = await obtenerReglasFinanciacionFIFO(comp.codigo, db);
  const diasTopeSinComodin = reglasFin.dias_tope_sin_comodin || 10;
  const diasTopeComodin = reglasFin.dias_total_cortesia || 14;
  const fechaRef = fechaCorteOpt ? normalizarFechaCorteAR(fechaCorteOpt) : new Date();
  const anioActual = anioCalendarioAR(fechaRef);
  const fechaVigenciaSim = normalizarFechaVigenciaYmd(reglasFin.fecha_vigencia_comodines);
  const comodinesUsadosFifo = (comp.comprobantes_cancelados || []).filter(cc => cc.uso_comodin && (!cc.fecha_cancelacion || anioCalendarioAR(cc.fecha_cancelacion) === anioActual)).length;
  const estadoComodinesSim = resolverEstadoComodinesAnio({
    cupoAnual: reglasFin.cupo_cortesias_anual ?? 3,
    usadasFifo: comodinesUsadosFifo,
    overrideValor: reglasFin.cortesias_override_valor,
    overrideAnio: reglasFin.cortesias_override_anio,
    anioRef: anioActual
  });
  const comodinesDisp = estadoComodinesSim.disponibles;

  let creditoRestante = Math.round((parseFloat(montoPago) || 0) * 100) / 100;
  let capitalCanceladoTotal = 0;
  let financiacionNetaCancelada = 0;
  let financiacionIvaCancelada = 0;
  let financiacionConIvaCancelada = 0;
  let financiacionActivaTotalNeta = 0;
  let financiacionActivaTotalIva = 0;
  let financiacionActivaTotalConIva = 0;
  let finTeoricaOmitidaCierre = 0;
  let detallesComprobantes = [];

  for (const capa of (comp.capas || [])) {
    let pendiente = Math.round((parseFloat(capa.monto_pendiente) || 0) * 100) / 100;
    if (pendiente <= 0.005) continue;

    const diasAlPago = Math.max(0, parseInt(capa.antiguedad_dias) || 0);
    const esRemPost = Boolean(capa.es_remanente_post_desglose);
    const exentaCierre = Boolean(capa.exenta_por_cierre_remanente);
    const esFacturaComercial = ['FACTURA', 'FACTURA_A', 'FACTURA_B', 'FACTURA_C', 'PENDIENTE_FACTURACION'].includes(capa.tipo_comprobante);

    let aplicaFinanciacion = false;
    let diasFinAplicables = Math.max(1, diasAlPago);
    let motivoFinCapa = null;

    if (exentaCierre) {
      aplicaFinanciacion = false;
      if (reglasFin.habilitado && esFacturaComercial && pendiente > 0.005) {
        const iNetoTeo = Math.round(pendiente * reglasFin.tasa_diaria * Math.max(1, diasAlPago) * 100) / 100;
        const iIvaTeo = Math.round(iNetoTeo * 0.21 * 100) / 100;
        finTeoricaOmitidaCierre = Math.round((finTeoricaOmitidaCierre + iNetoTeo + iIvaTeo) * 100) / 100;
      }
    } else if (esRemPost) {
      diasFinAplicables = Math.max(1, parseInt(capa.dias_financiables_efectivos, 10) || 1);
      aplicaFinanciacion = Boolean(reglasFin.habilitado && esFacturaComercial && (capa.dias_financiables_efectivos || 0) > 0);
      if (aplicaFinanciacion) motivoFinCapa = 'REMANENTE_POST_DESGLOSE';
    } else {
      aplicaFinanciacion = Boolean(
        reglasFin.habilitado &&
        esFacturaComercial &&
        (diasAlPago > diasTopeComodin || (diasAlPago > diasTopeSinComodin && comodinesDisp <= 0))
      );
      if (aplicaFinanciacion) {
        motivoFinCapa = diasAlPago > diasTopeComodin ? 'SUPERADO_14D' : 'SIN_COMODINES_11_14D';
      }
    }

    if (aplicaFinanciacion) {
      const tasaNetaCapa = reglasFin.tasa_diaria * diasFinAplicables;
      const intNetoCapa = Math.round(pendiente * tasaNetaCapa * 100) / 100;
      const ivaIntCapa = Math.round(intNetoCapa * 0.21 * 100) / 100;
      const intConIvaCapa = Math.round((intNetoCapa + ivaIntCapa) * 100) / 100;
      financiacionActivaTotalNeta = Math.round((financiacionActivaTotalNeta + intNetoCapa) * 100) / 100;
      financiacionActivaTotalIva = Math.round((financiacionActivaTotalIva + ivaIntCapa) * 100) / 100;
      financiacionActivaTotalConIva = Math.round((financiacionActivaTotalConIva + intConIvaCapa) * 100) / 100;
    }

    if (creditoRestante <= 0.005) continue;

    if (!aplicaFinanciacion) {
      const aplicar = Math.min(pendiente, creditoRestante);
      pendiente = Math.round((pendiente - aplicar) * 100) / 100;
      creditoRestante = Math.round((creditoRestante - aplicar) * 100) / 100;
      capitalCanceladoTotal = Math.round((capitalCanceladoTotal + aplicar) * 100) / 100;

      detallesComprobantes.push({
        debito_mov_id: capa.mov_id,
        comprobante_id: capa.comprobante_id,
        comprobante_descripcion: capa.descripcion,
        dias_al_pago: diasAlPago,
        es_remanente_post_desglose: esRemPost,
        exenta_por_cierre_remanente: exentaCierre,
        dias_desde_ultimo_desglose: capa.dias_desde_ultimo_desglose ?? null,
        con_financiacion: false,
        motivo_financiacion: null,
        monto_total_aplicado: Math.round(aplicar * 100) / 100,
        capital_cancelado: Math.round(aplicar * 100) / 100,
        financiacion_neta_cancelada: 0,
        financiacion_iva_cancelada: 0,
        financiacion_con_iva_cancelada: 0,
        capital_remanente_comprobante: pendiente
      });
    } else {
      const diasFin = diasFinAplicables;
      const tasaNeta = reglasFin.tasa_diaria * diasFin;
      const factorIva = 1 + ((reglasFin.iva_porcentaje || 21) / 100);
      const tasaConIva = tasaNeta * factorIva;

      const intNetoTotalCapa = Math.round(pendiente * tasaNeta * 100) / 100;
      const ivaIntTotalCapa = Math.round(intNetoTotalCapa * 0.21 * 100) / 100;
      const intConIvaTotalCapa = Math.round((intNetoTotalCapa + ivaIntTotalCapa) * 100) / 100;
      const totalExigibleCapa = Math.round((pendiente + intConIvaTotalCapa) * 100) / 100;

      let montoAplicado = 0;
      let capitalCancelado = 0;
      let intNetoCancelado = 0;
      let ivaIntCancelado = 0;
      let intConIvaCancelado = 0;

      if (creditoRestante < totalExigibleCapa - 0.01) {
        montoAplicado = Math.round(creditoRestante * 100) / 100;
        capitalCancelado = Math.round((montoAplicado / (1 + tasaConIva)) * 100) / 100;
        intConIvaCancelado = Math.round((montoAplicado - capitalCancelado) * 100) / 100;
        intNetoCancelado = Math.round(capitalCancelado * tasaNeta * 100) / 100;
        ivaIntCancelado = Math.round((intConIvaCancelado - intNetoCancelado) * 100) / 100;
        pendiente = Math.round((pendiente - capitalCancelado) * 100) / 100;
        creditoRestante = 0;
      } else {
        capitalCancelado = pendiente;
        intNetoCancelado = intNetoTotalCapa;
        ivaIntCancelado = ivaIntTotalCapa;
        intConIvaCancelado = intConIvaTotalCapa;
        montoAplicado = totalExigibleCapa;
        pendiente = 0;
        creditoRestante = Math.round(Math.max(0, creditoRestante - montoAplicado) * 100) / 100;
      }

      capitalCanceladoTotal = Math.round((capitalCanceladoTotal + capitalCancelado) * 100) / 100;
      financiacionNetaCancelada = Math.round((financiacionNetaCancelada + intNetoCancelado) * 100) / 100;
      financiacionIvaCancelada = Math.round((financiacionIvaCancelada + ivaIntCancelado) * 100) / 100;
      financiacionConIvaCancelada = Math.round((financiacionConIvaCancelada + intConIvaCancelado) * 100) / 100;

      detallesComprobantes.push({
        debito_mov_id: capa.mov_id,
        comprobante_id: capa.comprobante_id,
        comprobante_descripcion: capa.descripcion,
        dias_al_pago: diasFin,
        dias_totales_desde_entrega: diasAlPago,
        es_remanente_post_desglose: esRemPost,
        exenta_por_cierre_remanente: false,
        dias_desde_ultimo_desglose: capa.dias_desde_ultimo_desglose ?? null,
        tasa_tem: reglasFin.tasa_servicio_financiero,
        tasa_neta_pct: Math.round(tasaNeta * 10000) / 100,
        con_financiacion: true,
        motivo_financiacion: motivoFinCapa,
        monto_total_aplicado: montoAplicado,
        capital_cancelado: capitalCancelado,
        financiacion_neta_cancelada: intNetoCancelado,
        financiacion_iva_cancelada: ivaIntCancelado,
        financiacion_con_iva_cancelada: intConIvaCancelado,
        financiacion_total_capa_con_iva: intConIvaTotalCapa,
        financiacion_total_capa_neta: intNetoTotalCapa,
        financiacion_total_capa_iva: ivaIntTotalCapa,
        capital_remanente_comprobante: pendiente
      });
    }
  }

  // Si aún queda crédito a favor tras cancelar toda la deuda, suma a capital/saldo a favor
  if (creditoRestante > 0.005) {
    capitalCanceladoTotal = Math.round((capitalCanceladoTotal + creditoRestante) * 100) / 100;
  }

  const saldoCapitalActual = Math.round((parseFloat(comp.saldo_actual) || 0) * 100) / 100;
  const montoNum = Math.round((parseFloat(montoPago) || 0) * 100) / 100;

  // Regla A Anti-Cascada: si la financiación imputable (o activa si montoPago=0) queda debajo del umbral fiscal mínimo ($500 c/IVA),
  // se bonifica automáticamente para evitar emitir facturas ARCA irrisorias e imputar 100% a capital.
  const umbralMin = reglasFin.umbral_minimo_facturacion_financiacion ?? UMBRAL_MINIMO_FACTURACION_FINANCIACION;
  const ventanaCierreRem = reglasFin.ventana_cierre_remanente_dias ?? VENTANA_CIERRE_REMANENTE_DIAS;
  const montoFinEvaluado = montoNum > 0.005 ? financiacionConIvaCancelada : financiacionActivaTotalConIva;
  const bajoUmbralMinimo = Boolean(montoFinEvaluado > 0.005 && montoFinEvaluado < umbralMin);
  const cierreRemanenteActivo = Boolean(
    !bajoUmbralMinimo &&
    finTeoricaOmitidaCierre > 0.005 &&
    financiacionConIvaCancelada <= 0.005 &&
    financiacionActivaTotalConIva <= 0.005
  );

  let finOmitidaAntiCascada = 0;
  if (bajoUmbralMinimo) {
    finOmitidaAntiCascada = montoFinEvaluado;
    financiacionNetaCancelada = 0;
    financiacionIvaCancelada = 0;
    financiacionConIvaCancelada = 0;
    if (financiacionActivaTotalConIva < umbralMin) {
      financiacionActivaTotalNeta = 0;
      financiacionActivaTotalIva = 0;
      financiacionActivaTotalConIva = 0;
    }

    if (montoNum > 0.005) {
      let credReimp = montoNum;
      let capReimpTotal = 0;
      const detReimp = [];
      for (const capa of (comp.capas || [])) {
        if (credReimp <= 0.005) break;
        const pend = Math.round((parseFloat(capa.monto_pendiente) || 0) * 100) / 100;
        if (pend <= 0.005) continue;
        const aplicar = Math.min(pend, credReimp);
        const rem = Math.round((pend - aplicar) * 100) / 100;
        credReimp = Math.round((credReimp - aplicar) * 100) / 100;
        capReimpTotal = Math.round((capReimpTotal + aplicar) * 100) / 100;
        detReimp.push({
          debito_mov_id: capa.mov_id,
          comprobante_id: capa.comprobante_id,
          comprobante_descripcion: capa.descripcion,
          dias_al_pago: Math.max(0, parseInt(capa.antiguedad_dias) || 0),
          es_remanente_post_desglose: Boolean(capa.es_remanente_post_desglose),
          exenta_por_cierre_remanente: Boolean(capa.exenta_por_cierre_remanente),
          dias_desde_ultimo_desglose: capa.dias_desde_ultimo_desglose ?? null,
          con_financiacion: false,
          financiacion_bajo_umbral: true,
          monto_total_aplicado: Math.round(aplicar * 100) / 100,
          capital_cancelado: Math.round(aplicar * 100) / 100,
          financiacion_neta_cancelada: 0,
          financiacion_iva_cancelada: 0,
          financiacion_con_iva_cancelada: 0,
          capital_remanente_comprobante: rem
        });
      }
      if (credReimp > 0.005) {
        capReimpTotal = Math.round((capReimpTotal + credReimp) * 100) / 100;
      }
      capitalCanceladoTotal = capReimpTotal;
      detallesComprobantes = detReimp;
    }
  } else if (cierreRemanenteActivo) {
    finOmitidaAntiCascada = finTeoricaOmitidaCierre;
  }

  const motivoAntiCascada = bajoUmbralMinimo
    ? 'BAJO_UMBRAL_MINIMO'
    : (cierreRemanenteActivo ? 'CIERRE_REMANENTE_POST_DESGLOSE' : null);
  const antiCascadaActiva = Boolean(motivoAntiCascada);

  const politicaImputacionDefault = resolverModoFinanciacionDefault({
    salvavidasModo: reglasFin.salvavidas_modo,
    financiacionConIva: bajoUmbralMinimo ? montoFinEvaluado : (montoNum > 0.005 ? financiacionConIvaCancelada : financiacionActivaTotalConIva),
    capasAbiertas: comp.capas || [],
    preferenciaFacturacion: reglasFin.preferencia_facturacion,
    umbralMinimoFinanciacion: umbralMin,
    motivoAntiCascada
  });

  return {
    cuenta_id: comp.cuenta_id,
    codigo_cliente: comp.codigo,
    cliente: comp.cliente,
    salvavidas_modo: reglasFin.salvavidas_modo || 'HEREDAR_LISTA',
    preferencia_facturacion: reglasFin.preferencia_facturacion || 'PREGUNTAR',
    fecha_corte_evaluada: fechaRef.toISOString(),
    es_corte_personalizado: Boolean(fechaCorteOpt),
    umbral_minimo_financiacion: umbralMin,
    ventana_cierre_remanente_dias: ventanaCierreRem,
    fecha_vigencia_comodines: fechaVigenciaSim,
    comodines_cupo_anual: estadoComodinesSim.cupo_anual,
    comodines_usados_anio: estadoComodinesSim.usadas,
    comodines_disponibles_anio: estadoComodinesSim.disponibles,
    comodines_origen: estadoComodinesSim.origen,
    anti_cascada_activa: antiCascadaActiva,
    motivo_anti_cascada: motivoAntiCascada,
    financiacion_bajo_umbral: bajoUmbralMinimo,
    financiacion_omitida_anti_cascada_con_iva: finOmitidaAntiCascada,
    politica_imputacion_default: politicaImputacionDefault,
    saldo_capital_actual: saldoCapitalActual,
    financiacion_activa_neta: financiacionActivaTotalNeta,
    financiacion_activa_iva: financiacionActivaTotalIva,
    financiacion_activa_con_iva: financiacionActivaTotalConIva,
    saldo_total_con_financiacion_actual: Math.round((saldoCapitalActual + financiacionActivaTotalConIva) * 100) / 100,
    financiacion_historica_bonificada_total: comp.financiacion_historica_bonificada_total || 0,
    queda_en_cero_bonificando_financiacion: Boolean((financiacionActivaTotalConIva > 0 || antiCascadaActiva) && Math.abs(montoNum - saldoCapitalActual) <= 5),
    monto_pago_total: montoNum,
    capital_cancelado_total: capitalCanceladoTotal,
    financiacion_neta_cancelada: financiacionNetaCancelada,
    financiacion_iva_cancelada: financiacionIvaCancelada,
    financiacion_con_iva_cancelada: financiacionConIvaCancelada,
    tiene_financiacion_imputada: financiacionConIvaCancelada > 0,
    devoluciones_pendientes_nc: comp.devoluciones_pendientes_nc || {
      tiene_pendientes: false,
      cantidad_items: 0,
      tiene_monto_estimado: false,
      monto_estimado_total_con_iva: 0,
      saldo_capital_estimado_post_nc: saldoCapitalActual,
      items: []
    },
    detalles_comprobantes: detallesComprobantes
  };
}

module.exports = {
  calcularComposicionSaldo,
  simularImputacionPago,
  resolverPuntoCero,
  clasificarOrigenFiscalCapa,
  resolverModoFinanciacionDefault,
  normalizarFechaCorteAR,
  normalizarFechaVigenciaYmd,
  resolverEstadoComodinesAnio,
  aFechaCalendarioAR,
  anioCalendarioAR,
  UMBRAL_MINIMO_FACTURACION_FINANCIACION,
  VENTANA_CIERRE_REMANENTE_DIAS,
  FECHA_VIGENCIA_COMODINES_DEFAULT
};
