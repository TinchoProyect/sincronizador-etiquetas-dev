'use strict';

/**
 * Servicio de Trazabilidad y Estado del Servicio de Financiación LAMDA (SERV-FIN-LAMDA).
 *
 * Responsabilidades:
 * 1. Detección determinista de comprobantes de Servicio de Financiación (ARCA Pto. 0032 e Interno Pto. 0090).
 * 2. Reconstrucción 100% en solo lectura de la línea de tiempo origen (Punto Cero real, tramos,
 *    motivo dinámico de activación, historial exacto de comodines usados/disponibles y fecha de renovación,
 *    y liquidación conciliada al centavo).
 * 3. Generación de un PDF limpio de 1 página A4 ("Trazabilidad y Estado del Servicio de Financiación").
 *
 * Terminología obligatoria: siempre "Servicio de Financiación" (cero "interés", "punitorio", "mora").
 */

const fs = require('fs');
const path = require('path');
const PDFDocument = require('pdfkit');
const { pool } = require('../config/database');
const composicionSaldoService = require('../../logistica/services/composicionSaldoService');
const whatsappMensajesService = require('../../shared/whatsappMensajesService');

const SQL_ES_SERVICIO_FINANCIACION = `(
    EXISTS (
        SELECT 1
        FROM public.factura_factura_items ffi_sf
        WHERE ffi_sf.factura_id = f.id
          AND UPPER(TRIM(COALESCE(ffi_sf.articulo_id, ''))) = 'SERV-FIN-LAMDA'
    )
    OR EXISTS (
        SELECT 1
        FROM public.factura_cuenta_corriente_movimientos m_sf
        WHERE m_sf.comprobante_id = f.id
          AND m_sf.tipo_movimiento = 'DEBITO'
          AND (m_sf.metadatos->>'es_cargo_financiacion') = 'true'
    )
)`;

function parseJsonSeguro(val, fallback = null) {
    if (val === null || val === undefined) return fallback;
    if (typeof val === 'object') return val;
    if (typeof val === 'string') {
        const s = val.trim();
        if (!s) return fallback;
        try {
            return JSON.parse(s);
        } catch (_) {
            return fallback;
        }
    }
    return fallback;
}

function sanitizarTextoServicioFinanciacion(texto) {
    if (texto === null || texto === undefined) return '';
    return String(texto)
        .replace(/Cancelaci[oó]n\s+de\s+Inter[eé]s(?:es)?\s+(?:de\s+)?Financiaci[oó]n/gi, 'Servicio de Financiación')
        .replace(/Cancelaci[oó]n\s+Inter[eé]s(?:es)?\s+Financiaci[oó]n/gi, 'Servicio de Financiación')
        .replace(/Inter[eé]s(?:es)?\s+(?:de\s+)?Financiaci[oó]n/gi, 'Servicio de Financiación')
        .replace(/\bInter[eé]s(?:es)?\s+punitori[oa]s?\b/gi, 'Servicio de Financiación')
        .replace(/\binter[eé]s(?:es)?\b/gi, 'servicio de financiación')
        .replace(/\bpunitori[oa]s?\b/gi, 'cargo de financiación')
        .replace(/\bmoros[oa]s?\b/gi, 'con saldo pendiente')
        .replace(/\bmora\b/gi, 'plazo extendido')
        .replace(/\s+/g, ' ')
        .trim();
}

function fmtArs(num) {
    const val = Number(num || 0);
    const abs = Math.abs(val);
    const fixed = abs.toFixed(2).split('.');
    const intFmt = fixed[0].replace(/\B(?=(\d{3})+(?!\d))/g, '.');
    return `${val < -0.005 ? '-' : ''}$ ${intFmt},${fixed[1]}`;
}

function fmtFechaAR(fecha, conHora = false) {
    if (!fecha) return '-';
    let d;
    if (fecha instanceof Date) {
        d = fecha;
    } else if (/^\d{4}-\d{2}-\d{2}$/.test(String(fecha).trim())) {
        const [y, m, day] = String(fecha).trim().split('-').map(Number);
        d = new Date(Date.UTC(y, m - 1, day, 12, 0, 0));
    } else {
        d = new Date(fecha);
    }
    if (isNaN(d.getTime())) return '-';
    const fechaStr = d.toLocaleDateString('es-AR', {
        timeZone: 'America/Argentina/Buenos_Aires',
        day: '2-digit',
        month: '2-digit',
        year: 'numeric'
    });
    if (!conHora) return fechaStr;
    const horaStr = d.toLocaleTimeString('es-AR', {
        timeZone: 'America/Argentina/Buenos_Aires',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false
    });
    return `${fechaStr} ${horaStr} hs`;
}

function aFechaCalendarioAR(fecha) {
    const d = fecha instanceof Date ? fecha : new Date(fecha);
    if (isNaN(d.getTime())) return null;
    const ymd = d.toLocaleDateString('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' });
    const [y, m, day] = ymd.split('-').map(Number);
    return new Date(Date.UTC(y, m - 1, day));
}

function anioCalendarioAR(fecha) {
    const d = fecha instanceof Date ? fecha : new Date(fecha);
    if (isNaN(d.getTime())) return new Date().getFullYear();
    const ymd = d.toLocaleDateString('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' });
    return parseInt(ymd.slice(0, 4), 10);
}

function sumarDiasFecha(fecha, dias) {
    const base = fecha instanceof Date ? new Date(fecha.getTime()) : new Date(fecha);
    if (isNaN(base.getTime())) return null;
    base.setUTCDate(base.getUTCDate() + (Number(dias) || 0));
    return base;
}

function formatearNumeroFactura(factura) {
    const ptoVtaPad = String(factura?.pto_vta || '0').padStart(4, '0');
    const cbtePad = String(factura?.cbte_nro || factura?.nro_interno || factura?.id || '0').padStart(8, '0');
    return `${ptoVtaPad}-${cbtePad}`;
}

function obtenerNombreTipoComprobante(factura) {
    const ptoVta = parseInt(factura?.pto_vta || 0, 10);
    const tipo = parseInt(factura?.tipo_cbte || 0, 10);
    if (ptoVta === 90) {
        return [3, 8, 13].includes(tipo) ? 'Nota de Crédito Interna' : 'Comprobante Interno';
    }
    const map = {
        1: 'Factura A',
        6: 'Factura B',
        11: 'Factura C',
        3: 'Nota de Crédito A',
        8: 'Nota de Crédito B',
        13: 'Nota de Crédito C'
    };
    return map[tipo] || 'Comprobante';
}

function limpiarNombreComprobante(desc) {
    if (!desc) return 'Comprobante comercial';
    const raw = String(desc).split('—')[0].replace(/\(CAE:[^)]*\)/i, '').trim();
    return sanitizarTextoServicioFinanciacion(raw) || 'Comprobante comercial';
}

function resolverPuntoCeroConJerarquia({ entregaEvento, presupuesto, facturaOrigen, debitoMov }) {
    if (entregaEvento && entregaEvento.fecha_entrega) {
        const esDeposito = entregaEvento.tipo_evento === 'RETIRO_DEPOSITO'
            || entregaEvento.canal_entrega === 'DEPOSITO'
            || presupuesto?.estado_logistico === 'ENTREGADO_DEPOSITO';
        if (esDeposito) {
            const receptor = entregaEvento.receptor_nombre
                ? `${entregaEvento.receptor_nombre}${entregaEvento.receptor_vinculo ? ` (${entregaEvento.receptor_vinculo})` : ''}`
                : '';
            return {
                fecha: new Date(entregaEvento.fecha_entrega),
                tipo: 'RETIRO_DEPOSITO',
                evento: receptor ? `Retiro por Depósito (${receptor})` : 'Retiro por Depósito',
                tiene_hora_real: true
            };
        }
        const receptor = entregaEvento.receptor_nombre
            ? `${entregaEvento.receptor_nombre}${entregaEvento.receptor_vinculo ? ` (${entregaEvento.receptor_vinculo})` : ''}`
            : 'QR Chofer';
        return {
            fecha: new Date(entregaEvento.fecha_entrega),
            tipo: 'REPARTO_CONFIRMADO',
            evento: `Entrega confirmada (${receptor})`,
            tiene_hora_real: true
        };
    }
    if (presupuesto && presupuesto.fecha_entrega_real) {
        const esDeposito = presupuesto.estado_logistico === 'ENTREGADO_DEPOSITO' || presupuesto.secuencia === 'Retira_Deposito';
        return {
            fecha: new Date(presupuesto.fecha_entrega_real),
            tipo: esDeposito ? 'RETIRO_DEPOSITO' : 'REPARTO_REAL',
            evento: esDeposito ? 'Retiro por Depósito' : 'Entrega Logística',
            tiene_hora_real: true
        };
    }
    if (presupuesto && (presupuesto.estado_logistico === 'ENTREGADO_DEPOSITO' || presupuesto.secuencia === 'Retira_Deposito') && presupuesto.fecha_actualizacion) {
        return {
            fecha: new Date(presupuesto.fecha_actualizacion),
            tipo: 'RETIRO_DEPOSITO',
            evento: 'Retiro por Depósito',
            tiene_hora_real: true
        };
    }
    if (facturaOrigen && facturaOrigen.emitida_en) {
        return {
            fecha: new Date(facturaOrigen.emitida_en),
            tipo: 'EMISION_ELECTRONICA',
            evento: 'Emisión electrónica ARCA',
            tiene_hora_real: true
        };
    }
    const fechaAdmin = debitoMov?.fecha_movimiento || facturaOrigen?.fecha_emision || new Date();
    return {
        fecha: new Date(fechaAdmin),
        tipo: 'FECHA_COMPROBANTE',
        evento: 'Fecha del comprobante',
        tiene_hora_real: false
    };
}

async function esFacturaServicioFinanciacion(facturaId, db = pool) {
    const idNum = parseInt(facturaId, 10);
    if (!Number.isFinite(idNum) || idNum <= 0) return false;
    const res = await db.query(
        `SELECT ${SQL_ES_SERVICIO_FINANCIACION} AS es_sf
         FROM public.factura_facturas f
         WHERE f.id = $1`,
        [idNum]
    );
    return Boolean(res.rows[0]?.es_sf);
}

function construirMensajeDefaultServicioFinanciacion(factura, datos = null, opciones = {}) {
    const tipoComp = whatsappMensajesService.resolverTipoComprobanteLabel(factura);
    const nroComp = formatearNumeroFactura(factura);
    const incluyeTraz = opciones && opciones.incluyeTrazabilidad !== undefined
        ? Boolean(opciones.incluyeTrazabilidad)
        : true;
    return sanitizarTextoServicioFinanciacion(
        whatsappMensajesService.construirMensajeFactura({
            tipoComp,
            nroComprobante: nroComp,
            esServicioFinanciacion: true,
            incluyeTrazabilidad: incluyeTraz
        })
    );
}

async function resolverReglasFinanciacionCliente(codigoBunkerCliente, db = pool) {
    let cfg = {
        dias_ventana_estandar: 7,
        dias_gracia_natural: 3,
        dias_ventana_cortesia: 7,
        cupo_cortesias_anual: 3,
        tasa_servicio_financiero: 3.0,
        iva_porcentaje: 21.0
    };

    const resCfg = await db.query(
        `SELECT dias_ventana_estandar, dias_gracia_estandar, dias_ventana_cortesia,
                cupo_cortesias_anual, tasa_servicio_financiero, tasa_efectiva_mensual_base
         FROM public.bunker_financiacion_config
         WHERE activo = TRUE
         ORDER BY id ASC
         LIMIT 1`
    ).catch(() => ({ rows: [] }));

    if (resCfg.rows.length > 0) {
        const r = resCfg.rows[0];
        cfg.dias_ventana_estandar = parseInt(r.dias_ventana_estandar, 10) || 7;
        cfg.dias_gracia_natural = parseInt(r.dias_gracia_estandar, 10) || 3;
        cfg.dias_ventana_cortesia = parseInt(r.dias_ventana_cortesia, 10) || 7;
        cfg.cupo_cortesias_anual = parseInt(r.cupo_cortesias_anual, 10) || 3;
        cfg.tasa_servicio_financiero = parseFloat(r.tasa_servicio_financiero || r.tasa_efectiva_mensual_base) || 3.0;
    }

    if (!codigoBunkerCliente) {
        return {
            ...cfg,
            dias_tope_sin_comodin: cfg.dias_ventana_estandar + cfg.dias_gracia_natural,
            dias_total_cortesia: cfg.dias_ventana_estandar + cfg.dias_ventana_cortesia,
            tasa_diaria: parseFloat((cfg.tasa_servicio_financiero / 30 / 100).toFixed(6)),
            cortesias_usadas_anio_ficha: 0,
            cortesias_anio_ficha: null
        };
    }

    const resCli = await db.query(
        `SELECT c.salvavidas_modo, c.salvavidas_tasa_tem, c.salvavidas_dias_estandar,
                c.salvavidas_dias_cortesia, c.salvavidas_dias_gracia,
                COALESCE(c.salvavidas_cupo_cortesias_anual, $2) AS cupo_cortesias_anual,
                COALESCE(c.salvavidas_cortesias_usadas_anio, 0) AS cortesias_usadas_anio,
                c.salvavidas_cortesias_anio,
                lp.salvavidas_tasa_tem AS lista_tasa_tem,
                lp.salvavidas_dias_estandar AS lista_dias_estandar,
                lp.salvavidas_dias_cortesia AS lista_dias_cortesia
         FROM public.bunker_clientes c
         LEFT JOIN public.bunker_cliente_listas_precios clp ON clp.bunker_cliente_id = c.id
         LEFT JOIN public.bunker_listas_precios lp ON lp.id = clp.bunker_lista_precio_id
         WHERE c.codigo_bunker_cliente = $1
         LIMIT 1`,
        [codigoBunkerCliente, cfg.cupo_cortesias_anual]
    ).catch(() => ({ rows: [] }));

    if (resCli.rows.length > 0) {
        const c = resCli.rows[0];
        const vEst = (c.salvavidas_dias_estandar !== null && !isNaN(parseInt(c.salvavidas_dias_estandar, 10)))
            ? parseInt(c.salvavidas_dias_estandar, 10)
            : ((c.lista_dias_estandar !== null && !isNaN(parseInt(c.lista_dias_estandar, 10)))
                ? parseInt(c.lista_dias_estandar, 10)
                : cfg.dias_ventana_estandar);
        const vGracia = (c.salvavidas_dias_gracia !== null && !isNaN(parseInt(c.salvavidas_dias_gracia, 10)))
            ? parseInt(c.salvavidas_dias_gracia, 10)
            : cfg.dias_gracia_natural;
        const vCort = (c.salvavidas_dias_cortesia !== null && !isNaN(parseInt(c.salvavidas_dias_cortesia, 10)))
            ? parseInt(c.salvavidas_dias_cortesia, 10)
            : ((c.lista_dias_cortesia !== null && !isNaN(parseInt(c.lista_dias_cortesia, 10)))
                ? parseInt(c.lista_dias_cortesia, 10)
                : cfg.dias_ventana_cortesia);
        const tasa = (c.salvavidas_tasa_tem !== null && !isNaN(parseFloat(c.salvavidas_tasa_tem)))
            ? parseFloat(c.salvavidas_tasa_tem)
            : ((c.lista_tasa_tem !== null && !isNaN(parseFloat(c.lista_tasa_tem)))
                ? parseFloat(c.lista_tasa_tem)
                : cfg.tasa_servicio_financiero);
        const cupo = parseInt(c.cupo_cortesias_anual, 10) || cfg.cupo_cortesias_anual;

        return {
            dias_ventana_estandar: vEst,
            dias_gracia_natural: vGracia,
            dias_tope_sin_comodin: vEst + vGracia,
            dias_ventana_cortesia: vCort,
            dias_total_cortesia: vEst + vCort,
            cupo_cortesias_anual: cupo,
            tasa_servicio_financiero: tasa,
            tasa_diaria: parseFloat((tasa / 30 / 100).toFixed(6)),
            iva_porcentaje: 21.0,
            cortesias_usadas_anio_ficha: parseInt(c.cortesias_usadas_anio, 10) || 0,
            cortesias_anio_ficha: c.salvavidas_cortesias_anio ? parseInt(c.salvavidas_cortesias_anio, 10) : null
        };
    }

    return {
        ...cfg,
        dias_tope_sin_comodin: cfg.dias_ventana_estandar + cfg.dias_gracia_natural,
        dias_total_cortesia: cfg.dias_ventana_estandar + cfg.dias_ventana_cortesia,
        tasa_diaria: parseFloat((cfg.tasa_servicio_financiero / 30 / 100).toFixed(6)),
        cortesias_usadas_anio_ficha: 0,
        cortesias_anio_ficha: null
    };
}

/**
 * Reconstruye la trazabilidad completa en solo lectura para cualquier factura SERV-FIN-LAMDA
 * (tanto ARCA Pto. 0032 como Interno Pto. 0090, recién creada o ya emitida con CAE).
 */
async function obtenerDatosTrazabilidadFinanciacion(facturaId, db = pool) {
    const idNum = parseInt(facturaId, 10);
    if (!Number.isFinite(idNum) || idNum <= 0) {
        const err = new Error('ID de factura inválido.');
        err.statusCode = 400;
        throw err;
    }

    // 1. Obtener cabecera de factura + datos cliente base
    const resFac = await db.query(
        `SELECT f.*,
                ${SQL_ES_SERVICIO_FINANCIACION} AS es_servicio_financiacion,
                bc.id AS bunker_cliente_id,
                bc.codigo_bunker_cliente,
                COALESCE(NULLIF(TRIM(bc.razon_social), ''), NULLIF(TRIM(bc.cliente_nombre), ''), NULLIF(TRIM(c.apellido), ''), NULLIF(TRIM(c.nombre), ''), 'Cliente') AS razon_social_resuelta,
                bc.cliente_nombre AS nombre_fantasia,
                COALESCE(NULLIF(TRIM(bc.cuit_cuil), ''), NULLIF(TRIM(c.cuit), ''), NULLIF(TRIM(bc.dni), ''), NULLIF(NULLIF(TRIM(c.dni), '0'), ''), NULLIF(TRIM(f.doc_nro), '')) AS cuit_resuelto
         FROM public.factura_facturas f
         LEFT JOIN public.clientes c ON f.cliente_id = c.cliente_id
         LEFT JOIN public.bunker_clientes bc ON (
             CASE WHEN bc.lomas_soft_id ~ '^[0-9]+$' AND LENGTH(bc.lomas_soft_id) < 10
                  THEN bc.lomas_soft_id::integer ELSE NULL END
         ) = f.cliente_id
         WHERE f.id = $1
         LIMIT 1`,
        [idNum]
    );

    if (resFac.rows.length === 0) {
        const err = new Error(`Factura #${idNum} no encontrada.`);
        err.statusCode = 404;
        throw err;
    }

    const factura = resFac.rows[0];
    if (!factura.es_servicio_financiacion) {
        const err = new Error(`La factura #${idNum} no corresponde a un comprobante de Servicio de Financiación (SERV-FIN-LAMDA).`);
        err.statusCode = 400;
        throw err;
    }

    const resItems = await db.query(
        `SELECT * FROM public.factura_factura_items WHERE factura_id = $1 ORDER BY orden ASC, id ASC`,
        [idNum]
    );
    const items = resItems.rows;

    // 2. Resolver movimiento DEBITO en Cuenta Corriente asociado a esta factura
    let resDebitoFin = await db.query(
        `SELECT * FROM public.factura_cuenta_corriente_movimientos
         WHERE comprobante_id = $1 AND tipo_movimiento = 'DEBITO'
         ORDER BY id DESC
         LIMIT 1`,
        [idNum]
    );

    let movDebitoFin = resDebitoFin.rows[0] || null;
    let metaDebito = parseJsonSeguro(movDebitoFin?.metadatos, {}) || {};

    let cuentaCorrienteId = movDebitoFin?.cuenta_corriente_id || null;
    let movPagoCapital = null;
    let movPagoFin = null;

    // Fallback: si no hubiese fila DEBITO (ej. caso legado), buscar CREDITO vinculado a esta factura
    if (!movDebitoFin) {
        const resCredFallback = await db.query(
            `SELECT * FROM public.factura_cuenta_corriente_movimientos
             WHERE tipo_movimiento = 'CREDITO'
               AND (metadatos->>'financiacion_facturada_id') = $1
             ORDER BY id ASC`,
            [String(idNum)]
        );
        if (resCredFallback.rows.length > 0) {
            cuentaCorrienteId = resCredFallback.rows[0].cuenta_corriente_id;
            for (const cr of resCredFallback.rows) {
                const cm = parseJsonSeguro(cr.metadatos, {}) || {};
                if (cm.es_pago_financiacion) movPagoFin = cr;
                else if (!movPagoCapital) movPagoCapital = cr;
            }
            if (movPagoCapital) {
                metaDebito = parseJsonSeguro(movPagoCapital.metadatos, {}) || {};
            } else if (movPagoFin) {
                metaDebito = parseJsonSeguro(movPagoFin.metadatos, {}) || {};
            }
        }
    }

    // 3. Cargar Cuenta Corriente y ficha exacta de bunker_clientes (priorizando cc.codigo_bunker_cliente)
    let cc = null;
    if (cuentaCorrienteId) {
        const resCC = await db.query(
            `SELECT cc.*,
                    bc.id AS bc_id,
                    bc.razon_social AS bc_razon_social,
                    bc.cliente_nombre AS bc_cliente_nombre,
                    bc.cuit_cuil AS bc_cuit_cuil,
                    bc.dni AS bc_dni
             FROM public.factura_cuentas_corrientes cc
             LEFT JOIN public.bunker_clientes bc ON bc.codigo_bunker_cliente = cc.codigo_bunker_cliente
             WHERE cc.id = $1
             LIMIT 1`,
            [cuentaCorrienteId]
        );
        cc = resCC.rows[0] || null;
    } else if (factura.codigo_bunker_cliente) {
        const resCC = await db.query(
            `SELECT cc.*,
                    bc.id AS bc_id,
                    bc.razon_social AS bc_razon_social,
                    bc.cliente_nombre AS bc_cliente_nombre,
                    bc.cuit_cuil AS bc_cuit_cuil,
                    bc.dni AS bc_dni
             FROM public.factura_cuentas_corrientes cc
             LEFT JOIN public.bunker_clientes bc ON bc.codigo_bunker_cliente = cc.codigo_bunker_cliente
             WHERE cc.codigo_bunker_cliente = $1 AND cc.nombre_cuenta = 'Cuenta Principal'
             LIMIT 1`,
            [factura.codigo_bunker_cliente]
        );
        cc = resCC.rows[0] || null;
        cuentaCorrienteId = cc?.id || null;
    }

    const clienteCodigo = cc?.codigo_bunker_cliente || factura.codigo_bunker_cliente || null;
    const clienteRazonSocial = (cc?.bc_razon_social || cc?.bc_cliente_nombre || factura.razon_social_resuelta || 'Cliente').trim();
    const clienteFantasia = (cc?.bc_cliente_nombre || factura.nombre_fantasia || '').trim();
    const clienteCuit = (cc?.bc_cuit_cuil || cc?.bc_dni || factura.cuit_resuelto || 'S/D').trim();

    // 4. Cargar créditos origen (Recibo de Capital + Crédito de Servicio de Financiación)
    if (!movPagoCapital && metaDebito.pago_origen_id) {
        const r = await db.query(
            `SELECT * FROM public.factura_cuenta_corriente_movimientos WHERE id = $1 LIMIT 1`,
            [parseInt(metaDebito.pago_origen_id, 10)]
        );
        movPagoCapital = r.rows[0] || null;
    }
    if (!movPagoFin && metaDebito.pago_interes_mov_id) {
        const r = await db.query(
            `SELECT * FROM public.factura_cuenta_corriente_movimientos WHERE id = $1 LIMIT 1`,
            [parseInt(metaDebito.pago_interes_mov_id, 10)]
        );
        movPagoFin = r.rows[0] || null;
    }
    if (!movPagoCapital && cuentaCorrienteId) {
        const r = await db.query(
            `SELECT * FROM public.factura_cuenta_corriente_movimientos
             WHERE cuenta_corriente_id = $1 AND tipo_movimiento = 'CREDITO'
               AND (metadatos->>'financiacion_facturada_id') = $2
             ORDER BY (CASE WHEN COALESCE((metadatos->>'es_pago_capital_separado')::boolean, false) THEN 0 ELSE 1 END), id ASC`,
            [cuentaCorrienteId, String(idNum)]
        );
        for (const cr of r.rows) {
            const cm = parseJsonSeguro(cr.metadatos, {}) || {};
            if (cm.es_pago_financiacion && !movPagoFin) movPagoFin = cr;
            else if (!movPagoCapital) movPagoCapital = cr;
        }
    }

    const metaPagoCapital = parseJsonSeguro(movPagoCapital?.metadatos, {}) || {};
    const metaPagoFin = parseJsonSeguro(movPagoFin?.metadatos, {}) || {};

    const movBancarioId = metaDebito.movimiento_bancario_id || metaPagoCapital.movimiento_bancario_id || metaPagoFin.movimiento_bancario_id || null;
    const codigoSobre = metaDebito.codigo_sobre || metaPagoCapital.codigo_sobre || metaPagoFin.codigo_sobre || null;

    let bankMov = null;
    if (movBancarioId) {
        const rBank = await db.query(
            `SELECT id, fecha_movimiento, tipo_operacion, credito, referencia_operacion
             FROM public.fin_movimientos_bancarios
             WHERE id = $1
             LIMIT 1`,
            [parseInt(movBancarioId, 10)]
        ).catch(() => ({ rows: [] }));
        bankMov = rBank.rows[0] || null;
    }

    let sobreRow = null;
    if (codigoSobre) {
        const rSobre = await db.query(
            `SELECT id, codigo_sobre, monto_declarado, monto_auditado, fecha_creacion, fecha_auditoria
             FROM public.factura_pagos_efectivo
             WHERE codigo_sobre = $1
             LIMIT 1`,
            [String(codigoSobre)]
        ).catch(() => ({ rows: [] }));
        sobreRow = rSobre.rows[0] || null;
    }

    const fechaAcreditacion = bankMov?.fecha_movimiento
        ? new Date(bankMov.fecha_movimiento)
        : (movPagoCapital?.fecha_movimiento
            ? new Date(movPagoCapital.fecha_movimiento)
            : (sobreRow?.fecha_creacion
                ? new Date(sobreRow.fecha_creacion)
                : (sobreRow?.fecha_auditoria
                    ? new Date(sobreRow.fecha_auditoria)
                    : new Date(factura.fecha_emision || factura.created_at || Date.now()))));

    const anioOperacion = anioCalendarioAR(fechaAcreditacion);

    const medioPagoLabel = movBancarioId
        ? 'Transferencia Bancaria'
        : (codigoSobre
            ? `Efectivo Ensobrado (Sobre #${codigoSobre})`
            : sanitizarTextoServicioFinanciacion(metaPagoCapital.tipo_pago || 'Pago en Cuenta Corriente'));

    const reciboRef = movPagoCapital
        ? `Recibo #${movPagoCapital.id}`
        : (movPagoFin ? `Comprobante #${movPagoFin.id}` : 'Asociado en Cuenta Corriente');

    // 5. Ejecutar motor FIFO en solo lectura para comodines usados en el período e historial bonificado
    const reglas = await resolverReglasFinanciacionCliente(clienteCodigo, db);
    const compSaldo = cuentaCorrienteId
        ? await composicionSaldoService.calcularComposicionSaldo(cuentaCorrienteId, db).catch(() => null)
        : null;

    const capasAbiertasMap = new Map();
    if (compSaldo && Array.isArray(compSaldo.capas)) {
        for (const cp of compSaldo.capas) {
            capasAbiertasMap.set(String(cp.mov_id), cp);
        }
    }

    const comodinesHistorial = (compSaldo?.comprobantes_cancelados || [])
        .filter(c => {
            if (!c.uso_comodin) return false;
            return anioCalendarioAR(c.fecha_cancelacion) === anioOperacion;
        })
        .sort((a, b) => new Date(a.fecha_cancelacion).getTime() - new Date(b.fecha_cancelacion).getTime())
        .map((c, idx) => ({
            numero: idx + 1,
            mov_id: c.mov_id,
            comprobante: limpiarNombreComprobante(c.descripcion),
            punto_cero: c.punto_cero,
            punto_cero_fmt: fmtFechaAR(c.punto_cero, false),
            fecha_pago: c.fecha_cancelacion,
            fecha_pago_fmt: fmtFechaAR(c.fecha_cancelacion, false),
            dias_corridos: c.dias_hasta_cancelacion || c.dias_al_cancelar || 11,
            monto_original: Number(c.monto_original || 0)
        }));

    const usadasFichaMismoAnio = (reglas.cortesias_anio_ficha === anioOperacion)
        ? (reglas.cortesias_usadas_anio_ficha || 0)
        : 0;
    const comodinesCupo = reglas.cupo_cortesias_anual || 3;
    const comodinesUsados = Math.max(usadasFichaMismoAnio, comodinesHistorial.length);
    const comodinesDisponibles = Math.max(0, comodinesCupo - comodinesUsados);
    const fechaRenovacionStr = `01/01/${anioOperacion + 1}`;

    const canceladosConBonif = (compSaldo?.comprobantes_cancelados || []).filter(c => (Number(c.financiacion_bonificada_con_iva) || 0) > 0.005);
    const finBonificadaHistTotal = compSaldo?.financiacion_historica_bonificada_total !== undefined
        ? Number(compSaldo.financiacion_historica_bonificada_total || 0)
        : canceladosConBonif.reduce((acc, c) => acc + (Number(c.financiacion_bonificada_con_iva) || 0), 0);

    // 6. Reconstruir detalle exacto de comprobante(s) origen y su Punto Cero
    let detallesRaw = Array.isArray(metaDebito.detalles_comprobantes) && metaDebito.detalles_comprobantes.length > 0
        ? metaDebito.detalles_comprobantes
        : (Array.isArray(metaPagoCapital.detalles_comprobantes) && metaPagoCapital.detalles_comprobantes.length > 0
            ? metaPagoCapital.detalles_comprobantes
            : (Array.isArray(metaPagoFin.detalles_comprobantes) && metaPagoFin.detalles_comprobantes.length > 0
                ? metaPagoFin.detalles_comprobantes
                : []));

    if (detallesRaw.length === 0 && compSaldo?.imputaciones_por_movimiento && movPagoCapital?.id) {
        const impMatch = compSaldo.imputaciones_por_movimiento[String(movPagoCapital.id)];
        if (impMatch && Array.isArray(impMatch.detalles_comprobantes)) {
            detallesRaw = impMatch.detalles_comprobantes;
        }
    }

    const origenes = [];
    for (const det of detallesRaw) {
        const debMovId = det.debito_mov_id ? parseInt(det.debito_mov_id, 10) : null;
        const compId = det.comprobante_id ? parseInt(det.comprobante_id, 10) : null;

        let debRow = null;
        if (debMovId) {
            const rDeb = await db.query(
                `SELECT id, comprobante_id, descripcion, fecha_movimiento, monto
                 FROM public.factura_cuenta_corriente_movimientos WHERE id = $1 LIMIT 1`,
                [debMovId]
            ).catch(() => ({ rows: [] }));
            debRow = rDeb.rows[0] || null;
        }

        const targetFacId = compId || (debRow?.comprobante_id ? parseInt(debRow.comprobante_id, 10) : null);
        let facOrig = null;
        let presOrig = null;
        let entregaEvt = null;

        if (targetFacId) {
            const rF = await db.query(
                `SELECT id, tipo_cbte, pto_vta, cbte_nro, nro_interno, serie_interna, fecha_emision, emitida_en, presupuesto_id, imp_total
                 FROM public.factura_facturas WHERE id = $1 LIMIT 1`,
                [targetFacId]
            ).catch(() => ({ rows: [] }));
            facOrig = rF.rows[0] || null;

            if (facOrig?.presupuesto_id) {
                const rP = await db.query(
                    `SELECT id, fecha_entrega_real, fecha_actualizacion, estado_logistico, secuencia, punto_entrega
                     FROM public.presupuestos WHERE id = $1 LIMIT 1`,
                    [facOrig.presupuesto_id]
                ).catch(() => ({ rows: [] }));
                presOrig = rP.rows[0] || null;

                const rEe = await db.query(
                    `SELECT fecha_entrega, tipo_evento, canal_entrega, receptor_nombre, receptor_vinculo
                     FROM public.entregas_eventos
                     WHERE id_presupuesto = $1 AND fecha_entrega IS NOT NULL
                     ORDER BY fecha_entrega DESC NULLS LAST, id DESC
                     LIMIT 1`,
                    [facOrig.presupuesto_id]
                ).catch(() => ({ rows: [] }));
                entregaEvt = rEe.rows[0] || null;
            }
        }

        const puntoCero = resolverPuntoCeroConJerarquia({
            entregaEvento: entregaEvt,
            presupuesto: presOrig,
            facturaOrigen: facOrig,
            debitoMov: debRow
        });

        const calPC = aFechaCalendarioAR(puntoCero.fecha);
        const calPago = aFechaCalendarioAR(fechaAcreditacion);
        const diasCalc = (calPC && calPago)
            ? Math.max(0, Math.round((calPago.getTime() - calPC.getTime()) / (1000 * 60 * 60 * 24)))
            : 0;
        const diasAlPago = (det.dias_al_pago !== undefined && det.dias_al_pago !== null)
            ? Number(det.dias_al_pago)
            : diasCalc;

        const finConIvaDet = Number(det.financiacion_con_iva_cancelada || 0);
        const conFin = Boolean(det.con_financiacion) || finConIvaDet > 0.005;

        let tramoShort = `Día ${diasAlPago} · Plazo Base`;
        if (conFin) {
            tramoShort = diasAlPago > reglas.dias_total_cortesia
                ? `Día ${diasAlPago} (> ${reglas.dias_total_cortesia}d · Servicio Activo)`
                : `Día ${diasAlPago} (Sin comodín · Servicio Activo)`;
        } else if (diasAlPago <= reglas.dias_ventana_estandar) {
            tramoShort = `Día ${diasAlPago} · Plazo Base ($0)`;
        } else if (diasAlPago <= reglas.dias_tope_sin_comodin) {
            tramoShort = `Día ${diasAlPago} · Cortesía Natural ($0)`;
        } else if (diasAlPago <= reglas.dias_total_cortesia) {
            tramoShort = `Día ${diasAlPago} · Comodín ($0)`;
        } else {
            tramoShort = `Día ${diasAlPago} · Bonificado ($0)`;
        }

        const capaHoy = debMovId ? capasAbiertasMap.get(String(debMovId)) : null;
        const capRemanenteAlPago = Number(det.capital_remanente_comprobante ?? 0);
        const capRemanenteHoy = capaHoy ? Number(capaHoy.monto_pendiente || 0) : 0;

        const comprobanteCorto = facOrig
            ? `${obtenerNombreTipoComprobante(facOrig)} ${formatearNumeroFactura(facOrig)}`
            : limpiarNombreComprobante(det.comprobante_descripcion || debRow?.descripcion);

        origenes.push({
            debito_mov_id: debMovId,
            comprobante_id: targetFacId,
            comprobante_corto: comprobanteCorto,
            monto_original: Number(debRow?.monto || facOrig?.imp_total || det.monto_total_aplicado || 0),
            punto_cero_fecha: puntoCero.fecha,
            punto_cero_fmt: fmtFechaAR(puntoCero.fecha, puntoCero.tiene_hora_real),
            punto_cero_evento: puntoCero.evento,
            fecha_vto_base: sumarDiasFecha(puntoCero.fecha, reglas.dias_ventana_estandar),
            fecha_vto_cortesia: sumarDiasFecha(puntoCero.fecha, reglas.dias_tope_sin_comodin),
            fecha_vto_comodin: sumarDiasFecha(puntoCero.fecha, reglas.dias_total_cortesia),
            fecha_acreditacion_fmt: fmtFechaAR(fechaAcreditacion, false),
            dias_al_pago: diasAlPago,
            tasa_tem: Number(det.tasa_tem || reglas.tasa_servicio_financiero),
            tasa_neta_pct: Number(det.tasa_neta_pct || Math.round((reglas.tasa_diaria * Math.max(1, diasAlPago)) * 10000) / 100),
            con_financiacion: conFin,
            tramo_corto: tramoShort,
            monto_total_aplicado: Number(det.monto_total_aplicado || 0),
            capital_cancelado: Number(det.capital_cancelado || 0),
            financiacion_neta_cancelada: Number(det.financiacion_neta_cancelada || 0),
            financiacion_iva_cancelada: Number(det.financiacion_iva_cancelada || 0),
            financiacion_con_iva_cancelada: finConIvaDet,
            capital_remanente_al_pago: capRemanenteAlPago,
            capital_remanente_hoy: capRemanenteHoy
        });
    }

    // 7. Conciliación financiera exacta contra la factura emitida
    const facNeto = Number(factura.imp_neto || 0);
    const facIva = Number(factura.imp_iva || 0);
    const facTotal = Number(factura.imp_total || 0);

    const capAplicadoTotal = Number(
        metaDebito.capital_cancelado
        ?? metaPagoCapital.capital_cancelado_sobre
        ?? origenes.reduce((acc, o) => acc + o.capital_cancelado, 0)
    );

    const pagoAcreditadoTotal = Number(
        metaDebito.monto_total_sobre
        ?? metaPagoCapital.monto_total_sobre
        ?? bankMov?.credito
        ?? sobreRow?.monto_auditado
        ?? (Math.round((capAplicadoTotal + facTotal) * 100) / 100)
    );

    const origenesFinanciados = origenes.filter(o => o.con_financiacion);
    const origenesSinCargo = origenes.filter(o => !o.con_financiacion);
    const origenPrincipal = origenesFinanciados[0] || origenes[0] || null;
    const diasPrincipales = origenPrincipal ? origenPrincipal.dias_al_pago : 0;

    // 8. Diagnóstico dinámico exacto por escenario
    const excedeTopeComodin = origenesFinanciados.some(o => o.dias_al_pago > reglas.dias_total_cortesia);
    const enVentanaSinComodines = !excedeTopeComodin && origenesFinanciados.some(
        o => o.dias_al_pago > reglas.dias_tope_sin_comodin && o.dias_al_pago <= reglas.dias_total_cortesia
    );

    let diagnosticoTipo = 'SUPERA_TOPE_COMODIN';
    let diagnosticoTitulo = '';
    let diagnosticoCuerpo = '';

    if (excedeTopeComodin) {
        diagnosticoTipo = 'SUPERA_TOPE_COMODIN';
        const refDias = origenesFinanciados.length === 1
            ? `${origenesFinanciados[0].dias_al_pago} días corridos`
            : `${Math.max(...origenesFinanciados.map(o => o.dias_al_pago))} días corridos`;
        diagnosticoTitulo = `Plazo superado respecto del tope máximo de cobertura (${refDias} vs. ${reglas.dias_total_cortesia} días máximos)`;
        diagnosticoCuerpo = `La acreditación del pago ocurrió a los ${refDias} desde la entrega/emisión origen, superando el plazo base (${reglas.dias_ventana_estandar} días), la cortesía natural (hasta el día ${reglas.dias_tope_sin_comodin}) y el tope máximo cubierto por comodín (día ${reglas.dias_total_cortesia}). Por encima del día ${reglas.dias_total_cortesia} se activa el Servicio de Financiación proporcional desde el Día 1 con independencia de contar o no con comodines disponibles.`;
        if (comodinesDisponibles > 0) {
            diagnosticoCuerpo += ` Usted conserva ${comodinesDisponibles} de ${comodinesCupo} comodines disponibles en ${anioOperacion} para eventuales pagos entre los días ${reglas.dias_tope_sin_comodin + 1} y ${reglas.dias_total_cortesia}.`;
        } else {
            diagnosticoCuerpo += ` Asimismo, su cupo anual de ${comodinesCupo} comodines para ${anioOperacion} ya fue utilizado; se renovará el ${fechaRenovacionStr}.`;
        }
    } else if (enVentanaSinComodines) {
        diagnosticoTipo = 'SIN_COMODINES_DISPONIBLES';
        diagnosticoTitulo = `Pago entre días ${reglas.dias_tope_sin_comodin + 1} y ${reglas.dias_total_cortesia} con cupo de comodines ${anioOperacion} agotado (${comodinesUsados}/${comodinesCupo} utilizados)`;
        diagnosticoCuerpo = `La acreditación ingresó a los ${diasPrincipales} días dentro de la ventana de extensión (${reglas.dias_tope_sin_comodin + 1} a ${reglas.dias_total_cortesia} días). Sin embargo, el cupo anual de ${comodinesCupo} comodines del período ${anioOperacion} ya había sido utilizado íntegramente (detallado en la tabla inferior), por lo que corresponde aplicar el Servicio de Financiación. Su cupo se renovará automáticamente el ${fechaRenovacionStr}.`;
    } else {
        diagnosticoTipo = 'GENERAL';
        diagnosticoTitulo = 'Servicio de Financiación aplicado conforme a política de cuenta corriente';
        diagnosticoCuerpo = `Comprobante emitido por Servicio de Financiación al ${reglas.tasa_servicio_financiero}% mensual lineal proporcional (${(reglas.tasa_diaria * 100).toFixed(3).replace('.', ',')}% diario + IVA 21%) sobre el capital alcanzado.`;
    }

    if (origenesSinCargo.length > 0 && origenesFinanciados.length > 0) {
        const nombresSinCargo = origenesSinCargo.map(o => `${o.comprobante_corto} (${o.dias_al_pago}d)`).join(', ');
        diagnosticoCuerpo += ` Nota: dentro de este mismo pago se aplicó además saldo a ${nombresSinCargo} sin cargo de financiación ($ 0,00).`;
    }

    const capRemanenteAlPagoTotal = origenes.reduce((acc, o) => acc + (Number(o.capital_remanente_al_pago) || 0), 0);
    const capRemanenteHoyTotal = origenes.reduce((acc, o) => acc + (Number(o.capital_remanente_hoy) || 0), 0);

    const nroFacturaFmt = formatearNumeroFactura(factura);
    const tipoCompNombre = obtenerNombreTipoComprobante(factura);
    const filename = `Trazabilidad_Servicio_Financiacion_${nroFacturaFmt}.pdf`;

    return {
        factura: {
            id: Number(factura.id),
            tipo_cbte: Number(factura.tipo_cbte),
            pto_vta: Number(factura.pto_vta),
            cbte_nro: factura.cbte_nro ? Number(factura.cbte_nro) : null,
            nro_interno: factura.nro_interno ? Number(factura.nro_interno) : null,
            numero_formateado: nroFacturaFmt,
            tipo_comprobante: tipoCompNombre,
            estado: factura.estado,
            cae: factura.cae || null,
            fecha_emision: factura.fecha_emision,
            fecha_emision_fmt: fmtFechaAR(factura.fecha_emision, false),
            es_interna: Number(factura.pto_vta) === 90,
            imp_neto: facNeto,
            imp_iva: facIva,
            imp_total: facTotal
        },
        cliente: {
            codigo: clienteCodigo || '-',
            razon_social: sanitizarTextoServicioFinanciacion(clienteRazonSocial),
            nombre_fantasia: sanitizarTextoServicioFinanciacion(clienteFantasia),
            cuit: clienteCuit
        },
        operacion_pago: {
            medio_pago: medioPagoLabel,
            recibo_ref: reciboRef,
            movimiento_bancario_id: movBancarioId,
            codigo_sobre: codigoSobre,
            fecha_acreditacion: fechaAcreditacion,
            fecha_acreditacion_fmt: fmtFechaAR(fechaAcreditacion, false),
            anio_operacion: anioOperacion,
            importe_total_acreditado: pagoAcreditadoTotal
        },
        reglas: {
            dias_ventana_estandar: reglas.dias_ventana_estandar,
            dias_gracia_natural: reglas.dias_gracia_natural,
            dias_tope_sin_comodin: reglas.dias_tope_sin_comodin,
            dias_total_cortesia: reglas.dias_total_cortesia,
            cupo_cortesias_anual: comodinesCupo,
            tasa_mensual_pct: reglas.tasa_servicio_financiero,
            tasa_diaria: reglas.tasa_diaria,
            iva_porcentaje: reglas.iva_porcentaje
        },
        origenes,
        diagnostico: {
            tipo: diagnosticoTipo,
            titulo: sanitizarTextoServicioFinanciacion(diagnosticoTitulo),
            cuerpo: sanitizarTextoServicioFinanciacion(diagnosticoCuerpo)
        },
        comodines: {
            anio: anioOperacion,
            cupo_anual: comodinesCupo,
            usados: comodinesUsados,
            disponibles: comodinesDisponibles,
            fecha_renovacion: fechaRenovacionStr,
            historial: comodinesHistorial
        },
        acompanamiento_historico: {
            operaciones_bonificadas: canceladosConBonif.length,
            total_bonificado_con_iva: Math.round(finBonificadaHistTotal * 100) / 100
        },
        liquidacion: {
            pago_acreditado_total: pagoAcreditadoTotal,
            capital_aplicado: capAplicadoTotal,
            imp_neto: facNeto,
            imp_iva: facIva,
            imp_total: facTotal,
            capital_remanente_al_pago: Math.round(capRemanenteAlPagoTotal * 100) / 100,
            capital_remanente_hoy: Math.round(capRemanenteHoyTotal * 100) / 100,
            descripcion_item_sanitizada: sanitizarTextoServicioFinanciacion(items[0]?.descripcion || '')
        },
        filename
    };
}

/**
 * Dibuja el documento de 1 página A4 "Trazabilidad y Estado del Servicio de Financiación".
 * Todas las cajas miden altura previa con heightOfString para garantizar 0 solapamientos.
 */
function dibujarTrazabilidadFinanciacionPDF(doc, datos) {
    const pageWidth = doc.page.width;
    const marginL = doc.page.margins.left;
    const marginR = doc.page.margins.right;
    const contentW = pageWidth - marginL - marginR;
    const accentColor = '#7c3aed';
    const brandDark = '#581c87';
    const compact = (datos.origenes?.length || 0) >= 3 || (datos.comodines?.historial?.length || 0) >= 3;

    // ------------------------------------------------------------------
    // 1. ENCABEZADO CORPORATIVO
    // ------------------------------------------------------------------
    let y = doc.page.margins.top;
    const logoPaths = [
        path.join(__dirname, '..', 'img', 'logo_LAMDA_grande.png'),
        path.join(__dirname, '..', '..', 'app-etiquetas', 'img', 'logo_LAMDA.png')
    ];
    let logoUsado = null;
    for (const lp of logoPaths) {
        if (fs.existsSync(lp)) {
            logoUsado = lp;
            break;
        }
    }
    if (logoUsado) {
        doc.image(logoUsado, marginL, y, { width: 84 });
    }

    const titleX = marginL + 96;
    const titleW = contentW - 96;
    doc.fontSize(11.5).font('Helvetica-Bold').fillColor('#0f172a').text(
        'TRAZABILIDAD Y ESTADO DEL SERVICIO DE FINANCIACIÓN',
        titleX,
        y + 1,
        { width: titleW }
    );
    const refCompStr = datos.factura.cae
        ? `${datos.factura.tipo_comprobante} Nº ${datos.factura.numero_formateado}  ·  CAE ${datos.factura.cae}`
        : `${datos.factura.tipo_comprobante} Nº ${datos.factura.numero_formateado}  ·  Emisión ${datos.factura.es_interna ? 'Interna' : 'Oficial'}`;
    doc.fontSize(8.2).font('Helvetica-Bold').fillColor(brandDark).text(
        `${refCompStr}  |  Emisión: ${datos.factura.fecha_emision_fmt}`,
        titleX,
        y + 17,
        { width: titleW }
    );
    doc.fontSize(7.4).font('Helvetica').fillColor('#64748b').text(
        'Detalle transparente del origen, línea de tiempo, estado de comodines y liquidación del comprobante emitido.',
        titleX,
        y + 29,
        { width: titleW }
    );

    y += 46;
    doc.moveTo(marginL, y).lineTo(pageWidth - marginR, y).strokeColor('#8e4785').lineWidth(1.5).stroke();
    y += 7;

    // ------------------------------------------------------------------
    // 2. BANDA DE CLIENTE Y OPERACIÓN DE PAGO
    // ------------------------------------------------------------------
    const bandCol1W = Math.floor(contentW * 0.52);
    const bandCol2X = marginL + bandCol1W + 10;
    const bandCol2W = contentW - bandCol1W - 18;

    const cliNombreLine = `${datos.cliente.razon_social}${datos.cliente.nombre_fantasia && datos.cliente.nombre_fantasia.toUpperCase() !== datos.cliente.razon_social.toUpperCase() ? ` (${datos.cliente.nombre_fantasia})` : ''}`;
    doc.fontSize(8.4).font('Helvetica-Bold');
    const hCliNombre = doc.heightOfString(cliNombreLine, { width: bandCol1W - 12 });
    const pagoLine = `${datos.operacion_pago.medio_pago}  ·  ${datos.operacion_pago.recibo_ref}`;
    doc.fontSize(8.0).font('Helvetica-Bold');
    const hPagoLine = doc.heightOfString(pagoLine, { width: bandCol2W });
    const bandH = Math.max(38, hCliNombre + 24, hPagoLine + 26);

    doc.save();
    doc.roundedRect(marginL, y, contentW, bandH, 4).fillColor('#f8fafc').fill();
    doc.roundedRect(marginL, y, contentW, bandH, 4).strokeColor('#cbd5e1').lineWidth(0.7).stroke();
    doc.moveTo(marginL + bandCol1W + 2, y + 6).lineTo(marginL + bandCol1W + 2, y + bandH - 6).strokeColor('#cbd5e1').lineWidth(0.6).stroke();
    doc.restore();

    doc.fontSize(6.8).font('Helvetica-Bold').fillColor('#64748b').text('CLIENTE TITULAR', marginL + 8, y + 5, { width: bandCol1W - 12 });
    doc.fontSize(8.4).font('Helvetica-Bold').fillColor('#0f172a').text(cliNombreLine, marginL + 8, y + 14, { width: bandCol1W - 12 });
    doc.fontSize(7.4).font('Helvetica').fillColor('#475569').text(
        `Código: ${datos.cliente.codigo}   ·   CUIT / Doc.: ${datos.cliente.cuit}`,
        marginL + 8,
        y + 16 + hCliNombre,
        { width: bandCol1W - 12 }
    );

    doc.fontSize(6.8).font('Helvetica-Bold').fillColor('#64748b').text('PAGO ACREDITADO VINCULADO', bandCol2X, y + 5, { width: bandCol2W });
    doc.fontSize(8.0).font('Helvetica-Bold').fillColor('#0f172a').text(
        pagoLine,
        bandCol2X,
        y + 14,
        { width: bandCol2W }
    );
    doc.fontSize(7.5).font('Helvetica').fillColor('#334155').text(
        `Acreditación: ${datos.operacion_pago.fecha_acreditacion_fmt}   ·   Importe total: `,
        bandCol2X,
        y + 16 + hPagoLine,
        { width: bandCol2W, continued: true }
    ).font('Helvetica-Bold').fillColor('#047857').text(fmtArs(datos.operacion_pago.importe_total_acreditado));

    y += bandH + (compact ? 6 : 8);

    // ------------------------------------------------------------------
    // 3. SECCIÓN 1 — LÍNEA DE TIEMPO DE LA OPERACIÓN ORIGEN
    // ------------------------------------------------------------------
    const drawSectionHeader = (titulo) => {
        doc.save();
        doc.roundedRect(marginL, y, contentW, 16, 3).fillColor('#1e293b').fill();
        doc.restore();
        doc.fontSize(7.6).font('Helvetica-Bold').fillColor('#ffffff').text(titulo, marginL + 8, y + 4.5, { width: contentW - 16 });
        y += 19;
    };

    drawSectionHeader('1. LÍNEA DE TIEMPO DE LA OPERACIÓN ORIGEN Y POLÍTICA DE PLAZOS LAMDA');

    // Barra visual de 4 tramos de la política LAMDA
    const r = datos.reglas;
    const origPrincipal = datos.origenes.find(o => o.con_financiacion) || datos.origenes[0];
    const diasMarcador = origPrincipal ? origPrincipal.dias_al_pago : 0;
    const tramoActivoIdx = diasMarcador > r.dias_total_cortesia
        ? 3
        : (diasMarcador > r.dias_tope_sin_comodin ? 2 : (diasMarcador > r.dias_ventana_estandar ? 1 : 0));

    const tramos = [
        {
            title: `Días 1 al ${r.dias_ventana_estandar}: Plazo Base`,
            sub: origPrincipal?.fecha_vto_base ? `Hasta ${fmtFechaAR(origPrincipal.fecha_vto_base)} · $ 0,00` : 'Costo $ 0,00',
            bg: '#ecfdf5',
            border: '#10b981',
            txt: '#065f46'
        },
        {
            title: `Días ${r.dias_ventana_estandar + 1} al ${r.dias_tope_sin_comodin}: Cortesía Natural`,
            sub: origPrincipal?.fecha_vto_cortesia ? `Hasta ${fmtFechaAR(origPrincipal.fecha_vto_cortesia)} · $ 0,00` : 'Costo $ 0,00',
            bg: '#eff6ff',
            border: '#0284c7',
            txt: '#075985'
        },
        {
            title: `Días ${r.dias_tope_sin_comodin + 1} al ${r.dias_total_cortesia}: Comodín`,
            sub: origPrincipal?.fecha_vto_comodin ? `Hasta ${fmtFechaAR(origPrincipal.fecha_vto_comodin)} · $ 0,00` : `${r.cupo_cortesias_anual} por año · $ 0,00`,
            bg: '#f5f3ff',
            border: '#7c3aed',
            txt: '#5b21b6'
        },
        {
            title: `Día ${r.dias_total_cortesia + 1}+: Serv. Financiación`,
            sub: `${r.tasa_mensual_pct}% mensual + IVA (desde Día 1)`,
            bg: '#fffbeb',
            border: '#d97706',
            txt: '#92400e'
        }
    ];

    const segGap = 4;
    const segW = (contentW - segGap * 3) / 4;
    const segH = 31;
    for (let i = 0; i < tramos.length; i++) {
        const sx = marginL + i * (segW + segGap);
        const tr = tramos[i];
        const esActivo = i === tramoActivoIdx;
        doc.save();
        doc.roundedRect(sx, y, segW, segH, 3).fillColor(tr.bg).fill();
        doc.roundedRect(sx, y, segW, segH, 3).strokeColor(tr.border).lineWidth(esActivo ? 1.6 : 0.7).stroke();
        doc.restore();

        doc.fontSize(6.9).font('Helvetica-Bold').fillColor(tr.txt).text(tr.title, sx + 4, y + 4, { width: segW - 8, align: 'center' });
        doc.fontSize(6.4).font('Helvetica').fillColor('#334155').text(tr.sub, sx + 4, y + 14.5, { width: segW - 8, align: 'center' });
        if (esActivo && diasMarcador > 0) {
            doc.fontSize(6.2).font('Helvetica-Bold').fillColor(tr.txt).text(
                `Acreditado: Día ${diasMarcador}`,
                sx + 4,
                y + 23,
                { width: segW - 8, align: 'center' }
            );
        }
    }
    y += segH + 5;

    // Tabla de comprobante(s) origen
    const colO = {
        comp: { x: marginL + 4, w: 120 },
        pc: { x: marginL + 128, w: 174 },
        acred: { x: marginL + 306, w: 66 },
        dias: { x: marginL + 374, w: 36 },
        tramo: { x: marginL + 414, w: contentW - 418 }
    };
    const tHeaderH = 15;
    doc.save();
    doc.rect(marginL, y, contentW, tHeaderH).fillColor('#e2e8f0').fill();
    doc.restore();
    doc.fontSize(6.8).font('Helvetica-Bold').fillColor('#1e293b');
    doc.text('Comprobante Origen', colO.comp.x, y + 4, { width: colO.comp.w });
    doc.text('Punto Cero (Evento Real)', colO.pc.x, y + 4, { width: colO.pc.w });
    doc.text('Acreditación', colO.acred.x, y + 4, { width: colO.acred.w });
    doc.text('Días', colO.dias.x, y + 4, { width: colO.dias.w, align: 'center' });
    doc.text('Tramo Aplicado', colO.tramo.x, y + 4, { width: colO.tramo.w });
    y += tHeaderH;

    const fontRow = compact ? 6.6 : 7.0;
    for (let idx = 0; idx < datos.origenes.length; idx++) {
        const o = datos.origenes[idx];
        const compTxt = `${o.comprobante_corto}\n(${fmtArs(o.monto_original)})`;
        const pcTxt = `${o.punto_cero_fmt}\n${o.punto_cero_evento}`;
        const acredTxt = o.fecha_acreditacion_fmt;
        const diasTxt = `${o.dias_al_pago}d`;
        const tramoTxt = o.tramo_corto;

        doc.fontSize(fontRow).font('Helvetica');
        const h1 = doc.heightOfString(compTxt, { width: colO.comp.w });
        const h2 = doc.heightOfString(pcTxt, { width: colO.pc.w });
        const h3 = doc.heightOfString(tramoTxt, { width: colO.tramo.w });
        const rowH = Math.max(20, Math.ceil(Math.max(h1, h2, h3)) + (compact ? 4 : 6));

        doc.save();
        doc.rect(marginL, y, contentW, rowH).fillColor(idx % 2 === 0 ? '#ffffff' : '#f8fafc').fill();
        doc.rect(marginL, y, contentW, rowH).strokeColor('#e2e8f0').lineWidth(0.5).stroke();
        doc.restore();

        const padY = 3;
        doc.fontSize(fontRow).font('Helvetica-Bold').fillColor('#0f172a').text(compTxt, colO.comp.x, y + padY, { width: colO.comp.w });
        doc.fontSize(fontRow).font('Helvetica').fillColor('#334155').text(pcTxt, colO.pc.x, y + padY, { width: colO.pc.w });
        doc.fontSize(fontRow).font('Helvetica').fillColor('#334155').text(acredTxt, colO.acred.x, y + padY, { width: colO.acred.w });
        doc.fontSize(fontRow + 0.5).font('Helvetica-Bold').fillColor(o.con_financiacion ? '#b45309' : '#047857').text(diasTxt, colO.dias.x, y + padY, { width: colO.dias.w, align: 'center' });
        doc.fontSize(fontRow).font('Helvetica-Bold').fillColor(o.con_financiacion ? '#92400e' : '#047857').text(tramoTxt, colO.tramo.x, y + padY, { width: colO.tramo.w });

        y += rowH;
    }

    y += compact ? 6 : 8;

    // ------------------------------------------------------------------
    // 4. SECCIÓN 2 — MOTIVO DE ACTIVACIÓN Y ESTADO DE COMODINES
    // ------------------------------------------------------------------
    drawSectionHeader('2. MOTIVO DE ACTIVACIÓN Y ESTADO DE COMODINES DEL PERÍODO');

    const diagBg = datos.diagnostico.tipo === 'SIN_COMODINES_DISPONIBLES' ? '#fffbeb' : '#faf5ff';
    const diagBorder = datos.diagnostico.tipo === 'SIN_COMODINES_DISPONIBLES' ? '#d97706' : accentColor;
    const diagTitleColor = datos.diagnostico.tipo === 'SIN_COMODINES_DISPONIBLES' ? '#92400e' : brandDark;

    const diagTextW = contentW - 18;
    doc.fontSize(7.8).font('Helvetica-Bold');
    const hDiagT = doc.heightOfString(datos.diagnostico.titulo, { width: diagTextW });
    doc.fontSize(7.2).font('Helvetica');
    const hDiagB = doc.heightOfString(datos.diagnostico.cuerpo, { width: diagTextW, lineGap: 1.0 });
    const diagBoxH = 6 + hDiagT + 3 + hDiagB + 6;

    doc.save();
    doc.roundedRect(marginL, y, contentW, diagBoxH, 4).fillColor(diagBg).fill();
    doc.roundedRect(marginL, y, contentW, diagBoxH, 4).strokeColor(diagBorder).lineWidth(0.9).stroke();
    doc.rect(marginL, y, 4, diagBoxH).fillColor(diagBorder).fill();
    doc.restore();

    doc.fontSize(7.8).font('Helvetica-Bold').fillColor(diagTitleColor).text(datos.diagnostico.titulo, marginL + 10, y + 6, { width: diagTextW });
    doc.fontSize(7.2).font('Helvetica').fillColor('#1e293b').text(datos.diagnostico.cuerpo, marginL + 10, y + 6 + hDiagT + 3, { width: diagTextW, lineGap: 1.0 });
    y += diagBoxH + 5;

    // Estado de comodines del año calendario + fecha exacta de renovación
    const com = datos.comodines;
    const comSummaryTxt = `Comodines de extensión sin cargo (${com.cupo_anual} por año calendario · Período ${com.anio}):   Usados: ${com.usados}   |   Disponibles: ${com.disponibles}   |   Próxima renovación: ${com.fecha_renovacion}`;
    const comStripH = 19;
    doc.save();
    doc.roundedRect(marginL, y, contentW, comStripH, 3).fillColor(com.disponibles === 0 ? '#fef2f2' : '#f0fdf4').fill();
    doc.roundedRect(marginL, y, contentW, comStripH, 3).strokeColor(com.disponibles === 0 ? '#fca5a5' : '#86efac').lineWidth(0.7).stroke();
    doc.restore();
    doc.fontSize(7.1).font('Helvetica-Bold').fillColor(com.disponibles === 0 ? '#991b1b' : '#166534').text(
        comSummaryTxt,
        marginL + 8,
        y + 5.5,
        { width: contentW - 16 }
    );
    y += comStripH + 4;

    if (com.historial.length > 0) {
        const colC = {
            nro: { x: marginL + 4, w: 32 },
            fechaPago: { x: marginL + 38, w: 78 },
            comp: { x: marginL + 118, w: 185 },
            pc: { x: marginL + 305, w: 118 },
            dias: { x: marginL + 425, w: contentW - 429 }
        };
        doc.save();
        doc.rect(marginL, y, contentW, 13).fillColor('#e2e8f0').fill();
        doc.restore();
        doc.fontSize(6.6).font('Helvetica-Bold').fillColor('#1e293b');
        doc.text('Comodín', colC.nro.x, y + 3.5, { width: colC.nro.w });
        doc.text('Fecha de Pago', colC.fechaPago.x, y + 3.5, { width: colC.fechaPago.w });
        doc.text('Comprobante Cubierto sin Cargo', colC.comp.x, y + 3.5, { width: colC.comp.w });
        doc.text('Punto Cero Origen', colC.pc.x, y + 3.5, { width: colC.pc.w });
        doc.text('Plazo', colC.dias.x, y + 3.5, { width: colC.dias.w, align: 'right' });
        y += 13;

        const maxComRows = com.historial.slice(0, 4);
        for (let i = 0; i < maxComRows.length; i++) {
            const ch = maxComRows[i];
            const rh = 13;
            doc.save();
            doc.rect(marginL, y, contentW, rh).fillColor(i % 2 === 0 ? '#ffffff' : '#f8fafc').fill();
            doc.rect(marginL, y, contentW, rh).strokeColor('#e2e8f0').lineWidth(0.5).stroke();
            doc.restore();

            doc.fontSize(6.6).font('Helvetica-Bold').fillColor('#475569').text(`#${ch.numero}`, colC.nro.x, y + 3, { width: colC.nro.w });
            doc.fontSize(6.6).font('Helvetica').fillColor('#0f172a').text(ch.fecha_pago_fmt, colC.fechaPago.x, y + 3, { width: colC.fechaPago.w });
            doc.fontSize(6.6).font('Helvetica-Bold').fillColor('#0f172a').text(ch.comprobante, colC.comp.x, y + 3, { width: colC.comp.w });
            doc.fontSize(6.6).font('Helvetica').fillColor('#475569').text(ch.punto_cero_fmt, colC.pc.x, y + 3, { width: colC.pc.w });
            doc.fontSize(6.6).font('Helvetica-Bold').fillColor('#5b21b6').text(`${ch.dias_corridos} días ($0)`, colC.dias.x, y + 3, { width: colC.dias.w, align: 'right' });
            y += rh;
        }
        y += 3;
    } else if (com.usados === 0) {
        doc.fontSize(6.9).font('Helvetica').fillColor('#166534').text(
            `• Sin comodines utilizados en ${com.anio}: mantiene disponibles sus ${com.cupo_cortesias_anual} comodines para pagos entre los días ${r.dias_tope_sin_comodin + 1} y ${r.dias_total_cortesia}.`,
            marginL + 4,
            y,
            { width: contentW - 8 }
        );
        y += 12;
    }

    if (datos.acompanamiento_historico.total_bonificado_con_iva > 0.01) {
        const histTxt = `• Acompañamiento histórico de la cuenta: en ${datos.acompanamiento_historico.operaciones_bonificadas} operación(es) previa(s) con plazo extendido (> ${r.dias_total_cortesia} días), LAMDA bonificó un total de ${fmtArs(datos.acompanamiento_historico.total_bonificado_con_iva)} de Servicio de Financiación a costo $ 0,00.`;
        doc.fontSize(6.9).font('Helvetica');
        const hHist = doc.heightOfString(histTxt, { width: contentW - 8 });
        doc.fillColor('#334155').text(histTxt, marginL + 4, y, { width: contentW - 8 });
        y += hHist + 3;
    }

    y += compact ? 4 : 6;

    // ------------------------------------------------------------------
    // 5. SECCIÓN 3 — LIQUIDACIÓN EXACTA Y ESTADO DEL CAPITAL
    // ------------------------------------------------------------------
    drawSectionHeader('3. LIQUIDACIÓN TRANSPARENTE DEL COMPROBANTE Y ESTADO DEL CAPITAL');

    const liq = datos.liquidacion;
    let formulaTxt = '';
    if (datos.origenes.filter(o => o.con_financiacion).length === 1) {
        const o0 = origenesPrincipalesSafe(datos);
        const tasaDiariaPct = (r.tasa_diaria * 100).toFixed(3).replace('.', ',');
        const tasaNetaFmt = Number(o0.tasa_neta_pct || 0).toFixed(2).replace('.', ',');
        formulaTxt = `Cálculo proporcional: ${fmtArs(o0.capital_cancelado)} de capital alcanzado × (${r.tasa_mensual_pct}% mensual / ${tasaDiariaPct}% diario × ${o0.dias_al_pago} días = ${tasaNetaFmt}%) = ${fmtArs(liq.imp_neto)} Neto + ${fmtArs(liq.imp_iva)} IVA (21%) = ${fmtArs(liq.imp_total)}.`;
    } else {
        const tasaDiariaPct = (r.tasa_diaria * 100).toFixed(3).replace('.', ',');
        formulaTxt = `Cálculo proporcional por comprobante al ${r.tasa_mensual_pct}% mensual lineal (${tasaDiariaPct}% diario) sobre capital alcanzado: Neto ${fmtArs(liq.imp_neto)} + IVA 21% ${fmtArs(liq.imp_iva)} = ${fmtArs(liq.imp_total)}.`;
    }
    doc.fontSize(7.1).font('Helvetica');
    const hForm = doc.heightOfString(formulaTxt, { width: contentW - 14 });
    const formBoxH = hForm + 8;
    doc.save();
    doc.roundedRect(marginL, y, contentW, formBoxH, 3).fillColor('#f1f5f9').fill();
    doc.roundedRect(marginL, y, contentW, formBoxH, 3).strokeColor('#cbd5e1').lineWidth(0.5).stroke();
    doc.restore();
    doc.fontSize(7.1).font('Helvetica').fillColor('#1e293b').text(formulaTxt, marginL + 7, y + 4, { width: contentW - 14 });
    y += formBoxH + 5;

    // Cuadro de conciliación contable del pago vs comprobante emitido
    const concRows = [
        { label: `Total acreditado en ${datos.operacion_pago.medio_pago} (${datos.operacion_pago.recibo_ref})`, val: fmtArs(liq.pago_acreditado_total), bold: false, color: '#0f172a', bg: '#ffffff' },
        { label: 'Capital aplicado a comprobante(s) origen', val: fmtArs(liq.capital_aplicado), bold: false, color: '#0f172a', bg: '#f8fafc' },
        { label: `Servicio de Financiación LAMDA — Neto gravado`, val: fmtArs(liq.imp_neto), bold: false, color: '#334155', bg: '#ffffff' },
        { label: `IVA Servicio de Financiación (${r.iva_porcentaje}%)`, val: fmtArs(liq.imp_iva), bold: false, color: '#334155', bg: '#f8fafc' },
        { label: `Total ${datos.factura.tipo_comprobante} Nº ${datos.factura.numero_formateado} (ya cubierto con el pago)`, val: fmtArs(liq.imp_total), bold: true, color: brandDark, bg: '#f5f3ff' }
    ];

    for (const cr of concRows) {
        const rh = 14.5;
        doc.save();
        doc.rect(marginL, y, contentW, rh).fillColor(cr.bg).fill();
        doc.rect(marginL, y, contentW, rh).strokeColor('#cbd5e1').lineWidth(0.5).stroke();
        doc.restore();
        doc.fontSize(7.2).font(cr.bold ? 'Helvetica-Bold' : 'Helvetica').fillColor(cr.color).text(cr.label, marginL + 8, y + 3.5, { width: contentW - 125 });
        doc.fontSize(7.4).font('Helvetica-Bold').fillColor(cr.color).text(cr.val, marginL + contentW - 115, y + 3.5, { width: 107, align: 'right' });
        y += rh;
    }

    y += 5;

    // Banner de saldo de capital resultante en factura(s) origen
    const tieneRemanente = liq.capital_remanente_al_pago > 0.01;
    let capTitulo = '';
    let capCuerpo = '';
    if (tieneRemanente) {
        const listaComp = datos.origenes.filter(o => o.capital_remanente_al_pago > 0.01).map(o => `${o.comprobante_corto} (${fmtArs(o.capital_remanente_al_pago)})`).join(', ');
        capTitulo = `SALDO DE CAPITAL PENDIENTE EN COMPROBANTE(S) ORIGEN TRAS ESTA OPERACIÓN: ${fmtArs(liq.capital_remanente_al_pago)}`;
        capCuerpo = `Del pago total de ${fmtArs(liq.pago_acreditado_total)}, se aplicaron ${fmtArs(liq.imp_total)} al Servicio de Financiación emitido en este comprobante y ${fmtArs(liq.capital_aplicado)} al capital, quedando un remanente de capital en ${listaComp || 'su comprobante origen'}.`;
        if (liq.capital_remanente_hoy <= 0.01) {
            capCuerpo += ' Estado actual al día de emisión de este informe: ese saldo ya fue cancelado ($ 0,00).';
        }
    } else {
        capTitulo = 'CAPITAL DE LA OPERACIÓN ORIGEN CANCELADO AL 100% ($ 0,00 PENDIENTES)';
        capCuerpo = `Con la aplicación de ${fmtArs(liq.capital_aplicado)} a capital y ${fmtArs(liq.imp_total)} a Servicio de Financiación, la factura origen quedó completamente saldada.`;
    }

    const capW = contentW - 18;
    doc.fontSize(7.3).font('Helvetica-Bold');
    const hCapT = doc.heightOfString(capTitulo, { width: capW });
    doc.fontSize(6.9).font('Helvetica');
    const hCapB = doc.heightOfString(capCuerpo, { width: capW, lineGap: 0.9 });
    const capBoxH = 5 + hCapT + 2 + hCapB + 5;

    const capBg = tieneRemanente ? '#eff6ff' : '#f0fdf4';
    const capBorder = tieneRemanente ? '#2563eb' : '#16a34a';
    const capColor = tieneRemanente ? '#1e3a8a' : '#166534';

    doc.save();
    doc.roundedRect(marginL, y, contentW, capBoxH, 4).fillColor(capBg).fill();
    doc.roundedRect(marginL, y, contentW, capBoxH, 4).strokeColor(capBorder).lineWidth(0.8).stroke();
    doc.restore();

    doc.fontSize(7.3).font('Helvetica-Bold').fillColor(capColor).text(capTitulo, marginL + 9, y + 5, { width: capW });
    doc.fontSize(6.9).font('Helvetica').fillColor('#1e293b').text(capCuerpo, marginL + 9, y + 5 + hCapT + 2, { width: capW, lineGap: 0.9 });

    y += capBoxH + 8;

    // ------------------------------------------------------------------
    // 6. PIE INSTITUCIONAL
    // ------------------------------------------------------------------
    const footerY = Math.max(y, doc.page.height - 58);
    doc.moveTo(marginL, footerY).lineTo(pageWidth - marginR, footerY).strokeColor('#e2e8f0').lineWidth(0.6).stroke();
    doc.fontSize(6.7).font('Helvetica').fillColor('#475569').text(
        `Opciones a costo $ 0,00 en próximas órdenes: pago dentro de los ${r.dias_ventana_estandar} días base (+${r.dias_gracia_natural} de cortesía), uso de comodines hasta el día ${r.dias_total_cortesia} o emisión de eCheq.`,
        marginL,
        footerY + 4,
        { width: contentW, align: 'center' }
    );
    doc.fontSize(6.7).font('Helvetica-Oblique').fillColor('#64748b').text(
        'Administración y Finanzas LAMDA  ·  Av. 19 Nº 406  ·  Tel/WA: 221-6615746',
        marginL,
        footerY + 14,
        { width: contentW, align: 'center' }
    );
}

function origenesPrincipalesSafe(datos) {
    return datos.origenes.find(o => o.con_financiacion) || datos.origenes[0] || {
        capital_cancelado: datos.liquidacion.capital_aplicado,
        dias_al_pago: 0,
        tasa_neta_pct: 0
    };
}

async function generarTrazabilidadFinanciacionPdfBuffer(facturaId, db = pool) {
    const datos = await obtenerDatosTrazabilidadFinanciacion(facturaId, db);

    const doc = new PDFDocument({
        size: 'A4',
        margins: { top: 30, bottom: 28, left: 36, right: 36 },
        info: {
            Title: `Trazabilidad y Estado del Servicio de Financiación - ${datos.factura.numero_formateado}`,
            Author: 'LAMDA Facturación',
            Subject: 'Trazabilidad y Estado del Servicio de Financiación'
        }
    });

    const buffers = [];
    doc.on('data', b => buffers.push(b));

    const pdfBuffer = await new Promise((resolve, reject) => {
        doc.on('end', () => resolve(Buffer.concat(buffers)));
        doc.on('error', reject);

        try {
            dibujarTrazabilidadFinanciacionPDF(doc, datos);
            doc.end();
        } catch (err) {
            reject(err);
        }
    });

    return {
        buffer: pdfBuffer,
        filename: datos.filename,
        datos
    };
}

module.exports = {
    SQL_ES_SERVICIO_FINANCIACION,
    esFacturaServicioFinanciacion,
    sanitizarTextoServicioFinanciacion,
    construirMensajeDefaultServicioFinanciacion,
    obtenerDatosTrazabilidadFinanciacion,
    resolverPuntoCeroConJerarquia,
    dibujarTrazabilidadFinanciacionPDF,
    generarTrazabilidadFinanciacionPdfBuffer
};
