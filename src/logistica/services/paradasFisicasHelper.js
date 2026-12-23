'use strict';

/**
 * Helper determinista de agrupación física de paradas en Hojas de Ruta (Móvil + PC + ETA).
 *
 * Regla operativa LAMDA:
 * - Operaciones de un mismo cliente en una ruta se unifican en una sola parada cuando
 *   comparten `id_domicilio_entrega` o sus coordenadas GPS están dentro del radio de
 *   mismo local físico (`<= 120 metros`), absorbiendo domicilios duplicados de una misma puerta.
 * - Cuando se trata de sucursales reales distantes (`> 120 metros`), se mantienen como
 *   paradas separadas (incluso si un retiro cayó en el domicilio predeterminado y ese día
 *   hay un pedido hacia otra sucursal del mismo cliente).
 */

const RADIO_MISMO_LOCAL_METROS = 120;

const DIRECCIONES_GENERICAS_REGEX = /^(sin direcci[oó]n( asignada| registrada)?|retiro en cliente|retiro mantenimiento|retiro de sobre|domicilio cliente|presentaci[oó]n comercial)$/i;

function normalizarClienteIdRuta(raw) {
    const s = String(raw ?? '').trim();
    if (!s) return '';
    return s.replace(/^0+/, '') || '0';
}

function normalizarCoordValida(v) {
    if (v === null || v === undefined || v === '' || v === 'null') return null;
    const n = Number(v);
    return Number.isFinite(n) && n !== 0 ? n : null;
}

/**
 * Calcula la distancia Haversine en metros entre dos pares de coordenadas GPS.
 * Retorna `null` si alguna coordenada no es válida.
 */
function calcularDistanciaMetros(lat1, lng1, lat2, lng2) {
    const la1 = normalizarCoordValida(lat1);
    const lo1 = normalizarCoordValida(lng1);
    const la2 = normalizarCoordValida(lat2);
    const lo2 = normalizarCoordValida(lng2);
    if (la1 === null || lo1 === null || la2 === null || lo2 === null) {
        return null;
    }

    const toRad = (deg) => (deg * Math.PI) / 180;
    const R = 6371000; // metros
    const dLat = toRad(la2 - la1);
    const dLng = toRad(lo2 - lo1);
    const a =
        Math.sin(dLat / 2) * Math.sin(dLat / 2) +
        Math.cos(toRad(la1)) * Math.cos(toRad(la2)) *
        Math.sin(dLng / 2) * Math.sin(dLng / 2);
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    return R * c;
}

function esDireccionGenericaOVacia(dir) {
    const s = String(dir ?? '').trim();
    if (!s) return true;
    return DIRECCIONES_GENERICAS_REGEX.test(s);
}

function normalizarDireccionTexto(dir) {
    const s = String(dir ?? '').trim();
    if (esDireccionGenericaOVacia(s)) return '';
    return s
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/\b(calle|avenida|av\.?|diagonal|diag\.?|dg\.?|nro\.?|num\.?|n°|no\.?)\b/g, ' ')
        .replace(/[^a-z0-9]+/g, ' ')
        .trim();
}

/**
 * Determina si dos objetos de domicilio del mismo cliente corresponden al mismo punto físico.
 * @param {Object|null} domA - `{ id, direccion, latitud|lat, longitud|lng }`
 * @param {Object|null} domB - `{ id, direccion, latitud|lat, longitud|lng }`
 * @param {number} radioMetros - Radio máximo en metros (default 120m)
 * @returns {boolean}
 */
function esMismoPuntoFisico(domA, domB, radioMetros = RADIO_MISMO_LOCAL_METROS) {
    const idA = (domA && domA.id !== null && domA.id !== undefined && String(domA.id).trim() !== '' && String(domA.id) !== 'sin_dom' && String(domA.id) !== 'default')
        ? String(domA.id).trim()
        : null;
    const idB = (domB && domB.id !== null && domB.id !== undefined && String(domB.id).trim() !== '' && String(domB.id) !== 'sin_dom' && String(domB.id) !== 'default')
        ? String(domB.id).trim()
        : null;

    if (idA && idB && idA === idB) {
        return true;
    }

    const latA = normalizarCoordValida(domA?.latitud ?? domA?.lat);
    const lngA = normalizarCoordValida(domA?.longitud ?? domA?.lng);
    const latB = normalizarCoordValida(domB?.latitud ?? domB?.lat);
    const lngB = normalizarCoordValida(domB?.longitud ?? domB?.lng);

    // Si ambos tienen GPS válido, el criterio físico de distancia es soberano:
    // <= 120m unifica puertas duplicadas; > 120m separa sucursales reales.
    if (latA !== null && lngA !== null && latB !== null && lngB !== null) {
        const dist = calcularDistanciaMetros(latA, lngA, latB, lngB);
        return dist !== null && dist <= radioMetros;
    }

    // Fallback cuando falta GPS en alguno:
    const dirA = domA?.direccion ?? domA?.domicilio_direccion ?? '';
    const dirB = domB?.direccion ?? domB?.domicilio_direccion ?? '';
    const genA = esDireccionGenericaOVacia(dirA);
    const genB = esDireccionGenericaOVacia(dirB);

    // Si uno de los ítems no tiene domicilio propio asignado ni dirección específica (huérfano), acoplar
    if ((!idA && genA) || (!idB && genB)) {
        return true;
    }

    const normA = normalizarDireccionTexto(dirA);
    const normB = normalizarDireccionTexto(dirB);
    if (normA && normB && normA === normB) {
        return true;
    }

    return false;
}

/**
 * Filtra la lista de `domicilios_alternativos` de un cliente dejando el domicilio actual
 * más únicamente aquellas sucursales alternativas reales que estén a `> radioMetros`
 * del domicilio actual y entre sí (ocultando duplicados de la misma puerta).
 */
function filtrarDomiciliosAlternativosReales(domicilioActual, listaAlternativos = [], radioMetros = RADIO_MISMO_LOCAL_METROS) {
    if (!Array.isArray(listaAlternativos) || listaAlternativos.length === 0) {
        return [];
    }

    const resultado = [];
    const actualId = domicilioActual?.id != null ? String(domicilioActual.id) : null;

    // 1. Poner primero el domicilio activo de la parada (si viene en la lista o tiene datos)
    const matchActualEnLista = actualId
        ? listaAlternativos.find(d => d && String(d.id) === actualId)
        : null;

    if (matchActualEnLista) {
        resultado.push(matchActualEnLista);
    } else if (actualId && domicilioActual?.direccion) {
        resultado.push({
            id: domicilioActual.id,
            alias: domicilioActual.alias || null,
            direccion: domicilioActual.direccion,
            localidad: domicilioActual.localidad || null,
            latitud: domicilioActual.latitud ?? null,
            longitud: domicilioActual.longitud ?? null
        });
    }

    // 2. Incorporar únicamente sucursales físicamente distintas (> 120 m)
    for (const cand of listaAlternativos) {
        if (!cand || cand.id == null) continue;
        if (actualId && String(cand.id) === actualId) continue;

        const chocaConExistente = resultado.some(prev => esMismoPuntoFisico(prev, cand, radioMetros));
        if (!chocaConExistente) {
            resultado.push(cand);
        }
    }

    return resultado;
}

/**
 * Sincroniza en base de datos `orden_entrega` e `id_domicilio_entrega` para todas las
 * operaciones de una Hoja de Ruta (`presupuestos`, `ordenes_tratamiento`, `factura_pagos_efectivo`)
 * aplicando la regla de proximidad física (`<= 120 m` unifica parada; `> 120 m` preserva paradas separadas).
 */
async function sincronizarParadasFisicasEnRuta(dbClient, idRuta, radioMetros = RADIO_MISMO_LOCAL_METROS) {
    const rid = parseInt(idRuta, 10);
    if (!dbClient || !Number.isInteger(rid) || rid <= 0) {
        return { actualizados: 0 };
    }

    // 1. Relevamiento de todas las operaciones asignadas a la ruta
    const [resPresu, resTrat, resSobres, resOtrosMax] = await Promise.all([
        dbClient.query(
            `SELECT
                p.id,
                p.id_cliente,
                c.cliente_id AS c_cliente_id,
                (p.tipo_comprobante = 'Orden de Retiro' OR p.estado = 'Orden de Retiro') AS es_orden_retiro,
                p.id_domicilio_entrega,
                p.orden_entrega,
                cd.direccion AS dom_direccion,
                cd.latitud AS dom_latitud,
                cd.longitud AS dom_longitud
             FROM public.presupuestos p
             LEFT JOIN public.clientes c ON ltrim(p.id_cliente::text, '0') = c.cliente_id::text
             LEFT JOIN public.clientes_domicilios cd ON cd.id = p.id_domicilio_entrega
             WHERE p.id_ruta = $1
               AND p.activo = true
               AND COALESCE(p.estado, '') NOT IN ('Anulado', 'Anulado por el Cliente', 'ANULADO')
             ORDER BY COALESCE(p.orden_entrega, 999) ASC, p.id ASC`,
            [rid]
        ),
        dbClient.query(
            `SELECT
                o.id,
                o.id_cliente,
                o.id_domicilio_entrega AS raw_domicilio_id,
                o.orden_entrega,
                cd.id AS resolved_domicilio_id,
                cd.direccion AS dom_direccion,
                cd.latitud AS dom_latitud,
                cd.longitud AS dom_longitud
             FROM public.ordenes_tratamiento o
             LEFT JOIN public.clientes c ON o.id_cliente = c.cliente_id
             LEFT JOIN public.bunker_clientes bc ON (
                 (bc.lomas_soft_id ~ '^[0-9]+$' AND bc.lomas_soft_id::integer = o.id_cliente)
                 OR bc.lomas_soft_id = o.id_cliente::text
             )
             LEFT JOIN public.clientes_domicilios cd ON cd.id = COALESCE(
                 o.id_domicilio_entrega,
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
                                 OR cd_sub.id_cliente = o.id_cliente
                                 OR cd_sub.id_cliente::text = bc.lomas_soft_id
                             )
                         )
                     ) AND cd_sub.activo = true
                     ORDER BY (bc.id IS NOT NULL AND cd_sub.bunker_cliente_id = bc.id) DESC, cd_sub.es_predeterminado DESC, cd_sub.id ASC
                     LIMIT 1
                 )
             )
             WHERE o.id_ruta = $1
             ORDER BY COALESCE(o.orden_entrega, 999) ASC, o.id ASC`,
            [rid]
        ),
        dbClient.query(
            `SELECT
                s.id,
                COALESCE(c.cliente_id::text, NULLIF(LTRIM(TRIM(bc.lomas_soft_id), '0'), ''), s.cliente_id) AS id_cliente_resuelto,
                s.id_domicilio_entrega AS raw_domicilio_id,
                s.orden_entrega,
                cd.id AS resolved_domicilio_id,
                cd.direccion AS dom_direccion,
                cd.latitud AS dom_latitud,
                cd.longitud AS dom_longitud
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
                         (bc.id IS NOT NULL AND cd_sub.bunker_cliente_id = bc.id)
                         OR (
                             cd_sub.bunker_cliente_id IS NULL
                             AND (
                                 cd_sub.id_cliente = bc.id
                                 OR cd_sub.id_cliente = c.id
                                 OR cd_sub.id_cliente::text = bc.lomas_soft_id
                                 OR cd_sub.id_cliente::text = c.cliente_id::text
                             )
                         )
                     ) AND cd_sub.activo = true
                     ORDER BY (bc.id IS NOT NULL AND cd_sub.bunker_cliente_id = bc.id) DESC, cd_sub.es_predeterminado DESC, cd_sub.fecha_creacion ASC, cd_sub.id ASC
                     LIMIT 1
                 )
             )
             WHERE s.id_ruta = $1
             ORDER BY COALESCE(s.orden_entrega, 999) ASC, s.id ASC`,
            [rid]
        ),
        dbClient.query(
            `SELECT GREATEST(
                COALESCE((SELECT MAX(orden_entrega) FROM public.bunker_prospectos WHERE id_ruta = $1 AND activo = true AND orden_entrega < 999), 0),
                COALESCE((SELECT MAX(orden_entrega_lamda) FROM public.nodos_pedidos_vecinos WHERE id_ruta_lamda = $1 AND orden_entrega_lamda < 999), 0),
                COALESCE((SELECT MAX(orden_entrega_lamda) FROM public.pool_ordenes WHERE id_ruta_lamda = $1 AND orden_entrega_lamda < 999), 0)
            ) AS max_otros`,
            [rid]
        )
    ]);

    const items = [];

    for (const p of resPresu.rows) {
        const cid = normalizarClienteIdRuta(p.c_cliente_id ?? p.id_cliente);
        const ord = (p.orden_entrega !== null && p.orden_entrega !== undefined) ? parseInt(p.orden_entrega, 10) : null;
        items.push({
            tabla: 'presupuestos',
            kind: p.es_orden_retiro ? 'ORDEN_RETIRO' : 'PEDIDO',
            prioridadTipo: p.es_orden_retiro ? 2 : 1,
            id: p.id,
            cid,
            rawDomId: p.id_domicilio_entrega ? parseInt(p.id_domicilio_entrega, 10) : null,
            dom: {
                id: p.id_domicilio_entrega ? parseInt(p.id_domicilio_entrega, 10) : null,
                direccion: p.dom_direccion || '',
                latitud: p.dom_latitud,
                longitud: p.dom_longitud
            },
            ordenActual: Number.isInteger(ord) ? ord : null
        });
    }

    for (const o of resTrat.rows) {
        const cid = normalizarClienteIdRuta(o.id_cliente);
        const ord = (o.orden_entrega !== null && o.orden_entrega !== undefined) ? parseInt(o.orden_entrega, 10) : null;
        const resolvedDom = o.resolved_domicilio_id ? parseInt(o.resolved_domicilio_id, 10) : null;
        items.push({
            tabla: 'ordenes_tratamiento',
            kind: 'TRATAMIENTO',
            prioridadTipo: 3,
            id: o.id,
            cid,
            rawDomId: o.raw_domicilio_id ? parseInt(o.raw_domicilio_id, 10) : null,
            dom: {
                id: resolvedDom,
                direccion: o.dom_direccion || '',
                latitud: o.dom_latitud,
                longitud: o.dom_longitud
            },
            ordenActual: Number.isInteger(ord) ? ord : null
        });
    }

    for (const s of resSobres.rows) {
        const cid = normalizarClienteIdRuta(s.id_cliente_resuelto);
        const ord = (s.orden_entrega !== null && s.orden_entrega !== undefined) ? parseInt(s.orden_entrega, 10) : null;
        const resolvedDom = s.resolved_domicilio_id ? parseInt(s.resolved_domicilio_id, 10) : null;
        items.push({
            tabla: 'factura_pagos_efectivo',
            kind: 'SOBRE',
            prioridadTipo: 4,
            id: s.id,
            cid,
            rawDomId: s.raw_domicilio_id ? parseInt(s.raw_domicilio_id, 10) : null,
            dom: {
                id: resolvedDom,
                direccion: s.dom_direccion || '',
                latitud: s.dom_latitud,
                longitud: s.dom_longitud
            },
            ordenActual: Number.isInteger(ord) ? ord : null
        });
    }

    if (items.length === 0) {
        return { actualizados: 0 };
    }

    // Ordenar items respetando orden explícito (< 999) primero, luego prioridad (Pedido > Retiro > Sobre)
    items.sort((a, b) => {
        const ordA = (a.ordenActual !== null && a.ordenActual > 0 && a.ordenActual < 999) ? a.ordenActual : 999999;
        const ordB = (b.ordenActual !== null && b.ordenActual > 0 && b.ordenActual < 999) ? b.ordenActual : 999999;
        if (ordA !== ordB) return ordA - ordB;
        if (a.prioridadTipo !== b.prioridadTipo) return a.prioridadTipo - b.prioridadTipo;
        return a.id - b.id;
    });

    let maxOrdenExplicito = parseInt(resOtrosMax.rows[0]?.max_otros || 0, 10) || 0;
    for (const it of items) {
        if (it.ordenActual !== null && it.ordenActual > 0 && it.ordenActual < 999 && it.ordenActual > maxOrdenExplicito) {
            maxOrdenExplicito = it.ordenActual;
        }
    }

    // Agrupar paradas físicas por cliente
    const gruposPorCliente = new Map(); // cid -> Array<{ anchorDom, items: [] }>
    const todosLosGrupos = [];

    for (const it of items) {
        if (!it.cid) continue;
        if (!gruposPorCliente.has(it.cid)) {
            gruposPorCliente.set(it.cid, []);
        }
        const gruposCli = gruposPorCliente.get(it.cid);
        const grupoExistente = gruposCli.find(g => esMismoPuntoFisico(g.anchorDom, it.dom, radioMetros));

        if (grupoExistente) {
            grupoExistente.items.push(it);
            // Si el ancla aún no tenía domicilio de un PEDIDO y este ítem es un PEDIDO con domicilio, preferirlo como canónico
            if (!grupoExistente.tienePedidoDom && it.kind === 'PEDIDO' && it.dom.id) {
                grupoExistente.anchorDom = { ...it.dom };
                grupoExistente.tienePedidoDom = true;
            } else if (!grupoExistente.anchorDom.id && it.dom.id) {
                grupoExistente.anchorDom = { ...it.dom };
            }
        } else {
            const nuevoGrupo = {
                cid: it.cid,
                anchorDom: { ...it.dom },
                tienePedidoDom: it.kind === 'PEDIDO' && Boolean(it.dom.id),
                items: [it]
            };
            gruposCli.push(nuevoGrupo);
            todosLosGrupos.push(nuevoGrupo);
        }
    }

    let actualizados = 0;

    for (const grupo of todosLosGrupos) {
        // Determinar orden canónico del grupo: menor orden explícito (< 999) o siguiente correlativo al final
        let ordenCanonico = null;
        for (const it of grupo.items) {
            if (it.ordenActual !== null && it.ordenActual > 0 && it.ordenActual < 999) {
                if (ordenCanonico === null || it.ordenActual < ordenCanonico) {
                    ordenCanonico = it.ordenActual;
                }
            }
        }
        if (ordenCanonico === null) {
            maxOrdenExplicito += 1;
            ordenCanonico = maxOrdenExplicito;
        }

        const domCanonicoId = grupo.anchorDom?.id || null;

        for (const it of grupo.items) {
            const targetDomId = domCanonicoId || it.dom?.id || it.rawDomId || null;
            const cambiaOrden = it.ordenActual !== ordenCanonico;
            // En paradas unificadas (2+ ítems en el mismo punto físico <= 120m) o ítems sin domicilio grabado,
            // alinear id_domicilio_entrega al domicilio canónico de la parada para coherencia total en BD
            const debeAlinearDom = Boolean(
                targetDomId &&
                it.rawDomId !== targetDomId &&
                (it.rawDomId === null || grupo.items.length > 1)
            );

            if (!cambiaOrden && !debeAlinearDom) continue;

            const finalDom = debeAlinearDom ? targetDomId : it.rawDomId;

            if (it.tabla === 'presupuestos') {
                await dbClient.query(
                    `UPDATE public.presupuestos
                     SET orden_entrega = $1,
                         id_domicilio_entrega = COALESCE($2, id_domicilio_entrega)
                     WHERE id = $3 AND id_ruta = $4`,
                    [ordenCanonico, finalDom, it.id, rid]
                );
                actualizados++;
            } else if (it.tabla === 'ordenes_tratamiento') {
                await dbClient.query(
                    `UPDATE public.ordenes_tratamiento
                     SET orden_entrega = $1,
                         id_domicilio_entrega = COALESCE($2, id_domicilio_entrega)
                     WHERE id = $3 AND id_ruta = $4`,
                    [ordenCanonico, finalDom, it.id, rid]
                );
                actualizados++;
            } else if (it.tabla === 'factura_pagos_efectivo') {
                await dbClient.query(
                    `UPDATE public.factura_pagos_efectivo
                     SET orden_entrega = $1,
                         id_domicilio_entrega = COALESCE($2, id_domicilio_entrega),
                         fecha_actualizacion = NOW()
                     WHERE id = $3 AND id_ruta = $4`,
                    [ordenCanonico, finalDom, it.id, rid]
                );
                actualizados++;
            }
        }
    }

    return { actualizados };
}

module.exports = {
    RADIO_MISMO_LOCAL_METROS,
    normalizarClienteIdRuta,
    normalizarCoordValida,
    calcularDistanciaMetros,
    esDireccionGenericaOVacia,
    normalizarDireccionTexto,
    esMismoPuntoFisico,
    filtrarDomiciliosAlternativosReales,
    sincronizarParadasFisicasEnRuta
};
