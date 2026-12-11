const PDFDocument = require('pdfkit');
const QRCode = require('qrcode');
const TratamientosModel = require('../models/tratamientosModel');
const {
    esHashCheckinValido,
    construirUrlPublicaCheckinRetiro
} = require('../services/retirosCheckinService');
const path = require('path');
const fs = require('fs');


async function imprimirPDF(req, res) {
    try {
        const { hash } = req.params;
        
        // Obtenemos todos los datos desde el payload estructurado
        const data = await TratamientosModel.obtenerInfoSesion(hash);

        if (!data || !data.detalles) {
            return res.status(404).send('La Orden de Tratamiento especificada no existe o no contiene detalles de check-in consolidados.');
        }

        // Initialize PDFKit
        // Determinar contexto de nomenclatura según el módulo que solicita el PDF
        const contexto = req.query.ctx === 'mantenimiento' ? 'mantenimiento' : 'tratamiento';
        const numCliente = data.cliente_id || 'SF';
        const strNombre = `${data.nombre || ''} ${data.apellido || ''}`.trim() || 'Sin_Nombre';
        const sanitizeNombre = strNombre.replace(/[^a-zA-Z0-9\s]/g, '').trim();
        const hoyFmt = new Date().toLocaleDateString('es-AR').replace(/\//g, '-');
        const dynamicFilename = `${numCliente} ${sanitizeNombre} mercaderia ${contexto} ${hoyFmt}.pdf`;

        // Setting info: Title will force Chrome's Print mechanism to suggest the correct name.
        const doc = new PDFDocument({ margin: 50, size: 'A4', info: { Title: dynamicFilename } });

        // Configuration HTTP para que el browser o whatsapp asimile el PDF.
        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader('Content-Disposition', `attachment; filename="${dynamicFilename}"`);

        doc.pipe(res);

        // Header Institucional: Logo Oficial de LAMDA (o fallback tipográfico)
        // Decisión de diseño: Se renderiza el logotipo oficial de alta resolución. Si no se localiza
        // físicamente el archivo, se utiliza una cabecera de fallback elegante para garantizar la robustez.
        const headerY = doc.y;
        const logoPath = path.join(__dirname, '../img/logo_LAMDA_grande.png');

        if (fs.existsSync(logoPath)) {
            doc.image(logoPath, 50, headerY, { width: 110 });
            // Se posiciona el cursor vertical doc.y debajo del logo para evitar superposiciones con los subtítulos
            doc.y = headerY + 35;
        } else {
            doc.fontSize(22).font('Helvetica-Bold').fillColor('#8e4785').text('LAMDA', 50, headerY);
        }

        const hoy = new Date().toLocaleString('es-AR', { dateStyle: 'short', timeStyle: 'short' });
        doc.fontSize(10).fillColor('#94a3b8').text(`Fecha de Emisión: ${hoy}`, 390, headerY + 8, { width: 150, align: 'right' });
        
        doc.moveDown(1.5);
        doc.fontSize(12).fillColor('#64748b').text('COMPROBANTE DE INCIDENTE', 50, doc.y, { align: 'left' });
        doc.moveDown(2);

        // Separators line
        doc.moveTo(50, doc.y).lineTo(540, doc.y).strokeColor('#e2e8f0').stroke();
        doc.moveDown(1.5);

        // Box: Client & General Info
        doc.fontSize(16).fillColor('#0f172a').text('Datos Formales', { underline: true });
        doc.moveDown(0.5);

        doc.fontSize(12).fillColor('#000000');
        doc.font('Helvetica-Bold').text(`Orden ID: `, { continued: true }).font('Helvetica').text(`RT-${data.id}`);
        const clientText = `${data.nombre || ''} ${data.apellido || ''}`.trim() + (data.cliente_id ? ` (${data.cliente_id})` : '');
        doc.font('Helvetica-Bold').text(`Cliente: `, { continued: true }).font('Helvetica').text(clientText || 'Sin Nombre');
        doc.font('Helvetica-Bold').text(`Estado del Tratamiento: `, { continued: true }).font('Helvetica').text(`${data.inventario_estado || data.estado_tratamiento || 'RETIRO_PENDIENTE'}`);

        // Set 'Fecha de inicio de tratamiento' as the current printed date
        const parseF = new Date().toLocaleString('es-AR');
        doc.font('Helvetica-Bold').text(`Fecha de inicio de tratamiento: `, { continued: true }).font('Helvetica').text(parseF);
        
        doc.moveDown(1.5);

        // Details of Merchandise
        doc.fontSize(16).font('Helvetica-Bold').text('Detalle de Ingreso (Bultos Físicos)', { underline: true });
        doc.moveDown(0.5);

        const det = data.detalles;
        const fRetiro = data.fecha_validacion_chofer ? new Date(data.fecha_validacion_chofer).toLocaleString('es-AR') : 'No ingresada';
        const tipoBultoTxt = det.tipo_bulto ? `${det.bultos} (${det.tipo_bulto})` : `${det.bultos}`;
        const artLoteTxt = det.sin_datos_etiqueta
            ? `Sin datos de etiqueta (${det.motivo_sin_etiqueta || 'Motivo no especificado'})`
            : `${det.codigo_articulo_informado || det.articulo_numero || 'S/N'} | Lote: ${det.numero_lote_informado || 'S/N'}`;
        
        doc.fontSize(12).font('Helvetica');
        doc.font('Helvetica-Bold').text('Fecha de Check-in:', { continued: true }).font('Helvetica').text(` ${fRetiro}`);
        doc.font('Helvetica-Bold').text('Kilos Reportados:', { continued: true }).font('Helvetica').text(` ${det.kilos} Kg`);
        doc.font('Helvetica-Bold').text('Cantidad / Envase:', { continued: true }).font('Helvetica').text(` ${tipoBultoTxt}`);
        doc.font('Helvetica-Bold').text('Art. / Lote:', { continued: true }).font('Helvetica').text(` ${artLoteTxt}`);
        doc.font('Helvetica-Bold').text('Motivo/Estado:', { continued: true }).font('Helvetica').text(` ${det.motivo}`);
        doc.font('Helvetica-Bold').text('Contenido / Obs:', { continued: true }).font('Helvetica').text(` ${det.descripcion_externa || '-'}`);

        doc.moveDown(1.5);
        doc.moveTo(50, doc.y).lineTo(540, doc.y).strokeColor('#e2e8f0').stroke();
        doc.moveDown(1);

        // Fase 2: Planta (Opcional)
        if (data.planta) {
            doc.fontSize(16).fillColor('#000000').font('Helvetica-Bold').text('Fase 2: Procesamiento en Planta', { underline: true });
            doc.moveDown(0.5);
            doc.fontSize(12).font('Helvetica');
            const ptF = data.planta.fecha ? new Date(data.planta.fecha).toLocaleString('es-AR') : '-';
            doc.font('Helvetica-Bold').text('Fecha y Hora de Proceso:', { continued: true }).font('Helvetica').text(` ${ptF}`);
            doc.font('Helvetica-Bold').text('Operario Responsable:', { continued: true }).font('Helvetica').text(` ${data.planta.operario}`);
            doc.font('Helvetica-Bold').text('Kilos Consolidado:', { continued: true }).font('Helvetica').text(` ${data.planta.kilos_resultantes || det.kilos} Kg`);
            doc.font('Helvetica-Bold').text('Observaciones/Bultos:', { continued: true }).font('Helvetica').text(` ${data.planta.observaciones || '-'}`);
            doc.moveDown(1.5);
            doc.moveTo(50, doc.y).lineTo(540, doc.y).strokeColor('#e2e8f0').stroke();
            doc.moveDown(1);
        }

        // Responsability Fields
        doc.fontSize(16).font('Helvetica-Bold').text('Responsabilidad y Protocolo de Custodia', { underline: true });
        doc.moveDown(0.5);

        // Split into two columns for signatures
        const finalY = doc.y;

        // Responsable Cliente (Izquierda)
        doc.fontSize(11).font('Helvetica-Bold').text('RESPONSABLE CARGA', 50, finalY);
        doc.font('Helvetica').text(`Nombre: ${data.responsable_nombre || 'No provisto'}`);
        doc.font('Helvetica').text(`Apellido: ${data.responsable_apellido || 'No provisto'}`);
        doc.font('Helvetica').text(`Cargo / Rol: ${data.responsable_cargo || 'No especificado'}`);
        doc.font('Helvetica').text(`Contacto: ${data.responsable_celular || 'No provisto'}`);

        // Chofer (Derecha) -> Ahora Responsable de Registro
        doc.fontSize(11).font('Helvetica-Bold').text('RESPONSABLE DE REGISTRO (LAMDA)', 300, finalY);
        doc.font('Helvetica').text(`Responsable de Registro: ${data.chofer_nombre || 'No provisto'}`);

        doc.moveDown(4);

        // Fase 3: Entrega
        if (data.entrega) {
            doc.moveTo(50, doc.y).lineTo(540, doc.y).strokeColor('#e2e8f0').stroke();
            doc.moveDown(1.5);
            
            doc.fontSize(16).fillColor('#166534').font('Helvetica-Bold').text('Fase 3: Certificado de Entrega Final', 50, doc.y, { underline: true });
            doc.moveDown(0.5);
            doc.fontSize(12).fillColor('#000000').font('Helvetica');
            const etF = data.entrega.fecha ? new Date(data.entrega.fecha).toLocaleString('es-AR') : '-';
            doc.font('Helvetica-Bold').text('Fecha y Hora de Entrega:', { continued: true }).font('Helvetica').text(` ${etF}`);
            doc.font('Helvetica-Bold').text('Receptor:', { continued: true }).font('Helvetica').text(` ${data.entrega.receptor || 'Anonimo'}`);
            
            if (data.entrega.firma_digital) {
                try {
                    // La firma debe venir como data:image/png;base64,...
                    doc.image(data.entrega.firma_digital, 50, doc.y + 10, { width: 150 });
                    doc.moveDown(6);
                } catch(e) {
                    doc.moveDown(2);
                    doc.text('Firma [Ilegible]', 50, doc.y);
                    doc.moveDown(2);
                }
            } else {
                doc.moveDown(3);
                doc.text('Firma Receptor Final_________________', 50, doc.y);
                doc.moveDown(2);
            }
        }

        // Footer & B2B QR Code
        const oldBottomMargin = doc.page.margins.bottom;
        doc.page.margins.bottom = 0;

        try {
            const QRCode = require('qrcode');
            const b2bUrl = process.env.B2B_PORTAL_URL || 'https://proud-darkness-ac3d.miserrano75.workers.dev';
            const b2bQrBuffer = await QRCode.toBuffer(b2bUrl, {
                errorCorrectionLevel: 'M',
                type: 'png',
                width: 100
            });
            const b2bQrX = 460;
            const b2bQrY = doc.page.height - 105;
            doc.image(b2bQrBuffer, b2bQrX, b2bQrY, { width: 50, height: 50 });
            
            doc.fontSize(5.5).font('Helvetica-Bold').fillColor('#8e4785');
            doc.text('ACCESO PORTAL B2B', b2bQrX - 10, b2bQrY + 52, { width: 70, align: 'center' });
        } catch (error) {
            console.warn('⚠️ [LOGISTICA-PDF] No se pudo generar QR de B2B:', error.message);
        }

        doc.fontSize(8.5).font('Helvetica').fillColor('#94a3b8').text(
            'El presente documento certifica la recolección, mantenimiento y/o devolución de mercadería según el protocolo del sistema de trazabilidad de LAMDA. Su generación es acumulativa por hitos y garantiza la integridad de los registros.', 
            50, 
            doc.page.height - 100, 
            { align: 'justify', width: 395 }
        );
        doc.page.margins.bottom = oldBottomMargin;

        doc.end();

    } catch (error) {
        console.error('[PDF-TRATAMIENTOS] Error de generación:', error);
        res.status(500).send('Falló la generación del comprobante PDF.');
    }
}

async function imprimirRotuloBultoPDF(req, res) {
    try {
        const { hash } = req.params;
        if (!esHashCheckinValido(hash)) {
            return res.status(404).send('Enlace de retiro inválido.');
        }

        const data = await TratamientosModel.obtenerInfoSesion(hash);
        if (!data || !data.detalles) {
            return res.status(404).send('Este retiro todavía no tiene datos cargados para generar el rótulo.');
        }

        const det = data.detalles || {};
        const clienteNombre = String(
            data.cliente_nombre_comercial
            || [data.nombre, data.apellido].filter(Boolean).join(' ').trim()
            || `Cliente #${data.cliente_id || ''}`
        ).trim();
        const filename = `Rotulo_Retiro_RT-${data.id}.pdf`;
        const disposition = String(req.query.download || '') === '1' ? 'attachment' : 'inline';

        const doc = new PDFDocument({ margin: 36, size: 'A4', info: { Title: `Rótulo Retiro #RT-${data.id}` } });
        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader('Content-Disposition', `${disposition}; filename="${filename}"`);
        doc.pipe(res);

        // Marco exterior punteado para recortar / pegar con cinta
        doc.save();
        doc.lineWidth(2).dash(8, { space: 5 }).strokeColor('#c2410c').roundedRect(24, 24, 547, 794, 12).stroke();
        doc.restore();

        // Banda superior de advertencia
        doc.roundedRect(38, 38, 519, 54, 8).fill('#c2410c');
        doc.fillColor('#ffffff').font('Helvetica-Bold').fontSize(18)
            .text('MERCADERÍA PARA RETIRO — NO VENDER', 48, 55, { width: 499, align: 'center' });

        // Encabezado secundario: Logo + Nº de Retiro + QR
        const logoPath = path.join(__dirname, '../img/logo_LAMDA_grande.png');
        if (fs.existsSync(logoPath)) {
            doc.image(logoPath, 42, 108, { width: 108 });
        } else {
            doc.font('Helvetica-Bold').fontSize(22).fillColor('#8e4785').text('LAMDA', 42, 114);
        }

        doc.font('Helvetica-Bold').fontSize(30).fillColor('#0f172a')
            .text(`#RT-${data.id}`, 42, 152);

        const fechaTxt = new Date().toLocaleString('es-AR', { dateStyle: 'short', timeStyle: 'short' });
        doc.font('Helvetica').fontSize(10.5).fillColor('#475569')
            .text(`Emitido: ${fechaTxt}`, 42, 190);

        const urlPublica = construirUrlPublicaCheckinRetiro(hash, req);
        try {
            const qrBuf = await QRCode.toBuffer(urlPublica, { margin: 1, width: 112 });
            doc.roundedRect(435, 104, 112, 118, 6).lineWidth(1).strokeColor('#cbd5e1').stroke();
            doc.image(qrBuf, 443, 108, { width: 96, height: 96 });
            doc.font('Helvetica-Bold').fontSize(7.5).fillColor('#475569')
                .text('Escaneá para ver/editar', 435, 206, { width: 112, align: 'center' });
        } catch (_) {}

        doc.moveTo(42, 232).lineTo(553, 232).lineWidth(1.2).strokeColor('#cbd5e1').stroke();

        // Caja destacada: Cantidad + Kilos
        const tipoBultoTxt = det.tipo_bulto || 'Bolsa';
        const unidadTxt = Number(det.bultos || 1) === 1
            ? tipoBultoTxt
            : (tipoBultoTxt.endsWith('s') ? tipoBultoTxt : `${tipoBultoTxt}s`);
        doc.roundedRect(42, 246, 511, 74, 8).fillAndStroke('#fff7ed', '#fdba74');
        doc.fillColor('#9a3412').font('Helvetica-Bold').fontSize(11)
            .text('CANTIDAD FÍSICA A RETIRAR', 56, 257);
        doc.fillColor('#0f172a').font('Helvetica-Bold').fontSize(26)
            .text(`${det.bultos || 1} ${unidadTxt}   •   ${det.kilos || 0} kg totales`, 56, 278, { width: 485 });

        let curY = 340;
        const drawField = (label, value, bold = false) => {
            doc.fillColor('#64748b').font('Helvetica-Bold').fontSize(10).text(label.toUpperCase(), 44, curY);
            curY += 14;
            doc.fillColor('#0f172a').font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(14)
                .text(String(value || '—'), 44, curY, { width: 505 });
            curY = doc.y + 12;
            doc.moveTo(44, curY - 4).lineTo(551, curY - 4).lineWidth(0.6).strokeColor('#e2e8f0').stroke();
            curY += 4;
        };

        drawField('Cliente / Local', `${clienteNombre}${data.cliente_id ? ` (#${data.cliente_id})` : ''}`, true);
        const prodSub = det.articulo_numero_sugerido
            ? `${det.descripcion_externa || '-'}  (Ref. [${det.articulo_numero_sugerido}] ${det.articulo_descripcion_sugerida || ''})`
            : (det.descripcion_externa || '-');
        drawField('Mercadería Declarada', prodSub, true);
        drawField('Motivo del Retiro', det.motivo || 'No especificado', false);

        const artLoteRotulo = (!det.sin_datos_etiqueta && det.codigo_articulo_informado && det.numero_lote_informado)
            ? `Art. ${det.codigo_articulo_informado}   |   Lote: ${det.numero_lote_informado}`
            : ([
                det.codigo_articulo_informado ? `Art. ${det.codigo_articulo_informado}` : null,
                det.numero_lote_informado ? `Lote ${det.numero_lote_informado}` : null
            ].filter(Boolean).join(' · ') + ` (${det.sin_datos_etiqueta ? `Sin etiqueta completa: ${det.motivo_sin_etiqueta || 'No informado'}` : 'Sin dato'})`).trim();
        drawField('Artículo y Lote', artLoteRotulo, false);

        const respFull = [
            [data.responsable_nombre, data.responsable_apellido].filter(Boolean).join(' ').trim() || 'No especificado',
            data.responsable_cargo ? `(${data.responsable_cargo})` : null,
            data.responsable_celular ? `Tel: ${data.responsable_celular}` : null
        ].filter(Boolean).join('  ·  ');
        drawField('Responsable de Entrega en Local', respFull, false);

        // Caja final de preparación física
        const prepY = Math.max(curY + 8, 695);
        doc.roundedRect(42, prepY, 511, 96, 8).fillAndStroke('#fef3c7', '#f59e0b');
        doc.fillColor('#92400e').font('Helvetica-Bold').fontSize(12)
            .text('INSTRUCCIONES ANTES DE QUE PASE EL CHOFER:', 56, prepY + 12);
        doc.fillColor('#78350f').font('Helvetica').fontSize(11)
            .text('1. Cerrá o sellá bien el envase (con cinta o dentro de una bolsa cerrada) para evitar derrames o contaminación.', 56, prepY + 32, { width: 484 })
            .text('2. Pegá este rótulo en lugar visible y dejá el bulto separado de la mercadería en venta.', 56, prepY + 62, { width: 484 });

        doc.end();
    } catch (error) {
        console.error('[PDF-TRATAMIENTOS] Error generando rótulo:', error);
        res.status(500).send('Falló la generación del PDF rótulo.');
    }
}

module.exports = {
    imprimirPDF,
    imprimirRotuloBultoPDF
};
