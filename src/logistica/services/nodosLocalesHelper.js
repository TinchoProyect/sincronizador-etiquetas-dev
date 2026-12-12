/**
 * Helper compartido de Logística para paradas de Nodos Locales (`NL-<pedido_id>`)
 * conectadas a Rutas Maestras LAMDA.
 * Mantiene aislamiento total de B2B/Contacto Calle y cumplimiento estricto Marca Blanca
 * en eventos visibles, tracking y avisos WhatsApp al comprador final del Nodo.
 */

const fs = require('fs');
const path = require('path');
const FranjaHelper = require('../../shared/franjaHorariaHelper');

function esIdNodoLocal(id) {
    return /^NL-\d+$/i.test(String(id || '').trim());
}

function parsearIdNodoLocal(id) {
    const m = String(id || '').trim().match(/^NL-(\d+)$/i);
    if (!m) return null;
    const n = parseInt(m[1], 10);
    return Number.isInteger(n) && n > 0 ? n : null;
}

function sanitizarTextoMarcaBlancaLogistica(texto = '', fallback = '') {
    const limpio = String(texto || '')
        .replace(/lamda-lp-/gi, 'ENV-')
        .replace(/log[ií]stica\s+local\s+lamda/gi, 'Envío a domicilio')
        .replace(/\blamda\b/gi, '')
        .replace(/\s{2,}/g, ' ')
        .trim();
    return limpio || fallback;
}

function construirDireccionNodoLocal(row) {
    const calle = row.ep_calle || row.domicilio_calle;
    const altura = row.ep_altura || row.domicilio_altura;
    if (calle) {
        const calleAlt = FranjaHelper.formatearDireccionCalleAlturaLegible(calle, altura, Boolean(row.domicilio_sin_numero));
        const piso = row.ep_piso_depto || row.domicilio_piso_depto;
        return piso ? `${calleAlt} (${piso})` : calleAlt;
    }
    return String(row.direccion_entrega || 'Domicilio a confirmar').trim();
}

function construirReferenciasNodoLocal(row) {
    return [
        row.ep_referencias || row.domicilio_referencia,
        row.entrecalles_referencia,
        row.observaciones_vecino
    ]
        .map(v => String(v || '').trim())
        .filter(Boolean)
        .join(' · ');
}

function parsearTelefonoWhatsappNodoLocal(rawTel = '') {
    const digits = String(rawTel || '').replace(/\D+/g, '');
    if (digits.length < 8) return [];
    let norm = digits;
    if (!norm.startsWith('54')) {
        if (norm.startsWith('9') && norm.length >= 11) {
            norm = `54${norm}`;
        } else {
            norm = `549${norm.replace(/^0+/, '')}`;
        }
    }
    return [{
        nombre: 'Comprador',
        numero: norm,
        raw: String(rawTel || '').trim()
    }];
}

async function obtenerItemsPorPedidosNodos(db, pedidoIds = []) {
    const mapa = new Map();
    const ids = Array.from(new Set((pedidoIds || []).map(Number).filter(n => Number.isInteger(n) && n > 0)));
    if (ids.length === 0) return mapa;

    const res = await db.query(
        `SELECT npi.pedido_id,
                npi.sku_nodo,
                npi.nombre_publico,
                npi.cantidad,
                COALESCE(ba.descripcion_generada, nac.nomenclatura_bunker, npi.nombre_publico) AS nombre_oficial_lamda
         FROM public.nodos_pedidos_items npi
         LEFT JOIN public.nodos_articulos_catalogo nac ON nac.id = npi.articulo_catalogo_id
         LEFT JOIN public.bunker_articulos ba ON UPPER(ba.articulo_id) = UPPER(COALESCE(nac.sku_nodo, npi.sku_nodo))
         WHERE npi.pedido_id = ANY($1::int[])
         ORDER BY npi.pedido_id ASC, npi.id ASC`,
        [ids]
    );

    for (const r of res.rows) {
        const pid = Number(r.pedido_id);
        if (!mapa.has(pid)) mapa.set(pid, []);
        const sku = String(r.sku_nodo || '').trim();
        const nom = String(r.nombre_oficial_lamda || r.nombre_publico || sku || 'Artículo').trim();
        mapa.get(pid).push({
            sku_nodo: sku,
            codigo_barras: sku || String(pid),
            descripcion: sku ? `[${sku}] ${nom}` : nom,
            articulo: sku ? `[${sku}] ${nom}` : nom,
            nombre_oficial_lamda: nom,
            cantidad: Number(r.cantidad || 1)
        });
    }
    return mapa;
}

function mapearFilaNodoLocal(row, items = [], incluirEstructuraMovil = false) {
    const pid = Number(row.id);
    const idHibrido = `NL-${pid}`;
    const direccion = construirDireccionNodoLocal(row);
    const localidad = String(row.ep_localidad || row.ruta_maestra_zona_nombre || 'Gran La Plata').trim();
    const provincia = String(row.ep_provincia || 'Buenos Aires').trim();
    const referencias = construirReferenciasNodoLocal(row);
    const lat = row.latitud !== null && row.latitud !== undefined ? Number(row.latitud) : null;
    const lng = row.longitud !== null && row.longitud !== undefined ? Number(row.longitud) : null;
    const fechaLabel = sanitizarTextoMarcaBlancaLogistica(row.fecha_entrega_label || '', '');
    const ventanaLabel = sanitizarTextoMarcaBlancaLogistica(row.ventana_horaria_label || '', '');
    const estadoEntrega = String(row.estado_entrega_lamda || 'PENDIENTE_ASIGNAR').trim().toUpperCase();
    const tracking = sanitizarTextoMarcaBlancaLogistica(row.ep_numero_tracking || `ENV-${row.codigo_pedido}`, `ENV-${row.codigo_pedido}`);
    const iconoDom = String(row.dom_icono || 'CASA').toUpperCase();
    const metaIcono = FranjaHelper.ICONOS_DOMICILIO_META[iconoDom] || FranjaHelper.ICONOS_DOMICILIO_META.CASA;
    const domAlias = row.dom_alias
        ? sanitizarTextoMarcaBlancaLogistica(FranjaHelper.sanitizarAliasDomicilioLegible(row.dom_alias, iconoDom), '')
        : '';
    const franjaLabel = sanitizarTextoMarcaBlancaLogistica(row.franja_horaria_cliente || row.dom_franja_preferida || '', '');
    const franjaCorta = sanitizarTextoMarcaBlancaLogistica(FranjaHelper.formatearFranjaCorta({
        franja_codigo_cliente: row.franja_codigo_cliente,
        franja_desde_cliente: row.franja_desde_cliente,
        franja_hasta_cliente: row.franja_hasta_cliente,
        franja_horaria_cliente: franjaLabel
    }), '');
    const entregaAltRaw = (row.entrega_alternativa_json && typeof row.entrega_alternativa_json === 'object')
        ? row.entrega_alternativa_json
        : null;
    const altPromovida = Boolean(entregaAltRaw && entregaAltRaw.promovido_a_principal) || Boolean(row.entrega_alternativa_promovida_at);
    const tieneAltActivo = Boolean(entregaAltRaw && !altPromovida && (entregaAltRaw.direccion_legible || entregaAltRaw.calle));

    const base = {
        id: idHibrido,
        id_presupuesto: idHibrido,
        es_nodo_local: true,
        pedido_nodo_id: pid,
        presupuesto_id_local: row.presupuesto_id_local ? Number(row.presupuesto_id_local) : null,
        factura_id: row.factura_id ? Number(row.factura_id) : null,
        codigo_pedido: row.codigo_pedido,
        tracking_token: row.tracking_token || null,
        numero_tracking: tracking,
        nodo_id: Number(row.nodo_id),
        nodo_slug: row.nodo_slug || '',
        nodo_nombre_marca: row.nodo_nombre_marca || 'Tienda',
        nodo_color: row.nodo_color || '#059669',
        ruta_maestra_id: row.ruta_maestra_id ? Number(row.ruta_maestra_id) : null,
        ruta_maestra_codigo: row.ruta_maestra_codigo || null,
        ruta_maestra_nombre: row.ruta_maestra_nombre || null,
        ruta_maestra_color: row.ruta_maestra_color || '#059669',
        ruta_maestra_zona_id: row.ruta_maestra_zona_id ? Number(row.ruta_maestra_zona_id) : null,
        ruta_maestra_zona_nombre: row.ruta_maestra_zona_nombre || null,
        fecha_entrega_comprometida: row.fecha_entrega_comprometida || null,
        fecha_entrega_label: fechaLabel,
        ventana_horaria_label: ventanaLabel,
        fecha_entrega: row.fecha_entrega_comprometida || null,
        fecha: row.created_at || null,
        orden_entrega: row.orden_entrega_lamda !== null && row.orden_entrega_lamda !== undefined ? Number(row.orden_entrega_lamda) : null,
        estado: 'Entrega Nodo Local',
        estado_logistico: estadoEntrega,
        estado_entrega_lamda: estadoEntrega,
        estado_operativo: row.estado_operativo || 'LISTO_RUTA_LAMDA',
        motivo_no_entrega: row.motivo_ausencia || null,
        medio_pago: row.medio_pago || 'TRANSFERENCIA',
        subtotal_bruto: Number(row.total_vecino || 0),
        descuento_aplicado: 0,
        total: Number(row.total_vecino || 0),
        cliente_id: idHibrido,
        id_cliente: idHibrido,
        cliente_nombre: row.vecino_nombre || 'Comprador',
        cliente_telefono: row.vecino_telefono || '',
        vecino_telefono: row.vecino_telefono || '',
        id_domicilio_entrega: `NL-DOM-${pid}`,
        domicilio_direccion: direccion,
        domicilio_localidad: localidad,
        domicilio_provincia: provincia,
        domicilio_latitud: lat,
        domicilio_longitud: lng,
        latitud: lat,
        longitud: lng,
        referencias_domicilio: referencias,
        domicilio_vecino_id: row.domicilio_vecino_id ? Number(row.domicilio_vecino_id) : null,
        domicilio_alias: domAlias || null,
        domicilio_emoji: domAlias ? metaIcono.emoji : null,
        franja_horaria_cliente: franjaLabel || null,
        franja_corta: franjaCorta || null,
        domicilio_alternativo_id: row.domicilio_alternativo_id ? Number(row.domicilio_alternativo_id) : null,
        entrega_alternativa: entregaAltRaw,
        tiene_alternativo_activo: tieneAltActivo,
        alternativa_promovida: altPromovida,
        entregado_en_alternativo: Boolean(row.entregado_en_alternativo),
        ventana_estimada_desde: row.ventana_estimada_desde || null,
        ventana_estimada_hasta: row.ventana_estimada_hasta || null,
        ventana_estimada_label: sanitizarTextoMarcaBlancaLogistica(row.ventana_estimada_label || '', '') || null,
        entregado_a_tercero: Boolean(row.entregado_a_tercero),
        entrega_tercero: (row.entrega_tercero_json && typeof row.entrega_tercero_json === 'object') ? row.entrega_tercero_json : null,
        foto_entrega_url: row.foto_entrega_url || null,
        coordenadas_validadas: Boolean(Number.isFinite(lat) && Number.isFinite(lng) && lat !== 0 && lng !== 0),
        items,
        nota: [
            row.nodo_nombre_marca ? `Tienda: ${row.nodo_nombre_marca}` : '',
            row.ruta_maestra_nombre ? `Corredor: ${row.ruta_maestra_nombre}` : '',
            referencias
        ].filter(Boolean).join(' · ')
    };

    if (incluirEstructuraMovil) {
        base.cliente = {
            id: idHibrido,
            nombre: row.vecino_nombre || 'Comprador',
            telefono: row.vecino_telefono || ''
        };
        base.domicilio = {
            id: `NL-DOM-${pid}`,
            alias: row.nodo_nombre_marca || 'Entrega Domicilio',
            direccion,
            localidad,
            provincia,
            telefono_contacto: row.vecino_telefono || '',
            instrucciones_entrega: [franjaCorta ? `Horario: ${franjaCorta}` : '', referencias || ventanaLabel || ''].filter(Boolean).join(' · '),
            latitud: lat,
            longitud: lng,
            domicilio_alias: domAlias || null,
            domicilio_emoji: domAlias ? metaIcono.emoji : null,
            franja_horaria: franjaLabel || null,
            franja_corta: franjaCorta || null
        };
    }

    return base;
}

const SELECT_NODO_LOCAL_BASE = `
    SELECT npv.*,
           nm.slug AS nodo_slug,
           nm.nombre_marca AS nodo_nombre_marca,
           nm.color_primario AS nodo_color,
           ep.numero_tracking AS ep_numero_tracking,
           ep.calle AS ep_calle,
           ep.altura AS ep_altura,
           ep.piso_depto AS ep_piso_depto,
           ep.localidad_nombre AS ep_localidad,
           ep.provincia_nombre AS ep_provincia,
           ep.referencias_domicilio AS ep_referencias,
           rm.codigo AS ruta_maestra_codigo,
           rm.nombre AS ruta_maestra_nombre,
           rm.color AS ruta_maestra_color,
           rmz.nombre AS ruta_maestra_zona_nombre,
           nvd.alias AS dom_alias,
           nvd.icono AS dom_icono,
           nvd.franja_horaria_preferida AS dom_franja_preferida
    FROM public.nodos_pedidos_vecinos npv
    JOIN public.nodos_maestro nm ON nm.id = npv.nodo_id
    LEFT JOIN public.nodos_pedidos_envios_postales ep ON ep.pedido_id = npv.id
    LEFT JOIN public.logistica_rutas_maestras rm ON rm.id = npv.ruta_maestra_id
    LEFT JOIN public.logistica_rutas_maestras_zonas rmz ON rmz.id = npv.ruta_maestra_zona_id
    LEFT JOIN public.nodos_vecinos_domicilios nvd ON nvd.id = npv.domicilio_vecino_id
`;

async function obtenerNodosLocalesDisponibles(db) {
    const res = await db.query(`
        ${SELECT_NODO_LOCAL_BASE}
        WHERE npv.id_ruta_lamda IS NULL
          AND COALESCE(npv.es_simulacion, false) = false
          AND npv.estado_entrega_lamda IN ('PENDIENTE_ASIGNAR', 'REPROGRAMADO')
          AND COALESCE(npv.debito_cta_cte_registrado, false) = true
          AND COALESCE(npv.estado_operativo, '') NOT IN ('ANULADO', 'ENTREGADO', 'ENTREGADO_VECINO')
        ORDER BY npv.fecha_entrega_comprometida ASC NULLS LAST, npv.id ASC
    `);
    const itemsMap = await obtenerItemsPorPedidosNodos(db, res.rows.map(r => r.id));
    return res.rows.map(r => mapearFilaNodoLocal(r, itemsMap.get(Number(r.id)) || [], false));
}

async function obtenerNodosLocalesPorRuta(db, rutaId, { incluirEstructuraMovil = true } = {}) {
    const rid = parseInt(rutaId, 10);
    if (!Number.isInteger(rid) || rid <= 0) return [];
    const res = await db.query(
        `
        ${SELECT_NODO_LOCAL_BASE}
        WHERE npv.id_ruta_lamda = $1::int
          AND COALESCE(npv.es_simulacion, false) = false
          AND COALESCE(npv.estado_operativo, '') <> 'ANULADO'
        ORDER BY COALESCE(npv.orden_entrega_lamda, 999) ASC, npv.id ASC
        `,
        [rid]
    );
    const itemsMap = await obtenerItemsPorPedidosNodos(db, res.rows.map(r => r.id));
    return res.rows.map(r => mapearFilaNodoLocal(r, itemsMap.get(Number(r.id)) || [], incluirEstructuraMovil));
}

async function obtenerDetallesItemsNodoLocal(db, pedidoId) {
    const mapa = await obtenerItemsPorPedidosNodos(db, [pedidoId]);
    return mapa.get(Number(pedidoId)) || [];
}

async function marcarNodosLocalesEnCamino(db, rutaId, opciones = {}) {
    const rid = parseInt(rutaId, 10);
    if (!Number.isInteger(rid) || rid <= 0) return [];

    const candRes = await db.query(
        `SELECT npv.id, npv.nodo_id, npv.codigo_pedido, nm.nombre_marca
         FROM public.nodos_pedidos_vecinos npv
         JOIN public.nodos_maestro nm ON nm.id = npv.nodo_id
         WHERE npv.id_ruta_lamda = $1::int
           AND COALESCE(npv.es_simulacion, false) = false
           AND COALESCE(npv.estado_operativo, '') NOT IN ('ANULADO', 'ENTREGADO', 'ENTREGADO_VECINO')
           AND COALESCE(npv.estado_entrega_lamda, '') <> 'ENTREGADO'`,
        [rid]
    );
    if (candRes.rows.length === 0) return [];

    const ventanasRaw = opciones?.ventanasPorPedidoMap;
    const obtenerVentana = (pedidoId) => {
        if (!ventanasRaw) return null;
        if (ventanasRaw instanceof Map) return ventanasRaw.get(Number(pedidoId)) || ventanasRaw.get(String(pedidoId)) || null;
        if (typeof ventanasRaw === 'object') return ventanasRaw[Number(pedidoId)] || ventanasRaw[String(pedidoId)] || null;
        return null;
    };

    const ids = candRes.rows.map(r => Number(r.id));
    await db.query(
        `UPDATE public.nodos_pedidos_vecinos
         SET estado_entrega_lamda = 'EN_CAMINO',
             estado_operativo = 'EN_CAMINO_VECINO',
             hito_tracking_actual = GREATEST(COALESCE(hito_tracking_actual, 4), 5),
             fecha_en_camino_vecino = COALESCE(fecha_en_camino_vecino, NOW()),
             en_hoja_ruta = true,
             updated_at = NOW()
         WHERE id = ANY($1::int[])`,
        [ids]
    );

    for (const r of candRes.rows) {
        const win = obtenerVentana(r.id);
        if (win && (win.ventana_label || (win.desde_iso && win.hasta_iso))) {
            const labelLimpia = sanitizarTextoMarcaBlancaLogistica(win.ventana_label || '', '');
            await db.query(
                `UPDATE public.nodos_pedidos_vecinos
                 SET ventana_estimada_desde = $2::timestamptz,
                     ventana_estimada_hasta = $3::timestamptz,
                     ventana_estimada_label = $4
                 WHERE id = $1::int`,
                [Number(r.id), win.desde_iso || null, win.hasta_iso || null, labelLimpia || null]
            );
        }
    }

    await db.query(
        `UPDATE public.nodos_pedidos_envios_postales
         SET estado_envio = 'EN_CAMINO',
             updated_at = NOW()
         WHERE pedido_id = ANY($1::int[])`,
        [ids]
    );

    for (const r of candRes.rows) {
        const actor = sanitizarTextoMarcaBlancaLogistica(r.nombre_marca || 'Tienda', 'Tienda');
        const win = obtenerVentana(r.id);
        const labelLimpia = win?.ventana_label ? sanitizarTextoMarcaBlancaLogistica(win.ventana_label, '') : '';
        const detalleMsg = labelLimpia
            ? `Tu pedido #${r.codigo_pedido} ya salió en reparto y está en camino a tu domicilio. Estimamos pasar entre las ${labelLimpia}.`
            : `Tu pedido #${r.codigo_pedido} ya salió en reparto y está en camino a tu domicilio.`;
        await db.query(
            `INSERT INTO public.nodos_pedidos_eventos_tracking (
                pedido_id, nodo_id, hito_numero, estado_operativo, origen_evento, actor, detalle
             ) VALUES ($1::int, $2::int, 5, 'EN_CAMINO_VECINO', 'REPARTO_LOCAL_INICIO_RUTA', $3, $4)`,
            [
                Number(r.id),
                Number(r.nodo_id),
                actor,
                detalleMsg
            ]
        );
    }
    return ids;
}

async function revertirNodosLocalesAAsignado(db, rutaId) {
    const rid = parseInt(rutaId, 10);
    if (!Number.isInteger(rid) || rid <= 0) return 0;

    const res = await db.query(
        `UPDATE public.nodos_pedidos_vecinos
         SET estado_entrega_lamda = 'ASIGNADO',
             estado_operativo = 'LISTO_RUTA_LAMDA',
             hito_tracking_actual = LEAST(COALESCE(hito_tracking_actual, 4), 4),
             updated_at = NOW()
         WHERE id_ruta_lamda = $1::int
           AND estado_entrega_lamda = 'EN_CAMINO'
           AND COALESCE(estado_operativo, '') NOT IN ('ANULADO', 'ENTREGADO', 'ENTREGADO_VECINO')
         RETURNING id`,
        [rid]
    );
    if (res.rows.length > 0) {
        await db.query(
            `UPDATE public.nodos_pedidos_envios_postales
             SET estado_envio = 'EN_RUTA_ASIGNADA',
                 updated_at = NOW()
             WHERE pedido_id = ANY($1::int[])`,
            [res.rows.map(r => Number(r.id))]
        );
    }
    return res.rowCount || 0;
}

async function restaurarEspejoPresupuestosNodosListos(runner, pedidoIds = []) {
    const ids = Array.from(new Set((pedidoIds || []).map(Number).filter(n => Number.isInteger(n) && n > 0)));
    if (ids.length === 0) return 0;
    const upd = await runner.query(
        `UPDATE public.presupuestos
         SET estado = 'Presupuesto/Orden',
             secuencia = 'Pedido_Listo',
             estado_logistico = 'EN_RUTA_LOCAL_NODO',
             fecha_actualizacion = CURRENT_TIMESTAMP AT TIME ZONE 'America/Argentina/Buenos_Aires'
         WHERE id IN (
             SELECT presupuesto_id_local
             FROM public.nodos_pedidos_vecinos
             WHERE id = ANY($1::int[])
               AND presupuesto_id_local IS NOT NULL
               AND COALESCE(estado_operativo, '') NOT IN ('ENTREGADO', 'ENTREGADO_VECINO', 'ANULADO')
         )`,
        [ids]
    );
    return upd.rowCount || 0;
}

async function liberarNodosLocalesNoEntregadosDeRuta(db, rutaId) {
    const rid = parseInt(rutaId, 10);
    if (!Number.isInteger(rid) || rid <= 0) return [];

    const res = await db.query(
        `UPDATE public.nodos_pedidos_vecinos
         SET id_ruta_lamda = NULL,
             orden_entrega_lamda = NULL,
             estado_entrega_lamda = CASE
                 WHEN COALESCE(motivo_ausencia, '') <> '' THEN 'REPROGRAMADO'
                 ELSE 'PENDIENTE_ASIGNAR'
             END,
             estado_operativo = CASE
                 WHEN COALESCE(estado_operativo, '') IN ('ENTREGADO', 'ENTREGADO_VECINO', 'ANULADO') THEN estado_operativo
                 ELSE 'LISTO_RUTA_LAMDA'
             END,
             secuencia_operativa_lamda = CASE
                 WHEN COALESCE(estado_operativo, '') IN ('ENTREGADO', 'ENTREGADO_VECINO', 'ANULADO') THEN secuencia_operativa_lamda
                 ELSE 'Pedido_Listo'
             END,
             hito_tracking_actual = CASE
                 WHEN COALESCE(estado_operativo, '') IN ('ENTREGADO', 'ENTREGADO_VECINO', 'ANULADO') THEN hito_tracking_actual
                 ELSE LEAST(COALESCE(hito_tracking_actual, 4), 4)
             END,
             en_hoja_ruta = false,
             updated_at = NOW()
         WHERE id_ruta_lamda = $1::int
           AND COALESCE(estado_entrega_lamda, '') <> 'ENTREGADO'
           AND COALESCE(estado_operativo, '') NOT IN ('ENTREGADO', 'ENTREGADO_VECINO')
         RETURNING id`,
        [rid]
    );
    if (res.rows.length > 0) {
        const liberadosIds = res.rows.map(r => Number(r.id));
        await db.query(
            `UPDATE public.nodos_pedidos_envios_postales
             SET estado_envio = 'LISTO_RUTA_LAMDA',
                 updated_at = NOW()
             WHERE pedido_id = ANY($1::int[])
               AND COALESCE(estado_envio, '') <> 'ENTREGADO'`,
            [liberadosIds]
        );
        await restaurarEspejoPresupuestosNodosListos(db, liberadosIds);
    }
    return res.rows.map(r => Number(r.id));
}

async function confirmarEntregaNodoLocal(client, {
    pedidoId,
    receptorNombre = '',
    receptorDni = '',
    observaciones = '',
    latitud = null,
    longitud = null,
    entregadoEnAlternativo = false,
    entregadoATercero = false,
    terceroVinculo = '',
    terceroLugarReferencia = '',
    terceroTelefono = '',
    fotoEntregaUrl = null
}) {
    const pid = Number(pedidoId || 0);
    const resPed = await client.query(
        `SELECT npv.*, nm.nombre_marca
         FROM public.nodos_pedidos_vecinos npv
         JOIN public.nodos_maestro nm ON nm.id = npv.nodo_id
         WHERE npv.id = $1::int
         FOR UPDATE OF npv`,
        [pid]
    );
    if (resPed.rows.length === 0) {
        const err = new Error(`Pedido de nodo local NL-${pid} no encontrado.`);
        err.statusCode = 404;
        throw err;
    }
    const ped = resPed.rows[0];
    if (String(ped.estado_operativo || '').toUpperCase() === 'ANULADO') {
        const err = new Error(`El pedido #${ped.codigo_pedido} está anulado.`);
        err.statusCode = 400;
        throw err;
    }

    const esTercero = Boolean(entregadoATercero);
    if (esTercero) {
        if (!String(receptorNombre || '').trim()) {
            const err = new Error('Ingresá el nombre del vecino o persona que recibe el pedido.');
            err.statusCode = 400;
            throw err;
        }
        if (!String(terceroLugarReferencia || '').trim()) {
            const err = new Error('Ingresá el comercio o referencia del lugar donde se dejó el pedido.');
            err.statusCode = 400;
            throw err;
        }
    }

    const actor = sanitizarTextoMarcaBlancaLogistica(ped.nombre_marca || 'Tienda', 'Tienda');
    const receptorClean = sanitizarTextoMarcaBlancaLogistica(receptorNombre || ped.vecino_nombre || 'Comprador', 'Comprador');
    const dniClean = sanitizarTextoMarcaBlancaLogistica(receptorDni || '', '');
    const obsClean = sanitizarTextoMarcaBlancaLogistica(observaciones || '', '');
    const vinculoClean = esTercero ? sanitizarTextoMarcaBlancaLogistica(terceroVinculo || 'Vecino / Comercio cercano', 'Vecino / Comercio cercano') : '';
    const lugarClean = esTercero ? sanitizarTextoMarcaBlancaLogistica(terceroLugarReferencia || '', '') : '';
    const telClean = esTercero ? String(terceroTelefono || '').trim().slice(0, 40) : '';
    const fotoClean = fotoEntregaUrl ? String(fotoEntregaUrl).trim() : null;

    const altJson = (ped.entrega_alternativa_json && typeof ped.entrega_alternativa_json === 'object')
        ? ped.entrega_alternativa_json
        : null;
    const usarAlt = Boolean(!esTercero && entregadoEnAlternativo && altJson);
    const altAliasClean = usarAlt ? sanitizarTextoMarcaBlancaLogistica(altJson.alias || 'Alternativo', 'Alternativo') : '';
    const altDirClean = usarAlt ? sanitizarTextoMarcaBlancaLogistica(altJson.direccion_legible || '', '') : '';

    const entregaTerceroJson = esTercero
        ? {
            nombre: receptorClean,
            vinculo: vinculoClean,
            lugar_referencia: lugarClean,
            telefono: telClean || null,
            foto_url: fotoClean || null,
            registrado_at: new Date().toISOString()
        }
        : null;

    const partesDetalle = [
        esTercero
            ? `Pedido entregado a tercero (${vinculoClean}): recibió ${receptorClean} en ${lugarClean}${telClean ? ` (Tel: ${telClean})` : ''}${dniClean ? ` · DNI ${dniClean}` : ''}.`
            : (usarAlt
                ? `Pedido entregado en punto alternativo (${altAliasClean}${altDirClean ? ` — ${altDirClean}` : ''}) a ${receptorClean}${dniClean ? ` (DNI ${dniClean})` : ''}.`
                : `Pedido entregado a ${receptorClean}${dniClean ? ` (DNI ${dniClean})` : ''}.`)
    ];
    if (obsClean) partesDetalle.push(`Notas: ${obsClean}`);

    await client.query(
        `UPDATE public.nodos_pedidos_vecinos
         SET estado_entrega_lamda = 'ENTREGADO',
             estado_operativo = 'ENTREGADO',
             hito_tracking_actual = 6,
             fecha_en_camino_vecino = COALESCE(fecha_en_camino_vecino, NOW()),
             fecha_entregado_vecino = NOW(),
             ausente_pasa_retirar = false,
             motivo_ausencia = NULL,
             entregado_en_alternativo = $2::boolean,
             entregado_a_tercero = $3::boolean,
             entrega_tercero_json = $4::jsonb,
             foto_entrega_url = COALESCE($5, foto_entrega_url),
             reserva_stock_estado = CASE WHEN reserva_stock_estado = 'ACTIVA' THEN 'CONFIRMADA' ELSE reserva_stock_estado END,
             updated_at = NOW()
         WHERE id = $1::int`,
        [pid, usarAlt, esTercero, entregaTerceroJson ? JSON.stringify(entregaTerceroJson) : null, fotoClean]
    );

    await client.query(
        `UPDATE public.nodos_pedidos_envios_postales
         SET estado_envio = 'ENTREGADO',
             fecha_entrega_correo = NOW(),
             updated_at = NOW()
         WHERE pedido_id = $1::int`,
        [pid]
    );

    const origenEv = esTercero
        ? 'REPARTO_LOCAL_ENTREGADO_TERCERO'
        : (usarAlt ? 'REPARTO_LOCAL_ENTREGADO_ALTERNATIVO' : 'REPARTO_LOCAL_ENTREGADO');

    await client.query(
        `INSERT INTO public.nodos_pedidos_eventos_tracking (
            pedido_id, nodo_id, hito_numero, estado_operativo, origen_evento, actor, detalle
         ) VALUES ($1::int, $2::int, 6, 'ENTREGADO', $3, $4, $5)`,
        [
            pid,
            Number(ped.nodo_id),
            origenEv,
            actor,
            partesDetalle.join(' ')
        ]
    );

    if (ped.presupuesto_id_local) {
        await client.query(
            `UPDATE public.presupuestos
             SET estado = 'Entregado',
                 secuencia = 'Entregado',
                 estado_logistico = 'ENTREGADO',
                 fecha_entrega_real = COALESCE(fecha_entrega_real, NOW())
             WHERE id = $1::int`,
            [Number(ped.presupuesto_id_local)]
        );
    }

    return {
        pedido_id: pid,
        nodo_id: Number(ped.nodo_id),
        codigo_pedido: ped.codigo_pedido,
        vecino_nombre: ped.vecino_nombre,
        vecino_telefono: ped.vecino_telefono,
        nodo_nombre_marca: ped.nombre_marca,
        receptor_nombre: receptorClean,
        entregado_en_alternativo: usarAlt,
        entrega_alternativa_alias: usarAlt ? altAliasClean : null,
        entrega_alternativa_direccion: usarAlt ? altDirClean : null,
        entregado_a_tercero: esTercero,
        entrega_tercero: entregaTerceroJson,
        tercero_lugar_referencia: lugarClean || null,
        tercero_telefono: telClean || null,
        foto_entrega_url: fotoClean || ped.foto_entrega_url || null,
        latitud: usarAlt && altJson?.latitud != null ? Number(altJson.latitud) : (latitud ?? ped.latitud ?? null),
        longitud: usarAlt && altJson?.longitud != null ? Number(altJson.longitud) : (longitud ?? ped.longitud ?? null)
    };
}

async function registrarIncidenciaAusenteNodoLocal(client, { pedidoId, motivo = '' }) {
    const pid = Number(pedidoId || 0);
    const resPed = await client.query(
        `SELECT npv.*, nm.nombre_marca
         FROM public.nodos_pedidos_vecinos npv
         JOIN public.nodos_maestro nm ON nm.id = npv.nodo_id
         WHERE npv.id = $1::int
         FOR UPDATE OF npv`,
        [pid]
    );
    if (resPed.rows.length === 0) {
        const err = new Error(`Pedido de nodo local NL-${pid} no encontrado.`);
        err.statusCode = 404;
        throw err;
    }
    const ped = resPed.rows[0];
    if (['ANULADO', 'ENTREGADO', 'ENTREGADO_VECINO'].includes(String(ped.estado_operativo || '').toUpperCase())) {
        const err = new Error(`El pedido #${ped.codigo_pedido} ya se encuentra en estado ${ped.estado_operativo}.`);
        err.statusCode = 400;
        throw err;
    }

    const motivoLimpio = sanitizarTextoMarcaBlancaLogistica(motivo || 'Ausente en domicilio', 'Ausente en domicilio');
    const actor = sanitizarTextoMarcaBlancaLogistica(ped.nombre_marca || 'Tienda', 'Tienda');

    await client.query(
        `UPDATE public.nodos_pedidos_vecinos
         SET id_ruta_lamda = NULL,
             orden_entrega_lamda = NULL,
             estado_entrega_lamda = 'REPROGRAMADO',
             estado_operativo = 'LISTO_RUTA_LAMDA',
             secuencia_operativa_lamda = 'Pedido_Listo',
             hito_tracking_actual = 4,
             en_hoja_ruta = false,
             fecha_ausente_reparto = NOW(),
             motivo_ausencia = $2,
             updated_at = NOW()
         WHERE id = $1::int`,
        [pid, motivoLimpio]
    );
    await restaurarEspejoPresupuestosNodosListos(client, [pid]);

    await client.query(
        `UPDATE public.nodos_pedidos_envios_postales
         SET estado_envio = 'REPROGRAMADO',
             updated_at = NOW()
         WHERE pedido_id = $1::int`,
        [pid]
    );

    await client.query(
        `INSERT INTO public.nodos_pedidos_eventos_tracking (
            pedido_id, nodo_id, hito_numero, estado_operativo, origen_evento, actor, detalle
         ) VALUES ($1::int, $2::int, 4, 'REPROGRAMADO', 'REPARTO_LOCAL_AUSENTE', $3, $4)`,
        [
            pid,
            Number(ped.nodo_id),
            actor,
            `Visita de entrega no concretada (${motivoLimpio}). Tu pedido queda reprogramado para la próxima entrega.`
        ]
    );

    return {
        pedido_id: pid,
        codigo_pedido: ped.codigo_pedido,
        motivo: motivoLimpio,
        estado_entrega_lamda: 'REPROGRAMADO'
    };
}

function construirMensajeInicioRutaNodoLocal({ nombreMarca, codigoPedido, vecinoNombre, ventanaHoraria = '' }) {
    const marca = sanitizarTextoMarcaBlancaLogistica(nombreMarca || 'Nuestra tienda', 'Nuestra tienda');
    const vecino = sanitizarTextoMarcaBlancaLogistica(vecinoNombre || '', '');
    const win = sanitizarTextoMarcaBlancaLogistica(ventanaHoraria || '', '');
    const saludo = vecino ? `Hola *${vecino}*, te` : 'Te';
    const lineaHora = win ? `\n🕒 Estimamos pasar hoy entre las *${win}*.` : '';
    const msg = `🚚 *Pedido en camino*\n\n${saludo} avisamos que tu pedido *#${codigoPedido}* de *${marca}* ya salió en reparto hacia tu domicilio.${lineaHora}\n\n¡Muchas gracias!`;
    if (/\blamda\b/i.test(msg)) {
        throw new Error('Bloqueo Marca Blanca: el mensaje de inicio de ruta contiene una mención prohibida.');
    }
    return msg;
}

function construirMensajeEntregaNodoLocal({
    nombreMarca,
    codigoPedido,
    vecinoNombre,
    entregadoEnAlternativo = false,
    aliasAlternativo = '',
    entregadoATercero = false,
    receptorNombre = '',
    terceroLugarReferencia = '',
    terceroTelefono = ''
}) {
    const marca = sanitizarTextoMarcaBlancaLogistica(nombreMarca || 'Nuestra tienda', 'Nuestra tienda');
    const vecino = sanitizarTextoMarcaBlancaLogistica(vecinoNombre || '', '');
    const aliasClean = sanitizarTextoMarcaBlancaLogistica(aliasAlternativo || 'Alternativo', 'Alternativo');
    const saludo = vecino ? `Hola *${vecino}*, ` : '';

    let msg = '';
    if (entregadoATercero) {
        const recClean = sanitizarTextoMarcaBlancaLogistica(receptorNombre || 'un vecino', 'un vecino');
        const lugClean = sanitizarTextoMarcaBlancaLogistica(terceroLugarReferencia || 'cerca de tu domicilio', 'cerca de tu domicilio');
        const telClean = String(terceroTelefono || '').trim();
        const telStr = telClean ? ` (Tel: ${telClean})` : '';
        msg = `✅ *Pedido Entregado*\n\n${saludo}entregamos tu pedido *#${codigoPedido}* de *${marca}*.\nLo recibió *${recClean}* en *${lugClean}*${telStr}.\n\n¡Muchas gracias por tu compra!`;
    } else {
        const inicio = vecino ? `Hola *${vecino}*, tu` : 'Tu';
        const sufijoAlt = entregadoEnAlternativo ? ` en tu punto alternativo (*${aliasClean}*)` : '';
        msg = `✅ *Pedido Entregado*\n\n${inicio} pedido *#${codigoPedido}* de *${marca}* fue entregado correctamente${sufijoAlt}.\n\n¡Muchas gracias por tu compra!`;
    }
    if (/\blamda\b/i.test(msg)) {
        throw new Error('Bloqueo Marca Blanca: el mensaje de entrega contiene una mención prohibida.');
    }
    return msg;
}

function resolverUrlFacturacionLocal() {
    let url = 'http://localhost:3004';
    try {
        const configPath = path.join(__dirname, '../config/config.json');
        if (fs.existsSync(configPath)) {
            const cfg = JSON.parse(fs.readFileSync(configPath, 'utf8'));
            if (cfg?.services?.facturacionUrl) {
                url = cfg.services.facturacionUrl;
            }
        }
    } catch (_) { /* noop */ }
    return url;
}

async function despacharWhatsAppMarcaBlancaNodoLocal({ telefono, mensaje }) {
    if (/\blamda\b/i.test(String(mensaje || ''))) {
        throw new Error('Bloqueo Marca Blanca: intento de envío WhatsApp a cliente de Nodo mencionando marca interna.');
    }
    const dests = parsearTelefonoWhatsappNodoLocal(telefono);
    if (dests.length === 0) {
        return { enviado: false, motivo: 'sin_telefono_valido' };
    }
    const baseUrl = resolverUrlFacturacionLocal();
    const res = await fetch(`${baseUrl}/facturacion/whatsapp/enviar-mensaje`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            destinatarios: dests[0].numero,
            mensajeTexto: mensaje
        })
    });
    const data = await res.json().catch(() => ({}));
    return {
        enviado: Boolean(res.ok && data.success),
        destinatario: dests[0].numero,
        respuesta: data
    };
}

/**
 * Actualiza manualmente las coordenadas (y opcionalmente calle/altura/referencias) de una parada `NL-*`
 * desde Logística PC o Móvil Chofer, sincronizando pedido, envío postal y libreta del vecino si corresponde.
 */
async function actualizarUbicacionNodoLocal(dbOrClient, pedidoIdRaw, payload = {}) {
    const pid = Number.isInteger(Number(pedidoIdRaw)) && Number(pedidoIdRaw) > 0
        ? parseInt(pedidoIdRaw, 10)
        : parsearIdNodoLocal(pedidoIdRaw);
    if (!pid) {
        const err = new Error('Identificador de pedido local inválido.');
        err.statusCode = 400;
        throw err;
    }

    const lat = Number(payload.latitud ?? payload.lat);
    const lng = Number(payload.longitud ?? payload.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat === 0 || lng === 0 || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
        const err = new Error('Coordenadas geográficas inválidas (latitud/longitud).');
        err.statusCode = 400;
        throw err;
    }
    const latFix = Number(lat.toFixed(7));
    const lngFix = Number(lng.toFixed(7));

    const actualizarLibreta = payload.actualizar_libreta_vecino !== false;
    const rawOrigen = String(payload.gps_origen || 'LOGISTICA_MANUAL').trim().toUpperCase();
    const gpsOrigen = ['LOGISTICA_MANUAL', 'CHOFER_GPS'].includes(rawOrigen) ? rawOrigen : 'LOGISTICA_MANUAL';

    const tieneCalle = typeof payload.calle === 'string' && payload.calle.trim().length > 0;
    const calleNew = tieneCalle ? sanitizarTextoMarcaBlancaLogistica(payload.calle.trim(), '') : null;
    const tieneAltura = payload.altura !== undefined && payload.altura !== null && String(payload.altura).trim().length > 0;
    const alturaNew = tieneAltura ? sanitizarTextoMarcaBlancaLogistica(String(payload.altura).trim(), '') : null;
    const tieneRef = typeof payload.referencias_domicilio === 'string' || typeof payload.referencia === 'string';
    const refNew = tieneRef
        ? sanitizarTextoMarcaBlancaLogistica(String(payload.referencias_domicilio ?? payload.referencia ?? '').trim(), '')
        : null;
    const tieneLoc = typeof payload.localidad === 'string' && payload.localidad.trim().length > 0;
    const locNew = tieneLoc ? sanitizarTextoMarcaBlancaLogistica(payload.localidad.trim(), '') : null;

    const esPool = dbOrClient && typeof dbOrClient.connect === 'function';
    const client = esPool ? await dbOrClient.connect() : dbOrClient;
    let enTx = false;

    try {
        if (esPool) {
            await client.query('BEGIN');
            enTx = true;
        }

        const pedRes = await client.query(
            `SELECT npv.*,
                    ep.id AS ep_id,
                    ep.localidad_nombre AS ep_localidad,
                    ep.cp_destino AS ep_cp
             FROM public.nodos_pedidos_vecinos npv
             LEFT JOIN public.nodos_pedidos_envios_postales ep ON ep.pedido_id = npv.id
             WHERE npv.id = $1::int
             FOR UPDATE OF npv`,
            [pid]
        );
        if (pedRes.rows.length === 0) {
            const err = new Error('Pedido de nodo local no encontrado.');
            err.statusCode = 404;
            throw err;
        }
        const ped = pedRes.rows[0];

        const calleEff = calleNew !== null ? calleNew : (ped.domicilio_calle || '');
        const alturaEff = alturaNew !== null ? alturaNew : (ped.domicilio_altura || '');
        const locEff = locNew !== null ? locNew : (ped.ep_localidad || 'Gran La Plata');
        let dirEntregaNew = null;
        if (calleNew !== null || alturaNew !== null || locNew !== null) {
            const baseLegible = FranjaHelper.formatearDireccionCalleAlturaLegible(
                calleEff,
                alturaEff,
                Boolean(ped.domicilio_sin_numero)
            );
            const cpStr = ped.ep_cp ? ` (CP ${ped.ep_cp})` : '';
            dirEntregaNew = `${baseLegible}${locEff ? `, ${locEff}` : ''}, Buenos Aires${cpStr}`.trim();
        }

        await client.query(
            `UPDATE public.nodos_pedidos_vecinos
             SET latitud = $1,
                 longitud = $2,
                 gps_origen = $3,
                 domicilio_calle = COALESCE($4, domicilio_calle),
                 domicilio_altura = COALESCE($5, domicilio_altura),
                 domicilio_referencia = COALESCE($6, domicilio_referencia),
                 entrecalles_referencia = COALESCE($6, entrecalles_referencia),
                 direccion_entrega = COALESCE($7, direccion_entrega),
                 updated_at = NOW()
             WHERE id = $8::int`,
            [latFix, lngFix, gpsOrigen, calleNew, alturaNew, refNew, dirEntregaNew, pid]
        );

        await client.query(
            `UPDATE public.nodos_pedidos_envios_postales
             SET cotizacion_snapshot_json = jsonb_set(
                     jsonb_set(COALESCE(cotizacion_snapshot_json, '{}'::jsonb), '{latitud}', to_jsonb($1::numeric), true),
                     '{longitud}', to_jsonb($2::numeric), true
                 ),
                 calle = COALESCE($3, calle),
                 altura = COALESCE($4, altura),
                 referencias_domicilio = COALESCE($5, referencias_domicilio),
                 localidad_nombre = COALESCE($6, localidad_nombre),
                 updated_at = NOW()
             WHERE pedido_id = $7::int`,
            [latFix, lngFix, calleNew, alturaNew, refNew, locNew, pid]
        );

        if (actualizarLibreta && ped.vecino_id) {
            const vid = Number(ped.vecino_id);
            const domId = ped.domicilio_vecino_id ? Number(ped.domicilio_vecino_id) : null;

            if (domId) {
                await client.query(
                    `UPDATE public.nodos_vecinos_domicilios
                     SET latitud = $1,
                         longitud = $2,
                         gps_origen = $3,
                         calle = COALESCE($4, calle),
                         altura = COALESCE($5, altura),
                         referencia = COALESCE($6, referencia),
                         localidad = COALESCE($7, localidad),
                         updated_at = NOW()
                     WHERE id = $8::int AND vecino_id = $9::int`,
                    [latFix, lngFix, gpsOrigen, calleNew, alturaNew, refNew, locNew, domId, vid]
                );
            }

            const vecLockRes = await client.query(
                `SELECT domicilios_guardados FROM public.nodos_vecinos WHERE id = $1::int FOR UPDATE`,
                [vid]
            );
            if (vecLockRes.rows.length > 0) {
                const rawArr = vecLockRes.rows[0].domicilios_guardados;
                const domArr = Array.isArray(rawArr) ? rawArr : [];
                const nowIso = new Date().toISOString();
                const domArrUpd = domArr.map((d) => {
                    if (!d || typeof d !== 'object') return d;
                    const coincidePorId = domId && Number(d.domicilio_vecino_id) === domId;
                    const coincideDefault = !domId && Boolean(d.es_default);
                    if (!coincidePorId && !coincideDefault) return d;
                    return {
                        ...d,
                        latitud: latFix,
                        longitud: lngFix,
                        gps_origen: gpsOrigen,
                        ...(calleNew !== null ? { domicilio_calle: calleNew } : {}),
                        ...(alturaNew !== null ? { domicilio_altura: alturaNew } : {}),
                        ...(refNew !== null ? { domicilio_referencia: refNew } : {}),
                        ...(locNew !== null ? { localidad_postal: locNew } : {}),
                        updated_at: nowIso
                    };
                });

                const dirCalleLegibleVec = (calleNew !== null || alturaNew !== null)
                    ? FranjaHelper.formatearDireccionCalleAlturaLegible(calleEff, alturaEff, Boolean(ped.domicilio_sin_numero))
                    : null;

                await client.query(
                    `UPDATE public.nodos_vecinos
                     SET latitud = $1,
                         longitud = $2,
                         gps_origen = $3,
                         gps_verificado_gestor = true,
                         gps_updated_at = NOW(),
                         domicilio_calle = COALESCE($4, domicilio_calle),
                         domicilio_altura = COALESCE($5, domicilio_altura),
                         domicilio_referencia = COALESCE($6, domicilio_referencia),
                         entrecalles_referencia = COALESCE($6, entrecalles_referencia),
                         direccion_calle = COALESCE($7, direccion_calle),
                         localidad_habitual = COALESCE($8, localidad_habitual),
                         domicilios_guardados = $9::jsonb,
                         updated_at = NOW()
                     WHERE id = $10::int`,
                    [latFix, lngFix, gpsOrigen, calleNew, alturaNew, refNew, dirCalleLegibleVec, locNew, JSON.stringify(domArrUpd), vid]
                );
            }
        }

        const outRes = await client.query(
            `${SELECT_NODO_LOCAL_BASE} WHERE npv.id = $1::int LIMIT 1`,
            [pid]
        );
        const itemsMap = await obtenerItemsPorPedidosNodos(client, [pid]);
        const parada = mapearFilaNodoLocal(outRes.rows[0], itemsMap.get(pid) || [], true);

        if (enTx) {
            await client.query('COMMIT');
            enTx = false;
        }

        return {
            parada,
            actualizar_libreta_vecino: actualizarLibreta
        };
    } catch (err) {
        if (enTx) {
            try { await client.query('ROLLBACK'); } catch (_) {}
        }
        throw err;
    } finally {
        if (esPool && client) client.release();
    }
}

module.exports = {
    esIdNodoLocal,
    parsearIdNodoLocal,
    sanitizarTextoMarcaBlancaLogistica,
    parsearTelefonoWhatsappNodoLocal,
    obtenerNodosLocalesDisponibles,
    obtenerNodosLocalesPorRuta,
    obtenerDetallesItemsNodoLocal,
    marcarNodosLocalesEnCamino,
    revertirNodosLocalesAAsignado,
    liberarNodosLocalesNoEntregadosDeRuta,
    restaurarEspejoPresupuestosNodosListos,
    confirmarEntregaNodoLocal,
    registrarIncidenciaAusenteNodoLocal,
    actualizarUbicacionNodoLocal,
    construirMensajeInicioRutaNodoLocal,
    construirMensajeEntregaNodoLocal,
    despacharWhatsAppMarcaBlancaNodoLocal
};
