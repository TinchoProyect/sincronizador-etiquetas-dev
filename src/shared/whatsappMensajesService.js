'use strict';

/**
 * Fuente única de verdad para textos automáticos salientes por WhatsApp hacia clientes.
 * Estándar: cero emojis, cero URLs, 1-2 líneas directas y cierre sobrio.
 */

const REGEX_EMOJI = /[\p{Extended_Pictographic}\uFE0F]/u;
const REGEX_URL = /https?:\/\/|www\./i;

function contieneEmoji(texto) {
    return REGEX_EMOJI.test(String(texto || ''));
}

function contieneUrl(texto) {
    return REGEX_URL.test(String(texto || ''));
}

/**
 * Resuelve la etiqueta formal del tipo de comprobante de facturación.
 * @param {Object} factura
 * @returns {string}
 */
function resolverTipoComprobanteLabel(factura = {}) {
    const ptoVta = parseInt(factura.pto_vta || 0, 10);
    const tipoCbte = parseInt(factura.tipo_cbte || 0, 10);
    const esNC = [3, 8, 13].includes(tipoCbte);

    if (ptoVta === 90) {
        return esNC ? 'Nota de Crédito Interna' : 'Comprobante Interno';
    }

    const map = {
        1: 'Factura A',
        6: 'Factura B',
        11: 'Factura C',
        3: 'Nota de Crédito A',
        8: 'Nota de Crédito B',
        13: 'Nota de Crédito C'
    };
    return map[tipoCbte] || (esNC ? 'Nota de Crédito' : 'Factura');
}

function construirMensajeFactura({
    tipoComp = 'Factura',
    nroComprobante = '',
    esServicioFinanciacion = false,
    incluyeTrazabilidad = false
} = {}) {
    const tipo = String(tipoComp || 'Factura').trim();
    const nro = String(nroComprobante || '').trim();
    const compStr = nro ? `${tipo} Nº ${nro}` : tipo;

    if (esServicioFinanciacion && incluyeTrazabilidad) {
        return `Adjuntamos ${compStr} (Servicio de Financiación y Trazabilidad).\nMuchas gracias.`;
    }
    if (esServicioFinanciacion) {
        return `Adjuntamos ${compStr} (Servicio de Financiación).\nMuchas gracias.`;
    }
    return `Adjuntamos ${compStr}.\nMuchas gracias.`;
}

function construirMensajeLoteFacturas({ cantidad = 1, incluyeTrazabilidad = false } = {}) {
    const cant = Math.max(1, parseInt(cantidad || 1, 10) || 1);
    if (cant === 1 && incluyeTrazabilidad) {
        return 'Adjuntamos comprobante (Servicio de Financiación y Trazabilidad).\nMuchas gracias.';
    }
    if (cant > 1 && incluyeTrazabilidad) {
        return `Adjuntamos ${cant} comprobantes (con Trazabilidad del Servicio de Financiación).\nMuchas gracias.`;
    }
    if (cant > 1) {
        return `Adjuntamos ${cant} comprobantes de su cuenta.\nMuchas gracias.`;
    }
    return 'Adjuntamos comprobante electrónico.\nMuchas gracias.';
}

function construirMensajeReciboPago({
    nroComprobante = '',
    esPagoEmitido = false,
    incluyePoliticas = false,
    codigoSobre = null,
    incluyeAnexosSobre = false
} = {}) {
    const nro = String(nroComprobante || '').trim();
    const sobre = codigoSobre ? String(codigoSobre).trim() : '';

    if (esPagoEmitido) {
        return `Adjuntamos comprobante de transferencia ${nro || 'emitida'}.\nMuchas gracias.`;
    }
    if (sobre && incluyeAnexosSobre) {
        return `Adjuntamos Recibo de pago ${nro} y respaldo de Sobre #${sobre}.\nMuchas gracias.`;
    }
    if (sobre) {
        return `Adjuntamos Recibo de pago ${nro} (Sobre #${sobre}).\nMuchas gracias.`;
    }
    if (incluyePoliticas) {
        return `Adjuntamos Recibo de pago ${nro} y Políticas de Financiación.\nMuchas gracias.`;
    }
    return `Adjuntamos Recibo de pago ${nro}.\nMuchas gracias.`;
}

function construirMensajeComprobanteCC({
    nroComprobante = '',
    esFactura = false,
    esPagoEmitido = false,
    incluyePoliticas = false,
    codigoSobre = null,
    incluyeAnexosSobre = false
} = {}) {
    if (esFactura) {
        const nro = String(nroComprobante || '').trim();
        return `Adjuntamos comprobante ${nro} de su Cuenta Corriente.\nMuchas gracias.`;
    }
    return construirMensajeReciboPago({
        nroComprobante,
        esPagoEmitido,
        incluyePoliticas,
        codigoSobre,
        incluyeAnexosSobre
    });
}

function construirMensajeComprobantesMultiCC({
    cantFacturas = 0,
    cantNC = 0,
    cantPagos = 0,
    cantOtros = 0,
    total = 0
} = {}) {
    const nTotal = Math.max(1, Number(total) || (cantFacturas + cantNC + cantPagos + cantOtros) || 1);

    if (cantPagos > 0 && cantFacturas === 0 && cantNC === 0 && cantOtros === 0) {
        return nTotal === 1
            ? 'Adjuntamos el recibo de pago de su Cuenta Corriente.\nMuchas gracias.'
            : 'Adjuntamos los recibos de pago de su Cuenta Corriente.\nMuchas gracias.';
    }
    if (cantFacturas > 0 && cantNC === 0 && cantPagos === 0 && cantOtros === 0) {
        return nTotal === 1
            ? 'Adjuntamos la factura de su Cuenta Corriente.\nMuchas gracias.'
            : 'Adjuntamos las facturas de su Cuenta Corriente.\nMuchas gracias.';
    }
    if (cantNC > 0 && cantFacturas === 0 && cantPagos === 0 && cantOtros === 0) {
        return nTotal === 1
            ? 'Adjuntamos la nota de crédito de su Cuenta Corriente.\nMuchas gracias.'
            : 'Adjuntamos las notas de crédito de su Cuenta Corriente.\nMuchas gracias.';
    }
    if (cantFacturas > 0 && cantNC > 0 && cantPagos === 0 && cantOtros === 0) {
        return 'Adjuntamos factura y nota de crédito de su Cuenta Corriente.\nMuchas gracias.';
    }
    return 'Adjuntamos los comprobantes de su Cuenta Corriente.\nMuchas gracias.';
}

function construirMensajeResumenCC({ esChequeReciente = false, incluyePoliticas = false, saldoTexto = '' } = {}) {
    let opening = 'Resumen actualizado de Cuenta Corriente.';
    let closing = 'Gracias por elegirnos.';

    if (esChequeReciente && incluyePoliticas) {
        opening = 'Adjuntamos comprobante de cheque, resumen actualizado de Cuenta Corriente y Políticas de Financiación.';
    } else if (esChequeReciente) {
        opening = 'Adjuntamos comprobante de cheque y resumen actualizado de Cuenta Corriente.';
        closing = 'Muchas gracias.';
    } else if (incluyePoliticas) {
        opening = 'Resumen actualizado de Cuenta Corriente y Políticas de Financiación.';
    }

    const saldoClean = String(saldoTexto || '').trim();
    if (saldoClean) {
        return `${opening}\nSaldo total: ${saldoClean}\n${closing}`;
    }
    return `${opening}\n${closing}`;
}

const presupuestoEstadoCuentaHelper = require('./presupuestoEstadoCuentaHelper');

function construirMensajePresupuesto(opts = {}) {
    return presupuestoEstadoCuentaHelper.construirMensajeWhatsappPresupuesto(opts);
}

function construirMensajeInicioRuta({ textoPedidos = '', numeroPedido = '', ventanaHoraria = '' } = {}) {
    const txt = String(textoPedidos || '').trim();
    const nro = String(numeroPedido || '').trim();
    const win = String(ventanaHoraria || '').trim();
    const sufijoHora = win ? ` Estimamos pasar entre las ${win}.` : '';

    if (txt) {
        return `LAMDA en camino con su ${txt}.${sufijoHora}\nMuchas gracias.`;
    }
    if (nro) {
        return `LAMDA en camino con su pedido #${nro}.${sufijoHora}\nMuchas gracias.`;
    }
    return `LAMDA en camino con su pedido.${sufijoHora}\nMuchas gracias.`;
}

function construirMensajeEntregaConfirmada({
    numeroPedido = '',
    entregadoATercero = false,
    receptorNombre = '',
    terceroLugarReferencia = '',
    terceroTelefono = ''
} = {}) {
    const nro = String(numeroPedido || '').trim();
    const prefijo = nro ? `Pedido #${nro} entregado.` : 'Pedido entregado.';

    if (entregadoATercero) {
        const rec = String(receptorNombre || '').trim();
        const lug = String(terceroLugarReferencia || '').trim();
        const tel = String(terceroTelefono || '').trim();
        const partes = [];
        if (rec && lug) {
            partes.push(`Lo recibió ${rec} en ${lug}`);
        } else if (rec) {
            partes.push(`Lo recibió ${rec}`);
        } else if (lug) {
            partes.push(`Dejado en ${lug}`);
        }
        if (tel) {
            partes.push(`(Tel: ${tel})`);
        }
        if (partes.length > 0) {
            return `${prefijo} ${partes.join(' ')}.\nMuchas gracias.`;
        }
    }

    return `${prefijo}\nMuchas gracias.`;
}

function formatearCuitAR(cuit) {
    const digits = String(cuit || '').replace(/\D/g, '');
    if (digits.length === 11) {
        return `${digits.slice(0, 2)}-${digits.slice(2, 10)}-${digits.slice(10)}`;
    }
    return String(cuit || '').trim();
}

function construirMensajeRetiroDeposito({
    clienteNombre = '',
    numeroPedido = '',
    horaTexto = '',
    receptorNombre = '',
    receptorDni = '',
    observaciones = ''
} = {}) {
    const clienteClean = String(clienteNombre || '').trim();
    const nro = String(numeroPedido || '').trim();
    const hora = String(horaTexto || '').trim();
    const rec = String(receptorNombre || '').trim();
    const dni = String(receptorDni || '').trim();
    const obs = String(observaciones || '').trim();

    const saludo = clienteClean ? `Hola ${clienteClean},` : 'Hola,';
    const horaParte = hora ? ` hoy a las ${hora} hs` : '';
    const pedParte = nro ? `el pedido #${nro}` : 'tu pedido';
    const linea1 = `${saludo} te confirmamos que ${pedParte} fue retirado en nuestro depósito${horaParte}.`;

    const partesReceptor = [];
    if (rec && dni) {
        partesReceptor.push(`Retiró: ${rec} (DNI ${dni})`);
    } else if (rec) {
        partesReceptor.push(`Retiró: ${rec}`);
    } else if (dni) {
        partesReceptor.push(`DNI de quien retiró: ${dni}`);
    }

    if (obs) {
        if (partesReceptor.length > 0) {
            partesReceptor[0] = `${partesReceptor[0]} — ${obs}`;
        } else {
            partesReceptor.push(`Referencia: ${obs}`);
        }
    }

    const lineas = [linea1];
    if (partesReceptor.length > 0) {
        lineas.push(`${partesReceptor.join(' ')}.`);
    }
    lineas.push('¡Muchas gracias!');
    return lineas.join('\n');
}

function construirMensajePedidoListoRetiro({ clienteNombre = '', numeroPedido = '' } = {}) {
    const cli = String(clienteNombre || '').trim();
    const nro = String(numeroPedido || '').trim();
    const saludo = cli ? `Hola ${cli},` : 'Hola,';
    const pedParte = nro ? `tu pedido #${nro}` : 'tu pedido';
    return `${saludo} ${pedParte} ya está listo para retirar por nuestro depósito.\nAvisanos por acá antes de pasar para coordinar el horario. Muchas gracias.`;
}

function sanitizarTextoSobrioWa(raw, maxLen = 70) {
    const clean = String(raw ?? '')
        .replace(/[\p{Extended_Pictographic}\uFE0F]/gu, '')
        .replace(/https?:\/\/\S+|www\.\S+/gi, '')
        .replace(/\s+/g, ' ')
        .trim();
    if (!clean) return '';
    return clean.length > maxLen ? `${clean.slice(0, maxLen - 3).trim()}...` : clean;
}

function pluralizarTipoBultoSobrio(cant, tipoRaw) {
    const n = Math.max(1, parseInt(cant, 10) || 1);
    const base = sanitizarTextoSobrioWa(tipoRaw || 'bulto', 24).toLowerCase() || 'bulto';
    if (n === 1) return `1 ${base}`;
    if (base.endsWith('s')) return `${n} ${base}`;
    return `${n} ${base}s`;
}

function formatearNumeroSobrio(val) {
    const num = Number(String(val ?? '').replace(',', '.'));
    if (!Number.isFinite(num) || num <= 0) return '';
    return Number.isInteger(num)
        ? String(num)
        : String(Math.round(num * 100) / 100).replace('.', ',');
}

/**
 * Construye el mensaje corto y sobrio de confirmación de retiro en domicilio del cliente (Opción B).
 * Deja constancia física mínima (bultos / kilos / producto) cuando está disponible y cae en fallback limpio al #ID.
 * Cero emojis, cero URLs.
 */
function construirMensajeRetiroConfirmado({
    codigoRetiro = '',
    detalles = [],
    itemsComerciales = []
} = {}) {
    const codClean = sanitizarTextoSobrioWa(String(codigoRetiro || '').replace(/^#+/, ''), 32);
    const prefijo = codClean ? `Retiro #${codClean} realizado` : 'Retiro realizado';

    const bloquesDetalle = [];

    if (Array.isArray(detalles) && detalles.length > 0) {
        for (const d of detalles) {
            if (!d || typeof d !== 'object') continue;
            const bultosNum = parseInt(d.bultos, 10);
            const kilosFmt = formatearNumeroSobrio(d.kilos);
            const desc = sanitizarTextoSobrioWa(
                d.descripcion_externa || d.articulo_descripcion_sugerida || d.descripcion || '',
                65
            );
            const cantPesoParts = [];
            if (Number.isInteger(bultosNum) && bultosNum > 0) {
                cantPesoParts.push(pluralizarTipoBultoSobrio(bultosNum, d.tipo_bulto || 'bulto'));
            }
            if (kilosFmt) {
                cantPesoParts.push(`${kilosFmt} kg`);
            }
            const cantPesoStr = cantPesoParts.join(' - ');
            const lineaFisica = [cantPesoStr, desc].filter(Boolean).join(', ');
            if (lineaFisica) {
                bloquesDetalle.push(lineaFisica);
            }
        }
    } else if (Array.isArray(itemsComerciales) && itemsComerciales.length > 0) {
        const validos = itemsComerciales
            .filter(it => it && (it.descripcion || it.descripcion_bunker || it.articulo))
            .map(it => {
                const q = formatearNumeroSobrio(it.cantidad) || '1';
                const nom = sanitizarTextoSobrioWa(it.descripcion_bunker || it.descripcion || it.articulo, 48);
                return nom ? `${q} u. ${nom}` : '';
            })
            .filter(Boolean);

        if (validos.length > 0) {
            if (validos.length <= 2) {
                bloquesDetalle.push(validos.join('; '));
            } else {
                bloquesDetalle.push(`${validos.slice(0, 2).join('; ')} y ${validos.length - 2} mas`);
            }
        }
    }

    const resumenFisico = bloquesDetalle.join('; ').trim();
    if (resumenFisico) {
        return `${prefijo} (${resumenFisico}).\nMuchas gracias.`;
    }
    return `${prefijo}.\nMuchas gracias.`;
}

function construirMensajeSobreRetirado({ codigoSobre = '' } = {}) {
    const codClean = sanitizarTextoSobrioWa(String(codigoSobre || '').replace(/^#+/, ''), 36);
    if (codClean) {
        return `Sobre #${codClean} retirado.\nMuchas gracias.`;
    }
    return 'Sobre retirado.\nMuchas gracias.';
}

function construirMensajeCambioTitularidadFiscal({ razonSocial = '', cuit = '' } = {}) {
    const rs = String(razonSocial || '').trim();
    const cuitFmt = formatearCuitAR(cuit);
    return `Actualizamos sus datos de facturación.\nRazón Social: ${rs} - CUIT: ${cuitFmt}.\nMuchas gracias.`;
}

module.exports = {
    REGEX_EMOJI,
    REGEX_URL,
    contieneEmoji,
    contieneUrl,
    resolverTipoComprobanteLabel,
    formatearCuitAR,
    construirMensajeFactura,
    construirMensajeLoteFacturas,
    construirMensajeReciboPago,
    construirMensajeComprobanteCC,
    construirMensajeComprobantesMultiCC,
    construirMensajeResumenCC,
    construirMensajePresupuesto,
    construirMensajeInicioRuta,
    construirMensajeEntregaConfirmada,
    construirMensajeRetiroConfirmado,
    construirMensajeSobreRetirado,
    construirMensajeRetiroDeposito,
    construirMensajePedidoListoRetiro,
    construirMensajeCambioTitularidadFiscal
};
