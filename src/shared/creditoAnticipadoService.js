'use strict';

/**
 * Servicio Central SSOT — Doble Candado Adaptativo, Estado PENDIENTE_LIBERACION
 * y Carril de Pago Anticipado aislado del FIFO de Cuenta Principal.
 *
 * Usado de forma unificada por:
 *  - Presupuestos (estadoCuentaPresupuestoService, rutas de liberación, guardas 409)
 *  - Facturación / Cuentas Bancarias (conciliación Galicia, guardia mutua, auto-destrabe CC, aislamiento FIFO)
 *  - Producción (guarda 409 antes de Armar_Pedido / Pedido_Listo / Retira_Deposito)
 *  - Logística (bloqueo_entrega efectivo para reparto/entrega)
 */

const { asegurarEsquemaCreditoAnticipado } = require('./creditoAnticipadoSchemaHelper');
const { normalizarMonto2Dec, formatMontoAR } = require('./presupuestoEstadoCuentaHelper');
const {
    resolverDestinoContableClienteBunker,
    obtenerOCrearCuentaPrincipalBunker
} = require('./nodosCuentaUnificadaHelper');

// === Constantes rectoras del Doble Candado Adaptativo (calibradas con la cartera real 180d) ===
const MULTIPLICADOR_VOLUMEN_MENSUAL = 1.5;
const CUPO_PISO_ESTANDAR = 250000;
const REDONDEO_CUPO_PASO = 50000;
const DIAS_CORTE_ANTIGUEDAD = 30;
const DIAS_ALERTA_ANTIGUEDAD = 21;
const UMBRAL_CAPA_SIGNIFICATIVA = 15000;
const TOLERANCIA_AUTO_DESTRABE_CC = 2000;
const TOLERANCIA_CONCILIACION_ANTICIPADO = 500;

function getLogisticaEngines() {
    return {
        composicionSaldoService: require('../logistica/services/composicionSaldoService'),
        salvavidasService: require('../logistica/services/salvavidasService'),
        portalB2BAccesoService: require('../logistica/services/portalB2BAccesoService')
    };
}

function getCuentasBancariasService() {
    return require('../facturacion/services/cuentasBancariasService');
}

function getPoliticasDescuentoService() {
    return require('../presupuestos/services/politicasDescuentoService');
}

const TIPOS_EXCLUIDOS_VOLUMEN_180D = [
    'SALDO_INICIAL',
    'AJUSTE',
    'INTERES',
    'PAGO_A_CLIENTE',
    'AJUSTE_REDONDEO',
    'AJUSTE_MANUAL',
    'AJUSTE_AUTOMATICO'
];

const MESES_CORTOS_ES = ['Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun', 'Jul', 'Ago', 'Sep', 'Oct', 'Nov', 'Dic'];

function formatearMesYmCorto(ym = '') {
    const m = /^(\d{4})-(\d{2})$/.exec(String(ym || ''));
    if (!m) return String(ym || '');
    const idx = parseInt(m[2], 10) - 1;
    const mes = MESES_CORTOS_ES[idx] || m[2];
    return `${mes} ${m[1]}`;
}

function formatearFechaCortaARDesdeIso(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    try {
        return new Intl.DateTimeFormat('es-AR', {
            timeZone: 'America/Argentina/Buenos_Aires',
            day: '2-digit',
            month: '2-digit',
            year: 'numeric'
        }).format(d);
    } catch (_) {
        const dd = String(d.getDate()).padStart(2, '0');
        const mm = String(d.getMonth() + 1).padStart(2, '0');
        return `${dd}/${mm}/${d.getFullYear()}`;
    }
}

async function recalcularSaldoCCEnTransaccion(ccId, dbClient) {
    const resCC = await dbClient.query(
        `SELECT saldo_apertura FROM public.factura_cuentas_corrientes WHERE id = $1`,
        [ccId]
    );
    const saldoApertura = resCC.rows.length > 0 ? parseFloat(resCC.rows[0].saldo_apertura) || 0 : 0;
    const resMovs = await dbClient.query(
        `SELECT id, tipo_movimiento, monto
         FROM public.factura_cuenta_corriente_movimientos
         WHERE cuenta_corriente_id = $1
         ORDER BY fecha_movimiento ASC, id ASC`,
        [ccId]
    );
    let saldoAcumulado = saldoApertura;
    for (const mov of resMovs.rows) {
        const monto = parseFloat(mov.monto) || 0;
        if (mov.tipo_movimiento === 'DEBITO') {
            saldoAcumulado += monto;
        } else if (mov.tipo_movimiento === 'CREDITO') {
            saldoAcumulado -= monto;
        }
        saldoAcumulado = parseFloat(saldoAcumulado.toFixed(2));
        await dbClient.query(
            `UPDATE public.factura_cuenta_corriente_movimientos
             SET saldo_resultante = $1
             WHERE id = $2`,
            [saldoAcumulado, mov.id]
        );
    }
    await dbClient.query(
        `UPDATE public.factura_cuentas_corrientes
         SET saldo = $1, actualizada_en = CURRENT_TIMESTAMP
         WHERE id = $2`,
        [saldoAcumulado, ccId]
    );
    return saldoAcumulado;
}

/**
 * Calcula totales exactos línea por línea siguiendo la misma fórmula de AFIP
 * (`presupuestoFacturaService.js` → `mapearItems`), soportando:
 *  - descuentoGlobalFrac (ej: 0.05 = 5%)
 *  - extraPorcentajePorLinea (para modo LINEAS_REGULARES con no_acumulable)
 */
function calcularTotalesAfipLineaALinea(detalles = [], { descuentoGlobalFrac = 0, extraPctRegulares = 0, idsRegularesSet = null } = {}) {
    let subtotalBaseSinDesc = 0;
    let netoTotal = 0;
    let ivaTotal = 0;
    let iva21 = 0;
    let iva105 = 0;

    for (const d of detalles) {
        const qty = parseFloat(d.cantidad) || 0;
        const pUnit = parseFloat(d.valor1) || 0;
        const ivaFactorRaw = parseFloat(d.camp2) || 0;
        const ivaFactor = (ivaFactorRaw > 0 && ivaFactorRaw <= 1) ? ivaFactorRaw : 0;
        const baseLinea = qty * pUnit;
        subtotalBaseSinDesc += baseLinea;

        const descAdicPct = parseFloat(d.descuento_adicional) || 0;
        const aplicaExtra = extraPctRegulares > 0 && (!idsRegularesSet || idsRegularesSet.has(Number(d.id)));
        const descTotalPct = Math.min(100, (descuentoGlobalFrac * 100) + descAdicPct + (aplicaExtra ? extraPctRegulares : 0));
        const descTotalFrac = descTotalPct / 100;

        const impNeto = Math.round(baseLinea * (1 - descTotalFrac) * 100) / 100;
        const impIva = Math.round(impNeto * ivaFactor * 100) / 100;

        netoTotal += impNeto;
        ivaTotal += impIva;
        if (Math.abs(ivaFactor - 0.21) < 0.002) {
            iva21 += impIva;
        } else if (Math.abs(ivaFactor - 0.105) < 0.002) {
            iva105 += impIva;
        } else if (ivaFactor > 0) {
            iva21 += impIva;
        }
    }

    const subtotalNetoBase = normalizarMonto2Dec(subtotalBaseSinDesc);
    const netoNorm = normalizarMonto2Dec(netoTotal);
    const ivaNorm = normalizarMonto2Dec(ivaTotal);
    return {
        subtotal_neto_base: subtotalNetoBase,
        neto_total: netoNorm,
        iva_21: normalizarMonto2Dec(iva21),
        iva_105: normalizarMonto2Dec(iva105),
        iva_total: ivaNorm,
        final_total: normalizarMonto2Dec(netoNorm + ivaNorm)
    };
}

function redondearCupo(monto) {
    const num = Number(monto);
    if (!Number.isFinite(num) || num <= 0) return CUPO_PISO_ESTANDAR;
    return Math.round(num / REDONDEO_CUPO_PASO) * REDONDEO_CUPO_PASO;
}

function calcularTotalPresupuestoDesdeDetalles(presupuesto, detalles = []) {
    const descRaw = parseFloat(presupuesto?.descuento) || 0;
    const descuentoDecimal = descRaw > 1 ? descRaw / 100 : descRaw;
    const descuentoPorcentaje = descuentoDecimal * 100;

    let subtotalGeneral = 0;
    let montoDescuentosEspeciales = 0;
    let iva21Total = 0;
    let iva105Total = 0;

    for (const item of detalles) {
        const cantidad = parseFloat(item.cantidad) || 0;
        const valor1 = parseFloat(item.valor1) || 0;
        const camp2 = parseFloat(item.camp2) || 0;
        const descEsp = parseFloat(item.descuento_adicional) || 0;

        const subtotalLinea = cantidad * valor1;
        subtotalGeneral += subtotalLinea;
        if (descEsp > 0) {
            montoDescuentosEspeciales += subtotalLinea * (descEsp / 100);
        }

        const descTotalLinea = (descuentoPorcentaje + descEsp) / 100;
        const baseLinea = descTotalLinea > 0 ? subtotalLinea * (1 - descTotalLinea) : subtotalLinea;
        const ivaLinea = baseLinea * camp2;

        if (Math.abs(camp2 - 0.210) < 0.001) {
            iva21Total += ivaLinea;
        } else if (Math.abs(camp2 - 0.105) < 0.001) {
            iva105Total += ivaLinea;
        } else if (camp2 > 0) {
            iva21Total += ivaLinea;
        }
    }

    const montoDescuentoGeneral = subtotalGeneral * descuentoDecimal;
    const baseConDescuento = subtotalGeneral - montoDescuentoGeneral - montoDescuentosEspeciales;
    return normalizarMonto2Dec(baseConDescuento + iva21Total + iva105Total);
}

/**
 * Evalúa el Doble Candado Adaptativo para un cliente Búnker y un presupuesto dado.
 * Strictly read-only (no modifica estado ni persiste sombra).
 */
async function evaluarCupoYEstadoCreditoCliente({
    db,
    ccId,
    bunkerCliente = {},
    saldoCapital = 0,
    financiacionConIva = 0,
    saldoConsolidado = 0,
    mostrarFinanciacion = false,
    esModoSombra = false,
    esExcluido = false,
    capasRaw = [],
    montoPresupuesto = 0,
    fechaCorte = null
}) {
    await asegurarEsquemaCreditoAnticipado(db);

    const refNowMs = fechaCorte ? new Date(fechaCorte).getTime() : Date.now();
    const refNowIso = new Date(refNowMs).toISOString();
    const resVol = await db.query(
        `SELECT
            COALESCE(SUM(m.monto) FILTER (
                WHERE m.tipo_movimiento = 'DEBITO'
                  AND m.fecha_movimiento >= ($2::timestamptz - INTERVAL '180 days')
                  AND m.fecha_movimiento <= $2::timestamptz
                  AND UPPER(COALESCE(m.tipo_comprobante, '')) <> ALL($3::text[])
            ), 0)::numeric(14,2) AS deb_180,
            COUNT(*) FILTER (
                WHERE m.tipo_movimiento = 'DEBITO'
                  AND m.fecha_movimiento >= ($2::timestamptz - INTERVAL '180 days')
                  AND m.fecha_movimiento <= $2::timestamptz
                  AND UPPER(COALESCE(m.tipo_comprobante, '')) <> ALL($3::text[])
            )::int AS cnt_180,
            MIN(m.fecha_movimiento) FILTER (
                WHERE m.tipo_movimiento = 'DEBITO'
                  AND m.fecha_movimiento >= ($2::timestamptz - INTERVAL '180 days')
                  AND m.fecha_movimiento <= $2::timestamptz
                  AND UPPER(COALESCE(m.tipo_comprobante, '')) <> ALL($3::text[])
            ) AS primer_mov_180d,
            MIN(m.fecha_movimiento) AS primer_mov
         FROM public.factura_cuenta_corriente_movimientos m
         WHERE m.cuenta_corriente_id = $1`,
        [ccId, refNowIso, TIPOS_EXCLUIDOS_VOLUMEN_180D]
    );
    const resMeses = await db.query(
        `SELECT
            TO_CHAR(m.fecha_movimiento AT TIME ZONE 'America/Argentina/Buenos_Aires', 'YYYY-MM') AS mes_ym,
            COUNT(*)::int AS cant_comprobantes,
            COALESCE(SUM(m.monto), 0)::numeric(14,2) AS total_mes
         FROM public.factura_cuenta_corriente_movimientos m
         WHERE m.cuenta_corriente_id = $1
           AND m.tipo_movimiento = 'DEBITO'
           AND m.fecha_movimiento >= ($2::timestamptz - INTERVAL '180 days')
           AND m.fecha_movimiento <= $2::timestamptz
           AND UPPER(COALESCE(m.tipo_comprobante, '')) <> ALL($3::text[])
         GROUP BY 1
         ORDER BY 1 ASC`,
        [ccId, refNowIso, TIPOS_EXCLUIDOS_VOLUMEN_180D]
    );
    const desgloseMensual180d = (resMeses.rows || []).map(r => ({
        mes_ym: r.mes_ym,
        mes_label: formatearMesYmCorto(r.mes_ym),
        cant_comprobantes: parseInt(r.cant_comprobantes, 10) || 0,
        total_mes: normalizarMonto2Dec(r.total_mes || 0)
    }));
    const volRow = resVol.rows[0] || {};
    const deb180 = Number(volRow.deb_180 || 0);
    const cnt180 = parseInt(volRow.cnt_180, 10) || 0;
    const diasHist = volRow.primer_mov
        ? Math.max(0, (refNowMs - new Date(volRow.primer_mov).getTime()) / 86400000)
        : 0;
    const mesesHistorial = volRow.primer_mov
        ? parseFloat(Math.max(1, Math.min(6, diasHist / 30)).toFixed(1))
        : 1;
    const volumenMensual180d = normalizarMonto2Dec(deb180 / mesesHistorial);
    const ventana180DesdeIso = new Date(refNowMs - (180 * 86400000)).toISOString();

    const tieneHistorialSuficiente = cnt180 >= 2 && volumenMensual180d > 0;
    const cupoAutomatico = tieneHistorialSuficiente
        ? redondearCupo(Math.max(CUPO_PISO_ESTANDAR, volumenMensual180d * MULTIPLICADOR_VOLUMEN_MENSUAL))
        : CUPO_PISO_ESTANDAR;

    const limiteManualRaw = bunkerCliente?.limite_credito_manual;
    const tieneManual = limiteManualRaw !== null && limiteManualRaw !== undefined && limiteManualRaw !== '' && Number.isFinite(Number(limiteManualRaw)) && Number(limiteManualRaw) > 0;
    const cupoVigente = tieneManual ? normalizarMonto2Dec(Number(limiteManualRaw)) : cupoAutomatico;
    const cupoOrigen = tieneManual
        ? 'MANUAL'
        : (tieneHistorialSuficiente && cupoAutomatico > CUPO_PISO_ESTANDAR ? 'AUTOMATICO' : 'PISO_ESTANDAR');

    const exentoCorte = Boolean(bunkerCliente?.excepcion_corte_credito);
    const motivoExcepcionCredito = bunkerCliente?.motivo_excepcion_credito || null;

    // Blindaje Modo Sombra / Excluido: jamás mezclar financiación simulada
    const capNorm = normalizarMonto2Dec(saldoCapital);
    const finPermitida = Boolean(mostrarFinanciacion && !esModoSombra && !esExcluido && Number(financiacionConIva) > 0.005);
    const finNorm = finPermitida ? normalizarMonto2Dec(financiacionConIva) : 0;
    const saldoBase = finPermitida
        ? normalizarMonto2Dec(capNorm + finNorm)
        : capNorm;
    const montoPresuNorm = normalizarMonto2Dec(montoPresupuesto);
    const saldoProyectado = normalizarMonto2Dec(saldoBase + montoPresuNorm);

    // Evaluar antigüedad SOLO sobre capas significativas (>= $ 15.000)
    const listaCapas = Array.isArray(capasRaw) ? capasRaw : [];
    let maxDiasSig = 0;
    let cantCapasVenc30 = 0;
    let montoVenc30Cap = 0;
    let montoVenc30Fin = 0;

    for (const c of listaCapas) {
        const capC = normalizarMonto2Dec(c.capital_pendiente ?? c.monto_pendiente ?? 0);
        const diasC = parseInt(c.antiguedad_dias, 10) || 0;
        if (capC >= UMBRAL_CAPA_SIGNIFICATIVA) {
            if (diasC > maxDiasSig) maxDiasSig = diasC;
            if (diasC >= DIAS_CORTE_ANTIGUEDAD) {
                cantCapasVenc30 += 1;
                montoVenc30Cap += capC;
                if (finPermitida) {
                    montoVenc30Fin += normalizarMonto2Dec(c.interes_financiacion_con_iva || 0);
                }
            }
        }
    }
    montoVenc30Cap = normalizarMonto2Dec(montoVenc30Cap);
    montoVenc30Fin = normalizarMonto2Dec(montoVenc30Fin);
    const montoVenc30Total = normalizarMonto2Dec(montoVenc30Cap + montoVenc30Fin);

    const excesoCupo = saldoProyectado > cupoVigente + 0.005
        ? normalizarMonto2Dec(saldoProyectado - cupoVigente)
        : 0;
    const excedeMonto = excesoCupo > 0.005;
    const excedeAntiguedad = cantCapasVenc30 > 0;

    let motivoCorte = null;
    if (excedeMonto && excedeAntiguedad) motivoCorte = 'MONTO_Y_ANTIGUEDAD';
    else if (excedeAntiguedad) motivoCorte = 'ANTIGUEDAD';
    else if (excedeMonto) motivoCorte = 'MONTO';

    const minimoEncuadreCc = normalizarMonto2Dec(Math.max(excesoCupo, montoVenc30Total));

    let nivelRiesgo = 'NORMAL';
    if (exentoCorte) {
        nivelRiesgo = 'EXENTO';
    } else if (excedeMonto || excedeAntiguedad) {
        nivelRiesgo = 'CORTE';
    } else if (saldoProyectado >= cupoVigente * 0.75 || maxDiasSig >= DIAS_ALERTA_ANTIGUEDAD) {
        nivelRiesgo = 'ALERTA';
    }

    return {
        cc_id: ccId,
        deb_180d: normalizarMonto2Dec(deb180),
        cnt_compras_180d: cnt180,
        meses_historial: parseFloat(mesesHistorial.toFixed(1)),
        volumen_mensual_180d: volumenMensual180d,
        desglose_mensual_180d: desgloseMensual180d,
        ventana_180d_desde: formatearFechaCortaARDesdeIso(ventana180DesdeIso),
        ventana_180d_hasta: formatearFechaCortaARDesdeIso(refNowIso),
        fecha_primer_mov_180d: formatearFechaCortaARDesdeIso(volRow.primer_mov_180d),
        fecha_primer_mov_global: formatearFechaCortaARDesdeIso(volRow.primer_mov),
        tipos_excluidos_180d: TIPOS_EXCLUIDOS_VOLUMEN_180D,
        multiplicador_volumen: MULTIPLICADOR_VOLUMEN_MENSUAL,
        cupo_piso_estandar: CUPO_PISO_ESTANDAR,
        cupo_automatico: cupoAutomatico,
        limite_credito_manual: tieneManual ? normalizarMonto2Dec(Number(limiteManualRaw)) : null,
        cupo_vigente: cupoVigente,
        cupo_origen: cupoOrigen,
        exento_corte_credito: exentoCorte,
        motivo_excepcion_credito: motivoExcepcionCredito,
        dias_corte_antiguedad: DIAS_CORTE_ANTIGUEDAD,
        dias_alerta_antiguedad: DIAS_ALERTA_ANTIGUEDAD,
        umbral_capa_significativa: UMBRAL_CAPA_SIGNIFICATIVA,
        max_dias_significativo: maxDiasSig,
        cant_capas_venc30: cantCapasVenc30,
        monto_vencido_30d_capital: montoVenc30Cap,
        monto_vencido_30d_financiacion: montoVenc30Fin,
        monto_vencido_30d: montoVenc30Total,
        saldo_base_evaluado: saldoBase,
        monto_presupuesto_evaluado: montoPresuNorm,
        saldo_proyectado: saldoProyectado,
        porcentaje_uso_proyectado: cupoVigente > 0 ? parseFloat(((saldoProyectado / cupoVigente) * 100).toFixed(1)) : 0,
        exceso_cupo: excesoCupo,
        minimo_encuadre_cc: minimoEncuadreCc,
        excede_monto: excedeMonto,
        excede_antiguedad: excedeAntiguedad,
        motivo_corte: motivoCorte,
        nivel_riesgo: nivelRiesgo
    };
}

/**
 * Resuelve datos base de un presupuesto + cliente Búnker + cuenta principal para transiciones y conciliación.
 */
async function obtenerContextoPresupuestoCredito(presupuestoId, db) {
    await asegurarEsquemaCreditoAnticipado(db);
    const pid = parseInt(presupuestoId, 10);
    if (!Number.isInteger(pid) || pid <= 0) {
        const err = new Error('ID de presupuesto inválido');
        err.statusCode = 400;
        throw err;
    }

    const resP = await db.query(
        `SELECT p.id, p.id_presupuesto_ext, p.id_cliente, p.fecha, p.estado, p.secuencia,
                p.tipo_comprobante, p.descuento, p.factura_id, p.activo,
                p.bloqueo_entrega, p.modalidad_cobro, p.estado_liberacion_credito, p.liberacion_credito_meta,
                bc.id AS bunker_cliente_id, bc.codigo_bunker_cliente, bc.cliente_nombre, bc.razon_social,
                bc.limite_credito_manual, bc.excepcion_corte_credito, bc.motivo_excepcion_credito
         FROM public.presupuestos p
         LEFT JOIN public.clientes c ON (
             CASE WHEN TRIM(p.id_cliente) ~ '^[0-9]+$' AND LENGTH(TRIM(p.id_cliente)) < 10
                  THEN c.cliente_id = CAST(TRIM(p.id_cliente) AS integer)
                  ELSE false END
         )
         LEFT JOIN LATERAL (
             SELECT bc_inner.*
             FROM public.bunker_clientes bc_inner
             WHERE (
                 c.cliente_id IS NOT NULL AND (
                     bc_inner.lomas_soft_id = LPAD(c.cliente_id::text, 4, '0')
                     OR bc_inner.lomas_soft_id = c.cliente_id::text
                     OR bc_inner.id = c.cliente_id
                 )
             )
             OR (
                 TRIM(p.id_cliente) ~ '^[0-9]+$' AND LENGTH(TRIM(p.id_cliente)) < 10 AND (
                     bc_inner.lomas_soft_id = LPAD(TRIM(p.id_cliente), 4, '0')
                     OR bc_inner.lomas_soft_id = TRIM(p.id_cliente)
                 )
             )
             OR bc_inner.codigo_bunker_cliente = TRIM(p.id_cliente)
             ORDER BY (bc_inner.codigo_bunker_cliente = TRIM(p.id_cliente)) DESC, bc_inner.id ASC
             LIMIT 1
         ) bc ON true
         WHERE p.id = $1
         LIMIT 1`,
        [pid]
    );
    if (resP.rows.length === 0) {
        const err = new Error(`Presupuesto #${pid} no encontrado`);
        err.statusCode = 404;
        throw err;
    }
    const p = resP.rows[0];
    const detRes = await db.query(
        `SELECT id, cantidad, valor1, camp2, descuento_adicional
         FROM public.presupuestos_detalles
         WHERE id_presupuesto = $1
         ORDER BY id ASC`,
        [pid]
    );
    const totalPresupuesto = calcularTotalPresupuestoDesdeDetalles(p, detRes.rows);

    const cobrosRes = await db.query(
        `SELECT COALESCE(SUM(monto_aplicado), 0)::numeric(14,2) AS total_aplicado,
                COUNT(*)::int AS cant_cobros
         FROM public.presupuestos_cobros_anticipados
         WHERE presupuesto_id = $1 AND estado = 'APLICADO'`,
        [pid]
    );
    const totalAnticipado = normalizarMonto2Dec(cobrosRes.rows[0]?.total_aplicado || 0);
    const cantCobrosAnt = parseInt(cobrosRes.rows[0]?.cant_cobros, 10) || 0;

    return {
        presupuesto: p,
        detalles: detRes.rows,
        totalPresupuesto,
        totalAnticipado,
        cantCobrosAnt
    };
}

/**
 * Evalúa si un presupuesto califica para el beneficio comercial (ej: 5% OFF por volumen)
 * bajo la vía de PAGO ANTICIPADO, levantando ÚNICAMENTE `exige_saldo_cero`.
 * Calcula totales exactos línea por línea alineados con AFIP (`mapearItems`).
 * Estrictamente solo lectura.
 */
async function evaluarBeneficioPagoAnticipadoPresupuesto(presupuestoIdOrRow, detallesOptional = null, db) {
    let p = null;
    let detalles = Array.isArray(detallesOptional) ? detallesOptional : null;

    if (presupuestoIdOrRow && typeof presupuestoIdOrRow === 'object' && presupuestoIdOrRow.id) {
        p = presupuestoIdOrRow;
    } else {
        const pid = parseInt(presupuestoIdOrRow, 10);
        if (!Number.isInteger(pid) || pid <= 0) {
            return { tiene_politica: false, califica: false, porcentaje: 0 };
        }
        const ctx = await obtenerContextoPresupuestoCredito(pid, db);
        p = ctx.presupuesto;
        if (!detalles) detalles = ctx.detalles;
    }

    if (!detalles) {
        const detRes = await db.query(
            `SELECT id, cantidad, valor1, camp2, descuento_adicional
             FROM public.presupuestos_detalles
             WHERE id_presupuesto = $1
             ORDER BY id ASC`,
            [p.id]
        );
        detalles = detRes.rows;
    }

    if (!p.bunker_cliente_id || !Array.isArray(detalles) || detalles.length === 0) {
        return { tiene_politica: false, califica: false, porcentaje: 0 };
    }

    const descRaw = parseFloat(p.descuento) || 0;
    const descActualFrac = descRaw > 1 ? descRaw / 100 : descRaw;
    const yaTieneDescuentoGlobal = descActualFrac > 0.0001;
    const metaDescAnt = (p.liberacion_credito_meta && typeof p.liberacion_credito_meta === 'object')
        ? p.liberacion_credito_meta.descuento_anticipado_aplicado
        : null;
    const descuentoYaAplicadoPorAnticipado = Boolean(metaDescAnt && metaDescAnt.aplicado === true);

    const normales = calcularTotalesAfipLineaALinea(detalles, { descuentoGlobalFrac: descActualFrac });

    // Calcular subtotal de ofertas existentes (para no_acumulable)
    let subtotalOfertasNeto = 0;
    let subtotalOfertasBruto = 0;
    const detalleIdsRegulares = [];
    let cantLineasConDescAdic = 0;

    for (const d of detalles) {
        const qty = parseFloat(d.cantidad) || 0;
        const pUnit = parseFloat(d.valor1) || 0;
        const ivaFactorRaw = parseFloat(d.camp2) || 0;
        const ivaFactor = (ivaFactorRaw > 0 && ivaFactorRaw <= 1) ? ivaFactorRaw : 0;
        const baseLinea = qty * pUnit;
        const descAdicPct = parseFloat(d.descuento_adicional) || 0;
        if (descAdicPct > 0.0001) {
            cantLineasConDescAdic += 1;
            const netoLine = baseLinea * (1 - descAdicPct / 100);
            subtotalOfertasNeto += baseLinea;
            subtotalOfertasBruto += netoLine * (1 + ivaFactor);
        } else if (d.id !== undefined && d.id !== null) {
            detalleIdsRegulares.push(Number(d.id));
        }
    }

    const PoliticasDescuentoService = getPoliticasDescuentoService();
    const evalPol = await PoliticasDescuentoService.evaluarDescuento({
        clienteId: p.bunker_cliente_id,
        subtotalNeto: normales.subtotal_neto_base,
        subtotalBruto: normales.final_total,
        subtotalOfertasNeto: normalizarMonto2Dec(subtotalOfertasNeto),
        subtotalOfertasBruto: normalizarMonto2Dec(subtotalOfertasBruto),
        esPagoAnticipado: true
    }, db);

    const tienePolitica = Boolean(evalPol && evalPol.politica_id);
    if (!tienePolitica) {
        return {
            tiene_politica: false,
            califica: false,
            ya_tiene_descuento: yaTieneDescuentoGlobal || descuentoYaAplicadoPorAnticipado,
            descuento_ya_aplicado_anticipado: descuentoYaAplicadoPorAnticipado,
            total_normal: normales.final_total,
            neto_normal: normales.neto_total,
            iva_normal: normales.iva_total,
            porcentaje: 0
        };
    }

    const noAcumulable = evalPol.no_acumulable !== false;
    const porcentaje = parseFloat(evalPol.descuento_porcentaje) || 0;
    const esExcluido = evalPol.tipo_excepcion === 'EXCLUIDO';
    const hayLineasRegulares = detalleIdsRegulares.length > 0 || cantLineasConDescAdic === 0;
    const califica = Boolean(
        !esExcluido
        && !yaTieneDescuentoGlobal
        && !descuentoYaAplicadoPorAnticipado
        && evalPol.aplica
        && porcentaje > 0
        && (!noAcumulable || hayLineasRegulares)
    );

    const modoAplicacion = (noAcumulable && cantLineasConDescAdic > 0) ? 'LINEAS_REGULARES' : 'GLOBAL';

    if (califica) {
        const idsSet = new Set(detalleIdsRegulares);
        const descontados = modoAplicacion === 'LINEAS_REGULARES'
            ? calcularTotalesAfipLineaALinea(detalles, {
                descuentoGlobalFrac: descActualFrac,
                extraPctRegulares: porcentaje,
                idsRegularesSet: idsSet
            })
            : calcularTotalesAfipLineaALinea(detalles, {
                descuentoGlobalFrac: Math.min(1, descActualFrac + (porcentaje / 100))
            });

        const ahorroTotal = normalizarMonto2Dec(Math.max(0, normales.final_total - descontados.final_total));
        return {
            tiene_politica: true,
            politica_id: evalPol.politica_id,
            politica_nombre: evalPol.politica_nombre || 'Bonificación por Volumen',
            aplica_sobre: evalPol.aplica_sobre || 'NETO',
            no_acumulable: noAcumulable,
            califica: ahorroTotal > 0.01,
            ya_tiene_descuento: false,
            descuento_ya_aplicado_anticipado: false,
            exige_saldo_cero_omitido: Boolean(evalPol.exige_saldo_cero_omitido),
            modo_aplicacion: modoAplicacion,
            detalle_ids_regulares: modoAplicacion === 'LINEAS_REGULARES' ? detalleIdsRegulares : [],
            cant_lineas_con_desc_adic: cantLineasConDescAdic,
            porcentaje,
            porcentaje_decimal: parseFloat((porcentaje / 100).toFixed(4)),
            subtotal_neto_base: normales.subtotal_neto_base,
            neto_normal: normales.neto_total,
            iva_normal: normales.iva_total,
            total_normal: normales.final_total,
            neto_con_descuento: descontados.neto_total,
            iva_con_descuento: descontados.iva_total,
            iva_21_con_descuento: descontados.iva_21,
            iva_105_con_descuento: descontados.iva_105,
            total_con_descuento: descontados.final_total,
            ahorro_total: ahorroTotal,
            umbral_neto: evalPol.tramo_actual?.monto_minimo || 0,
            iva_efectivo_ratio: normales.subtotal_neto_base > 0
                ? parseFloat((normales.final_total / normales.subtotal_neto_base).toFixed(4))
                : 1.21
        };
    }

    // No califica (ya tiene descuento, excluido o aún por debajo del umbral)
    const prox = evalPol.proximo_tramo || null;
    const umbralNeto = prox ? parseFloat(prox.monto_minimo) || 0 : 0;
    const pctPotencial = prox ? parseFloat(prox.descuento_porcentaje) || 0 : 0;
    const aplicaSobre = String(evalPol.aplica_sobre || 'NETO').toUpperCase();
    const baseEval = aplicaSobre === 'BRUTO' ? normales.final_total : normales.subtotal_neto_base;
    const faltanteNeto = umbralNeto > 0 ? normalizarMonto2Dec(Math.max(0, umbralNeto - baseEval)) : 0;
    const ivaEfectivoRatio = normales.subtotal_neto_base > 0
        ? parseFloat((normales.final_total / normales.subtotal_neto_base).toFixed(4))
        : 1.21;
    const faltanteFinalAprox = normalizarMonto2Dec(
        aplicaSobre === 'BRUTO' ? faltanteNeto : (faltanteNeto * ivaEfectivoRatio)
    );
    const mostrarFaltanteExacto = Boolean(
        !esExcluido
        && !yaTieneDescuentoGlobal
        && !descuentoYaAplicadoPorAnticipado
        && umbralNeto > 0
        && faltanteNeto > 0.01
        && faltanteNeto <= umbralNeto * 0.35
    );

    return {
        tiene_politica: true,
        politica_id: evalPol.politica_id,
        politica_nombre: evalPol.politica_nombre || 'Bonificación por Volumen',
        aplica_sobre: aplicaSobre,
        no_acumulable: noAcumulable,
        califica: false,
        es_excluido: esExcluido,
        ya_tiene_descuento: yaTieneDescuentoGlobal || descuentoYaAplicadoPorAnticipado,
        descuento_ya_aplicado_anticipado: descuentoYaAplicadoPorAnticipado,
        porcentaje: descuentoYaAplicadoPorAnticipado ? (parseFloat(metaDescAnt.porcentaje) || 0) : 0,
        subtotal_neto_base: normales.subtotal_neto_base,
        neto_normal: normales.neto_total,
        iva_normal: normales.iva_total,
        total_normal: normales.final_total,
        total_con_descuento: normales.final_total,
        ahorro_total: 0,
        umbral_neto: umbralNeto,
        porcentaje_potencial: pctPotencial,
        faltante_neto: faltanteNeto,
        iva_efectivo_ratio: ivaEfectivoRatio,
        faltante_final_aprox: faltanteFinalAprox,
        mostrar_faltante_exacto: mostrarFaltanteExacto
    };
}

/**
 * Activa la espera de liberación (`PENDIENTE_LIBERACION`) con traba antes de Armar_Pedido y entrega.
 */
async function activarEsperaLiberacion(presupuestoId, { responsable = 'Operador LAMDA', nota = null } = {}, db) {
    const ctx = await obtenerContextoPresupuestoCredito(presupuestoId, db);
    const p = ctx.presupuesto;
    if (p.factura_id) {
        const err = new Error(`El presupuesto #${p.id} ya está facturado; no corresponde activar espera de liberación.`);
        err.statusCode = 409;
        throw err;
    }
    if (/anulado/i.test(String(p.estado || ''))) {
        const err = new Error(`El presupuesto #${p.id} está anulado.`);
        err.statusCode = 409;
        throw err;
    }

    const metaPrev = p.liberacion_credito_meta && typeof p.liberacion_credito_meta === 'object' ? p.liberacion_credito_meta : {};
    const metaNew = {
        ...metaPrev,
        activado_en: new Date().toISOString(),
        activado_por: responsable,
        nota_activacion: nota || null,
        total_presupuesto_snapshot: ctx.totalPresupuesto
    };

    const upd = await db.query(
        `UPDATE public.presupuestos
         SET estado_liberacion_credito = 'PENDIENTE_LIBERACION',
             modalidad_cobro = 'CUENTA_CORRIENTE',
             bloqueo_entrega = true,
             liberacion_credito_meta = $2::jsonb
         WHERE id = $1
         RETURNING id, estado_liberacion_credito, modalidad_cobro, bloqueo_entrega, liberacion_credito_meta`,
        [p.id, JSON.stringify(metaNew)]
    );
    return upd.rows[0];
}

/**
 * Autorización excepcional puntual de Dirección para liberar en Cuenta Corriente.
 */
async function autorizarExcepcionDireccion(presupuestoId, { responsable = 'Dirección LAMDA', motivo = null } = {}, db) {
    const ctx = await obtenerContextoPresupuestoCredito(presupuestoId, db);
    const p = ctx.presupuesto;
    const metaPrev = p.liberacion_credito_meta && typeof p.liberacion_credito_meta === 'object' ? p.liberacion_credito_meta : {};
    const metaNew = {
        ...metaPrev,
        liberado_por: 'EXCEPCION_DIRECCION',
        excepcion_autorizada_en: new Date().toISOString(),
        excepcion_autorizada_por: responsable,
        excepcion_motivo: motivo || 'Autorizado por Dirección en Cuenta Corriente'
    };

    const upd = await db.query(
        `UPDATE public.presupuestos
         SET estado_liberacion_credito = 'EXCEPCION_DIRECCION',
             modalidad_cobro = 'CUENTA_CORRIENTE',
             bloqueo_entrega = false,
             liberacion_credito_meta = $2::jsonb
         WHERE id = $1
         RETURNING id, estado_liberacion_credito, modalidad_cobro, bloqueo_entrega, liberacion_credito_meta`,
        [p.id, JSON.stringify(metaNew)]
    );
    return upd.rows[0];
}

/**
 * Quita la espera de liberación solo si no existen cobros anticipados aplicados.
 */
async function quitarEsperaLiberacion(presupuestoId, { responsable = 'Operador LAMDA' } = {}, db) {
    const ctx = await obtenerContextoPresupuestoCredito(presupuestoId, db);
    const p = ctx.presupuesto;
    if (ctx.cantCobrosAnt > 0) {
        const err = new Error(`El presupuesto #${p.id} tiene ${ctx.cantCobrosAnt} cobro(s) anticipado(s) vinculado(s) por ${formatMontoAR(ctx.totalAnticipado)}. Desvinculá primero la transferencia en Cuentas Bancarias.`);
        err.statusCode = 409;
        err.code = 'TIENE_COBROS_ANTICIPADOS';
        throw err;
    }

    const metaPrev = p.liberacion_credito_meta && typeof p.liberacion_credito_meta === 'object' ? p.liberacion_credito_meta : {};
    const metaNew = {
        ...metaPrev,
        espera_quitada_en: new Date().toISOString(),
        espera_quitada_por: responsable
    };

    const upd = await db.query(
        `UPDATE public.presupuestos
         SET estado_liberacion_credito = NULL,
             modalidad_cobro = 'CUENTA_CORRIENTE',
             bloqueo_entrega = false,
             liberacion_credito_meta = $2::jsonb
         WHERE id = $1
         RETURNING id, estado_liberacion_credito, modalidad_cobro, bloqueo_entrega, liberacion_credito_meta`,
        [p.id, JSON.stringify(metaNew)]
    );
    return upd.rows[0];
}

/**
 * Vía A: Al imputar un cobro a Cuenta Principal, re-evalúa todos los pedidos
 * PENDIENTE_LIBERACION del cliente y destraba automáticamente los que ya encuadran.
 */
async function reevaluarYDestrabarPedidosPendientesPorCliente(codigoBunkerCliente, db, meta = {}) {
    await asegurarEsquemaCreditoAnticipado(db);
    if (!codigoBunkerCliente) return { destrabados: [], aun_pendientes: [] };

    const destCuenta = await resolverDestinoContableClienteBunker(db, { codigoBunkerCliente });
    const codigoPrincipal = destCuenta.unificada && destCuenta.madreCodigoBunker
        ? destCuenta.madreCodigoBunker
        : codigoBunkerCliente;

    const cc = await obtenerOCrearCuentaPrincipalBunker(db, codigoPrincipal, {
        crearSiNoExiste: false,
        forUpdate: false
    });
    if (!cc) return { destrabados: [], aun_pendientes: [] };

    // Buscar todos los códigos de cliente asociados (por si hay subcuentas unificadas o lomas_soft_id)
    const cliRes = await db.query(
        `SELECT id, codigo_bunker_cliente, lomas_soft_id, limite_credito_manual, excepcion_corte_credito, motivo_excepcion_credito
         FROM public.bunker_clientes
         WHERE codigo_bunker_cliente = $1
         LIMIT 1`,
        [codigoPrincipal]
    );
    const cli = cliRes.rows[0];
    if (!cli) return { destrabados: [], aun_pendientes: [] };

    const lomasTrim = cli.lomas_soft_id ? String(cli.lomas_soft_id).trim().replace(/^0+/, '') : '';
    const pendRes = await db.query(
        `SELECT p.id, p.id_cliente, p.descuento, p.liberacion_credito_meta
         FROM public.presupuestos p
         WHERE p.activo = true
           AND p.estado_liberacion_credito = 'PENDIENTE_LIBERACION'
           AND NOT (COALESCE(p.estado, '') ~* 'anulado')
           AND (
               TRIM(p.id_cliente) = $1
               OR ($2 <> '' AND LTRIM(TRIM(p.id_cliente), '0') = $2)
               OR ($3 <> '' AND TRIM(p.id_cliente) = $3)
           )
         ORDER BY p.id ASC`,
        [codigoPrincipal, lomasTrim, cli.lomas_soft_id || '']
    );
    if (pendRes.rows.length === 0) return { destrabados: [], aun_pendientes: [] };

    const { composicionSaldoService, salvavidasService, portalB2BAccesoService } = getLogisticaEngines();
    const comp = await composicionSaldoService.calcularComposicionSaldo(cc.id, db);
    const salv = await salvavidasService.calcularSimulacionCuenta(cc.id, { persistir_sombra: false }, db);
    const saldoInfo = portalB2BAccesoService.calcularResumenSaldoConsolidado(cc, salv, true);
    const modoSwitch = String(saldoInfo.modoSwitch || 'ACTIVO').toUpperCase();
    const esModoSombra = Boolean(saldoInfo.esModoSombra || modoSwitch === 'SOMBRA');
    const esExcluido = modoSwitch === 'EXCLUIDO';
    const tieneFinHab = Boolean(saldoInfo.tieneSalvavidasHabilitado && !esModoSombra && !esExcluido);
    const mostrarFin = Boolean(saldoInfo.tieneFinanciacionActiva && !esModoSombra && !esExcluido);
    const capasRaw = (tieneFinHab && Array.isArray(salv?.capas_simuladas) && salv.capas_simuladas.length > 0)
        ? salv.capas_simuladas
        : (Array.isArray(comp?.capas) ? comp.capas : []);

    const destrabados = [];
    const aunPendientes = [];

    for (const pr of pendRes.rows) {
        const detRes = await db.query(
            `SELECT cantidad, valor1, camp2, descuento_adicional
             FROM public.presupuestos_detalles
             WHERE id_presupuesto = $1`,
            [pr.id]
        );
        const totalPresu = calcularTotalPresupuestoDesdeDetalles(pr, detRes.rows);

        const ev = await evaluarCupoYEstadoCreditoCliente({
            db,
            ccId: cc.id,
            bunkerCliente: cli,
            saldoCapital: saldoInfo.saldoCapital,
            financiacionConIva: mostrarFin ? saldoInfo.financiacionActivaConIva : 0,
            saldoConsolidado: saldoInfo.saldoConsolidado,
            mostrarFinanciacion: mostrarFin,
            esModoSombra,
            esExcluido,
            capasRaw,
            montoPresupuesto: totalPresu
        });

        const encuadra = ev.exento_corte_credito || (
            ev.cant_capas_venc30 === 0 &&
            ev.saldo_proyectado <= ev.cupo_vigente + TOLERANCIA_AUTO_DESTRABE_CC
        );

        if (encuadra) {
            const metaPrev = pr.liberacion_credito_meta && typeof pr.liberacion_credito_meta === 'object' ? pr.liberacion_credito_meta : {};
            const metaNew = {
                ...metaPrev,
                liberado_por: 'AUTO_CUENTA_CORRIENTE',
                liberado_en: new Date().toISOString(),
                movimiento_cc_id: meta.movimientoCcId || null,
                motivo_origen: meta.motivoOrigen || 'COBRO_BANCARIO_CC',
                saldo_al_liberar: ev.saldo_base_evaluado,
                proyectado_al_liberar: ev.saldo_proyectado,
                cupo_vigente: ev.cupo_vigente
            };
            await db.query(
                `UPDATE public.presupuestos
                 SET estado_liberacion_credito = 'LIBERADO_CC',
                     modalidad_cobro = 'CUENTA_CORRIENTE',
                     bloqueo_entrega = false,
                     liberacion_credito_meta = $2::jsonb
                 WHERE id = $1`,
                [pr.id, JSON.stringify(metaNew)]
            );
            destrabados.push({
                presupuesto_id: pr.id,
                total_presupuesto: totalPresu,
                saldo_proyectado: ev.saldo_proyectado,
                cupo_vigente: ev.cupo_vigente
            });
        } else {
            aunPendientes.push({
                presupuesto_id: pr.id,
                total_presupuesto: totalPresu,
                minimo_faltante_cc: ev.minimo_encuadre_cc,
                motivo_corte: ev.motivo_corte,
                cupo_vigente: ev.cupo_vigente
            });
        }
    }

    return { destrabados, aun_pendientes: aunPendientes };
}

/**
 * Vía B: Vincula una transferencia bancaria Galicia directamente como Pago Anticipado de un presupuesto,
 * AISLADO 100% de Cuenta Principal y del FIFO. Soporta 1 o varias transferencias parciales.
 */
async function vincularMovimientoBancarioAPedidoAnticipado({
    movimientoBancarioId,
    presupuestoId,
    montoAplicado = null,
    modoDescuentoAnticipado = 'AUTO',
    responsable = 'Cuentas Bancarias LAMDA',
    observaciones = null
}, db) {
    await asegurarEsquemaCreditoAnticipado(db);
    const movId = parseInt(movimientoBancarioId, 10);
    const pid = parseInt(presupuestoId, 10);
    if (!Number.isInteger(movId) || movId <= 0 || !Number.isInteger(pid) || pid <= 0) {
        const err = new Error('Indicá movimiento bancario y presupuesto válidos.');
        err.statusCode = 400;
        throw err;
    }

    const resMov = await db.query(
        `SELECT id, concepto, debito, credito, fecha_movimiento, cuit_extraido, cliente_id, estado_clasificacion
         FROM public.fin_movimientos_bancarios
         WHERE id = $1
         FOR UPDATE`,
        [movId]
    );
    if (resMov.rowCount === 0) {
        const err = new Error(`Movimiento bancario #${movId} no encontrado.`);
        err.statusCode = 404;
        throw err;
    }
    const mov = resMov.rows[0];
    const creditoVal = normalizarMonto2Dec(mov.credito || 0);
    if (creditoVal <= 0) {
        const err = new Error('Solo pueden aplicarse créditos (ingresos) como Pago Anticipado de un pedido.');
        err.statusCode = 400;
        throw err;
    }
    if (mov.cliente_id) {
        const err = new Error(`Este movimiento bancario ya está vinculado al cliente ID ${mov.cliente_id}. Desvinculalo primero si corresponde.`);
        err.statusCode = 409;
        err.code = 'MOVIMIENTO_YA_VINCULADO_CLIENTE';
        throw err;
    }

    // Guardia mutua contra Tiendas Nodos
    try {
        const chkNodo = await db.query(
            `SELECT id FROM public.nodos_pedidos_cobros_banco WHERE movimiento_bancario_id = $1::int LIMIT 1`,
            [movId]
        );
        if (chkNodo.rowCount > 0) {
            const err = new Error('Este movimiento bancario ya está conciliado en Tienda Nodo.');
            err.statusCode = 409;
            err.code = 'MOVIMIENTO_YA_VINCULADO_NODO';
            throw err;
        }
    } catch (eNodo) {
        if (eNodo.statusCode === 409) throw eNodo;
    }

    // Guardia mutua contra otro cobro anticipado activo
    const chkAnt = await db.query(
        `SELECT id, presupuesto_id FROM public.presupuestos_cobros_anticipados
         WHERE movimiento_bancario_id = $1 AND estado = 'APLICADO'
         LIMIT 1`,
        [movId]
    );
    if (chkAnt.rowCount > 0) {
        const err = new Error(`Este movimiento bancario ya está aplicado al Pago Anticipado del Presupuesto #${chkAnt.rows[0].presupuesto_id}.`);
        err.statusCode = 409;
        err.code = 'MOVIMIENTO_YA_VINCULADO_ANTICIPADO';
        throw err;
    }

    const ctx = await obtenerContextoPresupuestoCredito(pid, db);
    const p = ctx.presupuesto;
    if (!p.bunker_cliente_id) {
        const err = new Error(`El presupuesto #${pid} no tiene un cliente Búnker asociado.`);
        err.statusCode = 400;
        throw err;
    }
    if (p.factura_id) {
        const err = new Error(`El presupuesto #${pid} ya fue facturado.`);
        err.statusCode = 409;
        throw err;
    }
    if (/anulado/i.test(String(p.estado || ''))) {
        const err = new Error(`El presupuesto #${pid} está anulado.`);
        err.statusCode = 409;
        throw err;
    }

    const montoNum = (montoAplicado !== null && montoAplicado !== undefined && montoAplicado !== '')
        ? normalizarMonto2Dec(montoAplicado)
        : creditoVal;
    if (montoNum <= 0 || montoNum > creditoVal + 0.01) {
        const err = new Error(`El monto a aplicar (${formatMontoAR(montoNum)}) debe ser mayor a $ 0 y no superar el crédito bancario (${formatMontoAR(creditoVal)}).`);
        err.statusCode = 400;
        throw err;
    }

    const modoDescNorm = String(modoDescuentoAnticipado || 'AUTO').trim().toUpperCase();
    const beneficio = await evaluarBeneficioPagoAnticipadoPresupuesto(p, ctx.detalles, db);
    const aplicaBeneficio = Boolean(beneficio && beneficio.califica && modoDescNorm !== 'SIN_DESCUENTO');
    const totalObjetivo = aplicaBeneficio ? beneficio.total_con_descuento : ctx.totalPresupuesto;
    const totalAcumuladoTentativo = normalizarMonto2Dec(ctx.totalAnticipado + montoNum);

    // Si el cliente califica al 5% OFF y transfirió por encima del monto con descuento (ej. el total sin descuento)
    if (aplicaBeneficio && modoDescNorm === 'AUTO' && totalAcumuladoTentativo > beneficio.total_con_descuento + TOLERANCIA_CONCILIACION_ANTICIPADO) {
        const excedente = normalizarMonto2Dec(totalAcumuladoTentativo - beneficio.total_con_descuento);
        const err = new Error(
            `El cliente califica al ${beneficio.porcentaje}% OFF por Pago Anticipado (${formatMontoAR(beneficio.total_con_descuento)}), ` +
            `pero la transferencia acumula ${formatMontoAR(totalAcumuladoTentativo)} (excedente ${formatMontoAR(excedente)}). ` +
            `Elegí si aplicar el ${beneficio.porcentaje}% OFF y acreditar el excedente en Cuenta Corriente, o conciliar a precio regular.`
        );
        err.statusCode = 409;
        err.code = 'EXCEDENTE_DESCUENTO_ANTICIPADO';
        err.details = {
            presupuesto_id: pid,
            porcentaje: beneficio.porcentaje,
            total_normal: beneficio.total_normal,
            total_con_descuento: beneficio.total_con_descuento,
            ahorro_total: beneficio.ahorro_total,
            monto_movimiento: montoNum,
            ya_aplicado: ctx.totalAnticipado,
            total_acumulado: totalAcumuladoTentativo,
            excedente_a_favor: excedente
        };
        throw err;
    }

    let excedenteACreditarCc = 0;
    let montoRegistroAnticipado = montoNum;
    if (aplicaBeneficio && modoDescNorm === 'APLICAR_CON_EXCEDENTE_CC' && totalAcumuladoTentativo > beneficio.total_con_descuento + 0.01) {
        excedenteACreditarCc = normalizarMonto2Dec(totalAcumuladoTentativo - beneficio.total_con_descuento);
        montoRegistroAnticipado = normalizarMonto2Dec(montoNum - excedenteACreditarCc);
        if (montoRegistroAnticipado <= 0) {
            const err = new Error(`El presupuesto #${pid} ya cubre el importe con ${beneficio.porcentaje}% OFF (${formatMontoAR(beneficio.total_con_descuento)}); imputá esta transferencia directamente a Cuenta Corriente.`);
            err.statusCode = 409;
            err.code = 'EXCEDENTE_SUPERA_TRANSFERENCIA';
            throw err;
        }
    }

    await db.query(
        `INSERT INTO public.presupuestos_cobros_anticipados
            (presupuesto_id, bunker_cliente_id, movimiento_bancario_id, monto_aplicado, estado, observaciones, responsable)
         VALUES ($1, $2, $3, $4, 'APLICADO', $5, $6)`,
        [pid, p.bunker_cliente_id, movId, montoRegistroAnticipado, observaciones || null, responsable]
    );

    await db.query(
        `UPDATE public.fin_movimientos_bancarios
         SET cliente_id = $1,
             estado_clasificacion = 'COBRO_PEDIDO_ANTICIPADO',
             metadata_adicional = COALESCE(metadata_adicional, '{}'::jsonb) || jsonb_build_object(
                 'presupuesto_anticipado_id', $2::int,
                 'origen_pago_anticipado', true,
                 'excedente_acreditado_cc', $4::numeric,
                 'estado_clasificacion_previo', COALESCE(metadata_adicional->>'estado_clasificacion_previo', NULLIF(estado_clasificacion, 'COBRO_PEDIDO_ANTICIPADO'), 'AUTO')
             )
         WHERE id = $3`,
        [p.bunker_cliente_id, pid, movId, excedenteACreditarCc]
    );

    // Aprender alias bancario igual que vincularCliente
    try {
        const datosBancarios = getCuentasBancariasService().extraerDatosBancariosDeConcepto(mov.concepto, mov.cuit_extraido);
        if (datosBancarios?.cuit) {
            await db.query(
                `INSERT INTO public.fin_alias_bancarios_clientes
                    (cliente_id, cuit_origen, cbu_cvu_origen, titular_origen, veces_vinculado, origen)
                 VALUES ($1, $2, $3, $4, 1, 'MANUAL')
                 ON CONFLICT (cliente_id, cuit_origen) WHERE cuit_origen IS NOT NULL
                 DO UPDATE SET
                    veces_vinculado = fin_alias_bancarios_clientes.veces_vinculado + 1,
                    titular_origen = COALESCE(fin_alias_bancarios_clientes.titular_origen, EXCLUDED.titular_origen),
                    cbu_cvu_origen = COALESCE(fin_alias_bancarios_clientes.cbu_cvu_origen, EXCLUDED.cbu_cvu_origen),
                    actualizado_en = CURRENT_TIMESTAMP`,
                [p.bunker_cliente_id, datosBancarios.cuit, datosBancarios.cbu, datosBancarios.titular]
            );
        } else if (datosBancarios?.cbu) {
            await db.query(
                `INSERT INTO public.fin_alias_bancarios_clientes
                    (cliente_id, cuit_origen, cbu_cvu_origen, titular_origen, veces_vinculado, origen)
                 VALUES ($1, NULL, $2, $3, 1, 'MANUAL')
                 ON CONFLICT (cliente_id, cbu_cvu_origen) WHERE cbu_cvu_origen IS NOT NULL
                 DO UPDATE SET
                    veces_vinculado = fin_alias_bancarios_clientes.veces_vinculado + 1,
                    titular_origen = COALESCE(fin_alias_bancarios_clientes.titular_origen, EXCLUDED.titular_origen),
                    actualizado_en = CURRENT_TIMESTAMP`,
                [p.bunker_cliente_id, datosBancarios.cbu, datosBancarios.titular]
            );
        }
    } catch (errAlias) {
        console.warn('⚠️ [CREDITO-ANTICIPADO] No se pudo aprender alias bancario:', errAlias.message);
    }

    const totalAcumulado = normalizarMonto2Dec(ctx.totalAnticipado + montoRegistroAnticipado);
    const faltante = Math.max(0, normalizarMonto2Dec(totalObjetivo - totalAcumulado));
    const completo = totalAcumulado >= totalObjetivo - TOLERANCIA_CONCILIACION_ANTICIPADO;

    const metaPrev = p.liberacion_credito_meta && typeof p.liberacion_credito_meta === 'object' ? p.liberacion_credito_meta : {};
    let metaDescuentoAplicado = null;
    let descuentoAplicadoAhora = false;
    let movimientoCcExcedenteId = null;
    let ccExcedenteId = null;

    if (completo && aplicaBeneficio) {
        const descPrevRaw = parseFloat(p.descuento) || 0;
        const descPrevFrac = descPrevRaw > 1 ? descPrevRaw / 100 : descPrevRaw;

        if (beneficio.modo_aplicacion === 'LINEAS_REGULARES' && beneficio.detalle_ids_regulares.length > 0) {
            const idsSet = new Set(beneficio.detalle_ids_regulares);
            const lineasAnteriores = (ctx.detalles || [])
                .filter(d => idsSet.has(Number(d.id)))
                .map(d => ({ id: Number(d.id), descuento_adicional: parseFloat(d.descuento_adicional) || 0 }));

            await db.query(
                `UPDATE public.presupuestos_detalles
                 SET descuento_adicional = $1
                 WHERE id_presupuesto = $2 AND id = ANY($3::int[])`,
                [beneficio.porcentaje, pid, beneficio.detalle_ids_regulares]
            );
            metaDescuentoAplicado = {
                aplicado: true,
                modo_aplicacion: 'LINEAS_REGULARES',
                porcentaje: beneficio.porcentaje,
                descuento_anterior: descPrevFrac,
                lineas_anteriores: lineasAnteriores,
                total_normal_previo: beneficio.total_normal,
                total_con_descuento: beneficio.total_con_descuento,
                ahorro_total: beneficio.ahorro_total,
                movimiento_bancario_trigger_id: movId,
                aplicado_en: new Date().toISOString()
            };
        } else {
            await db.query(
                `UPDATE public.presupuestos
                 SET descuento = $1
                 WHERE id = $2`,
                [beneficio.porcentaje_decimal, pid]
            );
            metaDescuentoAplicado = {
                aplicado: true,
                modo_aplicacion: 'GLOBAL',
                porcentaje: beneficio.porcentaje,
                descuento_anterior: descPrevFrac,
                lineas_anteriores: [],
                total_normal_previo: beneficio.total_normal,
                total_con_descuento: beneficio.total_con_descuento,
                ahorro_total: beneficio.ahorro_total,
                movimiento_bancario_trigger_id: movId,
                aplicado_en: new Date().toISOString()
            };
        }
        descuentoAplicadoAhora = true;

        // Si el operador eligió APLICAR_CON_EXCEDENTE_CC y quedó excedente real, acreditar en Cuenta Principal
        if (excedenteACreditarCc > 0.01 && p.codigo_bunker_cliente) {
            const dest = await resolverDestinoContableClienteBunker(db, {
                bunkerClienteId: p.bunker_cliente_id,
                codigoBunkerCliente: p.codigo_bunker_cliente
            });
            const codPrincipal = dest.unificada && dest.madreCodigoBunker ? dest.madreCodigoBunker : p.codigo_bunker_cliente;
            const ccDest = await obtenerOCrearCuentaPrincipalBunker(db, codPrincipal, { crearSiNoExiste: true, forUpdate: true });
            if (ccDest?.id) {
                ccExcedenteId = ccDest.id;
                const descExc = `Excedente Pago Anticipado (${beneficio.porcentaje}% OFF) Presupuesto #${pid} [Mov: ${movId}]`;
                const metaExc = {
                    origen: 'EXCEDENTE_PAGO_ANTICIPADO',
                    presupuesto_id: pid,
                    movimiento_bancario_id: movId,
                    ahorro_porcentaje: beneficio.porcentaje,
                    ahorro_total: beneficio.ahorro_total
                };
                const resExc = await db.query(
                    `INSERT INTO public.factura_cuenta_corriente_movimientos (
                        cuenta_corriente_id, tipo_movimiento, monto, saldo_resultante,
                        tipo_comprobante, comprobante_id, descripcion, fecha_movimiento, metadatos
                     ) VALUES ($1, 'CREDITO', $2, 0.00, 'COBRO_BANCARIO', NULL, $3, $4, $5::jsonb)
                     RETURNING id`,
                    [ccDest.id, excedenteACreditarCc, descExc, mov.fecha_movimiento || new Date(), JSON.stringify(metaExc)]
                );
                movimientoCcExcedenteId = resExc.rows[0]?.id || null;
                await recalcularSaldoCCEnTransaccion(ccDest.id, db);
                metaDescuentoAplicado.movimiento_cc_excedente_id = movimientoCcExcedenteId;
                metaDescuentoAplicado.cc_excedente_id = ccExcedenteId;
                metaDescuentoAplicado.excedente_acreditado_cc = excedenteACreditarCc;
            }
        }
    }

    const metaNew = {
        ...metaPrev,
        monto_anticipado_acumulado: totalAcumulado,
        saldo_faltante_anticipado: completo ? 0 : faltante,
        ultimo_movimiento_anticipado_id: movId,
        actualizado_anticipado_en: new Date().toISOString(),
        ...(metaDescuentoAplicado ? { descuento_anticipado_aplicado: metaDescuentoAplicado } : {}),
        ...(modoDescNorm === 'SIN_DESCUENTO' ? { descuento_anticipado_omitido_manual: true } : {}),
        ...(completo ? {
            liberado_por: 'PAGO_ANTICIPADO',
            liberado_en: new Date().toISOString(),
            responsable_conciliacion: responsable
        } : {})
    };

    const nuevoEstado = completo ? 'LIBERADO_ANTICIPADO' : 'PENDIENTE_LIBERACION';
    const nuevaModalidad = completo ? 'PAGO_ANTICIPADO' : 'CUENTA_CORRIENTE';
    const nuevoBloqueo = !completo;

    await db.query(
        `UPDATE public.presupuestos
         SET estado_liberacion_credito = $2,
             modalidad_cobro = $3,
             bloqueo_entrega = $4,
             liberacion_credito_meta = $5::jsonb
         WHERE id = $1`,
        [pid, nuevoEstado, nuevaModalidad, nuevoBloqueo, JSON.stringify(metaNew)]
    );

    return {
        presupuesto_id: pid,
        bunker_cliente_id: p.bunker_cliente_id,
        codigo_bunker_cliente: p.codigo_bunker_cliente,
        movimiento_bancario_id: movId,
        monto_aplicado: montoRegistroAnticipado,
        monto_transferencia_original: montoNum,
        total_presupuesto: ctx.totalPresupuesto,
        total_objetivo: totalObjetivo,
        total_anticipado_acumulado: totalAcumulado,
        faltante_anticipado: completo ? 0 : faltante,
        liberado: completo,
        descuento_anticipado_aplicado: descuentoAplicadoAhora,
        descuento_porcentaje: descuentoAplicadoAhora ? beneficio.porcentaje : 0,
        ahorro_total: descuentoAplicadoAhora ? beneficio.ahorro_total : 0,
        modo_aplicacion_descuento: descuentoAplicadoAhora ? beneficio.modo_aplicacion : null,
        excedente_acreditado_cc: movimientoCcExcedenteId ? excedenteACreditarCc : 0,
        movimiento_cc_excedente_id: movimientoCcExcedenteId,
        estado_liberacion_credito: nuevoEstado,
        modalidad_cobro: nuevaModalidad,
        bloqueo_entrega: nuevoBloqueo
    };
}

/**
 * Desvincula un movimiento bancario de un cobro anticipado, bloqueando si ya se facturó o entregó.
 */
async function desvincularMovimientoBancarioDePedidoAnticipado(movimientoBancarioId, db) {
    await asegurarEsquemaCreditoAnticipado(db);
    const movId = parseInt(movimientoBancarioId, 10);
    if (!Number.isInteger(movId) || movId <= 0) {
        const err = new Error('ID de movimiento bancario inválido.');
        err.statusCode = 400;
        throw err;
    }

    const resCob = await db.query(
        `SELECT ca.id, ca.presupuesto_id, ca.monto_aplicado, ca.bunker_cliente_id,
                p.factura_id, p.estado AS presupuesto_estado, p.liberacion_credito_meta
         FROM public.presupuestos_cobros_anticipados ca
         JOIN public.presupuestos p ON p.id = ca.presupuesto_id
         WHERE ca.movimiento_bancario_id = $1 AND ca.estado = 'APLICADO'
         LIMIT 1
         FOR UPDATE OF ca`,
        [movId]
    );
    if (resCob.rowCount === 0) {
        const err = new Error('Este movimiento no posee un cobro anticipado activo.');
        err.statusCode = 404;
        throw err;
    }
    const cob = resCob.rows[0];
    if (cob.factura_id || String(cob.presupuesto_estado || '').trim() === 'Entregado') {
        const err = new Error(`No se puede desvincular: el presupuesto #${cob.presupuesto_id} ya fue facturado o entregado.`);
        err.statusCode = 409;
        throw err;
    }

    await db.query(
        `UPDATE public.presupuestos_cobros_anticipados
         SET estado = 'DESVINCULADO', actualizado_en = NOW()
         WHERE id = $1`,
        [cob.id]
    );

    await db.query(
        `UPDATE public.fin_movimientos_bancarios
         SET cliente_id = NULL,
             estado_clasificacion = COALESCE(NULLIF(metadata_adicional->>'estado_clasificacion_previo', ''), 'AUTO'),
             metadata_adicional = COALESCE(metadata_adicional, '{}'::jsonb) - 'presupuesto_anticipado_id' - 'origen_pago_anticipado' - 'excedente_acreditado_cc' - 'estado_clasificacion_previo'
         WHERE id = $1`,
        [movId]
    );

    const ctxPrev = await obtenerContextoPresupuestoCredito(cob.presupuesto_id, db);
    const metaPrev = cob.liberacion_credito_meta && typeof cob.liberacion_credito_meta === 'object' ? { ...cob.liberacion_credito_meta } : {};
    const descMeta = metaPrev.descuento_anticipado_aplicado;
    let descuentoRevertido = false;
    let excedenteCcRevertido = 0;

    // Revertir 5% OFF (y excedente acreditado en CC si existió) cuando corresponde
    if (descMeta && descMeta.aplicado === true) {
        const objetivoDesc = Number(descMeta.total_con_descuento) || ctxPrev.totalPresupuesto;
        const debeRevertir = ctxPrev.totalAnticipado < objetivoDesc - TOLERANCIA_CONCILIACION_ANTICIPADO
            || Number(descMeta.movimiento_bancario_trigger_id) === movId;

        if (debeRevertir) {
            if (descMeta.modo_aplicacion === 'LINEAS_REGULARES' && Array.isArray(descMeta.lineas_anteriores)) {
                for (const ln of descMeta.lineas_anteriores) {
                    await db.query(
                        `UPDATE public.presupuestos_detalles
                         SET descuento_adicional = $1
                         WHERE id = $2 AND id_presupuesto = $3`,
                        [parseFloat(ln.descuento_adicional) || 0, Number(ln.id), cob.presupuesto_id]
                    );
                }
            } else {
                const descAnt = Number(descMeta.descuento_anterior) || 0;
                await db.query(
                    `UPDATE public.presupuestos SET descuento = $1 WHERE id = $2`,
                    [descAnt, cob.presupuesto_id]
                );
            }

            if (descMeta.movimiento_cc_excedente_id) {
                const movExcId = Number(descMeta.movimiento_cc_excedente_id);
                const delExc = await db.query(
                    `DELETE FROM public.factura_cuenta_corriente_movimientos WHERE id = $1 RETURNING cuenta_corriente_id, monto`,
                    [movExcId]
                );
                if (delExc.rowCount > 0) {
                    const ccExcId = Number(delExc.rows[0].cuenta_corriente_id || descMeta.cc_excedente_id);
                    excedenteCcRevertido = normalizarMonto2Dec(delExc.rows[0].monto || descMeta.excedente_acreditado_cc || 0);
                    if (ccExcId) {
                        await recalcularSaldoCCEnTransaccion(ccExcId, db);
                    }
                }
            }

            metaPrev.descuento_anticipado_aplicado = {
                ...descMeta,
                aplicado: false,
                revertido_en: new Date().toISOString(),
                revertido_por_mov_id: movId
            };
            descuentoRevertido = true;
        }
    }

    const ctx = descuentoRevertido ? await obtenerContextoPresupuestoCredito(cob.presupuesto_id, db) : ctxPrev;
    const totalRestante = ctx.totalAnticipado;
    const sigueCompleto = totalRestante >= ctx.totalPresupuesto - TOLERANCIA_CONCILIACION_ANTICIPADO;

    const metaNew = {
        ...metaPrev,
        monto_anticipado_acumulado: totalRestante,
        saldo_faltante_anticipado: sigueCompleto ? 0 : Math.max(0, normalizarMonto2Dec(ctx.totalPresupuesto - totalRestante)),
        ultimo_desvinculado_en: new Date().toISOString()
    };

    const nuevoEstado = sigueCompleto ? 'LIBERADO_ANTICIPADO' : 'PENDIENTE_LIBERACION';
    const nuevaModalidad = sigueCompleto ? 'PAGO_ANTICIPADO' : 'CUENTA_CORRIENTE';
    const nuevoBloqueo = !sigueCompleto;

    await db.query(
        `UPDATE public.presupuestos
         SET estado_liberacion_credito = $2,
             modalidad_cobro = $3,
             bloqueo_entrega = $4,
             liberacion_credito_meta = $5::jsonb
         WHERE id = $1`,
        [cob.presupuesto_id, nuevoEstado, nuevaModalidad, nuevoBloqueo, JSON.stringify(metaNew)]
    );

    return {
        presupuesto_id: cob.presupuesto_id,
        movimiento_bancario_id: movId,
        monto_desvinculado: normalizarMonto2Dec(cob.monto_aplicado),
        total_anticipado_restante: totalRestante,
        descuento_revertido: descuentoRevertido,
        excedente_cc_revertido: excedenteCcRevertido,
        estado_liberacion_credito: nuevoEstado,
        modalidad_cobro: nuevaModalidad,
        bloqueo_entrega: nuevoBloqueo
    };
}

/**
 * Lista todos los presupuestos en espera de liberación para el modal de Cuentas Bancarias.
 */
async function listarPedidosPendientesLiberacionParaBanco(db) {
    await asegurarEsquemaCreditoAnticipado(db);
    const res = await db.query(
        `SELECT p.id, p.id_presupuesto_ext, p.id_cliente, p.fecha, p.estado, p.descuento,
                p.estado_liberacion_credito, p.modalidad_cobro, p.liberacion_credito_meta,
                bc.id AS bunker_cliente_id, bc.codigo_bunker_cliente, bc.cliente_nombre, bc.razon_social,
                bc.limite_credito_manual, bc.excepcion_corte_credito, bc.motivo_excepcion_credito,
                COALESCE((
                    SELECT SUM(ca.monto_aplicado)
                    FROM public.presupuestos_cobros_anticipados ca
                    WHERE ca.presupuesto_id = p.id AND ca.estado = 'APLICADO'
                ), 0)::numeric(14,2) AS monto_anticipado_aplicado
         FROM public.presupuestos p
         LEFT JOIN public.clientes c ON (
             CASE WHEN TRIM(p.id_cliente) ~ '^[0-9]+$' AND LENGTH(TRIM(p.id_cliente)) < 10
                  THEN c.cliente_id = CAST(TRIM(p.id_cliente) AS integer)
                  ELSE false END
         )
         LEFT JOIN LATERAL (
             SELECT bc_inner.*
             FROM public.bunker_clientes bc_inner
             WHERE (
                 c.cliente_id IS NOT NULL AND (
                     bc_inner.lomas_soft_id = LPAD(c.cliente_id::text, 4, '0')
                     OR bc_inner.lomas_soft_id = c.cliente_id::text
                     OR bc_inner.id = c.cliente_id
                 )
             )
             OR (
                 TRIM(p.id_cliente) ~ '^[0-9]+$' AND LENGTH(TRIM(p.id_cliente)) < 10 AND (
                     bc_inner.lomas_soft_id = LPAD(TRIM(p.id_cliente), 4, '0')
                     OR bc_inner.lomas_soft_id = TRIM(p.id_cliente)
                 )
             )
             OR bc_inner.codigo_bunker_cliente = TRIM(p.id_cliente)
             ORDER BY (bc_inner.codigo_bunker_cliente = TRIM(p.id_cliente)) DESC, bc_inner.id ASC
             LIMIT 1
         ) bc ON true
         WHERE p.activo = true
           AND p.estado_liberacion_credito = 'PENDIENTE_LIBERACION'
           AND NOT (COALESCE(p.estado, '') ~* 'anulado')
         ORDER BY p.id DESC`
    );

    const { composicionSaldoService, salvavidasService, portalB2BAccesoService } = getLogisticaEngines();
    const out = [];
    for (const row of res.rows) {
        const detRes = await db.query(
            `SELECT id, cantidad, valor1, camp2, descuento_adicional
             FROM public.presupuestos_detalles
             WHERE id_presupuesto = $1
             ORDER BY id ASC`,
            [row.id]
        );
        const totalPresu = calcularTotalPresupuestoDesdeDetalles(row, detRes.rows);
        const aplicado = normalizarMonto2Dec(row.monto_anticipado_aplicado || 0);
        const faltante = Math.max(0, normalizarMonto2Dec(totalPresu - aplicado));
        let beneficioAnt = null;
        try {
            beneficioAnt = await evaluarBeneficioPagoAnticipadoPresupuesto(row, detRes.rows, db);
        } catch (_) {}
        const califica5 = Boolean(beneficioAnt && beneficioAnt.califica);
        const totalConDesc = califica5 ? beneficioAnt.total_con_descuento : totalPresu;
        const faltanteEfectivo = Math.max(0, normalizarMonto2Dec(totalConDesc - aplicado));

        let minimoEncuadreCc = 0;
        let cupoVigente = CUPO_PISO_ESTANDAR;
        let motivoCorte = null;
        if (row.codigo_bunker_cliente) {
            try {
                const dest = await resolverDestinoContableClienteBunker(db, {
                    bunkerClienteId: row.bunker_cliente_id,
                    codigoBunkerCliente: row.codigo_bunker_cliente
                });
                const codDest = dest.unificada && dest.madreCodigoBunker ? dest.madreCodigoBunker : row.codigo_bunker_cliente;
                const cc = await obtenerOCrearCuentaPrincipalBunker(db, codDest, { crearSiNoExiste: false, forUpdate: false });
                if (cc) {
                    const comp = await composicionSaldoService.calcularComposicionSaldo(cc.id, db);
                    const salv = await salvavidasService.calcularSimulacionCuenta(cc.id, { persistir_sombra: false }, db);
                    const si = portalB2BAccesoService.calcularResumenSaldoConsolidado(cc, salv, true);
                    const modoSw = String(si.modoSwitch || 'ACTIVO').toUpperCase();
                    const esSombra = Boolean(si.esModoSombra || modoSw === 'SOMBRA');
                    const esExcl = modoSw === 'EXCLUIDO';
                    const mostrarFin = Boolean(si.tieneFinanciacionActiva && !esSombra && !esExcl);
                    const capasRaw = (!esSombra && !esExcl && si.tieneSalvavidasHabilitado && Array.isArray(salv?.capas_simuladas) && salv.capas_simuladas.length)
                        ? salv.capas_simuladas
                        : (comp?.capas || []);
                    const ev = await evaluarCupoYEstadoCreditoCliente({
                        db,
                        ccId: cc.id,
                        bunkerCliente: row,
                        saldoCapital: si.saldoCapital,
                        financiacionConIva: mostrarFin ? si.financiacionActivaConIva : 0,
                        saldoConsolidado: si.saldoConsolidado,
                        mostrarFinanciacion: mostrarFin,
                        esModoSombra: esSombra,
                        esExcluido: esExcl,
                        capasRaw,
                        montoPresupuesto: totalPresu
                    });
                    minimoEncuadreCc = ev.minimo_encuadre_cc;
                    cupoVigente = ev.cupo_vigente;
                    motivoCorte = ev.motivo_corte;
                }
            } catch (_) {}
        }

        out.push({
            presupuesto_id: row.id,
            id_presupuesto_ext: row.id_presupuesto_ext,
            fecha: row.fecha,
            bunker_cliente_id: row.bunker_cliente_id,
            codigo_bunker_cliente: row.codigo_bunker_cliente,
            cliente_nombre: row.cliente_nombre || row.razon_social || row.id_cliente,
            total_presupuesto: totalPresu,
            total_con_descuento: totalConDesc,
            ahorro_pago_anticipado: califica5 ? beneficioAnt.ahorro_total : 0,
            porcentaje_pago_anticipado: califica5 ? beneficioAnt.porcentaje : 0,
            califica_descuento_anticipado: califica5,
            monto_anticipado_aplicado: aplicado,
            faltante_anticipado: faltante,
            faltante_anticipado_efectivo: faltanteEfectivo,
            minimo_encuadre_cc: minimoEncuadreCc,
            cupo_vigente: cupoVigente,
            motivo_corte: motivoCorte
        });
    }
    return out;
}

module.exports = {
    MULTIPLICADOR_VOLUMEN_MENSUAL,
    CUPO_PISO_ESTANDAR,
    REDONDEO_CUPO_PASO,
    DIAS_CORTE_ANTIGUEDAD,
    DIAS_ALERTA_ANTIGUEDAD,
    UMBRAL_CAPA_SIGNIFICATIVA,
    TOLERANCIA_AUTO_DESTRABE_CC,
    TOLERANCIA_CONCILIACION_ANTICIPADO,
    asegurarEsquemaCreditoAnticipado,
    evaluarCupoYEstadoCreditoCliente,
    evaluarBeneficioPagoAnticipadoPresupuesto,
    calcularTotalesAfipLineaALinea,
    obtenerContextoPresupuestoCredito,
    activarEsperaLiberacion,
    autorizarExcepcionDireccion,
    quitarEsperaLiberacion,
    reevaluarYDestrabarPedidosPendientesPorCliente,
    vincularMovimientoBancarioAPedidoAnticipado,
    desvincularMovimientoBancarioDePedidoAnticipado,
    listarPedidosPendientesLiberacionParaBanco
};
