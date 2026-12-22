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
    const resVol = await db.query(
        `SELECT
            COALESCE(SUM(m.monto) FILTER (
                WHERE m.tipo_movimiento = 'DEBITO'
                  AND m.fecha_movimiento >= NOW() - INTERVAL '180 days'
                  AND COALESCE(m.tipo_comprobante, '') NOT IN ('SALDO_INICIAL', 'AJUSTE', 'INTERES')
            ), 0)::numeric(14,2) AS deb_180,
            COUNT(*) FILTER (
                WHERE m.tipo_movimiento = 'DEBITO'
                  AND m.fecha_movimiento >= NOW() - INTERVAL '180 days'
                  AND COALESCE(m.tipo_comprobante, '') NOT IN ('SALDO_INICIAL', 'AJUSTE', 'INTERES')
            )::int AS cnt_180,
            MIN(m.fecha_movimiento) AS primer_mov
         FROM public.factura_cuenta_corriente_movimientos m
         WHERE m.cuenta_corriente_id = $1`,
        [ccId]
    );
    const volRow = resVol.rows[0] || {};
    const deb180 = Number(volRow.deb_180 || 0);
    const cnt180 = parseInt(volRow.cnt_180, 10) || 0;
    const diasHist = volRow.primer_mov
        ? Math.max(0, (refNowMs - new Date(volRow.primer_mov).getTime()) / 86400000)
        : 0;
    const mesesHistorial = volRow.primer_mov
        ? Math.max(1, Math.min(6, diasHist / 30))
        : 1;
    const volumenMensual180d = normalizarMonto2Dec(deb180 / mesesHistorial);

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
        `SELECT cantidad, valor1, camp2, descuento_adicional
         FROM public.presupuestos_detalles
         WHERE id_presupuesto = $1`,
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
        totalPresupuesto,
        totalAnticipado,
        cantCobrosAnt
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

    await db.query(
        `INSERT INTO public.presupuestos_cobros_anticipados
            (presupuesto_id, bunker_cliente_id, movimiento_bancario_id, monto_aplicado, estado, observaciones, responsable)
         VALUES ($1, $2, $3, $4, 'APLICADO', $5, $6)`,
        [pid, p.bunker_cliente_id, movId, montoNum, observaciones || null, responsable]
    );

    await db.query(
        `UPDATE public.fin_movimientos_bancarios
         SET cliente_id = $1,
             estado_clasificacion = 'COBRO_PEDIDO_ANTICIPADO',
             metadata_adicional = COALESCE(metadata_adicional, '{}'::jsonb) || jsonb_build_object(
                 'presupuesto_anticipado_id', $2::int,
                 'origen_pago_anticipado', true,
                 'estado_clasificacion_previo', COALESCE(metadata_adicional->>'estado_clasificacion_previo', NULLIF(estado_clasificacion, 'COBRO_PEDIDO_ANTICIPADO'), 'AUTO')
             )
         WHERE id = $3`,
        [p.bunker_cliente_id, pid, movId]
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

    const totalAcumulado = normalizarMonto2Dec(ctx.totalAnticipado + montoNum);
    const faltante = Math.max(0, normalizarMonto2Dec(ctx.totalPresupuesto - totalAcumulado));
    const completo = totalAcumulado >= ctx.totalPresupuesto - TOLERANCIA_CONCILIACION_ANTICIPADO;

    const metaPrev = p.liberacion_credito_meta && typeof p.liberacion_credito_meta === 'object' ? p.liberacion_credito_meta : {};
    const metaNew = {
        ...metaPrev,
        monto_anticipado_acumulado: totalAcumulado,
        saldo_faltante_anticipado: completo ? 0 : faltante,
        ultimo_movimiento_anticipado_id: movId,
        actualizado_anticipado_en: new Date().toISOString(),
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
        monto_aplicado: montoNum,
        total_presupuesto: ctx.totalPresupuesto,
        total_anticipado_acumulado: totalAcumulado,
        faltante_anticipado: completo ? 0 : faltante,
        liberado: completo,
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
             metadata_adicional = COALESCE(metadata_adicional, '{}'::jsonb) - 'presupuesto_anticipado_id' - 'origen_pago_anticipado' - 'estado_clasificacion_previo'
         WHERE id = $1`,
        [movId]
    );

    const ctx = await obtenerContextoPresupuestoCredito(cob.presupuesto_id, db);
    const totalRestante = ctx.totalAnticipado;
    const sigueCompleto = totalRestante >= ctx.totalPresupuesto - TOLERANCIA_CONCILIACION_ANTICIPADO;

    const metaPrev = cob.liberacion_credito_meta && typeof cob.liberacion_credito_meta === 'object' ? cob.liberacion_credito_meta : {};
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
            `SELECT cantidad, valor1, camp2, descuento_adicional
             FROM public.presupuestos_detalles
             WHERE id_presupuesto = $1`,
            [row.id]
        );
        const totalPresu = calcularTotalPresupuestoDesdeDetalles(row, detRes.rows);
        const aplicado = normalizarMonto2Dec(row.monto_anticipado_aplicado || 0);
        const faltante = Math.max(0, normalizarMonto2Dec(totalPresu - aplicado));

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
            monto_anticipado_aplicado: aplicado,
            faltante_anticipado: faltante,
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
    obtenerContextoPresupuestoCredito,
    activarEsperaLiberacion,
    autorizarExcepcionDireccion,
    quitarEsperaLiberacion,
    reevaluarYDestrabarPedidosPendientesPorCliente,
    vincularMovimientoBancarioAPedidoAnticipado,
    desvincularMovimientoBancarioDePedidoAnticipado,
    listarPedidosPendientesLiberacionParaBanco
};
