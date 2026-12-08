const { pool } = require('../config/database');
const { obtenerClienteUnificado, resolverDestinatariosAlertaEntrega } = require('./clienteResolver');
const whatsappMensajesService = require('../../shared/whatsappMensajesService');
const {
    parsearTelefonoWhatsappNodoLocal,
    construirMensajeInicioRutaNodoLocal,
    sanitizarTextoMarcaBlancaLogistica
} = require('./nodosLocalesHelper');

/**
 * Obtiene la lista unificada de clientes pertenecientes a una hoja de ruta,
 * identificando pedidos, órdenes de tratamiento (retiros) y sus números de WhatsApp resueltos.
 * 
 * @param {number|string} rutaId - ID de la ruta
 * @returns {Promise<Array<Object>>} Lista de clientes con metadatos y destinatarios
 */
async function obtenerDestinatariosInicioRuta(rutaId) {
    try {
        const idNum = parseInt(rutaId, 10);
        if (isNaN(idNum)) {
            throw new Error(`ID de ruta inválido: ${rutaId}`);
        }

        // 1. Obtener todos los pedidos y órdenes de retiro comerciales asignados a la ruta
        const resPedidos = await pool.query(`
            SELECT 
                p.id, 
                p.id_cliente, 
                p.tipo_comprobante,
                p.estado,
                p.orden_entrega,
                COALESCE(c.nombre || ' ' || c.apellido, c.nombre, c.apellido, c.otros, 'Sin nombre') as cliente_nombre,
                cd.direccion as domicilio_direccion,
                cd.localidad as domicilio_localidad
            FROM public.presupuestos p
            LEFT JOIN public.clientes c ON ltrim(p.id_cliente::text, '0') = c.cliente_id::text
            LEFT JOIN public.clientes_domicilios cd ON p.id_domicilio_entrega = cd.id
            WHERE p.id_ruta = $1
              AND p.activo = true
              AND COALESCE(p.estado, '') NOT IN ('Anulado', 'Anulado por el Cliente', 'ANULADO')
            ORDER BY p.orden_entrega ASC NULLS LAST, p.id ASC
        `, [idNum]);

        // 2. Obtener todas las órdenes de tratamiento (retiros) asignadas a la ruta
        const resRetiros = await pool.query(`
            SELECT 
                ot.id, 
                ot.id_cliente, 
                ot.orden_entrega,
                COALESCE(c.nombre || ' ' || c.apellido, c.nombre, c.apellido, c.otros, 'Sin nombre') as cliente_nombre,
                cd.direccion as domicilio_direccion,
                cd.localidad as domicilio_localidad
            FROM public.ordenes_tratamiento ot
            LEFT JOIN public.clientes c ON ltrim(ot.id_cliente::text, '0') = c.cliente_id::text
            LEFT JOIN public.clientes_domicilios cd ON ot.id_domicilio_entrega = cd.id
            WHERE ot.id_ruta = $1
            ORDER BY ot.orden_entrega ASC NULLS LAST, ot.id ASC
        `, [idNum]);

        // 2b. Obtener todos los sobres de efectivo asignados a la ruta
        const resSobres = await pool.query(`
            SELECT 
                s.id,
                s.codigo_sobre,
                COALESCE(c.cliente_id::text, NULLIF(LTRIM(TRIM(bc.lomas_soft_id), '0'), ''), s.cliente_id) as id_cliente,
                s.orden_entrega,
                COALESCE(c.nombre, bc.cliente_nombre, bc.razon_social, s.cliente_id) as cliente_nombre,
                cd.direccion as domicilio_direccion,
                COALESCE(cd.localidad, c.localidad) as domicilio_localidad
            FROM public.factura_pagos_efectivo s
            LEFT JOIN public.bunker_clientes bc ON bc.codigo_bunker_cliente = s.cliente_id OR bc.lomas_soft_id = s.cliente_id
            LEFT JOIN public.clientes c ON (bc.lomas_soft_id IS NOT NULL AND c.cliente_id::text = ltrim(bc.lomas_soft_id, '0'))
                                        OR (bc.id IS NULL AND c.cliente_id::text = ltrim(s.cliente_id, '0'))
            LEFT JOIN public.clientes_domicilios cd ON cd.id = COALESCE(
                s.id_domicilio_entrega,
                (
                    SELECT cd_sub.id 
                    FROM public.clientes_domicilios cd_sub
                    WHERE (
                        cd_sub.id_cliente = bc.id
                        OR cd_sub.id_cliente = c.id
                        OR cd_sub.id_cliente::text = bc.lomas_soft_id
                        OR cd_sub.id_cliente::text = c.cliente_id::text
                    ) AND cd_sub.activo = true
                    ORDER BY cd_sub.es_predeterminado DESC, cd_sub.fecha_creacion ASC, cd_sub.id ASC
                    LIMIT 1
                )
            )
            WHERE s.id_ruta = $1
            ORDER BY s.orden_entrega ASC NULLS LAST, s.id ASC
        `, [idNum]);

        // 3. Agrupar paradas por cliente único
        const clientesMap = new Map();

        for (const p of resPedidos.rows) {
            const rawCId = String(p.id_cliente || '').trim();
            const cId = rawCId.replace(/^0+/, '') || rawCId;
            if (!cId) continue;
            if (!clientesMap.has(cId)) {
                const dirTexto = [p.domicilio_direccion, p.domicilio_localidad].filter(Boolean).join(', ');
                clientesMap.set(cId, {
                    cliente_id: cId,
                    nombre: p.cliente_nombre,
                    direccion: dirTexto || 'Sin dirección asignada',
                    orden_entrega: p.orden_entrega !== null ? parseInt(p.orden_entrega, 10) : 999,
                    pedidos: [],
                    retiros: [],
                    sobres: []
                });
            }
            const item = clientesMap.get(cId);
            const esOrdenRetiro = (p.tipo_comprobante === 'Orden de Retiro' || p.estado === 'Orden de Retiro');
            if (esOrdenRetiro) {
                if (!item.retiros.includes(p.id)) {
                    item.retiros.push(p.id);
                }
            } else if (!item.pedidos.includes(p.id)) {
                item.pedidos.push(p.id);
            }
            if (p.orden_entrega !== null && p.orden_entrega < item.orden_entrega) {
                item.orden_entrega = p.orden_entrega;
            }
        }

        for (const r of resRetiros.rows) {
            const rawCId = String(r.id_cliente || '').trim();
            const cId = rawCId.replace(/^0+/, '') || rawCId;
            if (!cId) continue;
            if (!clientesMap.has(cId)) {
                const dirTexto = [r.domicilio_direccion, r.domicilio_localidad].filter(Boolean).join(', ');
                clientesMap.set(cId, {
                    cliente_id: cId,
                    nombre: r.cliente_nombre,
                    direccion: dirTexto || 'Sin dirección asignada',
                    orden_entrega: r.orden_entrega !== null ? parseInt(r.orden_entrega, 10) : 999,
                    pedidos: [],
                    retiros: [],
                    sobres: []
                });
            }
            const item = clientesMap.get(cId);
            if (!item.retiros.includes(r.id)) {
                item.retiros.push(r.id);
            }
            if (r.orden_entrega !== null && r.orden_entrega < item.orden_entrega) {
                item.orden_entrega = r.orden_entrega;
            }
        }

        for (const s of resSobres.rows) {
            const rawCId = String(s.id_cliente || '').trim();
            const cId = rawCId.replace(/^0+/, '') || rawCId;
            if (!cId) continue;
            if (!clientesMap.has(cId)) {
                const dirTexto = [s.domicilio_direccion, s.domicilio_localidad].filter(Boolean).join(', ');
                clientesMap.set(cId, {
                    cliente_id: cId,
                    nombre: s.cliente_nombre,
                    direccion: dirTexto || 'Sin dirección asignada',
                    orden_entrega: s.orden_entrega !== null ? parseInt(s.orden_entrega, 10) : 999,
                    pedidos: [],
                    retiros: [],
                    sobres: []
                });
            }
            const item = clientesMap.get(cId);
            if (s.codigo_sobre && !item.sobres.includes(s.codigo_sobre)) {
                item.sobres.push(s.codigo_sobre);
            }
            if (s.orden_entrega !== null && s.orden_entrega < item.orden_entrega) {
                item.orden_entrega = s.orden_entrega;
            }
        }

        // 4. Resolver contactos de WhatsApp para cada cliente
        const clientesLista = [];
        for (const cliente of clientesMap.values()) {
            const clienteUnificado = await obtenerClienteUnificado(pool, cliente.cliente_id);
            const destinatarios = resolverDestinatariosAlertaEntrega(clienteUnificado);

            let tipoParada = 'ENTREGA';
            if (cliente.pedidos.length === 0 && cliente.retiros.length === 0 && cliente.sobres.length > 0) {
                tipoParada = 'SOLO_SOBRE';
            } else if (cliente.pedidos.length > 0 && cliente.retiros.length > 0) {
                tipoParada = 'ENTREGA_Y_RETIRO';
            } else if (cliente.retiros.length > 0) {
                tipoParada = 'SOLO_RETIRO';
            }

            const nombreMostrado = clienteUnificado?.cliente_nombre || cliente.nombre;

            clientesLista.push({
                cliente_id: cliente.cliente_id,
                nombre: nombreMostrado,
                direccion: cliente.direccion,
                orden_entrega: cliente.orden_entrega,
                pedidos: cliente.pedidos,
                retiros: cliente.retiros,
                sobres: cliente.sobres,
                tipo_parada: tipoParada,
                tiene_whatsapp: destinatarios && destinatarios.length > 0,
                destinatarios: (destinatarios || []).map(d => ({
                    numero: d.numero,
                    nombre: d.nombre || 'Contacto',
                    cargo: d.cargo || ''
                }))
            });
        }

        // 4b. Obtener todas las Visitas Comerciales de Preventa (prospectos) asignadas a la ruta
        const resProspectos = await pool.query(`
            SELECT 
                id,
                codigo_prospecto,
                nombre_fantasia,
                rubro,
                direccion,
                localidad,
                zona,
                contacto_nombre,
                contacto_rol,
                telefono_whatsapp,
                email,
                orden_entrega
            FROM public.bunker_prospectos
            WHERE id_ruta = $1 AND activo = true
            ORDER BY orden_entrega ASC NULLS LAST, id ASC
        `, [idNum]);

        for (const pr of resProspectos.rows) {
            const rawTel = String(pr.telefono_whatsapp || '').replace(/\D/g, '');
            const tieneWa = rawTel.length >= 8;
            const tieneEmail = Boolean(pr.email && String(pr.email).includes('@'));
            const dirTexto = [pr.direccion, pr.zona || pr.localidad].filter(Boolean).join(', ');
            const dests = [];
            if (tieneWa) {
                dests.push({
                    numero: pr.telefono_whatsapp,
                    nombre: pr.contacto_nombre || pr.nombre_fantasia,
                    cargo: pr.contacto_rol || 'Contacto'
                });
            }
            clientesLista.push({
                cliente_id: `PR-${pr.id}`,
                prospecto_id: pr.id,
                codigo_prospecto: pr.codigo_prospecto,
                nombre: pr.nombre_fantasia,
                direccion: dirTexto || 'Sin dirección asignada',
                zona: pr.zona || pr.localidad || 'la zona',
                rubro: pr.rubro || 'Comercio',
                orden_entrega: pr.orden_entrega !== null ? parseInt(pr.orden_entrega, 10) : 999,
                pedidos: [],
                retiros: [],
                sobres: [],
                visitas_comerciales: [pr.codigo_prospecto],
                tipo_parada: 'VISITA_COMERCIAL',
                tiene_whatsapp: tieneWa,
                tiene_email: tieneEmail,
                email: pr.email || null,
                destinatarios: dests
            });
        }

        // 4c. Obtener entregas locales de Nodos (NL-) asignadas a la ruta (Marca Blanca estricta)
        const resNodosLocales = await pool.query(`
            SELECT
                npv.id,
                npv.codigo_pedido,
                npv.vecino_nombre,
                npv.vecino_telefono,
                npv.direccion_entrega,
                npv.orden_entrega_lamda,
                nm.nombre_marca,
                ep.localidad_nombre,
                ep.calle,
                ep.altura
            FROM public.nodos_pedidos_vecinos npv
            JOIN public.nodos_maestro nm ON nm.id = npv.nodo_id
            LEFT JOIN public.nodos_pedidos_envios_postales ep ON ep.pedido_id = npv.id
            WHERE npv.id_ruta_lamda = $1::int
              AND COALESCE(npv.estado_operativo, '') NOT IN ('ANULADO', 'ENTREGADO', 'ENTREGADO_VECINO')
              AND COALESCE(npv.estado_entrega_lamda, '') <> 'ENTREGADO'
            ORDER BY COALESCE(npv.orden_entrega_lamda, 999) ASC, npv.id ASC
        `, [idNum]);

        for (const nl of resNodosLocales.rows) {
            const destsNl = parsearTelefonoWhatsappNodoLocal(nl.vecino_telefono);
            const calleDir = [nl.calle, nl.altura].filter(Boolean).join(' ').trim() || nl.direccion_entrega || 'Domicilio';
            const dirTxt = [calleDir, nl.localidad_nombre].filter(Boolean).join(', ');
            clientesLista.push({
                cliente_id: `NL-${nl.id}`,
                pedido_nodo_id: nl.id,
                codigo_pedido: nl.codigo_pedido,
                es_nodo_local: true,
                nodo_nombre_marca: sanitizarTextoMarcaBlancaLogistica(nl.nombre_marca || 'Tienda', 'Tienda'),
                nombre: nl.vecino_nombre || 'Comprador',
                direccion: dirTxt,
                orden_entrega: nl.orden_entrega_lamda !== null ? parseInt(nl.orden_entrega_lamda, 10) : 999,
                pedidos: [nl.codigo_pedido],
                retiros: [],
                sobres: [],
                tipo_parada: 'ENTREGA_NODO_LOCAL',
                tiene_whatsapp: destsNl.length > 0,
                tiene_email: false,
                destinatarios: destsNl
            });
        }

        // Ordenar paradas por orden_entrega
        clientesLista.sort((a, b) => a.orden_entrega - b.orden_entrega);

        return clientesLista;
    } catch (error) {
        console.error(`❌ [NOTI-INICIO-RUTA] Error al obtener destinatarios para ruta ${rutaId}:`, error.message);
        throw error;
    }
}

/**
 * Despacha de forma asíncrona mensajes de WhatsApp de "Logística en Camino"
 * a los clientes seleccionados de la hoja de ruta.
 * 
 * @param {number|string} rutaId - ID de la ruta
 * @param {Array<string|number>} clientesSeleccionadosIds - Lista de IDs de clientes seleccionados
 * @returns {Promise<{totalEnviados: number, totalFallidos: number}>}
 */
async function despacharNotificacionesInicioRuta(rutaId, clientesSeleccionadosIds) {
    if (!clientesSeleccionadosIds || !Array.isArray(clientesSeleccionadosIds) || clientesSeleccionadosIds.length === 0) {
        console.log(`[NOTI-INICIO-RUTA] ℹ️ No hay clientes seleccionados para notificar en ruta #${rutaId}.`);
        return { totalEnviados: 0, totalFallidos: 0 };
    }

    console.log(`[NOTI-INICIO-RUTA] 🚀 Iniciando despacho de avisos en ruta #${rutaId} para ${clientesSeleccionadosIds.length} clientes...`);

    const todosLosClientes = await obtenerDestinatariosInicioRuta(rutaId);
    const seleccionadosSet = new Set(clientesSeleccionadosIds.map(id => String(id).trim()));
    const clientesAEnviar = todosLosClientes.filter(c => seleccionadosSet.has(String(c.cliente_id).trim()) && c.destinatarios.length > 0);

    const facturacionUrl = process.env.FACTURACION_API_URL || 'http://localhost:3004';
    let totalEnviados = 0;
    let totalFallidos = 0;

    for (const c of clientesAEnviar) {
        let mensaje = '';
        const clientName = c.nombre;

        const tieneSobres = Array.isArray(c.sobres) && c.sobres.length > 0;

        // Mensaje sobrio (0 emojis, 0 URLs, 1-2 líneas directas + "Muchas gracias.")
        if (c.tipo_parada === 'ENTREGA_NODO_LOCAL') {
            mensaje = construirMensajeInicioRutaNodoLocal({
                nombreMarca: c.nodo_nombre_marca,
                codigoPedido: c.codigo_pedido,
                vecinoNombre: c.nombre
            });
        } else if (c.tipo_parada === 'VISITA_COMERCIAL') {
            mensaje = `LAMDA en camino para visita comercial en ${c.zona || 'su zona'}.\nMuchas gracias.`;
        } else if (c.tipo_parada === 'SOLO_SOBRE') {
            const txtSob = c.sobres.length > 1
                ? `los sobres #${c.sobres.join(', #')}`
                : `el sobre #${c.sobres[0]}`;
            mensaje = `LAMDA en camino para retirar ${txtSob}.\nMuchas gracias.`;
        } else if (c.tipo_parada === 'ENTREGA_Y_RETIRO') {
            const textoPedidos = c.pedidos.length > 1
                ? `pedidos #${c.pedidos.join(', #')}`
                : `pedido #${c.pedidos[0]}`;
            mensaje = whatsappMensajesService.construirMensajeInicioRuta({ textoPedidos });
        } else if (c.tipo_parada === 'SOLO_RETIRO') {
            const txtRet = c.retiros.length > 1
                ? `retiros #${c.retiros.join(', #')}`
                : `retiro #${c.retiros[0]}`;
            mensaje = `LAMDA en camino para ${txtRet}.\nMuchas gracias.`;
        } else {
            const textoPedidos = (Array.isArray(c.pedidos) && c.pedidos.length > 0)
                ? (c.pedidos.length > 1 ? `pedidos #${c.pedidos.join(', #')}` : `pedido #${c.pedidos[0]}`)
                : '';
            mensaje = whatsappMensajesService.construirMensajeInicioRuta({ textoPedidos });
        }

        // Despachar a cada destinatario WhatsApp habilitado para este cliente
        for (const dest of c.destinatarios) {
            try {
                console.log(`[NOTI-INICIO-RUTA] 📨 Despachando a ${clientName} (${dest.nombre} - Tel: ${dest.numero})...`);
                const res = await fetch(`${facturacionUrl}/facturacion/whatsapp/enviar-mensaje`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        destinatarios: dest.numero,
                        mensajeTexto: mensaje
                    })
                });
                const data = await res.json();
                if (data.success) {
                    totalEnviados++;
                    console.log(`[NOTI-INICIO-RUTA] ✅ Aviso enviado exitosamente a ${dest.numero} (${clientName})`);
                } else {
                    totalFallidos++;
                    console.warn(`[NOTI-INICIO-RUTA] ⚠️ Error devuelto por servicio WhatsApp para ${dest.numero}:`, data.error || data.message);
                }
            } catch (err) {
                totalFallidos++;
                console.error(`[NOTI-INICIO-RUTA] ❌ Error de conexión al enviar WhatsApp a ${dest.numero}:`, err.message);
            }
        }
    }

    console.log(`[NOTI-INICIO-RUTA] 🏁 Fin de despacho para ruta #${rutaId}: ${totalEnviados} enviados, ${totalFallidos} fallidos.`);
    return { totalEnviados, totalFallidos };
}

module.exports = {
    obtenerDestinatariosInicioRuta,
    despacharNotificacionesInicioRuta
};
