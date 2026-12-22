const fs = require('fs');
const path = require('path');
const os = require('os');
const puppeteer = require('puppeteer');
const whatsappMensajesService = require('../../shared/whatsappMensajesService');
const { sanitizarSinLamda, formatearTelefonoPublicoNodo } = require('../../facturacion/services/nodoB2cFacturaHelper');

function resolverChromeExecutableFallback() {
    try {
        const defaultExec = typeof puppeteer.executablePath === 'function' ? puppeteer.executablePath() : '';
        if (defaultExec && fs.existsSync(defaultExec)) {
            return undefined;
        }
    } catch (_) {}

    const candidatos = [
        process.env.PUPPETEER_EXECUTABLE_PATH,
        process.env.CHROME_PATH,
        'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
        'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
        'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
        '/usr/bin/google-chrome',
        '/usr/bin/chromium',
        '/usr/bin/chromium-browser'
    ].filter(Boolean);

    for (const c of candidatos) {
        if (fs.existsSync(c)) return c;
    }

    // Buscar cualquier chrome.exe previamente cacheado por otra versión de Puppeteer
    try {
        const cacheDir = path.join(os.homedir(), '.cache', 'puppeteer', 'chrome');
        if (fs.existsSync(cacheDir)) {
            const dirs = fs.readdirSync(cacheDir).sort().reverse();
            for (const d of dirs) {
                const winBin = path.join(cacheDir, d, 'chrome-win64', 'chrome.exe');
                if (fs.existsSync(winBin)) return winBin;
                const linuxBin = path.join(cacheDir, d, 'chrome-linux64', 'chrome');
                if (fs.existsSync(linuxBin)) return linuxBin;
            }
        }
    } catch (_) {}

    return undefined;
}

/**
 * Genera un PDF de un presupuesto usando Puppeteer y retorna el buffer
 * @param {string|number} id 
 * @param {Object} queryParams 
 * @returns {Promise<Buffer>}
 */
async function generarPDFPresupuestoBuffer(id, queryParams = {}) {
    const {
        formato,
        sololista,
        faltantes,
        promos,
        pagos,
        intereses,
        saldo,
        fundamentos,
        solo_fundamentos,
        vista,
        discriminar_iva,
        ids,
        nodo_id
    } = queryParams || {};
    let browser;
    try {
        console.log(`📄 [PDF-BUFFER] Generando buffer para Presupuesto #${id || 'CONSOLIDADO'}. Opciones: vista=${vista || ''}, formato=${formato}, discriminar_iva=${discriminar_iva}, sololista=${sololista}`);

        const execFallback = resolverChromeExecutableFallback();
        const launchOpts = {
            headless: 'new',
            args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage']
        };
        if (execFallback) {
            launchOpts.executablePath = execFallback;
            console.log(`🌐 [PDF-BUFFER] Usando Chromium/Chrome local detectado: ${execFallback}`);
        }
        browser = await puppeteer.launch(launchOpts);

        const page = await browser.newPage();
        await page.setExtraHTTPHeaders({ 'X-Lamda-Pdf-Render': '1' });

        // Construir la URL local del servidor central (3003) para renderizar la plantilla HTML
        let pdfUrl;
        const incluirSaldoPdf = (saldo === 'true' || saldo === true)
            && vista !== 'nodo_vecino_b2c'
            && vista !== 'consolidado_nodo'
            && !(sololista === 'true' || sololista === true);
        const esSoloFundamentosPdf = (solo_fundamentos === 'true' || solo_fundamentos === true)
            && vista !== 'nodo_vecino_b2c'
            && vista !== 'consolidado_nodo';
        const incluirFundamentosPdf = incluirSaldoPdf && (fundamentos === 'true' || fundamentos === true);
        if (vista === 'consolidado_nodo') {
            pdfUrl = `http://localhost:3003/pages/imprimir-presupuesto.html?vista=consolidado_nodo&ids=${encodeURIComponent(String(ids || ''))}&nodo_id=${encodeURIComponent(String(nodo_id || ''))}&discriminar_iva=${(discriminar_iva === 'true' || discriminar_iva === true) ? 'true' : 'false'}&headless_pdf=1`;
        } else if (esSoloFundamentosPdf) {
            pdfUrl = `http://localhost:3003/pages/imprimir-presupuesto.html?id=${id}&formato=${formato || ''}&saldo=true&fundamentos=true&solo_fundamentos=true&headless_pdf=1`;
        } else {
            pdfUrl = `http://localhost:3003/pages/imprimir-presupuesto.html?id=${id}&formato=${formato || ''}${vista ? `&vista=${encodeURIComponent(vista)}` : ''}${(discriminar_iva === 'true' || discriminar_iva === true) ? '&discriminar_iva=true' : ''}${(sololista === 'true' || sololista === true) ? '&sololista=true' : ''}${(faltantes === 'false' || faltantes === false) ? '&faltantes=false' : ''}${(promos === 'true' || promos === true) ? '&promos=true' : ''}${(pagos === 'true' || pagos === true) ? '&pagos=true' : ''}${(intereses === 'true' || intereses === true) ? '&intereses=true' : ''}${incluirSaldoPdf ? '&saldo=true' : ''}${incluirFundamentosPdf ? '&fundamentos=true' : ''}&headless_pdf=1`;
        }

        console.log(`📄 [PDF-BUFFER] Navegando (Headless) a: ${pdfUrl}`);

        await page.goto(pdfUrl, { waitUntil: 'networkidle0', timeout: 35000 });
        await page.waitForFunction(() => {
            if (window.__PRESUPUESTO_RENDER_READY === true) return true;
            const err = document.getElementById('error-container');
            return Boolean(err && err.style.display !== 'none');
        }, { timeout: 15000 }).catch(async () => {
            await page.waitForFunction(() => {
                const content = document.getElementById('presupuesto-content');
                const err = document.getElementById('error-container');
                return (content && content.style.display !== 'none') || (err && err.style.display !== 'none');
            }, { timeout: 5000 }).catch(() => {});
        });
        await page.emulateMediaType('print');

        await page.evaluate(() => {
            [
                'lamda-system-top-banners',
                'lamda-local-emergency-banner',
                'lamda-subtle-env-watermark',
                'lamda-zebra-queue-banner',
                'lamda-orphan-audit-banner',
                'lamda-lab-mode-banner'
            ].forEach((elId) => {
                const el = document.getElementById(elId);
                if (el) el.remove();
            });
            if (document.body) {
                document.body.style.paddingTop = '';
            }
        });

        if (vista === 'nodo_vecino_b2c') {
            const checkMb = await page.evaluate(() => {
                const fullText = `${document.title || ''}\n${document.body ? document.body.innerText : ''}`;
                const m = fullText.match(/lamda/i);
                return m ? m[0] : null;
            });
            if (checkMb) {
                const err = new Error(`Violación de Marca Blanca en PDF Marca Blanca (${checkMb}).`);
                err.statusCode = 400;
                throw err;
            }
        }

        const pdfBuffer = await page.pdf({
            format: 'A4',
            printBackground: true,
            margin: {
                top: '10mm',
                right: '10mm',
                bottom: '10mm',
                left: '10mm'
            }
        });

        console.log(`✅ [PDF-BUFFER] Generado exitosamente: ${(pdfBuffer.length / 1024).toFixed(2)} KB`);
        return Buffer.from(pdfBuffer);

    } finally {
        if (browser) {
            await browser.close();
        }
    }
}

async function resolverMetaNodoPresupuesto(id) {
    const { pool } = require('../config/database');
    const r = await pool.query(`
        SELECT p.id, p.id_presupuesto_ext, p.id_cliente, p.estado,
               npv.codigo_pedido, npv.vecino_nombre,
               nm.id AS nodo_id, nm.slug, nm.nombre_marca, nm.color_primario,
               nm.gestor_telefono, nm.config_perfil_publico, nm.codigo_bunker_cliente
        FROM public.presupuestos p
        JOIN public.nodos_pedidos_vecinos npv ON (npv.presupuesto_id_local = p.id OR npv.codigo_pedido = p.id_presupuesto_ext)
        JOIN public.nodos_maestro nm ON nm.id = npv.nodo_id
        WHERE p.id = $1
        LIMIT 1
    `, [parseInt(id, 10)]);
    return r.rows[0] || null;
}

/**
 * Genera un PDF de un presupuesto y lo envía como respuesta HTTP
 */
async function generarPDFPresupuesto(req, res) {
    const { id } = req.params;

    if (!id) {
        return res.status(400).json({ success: false, error: 'ID de presupuesto requerido' });
    }

    try {
        const pdfBuffer = await generarPDFPresupuestoBuffer(id, req.query);
        const vista = String(req.query.vista || '').trim();
        let filename = `Presupuesto_${id}.pdf`;
        if (vista === 'nodo_vecino_b2c') {
            const meta = await resolverMetaNodoPresupuesto(id);
            const marcaSafe = sanitizarSinLamda(meta?.nombre_marca || 'Tienda', 'Tienda').replace(/[^a-zA-Z0-9_-]+/g, '_');
            const codSafe = sanitizarSinLamda(meta?.codigo_pedido || String(id), String(id)).replace(/[^a-zA-Z0-9_-]+/g, '_');
            filename = `Resumen_${codSafe}_${marcaSafe}.pdf`;
        }

        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader('Content-Disposition', `attachment; filename=${filename}`);
        res.setHeader('Content-Length', pdfBuffer.length);
        
        res.end(pdfBuffer);

    } catch (error) {
        console.error('❌ [PDF ERROR]:', error);
        res.status(error.statusCode || 500).json({ success: false, error: error.statusCode === 400 ? error.message : 'Fallo interno al generar el PDF', details: error.message });
    }
}

/**
 * Genera el PDF ejecutivo individual (1 hoja A4) de Fundamentos del Cupo Operativo.
 */
async function generarPDFFundamentosCupo(req, res) {
    const { id } = req.params;
    if (!id) {
        return res.status(400).json({ success: false, error: 'ID de presupuesto requerido' });
    }
    try {
        const pdfBuffer = await generarPDFPresupuestoBuffer(id, {
            formato: req.query.formato,
            saldo: true,
            fundamentos: true,
            solo_fundamentos: true
        });
        const filename = `Fundamentos_Cupo_Presupuesto_${id}.pdf`;
        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader('Content-Disposition', `attachment; filename=${filename}`);
        res.setHeader('Content-Length', pdfBuffer.length);
        res.end(pdfBuffer);
    } catch (error) {
        console.error('❌ [PDF-FUNDAMENTOS ERROR]:', error);
        res.status(error.statusCode || 500).json({
            success: false,
            error: 'Fallo interno al generar el anexo de Fundamentos del Cupo',
            details: error.message
        });
    }
}

/**
 * Genera el PDF del presupuesto en el backend y lo despacha al servicio de WhatsApp en el puerto 3004
 */
async function enviarPDFPresupuestoWhatsApp(req, res) {
    const { id } = req.params;
    const { destinatarios, formato, sololista, faltantes, nombreCliente, estado, promos, pagos, intereses, saldo, fundamentos, vista, discriminar_iva } = req.body;

    if (!id) {
        return res.status(400).json({ success: false, error: 'ID de presupuesto requerido' });
    }

    if (!destinatarios || !destinatarios.trim()) {
        return res.status(400).json({ success: false, error: 'Faltan destinatarios' });
    }

    try {
        console.log(`📱 [WHATSAPP-BACK] Iniciando flujo de WhatsApp para Presupuesto #${id} (vista=${vista || 'default'})`);

        const esMarcaBlanca = vista === 'nodo_vecino_b2c';
        let metaNodo = null;
        if (esMarcaBlanca) {
            if (req.body.mensajeTexto && /lamda/i.test(String(req.body.mensajeTexto))) {
                return res.status(400).json({
                    success: false,
                    error: 'El mensaje Marca Blanca hacia el comprador final no puede mencionar LAMDA.'
                });
            }
            metaNodo = await resolverMetaNodoPresupuesto(id);
        }

        // 1. Generar el PDF buffer
        const incluirSaldoWp = !esMarcaBlanca && (saldo === true || saldo === 'true') && !(sololista === true || sololista === 'true');
        const incluirFundamentosWp = incluirSaldoWp && (fundamentos === true || fundamentos === 'true');
        const pdfBuffer = await generarPDFPresupuestoBuffer(id, { formato, sololista, faltantes, promos, pagos, intereses, saldo: incluirSaldoWp, fundamentos: incluirFundamentosWp, vista, discriminar_iva });
        
        // 2. Convertir buffer a Base64
        const pdfBase64 = pdfBuffer.toString('base64');
        
        // 3. Normalizar nombre de archivo y mensaje (con Marca Blanca estricta si es B2C)
        const fechaHoy = new Date().toISOString().split('T')[0];
        let filename;
        let mensajeTexto;
        if (esMarcaBlanca) {
            const marca = sanitizarSinLamda(metaNodo?.nombre_marca || 'Tienda', 'Tienda');
            const codigoPed = sanitizarSinLamda(metaNodo?.codigo_pedido || String(id), String(id));
            const vecinoNombre = sanitizarSinLamda(metaNodo?.vecino_nombre || nombreCliente || 'Cliente', 'Cliente');
            const cleanMarca = marca.replace(/[\/\\:*?"<>|]/g, '-').replace(/\s+/g, '-');
            filename = `Resumen-${codigoPed}-${cleanMarca}-${fechaHoy}.pdf`;
            mensajeTexto = (req.body.mensajeTexto && String(req.body.mensajeTexto).trim())
                ? sanitizarSinLamda(req.body.mensajeTexto, '')
                : `Hola ${vecinoNombre}, te adjuntamos el resumen de tu pedido ${codigoPed} de ${marca}. Muchas gracias.`;
        } else {
            const cleanNombre = nombreCliente 
                ? String(nombreCliente).trim().replace(/[\/\\:*?"<>|]/g, '-').replace(/\s+/g, '-') 
                : 'Cliente';
            filename = `${id}-Presu-${cleanNombre}-${fechaHoy}.pdf`;
            let estadoCuentaWp = null;
            if (incluirSaldoWp && !(req.body.mensajeTexto && String(req.body.mensajeTexto).trim())) {
                try {
                    const estadoCuentaPresupuestoService = require('../services/estadoCuentaPresupuestoService');
                    const { pool } = require('../config/database');
                    estadoCuentaWp = await estadoCuentaPresupuestoService.obtenerEstadoCuentaParaPresupuesto(parseInt(id, 10), pool);
                } catch (_) {}
            }
            const defaultMensaje = whatsappMensajesService.construirMensajePresupuesto({
                numero: id,
                esPedido: String(estado || '').trim().toLowerCase() === 'pedido',
                esOrdenRetiro: estado === 'Orden de Retiro',
                incluirEstadoCuenta: incluirSaldoWp,
                estadoCuenta: estadoCuentaWp,
                totalPresupuesto: estadoCuentaWp?.total_presupuesto_calculado
            });
            mensajeTexto = (req.body.mensajeTexto && String(req.body.mensajeTexto).trim())
                ? String(req.body.mensajeTexto).trim()
                : defaultMensaje;
        }

        console.log(`📱 [WHATSAPP-BACK] Despachando PDF por WhatsApp a destinatarios: "${destinatarios}"`);

        // 5. Enviar POST al microservicio de facturación/whatsapp en el puerto 3004
        const response = await fetch('http://localhost:3004/facturacion/whatsapp/enviar-documento', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({
                destinatarios,
                pdfBase64,
                filename,
                mensajeTexto
            })
        });

        const data = await response.json();
        
        if (!response.ok || !data.success) {
            console.error(`❌ [WHATSAPP-BACK] Error del servicio de mensajería (3004):`, data);
            const detalleError = (data.detalles && data.detalles.length > 0 && data.detalles.map(d => d.error).filter(Boolean).join('; ')) || '';
            return res.status(response.status || 502).json({
                success: false,
                error: data.error || 'Error del servicio de mensajería',
                message: detalleError || data.message || 'No se pudo enviar el documento por WhatsApp.',
                detalles: data.detalles
            });
        }

        console.log(`✅ [WHATSAPP-BACK] Envío procesado con éxito por el servicio (3004)`);
        res.json({
            success: true,
            message: 'Envío de WhatsApp de presupuesto procesado.',
            data: data.data
        });

    } catch (error) {
        console.error('❌ [WHATSAPP-BACK-ERROR]:', error);
        res.status(error.statusCode || 500).json({ success: false, error: error.statusCode === 400 ? error.message : 'Fallo interno al despachar por WhatsApp', details: error.message });
    }
}

/**
 * Genera el PDF del presupuesto en el backend y lo despacha al servicio de Email en el puerto 3004
 */
async function enviarPDFPresupuestoEmail(req, res) {
    const { id } = req.params;
    const { destinatarios, formato, sololista, faltantes, promos, pagos, intereses, saldo, fundamentos, vista, discriminar_iva, mensajeTexto } = req.body;

    if (!id) {
        return res.status(400).json({ success: false, error: 'ID de presupuesto requerido' });
    }

    if (!destinatarios || !destinatarios.trim()) {
        return res.status(400).json({ success: false, error: 'Faltan destinatarios' });
    }

    try {
        console.log(`📧 [EMAIL-BACK] Iniciando flujo de Email para Presupuesto #${id} (vista=${vista || 'default'})`);

        const esMarcaBlanca = vista === 'nodo_vecino_b2c';
        let metaNodo = null;
        if (esMarcaBlanca) {
            if (mensajeTexto && /lamda/i.test(String(mensajeTexto))) {
                return res.status(400).json({
                    success: false,
                    error: 'El correo Marca Blanca hacia el comprador final no puede mencionar LAMDA.'
                });
            }
            metaNodo = await resolverMetaNodoPresupuesto(id);
        }
        
        // 1. Generar el PDF buffer
        const incluirSaldoEm = !esMarcaBlanca && (saldo === true || saldo === 'true') && !(sololista === true || sololista === 'true');
        const incluirFundamentosEm = incluirSaldoEm && (fundamentos === true || fundamentos === 'true');
        const pdfBuffer = await generarPDFPresupuestoBuffer(id, { formato, sololista, faltantes, promos, pagos, intereses, saldo: incluirSaldoEm, fundamentos: incluirFundamentosEm, vista, discriminar_iva });
        const pdfBase64 = pdfBuffer.toString('base64');
        
        // 2. Obtener datos del cliente de la base de datos
        const { pool } = require('../config/database');
        const query = `
            SELECT 
                p.id,
                p.id_cliente,
                p.estado,
                COALESCE(c.nombre || ' ' || c.apellido, c.nombre, c.apellido, 'Cliente') as cliente_nombre,
                bc.codigo_bunker_cliente,
                bc.razon_social
            FROM public.presupuestos p
            LEFT JOIN public.clientes c ON 
                (CASE WHEN p.id_cliente ~ '^[0-9]+$' THEN p.id_cliente::integer ELSE NULL END) = c.cliente_id
            LEFT JOIN public.bunker_clientes bc ON 
                (CASE WHEN bc.lomas_soft_id ~ '^[0-9]+$' THEN bc.lomas_soft_id::integer ELSE NULL END) = (CASE WHEN p.id_cliente ~ '^[0-9]+$' THEN p.id_cliente::integer ELSE NULL END)
            WHERE p.id = $1
            LIMIT 1
        `;
        const resQuery = await pool.query(query, [id]);
        if (resQuery.rows.length === 0) {
            return res.status(404).json({ success: false, error: 'Presupuesto no encontrado' });
        }
        
        const row = resQuery.rows[0];
        let estadoCuentaDetalle = null;
        if (incluirSaldoEm) {
            try {
                const estadoCuentaPresupuestoService = require('../services/estadoCuentaPresupuestoService');
                const presupuestoEstadoCuentaHelper = require('../../shared/presupuestoEstadoCuentaHelper');
                const ecEm = await estadoCuentaPresupuestoService.obtenerEstadoCuentaParaPresupuesto(parseInt(id, 10), pool);
                estadoCuentaDetalle = presupuestoEstadoCuentaHelper.construirDetalleEmailEstadoCuenta(ecEm, ecEm?.total_presupuesto_calculado);
            } catch (errEcEm) {
                console.warn('⚠️ [EMAIL-BACK] No se pudo adjuntar detalle de estado de cuenta al email:', errEcEm.message);
            }
        }
        let payloadEmail = {
            cliente: {
                cliente_nombre: row.cliente_nombre,
                razon_social: row.razon_social,
                codigo_bunker_cliente: row.codigo_bunker_cliente
            },
            destinatarios,
            pdfBase64,
            nroComprobante: String(id),
            mensajeTexto: mensajeTexto ? String(mensajeTexto).trim() : '',
            ...(estadoCuentaDetalle ? { estadoCuentaDetalle } : {})
        };

        if (esMarcaBlanca && metaNodo) {
            const marca = sanitizarSinLamda(metaNodo.nombre_marca, 'Tienda');
            const codigoPed = sanitizarSinLamda(metaNodo.codigo_pedido || String(id), String(id));
            const vecinoNombre = sanitizarSinLamda(metaNodo.vecino_nombre, 'Cliente');
            const telNodo = formatearTelefonoPublicoNodo({
                nodo_config_perfil_publico: metaNodo.config_perfil_publico,
                nodo_gestor_telefono: metaNodo.gestor_telefono
            });
            payloadEmail = {
                cliente: {
                    cliente_nombre: vecinoNombre,
                    razon_social: vecinoNombre,
                    codigo_bunker_cliente: null
                },
                destinatarios,
                pdfBase64,
                nroComprobante: codigoPed,
                mensajeTexto: payloadEmail.mensajeTexto
                    ? sanitizarSinLamda(payloadEmail.mensajeTexto, '')
                    : `Hola ${vecinoNombre}, te adjuntamos el resumen de tu pedido ${codigoPed} de ${marca}. Muchas gracias.`,
                filenameOverride: `Resumen_${codigoPed}_${marca.replace(/[^a-zA-Z0-9_-]+/g, '_')}.pdf`,
                marcaBlancaNodo: {
                    nombre_marca: marca,
                    color_primario: metaNodo.color_primario || '#4f46e5',
                    slug: metaNodo.slug || '',
                    gestor_telefono: sanitizarSinLamda(telNodo || '', ''),
                    codigo_pedido: codigoPed
                }
            };
        }
        
        // 3. Enviar POST al microservicio de facturación (puerto 3004)
        console.log(`📧 [EMAIL-BACK] Despachando PDF por Email a destinatarios: "${destinatarios}"`);
        const response = await fetch('http://localhost:3004/facturacion/email/presupuestos/enviar', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json'
            },
            body: JSON.stringify(payloadEmail)
        });

        const data = await response.json();
        
        if (!response.ok || !data.success) {
            console.error(`❌ [EMAIL-BACK] Error del servicio de mensajería (3004):`, data);
            return res.status(response.status || 502).json({
                success: false,
                error: data.error || 'Error del servicio de correo',
                message: data.message || 'No se pudo enviar el documento por Correo Electrónico.'
            });
        }

        console.log(`✅ [EMAIL-BACK] Envío procesado con éxito por el servicio (3004)`);
        res.json({
            success: true,
            message: 'Envío de correo electrónico de presupuesto procesado.',
            data: data.data
        });

    } catch (error) {
        console.error('❌ [EMAIL-BACK-ERROR]:', error);
        res.status(error.statusCode || 500).json({ success: false, error: error.statusCode === 400 ? error.message : 'Fallo interno al despachar por Correo Electrónico', details: error.message });
    }
}

async function generarPDFConsolidadoNodo(req, res) {
    const { ids, nodo_id, discriminar_iva } = req.query;
    if (!ids || !String(ids).trim()) {
        return res.status(400).json({ success: false, error: 'Parámetro ids requerido' });
    }
    try {
        const pdfBuffer = await generarPDFPresupuestoBuffer(null, {
            vista: 'consolidado_nodo',
            ids,
            nodo_id,
            discriminar_iva
        });
        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader('Content-Disposition', `attachment; filename=Consolidado_Nodo_${nodo_id || 'Lote'}.pdf`);
        res.setHeader('Content-Length', pdfBuffer.length);
        res.end(pdfBuffer);
    } catch (error) {
        console.error('❌ [PDF-CONSOLIDADO ERROR]:', error);
        res.status(error.statusCode || 500).json({ success: false, error: 'Error al generar PDF consolidado del Nodo', details: error.message });
    }
}

async function enviarPDFConsolidadoNodoWhatsApp(req, res) {
    const { ids, nodo_id, discriminar_iva, destinatarios, nombreNodo, mensajeTexto } = req.body || {};
    if (!ids || !String(ids).trim()) {
        return res.status(400).json({ success: false, error: 'Parámetro ids requerido' });
    }
    if (!destinatarios || !String(destinatarios).trim()) {
        return res.status(400).json({ success: false, error: 'Faltan destinatarios' });
    }
    try {
        const pdfBuffer = await generarPDFPresupuestoBuffer(null, {
            vista: 'consolidado_nodo',
            ids,
            nodo_id,
            discriminar_iva
        });
        const pdfBase64 = pdfBuffer.toString('base64');
        const cleanMarca = (nombreNodo || 'Nodo').trim().replace(/[^a-zA-Z0-9_-]+/g, '-');
        const fechaHoy = new Date().toISOString().split('T')[0];
        const filename = `Consolidado-${cleanMarca}-${fechaHoy}.pdf`;
        const textoFinal = (mensajeTexto && String(mensajeTexto).trim())
            ? String(mensajeTexto).trim()
            : `Adjuntamos el resumen consolidado de operaciones para ${nombreNodo || 'el Nodo'}.\nMuchas gracias.`;

        const response = await fetch('http://localhost:3004/facturacion/whatsapp/enviar-documento', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ destinatarios, pdfBase64, filename, mensajeTexto: textoFinal })
        });
        const data = await response.json();
        if (!response.ok || !data.success) {
            return res.status(response.status || 502).json({ success: false, error: data.error || 'Error enviando WhatsApp', message: data.message });
        }
        res.json({ success: true, message: 'Consolidado enviado por WhatsApp.', data: data.data });
    } catch (error) {
        console.error('❌ [WA-CONSOLIDADO ERROR]:', error);
        res.status(500).json({ success: false, error: 'Error enviando consolidado por WhatsApp', details: error.message });
    }
}

async function enviarPDFConsolidadoNodoEmail(req, res) {
    const { ids, nodo_id, discriminar_iva, destinatarios, nombreNodo, codigoBunker, mensajeTexto } = req.body || {};
    if (!ids || !String(ids).trim()) {
        return res.status(400).json({ success: false, error: 'Parámetro ids requerido' });
    }
    if (!destinatarios || !String(destinatarios).trim()) {
        return res.status(400).json({ success: false, error: 'Faltan destinatarios' });
    }
    try {
        const pdfBuffer = await generarPDFPresupuestoBuffer(null, {
            vista: 'consolidado_nodo',
            ids,
            nodo_id,
            discriminar_iva
        });
        const pdfBase64 = pdfBuffer.toString('base64');
        const response = await fetch('http://localhost:3004/facturacion/email/presupuestos/enviar', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                cliente: {
                    cliente_nombre: nombreNodo || 'Nodo',
                    razon_social: nombreNodo || 'Nodo',
                    codigo_bunker_cliente: codigoBunker || ''
                },
                destinatarios,
                pdfBase64,
                nroComprobante: `Consolidado_${cleanSlugSafe(nombreNodo || 'Nodo')}`,
                mensajeTexto: (mensajeTexto && String(mensajeTexto).trim())
                    ? String(mensajeTexto).trim()
                    : `Adjuntamos el resumen consolidado de operaciones LAMDA -> ${nombreNodo || 'Nodo'}.`
            })
        });
        const data = await response.json();
        if (!response.ok || !data.success) {
            return res.status(response.status || 502).json({ success: false, error: data.error || 'Error enviando Email', message: data.message });
        }
        res.json({ success: true, message: 'Consolidado enviado por Email.', data: data.data });
    } catch (error) {
        console.error('❌ [EMAIL-CONSOLIDADO ERROR]:', error);
        res.status(500).json({ success: false, error: 'Error enviando consolidado por Email', details: error.message });
    }
}

function cleanSlugSafe(str) {
    return String(str || '').trim().replace(/[^a-zA-Z0-9_-]+/g, '_') || 'Nodo';
}

module.exports = {
    generarPDFPresupuesto,
    generarPDFFundamentosCupo,
    enviarPDFPresupuestoWhatsApp,
    enviarPDFPresupuestoEmail,
    generarPDFPresupuestoBuffer,
    generarPDFConsolidadoNodo,
    enviarPDFConsolidadoNodoWhatsApp,
    enviarPDFConsolidadoNodoEmail
};
