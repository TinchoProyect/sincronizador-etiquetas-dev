const nodemailer = require('nodemailer');
const { formatearFecha } = require('../config/timezone');

// Obtener variables de entorno (GMAIL_USER y GMAIL_APP_PASSWORD)
const getTransporter = () => {
    const user = process.env.GMAIL_USER || 'miserrano75@gmail.com';
    const pass = process.env.GMAIL_APP_PASSWORD;

    if (!pass) {
        console.warn('⚠️ [EMAIL-SERVICE] GMAIL_APP_PASSWORD no está definida en el archivo .env. Los envíos de correo fallarán.');
    }

    return nodemailer.createTransport({
        service: 'gmail',
        auth: { user, pass }
    });
};

/**
 * Servicio genérico para enviar correos electrónicos con adjuntos (Base Modular y Escalable)
 * @param {Object} params
 * @param {string} params.to - Direcciones de correo electrónico (separadas por comas)
 * @param {string} params.subject - Asunto del correo
 * @param {string} params.htmlBody - Cuerpo del correo en HTML
 * @param {Array} [params.attachments] - Adjuntos de nodemailer (ej. [{ filename, content }])
 * @returns {Promise<Object>} Resultado del envío
 */
function esModoLaboratorioEmail() {
    const dbName = String(process.env.DB_NAME || '').trim().toLowerCase();
    const flagLab = String(process.env.LAMDA_MODO_LABORATORIO || '').trim().toLowerCase();
    return dbName === 'etiquetas_pruebas' || flagLab === 'true' || flagLab === '1';
}

function esModoPruebaNubeEmail() {
    return false;
}

const enviarEmail = async ({ to, subject, htmlBody, attachments = [], fromName = null, omitirLogoLamda = false, replyTo = null }) => {
    console.log(`✉️ [EMAIL-SERVICE] Intentando enviar correo a: ${to} | Asunto: "${subject}"`);
    const displayFromName = (fromName && String(fromName).trim())
        ? String(fromName).trim().replace(/"/g, '')
        : 'Sistema LAMDA';
    
    if (!to || !to.trim()) {
        throw new Error('No se especificaron destinatarios de correo electrónico.');
    }

    // Sanitizar destinatarios: separar por comas, eliminar espacios vacíos
    const recipients = to.split(',')
        .map(email => email.trim())
        .filter(email => email && email.includes('@'));

    if (recipients.length === 0) {
        throw new Error('Ninguna de las direcciones de correo electrónico provistas es válida.');
    }

    const replyToClean = (replyTo && String(replyTo).includes('@')) ? String(replyTo).trim() : null;

    // 🔒 1) MODO LABORATORIO LOCAL (sin prueba de envío en nube): simular sin disparar SMTP externo
    const docAttachments = attachments.filter(a => !a.cid);
    if (esModoLaboratorioEmail() && !esModoPruebaNubeEmail()) {
        console.log(`🔒 [EMAIL-GUARD] Envío de correo SIMULADO en Modo Laboratorio (No enviado por SMTP). Destinatarios originales: [${recipients.join(', ')}]${replyToClean ? ` | Reply-To: ${replyToClean}` : ''} | Adjuntos: ${docAttachments.map(a => a.filename).join(', ')}`);
        return {
            success: true,
            simulated: true,
            messageId: `sim-lab-${Date.now()}`,
            recipients,
            replyTo: replyToClean,
            subject,
            htmlBody,
            fromDisplay: displayFromName,
            omitirLogoLamda: Boolean(omitirLogoLamda),
            attachmentsCount: docAttachments.length,
            attachmentFilenames: docAttachments.map(a => a.filename)
        };
    }

    // 🧪 2) MODO PRUEBA EN NUBE (SAFE_DELIVERY_REDIRECT): redirigir todos los correos al mail de Martín
    let finalRecipients = recipients;
    let finalSubject = subject;
    let finalHtmlBody = htmlBody;
    if (esModoPruebaNubeEmail()) {
        const safeEmailTo = (process.env.SAFE_REDIRECT_EMAIL_TO || 'miserrano75@gmail.com').trim();
        const originalDestStr = recipients.join(', ');
        finalRecipients = [safeEmailTo];
        finalSubject = `[PRUEBA NUBE - Destino original: ${originalDestStr}] ${subject}`;
        const bannerRedirectHtml = `
            <div style="background:#0f172a;color:#38bdf8;border:2px solid #0284c7;padding:14px 18px;font-family:Segoe UI,sans-serif;font-size:13px;margin-bottom:16px;border-radius:8px;">
                <strong>🧪 [MODO PRUEBA EN NUBE LAMDA — REDIRECCIÓN SEGURA ACTIVA]</strong><br>
                Este correo fue interceptado automáticamente para no molestar al cliente real.<br>
                📌 <strong>Destinatario(s) original(es) bloqueado(s):</strong> <span style="color:#fde68a;">${originalDestStr}</span>
            </div>
        `;
        finalHtmlBody = bannerRedirectHtml + (htmlBody || '');
        console.log(`🧪 [EMAIL-SAFE-REDIRECT] Correo redirigido de [${originalDestStr}] -> [${safeEmailTo}]`);
    }

    // Inyectar el logotipo corporativo como adjunto CID de forma automática si no está ya
    if (!omitirLogoLamda) {
        const fs = require('fs');
        const path = require('path');
        const pathLogo = path.join(__dirname, '../../app-etiquetas/img/logo_LAMDA.png');
        if (fs.existsSync(pathLogo) && !attachments.some(a => a.cid === 'logo-lamda')) {
            attachments.push({
                filename: 'logo_LAMDA.png',
                path: pathLogo,
                cid: 'logo-lamda'
            });
        }
    }

    const transporter = getTransporter();
    const fromUser = process.env.GMAIL_USER || 'miserrano75@gmail.com';

    const mailOptions = {
        from: `"${displayFromName}" <${fromUser}>`,
        to: finalRecipients.join(', '),
        subject: finalSubject,
        html: finalHtmlBody,
        attachments
    };
    if (replyToClean) {
        mailOptions.replyTo = replyToClean;
    }

    const info = await transporter.sendMail(mailOptions);
    console.log(`✅ [EMAIL-SERVICE] Correo enviado exitosamente. MessageID: ${info.messageId}`);
    return {
        success: true,
        messageId: info.messageId,
        recipients: recipients,
        attachmentsCount: docAttachments.length,
        attachmentFilenames: docAttachments.map(a => a.filename)
    };
};

/**
 * Plantilla HTML institucional base para los correos de LAMDA
 */
const obtenerPlantillaHtml = ({
    titulo,
    clienteNombre,
    mensajePrincipal,
    datosDetalle = [],
    avisoSaldoExcedidoHtml = '',
    portalAccesoHtml = '',
    imagenInlineHtml = '',
    notaAdjunto = 'En el adjunto de este correo electrónico encontrará el comprobante correspondiente en formato PDF.',
    piePagina,
    mostrarTransferencia = true
}) => {
    const listaDetalles = Array.isArray(datosDetalle) ? datosDetalle : [];
    return `
    <!DOCTYPE html>
    <html lang="es">
    <head>
        <meta charset="UTF-8">
        <style>
            body {
                font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif;
                background-color: #f1f5f9;
                color: #0f172a;
                margin: 0;
                padding: 0;
            }
            .container {
                max-width: 600px;
                margin: 40px auto;
                background: #ffffff;
                border-radius: 12px;
                box-shadow: 0 4px 12px rgba(0, 0, 0, 0.05);
                overflow: hidden;
                border-top: 6px solid #8b5cf6; /* Identidad de color Púrpura de LAMDA */
            }
            .header {
                background-color: #fafafa;
                padding: 24px;
                text-align: center;
                border-bottom: 1px solid #e2e8f0;
            }
            .content {
                padding: 32px 24px;
                line-height: 1.6;
            }
            .greeting {
                font-size: 16px;
                font-weight: 600;
                margin-bottom: 16px;
                color: #0f172a;
            }
            .message {
                font-size: 15px;
                color: #475569;
                margin-bottom: 24px;
            }
            .details-box {
                background-color: #f8fafc;
                border: 1px solid #e2e8f0;
                border-radius: 8px;
                padding: 20px;
                margin-bottom: 24px;
            }
            .details-box table {
                width: 100%;
                border-collapse: collapse;
            }
            .details-box td {
                padding: 6px 0;
                font-size: 14px;
                color: #334155;
            }
            .details-box td.label {
                font-weight: 600;
                color: #64748b;
                width: 40%;
            }
            .footer {
                background-color: #f8fafc;
                padding: 20px;
                text-align: center;
                font-size: 12px;
                color: #94a3b8;
                border-top: 1px solid #e2e8f0;
            }
            .footer a {
                color: #8b5cf6;
                text-decoration: none;
            }
        </style>
    </head>
    <body>
        <div class="container">
            <div class="header">
                <img src="cid:logo-lamda" alt="SISTEMA LAMDA" style="height: 48px; max-height: 48px; width: auto; object-fit: contain;">
            </div>
            <div class="content">
                <div class="greeting">Estimado/a ${clienteNombre},</div>
                <div class="message">${mensajePrincipal}</div>
                
                ${listaDetalles.length > 0 ? `
                <div class="details-box">
                    <table>
                        <tbody>
                            ${listaDetalles.map(item => `
                                <tr>
                                    <td class="label">${item.label}</td>
                                    <td><strong>${item.value}</strong></td>
                                </tr>
                            `).join('')}
                        </tbody>
                    </table>
                </div>
                ` : ''}

                ${imagenInlineHtml || ''}

                ${avisoSaldoExcedidoHtml || ''}

                ${portalAccesoHtml || ''}
                
                ${mostrarTransferencia ? `
                <div class="transfer-box" style="margin-top: 24px; padding: 16px; border: 1px dashed #7c3aed; border-radius: 8px; background-color: #faf5ff;">
                    <h3 style="margin-top: 0; color: #6d28d9; font-size: 14px; border-bottom: 1px solid #e9d5ff; padding-bottom: 6px; text-transform: uppercase; letter-spacing: 0.5px; font-weight: 600;">Datos para Transferencia Bancaria</h3>
                    <table style="width: 100%; border-collapse: collapse; font-size: 13px; color: #475569;">
                        <tr><td style="font-weight: 600; width: 35%; padding: 4px 0;">Banco:</td><td style="padding: 4px 0;">Banco Galicia</td></tr>
                        <tr><td style="font-weight: 600; padding: 4px 0;">Cuenta (CTA):</td><td style="padding: 4px 0;">4007844-1 373-4</td></tr>
                        <tr><td style="font-weight: 600; padding: 4px 0;">CBU:</td><td style="padding: 4px 0;">0070373230004007844141</td></tr>
                        <tr><td style="font-weight: 600; padding: 4px 0;">ALIAS:</td><td style="padding: 4px 0; font-weight: 600; color: #6d28d9;">lamda.ser.martin</td></tr>
                    </table>
                </div>
                ` : ''}
                
                ${notaAdjunto ? `
                <p style="font-size: 14px; color: #64748b; margin-top: 24px;">
                    ${notaAdjunto}
                </p>
                ` : ''}
            </div>
            <div class="footer">
                <p>Este correo electrónico fue generado automáticamente por el Sistema LAMDA.</p>
                <p>${piePagina || 'Av. 19 Nº 406 | Tel: 221-6615746'}</p>
            </div>
        </div>
    </body>
    </html>
    `;
};

/**
 * Enviar Factura PDF por Correo Electrónico
 * @param {Object} factura - Datos de la factura
 * @param {Buffer} pdfBuffer - Buffer binario del archivo PDF
 * @param {string} destinatarios - Direcciones de email separadas por comas
 * @param {string} nroComprobante - Número formateado del comprobante (ej: "0001-00000104")
 */
const enviarFacturaPdf = async (factura, pdfBuffer, destinatarios, nroComprobante, opciones = {}) => {
    const {
        mensajeTextoCustom = '',
        adjuntosExtra = [],
        esServicioFinanciacion = false,
        trazabilidadConsolidada = false,
        filenameOverride = null
    } = opciones || {};

    const escapeHtml = (str) => String(str || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/\n/g, '<br>');

    // 🏷️ RAMA 100% MARCA BLANCA PARA VENTAS B2C DE NODOS / TIENDAS
    if (factura && factura.es_venta_nodo_b2c) {
        const {
            construirTextoDespachoMarcaBlanca,
            sanitizarSinLamda,
            limpiarHexColorNodo,
            resolverLogoNodoParaFactura
        } = require('./nodoB2cFacturaHelper');

        const emisor = (factura.emisor_nodo_snapshot_json && typeof factura.emisor_nodo_snapshot_json === 'object')
            ? factura.emisor_nodo_snapshot_json
            : {};
        const receptor = (factura.receptor_snapshot_json && typeof factura.receptor_snapshot_json === 'object')
            ? factura.receptor_snapshot_json
            : {};
        const pal = (emisor.paleta && typeof emisor.paleta === 'object')
            ? emisor.paleta
            : ((factura.nodo_paleta && typeof factura.nodo_paleta === 'object') ? factura.nodo_paleta : {});
        const colorPrimario = limpiarHexColorNodo(pal.primario || emisor.color_primario, '#2F6F4E');
        const metaMb = construirTextoDespachoMarcaBlanca(factura, { nroComp: nroComprobante });
        const marca = metaMb.marca;
        const clienteB2C = metaMb.cliente;
        const isInterno = metaMb.esInterno;
        const tipoCbteB2C = metaMb.tipoLabel;
        const bajadaMarca = sanitizarSinLamda(emisor.bajada_marca || emisor.subtitulo_marca || '', '');
        const telTienda = sanitizarSinLamda(emisor.gestor_telefono || '', '');
        const igTienda = sanitizarSinLamda(String(emisor.instagram_usuario || '').replace(/^@+/, ''), '');
        const contactoLine = [telTienda ? `WA: ${telTienda}` : '', igTienda ? `@${igTienda}` : ''].filter(Boolean).join(' · ');
        const incluyeTexto = Boolean(emisor.logo_incluye_texto || factura.nodo_logo_incluye_texto);

        let logoBuffer = factura.nodo_logo_buffer || null;
        if (!logoBuffer) {
            const logoRes = resolverLogoNodoParaFactura(emisor.slug, {
                tema_visual: factura.nodo_tema_visual || null,
                logo_original_base64: factura.nodo_logo_original_base64 || null,
                logo_incluye_texto: emisor.logo_incluye_texto
            });
            logoBuffer = logoRes.buffer || null;
        }

        const mensajeRaw = (mensajeTextoCustom && String(mensajeTextoCustom).trim())
            ? String(mensajeTextoCustom).trim()
            : metaMb.mensaje;
        if (/lamda/i.test(mensajeRaw)) {
            throw new Error('El mensaje para un comprador final de tienda no puede mencionar la marca interna.');
        }

        const refPedido = metaMb.codPedido ? ` (Pedido #${metaMb.codPedido})` : '';
        const subjectB2C = `${marca} — ${tipoCbteB2C} Nº ${nroComprobante}${refPedido}`;
        const safeFilenameB2C = (filenameOverride && String(filenameOverride).trim())
            ? sanitizarSinLamda(String(filenameOverride).trim(), metaMb.filename)
            : metaMb.filename;

        const attachmentsB2C = [{
            filename: safeFilenameB2C,
            content: pdfBuffer,
            contentType: 'application/pdf'
        }];

        let headerBrandHtml = '';
        if (logoBuffer && Buffer.isBuffer(logoBuffer)) {
            attachmentsB2C.push({
                filename: 'logo_tienda.png',
                content: logoBuffer,
                contentType: 'image/png',
                cid: 'logo-tienda'
            });
            headerBrandHtml = `
                <div style="background:#ffffff;border-radius:10px;display:inline-block;padding:10px 18px;margin-bottom:${incluyeTexto ? '0' : '8px'};">
                    <img src="cid:logo-tienda" alt="${escapeHtml(marca)}" style="max-height:48px;max-width:190px;display:block;border:0;">
                </div>
                ${!incluyeTexto ? `<div style="font-size:20px;font-weight:800;color:#ffffff;margin-top:6px;">${escapeHtml(marca)}</div>` : ''}
            `;
        } else {
            headerBrandHtml = `<div style="font-size:22px;font-weight:800;color:#ffffff;letter-spacing:0.3px;">${escapeHtml(marca)}</div>`;
        }

        const filasDetalleB2C = [
            { label: 'Comprobante', value: `${tipoCbteB2C} Nº ${nroComprobante}` },
            ...(metaMb.codPedido ? [{ label: 'Pedido', value: `#${metaMb.codPedido}` }] : []),
            { label: 'Fecha', value: formatearFecha(factura.fecha_emision) },
            { label: 'Total', value: `$${parseFloat(factura.imp_total || 0).toLocaleString('es-AR', { minimumFractionDigits: 2 })}` }
        ];
        if (!isInterno && factura.cae) {
            filasDetalleB2C.push({ label: 'CAE', value: String(factura.cae) });
            filasDetalleB2C.push({ label: 'Vto. CAE', value: formatearFecha(factura.cae_vto) });
        }

        const htmlBodyB2C = `
        <!DOCTYPE html>
        <html lang="es">
        <head><meta charset="UTF-8"></head>
        <body style="font-family:'Segoe UI',Tahoma,Geneva,Verdana,sans-serif;background-color:#f8fafc;color:#1e293b;margin:0;padding:24px 12px;">
            <div style="max-width:560px;margin:0 auto;background:#ffffff;border-radius:12px;overflow:hidden;border:1px solid #e2e8f0;box-shadow:0 4px 16px rgba(15,23,42,0.06);">
                <div style="background:${colorPrimario};padding:24px 20px;text-align:center;">
                    ${headerBrandHtml}
                    ${(bajadaMarca && !(logoBuffer && incluyeTexto)) ? `<div style="font-size:12px;color:rgba(255,255,255,0.92);margin-top:6px;">${escapeHtml(bajadaMarca)}</div>` : ''}
                </div>
                <div style="padding:24px 24px 20px;">
                    <p style="margin:0 0 12px;font-size:15px;color:#0f172a;">Hola <strong>${escapeHtml(clienteB2C)}</strong>,</p>
                    <p style="margin:0 0 18px;font-size:14px;line-height:1.55;color:#334155;">${escapeHtml(mensajeRaw)}</p>
                    <table style="width:100%;border-collapse:collapse;background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;overflow:hidden;font-size:13px;">
                        ${filasDetalleB2C.map(r => `
                            <tr>
                                <td style="padding:9px 12px;color:#64748b;border-bottom:1px solid #e2e8f0;font-weight:600;">${escapeHtml(r.label)}</td>
                                <td style="padding:9px 12px;color:#0f172a;border-bottom:1px solid #e2e8f0;text-align:right;font-weight:700;">${escapeHtml(r.value)}</td>
                            </tr>
                        `).join('')}
                    </table>
                    <p style="margin:18px 0 0;font-size:12.5px;color:#64748b;">
                        Adjuntamos tu ticket en formato PDF para que lo conserves.${isInterno ? ' (Documento no válido como factura).' : ''}
                    </p>
                </div>
                <div style="padding:16px 20px;background:#f8fafc;border-top:1px solid #e2e8f0;text-align:center;font-size:12px;color:#64748b;">
                    <div style="font-weight:700;color:${colorPrimario};">¡Gracias por tu compra en ${escapeHtml(marca)}!</div>
                    ${contactoLine ? `<div style="margin-top:4px;">${escapeHtml(contactoLine)}</div>` : ''}
                </div>
            </div>
        </body>
        </html>`;

        if (/lamda/i.test(subjectB2C) || /lamda/i.test(htmlBodyB2C) || /lamda/i.test(safeFilenameB2C)) {
            throw new Error('Bloqueo de seguridad Marca Blanca: el correo B2C contiene referencias internas prohibidas.');
        }

        const replyToB2C = (emisor.gestor_email && String(emisor.gestor_email).includes('@') && !/lamda/i.test(emisor.gestor_email))
            ? String(emisor.gestor_email).trim()
            : null;

        return await enviarEmail({
            to: destinatarios,
            subject: subjectB2C,
            htmlBody: htmlBodyB2C,
            attachments: attachmentsB2C,
            fromName: marca,
            omitirLogoLamda: true,
            replyTo: replyToB2C
        });
    }

    const clienteNombre = factura.razon_social || 'Cliente';
    const ptoVtaInt = parseInt(factura.pto_vta || 0, 10);
    const tipoInt = parseInt(factura.tipo_cbte || 0, 10);
    const isNC = [3, 8, 13].includes(tipoInt);
    const tipoMap = {
        1: 'Factura A',
        6: 'Factura B',
        11: 'Factura C',
        3: 'Nota de Crédito A',
        8: 'Nota de Crédito B',
        13: 'Nota de Crédito C'
    };
    const tipoComp = ptoVtaInt === 90
        ? (isNC ? 'Nota de Crédito Interna' : 'Comprobante Interno')
        : (tipoMap[tipoInt] || 'Factura');

    const subject = esServicioFinanciacion
        ? `LAMDA - Servicio de Financiación: ${tipoComp} Nº ${nroComprobante}`
        : `LAMDA - Envío de Comprobante Electrónico: ${tipoComp} Nº ${nroComprobante}`;

    const mensajePrincipal = (mensajeTextoCustom && String(mensajeTextoCustom).trim())
        ? escapeHtml(String(mensajeTextoCustom).trim())
        : (esServicioFinanciacion
            ? 'Le hacemos llegar el comprobante correspondiente al Servicio de Financiación LAMDA de su cuenta corriente.'
            : 'Le hacemos llegar el comprobante electrónico correspondiente a sus operaciones comerciales de forma automatizada.');

    const datosDetalle = [
        { label: 'Tipo de Comprobante', value: tipoComp },
        { label: 'Número de Comprobante', value: nroComprobante },
        { label: 'Fecha de Emisión', value: formatearFecha(factura.fecha_emision) },
        { label: 'Importe Total', value: `$${parseFloat(factura.imp_total).toLocaleString('es-AR', { minimumFractionDigits: 2 })}` }
    ];

    if (factura.cae) {
        datosDetalle.push({ label: 'CAE (Autorización AFIP)', value: factura.cae });
        datosDetalle.push({ label: 'Vencimiento CAE', value: formatearFecha(factura.cae_vto) });
    }

    const extrasValidos = Array.isArray(adjuntosExtra)
        ? adjuntosExtra.filter(a => a && Buffer.isBuffer(a.buffer) && a.filename)
        : [];

    const safeFilename = (filenameOverride && String(filenameOverride).trim())
        ? String(filenameOverride).trim()
        : `${tipoComp.replace(/\s+/g, '_')}_${nroComprobante}.pdf`;
    const attachments = [{
        filename: safeFilename,
        content: pdfBuffer,
        contentType: 'application/pdf'
    }];

    for (const adj of extrasValidos) {
        attachments.push({
            filename: adj.filename,
            content: adj.buffer,
            contentType: 'application/pdf'
        });
    }

    const notaAdjunto = (trazabilidadConsolidada || extrasValidos.length > 0)
        ? 'En el PDF adjunto encontrará el comprobante emitido junto con el informe de Trazabilidad y Estado del Servicio de Financiación.'
        : 'En el adjunto de este correo electrónico encontrará el comprobante correspondiente en formato PDF.';

    const htmlBody = obtenerPlantillaHtml({
        titulo: esServicioFinanciacion ? 'Servicio de Financiación LAMDA' : 'Envío de Factura Electrónica',
        clienteNombre,
        mensajePrincipal,
        datosDetalle,
        notaAdjunto,
        piePagina: 'LAMDA Facturación | Av. 19 Nº 406 | Tel: 221-6615746',
        mostrarTransferencia: !isNC && !esServicioFinanciacion
    });

    return await enviarEmail({
        to: destinatarios,
        subject,
        htmlBody,
        attachments
    });
};

/**
 * Enviar Resumen de Cuenta por Correo Electrónico (Modularidad Futura)
 * @param {Object} cliente - Datos del cliente
 * @param {Buffer} pdfBuffer - Buffer del PDF del resumen
 * @param {string} destinatarios - Emails separados por comas
 * @param {string} fechaCorte - Fecha de corte del resumen (ej: "23/06/2026")
 * @param {number} saldoActual - Saldo pendiente
 * @param {Object} [opciones={}] - Opciones adicionales (ej: avisoSaldoExcedidoHtml)
 */
const enviarResumenCuentaPdf = async (cliente, pdfBuffer, destinatarios, fechaCorte, saldoActual, opciones = {}) => {
    const {
        avisoSaldoExcedidoHtml = '',
        saldoResumen = null,
        portalAccesoHtml = ''
    } = opciones;
    const clienteNombre = cliente.cliente_nombre || cliente.razon_social || 'Cliente';
    const subject = `LAMDA - Estado de Cuenta y Resumen de Saldo al ${fechaCorte}`;

    const formatMontoAR = (v) => {
        const num = Math.abs(Number(v) || 0);
        const parts = num.toFixed(2).split('.');
        const formattedInt = parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, '.');
        return `$ ${formattedInt},${parts[1]}`;
    };

    const saldoNum = (saldoResumen && typeof saldoResumen.saldoConsolidado === 'number')
        ? saldoResumen.saldoConsolidado
        : (parseFloat(saldoActual) || 0);
    const saldoFmt = (saldoResumen && saldoResumen.saldoConsolidadoFmt)
        ? saldoResumen.saldoConsolidadoFmt
        : formatMontoAR(saldoNum);
    const tieneFinActiva = Boolean(saldoResumen && saldoResumen.tieneFinanciacionActiva && Number(saldoResumen.financiacionActivaConIva || 0) > 0.005);
    const estadoSaldo = saldoResumen?.estado || (saldoNum > 0.005 ? 'DEUDOR' : (saldoNum < -0.005 ? 'A_FAVOR' : 'AL_DIA'));

    let mensajePrincipal = '';
    let labelSaldoDetalle = 'Saldo Consolidado Actual';
    let valorSaldoDetalle = saldoFmt;

    if (estadoSaldo === 'DEUDOR') {
        if (tieneFinActiva) {
            const capFmt = saldoResumen.saldoCapitalFmt || formatMontoAR(saldoResumen.saldoCapital);
            const finFmt = saldoResumen.financiacionActivaFmt || formatMontoAR(saldoResumen.financiacionActivaConIva);
            mensajePrincipal = `Le hacemos llegar el resumen detallado de su cuenta corriente al ${fechaCorte}. Su <strong style="color: #b91c1c; font-size: 16px;">saldo consolidado actual es de ${saldoFmt}</strong> <span style="font-size: 13px; color: #64748b;">(Capital: ${capFmt} + Financiación c/IVA: ${finFmt})</span>.`;
            labelSaldoDetalle = 'Saldo Consolidado Actual (c/IVA)';
            valorSaldoDetalle = `<span style="color: #b91c1c; font-size: 15px;">${saldoFmt}</span>`;
        } else {
            mensajePrincipal = `Le hacemos llegar el resumen detallado de su cuenta corriente al ${fechaCorte}. Su <strong style="color: #b91c1c; font-size: 16px;">saldo consolidado actual es de ${saldoFmt}</strong>.`;
            labelSaldoDetalle = 'Saldo Consolidado Actual';
            valorSaldoDetalle = `<span style="color: #b91c1c; font-size: 15px;">${saldoFmt}</span>`;
        }
    } else if (estadoSaldo === 'A_FAVOR') {
        mensajePrincipal = `Le hacemos llegar el resumen detallado de su cuenta corriente al ${fechaCorte}. Actualmente registra un <strong style="color: #047857; font-size: 16px;">saldo consolidado a favor de ${saldoFmt}</strong>.`;
        labelSaldoDetalle = 'Saldo Consolidado (A Favor)';
        valorSaldoDetalle = `<span style="color: #047857; font-size: 15px;">${saldoFmt} a favor</span>`;
    } else {
        mensajePrincipal = `Le hacemos llegar el resumen detallado de su cuenta corriente al ${fechaCorte}. Su cuenta corriente se encuentra <strong style="color: #047857; font-size: 16px;">al día ($ 0,00)</strong>.`;
        labelSaldoDetalle = 'Saldo Consolidado Actual';
        valorSaldoDetalle = `<span style="color: #047857; font-size: 15px;">$ 0,00 (Al día)</span>`;
    }

    const datosDetalle = [
        { label: 'Cliente', value: clienteNombre },
        { label: 'Código de cliente', value: cliente.codigo_bunker_cliente || 'N/A' },
        { label: 'Fecha de Corte', value: fechaCorte }
    ];

    if (estadoSaldo === 'DEUDOR' && tieneFinActiva) {
        datosDetalle.push({
            label: 'Capital de Comprobantes',
            value: saldoResumen.saldoCapitalFmt || formatMontoAR(saldoResumen.saldoCapital)
        });
        datosDetalle.push({
            label: 'Financiación Activa (c/IVA)',
            value: `+ ${saldoResumen.financiacionActivaFmt || formatMontoAR(saldoResumen.financiacionActivaConIva)}`
        });
    }
    datosDetalle.push({ label: labelSaldoDetalle, value: valorSaldoDetalle });

    const htmlBody = obtenerPlantillaHtml({
        titulo: 'Estado de Cuenta Corriente',
        clienteNombre,
        mensajePrincipal,
        datosDetalle,
        avisoSaldoExcedidoHtml,
        portalAccesoHtml,
        piePagina: 'LAMDA Logística y Finanzas | Av. 19 Nº 406 | Tel: 221-6615746'
    });

    const safeFilename = `Resumen_Cuenta_${clienteNombre.replace(/\s+/g, '_')}_${fechaCorte.replace(/\//g, '-')}.pdf`;

    const attachments = [{
        filename: safeFilename,
        content: pdfBuffer,
        contentType: 'application/pdf'
    }];

    return await enviarEmail({
        to: destinatarios,
        subject,
        htmlBody,
        attachments
    });
};

/**
 * Enviar Presupuesto PDF por Correo Electrónico
 * @param {Object} cliente - Datos del cliente
 * @param {Buffer} pdfBuffer - Buffer del PDF del presupuesto
 * @param {string} destinatarios - Emails separados por comas
 * @param {string} nroComprobante - Número del presupuesto
 */
const enviarPresupuestoPdf = async (cliente, pdfBuffer, destinatarios, nroComprobante, opciones = {}) => {
    const {
        mensajeTexto = '',
        filenameOverride = null,
        marcaBlancaNodo = null,
        estadoCuentaDetalle = null
    } = opciones || {};

    const escHtml = (str) => String(str || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');

    const clienteNombre = cliente?.cliente_nombre || cliente?.razon_social || 'Cliente';

    if (marcaBlancaNodo && typeof marcaBlancaNodo === 'object') {
        const cleanMarca = String(marcaBlancaNodo.nombre_marca || 'Tienda').replace(/lamda/gi, '').replace(/\s{2,}/g, ' ').trim() || 'Tienda';
        const colorBrand = /^#[0-9a-fA-F]{3,8}$/.test(String(marcaBlancaNodo.color_primario || '')) ? marcaBlancaNodo.color_primario : '#4f46e5';
        const codPed = String(marcaBlancaNodo.codigo_pedido || nroComprobante || '').replace(/lamda/gi, '').trim();
        const telNodo = String(marcaBlancaNodo.gestor_telefono || '').replace(/lamda/gi, '').trim();
        const clientClean = String(clienteNombre).replace(/lamda/gi, '').trim() || 'Cliente';
        const bodyMsgClean = String(mensajeTexto || `Te enviamos el resumen de tu pedido ${codPed} de ${cleanMarca}. ¡Muchas gracias!`)
            .replace(/lamda/gi, '')
            .replace(/\s{2,}/g, ' ')
            .trim();

        const subjectMb = `${cleanMarca} - Resumen de Pedido ${codPed}`;
        const htmlMb = `
        <!DOCTYPE html>
        <html lang="es">
        <head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head>
        <body style="font-family:'Segoe UI',Arial,sans-serif;background:#f8fafc;color:#1e293b;margin:0;padding:24px;">
            <div style="max-width:600px;margin:0 auto;background:#ffffff;border-radius:12px;border:1px solid #e2e8f0;overflow:hidden;">
                <div style="background:${colorBrand};color:#ffffff;padding:22px 24px;text-align:center;">
                    <h1 style="margin:0;font-size:21px;font-weight:700;">${escHtml(cleanMarca)}</h1>
                    <p style="margin:6px 0 0;font-size:13px;opacity:0.92;">Resumen de Pedido ${escHtml(codPed)}</p>
                </div>
                <div style="padding:24px;">
                    <p style="margin:0 0 12px;font-size:15px;">Hola <strong>${escHtml(clientClean)}</strong>,</p>
                    <p style="margin:0 0 16px;font-size:14px;line-height:1.55;color:#334155;">${escHtml(bodyMsgClean).replace(/\n/g, '<br>')}</p>
                    <div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;padding:12px 16px;font-size:13px;">
                        <div><strong>Tienda:</strong> ${escHtml(cleanMarca)}</div>
                        <div style="margin-top:4px;"><strong>Pedido N°:</strong> ${escHtml(codPed)}</div>
                    </div>
                </div>
                <div style="background:#f1f5f9;color:#64748b;padding:14px 24px;text-align:center;font-size:12px;border-top:1px solid #e2e8f0;">
                    <p style="margin:0;">${escHtml(cleanMarca)}${telNodo ? ` · WhatsApp: ${escHtml(telNodo)}` : ''}</p>
                </div>
            </div>
        </body>
        </html>`;

        if (/lamda/i.test(subjectMb) || /lamda/i.test(htmlMb)) {
            throw new Error('Violación de Marca Blanca detectada al componer email B2C.');
        }

        const safeFileMb = (filenameOverride && !/lamda/i.test(filenameOverride))
            ? filenameOverride
            : `Resumen_${codPed.replace(/\s+/g, '_')}.pdf`;

        return await enviarEmail({
            to: destinatarios,
            subject: subjectMb,
            htmlBody: htmlMb,
            fromName: cleanMarca,
            omitirLogoLamda: true,
            attachments: [{
                filename: safeFileMb,
                content: pdfBuffer,
                contentType: 'application/pdf'
            }]
        });
    }

    const subject = `LAMDA - Envío de Presupuesto N° ${nroComprobante}`;
    const mensajePrincipal = (mensajeTexto && String(mensajeTexto).trim())
        ? escHtml(String(mensajeTexto).trim()).replace(/\n/g, '<br>')
        : `Le hacemos llegar el presupuesto solicitado para sus operaciones comerciales.`;
    
    const datosDetalle = [
        { label: 'Cliente', value: clienteNombre },
        { label: 'Código de cliente', value: cliente.codigo_bunker_cliente || 'N/A' },
        { label: 'Número de Presupuesto', value: nroComprobante }
    ];

    if (estadoCuentaDetalle && Array.isArray(estadoCuentaDetalle.filas) && estadoCuentaDetalle.filas.length > 0) {
        for (const fila of estadoCuentaDetalle.filas) {
            if (fila && fila.label && fila.value !== undefined) {
                datosDetalle.push({
                    label: escHtml(String(fila.label)),
                    value: escHtml(String(fila.value))
                });
            }
        }
    }

    const htmlBody = obtenerPlantillaHtml({
        titulo: 'Envío de Presupuesto',
        clienteNombre,
        mensajePrincipal,
        datosDetalle,
        piePagina: 'LAMDA Presupuestos | Av. 19 Nº 406 | Tel: 221-6615746'
    });

    const safeFilename = filenameOverride || `Presupuesto_${nroComprobante}_${clienteNombre.replace(/\s+/g, '_')}.pdf`;

    const attachments = [{
        filename: safeFilename,
        content: pdfBuffer,
        contentType: 'application/pdf'
    }];

    return await enviarEmail({
        to: destinatarios,
        subject,
        htmlBody,
        attachments
    });
};

/**
 * Enviar Comprobante PDF por Correo Electrónico
 */
const enviarComprobantePdf = async (cliente, pdfBuffer, destinatarios, nroComprobante, mensajeTexto) => {
    const clienteNombre = cliente.cliente_nombre || cliente.razon_social || 'Cliente';
    const subject = `LAMDA - Envio de Comprobante Nº ${nroComprobante}`;
    
    const mensajePrincipal = mensajeTexto || `Le hacemos llegar el comprobante oficial de su cuenta corriente.`;
    
    const datosDetalle = [
        { label: 'Cliente', value: clienteNombre },
        { label: 'Código de cliente', value: cliente.codigo_bunker_cliente || 'N/A' },
        { label: 'Número de Comprobante', value: nroComprobante }
    ];

    const htmlBody = obtenerPlantillaHtml({
        titulo: 'Envio de Comprobante',
        clienteNombre,
        mensajePrincipal,
        datosDetalle,
        piePagina: 'LAMDA Logística y Finanzas | Av. 19 Nº 406 | Tel: 221-6615746',
        mostrarTransferencia: false
    });

    const safeFilename = `Comprobante_${nroComprobante.replace(/\s+/g, '_')}.pdf`;

    const attachments = [{
        filename: safeFilename,
        content: pdfBuffer,
        contentType: 'application/pdf'
    }];

    return await enviarEmail({
        to: destinatarios,
        subject,
        htmlBody,
        attachments
    });
};

/**
 * Enviar Cotización / Consulta de Precios PDF por Correo Electrónico
 */
const enviarCotizacionPdf = async (clienteNombre, pdfBuffer, destinatarios, tituloInforme, mensajeTexto) => {
    const titulo = tituloInforme && tituloInforme.trim() ? tituloInforme.trim() : 'Consulta de Precios';
    const clienteStr = clienteNombre && clienteNombre.trim() ? clienteNombre.trim() : 'Estimado Cliente';
    const subject = `LAMDA - ${titulo} - ${clienteStr}`;
    
    const mensajePrincipal = mensajeTexto ? mensajeTexto.replace(/solicitada/gi, 'actualizada') : `Le hacemos llegar la consulta de precios actualizada.`;
    
    const hoyFmtStr = new Date().toLocaleString('es-AR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
    const datosDetalle = [
        { label: 'Cliente', value: clienteStr },
        { label: 'Informe', value: titulo },
        { label: 'Fecha de Emisión', value: hoyFmtStr }
    ];

    const htmlBody = obtenerPlantillaHtml({
        titulo,
        clienteNombre: clienteStr,
        mensajePrincipal,
        datosDetalle,
        piePagina: 'LAMDA Logística & Finanzas | Av. 19 Nº 406 | Tel: 221-6615746',
        mostrarTransferencia: false
    });

    const cleanName = clienteStr.replace(/[^a-zA-Z0-9\s]/g, '').trim().replace(/\s+/g, '_');
    const safeFilename = `${titulo.replace(/\s+/g, '_')}_${cleanName}.pdf`;

    const attachments = [{
        filename: safeFilename,
        content: pdfBuffer,
        contentType: 'application/pdf'
    }];

    return await enviarEmail({
        to: destinatarios,
        subject,
        htmlBody,
        attachments
    });
};

module.exports = {
    enviarEmail,
    enviarFacturaPdf,
    enviarResumenCuentaPdf,
    enviarPresupuestoPdf,
    enviarComprobantePdf,
    enviarCotizacionPdf,
    obtenerPlantillaHtml
};
