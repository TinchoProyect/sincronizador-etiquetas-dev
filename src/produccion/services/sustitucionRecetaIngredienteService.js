'use strict';

/**
 * Servicio Atómico de Sustitución / Reemplazo Controlado de Ingredientes en Recetas y Mixes
 * -----------------------------------------------------------------------------------------
 * Centraliza:
 *   1. Relevamiento completo de participación (`donde-participa`) en Mixes (ingrediente_composicion),
 *      recetas Búnker/AP/UP (`receta_ingredientes` + JSONB `articulos_produccion_externa_relacion`),
 *      catálogo de Nodos (`nodos_articulos_catalogo`) y propuestas pendientes (`nodos_propuestas_fracciones`).
 *   2. Dry-run en memoria sobre el DAG completo (`previsualizarSustitucion`) sin tocar la BD.
 *   3. Aplicación transaccional (`aplicarSustitucion`) con control anti-ciclos, resolución explícita de
 *      colisiones UNIQUE (`SUMAR` vs `CONSERVAR_DESTINO`), sincronización JSONB en LDN 5/6, recálculo de
 *      costos técnicos internos (`costo_patron` de Mix/Simple y `costo_base` de puente interno), auditoría en
 *      `public.ingredientes_sustituciones_log` y CERO modificaciones sobre precios comerciales o historial de stock.
 */

const defaultPool = require('../config/database');
const costosGrafoService = require('./costosGrafoService');
const {
    construirIndiceClasificacionLdn,
    clasificarArticuloLdn
} = require('../../shared/clasificadorLdnService');

function round2(n) {
    return Number((Number(n || 0)).toFixed(2));
}

function round6(n) {
    return Number((Number(n || 0)).toFixed(6));
}

function parseJsonArray(raw) {
    if (Array.isArray(raw)) return raw.map(x => ({ ...x }));
    if (typeof raw === 'string') {
        try {
            const p = JSON.parse(raw);
            return Array.isArray(p) ? p.map(x => ({ ...x })) : [];
        } catch (_) {
            return [];
        }
    }
    return [];
}

function normSku(sku) {
    return String(sku || '').trim().toUpperCase();
}

function crearErrorHttp(statusCode, code, message, extra = {}) {
    const err = new Error(message);
    err.statusCode = statusCode;
    err.code = code;
    Object.assign(err, extra);
    return err;
}

/**
 * Normaliza la selección del operador a Sets/Arrays de IDs enteros positivos.
 */
function normalizarSelecciones(raw = {}, participacion = null, seleccionarTodoPorDefecto = false) {
    const sel = (raw && typeof raw === 'object') ? raw : {};
    const mixIds = Array.isArray(sel.mix_ids)
        ? [...new Set(sel.mix_ids.map(Number).filter(n => Number.isFinite(n) && n > 0))]
        : (seleccionarTodoPorDefecto && participacion
            ? participacion.mixes.map(m => Number(m.mix_id))
            : []);

    const recetaIngIds = Array.isArray(sel.receta_ingredientes_ids)
        ? [...new Set(sel.receta_ingredientes_ids.map(Number).filter(n => Number.isFinite(n) && n > 0))]
        : (seleccionarTodoPorDefecto && participacion
            ? participacion.recetas_bunker.map(r => Number(r.receta_ingrediente_id))
            : []);

    const upIdsDirectas = Array.isArray(sel.up_relacion_ids)
        ? [...new Set(sel.up_relacion_ids.map(Number).filter(n => Number.isFinite(n) && n > 0))]
        : (seleccionarTodoPorDefecto && participacion
            ? (participacion.ups_directas || []).map(u => Number(u.up_relacion_id))
            : []);

    const nodosCatalogoIds = Array.isArray(sel.nodos_catalogo_ids)
        ? [...new Set(sel.nodos_catalogo_ids.map(Number).filter(n => Number.isFinite(n) && n > 0))]
        : [];

    const nodosPropuestasIds = Array.isArray(sel.nodos_propuestas_ids)
        ? [...new Set(sel.nodos_propuestas_ids.map(Number).filter(n => Number.isFinite(n) && n > 0))]
        : [];

    const sincronizarUpCustom = sel.sincronizar_up_custom !== false;

    return {
        mixIds,
        recetaIngIds,
        upIdsDirectas,
        nodosCatalogoIds,
        nodosPropuestasIds,
        sincronizarUpCustom
    };
}

/**
 * Consulta en modo solo lectura todas las fórmulas, recetas y referencias estructurales
 * donde participa `ingredienteId`.
 */
async function obtenerDondeParticipa(db = defaultPool, ingredienteIdRaw) {
    const q = db || defaultPool;
    const ingId = Number(ingredienteIdRaw);
    if (!Number.isFinite(ingId) || ingId <= 0) {
        throw crearErrorHttp(400, 'ID_INVALIDO', 'ID de ingrediente inválido.');
    }

    const [
        ingRes,
        mixesRes,
        recetasRes,
        upRes,
        nodosCatRes,
        nodosPropRes,
        histRes
    ] = await Promise.all([
        q.query(`
            SELECT i.id, i.codigo, i.nombre, i.unidad_medida, i.categoria_id,
                   c.nombre AS categoria_nombre,
                   COALESCE(i.costo_patron, 0)::numeric(14,2) AS costo_patron,
                   COALESCE(i.stock_actual, 0)::numeric(14,4) AS stock_actual,
                   COALESCE(i.es_insumo, false) AS es_insumo,
                   COALESCE(i.rol_ingrediente, 'MATERIA_PRIMA') AS rol_ingrediente,
                   i.articulo_vinculado_numero,
                   COALESCE(i.activo, true) AS activo
            FROM public.ingredientes i
            LEFT JOIN public.categorias_ingredientes c ON c.id = i.categoria_id
            WHERE i.id = $1
            LIMIT 1
        `, [ingId]),
        q.query(`
            SELECT ic.id AS composicion_id,
                   ic.mix_id,
                   m.codigo AS mix_codigo,
                   m.nombre AS mix_nombre,
                   COALESCE(m.costo_patron, 0)::numeric(14,2) AS mix_costo_patron,
                   COALESCE(m.rol_ingrediente, 'FORMULA_INTERNA') AS mix_rol,
                   m.articulo_vinculado_numero AS mix_articulo_vinculado,
                   ic.cantidad::numeric(14,4) AS cantidad,
                   COALESCE(m.unidad_medida, 'Kilo') AS mix_unidad_medida,
                   (SELECT COALESCE(SUM(ic2.cantidad), 0)::numeric(14,4)
                    FROM public.ingrediente_composicion ic2
                    WHERE ic2.mix_id = ic.mix_id) AS total_kg_mix
            FROM public.ingrediente_composicion ic
            JOIN public.ingredientes m ON m.id = ic.mix_id
            WHERE ic.ingrediente_id = $1
            ORDER BY m.nombre ASC
        `, [ingId]),
        q.query(`
            SELECT ri.id AS receta_ingrediente_id,
                   ri.receta_id,
                   r.articulo_numero,
                   r.articulo_sugerido_numero,
                   ba.descripcion_generada,
                   ba.descripcion,
                   ba.familia_id,
                   COALESCE(ba.kilos_unidad, 1)::numeric(14,4) AS kilos_unidad,
                   COALESCE(ba.costo_base, 0)::numeric(14,2) AS costo_base,
                   ri.cantidad::numeric(14,6) AS cantidad,
                   COALESCE(ri.fase_produccion, 'interna') AS fase_produccion,
                   ri.nombre_ingrediente,
                   (SELECT COUNT(*)::int FROM public.receta_ingredientes ri2 WHERE ri2.receta_id = ri.receta_id) AS cant_ings_receta
            FROM public.receta_ingredientes ri
            JOIN public.recetas r ON r.id = ri.receta_id
            LEFT JOIN public.bunker_articulos ba ON UPPER(BTRIM(ba.articulo_id)) = UPPER(BTRIM(r.articulo_numero))
            WHERE ri.ingrediente_id = $1
            ORDER BY r.articulo_numero ASC, ri.id ASC
        `, [ingId]),
        q.query(`
            SELECT aper.id,
                   aper.articulo_produccion_codigo,
                   aper.articulo_kilo_codigo,
                   aper.articulo_premezcla_codigo,
                   aper.ingrediente_espejo_id,
                   aper.linea_negocio,
                   aper.ingredientes_custom,
                   aper.insumos_fase_externa_json,
                   COALESCE(ba_k.descripcion_generada, ba_k.descripcion) AS descripcion_articulo_kilo,
                   COALESCE(ba_up.descripcion_generada, ba_up.descripcion) AS descripcion_articulo_up,
                   ing_esp.nombre AS ingrediente_espejo_nombre
            FROM public.articulos_produccion_externa_relacion aper
            LEFT JOIN public.bunker_articulos ba_k
              ON UPPER(BTRIM(ba_k.articulo_id)) = UPPER(BTRIM(aper.articulo_kilo_codigo))
            LEFT JOIN public.bunker_articulos ba_up
              ON UPPER(BTRIM(ba_up.articulo_id)) = UPPER(BTRIM(aper.articulo_produccion_codigo))
            LEFT JOIN public.ingredientes ing_esp
              ON ing_esp.id = aper.ingrediente_espejo_id
            ORDER BY aper.id ASC
        `),
        q.query(`
            SELECT nac.id, nac.sku_nodo, nac.ingrediente_origen_id, nac.insumo_envase_id,
                   nac.activo, COALESCE(ba.descripcion_generada, nac.nomenclatura_bunker, nac.nombre_publico) AS descripcion_generada
            FROM public.nodos_articulos_catalogo nac
            LEFT JOIN public.bunker_articulos ba ON UPPER(BTRIM(ba.articulo_id)) = UPPER(BTRIM(nac.sku_nodo))
            WHERE nac.ingrediente_origen_id = $1 OR nac.insumo_envase_id = $1
            ORDER BY nac.sku_nodo ASC
        `, [ingId]),
        q.query(`
            SELECT id, estado, ingrediente_sugerido_id, insumo_envase_sugerido_id,
                   COALESCE(nombre_sugerido, codigo_propuesta) AS descripcion_propuesta
            FROM public.nodos_propuestas_fracciones
            WHERE (ingrediente_sugerido_id = $1 OR insumo_envase_sugerido_id = $1)
              AND COALESCE(UPPER(BTRIM(estado)), 'PENDIENTE') IN ('PENDIENTE', 'EN_REVISION')
            ORDER BY id DESC
        `, [ingId]),
        q.query(`
            SELECT id, creado_en, operador, origen_ingrediente_id, origen_nombre,
                   destino_ingrediente_id, destino_nombre, modo_colision,
                   formulas_modificadas_count, motivo, revertido
            FROM public.ingredientes_sustituciones_log
            WHERE to_regclass('public.ingredientes_sustituciones_log') IS NOT NULL
              AND (origen_ingrediente_id = $1 OR destino_ingrediente_id = $1)
            ORDER BY creado_en DESC
            LIMIT 10
        `, [ingId])
    ]);

    if (ingRes.rowCount === 0) {
        throw crearErrorHttp(404, 'INGREDIENTE_NO_ENCONTRADO', `Ingrediente #${ingId} no encontrado.`);
    }

    const ing = ingRes.rows[0];
    const indiceLdn = await costosGrafoService.cargarSnapshotGrafo(q).then(s => s.indiceLdn).catch(() => null);

    // Detectar qué filas UP tienen al ingrediente en ingredientes_custom / insumos_fase_externa_json
    const upSyncPorApSku = new Map();
    const upsDirectas = [];
    const skusRecetasSet = new Set(recetasRes.rows.map(r => normSku(r.articulo_numero)));

    for (const u of upRes.rows) {
        const customArr = parseJsonArray(u.ingredientes_custom);
        const faseExtArr = parseJsonArray(u.insumos_fase_externa_json);
        const hitsCustom = customArr.filter(x => Number(x.ingrediente_id) === ingId);
        const hitsExt = faseExtArr.filter(x => Number(x.ingrediente_id) === ingId);

        if (hitsCustom.length > 0 || hitsExt.length > 0) {
            const upInfo = {
                up_relacion_id: Number(u.id),
                linea_negocio: Number(u.linea_negocio),
                articulo_produccion_codigo: u.articulo_produccion_codigo,
                articulo_kilo_codigo: u.articulo_kilo_codigo,
                descripcion_generada: u.descripcion_articulo_kilo || u.descripcion_articulo_up || u.articulo_kilo_codigo || u.articulo_produccion_codigo,
                descripcion_articulo_up: u.descripcion_articulo_up || u.articulo_produccion_codigo,
                ingrediente_espejo_id: u.ingrediente_espejo_id ? Number(u.ingrediente_espejo_id) : null,
                ingrediente_espejo_nombre: u.ingrediente_espejo_nombre || null,
                nombre_legible: u.ingrediente_espejo_nombre || u.descripcion_articulo_kilo || u.articulo_kilo_codigo || u.articulo_produccion_codigo,
                en_ingredientes_custom: hitsCustom.map(x => ({
                    cantidad: Number(x.cantidad || 0),
                    unidad_medida: x.unidad_medida || 'Kilo',
                    fase_produccion: x.fase_produccion || 'interna'
                })),
                en_insumos_fase_externa: hitsExt.map(x => ({
                    cantidad: Number(x.cantidad || 0),
                    unidad_medida: x.unidad_medida || 'Kilo',
                    fase_produccion: x.fase_produccion || 'externa'
                }))
            };
            if (u.articulo_kilo_codigo && skusRecetasSet.has(normSku(u.articulo_kilo_codigo))) {
                upSyncPorApSku.set(normSku(u.articulo_kilo_codigo), upInfo);
            } else {
                upsDirectas.push(upInfo);
            }
        }
    }

    const mixes = mixesRes.rows.map(m => {
        const cant = Number(m.cantidad || 0);
        const tot = Number(m.total_kg_mix || 0);
        return {
            composicion_id: Number(m.composicion_id),
            mix_id: Number(m.mix_id),
            mix_codigo: m.mix_codigo,
            mix_nombre: m.mix_nombre,
            mix_rol: m.mix_rol,
            mix_costo_patron: Number(m.mix_costo_patron || 0),
            mix_unidad_medida: m.mix_unidad_medida,
            cantidad: cant,
            total_kg_mix: tot,
            porcentaje: tot > 0 ? round2((cant / tot) * 100) : 0
        };
    });

    const recetas_bunker = recetasRes.rows.map(r => {
        const skuK = normSku(r.articulo_numero);
        const ldnInfo = indiceLdn ? clasificarArticuloLdn(indiceLdn, skuK) : null;
        return {
            receta_ingrediente_id: Number(r.receta_ingrediente_id),
            receta_id: Number(r.receta_id),
            articulo_numero: r.articulo_numero,
            articulo_sugerido_numero: r.articulo_sugerido_numero,
            descripcion_generada: r.descripcion_generada || r.descripcion || r.articulo_numero,
            ldn: ldnInfo ? ldnInfo.codigo : 'LDN_2',
            ldn_tag: ldnInfo ? ldnInfo.tag : 'LDN 2',
            es_comercial: ldnInfo ? Boolean(ldnInfo.es_comercial) : true,
            kilos_unidad: Number(r.kilos_unidad || 1),
            costo_base: Number(r.costo_base || 0),
            cantidad: Number(r.cantidad || 0),
            fase_produccion: r.fase_produccion,
            cant_ings_receta: Number(r.cant_ings_receta || 1),
            up_sync: upSyncPorApSku.get(skuK) || null
        };
    });

    return {
        ok: true,
        ingrediente: {
            ...ing,
            id: Number(ing.id),
            costo_patron: Number(ing.costo_patron || 0),
            stock_actual: Number(ing.stock_actual || 0)
        },
        mixes,
        recetas_bunker,
        ups_directas: upsDirectas,
        nodos_catalogo: nodosCatRes.rows.map(n => ({
            ...n,
            id: Number(n.id),
            rol_en_nodo: Number(n.ingrediente_origen_id) === ingId ? 'INGREDIENTE_ORIGEN' : 'ENVASE'
        })),
        nodos_propuestas: nodosPropRes.rows.map(p => ({
            ...p,
            id: Number(p.id),
            rol_en_propuesta: Number(p.ingrediente_sugerido_id) === ingId ? 'INGREDIENTE_SUGERIDO' : 'ENVASE'
        })),
        resumen: {
            total_mixes: mixes.length,
            total_recetas_bunker: recetas_bunker.length,
            total_ups_directas: upsDirectas.length,
            total_nodos_catalogo: nodosCatRes.rowCount || 0,
            total_nodos_propuestas: nodosPropRes.rowCount || 0,
            total_participaciones: mixes.length + recetas_bunker.length + upsDirectas.length
        },
        historial_reciente: histRes.rows
    };
}

/**
 * Verifica que reemplazar por `destinoId` en `mixIds` no genere un ciclo en el grafo de composiciones.
 */
function validarNoCiclosMix(mixesById, mixIds, destinoId) {
    const destNum = Number(destinoId);
    const alcanzaObjetivo = (actualId, objetivoId, visited = new Set()) => {
        if (actualId === objetivoId) return true;
        if (visited.has(actualId)) return false;
        visited.add(actualId);
        const comps = mixesById.get(actualId) || [];
        for (const c of comps) {
            if (alcanzaObjetivo(Number(c.ingrediente_id), objetivoId, visited)) return true;
        }
        return false;
    };

    for (const mixId of mixIds) {
        const mNum = Number(mixId);
        if (destNum === mNum) {
            throw crearErrorHttp(400, 'CICLO_DETECTADO', `No se puede colocar el Mix #${mNum} dentro de su propia fórmula.`);
        }
        if (alcanzaObjetivo(destNum, mNum, new Set())) {
            throw crearErrorHttp(400, 'CICLO_DETECTADO', `Ciclo detectado: el ingrediente destino #${destNum} contiene directa o indirectamente al Mix #${mNum}.`);
        }
    }
}

/**
 * Aplica reemplazo sobre un array de ítems en RAM (compartido para clonación de mixes, recetas y JSONB UP).
 * Detecta colisión cuando `destinoId` ya existe en la colección.
 */
function reemplazarEnColeccionItems(items, origenId, destinoIng, opciones = {}) {
    const modo = String(opciones.modoColision || 'SUMAR').toUpperCase();
    const campoFase = opciones.campoFase || null;
    const faseObjetivo = opciones.faseObjetivo || null;
    const nombreDestino = destinoIng.nombre;

    const list = items.map(it => ({ ...it }));
    const origenMatch = (it) => Number(it.ingrediente_id) === Number(origenId)
        && (!campoFase || !faseObjetivo || String(it[campoFase] || 'interna') === String(faseObjetivo));
    const destinoMatch = (it) => Number(it.ingrediente_id) === Number(destinoIng.id)
        && (!campoFase || !faseObjetivo || String(it[campoFase] || 'interna') === String(faseObjetivo));

    const idxOrigen = list.findIndex(origenMatch);
    if (idxOrigen === -1) {
        return { modified: false, collision: null, items: list };
    }

    const itemOrigen = list[idxOrigen];
    const cantOrigen = Number(itemOrigen.cantidad || 0);
    const idxDestino = list.findIndex(destinoMatch);

    if (idxDestino === -1) {
        list[idxOrigen] = {
            ...itemOrigen,
            ingrediente_id: Number(destinoIng.id),
            nombre_ingrediente: nombreDestino
        };
        return { modified: true, collision: null, items: list };
    }

    const cantDestino = Number(list[idxDestino].cantidad || 0);
    const collisionInfo = {
        cantidad_origen: cantOrigen,
        cantidad_destino_actual: cantDestino,
        cantidad_resultante_sumar: round6(cantDestino + cantOrigen)
    };

    if (modo === 'SUMAR') {
        list[idxDestino] = {
            ...list[idxDestino],
            cantidad: round6(cantDestino + cantOrigen),
            nombre_ingrediente: nombreDestino
        };
        list.splice(idxOrigen, 1);
    } else if (modo === 'CONSERVAR_DESTINO') {
        list.splice(idxOrigen, 1);
    }

    return { modified: true, collision: collisionInfo, items: list };
}

/**
 * Construye una copia en RAM del snapshot del grafo aplicando las sustituciones seleccionadas
 * para previsualización 100% solo lectura, registrando además colisiones y semillas para `simularCascada`.
 */
function construirSnapshotSimuladoEnRam(snapshot, participacion, origenId, destinoIng, selecciones, modoColision) {
    const mixesById = new Map();
    for (const [k, arr] of snapshot.mixesById.entries()) {
        mixesById.set(k, arr.map(x => ({ ...x })));
    }
    const recetaBySku = new Map();
    for (const [k, r] of snapshot.recetaBySku.entries()) {
        recetaBySku.set(k, {
            ...r,
            items: (r.items || []).map(x => ({ ...x }))
        });
    }
    const upList = snapshot.upList.map(u => ({
        ...u,
        ingredientes_custom: parseJsonArray(u.ingredientes_custom),
        insumos_fase_externa_json: parseJsonArray(u.insumos_fase_externa_json)
    }));

    const colisiones = [];
    const mixIdsSet = new Set(selecciones.mixIds.map(Number));
    const recIngIdsSet = new Set(selecciones.recetaIngIds.map(Number));
    const skusRecetaModificados = new Set();
    const upIdsModificadas = new Set(selecciones.upIdsDirectas.map(Number));

    // 1. Mixes en ingrediente_composicion
    for (const mixRow of participacion.mixes) {
        const mixId = Number(mixRow.mix_id);
        if (!mixIdsSet.has(mixId)) continue;
        const itemsActuales = mixesById.get(mixId) || [];
        const totalAntes = itemsActuales.reduce((s, it) => s + Number(it.cantidad || 0), 0);
        const res = reemplazarEnColeccionItems(itemsActuales, origenId, destinoIng, { modoColision });
        mixesById.set(mixId, res.items);
        const totalDespues = res.items.reduce((s, it) => s + Number(it.cantidad || 0), 0);
        if (res.collision) {
            colisiones.push({
                ambito: 'MIX_COMPOSICION',
                mix_id: mixId,
                etiqueta: `[Mix #${mixId}] ${mixRow.mix_nombre}`,
                unidad_medida: mixRow.mix_unidad_medida || 'Kilo',
                total_batch_antes: round6(totalAntes),
                total_batch_despues: round6(totalDespues),
                ...res.collision
            });
        }
    }

    // 2. Recetas Búnker / AP (receta_ingredientes) + sync JSONB UP
    for (const recRow of participacion.recetas_bunker) {
        if (!recIngIdsSet.has(Number(recRow.receta_ingrediente_id))) continue;
        const skuK = normSku(recRow.articulo_numero);
        skusRecetaModificados.add(skuK);

        const recObj = recetaBySku.get(skuK);
        if (recObj) {
            const res = reemplazarEnColeccionItems(recObj.items || [], origenId, destinoIng, { modoColision });
            recObj.items = res.items;
            if (res.collision) {
                colisiones.push({
                    ambito: 'RECETA_BUNKER',
                    receta_id: Number(recRow.receta_id),
                    receta_ingrediente_id: Number(recRow.receta_ingrediente_id),
                    articulo_numero: recRow.articulo_numero,
                    etiqueta: `[${recRow.articulo_numero}] ${recRow.descripcion_generada}`,
                    unidad_medida: destinoIng.unidad_medida || 'Kilo',
                    ...res.collision
                });
            }
        }

        if (selecciones.sincronizarUpCustom && recRow.up_sync) {
            upIdsModificadas.add(Number(recRow.up_sync.up_relacion_id));
        }
    }

    // 3. Sincronización de UPs en upList (ingredientes_custom / insumos_fase_externa_json)
    for (const up of upList) {
        if (!upIdsModificadas.has(Number(up.id))) continue;
        if (up.ingredientes_custom.length > 0) {
            const rC = reemplazarEnColeccionItems(up.ingredientes_custom, origenId, destinoIng, { modoColision });
            up.ingredientes_custom = rC.items;
        }
        if (up.insumos_fase_externa_json.length > 0) {
            const rE = reemplazarEnColeccionItems(up.insumos_fase_externa_json, origenId, destinoIng, { modoColision });
            up.insumos_fase_externa_json = rE.items;
        }
        if (up.ap_key) skusRecetaModificados.add(up.ap_key);
    }

    // Reconstruir índice LDN coherente con el snapshot clonado
    const composicionMixFlat = [];
    for (const [mixId, items] of mixesById.entries()) {
        for (const it of items) {
            composicionMixFlat.push({ mix_id: mixId, ingrediente_id: it.ingrediente_id });
        }
    }
    const indiceLdn = construirIndiceClasificacionLdn({
        articulos: Array.from(snapshot.artBySku.values()),
        recetas: Array.from(recetaBySku.values()),
        ingredientes: Array.from(snapshot.ingById.values()),
        composicionMix: composicionMixFlat,
        upRelaciones: upList,
        comboSkus: Array.from(snapshot.comboCompsPorSku.keys())
    });

    const clonedSnapshot = {
        ...snapshot,
        mixesById,
        recetaBySku,
        upList,
        indiceLdn
    };

    return {
        clonedSnapshot,
        colisiones,
        disparador: {
            tipo: 'SUSTITUCION_RECETAS',
            mix_ids: Array.from(mixIdsSet),
            skus_receta: Array.from(skusRecetaModificados),
            up_ids: Array.from(upIdsModificadas),
            ing_ids_semilla: []
        }
    };
}

/**
 * Carga el ingrediente destino validando existencia y compatibilidad básica.
 */
async function cargarIngredienteDestino(q, origen, destinoIdRaw) {
    const destId = Number(destinoIdRaw);
    if (!Number.isFinite(destId) || destId <= 0) {
        throw crearErrorHttp(400, 'DESTINO_INVALIDO', 'Ingrediente destino inválido.');
    }
    if (destId === Number(origen.id)) {
        throw crearErrorHttp(400, 'MISMO_INGREDIENTE', 'El ingrediente origen y destino no pueden ser el mismo.');
    }
    const res = await q.query(`
        SELECT id, codigo, nombre, unidad_medida,
               COALESCE(costo_patron, 0)::numeric(14,2) AS costo_patron,
               COALESCE(stock_actual, 0)::numeric(14,4) AS stock_actual,
               COALESCE(es_insumo, false) AS es_insumo,
               COALESCE(rol_ingrediente, 'MATERIA_PRIMA') AS rol_ingrediente,
               articulo_vinculado_numero,
               COALESCE(activo, true) AS activo
        FROM public.ingredientes
        WHERE id = $1
        LIMIT 1
    `, [destId]);
    if (res.rowCount === 0) {
        throw crearErrorHttp(404, 'DESTINO_NO_ENCONTRADO', `Ingrediente destino #${destId} no encontrado.`);
    }
    const row = res.rows[0];
    return {
        ...row,
        id: Number(row.id),
        costo_patron: Number(row.costo_patron || 0),
        stock_actual: Number(row.stock_actual || 0)
    };
}

function construirAdvertenciasUnidad(origen, destino) {
    const uO = String(origen.unidad_medida || 'Kilo').trim();
    const uD = String(destino.unidad_medida || 'Kilo').trim();
    const advs = [];
    if (uO.toLowerCase() !== uD.toLowerCase()) {
        advs.push({
            codigo: 'UNIDAD_DIFERENTE',
            mensaje: `Diferencia de unidad de medida: origen en "${uO}" y destino en "${uD}". Verificá cantidades y costo unitario antes de confirmar.`
        });
    }
    return advs;
}

/**
 * Previsualización 100% solo lectura de la sustitución sobre recetas seleccionadas y su impacto en cascada.
 */
async function previsualizarSustitucion(db = defaultPool, payload = {}) {
    const q = db || defaultPool;
    const participacion = await obtenerDondeParticipa(q, payload.origen_ingrediente_id);
    const origen = participacion.ingrediente;
    const destino = await cargarIngredienteDestino(q, origen, payload.destino_ingrediente_id);
    const selecciones = normalizarSelecciones(payload.selecciones, participacion, true);
    const modoColision = String(payload.modo_colision || 'SUMAR').toUpperCase();

    if (
        selecciones.mixIds.length === 0 &&
        selecciones.recetaIngIds.length === 0 &&
        selecciones.upIdsDirectas.length === 0 &&
        selecciones.nodosCatalogoIds.length === 0 &&
        selecciones.nodosPropuestasIds.length === 0
    ) {
        throw crearErrorHttp(400, 'SIN_SELECCIONES', 'Debés seleccionar al menos un Mix o receta donde sustituir.');
    }

    const snapshot = await costosGrafoService.cargarSnapshotGrafo(q);
    validarNoCiclosMix(snapshot.mixesById, selecciones.mixIds, destino.id);

    const { clonedSnapshot, colisiones, disparador } = construirSnapshotSimuladoEnRam(
        snapshot,
        participacion,
        origen.id,
        destino,
        selecciones,
        modoColision
    );

    const sim = await costosGrafoService.simularCascada(
        q,
        disparador,
        { snapshotOverride: clonedSnapshot, soloListasActivas: false }
    );

    const cambiosIng = (sim.cambios?.ingredientes || []).map(c => ({
        ...c,
        es_mix: clonedSnapshot.mixesById.has(Number(c.ingrediente_id))
    }));
    const cambiosArts = sim.cambios?.articulos || [];
    const skusComerciales = [...new Set(
        cambiosArts
            .filter(a => {
                const c = clasificarArticuloLdn(clonedSnapshot.indiceLdn, a.articulo_id);
                return c.es_comercial;
            })
            .map(a => a.articulo_id)
    )];
    const listasB2B = sim.cambios?.listas_b2b || [];
    const listasActivasCount = listasB2B.filter(l => l.disponible === true).length;

    return {
        ok: true,
        solo_lectura: true,
        origen,
        destino,
        delta_costo_kg: round2(destino.costo_patron - origen.costo_patron),
        selecciones: {
            mix_ids: selecciones.mixIds,
            receta_ingredientes_ids: selecciones.recetaIngIds,
            up_relacion_ids: disparador.up_ids,
            nodos_catalogo_ids: selecciones.nodosCatalogoIds,
            nodos_propuestas_ids: selecciones.nodosPropuestasIds
        },
        modo_colision: modoColision,
        colisiones,
        advertencias: construirAdvertenciasUnidad(origen, destino),
        cambios_tecnicos: {
            ingredientes: cambiosIng,
            articulos_puente_internos: cambiosArts.filter(a => !clasificarArticuloLdn(clonedSnapshot.indiceLdn, a.articulo_id).es_comercial)
        },
        impacto_comercial_solo_lectura: {
            articulos_bunker: cambiosArts,
            skus_afectados: skusComerciales,
            articulos_comerciales_count: skusComerciales.length,
            articulos_totales_count: cambiosArts.length,
            listas_b2b_activas_count: listasActivasCount,
            listas_b2b_totales_count: listasB2B.length,
            catalogo_nodos_count: (sim.cambios?.catalogo_nodos || []).length,
            ofertas_nodos_count: (sim.cambios?.ofertas_nodos || []).length,
            alertas_costo_cero: sim.alertas_costo_cero || []
        }
    };
}

/**
 * Ejecuta atómicamente la sustitución aprobada sobre recetas seleccionadas,
 * recalcula los costos técnicos internos (Mixes + puentes espejo + APs no comerciales),
 * registra el log en `public.ingredientes_sustituciones_log` y jamás modifica precios de venta ni historial de stock.
 */
async function aplicarSustitucion(db = defaultPool, payload = {}, opts = {}) {
    const externalClient = opts.client || null;
    const q = externalClient || db || defaultPool;
    const ownsTx = !externalClient;
    const client = externalClient || await q.connect();

    try {
        if (ownsTx) await client.query('BEGIN');

        const participacion = await obtenerDondeParticipa(client, payload.origen_ingrediente_id);
        const origen = participacion.ingrediente;
        const destino = await cargarIngredienteDestino(client, origen, payload.destino_ingrediente_id);
        const selecciones = normalizarSelecciones(payload.selecciones, participacion, false);
        const modoColisionRaw = payload.modo_colision ? String(payload.modo_colision).trim().toUpperCase() : null;

        if (
            selecciones.mixIds.length === 0 &&
            selecciones.recetaIngIds.length === 0 &&
            selecciones.upIdsDirectas.length === 0 &&
            selecciones.nodosCatalogoIds.length === 0 &&
            selecciones.nodosPropuestasIds.length === 0
        ) {
            throw crearErrorHttp(400, 'SIN_SELECCIONES', 'Debés seleccionar al menos una fórmula o receta para aplicar el reemplazo.');
        }

        const snapAntes = await costosGrafoService.cargarSnapshotGrafo(client);
        validarNoCiclosMix(snapAntes.mixesById, selecciones.mixIds, destino.id);

        // Verificar colisiones antes de mutar: si existe colisión y modo_colision no fue explicitado, rechazar con 409
        const { colisiones, disparador } = construirSnapshotSimuladoEnRam(
            snapAntes,
            participacion,
            origen.id,
            destino,
            selecciones,
            modoColisionRaw || 'SUMAR'
        );
        if (colisiones.length > 0 && modoColisionRaw !== 'SUMAR' && modoColisionRaw !== 'CONSERVAR_DESTINO') {
            throw crearErrorHttp(
                409,
                'COLISION_REQUERIDA',
                `El ingrediente destino #${destino.id} ya existe en ${colisiones.length} receta(s). Elegí 'SUMAR' o 'CONSERVAR_DESTINO'.`,
                { colisiones }
            );
        }
        const modoColision = modoColisionRaw === 'CONSERVAR_DESTINO' ? 'CONSERVAR_DESTINO' : 'SUMAR';

        const detalleLog = {
            mixes: [],
            recetas_bunker: [],
            ups_jsonb: [],
            nodos_catalogo: [],
            nodos_propuestas: []
        };

        // 1. Actualizar public.ingrediente_composicion
        for (const mixRow of participacion.mixes) {
            const mixId = Number(mixRow.mix_id);
            if (!selecciones.mixIds.includes(mixId)) continue;

            const destRow = await client.query(
                `SELECT id, cantidad FROM public.ingrediente_composicion WHERE mix_id = $1 AND ingrediente_id = $2 LIMIT 1`,
                [mixId, destino.id]
            );
            const origRow = await client.query(
                `SELECT id, cantidad FROM public.ingrediente_composicion WHERE mix_id = $1 AND ingrediente_id = $2 LIMIT 1`,
                [mixId, origen.id]
            );
            if (origRow.rowCount === 0) continue;

            const cantOrig = Number(origRow.rows[0].cantidad || 0);
            let cantDestAntes = 0;
            let accionColision = 'REEMPLAZO_DIRECTO';

            if (destRow.rowCount > 0) {
                cantDestAntes = Number(destRow.rows[0].cantidad || 0);
                if (modoColision === 'SUMAR') {
                    const cantNueva = round6(cantDestAntes + cantOrig);
                    await client.query(
                        `UPDATE public.ingrediente_composicion SET cantidad = $1 WHERE id = $2`,
                        [cantNueva, destRow.rows[0].id]
                    );
                    await client.query(`DELETE FROM public.ingrediente_composicion WHERE id = $1`, [origRow.rows[0].id]);
                    accionColision = 'COLISION_SUMAR';
                } else {
                    await client.query(`DELETE FROM public.ingrediente_composicion WHERE id = $1`, [origRow.rows[0].id]);
                    accionColision = 'COLISION_CONSERVAR_DESTINO';
                }
            } else {
                await client.query(
                    `UPDATE public.ingrediente_composicion SET ingrediente_id = $1 WHERE id = $2`,
                    [destino.id, origRow.rows[0].id]
                );
            }

            detalleLog.mixes.push({
                mix_id: mixId,
                mix_nombre: mixRow.mix_nombre,
                cantidad_origen: cantOrig,
                cantidad_destino_antes: cantDestAntes,
                accion: accionColision
            });
        }

        // 2. Actualizar public.receta_ingredientes (+ articulo_sugerido_numero si mono LDN 2)
        const skusModificados = new Set();
        const upIdsSync = new Set(selecciones.upIdsDirectas.map(Number));

        for (const recRow of participacion.recetas_bunker) {
            const riId = Number(recRow.receta_ingrediente_id);
            if (!selecciones.recetaIngIds.includes(riId)) continue;

            const riRes = await client.query(
                `SELECT id, receta_id, ingrediente_id, cantidad, COALESCE(fase_produccion, 'interna') AS fase_produccion
                 FROM public.receta_ingredientes WHERE id = $1 LIMIT 1`,
                [riId]
            );
            if (riRes.rowCount === 0 || Number(riRes.rows[0].ingrediente_id) !== origen.id) continue;

            const curRi = riRes.rows[0];
            const cantOrig = Number(curRi.cantidad || 0);
            const destRiRes = await client.query(
                `SELECT id, cantidad FROM public.receta_ingredientes
                 WHERE receta_id = $1 AND ingrediente_id = $2 AND COALESCE(fase_produccion, 'interna') = $3
                 LIMIT 1`,
                [curRi.receta_id, destino.id, curRi.fase_produccion]
            );

            let cantDestAntes = 0;
            let accion = 'REEMPLAZO_DIRECTO';
            if (destRiRes.rowCount > 0) {
                cantDestAntes = Number(destRiRes.rows[0].cantidad || 0);
                if (modoColision === 'SUMAR') {
                    await client.query(
                        `UPDATE public.receta_ingredientes SET cantidad = $1, nombre_ingrediente = $2 WHERE id = $3`,
                        [round6(cantDestAntes + cantOrig), destino.nombre, destRiRes.rows[0].id]
                    );
                    await client.query(`DELETE FROM public.receta_ingredientes WHERE id = $1`, [riId]);
                    accion = 'COLISION_SUMAR';
                } else {
                    await client.query(`DELETE FROM public.receta_ingredientes WHERE id = $1`, [riId]);
                    accion = 'COLISION_CONSERVAR_DESTINO';
                }
            } else {
                await client.query(
                    `UPDATE public.receta_ingredientes SET ingrediente_id = $1, nombre_ingrediente = $2 WHERE id = $3`,
                    [destino.id, destino.nombre, riId]
                );
            }

            // Consistencia determinista para recetas mono-ingrediente LDN 2
            if (
                recRow.articulo_sugerido_numero &&
                origen.articulo_vinculado_numero &&
                normSku(recRow.articulo_sugerido_numero) === normSku(origen.articulo_vinculado_numero) &&
                destino.articulo_vinculado_numero
            ) {
                await client.query(
                    `UPDATE public.recetas SET articulo_sugerido_numero = $1 WHERE id = $2`,
                    [destino.articulo_vinculado_numero, curRi.receta_id]
                );
            }

            skusModificados.add(normSku(recRow.articulo_numero));
            if (selecciones.sincronizarUpCustom && recRow.up_sync) {
                upIdsSync.add(Number(recRow.up_sync.up_relacion_id));
            }

            detalleLog.recetas_bunker.push({
                receta_ingrediente_id: riId,
                receta_id: Number(curRi.receta_id),
                articulo_numero: recRow.articulo_numero,
                fase_produccion: curRi.fase_produccion,
                cantidad_origen: cantOrig,
                cantidad_destino_antes: cantDestAntes,
                accion
            });
        }

        // 3. Sincronizar JSONB en public.articulos_produccion_externa_relacion (LDN 5/6)
        if (upIdsSync.size > 0) {
            const upRows = await client.query(
                `SELECT id, articulo_kilo_codigo, ingredientes_custom, insumos_fase_externa_json
                 FROM public.articulos_produccion_externa_relacion
                 WHERE id = ANY($1::int[])`,
                [Array.from(upIdsSync)]
            );
            for (const u of upRows.rows) {
                const origCustom = parseJsonArray(u.ingredientes_custom);
                const origExt = parseJsonArray(u.insumos_fase_externa_json);
                const rC = reemplazarEnColeccionItems(origCustom, origen.id, destino, { modoColision });
                const rE = reemplazarEnColeccionItems(origExt, origen.id, destino, { modoColision });

                if (rC.modified || rE.modified) {
                    await client.query(
                        `UPDATE public.articulos_produccion_externa_relacion
                         SET ingredientes_custom = $1::jsonb,
                             insumos_fase_externa_json = $2::jsonb
                         WHERE id = $3`,
                        [JSON.stringify(rC.items), JSON.stringify(rE.items), u.id]
                    );
                    if (u.articulo_kilo_codigo) skusModificados.add(normSku(u.articulo_kilo_codigo));
                    detalleLog.ups_jsonb.push({
                        up_relacion_id: Number(u.id),
                        articulo_kilo_codigo: u.articulo_kilo_codigo,
                        custom_actualizado: rC.modified,
                        fase_externa_actualizado: rE.modified,
                        ingredientes_custom_antes: origCustom
                    });
                }
            }
        }

        // 4. Catálogo Nodos y Propuestas (solo si fue tildado explícitamente; nunca precios)
        if (selecciones.nodosCatalogoIds.length > 0) {
            const nacRows = await client.query(
                `SELECT id, sku_nodo, ingrediente_origen_id, insumo_envase_id
                 FROM public.nodos_articulos_catalogo
                 WHERE id = ANY($1::int[])`,
                [selecciones.nodosCatalogoIds]
            );
            for (const n of nacRows.rows) {
                const updIng = Number(n.ingrediente_origen_id) === origen.id ? destino.id : n.ingrediente_origen_id;
                const updEnv = Number(n.insumo_envase_id) === origen.id ? destino.id : n.insumo_envase_id;
                if (updIng !== n.ingrediente_origen_id || updEnv !== n.insumo_envase_id) {
                    await client.query(
                        `UPDATE public.nodos_articulos_catalogo
                         SET ingrediente_origen_id = $1, insumo_envase_id = $2
                         WHERE id = $3`,
                        [updIng, updEnv, n.id]
                    );
                    detalleLog.nodos_catalogo.push({
                        id: Number(n.id),
                        sku_nodo: n.sku_nodo,
                        ingrediente_origen_antes: n.ingrediente_origen_id,
                        insumo_envase_antes: n.insumo_envase_id
                    });
                }
            }
        }
        if (selecciones.nodosPropuestasIds.length > 0) {
            const npfRows = await client.query(
                `SELECT id, ingrediente_sugerido_id, insumo_envase_sugerido_id
                 FROM public.nodos_propuestas_fracciones
                 WHERE id = ANY($1::int[])`,
                [selecciones.nodosPropuestasIds]
            );
            for (const p of npfRows.rows) {
                const updIng = Number(p.ingrediente_sugerido_id) === origen.id ? destino.id : p.ingrediente_sugerido_id;
                const updEnv = Number(p.insumo_envase_sugerido_id) === origen.id ? destino.id : p.insumo_envase_sugerido_id;
                if (updIng !== p.ingrediente_sugerido_id || updEnv !== p.insumo_envase_sugerido_id) {
                    await client.query(
                        `UPDATE public.nodos_propuestas_fracciones
                         SET ingrediente_sugerido_id = $1, insumo_envase_sugerido_id = $2
                         WHERE id = $3`,
                        [updIng, updEnv, p.id]
                    );
                    detalleLog.nodos_propuestas.push({
                        id: Number(p.id),
                        ingrediente_sugerido_antes: p.ingrediente_sugerido_id,
                        insumo_envase_sugerido_antes: p.insumo_envase_sugerido_id
                    });
                }
            }
        }

        // 5. Ejecutar simulación del Grafo sobre las fórmulas ya actualizadas en la transacción
        // (cuando ingredientes.costo_patron / bunker_articulos.costo_base aún mantienen su valor anterior -> antes -> después exacto)
        const simPost = await costosGrafoService.simularCascada(client, {
            tipo: 'SUSTITUCION_RECETAS',
            mix_ids: selecciones.mixIds,
            skus_receta: Array.from(skusModificados),
            up_ids: Array.from(upIdsSync),
            ing_ids_semilla: []
        }, { soloListasActivas: false });

        const snapDespues = await costosGrafoService.cargarSnapshotGrafo(client);
        const mixIdsSet = new Set(selecciones.mixIds.map(Number));
        const mixesActualizados = [];
        const apsInternosActualizados = [];

        // Actualizar únicamente costos técnicos internos (Mixes modificados + Puentes PUENTE_ELABORADO)
        for (const cIng of (simPost.cambios?.ingredientes || [])) {
            const ingIdNum = Number(cIng.ingrediente_id);
            const rol = String(cIng.rol_ingrediente || '').toUpperCase();
            if ((mixIdsSet.has(ingIdNum) || rol === 'PUENTE_ELABORADO') && Number(cIng.costo_nuevo) > 0) {
                await client.query(
                    `UPDATE public.ingredientes SET costo_patron = $1 WHERE id = $2`,
                    [round2(cIng.costo_nuevo), ingIdNum]
                );
                mixesActualizados.push(cIng);
            }
        }

        // Actualizar únicamente costo_base técnico de artículos puente internos (es_comercial === false), NUNCA artículos comerciales
        for (const cArt of (simPost.cambios?.articulos || [])) {
            const cls = clasificarArticuloLdn(snapDespues.indiceLdn, cArt.articulo_id);
            if (!cls.es_comercial && Number(cArt.costo_base_nuevo) > 0) {
                await client.query(
                    `UPDATE public.bunker_articulos SET costo_base = $1 WHERE UPPER(BTRIM(articulo_id)) = UPPER(BTRIM($2))`,
                    [round2(cArt.costo_base_nuevo), cArt.articulo_id]
                );
                apsInternosActualizados.push(cArt);
            }
        }

        const skusRecetasContadas = new Set(detalleLog.recetas_bunker.map(rb => normSku(rb.articulo_numero)));
        const upsDirectasCount = detalleLog.ups_jsonb.filter(
            u => !u.articulo_kilo_codigo || !skusRecetasContadas.has(normSku(u.articulo_kilo_codigo))
        ).length;
        const formulasCount =
            detalleLog.mixes.length +
            detalleLog.recetas_bunker.length +
            upsDirectasCount +
            detalleLog.nodos_catalogo.length +
            detalleLog.nodos_propuestas.length;

        const costosAntesDespues = [...mixesActualizados, ...apsInternosActualizados];

        // 6. Registrar auditoría en public.ingredientes_sustituciones_log
        let logId = null;
        const chkLog = await client.query(`
            SELECT 1 FROM information_schema.tables
            WHERE table_schema = 'public' AND table_name = 'ingredientes_sustituciones_log' LIMIT 1
        `);
        if (chkLog.rowCount > 0) {
            const insLog = await client.query(`
                INSERT INTO public.ingredientes_sustituciones_log (
                    operador, origen_ingrediente_id, origen_nombre,
                    destino_ingrediente_id, destino_nombre,
                    modo_colision, motivo, formulas_modificadas_count,
                    detalle_json, costos_antes_despues_json
                ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10::jsonb)
                RETURNING id
            `, [
                opts.operador || payload.operador || 'Operador LAMDA',
                origen.id,
                origen.nombre,
                destino.id,
                destino.nombre,
                modoColision,
                payload.motivo || null,
                formulasCount,
                JSON.stringify(detalleLog),
                JSON.stringify(costosAntesDespues)
            ]);
            logId = insLog.rows[0]?.id ? Number(insLog.rows[0].id) : null;
        }

        if (ownsTx) await client.query('COMMIT');

        const skusComercialesAfectados = [...new Set(
            (simPost.cambios?.articulos || [])
                .filter(a => clasificarArticuloLdn(snapDespues.indiceLdn, a.articulo_id).es_comercial)
                .map(a => a.articulo_id)
        )];

        const ldnsSet = new Set();
        for (const m of detalleLog.mixes) {
            ldnsSet.add(3);
        }
        for (const r of detalleLog.recetas_bunker) {
            const cls = clasificarArticuloLdn(snapDespues.indiceLdn, r.articulo_numero);
            if (cls && Number(cls.ldn) > 0) ldnsSet.add(Number(cls.ldn));
        }
        for (const u of detalleLog.ups_jsonb) {
            const upMeta = (snapDespues.upList || []).find(x => Number(x.id) === Number(u.up_relacion_id));
            if (upMeta && Number(upMeta.linea_negocio) > 0) ldnsSet.add(Number(upMeta.linea_negocio));
        }
        if (detalleLog.nodos_catalogo.length > 0 || detalleLog.nodos_propuestas.length > 0) {
            ldnsSet.add(7);
        }
        const prioridadLdn = [3, 4, 5, 6, 2, 7];
        const ldnPrincipal = prioridadLdn.find(n => ldnsSet.has(n)) || null;
        const catNodosImpact = simPost.cambios?.catalogo_nodos || [];
        const ofeNodosImpact = simPost.cambios?.ofertas_nodos || [];
        const skusNodosImpact = [...new Set([
            ...catNodosImpact.map(c => c.sku_nodo),
            ...ofeNodosImpact.map(o => o.sku_nodo)
        ].filter(Boolean))];

        return {
            ok: true,
            log_id: logId,
            origen: { id: origen.id, nombre: origen.nombre, costo_patron: origen.costo_patron },
            destino: { id: destino.id, nombre: destino.nombre, costo_patron: destino.costo_patron },
            modo_colision: modoColision,
            formulas_modificadas_count: formulasCount,
            detalle: detalleLog,
            costos_actualizados: {
                mixes: mixesActualizados,
                aps_internos: apsInternosActualizados
            },
            skus_comerciales_afectados: skusComercialesAfectados,
            circuitos_pizarra: {
                ldn_principal: ldnPrincipal,
                ldns_afectadas: Array.from(ldnsSet).sort((a, b) => a - b),
                mix_ids: detalleLog.mixes.map(m => Number(m.mix_id)),
                mixes: detalleLog.mixes.map(m => ({ mix_id: Number(m.mix_id), mix_nombre: m.mix_nombre })),
                nodos_impactados: {
                    base_count: catNodosImpact.length,
                    ofertas_count: ofeNodosImpact.length,
                    skus: skusNodosImpact
                }
            },
            resumen_cascada: simPost.resumen
        };
    } catch (err) {
        if (ownsTx) {
            try { await client.query('ROLLBACK'); } catch (_) {}
        }
        throw err;
    } finally {
        if (ownsTx) client.release();
    }
}

async function listarHistorialSustituciones(db = defaultPool, limitRaw = 50) {
    const q = db || defaultPool;
    const lim = Math.min(Math.max(Number(limitRaw) || 50, 1), 200);
    const res = await q.query(`
        SELECT id, creado_en, operador, origen_ingrediente_id, origen_nombre,
               destino_ingrediente_id, destino_nombre, modo_colision, motivo,
               formulas_modificadas_count, detalle_json, costos_antes_despues_json,
               revertido, revertido_en
        FROM public.ingredientes_sustituciones_log
        ORDER BY creado_en DESC
        LIMIT $1
    `, [lim]);
    return res.rows;
}

module.exports = {
    obtenerDondeParticipa,
    validarNoCiclosMix,
    previsualizarSustitucion,
    aplicarSustitucion,
    listarHistorialSustituciones
};
