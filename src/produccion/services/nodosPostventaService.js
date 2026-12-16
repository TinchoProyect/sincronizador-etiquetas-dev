const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const http = require('http');
const sharp = require('sharp');
const db = require('../config/database');
const { asegurarEsquemaEtapa17PostventaOla1 } = require('../migrations/asegurarEsquemaEtapa17PostventaOla1');
const { obtenerDirectorioMediaNodos } = require('./nodosFotosService');
const {
    CANALES_COMUNICACION_NODOS,
    debeInterceptarComunicacionSandbox
} = require('../utils/nodosSandboxPolicy');

const TIPOS_FEEDBACK = new Set(['RECLAMO', 'COMENTARIO', 'SUGERENCIA', 'ELOGIO']);
const ESTADOS_FEEDBACK = new Set(['PENDIENTE', 'EN_GESTION', 'RESUELTO']);
const MOTIVOS_FEEDBACK = new Set([
    'PRODUCTO_DANADO',
    'FALTANTE',
    'DEMORA',
    'CALIDAD',
    'PRESENTACION',
    'ATENCION',
    'OTRO'
]);
const MOTIVOS_TALLER_LAMDA = new Set(['CALIDAD', 'FALTANTE', 'PRODUCTO_DANADO', 'PRESENTACION']);
const MOTIVOS_GESTOR_NODO = new Set(['DEMORA', 'ATENCION']);
const UMBRAL_RESENAS_VIDRIERA = 3;
const UMBRAL_PROMEDIO_VIDRIERA = 4.5;

let _esquemaPostventaOla1Listo = false;
let _ultimoAcusePostventaLab = null;

async function asegurarEsquemaPostventaOla1() {
    if (_esquemaPostventaOla1Listo) return;
    await asegurarEsquemaEtapa17PostventaOla1(null, { log: false });
    _esquemaPostventaOla1Listo = true;
}

function obtenerUltimoAcusePostventaLab() {
    return _ultimoAcusePostventaLab;
}

const ETIQUETAS_MOTIVO = {
    PRODUCTO_DANADO: 'Producto dañado o abierto',
    FALTANTE: 'Faltó un producto',
    DEMORA: 'Demora en la entrega',
    CALIDAD: 'Calidad del producto',
    PRESENTACION: 'Error en presentación / peso',
    ATENCION: 'Atención / comunicación',
    OTRO: 'Otro motivo'
};

function normalizarTextoSimple(val, maxLen = 2000) {
    if (val === null || val === undefined) return '';
    return String(val).replace(/\s+/g, ' ').trim().slice(0, maxLen);
}

function normalizarWhatsappAr(raw) {
    const digits = String(raw || '').replace(/\D/g, '');
    if (!digits) return null;
    if (digits.startsWith('549') && digits.length >= 12) return digits;
    if (digits.startsWith('54') && !digits.startsWith('549')) {
        const rest = digits.slice(2).replace(/^0+/, '');
        return rest.startsWith('9') ? `54${rest}` : `549${rest}`;
    }
    const sinCero = digits.replace(/^0+/, '');
    if (sinCero.length >= 10) return `549${sinCero}`;
    return digits;
}

function sanitizarMarcaBlancaPostventa(texto) {
    if (!texto) return '';
    return String(texto).replace(/\blamda\b/gi, 'Tienda');
}

function construirUrlMediaPostventaRelativa(fotoUrl) {
    const m = /^\/media\/nodos\/postventa\/(\d+)\/(pv_\d+_[a-f0-9]{16}\.webp)$/i.exec(String(fotoUrl || '').trim());
    if (!m) return null;
    return path.join(obtenerDirectorioMediaNodos(), 'postventa', m[1], m[2]);
}

async function guardarFotoPostventaNodo({ nodoId, pedidoVecinoId, fotoDataUrl }) {
    const raw = String(fotoDataUrl || '').trim();
    if (!raw) return null;

    let base64Part = raw;
    const dataUrlMatch = /^data:image\/[a-zA-Z0-9.+-]+;base64,(.+)$/i.exec(raw);
    if (dataUrlMatch) {
        base64Part = dataUrlMatch[1];
    } else if (raw.startsWith('data:')) {
        const err = new Error('El formato de la imagen adjunta no es válido.');
        err.statusCode = 400;
        throw err;
    }

    const inputBuffer = Buffer.from(base64Part, 'base64');
    if (!inputBuffer || inputBuffer.length === 0) {
        const err = new Error('La imagen adjunta está vacía.');
        err.statusCode = 400;
        throw err;
    }
    if (inputBuffer.length > 8 * 1024 * 1024) {
        const err = new Error('La imagen supera el máximo permitido (8 MB).');
        err.statusCode = 400;
        throw err;
    }

    let webpBuffer;
    try {
        webpBuffer = await sharp(inputBuffer)
            .rotate()
            .resize({ width: 1280, height: 1280, fit: 'inside', withoutEnlargement: true })
            .webp({ quality: 80 })
            .toBuffer();
    } catch (_) {
        const err = new Error('No pudimos procesar la imagen. Probá con JPG, PNG o WEBP.');
        err.statusCode = 400;
        throw err;
    }

    const nodoIdInt = Number(nodoId);
    const pedidoIdInt = Number(pedidoVecinoId);
    if (!Number.isFinite(nodoIdInt) || nodoIdInt <= 0 || !Number.isFinite(pedidoIdInt) || pedidoIdInt <= 0) {
        const err = new Error('Identificadores inválidos para guardar la foto.');
        err.statusCode = 400;
        throw err;
    }

    const dirDestino = path.join(obtenerDirectorioMediaNodos(), 'postventa', String(nodoIdInt));
    fs.mkdirSync(dirDestino, { recursive: true });
    const fileName = `pv_${pedidoIdInt}_${crypto.randomBytes(8).toString('hex')}.webp`;
    const fullPath = path.join(dirDestino, fileName);
    await fs.promises.writeFile(fullPath, webpBuffer);
    return `/media/nodos/postventa/${nodoIdInt}/${fileName}`;
}

async function eliminarFotoPostventaNodoPorUrl(fotoUrl) {
    const absPath = construirUrlMediaPostventaRelativa(fotoUrl);
    if (!absPath) return false;
    try {
        if (fs.existsSync(absPath)) {
            await fs.promises.unlink(absPath);
            return true;
        }
    } catch (_) {
        // Silencioso en limpieza
    }
    return false;
}

function enviarWhatsappViaFacturacion(numero, mensaje) {
    return new Promise((resolve) => {
        const payload = JSON.stringify({ destinatarios: numero, mensajeTexto: mensaje });
        const req = http.request(
            {
                hostname: '127.0.0.1',
                port: Number(process.env.FACTURACION_PORT || 3004),
                path: '/facturacion/whatsapp/enviar-mensaje',
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Content-Length': Buffer.byteLength(payload)
                },
                timeout: 12000
            },
            (res) => {
                let raw = '';
                res.on('data', (chunk) => { raw += chunk; });
                res.on('end', () => {
                    let parsed = null;
                    try { parsed = JSON.parse(raw); } catch (_) {}
                    const ok = res.statusCode >= 200 && res.statusCode < 300 && Boolean(parsed && parsed.success !== false);
                    const resultados = Array.isArray(parsed?.data?.resultados) ? parsed.data.resultados : [];
                    const esLab = String(process.env.LAMDA_MODO_LABORATORIO || '').trim().toLowerCase() === 'true' &&
                        String(process.env.DB_NAME || '').trim().toLowerCase() === 'etiquetas_pruebas';
                    const simulado = Boolean(
                        parsed?.simulated ||
                        parsed?.simulado ||
                        resultados.some(r => r && (
                            r.simulated ||
                            r.simulado ||
                            r.modoLaboratorio ||
                            r.modo_laboratorio ||
                            String(r.detalle || r.message || r.info || '').toLowerCase().includes('laboratorio')
                        ))
                    );
                    const redirigidoLab = Boolean(!simulado && esLab);
                    resolve({
                        ok,
                        statusCode: res.statusCode,
                        simulado,
                        redirigidoLab,
                        respuesta: parsed || raw
                    });
                });
            }
        );
        req.on('timeout', () => {
            req.destroy();
            resolve({ ok: false, error: 'TIMEOUT_WA_3004' });
        });
        req.on('error', (err) => {
            resolve({ ok: false, error: err.message || 'ERROR_CONEXION_WA_3004' });
        });
        req.write(payload);
        req.end();
    });
}

function resolverTipoFeedback({ tipoRaw, calificacion, motivo, comentario, fotoUrl }) {
    const tipoUpper = String(tipoRaw || '').trim().toUpperCase();
    if (tipoUpper === 'RECLAMO') return 'RECLAMO';
    if (calificacion !== null && calificacion !== undefined && Number(calificacion) <= 3) {
        return 'RECLAMO';
    }
    if (motivo || fotoUrl) return 'RECLAMO';
    if (tipoUpper === 'SUGERENCIA') return 'SUGERENCIA';
    if (calificacion !== null && calificacion !== undefined && Number(calificacion) >= 4) {
        return 'ELOGIO';
    }
    if (TIPOS_FEEDBACK.has(tipoUpper)) return tipoUpper;
    return 'COMENTARIO';
}

function resolverResponsablePostventa({ tipo, motivo, calificacion }) {
    const tUpper = String(tipo || '').trim().toUpperCase();
    const mUpper = String(motivo || '').trim().toUpperCase();
    const esReclamo = tUpper === 'RECLAMO' || (calificacion !== null && calificacion !== undefined && Number(calificacion) <= 3);
    if (!esReclamo) {
        return {
            codigo: 'NODO_POSITIVO',
            etiqueta_lamda: 'Experiencia positiva',
            etiqueta_gestor: 'Experiencia positiva'
        };
    }
    if (MOTIVOS_TALLER_LAMDA.has(mUpper)) {
        return {
            codigo: 'TALLER_LAMDA',
            etiqueta_lamda: 'Taller / Depósito LAMDA',
            etiqueta_gestor: 'Calidad / Empaque'
        };
    }
    if (MOTIVOS_GESTOR_NODO.has(mUpper)) {
        return {
            codigo: 'GESTOR_NODO',
            etiqueta_lamda: 'Gestor del Nodo',
            etiqueta_gestor: 'Entrega / Atención'
        };
    }
    return {
        codigo: 'COMPARTIDO',
        etiqueta_lamda: 'Revisión Gestor + LAMDA',
        etiqueta_gestor: 'Atención al cliente'
    };
}

function formatearNombreAnonimizadoResena(nombreRaw = '') {
    const limpio = normalizarTextoSimple(nombreRaw, 120);
    if (!limpio) return 'Cliente';
    const partes = limpio.split(' ').filter(Boolean);
    if (partes.length === 1) return partes[0];
    const nombre = partes[0];
    const inicialApellido = partes[partes.length - 1].charAt(0).toUpperCase();
    return inicialApellido ? `${nombre} ${inicialApellido}.` : nombre;
}

function extraerPrimerNombreCliente(nombreRaw = '') {
    const limpio = normalizarTextoSimple(nombreRaw, 80);
    if (!limpio) return 'Hola';
    return limpio.split(' ')[0] || 'Hola';
}

async function despacharEmailAcusePostventaMarcaBlanca({ pedidoRow, feedback, esReclamo }) {
    const {
        validarEmailBasico,
        obtenerConfigEmailAuth,
        esModoLaboratorioOtp,
        enviarCorreoMarcaBlancaGenerico,
        escaparHtmlEmail,
        colorHexSeguro,
        sanitizarNombreMarcaBlanca
    } = require('./nodosAuthOtpService');

    const emailRaw = String(pedidoRow.email_cliente || pedidoRow.vecino_email || '').trim();
    const valEm = emailRaw ? validarEmailBasico(emailRaw) : { ok: false };
    if (!valEm.ok) {
        await db.query(
            `UPDATE public.nodos_postventa_feedback
             SET acuse_cliente_canal = 'NINGUNO',
                 acuse_cliente_estado = 'SIN_EMAIL',
                 acuse_cliente_at = NOW()
             WHERE id = $1::bigint`,
            [feedback.id]
        ).catch(() => {});
        return { canal: 'NINGUNO', estado: 'SIN_EMAIL', email_enviado: false };
    }

    // Idempotencia: no duplicar acuses de la misma categoría dentro de 10 minutos para el mismo pedido
    const dupRes = await db.query(
        `SELECT id FROM public.nodos_postventa_feedback
         WHERE pedido_vecino_id = $1::bigint
           AND id <> $2::bigint
           AND acuse_cliente_canal = 'EMAIL_RESEND'
           AND acuse_cliente_estado IN ('ENVIADO', 'SIMULADO_LAB', 'SIMULADO_MODO_PRUEBA')
           AND acuse_cliente_at >= NOW() - INTERVAL '10 minutes'
           AND (tipo = 'RECLAMO') = $3::boolean
         LIMIT 1`,
        [pedidoRow.id, feedback.id, Boolean(esReclamo)]
    );
    if (dupRes.rows.length > 0) {
        await db.query(
            `UPDATE public.nodos_postventa_feedback
             SET acuse_cliente_canal = 'EMAIL_RESEND',
                 acuse_cliente_estado = 'OMITIDO_DUPLICADO',
                 acuse_cliente_at = NOW()
             WHERE id = $1::bigint`,
            [feedback.id]
        ).catch(() => {});
        return { canal: 'EMAIL_RESEND', estado: 'OMITIDO_DUPLICADO', email_enviado: false };
    }

    const emailCfg = obtenerConfigEmailAuth();
    const esLab = esModoLaboratorioOtp();
    const esSandbox = Boolean(pedidoRow.nodo_modo_prueba || pedidoRow.es_simulacion);
    const permitirRealLab = String(process.env.NODOS_AUTH_EMAIL_PERMITIR_REAL_LAB || '').trim().toLowerCase() === 'true';
    const forzarMock = Boolean(esLab ? !permitirRealLab : esSandbox);

    if (!emailCfg.activo && !forzarMock) {
        await db.query(
            `UPDATE public.nodos_postventa_feedback
             SET acuse_cliente_canal = 'NINGUNO',
                 acuse_cliente_estado = 'CANAL_NO_CONFIGURADO',
                 acuse_cliente_at = NOW()
             WHERE id = $1::bigint`,
            [feedback.id]
        ).catch(() => {});
        return { canal: 'NINGUNO', estado: 'CANAL_NO_CONFIGURADO', email_enviado: false };
    }

    const marcaLimpia = sanitizarNombreMarcaBlanca(pedidoRow.nombre_marca || 'Tu tienda');
    const marcaHtml = escaparHtmlEmail(marcaLimpia);
    const nombreCliente = extraerPrimerNombreCliente(pedidoRow.vecino_nombre || '');
    const nombreHtml = escaparHtmlEmail(nombreCliente);
    const codigoPedHtml = escaparHtmlEmail(pedidoRow.codigo_pedido || '');
    const stars = feedback.calificacion !== null && feedback.calificacion !== undefined ? Number(feedback.calificacion) : null;
    const temaVisual = pedidoRow.tema_visual || null;
    const paleta = (temaVisual && typeof temaVisual === 'object' && temaVisual.paleta) ? temaVisual.paleta : {};
    const accent = colorHexSeguro(paleta.terracota || paleta.primario || pedidoRow.color_primario, '#D36344');
    const bgWarm = colorHexSeguro(paleta.superficie_calida, '#F8FAFC');
    const textColor = colorHexSeguro(paleta.texto, '#0F172A');
    const mutedColor = colorHexSeguro(paleta.texto_secundario, '#475569');

    const prefijoPrueba = esSandbox ? '[Modo Prueba] ' : '';
    let subject = '';
    let textBody = '';
    let htmlInner = '';

    if (esReclamo) {
        const motivoLbl = feedback.motivo && ETIQUETAS_MOTIVO[feedback.motivo] ? ETIQUETAS_MOTIVO[feedback.motivo] : 'Seguimiento postventa';
        subject = `${prefijoPrueba}Recibimos tu reporte del pedido #${pedidoRow.codigo_pedido} · ${marcaLimpia}`;
        textBody = `${prefijoPrueba}Hola ${nombreCliente}, recibimos tu reporte sobre el pedido #${pedidoRow.codigo_pedido} en ${marcaLimpia} (${motivoLbl}). Nuestro equipo ya lo está revisando con prioridad para darte una respuesta a la brevedad.`;
        htmlInner = `
            <div style="background:#fffbeb;border:1px solid #fcd34d;border-radius:10px;padding:12px 14px;margin-bottom:14px;">
              <div style="font-size:13px;font-weight:800;color:#92400e;margin-bottom:4px;">Reporte registrado con prioridad</div>
              <div style="font-size:14px;font-weight:900;color:${textColor};">Pedido #${codigoPedHtml} · ${escaparHtmlEmail(motivoLbl)}</div>
            </div>
            <p style="margin:0 0 12px 0;font-size:14px;color:${textColor};line-height:1.5;">Hola <strong>${nombreHtml}</strong>,</p>
            <p style="margin:0 0 12px 0;font-size:14px;color:${mutedColor};line-height:1.5;">Queremos confirmarte que recibimos tu mensaje sobre tu entrega en <strong>${marcaHtml}</strong>${stars ? ` (calificación registrada: ${stars}/5★)` : ''}. Ya derivamos el caso a nuestro equipo de atención para revisarlo y contactarte a la brevedad.</p>
            ${feedback.comentario ? `<div style="padding:10px 12px;border-left:3px solid #d97706;background:${bgWarm};border-radius:8px;font-size:13px;color:${textColor};margin-bottom:12px;">"${escaparHtmlEmail(sanitizarMarcaBlancaPostventa(feedback.comentario))}"</div>` : ''}
            <p style="margin:0;font-size:12px;color:${mutedColor};line-height:1.5;">Podés seguir el estado de tu gestión desde el enlace de seguimiento de tu pedido.</p>`;
    } else {
        const estrellasTexto = stars ? ` (${stars}/5★)` : '';
        subject = `${prefijoPrueba}¡Gracias por tu opinión${estrellasTexto}! · ${marcaLimpia}`;
        textBody = `${prefijoPrueba}Hola ${nombreCliente}, ¡muchas gracias por confirmar la recepción de tu pedido #${pedidoRow.codigo_pedido} y dejarnos tu calificación${estrellasTexto} en ${marcaLimpia}!`;
        htmlInner = `
            <div style="text-align:center;margin-bottom:14px;">
              ${stars ? `<div style="font-size:24px;color:#f59e0b;letter-spacing:3px;margin-bottom:6px;">${'★'.repeat(stars)}${'☆'.repeat(Math.max(0, 5 - stars))}</div>` : ''}
              <h2 style="margin:0;font-size:18px;font-weight:900;color:${textColor};">¡Gracias, ${nombreHtml}!</h2>
            </div>
            <p style="margin:0 0 12px 0;font-size:14px;color:${mutedColor};line-height:1.5;text-align:center;">Registramos tu confirmación del pedido <strong style="color:${textColor};">#${codigoPedHtml}</strong> en <strong style="color:${textColor};">${marcaHtml}</strong>. Tu opinión nos ayuda a cuidar la calidad de cada entrega.</p>
            ${feedback.comentario ? `<div style="padding:10px 12px;border-left:3px solid ${accent};background:${bgWarm};border-radius:8px;font-size:13px;color:${textColor};margin-bottom:12px;text-align:center;">"${escaparHtmlEmail(sanitizarMarcaBlancaPostventa(feedback.comentario))}"</div>` : ''}
            <p style="margin:0;font-size:12px;color:${mutedColor};line-height:1.5;text-align:center;">¡Te esperamos en la próxima entrega!</p>`;
    }

    try {
        const env = await enviarCorreoMarcaBlancaGenerico({
            toEmail: valEm.email,
            nombreMarca: marcaLimpia,
            subject,
            htmlInner,
            textBody,
            modoPrueba: esSandbox,
            slug: pedidoRow.slug || pedidoRow.nm_slug || '',
            temaVisual,
            forzarMock,
            debugExtra: {
                canal: 'POSTVENTA_ACUSE',
                es_reclamo: Boolean(esReclamo),
                codigo_pedido: pedidoRow.codigo_pedido,
                calificacion: stars
            }
        });
        const estadoFinal = esLab ? 'SIMULADO_LAB' : (esSandbox ? 'SIMULADO_MODO_PRUEBA' : 'ENVIADO');
        if (forzarMock || env.transporte === 'MOCK_LAB') {
            _ultimoAcusePostventaLab = {
                ...(env.preview || {}),
                estado: estadoFinal,
                es_reclamo: Boolean(esReclamo),
                codigo_pedido: pedidoRow.codigo_pedido
            };
        }
        await db.query(
            `UPDATE public.nodos_postventa_feedback
             SET acuse_cliente_canal = 'EMAIL_RESEND',
                 acuse_cliente_estado = $2,
                 acuse_cliente_at = NOW()
             WHERE id = $1::bigint`,
            [feedback.id, estadoFinal]
        ).catch(() => {});
        return {
            canal: 'EMAIL_RESEND',
            estado: estadoFinal,
            email_enviado: estadoFinal === 'ENVIADO',
            simulado: Boolean(env.simulated_lab || env.simulated_modo_prueba || forzarMock)
        };
    } catch (err) {
        console.error(`❌ [PostventaEmail] Error enviando acuse #${pedidoRow.codigo_pedido}:`, err.message);
        await db.query(
            `UPDATE public.nodos_postventa_feedback
             SET acuse_cliente_canal = 'EMAIL_RESEND',
                 acuse_cliente_estado = 'ERROR_ENVIO',
                 acuse_cliente_at = NOW()
             WHERE id = $1::bigint`,
            [feedback.id]
        ).catch(() => {});
        return { canal: 'EMAIL_RESEND', estado: 'ERROR_ENVIO', email_enviado: false };
    }
}

function construirMensajeAlertaGestorMarcaBlanca({ pedido, feedback }) {
    const nombreMarca = sanitizarMarcaBlancaPostventa(pedido.nombre_marca || 'Tu tienda');
    const esReclamo = feedback.tipo === 'RECLAMO';
    const titulo = esReclamo
        ? `Nuevo reclamo postventa en ${nombreMarca}`
        : `Calificación baja (${feedback.calificacion}★) en ${nombreMarca}`;
    const lineas = [
        titulo,
        `Pedido: ${pedido.codigo_pedido}`,
        `Cliente: ${pedido.vecino_nombre || 'Comprador'}`
    ];
    if (pedido.vecino_telefono) {
        lineas.push(`Tel. cliente: ${pedido.vecino_telefono}`);
    }
    if (feedback.calificacion) {
        lineas.push(`Calificación: ${feedback.calificacion}/5 estrellas`);
    }
    if (feedback.motivo && ETIQUETAS_MOTIVO[feedback.motivo]) {
        lineas.push(`Motivo: ${ETIQUETAS_MOTIVO[feedback.motivo]}`);
    }
    if (MOTIVOS_TALLER_LAMDA.has(feedback.motivo)) {
        lineas.push('Ámbito: Calidad / Empaque (también visible en control central)');
    }
    if (feedback.comentario) {
        lineas.push(`Mensaje: "${sanitizarMarcaBlancaPostventa(feedback.comentario).slice(0, 320)}"`);
    }
    if (feedback.foto_url) {
        lineas.push('Incluye foto adjunta del paquete.');
    }
    lineas.push('Ingresá a tu Panel de Gestor > Opiniones y Reclamos para revisarlo y responder.');
    return sanitizarMarcaBlancaPostventa(lineas.join('\n'));
}

async function listarFeedbackPublicoPorPedido(pedidoVecinoId) {
    await asegurarEsquemaPostventaOla1();
    const { rows } = await db.query(
        `SELECT id,
                tipo,
                motivo,
                calificacion,
                comentario,
                foto_url,
                estado,
                nota_resolucion,
                resuelto_at,
                autoriza_publicacion,
                publicado_vidriera,
                acuse_cliente_canal,
                acuse_cliente_estado,
                creado_en
         FROM public.nodos_postventa_feedback
         WHERE pedido_vecino_id = $1
         ORDER BY creado_en DESC, id DESC
         LIMIT 25`,
        [Number(pedidoVecinoId)]
    );
    return rows.map((r) => ({
        id: Number(r.id),
        tipo: r.tipo,
        motivo: r.motivo || null,
        motivo_label: r.motivo ? (ETIQUETAS_MOTIVO[r.motivo] || r.motivo) : null,
        calificacion: r.calificacion !== null ? Number(r.calificacion) : null,
        comentario: r.comentario ? sanitizarMarcaBlancaPostventa(r.comentario) : null,
        foto_url: r.foto_url || null,
        estado: r.estado,
        nota_resolucion: r.nota_resolucion ? sanitizarMarcaBlancaPostventa(r.nota_resolucion) : null,
        resuelto_at: r.resuelto_at || null,
        autoriza_publicacion: Boolean(r.autoriza_publicacion),
        publicado_vidriera: Boolean(r.publicado_vidriera),
        acuse_cliente_canal: r.acuse_cliente_canal || null,
        acuse_cliente_estado: r.acuse_cliente_estado || null,
        creado_en: r.creado_en
    }));
}

async function registrarFeedbackPostventa({ pedidoRow, payload = {} }) {
    await asegurarEsquemaPostventaOla1();

    const actualizarAuthId = payload.actualizar_autorizacion_feedback_id
        ? Number(payload.actualizar_autorizacion_feedback_id)
        : null;
    if (Number.isFinite(actualizarAuthId) && actualizarAuthId > 0) {
        const autorizaVal = Boolean(payload.autoriza_publicacion);
        const updAuth = await db.query(
            `UPDATE public.nodos_postventa_feedback
             SET autoriza_publicacion = $3::boolean,
                 publicado_vidriera = CASE WHEN $3::boolean = false THEN false ELSE publicado_vidriera END,
                 actualizado_en = NOW()
             WHERE id = $1::bigint
               AND pedido_vecino_id = $2::bigint
               AND tipo <> 'RECLAMO'
               AND COALESCE(calificacion, 5) >= 4
             RETURNING *`,
            [actualizarAuthId, Number(pedidoRow.id), autorizaVal]
        );
        if (updAuth.rows.length === 0) {
            const err = new Error('No pudimos actualizar el permiso de publicación de esa opinión.');
            err.statusCode = 400;
            throw err;
        }
        const rf = updAuth.rows[0];
        const historial = await listarFeedbackPublicoPorPedido(pedidoRow.id);
        return {
            feedback: {
                id: Number(rf.id),
                tipo: rf.tipo,
                motivo: rf.motivo || null,
                calificacion: rf.calificacion !== null ? Number(rf.calificacion) : null,
                comentario: rf.comentario ? sanitizarMarcaBlancaPostventa(rf.comentario) : null,
                foto_url: rf.foto_url || null,
                estado: rf.estado,
                autoriza_publicacion: Boolean(rf.autoriza_publicacion),
                publicado_vidriera: Boolean(rf.publicado_vidriera),
                creado_en: rf.creado_en
            },
            alerta_gestor_wa: null,
            acuse_cliente: {
                canal: rf.acuse_cliente_canal || null,
                estado: rf.acuse_cliente_estado || null
            },
            historial
        };
    }

    const confirmarRecepcion = payload.confirmar_recepcion !== false;
    const calificacionRaw = payload.calificacion ?? payload.estrellas ?? null;
    let calificacion = null;
    if (calificacionRaw !== null && calificacionRaw !== undefined && calificacionRaw !== '') {
        calificacion = Number(calificacionRaw);
        if (!Number.isInteger(calificacion) || calificacion < 1 || calificacion > 5) {
            const err = new Error('La calificación debe ser un número entero entre 1 y 5.');
            err.statusCode = 400;
            throw err;
        }
    }

    const comentarioRaw = payload.comentario !== undefined && payload.comentario !== null
        ? String(payload.comentario).trim().slice(0, 1200)
        : '';
    const comentario = comentarioRaw || null;

    let motivo = null;
    if (payload.motivo !== undefined && payload.motivo !== null && String(payload.motivo).trim() !== '') {
        const mUpper = String(payload.motivo).trim().toUpperCase();
        motivo = MOTIVOS_FEEDBACK.has(mUpper) ? mUpper : 'OTRO';
    }

    let fotoUrl = null;
    if (payload.foto_data_url || payload.foto_base64) {
        fotoUrl = await guardarFotoPostventaNodo({
            nodoId: pedidoRow.nodo_id,
            pedidoVecinoId: pedidoRow.id,
            fotoDataUrl: payload.foto_data_url || payload.foto_base64
        });
    }

    const hayContenidoFeedback = calificacion !== null || comentario !== null || motivo !== null || fotoUrl !== null;
    const hayFeedbackNuevo = hayContenidoFeedback;

    if (!confirmarRecepcion && !hayFeedbackNuevo) {
        const err = new Error('Indicá una confirmación, calificación o mensaje antes de enviar.');
        err.statusCode = 400;
        throw err;
    }

    const tipo = hayFeedbackNuevo
        ? resolverTipoFeedback({
            tipoRaw: payload.tipo,
            calificacion,
            motivo,
            comentario,
            fotoUrl
        })
        : null;

    let feedbackCreado = null;
    let alertaWaInfo = null;

    const client = await db.connect();
    try {
        await client.query('BEGIN');

        if (confirmarRecepcion) {
            await client.query(
                `UPDATE public.nodos_pedidos_vecinos
                 SET cliente_confirmo_recepcion_at = COALESCE(cliente_confirmo_recepcion_at, NOW()),
                     updated_at = NOW()
                 WHERE id = $1`,
                [pedidoRow.id]
            );
        }

        if (calificacion !== null || comentario !== null) {
            await client.query(
                `UPDATE public.nodos_pedidos_vecinos
                 SET calificacion_estrellas = COALESCE($2, calificacion_estrellas),
                     calificacion_comentario = COALESCE($3, calificacion_comentario),
                     calificacion_at = CASE WHEN $2 IS NOT NULL OR $3 IS NOT NULL THEN NOW() ELSE calificacion_at END,
                     updated_at = NOW()
                 WHERE id = $1`,
                [pedidoRow.id, calificacion, comentario]
            );
        }

        if (hayFeedbackNuevo && tipo) {
            const esReclamoFeedback = tipo === 'RECLAMO' || (calificacion !== null && Number(calificacion) <= 3);
            const autorizaPub = !esReclamoFeedback && Boolean(payload.autoriza_publicacion);
            const ins = await client.query(
                `INSERT INTO public.nodos_postventa_feedback
                    (nodo_id, pedido_vecino_id, tipo, motivo, calificacion, comentario, foto_url, estado, autoriza_publicacion)
                 VALUES ($1, $2, $3, $4, $5, $6, $7, 'PENDIENTE', $8::boolean)
                 RETURNING *`,
                [pedidoRow.nodo_id, pedidoRow.id, tipo, motivo, calificacion, comentario, fotoUrl, autorizaPub]
            );
            feedbackCreado = ins.rows[0];
        }

        await client.query('COMMIT');
    } catch (err) {
        await client.query('ROLLBACK');
        if (fotoUrl) await eliminarFotoPostventaNodoPorUrl(fotoUrl);
        throw err;
    } finally {
        client.release();
    }

    const esReclamoPostventa = Boolean(
        feedbackCreado && (feedbackCreado.tipo === 'RECLAMO' || (feedbackCreado.calificacion !== null && Number(feedbackCreado.calificacion) <= 3))
    );

    // Disparo automático fuera de la transacción para no bloquear la confirmación si :3004 está lento
    if (feedbackCreado && esReclamoPostventa) {
        if (debeInterceptarComunicacionSandbox({
            esSimulacion: pedidoRow.es_simulacion,
            modoPruebaNodo: pedidoRow.nodo_modo_prueba,
            canal: CANALES_COMUNICACION_NODOS.OPERATIVO_POSTVENTA
        })) {
            await db.query(
                `UPDATE public.nodos_postventa_feedback
                 SET alerta_gestor_wa_enviada = FALSE,
                     alerta_gestor_wa_estado = 'SIMULADO_SANDBOX',
                     alerta_gestor_wa_at = NOW()
                 WHERE id = $1`,
                [feedbackCreado.id]
            );
            alertaWaInfo = { enviada: false, simulado: true, simulated_sandbox: true, estado: 'SIMULADO_SANDBOX' };
        } else {
            const telefonoGestor = normalizarWhatsappAr(pedidoRow.gestor_telefono);
            if (!telefonoGestor) {
                await db.query(
                    `UPDATE public.nodos_postventa_feedback
                     SET alerta_gestor_wa_enviada = FALSE,
                         alerta_gestor_wa_estado = 'SIN_TELEFONO_GESTOR',
                         alerta_gestor_wa_at = NOW()
                     WHERE id = $1`,
                    [feedbackCreado.id]
                );
                alertaWaInfo = { enviada: false, estado: 'SIN_TELEFONO_GESTOR' };
            } else {
                const mensaje = construirMensajeAlertaGestorMarcaBlanca({
                    pedido: pedidoRow,
                    feedback: feedbackCreado
                });
                const waRes = await enviarWhatsappViaFacturacion(telefonoGestor, mensaje);
                const estadoWa = waRes.ok
                    ? (waRes.simulado ? 'SIMULADO_LAB' : (waRes.redirigidoLab ? 'REDIRIGIDO_LAB' : 'ENVIADO'))
                    : `ERROR_${String(waRes.error || 'ENVIO').slice(0, 30)}`;
                await db.query(
                    `UPDATE public.nodos_postventa_feedback
                     SET alerta_gestor_wa_enviada = $2,
                         alerta_gestor_wa_estado = $3,
                         alerta_gestor_wa_at = NOW()
                     WHERE id = $1`,
                    [feedbackCreado.id, Boolean(waRes.ok), estadoWa]
                );
                alertaWaInfo = {
                    enviada: Boolean(waRes.ok),
                    simulado: Boolean(waRes.simulado),
                    redirigido_lab: Boolean(waRes.redirigidoLab),
                    estado: estadoWa
                };
            }
        }
    }

    let acuseClienteInfo = null;
    if (feedbackCreado) {
        acuseClienteInfo = await despacharEmailAcusePostventaMarcaBlanca({
            pedidoRow,
            feedback: feedbackCreado,
            esReclamo: esReclamoPostventa
        });
    }

    const historial = await listarFeedbackPublicoPorPedido(pedidoRow.id);
    return {
        feedback: feedbackCreado
            ? {
                id: Number(feedbackCreado.id),
                tipo: feedbackCreado.tipo,
                motivo: feedbackCreado.motivo || null,
                calificacion: feedbackCreado.calificacion !== null ? Number(feedbackCreado.calificacion) : null,
                comentario: feedbackCreado.comentario ? sanitizarMarcaBlancaPostventa(feedbackCreado.comentario) : null,
                foto_url: feedbackCreado.foto_url || null,
                estado: feedbackCreado.estado,
                autoriza_publicacion: Boolean(feedbackCreado.autoriza_publicacion),
                publicado_vidriera: Boolean(feedbackCreado.publicado_vidriera),
                creado_en: feedbackCreado.creado_en
            }
            : null,
        alerta_gestor_wa: alertaWaInfo,
        acuse_cliente: acuseClienteInfo,
        historial
    };
}

async function obtenerResumenPostventaPorNodo(nodoId) {
    await asegurarEsquemaPostventaOla1();
    const { rows } = await db.query(
        `SELECT
            COUNT(*)::int AS total,
            COUNT(*) FILTER (WHERE f.estado <> 'RESUELTO')::int AS pendientes_total,
            COUNT(*) FILTER (WHERE f.estado <> 'RESUELTO' AND (f.tipo = 'RECLAMO' OR (f.calificacion IS NOT NULL AND f.calificacion <= 3)))::int AS reclamos_pendientes,
            COUNT(*) FILTER (WHERE f.estado = 'PENDIENTE' AND f.visto_gestor_at IS NULL)::int AS sin_leer_gestor,
            COUNT(*) FILTER (WHERE f.tipo = 'RECLAMO')::int AS total_reclamos,
            COUNT(*) FILTER (WHERE f.autoriza_publicacion = true AND f.tipo <> 'RECLAMO' AND (f.calificacion IS NULL OR f.calificacion >= 4))::int AS autorizadas_publicacion,
            COUNT(*) FILTER (WHERE f.autoriza_publicacion = true AND f.publicado_vidriera = true AND f.tipo <> 'RECLAMO' AND COALESCE(f.calificacion, 0) >= 4)::int AS publicadas_vidriera,
            ROUND(AVG(f.calificacion) FILTER (WHERE f.calificacion IS NOT NULL), 2) AS promedio_calificacion
         FROM public.nodos_postventa_feedback f
         JOIN public.nodos_pedidos_vecinos npv ON npv.id = f.pedido_vecino_id
         WHERE f.nodo_id = $1
           AND COALESCE(npv.es_simulacion, false) = false`,
        [Number(nodoId)]
    );
    const r = rows[0] || {};
    return {
        total: Number(r.total || 0),
        pendientes_total: Number(r.pendientes_total || 0),
        reclamos_pendientes: Number(r.reclamos_pendientes || 0),
        sin_leer_gestor: Number(r.sin_leer_gestor || 0),
        total_reclamos: Number(r.total_reclamos || 0),
        autorizadas_publicacion: Number(r.autorizadas_publicacion || 0),
        publicadas_vidriera: Number(r.publicadas_vidriera || 0),
        promedio_calificacion: r.promedio_calificacion !== null && r.promedio_calificacion !== undefined
            ? Number(r.promedio_calificacion)
            : null
    };
}

async function obtenerResenasPublicasVidriera(nodoId) {
    await asegurarEsquemaPostventaOla1();
    const { rows } = await db.query(
        `SELECT
            f.id,
            f.calificacion,
            f.comentario,
            f.creado_en,
            npv.vecino_nombre
         FROM public.nodos_postventa_feedback f
         JOIN public.nodos_pedidos_vecinos npv ON npv.id = f.pedido_vecino_id
         WHERE f.nodo_id = $1::int
           AND COALESCE(npv.es_simulacion, false) = false
           AND f.autoriza_publicacion = true
           AND f.publicado_vidriera = true
           AND f.tipo <> 'RECLAMO'
           AND f.calificacion IS NOT NULL
           AND f.calificacion >= 4
           AND NULLIF(TRIM(COALESCE(f.comentario, '')), '') IS NOT NULL
         ORDER BY f.calificacion DESC, f.creado_en DESC, f.id DESC
         LIMIT 30`,
        [Number(nodoId)]
    );

    const total = rows.length;
    const promedio = total > 0
        ? Number((rows.reduce((acc, r) => acc + Number(r.calificacion || 0), 0) / total).toFixed(1))
        : null;
    const visible = total >= UMBRAL_RESENAS_VIDRIERA && promedio !== null && promedio >= UMBRAL_PROMEDIO_VIDRIERA;

    return {
        visible,
        total,
        promedio,
        umbral_minimo: UMBRAL_RESENAS_VIDRIERA,
        umbral_promedio: UMBRAL_PROMEDIO_VIDRIERA,
        items: visible
            ? rows.slice(0, 8).map((r) => ({
                id: Number(r.id),
                nombre_display: formatearNombreAnonimizadoResena(r.vecino_nombre),
                calificacion: Number(r.calificacion),
                comentario: sanitizarMarcaBlancaPostventa(r.comentario),
                creado_en: r.creado_en
            }))
            : []
    };
}

async function cargarItemsPorPedidos(pedidoIds, modoLamda = false) {
    if (!pedidoIds.length) return new Map();
    const { rows } = await db.query(
        `SELECT
            npi.pedido_id,
            npi.sku_nodo,
            npi.cantidad,
            npi.presentacion_etiqueta,
            npi.es_combo,
            COALESCE(
                NULLIF(TRIM(npi.nombre_vidriera_vecino), ''),
                NULLIF(TRIM(nog.nombre_vidriera_personalizado), ''),
                NULLIF(TRIM(npi.nombre_publico), '')
            ) AS nombre_vidriera,
            COALESCE(
                NULLIF(TRIM(ba.articulo_id), ''),
                NULLIF(TRIM(nac.articulo_bunker_origen_codigo), ''),
                npi.sku_nodo
            ) AS sku_lamda,
            COALESCE(
                NULLIF(TRIM(ba.descripcion_generada), ''),
                NULLIF(TRIM(nac.nomenclatura_bunker), ''),
                NULLIF(TRIM(ba.descripcion), ''),
                NULLIF(TRIM(npi.nombre_publico), '')
            ) AS nombre_oficial_lamda
         FROM public.nodos_pedidos_items npi
         JOIN public.nodos_pedidos_vecinos npv ON npv.id = npi.pedido_id
         LEFT JOIN public.nodos_articulos_catalogo nac ON nac.id = npi.articulo_catalogo_id
         LEFT JOIN public.bunker_articulos ba ON ba.articulo_id = nac.articulo_bunker_origen_codigo
         LEFT JOIN public.nodos_ofertas_gestor nog
                ON nog.nodo_id = npv.nodo_id AND nog.articulo_catalogo_id = npi.articulo_catalogo_id
         WHERE npi.pedido_id = ANY($1::bigint[])
         ORDER BY npi.id ASC`,
        [pedidoIds]
    );

    const mapa = new Map();
    for (const row of rows) {
        const pid = Number(row.pedido_id);
        if (!mapa.has(pid)) mapa.set(pid, []);
        const qty = Number(row.cantidad || 1);
        if (modoLamda) {
            const sku = row.sku_lamda || row.sku_nodo || '';
            const desc = row.nombre_oficial_lamda || '';
            mapa.get(pid).push({
                sku,
                nombre: desc,
                cantidad: qty,
                etiqueta: sku ? `[${sku}] ${desc}` : desc
            });
        } else {
            const nombreVid = sanitizarMarcaBlancaPostventa(row.nombre_vidriera || 'Producto');
            const pres = row.presentacion_etiqueta ? ` (${sanitizarMarcaBlancaPostventa(row.presentacion_etiqueta)})` : '';
            mapa.get(pid).push({
                nombre: `${nombreVid}${pres}`,
                cantidad: qty,
                etiqueta: `${qty}x ${nombreVid}${pres}`
            });
        }
    }
    return mapa;
}

async function listarBandejaPostventaGestor(nodoId, filtros = {}) {
    await asegurarEsquemaPostventaOla1();
    const estado = String(filtros.estado || '').trim().toUpperCase();
    const tipo = String(filtros.tipo || '').trim().toUpperCase();
    const soloReclamos = filtros.solo_reclamos === true || filtros.solo_reclamos === 'true' || filtros.solo_reclamos === '1';

    const params = [Number(nodoId)];
    const where = ['f.nodo_id = $1', 'COALESCE(npv.es_simulacion, false) = false'];

    if (ESTADOS_FEEDBACK.has(estado)) {
        params.push(estado);
        where.push(`f.estado = $${params.length}`);
    } else if (estado === 'ABIERTOS') {
        where.push(`f.estado <> 'RESUELTO'`);
    }

    if (TIPOS_FEEDBACK.has(tipo)) {
        params.push(tipo);
        where.push(`f.tipo = $${params.length}`);
    }

    if (soloReclamos) {
        where.push(`(f.tipo = 'RECLAMO' OR (f.calificacion IS NOT NULL AND f.calificacion <= 3))`);
    }

    const { rows } = await db.query(
        `SELECT
            f.id,
            f.nodo_id,
            f.pedido_vecino_id,
            f.tipo,
            f.motivo,
            f.calificacion,
            f.comentario,
            f.foto_url,
            f.estado,
            f.nota_resolucion,
            f.resuelto_por,
            f.resuelto_at,
            f.visto_gestor_at,
            f.alerta_gestor_wa_enviada,
            f.alerta_gestor_wa_estado,
            f.autoriza_publicacion,
            f.publicado_vidriera,
            f.moderado_por,
            f.moderado_at,
            f.acuse_cliente_canal,
            f.acuse_cliente_estado,
            f.acuse_cliente_at,
            f.creado_en,
            f.actualizado_en,
            npv.codigo_pedido,
            npv.vecino_nombre,
            npv.vecino_telefono,
            npv.modalidad_entrega,
            npv.fecha_entregado_vecino,
            npv.entregado_a_tercero,
            npv.entrega_tercero_json,
            npv.total_vecino
         FROM public.nodos_postventa_feedback f
         JOIN public.nodos_pedidos_vecinos npv ON npv.id = f.pedido_vecino_id
         WHERE ${where.join(' AND ')}
         ORDER BY
            CASE WHEN f.estado = 'PENDIENTE' THEN 0 WHEN f.estado = 'EN_GESTION' THEN 1 ELSE 2 END,
            CASE WHEN f.tipo = 'RECLAMO' OR (f.calificacion IS NOT NULL AND f.calificacion <= 3) THEN 0 ELSE 1 END,
            f.creado_en DESC
         LIMIT 150`,
        params
    );

    if (filtros.marcar_visto !== false && filtros.marcar_visto !== 'false' && rows.length > 0) {
        const idsSinLeer = rows.filter((r) => !r.visto_gestor_at).map((r) => Number(r.id));
        if (idsSinLeer.length > 0) {
            await db.query(
                `UPDATE public.nodos_postventa_feedback
                 SET visto_gestor_at = NOW()
                 WHERE id = ANY($1::bigint[]) AND nodo_id = $2 AND visto_gestor_at IS NULL`,
                [idsSinLeer, Number(nodoId)]
            );
        }
    }

    const pedidoIds = [...new Set(rows.map((r) => Number(r.pedido_vecino_id)))];
    const itemsMap = await cargarItemsPorPedidos(pedidoIds, false);
    const resumen = await obtenerResumenPostventaPorNodo(nodoId);

    const items = rows.map((r) => {
        const resp = resolverResponsablePostventa({
            tipo: r.tipo,
            motivo: r.motivo,
            calificacion: r.calificacion
        });
        return {
            id: Number(r.id),
            pedido_vecino_id: Number(r.pedido_vecino_id),
            codigo_pedido: r.codigo_pedido,
            vecino_nombre: r.vecino_nombre || 'Cliente',
            vecino_telefono: r.vecino_telefono || null,
            modalidad_entrega: r.modalidad_entrega || null,
            total_vecino: Number(r.total_vecino || 0),
            fecha_entregado_vecino: r.fecha_entregado_vecino || null,
            entregado_a_tercero: Boolean(r.entregado_a_tercero),
            entrega_tercero: r.entrega_tercero_json || null,
            tipo: r.tipo,
            motivo: r.motivo || null,
            motivo_label: r.motivo ? (ETIQUETAS_MOTIVO[r.motivo] || r.motivo) : null,
            responsable_codigo: resp.codigo,
            responsable_label: resp.etiqueta_gestor,
            calificacion: r.calificacion !== null ? Number(r.calificacion) : null,
            comentario: r.comentario ? sanitizarMarcaBlancaPostventa(r.comentario) : null,
            foto_url: r.foto_url || null,
            estado: r.estado,
            nota_resolucion: r.nota_resolucion ? sanitizarMarcaBlancaPostventa(r.nota_resolucion) : null,
            resuelto_por: r.resuelto_por ? sanitizarMarcaBlancaPostventa(r.resuelto_por) : null,
            resuelto_at: r.resuelto_at || null,
            visto_gestor_at: r.visto_gestor_at || new Date().toISOString(),
            autoriza_publicacion: Boolean(r.autoriza_publicacion),
            publicado_vidriera: Boolean(r.publicado_vidriera),
            moderado_por: r.moderado_por ? sanitizarMarcaBlancaPostventa(r.moderado_por) : null,
            moderado_at: r.moderado_at || null,
            acuse_cliente_canal: r.acuse_cliente_canal || null,
            acuse_cliente_estado: r.acuse_cliente_estado || null,
            creado_en: r.creado_en,
            productos: itemsMap.get(Number(r.pedido_vecino_id)) || []
        };
    });

    return { resumen, items };
}

async function listarBandejaPostventaAdmin(filtros = {}) {
    await asegurarEsquemaPostventaOla1();
    const nodoId = filtros.nodo_id ? Number(filtros.nodo_id) : null;
    const estado = String(filtros.estado || '').trim().toUpperCase();
    const tipo = String(filtros.tipo || '').trim().toUpperCase();
    const soloReclamos = filtros.solo_reclamos === true || filtros.solo_reclamos === 'true' || filtros.solo_reclamos === '1';
    const soloTaller = filtros.solo_taller === true || filtros.solo_taller === 'true' || filtros.solo_taller === '1';

    const params = [];
    const where = ['COALESCE(npv.es_simulacion, false) = false'];

    if (Number.isFinite(nodoId) && nodoId > 0) {
        params.push(nodoId);
        where.push(`f.nodo_id = $${params.length}`);
    }
    if (ESTADOS_FEEDBACK.has(estado)) {
        params.push(estado);
        where.push(`f.estado = $${params.length}`);
    } else if (estado === 'ABIERTOS') {
        where.push(`f.estado <> 'RESUELTO'`);
    }
    if (TIPOS_FEEDBACK.has(tipo)) {
        params.push(tipo);
        where.push(`f.tipo = $${params.length}`);
    }
    if (soloReclamos) {
        where.push(`(f.tipo = 'RECLAMO' OR (f.calificacion IS NOT NULL AND f.calificacion <= 3))`);
    }
    if (soloTaller) {
        where.push(`f.motivo = ANY(ARRAY['CALIDAD','FALTANTE','PRODUCTO_DANADO','PRESENTACION'])`);
    }

    const { rows } = await db.query(
        `SELECT
            f.*,
            nm.nombre_marca,
            nm.codigo_nodo,
            nm.slug AS nodo_slug,
            nm.gestor_nombre,
            nm.gestor_telefono,
            nm.bunker_cliente_id,
            nm.cliente_madre_bunker_id,
            npv.codigo_pedido,
            npv.vecino_nombre,
            npv.vecino_telefono,
            npv.vecino_email,
            npv.modalidad_entrega,
            npv.direccion_entrega,
            npv.total_vecino,
            npv.fecha_entregado_vecino,
            npv.entregado_a_tercero,
            npv.entrega_tercero_json
         FROM public.nodos_postventa_feedback f
         JOIN public.nodos_maestro nm ON nm.id = f.nodo_id
         JOIN public.nodos_pedidos_vecinos npv ON npv.id = f.pedido_vecino_id
         WHERE ${where.join(' AND ')}
         ORDER BY
            CASE WHEN f.estado = 'PENDIENTE' THEN 0 WHEN f.estado = 'EN_GESTION' THEN 1 ELSE 2 END,
            CASE WHEN f.tipo = 'RECLAMO' OR (f.calificacion IS NOT NULL AND f.calificacion <= 3) THEN 0 ELSE 1 END,
            f.creado_en DESC
         LIMIT 250`,
        params
    );

    if (filtros.marcar_visto !== false && filtros.marcar_visto !== 'false' && rows.length > 0) {
        const idsSinLeer = rows.filter((r) => !r.visto_lamda_at).map((r) => Number(r.id));
        if (idsSinLeer.length > 0) {
            await db.query(
                `UPDATE public.nodos_postventa_feedback
                 SET visto_lamda_at = NOW()
                 WHERE id = ANY($1::bigint[]) AND visto_lamda_at IS NULL`,
                [idsSinLeer]
            );
        }
    }

    const pedidoIds = [...new Set(rows.map((r) => Number(r.pedido_vecino_id)))];
    const itemsMap = await cargarItemsPorPedidos(pedidoIds, true);

    const resumenRes = await db.query(
        `SELECT
            COUNT(*)::int AS total,
            COUNT(*) FILTER (WHERE f.estado <> 'RESUELTO')::int AS pendientes_total,
            COUNT(*) FILTER (WHERE f.estado <> 'RESUELTO' AND (f.tipo = 'RECLAMO' OR (f.calificacion IS NOT NULL AND f.calificacion <= 3)))::int AS reclamos_pendientes,
            COUNT(*) FILTER (WHERE f.estado <> 'RESUELTO' AND f.motivo = ANY(ARRAY['CALIDAD','FALTANTE','PRODUCTO_DANADO','PRESENTACION']))::int AS reclamos_taller_pendientes,
            COUNT(*) FILTER (WHERE f.estado = 'PENDIENTE' AND f.visto_lamda_at IS NULL)::int AS sin_leer_lamda,
            COUNT(*) FILTER (WHERE f.tipo = 'RECLAMO')::int AS total_reclamos,
            ROUND(AVG(f.calificacion) FILTER (WHERE f.calificacion IS NOT NULL), 2) AS promedio_calificacion
         FROM public.nodos_postventa_feedback f
         JOIN public.nodos_pedidos_vecinos npv ON npv.id = f.pedido_vecino_id
         WHERE COALESCE(npv.es_simulacion, false) = false`
    );

    const porNodoRes = await db.query(
        `SELECT
            f.nodo_id,
            nm.nombre_marca,
            COUNT(*) FILTER (WHERE f.estado <> 'RESUELTO')::int AS pendientes,
            COUNT(*) FILTER (WHERE f.estado <> 'RESUELTO' AND (f.tipo = 'RECLAMO' OR (f.calificacion IS NOT NULL AND f.calificacion <= 3)))::int AS reclamos_pendientes
         FROM public.nodos_postventa_feedback f
         JOIN public.nodos_maestro nm ON nm.id = f.nodo_id
         JOIN public.nodos_pedidos_vecinos npv ON npv.id = f.pedido_vecino_id
         WHERE COALESCE(npv.es_simulacion, false) = false
         GROUP BY f.nodo_id, nm.nombre_marca
         ORDER BY pendientes DESC, nm.nombre_marca ASC`
    );

    const items = rows.map((r) => {
        const resp = resolverResponsablePostventa({
            tipo: r.tipo,
            motivo: r.motivo,
            calificacion: r.calificacion
        });
        return {
            id: Number(r.id),
            nodo_id: Number(r.nodo_id),
            nodo_nombre: r.nombre_marca,
            codigo_nodo: r.codigo_nodo,
            nodo_slug: r.nodo_slug,
            gestor_nombre: r.gestor_nombre || null,
            gestor_telefono: r.gestor_telefono || null,
            bunker_cliente_id: r.bunker_cliente_id ? Number(r.bunker_cliente_id) : null,
            cliente_madre_bunker_id: r.cliente_madre_bunker_id ? Number(r.cliente_madre_bunker_id) : null,
            pedido_vecino_id: Number(r.pedido_vecino_id),
            codigo_pedido: r.codigo_pedido,
            vecino_nombre: r.vecino_nombre || 'Comprador',
            vecino_telefono: r.vecino_telefono || null,
            vecino_email: r.vecino_email || null,
            modalidad_entrega: r.modalidad_entrega || null,
            direccion_entrega: r.direccion_entrega || null,
            total_vecino: Number(r.total_vecino || 0),
            fecha_entregado_vecino: r.fecha_entregado_vecino || null,
            entregado_a_tercero: Boolean(r.entregado_a_tercero),
            entrega_tercero: r.entrega_tercero_json || null,
            tipo: r.tipo,
            motivo: r.motivo || null,
            motivo_label: r.motivo ? (ETIQUETAS_MOTIVO[r.motivo] || r.motivo) : null,
            responsable_codigo: resp.codigo,
            responsable_label: resp.etiqueta_lamda,
            calificacion: r.calificacion !== null ? Number(r.calificacion) : null,
            comentario: r.comentario || null,
            foto_url: r.foto_url || null,
            estado: r.estado,
            nota_resolucion: r.nota_resolucion || null,
            resuelto_por: r.resuelto_por || null,
            resuelto_at: r.resuelto_at || null,
            visto_gestor_at: r.visto_gestor_at || null,
            visto_lamda_at: r.visto_lamda_at || new Date().toISOString(),
            alerta_gestor_wa_enviada: Boolean(r.alerta_gestor_wa_enviada),
            alerta_gestor_wa_estado: r.alerta_gestor_wa_estado || null,
            alerta_gestor_wa_at: r.alerta_gestor_wa_at || null,
            autoriza_publicacion: Boolean(r.autoriza_publicacion),
            publicado_vidriera: Boolean(r.publicado_vidriera),
            moderado_por: r.moderado_por || null,
            moderado_at: r.moderado_at || null,
            acuse_cliente_canal: r.acuse_cliente_canal || null,
            acuse_cliente_estado: r.acuse_cliente_estado || null,
            acuse_cliente_at: r.acuse_cliente_at || null,
            creado_en: r.creado_en,
            productos_lamda: itemsMap.get(Number(r.pedido_vecino_id)) || []
        };
    });

    const resRow = resumenRes.rows[0] || {};
    return {
        resumen: {
            total: Number(resRow.total || 0),
            pendientes_total: Number(resRow.pendientes_total || 0),
            reclamos_pendientes: Number(resRow.reclamos_pendientes || 0),
            reclamos_taller_pendientes: Number(resRow.reclamos_taller_pendientes || 0),
            sin_leer_lamda: Number(resRow.sin_leer_lamda || 0),
            total_reclamos: Number(resRow.total_reclamos || 0),
            promedio_calificacion: resRow.promedio_calificacion !== null && resRow.promedio_calificacion !== undefined
                ? Number(resRow.promedio_calificacion)
                : null
        },
        por_nodo: porNodoRes.rows.map((n) => ({
            nodo_id: Number(n.nodo_id),
            nombre_marca: n.nombre_marca,
            pendientes: Number(n.pendientes || 0),
            reclamos_pendientes: Number(n.reclamos_pendientes || 0)
        })),
        items
    };
}

async function actualizarEstadoPostventa({ feedbackId, nodoId = null, estado = null, notaResolucion, publicadoVidriera, actor = 'ADMIN_LAMDA', esGestor = false }) {
    await asegurarEsquemaPostventaOla1();
    const idInt = Number(feedbackId);
    if (!Number.isFinite(idInt) || idInt <= 0) {
        const err = new Error('ID de feedback inválido.');
        err.statusCode = 400;
        throw err;
    }

    const tieneCambioPub = publicadoVidriera !== undefined && publicadoVidriera !== null;
    let estadoUpper = null;
    if (estado !== undefined && estado !== null && String(estado).trim() !== '') {
        estadoUpper = String(estado).trim().toUpperCase();
        if (!ESTADOS_FEEDBACK.has(estadoUpper)) {
            const err = new Error('Estado inválido. Valores permitidos: PENDIENTE, EN_GESTION, RESUELTO.');
            err.statusCode = 400;
            throw err;
        }
    } else if (!tieneCambioPub) {
        const err = new Error('Indicá un estado o si deseás publicar u ocultar la reseña en vidriera.');
        err.statusCode = 400;
        throw err;
    }

    if (tieneCambioPub && Boolean(publicadoVidriera) === true) {
        const chkParams = [idInt];
        let chkNodo = '';
        if (nodoId !== null && nodoId !== undefined) {
            chkParams.push(Number(nodoId));
            chkNodo = ` AND nodo_id = $2::int`;
        }
        const chkRes = await db.query(
            `SELECT id, tipo, calificacion, autoriza_publicacion
             FROM public.nodos_postventa_feedback
             WHERE id = $1::bigint${chkNodo}
             LIMIT 1`,
            chkParams
        );
        if (chkRes.rows.length === 0) {
            const err = new Error('No se encontró el comentario o reclamo solicitado.');
            err.statusCode = 404;
            throw err;
        }
        const fRow = chkRes.rows[0];
        if (!fRow.autoriza_publicacion || fRow.tipo === 'RECLAMO' || (fRow.calificacion !== null && Number(fRow.calificacion) < 4)) {
            const err = new Error('Solo se pueden publicar en la vidriera reseñas positivas (4-5★) autorizadas expresamente por el comprador.');
            err.statusCode = 400;
            err.code = 'PUBLICACION_NO_AUTORIZADA';
            throw err;
        }
    }

    const nota = notaResolucion !== undefined && notaResolucion !== null
        ? String(notaResolucion).trim().slice(0, 1200)
        : null;
    const actorClean = normalizarTextoSimple(actor, 120) || (esGestor ? 'GESTOR_NODO' : 'ADMIN_LAMDA');
    const pubVal = tieneCambioPub ? Boolean(publicadoVidriera) : null;

    const params = [idInt, estadoUpper, nota, actorClean, pubVal];
    let nodoWhere = '';
    if (nodoId !== null && nodoId !== undefined) {
        params.push(Number(nodoId));
        nodoWhere = ` AND nodo_id = $${params.length}::int`;
    }

    const marcaVistoSql = esGestor
        ? 'visto_gestor_at = COALESCE(visto_gestor_at, NOW()),'
        : 'visto_lamda_at = COALESCE(visto_lamda_at, NOW()),';

    const { rows } = await db.query(
        `UPDATE public.nodos_postventa_feedback
         SET estado = COALESCE($2::varchar, estado),
             nota_resolucion = CASE WHEN $3::text IS NOT NULL THEN $3::text ELSE nota_resolucion END,
             resuelto_por = CASE
                 WHEN $2::varchar = 'RESUELTO' THEN $4::varchar
                 WHEN $2::varchar IS NOT NULL THEN NULL
                 ELSE resuelto_por
             END,
             resuelto_at = CASE
                 WHEN $2::varchar = 'RESUELTO' THEN NOW()
                 WHEN $2::varchar IS NOT NULL THEN NULL
                 ELSE resuelto_at
             END,
             publicado_vidriera = CASE
                 WHEN $5::boolean IS NOT NULL THEN $5::boolean
                 ELSE publicado_vidriera
             END,
             moderado_por = CASE
                 WHEN $5::boolean IS NOT NULL THEN $4::varchar
                 ELSE moderado_por
             END,
             moderado_at = CASE
                 WHEN $5::boolean IS NOT NULL THEN NOW()
                 ELSE moderado_at
             END,
             ${marcaVistoSql}
             actualizado_en = NOW()
         WHERE id = $1::bigint${nodoWhere}
         RETURNING *`,
        params
    );

    if (rows.length === 0) {
        const err = new Error('No se encontró el comentario o reclamo solicitado.');
        err.statusCode = 404;
        throw err;
    }

    const r = rows[0];
    return {
        id: Number(r.id),
        nodo_id: Number(r.nodo_id),
        pedido_vecino_id: Number(r.pedido_vecino_id),
        tipo: r.tipo,
        estado: r.estado,
        nota_resolucion: esGestor && r.nota_resolucion ? sanitizarMarcaBlancaPostventa(r.nota_resolucion) : (r.nota_resolucion || null),
        resuelto_por: esGestor && r.resuelto_por ? sanitizarMarcaBlancaPostventa(r.resuelto_por) : (r.resuelto_por || null),
        resuelto_at: r.resuelto_at || null,
        autoriza_publicacion: Boolean(r.autoriza_publicacion),
        publicado_vidriera: Boolean(r.publicado_vidriera),
        moderado_por: esGestor && r.moderado_por ? sanitizarMarcaBlancaPostventa(r.moderado_por) : (r.moderado_por || null),
        moderado_at: r.moderado_at || null,
        actualizado_en: r.actualizado_en
    };
}

module.exports = {
    ETIQUETAS_MOTIVO,
    MOTIVOS_TALLER_LAMDA,
    MOTIVOS_GESTOR_NODO,
    UMBRAL_RESENAS_VIDRIERA,
    UMBRAL_PROMEDIO_VIDRIERA,
    asegurarEsquemaPostventaOla1,
    obtenerUltimoAcusePostventaLab,
    resolverTipoFeedback,
    resolverResponsablePostventa,
    formatearNombreAnonimizadoResena,
    guardarFotoPostventaNodo,
    eliminarFotoPostventaNodoPorUrl,
    registrarFeedbackPostventa,
    listarFeedbackPublicoPorPedido,
    obtenerResumenPostventaPorNodo,
    obtenerResenasPublicasVidriera,
    listarBandejaPostventaGestor,
    listarBandejaPostventaAdmin,
    actualizarEstadoPostventa,
    sanitizarMarcaBlancaPostventa
};
