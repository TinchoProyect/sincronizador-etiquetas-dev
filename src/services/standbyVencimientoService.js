'use strict';

/**
 * Servicio Centralizado de Vencimiento de Pedidos en Standby (TTL 5 días corridos)
 * Sistema LAMDA — Pizarra ↔ Presupuestos ↔ Sync Supabase ↔ Portal B2B
 *
 * Responsabilidades:
 * 1. Vencer y archivar presupuestos en Standby (> 5 días corridos o acción manual en Pizarra),
 *    EXCLUYENDO siempre pedidos de Nodos barriales (`nodos_pedidos_vecinos`).
 * 2. Construir y despachar avisos cortos por WhatsApp (motor interno :3004, protegido en Lab
 *    por `despacharMensajeWhatsappSeguro()`).
 *    NOTA META CLOUD API: hoy solo está aprobada la plantilla AUTHENTICATION `otp_acceso_tienda_v1`;
 *    cuando se apruebe una plantilla UTILITY (ej. `META_WA_STANDBY_VENCIDO_TEMPLATE_NAME`),
 *    puede conectarse aquí como alternativa para envíos fuera de ventana 24h.
 * 3. Mantener idempotencia estricta (transición SQL atómica) para que un mismo pedido
 *    jamás dispare dos avisos ni se pise una factura/confirmación posterior.
 */

const { despacharMensajeWhatsappSeguro } = require('../logistica/services/b2bWhatsappAuthService');
const {
    normalizarTelefonoCanonicoAR,
    parsearListaJsonContactos
} = require('../shared/whatsappPermisosService');
const crmWhatsappDb = require('./crmWhatsappDbService');

const STANDBY_TTL_DIAS = 5;
const MAX_DIAS_AVISO_AUTO_WA = 15;

let _ultimoBarridoAutoTs = 0;
const BARRIDO_AUTO_THROTTLE_MS = 10 * 60 * 1000; // 10 min

function esAutoAvisoWaActivo() {
    return String(process.env.STANDBY_AUTO_AVISO_WA || 'true').trim().toLowerCase() !== 'false';
}

function esNotaArchivadoCliente(nota) {
    return /^\[Archivado por cliente\]/i.test(String(nota || '').trim());
}

function limpiarPrimerNombreContacto(raw) {
    const limpio = String(raw || '').trim();
    if (!limpio) return '';
    // Si tiene formato "APELLIDO, NOMBRE" (ej. "RAMIREZ, JOSEFINA"), tomar el nombre después de la coma
    let cand = limpio;
    if (limpio.includes(',')) {
        const partes = limpio.split(',').map(p => p.trim()).filter(Boolean);
        if (partes.length >= 2) cand = partes[1];
    }
    const primero = cand.split(/\s+/)[0] || '';
    if (!/^[A-ZÁÉÍÓÚÜÑa-záéíóúüñ]{2,20}$/.test(primero)) return '';
    return primero.charAt(0).toUpperCase() + primero.slice(1).toLowerCase();
}

function formatearCodigoCortoPedido(presupuesto = {}) {
    const ext = String(presupuesto.id_presupuesto_ext || '').trim();
    if (ext && /^[0-9a-f]{8}-/i.test(ext)) {
        return ext.slice(0, 8).toUpperCase();
    }
    if (ext) return ext.toUpperCase();
    return String(presupuesto.id || '').trim();
}

/**
 * Mensaje ultra corto estilo Martín (cero palabras de relleno, cero ¿/¡, cero ":" fuera de URL).
 */
function construirTextoAvisoVencimientoStandby({ nombreContacto = '', codigoPedido = '', dias = STANDBY_TTL_DIAS } = {}) {
    const nom = limpiarPrimerNombreContacto(nombreContacto);
    const cod = String(codigoPedido || '').trim();
    const diasNum = Math.max(1, parseInt(dias, 10) || STANDBY_TTL_DIAS);
    const refPedido = cod ? ` (#${cod})` : '';
    const prefijo = nom ? `Hola ${nom}, tu pedido en espera${refPedido}` : `Tu pedido en espera${refPedido}`;
    return `${prefijo} venció tras ${diasNum} días y pasó a archivados. Cuando quieras podés reactivarlo a precios actuales en https://portal.lamdaser.com`;
}

function extraerContactosWaDesdeBunker(bunkerRow) {
    if (!bunkerRow) return [];
    const lista = parsearListaJsonContactos(bunkerRow.whatsapp_facturas);
    const resultado = [];
    const vistos = new Set();
    for (const c of lista) {
        const rawNum = c?.numero || c?.telefono || c?.whatsapp || (typeof c === 'string' ? c : '');
        const canon = normalizarTelefonoCanonicoAR(rawNum);
        if (!canon || canon.length < 10 || vistos.has(canon)) continue;
        vistos.add(canon);
        resultado.push({
            numero: canon,
            nombre: String(c?.nombre || '').trim(),
            cargo: String(c?.cargo || '').trim(),
            default: Boolean(c?.default || c?.default_factura || resultado.length === 0)
        });
    }
    resultado.sort((a, b) => Number(b.default) - Number(a.default));
    return resultado;
}

async function obtenerPresupuestoStandbyConCliente(dbPool, presupuestoId) {
    const idNum = parseInt(presupuestoId, 10);
    if (!Number.isFinite(idNum) || idNum <= 0) return null;

    const res = await dbPool.query(`
        SELECT
            p.id,
            p.id_presupuesto_ext,
            p.id_cliente,
            p.agente,
            p.estado,
            p.secuencia,
            p.nota,
            p.activo,
            COALESCE(p.archivado, false) AS archivado,
            p.factura_id,
            p.fecha,
            p.fecha_actualizacion,
            FLOOR(EXTRACT(EPOCH FROM (NOW() - COALESCE(p.fecha_actualizacion, p.fecha::timestamp))) / 86400)::int AS dias_antiguedad,
            COALESCE(NULLIF(TRIM(c.nombre || ' ' || COALESCE(c.apellido, '')), ''), NULLIF(TRIM(c.nombre), ''), bc.cliente_nombre, bc.razon_social, 'Cliente ' || p.id_cliente) AS cliente_nombre,
            bc.id AS bunker_cliente_id,
            bc.codigo_bunker_cliente,
            bc.cliente_nombre AS bunker_nombre,
            bc.whatsapp_facturas,
            EXISTS (
                SELECT 1 FROM public.nodos_pedidos_vecinos npv
                WHERE npv.presupuesto_id_local = p.id OR npv.codigo_pedido = p.id_presupuesto_ext
            ) AS es_nodo_barrial
        FROM public.presupuestos p
        LEFT JOIN public.clientes c ON c.cliente_id::text = LTRIM(TRIM(p.id_cliente), '0')
        LEFT JOIN public.bunker_clientes bc ON bc.codigo_bunker_cliente = p.id_cliente
            OR (bc.lomas_soft_id IS NOT NULL AND LTRIM(TRIM(bc.lomas_soft_id), '0') = LTRIM(TRIM(p.id_cliente), '0'))
        WHERE p.id = $1
        LIMIT 1
    `, [idNum]);

    return res.rows[0] || null;
}

async function obtenerPreviewAvisoStandby(dbPool, presupuestoId) {
    const row = await obtenerPresupuestoStandbyConCliente(dbPool, presupuestoId);
    if (!row) {
        return { ok: false, status: 404, error: 'Pedido en Standby no encontrado.' };
    }
    if (row.es_nodo_barrial) {
        return { ok: false, status: 400, error: 'Este pedido pertenece a un Nodo Barrial y se gestiona desde su ciclo de corte.' };
    }
    const contactos = extraerContactosWaDesdeBunker(row);
    const nomContacto = contactos[0]?.nombre || row.cliente_nombre || '';
    const codigoCorto = formatearCodigoCortoPedido(row);
    const dias = Math.max(1, Number(row.dias_antiguedad || STANDBY_TTL_DIAS));
    const mensajeSugerido = construirTextoAvisoVencimientoStandby({
        nombreContacto: nomContacto,
        codigoPedido: codigoCorto,
        dias: Math.max(STANDBY_TTL_DIAS, dias)
    });

    return {
        ok: true,
        presupuesto: {
            id: row.id,
            id_presupuesto_ext: row.id_presupuesto_ext,
            codigo_corto: codigoCorto,
            id_cliente: row.id_cliente,
            cliente_nombre: row.cliente_nombre,
            estado: row.estado,
            secuencia: row.secuencia,
            archivado: Boolean(row.archivado),
            es_archivado_cliente: esNotaArchivadoCliente(row.nota),
            dias_antiguedad: Math.max(0, Number(row.dias_antiguedad || 0)),
            origen: row.agente === 'Portal B2B' ? 'Portal B2B' : 'Local'
        },
        contactos_whatsapp: contactos,
        mensaje_sugerido: mensajeSugerido
    };
}

/**
 * Transiciona atómicamente un presupuesto en Standby a `Vencido` + `archivado = true`.
 * Opcionalmente despacha el aviso corto por WhatsApp (blindado en Lab).
 */
async function vencerPresupuestoStandby({
    dbPool,
    presupuestoId,
    motivo = 'VENCIDO_TTL_5D',
    usuario = 'Sistema',
    enviarAvisoWa = false,
    telefonoOverride = '',
    mensajePersonalizado = ''
} = {}) {
    const idNum = parseInt(presupuestoId, 10);
    if (!Number.isFinite(idNum) || idNum <= 0) {
        return { ok: false, status: 400, error: 'ID de presupuesto inválido.' };
    }

    const updRes = await dbPool.query(`
        UPDATE public.presupuestos p
        SET estado = 'Vencido',
            secuencia = 'Vencido',
            archivado = true,
            nota = CASE
                WHEN COALESCE(p.nota, '') ILIKE '%[Vencido%' THEN p.nota
                ELSE TRIM(CONCAT(
                    COALESCE(p.nota, ''),
                    CASE WHEN NULLIF(TRIM(COALESCE(p.nota, '')), '') IS NOT NULL THEN ' · ' ELSE '' END,
                    '[Vencido ', TO_CHAR(NOW() AT TIME ZONE 'America/Argentina/Buenos_Aires', 'DD/MM/YYYY'), ']'
                ))
            END,
            fecha_actualizacion = NOW()
        WHERE p.id = $1
          AND p.activo = true
          AND COALESCE(p.archivado, false) = false
          AND p.factura_id IS NULL
          AND (p.estado IN ('Sin Confirmar', 'Standby') OR p.secuencia = 'Standby')
          AND NOT EXISTS (
              SELECT 1 FROM public.nodos_pedidos_vecinos npv
              WHERE npv.presupuesto_id_local = p.id OR npv.codigo_pedido = p.id_presupuesto_ext
          )
        RETURNING p.*
    `, [idNum]);

    if (updRes.rowCount === 0) {
        return {
            ok: false,
            status: 409,
            ya_vencido_o_inexistente: true,
            error: 'El pedido ya fue vencido, confirmado, facturado o pertenece a un Nodo Barrial.'
        };
    }

    const presVencido = updRes.rows[0];
    let avisoWa = { enviado: false, simulated: false, omitido: true, motivo: 'no_solicitado' };

    if (enviarAvisoWa) {
        try {
            const infoCli = await obtenerPresupuestoStandbyConCliente(dbPool, presVencido.id);
            const contactos = extraerContactosWaDesdeBunker(infoCli);
            const telCanon = normalizarTelefonoCanonicoAR(
                telefonoOverride || (contactos[0]?.numero || '')
            );
            if (!telCanon || telCanon.length < 10) {
                avisoWa = { enviado: false, simulated: false, omitido: true, motivo: 'sin_telefono_valido' };
            } else {
                const nomContacto = contactos.find(c => c.numero === telCanon)?.nombre
                    || contactos[0]?.nombre
                    || infoCli?.cliente_nombre
                    || '';
                const codigoCorto = formatearCodigoCortoPedido(presVencido);
                const textoFinal = String(mensajePersonalizado || '').trim()
                    || construirTextoAvisoVencimientoStandby({
                        nombreContacto: nomContacto,
                        codigoPedido: codigoCorto,
                        dias: STANDBY_TTL_DIAS
                    });

                const waRes = await despacharMensajeWhatsappSeguro({
                    telefonoCanonico: telCanon,
                    mensajeTexto: textoFinal
                });
                avisoWa = {
                    enviado: Boolean(waRes?.ok),
                    simulated: Boolean(waRes?.simulated),
                    destino: `+${telCanon}`,
                    mensaje: textoFinal,
                    error: waRes?.ok ? null : (waRes?.error || 'Error enviando WhatsApp')
                };
                if (waRes?.ok) {
                    try {
                        await crmWhatsappDb.asegurarTablasCrmWhatsapp();
                        await crmWhatsappDb.registrarMensajeWhatsapp({
                            msgId: `standby_venc_${presVencido.id}_${Date.now()}`,
                            chatId: `${telCanon}@c.us`,
                            telefono: telCanon,
                            pushnameWa: nomContacto || infoCli?.cliente_nombre || '',
                            fromMe: true,
                            cuerpo: textoFinal,
                            tipoMensaje: 'chat',
                            ack: 1,
                            origenEnvio: 'lamda_aviso_standby_vencido'
                        });
                    } catch (crmErr) {
                        console.warn('[STANDBY-VENCIMIENTO] No se pudo registrar aviso en CRM WA:', crmErr.message);
                    }
                }
            }
        } catch (waErr) {
            avisoWa = {
                enviado: false,
                simulated: false,
                omitido: false,
                error: waErr.message
            };
        }
    }

    console.log(`⏱️ [STANDBY-VENCIMIENTO] Presupuesto #${presVencido.id} (${motivo}) vencido/archivado por ${usuario}. WA=${avisoWa.enviado ? (avisoWa.simulated ? 'SIMULADO' : 'ENVIADO') : 'NO'}`);
    return {
        ok: true,
        presupuesto: presVencido,
        aviso_wa: avisoWa
    };
}

/**
 * Barre automáticamente todos los Standby (y Archivados por cliente) que superaron TTL días.
 * - Vence y archiva TODOS los no-Nodo vencidos.
 * - Solo envía aviso automático de WhatsApp cuando:
 *   1) STANDBY_AUTO_AVISO_WA !== 'false' (y enviarAvisoAuto !== false)
 *   2) NO fue archivado voluntariamente por el cliente (`[Archivado por cliente]`)
 *   3) Vino del Portal B2B (`agente = 'Portal B2B'`)
 *   4) Tiene <= 15 días de antigüedad (no molestar por pedidos prehistóricos).
 */
async function vencerStandbysExpiradosAutomatico({
    dbPool,
    ttlDias = STANDBY_TTL_DIAS,
    enviarAvisoAuto = undefined,
    force = false
} = {}) {
    if (!dbPool || typeof dbPool.query !== 'function') {
        return { skipped: true, vencidos_count: 0, avisos_enviados: 0, ids: [] };
    }
    const ahora = Date.now();
    if (!force && (ahora - _ultimoBarridoAutoTs) < BARRIDO_AUTO_THROTTLE_MS) {
        return { skipped: true, reason: 'throttled', vencidos_count: 0, avisos_enviados: 0, ids: [] };
    }
    _ultimoBarridoAutoTs = ahora;

    const diasInt = Math.max(1, parseInt(ttlDias, 10) || STANDBY_TTL_DIAS);
    const permitirAvisoAuto = enviarAvisoAuto !== undefined ? Boolean(enviarAvisoAuto) : esAutoAvisoWaActivo();

    const candRes = await dbPool.query(`
        SELECT
            p.id,
            p.id_presupuesto_ext,
            p.agente,
            p.nota,
            FLOOR(EXTRACT(EPOCH FROM (NOW() - COALESCE(p.fecha_actualizacion, p.fecha::timestamp))) / 86400)::int AS dias_antiguedad
        FROM public.presupuestos p
        WHERE p.activo = true
          AND COALESCE(p.archivado, false) = false
          AND p.factura_id IS NULL
          AND (p.estado IN ('Sin Confirmar', 'Standby') OR p.secuencia = 'Standby')
          AND COALESCE(p.fecha_actualizacion, p.fecha::timestamp) < NOW() - ($1::int * INTERVAL '1 day')
          AND NOT EXISTS (
              SELECT 1 FROM public.nodos_pedidos_vecinos npv
              WHERE npv.presupuesto_id_local = p.id OR npv.codigo_pedido = p.id_presupuesto_ext
          )
        ORDER BY p.id ASC
        LIMIT 50
    `, [diasInt]);

    const ids = [];
    let vencidosCount = 0;
    let avisosEnviados = 0;

    for (const row of candRes.rows) {
        const esArchCli = esNotaArchivadoCliente(row.nota);
        const diasAnt = Number(row.dias_antiguedad || 0);
        const debeAvisarWa = Boolean(
            permitirAvisoAuto
            && !esArchCli
            && row.agente === 'Portal B2B'
            && diasAnt <= MAX_DIAS_AVISO_AUTO_WA
        );

        const r = await vencerPresupuestoStandby({
            dbPool,
            presupuestoId: row.id,
            motivo: `VENCIDO_TTL_${diasInt}D`,
            usuario: 'Sistema TTL',
            enviarAvisoWa: debeAvisarWa
        });
        if (r.ok) {
            vencidosCount += 1;
            ids.push(row.id);
            if (r.aviso_wa?.enviado) avisosEnviados += 1;
        }
    }

    return {
        skipped: false,
        vencidos_count: vencidosCount,
        avisos_enviados: avisosEnviados,
        ids
    };
}

module.exports = {
    STANDBY_TTL_DIAS,
    construirTextoAvisoVencimientoStandby,
    obtenerPreviewAvisoStandby,
    vencerPresupuestoStandby,
    vencerStandbysExpiradosAutomatico
};
