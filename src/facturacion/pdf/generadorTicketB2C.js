'use strict';

/**
 * Generador PDF Ticket Comercial 80 mm (226.77 pt) 100% Marca Blanca para Ventas B2C de Nodos.
 * - Carril Oficial ARCA (Pto. Vta. != 90): Factura B con Ley 27.743 (IVA Contenido), QR ARCA, CAE
 *   y pie fiscal legal obligatorio compacto en 6.5 pt gris SIN logo LAMDA ni palabra "LAMDA".
 * - Carril Interno (Pto. Vta. 90 / requiere_afip === false): "COMPROBANTE DE COMPRA" con leyenda
 *   discreta "Documento no válido como factura", cero datos fiscales y cero menciones a LAMDA.
 * - Respeta logo_incluye_texto para no duplicar el nombre comercial debajo del logo (ej. Paraíso).
 */

const PDFDocument = require('pdfkit');
const QRCode = require('qrcode');
const { formatearFecha } = require('../config/timezone');
const { formatearMoneda } = require('../utils/decimales');
const { COMPANY_CONFIG } = require('../config/company');
const { generateQrUrl } = require('../utils/afip-qr');
const { obtenerAlicuota, normalizarCodigo } = require('../utils/iva-helper');
const {
    sanitizarSinLamda,
    limpiarHexColorNodo,
    resolverLogoNodoParaFactura
} = require('../services/nodoB2cFacturaHelper');

const TICKET_WIDTH_PT = 226.77; // 80 mm
const TICKET_MARGIN_X = 12;
const TICKET_CONTENT_W = TICKET_WIDTH_PT - TICKET_MARGIN_X * 2;

function _resolverEstadoPagoLabel(emisor = {}) {
    const medioRaw = String(emisor.medio_pago || 'TRANSFERENCIA').trim().toUpperCase();
    if (medioRaw === 'EFECTIVO') return 'Efectivo';
    if (medioRaw === 'CORTESIA') return 'Cortesía';
    if (medioRaw === 'MERCADO_PAGO' || medioRaw === 'MP') return 'Mercado Pago';
    if (medioRaw === 'TARJETA') return 'Tarjeta';
    return 'Transferencia';
}

function _resolverDocumentoReceptorTexto(factura = {}, receptor = {}) {
    const docTipo = Number(factura.doc_tipo ?? receptor.doc_tipo ?? 99);
    const docNro = String(factura.doc_nro ?? receptor.doc_nro ?? receptor.dni ?? '').replace(/\D/g, '');
    if (docTipo === 80 && docNro.length === 11) return `CUIT: ${docNro}`;
    if (docTipo === 86 && docNro.length === 11) return `CUIL: ${docNro}`;
    if (docTipo === 96 && docNro.length >= 7) return `DNI: ${docNro}`;
    return '';
}

function _dibujarLineaPunteada(doc, y, color = '#cbd5e1') {
    doc.save();
    doc.strokeColor(color).lineWidth(0.75).dash(2.2, { space: 2 });
    doc.moveTo(TICKET_MARGIN_X, y).lineTo(TICKET_WIDTH_PT - TICKET_MARGIN_X, y).stroke();
    doc.undash();
    doc.restore();
}

function _medirAlturaTicket(datos) {
    // Medimos usando un documento PDFKit desechable para garantizar 1 sola página exacta sin cortes ni exceso de blanco.
    const measureDoc = new PDFDocument({
        size: [TICKET_WIDTH_PT, 2000],
        margins: { top: 0, bottom: 0, left: 0, right: 0 }
    });

    let h = 14; // franja superior + respiro

    // Header marca
    if (datos.logoBuffer) {
        h += 50; // espacio logo fit [152, 44]
        if (!datos.incluyeTexto && datos.nombreMarca) {
            measureDoc.font('Helvetica-Bold').fontSize(12);
            h += Math.ceil(measureDoc.heightOfString(datos.nombreMarca, { width: TICKET_CONTENT_W })) + 3;
        }
    } else {
        measureDoc.font('Helvetica-Bold').fontSize(13);
        h += Math.ceil(measureDoc.heightOfString(datos.nombreMarca, { width: TICKET_CONTENT_W })) + 4;
    }

    if (datos.bajadaMarca && !(datos.logoBuffer && datos.incluyeTexto)) {
        measureDoc.font('Helvetica').fontSize(7.5);
        h += Math.ceil(measureDoc.heightOfString(datos.bajadaMarca, { width: TICKET_CONTENT_W })) + 2;
    }
    if (datos.contactoLine) {
        measureDoc.font('Helvetica').fontSize(6.8);
        h += Math.ceil(measureDoc.heightOfString(datos.contactoLine, { width: TICKET_CONTENT_W })) + 2;
    }

    h += 12; // espacio + línea punteada

    // Recuadro letra + título + número + fecha + pedido
    h += 32; // recuadro 24x24 + COD.
    h += 15; // título comprobante
    if (datos.isPuesto90) h += 10; // leyenda "Documento no válido como factura"
    h += 12; // número
    h += 11; // fecha
    if (datos.codigoPedido) h += 11;
    h += 12; // espacio + línea punteada

    // Bloque comprador
    let buyerH = 12; // padding top/bottom
    buyerH += 10; // label "COMPRADOR"
    measureDoc.font('Helvetica-Bold').fontSize(8);
    buyerH += Math.ceil(measureDoc.heightOfString(datos.receptorNombre, { width: TICKET_CONTENT_W - 14 })) + 2;
    buyerH += 10; // Consumidor Final
    if (datos.docTexto) buyerH += 10;
    if (datos.direccionEntrega) {
        measureDoc.font('Helvetica').fontSize(7);
        buyerH += Math.ceil(measureDoc.heightOfString(`Entrega: ${datos.direccionEntrega}`, { width: TICKET_CONTENT_W - 14 })) + 2;
    }
    h += buyerH + 10;

    // Cabecera items
    h += 16;

    // Items
    for (const it of datos.itemsRender) {
        measureDoc.font('Helvetica-Bold').fontSize(8);
        const descH = Math.ceil(measureDoc.heightOfString(it.descripcion, { width: TICKET_CONTENT_W }));
        h += descH + 14 + 6; // linea desc + linea cant/precio + separador
    }

    h += 8;

    // Caja total
    h += 36;
    if (datos.estaPagado) {
        h += 22;
    }

    // Pie ARCA vs Interno
    if (!datos.isPuesto90) {
        if (datos.totalIvaSum > 0) {
            h += 28; // Ley 27.743
        }
        if (datos.factura.cae) {
            h += 128; // título + QR 88x88 + CAE + Vto
        } else {
            h += 16;
        }
        h += 50; // bloque legal compacto 4 líneas 6.5 pt
    } else {
        h += 36; // agradecimiento + contacto
    }

    h += 16; // margen inferior final
    measureDoc.end();
    return Math.max(300, Math.ceil(h));
}

async function generarTicketB2C(factura, items = []) {
    const receptor = (factura.receptor_snapshot_json && typeof factura.receptor_snapshot_json === 'object')
        ? factura.receptor_snapshot_json
        : {};
    const emisor = (factura.emisor_nodo_snapshot_json && typeof factura.emisor_nodo_snapshot_json === 'object')
        ? factura.emisor_nodo_snapshot_json
        : {};

    const ptoVtaInt = parseInt(factura.pto_vta || 0, 10);
    const tipoCbteInt = parseInt(factura.tipo_cbte || 6, 10);
    const esNC = [3, 8, 13].includes(tipoCbteInt);
    const isPuesto90 = ptoVtaInt === 90 || factura.requiere_afip === false;

    const pal = (emisor.paleta && typeof emisor.paleta === 'object')
        ? emisor.paleta
        : ((factura.nodo_paleta && typeof factura.nodo_paleta === 'object') ? factura.nodo_paleta : {});
    const colorPrimario = limpiarHexColorNodo(pal.primario || emisor.color_primario, '#2F6F4E');
    const colorTexto = limpiarHexColorNodo(pal.texto, '#1E293B');

    const nombreMarca = sanitizarSinLamda(emisor.nombre_marca || factura.nodo_nombre_marca || 'Tienda', 'Tienda');
    const bajadaMarca = sanitizarSinLamda(emisor.bajada_marca || emisor.subtitulo_marca || '', '');
    const telefonoTienda = sanitizarSinLamda(emisor.gestor_telefono || '', '');
    const igTienda = sanitizarSinLamda(String(emisor.instagram_usuario || '').replace(/^@+/, ''), '');
    const contactoParts = [];
    if (telefonoTienda) contactoParts.push(`WA: ${telefonoTienda}`);
    if (igTienda) contactoParts.push(`@${igTienda}`);
    const contactoLine = contactoParts.join(' · ');

    // Resolver logo PNG oficial del Nodo (respetando logo_incluye_texto)
    let logoBuffer = factura.nodo_logo_buffer || null;
    let incluyeTexto = Boolean(emisor.logo_incluye_texto || factura.nodo_logo_incluye_texto);
    if (!logoBuffer) {
        const logoRes = resolverLogoNodoParaFactura(emisor.slug, {
            tema_visual: factura.nodo_tema_visual || null,
            logo_original_base64: factura.nodo_logo_original_base64 || null,
            logo_incluye_texto: emisor.logo_incluye_texto
        });
        logoBuffer = logoRes.buffer || null;
        if (!emisor.logo_incluye_texto && logoRes.incluyeTexto) {
            incluyeTexto = true;
        }
    }

    // Items finales con IVA incluido exacto (sin drift de redondeo)
    let totalIvaSum = 0;
    const itemsRender = (items || []).map((item) => {
        const codigoNormalizado = normalizarCodigo(item.alic_iva_id);
        const alicuota = obtenerAlicuota(codigoNormalizado);
        const ivaFactor = alicuota ? alicuota.factor : 0.21;
        const qtyItem = parseFloat(item.qty) || 0;
        const impNeto = parseFloat(item.imp_neto) || 0;
        const impIva = parseFloat(item.imp_iva) || 0;
        totalIvaSum += impIva;
        const impTotalLinea = impNeto + impIva;
        const pUnitFinal = qtyItem > 0 && impTotalLinea !== 0
            ? (impTotalLinea / qtyItem)
            : ((parseFloat(item.p_unit) || 0) * (1 + ivaFactor));
        const subtotalFinal = impTotalLinea !== 0 ? impTotalLinea : (qtyItem * pUnitFinal);
        const qtyLabel = Number.isInteger(qtyItem) ? String(qtyItem) : String(Number(qtyItem.toFixed(3)));
        return {
            descripcion: sanitizarSinLamda(item.descripcion || 'Producto', 'Producto'),
            qtyLabel,
            pUnitFinal,
            subtotalFinal
        };
    });

    const impTotal = (parseFloat(factura.imp_total) > 0)
        ? parseFloat(factura.imp_total)
        : itemsRender.reduce((acc, it) => acc + it.subtotalFinal, 0);

    const receptorNombre = sanitizarSinLamda(receptor.nombre || factura.razon_social || 'Consumidor Final', 'Consumidor Final');
    const docTexto = _resolverDocumentoReceptorTexto(factura, receptor);
    const direccionEntrega = sanitizarSinLamda(receptor.direccion || factura.cliente_domicilio || '', '');
    const codigoPedido = sanitizarSinLamda(receptor.codigo_pedido || emisor.codigo_pedido || '', '');

    let compNumDisplay = '';
    if (factura.estado === 'BORRADOR' && !factura.cbte_nro && !factura.nro_interno) {
        compNumDisplay = `Borrador #${factura.id}`;
    } else if (isPuesto90 && factura.nro_interno) {
        compNumDisplay = `Nº 0090-${String(factura.nro_interno).padStart(8, '0')}`;
    } else if (factura.cbte_nro) {
        compNumDisplay = `Nº ${String(factura.pto_vta).padStart(4, '0')}-${String(factura.cbte_nro).padStart(8, '0')}`;
    } else if (factura.nro_interno) {
        compNumDisplay = `Nº 0090-${String(factura.nro_interno).padStart(8, '0')}`;
    } else {
        compNumDisplay = `Nº #${factura.id}`;
    }

    const estadoPagoUpper = String(emisor.estado_pago || '').trim().toUpperCase();
    const estaPagado = Boolean(
        emisor.esta_pagado ||
        ['PAGADO', 'APROBADO', 'ACREDITADO', 'CONFIRMADO', 'CONCILIADO', 'CONCILIADO_BANCO_LAMDA', 'COBRADO_EFECTIVO_GESTOR', 'CORTESIA_BONIFICADA'].includes(estadoPagoUpper)
    );
    const medioPagoLabel = _resolverEstadoPagoLabel(emisor);

    const datos = {
        factura,
        isPuesto90,
        esNC,
        tipoCbteInt,
        colorPrimario,
        colorTexto,
        logoBuffer,
        incluyeTexto,
        nombreMarca,
        bajadaMarca,
        contactoLine,
        receptorNombre,
        docTexto,
        direccionEntrega,
        codigoPedido,
        compNumDisplay,
        itemsRender,
        totalIvaSum: Math.round(totalIvaSum * 100) / 100,
        impTotal,
        estaPagado,
        medioPagoLabel
    };

    const pageHeight = _medirAlturaTicket(datos);

    let qrArcaBuffer = null;
    if (!isPuesto90 && factura.cae) {
        try {
            const fechaStr = factura.fecha_emision instanceof Date
                ? factura.fecha_emision.toISOString().split('T')[0]
                : String(factura.fecha_emision).split('T')[0];
            const qrUrl = generateQrUrl({
                ver: 1,
                fecha: fechaStr,
                cuit: COMPANY_CONFIG.cuitRaw,
                ptoVta: factura.pto_vta,
                tipoCmp: factura.tipo_cbte,
                nroCmp: factura.cbte_nro,
                importe: factura.imp_total,
                moneda: factura.moneda || 'PES',
                ctz: factura.mon_cotiz || 1,
                tipoDocRec: factura.doc_tipo,
                nroDocRec: factura.doc_nro,
                tipoCodAut: 'E',
                codAut: factura.cae
            });
            qrArcaBuffer = await QRCode.toBuffer(qrUrl, {
                errorCorrectionLevel: 'M',
                type: 'png',
                width: 240,
                margin: 1
            });
        } catch (qrErr) {
            console.warn('⚠️ [TICKET-B2C] No se pudo generar QR ARCA:', qrErr.message);
        }
    }

    const doc = new PDFDocument({
        size: [TICKET_WIDTH_PT, pageHeight],
        margins: { top: 0, bottom: 0, left: 0, right: 0 },
        info: {
            Title: `${nombreMarca} - ${isPuesto90 ? 'Comprobante de Compra' : 'Factura B'} ${compNumDisplay}`,
            Author: nombreMarca,
            Subject: isPuesto90 ? 'Comprobante de Compra' : 'Factura Electrónica'
        }
    });

    const chunks = [];
    doc.on('data', (c) => chunks.push(c));
    const donePromise = new Promise((resolve, reject) => {
        doc.on('end', () => resolve(Buffer.concat(chunks)));
        doc.on('error', reject);
    });

    // Fondo blanco puro + franja de identidad superior
    doc.rect(0, 0, TICKET_WIDTH_PT, pageHeight).fill('#ffffff');
    doc.rect(0, 0, TICKET_WIDTH_PT, 6).fill(colorPrimario);

    let y = 14;

    // 1. MEMBRETE DE LA TIENDA (MARCA BLANCA)
    if (logoBuffer) {
        try {
            doc.image(logoBuffer, TICKET_MARGIN_X + (TICKET_CONTENT_W - 152) / 2, y, {
                fit: [152, 44],
                align: 'center',
                valign: 'center'
            });
            y += 49;
        } catch (_) {
            doc.font('Helvetica-Bold').fontSize(13).fillColor(colorPrimario)
                .text(nombreMarca, TICKET_MARGIN_X, y, { width: TICKET_CONTENT_W, align: 'center' });
            y += Math.ceil(doc.heightOfString(nombreMarca, { width: TICKET_CONTENT_W })) + 3;
        }
        if (!incluyeTexto && nombreMarca) {
            doc.font('Helvetica-Bold').fontSize(12).fillColor(colorTexto)
                .text(nombreMarca, TICKET_MARGIN_X, y, { width: TICKET_CONTENT_W, align: 'center' });
            y += Math.ceil(doc.heightOfString(nombreMarca, { width: TICKET_CONTENT_W })) + 2;
        }
    } else {
        doc.font('Helvetica-Bold').fontSize(13).fillColor(colorPrimario)
            .text(nombreMarca, TICKET_MARGIN_X, y, { width: TICKET_CONTENT_W, align: 'center' });
        y += Math.ceil(doc.heightOfString(nombreMarca, { width: TICKET_CONTENT_W })) + 3;
    }

    if (bajadaMarca && !(logoBuffer && incluyeTexto)) {
        doc.font('Helvetica').fontSize(7.5).fillColor('#64748b')
            .text(bajadaMarca, TICKET_MARGIN_X, y, { width: TICKET_CONTENT_W, align: 'center' });
        y += Math.ceil(doc.heightOfString(bajadaMarca, { width: TICKET_CONTENT_W })) + 2;
    }
    if (contactoLine) {
        doc.font('Helvetica').fontSize(6.8).fillColor('#64748b')
            .text(contactoLine, TICKET_MARGIN_X, y, { width: TICKET_CONTENT_W, align: 'center' });
        y += Math.ceil(doc.heightOfString(contactoLine, { width: TICKET_CONTENT_W })) + 2;
    }

    y += 5;
    _dibujarLineaPunteada(doc, y);
    y += 8;

    // 2. IDENTIFICACIÓN DEL COMPROBANTE
    const letra = isPuesto90 ? 'X' : 'B';
    const boxSize = 22;
    const boxX = (TICKET_WIDTH_PT - boxSize) / 2;
    doc.roundedRect(boxX, y, boxSize, boxSize, 3).fill(colorPrimario);
    doc.font('Helvetica-Bold').fontSize(13).fillColor('#ffffff')
        .text(letra, boxX, y + 4.5, { width: boxSize, align: 'center' });
    y += boxSize + 3;
    if (!isPuesto90) {
        doc.font('Helvetica-Bold').fontSize(6).fillColor(colorPrimario)
            .text(`COD. ${String(tipoCbteInt).padStart(3, '0')}`, TICKET_MARGIN_X, y, { width: TICKET_CONTENT_W, align: 'center' });
        y += 8;
    } else {
        y += 2;
    }

    const tituloCbte = isPuesto90
        ? (esNC ? 'NOTA DE CRÉDITO' : 'COMPROBANTE DE COMPRA')
        : (esNC ? 'NOTA DE CRÉDITO B' : 'FACTURA B');
    doc.font('Helvetica-Bold').fontSize(10.5).fillColor(colorTexto)
        .text(tituloCbte, TICKET_MARGIN_X, y, { width: TICKET_CONTENT_W, align: 'center' });
    y += 13;

    if (isPuesto90) {
        doc.font('Helvetica-Oblique').fontSize(6.6).fillColor('#64748b')
            .text('Documento no válido como factura', TICKET_MARGIN_X, y, { width: TICKET_CONTENT_W, align: 'center' });
        y += 9;
    }

    doc.font('Helvetica-Bold').fontSize(8.2).fillColor(colorTexto)
        .text(compNumDisplay, TICKET_MARGIN_X, y, { width: TICKET_CONTENT_W, align: 'center' });
    y += 11;
    doc.font('Helvetica').fontSize(7.2).fillColor('#475569')
        .text(`Fecha: ${formatearFecha(factura.fecha_emision)}`, TICKET_MARGIN_X, y, { width: TICKET_CONTENT_W, align: 'center' });
    y += 10;
    if (codigoPedido) {
        doc.font('Helvetica-Bold').fontSize(7.2).fillColor(colorPrimario)
            .text(`Pedido #${codigoPedido}`, TICKET_MARGIN_X, y, { width: TICKET_CONTENT_W, align: 'center' });
        y += 10;
    }

    y += 3;
    _dibujarLineaPunteada(doc, y);
    y += 7;

    // 3. BLOQUE COMPRADOR
    let buyerInnerH = 10 + 10;
    doc.font('Helvetica-Bold').fontSize(8);
    buyerInnerH += Math.ceil(doc.heightOfString(receptorNombre, { width: TICKET_CONTENT_W - 14 })) + 2;
    if (docTexto) buyerInnerH += 10;
    if (direccionEntrega) {
        doc.font('Helvetica').fontSize(7);
        buyerInnerH += Math.ceil(doc.heightOfString(`Entrega: ${direccionEntrega}`, { width: TICKET_CONTENT_W - 14 })) + 2;
    }
    const buyerBoxH = buyerInnerH + 8;
    doc.roundedRect(TICKET_MARGIN_X, y, TICKET_CONTENT_W, buyerBoxH, 4).fillAndStroke('#f8fafc', '#e2e8f0');

    let by = y + 5;
    doc.font('Helvetica-Bold').fontSize(6.2).fillColor(colorPrimario)
        .text('COMPRADOR', TICKET_MARGIN_X + 7, by);
    by += 8.5;
    doc.font('Helvetica-Bold').fontSize(8).fillColor(colorTexto)
        .text(receptorNombre, TICKET_MARGIN_X + 7, by, { width: TICKET_CONTENT_W - 14 });
    by += Math.ceil(doc.heightOfString(receptorNombre, { width: TICKET_CONTENT_W - 14 })) + 1.5;
    doc.font('Helvetica').fontSize(7).fillColor('#475569')
        .text('Consumidor Final', TICKET_MARGIN_X + 7, by);
    by += 9.5;
    if (docTexto) {
        doc.text(docTexto, TICKET_MARGIN_X + 7, by);
        by += 9.5;
    }
    if (direccionEntrega) {
        doc.font('Helvetica').fontSize(6.8).fillColor('#475569')
            .text(`Entrega: ${direccionEntrega}`, TICKET_MARGIN_X + 7, by, { width: TICKET_CONTENT_W - 14 });
    }

    y += buyerBoxH + 8;

    // 4. DETALLE DE ÍTEMS
    doc.font('Helvetica-Bold').fontSize(6.8).fillColor('#64748b');
    doc.text('DETALLE', TICKET_MARGIN_X, y);
    doc.text('IMPORTE', TICKET_MARGIN_X, y, { width: TICKET_CONTENT_W, align: 'right' });
    y += 10;
    doc.moveTo(TICKET_MARGIN_X, y).lineTo(TICKET_WIDTH_PT - TICKET_MARGIN_X, y).strokeColor(colorPrimario).lineWidth(1).stroke();
    y += 5;

    for (const it of itemsRender) {
        doc.font('Helvetica-Bold').fontSize(8).fillColor(colorTexto)
            .text(it.descripcion, TICKET_MARGIN_X, y, { width: TICKET_CONTENT_W });
        const descH = Math.ceil(doc.heightOfString(it.descripcion, { width: TICKET_CONTENT_W }));
        y += descH + 1.5;

        doc.font('Helvetica').fontSize(7.3).fillColor('#64748b')
            .text(`${it.qtyLabel} × ${formatearMoneda(it.pUnitFinal)}`, TICKET_MARGIN_X, y, { width: TICKET_CONTENT_W * 0.58 });
        doc.font('Helvetica-Bold').fontSize(8.2).fillColor(colorTexto)
            .text(formatearMoneda(it.subtotalFinal), TICKET_MARGIN_X, y - 0.5, { width: TICKET_CONTENT_W, align: 'right' });
        y += 12.5;
        _dibujarLineaPunteada(doc, y, '#e2e8f0');
        y += 4.5;
    }

    y += 3;

    // 5. CAJA DE TOTAL + ESTADO DE PAGO
    doc.roundedRect(TICKET_MARGIN_X, y, TICKET_CONTENT_W, 30, 5).fill(colorPrimario);
    doc.font('Helvetica-Bold').fontSize(8.5).fillColor('#ffffff')
        .text('TOTAL', TICKET_MARGIN_X + 9, y + 10.5);
    doc.font('Helvetica-Bold').fontSize(12.5).fillColor('#ffffff')
        .text(formatearMoneda(impTotal), TICKET_MARGIN_X, y + 8, { width: TICKET_CONTENT_W - 9, align: 'right' });
    y += 35;

    if (estaPagado) {
        doc.roundedRect(TICKET_MARGIN_X, y, TICKET_CONTENT_W, 16, 4).fillAndStroke('#f0fdf4', '#86efac');
        doc.font('Helvetica-Bold').fontSize(7).fillColor('#166534')
            .text(`PAGADO · ${medioPagoLabel}`, TICKET_MARGIN_X, y + 4.5, { width: TICKET_CONTENT_W, align: 'center' });
        y += 22;
    }

    // 6. PIE SEGÚN CARRIL (ARCA vs INTERNO)
    if (!isPuesto90) {
        if (datos.totalIvaSum > 0) {
            doc.font('Helvetica-Bold').fontSize(6.6).fillColor('#334155')
                .text('Régimen de Transparencia Fiscal al Consumidor', TICKET_MARGIN_X, y, { width: TICKET_CONTENT_W, align: 'center' });
            y += 8.5;
            doc.font('Helvetica').fontSize(6.8).fillColor('#475569')
                .text(`(Ley 27.743) — IVA Contenido: ${formatearMoneda(datos.totalIvaSum)}`, TICKET_MARGIN_X, y, { width: TICKET_CONTENT_W, align: 'center' });
            y += 12;
        }

        if (factura.cae) {
            _dibujarLineaPunteada(doc, y, '#cbd5e1');
            y += 6;
            doc.font('Helvetica-Bold').fontSize(6.6).fillColor('#334155')
                .text('COMPROBANTE AUTORIZADO POR ARCA', TICKET_MARGIN_X, y, { width: TICKET_CONTENT_W, align: 'center' });
            y += 9;
            if (qrArcaBuffer) {
                const qrSize = 86;
                doc.image(qrArcaBuffer, (TICKET_WIDTH_PT - qrSize) / 2, y, { width: qrSize, height: qrSize });
                y += qrSize + 5;
            }
            doc.font('Helvetica-Bold').fontSize(7.2).fillColor('#1e293b')
                .text(`CAE: ${factura.cae}`, TICKET_MARGIN_X, y, { width: TICKET_CONTENT_W, align: 'center' });
            y += 9.5;
            doc.font('Helvetica').fontSize(6.8).fillColor('#475569')
                .text(`Vto. CAE: ${formatearFecha(factura.cae_vto)}`, TICKET_MARGIN_X, y, { width: TICKET_CONTENT_W, align: 'center' });
            y += 12;
        }

        _dibujarLineaPunteada(doc, y, '#e2e8f0');
        y += 6;

        const fiscalTitular = sanitizarSinLamda(COMPANY_CONFIG.fiscalTitular || 'Serrano Martín Ignacio', 'Serrano Martín Ignacio');
        const fiscalAddress = sanitizarSinLamda(COMPANY_CONFIG.fiscalAddressNodos || 'Av. 19 Nº 406, La Plata, Buenos Aires', 'Av. 19 Nº 406, La Plata, Buenos Aires');
        const cuitFmt = COMPANY_CONFIG.cuitFmt || '23-24892174-9';
        const inicioAct = COMPANY_CONFIG.inicioActividad || '01/01/2026';

        doc.font('Helvetica').fontSize(6.2).fillColor('#64748b');
        doc.text(`Titular Fiscal: ${fiscalTitular}`, TICKET_MARGIN_X, y, { width: TICKET_CONTENT_W, align: 'center' });
        y += 8.5;
        doc.text(`CUIT: ${cuitFmt} · IVA Responsable Inscripto`, TICKET_MARGIN_X, y, { width: TICKET_CONTENT_W, align: 'center' });
        y += 8.5;
        doc.text(`IIBB: ${cuitFmt} · Inicio Act.: ${inicioAct}`, TICKET_MARGIN_X, y, { width: TICKET_CONTENT_W, align: 'center' });
        y += 8.5;
        doc.text(`Dom. Comercial: ${fiscalAddress}`, TICKET_MARGIN_X, y, { width: TICKET_CONTENT_W, align: 'center' });
    } else {
        _dibujarLineaPunteada(doc, y, '#e2e8f0');
        y += 8;
        doc.font('Helvetica-Bold').fontSize(7.6).fillColor(colorPrimario)
            .text(`¡Gracias por tu compra en ${nombreMarca}!`, TICKET_MARGIN_X, y, { width: TICKET_CONTENT_W, align: 'center' });
        y += 11;
        if (contactoLine) {
            doc.font('Helvetica').fontSize(6.6).fillColor('#64748b')
                .text(contactoLine, TICKET_MARGIN_X, y, { width: TICKET_CONTENT_W, align: 'center' });
        }
    }

    doc.end();
    return await donePromise;
}

module.exports = {
    generarTicketB2C,
    TICKET_WIDTH_PT
};
