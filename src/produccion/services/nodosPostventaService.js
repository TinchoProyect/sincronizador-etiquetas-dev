const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const http = require('http');
const sharp = require('sharp');
const db = require('../config/database');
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
    if (TIPOS_FEEDBACK.has(tipoUpper)) return tipoUpper;
    if (calificacion !== null && calificacion !== undefined && Number(calificacion) <= 3) {
        return 'RECLAMO';
    }
    if (motivo || fotoUrl) return 'RECLAMO';
    if (calificacion !== null && calificacion !== undefined && Number(calificacion) >= 4 && !comentario) {
        return 'ELOGIO';
    }
    return 'COMENTARIO';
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
        creado_en: r.creado_en
    }));
}

async function registrarFeedbackPostventa({ pedidoRow, payload = {} }) {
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
            const ins = await client.query(
                `INSERT INTO public.nodos_postventa_feedback
                    (nodo_id, pedido_vecino_id, tipo, motivo, calificacion, comentario, foto_url, estado)
                 VALUES ($1, $2, $3, $4, $5, $6, $7, 'PENDIENTE')
                 RETURNING *`,
                [pedidoRow.nodo_id, pedidoRow.id, tipo, motivo, calificacion, comentario, fotoUrl]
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

    // Disparo automático fuera de la transacción para no bloquear la confirmación si :3004 está lento
    if (feedbackCreado && (feedbackCreado.tipo === 'RECLAMO' || (feedbackCreado.calificacion !== null && Number(feedbackCreado.calificacion) <= 3))) {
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
                creado_en: feedbackCreado.creado_en
            }
            : null,
        alerta_gestor_wa: alertaWaInfo,
        historial
    };
}

async function obtenerResumenPostventaPorNodo(nodoId) {
    const { rows } = await db.query(
        `SELECT
            COUNT(*)::int AS total,
            COUNT(*) FILTER (WHERE estado <> 'RESUELTO')::int AS pendientes_total,
            COUNT(*) FILTER (WHERE estado <> 'RESUELTO' AND (tipo = 'RECLAMO' OR (calificacion IS NOT NULL AND calificacion <= 3)))::int AS reclamos_pendientes,
            COUNT(*) FILTER (WHERE estado = 'PENDIENTE' AND visto_gestor_at IS NULL)::int AS sin_leer_gestor,
            COUNT(*) FILTER (WHERE tipo = 'RECLAMO')::int AS total_reclamos,
            ROUND(AVG(calificacion) FILTER (WHERE calificacion IS NOT NULL), 2) AS promedio_calificacion
         FROM public.nodos_postventa_feedback
         WHERE nodo_id = $1`,
        [Number(nodoId)]
    );
    const r = rows[0] || {};
    return {
        total: Number(r.total || 0),
        pendientes_total: Number(r.pendientes_total || 0),
        reclamos_pendientes: Number(r.reclamos_pendientes || 0),
        sin_leer_gestor: Number(r.sin_leer_gestor || 0),
        total_reclamos: Number(r.total_reclamos || 0),
        promedio_calificacion: r.promedio_calificacion !== null && r.promedio_calificacion !== undefined
            ? Number(r.promedio_calificacion)
            : null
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
    const estado = String(filtros.estado || '').trim().toUpperCase();
    const tipo = String(filtros.tipo || '').trim().toUpperCase();
    const soloReclamos = filtros.solo_reclamos === true || filtros.solo_reclamos === 'true' || filtros.solo_reclamos === '1';

    const params = [Number(nodoId)];
    const where = ['f.nodo_id = $1'];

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

    const items = rows.map((r) => ({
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
        calificacion: r.calificacion !== null ? Number(r.calificacion) : null,
        comentario: r.comentario ? sanitizarMarcaBlancaPostventa(r.comentario) : null,
        foto_url: r.foto_url || null,
        estado: r.estado,
        nota_resolucion: r.nota_resolucion ? sanitizarMarcaBlancaPostventa(r.nota_resolucion) : null,
        resuelto_por: r.resuelto_por ? sanitizarMarcaBlancaPostventa(r.resuelto_por) : null,
        resuelto_at: r.resuelto_at || null,
        visto_gestor_at: r.visto_gestor_at || new Date().toISOString(),
        creado_en: r.creado_en,
        productos: itemsMap.get(Number(r.pedido_vecino_id)) || []
    }));

    return { resumen, items };
}

async function listarBandejaPostventaAdmin(filtros = {}) {
    const nodoId = filtros.nodo_id ? Number(filtros.nodo_id) : null;
    const estado = String(filtros.estado || '').trim().toUpperCase();
    const tipo = String(filtros.tipo || '').trim().toUpperCase();
    const soloReclamos = filtros.solo_reclamos === true || filtros.solo_reclamos === 'true' || filtros.solo_reclamos === '1';

    const params = [];
    const where = ['1=1'];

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
            COUNT(*) FILTER (WHERE estado <> 'RESUELTO')::int AS pendientes_total,
            COUNT(*) FILTER (WHERE estado <> 'RESUELTO' AND (tipo = 'RECLAMO' OR (calificacion IS NOT NULL AND calificacion <= 3)))::int AS reclamos_pendientes,
            COUNT(*) FILTER (WHERE estado = 'PENDIENTE' AND visto_lamda_at IS NULL)::int AS sin_leer_lamda,
            COUNT(*) FILTER (WHERE tipo = 'RECLAMO')::int AS total_reclamos,
            ROUND(AVG(calificacion) FILTER (WHERE calificacion IS NOT NULL), 2) AS promedio_calificacion
         FROM public.nodos_postventa_feedback`
    );

    const porNodoRes = await db.query(
        `SELECT
            f.nodo_id,
            nm.nombre_marca,
            COUNT(*) FILTER (WHERE f.estado <> 'RESUELTO')::int AS pendientes,
            COUNT(*) FILTER (WHERE f.estado <> 'RESUELTO' AND (f.tipo = 'RECLAMO' OR (f.calificacion IS NOT NULL AND f.calificacion <= 3)))::int AS reclamos_pendientes
         FROM public.nodos_postventa_feedback f
         JOIN public.nodos_maestro nm ON nm.id = f.nodo_id
         GROUP BY f.nodo_id, nm.nombre_marca
         ORDER BY pendientes DESC, nm.nombre_marca ASC`
    );

    const items = rows.map((r) => ({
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
        creado_en: r.creado_en,
        productos_lamda: itemsMap.get(Number(r.pedido_vecino_id)) || []
    }));

    const resRow = resumenRes.rows[0] || {};
    return {
        resumen: {
            total: Number(resRow.total || 0),
            pendientes_total: Number(resRow.pendientes_total || 0),
            reclamos_pendientes: Number(resRow.reclamos_pendientes || 0),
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

async function actualizarEstadoPostventa({ feedbackId, nodoId = null, estado, notaResolucion, actor = 'ADMIN_LAMDA', esGestor = false }) {
    const idInt = Number(feedbackId);
    if (!Number.isFinite(idInt) || idInt <= 0) {
        const err = new Error('ID de feedback inválido.');
        err.statusCode = 400;
        throw err;
    }

    const estadoUpper = String(estado || '').trim().toUpperCase();
    if (!ESTADOS_FEEDBACK.has(estadoUpper)) {
        const err = new Error('Estado inválido. Valores permitidos: PENDIENTE, EN_GESTION, RESUELTO.');
        err.statusCode = 400;
        throw err;
    }

    const nota = notaResolucion !== undefined && notaResolucion !== null
        ? String(notaResolucion).trim().slice(0, 1200)
        : null;

    const params = [idInt, estadoUpper, nota, normalizarTextoSimple(actor, 120) || (esGestor ? 'GESTOR_NODO' : 'ADMIN_LAMDA')];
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
         SET estado = $2::varchar,
             nota_resolucion = CASE WHEN $3::text IS NOT NULL THEN $3::text ELSE nota_resolucion END,
             resuelto_por = CASE WHEN $2::varchar = 'RESUELTO' THEN $4::varchar ELSE NULL END,
             resuelto_at = CASE WHEN $2::varchar = 'RESUELTO' THEN NOW() ELSE NULL END,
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
        actualizado_en: r.actualizado_en
    };
}

module.exports = {
    ETIQUETAS_MOTIVO,
    guardarFotoPostventaNodo,
    eliminarFotoPostventaNodoPorUrl,
    registrarFeedbackPostventa,
    listarFeedbackPublicoPorPedido,
    obtenerResumenPostventaPorNodo,
    listarBandejaPostventaGestor,
    listarBandejaPostventaAdmin,
    actualizarEstadoPostventa,
    sanitizarMarcaBlancaPostventa
};
