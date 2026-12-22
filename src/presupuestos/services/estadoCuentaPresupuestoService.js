'use strict';

/**
 * Servicio de Estado de Cuenta y Proyección para Presupuestos (SOLO LECTURA)
 * Módulo: Presupuestos
 *
 * Reutiliza el motor canónico de Logística:
 *  - composicionSaldoService.calcularComposicionSaldo
 *  - salvavidasService.calcularSimulacionCuenta ({ persistir_sombra: false })
 *  - portalB2BAccesoService.calcularResumenSaldoConsolidado
 *  - nodosCuentaUnificadaHelper (destino contable real sin crear cuentas vacías)
 *  - presupuestoEstadoCuentaHelper (SSOT de formateo y proyección)
 */

const { pool } = require('../config/database');
const composicionSaldoService = require('../../logistica/services/composicionSaldoService');
const salvavidasService = require('../../logistica/services/salvavidasService');
const portalB2BAccesoService = require('../../logistica/services/portalB2BAccesoService');
const {
    resolverDestinoContableClienteBunker,
    obtenerOCrearCuentaPrincipalBunker
} = require('../../shared/nodosCuentaUnificadaHelper');
const {
    normalizarMonto2Dec,
    formatMontoAR,
    formatFechaAR,
    formatFechaCortaAR
} = require('../../shared/presupuestoEstadoCuentaHelper');
const {
    asegurarEsquemaCreditoAnticipado
} = require('../../shared/creditoAnticipadoSchemaHelper');
const creditoAnticipadoService = require('../../shared/creditoAnticipadoService');

function limpiarDescripcionComprobanteCliente(descRaw = '') {
    let desc = String(descRaw || 'Comprobante').replace(/\r/g, '').trim();
    desc = desc
        .split('(')[0]
        .replace(/^Factura Puesto 007 - Nro\s+/i, 'Fac ')
        .replace(/^Fac\s+X(?=\d)/i, 'Fac X ')
        .replace(/\s*\[Mov:\s*\d+\]/gi, '')
        .replace(/\s*\(CAE:\s*[^)]+\)/gi, '')
        .replace(/\s*-\s*Concepto:[\s\S]*$/i, '')
        .trim();
    if (desc.length > 42) desc = desc.slice(0, 41) + '…';
    return desc || 'Comprobante';
}

function construirEtiquetaFechaCapa(c, comprobanteLimpio = '') {
    const fechaCorta = formatFechaCortaAR(c?.punto_cero) || '-';
    const dias = parseInt(c?.antiguedad_dias, 10) || 0;
    const tipo = String(c?.tipo_punto_cero || '').toUpperCase();
    const esFemenino = /^(fac|factura|nota)/i.test(String(comprobanteLimpio || '').trim());

    let verbo = '';
    if (tipo === 'RETIRO_DEPOSITO') {
        verbo = esFemenino ? 'Retirada' : 'Retirado';
    } else if (tipo === 'REPARTO_CONFIRMADO' || tipo === 'REPARTO_REAL') {
        verbo = esFemenino ? 'Entregada' : 'Entregado';
    } else if (
        tipo === 'EMISION_ELECTRONICA' ||
        tipo === 'FECHA_COMPROBANTE' ||
        (tipo === 'FECHA_MOVIMIENTO' && /^(fac|factura|nota|rem|remito)/i.test(String(comprobanteLimpio || '').trim()))
    ) {
        verbo = esFemenino ? 'Emitida' : 'Emitido';
    }

    if (dias === 0) {
        return verbo ? `${verbo} hoy (${fechaCorta})` : `Hoy (${fechaCorta})`;
    }
    const sufijoDias = dias === 1 ? '1 día' : `${dias} días`;
    return verbo ? `${verbo} ${fechaCorta} (${sufijoDias})` : `${fechaCorta} (${sufijoDias})`;
}

function describirEstadoCapaSaneado(cs, reglas = {}, esSombra = false, esExcluido = false) {
    if (esSombra || esExcluido || !reglas || reglas.habilitado === false) {
        return { texto: 'En cuenta corriente', tono: 'neutro' };
    }
    const tasaPct = reglas.tasa_servicio_financiero || 3;
    const cupoAnual = reglas.cupo_cortesias_anual ?? 3;
    const dispAnual = reglas.cortesias_disponibles_anio ?? cupoAnual;

    if (cs.ventana_codigo === 'ASISTENCIA_FORMALIZADA') {
        const extra = cs.motivo_financiacion === 'SIN_COMODINES_11_14D'
            ? `(sin comodines ${dispAnual}/${cupoAnual})`
            : `(${tasaPct}% mens. + IVA)`;
        return {
            texto: `+ ${formatMontoAR(cs.interes_financiacion_con_iva)} fin. c/IVA ${extra}`,
            tono: 'financiacion'
        };
    }
    if (cs.ventana_codigo === 'ASISTENCIA_CORTESIA') {
        const f14 = formatFechaCortaAR(cs.fecha_vto_comodin);
        return {
            texto: f14 ? `Comodín hasta ${f14} (sin cargo)` : 'Comodín activo (sin cargo)',
            tono: 'cortesia'
        };
    }
    if (cs.ventana_codigo === 'GRACIA_NATURAL') {
        const f10 = formatFechaCortaAR(cs.fecha_vto_gracia_natural);
        return {
            texto: f10 ? `Días de gracia hasta ${f10} (sin cargo)` : 'Días de gracia (sin cargo)',
            tono: 'gracia'
        };
    }
    if (cs.ventana_codigo === 'CIERRE_REMANENTE_EXENTO') {
        return { texto: 'Saldo remanente · sin cargo', tono: 'ok' };
    }
    const tipoPc = String(cs.tipo_punto_cero || '').toUpperCase();
    const tieneEntregaFisica = ['REPARTO_CONFIRMADO', 'REPARTO_REAL', 'RETIRO_DEPOSITO'].includes(tipoPc);
    const f7 = formatFechaCortaAR(cs.fecha_vto_compromiso);
    if (tieneEntregaFisica && f7) {
        return { texto: `Sin cargo hasta ${f7}`, tono: 'ok' };
    }
    return { texto: 'En plazo habitual · sin cargo', tono: 'ok' };
}

/**
 * Calcula el total final (con IVA y descuentos aplicados) exactamente con la fórmula
 * de `renderizarTotalesDiscriminado` en `imprimir-presupuesto.js`.
 */
function calcularTotalFinalPresupuesto(presupuesto, detalles = []) {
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
    return {
        neto_total: normalizarMonto2Dec(baseConDescuento),
        iva_21: normalizarMonto2Dec(iva21Total),
        iva_105: normalizarMonto2Dec(iva105Total),
        final_total: normalizarMonto2Dec(baseConDescuento + iva21Total + iva105Total)
    };
}

/**
 * Obtiene el estado de cuenta corriente saneado y listo para proyectar un presupuesto dado.
 * Estrictamente solo lectura (jamás crea cuentas ni persiste simulaciones).
 */
async function obtenerEstadoCuentaParaPresupuesto(presupuestoId, db = pool, opciones = {}) {
    await asegurarEsquemaCreditoAnticipado(db);
    const pid = parseInt(presupuestoId, 10);
    if (!Number.isFinite(pid) || pid <= 0) {
        return {
            tiene_cuenta: false,
            motivo_sin_cuenta: 'PRESUPUESTO_INVALIDO'
        };
    }

    const qPresu = `
        SELECT p.id, p.id_presupuesto_ext, p.id_cliente, p.estado, p.tipo_comprobante,
               p.descuento, p.formato_impresion, p.factura_id, p.origen_facturacion, p.origen_punto_venta,
               p.origen_numero_factura, p.comprobante_lomasoft,
               p.modalidad_cobro, p.estado_liberacion_credito, p.liberacion_credito_meta, p.bloqueo_entrega,
               bc.id AS bunker_cliente_id,
               bc.codigo_bunker_cliente,
               bc.cliente_nombre,
               bc.razon_social,
               bc.cuit_cuil,
               bc.condicion_iva,
               bc.limite_credito_manual,
               bc.excepcion_corte_credito,
               bc.motivo_excepcion_credito,
               npv.id AS nodo_pedido_id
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
        LEFT JOIN public.nodos_pedidos_vecinos npv
            ON (npv.presupuesto_id_local = p.id OR npv.codigo_pedido = p.id_presupuesto_ext)
        WHERE p.id = $1
        LIMIT 1
    `;
    const resP = await db.query(qPresu, [pid]);
    if (resP.rows.length === 0) {
        return {
            tiene_cuenta: false,
            motivo_sin_cuenta: 'PRESUPUESTO_NO_ENCONTRADO'
        };
    }
    const p = resP.rows[0];

    const idCliStr = String(p.id_cliente || '').trim().toLowerCase();
    if (!p.codigo_bunker_cliente || !idCliStr || idCliStr === '0' || idCliStr.includes('prospecto')) {
        return {
            tiene_cuenta: false,
            presupuesto_id: p.id,
            motivo_sin_cuenta: 'SIN_CLIENTE_BUNKER'
        };
    }

    // Calcular total del presupuesto (por si el caller no lo pasó, ej. Email/WA desde backend)
    const detRes = await db.query(
        `SELECT id, cantidad, valor1, camp2, descuento_adicional
         FROM public.presupuestos_detalles
         WHERE id_presupuesto = $1
         ORDER BY id ASC`,
        [pid]
    );
    const totalesCalc = calcularTotalFinalPresupuesto(p, detRes.rows);

    // Resolver cuenta principal sin crear cuentas vacías
    const destCuenta = await resolverDestinoContableClienteBunker(db, {
        bunkerClienteId: p.bunker_cliente_id,
        codigoBunkerCliente: p.codigo_bunker_cliente
    });
    const codigoDestino = destCuenta.unificada && destCuenta.madreCodigoBunker
        ? destCuenta.madreCodigoBunker
        : p.codigo_bunker_cliente;

    const cc = await obtenerOCrearCuentaPrincipalBunker(db, codigoDestino, {
        crearSiNoExiste: false,
        forUpdate: false
    });
    if (!cc || String(cc.estado || 'ACTIVA').toUpperCase() === 'ARCHIVADA_UNIFICADA') {
        return {
            tiene_cuenta: false,
            presupuesto_id: p.id,
            codigo_bunker_cliente: codigoDestino,
            total_presupuesto_calculado: totalesCalc.final_total,
            motivo_sin_cuenta: 'SIN_CUENTA_CORRIENTE'
        };
    }

    // Ejecutar motor canónico de Logística (100% solo lectura, persistir_sombra: false)
    const fechaCorteOpt = opciones.fechaCorte || null;
    const comp = await composicionSaldoService.calcularComposicionSaldo(cc.id, db, { fechaCorte: fechaCorteOpt });
    const salv = await salvavidasService.calcularSimulacionCuenta(cc.id, { persistir_sombra: false, fechaCorte: fechaCorteOpt }, db);
    const saldoInfo = portalB2BAccesoService.calcularResumenSaldoConsolidado(cc, salv, true);

    const modoSwitch = String(saldoInfo.modoSwitch || 'ACTIVO').toUpperCase();
    const esModoSombra = Boolean(saldoInfo.esModoSombra || modoSwitch === 'SOMBRA');
    const esExcluido = modoSwitch === 'EXCLUIDO';
    const reglas = salv?.reglas_aplicadas || {};
    const tieneFinHabilitada = Boolean(saldoInfo.tieneSalvavidasHabilitado && !esModoSombra && !esExcluido);
    const mostrarFinanciacion = Boolean(saldoInfo.tieneFinanciacionActiva && !esModoSombra && !esExcluido);

    // Determinar si este presupuesto ya está debitado en CC por cualquiera de las 3 vías reales
    const resImpacto = await db.query(
        `SELECT m.id AS mov_id, m.descripcion, m.tipo_comprobante, m.comprobante_id, m.presupuesto_id, m.monto
         FROM public.factura_cuenta_corriente_movimientos m
         WHERE m.cuenta_corriente_id = $1
           AND m.tipo_movimiento = 'DEBITO'
           AND (
               m.presupuesto_id = $2
               OR ($3::bigint IS NOT NULL AND m.comprobante_id = $3::bigint)
               OR m.comprobante_id IN (
                   SELECT f.id
                   FROM public.factura_facturas f
                   WHERE f.presupuesto_id = $2
                     AND f.estado IN ('APROBADA', 'APROBADA_LOCAL')
               )
           )
         ORDER BY m.id DESC
         LIMIT 1`,
        [cc.id, pid, p.factura_id ? p.factura_id : null]
    );
    const movImpacto = resImpacto.rows[0] || null;
    const yaImpactadoEnCc = Boolean(movImpacto);
    const comprobanteCcRef = movImpacto
        ? limpiarDescripcionComprobanteCliente(movImpacto.descripcion)
        : null;

    const estadoNorm = String(p.estado || '').trim();
    const esOrdenRetiro = estadoNorm === 'Orden de Retiro' || String(p.tipo_comprobante || '').trim() === 'Orden de Retiro';
    const esAnulado = /anulado/i.test(estadoNorm);

    let noSumaMotivo = null;
    if (yaImpactadoEnCc) noSumaMotivo = 'YA_EN_CC';
    else if (esOrdenRetiro) noSumaMotivo = 'ORDEN_RETIRO';
    else if (esAnulado) noSumaMotivo = 'ANULADO';

    // Capas abiertas saneadas (cero CAE, cero [Mov: ...], cero montos simulados en Modo Sombra)
    const capasRaw = (tieneFinHabilitada && Array.isArray(salv?.capas_simuladas) && salv.capas_simuladas.length > 0)
        ? salv.capas_simuladas
        : (Array.isArray(comp?.capas) ? comp.capas : []);

    const capasAbiertas = saldoInfo.saldoCapital > 0.005
        ? capasRaw.map(c => {
            const comprobanteLimpio = limpiarDescripcionComprobanteCliente(c.descripcion);
            const estObj = describirEstadoCapaSaneado(c, reglas, esModoSombra, esExcluido);
            return {
                comprobante: comprobanteLimpio,
                tipo_punto_cero: c.tipo_punto_cero || null,
                fecha_entrega_corta: formatFechaCortaAR(c.punto_cero),
                fecha_etiqueta: construirEtiquetaFechaCapa(c, comprobanteLimpio),
                fecha_vto_compromiso_corta: formatFechaCortaAR(c.fecha_vto_compromiso) || null,
                fecha_vto_gracia_corta: formatFechaCortaAR(c.fecha_vto_gracia_natural) || null,
                fecha_vto_comodin_corta: formatFechaCortaAR(c.fecha_vto_comodin) || null,
                antiguedad_dias: parseInt(c.antiguedad_dias, 10) || 0,
                capital_pendiente: normalizarMonto2Dec(c.capital_pendiente ?? c.monto_pendiente ?? 0),
                financiacion_con_iva: mostrarFinanciacion ? normalizarMonto2Dec(c.interes_financiacion_con_iva || 0) : 0,
                estado_texto: estObj.texto,
                estado_tono: estObj.tono,
                ventana_codigo: (esModoSombra || esExcluido) ? 'PENDIENTE' : (c.ventana_codigo || 'MARGEN_ESTANDAR')
            };
        })
        : [];

    // Comodines reales del año calendario (desde motor FIFO/override)
    const fechaEvalIso = salv?.fecha_corte_evaluada || new Date().toISOString();
    const anioCorte = composicionSaldoService.anioCalendarioAR(fechaEvalIso);
    const cupoComodines = reglas.cupo_cortesias_anual ?? comp?.comodines_cupo_anual ?? 3;
    const usadasComodines = reglas.cortesias_usadas_anio ?? comp?.comodines_usados_anio ?? 0;
    const dispComodines = reglas.cortesias_disponibles_anio ?? comp?.comodines_disponibles_anio ?? cupoComodines;
    const tieneCapaCortesia = capasAbiertas.some(c => c.ventana_codigo === 'ASISTENCIA_CORTESIA');
    const mostrarNotaComodines = Boolean(
        tieneFinHabilitada && (mostrarFinanciacion || tieneCapaCortesia)
    );

    const fechaCorteCortaAR = saldoInfo.fechaCorteCortaAR || formatFechaCortaAR(fechaEvalIso);
    const fechaCorteAR = formatFechaAR(fechaEvalIso);

    // Evaluar Doble Candado Adaptativo + cobros anticipados ya aplicados a este presupuesto
    const evaluacionCredito = await creditoAnticipadoService.evaluarCupoYEstadoCreditoCliente({
        db,
        ccId: cc.id,
        bunkerCliente: {
            limite_credito_manual: p.limite_credito_manual,
            excepcion_corte_credito: p.excepcion_corte_credito,
            motivo_excepcion_credito: p.motivo_excepcion_credito
        },
        saldoCapital: saldoInfo.saldoCapital,
        financiacionConIva: mostrarFinanciacion ? saldoInfo.financiacionActivaConIva : 0,
        saldoConsolidado: saldoInfo.saldoConsolidado,
        mostrarFinanciacion,
        esModoSombra,
        esExcluido,
        capasRaw,
        montoPresupuesto: totalesCalc.final_total,
        fechaCorte: fechaCorteOpt
    });

    const cobAntRes = await db.query(
        `SELECT COALESCE(SUM(monto_aplicado), 0)::numeric(14,2) AS total_aplicado,
                COUNT(*)::int AS cant_cobros
         FROM public.presupuestos_cobros_anticipados
         WHERE presupuesto_id = $1 AND estado = 'APLICADO'`,
        [pid]
    );
    const cobroAnticipadoAplicado = normalizarMonto2Dec(cobAntRes.rows[0]?.total_aplicado || 0);
    const cobroAnticipadoCant = parseInt(cobAntRes.rows[0]?.cant_cobros, 10) || 0;

    // Evaluar beneficio comercial (ej: 5% OFF) bajo vía Pago Anticipado (solo lectura)
    let beneficioPagoAnticipado = null;
    try {
        beneficioPagoAnticipado = await creditoAnticipadoService.evaluarBeneficioPagoAnticipadoPresupuesto(p, detRes.rows, db);
    } catch (errBen) {
        console.warn('⚠️ [ESTADO-CUENTA-PRESU] Error evaluando beneficio Pago Anticipado:', errBen.message);
        beneficioPagoAnticipado = { tiene_politica: false, califica: false, porcentaje: 0 };
    }

    return {
        tiene_cuenta: true,
        presupuesto_id: p.id,
        presupuesto_estado: estadoNorm,
        formato_impresion: p.formato_impresion || null,
        es_pedido: estadoNorm.toLowerCase() === 'pedido',
        es_orden_retiro: esOrdenRetiro,
        es_anulado: esAnulado,
        es_pedido_vecino_nodo: Boolean(p.nodo_pedido_id),
        cuenta_corriente_id: cc.id,
        codigo_bunker_cliente: codigoDestino,
        cliente_nombre: p.razon_social || p.cliente_nombre || codigoDestino,
        cliente_codigo: codigoDestino,
        cliente_cuit: p.cuit_cuil || '',
        condicion_iva: p.condicion_iva || '',
        fecha_corte_evaluada: fechaEvalIso,
        fecha_corte_ar: fechaCorteAR,
        fecha_corte_corta_ar: fechaCorteCortaAR,
        modo_switch: modoSwitch,
        es_modo_sombra: esModoSombra,
        tiene_financiacion_habilitada: tieneFinHabilitada,
        mostrar_financiacion: mostrarFinanciacion,
        dias_ventana_estandar: reglas.dias_ventana_estandar || 7,
        estado_saldo: saldoInfo.estado, // 'DEUDOR' | 'AL_DIA' | 'A_FAVOR'
        saldo_capital: saldoInfo.saldoCapital,
        financiacion_con_iva: mostrarFinanciacion ? saldoInfo.financiacionActivaConIva : 0,
        saldo_consolidado: saldoInfo.saldoConsolidado,
        total_presupuesto_calculado: totalesCalc.final_total,
        ya_impactado_en_cc: yaImpactadoEnCc,
        comprobante_cc_ref: comprobanteCcRef,
        no_suma_proyeccion_motivo: noSumaMotivo,
        capas_abiertas: capasAbiertas,
        modalidad_cobro: p.modalidad_cobro || 'CUENTA_CORRIENTE',
        estado_liberacion_credito: p.estado_liberacion_credito || null,
        liberacion_credito_meta: p.liberacion_credito_meta || null,
        bloqueo_entrega: Boolean(p.bloqueo_entrega),
        cobro_anticipado_aplicado: cobroAnticipadoAplicado,
        cobro_anticipado_cant: cobroAnticipadoCant,
        evaluacion_credito: evaluacionCredito,
        beneficio_pago_anticipado: beneficioPagoAnticipado,
        comodines: {
            mostrar: mostrarNotaComodines,
            anio: anioCorte,
            cupo_anual: cupoComodines,
            usadas: usadasComodines,
            disponibles: dispComodines
        },
        comodines_reales: {
            anio: anioCorte,
            cupo_anual: cupoComodines,
            usadas: usadasComodines,
            disponibles: dispComodines,
            mostrar_en_politica: tieneFinHabilitada
        }
    };
}

module.exports = {
    obtenerEstadoCuentaParaPresupuesto,
    calcularTotalFinalPresupuesto,
    limpiarDescripcionComprobanteCliente
};
