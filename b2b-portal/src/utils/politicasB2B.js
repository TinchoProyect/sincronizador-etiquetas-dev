// filepath: b2b-portal/src/utils/politicasB2B.js
import { supabase } from '../supabaseClient';

let cachedPolitica = null;
let cachedProfileKey = null;

let cachedOfertas = null;
let cachedOfertasKey = null;

/**
 * Consulta las ofertas dinámicas activas y cuotas remanentes para el perfil
 */
export async function fetchOfertasB2B(profile) {
  if (!profile) return {};

  const listasIds = Array.isArray(profile.listas_precios) ? profile.listas_precios : [];
  if (listasIds.length === 0) return {};

  const profileKey = `${profile.cliente_id}_${listasIds.join(',')}`;
  if (cachedOfertas && cachedOfertasKey === profileKey) {
    return cachedOfertas;
  }

  // 1. Intentar consultar Supabase Cloud (si la tabla existe)
  try {
    const { data, error } = await supabase
      .from('clientes_b2b_ofertas_activas')
      .select('*')
      .eq('activo', true)
      .eq('estado', 'ACTIVA')
      .gt('cuota_disponible', 0);

    if (!error && data && data.length > 0) {
      const mapaArticulosOferta = {};
      const clienteIdStr = String(profile.cliente_id || '').trim().toUpperCase();

      for (const ofr of data) {
        // Verificar si la oferta aplica a alguna de las listas del cliente
        const aplicaLista = ofr.listas_ids && ofr.listas_ids.some(lid => listasIds.includes(lid));
        if (!aplicaLista) continue;

        // Verificar excepciones
        if (Array.isArray(ofr.excepciones)) {
          const exc = ofr.excepciones.find(e => {
            const eId = String(e.cliente_id || '').trim().toUpperCase();
            const eCode = String(e.codigo_bunker_cliente || '').trim().toUpperCase();
            return eId === clienteIdStr || eCode === clienteIdStr;
          });
          if (exc && exc.tipo_excepcion === 'EXCLUIDO') continue;
        }

        // Mapear artículos participantes
        for (const art of ofr.articulos || []) {
          mapaArticulosOferta[art.articulo_numero] = {
            oferta_id: ofr.oferta_id,
            titulo: ofr.titulo,
            descripcion: ofr.descripcion,
            descuento_porcentaje: parseFloat(ofr.descuento_porcentaje) || 5.0,
            cuota_disponible: parseFloat(ofr.cuota_disponible) || 0,
            condicion_cierre: ofr.condicion_cierre,
            fecha_fin: ofr.fecha_fin,
            unidad_cuota: ofr.unidad_cuota,
            factor_conversion_cuota: parseFloat(art.factor_conversion_cuota) || 1.0,
            precio_fijo_oferta: art.precio_fijo_oferta ? parseFloat(art.precio_fijo_oferta) : null
          };
        }
      }

      if (Object.keys(mapaArticulosOferta).length > 0) {
        cachedOfertas = mapaArticulosOferta;
        cachedOfertasKey = profileKey;
        console.log(`✅ [OFERTAS-B2B] ${Object.keys(mapaArticulosOferta).length} artículo(s) con oferta activa cargados desde Supabase.`);
        return cachedOfertas;
      }
    }
  } catch (err) {
    console.warn('ℹ️ [OFERTAS-B2B] Supabase no disponible, intentando backend local:', err.message);
  }

  // 2. Fallback resiliente: Consultar endpoint local (/api/ofertas-dinamicas/contexto)
  try {
    const primerLista = listasIds[0];
    const clienteParam = encodeURIComponent(profile.cliente_id || '');
    const urlLocal = `/api/ofertas-dinamicas/contexto?cliente_id=${clienteParam}&lista_id=${primerLista}`;
    
    let res = null;
    try {
      res = await fetch(urlLocal);
    } catch {
      res = await fetch(`http://localhost:3000${urlLocal}`);
    }

    if (res && res.ok) {
      const json = await res.json();
      if (json.success && json.data && Object.keys(json.data).length > 0) {
        cachedOfertas = json.data;
        cachedOfertasKey = profileKey;
        console.log(`✅ [OFERTAS-B2B] ${Object.keys(json.data).length} artículo(s) con oferta activa cargados desde Backend Local.`);
        return cachedOfertas;
      }
    }
  } catch (errLocal) {
    console.warn('⚠️ [OFERTAS-B2B] Fallo al consultar ofertas en backend local:', errLocal.message);
  }

  return {};
}

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

export function calcularReferenciaConIvaB2B(montoNeto, alicuota = 21) {
  const neto = Number(montoNeto) || 0;
  const alic = Number.isFinite(Number(alicuota)) ? Number(alicuota) : 21;
  return Math.round(neto * (1 + alic / 100));
}

function fmtMonedaEntera(valor) {
  const num = Number(valor) || 0;
  const esEntero = Math.abs(num - Math.round(num)) < 0.005;
  return '$' + num.toLocaleString('es-AR', {
    minimumFractionDigits: esEntero ? 0 : 2,
    maximumFractionDigits: esEntero ? 0 : 2
  });
}

function fmtMonedaDec(valor) {
  const num = Number(valor) || 0;
  return '$' + num.toLocaleString('es-AR', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  });
}

export function tienePoliticaVolumenActivaB2B(politica, profile = null) {
  if (!politica || politica.activo === false) return false;
  const tramos = (Array.isArray(politica.tramos) ? politica.tramos : []).filter(
    t => (parseFloat(t.monto_minimo) || 0) > 0 && (parseFloat(t.descuento_porcentaje ?? t.porcentaje_descuento) || 0) > 0
  );
  if (tramos.length === 0) return false;

  if (Array.isArray(politica.excepciones) && profile?.cliente_id) {
    const clienteIdStr = String(profile.cliente_id || '').trim().toUpperCase();
    const cleanNum = clienteIdStr.replace(/[^0-9]/g, '');
    const exc = politica.excepciones.find(e => {
      const excId = String(e.cliente_id || '').trim().toUpperCase();
      const excCode = String(e.codigo_bunker_cliente || '').trim().toUpperCase();
      return excId === clienteIdStr || excCode === clienteIdStr || (cleanNum && excId === cleanNum);
    });
    if (exc && exc.tipo_excepcion === 'EXCLUIDO') return false;
  }
  return true;
}

export function formatearLeyendaPoliticaB2B(politica, { mostrarSinIva = false, incluirCondiciones = true } = {}) {
  if (!tienePoliticaVolumenActivaB2B(politica)) return null;
  const tramos = [...politica.tramos]
    .filter(t => (parseFloat(t.monto_minimo) || 0) > 0 && (parseFloat(t.descuento_porcentaje ?? t.porcentaje_descuento) || 0) > 0)
    .sort((a, b) => parseFloat(a.monto_minimo) - parseFloat(b.monto_minimo));
  if (tramos.length === 0) return null;

  const t0 = tramos[0];
  const pct = parseFloat(t0.descuento_porcentaje ?? t0.porcentaje_descuento) || 0;
  const min = parseFloat(t0.monto_minimo) || 0;
  const minFmt = fmtMonedaEntera(min);
  const aplicaSobre = String(politica.aplica_sobre || 'NETO').toUpperCase();

  let umbralTxt = '';
  if (aplicaSobre === 'BRUTO') {
    umbralTxt = `${minFmt} finales (c/IVA)`;
  } else if (mostrarSinIva) {
    umbralTxt = `${minFmt} netos (antes de IVA)`;
  } else {
    const refConIva = fmtMonedaEntera(calcularReferenciaConIvaB2B(min, 21));
    umbralTxt = `${minFmt} netos antes de IVA (equiv. aprox. ${refConIva} final c/IVA 21%; varía según alícuota 10,5%/21%)`;
  }

  const cond = [];
  if (incluirCondiciones) {
    if (politica.exige_saldo_cero !== false) cond.push('cuenta al día (saldo $0)');
    if (politica.no_acumulable !== false) cond.push('no acumulable con ofertas');
  }
  return `${pct}% OFF en compras mayores a ${umbralTxt}${cond.length ? ` (${cond.join(' · ')})` : ''}`;
}

export function formatearAvancePoliticaB2B(evalRes, { mostrarSinIva = false } = {}) {
  if (!evalRes) {
    return { titulo: '', progresoTxt: '', faltaTxt: '', aplicadoTxt: '', notaSaldo: '' };
  }
  const esBaseNeto = evalRes.esBaseNeto !== false;
  const metaFmt = fmtMonedaEntera(evalRes.umbralObjetivo || 0);
  const subNetoFmt = fmtMonedaDec(evalRes.subtotalNeto || 0);
  const subBrutoFmt = fmtMonedaDec(evalRes.subtotalBruto || 0);
  const faltaFmt = fmtMonedaDec(evalRes.faltaParaProximo || 0);
  const faltaConIvaRefFmt = fmtMonedaEntera(
    evalRes.faltaParaProximoConIvaRef ?? calcularReferenciaConIvaB2B(evalRes.faltaParaProximo || 0, 21)
  );
  const notaSaldo = (evalRes.saldoNoVerificado && !evalRes.bloqueadoPorSaldo)
    ? ' · Sujeto a cuenta al día (saldo $0)'
    : '';

  if (!esBaseNeto) {
    return {
      progresoTxt: `Llevás ${subBrutoFmt} de ${metaFmt} finales`,
      faltaTxt: `Agregá ${faltaFmt} finales para activar el ${evalRes.proximoPorcentaje}% OFF${notaSaldo}`,
      aplicadoTxt: `Meta alcanzada (${subBrutoFmt} ≥ ${metaFmt} finales)${notaSaldo}`,
      notaSaldo
    };
  }

  if (mostrarSinIva) {
    return {
      progresoTxt: `Subtotal neto: ${subNetoFmt} / Meta: ${metaFmt} netos`,
      faltaTxt: `Agregá ${faltaFmt} netos más para activar el ${evalRes.proximoPorcentaje}% OFF${notaSaldo}`,
      aplicadoTxt: `Subtotal neto: ${subNetoFmt} ≥ ${metaFmt} netos${notaSaldo}`,
      notaSaldo
    };
  }

  return {
    progresoTxt: `Llevás ${subNetoFmt} netos de ${metaFmt} netos`,
    faltaTxt: `Agregá ${faltaFmt} netos (~${faltaConIvaRefFmt} final c/IVA 21%) para activar el ${evalRes.proximoPorcentaje}% OFF${notaSaldo}`,
    aplicadoTxt: `Subtotal neto: ${subNetoFmt} ≥ ${metaFmt} netos${notaSaldo}`,
    notaSaldo
  };
}

/**
 * Consulta la política comercial activa para las listas de precios del perfil
 */
export async function fetchPoliticaB2B(profile) {
  if (!profile) return null;

  if (profile.cliente_id === 'LAB-DEMO') {
    const isLocalHost = typeof window !== 'undefined' && ['localhost', '127.0.0.1'].includes(String(window.location.hostname || '').toLowerCase());
    if (isLocalHost) {
      try {
        const res = await fetch('/api/presupuestos/politicas/lista/5').catch(() => null)
          || await fetch('http://localhost:3003/api/presupuestos/politicas/lista/5').catch(() => null);
        if (res && res.ok) {
          const json = await res.json();
          if (json.success && json.data) {
            return {
              ...json.data,
              lista_id: 5,
              lista_nombre: 'Dietetica',
              saldo_cliente: 0,
              saldo_verificado: true,
              excepciones: []
            };
          }
        }
      } catch (_) {}
    }
    return null;
  }

  const listasIds = Array.isArray(profile.listas_precios) ? profile.listas_precios.map(Number).filter(Number.isFinite) : [];
  if (listasIds.length === 0) return null;

  const profileKey = `${profile.cliente_id}_${listasIds.join(',')}`;
  if (cachedPolitica && cachedProfileKey === profileKey) {
    return cachedPolitica;
  }

  try {
    const { data, error } = await supabase
      .from('clientes_b2b_politicas_comerciales')
      .select('*')
      .eq('activo', true);

    if (error) {
      if (error.code === 'PGRST205' || error.message?.includes('does not exist')) {
        console.warn('ℹ️ [POLITICAS-B2B] Tabla clientes_b2b_politicas_comerciales no disponible aún en Supabase.');
      } else {
        console.warn('⚠️ [POLITICAS-B2B] Error al consultar políticas comerciales:', error.message);
      }
    } else if (Array.isArray(data) && data.length > 0) {
      const matching = data.filter(p =>
        p.aplica_a_todas === true
        || listasIds.includes(Number(p.lista_id))
        || (Array.isArray(p.listas_ids) && p.listas_ids.some(id => listasIds.includes(Number(id))))
      );
      if (matching.length > 0) {
        cachedPolitica = matching[0];
        cachedProfileKey = profileKey;
        console.log('✅ [POLITICAS-B2B] Política comercial activa cargada:', cachedPolitica.nombre);
      }
    }
  } catch (err) {
    console.warn('⚠️ [POLITICAS-B2B] Fallo de red consultando políticas:', err.message);
  }

  // 2. Fallback resiliente: Consultar endpoint local (/api/presupuestos/politicas/cliente/:id)
  if (!cachedPolitica || cachedProfileKey !== profileKey) {
    try {
      const clienteParam = encodeURIComponent(profile.cliente_id || '');
      const urlLocal = `/api/presupuestos/politicas/cliente/${clienteParam}`;
      let res = null;
      try {
        res = await fetch(urlLocal);
      } catch {
        res = await fetch(`http://localhost:3000${urlLocal}`).catch(() => null)
           || await fetch(`http://localhost:3003${urlLocal}`).catch(() => null);
      }
      if (res && res.ok) {
        const json = await res.json();
        if (json.success && json.data && json.data.politica) {
          cachedPolitica = {
            ...json.data.politica,
            lista_id: json.data.lista_id,
            lista_nombre: json.data.lista_nombre,
            saldo_cliente: parseFloat(json.data.saldo_cuenta_corriente) || 0,
            saldo_verificado: true,
            excepciones: json.data.excepcion ? [json.data.excepcion] : []
          };
          cachedProfileKey = profileKey;
          console.log('✅ [POLITICAS-B2B] Política comercial cargada desde Backend Local:', cachedPolitica.nombre);
        }
      }
    } catch (errLocal) {
      console.warn('⚠️ [POLITICAS-B2B] Fallo al consultar política en backend local:', errLocal.message);
    }
  }

  // 3. Consultar saldo actual de la cuenta corriente si aún no está asignado
  if (cachedPolitica && typeof cachedPolitica.saldo_cliente !== 'number' && profile?.cliente_id) {
    try {
      const { data: ccData } = await supabase
        .from('clientes_b2b_cuentas_corrientes')
        .select('saldo')
        .eq('cliente_id', profile.cliente_id)
        .order('created_at', { ascending: false })
        .order('local_movimiento_id', { ascending: false })
        .limit(1);
      if (ccData && ccData.length > 0) {
        cachedPolitica.saldo_cliente = parseFloat(ccData[0].saldo) || 0;
      } else {
        cachedPolitica.saldo_cliente = 0;
      }
    } catch (e) {
      cachedPolitica.saldo_cliente = 0;
    }
  }

  return cachedPolitica || null;
}

/**
 * Evalúa reactivamente el carrito contra la política comercial
 * Paridad matemática exacta con syncB2BPedidos.js:
 *   valor1 = round2(precio1 / (1 + alic)) -> netoTotal = round2(valor1 * cant)
 */
export function evaluarPoliticaB2B(politica, cart = [], profile = null) {
  let subtotalBruto = 0;
  let subtotalNeto = 0;
  let subtotalOfertas = 0;
  let subtotalOfertasNeto = 0;

  for (const item of cart) {
    const ivaRaw = parseFloat(item.iva_porcentaje);
    const ivaPct = Number.isFinite(ivaRaw) ? ivaRaw : 21;
    const alic = ivaPct / 100;
    const cant = parseFloat(item.cantidad) || 0;
    const pUnitRaw = parseFloat(item.precio_unitario ?? item.precio_final ?? 0);

    let lineaBruto = 0;
    let lineaNeto = 0;
    if (pUnitRaw > 0 && cant > 0) {
      const precio1 = round2(pUnitRaw);
      const valor1 = round2(precio1 / (1 + alic));
      lineaBruto = round2(precio1 * cant);
      lineaNeto = round2(valor1 * cant);
    } else {
      lineaBruto = round2(parseFloat(item.subtotal) || 0);
      lineaNeto = round2(lineaBruto / (1 + alic));
    }

    subtotalBruto = round2(subtotalBruto + lineaBruto);
    subtotalNeto = round2(subtotalNeto + lineaNeto);

    if (item.es_oferta) {
      subtotalOfertas = round2(subtotalOfertas + lineaBruto);
      subtotalOfertasNeto = round2(subtotalOfertasNeto + lineaNeto);
    }
  }

  const baseBonificable = Math.max(0, round2(subtotalBruto - subtotalOfertas));
  const baseBonificableNeto = Math.max(0, round2(subtotalNeto - subtotalOfertasNeto));

  if (!politica || !Array.isArray(politica.tramos) || politica.tramos.length === 0 || cart.length === 0) {
    return {
      aplica: false,
      porcentaje: 0,
      montoDescuento: 0,
      montoDescuentoNeto: 0,
      subtotalNeto,
      subtotalBruto,
      subtotalOfertas,
      subtotalOfertasNeto,
      baseBonificable,
      baseBonificableNeto,
      totalEstimado: subtotalBruto,
      totalEstimadoNeto: subtotalNeto,
      tramoActual: null,
      proximoTramo: null,
      umbralObjetivo: 0,
      esBaseNeto: true,
      faltaParaProximo: 0,
      faltaParaProximoConIvaRef: 0,
      proximoPorcentaje: 0,
      saldoNoVerificado: false,
      mensaje: null
    };
  }

  const saldoNoVerificado = Boolean(politica.saldo_no_verificado || politica.saldo_verificado === false);
  const esBaseNeto = String(politica.aplica_sobre || 'NETO').toUpperCase() !== 'BRUTO';

  // 1. Verificar excepciones de cliente
  if (Array.isArray(politica.excepciones) && profile) {
    const clienteIdStr = String(profile.cliente_id || '').trim().toUpperCase();
    const cleanNum = clienteIdStr.replace(/[^0-9]/g, '');

    const excepcion = politica.excepciones.find(exc => {
      const excId = String(exc.cliente_id || '').trim().toUpperCase();
      const excCode = String(exc.codigo_bunker_cliente || '').trim().toUpperCase();
      return excId === clienteIdStr || excCode === clienteIdStr || (cleanNum && excId === cleanNum);
    });

    if (excepcion) {
      if (excepcion.tipo_excepcion === 'EXCLUIDO') {
        return {
          aplica: false,
          porcentaje: 0,
          montoDescuento: 0,
          montoDescuentoNeto: 0,
          subtotalNeto,
          subtotalBruto,
          subtotalOfertas,
          subtotalOfertasNeto,
          baseBonificable,
          baseBonificableNeto,
          totalEstimado: subtotalBruto,
          totalEstimadoNeto: subtotalNeto,
          esExcluido: true,
          umbralObjetivo: 0,
          esBaseNeto,
          faltaParaProximo: 0,
          faltaParaProximoConIvaRef: 0,
          proximoPorcentaje: 0,
          saldoNoVerificado,
          motivo: excepcion.motivo,
          mensaje: `Cliente con bonificaciones excluidas${excepcion.motivo ? ': ' + excepcion.motivo : ''}`
        };
      } else if (excepcion.tipo_excepcion === 'PORCENTAJE_FIJO') {
        const fijo = parseFloat(excepcion.descuento_fijo) || 0;
        const monto = round2(baseBonificable * (fijo / 100));
        const montoNeto = round2(baseBonificableNeto * (fijo / 100));
        return {
          aplica: true,
          porcentaje: fijo,
          montoDescuento: monto,
          montoDescuentoNeto: montoNeto,
          subtotalNeto,
          subtotalBruto,
          subtotalOfertas,
          subtotalOfertasNeto,
          baseBonificable,
          baseBonificableNeto,
          totalEstimado: round2(subtotalBruto - monto),
          totalEstimadoNeto: round2(subtotalNeto - montoNeto),
          esFijo: true,
          umbralObjetivo: 0,
          esBaseNeto,
          faltaParaProximo: 0,
          faltaParaProximoConIvaRef: 0,
          proximoPorcentaje: 0,
          saldoNoVerificado,
          motivo: excepcion.motivo,
          etiqueta: 'Bonificación fija acordada',
          mensaje: `Bonificación especial acordada del ${fijo}%`
        };
      }
    }
  }

  // 1b. Condición Comercial: Exigencia de cuenta al día (saldo cero con tolerancia configurable, default $500)
  const exigeSaldoCero = politica.exige_saldo_cero !== false;
  const tolRaw = parseFloat(politica.tolerancia_saldo);
  const toleranciaSaldo = Number.isFinite(tolRaw) ? tolRaw : 500.00;
  const saldoActual = (typeof politica.saldo_cliente === 'number')
    ? politica.saldo_cliente
    : (parseFloat(profile?.saldo || profile?.saldo_actual || 0) || 0);

  const saldoBloqueante = saldoActual > toleranciaSaldo;

  if (exigeSaldoCero && saldoBloqueante) {
    const tramosOrdenados = [...politica.tramos].sort((a, b) => parseFloat(a.monto_minimo) - parseFloat(b.monto_minimo));
    const primerTramo = tramosOrdenados[0] || null;
    const descPotencial = primerTramo ? (parseFloat(primerTramo.descuento_porcentaje) || 0) : 0;
    const saldoFmt = saldoActual.toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const tolFmt = toleranciaSaldo.toLocaleString('es-AR');

    return {
      aplica: false,
      bloqueadoPorSaldo: true,
      saldoActual,
      toleranciaSaldo,
      porcentaje: 0,
      montoDescuento: 0,
      montoDescuentoNeto: 0,
      subtotalNeto,
      subtotalBruto,
      subtotalOfertas,
      subtotalOfertasNeto,
      baseBonificable,
      baseBonificableNeto,
      totalEstimado: subtotalBruto,
      totalEstimadoNeto: subtotalNeto,
      tramoActual: null,
      proximoTramo: null,
      umbralObjetivo: parseFloat(primerTramo?.monto_minimo) || 0,
      esBaseNeto,
      faltaParaProximo: 0,
      faltaParaProximoConIvaRef: 0,
      proximoPorcentaje: descPotencial,
      saldoNoVerificado: false,
      etiqueta: 'Descuento retenido por saldo pendiente',
      motivo: `Saldo pendiente de $${saldoFmt} en cuenta corriente`,
      mensaje: `Para acceder${descPotencial > 0 ? ` al ${descPotencial}% de bonificación por volumen` : ' a bonificaciones'}, debe regularizar o cancelar el saldo pendiente en su cuenta corriente ($${saldoFmt}). Tolerancia: $${tolFmt}.`
    };
  }

  // 2. Determinar base de evaluación para el umbral (NETO o BRUTO, incluye la oferta)
  const montoBase = esBaseNeto ? subtotalNeto : subtotalBruto;
  const tramos = [...politica.tramos].sort((a, b) => parseFloat(a.monto_minimo) - parseFloat(b.monto_minimo));

  let tramoActual = null;
  let proximoTramo = null;

  for (const t of tramos) {
    const min = parseFloat(t.monto_minimo) || 0;
    const max = (t.monto_maximo !== null && t.monto_maximo !== undefined && t.monto_maximo !== '')
      ? parseFloat(t.monto_maximo) : Infinity;

    if (montoBase >= min) {
      if (montoBase <= max || max === Infinity) {
        tramoActual = t;
      }
    } else if (!proximoTramo && montoBase < min) {
      proximoTramo = t;
    }
  }

  if (tramoActual) {
    const descPct = parseFloat(tramoActual.descuento_porcentaje) || 0;
    const montoDesc = round2(baseBonificable * (descPct / 100));
    const montoDescNeto = round2(baseBonificableNeto * (descPct / 100));
    const faltaProximo = proximoTramo ? Math.max(0, round2(parseFloat(proximoTramo.monto_minimo) - montoBase)) : 0;
    const umbralObj = parseFloat((proximoTramo || tramoActual).monto_minimo) || 0;

    return {
      aplica: true,
      porcentaje: descPct,
      montoDescuento: montoDesc,
      montoDescuentoNeto: montoDescNeto,
      subtotalNeto,
      subtotalBruto,
      subtotalOfertas,
      subtotalOfertasNeto,
      baseBonificable,
      baseBonificableNeto,
      totalEstimado: round2(subtotalBruto - montoDesc),
      totalEstimadoNeto: round2(subtotalNeto - montoDescNeto),
      tramoActual,
      proximoTramo,
      umbralObjetivo: umbralObj,
      esBaseNeto,
      faltaParaProximo: faltaProximo,
      faltaParaProximoConIvaRef: esBaseNeto ? round2(faltaProximo * 1.21) : faltaProximo,
      proximoPorcentaje: proximoTramo ? parseFloat(proximoTramo.descuento_porcentaje) : 0,
      saldoNoVerificado,
      etiqueta: subtotalOfertas > 0 ? `${tramoActual.etiqueta || politica.nombre} (sobre artículos estándar)` : (tramoActual.etiqueta || politica.nombre),
      aplicaSobre: politica.aplica_sobre
    };
  } else {
    const primerTramo = tramos[0];
    const falta = primerTramo ? Math.max(0, round2(parseFloat(primerTramo.monto_minimo) - montoBase)) : 0;
    const proximoPct = primerTramo ? (parseFloat(primerTramo.descuento_porcentaje) || 0) : 0;
    const umbralObj = parseFloat(primerTramo?.monto_minimo) || 0;

    return {
      aplica: false,
      porcentaje: 0,
      montoDescuento: 0,
      montoDescuentoNeto: 0,
      subtotalNeto,
      subtotalBruto,
      subtotalOfertas,
      subtotalOfertasNeto,
      baseBonificable,
      baseBonificableNeto,
      totalEstimado: subtotalBruto,
      totalEstimadoNeto: subtotalNeto,
      tramoActual: null,
      proximoTramo: primerTramo,
      umbralObjetivo: umbralObj,
      esBaseNeto,
      faltaParaProximo: falta,
      faltaParaProximoConIvaRef: esBaseNeto ? round2(falta * 1.21) : falta,
      proximoPorcentaje: proximoPct,
      saldoNoVerificado,
      etiqueta: primerTramo?.etiqueta || politica.nombre,
      aplicaSobre: politica.aplica_sobre
    };
  }
}
