const {
    obtenerRecepcionesPendientesSupabase,
    cargarHistorialMapeosProveedores,
    sugerirDestinoParaRecepcion
} = require('../../produccion/services/recepcionesPendientesSupabaseService');

const SUPABASE_TIMEOUT_MS = 3500;

/**
 * Normaliza la etiqueta visual de unidad de medida a partir del texto del destino o ítem.
 * @param {string|null|undefined} unidadRaw
 * @returns {'kg'|'L'|'u'}
 */
function normalizarUnidadVisual(unidadRaw) {
    const u = String(unidadRaw || '').trim().toLowerCase();
    if (!u) return 'kg';
    if (u === 'l' || u.includes('litro') || u === 'lt') return 'L';
    if (u === 'u' || u.startsWith('unid') || u === 'caja' || u === 'bulto') return 'u';
    return 'kg';
}

/**
 * Clasifica la variación entre el costo entrante y el costo de referencia previo.
 * Garantiza que un costo <= 0 o NULL jamás sea interpretado como -100%.
 */
function clasificarVariacionCosto({ costoEntrante, costoPrevio }) {
    const ent = costoEntrante === null || costoEntrante === undefined ? NaN : Number(costoEntrante);
    if (!Number.isFinite(ent) || ent <= 0) {
        return { estado: 'SIN_VALORIZAR', delta_pesos: null, delta_pct: null };
    }

    const prev = costoPrevio === null || costoPrevio === undefined ? NaN : Number(costoPrevio);
    if (!Number.isFinite(prev) || prev <= 0) {
        return { estado: 'SIN_REFERENCIA', delta_pesos: null, delta_pct: null };
    }

    const deltaPesos = Number((ent - prev).toFixed(2));
    const deltaPct = Number((((ent - prev) / prev) * 100).toFixed(2));

    if (Math.abs(deltaPct) < 0.05 || Math.abs(deltaPesos) < 0.50) {
        return { estado: 'IGUAL', delta_pesos: deltaPesos, delta_pct: deltaPct };
    }
    if (deltaPesos > 0) {
        return { estado: 'SUBIO', delta_pesos: deltaPesos, delta_pct: deltaPct };
    }
    return { estado: 'BAJO', delta_pesos: deltaPesos, delta_pct: deltaPct };
}

/**
 * Ejecuta una promesa con timeout acotado para evitar que Supabase bloquee la Pizarra.
 */
async function conTimeout(promise, ms, fallbackValue = null) {
    let timerId = null;
    try {
        return await Promise.race([
            promise,
            new Promise((resolve) => {
                timerId = setTimeout(() => resolve(fallbackValue), ms);
            })
        ]);
    } finally {
        if (timerId) clearTimeout(timerId);
    }
}

/**
 * Consulta lotes ya vinculados localmente dentro de la ventana solicitada (en horas).
 */
async function consultarVinculosLocalesRecientes(pool, horas) {
    const sql = `
        SELECT
            v.id AS vinculo_id,
            v.lote_id_supabase,
            v.lote_codigo_corto,
            v.fecha_vinculacion,
            v.proveedor_nombre,
            v.articulo_descripcion,
            v.producto_codigo,
            v.numero_remito,
            v.cantidad_total_lote,
            v.costo_bruto_ingresado,
            v.costo_kilo_calculado,
            v.impuesto_iva,
            v.envio_tipo,
            v.costo_logistico_estado,
            d.id AS destino_row_id,
            d.tipo_destino,
            d.destino_id,
            d.cantidad_asignada,
            d.kilos_asignados,
            d.costo_kilo_al_momento,
            d.costo_referencia_previo_kg,
            d.origen_costo_previo,
            i.id AS ing_id,
            i.codigo AS ing_codigo,
            i.nombre AS ing_nombre,
            i.unidad_medida AS ing_unidad_medida,
            i.costo_patron AS ing_costo_patron,
            i.articulo_vinculado_numero AS ing_sku_vinculado,
            ba_dir.articulo_id AS ba_dir_sku,
            ba_dir.descripcion AS ba_dir_desc,
            ba_dir.descripcion_generada AS ba_dir_desc_gen,
            ba_dir.costo_base AS ba_dir_costo_base,
            ba_dir.kilos_unidad AS ba_dir_kilos_unidad,
            ba_dir.porcentaje_iva AS ba_dir_iva,
            ba_ing.articulo_id AS ba_ing_sku,
            ba_ing.porcentaje_iva AS ba_ing_iva
        FROM public.bunker_lotes_vinculos v
        JOIN public.bunker_lotes_destinos d ON d.vinculo_id = v.id
        LEFT JOIN public.ingredientes i
               ON d.tipo_destino = 'INGREDIENTE_PRODUCCION'
              AND BTRIM(d.destino_id) = i.id::text
        LEFT JOIN public.bunker_articulos ba_dir
               ON d.tipo_destino = 'ARTICULO_BUNKER'
              AND UPPER(BTRIM(ba_dir.articulo_id)) = UPPER(BTRIM(d.destino_id))
        LEFT JOIN public.bunker_articulos ba_ing
               ON d.tipo_destino = 'INGREDIENTE_PRODUCCION'
              AND NULLIF(BTRIM(COALESCE(i.articulo_vinculado_numero, '')), '') IS NOT NULL
              AND UPPER(BTRIM(ba_ing.articulo_id)) = UPPER(BTRIM(i.articulo_vinculado_numero))
        WHERE v.id::text <> COALESCE(v.lote_id_supabase::text, '')
          AND COALESCE(v.cantidad_total_lote, 0) > 0
          AND v.fecha_vinculacion >= NOW() - ($1::numeric * INTERVAL '1 hour')
        ORDER BY v.fecha_vinculacion DESC, v.id, d.id
    `;
    const res = await pool.query(sql, [horas]);
    return res.rows.map((r) => {
        const esIngrediente = r.tipo_destino === 'INGREDIENTE_PRODUCCION';
        const esBunker = r.tipo_destino === 'ARTICULO_BUNKER';

        const costoEntranteRaw = Number(r.costo_kilo_al_momento ?? r.costo_kilo_calculado ?? 0);
        const costoEntrante = Number.isFinite(costoEntranteRaw) && costoEntranteRaw > 0
            ? Number(costoEntranteRaw.toFixed(4))
            : 0;

        // Prioridad 1: Foto congelada; Prioridad 2: Fallback retroactivo vigente
        let costoPrevio = null;
        let origenPrevio = r.origen_costo_previo || null;
        const fotoCongelada = r.costo_referencia_previo_kg !== null && r.costo_referencia_previo_kg !== undefined
            ? Number(r.costo_referencia_previo_kg)
            : NaN;

        if (Number.isFinite(fotoCongelada) && fotoCongelada > 0) {
            costoPrevio = Number(fotoCongelada.toFixed(4));
        } else if (esIngrediente) {
            const cp = Number(r.ing_costo_patron || 0);
            if (cp > 0) {
                costoPrevio = Number(cp.toFixed(4));
                origenPrevio = 'FALLBACK_INGREDIENTE_VIGENTE';
            }
        } else if (esBunker) {
            const cb = Number(r.ba_dir_costo_base || 0);
            const ku = Number(r.ba_dir_kilos_unidad || 0);
            if (cb > 0 && ku > 0) {
                costoPrevio = Number((cb / ku).toFixed(4));
                origenPrevio = 'FALLBACK_BUNKER_VIGENTE';
            }
        }

        const variacion = clasificarVariacionCosto({ costoEntrante, costoPrevio });

        const skuBunker = r.ba_dir_sku || r.ba_ing_sku || null;
        const ingredienteId = r.ing_id ? Number(r.ing_id) : null;

        let nombreOficial = r.articulo_descripcion || r.destino_id || 'Artículo';
        if (esBunker && r.ba_dir_sku) {
            const descB = r.ba_dir_desc_gen || r.ba_dir_desc || r.articulo_descripcion || r.ba_dir_sku;
            nombreOficial = `[${r.ba_dir_sku}] ${descB}`;
        } else if (esIngrediente && r.ing_nombre) {
            const codIng = r.ing_codigo || r.ing_id;
            nombreOficial = `[${codIng}] ${r.ing_nombre}`;
        }

        const ivaLote = r.impuesto_iva !== null && r.impuesto_iva !== undefined ? Number(r.impuesto_iva) : null;
        const ivaDestinoRaw = esBunker ? r.ba_dir_iva : r.ba_ing_iva;
        const ivaDestino = ivaDestinoRaw !== null && ivaDestinoRaw !== undefined ? Number(ivaDestinoRaw) : null;
        const ivaDifiere = Boolean(
            ivaLote !== null && ivaDestino !== null &&
            Number.isFinite(ivaLote) && Number.isFinite(ivaDestino) &&
            ivaLote > 0 && ivaDestino > 0 &&
            Math.abs(ivaLote - ivaDestino) >= 0.5
        );

        const faltaFlete = Boolean(
            r.costo_logistico_estado === 'PENDIENTE' ||
            (r.envio_tipo === 'TERCERO_FLETE' && r.costo_logistico_estado !== 'ASIGNADO' && r.costo_logistico_estado !== 'NO_REQUERIDO')
        );

        const loteSupaId = r.lote_id_supabase ? String(r.lote_id_supabase).trim() : null;

        return {
            item_key: `VINC-${r.vinculo_id}-${r.destino_row_id}`,
            lote_id_supabase: loteSupaId,
            lote_codigo_corto: r.lote_codigo_corto || (loteSupaId ? loteSupaId.substring(0, 8).toUpperCase() : ''),
            estado_vinculacion: 'VINCULADO',
            fecha_ingreso: r.fecha_vinculacion,
            proveedor_nombre: (r.proveedor_nombre || 'Proveedor Depósito').trim(),
            numero_remito: (r.numero_remito || 'S/R').trim(),
            producto_codigo: r.producto_codigo || '',
            descripcion_proveedor: r.articulo_descripcion || '',
            tipo_destino: r.tipo_destino,
            destino_id: r.destino_id,
            sku_bunker: skuBunker,
            ingrediente_id: ingredienteId,
            nombre_oficial: nombreOficial,
            unidad_medida: normalizarUnidadVisual(esIngrediente ? r.ing_unidad_medida : 'kg'),
            bultos: Number(r.cantidad_asignada || 0),
            kilos: Number(r.kilos_asignados || r.cantidad_total_lote || 0),
            costo_entrante_kg: costoEntrante > 0 ? costoEntrante : null,
            costo_previo_kg: costoPrevio,
            origen_costo_previo: origenPrevio,
            estado_variacion: variacion.estado,
            delta_pesos: variacion.delta_pesos,
            delta_pct: variacion.delta_pct,
            iva_lote: ivaLote,
            iva_destino: ivaDestino,
            iva_difiere: ivaDifiere,
            envio_tipo: r.envio_tipo || null,
            costo_logistico_estado: r.costo_logistico_estado || null,
            falta_flete: faltaFlete
        };
    });
}

/**
 * Consulta lotes recién ingresados en Supabase que aún no fueron vinculados localmente,
 * enriqueciéndolos con el destino sugerido y su costo de referencia vigente.
 */
async function consultarPendientesSupabaseRecientes(pool, horas, vinculadosSet, { forzarRefresco = false } = {}) {
    try {
        const resp = await conTimeout(
            obtenerRecepcionesPendientesSupabase(pool, { diasVentana: 2, forzarRefresco }),
            SUPABASE_TIMEOUT_MS,
            null
        );
        if (!resp || !resp.ok || !Array.isArray(resp.items) || resp.items.length === 0) {
            return [];
        }

        const ahoraMs = Date.now();
        const limiteMs = ahoraMs - (horas * 60 * 60 * 1000);

        const enVentana = resp.items.filter((it) => {
            if (!it || !it.lote_id_supabase) return false;
            const loteId = String(it.lote_id_supabase).trim();
            if (vinculadosSet.has(loteId)) return false;
            const fechaStr = it.fecha_recepcion || it.created_at_item;
            if (!fechaStr) return false;
            const ts = new Date(fechaStr).getTime();
            return Number.isFinite(ts) && ts >= limiteMs;
        });

        if (enVentana.length === 0) return [];

        // Deduplicación estricta entre procesos (:3000 y :3005) contra la BD local
        const idsCandidatos = enVentana.map((it) => String(it.lote_id_supabase).trim());
        const yaVincRes = await pool.query(
            `SELECT lote_id_supabase FROM public.bunker_lotes_vinculos WHERE lote_id_supabase = ANY($1::text[])`,
            [idsCandidatos]
        );
        const yaVincLocalSet = new Set(yaVincRes.rows.map((r) => String(r.lote_id_supabase).trim()));

        const pendientesReales = enVentana.filter((it) => !yaVincLocalSet.has(String(it.lote_id_supabase).trim()));
        if (pendientesReales.length === 0) return [];

        const historialMapeos = await cargarHistorialMapeosProveedores(pool);
        const sugerenciasPorLote = new Map();
        const ingIds = new Set();
        const bunkerSkus = new Set();

        for (const it of pendientesReales) {
            const sug = sugerirDestinoParaRecepcion(it, historialMapeos);
            if (sug && sug.id) {
                sugerenciasPorLote.set(String(it.lote_id_supabase), sug);
                if (sug.tipo_destino === 'INGREDIENTE_PRODUCCION') {
                    const numId = parseInt(sug.id, 10);
                    if (!isNaN(numId)) ingIds.add(numId);
                } else if (sug.tipo_destino === 'ARTICULO_BUNKER') {
                    bunkerSkus.add(String(sug.id).trim().toUpperCase());
                }
            }
        }

        const ingMap = new Map();
        if (ingIds.size > 0) {
            const rIng = await pool.query(
                `SELECT i.id, i.codigo, i.nombre, i.unidad_medida, i.costo_patron, i.articulo_vinculado_numero,
                        ba.porcentaje_iva AS ba_iva
                 FROM public.ingredientes i
                 LEFT JOIN public.bunker_articulos ba
                        ON NULLIF(BTRIM(COALESCE(i.articulo_vinculado_numero, '')), '') IS NOT NULL
                       AND UPPER(BTRIM(ba.articulo_id)) = UPPER(BTRIM(i.articulo_vinculado_numero))
                 WHERE i.id = ANY($1::int[])`,
                [Array.from(ingIds)]
            );
            rIng.rows.forEach((r) => ingMap.set(String(r.id), r));
        }

        const bunkerMap = new Map();
        if (bunkerSkus.size > 0) {
            const rBa = await pool.query(
                `SELECT articulo_id, descripcion, descripcion_generada, costo_base, kilos_unidad, porcentaje_iva
                 FROM public.bunker_articulos
                 WHERE UPPER(BTRIM(articulo_id)) = ANY($1::text[])`,
                [Array.from(bunkerSkus)]
            );
            rBa.rows.forEach((r) => bunkerMap.set(String(r.articulo_id).trim().toUpperCase(), r));
        }

        return pendientesReales.map((it) => {
            const loteId = String(it.lote_id_supabase).trim();
            const sug = sugerenciasPorLote.get(loteId) || null;
            const costoEntranteRaw = Number(it.costo_kilo_calculado || 0);
            const costoEntrante = Number.isFinite(costoEntranteRaw) && costoEntranteRaw > 0
                ? Number(costoEntranteRaw.toFixed(4))
                : 0;

            let costoPrevio = null;
            let origenPrevio = 'SIN_REFERENCIA';
            let skuBunker = null;
            let ingredienteId = null;
            let nombreOficial = `[${it.producto_codigo || it.lote_codigo_corto}] ${it.articulo_descripcion || 'Recepción física'}`;
            let ivaDestino = null;
            let unidadVisual = normalizarUnidadVisual(it.unidad_ref);

            if (sug && sug.tipo_destino === 'INGREDIENTE_PRODUCCION') {
                const ing = ingMap.get(String(sug.id).trim());
                if (ing) {
                    ingredienteId = Number(ing.id);
                    skuBunker = ing.articulo_vinculado_numero ? String(ing.articulo_vinculado_numero).trim() : null;
                    nombreOficial = `[${ing.codigo || ing.id}] ${ing.nombre}`;
                    unidadVisual = normalizarUnidadVisual(ing.unidad_medida || it.unidad_ref);
                    const cp = Number(ing.costo_patron || 0);
                    if (cp > 0) {
                        costoPrevio = Number(cp.toFixed(4));
                        origenPrevio = 'SUGERIDO_INGREDIENTE_COSTO_PATRON';
                    }
                    if (ing.ba_iva !== null && ing.ba_iva !== undefined) {
                        ivaDestino = Number(ing.ba_iva);
                    }
                }
            } else if (sug && sug.tipo_destino === 'ARTICULO_BUNKER') {
                const ba = bunkerMap.get(String(sug.id).trim().toUpperCase());
                if (ba) {
                    skuBunker = String(ba.articulo_id).trim();
                    nombreOficial = `[${skuBunker}] ${ba.descripcion_generada || ba.descripcion || skuBunker}`;
                    const cb = Number(ba.costo_base || 0);
                    const ku = Number(ba.kilos_unidad || 0);
                    if (cb > 0 && ku > 0) {
                        costoPrevio = Number((cb / ku).toFixed(4));
                        origenPrevio = 'SUGERIDO_BUNKER_COSTO_BASE_KG';
                    }
                    if (ba.porcentaje_iva !== null && ba.porcentaje_iva !== undefined) {
                        ivaDestino = Number(ba.porcentaje_iva);
                    }
                }
            }

            const variacion = clasificarVariacionCosto({ costoEntrante, costoPrevio });
            const ivaLote = it.impuesto_iva !== null && it.impuesto_iva !== undefined ? Number(it.impuesto_iva) : null;
            const ivaDifiere = Boolean(
                ivaLote !== null && ivaDestino !== null &&
                Number.isFinite(ivaLote) && Number.isFinite(ivaDestino) &&
                ivaLote > 0 && ivaDestino > 0 &&
                Math.abs(ivaLote - ivaDestino) >= 0.5
            );

            const faltaFlete = Boolean(
                it.costo_logistico_estado === 'PENDIENTE' ||
                (it.envio_tipo === 'TERCERO_FLETE' && it.costo_logistico_estado !== 'ASIGNADO' && it.costo_logistico_estado !== 'NO_REQUERIDO')
            );

            return {
                item_key: `PEND-${loteId}`,
                lote_id_supabase: loteId,
                lote_codigo_corto: it.lote_codigo_corto || loteId.substring(0, 8).toUpperCase(),
                estado_vinculacion: 'PENDIENTE_VINCULAR',
                fecha_ingreso: it.fecha_recepcion || it.created_at_item,
                proveedor_nombre: (it.proveedor_nombre || 'Proveedor Depósito').trim(),
                numero_remito: (it.numero_remito || 'S/R').trim(),
                producto_codigo: it.producto_codigo || '',
                descripcion_proveedor: it.articulo_descripcion || '',
                tipo_destino: sug ? sug.tipo_destino : null,
                destino_id: sug ? String(sug.id) : null,
                sku_bunker: skuBunker,
                ingrediente_id: ingredienteId,
                nombre_oficial: nombreOficial,
                unidad_medida: unidadVisual,
                bultos: Number(it.cantidad_recibida || 0),
                kilos: Number(it.cantidad_total_lote || 0),
                costo_entrante_kg: costoEntrante > 0 ? costoEntrante : null,
                costo_previo_kg: costoPrevio,
                origen_costo_previo: origenPrevio,
                estado_variacion: variacion.estado,
                delta_pesos: variacion.delta_pesos,
                delta_pct: variacion.delta_pct,
                iva_lote: ivaLote,
                iva_destino: ivaDestino,
                iva_difiere: ivaDifiere,
                envio_tipo: it.envio_tipo || null,
                costo_logistico_estado: it.costo_logistico_estado || null,
                falta_flete: faltaFlete
            };
        });
    } catch (err) {
        console.warn('⚠️ [PIZARRA-INGRESOS] Aviso no bloqueante leyendo pendientes Supabase:', err.message);
        return [];
    }
}

/**
 * Agrupa los ítems por tanda de recepción (Proveedor + Remito) ordenados por ingreso más reciente.
 */
function agruparIngresosPorTanda(items = []) {
    const gruposMap = new Map();
    for (const it of items) {
        const provKey = String(it.proveedor_nombre || 'Proveedor').trim().toUpperCase();
        const remKey = String(it.numero_remito || 'S/R').trim().toUpperCase();
        const key = `${provKey}__${remKey}`;
        const fechaMs = it.fecha_ingreso ? new Date(it.fecha_ingreso).getTime() : 0;

        if (!gruposMap.has(key)) {
            gruposMap.set(key, {
                tanda_key: key,
                proveedor_nombre: it.proveedor_nombre,
                numero_remito: it.numero_remito,
                fecha_mas_reciente: it.fecha_ingreso,
                fecha_ms: fechaMs,
                items: []
            });
        }
        const g = gruposMap.get(key);
        g.items.push(it);
        if (fechaMs > g.fecha_ms) {
            g.fecha_ms = fechaMs;
            g.fecha_mas_reciente = it.fecha_ingreso;
        }
    }

    return Array.from(gruposMap.values())
        .sort((a, b) => b.fecha_ms - a.fecha_ms)
        .map(({ fecha_ms, ...rest }) => rest);
}

/**
 * Obtiene ingresos de mercadería recientes (vinculados locales + pendientes Supabase sin duplicar).
 */
async function obtenerIngresosMercaderiaRecientes(
    pool,
    { horas = 6, incluirPendientesSupabase = true, forzarRefrescoSupabase = false } = {}
) {
    const horasNum = Math.max(1, Math.min(72, Number(horas) || 6));
    const vinculados = await consultarVinculosLocalesRecientes(pool, horasNum);

    const vinculadosSet = new Set(
        vinculados.map((v) => v.lote_id_supabase).filter(Boolean)
    );

    let pendientes = [];
    if (incluirPendientesSupabase) {
        pendientes = await consultarPendientesSupabaseRecientes(pool, horasNum, vinculadosSet, {
            forzarRefresco: forzarRefrescoSupabase
        });
    }

    const items = [...pendientes, ...vinculados].sort(
        (a, b) => new Date(b.fecha_ingreso || 0).getTime() - new Date(a.fecha_ingreso || 0).getTime()
    );

    const lotesUnicos = new Set(items.map((it) => it.lote_id_supabase || it.item_key));
    const subas = items.filter((it) => it.estado_variacion === 'SUBIO').length;
    const bajas = items.filter((it) => it.estado_variacion === 'BAJO').length;
    const iguales = items.filter((it) => it.estado_variacion === 'IGUAL').length;
    const sinValorizar = items.filter((it) => it.estado_variacion === 'SIN_VALORIZAR').length;
    const sinReferencia = items.filter((it) => it.estado_variacion === 'SIN_REFERENCIA').length;
    const pendientesVincular = new Set(
        pendientes.map((it) => it.lote_id_supabase || it.item_key)
    ).size;

    return {
        horas: horasNum,
        items,
        grupos: agruparIngresosPorTanda(items),
        resumen: {
            total_lotes: lotesUnicos.size,
            total_destinos: items.length,
            pendientes_vincular: pendientesVincular,
            subas,
            bajas,
            iguales,
            sin_valorizar: sinValorizar,
            sin_referencia: sinReferencia,
            tiene_alertas: subas > 0 || bajas > 0 || pendientesVincular > 0 || sinValorizar > 0
        }
    };
}

/**
 * Cuenta los lotes distintos ingresados en las últimas 24 horas (locales + pendientes Supabase sin duplicar).
 */
async function contarIngresosVentana24h(pool) {
    const localRes = await pool.query(`
        SELECT DISTINCT v.id::text AS vinculo_id, v.lote_id_supabase
        FROM public.bunker_lotes_vinculos v
        JOIN public.bunker_lotes_destinos d ON d.vinculo_id = v.id
        WHERE v.id::text <> COALESCE(v.lote_id_supabase::text, '')
          AND COALESCE(v.cantidad_total_lote, 0) > 0
          AND v.fecha_vinculacion >= NOW() - INTERVAL '24 hours'
    `);
    const localSupaSet = new Set(
        localRes.rows.map((r) => (r.lote_id_supabase ? String(r.lote_id_supabase).trim() : '')).filter(Boolean)
    );
    let total = localRes.rows.length;

    try {
        const resp = await conTimeout(
            obtenerRecepcionesPendientesSupabase(pool, { diasVentana: 2, forzarRefresco: false }),
            SUPABASE_TIMEOUT_MS,
            null
        );
        if (resp && resp.ok && Array.isArray(resp.items) && resp.items.length > 0) {
            const limite24hMs = Date.now() - (24 * 60 * 60 * 1000);
            const pendientes24h = resp.items.filter((it) => {
                if (!it || !it.lote_id_supabase) return false;
                if (localSupaSet.has(String(it.lote_id_supabase).trim())) return false;
                const f = it.fecha_recepcion || it.created_at_item;
                if (!f) return false;
                const ts = new Date(f).getTime();
                return Number.isFinite(ts) && ts >= limite24hMs;
            });
            if (pendientes24h.length > 0) {
                const candIds = pendientes24h.map((it) => String(it.lote_id_supabase).trim());
                const yaRes = await pool.query(
                    `SELECT lote_id_supabase FROM public.bunker_lotes_vinculos WHERE lote_id_supabase = ANY($1::text[])`,
                    [candIds]
                );
                const yaSet = new Set(yaRes.rows.map((r) => String(r.lote_id_supabase).trim()));
                const contables = pendientes24h.filter((it) => !yaSet.has(String(it.lote_id_supabase).trim()));
                total += contables.length;
            }
        }
    } catch (err) {
        console.warn('⚠️ [PIZARRA-INGRESOS] Aviso contando pendientes 24h:', err.message);
    }

    return total;
}

module.exports = {
    normalizarUnidadVisual,
    clasificarVariacionCosto,
    obtenerIngresosMercaderiaRecientes,
    contarIngresosVentana24h
};
