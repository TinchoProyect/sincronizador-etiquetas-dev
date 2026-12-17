'use strict';

/**
 * Helper de integración nativa para órdenes de Pool Mayorista (`PM-<orden_id>`)
 * dentro del circuito de Hojas de Ruta y App Móvil de choferes de LAMDA.
 *
 * Respeta estrictamente el candado SQL:
 *   liberado_para_despacho = TRUE AND cajas_aprobadas_qc > cajas_entregadas
 * y actualiza automáticamente el tracking visible de 7 etapas y la auditoría 360°.
 */

const { registrarEventoAuditoria } = require('./poolMayoristaService');

function esIdPoolOrden(id) {
    return /^PM-\d+$/i.test(String(id || '').trim());
}

function parsearIdPoolOrden(id) {
    const m = String(id || '').trim().match(/^PM-(\d+)$/i);
    if (!m) return null;
    const n = parseInt(m[1], 10);
    return Number.isInteger(n) && n > 0 ? n : null;
}

async function obtenerRotulosPorOrdenes(db, ordenIds = []) {
    const mapa = new Map();
    const ids = Array.from(new Set((ordenIds || []).map(Number).filter(n => Number.isInteger(n) && n > 0)));
    if (ids.length === 0) return mapa;

    const r = await db.query(
        `SELECT id, campana_id, orden_id, numero_caja_en_orden, codigo_rotulo, estado_qc, motivo_cuarentena, entregada_at
         FROM public.pool_cajas_rotulos
         WHERE orden_id = ANY($1::bigint[])
         ORDER BY orden_id ASC, numero_caja_en_orden ASC`,
        [ids]
    );
    for (const row of r.rows) {
        const oid = Number(row.orden_id);
        if (!mapa.has(oid)) mapa.set(oid, []);
        mapa.get(oid).push(row);
    }
    return mapa;
}

function mapearFilaPoolOrden(row, rotulos = [], incluirEstructuraMovil = false) {
    const oid = Number(row.id);
    const idHibrido = `PM-${oid}`;
    const cajasReservadas = Number(row.cantidad_cajas || 0);
    const cajasAprobadas = Number(row.cajas_aprobadas_qc || 0);
    const cajasCuarentena = Number(row.cajas_cuarentena_qc || 0);
    const cajasEntregadas = Number(row.cajas_entregadas || 0);
    const cajasPendientes = Math.max(0, cajasAprobadas - cajasEntregadas);
    const rotulosAprobados = (rotulos || []).filter(r => r.estado_qc === 'APROBADA');
    const clienteNombre = String(row.comprador_nombre_fantasia || row.comprador_razon_social || 'Cliente Pool').trim();
    const direccion = String(row.entrega_direccion || 'Domicilio a confirmar').trim();
    const localidad = String(row.entrega_localidad || 'La Plata').trim();
    const lat = row.entrega_latitud !== null && row.entrega_latitud !== undefined ? Number(row.entrega_latitud) : null;
    const lng = row.entrega_longitud !== null && row.entrega_longitud !== undefined ? Number(row.entrega_longitud) : null;
    const pesoCajaKg = Number(row.peso_neto_caja_kg || 10);

    const resumenArticulos = [{
        codigo_barras: row.codigo_orden,
        codigo_rotulo: rotulosAprobados.map(x => x.codigo_rotulo).join(', '),
        descripcion: `[${row.campana_codigo}] ${row.producto_nombre} · ${row.productor_marca} (${cajasPendientes} caja${cajasPendientes === 1 ? '' : 's'} de ${pesoCajaKg} kg)`,
        articulo: `[${row.campana_codigo}] ${row.producto_nombre} (${cajasPendientes} x ${pesoCajaKg}kg)`,
        nombre_oficial_lamda: `${row.producto_nombre} (${row.tipo_envase})`,
        cantidad: cajasPendientes > 0 ? cajasPendientes : cajasAprobadas
    }];

    const base = {
        id: idHibrido,
        id_presupuesto: idHibrido,
        es_pool_mayorista: true,
        pool_orden_id: oid,
        codigo_orden: row.codigo_orden,
        campana_id: Number(row.campana_id),
        campana_codigo: row.campana_codigo,
        campana_titulo: row.titulo_comercial,
        producto_nombre: row.producto_nombre,
        productor_marca: row.productor_marca,
        tipo_envase: row.tipo_envase,
        tipo_comprador: row.tipo_comprador,
        cliente_id: row.bunker_cliente_codigo || (row.bunker_cliente_id ? String(row.bunker_cliente_id) : `PROSP-${row.prospecto_id || oid}`),
        cliente_nombre: clienteNombre,
        comprador_razon_social: row.comprador_razon_social,
        comprador_cuit: row.comprador_cuit,
        contacto_nombre: row.contacto_nombre,
        telefono_contacto: row.contacto_whatsapp,
        direccion_entrega: direccion,
        localidad,
        provincia: 'Buenos Aires',
        latitud: lat,
        longitud: lng,
        instrucciones_entrega: row.entrega_horario_notas || null,
        cajas_reservadas: cajasReservadas,
        cajas_aprobadas_qc: cajasAprobadas,
        cajas_cuarentena_qc: cajasCuarentena,
        cajas_entregadas: cajasEntregadas,
        cajas_pendientes_entrega: cajasPendientes,
        kilos_pendientes: Math.round((cajasPendientes * pesoCajaKg) * 100) / 100,
        liberado_para_despacho: Boolean(row.liberado_para_despacho),
        liberado_tipo: row.liberado_tipo || null,
        liberado_por_actor: row.liberado_por_actor || null,
        estado_calidad_deposito: row.estado_calidad_deposito,
        motivo_cuarentena: row.motivo_cuarentena || null,
        estado: 'Pool Mayorista',
        estado_orden: row.estado,
        estado_logistico: row.estado_logistico_lamda || 'PENDIENTE_ASIGNAR',
        id_ruta: row.id_ruta_lamda ? Number(row.id_ruta_lamda) : null,
        orden_entrega: row.orden_entrega_lamda !== null && row.orden_entrega_lamda !== undefined ? Number(row.orden_entrega_lamda) : 999,
        total: Number(row.total_final || 0),
        total_final_con_iva: Number(row.total_final || 0),
        receptor_nombre: row.receptor_nombre || null,
        foto_entrega_url: row.foto_entrega_url || null,
        fecha_entrega_real: row.fecha_entrega_real || null,
        fecha: row.created_at,
        rotulos_aprobados: rotulosAprobados,
        items: resumenArticulos,
        articulos: resumenArticulos
    };

    if (!incluirEstructuraMovil) {
        return base;
    }

    return {
        ...base,
        cliente: {
            id: base.cliente_id,
            nombre: clienteNombre,
            telefono: row.contacto_whatsapp || null
        },
        domicilio: {
            id: `dom_pm_${oid}`,
            alias: `${row.productor_marca} · Pool`,
            direccion,
            localidad,
            provincia: 'Buenos Aires',
            telefono_contacto: row.contacto_whatsapp || null,
            instrucciones_entrega: [
                row.entrega_horario_notas,
                cajasCuarentena > 0 ? `ATENCIÓN: ${cajasCuarentena} caja(s) retenida(s) en cuarentena — entregar solo ${cajasPendientes}` : ''
            ].filter(Boolean).join(' · ') || null,
            latitud: lat,
            longitud: lng
        },
        pool_meta: {
            codigo_orden: row.codigo_orden,
            campana_codigo: row.campana_codigo,
            campana_titulo: row.titulo_comercial,
            productor_marca: row.productor_marca,
            producto_nombre: row.producto_nombre,
            peso_caja_kg: pesoCajaKg,
            cajas_reservadas: cajasReservadas,
            cajas_aprobadas_qc: cajasAprobadas,
            cajas_cuarentena_qc: cajasCuarentena,
            cajas_entregadas: cajasEntregadas,
            cajas_pendientes_entrega: cajasPendientes,
            rotulos_aprobados: rotulosAprobados.map(r => r.codigo_rotulo),
            motivo_cuarentena: row.motivo_cuarentena || null
        }
    };
}

const SELECT_POOL_ORDENES_BASE = `
    SELECT o.*,
           c.codigo AS campana_codigo,
           c.titulo_comercial,
           c.producto_nombre,
           c.tipo_envase,
           c.peso_neto_caja_kg,
           c.estado AS campana_estado,
           p.nombre_marca AS productor_marca,
           bc.codigo_bunker_cliente AS bunker_cliente_codigo
    FROM public.pool_ordenes o
    INNER JOIN public.pool_campanas c ON c.id = o.campana_id
    INNER JOIN public.pool_productores p ON p.id = c.productor_id
    LEFT JOIN public.bunker_clientes bc ON bc.id = o.bunker_cliente_id
`;

async function obtenerPoolOrdenesDisponibles(db) {
    const res = await db.query(
        `${SELECT_POOL_ORDENES_BASE}
         WHERE o.liberado_para_despacho = TRUE
           AND o.cajas_aprobadas_qc > o.cajas_entregadas
           AND o.id_ruta_lamda IS NULL
           AND o.estado NOT IN ('CANCELADA_POR_CLIENTE', 'CANCELADA_POOL_NO_COMPLETADO', 'CANCELADA_FALTA_DE_PAGO', 'ENTREGADA')
           AND c.estado NOT IN ('CANCELADA_SIN_CUPO', 'CANCELADA_ADMINISTRATIVA')
         ORDER BY o.created_at ASC, o.id ASC`
    );
    if (res.rowCount === 0) return [];
    const rotulosMap = await obtenerRotulosPorOrdenes(db, res.rows.map(r => r.id));
    return res.rows.map(r => mapearFilaPoolOrden(r, rotulosMap.get(Number(r.id)) || [], false));
}

async function obtenerPoolOrdenesPorRuta(db, rutaId, { incluirEstructuraMovil = false } = {}) {
    const res = await db.query(
        `${SELECT_POOL_ORDENES_BASE}
         WHERE o.id_ruta_lamda = $1::int
         ORDER BY o.orden_entrega_lamda ASC NULLS LAST, o.id ASC`,
        [Number(rutaId)]
    );
    if (res.rowCount === 0) return [];
    const rotulosMap = await obtenerRotulosPorOrdenes(db, res.rows.map(r => r.id));
    return res.rows.map(r => mapearFilaPoolOrden(r, rotulosMap.get(Number(r.id)) || [], incluirEstructuraMovil));
}

async function obtenerDetallesItemsPoolOrden(db, ordenId) {
    const res = await db.query(
        `SELECT o.id, o.codigo_orden, o.cajas_aprobadas_qc, o.cajas_cuarentena_qc, o.cajas_entregadas,
                c.codigo AS campana_codigo, c.producto_nombre, c.tipo_envase, c.peso_neto_caja_kg,
                p.nombre_marca AS productor_marca
         FROM public.pool_ordenes o
         INNER JOIN public.pool_campanas c ON c.id = o.campana_id
         INNER JOIN public.pool_productores p ON p.id = c.productor_id
         WHERE o.id = $1::bigint
         LIMIT 1`,
        [Number(ordenId)]
    );
    if (res.rowCount === 0) return [];
    const o = res.rows[0];
    const rotRes = await db.query(
        `SELECT codigo_rotulo, estado_qc, motivo_cuarentena
         FROM public.pool_cajas_rotulos
         WHERE orden_id = $1::bigint AND estado_qc = 'APROBADA'
         ORDER BY numero_caja_en_orden ASC`,
        [Number(ordenId)]
    );
    const pendientes = Math.max(0, Number(o.cajas_aprobadas_qc || 0) - Number(o.cajas_entregadas || 0));
    const codigos = rotRes.rows.map(r => r.codigo_rotulo).join(', ');
    return [{
        codigo_barras: o.codigo_orden,
        descripcion: `[${o.campana_codigo}] ${o.producto_nombre} (${o.productor_marca}) · ${o.tipo_envase}${codigos ? ` · Rótulos: ${codigos}` : ''}`,
        articulo: `[${o.codigo_orden}] ${o.producto_nombre} (${o.productor_marca})`,
        cantidad: pendientes > 0 ? pendientes : Number(o.cajas_aprobadas_qc || 1)
    }];
}

async function asignarPoolOrdenesARuta(client, rutaId, ordenIds = [], usuarioId = null) {
    const ids = Array.from(new Set((ordenIds || []).map(Number).filter(n => Number.isInteger(n) && n > 0)));
    if (ids.length === 0) return [];

    const q = await client.query(
        `SELECT o.id, o.campana_id, o.codigo_orden, o.liberado_para_despacho,
                o.cajas_aprobadas_qc, o.cajas_entregadas, o.cajas_cuarentena_qc,
                o.id_ruta_lamda, o.estado, o.entrega_latitud, o.entrega_longitud
         FROM public.pool_ordenes o
         WHERE o.id = ANY($1::bigint[])
         FOR UPDATE`,
        [ids]
    );
    if (q.rowCount !== ids.length) {
        throw new Error('Algunas órdenes de Pool Mayorista seleccionadas no existen.');
    }

    for (const o of q.rows) {
        if (!o.liberado_para_despacho) {
            throw new Error(`Candado de seguridad: la orden ${o.codigo_orden} no está liberada para despacho por el productor.`);
        }
        const pendientes = Number(o.cajas_aprobadas_qc || 0) - Number(o.cajas_entregadas || 0);
        if (pendientes <= 0) {
            throw new Error(`La orden ${o.codigo_orden} no tiene cajas aprobadas en QC pendientes de entrega.`);
        }
        if (o.id_ruta_lamda && Number(o.id_ruta_lamda) !== Number(rutaId)) {
            throw new Error(`La orden ${o.codigo_orden} ya está asignada a otra ruta (#${o.id_ruta_lamda}).`);
        }
        if (['CANCELADA_POR_CLIENTE', 'CANCELADA_POOL_NO_COMPLETADO', 'CANCELADA_FALTA_DE_PAGO', 'ENTREGADA'].includes(o.estado)) {
            throw new Error(`La orden ${o.codigo_orden} se encuentra en estado ${o.estado} y no puede asignarse.`);
        }
    }

    const maxOrdRes = await client.query(
        `SELECT COALESCE(MAX(orden_entrega_lamda), 0) AS max_ord FROM public.pool_ordenes WHERE id_ruta_lamda = $1::int`,
        [Number(rutaId)]
    );
    let nextOrd = Number(maxOrdRes.rows[0]?.max_ord || 0);
    const asignadas = [];

    for (const o of q.rows) {
        nextOrd += 1;
        await client.query(
            `UPDATE public.pool_ordenes
             SET id_ruta_lamda = $1::int,
                 orden_entrega_lamda = COALESCE(orden_entrega_lamda, $2::int),
                 estado_logistico_lamda = 'ASIGNADO',
                 updated_at = NOW()
             WHERE id = $3::bigint`,
            [Number(rutaId), nextOrd, Number(o.id)]
        );
        await registrarEventoAuditoria(client, {
            campanaId: o.campana_id,
            ordenId: o.id,
            actorTipo: 'LAMDA_ADMIN',
            actorId: usuarioId || 1,
            actorNombre: 'Operador Logística LAMDA',
            tipoEvento: 'ASIGNADA_A_RUTA_LOCAL',
            entidadAfectada: 'ORDEN',
            estadoAnterior: o.estado,
            estadoNuevo: o.estado,
            visibleCliente: false,
            payload: { ruta_id: Number(rutaId), orden_entrega: nextOrd }
        });
        asignadas.push(o.id);
    }

    return asignadas;
}

async function marcarPoolOrdenesEnCamino(client, rutaId, usuarioId = null) {
    const res = await client.query(
        `SELECT id, campana_id, codigo_orden, estado, estado_logistico_lamda, cajas_aprobadas_qc, cajas_entregadas, cajas_cuarentena_qc
         FROM public.pool_ordenes
         WHERE id_ruta_lamda = $1::int
           AND liberado_para_despacho = TRUE
           AND cajas_aprobadas_qc > cajas_entregadas
         FOR UPDATE`,
        [Number(rutaId)]
    );
    if (res.rowCount === 0) return [];

    const ids = res.rows.map(r => Number(r.id));
    await client.query(
        `UPDATE public.pool_ordenes
         SET estado = 'EN_REPARTO_LOCAL',
             estado_logistico_lamda = 'EN_CAMINO',
             updated_at = NOW()
         WHERE id = ANY($1::bigint[])`,
        [ids]
    );

    const campIds = new Set();
    for (const o of res.rows) {
        campIds.add(Number(o.campana_id));
        const aEntregar = Number(o.cajas_aprobadas_qc || 0) - Number(o.cajas_entregadas || 0);
        await registrarEventoAuditoria(client, {
            campanaId: o.campana_id,
            ordenId: o.id,
            actorTipo: 'LAMDA_CHOFER',
            actorId: usuarioId || 1,
            actorNombre: 'Reparto Local LAMDA La Plata',
            tipoEvento: 'EN_REPARTO_LOCAL',
            entidadAfectada: 'ORDEN',
            estadoAnterior: o.estado,
            estadoNuevo: 'EN_REPARTO_LOCAL',
            visibleCliente: true,
            tituloVisibleCliente: `En reparto local hacia tu comercio (${aEntregar} caja${aEntregar === 1 ? '' : 's'})`,
            payload: { ruta_id: Number(rutaId), cajas_en_reparto: aEntregar }
        });
    }

    for (const cid of campIds) {
        await client.query(
            `UPDATE public.pool_campanas
             SET estado = 'EN_REPARTO_LOCAL', updated_at = NOW()
             WHERE id = $1::bigint AND estado IN ('EN_DEPOSITO_LAMDA', 'EN_TRANSITO_ORIGEN', 'LISTA_PARA_DESPACHO')`,
            [cid]
        );
    }

    return ids;
}

async function revertirPoolOrdenesAAsignado(client, rutaId) {
    const res = await client.query(
        `UPDATE public.pool_ordenes
         SET estado_logistico_lamda = 'ASIGNADO',
             estado = CASE
                 WHEN cajas_entregadas > 0 THEN 'ENTREGADA_PARCIAL'
                 ELSE 'EN_DEPOSITO_LAMDA'
             END,
             updated_at = NOW()
         WHERE id_ruta_lamda = $1::int
           AND cajas_aprobadas_qc > cajas_entregadas
         RETURNING id`,
        [Number(rutaId)]
    );
    return res.rows.map(r => Number(r.id));
}

async function liberarPoolOrdenesNoEntregadasDeRuta(client, rutaId) {
    const res = await client.query(
        `UPDATE public.pool_ordenes
         SET id_ruta_lamda = NULL,
             orden_entrega_lamda = 999,
             estado_logistico_lamda = CASE
                 WHEN cajas_entregadas > 0 THEN 'ENTREGADO_PARCIAL'
                 ELSE 'PENDIENTE_ASIGNAR'
             END,
             estado = CASE
                 WHEN cajas_entregadas > 0 THEN 'ENTREGADA_PARCIAL'
                 ELSE 'EN_DEPOSITO_LAMDA'
             END,
             updated_at = NOW()
         WHERE id_ruta_lamda = $1::int
           AND cajas_aprobadas_qc > cajas_entregadas
         RETURNING id`,
        [Number(rutaId)]
    );
    return res.rows.map(r => Number(r.id));
}

async function confirmarEntregaPoolOrden(client, {
    ordenId,
    cajasEntregadasAhora = null,
    receptorNombre = '',
    receptorDni = null,
    observaciones = null,
    latitud = null,
    longitud = null,
    fotoEntregaArchivoId = null,
    fotoEntregaUrl = null,
    choferUsuarioId = null
}) {
    const ordRes = await client.query(
        `SELECT * FROM public.pool_ordenes WHERE id = $1::bigint FOR UPDATE`,
        [Number(ordenId)]
    );
    if (ordRes.rowCount === 0) {
        const err = new Error('Orden de Pool Mayorista no encontrada.');
        err.statusCode = 404;
        throw err;
    }
    const o = ordRes.rows[0];
    if (!o.liberado_para_despacho) {
        const err = new Error(`Candado de seguridad: la orden ${o.codigo_orden} no está liberada para entrega.`);
        err.statusCode = 409;
        throw err;
    }
    const aprobadas = Number(o.cajas_aprobadas_qc || 0);
    const yaEntregadas = Number(o.cajas_entregadas || 0);
    const cuarentena = Number(o.cajas_cuarentena_qc || 0);
    const pendientes = aprobadas - yaEntregadas;
    if (pendientes <= 0) {
        const err = new Error(`La orden ${o.codigo_orden} no tiene cajas aprobadas pendientes de entrega.`);
        err.statusCode = 409;
        throw err;
    }

    const aEntregar = cajasEntregadasAhora !== null && cajasEntregadasAhora !== undefined && cajasEntregadasAhora !== ''
        ? parseInt(cajasEntregadasAhora, 10)
        : pendientes;

    if (!Number.isInteger(aEntregar) || aEntregar < 1 || aEntregar > pendientes) {
        const err = new Error(`Cantidad inválida: podés entregar entre 1 y ${pendientes} cajas aprobadas.`);
        err.statusCode = 400;
        throw err;
    }

    const nuevoTotalEntregado = yaEntregadas + aEntregar;
    const entregaCompletaOrden = nuevoTotalEntregado >= Number(o.cantidad_cajas) && cuarentena === 0;
    const nuevoEstadoOrden = entregaCompletaOrden ? 'ENTREGADA' : 'ENTREGADA_PARCIAL';
    const nuevoEstadoLog = (nuevoTotalEntregado >= aprobadas && cuarentena === 0)
        ? 'ENTREGADO'
        : 'ENTREGADO_PARCIAL';

    const receptorClean = String(receptorNombre || '').trim();
    if (!receptorClean) {
        const err = new Error('Ingresá el nombre de quien recibe la mercadería.');
        err.statusCode = 400;
        throw err;
    }

    const upd = await client.query(
        `UPDATE public.pool_ordenes
         SET cajas_entregadas = $2::int,
             estado = $3::text,
             estado_logistico_lamda = $4::text,
             receptor_nombre = $5::text,
             receptor_dni = COALESCE(NULLIF($6::text, ''), receptor_dni),
             observaciones_entrega = COALESCE(NULLIF($7::text, ''), observaciones_entrega),
             foto_entrega_archivo_id = COALESCE($8::bigint, foto_entrega_archivo_id),
             foto_entrega_url = COALESCE(NULLIF($9::text, ''), foto_entrega_url),
             latitud_entrega = COALESCE($10::numeric, latitud_entrega),
             longitud_entrega = COALESCE($11::numeric, longitud_entrega),
             fecha_entrega_real = NOW(),
             updated_at = NOW()
         WHERE id = $1::bigint
         RETURNING *`,
        [
            o.id,
            nuevoTotalEntregado,
            nuevoEstadoOrden,
            nuevoEstadoLog,
            receptorClean,
            receptorDni ? String(receptorDni).trim() : null,
            observaciones ? String(observaciones).trim() : null,
            fotoEntregaArchivoId ? Number(fotoEntregaArchivoId) : null,
            fotoEntregaUrl ? String(fotoEntregaUrl).trim() : null,
            latitud !== null && latitud !== undefined && latitud !== '' ? Number(latitud) : null,
            longitud !== null && longitud !== undefined && longitud !== '' ? Number(longitud) : null
        ]
    );

    // Marcar los primeros `aEntregar` rótulos APROBADA de esta orden como ENTREGADA
    await client.query(
        `UPDATE public.pool_cajas_rotulos
         SET estado_qc = 'ENTREGADA',
             entregada_at = NOW(),
             updated_at = NOW()
         WHERE id IN (
             SELECT id FROM public.pool_cajas_rotulos
             WHERE orden_id = $1::bigint AND estado_qc = 'APROBADA'
             ORDER BY numero_caja_en_orden ASC
             LIMIT $2::int
         )`,
        [o.id, aEntregar]
    );

    const notaCuarentena = cuarentena > 0
        ? ` (${cuarentena} caja${cuarentena === 1 ? '' : 's'} retenida${cuarentena === 1 ? '' : 's'} en cuarentena para recambio)`
        : '';
    const tituloVisible = entregaCompletaOrden
        ? `Entregado en local (${nuevoTotalEntregado}/${o.cantidad_cajas} cajas) — Recibió: ${receptorClean}`
        : `Entrega parcial en local (${nuevoTotalEntregado}/${o.cantidad_cajas} cajas)${notaCuarentena} — Recibió: ${receptorClean}`;

    await registrarEventoAuditoria(client, {
        campanaId: o.campana_id,
        ordenId: o.id,
        actorTipo: 'LAMDA_CHOFER',
        actorId: choferUsuarioId || 1,
        actorNombre: 'Chofer Reparto Local',
        tipoEvento: entregaCompletaOrden ? 'ENTREGA_LOCAL_CONFIRMADA' : 'ENTREGA_LOCAL_PARCIAL_CONFIRMADA',
        entidadAfectada: 'ORDEN',
        estadoAnterior: o.estado,
        estadoNuevo: nuevoEstadoOrden,
        visibleCliente: true,
        tituloVisibleCliente: tituloVisible,
        archivoId: fotoEntregaArchivoId ? Number(fotoEntregaArchivoId) : null,
        payload: {
            cajas_entregadas_ahora: aEntregar,
            cajas_entregadas_total: nuevoTotalEntregado,
            cajas_aprobadas_qc: aprobadas,
            cajas_cuarentena_qc: cuarentena,
            receptor_nombre: receptorClean,
            receptor_dni: receptorDni || null,
            foto_entrega_url: fotoEntregaUrl || null,
            observaciones: observaciones || null
        }
    });

    // Verificar si toda la campaña completó entregas disponibles para pasar a FINALIZADA_PENDIENTE_LIQUIDACION
    const pendCampRes = await client.query(
        `SELECT COUNT(*)::int AS pend
         FROM public.pool_ordenes
         WHERE campana_id = $1::bigint
           AND estado NOT IN ('CANCELADA_POR_CLIENTE', 'CANCELADA_POOL_NO_COMPLETADO', 'CANCELADA_FALTA_DE_PAGO', 'ENTREGADA')
           AND cajas_aprobadas_qc > cajas_entregadas`,
        [o.campana_id]
    );
    if ((pendCampRes.rows[0]?.pend || 0) === 0) {
        await client.query(
            `UPDATE public.pool_campanas
             SET estado = CASE
                 WHEN estado IN ('EN_DEPOSITO_LAMDA', 'EN_REPARTO_LOCAL') THEN 'FINALIZADA_PENDIENTE_LIQUIDACION'
                 ELSE estado
             END,
             updated_at = NOW()
             WHERE id = $1::bigint`,
            [o.campana_id]
        );
    }

    return upd.rows[0];
}

async function registrarIncidenciaAusentePoolOrden(client, { ordenId, motivo = '', choferUsuarioId = null }) {
    const ordRes = await client.query(
        `SELECT * FROM public.pool_ordenes WHERE id = $1::bigint FOR UPDATE`,
        [Number(ordenId)]
    );
    if (ordRes.rowCount === 0) {
        const err = new Error('Orden de Pool Mayorista no encontrada.');
        err.statusCode = 404;
        throw err;
    }
    const o = ordRes.rows[0];
    const nuevoEstadoOrden = Number(o.cajas_entregadas || 0) > 0 ? 'ENTREGADA_PARCIAL' : 'EN_DEPOSITO_LAMDA';

    const upd = await client.query(
        `UPDATE public.pool_ordenes
         SET id_ruta_lamda = NULL,
             orden_entrega_lamda = 999,
             estado_logistico_lamda = 'INCIDENCIA_AUSENTE',
             estado = $2::text,
             observaciones_entrega = TRIM(CONCAT(COALESCE(observaciones_entrega, ''), CASE WHEN COALESCE(observaciones_entrega, '') <> '' THEN ' | ' ELSE '' END, 'Ausente/No concretada: ', $3::text)),
             updated_at = NOW()
         WHERE id = $1::bigint
         RETURNING *`,
        [o.id, nuevoEstadoOrden, String(motivo || 'Comercio cerrado / Ausente').trim()]
    );

    await registrarEventoAuditoria(client, {
        campanaId: o.campana_id,
        ordenId: o.id,
        actorTipo: 'LAMDA_CHOFER',
        actorId: choferUsuarioId || 1,
        actorNombre: 'Chofer Reparto Local',
        tipoEvento: 'VISITA_LOCAL_AUSENTE',
        entidadAfectada: 'ORDEN',
        estadoAnterior: o.estado,
        estadoNuevo: nuevoEstadoOrden,
        visibleCliente: true,
        tituloVisibleCliente: `Visita local no concretada: ${String(motivo || 'Se reprograma envío').trim()}`,
        payload: { motivo }
    });

    return upd.rows[0];
}

module.exports = {
    esIdPoolOrden,
    parsearIdPoolOrden,
    obtenerPoolOrdenesDisponibles,
    obtenerPoolOrdenesPorRuta,
    obtenerDetallesItemsPoolOrden,
    asignarPoolOrdenesARuta,
    marcarPoolOrdenesEnCamino,
    revertirPoolOrdenesAAsignado,
    liberarPoolOrdenesNoEntregadasDeRuta,
    confirmarEntregaPoolOrden,
    registrarIncidenciaAusentePoolOrden
};
