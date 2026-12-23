const { pool } = require('../config/database');
const { obtenerClienteUnificado, resolverDestinatariosAlertaEntrega } = require('./clienteResolver');
const whatsappMensajesService = require('../../shared/whatsappMensajesService');
const { calcularVentanasRuta } = require('./rutaEtaService');
const { esMismoPuntoFisico } = require('./paradasFisicasHelper');
const {
    parsearTelefonoWhatsappNodoLocal,
    construirMensajeInicioRutaNodoLocal,
    sanitizarTextoMarcaBlancaLogistica
} = require('./nodosLocalesHelper');

function normalizarCoordValida(v) {
    if (v === null || v === undefined || v === '') return null;
    const n = Number(v);
    return Number.isFinite(n) && n !== 0 ? n : null;
}

/**
 * Obtiene la lista unificada de clientes pertenecientes a una hoja de ruta,
 * identificando pedidos, órdenes de tratamiento (retiros), coordenadas, ventanas ETA estimadas
 * y sus números de WhatsApp resueltos.
 *
 * @param {number|string} rutaId - ID de la ruta
 * @param {Object} opciones - Opciones de cálculo ETA (margen_salida_min, origen_lat, origen_lng, forzarFallbackLocal)
 * @returns {Promise<Array<Object>>} Lista de clientes con metadatos, ETA y destinatarios (propiedad extra .resumen_eta)
 */
async function obtenerDestinatariosInicioRuta(rutaId, opciones = {}) {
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
                p.id_domicilio_entrega,
                COALESCE(c.nombre || ' ' || c.apellido, c.nombre, c.apellido, c.otros, 'Sin nombre') as cliente_nombre,
                cd.direccion as domicilio_direccion,
                cd.localidad as domicilio_localidad,
                cd.latitud as domicilio_latitud,
                cd.longitud as domicilio_longitud,
                COALESCE((SELECT COUNT(*) FROM public.presupuestos_detalles pd WHERE pd.id_presupuesto = p.id), 0)::int as cantidad_items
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
                cd.id as id_domicilio_entrega,
                COALESCE(NULLIF(TRIM(bc.cliente_nombre), ''), NULLIF(TRIM(c.nombre || ' ' || COALESCE(c.apellido, '')), ''), c.otros, 'Sin nombre') as cliente_nombre,
                cd.direccion as domicilio_direccion,
                cd.localidad as domicilio_localidad,
                cd.latitud as domicilio_latitud,
                cd.longitud as domicilio_longitud
            FROM public.ordenes_tratamiento ot
            LEFT JOIN public.clientes c ON ltrim(ot.id_cliente::text, '0') = c.cliente_id::text
            LEFT JOIN public.bunker_clientes bc ON (
                (bc.lomas_soft_id ~ '^[0-9]+$' AND bc.lomas_soft_id::integer = ot.id_cliente)
                OR bc.lomas_soft_id = ot.id_cliente::text
            )
            LEFT JOIN public.clientes_domicilios cd ON cd.id = COALESCE(
                ot.id_domicilio_entrega,
                (
                    SELECT cd_sub.id
                    FROM public.clientes_domicilios cd_sub
                    WHERE (
                        (bc.id IS NOT NULL AND cd_sub.bunker_cliente_id = bc.id)
                        OR (
                            cd_sub.bunker_cliente_id IS NULL
                            AND (
                                cd_sub.id_cliente = bc.id
                                OR cd_sub.id_cliente = c.id
                                OR cd_sub.id_cliente = ot.id_cliente
                                OR cd_sub.id_cliente::text = bc.lomas_soft_id
                            )
                        )
                    ) AND cd_sub.activo = true
                    ORDER BY (bc.id IS NOT NULL AND cd_sub.bunker_cliente_id = bc.id) DESC, cd_sub.es_predeterminado DESC, cd_sub.id ASC
                    LIMIT 1
                )
            )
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
                cd.id as id_domicilio_entrega,
                COALESCE(c.nombre, bc.cliente_nombre, bc.razon_social, s.cliente_id) as cliente_nombre,
                cd.direccion as domicilio_direccion,
                COALESCE(cd.localidad, c.localidad) as domicilio_localidad,
                cd.latitud as domicilio_latitud,
                cd.longitud as domicilio_longitud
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

        // 3. Agrupar paradas por cliente + punto físico (<= 120 m unifica misma puerta; > 120 m separa sucursales reales)
        const paradasPorClienteMap = new Map(); // cId -> Array<paradaObj>
        const todasLasParadasCliente = [];

        const obtenerOCrearParadaFisica = ({ cId, nombre, domId, direccion, localidad, lat, lng, ordenEntrega }) => {
            if (!paradasPorClienteMap.has(cId)) {
                paradasPorClienteMap.set(cId, []);
            }
            const listaCli = paradasPorClienteMap.get(cId);
            const candDom = { id: domId || null, direccion: direccion || '', latitud: lat, longitud: lng };
            let parada = listaCli.find(st => esMismoPuntoFisico(st._anchorDom, candDom));

            if (!parada) {
                const dirTexto = [direccion, localidad].filter(Boolean).join(', ');
                parada = {
                    cliente_id: cId,
                    nombre,
                    direccion: dirTexto || 'Sin dirección asignada',
                    latitud: lat,
                    longitud: lng,
                    _anchorDom: candDom,
                    cantidad_items: 0,
                    orden_entrega: ordenEntrega !== null ? parseInt(ordenEntrega, 10) : 999,
                    pedidos: [],
                    retiros: [],
                    sobres: []
                };
                listaCli.push(parada);
                todasLasParadasCliente.push(parada);
            } else {
                if (parada.latitud === null && lat !== null && lng !== null) {
                    parada.latitud = lat;
                    parada.longitud = lng;
                    parada._anchorDom.latitud = lat;
                    parada._anchorDom.longitud = lng;
                }
                if ((!parada.direccion || parada.direccion === 'Sin dirección asignada') && direccion) {
                    parada.direccion = [direccion, localidad].filter(Boolean).join(', ');
                }
            }
            if (ordenEntrega !== null && ordenEntrega < parada.orden_entrega) {
                parada.orden_entrega = parseInt(ordenEntrega, 10);
            }
            return parada;
        };

        for (const p of resPedidos.rows) {
            const rawCId = String(p.id_cliente || '').trim();
            const cId = rawCId.replace(/^0+/, '') || rawCId;
            if (!cId) continue;
            const lat = normalizarCoordValida(p.domicilio_latitud);
            const lng = normalizarCoordValida(p.domicilio_longitud);
            const item = obtenerOCrearParadaFisica({
                cId,
                nombre: p.cliente_nombre,
                domId: p.id_domicilio_entrega,
                direccion: p.domicilio_direccion,
                localidad: p.domicilio_localidad,
                lat,
                lng,
                ordenEntrega: p.orden_entrega
            });
            item.cantidad_items += Number(p.cantidad_items || 0);
            const esOrdenRetiro = (p.tipo_comprobante === 'Orden de Retiro' || p.estado === 'Orden de Retiro');
            if (esOrdenRetiro) {
                if (!item.retiros.includes(p.id)) {
                    item.retiros.push(p.id);
                }
            } else if (!item.pedidos.includes(p.id)) {
                item.pedidos.push(p.id);
            }
        }

        for (const r of resRetiros.rows) {
            const rawCId = String(r.id_cliente || '').trim();
            const cId = rawCId.replace(/^0+/, '') || rawCId;
            if (!cId) continue;
            const lat = normalizarCoordValida(r.domicilio_latitud);
            const lng = normalizarCoordValida(r.domicilio_longitud);
            const item = obtenerOCrearParadaFisica({
                cId,
                nombre: r.cliente_nombre,
                domId: r.id_domicilio_entrega,
                direccion: r.domicilio_direccion,
                localidad: r.domicilio_localidad,
                lat,
                lng,
                ordenEntrega: r.orden_entrega
            });
            const rtLabel = `RT-${r.id}`;
            if (!item.retiros.includes(rtLabel)) {
                item.retiros.push(rtLabel);
            }
        }

        for (const s of resSobres.rows) {
            const rawCId = String(s.id_cliente || '').trim();
            const cId = rawCId.replace(/^0+/, '') || rawCId;
            if (!cId) continue;
            const lat = normalizarCoordValida(s.domicilio_latitud);
            const lng = normalizarCoordValida(s.domicilio_longitud);
            const item = obtenerOCrearParadaFisica({
                cId,
                nombre: s.cliente_nombre,
                domId: s.id_domicilio_entrega,
                direccion: s.domicilio_direccion,
                localidad: s.domicilio_localidad,
                lat,
                lng,
                ordenEntrega: s.orden_entrega
            });
            if (s.codigo_sobre && !item.sobres.includes(s.codigo_sobre)) {
                item.sobres.push(s.codigo_sobre);
            }
        }

        // 4. Resolver contactos de WhatsApp para cada parada física
        const clientesLista = [];
        const cacheContactoCliente = new Map();
        for (const cliente of todasLasParadasCliente) {
            if (!cacheContactoCliente.has(cliente.cliente_id)) {
                const cu = await obtenerClienteUnificado(pool, cliente.cliente_id);
                cacheContactoCliente.set(cliente.cliente_id, {
                    clienteUnificado: cu,
                    destinatarios: resolverDestinatariosAlertaEntrega(cu)
                });
            }
            const { clienteUnificado, destinatarios } = cacheContactoCliente.get(cliente.cliente_id);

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
                latitud: cliente.latitud,
                longitud: cliente.longitud,
                cantidad_items: cliente.cantidad_items,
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
                latitud,
                longitud,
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
                latitud: normalizarCoordValida(pr.latitud),
                longitud: normalizarCoordValida(pr.longitud),
                cantidad_items: 0,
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
                npv.latitud,
                npv.longitud,
                npv.franja_codigo_cliente,
                npv.franja_desde_cliente,
                npv.franja_hasta_cliente,
                npv.franja_horaria_cliente,
                nvd.franja_horaria_preferida AS dom_franja_preferida,
                nm.nombre_marca,
                ep.localidad_nombre,
                ep.calle,
                ep.altura,
                ep.cotizacion_snapshot_json
            FROM public.nodos_pedidos_vecinos npv
            JOIN public.nodos_maestro nm ON nm.id = npv.nodo_id
            LEFT JOIN public.nodos_pedidos_envios_postales ep ON ep.pedido_id = npv.id
            LEFT JOIN public.nodos_vecinos_domicilios nvd ON nvd.id = npv.domicilio_vecino_id
            WHERE npv.id_ruta_lamda = $1::int
              AND COALESCE(npv.estado_operativo, '') NOT IN ('ANULADO', 'ENTREGADO', 'ENTREGADO_VECINO')
              AND COALESCE(npv.estado_entrega_lamda, '') <> 'ENTREGADO'
            ORDER BY COALESCE(npv.orden_entrega_lamda, 999) ASC, npv.id ASC
        `, [idNum]);

        for (const nl of resNodosLocales.rows) {
            const destsNl = parsearTelefonoWhatsappNodoLocal(nl.vecino_telefono);
            const calleDir = [nl.calle, nl.altura].filter(Boolean).join(' ').trim() || nl.direccion_entrega || 'Domicilio';
            const dirTxt = [calleDir, nl.localidad_nombre].filter(Boolean).join(', ');
            const latNl = normalizarCoordValida(nl.latitud ?? nl.cotizacion_snapshot_json?.latitud);
            const lngNl = normalizarCoordValida(nl.longitud ?? nl.cotizacion_snapshot_json?.longitud);
            clientesLista.push({
                cliente_id: `NL-${nl.id}`,
                pedido_nodo_id: nl.id,
                codigo_pedido: nl.codigo_pedido,
                es_nodo_local: true,
                nodo_nombre_marca: sanitizarTextoMarcaBlancaLogistica(nl.nombre_marca || 'Tienda', 'Tienda'),
                nombre: nl.vecino_nombre || 'Comprador',
                direccion: dirTxt,
                latitud: latNl,
                longitud: lngNl,
                cantidad_items: 1,
                franja_codigo_cliente: nl.franja_codigo_cliente || null,
                franja_desde_cliente: nl.franja_desde_cliente ? String(nl.franja_desde_cliente).slice(0, 5) : null,
                franja_hasta_cliente: nl.franja_hasta_cliente ? String(nl.franja_hasta_cliente).slice(0, 5) : null,
                franja_horaria_cliente: sanitizarTextoMarcaBlancaLogistica(nl.franja_horaria_cliente || nl.dom_franja_preferida || '', ''),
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

        // 5. Calcular ventanas horarias ETA con motor híbrido (Google Directions + fallback local)
        const { paradasConEta, resumen_eta } = await calcularVentanasRuta(clientesLista, opciones);
        paradasConEta.resumen_eta = resumen_eta;

        return paradasConEta;
    } catch (error) {
        console.error(`❌ [NOTI-INICIO-RUTA] Error al obtener destinatarios para ruta ${rutaId}:`, error.message);
        throw error;
    }
}

async function obtenerDestinatariosYResumenInicioRuta(rutaId, opciones = {}) {
    const clientes = await obtenerDestinatariosInicioRuta(rutaId, opciones);
    return {
        clientes,
        resumen_eta: clientes.resumen_eta || null
    };
}

function resolverVentanaDeCliente(c, ventanasPorCliente = {}) {
    const ovr = ventanasPorCliente && typeof ventanasPorCliente === 'object'
        ? (ventanasPorCliente[String(c.cliente_id)] ?? ventanasPorCliente[c.cliente_id])
        : null;
    if (typeof ovr === 'string' && ovr.trim()) {
        return {
            desde_iso: c.ventana_desde_iso || null,
            hasta_iso: c.ventana_hasta_iso || null,
            ventana_label: ovr.trim()
        };
    }
    if (ovr && typeof ovr === 'object' && ovr.ventana_label) {
        return {
            desde_iso: ovr.desde_iso || c.ventana_desde_iso || null,
            hasta_iso: ovr.hasta_iso || c.ventana_hasta_iso || null,
            ventana_label: String(ovr.ventana_label).trim()
        };
    }
    return {
        desde_iso: c.ventana_desde_iso || null,
        hasta_iso: c.ventana_hasta_iso || null,
        ventana_label: c.ventana_label || ''
    };
}

/**
 * Persiste distancia/tiempo estimados en `rutas`, ventanas estimadas en `presupuestos`
 * y devuelve un Map<pedidoNodoId, { desde_iso, hasta_iso, ventana_label }> para `nodos_pedidos_vecinos`.
 */
async function persistirVentanasInicioRuta(dbClient, rutaId, clientesConEta = [], resumenEta = null, { incluirHorario = true, ventanasPorCliente = {} } = {}) {
    const runner = dbClient || pool;
    const rid = parseInt(rutaId, 10);
    const ventanasPorPedidoNodoMap = new Map();

    if (Number.isInteger(rid) && rid > 0 && resumenEta) {
        await runner.query(
            `UPDATE public.rutas
             SET distancia_total_km = COALESCE($2::numeric, distancia_total_km),
                 tiempo_estimado_min = COALESCE($3::integer, tiempo_estimado_min)
             WHERE id = $1::int`,
            [
                rid,
                resumenEta.distancia_total_km ?? null,
                resumenEta.tiempo_estimado_min ?? null
            ]
        );
    }

    if (!incluirHorario) {
        return { ventanasPorPedidoNodoMap };
    }

    for (const c of (clientesConEta || [])) {
        const win = resolverVentanaDeCliente(c, ventanasPorCliente);
        if (!win.ventana_label) continue;

        if (c.es_nodo_local && c.pedido_nodo_id) {
            ventanasPorPedidoNodoMap.set(Number(c.pedido_nodo_id), {
                desde_iso: win.desde_iso,
                hasta_iso: win.hasta_iso,
                ventana_label: sanitizarTextoMarcaBlancaLogistica(win.ventana_label, '')
            });
        } else if (Array.isArray(c.pedidos) && c.pedidos.length > 0) {
            const idsInt = c.pedidos.map(x => parseInt(x, 10)).filter(n => Number.isInteger(n) && n > 0);
            if (idsInt.length > 0) {
                await runner.query(
                    `UPDATE public.presupuestos
                     SET ventana_estimada_desde = $2::timestamptz,
                         ventana_estimada_hasta = $3::timestamptz,
                         ventana_estimada_label = $4
                     WHERE id = ANY($1::int[])`,
                    [idsInt, win.desde_iso || null, win.hasta_iso || null, win.ventana_label]
                );
            }
        }
    }

    return { ventanasPorPedidoNodoMap };
}

/**
 * Despacha de forma asíncrona mensajes de WhatsApp de "Logística en Camino"
 * a los clientes seleccionados de la hoja de ruta, incluyendo la ventana horaria estimada cuando aplica.
 * 
 * @param {number|string} rutaId - ID de la ruta
 * @param {Array<string|number>} clientesSeleccionadosIds - Lista de IDs de clientes seleccionados
 * @param {Object} opciones - { incluir_horario, margen_salida_min, origen_lat, origen_lng, ventanas_por_cliente, clientes_precalculados }
 * @returns {Promise<{totalEnviados: number, totalFallidos: number}>}
 */
async function despacharNotificacionesInicioRuta(rutaId, clientesSeleccionadosIds, opciones = {}) {
    if (!clientesSeleccionadosIds || !Array.isArray(clientesSeleccionadosIds) || clientesSeleccionadosIds.length === 0) {
        console.log(`[NOTI-INICIO-RUTA] ℹ️ No hay clientes seleccionados para notificar en ruta #${rutaId}.`);
        return { totalEnviados: 0, totalFallidos: 0 };
    }

    console.log(`[NOTI-INICIO-RUTA] 🚀 Iniciando despacho de avisos en ruta #${rutaId} para ${clientesSeleccionadosIds.length} clientes...`);

    const incluirHorario = opciones?.incluir_horario !== false;
    const ventanasPorCliente = (opciones?.ventanas_por_cliente && typeof opciones.ventanas_por_cliente === 'object')
        ? opciones.ventanas_por_cliente
        : {};
    const todosLosClientes = Array.isArray(opciones?.clientes_precalculados)
        ? opciones.clientes_precalculados
        : await obtenerDestinatariosInicioRuta(rutaId, opciones);

    const seleccionadosSet = new Set(clientesSeleccionadosIds.map(id => String(id).trim()));
    const clientesAEnviar = todosLosClientes.filter(c => seleccionadosSet.has(String(c.cliente_id).trim()) && c.destinatarios.length > 0);

    const facturacionUrl = process.env.FACTURACION_API_URL || 'http://localhost:3004';
    let totalEnviados = 0;
    let totalFallidos = 0;

    for (const c of clientesAEnviar) {
        let mensaje = '';
        const clientName = c.nombre;
        const winRes = incluirHorario ? resolverVentanaDeCliente(c, ventanasPorCliente) : { ventana_label: '' };
        const ventanaHoraria = String(winRes.ventana_label || '').trim();
        const sufijoHoraSobrio = ventanaHoraria ? ` Estimamos pasar entre las ${ventanaHoraria}.` : '';

        // Mensaje sobrio (0 emojis, 0 URLs, 1-2 líneas directas + "Muchas gracias.") para LAMDA; Marca Blanca para Nodos
        if (c.tipo_parada === 'ENTREGA_NODO_LOCAL') {
            mensaje = construirMensajeInicioRutaNodoLocal({
                nombreMarca: c.nodo_nombre_marca,
                codigoPedido: c.codigo_pedido,
                vecinoNombre: c.nombre,
                ventanaHoraria
            });
        } else if (c.tipo_parada === 'VISITA_COMERCIAL') {
            mensaje = `LAMDA en camino para visita comercial en ${c.zona || 'su zona'}.${sufijoHoraSobrio}\nMuchas gracias.`;
        } else if (c.tipo_parada === 'SOLO_SOBRE') {
            const txtSob = c.sobres.length > 1
                ? `los sobres #${c.sobres.join(', #')}`
                : `el sobre #${c.sobres[0]}`;
            mensaje = `LAMDA en camino para retirar ${txtSob}.${sufijoHoraSobrio}\nMuchas gracias.`;
        } else if (c.tipo_parada === 'ENTREGA_Y_RETIRO') {
            const txtPed = c.pedidos.length > 1
                ? `pedidos #${c.pedidos.join(', #')}`
                : `pedido #${c.pedidos[0]}`;
            const txtRet = c.retiros.length > 1
                ? `retiros #${c.retiros.join(', #')}`
                : `retiro #${c.retiros[0]}`;
            const textoPedidos = `${txtPed} y ${txtRet}`;
            mensaje = whatsappMensajesService.construirMensajeInicioRuta({ textoPedidos, ventanaHoraria });
        } else if (c.tipo_parada === 'SOLO_RETIRO') {
            const txtRet = c.retiros.length > 1
                ? `retiros #${c.retiros.join(', #')}`
                : `retiro #${c.retiros[0]}`;
            mensaje = `LAMDA en camino para ${txtRet}.${sufijoHoraSobrio}\nMuchas gracias.`;
        } else {
            const textoPedidos = (Array.isArray(c.pedidos) && c.pedidos.length > 0)
                ? (c.pedidos.length > 1 ? `pedidos #${c.pedidos.join(', #')}` : `pedido #${c.pedidos[0]}`)
                : '';
            mensaje = whatsappMensajesService.construirMensajeInicioRuta({ textoPedidos, ventanaHoraria });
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
    obtenerDestinatariosYResumenInicioRuta,
    persistirVentanasInicioRuta,
    despacharNotificacionesInicioRuta
};
