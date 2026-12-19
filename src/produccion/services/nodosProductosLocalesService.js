'use strict';

/**
 * ============================================================================
 * SERVICIO AISLADO — PRODUCTOS Y RESERVAS LOCALES AL RETIRAR (ETAPA 15)
 * ============================================================================
 * Alternativa 2 (Vidriera Unificada con Reserva Local al Retirar):
 *   - 100% aislado de Banco Galicia (`fin_movimientos_bancarios`), `presupuestos`,
 *     `stock_real_consolidado`, Factura B ARCA y `nodos_liquidaciones_lote`.
 *   - Solo opera cuando `nodos_maestro.permite_productos_locales_retiro === true`.
 *   - En textos públicos / Marca Blanca: CERO menciones a "LAMDA" ni a "nodo".
 */

const crypto = require('crypto');
const db = require('../config/database');
const nodosRetiroMapaHelper = require('../../shared/nodosRetiroMapaHelper');

const MEDIOS_COBRO_LOCAL_VALIDOS = new Set(['EFECTIVO', 'TRANSFERENCIA_ANFITRION', 'OTRO']);

function sanitizarMarcaBlancaLocal(texto = '', fallback = '') {
    const out = String(texto ?? '')
        .replace(/\bnodos?\s+barriales?\b/gi, 'tienda')
        .replace(/\bnodos?\b/gi, 'punto de retiro')
        .replace(/\blamda(\.ser\.martin)?\b/gi, '')
        .replace(/\s{2,}/g, ' ')
        .trim();
    return out || fallback;
}

function sanitizarAliasAnfitrion(raw = '') {
    const s = String(raw ?? '').trim().slice(0, 120);
    if (!s || /lamda/i.test(s)) return '';
    return s;
}

function normalizarConfigProductosLocales(raw = {}, nodoFallback = {}) {
    const src = (raw && typeof raw === 'object' && !Array.isArray(raw)) ? raw : {};
    const nombreMarca = sanitizarMarcaBlancaLocal(nodoFallback?.nombre_marca || 'este punto de retiro', 'este punto de retiro');
    return {
        alias_anfitrion: sanitizarAliasAnfitrion(src.alias_anfitrion || ''),
        titular_anfitrion: sanitizarMarcaBlancaLocal(String(src.titular_anfitrion || '').slice(0, 140), ''),
        cbu_anfitrion: String(src.cbu_anfitrion || '').replace(/[^0-9A-Za-z.\-_ ]/g, '').trim().slice(0, 40),
        nota_retiro_local: sanitizarMarcaBlancaLocal(
            String(src.nota_retiro_local || '').slice(0, 260),
            `Se abona directamente a ${nombreMarca} al retirar (efectivo o transferencia a su cuenta).`
        ),
        etiqueta_seccion_vidriera: sanitizarMarcaBlancaLocal(
            String(src.etiqueta_seccion_vidriera || '').slice(0, 100),
            `Directo de ${nombreMarca}`
        ),
        subtitulo_seccion_vidriera: sanitizarMarcaBlancaLocal(
            String(src.subtitulo_seccion_vidriera || '').slice(0, 180),
            'Reservás hoy online y abonás directamente al retirar.'
        )
    };
}

function serializarProductoLocal(row) {
    if (!row) return null;
    const stockRaw = row.stock_local_cantidad;
    const stockNum = (stockRaw === null || stockRaw === undefined || stockRaw === '')
        ? null
        : Math.max(0, Math.round(Number(stockRaw) || 0));
    const disponible = Boolean(row.disponible) && (stockNum === null || stockNum > 0);
    return {
        id: Number(row.id),
        nodo_id: Number(row.nodo_id),
        nombre: String(row.nombre || '').trim(),
        presentacion: String(row.presentacion || '').trim(),
        categoria: String(row.categoria || 'Directo del productor').trim(),
        descripcion: String(row.descripcion || '').trim(),
        precio_local: Number(row.precio_local || 0),
        disponible_flag: Boolean(row.disponible),
        disponible,
        stock_local_cantidad: stockNum,
        activo: Boolean(row.activo),
        orden: Number(row.orden ?? 100),
        foto_url: row.foto_url ? String(row.foto_url).trim() : null,
        es_producto_local: true,
        created_at: row.created_at || null,
        updated_at: row.updated_at || null
    };
}

function construirQrPayloadReservaLocal(codigoReserva, trackingToken) {
    const cod = String(codigoReserva || '').trim().toUpperCase();
    const pref = String(trackingToken || '').trim().slice(0, 8);
    return `LAMDA-RES-LOCAL|${cod}|${pref}`;
}

function serializarReservaLocal(row, items = []) {
    if (!row) return null;
    const itemsArr = Array.isArray(items) ? items.map(it => ({
        id: it.id ? Number(it.id) : null,
        producto_local_id: it.producto_local_id ? Number(it.producto_local_id) : null,
        nombre_producto: sanitizarMarcaBlancaLocal(it.nombre_producto || 'Producto local', 'Producto local'),
        presentacion: sanitizarMarcaBlancaLocal(it.presentacion || '', ''),
        cantidad: Math.max(1, Number(it.cantidad || 1)),
        precio_unitario_local: Number(it.precio_unitario_local || 0),
        subtotal_local: Number(it.subtotal_local || 0)
    })) : [];
    const resumenTexto = itemsArr.map(it =>
        `${it.cantidad}x ${it.nombre_producto}${it.presentacion ? ` (${it.presentacion})` : ''}`
    ).join(' · ');

    return {
        id: Number(row.id),
        codigo_reserva: String(row.codigo_reserva || '').trim(),
        nodo_id: Number(row.nodo_id),
        vecino_id: row.vecino_id ? Number(row.vecino_id) : null,
        pedido_vecino_id: row.pedido_vecino_id ? Number(row.pedido_vecino_id) : null,
        es_reserva_local_pura: !row.pedido_vecino_id,
        tracking_token: row.tracking_token || null,
        qr_retiro_payload: row.tracking_token
            ? construirQrPayloadReservaLocal(row.codigo_reserva, row.tracking_token)
            : null,
        vecino_nombre: String(row.vecino_nombre || '').trim(),
        vecino_telefono: String(row.vecino_telefono || '').trim(),
        vecino_email: row.vecino_email ? String(row.vecino_email).trim() : null,
        fecha_retiro_label: String(row.fecha_retiro_label || '').trim(),
        ventana_horaria_label: String(row.ventana_horaria_label || '').trim(),
        subtotal_local: Number(row.subtotal_local || 0),
        estado_reserva: String(row.estado_reserva || 'RESERVADO').toUpperCase(),
        cobro_local_confirmado: Boolean(row.cobro_local_confirmado),
        medio_cobro_local: row.medio_cobro_local || null,
        confirmado_entrega_check: Boolean(row.confirmado_entrega_check),
        entregado_at: row.entregado_at || null,
        entregado_por: row.entregado_por || null,
        observaciones: String(row.observaciones || '').trim(),
        es_simulacion: Boolean(row.es_simulacion),
        resumen_items_texto: resumenTexto,
        items: itemsArr,
        created_at: row.created_at || null,
        updated_at: row.updated_at || null
    };
}

async function _obtenerNodoConFlag(runner, nodoId, { exigirHabilitado = true } = {}) {
    const nid = Number(nodoId || 0);
    if (!Number.isInteger(nid) || nid <= 0) {
        const err = new Error('Identificador de tienda inválido.');
        err.statusCode = 400;
        throw err;
    }
    const res = await runner.query(
        `SELECT id, slug, nombre_marca, gestor_nombre, gestor_telefono, direccion_retiro,
                barrio_zona, latitud, longitud, permitir_retiro_nodo, config_retiro_local,
                config_perfil_publico, color_primario, tema_visual, logo_original_base64,
                activo, COALESCE(modo_prueba, false) AS modo_prueba,
                COALESCE(permite_productos_locales_retiro, false) AS permite_productos_locales_retiro,
                COALESCE(config_productos_locales, '{}'::jsonb) AS config_productos_locales
         FROM public.nodos_maestro
         WHERE id = $1::int
         LIMIT 1`,
        [nid]
    );
    if (res.rows.length === 0) {
        const err = new Error('Tienda no encontrada.');
        err.statusCode = 404;
        throw err;
    }
    const nodo = res.rows[0];
    if (exigirHabilitado && !nodo.permite_productos_locales_retiro) {
        const err = new Error('Esta tienda no tiene habilitada la función de productos locales de retiro.');
        err.statusCode = 403;
        throw err;
    }
    return nodo;
}

async function listarProductosLocalesNodo(runner, nodoId, { soloPublicables = false } = {}) {
    const q = runner || db;
    const nid = Number(nodoId || 0);
    if (!Number.isInteger(nid) || nid <= 0) return [];
    const condExtra = soloPublicables
        ? 'AND activo = true'
        : 'AND activo = true';
    const res = await q.query(
        `SELECT *
         FROM public.nodos_productos_locales
         WHERE nodo_id = $1::int
           ${condExtra}
         ORDER BY orden ASC, id ASC`,
        [nid]
    );
    return res.rows.map(serializarProductoLocal);
}

async function guardarProductoLocalGestor(nodoId, payload = {}, productoId = null) {
    const nodo = await _obtenerNodoConFlag(db, nodoId, { exigirHabilitado: true });
    const pid = productoId ? Number(productoId) : null;

    const nombre = String(payload.nombre || '').trim().slice(0, 160);
    if (!nombre) {
        const err = new Error('El nombre del producto local es obligatorio.');
        err.statusCode = 400;
        throw err;
    }
    const presentacion = String(payload.presentacion || '').trim().slice(0, 80);
    const categoria = String(payload.categoria || 'Directo del productor').trim().slice(0, 100) || 'Directo del productor';
    const descripcion = String(payload.descripcion || '').trim().slice(0, 600);
    const precioRaw = Number(payload.precio_local);
    if (!Number.isFinite(precioRaw) || precioRaw < 0) {
        const err = new Error('Indicá un precio válido (mayor o igual a $0).');
        err.statusCode = 400;
        throw err;
    }
    const precioLocal = Number(precioRaw.toFixed(2));
    const disponible = payload.disponible !== undefined ? Boolean(payload.disponible) : true;

    let stockLocal = null;
    if (payload.stock_local_cantidad !== undefined && payload.stock_local_cantidad !== null && String(payload.stock_local_cantidad).trim() !== '') {
        const stNum = Math.round(Number(payload.stock_local_cantidad));
        if (!Number.isFinite(stNum) || stNum < 0) {
            const err = new Error('El stock local debe ser un número entero mayor o igual a 0 (o dejarse vacío para sin límite).');
            err.statusCode = 400;
            throw err;
        }
        stockLocal = stNum;
    }

    const orden = (payload.orden !== undefined && payload.orden !== null && String(payload.orden).trim() !== '')
        ? Math.max(0, Math.round(Number(payload.orden) || 0))
        : 100;
    const fotoUrlRaw = payload.foto_url !== undefined ? String(payload.foto_url || '').trim().slice(0, 500) : undefined;

    if (pid) {
        const exRes = await db.query(
            `SELECT * FROM public.nodos_productos_locales WHERE id = $1::int AND nodo_id = $2::int LIMIT 1`,
            [pid, nodo.id]
        );
        if (exRes.rows.length === 0) {
            const err = new Error('Producto local no encontrado en esta tienda.');
            err.statusCode = 404;
            throw err;
        }
        const fotoFinal = fotoUrlRaw !== undefined ? (fotoUrlRaw || null) : exRes.rows[0].foto_url;
        const upd = await db.query(
            `UPDATE public.nodos_productos_locales
             SET nombre = $3,
                 presentacion = $4,
                 categoria = $5,
                 descripcion = $6,
                 precio_local = $7,
                 disponible = $8,
                 stock_local_cantidad = $9,
                 orden = $10,
                 foto_url = $11,
                 activo = COALESCE($12, activo),
                 updated_at = NOW()
             WHERE id = $1::int AND nodo_id = $2::int
             RETURNING *`,
            [
                pid,
                nodo.id,
                nombre,
                presentacion,
                categoria,
                descripcion,
                precioLocal,
                disponible,
                stockLocal,
                orden,
                fotoFinal,
                payload.activo !== undefined ? Boolean(payload.activo) : null
            ]
        );
        return serializarProductoLocal(upd.rows[0]);
    }

    const ins = await db.query(
        `INSERT INTO public.nodos_productos_locales (
            nodo_id, nombre, presentacion, categoria, descripcion,
            precio_local, disponible, stock_local_cantidad, activo, orden, foto_url
         ) VALUES ($1::int, $2, $3, $4, $5, $6, $7, $8, true, $9, $10)
         RETURNING *`,
        [
            nodo.id,
            nombre,
            presentacion,
            categoria,
            descripcion,
            precioLocal,
            disponible,
            stockLocal,
            orden,
            fotoUrlRaw || null
        ]
    );
    return serializarProductoLocal(ins.rows[0]);
}

async function eliminarProductoLocalGestor(nodoId, productoId) {
    const nodo = await _obtenerNodoConFlag(db, nodoId, { exigirHabilitado: true });
    const pid = Number(productoId || 0);
    const upd = await db.query(
        `UPDATE public.nodos_productos_locales
         SET activo = false,
             disponible = false,
             updated_at = NOW()
         WHERE id = $1::int AND nodo_id = $2::int
         RETURNING *`,
        [pid, nodo.id]
    );
    if (upd.rows.length === 0) {
        const err = new Error('Producto local no encontrado en esta tienda.');
        err.statusCode = 404;
        throw err;
    }
    return { ok: true, id: pid, producto: serializarProductoLocal(upd.rows[0]) };
}

async function actualizarConfigProductosLocalesGestor(nodoId, payload = {}) {
    const nodo = await _obtenerNodoConFlag(db, nodoId, { exigirHabilitado: true });
    const previo = (nodo.config_productos_locales && typeof nodo.config_productos_locales === 'object')
        ? nodo.config_productos_locales
        : {};
    const merged = normalizarConfigProductosLocales({
        ...previo,
        ...(payload && typeof payload === 'object' ? payload : {})
    }, nodo);
    const upd = await db.query(
        `UPDATE public.nodos_maestro
         SET config_productos_locales = $2::jsonb,
             updated_at = NOW()
         WHERE id = $1::int
         RETURNING config_productos_locales`,
        [nodo.id, JSON.stringify(merged)]
    );
    return normalizarConfigProductosLocales(upd.rows[0]?.config_productos_locales || merged, nodo);
}

async function validarYPrepararItemsLocalesTx(client, nodo, itemsLocalesReq = []) {
    if (!Array.isArray(itemsLocalesReq) || itemsLocalesReq.length === 0) {
        return { itemsLocalesValidados: [], subtotalLocal: 0 };
    }
    if (!nodo || !nodo.permite_productos_locales_retiro) {
        const err = new Error('Esta tienda no admite reservas de productos locales.');
        err.statusCode = 400;
        err.code = 'PRODUCTOS_LOCALES_NO_HABILITADOS';
        throw err;
    }

    // Consolidar cantidades por producto_local_id
    const cantPorId = new Map();
    for (const reqIt of itemsLocalesReq) {
        const idNum = Number(reqIt?.producto_local_id ?? reqIt?.id ?? 0);
        const cantNum = Math.round(Number(reqIt?.cantidad || 0));
        if (!Number.isInteger(idNum) || idNum <= 0 || !Number.isFinite(cantNum) || cantNum < 1) {
            const err = new Error('Uno de los productos locales seleccionados no es válido.');
            err.statusCode = 400;
            throw err;
        }
        cantPorId.set(idNum, (cantPorId.get(idNum) || 0) + cantNum);
    }

    const ids = Array.from(cantPorId.keys());
    const rowsRes = await client.query(
        `SELECT *
         FROM public.nodos_productos_locales
         WHERE nodo_id = $1::int
           AND id = ANY($2::int[])
         FOR UPDATE`,
        [Number(nodo.id), ids]
    );
    const mapaRows = new Map(rowsRes.rows.map(r => [Number(r.id), r]));

    const itemsLocalesValidados = [];
    let subtotalLocal = 0;
    for (const idNum of ids) {
        const cant = cantPorId.get(idNum);
        const prod = mapaRows.get(idNum);
        if (!prod || prod.activo === false) {
            const err = new Error(`Uno de los productos locales seleccionados (#${idNum}) ya no está disponible.`);
            err.statusCode = 409;
            throw err;
        }
        if (prod.disponible === false) {
            const err = new Error(`"${prod.nombre}${prod.presentacion ? ' ' + prod.presentacion : ''}" se encuentra pausado momentáneamente.`);
            err.statusCode = 409;
            throw err;
        }
        if (prod.stock_local_cantidad !== null && prod.stock_local_cantidad !== undefined) {
            const dispStock = Number(prod.stock_local_cantidad);
            if (cant > dispStock) {
                const err = new Error(
                    dispStock <= 0
                        ? `"${prod.nombre}${prod.presentacion ? ' ' + prod.presentacion : ''}" se encuentra sin stock momentáneo.`
                        : `Solo quedan ${dispStock} u. disponibles de "${prod.nombre}${prod.presentacion ? ' ' + prod.presentacion : ''}".`
                );
                err.statusCode = 409;
                throw err;
            }
        }
        const pUnit = Number(prod.precio_local || 0);
        const sub = Number((pUnit * cant).toFixed(2));
        subtotalLocal = Number((subtotalLocal + sub).toFixed(2));
        itemsLocalesValidados.push({
            producto_local_id: Number(prod.id),
            nombre_producto: prod.nombre,
            presentacion: prod.presentacion || '',
            cantidad: cant,
            precio_unitario_local: pUnit,
            subtotal_local: sub,
            tenia_stock_numerico: prod.stock_local_cantidad !== null && prod.stock_local_cantidad !== undefined
        });
    }

    return { itemsLocalesValidados, subtotalLocal };
}

async function crearReservaLocalTx(client, {
    nodo,
    vecinoId = null,
    pedidoVecinoId = null,
    vecinoNombre,
    vecinoTelefono,
    vecinoEmail = null,
    fechaRetiroLabel = '',
    ventanaHorariaLabel = '',
    itemsLocalesValidados = [],
    subtotalLocal = 0,
    observaciones = '',
    esSimulacion = false
}) {
    if (!Array.isArray(itemsLocalesValidados) || itemsLocalesValidados.length === 0) {
        return null;
    }

    let codigoReserva;
    if (esSimulacion) {
        const seqSimRes = await client.query(`
            SELECT COALESCE(MAX(CASE WHEN codigo_reserva ~ '^SIM-RL-[0-9]+$' THEN CAST(SUBSTRING(codigo_reserva FROM 8) AS INTEGER) ELSE 1000 END), 1000) AS base_num
            FROM public.nodos_reservas_locales
            WHERE es_simulacion = true
        `);
        codigoReserva = `SIM-RL-${Number(seqSimRes.rows[0]?.base_num || 1000) + 1}`;
    } else {
        const seqRes = await client.query(`
            SELECT GREATEST(
                1000 + COUNT(*)::int,
                COALESCE(MAX(CASE WHEN codigo_reserva ~ '^RL-[0-9]+$' THEN CAST(SUBSTRING(codigo_reserva FROM 4) AS INTEGER) ELSE 1000 END), 1000)
            ) AS base_num
            FROM public.nodos_reservas_locales
            WHERE COALESCE(es_simulacion, false) = false
        `);
        codigoReserva = `RL-${Number(seqRes.rows[0]?.base_num || 1000) + 1}`;
    }

    const trackingToken = `trk_rl_${crypto.randomBytes(12).toString('hex')}`;
    const insRes = await client.query(
        `INSERT INTO public.nodos_reservas_locales (
            codigo_reserva, nodo_id, vecino_id, pedido_vecino_id, tracking_token,
            vecino_nombre, vecino_telefono, vecino_email,
            fecha_retiro_label, ventana_horaria_label,
            subtotal_local, estado_reserva, observaciones, es_simulacion
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'RESERVADO',$12,$13)
         RETURNING *`,
        [
            codigoReserva,
            Number(nodo.id),
            vecinoId ? Number(vecinoId) : null,
            pedidoVecinoId ? Number(pedidoVecinoId) : null,
            trackingToken,
            String(vecinoNombre || '').trim().slice(0, 180),
            String(vecinoTelefono || '').trim().slice(0, 40),
            vecinoEmail ? String(vecinoEmail).trim().slice(0, 160) : null,
            String(fechaRetiroLabel || '').trim().slice(0, 140),
            String(ventanaHorariaLabel || '').trim().slice(0, 180),
            Number(Number(subtotalLocal || 0).toFixed(2)),
            String(observaciones || '').trim().slice(0, 500),
            Boolean(esSimulacion)
        ]
    );
    const reservaRow = insRes.rows[0];
    const itemsInsertados = [];

    for (const it of itemsLocalesValidados) {
        const insIt = await client.query(
            `INSERT INTO public.nodos_reservas_locales_items (
                reserva_local_id, producto_local_id, nombre_producto, presentacion,
                cantidad, precio_unitario_local, subtotal_local
             ) VALUES ($1,$2,$3,$4,$5,$6,$7)
             RETURNING *`,
            [
                reservaRow.id,
                it.producto_local_id,
                it.nombre_producto,
                it.presentacion || '',
                it.cantidad,
                it.precio_unitario_local,
                it.subtotal_local
            ]
        );
        itemsInsertados.push(insIt.rows[0]);

        if (!esSimulacion && it.tenia_stock_numerico && it.producto_local_id) {
            await client.query(
                `UPDATE public.nodos_productos_locales
                 SET stock_local_cantidad = GREATEST(0, stock_local_cantidad - $2::int),
                     disponible = CASE
                         WHEN stock_local_cantidad - $2::int <= 0 THEN false
                         ELSE disponible
                     END,
                     updated_at = NOW()
                 WHERE id = $1::int
                   AND stock_local_cantidad IS NOT NULL`,
                [it.producto_local_id, it.cantidad]
            );
        }
    }

    return serializarReservaLocal(reservaRow, itemsInsertados);
}

async function _cargarItemsPorReservaIds(runner, reservaIds = []) {
    const mapa = new Map();
    const ids = Array.from(new Set((reservaIds || []).map(Number).filter(n => Number.isInteger(n) && n > 0)));
    if (ids.length === 0) return mapa;
    const itRes = await runner.query(
        `SELECT *
         FROM public.nodos_reservas_locales_items
         WHERE reserva_local_id = ANY($1::int[])
         ORDER BY id ASC`,
        [ids]
    );
    for (const r of itRes.rows) {
        const rid = Number(r.reserva_local_id);
        if (!mapa.has(rid)) mapa.set(rid, []);
        mapa.get(rid).push(r);
    }
    return mapa;
}

async function obtenerMapaReservasLocalesPorPedidoIds(runner, pedidoIds = [], { incluirAnuladas = false } = {}) {
    const q = runner || db;
    const mapa = new Map();
    const ids = Array.from(new Set((pedidoIds || []).map(Number).filter(n => Number.isInteger(n) && n > 0)));
    if (ids.length === 0) return mapa;

    const condAnul = incluirAnuladas ? '' : "AND estado_reserva <> 'ANULADO'";
    const res = await q.query(
        `SELECT *
         FROM public.nodos_reservas_locales
         WHERE pedido_vecino_id = ANY($1::int[])
           ${condAnul}
         ORDER BY id DESC`,
        [ids]
    );
    if (res.rows.length === 0) return mapa;

    const itemsMapa = await _cargarItemsPorReservaIds(q, res.rows.map(r => r.id));
    for (const r of res.rows) {
        const pid = Number(r.pedido_vecino_id);
        if (!mapa.has(pid)) {
            mapa.set(pid, serializarReservaLocal(r, itemsMapa.get(Number(r.id)) || []));
        }
    }
    return mapa;
}

async function obtenerReservaLocalPorPedidoId(runner, pedidoId, { incluirAnuladas = false } = {}) {
    const pid = Number(pedidoId || 0);
    if (!Number.isInteger(pid) || pid <= 0) return null;
    const mapa = await obtenerMapaReservasLocalesPorPedidoIds(runner, [pid], { incluirAnuladas });
    return mapa.get(pid) || null;
}

async function listarReservasLocalesNodo(runner, nodoId, { soloPuras = false, vecinoId = null } = {}) {
    const q = runner || db;
    const nid = Number(nodoId || 0);
    if (!Number.isInteger(nid) || nid <= 0) return [];
    const params = [nid];
    let whereExtra = '';
    if (soloPuras) {
        whereExtra += ' AND pedido_vecino_id IS NULL';
    }
    if (vecinoId) {
        params.push(Number(vecinoId));
        whereExtra += ` AND vecino_id = $${params.length}::int`;
    }
    const res = await q.query(
        `SELECT *
         FROM public.nodos_reservas_locales
         WHERE nodo_id = $1::int
           ${whereExtra}
         ORDER BY created_at DESC, id DESC`,
        params
    );
    if (res.rows.length === 0) return [];
    const itemsMapa = await _cargarItemsPorReservaIds(q, res.rows.map(r => r.id));
    return res.rows.map(r => serializarReservaLocal(r, itemsMapa.get(Number(r.id)) || []));
}

async function reintegrarStockLocalReservaTx(client, reservaId) {
    const rid = Number(reservaId || 0);
    if (!Number.isInteger(rid) || rid <= 0) return 0;
    const itemsRes = await client.query(
        `SELECT producto_local_id, cantidad
         FROM public.nodos_reservas_locales_items
         WHERE reserva_local_id = $1::int
           AND producto_local_id IS NOT NULL`,
        [rid]
    );
    let reintegrados = 0;
    for (const it of itemsRes.rows) {
        const upd = await client.query(
            `UPDATE public.nodos_productos_locales
             SET stock_local_cantidad = stock_local_cantidad + $2::int,
                 disponible = true,
                 updated_at = NOW()
             WHERE id = $1::int
               AND stock_local_cantidad IS NOT NULL
             RETURNING id`,
            [Number(it.producto_local_id), Number(it.cantidad || 0)]
        );
        if (upd.rowCount > 0) reintegrados += 1;
    }
    return reintegrados;
}

async function entregarReservaLocalTx(client, nodoId, reservaId, payload = {}) {
    const nid = Number(nodoId || 0);
    const rid = Number(reservaId || 0);
    if (!payload || (payload.confirmado_entrega_check !== true && payload.confirmar_reserva_local !== true)) {
        const err = new Error('Confirmá con la casilla que sumaste los productos locales reservados y coordinaste el cobro directo al cliente.');
        err.statusCode = 400;
        err.code = 'RESERVA_LOCAL_CONFIRMACION_REQUERIDA';
        throw err;
    }

    const res = await client.query(
        `SELECT * FROM public.nodos_reservas_locales
         WHERE id = $1::int AND nodo_id = $2::int
         FOR UPDATE`,
        [rid, nid]
    );
    if (res.rows.length === 0) {
        const err = new Error('Reserva local no encontrada en esta tienda.');
        err.statusCode = 404;
        throw err;
    }
    const row = res.rows[0];
    if (row.estado_reserva === 'ANULADO') {
        const err = new Error(`La reserva ${row.codigo_reserva} está anulada y no puede entregarse.`);
        err.statusCode = 400;
        throw err;
    }
    if (row.estado_reserva === 'ENTREGADO') {
        const itemsMapa = await _cargarItemsPorReservaIds(client, [rid]);
        return { reserva: serializarReservaLocal(row, itemsMapa.get(rid) || []), ya_entregada: true };
    }

    const medioRaw = String(payload.medio_cobro_local || 'EFECTIVO').trim().toUpperCase();
    const medioFinal = MEDIOS_COBRO_LOCAL_VALIDOS.has(medioRaw) ? medioRaw : 'EFECTIVO';
    const actor = String(payload.entregado_por || payload.actor || 'Anfitrión del punto').trim().slice(0, 140);

    const upd = await client.query(
        `UPDATE public.nodos_reservas_locales
         SET estado_reserva = 'ENTREGADO',
             cobro_local_confirmado = true,
             medio_cobro_local = $2,
             confirmado_entrega_check = true,
             entregado_at = NOW(),
             entregado_por = $3,
             updated_at = NOW()
         WHERE id = $1::int
         RETURNING *`,
        [rid, medioFinal, actor]
    );
    const itemsMapa = await _cargarItemsPorReservaIds(client, [rid]);
    return { reserva: serializarReservaLocal(upd.rows[0], itemsMapa.get(rid) || []), ya_entregada: false };
}

async function entregarReservaLocalGestor(nodoId, reservaId, payload = {}) {
    await _obtenerNodoConFlag(db, nodoId, { exigirHabilitado: false });
    const client = await db.connect();
    try {
        await client.query('BEGIN');
        const out = await entregarReservaLocalTx(client, nodoId, reservaId, payload);
        await client.query('COMMIT');
        return out;
    } catch (err) {
        await client.query('ROLLBACK');
        throw err;
    } finally {
        client.release();
    }
}

async function anularReservaLocalGestor(nodoId, reservaId, payload = {}) {
    const nid = Number(nodoId || 0);
    const rid = Number(reservaId || 0);
    const client = await db.connect();
    try {
        await client.query('BEGIN');
        const res = await client.query(
            `SELECT * FROM public.nodos_reservas_locales
             WHERE id = $1::int AND nodo_id = $2::int
             FOR UPDATE`,
            [rid, nid]
        );
        if (res.rows.length === 0) {
            const err = new Error('Reserva local no encontrada en esta tienda.');
            err.statusCode = 404;
            throw err;
        }
        const row = res.rows[0];
        if (row.estado_reserva === 'ENTREGADO') {
            const err = new Error('No se puede anular una reserva local que ya fue entregada.');
            err.statusCode = 400;
            throw err;
        }
        if (row.estado_reserva !== 'ANULADO') {
            if (!row.es_simulacion) {
                await reintegrarStockLocalReservaTx(client, rid);
            }
            const motivo = String(payload.motivo || '').trim().slice(0, 240);
            const obsFinal = motivo
                ? [row.observaciones, `Anulada: ${motivo}`].filter(Boolean).join(' · ').slice(0, 500)
                : row.observaciones;
            const upd = await client.query(
                `UPDATE public.nodos_reservas_locales
                 SET estado_reserva = 'ANULADO',
                     observaciones = $2,
                     updated_at = NOW()
                 WHERE id = $1::int
                 RETURNING *`,
                [rid, obsFinal]
            );
            await client.query('COMMIT');
            const itemsMapa = await _cargarItemsPorReservaIds(db, [rid]);
            return { reserva: serializarReservaLocal(upd.rows[0], itemsMapa.get(rid) || []) };
        }
        await client.query('COMMIT');
        const itemsMapa = await _cargarItemsPorReservaIds(db, [rid]);
        return { reserva: serializarReservaLocal(row, itemsMapa.get(rid) || []) };
    } catch (err) {
        await client.query('ROLLBACK');
        throw err;
    } finally {
        client.release();
    }
}

function extraerCodigoReservaLocalDesdeQr(rawCode = '') {
    const s = String(rawCode || '').trim();
    if (!s) return { es_reserva_local: false };
    if (/^LAMDA-RES-LOCAL\|/i.test(s)) {
        const parts = s.split('|');
        return {
            es_reserva_local: true,
            codigo_reserva: String(parts[1] || '').trim().toUpperCase(),
            token_prefijo: String(parts[2] || '').trim() || null,
            tracking_token: null
        };
    }
    if (/^trk_rl_[a-zA-Z0-9_-]{8,}$/i.test(s)) {
        return {
            es_reserva_local: true,
            codigo_reserva: null,
            token_prefijo: null,
            tracking_token: s
        };
    }
    const clean = s.replace(/^#/, '').toUpperCase();
    if (/^(SIM-)?RL-\d+$/i.test(clean)) {
        return {
            es_reserva_local: true,
            codigo_reserva: clean,
            token_prefijo: null,
            tracking_token: null
        };
    }
    return { es_reserva_local: false };
}

async function validarQrReservaLocalMostrador(nodoId, parsedQr) {
    const nid = Number(nodoId || 0);
    let res = { rows: [] };
    if (parsedQr.tracking_token) {
        res = await db.query(
            `SELECT rl.*, nm.nombre_marca, nm.config_productos_locales
             FROM public.nodos_reservas_locales rl
             JOIN public.nodos_maestro nm ON nm.id = rl.nodo_id
             WHERE rl.tracking_token = $1
             LIMIT 1`,
            [parsedQr.tracking_token]
        );
    } else if (parsedQr.codigo_reserva) {
        res = await db.query(
            `SELECT rl.*, nm.nombre_marca, nm.config_productos_locales
             FROM public.nodos_reservas_locales rl
             JOIN public.nodos_maestro nm ON nm.id = rl.nodo_id
             WHERE UPPER(TRIM(rl.codigo_reserva)) = UPPER(TRIM($1))
             LIMIT 1`,
            [parsedQr.codigo_reserva]
        );
    }
    if (res.rows.length === 0) {
        const err = new Error('No encontramos ninguna reserva local con ese código o QR.');
        err.statusCode = 404;
        throw err;
    }
    const row = res.rows[0];
    if (Number(row.nodo_id) !== nid) {
        const err = new Error('Esta reserva local corresponde a otro punto de retiro.');
        err.statusCode = 403;
        throw err;
    }
    if (parsedQr.token_prefijo) {
        const prefReal = String(row.tracking_token || '').slice(0, 8);
        if (!prefReal || prefReal.toLowerCase() !== parsedQr.token_prefijo.toLowerCase()) {
            const err = new Error('El token de verificación del QR no coincide con esta reserva local.');
            err.statusCode = 400;
            throw err;
        }
    }
    const itemsMapa = await _cargarItemsPorReservaIds(db, [row.id]);
    const reserva = serializarReservaLocal(row, itemsMapa.get(Number(row.id)) || []);
    const cfgLocal = normalizarConfigProductosLocales(row.config_productos_locales, row);

    let estadoValidacion = 'RESERVA_LOCAL_LISTA';
    let puedeEntregar = true;
    let motivoBloqueo = '';
    if (reserva.estado_reserva === 'ANULADO') {
        estadoValidacion = 'ANULADO';
        puedeEntregar = false;
        motivoBloqueo = `La reserva ${reserva.codigo_reserva} está anulada. No entregar.`;
    } else if (reserva.estado_reserva === 'ENTREGADO') {
        estadoValidacion = 'YA_ENTREGADO';
        puedeEntregar = false;
        motivoBloqueo = `La reserva ${reserva.codigo_reserva} ya fue entregada anteriormente.`;
    }

    return {
        es_reserva_local_pura: true,
        tiene_reserva_local: true,
        estado_validacion: estadoValidacion,
        puede_entregar: puedeEntregar,
        requiere_cobro_efectivo: puedeEntregar,
        motivo_bloqueo: motivoBloqueo,
        config_productos_locales: cfgLocal,
        reserva_local: reserva,
        pedido: null
    };
}

async function obtenerSeguimientoReservaLocalPublica(slug, trackingToken) {
    const cleanSlug = String(slug || '').trim();
    const cleanTok = String(trackingToken || '').trim();
    if (!cleanTok || !cleanTok.startsWith('trk_rl_')) return null;

    const res = await db.query(
        `SELECT rl.*,
                nm.slug AS nm_slug, nm.nombre_marca, nm.bajada_marca, nm.subtitulo_marca,
                nm.color_primario, nm.tema_visual, nm.barrio_zona, nm.direccion_retiro,
                nm.latitud, nm.longitud, nm.permitir_retiro_nodo, nm.config_retiro_local,
                nm.config_perfil_publico, nm.config_productos_locales, nm.gestor_telefono,
                COALESCE(nm.modo_prueba, false) AS modo_prueba,
                nv.portal_token AS vec_portal_token,
                nv.telefono_normalizado AS vec_tel_norm,
                nv.telefono_whatsapp AS vec_tel_wa,
                nv.nombre_completo AS vec_nombre_real
         FROM public.nodos_reservas_locales rl
         JOIN public.nodos_maestro nm ON nm.id = rl.nodo_id
         LEFT JOIN public.nodos_vecinos nv ON nv.id = rl.vecino_id
         WHERE rl.tracking_token = $1
           AND ($2 = '' OR LOWER(nm.slug) = LOWER($2) OR LOWER(COALESCE(nm.slug_historico, '')) = LOWER($2))
           AND COALESCE(nm.activo, true) = true
         LIMIT 1`,
        [cleanTok, cleanSlug]
    );
    if (res.rows.length === 0) return null;

    const row = res.rows[0];
    const itemsMapa = await _cargarItemsPorReservaIds(db, [row.id]);
    const reserva = serializarReservaLocal(row, itemsMapa.get(Number(row.id)) || []);
    const cfgLocal = normalizarConfigProductosLocales(row.config_productos_locales, row);
    const mapsUrl = nodosRetiroMapaHelper.construirUrlComoLlegarRetiro(row);
    const cfgPerfil = (row.config_perfil_publico && typeof row.config_perfil_publico === 'object') ? row.config_perfil_publico : {};
    const waPublico = String(cfgPerfil.whatsapp_activo_numero || cfgPerfil.whatsapp_tienda || row.gestor_telefono || '').trim();

    return {
        es_reserva_local_pura: true,
        modo_privacidad_enmascarada: false,
        tienda: {
            id: Number(row.nodo_id),
            slug: row.nm_slug,
            nombre_marca: sanitizarMarcaBlancaLocal(row.nombre_marca || 'Tienda', 'Tienda'),
            bajada_marca: sanitizarMarcaBlancaLocal(row.bajada_marca || '', ''),
            color_primario: row.color_primario || '#6E341F',
            tema_visual: row.tema_visual || null,
            direccion_retiro: row.direccion_retiro || '',
            config_retiro_local: row.config_retiro_local || {},
            config_productos_locales: cfgLocal,
            maps_como_llegar_url: mapsUrl || null,
            whatsapp_tienda_efectivo: waPublico,
            modo_prueba: Boolean(row.modo_prueba)
        },
        reserva_local: reserva,
        identidad_vecino: {
            portal_token: row.vec_portal_token || null,
            telefono_normalizado: row.vec_tel_norm || row.vecino_telefono || '',
            telefono_whatsapp: row.vec_tel_wa || row.vecino_telefono || '',
            nombre_completo: row.vec_nombre_real || row.vecino_nombre || ''
        },
        qr_retiro_payload: reserva.qr_retiro_payload
    };
}

module.exports = {
    sanitizarMarcaBlancaLocal,
    normalizarConfigProductosLocales,
    serializarProductoLocal,
    serializarReservaLocal,
    construirQrPayloadReservaLocal,
    listarProductosLocalesNodo,
    guardarProductoLocalGestor,
    eliminarProductoLocalGestor,
    actualizarConfigProductosLocalesGestor,
    validarYPrepararItemsLocalesTx,
    crearReservaLocalTx,
    obtenerMapaReservasLocalesPorPedidoIds,
    obtenerReservaLocalPorPedidoId,
    listarReservasLocalesNodo,
    reintegrarStockLocalReservaTx,
    entregarReservaLocalTx,
    entregarReservaLocalGestor,
    anularReservaLocalGestor,
    extraerCodigoReservaLocalDesdeQr,
    validarQrReservaLocalMostrador,
    obtenerSeguimientoReservaLocalPublica
};
