'use strict';

/**
 * Controlador Interno (Torre de Control LAMDA) para Pool Mayorista B2B.
 * Protegido 100% por lamdaCloudAuthGuard.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const multer = require('multer');
const QRCode = require('qrcode');

const { pool } = require('../config/database');
const { consultarPadron } = require('../services/arcaService');
const { guardarArchivoPool } = require('../services/poolMediaStorageService');
const { crearTokenAcceso, revocarTokenAcceso, esModoLaboratorioPool } = require('../services/poolAuthService');
const { imprimirRotulosCajasZebra, generarPdfRotulosOrden } = require('../services/poolZebraRotulosService');
const PoolSvc = require('../services/poolMayoristaService');

const uploadTempDisk = multer({
    storage: multer.diskStorage({
        destination: (_req, _file, cb) => cb(null, os.tmpdir()),
        filename: (_req, file, cb) => {
            const ext = path.extname(String(file.originalname || '')).replace(/[^a-zA-Z0-9.]/g, '').slice(0, 10) || '.bin';
            cb(null, `lamda_pool_${Date.now()}_${crypto.randomBytes(4).toString('hex')}${ext}`);
        }
    }),
    limits: { fileSize: 10 * 1024 * 1024, files: 1 }
});

const middlewareUploadUnico = uploadTempDisk.single('archivo');

async function limpiarArchivoTemporal(file) {
    if (file && file.path) {
        await fs.promises.unlink(file.path).catch(() => {});
    }
}

function getActorUsuario(req) {
    const u = req.lamdaUser || req.user || {};
    return {
        id: u.id ? Number(u.id) : 1,
        usuario: u.usuario || u.nombre || 'Operador LAMDA'
    };
}

function handleError(res, err, contexto = 'POOL-ADMIN') {
    const status = Number(err.statusCode) || 500;
    if (status >= 500) {
        console.error(`[${context}] ❌`, err);
    }
    return res.status(status).json({
        success: false,
        ok: false,
        error: err.message || 'Error interno en Pool Mayorista',
        code: err.code || undefined
    });
}

// ---------------------------------------------------------------------------
// Maestros: Productores, Transportistas, ARCA A5, Clientes Búnker
// ---------------------------------------------------------------------------

exports.listarProductores = async (_req, res) => {
    try {
        const data = await PoolSvc.listarProductores(pool);
        return res.json({ success: true, data });
    } catch (err) {
        return handleError(res, err);
    }
};

exports.crearProductor = async (req, res) => {
    try {
        const data = await PoolSvc.crearProductor(pool, req.body || {});
        return res.status(201).json({ success: true, data });
    } catch (err) {
        return handleError(res, err);
    }
};

exports.listarTransportistas = async (_req, res) => {
    try {
        const data = await PoolSvc.listarTransportistas(pool);
        return res.json({ success: true, data });
    } catch (err) {
        return handleError(res, err);
    }
};

exports.crearTransportista = async (req, res) => {
    try {
        const data = await PoolSvc.crearTransportista(pool, req.body || {});
        return res.status(201).json({ success: true, data });
    } catch (err) {
        return handleError(res, err);
    }
};

exports.lookupArcaCuit = async (req, res) => {
    try {
        const cuit = PoolSvc.limpiarCuit(req.params.cuit);
        if (cuit.length !== 11) {
            return res.status(400).json({ success: false, error: 'CUIT inválido (11 dígitos).' });
        }
        const pad = await consultarPadron(cuit).catch((e) => ({ error: e.message }));
        return res.json({ success: true, cuit, arca: pad });
    } catch (err) {
        return handleError(res, err);
    }
};

exports.listarClientesBunkerResumen = async (req, res) => {
    try {
        const q = String(req.query.q || '').trim();
        const params = [];
        let where = `WHERE UPPER(COALESCE(codigo_bunker_cliente, '')) NOT LIKE 'CB-NODO-%'`;
        if (q) {
            params.push(`%${q}%`);
            where += ` AND (cliente_nombre ILIKE $1 OR razon_social ILIKE $1 OR codigo_bunker_cliente ILIKE $1 OR cuit_cuil ILIKE $1)`;
        }
        const r = await pool.query(
            `SELECT id, codigo_bunker_cliente, cliente_nombre, razon_social, cuit_cuil, condicion_iva,
                    whatsapp_facturas, email_facturas, email_portal
             FROM public.bunker_clientes
             ${where}
             ORDER BY cliente_nombre ASC
             LIMIT 40`,
            params
        );
        return res.json({ success: true, data: r.rows });
    } catch (err) {
        return handleError(res, err);
    }
};

// ---------------------------------------------------------------------------
// Campañas 360° y Snapshot
// ---------------------------------------------------------------------------

exports.listarCampanas = async (_req, res) => {
    try {
        const data = await PoolSvc.listarCampanasAdmin(pool);
        return res.json({ success: true, data });
    } catch (err) {
        return handleError(res, err);
    }
};

exports.crearCampana = async (req, res) => {
    try {
        const data = await PoolSvc.crearCampana(pool, req.body || {}, getActorUsuario(req));
        return res.status(201).json({ success: true, data });
    } catch (err) {
        return handleError(res, err);
    }
};

exports.obtenerCampanaDetalle = async (req, res) => {
    try {
        const data = await PoolSvc.obtenerCampanaDetalle360(pool, req.params.id);
        return res.json({ success: true, data });
    } catch (err) {
        return handleError(res, err);
    }
};

exports.subirFotoCampanaAdmin = [
    middlewareUploadUnico,
    async (req, res) => {
        try {
            const usuario = getActorUsuario(req);
            const campId = Number(req.params.id);
            const cat = String(req.body?.categoria || 'FOTO_LOTE').toUpperCase();
            const arch = await guardarArchivoPool({
                db: pool,
                file: req.file,
                categoria: cat,
                campanaId: campId,
                actorTipo: 'LAMDA_ADMIN',
                actorLabel: usuario.usuario
            });
            await PoolSvc.registrarEventoAuditoria(pool, {
                campanaId: campId,
                actorTipo: 'LAMDA_ADMIN',
                actorId: usuario.id,
                actorNombre: usuario.usuario,
                tipoEvento: 'ARCHIVO_CARGADO_ADMIN',
                entidadAfectada: 'CAMPANA',
                archivoId: arch.id,
                payload: { categoria: cat, archivo_uid: arch.archivo_uid }
            });
            return res.status(201).json({ success: true, data: arch });
        } catch (err) {
            return handleError(res, err);
        } finally {
            await limpiarArchivoTemporal(req.file);
        }
    }
];

exports.editarFichaAsistida = async (req, res) => {
    try {
        const campId = Number(req.params.id);
        const usuario = getActorUsuario(req);
        const cRes = await pool.query(`SELECT * FROM public.pool_campanas WHERE id = $1 LIMIT 1`, [campId]);
        if (cRes.rowCount === 0) return res.status(404).json({ success: false, error: 'Campaña no encontrada.' });
        const c = cRes.rows[0];
        if (c.snapshot_congelado_at) {
            return res.status(409).json({ success: false, error: 'Snapshot congelado: ya no se pueden editar especificaciones técnicas.' });
        }
        const b = req.body || {};
        const upd = await pool.query(
            `UPDATE public.pool_campanas
             SET titulo_comercial = COALESCE(NULLIF($2,''), titulo_comercial),
                 producto_nombre = COALESCE(NULLIF($3,''), producto_nombre),
                 calibre_categoria = COALESCE($4, calibre_categoria),
                 cosecha = COALESCE($5, cosecha),
                 tipo_envase = COALESCE(NULLIF($6,''), tipo_envase),
                 peso_neto_caja_kg = COALESCE($7, peso_neto_caja_kg),
                 condiciones_estiba = COALESCE($8, condiciones_estiba),
                 notas_tecnicas = COALESCE($9, notas_tecnicas),
                 precio_productor_neto_caja = COALESCE($10, precio_productor_neto_caja),
                 alicuota_iva_producto = COALESCE($11, alicuota_iva_producto),
                 updated_at = NOW()
             WHERE id = $1 RETURNING *`,
            [
                campId,
                b.titulo_comercial ?? '',
                b.producto_nombre ?? '',
                b.calibre_categoria !== undefined ? b.calibre_categoria : null,
                b.cosecha !== undefined ? b.cosecha : null,
                b.tipo_envase ?? '',
                b.peso_neto_caja_kg ? Number(b.peso_neto_caja_kg) : null,
                b.condiciones_estiba !== undefined ? b.condiciones_estiba : null,
                b.notas_tecnicas !== undefined ? b.notas_tecnicas : null,
                b.precio_productor_neto_caja !== undefined && b.precio_productor_neto_caja !== '' ? Number(b.precio_productor_neto_caja) : null,
                b.alicuota_iva_producto !== undefined ? Number(b.alicuota_iva_producto) : null
            ]
        );
        await PoolSvc.registrarEventoAuditoria(pool, {
            campanaId: campId,
            actorTipo: 'LAMDA_ADMIN',
            actorId: usuario.id,
            actorNombre: usuario.usuario,
            tipoEvento: 'FICHA_ASISTIDA_ACTUALIZADA',
            entidadAfectada: 'CAMPANA',
            payload: b
        });
        return res.json({ success: true, data: upd.rows[0] });
    } catch (err) {
        return handleError(res, err);
    }
};

// ---------------------------------------------------------------------------
// Tokens y Despacho Omnicanal (Cero wa.me / mailto:)
// ---------------------------------------------------------------------------

exports.generarTokenActor = async (req, res) => {
    try {
        const usuario = getActorUsuario(req);
        const campId = Number(req.params.id);
        const cRes = await pool.query(`SELECT id, slug, codigo FROM public.pool_campanas WHERE id = $1`, [campId]);
        if (cRes.rowCount === 0) return res.status(404).json({ success: false, error: 'Campaña no encontrada.' });
        const camp = cRes.rows[0];
        const b = req.body || {};
        const tokenInfo = await crearTokenAcceso(pool, {
            rol: b.rol,
            campanaId: camp.id,
            cotizacionId: b.cotizacion_id || null,
            ordenId: b.orden_id || null,
            prospectoId: b.prospecto_id || null,
            slug: camp.slug,
            destinatarioLabel: b.destinatario_label || '',
            destinatarioContacto: b.destinatario_contacto || '',
            permisos: b.permisos || [],
            expiresDays: b.expires_days || 45,
            createdByUsuarioId: usuario.id
        });
        await PoolSvc.registrarEventoAuditoria(pool, {
            campanaId: camp.id,
            actorTipo: 'LAMDA_ADMIN',
            actorId: usuario.id,
            actorNombre: usuario.usuario,
            tipoEvento: 'TOKEN_ACCESO_GENERADO',
            entidadAfectada: 'TOKEN',
            payload: { rol: tokenInfo.rol, token_prefix: tokenInfo.token_prefix, destinatario: tokenInfo.destinatario_label }
        });
        return res.status(201).json({ success: true, data: tokenInfo });
    } catch (err) {
        return handleError(res, err);
    }
};

exports.revocarToken = async (req, res) => {
    try {
        const usuario = getActorUsuario(req);
        const row = await revocarTokenAcceso(pool, req.params.tokenId, usuario.id);
        if (row.campana_id) {
            await PoolSvc.registrarEventoAuditoria(pool, {
                campanaId: row.campana_id,
                actorTipo: 'LAMDA_ADMIN',
                actorId: usuario.id,
                actorNombre: usuario.usuario,
                tipoEvento: 'TOKEN_ACCESO_REVOCADO',
                entidadAfectada: 'TOKEN',
                payload: { token_id: row.id, rol: row.rol, prefix: row.token_prefix }
            });
        }
        return res.json({ success: true, data: row });
    } catch (err) {
        return handleError(res, err);
    }
};

exports.despacharOmnicanal = async (req, res) => {
    try {
        const campId = Number(req.params.id);
        const usuario = getActorUsuario(req);
        const {
            canales = {},
            destinatarios_whatsapp = [],
            destinatarios_email = [],
            asunto_email = '',
            mensaje_whatsapp = '',
            mensaje_email = '',
            url_enlace = '',
            adjuntar_qr_wa = false,
            contexto_actor = 'ACTOR'
        } = req.body || {};

        const usarWa = Boolean(canales.whatsapp);
        const usarEmail = Boolean(canales.email);
        if (!usarWa && !usarEmail) {
            return res.status(400).json({ success: false, error: 'Seleccioná WhatsApp y/o Email.' });
        }

        const waList = (Array.isArray(destinatarios_whatsapp) ? destinatarios_whatsapp : String(destinatarios_whatsapp || '').split(','))
            .map(v => String(v || '').trim())
            .filter(v => v.replace(/\D/g, '').length >= 8);
        const emailList = (Array.isArray(destinatarios_email) ? destinatarios_email : String(destinatarios_email || '').split(','))
            .map(v => String(v || '').trim())
            .filter(v => v.includes('@'));

        if (usarWa && waList.length === 0) {
            return res.status(400).json({ success: false, error: 'Ingresá al menos un número de WhatsApp válido.' });
        }
        if (usarEmail && emailList.length === 0) {
            return res.status(400).json({ success: false, error: 'Ingresá al menos un Email válido.' });
        }

        const resultados = { whatsapp: null, email: null };

        if (usarWa) {
            const factBase = String(process.env.FACTURACION_API_URL || `http://127.0.0.1:${process.env.FACTURACION_PORT || 3004}`).replace(/\/+$/, '');
            try {
                let resp;
                if (adjuntar_qr_wa && url_enlace) {
                    const qrDataUrl = await QRCode.toDataURL(url_enlace, { margin: 2, width: 320 });
                    const base64Clean = qrDataUrl.replace(/^data:image\/png;base64,/, '');
                    resp = await fetch(`${factBase}/facturacion/whatsapp/enviar-imagen`, {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({
                            destinatarios: waList.join(','),
                            imagenBase64: base64Clean,
                            caption: mensaje_whatsapp || url_enlace
                        }),
                        signal: AbortSignal.timeout(8000)
                    });
                } else {
                    resp = await fetch(`${factBase}/facturacion/whatsapp/enviar-mensaje`, {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({
                            destinatarios: waList.join(','),
                            mensajeTexto: mensaje_whatsapp || url_enlace
                        }),
                        signal: AbortSignal.timeout(8000)
                    });
                }
                const j = await resp.json().catch(() => ({}));
                resultados.whatsapp = {
                    success: Boolean(resp.ok && j.success),
                    simulated: Boolean(j.simulated || esModoLaboratorioPool()),
                    destinatarios: waList,
                    detalle: j
                };
            } catch (waErr) {
                resultados.whatsapp = { success: false, destinatarios: waList, error: waErr.message };
            }
        }

        if (usarEmail) {
            try {
                const emailService = require('../../facturacion/services/emailService');
                const cuerpoHtml = String(mensaje_email || mensaje_whatsapp || '')
                    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\n/g, '<br>');
                const attachments = [];
                if (url_enlace) {
                    const qrPng = await QRCode.toBuffer(url_enlace, { margin: 2, width: 260 });
                    attachments.push({ filename: 'acceso-pool-lamda.png', content: qrPng, cid: 'pool_qr_inline' });
                }
                const htmlBody = `<div style="font-family:Arial,sans-serif;line-height:1.5;color:#0f172a;">${cuerpoHtml}${url_enlace ? `<p style="margin-top:16px;"><a href="${url_enlace}" style="background:#7c3aed;color:#fff;padding:10px 18px;border-radius:8px;text-decoration:none;font-weight:bold;">Abrir Enlace Directo</a></p><p><img src="cid:pool_qr_inline" alt="QR" style="width:160px;height:160px;"/></p>` : ''}</div>`;
                const eRes = await emailService.enviarEmail({
                    to: emailList.join(', '),
                    subject: asunto_email || 'LAMDA · Pool Mayorista B2B',
                    htmlBody,
                    attachments
                });
                resultados.email = { success: true, destinatarios: emailList, simulated: Boolean(eRes.simulated), messageId: eRes.messageId || null };
            } catch (emErr) {
                resultados.email = { success: false, destinatarios: emailList, error: emErr.message };
            }
        }

        await PoolSvc.registrarEventoAuditoria(pool, {
            campanaId: campId,
            actorTipo: 'LAMDA_ADMIN',
            actorId: usuario.id,
            actorNombre: usuario.usuario,
            tipoEvento: 'COMUNICACION_OMNICANAL_ENVIADA',
            entidadAfectada: 'COMUNICACION',
            payload: { contexto_actor, resultados }
        });

        return res.json({ success: true, resultados });
    } catch (err) {
        return handleError(res, err);
    }
};

// ---------------------------------------------------------------------------
// Fletes, Precio Plano y Ciclo de Vida Campaña
// ---------------------------------------------------------------------------

exports.solicitarCotizacionFlete = async (req, res) => {
    try {
        const b = req.body || {};
        const data = await PoolSvc.solicitarCotizacionFlete(pool, req.params.id, {
            transportistaId: b.transportista_id || null,
            nombreTransporte: b.nombre_transporte || '',
            destinoDireccion: b.destino_direccion || 'Depósito LAMDA La Plata, Buenos Aires',
            notas: b.notas || ''
        }, getActorUsuario(req));
        return res.status(201).json({ success: true, data });
    } catch (err) {
        return handleError(res, err);
    }
};

exports.cargarCotizacionFleteManual = [
    middlewareUploadUnico,
    async (req, res) => {
        try {
            const usuario = getActorUsuario(req);
            const campId = Number(req.params.id);
            let evidenciaId = null;
            if (req.file) {
                const arch = await guardarArchivoPool({
                    db: pool,
                    file: req.file,
                    categoria: 'COTIZACION_FLETE_ADJUNTO',
                    campanaId: campId,
                    actorTipo: 'LAMDA_ADMIN',
                    actorLabel: usuario.usuario
                });
                evidenciaId = arch.id;
            }
            const data = await PoolSvc.cargarCotizacionFleteManualAsistida(pool, campId, req.body || {}, evidenciaId, usuario);
            return res.status(201).json({ success: true, data });
        } catch (err) {
            return handleError(res, err);
        } finally {
            await limpiarArchivoTemporal(req.file);
        }
    }
];

exports.aprobarCotizacionFlete = async (req, res) => {
    try {
        const data = await PoolSvc.aprobarCotizacionFlete(pool, req.params.id, req.params.cotId, getActorUsuario(req));
        return res.json({ success: true, data });
    } catch (err) {
        return handleError(res, err);
    }
};

exports.simularPrecioPlano = async (req, res) => {
    try {
        const b = req.body || {};
        const calc = PoolSvc.calcularPrecioPlano({
            precioProductorNetoCaja: b.precio_productor_neto_caja,
            pesoNetoCajaKg: b.peso_neto_caja_kg,
            alicuotaIvaProducto: b.alicuota_iva_producto,
            fleteTotalNeto: b.flete_total_neto,
            cupoMinimoCajas: b.cupo_minimo_cajas,
            cupoMaximoCajas: b.cupo_maximo_cajas,
            pagadorFlete: b.pagador_flete,
            comisionTipo: b.comision_tipo,
            comisionValor: b.comision_valor
        });
        return res.json({ success: true, data: calc });
    } catch (err) {
        return handleError(res, err);
    }
};

exports.guardarPrecioPlano = async (req, res) => {
    try {
        const data = await PoolSvc.guardarConstructorPrecioPlano(pool, req.params.id, req.body || {}, getActorUsuario(req));
        return res.json({ success: true, data });
    } catch (err) {
        return handleError(res, err);
    }
};

exports.publicarCampana = async (req, res) => {
    try {
        const data = await PoolSvc.publicarYCongelarCampana(pool, req.params.id, getActorUsuario(req));
        return res.json({ success: true, data });
    } catch (err) {
        return handleError(res, err);
    }
};

exports.cerrarRondaACobro = async (req, res) => {
    try {
        const data = await PoolSvc.cerrarRondaACobro(pool, req.params.id, {
            motivoExcepcion: req.body?.motivo_excepcion || ''
        }, getActorUsuario(req));
        return res.json({ success: true, data });
    } catch (err) {
        return handleError(res, err);
    }
};

exports.prorrogarCampana = async (req, res) => {
    try {
        const data = await PoolSvc.prorrogarCampana(pool, req.params.id, {
            nuevaFechaCorte: req.body?.nueva_fecha_corte,
            motivo: req.body?.motivo || ''
        }, getActorUsuario(req));
        return res.json({ success: true, data });
    } catch (err) {
        return handleError(res, err);
    }
};

exports.cancelarCampana = async (req, res) => {
    try {
        const data = await PoolSvc.cancelarCampanaSinCupo(pool, req.params.id, {
            motivo: req.body?.motivo || 'Cancelada desde Torre de Control',
            tipo: req.body?.tipo || 'CANCELADA_SIN_CUPO'
        }, getActorUsuario(req));
        return res.json({ success: true, data });
    } catch (err) {
        return handleError(res, err);
    }
};

// ---------------------------------------------------------------------------
// Órdenes: Liberación Asistida, Recepción, QC Parcial, Zebra, Entrega y Liquidación
// ---------------------------------------------------------------------------

exports.liberarOrdenAsistido = [
    middlewareUploadUnico,
    async (req, res) => {
        try {
            const usuario = getActorUsuario(req);
            const ordenId = Number(req.params.ordenId);
            const ordRes = await pool.query(`SELECT campana_id FROM public.pool_ordenes WHERE id = $1 LIMIT 1`, [ordenId]);
            if (ordRes.rowCount === 0) return res.status(404).json({ success: false, error: 'Orden no encontrada.' });

            let archivoId = null;
            if (req.file) {
                const arch = await guardarArchivoPool({
                    db: pool,
                    file: req.file,
                    categoria: 'LIBERACION_ASISTIDA_ADJUNTO',
                    campanaId: ordRes.rows[0].campana_id,
                    ordenId,
                    actorTipo: 'LAMDA_ADMIN',
                    actorLabel: usuario.usuario
                });
                archivoId = arch.id;
            }

            const data = await PoolSvc.liberarOrdenAsistidoPorLamda(pool, ordenId, {
                motivo: req.body?.motivo || '',
                tipoConfirmacion: req.body?.tipo_confirmacion || 'PAGO_ACREDITADO',
                archivoId
            }, usuario);
            return res.json({ success: true, data });
        } catch (err) {
            return handleError(res, err);
        } finally {
            await limpiarArchivoTemporal(req.file);
        }
    }
];

exports.registrarRecepcion = [
    middlewareUploadUnico,
    async (req, res) => {
        try {
            const usuario = getActorUsuario(req);
            const campId = Number(req.params.id);
            let fotoArchivoId = null;
            if (req.file) {
                const arch = await guardarArchivoPool({
                    db: pool,
                    file: req.file,
                    categoria: 'FOTO_RECEPCION_GALPON',
                    campanaId: campId,
                    actorTipo: 'LAMDA_DEPOSITO',
                    actorLabel: usuario.usuario
                });
                fotoArchivoId = arch.id;
            }
            const data = await PoolSvc.registrarRecepcionDeposito(pool, campId, {
                cajasRecibidas: req.body?.cajas_recibidas,
                montoFleteRealFinal: req.body?.monto_flete_real_final,
                observaciones: req.body?.observaciones || '',
                fotoArchivoId
            }, usuario);
            return res.json({ success: true, data });
        } catch (err) {
            return handleError(res, err);
        } finally {
            await limpiarArchivoTemporal(req.file);
        }
    }
];

exports.registrarQcCajas = async (req, res) => {
    try {
        const cajas = Array.isArray(req.body?.cajas) ? req.body.cajas : [];
        const data = await PoolSvc.registrarQcParcialOrden(pool, req.params.ordenId, cajas, getActorUsuario(req));
        return res.json({ success: true, data });
    } catch (err) {
        return handleError(res, err);
    }
};

exports.rotulosZebraOrden = async (req, res) => {
    try {
        const soloPreview = Boolean(req.body?.solo_preview);
        const cajaIds = Array.isArray(req.body?.caja_ids) ? req.body.caja_ids : null;
        const data = await imprimirRotulosCajasZebra(pool, {
            ordenId: req.params.ordenId,
            cajaIds,
            soloPreview
        });
        return res.json({ success: true, data });
    } catch (err) {
        return handleError(res, err);
    }
};

exports.rotulosPdfOrden = async (req, res) => {
    try {
        const { buffer, filename } = await generarPdfRotulosOrden(pool, req.params.ordenId);
        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader('Content-Disposition', `inline; filename="${filename}"`);
        return res.send(buffer);
    } catch (err) {
        return handleError(res, err);
    }
};

exports.confirmarEntregaMvp = async (req, res) => {
    try {
        const data = await PoolSvc.confirmarEntregaLocalMvp(pool, req.params.ordenId, {
            cajasAEntregar: req.body?.cajas_a_entregar || null,
            receptorNombre: req.body?.receptor_nombre || '',
            receptorDni: req.body?.receptor_dni || '',
            observaciones: req.body?.observaciones || ''
        }, getActorUsuario(req));
        return res.json({ success: true, data });
    } catch (err) {
        return handleError(res, err);
    }
};

exports.obtenerLiquidacion = async (req, res) => {
    try {
        const data = await PoolSvc.calcularYGuardarLiquidacion(pool, req.params.id, {}, getActorUsuario(req));
        return res.json({ success: true, data });
    } catch (err) {
        return handleError(res, err);
    }
};

exports.actualizarLiquidacion = async (req, res) => {
    try {
        const b = req.body || {};
        const data = await PoolSvc.calcularYGuardarLiquidacion(pool, req.params.id, {
            montoFleteRealFinal: b.monto_flete_real_final,
            destinoDiferenciaFlete: b.destino_diferencia_flete || 'PRODUCTOR',
            ajusteDiferenciaFleteLamda: b.ajuste_diferencia_flete_lamda,
            observaciones: b.observaciones || ''
        }, getActorUsuario(req));
        return res.json({ success: true, data });
    } catch (err) {
        return handleError(res, err);
    }
};

exports.listarEventosCampana = async (req, res) => {
    try {
        const campId = Number(req.params.id);
        const actor = String(req.query.actor || '').trim();
        const ordenId = req.query.orden_id ? Number(req.query.orden_id) : null;
        const params = [campId];
        let where = `WHERE e.campana_id = $1`;
        if (actor) {
            params.push(actor);
            where += ` AND e.actor_tipo = $${params.length}`;
        }
        if (ordenId) {
            params.push(ordenId);
            where += ` AND e.orden_id = $${params.length}`;
        }
        const r = await pool.query(
            `SELECT e.*, a.archivo_uid
             FROM public.pool_eventos_auditoria e
             LEFT JOIN public.pool_archivos a ON a.id = e.archivo_id
             ${where}
             ORDER BY e.created_at DESC, e.id DESC
             LIMIT 250`,
            params
        );
        return res.json({ success: true, data: r.rows });
    } catch (err) {
        return handleError(res, err);
    }
};
