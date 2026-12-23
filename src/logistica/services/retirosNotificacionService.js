'use strict';

/**
 * Servicio unificado de notificación corta por WhatsApp al concretar un Retiro en calle.
 *
 * Reglas operativas LAMDA:
 * - Mensaje sobrio (Opción B en whatsappMensajesService.construirMensajeRetiroConfirmado):
 *   constancia física mínima (bultos / kilos / producto) o fallback limpio al #ID, cero emojis, cero URLs.
 * - Destinatarios: contactos del cliente en Búnker con `enviar_alerta = true` vía clienteResolver.
 *   `responsable_celular` se usa únicamente como respaldo cuando el cliente no tiene contactos con alerta activa.
 * - Motor WhatsApp propio (:3004) respetando protección dual de Laboratorio (`esModoLaboratorioWa`).
 */

const { pool } = require('../config/database');
const { obtenerClienteUnificado, resolverDestinatariosAlertaEntrega } = require('./clienteResolver');
const { normalizarTelefonoArgentinoCanon } = require('./retirosCheckinService');
const whatsappMensajesService = require('../../shared/whatsappMensajesService');

async function despacharTextoWhatsAppADestinatarios(whatsappDestinatarios, mensajeTexto, tagLog = 'MOVIL-RETIRO-WA') {
    const facturacionUrl = (process.env.FACTURACION_API_URL || 'http://127.0.0.1:3004').replace(/\/+$/, '');
    let enviados = 0;
    const errores = [];

    for (const whatsappDestino of whatsappDestinatarios) {
        try {
            const resMsg = await fetch(`${facturacionUrl}/facturacion/whatsapp/enviar-mensaje`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    destinatarios: whatsappDestino,
                    mensajeTexto
                })
            });
            const dataMsg = await resMsg.json().catch(() => ({}));
            if (resMsg.ok && dataMsg.success) {
                enviados++;
                console.log(`[${tagLog}] ✅ Aviso corto de retiro enviado a ${whatsappDestino}`);
            } else {
                errores.push(dataMsg.error || dataMsg.message || `Error HTTP ${resMsg.status}`);
            }
        } catch (errWa) {
            errores.push(errWa.message);
        }
    }

    return {
        enviado: enviados > 0,
        enviados,
        destinatarios: whatsappDestinatarios,
        mensajeTexto,
        errores
    };
}

function resolverDestinatariosRetiroConRespaldo(contactInfo, responsableCelularFallback = null) {
    const destinatariosObjetos = contactInfo ? resolverDestinatariosAlertaEntrega(contactInfo) : [];
    const numerosSet = new Set();

    for (const d of destinatariosObjetos) {
        if (d && d.numero) {
            numerosSet.add(String(d.numero).trim());
        }
    }

    // Respaldo estricto: usar responsable_celular únicamente si el cliente no tiene contactos con alerta activa
    if (numerosSet.size === 0 && responsableCelularFallback) {
        const canon = normalizarTelefonoArgentinoCanon(responsableCelularFallback);
        if (canon) {
            numerosSet.add(canon);
        } else {
            const digits = String(responsableCelularFallback).replace(/\D/g, '');
            if (digits.length >= 8) {
                numerosSet.add(digits);
            }
        }
    }

    return Array.from(numerosSet);
}

/**
 * Envía el aviso corto por WhatsApp confirmando el retiro de una Orden de Tratamiento (`RT-<id>`).
 * @param {Object} dbPool
 * @param {number|string} idOrdenOrHash - ID numérico, `'RT-45'` o `codigo_qr_hash`
 */
async function enviarAvisoWhatsAppRetiroTratamiento(dbPool, idOrdenOrHash) {
    const db = dbPool || pool;
    try {
        const raw = String(idOrdenOrHash ?? '').trim();
        if (!raw) {
            return { enviado: false, destinatarios: [], errores: ['Identificador de retiro inválido'] };
        }

        const cleanStr = raw.toUpperCase().startsWith('RT-') ? raw.slice(3).trim() : raw;
        const isNumeric = /^\d+$/.test(cleanStr);
        const idNum = isNumeric ? parseInt(cleanStr, 10) : null;

        const ordRes = await db.query(
            `SELECT
                o.id,
                o.id_cliente,
                o.responsable_celular,
                COALESCE(
                    (
                        SELECT json_agg(
                            json_build_object(
                                'bultos', d.bultos,
                                'tipo_bulto', COALESCE(d.tipo_bulto, 'Bolsa'),
                                'kilos', d.kilos,
                                'descripcion_externa', d.descripcion_externa,
                                'articulo_descripcion_sugerida', d.articulo_descripcion_sugerida
                            )
                            ORDER BY d.id ASC
                        )
                        FROM public.ordenes_tratamiento_detalles d
                        WHERE d.id_orden_tratamiento = o.id
                    ),
                    '[]'::json
                ) AS detalles
             FROM public.ordenes_tratamiento o
             WHERE ($1::integer IS NOT NULL AND o.id = $1)
                OR o.codigo_qr_hash = $2
             LIMIT 1`,
            [idNum, raw]
        );

        if (ordRes.rowCount === 0) {
            return { enviado: false, destinatarios: [], errores: ['Orden de retiro no encontrada'] };
        }

        const orden = ordRes.rows[0];
        const codigoRetiro = `RT-${orden.id}`;
        const contactInfo = await obtenerClienteUnificado(db, orden.id_cliente);
        const whatsappDestinatarios = resolverDestinatariosRetiroConRespaldo(contactInfo, orden.responsable_celular);

        if (whatsappDestinatarios.length === 0) {
            return {
                enviado: false,
                codigo_retiro: codigoRetiro,
                destinatarios: [],
                errores: ['El cliente no tiene número de WhatsApp con alerta activa ni celular de respaldo']
            };
        }

        const mensajeTexto = whatsappMensajesService.construirMensajeRetiroConfirmado({
            codigoRetiro,
            detalles: Array.isArray(orden.detalles) ? orden.detalles : []
        });

        const resEnvio = await despacharTextoWhatsAppADestinatarios(
            whatsappDestinatarios,
            mensajeTexto,
            `MOVIL-RETIRO-${codigoRetiro}`
        );

        return {
            ...resEnvio,
            codigo_retiro: codigoRetiro
        };
    } catch (err) {
        console.error('[MOVIL-RETIRO-WA] ❌ Error enviando aviso de retiro RT:', err.message);
        return { enviado: false, destinatarios: [], errores: [err.message] };
    }
}

/**
 * Envía el aviso corto por WhatsApp confirmando una Orden de Retiro Comercial (`public.presupuestos`).
 * @param {Object} dbPool
 * @param {number|string} idPresupuesto
 */
async function enviarAvisoWhatsAppOrdenRetiroComercial(dbPool, idPresupuesto) {
    const db = dbPool || pool;
    try {
        const idNum = parseInt(String(idPresupuesto ?? '').trim(), 10);
        if (!Number.isInteger(idNum) || idNum <= 0) {
            return { enviado: false, destinatarios: [], errores: ['ID de Orden de Retiro inválido'] };
        }

        const presRes = await db.query(
            `SELECT id, id_cliente
             FROM public.presupuestos
             WHERE id = $1
             LIMIT 1`,
            [idNum]
        );
        if (presRes.rowCount === 0) {
            return { enviado: false, destinatarios: [], errores: ['Orden de Retiro no encontrada'] };
        }

        const pres = presRes.rows[0];
        const itemsRes = await db.query(
            `SELECT cantidad, descripcion, descripcion_bunker, articulo
             FROM public.v_presupuestos_detalles_resueltos
             WHERE id_presupuesto = $1
             ORDER BY id ASC`,
            [idNum]
        );

        const contactInfo = await obtenerClienteUnificado(db, pres.id_cliente);
        const whatsappDestinatarios = resolverDestinatariosRetiroConRespaldo(contactInfo, null);

        if (whatsappDestinatarios.length === 0) {
            return {
                enviado: false,
                codigo_retiro: String(pres.id),
                destinatarios: [],
                errores: ['El cliente no tiene número de WhatsApp configurado para alertas']
            };
        }

        const mensajeTexto = whatsappMensajesService.construirMensajeRetiroConfirmado({
            codigoRetiro: String(pres.id),
            itemsComerciales: itemsRes.rows || []
        });

        const resEnvio = await despacharTextoWhatsAppADestinatarios(
            whatsappDestinatarios,
            mensajeTexto,
            `MOVIL-ORDEN-RETIRO-${pres.id}`
        );

        return {
            ...resEnvio,
            codigo_retiro: String(pres.id)
        };
    } catch (err) {
        console.error('[MOVIL-ORDEN-RETIRO-WA] ❌ Error enviando aviso de Orden de Retiro:', err.message);
        return { enviado: false, destinatarios: [], errores: [err.message] };
    }
}

module.exports = {
    resolverDestinatariosRetiroConRespaldo,
    enviarAvisoWhatsAppRetiroTratamiento,
    enviarAvisoWhatsAppOrdenRetiroComercial
};
