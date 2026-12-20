'use strict';

/**
 * Rutas de Pizarra Principal para Consultas Web verificadas (lamdaser.com)
 * y Solicitudes de Alta del Portal B2B (portal.lamdaser.com).
 *
 * Montado bajo `/api` en `src/app-etiquetas/server.js`.
 *
 * Reglas:
 * - Solo expone consultas de `web_consultas_contacto` listas para atender:
 *   - WhatsApp: `estado_verificacion = 'VERIFICADO'` (jamás PENDIENTE_OTP/EXPIRADO/ERROR).
 *   - Email: `estado_verificacion = 'NO_APLICA'`.
 * - Incluye solicitudes pendientes de `public.bunker_prospectos` con
 *   `origen_contacto = 'PORTAL_B2B_SOLICITUD'`.
 * - Todo despacho saliente pasa 100% por backend (`:3004` WhatsApp y/o SMTP `emailService`),
 *   jamás `wa.me` ni `mailto:`.
 */

const express = require('express');
const router = express.Router();
const pool = require('../../usuarios/pool');
const { asegurarEsquemaWebConsultas } = require('../../logistica/services/webContactoPublicoService');
const { despacharMensajeWhatsappSeguro } = require('../../logistica/services/b2bWhatsappAuthService');
const { enviarEmail } = require('../../facturacion/services/emailService');
const crmWhatsappDb = require('../../services/crmWhatsappDbService');
const {
    normalizarTelefonoCanonicoAR,
    sanitizarEmailReal
} = require('../../shared/whatsappPermisosService');

const EMAIL_RESPALDO_INTERNO = 'miserrano75@gmail.com';
const ESTADOS_GESTION_VALIDOS = new Set(['PENDIENTE', 'EN_PROCESO', 'ATENDIDO', 'DESCARTADO']);

function escHtml(raw) {
    return String(raw || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

function construirHtmlRespuestaCliente({ nombre, mensajeTexto, codigoConsulta }) {
    const cuerpoHtml = escHtml(mensajeTexto).replace(/\r?\n/g, '<br>');
    return `
    <div style="font-family:Segoe UI,Arial,sans-serif;max-width:620px;margin:0 auto;background:#ffffff;border:1px solid #e2e8f0;border-radius:10px;overflow:hidden;">
        <div style="background:#82467E;color:#ffffff;padding:16px 22px;">
            <div style="font-size:12px;opacity:.9;letter-spacing:.04em;text-transform:uppercase;">LAMDA · Atención Comercial${codigoConsulta ? ` · Ref. ${escHtml(codigoConsulta)}` : ''}</div>
            <div style="font-size:18px;font-weight:700;margin-top:4px;">Respuesta a tu consulta</div>
        </div>
        <div style="padding:20px 22px;color:#1e293b;font-size:14.5px;line-height:1.65;">
            ${nombre ? `<p style="margin:0 0 12px;">Hola <strong>${escHtml(nombre)}</strong>,</p>` : ''}
            <div style="margin:0 0 16px;">${cuerpoHtml}</div>
            <hr style="border:none;border-top:1px solid #e2e8f0;margin:18px 0;">
            <p style="margin:0;font-size:12.5px;color:#64748b;">
                <strong>LAMDA</strong> · Alimentos Saludables · Av. 19 N° 406, La Plata, Buenos Aires<br>
                Podés responder directamente este correo o visitar <a href="https://lamdaser.com" style="color:#82467E;text-decoration:none;font-weight:600;">lamdaser.com</a>.
            </p>
        </div>
    </div>`;
}

/**
 * GET /api/pizarra/consultas-web
 */
router.get('/pizarra/consultas-web', async (req, res) => {
    try {
        await asegurarEsquemaWebConsultas(pool);

        const baseSelectWeb = `
            SELECT
                w.id,
                w.codigo_consulta,
                w.canal_preferido,
                w.perfil,
                w.pagina_origen,
                w.origen_cta,
                w.articulo_referencia,
                w.nombre,
                w.telefono_raw,
                w.telefono_canonico,
                w.email,
                w.mensaje,
                w.crm_registrado,
                w.crm_categoria,
                w.estado_verificacion,
                w.estado_entrega_wa,
                w.estado_entrega_email,
                COALESCE(w.estado_gestion, 'PENDIENTE') AS estado_gestion,
                w.atendido_at,
                w.atendido_por,
                w.ultima_respuesta_at,
                w.ultima_respuesta_canal,
                w.notas_internas,
                w.otp_verificado_at,
                w.created_at,
                ch.chat_pk,
                ch.esperando_respuesta AS chat_esperando_respuesta,
                ch.no_leidos AS chat_no_leidos
            FROM public.web_consultas_contacto w
            LEFT JOIN LATERAL (
                SELECT c.id AS chat_pk, c.esperando_respuesta, c.no_leidos
                FROM public.crm_whatsapp_chats c
                WHERE w.telefono_canonico IS NOT NULL
                  AND c.telefono_normalizado = w.telefono_canonico
                ORDER BY c.updated_at DESC
                LIMIT 1
            ) ch ON TRUE
            WHERE (
                (w.canal_preferido = 'whatsapp' AND w.estado_verificacion = 'VERIFICADO')
                OR
                (w.canal_preferido = 'email' AND w.estado_verificacion = 'NO_APLICA')
            )
        `;

        const [resWebPend, resWebHist] = await Promise.all([
            pool.query(`
                ${baseSelectWeb}
                  AND COALESCE(w.estado_gestion, 'PENDIENTE') IN ('PENDIENTE', 'EN_PROCESO')
                ORDER BY w.created_at DESC
                LIMIT 30
            `),
            pool.query(`
                ${baseSelectWeb}
                  AND COALESCE(w.estado_gestion, 'PENDIENTE') IN ('ATENDIDO', 'DESCARTADO')
                  AND w.created_at > NOW() - INTERVAL '7 days'
                ORDER BY COALESCE(w.atendido_at, w.created_at) DESC
                LIMIT 25
            `)
        ]);

        let portalPendientes = [];
        let portalHistorial = [];
        try {
            const [resB2BPend, resB2BHist] = await Promise.all([
                pool.query(`
                    SELECT
                        id,
                        codigo_prospecto,
                        nombre_fantasia,
                        razon_social,
                        cuit_cuil,
                        condicion_iva,
                        rubro,
                        localidad,
                        contacto_nombre,
                        telefono_whatsapp,
                        email,
                        estado,
                        lista_precios_sugerida_id,
                        notas,
                        created_at,
                        updated_at
                    FROM public.bunker_prospectos
                    WHERE origen_contacto = 'PORTAL_B2B_SOLICITUD'
                      AND COALESCE(activo, TRUE) = TRUE
                      AND UPPER(COALESCE(estado, 'CONTACTO_INICIAL')) NOT IN ('CONVERTIDO', 'DESCARTADO', 'RECHAZADO')
                    ORDER BY created_at DESC
                    LIMIT 20
                `),
                pool.query(`
                    SELECT
                        id,
                        codigo_prospecto,
                        nombre_fantasia,
                        razon_social,
                        cuit_cuil,
                        condicion_iva,
                        rubro,
                        localidad,
                        contacto_nombre,
                        telefono_whatsapp,
                        email,
                        estado,
                        lista_precios_sugerida_id,
                        convertido_cliente_id,
                        convertido_at,
                        created_at,
                        updated_at
                    FROM public.bunker_prospectos
                    WHERE origen_contacto = 'PORTAL_B2B_SOLICITUD'
                      AND UPPER(COALESCE(estado, '')) IN ('CONVERTIDO', 'DESCARTADO', 'RECHAZADO')
                      AND COALESCE(updated_at, created_at) > NOW() - INTERVAL '7 days'
                    ORDER BY COALESCE(updated_at, created_at) DESC
                    LIMIT 15
                `)
            ]);
            portalPendientes = resB2BPend.rows;
            portalHistorial = resB2BHist.rows;
        } catch (b2bErr) {
            console.warn('[PIZARRA-WEB] No se pudieron leer solicitudes Portal B2B:', b2bErr.message);
        }

        const webPendientes = resWebPend.rows;
        const historialWeb = resWebHist.rows;

        return res.json({
            success: true,
            contadores: {
                total_pendientes: webPendientes.length + portalPendientes.length,
                web_pendientes: webPendientes.length,
                portal_b2b_pendientes: portalPendientes.length,
                historial_count: historialWeb.length + portalHistorial.length
            },
            consultas_pendientes: webPendientes,
            portal_b2b_pendientes: portalPendientes,
            historial_web: historialWeb,
            historial_portal_b2b: portalHistorial,
            server_time: new Date().toISOString()
        });
    } catch (err) {
        console.error('❌ [PIZARRA-WEB] Error GET /pizarra/consultas-web:', err.message);
        return res.status(500).json({
            success: false,
            error: 'No se pudieron consultar los mensajes web.'
        });
    }
});

/**
 * POST /api/pizarra/consultas-web/:id/estado
 */
router.post('/pizarra/consultas-web/:id/estado', async (req, res) => {
    try {
        await asegurarEsquemaWebConsultas(pool);
        const id = parseInt(req.params.id, 10);
        if (!Number.isFinite(id) || id <= 0) {
            return res.status(400).json({ success: false, error: 'ID de consulta inválido.' });
        }

        const nuevoEstado = String(req.body?.estado_gestion || '').trim().toUpperCase();
        if (!ESTADOS_GESTION_VALIDOS.has(nuevoEstado)) {
            return res.status(400).json({ success: false, error: 'Estado de gestión inválido.' });
        }

        const notas = req.body?.notas_internas !== undefined ? String(req.body.notas_internas || '').trim().slice(0, 1000) : null;
        const atendidoPor = String(req.body?.atendido_por || req.session?.usuario?.nombre || 'Operador').trim().slice(0, 80);
        const marcarChatLeido = Boolean(req.body?.marcar_chat_leido);

        const updRes = await pool.query(
            `UPDATE public.web_consultas_contacto
             SET estado_gestion = $1::text,
                 atendido_at = CASE WHEN $1::text IN ('ATENDIDO', 'DESCARTADO') THEN NOW() WHEN $1::text = 'PENDIENTE' THEN NULL ELSE atendido_at END,
                 atendido_por = CASE WHEN $1::text IN ('ATENDIDO', 'DESCARTADO') THEN $2::text WHEN $1::text = 'PENDIENTE' THEN NULL ELSE atendido_por END,
                 notas_internas = COALESCE($3::text, notas_internas)
             WHERE id = $4
             RETURNING id, codigo_consulta, telefono_canonico, estado_gestion, atendido_at, atendido_por, notas_internas`,
            [nuevoEstado, atendidoPor, notas, id]
        );
        if (updRes.rowCount === 0) {
            return res.status(404).json({ success: false, error: 'Consulta web no encontrada.' });
        }

        const consulta = updRes.rows[0];
        if (marcarChatLeido && consulta.telefono_canonico) {
            await pool.query(
                `UPDATE public.crm_whatsapp_chats
                 SET esperando_respuesta = FALSE,
                     no_leidos = 0,
                     atendido_hasta_at = NOW(),
                     updated_at = NOW()
                 WHERE telefono_normalizado = $1`,
                [consulta.telefono_canonico]
            ).catch(() => {});
        }

        return res.json({ success: true, consulta });
    } catch (err) {
        console.error('❌ [PIZARRA-WEB] Error POST /estado:', err.message);
        return res.status(500).json({ success: false, error: 'No se pudo actualizar el estado de la consulta.' });
    }
});

/**
 * POST /api/pizarra/consultas-web/:id/responder
 * Despacho omnicanal directo desde backend (:3004 WhatsApp y/o Email SMTP), cero wa.me/mailto:.
 */
router.post('/pizarra/consultas-web/:id/responder', async (req, res) => {
    try {
        await asegurarEsquemaWebConsultas(pool);
        const id = parseInt(req.params.id, 10);
        if (!Number.isFinite(id) || id <= 0) {
            return res.status(400).json({ success: false, error: 'ID de consulta inválido.' });
        }

        const q = await pool.query(`SELECT * FROM public.web_consultas_contacto WHERE id = $1 LIMIT 1`, [id]);
        if (q.rowCount === 0) {
            return res.status(404).json({ success: false, error: 'Consulta web no encontrada.' });
        }
        const row = q.rows[0];

        const canales = req.body?.canales || {};
        const usarWa = Boolean(canales.whatsapp);
        const usarEmail = Boolean(canales.email);
        const mensajeTexto = String(req.body?.mensaje_texto || '').trim();
        const asuntoRaw = String(req.body?.asunto || '').trim();
        const marcarAtendido = req.body?.marcar_atendido !== false;
        const atendidoPor = String(req.body?.atendido_por || req.session?.usuario?.nombre || 'Operador').trim().slice(0, 80);

        if (mensajeTexto.length < 2) {
            return res.status(400).json({ success: false, error: 'Escribí el mensaje de respuesta.' });
        }
        if (!usarWa && !usarEmail) {
            return res.status(400).json({ success: false, error: 'Seleccioná al menos un canal (WhatsApp o Email).' });
        }

        const telRaw = String(req.body?.telefono_override || row.telefono_canonico || '').trim();
        const telCanon = usarWa ? normalizarTelefonoCanonicoAR(telRaw) : '';
        if (usarWa && (!telCanon || telCanon.length < 12)) {
            return res.status(400).json({ success: false, error: 'Número de WhatsApp destino inválido.' });
        }

        const emailRaw = String(req.body?.email_override || row.email || '').trim();
        const emailClean = usarEmail ? sanitizarEmailReal(emailRaw) : '';
        if (usarEmail && !emailClean) {
            return res.status(400).json({ success: false, error: 'Dirección de Email destino inválida.' });
        }

        const resultados = { whatsapp: null, email: null };
        const canalesOk = [];

        if (usarWa) {
            try {
                const waRes = await despacharMensajeWhatsappSeguro({
                    telefonoCanonico: telCanon,
                    mensajeTexto
                });
                resultados.whatsapp = {
                    ok: Boolean(waRes.ok),
                    simulated: Boolean(waRes.simulated),
                    destino: `+${telCanon}`
                };
                if (waRes.ok) {
                    canalesOk.push('whatsapp');
                    try {
                        await crmWhatsappDb.asegurarTablasCrmWhatsapp();
                        await crmWhatsappDb.registrarMensajeWhatsapp({
                            msgId: `pizarra_web_${row.id}_${Date.now()}`,
                            chatId: `${telCanon}@c.us`,
                            telefono: telCanon,
                            pushname: row.nombre,
                            fromMe: true,
                            cuerpo: mensajeTexto,
                            tipoMensaje: 'chat',
                            ack: 1,
                            origenEnvio: 'pizarra_consultas_web'
                        });
                    } catch (crmErr) {
                        console.warn('[PIZARRA-WEB] No se pudo registrar respuesta WA en CRM:', crmErr.message);
                    }
                }
            } catch (waErr) {
                resultados.whatsapp = {
                    ok: false,
                    simulated: false,
                    error: waErr.message,
                    destino: `+${telCanon}`
                };
            }
        }

        if (usarEmail) {
            const asuntoFinal = asuntoRaw || `Respuesta a tu consulta en LAMDA (Ref. ${row.codigo_consulta})`;
            try {
                const mailRes = await enviarEmail({
                    to: emailClean,
                    subject: asuntoFinal,
                    htmlBody: construirHtmlRespuestaCliente({
                        nombre: row.nombre,
                        mensajeTexto,
                        codigoConsulta: row.codigo_consulta
                    }),
                    fromName: 'LAMDA · Atención Comercial',
                    replyTo: EMAIL_RESPALDO_INTERNO
                });
                const mailOk = Boolean(mailRes?.success || mailRes?.simulated);
                resultados.email = {
                    ok: mailOk,
                    simulated: Boolean(mailRes?.simulated),
                    destino: emailClean,
                    ...(mailOk ? {} : { error: mailRes?.error || 'Error enviando correo SMTP.' })
                };
                if (mailOk) canalesOk.push('email');
            } catch (mailErr) {
                resultados.email = {
                    ok: false,
                    simulated: false,
                    error: mailErr.message,
                    destino: emailClean
                };
            }
        }

        if (canalesOk.length === 0) {
            return res.status(502).json({
                success: false,
                error: 'No se pudo enviar la respuesta por ninguno de los canales seleccionados.',
                resultados
            });
        }

        const canalResumen = canalesOk.length === 2 ? 'ambos' : canalesOk[0];
        const upd = await pool.query(
            `UPDATE public.web_consultas_contacto
             SET ultima_respuesta_at = NOW(),
                 ultima_respuesta_canal = $1,
                 estado_gestion = CASE WHEN $2::boolean THEN 'ATENDIDO' ELSE estado_gestion END,
                 atendido_at = CASE WHEN $2::boolean THEN NOW() ELSE atendido_at END,
                 atendido_por = CASE WHEN $2::boolean THEN $3 ELSE atendido_por END
             WHERE id = $4
             RETURNING id, codigo_consulta, estado_gestion, atendido_at, atendido_por, ultima_respuesta_at, ultima_respuesta_canal`,
            [canalResumen, marcarAtendido, atendidoPor, row.id]
        );

        const simulated = Boolean(
            (resultados.whatsapp && resultados.whatsapp.simulated) ||
            (resultados.email && resultados.email.simulated)
        );

        return res.json({
            success: true,
            simulated,
            resultados,
            consulta: upd.rows[0]
        });
    } catch (err) {
        console.error('❌ [PIZARRA-WEB] Error POST /responder:', err.message);
        return res.status(500).json({ success: false, error: 'Error al despachar la respuesta.' });
    }
});

/**
 * POST /api/pizarra/consultas-web/portal-b2b/:prospectoId/descartar
 */
router.post('/pizarra/consultas-web/portal-b2b/:prospectoId/descartar', async (req, res) => {
    try {
        const prospectoId = parseInt(req.params.prospectoId, 10);
        if (!Number.isFinite(prospectoId) || prospectoId <= 0) {
            return res.status(400).json({ success: false, error: 'ID de solicitud inválido.' });
        }

        const upd = await pool.query(
            `UPDATE public.bunker_prospectos
             SET estado = 'DESCARTADO',
                 updated_at = NOW()
             WHERE id = $1
               AND origen_contacto = 'PORTAL_B2B_SOLICITUD'
             RETURNING id, codigo_prospecto, estado, updated_at`,
            [prospectoId]
        );
        if (upd.rowCount === 0) {
            return res.status(404).json({ success: false, error: 'Solicitud de Portal B2B no encontrada.' });
        }
        return res.json({ success: true, prospecto: upd.rows[0] });
    } catch (err) {
        console.error('❌ [PIZARRA-WEB] Error descartando solicitud B2B:', err.message);
        return res.status(500).json({ success: false, error: 'No se pudo descartar la solicitud.' });
    }
});

module.exports = router;
