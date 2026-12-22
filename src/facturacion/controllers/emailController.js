const { pool } = require('../config/database');
const emailService = require('../services/emailService');
const facturaService = require('../services/facturaService');
const { generarPDF: generarPDFServicio } = require('../pdf/generador');
const trazabilidadFinanciacionPdfService = require('../services/trazabilidadFinanciacionPdfService');
const { unirPdfsBuffers, contarPaginasPdf } = require('../../shared/pdfMergeUtil');
const whatsappMensajesService = require('../../shared/whatsappMensajesService');
const { construirTextoDespachoMarcaBlanca } = require('../services/nodoB2cFacturaHelper');

/**
 * Enviar Factura PDF por Correo Electrónico
 * POST /api/facturacion/email/facturas/:id/enviar
 */
const enviarFactura = async (req, res) => {
    const { id } = req.params;
    console.log(`📧 [EMAIL-CTRL] Petición de envío por Email para factura ID: ${id}`);

    try {
        // 1. Obtener la factura de la base de datos con datos completos (incluye razón social, email_facturas, etc.)
        const factura = await facturaService.obtenerPorId(parseInt(id));
        if (!factura) {
            return res.status(404).json({
                success: false,
                error: 'Factura no encontrada'
            });
        }

        const items = factura.items;

        // 2. Resolver destinatarios de correo
        let emailDestinos = '';
        let origenContacto = '';

        // Si se proveen destinatarios explícitos en el request body (seleccionados en UI)
        let tieneDestinatariosBody = false;
        if (req.body && req.body.destinatarios !== undefined) {
            tieneDestinatariosBody = true;
            if (Array.isArray(req.body.destinatarios)) {
                emailDestinos = req.body.destinatarios.filter(n => n && String(n).trim().length > 0).join(', ');
            } else if (typeof req.body.destinatarios === 'string') {
                emailDestinos = req.body.destinatarios;
            }
            origenContacto = 'Selección interactiva (UI)';
        }

        const esB2C = Boolean(factura.es_venta_nodo_b2c);
        const receptorB2C = (esB2C && factura.receptor_snapshot_json && typeof factura.receptor_snapshot_json === 'object')
            ? factura.receptor_snapshot_json
            : {};

        // Si no se proveyeron en el body, usar los configurados en la ficha (en B2C solo el snapshot del comprador)
        if (!tieneDestinatariosBody && (!emailDestinos || !emailDestinos.trim())) {
            if (esB2C) {
                emailDestinos = String(receptorB2C.email || '').trim();
                origenContacto = 'Comprador final (snapshot B2C)';
            } else {
                emailDestinos = factura.email_facturas || '';
                origenContacto = 'Ficha del Cliente (Búnker)';
            }
        }

        // Si es formato JSON array, extraer solo los emails predeterminados
        if (!tieneDestinatariosBody && emailDestinos && emailDestinos.trim().startsWith('[')) {
            try {
                const parsed = JSON.parse(emailDestinos);
                if (Array.isArray(parsed)) {
                    const hasDefault = parsed.some(c => c.default_factura === true);
                    const hasEmailConfig = parsed.some(c => c.default_factura !== undefined);
                    
                    let filtered = [];
                    if (hasDefault) {
                        filtered = parsed.filter(c => c.default_factura === true);
                    } else if (hasEmailConfig) {
                        filtered = []; // Configured but unchecked all
                    } else {
                        filtered = parsed;
                    }
                    emailDestinos = filtered
                        .map(item => (typeof item === 'object' && item) ? item.email : item)
                        .filter(e => e && String(e).trim().length > 0)
                        .join(', ');
                }
            } catch (e) {
                console.error('Error parseando email_facturas JSON en backend:', e);
            }
        }

        if (!emailDestinos || !emailDestinos.trim()) {
            if (tieneDestinatariosBody) {
                return res.json({
                    success: true,
                    message: 'No se seleccionaron destinatarios de correo. Envío omitido.',
                    data: { destinatarios: '', origen: origenContacto }
                });
            }
            return res.status(400).json({
                success: false,
                error: 'Sin contacto de correo',
                message: 'No hay direcciones de correo electrónico configuradas para este cliente. Por favor, edite los destinatarios en la sección de Clientes.'
            });
        }

        // 3. Generar buffer del PDF (Ticket 80mm Marca Blanca si es venta B2C)
        console.log(`📄 [EMAIL-CTRL] Generando PDF${esB2C ? ' Ticket 80mm Marca Blanca' : ''} para Factura ID ${id}...`);
        const pdfBuffer = await generarPDFServicio(factura, items, esB2C ? { formato: 'ticket' } : {});

        // Formatear número de factura amigable (ej: "0032-00000005")
        const ptoVtaPad = String(factura.pto_vta || '0').padStart(4, '0');
        const cbtePad = String(factura.cbte_nro || factura.nro_interno || id).padStart(8, '0');
        const nroComp = `${ptoVtaPad}-${cbtePad}`;

        const esServicioFinanciacion = !esB2C && Boolean(
            factura.es_servicio_financiacion
            || (Array.isArray(items) && items.some(it => String(it.articulo_id || '').trim().toUpperCase() === 'SERV-FIN-LAMDA'))
        );

        const adjuntarTrazabilidad = Boolean(req.body && req.body.adjuntarTrazabilidadFinanciacion);
        let pdfFinalBuffer = pdfBuffer;
        let trazabilidadConsolidada = false;
        let paginasTotal = 1;
        let filenameOverride = null;
        let datosTraz = null;
        const metaMb = esB2C ? construirTextoDespachoMarcaBlanca(factura, { nroComp }) : null;

        if (esB2C && metaMb) {
            filenameOverride = metaMb.filename;
            paginasTotal = await contarPaginasPdf(pdfBuffer).catch(() => 1);
        } else if (adjuntarTrazabilidad && esServicioFinanciacion) {
            const trazPdf = await trazabilidadFinanciacionPdfService.generarTrazabilidadFinanciacionPdfBuffer(factura.id);
            datosTraz = trazPdf.datos;
            const mergeRes = await unirPdfsBuffers([pdfBuffer, trazPdf.buffer]);
            pdfFinalBuffer = mergeRes.buffer;
            paginasTotal = mergeRes.totalPages;
            trazabilidadConsolidada = true;
            const tipoCompSafe = whatsappMensajesService.resolverTipoComprobanteLabel(factura).replace(/\s+/g, '_');
            filenameOverride = `${tipoCompSafe}_${nroComp}_y_Trazabilidad.pdf`;
        } else {
            paginasTotal = await contarPaginasPdf(pdfBuffer).catch(() => 1);
        }

        let mensajeFinal = (req.body && typeof req.body.mensajeTexto === 'string' && req.body.mensajeTexto.trim())
            ? req.body.mensajeTexto.trim()
            : '';
        if (esB2C && mensajeFinal && /lamda/i.test(mensajeFinal)) {
            return res.status(400).json({
                success: false,
                error: 'Bloqueo Marca Blanca',
                message: 'El mensaje para un comprador final de tienda no puede mencionar la marca interna.'
            });
        }
        if (!mensajeFinal && esB2C && metaMb) {
            mensajeFinal = metaMb.mensaje;
        } else if (!mensajeFinal && esServicioFinanciacion) {
            mensajeFinal = trazabilidadFinanciacionPdfService.construirMensajeDefaultServicioFinanciacion(
                factura,
                datosTraz,
                { incluyeTrazabilidad: trazabilidadConsolidada }
            );
        }

        // 4. Enviar por Email usando el servicio de correo (1 único PDF adjunto multipágina si incluye trazabilidad)
        console.log(`📧 [EMAIL-CTRL] Enviando por email a destinatario(s): ${emailDestinos} (Origen: ${origenContacto}) | Trazabilidad consolidada: ${trazabilidadConsolidada} (${paginasTotal} pág.)`);
        const resultado = await emailService.enviarFacturaPdf(factura, pdfFinalBuffer, emailDestinos, nroComp, {
            mensajeTextoCustom: mensajeFinal,
            adjuntosExtra: [],
            esServicioFinanciacion,
            trazabilidadConsolidada,
            filenameOverride
        });

        // Marcar factura como enviada en DB
        try {
            await pool.query(
                `UPDATE public.factura_facturas 
                 SET es_enviado = true, enviado_at = NOW(), 
                     enviado_canal = CASE WHEN enviado_canal IS NULL OR enviado_canal = '' THEN 'Email' WHEN POSITION('Email' IN enviado_canal) > 0 THEN enviado_canal ELSE enviado_canal || ', Email' END 
                 WHERE id = $1`,
                [factura.id]
            );
        } catch (dbErr) {
            console.warn('⚠️ No se pudo actualizar flag es_enviado en DB:', dbErr.message);
        }

        res.json({
            success: true,
            simulated: Boolean(resultado.simulated),
            message: resultado.simulated
                ? 'Envío de correo electrónico SIMULADO en Modo Laboratorio.'
                : 'Envío de correo electrónico procesado.',
            data: {
                destinatarios: resultado.recipients.join(', '),
                origen: origenContacto,
                messageId: resultado.messageId,
                simulated: Boolean(resultado.simulated),
                fromDisplay: resultado.fromDisplay || null,
                omitirLogoLamda: Boolean(resultado.omitirLogoLamda),
                ...(resultado.simulated ? { subject: resultado.subject || null } : {}),
                es_venta_nodo_b2c: esB2C,
                es_servicio_financiacion: esServicioFinanciacion,
                trazabilidad_consolidada: trazabilidadConsolidada,
                paginas_total: paginasTotal,
                attachmentsCount: resultado.attachmentsCount,
                attachmentFilenames: resultado.attachmentFilenames || []
            }
        });

    } catch (error) {
        console.error(`❌ [EMAIL-CTRL] Error al enviar factura ID ${id} por email:`, error);
        res.status(500).json({
            success: false,
            error: 'Error interno en el servidor al enviar por email',
            message: error.message
        });
    }
};

/**
 * Enviar Resumen de Cuenta Corriente PDF por Correo Electrónico
 * POST /api/facturacion/email/cuentas-corrientes/enviar
 */
const enviarResumenCuenta = async (req, res) => {
    console.log(`📧 [EMAIL-CTRL] Petición de envío de resumen de cuenta corriente por Email`);

    try {
        const {
            cliente,
            destinatarios,
            pdfBase64,
            fechaCorte,
            saldoActual,
            saldoResumen,
            avisoSaldoExcedidoHtml,
            portalAccesoHtml,
            portalAcceso
        } = req.body;

        if (!destinatarios || !destinatarios.trim()) {
            return res.status(400).json({
                success: false,
                error: 'Sin contacto de correo',
                message: 'No hay direcciones de correo electrónico configuradas para este envío.'
            });
        }

        if (!pdfBase64) {
            return res.status(400).json({
                success: false,
                error: 'Sin archivo',
                message: 'No se recibió el documento PDF en formato base64.'
            });
        }

        const pdfBuffer = Buffer.from(pdfBase64, 'base64');
        const resultado = await emailService.enviarResumenCuentaPdf(
            cliente,
            pdfBuffer,
            destinatarios,
            fechaCorte,
            saldoActual,
            { avisoSaldoExcedidoHtml, saldoResumen, portalAccesoHtml, portalAcceso }
        );

        res.json({
            success: true,
            message: 'Envío de correo electrónico del resumen de cuenta corriente procesado.',
            data: {
                destinatarios: resultado.recipients.join(', '),
                messageId: resultado.messageId,
                simulated: Boolean(resultado.simulated),
                ...(resultado.simulated ? { subject: resultado.subject, htmlPreview: resultado.htmlBody } : {})
            }
        });

    } catch (error) {
        console.error(`❌ [EMAIL-CTRL] Error al enviar resumen de cuenta corriente por email:`, error);
        res.status(500).json({
            success: false,
            error: 'Error interno en el servidor al enviar resumen de cuenta por email',
            message: error.message
        });
    }
};

/**
 * Enviar Presupuesto PDF por Correo Electrónico
 * POST /api/facturacion/email/presupuestos/enviar
 */
const enviarPresupuesto = async (req, res) => {
    console.log(`📧 [EMAIL-CTRL] Petición de envío de presupuesto por Email`);

    try {
        const { cliente, destinatarios, pdfBase64, nroComprobante, mensajeTexto, filenameOverride, marcaBlancaNodo, estadoCuentaDetalle } = req.body;

        if (!destinatarios || !destinatarios.trim()) {
            return res.status(400).json({
                success: false,
                error: 'Sin contacto de correo',
                message: 'No hay direcciones de correo electrónico configuradas para este envío.'
            });
        }

        if (!pdfBase64) {
            return res.status(400).json({
                success: false,
                error: 'Sin archivo',
                message: 'No se recibió el documento PDF en formato base64.'
            });
        }

        if (marcaBlancaNodo && mensajeTexto && /lamda/i.test(String(mensajeTexto))) {
            return res.status(400).json({
                success: false,
                error: 'Violación de Marca Blanca',
                message: 'El mensaje hacia el comprador final no puede mencionar LAMDA.'
            });
        }

        const pdfBuffer = Buffer.from(pdfBase64, 'base64');
        const resultado = await emailService.enviarPresupuestoPdf(
            cliente,
            pdfBuffer,
            destinatarios,
            nroComprobante,
            { mensajeTexto, filenameOverride, marcaBlancaNodo, estadoCuentaDetalle: marcaBlancaNodo ? null : estadoCuentaDetalle }
        );

        res.json({
            success: true,
            message: 'Envío de correo electrónico de presupuesto procesado.',
            data: {
                destinatarios: resultado.recipients.join(', '),
                messageId: resultado.messageId
            }
        });

    } catch (error) {
        console.error(`❌ [EMAIL-CTRL] Error al enviar presupuesto por email:`, error);
        res.status(500).json({
            success: false,
            error: 'Error interno en el servidor al enviar presupuesto por email',
            message: error.message
        });
    }
};

/**
 * Enviar Comprobante PDF por Correo Electrónico
 * POST /api/facturacion/email/comprobantes/enviar
 */
const enviarComprobante = async (req, res) => {
    console.log(`\ud83d\udce7 [EMAIL-CTRL] Peticion de envio de comprobante de pago por Email`);

    try {
        const { cliente, destinatarios, pdfBase64, nroComprobante, mensajeTexto } = req.body;

        if (!destinatarios || !destinatarios.trim()) {
            return res.status(400).json({
                success: false,
                error: 'Sin contacto de correo',
                message: 'No hay direcciones de correo electrónico configuradas para este envio.'
            });
        }

        if (!pdfBase64) {
            return res.status(400).json({
                success: false,
                error: 'Sin archivo',
                message: 'No se recibio el documento PDF en formato base64.'
            });
        }

        const pdfBuffer = Buffer.from(pdfBase64, 'base64');
        const resultado = await emailService.enviarComprobantePdf(cliente, pdfBuffer, destinatarios, nroComprobante, mensajeTexto);

        res.json({
            success: true,
            message: 'Envio de correo electrónico de comprobante procesado.',
            data: {
                destinatarios: resultado.recipients.join(', '),
                messageId: resultado.messageId
            }
        });

    } catch (error) {
        console.error(`\u274c [EMAIL-CTRL] Error al enviar comprobante por email:`, error);
        res.status(500).json({
            success: false,
            error: 'Error interno en el servidor al enviar comprobante por email',
            message: error.message
        });
    }
};

/**
 * Enviar Cotización PDF por Correo Electrónico
 * POST /api/facturacion/email/cotizaciones/enviar
 */
const enviarCotizacion = async (req, res) => {
    console.log('📧 [EMAIL-CTRL] Petición de envío de cotización por Email');

    try {
        const { clienteNombre, destinatarios, pdfBase64, tituloInforme, mensajeTexto } = req.body;

        if (!destinatarios || !destinatarios.trim()) {
            return res.status(400).json({
                success: false,
                error: 'Sin contacto de correo',
                message: 'No hay direcciones de correo electrónico configuradas para este envío.'
            });
        }

        if (!pdfBase64) {
            return res.status(400).json({
                success: false,
                error: 'Sin archivo',
                message: 'No se recibió el documento PDF en formato base64.'
            });
        }

        const pdfBuffer = Buffer.from(pdfBase64, 'base64');
        const resultado = await emailService.enviarCotizacionPdf(clienteNombre, pdfBuffer, destinatarios, tituloInforme, mensajeTexto);

        res.json({
            success: true,
            message: 'Envío de correo electrónico de cotización procesado.',
            data: {
                destinatarios: resultado.recipients.join(', '),
                messageId: resultado.messageId
            }
        });

    } catch (error) {
        console.error('❌ [EMAIL-CTRL] Error al enviar cotización por email:', error);
        res.status(500).json({
            success: false,
            error: 'Error interno en el servidor al enviar cotización por email',
            message: error.message
        });
    }
};

/**
 * Enviar Notificación general por Correo Electrónico (ej. aviso de stock disponible)
 * POST /api/facturacion/email/notificacion/enviar
 */
const enviarNotificacion = async (req, res) => {
    console.log('📧 [EMAIL-CTRL] Petición de envío de notificación por Email');

    try {
        const { clienteNombre, destinatarios, asunto, mensajeTexto, adjuntos, datosDetalle, notaAdjunto } = req.body;

        let emailDestinos = '';
        if (Array.isArray(destinatarios)) {
            emailDestinos = destinatarios.map(e => String(e).trim()).filter(e => e.includes('@')).join(', ');
        } else if (typeof destinatarios === 'string') {
            emailDestinos = destinatarios.trim();
        }

        if (!emailDestinos) {
            return res.status(400).json({
                success: false,
                error: 'Sin contacto de correo',
                message: 'No hay direcciones de correo válidas especificadas.'
            });
        }

        if (!mensajeTexto || !mensajeTexto.trim()) {
            return res.status(400).json({
                success: false,
                error: 'Sin mensaje',
                message: 'El contenido del mensaje de texto es obligatorio.'
            });
        }

        const attachments = [];
        let imagenInlineHtml = '';
        if (Array.isArray(adjuntos)) {
            for (const adj of adjuntos) {
                if (!adj || !adj.base64Data) continue;
                const cleanB64 = String(adj.base64Data).replace(/^data:[^;]+;base64,/i, '').trim();
                if (!cleanB64) continue;
                const filename = String(adj.filename || 'adjunto.png').trim();
                const contentType = String(adj.mimeType || 'image/png').trim();
                const cid = adj.cid ? String(adj.cid).trim() : undefined;
                attachments.push({
                    filename,
                    content: Buffer.from(cleanB64, 'base64'),
                    contentType,
                    ...(cid ? { cid } : {})
                });
                if (cid && contentType.startsWith('image/')) {
                    imagenInlineHtml += `
                        <div style="text-align:center; margin:20px 0;">
                            <img src="cid:${cid}" alt="${filename}" style="max-width:260px; width:100%; height:auto; border-radius:12px; border:1px solid #e2e8f0; padding:8px; background:#ffffff;" />
                        </div>
                    `;
                }
            }
        }

        const htmlMensajeSeguro = String(mensajeTexto)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1" target="_blank" rel="noopener" style="color:#6d28d9; font-weight:600;">$1</a>')
            .replace(/\n/g, '<br>');

        const htmlBody = emailService.obtenerPlantillaHtml({
            titulo: asunto || 'Notificación LAMDA',
            clienteNombre: clienteNombre || 'Estimado Cliente',
            mensajePrincipal: htmlMensajeSeguro,
            datosDetalle: Array.isArray(datosDetalle) ? datosDetalle : [],
            imagenInlineHtml,
            notaAdjunto: notaAdjunto !== undefined
                ? notaAdjunto
                : (attachments.length > 0 ? 'En el adjunto de este correo electrónico encontrará el archivo correspondiente.' : ''),
            piePagina: 'Sistema LAMDA - Gestión Comercial y Depósito',
            mostrarTransferencia: false
        });

        const resultado = await emailService.enviarEmail({
            to: emailDestinos,
            subject: asunto || 'Notificación - LAMDA',
            htmlBody,
            attachments
        });

        res.json({
            success: true,
            simulated: Boolean(resultado.simulated),
            message: resultado.simulated
                ? 'Envío de notificación por correo SIMULADO en Modo Laboratorio.'
                : 'Envío de notificación por correo procesado.',
            data: {
                simulated: Boolean(resultado.simulated),
                destinatarios: resultado.recipients.join(', '),
                messageId: resultado.messageId
            }
        });

    } catch (error) {
        console.error('❌ [EMAIL-CTRL] Error al enviar notificación por email:', error);
        res.status(500).json({
            success: false,
            error: 'Error interno en el servidor al enviar notificación por email',
            message: error.message
        });
    }
};

module.exports = {
    enviarFactura,
    enviarResumenCuenta,
    enviarPresupuesto,
    enviarComprobante,
    enviarCotizacion,
    enviarNotificacion
};
