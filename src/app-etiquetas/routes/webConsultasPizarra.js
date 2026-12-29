'use strict';

/**
 * Rutas de Pizarra Principal (notificador rápido en acordeón)
 * y Bandeja Dedicada de Consultas Web & Altas Portal B2B (`/pages/consultas-web.html`).
 *
 * Montado bajo `/api` en `src/app-etiquetas/server.js`.
 *
 * Separación clara de responsabilidades:
 * - Pizarra (`GET /api/pizarra/consultas-web` + `POST .../despejar-pizarra`):
 *   solo muestra alertas verificadas NO despejadas (`despejado_pizarra = FALSE`).
 *   Despejar en la Pizarra NO archiva ni descarta en la Bandeja ni en Prospectos.
 * - Bandeja (`GET /api/bandeja-web/consultas` + `PATCH /api/bandeja-web/consultas/:id`):
 *   gestión completa estilo Gmail (Recibidos, Destacados, Seguimiento, Altas B2B,
 *   Archivados, Papelera, buscador acumulativo, notas, hilo de respuestas y tarea futura).
 */

const express = require('express');
const router = express.Router();
const pool = require('../../usuarios/pool');
const {
    asegurarEsquemaWebConsultas,
    SUBGRUPOS_COMERCIALES_VALIDOS,
    subgrupoDefaultDesdePerfil
} = require('../../logistica/services/webContactoPublicoService');
const { despacharMensajeWhatsappSeguro } = require('../../logistica/services/b2bWhatsappAuthService');
const { enviarEmail } = require('../../facturacion/services/emailService');
const crmWhatsappDb = require('../../services/crmWhatsappDbService');
const whatsappCatalogoProspecto = require('../../services/whatsappCatalogoProspectoService');
const agenteHibridoLlm = require('../../services/whatsappAgenteHibridoLlmService');
const b2bSolicitudAltaService = require('../../logistica/services/b2bSolicitudAltaService');
const {
    normalizarTelefonoCanonicoAR,
    sanitizarEmailReal
} = require('../../shared/whatsappPermisosService');

const EMAIL_RESPALDO_INTERNO = 'miserrano75@gmail.com';
const PREF_UI_CLAVE = 'consultas_web_ui';
const ESTADOS_GESTION_VALIDOS = new Set(['PENDIENTE', 'EN_PROCESO', 'SEGUIMIENTO', 'ATENDIDO', 'DESCARTADO']);
const CARPETAS_VALIDAS = new Set(['RECIBIDOS', 'ARCHIVADOS', 'PAPELERA']);

const SQL_SUBGRUPO_EXPR = `COALESCE(
    w.subgrupo_comercial,
    CASE LOWER(COALESCE(w.perfil, 'mayorista'))
        WHEN 'emprender' THEN 'EMPRENDER_NODO'
        WHEN 'minorista' THEN 'CONSUMIDOR_FINAL'
        WHEN 'productores' THEN 'PRODUCTOR_PROVEEDOR'
        ELSE 'MAYORISTA_B2B'
    END
)`;

async function leerPreferenciasUiConsultasWeb(dbPool) {
    const defaults = { mostrar_boton_cabecera_pizarra: false };
    try {
        const res = await dbPool.query(
            `SELECT valor FROM public.bunker_preferencias_ui WHERE clave = $1 LIMIT 1`,
            [PREF_UI_CLAVE]
        );
        if (res.rowCount === 0 || !res.rows[0]?.valor || typeof res.rows[0].valor !== 'object') {
            return defaults;
        }
        return {
            mostrar_boton_cabecera_pizarra: Boolean(res.rows[0].valor.mostrar_boton_cabecera_pizarra)
        };
    } catch (err) {
        console.warn('[BANDEJA-WEB] Aviso leyendo bunker_preferencias_ui:', err.message);
        return defaults;
    }
}

async function guardarPreferenciasUiConsultasWeb(dbPool, patch = {}) {
    const actual = await leerPreferenciasUiConsultasWeb(dbPool);
    const nuevo = {
        mostrar_boton_cabecera_pizarra:
            patch.mostrar_boton_cabecera_pizarra !== undefined
                ? Boolean(patch.mostrar_boton_cabecera_pizarra)
                : actual.mostrar_boton_cabecera_pizarra
    };
    await dbPool.query(
        `INSERT INTO public.bunker_preferencias_ui (clave, valor, updated_at)
         VALUES ($1::text, $2::jsonb, NOW())
         ON CONFLICT (clave) DO UPDATE
         SET valor = EXCLUDED.valor,
             updated_at = NOW()`,
        [PREF_UI_CLAVE, JSON.stringify(nuevo)]
    );
    return nuevo;
}

// Filtro estricto: jamás exponer PENDIENTE_OTP, PENDIENTE_OTP_EMAIL, EXPIRADO ni ERROR_ENVIO_OTP
const SQL_SOLO_VERIFICADAS = `(
    (w.canal_preferido = 'whatsapp' AND w.estado_verificacion = 'VERIFICADO')
    OR
    (w.canal_preferido = 'email' AND w.estado_verificacion IN ('VERIFICADO', 'NO_APLICA'))
)`;

const SELECT_WEB_BASE = `
    SELECT
        w.id,
        w.codigo_consulta,
        w.canal_preferido,
        w.perfil,
        ${SQL_SUBGRUPO_EXPR} AS subgrupo_comercial,
        COALESCE(w.calificado_manual, FALSE) AS calificado_manual,
        w.calificado_por,
        w.calificado_at,
        w.prospecto_vinculado_id,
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
        COALESCE(w.carpeta, 'RECIBIDOS') AS carpeta,
        COALESCE(w.destacado, FALSE) AS destacado,
        COALESCE(w.leido, FALSE) AS leido,
        COALESCE(w.despejado_pizarra, FALSE) AS despejado_pizarra,
        w.fecha_seguimiento,
        COALESCE(w.historial_respuestas_json, '[]'::jsonb) AS historial_respuestas_json,
        w.tarea_vinculada_id,
        w.atendido_at,
        w.atendido_por,
        w.ultima_respuesta_at,
        w.ultima_respuesta_canal,
        w.notas_internas,
        w.otp_verificado_at,
        w.created_at,
        ch.chat_pk,
        ch.esperando_respuesta AS chat_esperando_respuesta,
        ch.no_leidos AS chat_no_leidos,
        ch.categoria_contacto AS chat_categoria_contacto,
        ch.categoria_manual AS chat_categoria_manual,
        ch.bunker_cliente_id AS chat_bunker_cliente_id,
        bp.prospecto_match_id,
        bp.prospecto_match_codigo
    FROM public.web_consultas_contacto w
    LEFT JOIN LATERAL (
        SELECT c.id AS chat_pk, c.esperando_respuesta, c.no_leidos,
               c.categoria_contacto, c.categoria_manual, c.bunker_cliente_id
        FROM public.crm_whatsapp_chats c
        WHERE w.telefono_canonico IS NOT NULL
          AND c.telefono_normalizado = w.telefono_canonico
        ORDER BY c.updated_at DESC
        LIMIT 1
    ) ch ON TRUE
    LEFT JOIN LATERAL (
        SELECT p.id AS prospecto_match_id, p.codigo_prospecto AS prospecto_match_codigo
        FROM public.bunker_prospectos p
        WHERE COALESCE(p.activo, TRUE) = TRUE
          AND (
              (w.prospecto_vinculado_id IS NOT NULL AND p.id = w.prospecto_vinculado_id)
              OR (
                  w.telefono_canonico IS NOT NULL
                  AND LENGTH(REGEXP_REPLACE(w.telefono_canonico, '\\D', '', 'g')) >= 10
                  AND LENGTH(REGEXP_REPLACE(COALESCE(p.telefono_whatsapp, ''), '\\D', '', 'g')) >= 10
                  AND RIGHT(REGEXP_REPLACE(COALESCE(p.telefono_whatsapp, ''), '\\D', '', 'g'), 10)
                      = RIGHT(REGEXP_REPLACE(w.telefono_canonico, '\\D', '', 'g'), 10)
              )
              OR (
                  w.email IS NOT NULL AND TRIM(w.email) <> ''
                  AND p.email IS NOT NULL AND TRIM(p.email) <> ''
                  AND LOWER(TRIM(p.email)) = LOWER(TRIM(w.email))
              )
          )
        ORDER BY CASE WHEN w.prospecto_vinculado_id IS NOT NULL AND p.id = w.prospecto_vinculado_id THEN 0 ELSE 1 END,
                 p.updated_at DESC NULLS LAST, p.id DESC
        LIMIT 1
    ) bp ON TRUE
    WHERE ${SQL_SOLO_VERIFICADAS}
`;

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

function cumpleBusquedaTokens(camposTexto, qRaw) {
    const tokens = String(qRaw || '').trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (tokens.length === 0) return true;
    const bolsa = camposTexto.map((v) => String(v || '').toLowerCase()).join(' ');
    return tokens.every((tk) => bolsa.includes(tk));
}

/**
 * GET /api/pizarra/consultas-web
 * Feed liviano para el acordeón compacto de la Pizarra Principal.
 */
router.get('/pizarra/consultas-web', async (req, res) => {
    try {
        await asegurarEsquemaWebConsultas(pool);

        const [resWebPend, resBandejaCnt, preferenciasUi] = await Promise.all([
            pool.query(`
                ${SELECT_WEB_BASE}
                  AND COALESCE(w.despejado_pizarra, FALSE) = FALSE
                  AND COALESCE(w.carpeta, 'RECIBIDOS') = 'RECIBIDOS'
                  AND COALESCE(w.estado_gestion, 'PENDIENTE') NOT IN ('ATENDIDO', 'DESCARTADO')
                ORDER BY w.created_at DESC
                LIMIT 25
            `),
            pool.query(`
                SELECT
                    COUNT(*) FILTER (WHERE COALESCE(w.carpeta, 'RECIBIDOS') = 'RECIBIDOS')::int AS recibidos_total,
                    COUNT(*) FILTER (WHERE COALESCE(w.carpeta, 'RECIBIDOS') = 'RECIBIDOS' AND COALESCE(w.leido, FALSE) = FALSE)::int AS no_leidos_total
                FROM public.web_consultas_contacto w
                WHERE ${SQL_SOLO_VERIFICADAS}
            `),
            leerPreferenciasUiConsultasWeb(pool)
        ]);

        let portalPendientes = [];
        try {
            const resB2BPend = await pool.query(`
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
                    COALESCE(despejado_pizarra, FALSE) AS despejado_pizarra,
                    created_at,
                    updated_at
                FROM public.bunker_prospectos
                WHERE origen_contacto = 'PORTAL_B2B_SOLICITUD'
                  AND COALESCE(activo, TRUE) = TRUE
                  AND COALESCE(despejado_pizarra, FALSE) = FALSE
                  AND UPPER(COALESCE(estado, 'CONTACTO_INICIAL')) NOT IN ('CONVERTIDO', 'DESCARTADO', 'RECHAZADO')
                ORDER BY created_at DESC
                LIMIT 20
            `);
            portalPendientes = resB2BPend.rows;
        } catch (b2bErr) {
            console.warn('[PIZARRA-WEB] No se pudieron leer solicitudes Portal B2B:', b2bErr.message);
        }

        const webPendientes = resWebPend.rows;
        const bc = resBandejaCnt.rows[0] || { recibidos_total: 0, no_leidos_total: 0 };

        return res.json({
            success: true,
            preferencias_ui: preferenciasUi,
            contadores: {
                total_pendientes: webPendientes.length + portalPendientes.length,
                web_pendientes: webPendientes.length,
                portal_b2b_pendientes: portalPendientes.length,
                recibidos_bandeja_total: bc.recibidos_total,
                no_leidos_bandeja: bc.no_leidos_total
            },
            consultas_pendientes: webPendientes,
            portal_b2b_pendientes: portalPendientes,
            server_time: new Date().toISOString()
        });
    } catch (err) {
        console.error('❌ [PIZARRA-WEB] Error GET /pizarra/consultas-web:', err.message);
        return res.status(500).json({ success: false, error: 'No se pudieron consultar los mensajes web.' });
    }
});

/**
 * POST /api/pizarra/consultas-web/:id/despejar-pizarra
 * Solo oculta/devuelve la alerta en la Pizarra (`despejado_pizarra`), sin archivar ni borrar en Bandeja.
 */
router.post('/pizarra/consultas-web/:id/despejar-pizarra', async (req, res) => {
    try {
        await asegurarEsquemaWebConsultas(pool);
        const id = parseInt(req.params.id, 10);
        if (!Number.isFinite(id) || id <= 0) {
            return res.status(400).json({ success: false, error: 'ID de consulta inválido.' });
        }
        const despejado = req.body?.despejado !== false;
        const upd = await pool.query(
            `UPDATE public.web_consultas_contacto
             SET despejado_pizarra = $1::boolean
             WHERE id = $2
             RETURNING id, codigo_consulta, despejado_pizarra, carpeta, estado_gestion`,
            [despejado, id]
        );
        if (upd.rowCount === 0) {
            return res.status(404).json({ success: false, error: 'Consulta web no encontrada.' });
        }
        return res.json({ success: true, consulta: upd.rows[0] });
    } catch (err) {
        console.error('❌ [PIZARRA-WEB] Error despejar-pizarra web:', err.message);
        return res.status(500).json({ success: false, error: 'No se pudo actualizar la visibilidad en Pizarra.' });
    }
});

/**
 * POST /api/pizarra/consultas-web/portal-b2b/:prospectoId/despejar-pizarra
 * Solo oculta/devuelve la alerta en la Pizarra (`despejado_pizarra`); el prospecto sigue intacto en Prospectos y Bandeja.
 */
router.post('/pizarra/consultas-web/portal-b2b/:prospectoId/despejar-pizarra', async (req, res) => {
    try {
        await asegurarEsquemaWebConsultas(pool);
        const prospectoId = parseInt(req.params.prospectoId, 10);
        if (!Number.isFinite(prospectoId) || prospectoId <= 0) {
            return res.status(400).json({ success: false, error: 'ID de solicitud inválido.' });
        }
        const despejado = req.body?.despejado !== false;
        const upd = await pool.query(
            `UPDATE public.bunker_prospectos
             SET despejado_pizarra = $1::boolean,
                 updated_at = NOW()
             WHERE id = $2
               AND origen_contacto = 'PORTAL_B2B_SOLICITUD'
             RETURNING id, codigo_prospecto, estado, despejado_pizarra`,
            [despejado, prospectoId]
        );
        if (upd.rowCount === 0) {
            return res.status(404).json({ success: false, error: 'Solicitud de Portal B2B no encontrada.' });
        }
        return res.json({ success: true, prospecto: upd.rows[0] });
    } catch (err) {
        console.error('❌ [PIZARRA-WEB] Error despejar-pizarra B2B:', err.message);
        return res.status(500).json({ success: false, error: 'No se pudo actualizar la visibilidad en Pizarra.' });
    }
});

/**
 * GET /api/bandeja-web/preferencias
 * Preferencias globales de UI (public.bunker_preferencias_ui, clave 'consultas_web_ui').
 */
router.get('/bandeja-web/preferencias', async (req, res) => {
    try {
        await asegurarEsquemaWebConsultas(pool);
        res.set('Cache-Control', 'no-store');
        const preferencias_ui = await leerPreferenciasUiConsultasWeb(pool);
        return res.json({ success: true, preferencias_ui });
    } catch (err) {
        console.error('❌ [BANDEJA-WEB] Error GET /preferencias:', err.message);
        return res.status(500).json({ success: false, error: 'No se pudieron leer las preferencias.' });
    }
});

/**
 * PATCH /api/bandeja-web/preferencias
 */
router.patch('/bandeja-web/preferencias', async (req, res) => {
    try {
        await asegurarEsquemaWebConsultas(pool);
        const body = req.body || {};
        if (body.mostrar_boton_cabecera_pizarra !== undefined && typeof body.mostrar_boton_cabecera_pizarra !== 'boolean') {
            return res.status(400).json({ success: false, error: 'mostrar_boton_cabecera_pizarra debe ser booleano.' });
        }
        const preferencias_ui = await guardarPreferenciasUiConsultasWeb(pool, {
            mostrar_boton_cabecera_pizarra: body.mostrar_boton_cabecera_pizarra
        });
        return res.json({ success: true, preferencias_ui });
    } catch (err) {
        console.error('❌ [BANDEJA-WEB] Error PATCH /preferencias:', err.message);
        return res.status(500).json({ success: false, error: 'No se pudieron guardar las preferencias.' });
    }
});

/**
 * GET /api/bandeja-web/consultas
 * Feed completo de 3 columnas para `/pages/consultas-web.html`.
 */
router.get('/bandeja-web/consultas', async (req, res) => {
    try {
        await asegurarEsquemaWebConsultas(pool);

        const carpetaRaw = String(req.query.carpeta || 'RECIBIDOS').trim().toUpperCase();
        const perfilFiltro = String(req.query.perfil || '').trim().toLowerCase();
        const subgrupoFiltro = String(req.query.subgrupo || '').trim().toUpperCase();
        const canalFiltro = String(req.query.canal || '').trim().toLowerCase();
        const q = String(req.query.q || '').trim();

        const [resWebAll, resCntWeb, preferenciasUi] = await Promise.all([
            pool.query(`
                ${SELECT_WEB_BASE}
                ORDER BY w.created_at DESC
                LIMIT 300
            `),
            pool.query(`
                SELECT
                    COUNT(*) FILTER (WHERE COALESCE(w.carpeta, 'RECIBIDOS') = 'RECIBIDOS')::int AS recibidos,
                    COUNT(*) FILTER (WHERE COALESCE(w.carpeta, 'RECIBIDOS') = 'RECIBIDOS' AND COALESCE(w.leido, FALSE) = FALSE)::int AS no_leidos,
                    COUNT(*) FILTER (WHERE COALESCE(w.destacado, FALSE) = TRUE AND COALESCE(w.carpeta, 'RECIBIDOS') <> 'PAPELERA')::int AS destacados,
                    COUNT(*) FILTER (WHERE (COALESCE(w.estado_gestion, 'PENDIENTE') = 'SEGUIMIENTO' OR w.fecha_seguimiento IS NOT NULL) AND COALESCE(w.carpeta, 'RECIBIDOS') <> 'PAPELERA')::int AS seguimiento,
                    COUNT(*) FILTER (WHERE COALESCE(w.carpeta, 'RECIBIDOS') = 'ARCHIVADOS')::int AS archivados,
                    COUNT(*) FILTER (WHERE COALESCE(w.carpeta, 'RECIBIDOS') = 'PAPELERA')::int AS papelera
                FROM public.web_consultas_contacto w
                WHERE ${SQL_SOLO_VERIFICADAS}
            `),
            leerPreferenciasUiConsultasWeb(pool)
        ]);

        let portalAll = [];
        try {
            const resB2B = await pool.query(`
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
                    COALESCE(despejado_pizarra, FALSE) AS despejado_pizarra,
                    convertido_cliente_id,
                    convertido_at,
                    created_at,
                    updated_at
                FROM public.bunker_prospectos
                WHERE origen_contacto = 'PORTAL_B2B_SOLICITUD'
                  AND COALESCE(activo, TRUE) = TRUE
                ORDER BY created_at DESC
                LIMIT 150
            `);
            portalAll = resB2B.rows;
        } catch (b2bErr) {
            console.warn('[BANDEJA-WEB] No se pudieron leer solicitudes Portal B2B:', b2bErr.message);
        }

        const b2bPendientesCnt = portalAll.filter((p) => {
            const est = String(p.estado || 'CONTACTO_INICIAL').toUpperCase();
            return !['CONVERTIDO', 'DESCARTADO', 'RECHAZADO'].includes(est);
        }).length;

        const subgruposCont = {
            MAYORISTA_B2B: 0,
            EMPRENDER_NODO: 0,
            CONSUMIDOR_FINAL: 0,
            PRODUCTOR_PROVEEDOR: 0,
            CONSULTA_GENERAL: 0,
            NO_CALIFICA: 0
        };

        const enCarpeta = resWebAll.rows.filter((w) => {
            const carp = String(w.carpeta || 'RECIBIDOS').toUpperCase();
            if (carpetaRaw === 'RECIBIDOS' && carp !== 'RECIBIDOS') return false;
            if (carpetaRaw === 'ARCHIVADOS' && carp !== 'ARCHIVADOS') return false;
            if (carpetaRaw === 'PAPELERA' && carp !== 'PAPELERA') return false;
            if (carpetaRaw === 'DESTACADOS' && (!w.destacado || carp === 'PAPELERA')) return false;
            if (carpetaRaw === 'SEGUIMIENTO' && (!w.fecha_seguimiento && String(w.estado_gestion || '').toUpperCase() !== 'SEGUIMIENTO')) return false;
            if (carpetaRaw === 'SEGUIMIENTO' && carp === 'PAPELERA') return false;
            if (carpetaRaw === 'PORTAL_B2B') return false;
            return true;
        });

        enCarpeta.forEach((w) => {
            const sg = String(w.subgrupo_comercial || subgrupoDefaultDesdePerfil(w.perfil)).toUpperCase();
            if (Object.prototype.hasOwnProperty.call(subgruposCont, sg)) subgruposCont[sg] += 1;
        });

        let consultas = enCarpeta.filter((w) => {
            if (subgrupoFiltro && String(w.subgrupo_comercial || '').toUpperCase() !== subgrupoFiltro) return false;
            if (perfilFiltro && String(w.perfil || '').toLowerCase() !== perfilFiltro) return false;
            if (canalFiltro && String(w.canal_preferido || '').toLowerCase() !== canalFiltro) return false;
            if (q && !cumpleBusquedaTokens([
                w.nombre, w.mensaje, w.codigo_consulta, w.telefono_canonico,
                w.email, w.articulo_referencia, w.pagina_origen, w.notas_internas,
                w.subgrupo_comercial
            ], q)) return false;
            return true;
        });

        let portalB2B = portalAll.filter((p) => {
            if (q && !cumpleBusquedaTokens([
                p.nombre_fantasia, p.razon_social, p.cuit_cuil, p.contacto_nombre,
                p.localidad, p.rubro, p.codigo_prospecto, p.telefono_whatsapp, p.email
            ], q)) return false;
            return true;
        });

        const cw = resCntWeb.rows[0] || {};
        return res.json({
            success: true,
            preferencias_ui: preferenciasUi,
            contadores: {
                recibidos: cw.recibidos || 0,
                no_leidos: cw.no_leidos || 0,
                destacados: cw.destacados || 0,
                seguimiento: cw.seguimiento || 0,
                portal_b2b: b2bPendientesCnt,
                archivados: cw.archivados || 0,
                papelera: cw.papelera || 0,
                subgrupos: subgruposCont
            },
            consultas,
            portal_b2b: portalB2B,
            server_time: new Date().toISOString()
        });
    } catch (err) {
        console.error('❌ [BANDEJA-WEB] Error GET /bandeja-web/consultas:', err.message);
        return res.status(500).json({ success: false, error: 'No se pudo cargar la bandeja de consultas.' });
    }
});

/**
 * PATCH /api/bandeja-web/consultas/:id
 * Gestión Gmail-like: carpeta, destacado, leido, despejado_pizarra, estado_gestion,
 * fecha_seguimiento, notas_internas, tarea_vinculada_id.
 */
router.patch('/bandeja-web/consultas/:id', async (req, res) => {
    try {
        await asegurarEsquemaWebConsultas(pool);
        const id = parseInt(req.params.id, 10);
        if (!Number.isFinite(id) || id <= 0) {
            return res.status(400).json({ success: false, error: 'ID de consulta inválido.' });
        }

        const currRes = await pool.query(`SELECT * FROM public.web_consultas_contacto WHERE id = $1 LIMIT 1`, [id]);
        if (currRes.rowCount === 0) {
            return res.status(404).json({ success: false, error: 'Consulta web no encontrada.' });
        }
        const curr = currRes.rows[0];
        const body = req.body || {};

        let carpeta = curr.carpeta || 'RECIBIDOS';
        if (body.carpeta !== undefined) {
            const c = String(body.carpeta || '').trim().toUpperCase();
            if (!CARPETAS_VALIDAS.has(c)) {
                return res.status(400).json({ success: false, error: 'Carpeta inválida.' });
            }
            carpeta = c;
        }

        let estadoGestion = curr.estado_gestion || 'PENDIENTE';
        if (body.estado_gestion !== undefined) {
            const eg = String(body.estado_gestion || '').trim().toUpperCase();
            if (!ESTADOS_GESTION_VALIDOS.has(eg)) {
                return res.status(400).json({ success: false, error: 'Estado de gestión inválido.' });
            }
            estadoGestion = eg;
        }

        const destacado = body.destacado !== undefined ? Boolean(body.destacado) : Boolean(curr.destacado);
        let leido = body.leido !== undefined ? Boolean(body.leido) : Boolean(curr.leido);
        let despejadoPizarra = body.despejado_pizarra !== undefined ? Boolean(body.despejado_pizarra) : Boolean(curr.despejado_pizarra);

        // Transiciones inteligentes
        if (body.carpeta !== undefined && (carpeta === 'ARCHIVADOS' || carpeta === 'PAPELERA')) {
            if (body.despejado_pizarra === undefined) despejadoPizarra = true;
            if (body.leido === undefined) leido = true;
            if (carpeta === 'ARCHIVADOS' && body.estado_gestion === undefined && estadoGestion === 'PENDIENTE') {
                estadoGestion = 'ATENDIDO';
            }
            if (carpeta === 'PAPELERA' && body.estado_gestion === undefined) {
                estadoGestion = 'DESCARTADO';
            }
        } else if (body.carpeta === 'RECIBIDOS' && curr.carpeta === 'PAPELERA' && body.estado_gestion === undefined && estadoGestion === 'DESCARTADO') {
            estadoGestion = 'PENDIENTE';
        }

        let fechaSeguimiento = curr.fecha_seguimiento;
        if (body.fecha_seguimiento !== undefined) {
            if (!body.fecha_seguimiento) {
                fechaSeguimiento = null;
                if (estadoGestion === 'SEGUIMIENTO' && body.estado_gestion === undefined) estadoGestion = 'PENDIENTE';
            } else {
                const parsed = new Date(body.fecha_seguimiento);
                if (!Number.isFinite(parsed.getTime())) {
                    return res.status(400).json({ success: false, error: 'Fecha de seguimiento inválida.' });
                }
                fechaSeguimiento = parsed.toISOString();
                if (body.estado_gestion === undefined && estadoGestion !== 'ATENDIDO') estadoGestion = 'SEGUIMIENTO';
            }
        }

        const notasInternas = body.notas_internas !== undefined
            ? String(body.notas_internas || '').trim().slice(0, 2000)
            : curr.notas_internas;

        let tareaVinculadaId = curr.tarea_vinculada_id;
        if (body.tarea_vinculada_id !== undefined) {
            if (body.tarea_vinculada_id === null || body.tarea_vinculada_id === '') {
                tareaVinculadaId = null;
            } else {
                const tId = parseInt(body.tarea_vinculada_id, 10);
                if (Number.isFinite(tId) && tId > 0) tareaVinculadaId = tId;
            }
        }

        const atendidoPor = String(body.atendido_por || req.session?.usuario?.nombre || 'Operador').trim().slice(0, 80);

        let subgrupoComercial = curr.subgrupo_comercial || subgrupoDefaultDesdePerfil(curr.perfil);
        let calificadoManual = Boolean(curr.calificado_manual);
        let calificadoPor = curr.calificado_por || null;
        let calificadoAt = curr.calificado_at || null;
        let crmCategoria = curr.crm_categoria || null;
        let crmSync = null;
        const cambiaSubgrupo = body.subgrupo_comercial !== undefined;

        if (cambiaSubgrupo) {
            const sg = String(body.subgrupo_comercial || '').trim().toUpperCase();
            if (!SUBGRUPOS_COMERCIALES_VALIDOS[sg]) {
                return res.status(400).json({ success: false, error: 'Subgrupo comercial inválido.' });
            }
            subgrupoComercial = sg;
            calificadoManual = true;
            calificadoPor = atendidoPor;
            calificadoAt = new Date().toISOString();

            // Sincronización segura con crm_whatsapp_chats (2 reglas estrictas)
            if (!curr.telefono_canonico) {
                crmSync = { synced: false, motivo: 'SIN_CHAT_CRM' };
            } else {
                const chRes = await pool.query(
                    `SELECT id, categoria_contacto, bunker_cliente_id, modo_privacidad
                     FROM public.crm_whatsapp_chats
                     WHERE telefono_normalizado = $1
                     ORDER BY updated_at DESC
                     LIMIT 1`,
                    [curr.telefono_canonico]
                );
                if (chRes.rowCount === 0) {
                    crmSync = { synced: false, motivo: 'SIN_CHAT_CRM' };
                } else {
                    const chat = chRes.rows[0];
                    if (String(chat.categoria_contacto || '').toUpperCase() === 'CLIENTE_BUNKER' || chat.bunker_cliente_id != null) {
                        crmSync = { synced: false, motivo: 'CLIENTE_BUNKER_PROTEGIDO', chat_id: chat.id };
                    } else if (sg === 'NO_CALIFICA') {
                        crmSync = { synced: false, motivo: 'NO_CALIFICA_NO_OCULTA_CRM', chat_id: chat.id };
                    } else {
                        const categoriaNueva = sg === 'EMPRENDER_NODO' ? 'PROSPECTO_NODO' : 'PROSPECTO';
                        await pool.query(
                            `UPDATE public.crm_whatsapp_chats
                             SET categoria_contacto = $1::text,
                                 modo_privacidad = 'ACTIVO',
                                 categoria_manual = TRUE,
                                 updated_at = NOW()
                             WHERE id = $2`,
                            [categoriaNueva, chat.id]
                        );
                        crmCategoria = categoriaNueva;
                        crmSync = {
                            synced: true,
                            chat_id: chat.id,
                            categoria_anterior: chat.categoria_contacto,
                            categoria_nueva: categoriaNueva
                        };
                    }
                }
            }
        }

        const upd = await pool.query(
            `UPDATE public.web_consultas_contacto
             SET carpeta = $1::text,
                 estado_gestion = $2::text,
                 destacado = $3::boolean,
                 leido = $4::boolean,
                 despejado_pizarra = $5::boolean,
                 fecha_seguimiento = $6::timestamptz,
                 notas_internas = $7::text,
                 tarea_vinculada_id = $8::bigint,
                 atendido_at = CASE WHEN $2::text IN ('ATENDIDO', 'DESCARTADO') THEN COALESCE(atendido_at, NOW()) WHEN $2::text = 'PENDIENTE' THEN NULL ELSE atendido_at END,
                 atendido_por = CASE WHEN $2::text IN ('ATENDIDO', 'DESCARTADO') THEN $9::text WHEN $2::text = 'PENDIENTE' THEN NULL ELSE atendido_por END,
                 subgrupo_comercial = $10::text,
                 calificado_manual = $11::boolean,
                 calificado_por = $12::text,
                 calificado_at = $13::timestamptz,
                 crm_categoria = $14::text
             WHERE id = $15
             RETURNING id, codigo_consulta, carpeta, estado_gestion, destacado, leido, despejado_pizarra,
                       fecha_seguimiento, notas_internas, tarea_vinculada_id, atendido_at, atendido_por,
                       subgrupo_comercial, calificado_manual, calificado_por, calificado_at, crm_categoria`,
            [
                carpeta,
                estadoGestion,
                destacado,
                leido,
                despejadoPizarra,
                fechaSeguimiento,
                notasInternas,
                tareaVinculadaId,
                atendidoPor,
                subgrupoComercial,
                calificadoManual,
                calificadoPor,
                calificadoAt,
                crmCategoria,
                id
            ]
        );

        return res.json({ success: true, consulta: upd.rows[0], ...(crmSync ? { crm_sync: crmSync } : {}) });
    } catch (err) {
        console.error('❌ [BANDEJA-WEB] Error PATCH /bandeja-web/consultas/:id:', err.message);
        return res.status(500).json({ success: false, error: 'No se pudo actualizar la consulta.' });
    }
});

/**
 * POST /api/bandeja-web/consultas/:id/crear-prospecto
 * Atajo en 1 clic: pasa una consulta (habitualmente MAYORISTA_B2B) a public.bunker_prospectos.
 */
router.post('/bandeja-web/consultas/:id/crear-prospecto', async (req, res) => {
    try {
        await asegurarEsquemaWebConsultas(pool);
        const id = parseInt(req.params.id, 10);
        if (!Number.isFinite(id) || id <= 0) {
            return res.status(400).json({ success: false, error: 'ID de consulta inválido.' });
        }

        const qCurr = await pool.query(`SELECT * FROM public.web_consultas_contacto WHERE id = $1 LIMIT 1`, [id]);
        if (qCurr.rowCount === 0) {
            return res.status(404).json({ success: false, error: 'Consulta web no encontrada.' });
        }
        const curr = qCurr.rows[0];
        const telDigits = String(curr.telefono_canonico || curr.telefono_raw || '').replace(/\D/g, '');
        const telSuffix10 = telDigits.length >= 10 ? telDigits.slice(-10) : '';
        const emailLower = String(curr.email || '').trim().toLowerCase();

        // 1. Idempotencia: ¿ya está vinculado o matchea un prospecto activo?
        if (curr.prospecto_vinculado_id) {
            const pVin = await pool.query(
                `SELECT id, codigo_prospecto, nombre_fantasia, estado FROM public.bunker_prospectos WHERE id = $1 LIMIT 1`,
                [curr.prospecto_vinculado_id]
            );
            if (pVin.rowCount > 0) {
                return res.json({ success: true, ya_existia: true, prospecto: pVin.rows[0] });
            }
        }

        if (telSuffix10 || emailLower) {
            const matchRes = await pool.query(
                `SELECT id, codigo_prospecto, nombre_fantasia, estado
                 FROM public.bunker_prospectos
                 WHERE COALESCE(activo, TRUE) = TRUE
                   AND (
                       ($1::text <> '' AND LENGTH(REGEXP_REPLACE(COALESCE(telefono_whatsapp, ''), '\\D', '', 'g')) >= 10
                        AND RIGHT(REGEXP_REPLACE(COALESCE(telefono_whatsapp, ''), '\\D', '', 'g'), 10) = $1::text)
                       OR ($2::text <> '' AND LOWER(TRIM(COALESCE(email, ''))) = $2::text)
                   )
                 ORDER BY updated_at DESC NULLS LAST, id DESC
                 LIMIT 1`,
                [telSuffix10, emailLower]
            );
            if (matchRes.rowCount > 0) {
                const exist = matchRes.rows[0];
                await pool.query(
                    `UPDATE public.web_consultas_contacto SET prospecto_vinculado_id = $1::integer WHERE id = $2`,
                    [exist.id, id]
                ).catch(() => {});
                return res.json({ success: true, ya_existia: true, prospecto: exist });
            }
        }

        // 2. Protección duplicados Cliente Búnker
        if (curr.telefono_canonico) {
            const chB = await pool.query(
                `SELECT id FROM public.crm_whatsapp_chats
                 WHERE telefono_normalizado = $1
                   AND (categoria_contacto = 'CLIENTE_BUNKER' OR bunker_cliente_id IS NOT NULL)
                 LIMIT 1`,
                [curr.telefono_canonico]
            );
            if (chB.rowCount > 0) {
                return res.status(409).json({
                    success: false,
                    ya_es_cliente_bunker: true,
                    error: 'Este contacto ya figura como Cliente Búnker activo.'
                });
            }
        }
        if (telSuffix10 || emailLower) {
            const cliB = await pool.query(
                `SELECT id, cliente_nombre FROM public.bunker_clientes
                 WHERE ($1::text <> '' AND LENGTH(REGEXP_REPLACE(COALESCE(whatsapp_facturas, ''), '\\D', '', 'g')) >= 10
                        AND RIGHT(REGEXP_REPLACE(COALESCE(whatsapp_facturas, ''), '\\D', '', 'g'), 10) = $1::text)
                    OR ($2::text <> '' AND LOWER(TRIM(COALESCE(email_facturas, ''))) = $2::text)
                    OR ($2::text <> '' AND LOWER(TRIM(COALESCE(email_portal, ''))) = $2::text)
                 LIMIT 1`,
                [telSuffix10, emailLower]
            );
            if (cliB.rowCount > 0) {
                return res.status(409).json({
                    success: false,
                    ya_es_cliente_bunker: true,
                    error: `Este contacto ya figura como Cliente Búnker activo (${cliB.rows[0].cliente_nombre || 'Búnker'}).`
                });
            }
        }

        // 3. Crear prospecto limpio vinculado (rubro y lista inferidos de forma determinista)
        const body = req.body || {};
        const infPreAlta = b2bSolicitudAltaService.inferirDatosPreAltaDesdeContextoWa({
            telefonoRaw: curr.telefono_canonico || curr.telefono_raw || '',
            contactoNombre: curr.nombre || '',
            consultaWeb: curr
        });
        const nombreFantasia = String(body.nombre_fantasia || curr.nombre || 'Comercio Web').trim().slice(0, 200);
        const rubro = String(body.rubro || infPreAlta.tipo_negocio || 'Dietética').trim().slice(0, 100);
        const localidad = String(body.localidad || infPreAlta.localidad || '').trim().slice(0, 100) || null;
        const listaSugeridaId = Number(body.lista_precios_sugerida_id || infPreAlta.lista_sugerida_id || 5) || 5;
        const atendidoPor = String(body.atendido_por || req.session?.usuario?.nombre || 'Operador').trim().slice(0, 80);
        const notasBase = [
            `Importado desde Bandeja Consultas Web (${curr.codigo_consulta})`,
            `Origen web: ${curr.pagina_origen || '/'} (${curr.perfil || 'mayorista'})`,
            curr.mensaje ? `Consulta: ${String(curr.mensaje).slice(0, 600)}` : ''
        ].filter(Boolean).join('\n');

        const nextCodRes = await pool.query(
            `SELECT COALESCE(MAX(CAST(SUBSTRING(codigo_prospecto FROM '^PROSP-(\\d+)$') AS INT)), 0) + 1 AS next_num
             FROM public.bunker_prospectos`
        );
        const nextNum = Number(nextCodRes.rows[0]?.next_num || 1);
        const codigoProspecto = `PROSP-${String(nextNum).padStart(3, '0')}`;

        const ins = await pool.query(
            `INSERT INTO public.bunker_prospectos (
                codigo_prospecto, origen_contacto, nombre_fantasia, rubro,
                localidad, contacto_nombre, contacto_rol, telefono_whatsapp, email,
                estado, lista_precios_sugerida_id, notas, creado_por, despejado_pizarra
            ) VALUES (
                $1::text, 'WEB_LAMDASER', $2::text, $3::text,
                $4::text, $5::text, 'DUEÑO', $6::text, $7::text,
                'CONTACTO_INICIAL', $10::int, $8::text, $9::text, TRUE
            )
            RETURNING id, codigo_prospecto, nombre_fantasia, rubro, estado, origen_contacto, lista_precios_sugerida_id`,
            [
                codigoProspecto,
                nombreFantasia,
                rubro,
                localidad,
                String(curr.nombre || '').trim().slice(0, 150) || null,
                curr.telefono_canonico || curr.telefono_raw || null,
                curr.email || null,
                notasBase,
                atendidoPor,
                listaSugeridaId
            ]
        );
        const prospecto = ins.rows[0];

        await pool.query(
            `UPDATE public.web_consultas_contacto
             SET prospecto_vinculado_id = $1::integer
             WHERE id = $2`,
            [prospecto.id, id]
        );

        return res.json({ success: true, ya_existia: false, prospecto });
    } catch (err) {
        console.error('❌ [BANDEJA-WEB] Error POST /crear-prospecto:', err.message);
        return res.status(500).json({ success: false, error: 'No se pudo crear el prospecto en Preventa.' });
    }
});

/**
 * POST /api/pizarra/consultas-web/:id/estado (retrocompatible)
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
        const despejarAuto = nuevoEstado === 'ATENDIDO' || nuevoEstado === 'DESCARTADO';

        const updRes = await pool.query(
            `UPDATE public.web_consultas_contacto
             SET estado_gestion = $1::text,
                 despejado_pizarra = CASE WHEN $5::boolean THEN TRUE ELSE FALSE END,
                 leido = CASE WHEN $5::boolean THEN TRUE ELSE leido END,
                 atendido_at = CASE WHEN $1::text IN ('ATENDIDO', 'DESCARTADO') THEN NOW() WHEN $1::text = 'PENDIENTE' THEN NULL ELSE atendido_at END,
                 atendido_por = CASE WHEN $1::text IN ('ATENDIDO', 'DESCARTADO') THEN $2::text WHEN $1::text = 'PENDIENTE' THEN NULL ELSE atendido_por END,
                 notas_internas = COALESCE($3::text, notas_internas)
             WHERE id = $4
             RETURNING id, codigo_consulta, telefono_canonico, estado_gestion, despejado_pizarra, leido, atendido_at, atendido_por, notas_internas`,
            [nuevoEstado, atendidoPor, notas, id, despejarAuto]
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
 * Despacho omnicanal directo desde backend (:3004 WhatsApp y/o Email SMTP),
 * guardando la respuesta en `historial_respuestas_json` de la Bandeja.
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
        const asuntoFinal = asuntoRaw || `Respuesta a tu consulta en LAMDA (Ref. ${row.codigo_consulta})`;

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
                            pushnameWa: row.nombre,
                            fromMe: true,
                            cuerpo: mensajeTexto,
                            tipoMensaje: 'chat',
                            ack: 1,
                            origenEnvio: 'bandeja_consultas_web'
                        });
                    } catch (crmErr) {
                        console.warn('[BANDEJA-WEB] No se pudo registrar respuesta WA en CRM:', crmErr.message);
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

        const simulated = Boolean(
            (resultados.whatsapp && resultados.whatsapp.simulated) ||
            (resultados.email && resultados.email.simulated)
        );
        const canalResumen = canalesOk.length === 2 ? 'ambos' : canalesOk[0];
        const prevHist = Array.isArray(row.historial_respuestas_json) ? row.historial_respuestas_json : [];
        const nuevoHist = [
            ...prevHist,
            {
                at: new Date().toISOString(),
                por: atendidoPor,
                canales: canalesOk,
                asunto: usarEmail ? asuntoFinal : null,
                mensaje: mensajeTexto,
                simulated,
                destinos: {
                    whatsapp: usarWa ? `+${telCanon}` : null,
                    email: usarEmail ? emailClean : null
                }
            }
        ];

        const upd = await pool.query(
            `UPDATE public.web_consultas_contacto
             SET ultima_respuesta_at = NOW(),
                 ultima_respuesta_canal = $1::text,
                 leido = TRUE,
                 despejado_pizarra = TRUE,
                 historial_respuestas_json = $5::jsonb,
                 estado_gestion = CASE WHEN $2::boolean THEN 'ATENDIDO' ELSE estado_gestion END,
                 atendido_at = CASE WHEN $2::boolean THEN NOW() ELSE atendido_at END,
                 atendido_por = CASE WHEN $2::boolean THEN $3::text ELSE atendido_por END
             WHERE id = $4
             RETURNING id, codigo_consulta, carpeta, estado_gestion, leido, despejado_pizarra,
                       atendido_at, atendido_por, ultima_respuesta_at, ultima_respuesta_canal, historial_respuestas_json`,
            [canalResumen, marcarAtendido, atendidoPor, row.id, JSON.stringify(nuevoHist)]
        );

        return res.json({
            success: true,
            simulated,
            resultados,
            consulta: upd.rows[0]
        });
    } catch (err) {
        console.error('❌ [BANDEJA-WEB] Error POST /responder:', err.message);
        return res.status(500).json({ success: false, error: 'Error al despachar la respuesta.' });
    }
});

/**
 * POST /api/bandeja-web/consultas/:id/asistente-sugerir
 * Ejecuta el MISMO cerebro comercial híbrido + verificación determinista de catálogo
 * para sugerir respuestas contextuales en Bandeja Web (principalmente consultas solo-Email).
 */
router.post('/bandeja-web/consultas/:id/asistente-sugerir', async (req, res) => {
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
        const body = req.body || {};
        const instruccionOperador = String(body.instruccion_operador || '').trim().slice(0, 300);
        const forzarRecalculo = Boolean(body.forzar_recalculo);
        const canalSalida = row.canal_preferido === 'email' ? 'email' : 'whatsapp';

        let preAlta = null;
        try {
            preAlta = await b2bSolicitudAltaService.prepararLinkAltaPersonalizadoProspecto({
                dbPool: pool,
                chatWaId: null,
                telefonoRaw: row.telefono_canonico || row.telefono_raw || '',
                contactoNombre: row.nombre || '',
                mensajes: [],
                consultaWeb: row
            });
        } catch (errPre) {
            console.warn('[BANDEJA-WEB] Aviso preparando pre-alta:', errPre.message);
        }

        const infFallback = b2bSolicitudAltaService.inferirDatosPreAltaDesdeContextoWa({
            telefonoRaw: row.telefono_canonico || row.telefono_raw || '',
            contactoNombre: row.nombre || '',
            consultaWeb: row
        });
        const listaIdEval = Number(preAlta?.lista_sugerida_id || infFallback.lista_sugerida_id || 5) || 5;
        const urlAlta = preAlta?.url_alta || 'https://portal.lamdaser.com/?alta=1';
        const rubroEval = preAlta?.rubro || infFallback.tipo_negocio || 'Dietética';

        const verificacionCatalogo = await whatsappCatalogoProspecto.verificarCatalogoParaProspecto({
            dbPool: pool,
            listaId: listaIdEval,
            consultaWeb: row,
            mensajesRecientes: [{ from_me: false, cuerpo: row.mensaje }]
        });

        let prospectoBunker = null;
        if (row.prospecto_vinculado_id) {
            const pRes = await pool.query(
                `SELECT id, codigo_prospecto, origen_contacto, nombre_fantasia, contacto_nombre, rubro, localidad, estado
                 FROM public.bunker_prospectos WHERE id = $1 LIMIT 1`,
                [row.prospecto_vinculado_id]
            ).catch(() => ({ rows: [] }));
            prospectoBunker = pRes.rows[0] || null;
        }

        const sgWeb = String(row.subgrupo_comercial || subgrupoDefaultDesdePerfil(row.perfil)).toUpperCase();
        const agenteObj = sgWeb === 'EMPRENDER_NODO'
            ? 'NODOS_RESPUESTA'
            : (sgWeb === 'PRODUCTOR_PROVEEDOR' ? 'PROVEEDOR_COMPRAS' : 'PROSPECTO_WEB_CALIFICACION');

        let sugerencia = null;
        try {
            const raz = await agenteHibridoLlm.razonarAsistenciaHibridaClienteWa({
                clienteNombre: row.nombre || 'Contacto',
                contactoNombre: row.nombre || '',
                apodoSugerido: row.nombre || '',
                mensajesRecientes: [{
                    from_me: false,
                    cuerpo: row.mensaje,
                    fecha_mensaje: row.created_at
                }],
                contextoWebProspecto: {
                    consulta_web: row,
                    prospecto_bunker: prospectoBunker
                },
                agenteObjetivo: agenteObj,
                instruccionOperador,
                categoriaContacto: sgWeb === 'EMPRENDER_NODO' ? 'PROSPECTO_NODO' : (sgWeb === 'PRODUCTOR_PROVEEDOR' ? 'PROVEEDOR' : 'PROSPECTO'),
                urlAltaPersonalizada: urlAlta,
                verificacionCatalogoProspecto: verificacionCatalogo,
                canalSalida,
                forzarRecalculo
            });

            sugerencia = {
                usando_ia_real: Boolean(raz.usando_ia_real),
                titulo_intencion: raz.titulo_intencion || '',
                explicacion_razonamiento: raz.explicacion_razonamiento || '',
                asunto_sugerido: raz.asunto_email || `Consulta en LAMDA (${row.codigo_consulta})`,
                opciones_respuesta: (raz.opciones_respuesta || []).map((op, i) => ({
                    id: op.id || `OPCION_${i + 1}`,
                    etiqueta_corta: op.etiqueta_corta || `Opción ${i + 1}`,
                    recomendada: Boolean(op.recomendada || i === 0),
                    texto: op.burbuja1_dialogo || ''
                })).filter((op) => op.texto)
            };
        } catch (llmErr) {
            console.warn('[BANDEJA-WEB] Fallback determinista de asistente (LLM no disponible):', llmErr.message);
            const nom = String(row.nombre || '').trim().split(/\s+/)[0] || '';
            const saludo = nom ? `Hola ${nom}, ` : 'Hola, ';
            const rubrosTxt = verificacionCatalogo.resumen_rubros_disponibles || 'frutos secos, semillas, harinas y cereales';
            let op1 = '';
            let op2 = '';
            if (verificacionCatalogo.estado_catalogo === 'NO_EN_CATALOGO_PIVOTE') {
                const falt = verificacionCatalogo.productos_faltantes.join(', ');
                op1 = `${saludo}no trabajo ${falt}, pero abasteciendo comercios sí manejo ${rubrosTxt}. Si te sirve te paso la lista mayorista para que mires todo lo que tengo. De qué local y zona me escribís?${canalSalida === 'email' ? ' Si preferís, dejame tu WhatsApp y coordinamos más rápido.' : ''}`;
                op2 = `${saludo}no trabajo ${falt}, pero tengo stock en ${rubrosTxt}. Podés cargar tu alta mayorista (CUIT, CUIL o DNI) en ${urlAlta} y te habilito la lista completa.`;
            } else if (sgWeb === 'PRODUCTOR_PROVEEDOR') {
                op1 = `${saludo}contame qué producto ofrecés, origen, volumen disponible y precio puesto en La Plata para evaluarlo.`;
                op2 = `${saludo}también podés cargar tus datos de productor en https://lamdaser.com/productores y te contacto a la brevedad.`;
            } else if (sgWeb === 'EMPRENDER_NODO') {
                op1 = `${saludo}contame en qué barrio o zona estás pensando arrancar y si ya tenés comunidad o local para explicarte cómo funciona.`;
                op2 = `${saludo}te dejo el detalle en https://lamdaser.com/emprender. Decime tu zona${canalSalida === 'email' ? ' y un WhatsApp' : ''} y lo charlamos.`;
            } else {
                op1 = `${saludo}trabajo por mayor en ${rubrosTxt}. Contame qué estás necesitando, qué tipo de local tenés y en qué zona estás${canalSalida === 'email' ? ' (y si querés dejame tu WhatsApp)' : ''}.`;
                op2 = `${saludo}podés completar tu alta mayorista con CUIT, CUIL o DNI en ${urlAlta} para que te habilite la lista actualizada.`;
            }
            sugerencia = {
                usando_ia_real: false,
                titulo_intencion: verificacionCatalogo.estado_catalogo === 'NO_EN_CATALOGO_PIVOTE' ? 'Pivote comercial' : 'Seguimiento de consulta',
                explicacion_razonamiento: 'Sugerencia determinista armada con catálogo real (sin IA externa).',
                asunto_sugerido: `Consulta en LAMDA (${row.codigo_consulta})`,
                opciones_respuesta: [
                    { id: 'OPCION_1', etiqueta_corta: verificacionCatalogo.estado_catalogo === 'NO_EN_CATALOGO_PIVOTE' ? 'Pivote + calificar' : 'Calificar en corto', recomendada: true, texto: op1 },
                    { id: 'OPCION_2', etiqueta_corta: 'Con Link de Alta', recomendada: false, texto: op2 }
                ]
            };
        }

        return res.json({
            success: true,
            canal_salida: canalSalida,
            sugerencia,
            verificacion_catalogo: verificacionCatalogo,
            pre_alta: {
                url_alta: urlAlta,
                rubro: rubroEval,
                lista_sugerida_id: listaIdEval,
                lista_sugerida_nombre: preAlta?.lista_sugerida_nombre || (listaIdEval === 7 ? 'Gastronomicos' : 'Dietetica')
            }
        });
    } catch (err) {
        console.error('❌ [BANDEJA-WEB] Error POST /asistente-sugerir:', err.message);
        return res.status(500).json({ success: false, error: 'No se pudo generar la sugerencia.' });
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
                 despejado_pizarra = TRUE,
                 updated_at = NOW()
             WHERE id = $1
               AND origen_contacto = 'PORTAL_B2B_SOLICITUD'
             RETURNING id, codigo_prospecto, estado, despejado_pizarra, updated_at`,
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
