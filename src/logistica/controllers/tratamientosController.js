'use strict';

const QRCode = require('qrcode');
const TratamientosModel = require('../models/tratamientosModel');
const { fork } = require('child_process');
const path = require('path');
const os = require('os');
const fs = require('fs');
const crypto = require('crypto');
const multer = require('multer');
const { pool } = require('../config/database');
const { esModoLaboratorioOSinCredencialesB2B } = require('../../actualizaPrecios/b2bAutoSyncTrigger');
const {
    esHashCheckinValido,
    construirUrlPublicaCheckinRetiro,
    construirMensajeCortoWhatsappRetiro,
    buscarArticuloPorCodigoCanonico,
    normalizarTelefonoArgentinoCanon,
    generarContactoRef,
    obtenerContactosConocidosClientePublico,
    resolverContactoPorRef,
    validarDatosEtiqueta,
    obtenerDomicilioPredeterminadoCliente,
    vincularContactoRetiroEnClienteBunker,
    obtenerInfoEnvioOrden,
    registrarEnvioLinkCheckin
} = require('../services/retirosCheckinService');
const { sincronizarParadasFisicasEnRuta } = require('../services/paradasFisicasHelper');
const { enviarAvisoWhatsAppRetiroTratamiento } = require('../services/retirosNotificacionService');
const {
    MAX_VIDEO_UPLOAD_BYTES,
    agregarFotoEvidencia,
    agregarVideoEvidencia,
    listarEvidencias,
    obtenerEvidenciaPorUid,
    actualizarEvidencia,
    eliminarEvidencia,
    eliminarEvidenciasDeOrden,
    sincronizarMetadatosEvidenciasOrden,
    resolverRutaAbsolutaSegura,
    servirArchivoConRange,
    enviarDescargaAnonimaProveedor,
    verificarJwtUsuarioSupabase
} = require('../services/retirosEvidenciasService');

const _uploadEvidenciaDisco = multer({
    storage: multer.diskStorage({
        destination: (_req, _file, cb) => cb(null, os.tmpdir()),
        filename: (_req, file, cb) => {
            const rawExt = path.extname(String(file.originalname || '')).replace(/[^a-zA-Z0-9.]/g, '').slice(0, 10) || '.bin';
            cb(null, `lamda_ret_ev_${Date.now()}_${crypto.randomBytes(4).toString('hex')}${rawExt}`);
        }
    }),
    limits: {
        fileSize: MAX_VIDEO_UPLOAD_BYTES,
        files: 1
    }
});

function middlewareUploadEvidencia(req, res, next) {
    return _uploadEvidenciaDisco.single('archivo')(req, res, (err) => {
        if (err) {
            if (req.file?.path && fs.existsSync(req.file.path)) {
                fs.promises.unlink(req.file.path).catch(() => {});
            }
            const msg = err.code === 'LIMIT_FILE_SIZE'
                ? 'El archivo supera el tamaño máximo permitido (35 MB para video / 12 MB para fotos).'
                : `Error al recibir archivo: ${err.message}`;
            return res.status(400).json({ success: false, error: msg });
        }
        return next();
    });
}

function clasificarTipoArchivoSubido(file) {
    const mime = String(file?.mimetype || '').toLowerCase();
    const ext = path.extname(String(file?.originalname || '')).toLowerCase();
    const imgExts = new Set(['.jpg', '.jpeg', '.png', '.webp', '.heic', '.heif', '.avif']);
    const vidExts = new Set(['.mp4', '.mov', '.webm', '.m4v', '.3gp', '.mkv', '.avi']);

    if (mime.startsWith('image/') || imgExts.has(ext)) return 'foto';
    if (mime.startsWith('video/') || vidExts.has(ext)) return 'video';
    return null;
}

async function despacharEvidenciaSegunTipo({ db, idOrden, codigoQrHash, idMantenimientoMovimiento, categoria, origenCarga, file, articuloNumero, numeroLote, motivoTecnico }) {
    if (!file || !file.path) {
        const err = new Error('No se recibió ningún archivo en el campo "archivo".');
        err.statusCode = 400;
        throw err;
    }
    const tipo = clasificarTipoArchivoSubido(file);
    if (!tipo) {
        if (fs.existsSync(file.path)) fs.promises.unlink(file.path).catch(() => {});
        const err = new Error('Formato no soportado. Subí una foto (JPG, PNG, WebP, HEIC) o un video corto (MP4, MOV, WebM).');
        err.statusCode = 400;
        throw err;
    }

    const common = {
        idOrden,
        codigoQrHash,
        idMantenimientoMovimiento,
        categoria,
        origenCarga,
        articuloNumero,
        numeroLote,
        motivoTecnico
    };
    if (tipo === 'foto') {
        return agregarFotoEvidencia(db, { ...common, filePath: file.path });
    }
    return agregarVideoEvidencia(db, { ...common, tempFilePath: file.path });
}

const _rateBucketsPublico = new Map();
function verificarRateLimitPublico(req, limitePorMinuto = 60) {
    const ip = String(req.headers['cf-connecting-ip'] || req.headers['x-forwarded-for'] || req.ip || 'local').split(',')[0].trim();
    const hashKey = String(req.params?.hash || '').slice(0, 24);
    const key = `${ip}|${hashKey}`;
    const ahora = Date.now();
    let b = _rateBucketsPublico.get(key);
    if (!b || (ahora - b.ts) > 60000) {
        b = { ts: ahora, count: 0 };
        if (_rateBucketsPublico.size > 1500) _rateBucketsPublico.clear();
        _rateBucketsPublico.set(key, b);
    }
    b.count += 1;
    return b.count <= limitePorMinuto;
}

function dispararSyncRetirosBackground() {
    if (esModoLaboratorioOSinCredencialesB2B()) {
        return;
    }
    try {
        const scriptPath = path.join(__dirname, '../../actualizaPrecios/syncB2BRetiros.js');
        const child = fork(scriptPath, [], { detached: true, stdio: 'ignore' });
        child.unref();
    } catch (e) {
        console.warn('[TRATAMIENTOS] No se pudo disparar syncB2BRetiros en background:', e.message);
    }
}

function limpiarDescripcionCatalogo(raw) {
    if (!raw) return '';
    return String(raw)
        .replace(/\s*x\s*\d+(\.\d+)?\s*(kg|g|gr|kilo|kilos|un|uni|u|l|lt|cc)?\b/gi, '')
        .replace(/\s*\d+\s*x\s*\d+\b/gi, '')
        .replace(/\s*\(\s*.*?\s*\)/g, '')
        .replace(/\s*-\s*\d+(\.\d+)?\s*(kg|g|gr)\b/gi, '')
        .replace(/\s+/g, ' ')
        .trim();
}

/**
 * Controller: Tratamientos y Devoluciones Especiales / Pre-retiros
 */

async function generarQR(req, res) {
    try {
        const { id_cliente } = req.body;

        if (!id_cliente || isNaN(id_cliente)) {
            return res.status(400).json({ success: false, error: 'El id_cliente debe ser un valor numérico obligatorio' });
        }

        const domPred = await obtenerDomicilioPredeterminadoCliente(pool, id_cliente);
        const orden = await TratamientosModel.crearQRPreCheckIn(id_cliente, domPred?.id || null);

        dispararSyncRetirosBackground();

        const urlPublica = construirUrlPublicaCheckinRetiro(orden.codigo_qr_hash, req);
        res.status(201).json({
            success: true,
            data: {
                id_orden: orden.id,
                hash: orden.codigo_qr_hash,
                id_domicilio_entrega: orden.id_domicilio_entrega || null,
                url: urlPublica,
                url_scan: `/tratamientos/scan/${orden.codigo_qr_hash}`
            }
        });
    } catch (error) {
        console.error('[TRATAMIENTOS] Error al generar QR:', error);
        res.status(500).json({ success: false, error: 'Error interno de base de datos', message: error.message });
    }
}

async function buscarClientes(req, res) {
    try {
        const busqueda = (req.query.q || '').trim();
        if (busqueda.length < 1) return res.json({ success: true, data: [] });

        const searchWildcard = `%${busqueda}%`;
        const esNumerico = /^\d+$/.test(busqueda);
        const parsedInt = esNumerico ? parseInt(busqueda, 10) : null;
        const cleanNumString = esNumerico ? parsedInt.toString() : '';
        const prefixMatch = esNumerico ? `${cleanNumString}%` : '';

        const query = `
            SELECT
                c.cliente_id AS id,
                c.nombre,
                c.apellido,
                c.otros,
                c.telefono,
                bc.id AS bunker_cliente_id,
                bc.codigo_bunker_cliente,
                bc.cliente_nombre AS cliente_nombre_comercial,
                bc.razon_social AS bunker_razon_social,
                COALESCE(NULLIF(TRIM(bc.cliente_nombre), ''), NULLIF(TRIM(c.nombre || ' ' || COALESCE(c.apellido, '')), ''), c.otros) AS nombre_display,
                dom.direccion AS domicilio_direccion,
                dom.localidad AS domicilio_localidad
            FROM public.clientes c
            LEFT JOIN public.bunker_clientes bc ON (
                (bc.lomas_soft_id ~ '^[0-9]+$' AND bc.lomas_soft_id::integer = c.cliente_id)
                OR bc.lomas_soft_id = c.cliente_id::text
            )
            LEFT JOIN LATERAL (
                SELECT cd.direccion, cd.localidad
                FROM public.clientes_domicilios cd
                WHERE cd.activo = true
                  AND (
                      (bc.id IS NOT NULL AND cd.bunker_cliente_id = bc.id)
                      OR (cd.bunker_cliente_id IS NULL AND (cd.id_cliente = c.id OR cd.id_cliente = c.cliente_id OR (bc.id IS NOT NULL AND cd.id_cliente = bc.id)))
                  )
                ORDER BY (bc.id IS NOT NULL AND cd.bunker_cliente_id = bc.id) DESC, cd.es_predeterminado DESC, cd.id ASC
                LIMIT 1
            ) dom ON true
            WHERE c.nombre ILIKE $1
               OR c.apellido ILIKE $1
               OR c.otros ILIKE $1
               OR CAST(c.cliente_id AS TEXT) ILIKE $1
               OR bc.cliente_nombre ILIKE $1
               OR bc.razon_social ILIKE $1
               OR bc.codigo_bunker_cliente ILIKE $1
               OR ($2::integer IS NOT NULL AND c.cliente_id = $2)
            ORDER BY
               CASE
                   WHEN $2::integer IS NOT NULL AND c.cliente_id = $2 THEN 0
                   WHEN $2::integer IS NOT NULL AND CAST(c.cliente_id AS TEXT) LIKE $3 THEN 1
                   WHEN bc.cliente_nombre ILIKE $1 THEN 2
                   ELSE 3
               END ASC,
               COALESCE(NULLIF(TRIM(bc.cliente_nombre), ''), c.apellido, c.nombre) ASC,
               c.nombre ASC
            LIMIT 20
        `;
        const result = await pool.query(query, [searchWildcard, parsedInt, prefixMatch]);
        res.json({ success: true, data: result.rows });
    } catch (err) {
        console.error('[TRATAMIENTOS] Error al buscar clientes:', err);
        res.status(500).json({ success: false, error: 'Error de BD' });
    }
}

async function generarQRChofer(req, res) {
    try {
        const { id_cliente, id_ruta } = req.body;
        if (!id_cliente) {
            return res.status(400).json({ success: false, error: 'ID Cliente es requerido' });
        }

        const domPred = await obtenerDomicilioPredeterminadoCliente(pool, id_cliente);
        const orden = await TratamientosModel.crearQRPreCheckIn(id_cliente, domPred?.id || null);

        if (id_ruta) {
            await pool.query('UPDATE public.ordenes_tratamiento SET id_ruta = $1 WHERE id = $2', [id_ruta, orden.id]);
            await sincronizarParadasFisicasEnRuta(pool, id_ruta);
        }

        const generatedLink = construirUrlPublicaCheckinRetiro(orden.codigo_qr_hash, req);

        dispararSyncRetirosBackground();

        res.status(200).json({
            success: true,
            data: {
                id_orden: orden.id,
                hash: orden.codigo_qr_hash,
                id_domicilio_entrega: orden.id_domicilio_entrega || null,
                url: generatedLink
            }
        });
    } catch (err) {
        console.error('[TRATAMIENTOS] Error generarQRChofer:', err);
        res.status(500).json({ success: false, error: 'Error al forjar orden de chofer.' });
    }
}

async function obtenerInfoEnvio(req, res) {
    try {
        const info = await obtenerInfoEnvioOrden(pool, req.params.id, req);
        if (!info) {
            return res.status(404).json({ success: false, error: 'Orden de Tratamiento no encontrada.' });
        }
        return res.json({ success: true, ...info });
    } catch (err) {
        console.error('[TRATAMIENTOS] Error obtenerInfoEnvio:', err);
        return res.status(500).json({ success: false, error: err.message });
    }
}

async function enviarLinkCheckinOmnicanal(req, res) {
    try {
        const info = await obtenerInfoEnvioOrden(pool, req.params.id, req);
        if (!info) {
            return res.status(404).json({ success: false, error: 'Orden de Tratamiento no encontrada.' });
        }

        const {
            canales = {},
            destinatarios_whatsapp = [],
            destinatarios_email = [],
            asunto_email,
            mensaje_whatsapp,
            mensaje_email,
            adjuntar_qr_wa = false,
            qr_data_url,
            guardar_wa_manual_numero = '',
            guardar_wa_manual_nombre = '',
            guardar_wa_manual_cargo = ''
        } = req.body || {};

        const usarWa = Boolean(canales.whatsapp);
        const usarEmail = Boolean(canales.email);
        if (!usarWa && !usarEmail) {
            return res.status(400).json({ success: false, error: 'Seleccioná al menos un canal de envío (WhatsApp o Email).' });
        }

        const waList = (Array.isArray(destinatarios_whatsapp) ? destinatarios_whatsapp : String(destinatarios_whatsapp || '').split(','))
            .map(v => String(v || '').trim())
            .filter(v => v.replace(/\D/g, '').length >= 8);

        const emailList = (Array.isArray(destinatarios_email) ? destinatarios_email : String(destinatarios_email || '').split(','))
            .map(v => String(v || '').trim())
            .filter(v => v.includes('@'));

        if (usarWa && waList.length === 0) {
            return res.status(400).json({ success: false, error: 'Seleccioná o ingresá al menos un número de WhatsApp válido.' });
        }
        if (usarEmail && emailList.length === 0) {
            return res.status(400).json({ success: false, error: 'Seleccioná o ingresá al menos un Email válido.' });
        }

        const urlPublica = info.url_publica;
        const nombreCli = info.cliente.cliente_nombre || 'Cliente';
        const resultados = { whatsapp: null, email: null };

        if (usarWa) {
            const factBaseUrl = (process.env.FACTURACION_API_URL || `http://127.0.0.1:${process.env.FACTURACION_PORT || 3004}`).replace(/\/+$/, '');
            const cleanQrBase64 = String(qr_data_url || info.qr_data_url || '').replace(/^data:image\/png;base64,/i, '').trim();
            const textoWa = String(mensaje_whatsapp || '').trim() ||
                construirMensajeCortoWhatsappRetiro({
                    idOrden: info.orden.id,
                    clienteNombre: nombreCli,
                    urlPublica
                });

            try {
                const endpoint = (adjuntar_qr_wa && cleanQrBase64)
                    ? `${factBaseUrl}/facturacion/whatsapp/enviar-imagen`
                    : `${factBaseUrl}/facturacion/whatsapp/enviar-mensaje`;
                const payload = (adjuntar_qr_wa && cleanQrBase64)
                    ? {
                        destinatarios: waList.join(', '),
                        base64Data: cleanQrBase64,
                        mimeType: 'image/png',
                        filename: `QR_Retiro_RT-${info.orden.id}.png`,
                        mensajeTexto: textoWa
                    }
                    : {
                        destinatarios: waList.join(', '),
                        mensajeTexto: textoWa
                    };

                const waRes = await fetch(endpoint, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(payload)
                });
                const waData = await waRes.json().catch(() => ({}));
                if (!waRes.ok || !waData.success) {
                    throw new Error(waData.message || waData.error || `HTTP ${waRes.status}`);
                }
                const arrResp = Array.isArray(waData.data?.resultados)
                    ? waData.data.resultados
                    : (Array.isArray(waData.data) ? waData.data : []);
                const simulated = arrResp.some(x => x && x.simulated);
                resultados.whatsapp = {
                    success: true,
                    simulated,
                    destinatarios: waList,
                    data: waData.data || waData
                };
            } catch (waErr) {
                resultados.whatsapp = {
                    success: false,
                    destinatarios: waList,
                    error: waErr.message
                };
            }
        }

        if (usarEmail) {
            try {
                const emailService = require('../../facturacion/services/emailService');
                const subject = String(asunto_email || '').trim() || `📦 Completá los datos de tu retiro en LAMDA (#RT-${info.orden.id} · ${nombreCli})`;
                const cuerpoTexto = String(mensaje_email || '').trim();
                const cuerpoHtml = cuerpoTexto
                    ? cuerpoTexto.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\n/g, '<br>')
                    : `Hola <strong>${nombreCli}</strong>,<br><br>Generamos tu aviso de retiro <strong>#RT-${info.orden.id}</strong>. Completá en un minuto el producto, cantidad de envases, peso y datos de lote desde el siguiente enlace:`;

                const cleanQrBase64 = String(qr_data_url || info.qr_data_url || '').replace(/^data:image\/png;base64,/i, '').trim();
                const attachments = cleanQrBase64
                    ? [{
                        filename: `QR_Retiro_RT-${info.orden.id}.png`,
                        content: Buffer.from(cleanQrBase64, 'base64'),
                        cid: 'qr_retiro_lamda'
                    }]
                    : [];

                const htmlBody = `
                    <!DOCTYPE html>
                    <html lang="es">
                    <head><meta charset="UTF-8"></head>
                    <body style="font-family:'Segoe UI',sans-serif; background:#f1f5f9; color:#0f172a; padding:20px;">
                        <div style="max-width:580px; margin:0 auto; background:#ffffff; border-radius:12px; overflow:hidden; border-top:6px solid #ea580c; box-shadow:0 4px 12px rgba(0,0,0,0.06);">
                            <div style="padding:20px 24px; background:#fff7ed; border-bottom:1px solid #fed7aa;">
                                <h2 style="margin:0; color:#9a3412; font-size:19px;">📦 Aviso de Retiro — LAMDA</h2>
                                <div style="font-size:12px; color:#64748b; margin-top:4px;">${nombreCli} • Ticket #RT-${info.orden.id}</div>
                            </div>
                            <div style="padding:22px 24px; font-size:14px; line-height:1.55; color:#334155;">
                                <p style="margin-top:0;">${cuerpoHtml}</p>
                                <div style="text-align:center; margin:18px 0;">
                                    <a href="${urlPublica}" target="_blank" style="display:inline-block; background:#ea580c; color:#ffffff; text-decoration:none; padding:12px 22px; border-radius:8px; font-weight:700;">
                                        👉 Completar Pre-retiro Ahora
                                    </a>
                                </div>
                                ${cleanQrBase64 ? `
                                <div style="text-align:center; margin:14px 0;">
                                    <img src="cid:qr_retiro_lamda" alt="QR Pre-retiro" style="width:160px; height:160px; border:1px solid #e2e8f0; border-radius:8px; padding:6px; background:#ffffff;" />
                                </div>` : ''}
                                <p style="font-size:12px; color:#64748b; word-break:break-all;">Enlace directo (sin usuario ni contraseña): ${urlPublica}</p>
                            </div>
                        </div>
                    </body>
                    </html>
                `;

                const emailRes = await emailService.enviarEmail({
                    to: emailList.join(', '),
                    subject,
                    htmlBody,
                    attachments
                });

                resultados.email = {
                    success: true,
                    destinatarios: emailList,
                    simulated: Boolean(emailRes.simulated),
                    messageId: emailRes.messageId || null
                };
            } catch (emailErr) {
                resultados.email = {
                    success: false,
                    destinatarios: emailList,
                    error: emailErr.message
                };
            }
        }

        const waOk = resultados.whatsapp ? resultados.whatsapp.success : false;
        const emOk = resultados.email ? resultados.email.success : false;

        let waManualGuardado = false;
        if (guardar_wa_manual_numero && info.cliente.bunker_cliente_id) {
            try {
                const resVinc = await vincularContactoRetiroEnClienteBunker(pool, {
                    idCliente: info.orden.id_cliente,
                    nombre: guardar_wa_manual_nombre || info.cliente.cliente_nombre,
                    cargo: guardar_wa_manual_cargo || 'Retiro / Entrega',
                    celular: guardar_wa_manual_numero,
                    origen: 'ENVIO_CHECKIN_MANUAL'
                });
                waManualGuardado = Boolean(resVinc.linked && resVinc.action === 'created');
            } catch (_) {}
        }

        let registroEnvio = null;
        if (waOk || emOk) {
            registroEnvio = await registrarEnvioLinkCheckin(pool, info.orden.id, {
                whatsapp: waOk ? waList : [],
                email: emOk ? emailList : [],
                url_publica: urlPublica
            });
        }

        const successGeneral = (!usarWa || waOk) && (!usarEmail || emOk);
        return res.status(waOk || emOk ? 200 : 502).json({
            success: successGeneral,
            parcial: (waOk || emOk) && !successGeneral,
            wa_manual_guardado: waManualGuardado,
            ultimo_envio_checkin_at: registroEnvio?.ultimo_envio_checkin_at || null,
            url_publica: urlPublica,
            resultados
        });
    } catch (err) {
        console.error('[TRATAMIENTOS] Error enviarLinkCheckinOmnicanal:', err);
        return res.status(500).json({ success: false, error: err.message });
    }
}

async function obtenerSesion(req, res) {
    try {
        const { hash } = req.params;
        if (!hash) return res.status(400).json({ success: false, error: 'Falta proveer el parámetro hash' });

        let sesion = await TratamientosModel.obtenerInfoSesion(hash);
        if (!sesion) {
            return res.status(404).json({ success: false, error: 'Sesión no encontrada o QR expirado' });
        }

        // Sincronización on-demand con Supabase solo si está activo en Producción
        if (!esModoLaboratorioOSinCredencialesB2B() && (sesion.estado_logistico === 'PENDIENTE_CLIENTE' || !sesion.detalles || !sesion.detalles.descripcion_externa)) {
            try {
                const SUPABASE_URL = process.env.SUPABASE_B2B_URL;
                const SUPABASE_KEY = process.env.SUPABASE_B2B_SERVICE_KEY;
                if (SUPABASE_URL && SUPABASE_KEY) {
                    const supaRes = await fetch(`${SUPABASE_URL}/rest/v1/clientes_b2b_retiros?codigo_qr_hash=eq.${hash}&limit=1`, {
                        headers: { apikey: SUPABASE_KEY, Authorization: `Bearer ${SUPABASE_KEY}` },
                        signal: AbortSignal.timeout(3000)
                    });
                    if (supaRes.ok) {
                        const supaData = await supaRes.json();
                        if (supaData && supaData.length > 0 && supaData[0].estado_logistico === 'PENDIENTE_VALIDACION') {
                            const ret = supaData[0];
                            await TratamientosModel.guardarCheckinPublico(hash, {
                                articulo_numero: ret.articulo_numero || null,
                                descripcion_externa: ret.descripcion_externa || null,
                                kilos: ret.kilos ? parseFloat(ret.kilos) : 1,
                                bultos: ret.bultos ? parseInt(ret.bultos, 10) : 1,
                                tipo_bulto: ret.tipo_bulto || 'Bolsa',
                                motivo: ret.motivo || 'Revisión / Retiro',
                                responsable_nombre: ret.responsable_nombre,
                                responsable_apellido: ret.responsable_apellido,
                                responsable_cargo: ret.responsable_cargo || null,
                                responsable_celular: ret.responsable_celular,
                                codigo_articulo_informado: ret.codigo_articulo_informado || null,
                                numero_lote_informado: ret.numero_lote_informado || null,
                                sin_datos_etiqueta: Boolean(ret.sin_datos_etiqueta),
                                motivo_sin_etiqueta: ret.motivo_sin_etiqueta || null
                            });
                            sesion = await TratamientosModel.obtenerInfoSesion(hash);
                        }
                    }
                }
            } catch (e) {
                console.warn('[TRATAMIENTOS] No se pudo verificar check-in en Supabase on-demand:', e.message);
            }
        }

        const clienteNombreVisible = sesion.cliente_nombre_comercial
            || (sesion.nombre ? `${sesion.nombre} ${sesion.apellido || ''}`.trim() : 'Cliente Anónimo');

        res.status(200).json({
            success: true,
            data: {
                id_orden: sesion.id,
                estado: sesion.estado_logistico,
                cliente_nombre: clienteNombreVisible,
                cliente_razon_social: sesion.cliente_razon_social || null,
                codigo_bunker_cliente: sesion.codigo_bunker_cliente || null,
                detalles: sesion.detalles,
                responsable_nombre: sesion.responsable_nombre || null,
                responsable_apellido: sesion.responsable_apellido || null,
                responsable_cargo: sesion.responsable_cargo || null,
                responsable_celular: sesion.responsable_celular || null,
                chofer_nombre: sesion.chofer_nombre || null,
                fecha_validacion_chofer: sesion.fecha_validacion_chofer || null
            }
        });
    } catch (err) {
        console.error('[TRATAMIENTOS] Error al validar sesión frontend:', err);
        res.status(500).json({ success: false, error: 'Falla al validar el Hash en el servidor.' });
    }
}

async function obtenerRetiroPublico(req, res) {
    try {
        if (!verificarRateLimitPublico(req, 90)) {
            return res.status(429).json({ success: false, error: 'Demasiadas consultas seguidas. Aguardá unos segundos.' });
        }
        const { hash } = req.params;
        if (!esHashCheckinValido(hash)) {
            return res.status(404).json({ success: false, error: 'El enlace de retiro no es válido.' });
        }

        const sesion = await TratamientosModel.obtenerInfoSesion(hash);
        if (!sesion) {
            return res.status(404).json({ success: false, error: 'Este aviso de retiro no existe o expiró.' });
        }

        const editable = ['PENDIENTE_CLIENTE', 'PENDIENTE_VALIDACION'].includes(sesion.estado_logistico);
        const clienteNombreVisible = sesion.cliente_nombre_comercial
            || [sesion.nombre, sesion.apellido].filter(Boolean).join(' ').trim()
            || 'Cliente LAMDA';
        const evidencias = editable
            ? await listarEvidencias(pool, { idOrden: sesion.id, codigoQrHash: hash })
            : [];
        const contactosConocidos = editable
            ? await obtenerContactosConocidosClientePublico(pool, sesion.id_cliente)
            : [];

        const canonSavedCel = sesion.responsable_celular ? normalizarTelefonoArgentinoCanon(sesion.responsable_celular) : '';
        const savedRef = (canonSavedCel && sesion.id_cliente)
            ? generarContactoRef(sesion.id_cliente, canonSavedCel.slice(-10))
            : '';
        const matchedKnown = savedRef ? contactosConocidos.find(c => c.contacto_ref === savedRef) : null;

        return res.json({
            success: true,
            data: {
                id_orden: sesion.id,
                estado_logistico: sesion.estado_logistico,
                editable,
                cliente_nombre: clienteNombreVisible,
                responsable_nombre: sesion.responsable_nombre || '',
                responsable_apellido: sesion.responsable_apellido || '',
                responsable_cargo: sesion.responsable_cargo || '',
                responsable_celular: matchedKnown ? '' : (sesion.responsable_celular || ''),
                responsable_contacto_ref: matchedKnown ? matchedKnown.contacto_ref : '',
                responsable_celular_mascara: matchedKnown
                    ? matchedKnown.celular_mascara
                    : (canonSavedCel ? `••• ${canonSavedCel.slice(-4)}` : ''),
                contactos_conocidos: contactosConocidos,
                detalles: sesion.detalles || null,
                evidencias,
                whatsapp_empresa: String(process.env.LAMDA_WHATSAPP_CONTACTO || '5492216615746').replace(/\D/g, ''),
                rotulo_pdf_url: `/api/public/retiro/${encodeURIComponent(hash)}/rotulo-pdf`
            }
        });
    } catch (err) {
        console.error('[RETIRO-PUBLICO] Error obtenerRetiroPublico:', err);
        return res.status(500).json({ success: false, error: 'No se pudo cargar el aviso de retiro.' });
    }
}

async function buscarArticuloPublicoRetiro(req, res) {
    try {
        if (!verificarRateLimitPublico(req, 120)) {
            return res.status(429).json({ success: false, found: false, error: 'Demasiadas consultas seguidas.' });
        }
        const { hash } = req.params;
        if (!esHashCheckinValido(hash)) {
            return res.status(404).json({ success: false, found: false });
        }
        const existe = await pool.query('SELECT id FROM public.ordenes_tratamiento WHERE codigo_qr_hash = $1 LIMIT 1', [hash]);
        if (existe.rowCount === 0) {
            return res.status(404).json({ success: false, found: false });
        }

        const codigo = String(req.query.codigo || '').trim();
        const match = await buscarArticuloPorCodigoCanonico(pool, codigo);
        if (!match.found) {
            return res.json({ success: true, found: false, codigo_buscado: codigo });
        }
        return res.json({
            success: true,
            found: true,
            articulo_numero: match.articulo_numero,
            descripcion: match.descripcion,
            codigo_barras: match.codigo_barras,
            origen: match.origen
        });
    } catch (err) {
        console.error('[RETIRO-PUBLICO] Error buscarArticuloPublicoRetiro:', err);
        return res.status(500).json({ success: false, found: false });
    }
}

async function obtenerQrPublicoRetiro(req, res) {
    try {
        if (!verificarRateLimitPublico(req, 90)) {
            return res.status(429).json({ success: false, error: 'Demasiadas consultas seguidas.' });
        }
        const { hash } = req.params;
        if (!esHashCheckinValido(hash)) {
            return res.status(404).json({ success: false, error: 'Enlace inválido.' });
        }
        const existe = await pool.query('SELECT id FROM public.ordenes_tratamiento WHERE codigo_qr_hash = $1 LIMIT 1', [hash]);
        if (existe.rowCount === 0) {
            return res.status(404).json({ success: false, error: 'Retiro no encontrado.' });
        }

        const urlPublica = construirUrlPublicaCheckinRetiro(hash, req);
        const qrDataUrl = await QRCode.toDataURL(urlPublica, {
            margin: 2,
            width: 280,
            color: { dark: '#0f172a', light: '#ffffff' }
        });
        return res.json({
            success: true,
            id_orden: existe.rows[0].id,
            url_publica: urlPublica,
            qr_data_url: qrDataUrl
        });
    } catch (err) {
        console.error('[RETIRO-PUBLICO] Error obtenerQrPublicoRetiro:', err);
        return res.status(500).json({ success: false, error: 'No se pudo generar el código QR.' });
    }
}

async function buscarCatalogoPublicoRetiro(req, res) {
    try {
        if (!verificarRateLimitPublico(req, 120)) {
            return res.status(429).json({ success: false, error: 'Demasiadas búsquedas seguidas.' });
        }
        const { hash } = req.params;
        if (!esHashCheckinValido(hash)) {
            return res.status(404).json({ success: false, items: [] });
        }
        const existe = await pool.query('SELECT id FROM public.ordenes_tratamiento WHERE codigo_qr_hash = $1 LIMIT 1', [hash]);
        if (existe.rowCount === 0) {
            return res.status(404).json({ success: false, items: [] });
        }

        const q = String(req.query.q || '').trim();
        const terms = q.toLowerCase().split(/\s+/).filter(Boolean).slice(0, 5);
        const conds = [];
        const params = [];
        terms.forEach((t, i) => {
            params.push(`%${t}%`);
            const p = `$${i + 1}`;
            conds.push(`(LOWER(COALESCE(descripcion_generada, descripcion, '')) LIKE ${p} OR LOWER(articulo_id) LIKE ${p})`);
        });
        const whereSql = conds.length > 0 ? `WHERE ${conds.join(' AND ')}` : '';

        const resArts = await pool.query(
            `SELECT articulo_id, COALESCE(NULLIF(TRIM(descripcion_generada), ''), descripcion) AS nombre
             FROM public.bunker_articulos
             ${whereSql}
             ORDER BY COALESCE(NULLIF(TRIM(descripcion_generada), ''), descripcion) ASC
             LIMIT 40`,
            params
        );

        const seen = new Set();
        const items = [];
        for (const r of resArts.rows) {
            const limpia = limpiarDescripcionCatalogo(r.nombre) || String(r.nombre || '').trim();
            if (!limpia) continue;
            const key = limpia.toLowerCase();
            if (seen.has(key)) continue;
            seen.add(key);
            items.push({
                codigo: r.articulo_id,
                nombre: limpia,
                nombre_completo: r.nombre
            });
            if (items.length >= 15) break;
        }

        return res.json({ success: true, items });
    } catch (err) {
        console.error('[RETIRO-PUBLICO] Error buscarCatalogoPublicoRetiro:', err);
        return res.status(500).json({ success: false, items: [] });
    }
}

async function confirmarRetiroPublico(req, res) {
    try {
        if (!verificarRateLimitPublico(req, 40)) {
            return res.status(429).json({ success: false, error: 'Demasiados intentos seguidos. Esperá unos segundos.' });
        }
        const { hash } = req.params;
        if (!esHashCheckinValido(hash)) {
            return res.status(404).json({ success: false, error: 'El enlace no es válido.' });
        }

        const body = req.body || {};
        const respNombre = String(body.responsable_nombre || '').trim();
        const respApellido = String(body.responsable_apellido || '').trim();
        const respCargo = String(body.responsable_cargo || '').trim();
        let respCel = String(body.responsable_celular || '').trim();
        const contactoRef = String(body.contacto_ref || '').trim();
        const desc = String(body.descripcion_externa || '').trim();
        const motivo = String(body.motivo || '').trim();
        const tipoBulto = String(body.tipo_bulto || 'Bolsa').trim() || 'Bolsa';
        const kilos = parseFloat(String(body.kilos ?? '').replace(',', '.'));
        const bultos = parseInt(body.bultos, 10);

        if (!respNombre) {
            return res.status(400).json({ success: false, error: 'Ingresá el nombre de quien prepara la devolución.' });
        }
        if (!respApellido || respApellido.length < 2) {
            return res.status(400).json({ success: false, error: 'Ingresá el apellido de quien prepara la devolución.' });
        }
        if (!respCargo) {
            return res.status(400).json({ success: false, error: 'Indicá el cargo o rol dentro de la empresa.' });
        }
        if ((!respCel || respCel.includes('•')) && contactoRef) {
            const ordCliRes = await pool.query('SELECT id_cliente FROM public.ordenes_tratamiento WHERE codigo_qr_hash = $1 LIMIT 1', [hash]);
            const idCliOrd = ordCliRes.rows[0]?.id_cliente;
            if (idCliOrd) {
                const resolved = await resolverContactoPorRef(pool, idCliOrd, contactoRef);
                if (resolved?.numero) {
                    respCel = resolved.numero;
                }
            }
        }
        if (!normalizarTelefonoArgentinoCanon(respCel)) {
            return res.status(400).json({ success: false, error: 'Ingresá un número de celular / WhatsApp válido (con código de área).' });
        }
        if (!desc) {
            return res.status(400).json({ success: false, error: 'Indicá qué producto se va a retirar.' });
        }
        if (!motivo) {
            return res.status(400).json({ success: false, error: 'Indicá el motivo de la devolución o retiro.' });
        }
        if (isNaN(bultos) || bultos < 1) {
            return res.status(400).json({ success: false, error: 'La cantidad de envases físicos debe ser al menos 1.' });
        }
        if (isNaN(kilos) || kilos <= 0) {
            return res.status(400).json({ success: false, error: 'Indicá los kilos totales aproximados (mayor a 0).' });
        }

        const valEtiq = validarDatosEtiqueta(body);
        if (!valEtiq.ok) {
            return res.status(400).json({ success: false, error: valEtiq.error });
        }

        const resSave = await TratamientosModel.guardarCheckinPublico(hash, {
            articulo_numero: valEtiq.codigo_articulo_informado || null,
            descripcion_externa: desc,
            kilos,
            bultos,
            tipo_bulto: tipoBulto,
            motivo,
            responsable_nombre: respNombre,
            responsable_apellido: respApellido,
            responsable_cargo: respCargo,
            responsable_celular: normalizarTelefonoArgentinoCanon(respCel) || respCel,
            codigo_articulo_informado: valEtiq.codigo_articulo_informado,
            numero_lote_informado: valEtiq.numero_lote_informado,
            sin_datos_etiqueta: valEtiq.sin_datos_etiqueta,
            motivo_sin_etiqueta: valEtiq.motivo_sin_etiqueta
        }, { soloPrimeraVez: false });

        dispararSyncRetirosBackground();

        return res.status(200).json({
            success: true,
            message: '¡Pre-retiro registrado! El equipo de logística y el chofer ya recibieron los datos.',
            data: resSave
        });
    } catch (err) {
        console.error('[RETIRO-PUBLICO] Error confirmarRetiroPublico:', err);
        const status = /inv[aá]lido|inexistente|retirada|procesada/i.test(err.message) ? 409 : 500;
        return res.status(status).json({ success: false, error: err.message });
    }
}

async function procesarPreCheckin(req, res) {
    try {
        const { hash } = req.params;
        const {
            articulo_numero,
            descripcion_externa,
            kilos,
            bultos,
            tipo_bulto,
            motivo,
            responsable_nombre,
            responsable_apellido,
            responsable_cargo,
            responsable_celular
        } = req.body;

        if (!hash) return res.status(400).json({ success: false, error: 'Proporción de Hash inválida o faltante' });
        if (!kilos || !bultos || !motivo) {
            return res.status(400).json({ success: false, error: 'Faltan campos obligatorios en el formulario: kilos, bultos y/o motivo' });
        }
        if (!articulo_numero && !descripcion_externa) {
            return res.status(400).json({ success: false, error: 'Exigencia de Trazabilidad: Debe proveer id de articulo interno o una descripción de producto de terceros' });
        }

        const valEtiq = validarDatosEtiqueta(req.body);
        const payload = {
            articulo_numero: articulo_numero ? String(articulo_numero).trim() : (valEtiq.codigo_articulo_informado || null),
            descripcion_externa: descripcion_externa ? String(descripcion_externa).trim() : null,
            kilos: parseFloat(String(kilos).replace(',', '.')),
            bultos: parseInt(bultos, 10),
            tipo_bulto: String(tipo_bulto || 'Bolsa').trim() || 'Bolsa',
            motivo: String(motivo).trim(),
            responsable_nombre: responsable_nombre || null,
            responsable_apellido: responsable_apellido || null,
            responsable_cargo: responsable_cargo || null,
            responsable_celular: responsable_celular || null,
            codigo_articulo_informado: valEtiq.ok ? valEtiq.codigo_articulo_informado : null,
            numero_lote_informado: valEtiq.ok ? valEtiq.numero_lote_informado : null,
            sin_datos_etiqueta: valEtiq.ok ? valEtiq.sin_datos_etiqueta : false,
            motivo_sin_etiqueta: valEtiq.ok ? valEtiq.motivo_sin_etiqueta : null
        };

        if (isNaN(payload.kilos) || isNaN(payload.bultos)) {
            return res.status(400).json({ success: false, error: 'Los valores de Kilos y Bultos deben ser matemáticamente operables' });
        }

        await TratamientosModel.recibirDatosCliente(hash, payload);
        dispararSyncRetirosBackground();

        res.status(200).json({
            success: true,
            message: 'Información registrada y auditada correctamente. Aguarde la validación física del chofer presente.'
        });
    } catch (error) {
        console.error('[TRATAMIENTOS] Excepción en Pre-Checkin Frontal:', error);
        if (error.message.includes('QR Inválido') || error.message.includes('completada')) {
            return res.status(400).json({ success: false, error: error.message });
        }
        res.status(500).json({ success: false, error: 'Falla al procesar y persistir los datos de tratamiento', message: error.message });
    }
}

/**
 * 4. Completar o Editar Check-in desde la App Móvil del Chofer o Dashboard PC
 */
async function checkInChofer(req, res) {
    try {
        const { hash } = req.params;
        const formData = req.body || {};

        if (!hash) {
            return res.status(400).json({ success: false, error: 'Faltan parámetros' });
        }

        if (!formData.responsable_nombre || String(formData.responsable_nombre).trim() === '') {
            return res.status(400).json({ success: false, error: 'El Nombre del Responsable es obligatorio para la trazabilidad.' });
        }
        const kilosVal = parseFloat(String(formData.kilos ?? '').replace(',', '.'));
        const bultosVal = parseInt(formData.bultos, 10);
        if (isNaN(kilosVal) || kilosVal <= 0) return res.status(400).json({ success: false, error: 'Kilos inválidos' });
        if (isNaN(bultosVal) || bultosVal < 1) return res.status(400).json({ success: false, error: 'Envases/bultos inválidos' });
        if (!formData.descripcion_externa || !String(formData.descripcion_externa).trim()) {
            return res.status(400).json({ success: false, error: 'Descripción obligatoria' });
        }
        if (!formData.motivo || !String(formData.motivo).trim()) {
            return res.status(400).json({ success: false, error: 'Motivo obligatorio' });
        }

        const valEtiq = validarDatosEtiqueta(formData);
        if (!valEtiq.ok) {
            return res.status(400).json({ success: false, error: valEtiq.error });
        }

        const marcarRetiradoAhora = formData.marcar_retirado_ahora === true || formData.marcar_retirado_ahora === 'true';
        const localData = await TratamientosModel.guardarCheckinChofer(hash, {
            ...formData,
            kilos: kilosVal,
            bultos: bultosVal,
            tipo_bulto: String(formData.tipo_bulto || 'Bolsa').trim() || 'Bolsa',
            responsable_nombre: String(formData.responsable_nombre).trim(),
            responsable_apellido: String(formData.responsable_apellido || '').trim() || null,
            responsable_cargo: String(formData.responsable_cargo || '').trim() || null,
            responsable_celular: String(formData.responsable_celular || '').trim() || null,
            codigo_articulo_informado: valEtiq.codigo_articulo_informado,
            numero_lote_informado: valEtiq.numero_lote_informado,
            sin_datos_etiqueta: valEtiq.sin_datos_etiqueta,
            motivo_sin_etiqueta: valEtiq.motivo_sin_etiqueta,
            marcar_retirado_ahora: marcarRetiradoAhora
        });

        dispararSyncRetirosBackground();

        let resultadoWa = { enviado: false, destinatarios: [], errores: [] };
        const debeNotificar = formData.notificar !== false && formData.notificar !== 'false';
        if (marcarRetiradoAhora && debeNotificar && localData?.id_orden) {
            resultadoWa = await enviarAvisoWhatsAppRetiroTratamiento(pool, localData.id_orden);
        }

        res.status(200).json({
            success: true,
            message: localData.estado_logistico === 'EN_CAMINO' ? 'Retiro relevado y subido al camión' : 'Carga contingente registrada',
            data: localData,
            whatsapp_enviado: resultadoWa.enviado,
            destinatarios: resultadoWa.destinatarios,
            whatsapp_errores: resultadoWa.errores
        });
    } catch (err) {
        console.error('[TRATAMIENTOS] Error en checkInChofer:', err);
        res.status(500).json({ success: false, error: err.message || 'Error registrando contingencia' });
    }
}

async function asignarDomicilio(req, res) {
    try {
        const { id } = req.params;
        const { id_domicilio_entrega } = req.body;

        if (!id_domicilio_entrega) {
            return res.status(400).json({
                success: false,
                error: 'El campo id_domicilio_entrega es requerido'
            });
        }

        const domicilioCheck = await pool.query(
            'SELECT id FROM clientes_domicilios WHERE id = $1 AND activo = true',
            [id_domicilio_entrega]
        );

        if (domicilioCheck.rows.length === 0) {
            return res.status(404).json({
                success: false,
                error: 'Domicilio no encontrado'
            });
        }

        const result = await TratamientosModel.asignarDomicilio(id, id_domicilio_entrega);
        if (!result) {
            return res.status(404).json({
                success: false,
                error: 'Orden de Tratamiento no encontrada'
            });
        }

        res.json({
            success: true,
            message: 'Domicilio asignado correctamente',
            data: result
        });
    } catch (error) {
        console.error('[TRATAMIENTOS-LOG] Error:', error);
        res.status(500).json({
            success: false,
            error: error.message
        });
    }
}

async function revertirEnvio(req, res) {
    const client = await pool.connect();
    try {
        const { id } = req.params;
        if (!id || isNaN(id)) {
            return res.status(400).json({ success: false, error: 'ID de orden de tratamiento inválido o no provisto' });
        }

        await client.query('BEGIN');

        const checkRes = await client.query(
            `SELECT id, estado_logistico, estado_tratamiento FROM public.ordenes_tratamiento WHERE id = $1 FOR UPDATE`,
            [id]
        );
        if (checkRes.rows.length === 0) {
            throw new Error(`La Orden de Tratamiento #${id} no existe.`);
        }

        const movRes = await client.query(
            `SELECT id, observaciones FROM public.mantenimiento_movimientos WHERE id_orden_tratamiento = $1 AND tipo_movimiento = 'RETORNO_TRATAMIENTO' AND estado = 'FINALIZADO' ORDER BY id DESC LIMIT 1 FOR UPDATE`,
            [id]
        );
        if (movRes.rows.length === 0) {
            throw new Error(`No se encontró un movimiento de retorno finalizado para la Orden de Tratamiento #${id}.`);
        }

        const mov = movRes.rows[0];
        const cleanObs = mov.observaciones.replace(' -> [Devuelto a Logística]', '');
        await client.query(
            `UPDATE public.mantenimiento_movimientos SET estado = 'PENDIENTE', observaciones = $1 WHERE id = $2`,
            [cleanObs, mov.id]
        );

        await client.query(
            `UPDATE public.ordenes_tratamiento SET estado_logistico = 'INGRESADO_LOCAL', estado_tratamiento = 'RETIRO_PENDIENTE', id_ruta = NULL, orden_entrega = 999 WHERE id = $1`,
            [id]
        );

        await client.query('COMMIT');
        res.json({
            success: true,
            message: `El envío de la orden RT-${id} ha sido revertido con éxito, retornando al almacén de mantenimiento.`
        });
    } catch (error) {
        await client.query('ROLLBACK');
        console.error('[TRATAMIENTOS-LOG] Error en revertirEnvio:', error);
        res.status(500).json({
            success: false,
            error: error.message || 'Error interno al revertir el envío'
        });
    } finally {
        client.release();
    }
}

async function listarEvidenciasPublico(req, res) {
    try {
        const { hash } = req.params;
        if (!esHashCheckinValido(hash)) {
            return res.status(404).json({ success: false, error: 'Enlace inválido.' });
        }
        const ordRes = await pool.query(
            'SELECT id, estado_logistico FROM public.ordenes_tratamiento WHERE codigo_qr_hash = $1 LIMIT 1',
            [hash]
        );
        if (ordRes.rowCount > 0) {
            const ord = ordRes.rows[0];
            if (!['PENDIENTE_CLIENTE', 'PENDIENTE_VALIDACION'].includes(ord.estado_logistico)) {
                return res.status(403).json({ success: false, error: 'El retiro ya fue procesado; la evidencia quedó bajo resguardo interno.' });
            }
            const items = await listarEvidencias(pool, { idOrden: ord.id, codigoQrHash: hash });
            return res.json({ success: true, items });
        }
        const items = await listarEvidencias(pool, { idOrden: null, codigoQrHash: hash });
        return res.json({ success: true, items });
    } catch (err) {
        console.error('[EVIDENCIA-PUBLICA] Error listando:', err);
        return res.status(500).json({ success: false, error: 'No se pudieron listar las evidencias.' });
    }
}

async function subirEvidenciaPublico(req, res) {
    try {
        if (!verificarRateLimitPublico(req, 40)) {
            if (req.file?.path && fs.existsSync(req.file.path)) fs.promises.unlink(req.file.path).catch(() => {});
            return res.status(429).json({ success: false, error: 'Demasiadas subidas seguidas. Aguardá unos segundos.' });
        }
        const { hash } = req.params;
        if (!esHashCheckinValido(hash)) {
            if (req.file?.path && fs.existsSync(req.file.path)) fs.promises.unlink(req.file.path).catch(() => {});
            return res.status(404).json({ success: false, error: 'Enlace inválido.' });
        }

        const ordRes = await pool.query(
            `SELECT o.id, o.estado_logistico, d.articulo_numero_sugerido, d.codigo_articulo_informado, d.numero_lote_informado, d.motivo
             FROM public.ordenes_tratamiento o
             LEFT JOIN public.ordenes_tratamiento_detalles d ON d.id_orden_tratamiento = o.id
             WHERE o.codigo_qr_hash = $1
             ORDER BY d.id DESC
             LIMIT 1`,
            [hash]
        );
        if (ordRes.rowCount === 0) {
            if (req.file?.path && fs.existsSync(req.file.path)) fs.promises.unlink(req.file.path).catch(() => {});
            return res.status(404).json({ success: false, error: 'Aviso de retiro no encontrado.' });
        }
        const ord = ordRes.rows[0];
        if (!['PENDIENTE_CLIENTE', 'PENDIENTE_VALIDACION'].includes(ord.estado_logistico)) {
            if (req.file?.path && fs.existsSync(req.file.path)) fs.promises.unlink(req.file.path).catch(() => {});
            return res.status(403).json({ success: false, error: 'No se puede agregar evidencia pública porque el retiro ya fue procesado.' });
        }

        const evidencia = await despacharEvidenciaSegunTipo({
            db: pool,
            idOrden: ord.id,
            codigoQrHash: hash,
            idMantenimientoMovimiento: null,
            categoria: req.body?.categoria || 'defecto',
            origenCarga: req.body?.origen_carga || 'CHECKIN_PUBLICO',
            file: req.file,
            articuloNumero: req.body?.articulo_numero || ord.articulo_numero_sugerido || ord.codigo_articulo_informado || null,
            numeroLote: req.body?.numero_lote || ord.numero_lote_informado || null,
            motivoTecnico: req.body?.motivo_tecnico || ord.motivo || null
        });

        return res.status(201).json({ success: true, evidencia });
    } catch (err) {
        console.error('[EVIDENCIA-PUBLICA] Error subiendo:', err.message);
        return res.status(err.statusCode || 500).json({ success: false, error: err.message });
    }
}

async function verificarAccesoEvidenciaPublica(hash, uid) {
    if (!esHashCheckinValido(hash)) return { ok: false, status: 404, error: 'Enlace inválido.' };
    const ev = await obtenerEvidenciaPorUid(pool, uid);
    if (!ev || String(ev.codigo_qr_hash) !== String(hash)) {
        return { ok: false, status: 404, error: 'Evidencia no encontrada.' };
    }
    const ordRes = await pool.query(
        'SELECT id, estado_logistico FROM public.ordenes_tratamiento WHERE codigo_qr_hash = $1 LIMIT 1',
        [hash]
    );
    if (ordRes.rowCount > 0 && !['PENDIENTE_CLIENTE', 'PENDIENTE_VALIDACION'].includes(ordRes.rows[0].estado_logistico)) {
        return { ok: false, status: 403, error: 'Acceso público restringido luego de retirado o ingresado.' };
    }
    if (ordRes.rowCount === 0 && ev.id_orden_tratamiento !== null) {
        return { ok: false, status: 403, error: 'Acceso denegado.' };
    }
    return { ok: true, evidencia: ev };
}

async function verArchivoEvidenciaPublico(req, res) {
    try {
        const chk = await verificarAccesoEvidenciaPublica(req.params.hash, req.params.uid);
        if (!chk.ok) return res.status(chk.status).json({ success: false, error: chk.error });
        const abs = resolverRutaAbsolutaSegura(chk.evidencia.ruta_relativa);
        return servirArchivoConRange(req, res, abs, chk.evidencia.mime_type || 'application/octet-stream');
    } catch (err) {
        return res.status(err.statusCode || 500).json({ success: false, error: err.message });
    }
}

async function verPosterEvidenciaPublico(req, res) {
    try {
        const chk = await verificarAccesoEvidenciaPublica(req.params.hash, req.params.uid);
        if (!chk.ok) return res.status(chk.status).json({ success: false, error: chk.error });
        if (!chk.evidencia.poster_ruta_relativa) {
            return res.status(404).json({ success: false, error: 'La evidencia no posee poster.' });
        }
        const abs = resolverRutaAbsolutaSegura(chk.evidencia.poster_ruta_relativa);
        return servirArchivoConRange(req, res, abs, 'image/webp');
    } catch (err) {
        return res.status(err.statusCode || 500).json({ success: false, error: err.message });
    }
}

async function eliminarEvidenciaPublico(req, res) {
    try {
        const chk = await verificarAccesoEvidenciaPublica(req.params.hash, req.params.uid);
        if (!chk.ok) return res.status(chk.status).json({ success: false, error: chk.error });
        const del = await eliminarEvidencia(pool, req.params.uid, { codigoQrHashRestringido: req.params.hash });
        return res.json({ success: true, ...del });
    } catch (err) {
        return res.status(err.statusCode || 500).json({ success: false, error: err.message });
    }
}

async function subirEvidenciaB2BStaging(req, res) {
    try {
        await verificarJwtUsuarioSupabase(req.headers.authorization);
        const hash = String(req.body?.codigo_qr_hash || '').trim();
        if (!esHashCheckinValido(hash)) {
            if (req.file?.path && fs.existsSync(req.file.path)) fs.promises.unlink(req.file.path).catch(() => {});
            return res.status(400).json({ success: false, error: 'codigo_qr_hash inválido para adjuntar evidencia B2B.' });
        }

        const ordRes = await pool.query(
            'SELECT id, estado_logistico FROM public.ordenes_tratamiento WHERE codigo_qr_hash = $1 LIMIT 1',
            [hash]
        );
        const ord = ordRes.rows[0] || null;
        if (ord && !['PENDIENTE_CLIENTE', 'PENDIENTE_VALIDACION'].includes(ord.estado_logistico)) {
            if (req.file?.path && fs.existsSync(req.file.path)) fs.promises.unlink(req.file.path).catch(() => {});
            return res.status(409).json({ success: false, error: 'El retiro ya fue despachado y no admite nueva evidencia desde el portal.' });
        }

        const evidencia = await despacharEvidenciaSegunTipo({
            db: pool,
            idOrden: ord ? ord.id : null,
            codigoQrHash: hash,
            idMantenimientoMovimiento: null,
            categoria: req.body?.categoria || 'defecto',
            origenCarga: 'PORTAL_B2B',
            file: req.file,
            articuloNumero: req.body?.articulo_numero || null,
            numeroLote: req.body?.numero_lote || null,
            motivoTecnico: req.body?.motivo_tecnico || null
        });

        return res.status(201).json({ success: true, evidencia });
    } catch (err) {
        if (req.file?.path && fs.existsSync(req.file.path)) fs.promises.unlink(req.file.path).catch(() => {});
        return res.status(err.statusCode || 500).json({ success: false, error: err.message });
    }
}

async function eliminarEvidenciaB2BStaging(req, res) {
    try {
        await verificarJwtUsuarioSupabase(req.headers.authorization);
        const chk = await verificarAccesoEvidenciaPublica(req.params.hash, req.params.uid);
        if (!chk.ok) return res.status(chk.status).json({ success: false, error: chk.error });
        const del = await eliminarEvidencia(pool, req.params.uid, { codigoQrHashRestringido: req.params.hash });
        return res.json({ success: true, ...del });
    } catch (err) {
        return res.status(err.statusCode || 500).json({ success: false, error: err.message });
    }
}

async function anularRetiroB2B(req, res) {
    let client;
    try {
        const b2bUser = await verificarJwtUsuarioSupabase(req.headers.authorization);
        const hash = String(req.body?.codigo_qr_hash || '').trim();
        const idOrdenLocalRaw = parseInt(req.body?.id_orden_local, 10);
        const idOrdenLocal = Number.isInteger(idOrdenLocalRaw) && idOrdenLocalRaw > 0 ? idOrdenLocalRaw : null;

        if (!esHashCheckinValido(hash) && !idOrdenLocal) {
            return res.status(400).json({ success: false, error: 'Se requiere codigo_qr_hash o id_orden_local válido.' });
        }

        client = await pool.connect();
        await client.query('BEGIN');

        const findRes = await client.query(
            `SELECT id, id_cliente, estado_logistico, codigo_qr_hash
             FROM public.ordenes_tratamiento
             WHERE ($1 <> '' AND codigo_qr_hash = $1)
                OR ($2::integer IS NOT NULL AND id = $2)
             ORDER BY (CASE WHEN $1 <> '' AND codigo_qr_hash = $1 THEN 0 ELSE 1 END) ASC
             LIMIT 1
             FOR UPDATE`,
            [hash, idOrdenLocal]
        );

        const existing = findRes.rows[0] || null;
        if (!existing) {
            const evDel = hash ? await eliminarEvidenciasDeOrden(client, { idOrden: null, codigoQrHash: hash }) : { deletedCount: 0 };
            await client.query('COMMIT');
            return res.status(200).json({
                success: true,
                action: 'staging_cleaned',
                evidencias_eliminadas: evDel.deletedCount
            });
        }

        const cliB2b = String(b2bUser?.app_metadata?.cliente_id || b2bUser?.user_metadata?.cliente_id || '').trim();
        if (!b2bUser?.es_lab && cliB2b) {
            const ownRes = await client.query(
                `SELECT 1
                 FROM public.bunker_clientes
                 WHERE (UPPER(BTRIM(codigo_bunker_cliente)) = UPPER($1) OR lomas_soft_id = $1)
                   AND ((lomas_soft_id ~ '^[0-9]+$' AND lomas_soft_id::integer = $2) OR lomas_soft_id = $2::text)
                 LIMIT 1`,
                [cliB2b, existing.id_cliente]
            );
            if (ownRes.rowCount === 0) {
                await client.query('ROLLBACK');
                return res.status(403).json({ success: false, error: 'No autorizado para anular este retiro.' });
            }
        }

        if (!['PENDIENTE_CLIENTE', 'PENDIENTE_VALIDACION'].includes(existing.estado_logistico)) {
            await client.query('ROLLBACK');
            return res.status(409).json({
                success: false,
                error: 'Este retiro ya fue despachado o retirado y no puede anularse.'
            });
        }

        await client.query(
            `UPDATE public.ordenes_tratamiento
             SET estado_logistico = 'CANCELADO',
                 estado_tratamiento = 'ANULADO',
                 id_ruta = NULL
             WHERE id = $1`,
            [existing.id]
        );
        const evDel = await eliminarEvidenciasDeOrden(client, {
            idOrden: existing.id,
            codigoQrHash: existing.codigo_qr_hash || hash
        });

        await client.query('COMMIT');
        return res.status(200).json({
            success: true,
            action: 'cancelled',
            id_orden_local: existing.id,
            evidencias_eliminadas: evDel.deletedCount
        });
    } catch (err) {
        if (client) {
            try { await client.query('ROLLBACK'); } catch (_) {}
        }
        return res.status(err.statusCode || 500).json({ success: false, error: err.message });
    } finally {
        if (client) client.release();
    }
}

async function listarEvidenciasInterno(req, res) {
    try {
        const idOrden = parseInt(req.params.id, 10);
        if (!Number.isInteger(idOrden) || idOrden <= 0) {
            return res.status(400).json({ success: false, error: 'ID de orden inválido.' });
        }
        const ordRes = await pool.query(
            'SELECT id, codigo_qr_hash FROM public.ordenes_tratamiento WHERE id = $1 LIMIT 1',
            [idOrden]
        );
        const hash = ordRes.rows[0]?.codigo_qr_hash || '';
        const items = await listarEvidencias(pool, { idOrden, codigoQrHash: hash });
        return res.json({ success: true, items });
    } catch (err) {
        return res.status(500).json({ success: false, error: err.message });
    }
}

async function subirEvidenciaInterno(req, res) {
    try {
        const idOrden = parseInt(req.params.id, 10);
        if (!Number.isInteger(idOrden) || idOrden <= 0) {
            if (req.file?.path && fs.existsSync(req.file.path)) fs.promises.unlink(req.file.path).catch(() => {});
            return res.status(400).json({ success: false, error: 'ID de orden inválido.' });
        }
        const ordRes = await pool.query(
            `SELECT o.id, o.codigo_qr_hash, d.articulo_numero, d.articulo_numero_sugerido, d.codigo_articulo_informado, d.numero_lote_informado, d.motivo
             FROM public.ordenes_tratamiento o
             LEFT JOIN public.ordenes_tratamiento_detalles d ON d.id_orden_tratamiento = o.id
             WHERE o.id = $1
             ORDER BY d.id DESC
             LIMIT 1`,
            [idOrden]
        );
        if (ordRes.rowCount === 0) {
            if (req.file?.path && fs.existsSync(req.file.path)) fs.promises.unlink(req.file.path).catch(() => {});
            return res.status(404).json({ success: false, error: 'Orden de tratamiento no encontrada.' });
        }
        const ord = ordRes.rows[0];
        const esChofer = Boolean(req.chofer || req.headers['x-chofer-id'] || String(req.headers.authorization || '').startsWith('Bearer '));
        const origenDefault = req.body?.origen_carga || (esChofer ? 'CHOFER' : 'ADMIN');

        const evidencia = await despacharEvidenciaSegunTipo({
            db: pool,
            idOrden: ord.id,
            codigoQrHash: ord.codigo_qr_hash || `ord_${ord.id}`,
            idMantenimientoMovimiento: req.body?.id_mantenimiento_movimiento || null,
            categoria: req.body?.categoria || 'defecto',
            origenCarga: origenDefault,
            file: req.file,
            articuloNumero: ord.articulo_numero || ord.articulo_numero_sugerido || ord.codigo_articulo_informado || null,
            numeroLote: ord.numero_lote_informado || null,
            motivoTecnico: ord.motivo || null
        });

        return res.status(201).json({ success: true, evidencia });
    } catch (err) {
        if (req.file?.path && fs.existsSync(req.file.path)) fs.promises.unlink(req.file.path).catch(() => {});
        return res.status(err.statusCode || 500).json({ success: false, error: err.message });
    }
}

async function actualizarEvidenciaInterno(req, res) {
    try {
        const updated = await actualizarEvidencia(pool, req.params.uid, {
            apto_proveedor: req.body?.apto_proveedor,
            categoria: req.body?.categoria
        });
        return res.json({ success: true, evidencia: updated });
    } catch (err) {
        return res.status(err.statusCode || 500).json({ success: false, error: err.message });
    }
}

async function eliminarEvidenciaInterno(req, res) {
    try {
        const del = await eliminarEvidencia(pool, req.params.uid);
        return res.json({ success: true, ...del });
    } catch (err) {
        return res.status(err.statusCode || 500).json({ success: false, error: err.message });
    }
}

async function verArchivoEvidenciaInterno(req, res) {
    try {
        const ev = await obtenerEvidenciaPorUid(pool, req.params.uid);
        if (!ev) return res.status(404).json({ success: false, error: 'Evidencia no encontrada.' });
        const abs = resolverRutaAbsolutaSegura(ev.ruta_relativa);
        return servirArchivoConRange(req, res, abs, ev.mime_type || 'application/octet-stream');
    } catch (err) {
        return res.status(err.statusCode || 500).json({ success: false, error: err.message });
    }
}

async function verPosterEvidenciaInterno(req, res) {
    try {
        const ev = await obtenerEvidenciaPorUid(pool, req.params.uid);
        if (!ev || !ev.poster_ruta_relativa) return res.status(404).json({ success: false, error: 'Poster no encontrado.' });
        const abs = resolverRutaAbsolutaSegura(ev.poster_ruta_relativa);
        return servirArchivoConRange(req, res, abs, 'image/webp');
    } catch (err) {
        return res.status(err.statusCode || 500).json({ success: false, error: err.message });
    }
}

async function descargarEvidenciaAnonimaInterno(req, res) {
    try {
        const ev = await obtenerEvidenciaPorUid(pool, req.params.uid);
        if (!ev) return res.status(404).json({ success: false, error: 'Evidencia no encontrada.' });
        return await enviarDescargaAnonimaProveedor(req, res, ev);
    } catch (err) {
        return res.status(err.statusCode || 500).json({ success: false, error: err.message });
    }
}

module.exports = {
    middlewareUploadEvidencia,
    generarQR,
    buscarClientes,
    generarQRChofer,
    obtenerInfoEnvio,
    enviarLinkCheckinOmnicanal,
    obtenerSesion,
    obtenerRetiroPublico,
    buscarCatalogoPublicoRetiro,
    buscarArticuloPublicoRetiro,
    obtenerQrPublicoRetiro,
    confirmarRetiroPublico,
    procesarPreCheckin,
    checkInChofer,
    asignarDomicilio,
    revertirEnvio,
    listarEvidenciasPublico,
    subirEvidenciaPublico,
    verArchivoEvidenciaPublico,
    verPosterEvidenciaPublico,
    eliminarEvidenciaPublico,
    subirEvidenciaB2BStaging,
    eliminarEvidenciaB2BStaging,
    anularRetiroB2B,
    listarEvidenciasInterno,
    subirEvidenciaInterno,
    actualizarEvidenciaInterno,
    eliminarEvidenciaInterno,
    verArchivoEvidenciaInterno,
    verPosterEvidenciaInterno,
    descargarEvidenciaAnonimaInterno
};
