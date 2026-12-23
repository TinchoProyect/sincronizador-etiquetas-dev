'use strict';

/**
 * Servicio Atómico de Ajuste en Caliente y Overrides Puntuales para Carros Internos
 * ---------------------------------------------------------------------------------
 * Permite corregir insumos/recetas desde un carro interno tanto en `en_preparacion`
 * como en `preparado` (en caliente, sin revertir todo el carro ni frenar el cronómetro),
 * distinguiendo explícitamente entre:
 *   - 'RECETA_MAESTRA': corrige `receta_ingredientes`, recalcula `costo_base` técnico
 *     (jamás modifica precios comerciales) y elimina eventual override previo en el carro.
 *   - 'SOLO_ESTE_CARRO': guarda un override puntual en `carros_articulos_receta_overrides`
 *     sin tocar `recetas`, `receta_ingredientes` ni `bunker_articulos.costo_base`.
 *
 * Cuando el carro está en estado `preparado`, reconcilia por delta exacto las filas
 * `'Preparación de carro #<id>'` en `public.ingredientes_movimientos` (aprovechando el
 * trigger nativo `actualizar_stock_ingrediente` en INSERT / UPDATE / DELETE) y deja
 * trazabilidad inmutable en `public.carros_cambios_consumo_log`.
 */

const defaultPool = require('../config/database');
const { consolidarIngredientes } = require('../utils/ingredientes/consolidarIngredientes');
const {
    validarGuardrailRecetaCoherencia,
    recalcularCostoTecnicoTrasReceta,
    buscarIngredientePorNombre
} = require('../controllers/recetas');
const { asegurarEsquemaAjustesEnCalienteCarros } = require('../migrations/asegurarEsquemaAjustesEnCalienteCarros');
const { sincronizarManifestIngredientesB2B } = require('./desgloseIngredientesComercialService');

const normSku = (s) => String(s || '').trim().toUpperCase();
const round2 = (n) => Number((Number(n || 0)).toFixed(2));
const round4 = (n) => Number((Number(n || 0)).toFixed(4));
const ALCANCES_VALIDOS = new Set(['RECETA_MAESTRA', 'SOLO_ESTE_CARRO']);

function crearErrorHttp(statusCode, code, message, extra = {}) {
    const err = new Error(message);
    err.statusCode = statusCode;
    err.code = code;
    Object.assign(err, extra);
    return err;
}

async function tablaExiste(db, tableName) {
    const res = await db.query(`SELECT to_regclass($1) IS NOT NULL AS existe`, [`public.${tableName}`]);
    return Boolean(res.rows[0]?.existe);
}

/**
 * Devuelve un Map<SKU_NORM, overrideRow> con los overrides puntuales del carro.
 * Defensivo: si la tabla aún no existe, retorna un Map vacío sin fallar.
 */
async function obtenerOverridesCarroMap(db, carroId) {
    const map = new Map();
    const cId = parseInt(carroId, 10);
    if (!Number.isInteger(cId) || cId <= 0) return map;

    try {
        if (!(await tablaExiste(db, 'carros_articulos_receta_overrides'))) {
            return map;
        }
        const res = await db.query(
            `SELECT id, carro_id, articulo_numero, ingredientes_json, motivo, usuario_id, creado_en, actualizado_en
             FROM public.carros_articulos_receta_overrides
             WHERE carro_id = $1`,
            [cId]
        );
        for (const row of res.rows) {
            const lista = Array.isArray(row.ingredientes_json)
                ? row.ingredientes_json
                : (typeof row.ingredientes_json === 'string' ? JSON.parse(row.ingredientes_json || '[]') : []);
            map.set(normSku(row.articulo_numero), {
                ...row,
                ingredientes_json: lista
            });
        }
    } catch (err) {
        console.warn(`⚠️ [OVERRIDES-CARRO] Aviso leyendo overrides de carro #${cId}:`, err.message);
    }
    return map;
}

async function esIngredienteMix(db, ingredienteId) {
    const idNum = Number(ingredienteId);
    if (!Number.isInteger(idNum) || idNum <= 0) return false;
    const res = await db.query(
        `SELECT EXISTS (SELECT 1 FROM public.ingrediente_composicion WHERE mix_id = $1) AS es_mix`,
        [idNum]
    );
    return Boolean(res.rows[0]?.es_mix);
}

/**
 * Expansión recursiva de un ingrediente/mix usando la conexión provista (`db` o `client`)
 * para garantizar consistencia transaccional y evitar conexiones extra al pool.
 */
async function expandirIngredienteConDb(db, ingredienteId, cantidadBase = 1, procesados = new Set(), origenMixId = null) {
    const idNum = Number(ingredienteId);
    if (!Number.isInteger(idNum) || idNum <= 0) return [];
    if (procesados.has(idNum)) return [];

    const nextProcesados = new Set(procesados);
    nextProcesados.add(idNum);

    const compRes = await db.query(
        `SELECT ic.ingrediente_id,
                ic.cantidad,
                i.nombre,
                i.unidad_medida,
                COALESCE(i.es_insumo, false) AS es_insumo,
                m.receta_base_kg
         FROM public.ingrediente_composicion ic
         JOIN public.ingredientes i ON i.id = ic.ingrediente_id
         JOIN public.ingredientes m ON m.id = ic.mix_id
         WHERE ic.mix_id = $1
         ORDER BY ic.id ASC`,
        [idNum]
    );

    if (compRes.rows.length === 0) {
        const metaRes = await db.query(
            `SELECT id, nombre, unidad_medida, COALESCE(es_insumo, false) AS es_insumo
             FROM public.ingredientes
             WHERE id = $1`,
            [idNum]
        );
        if (metaRes.rows.length === 0) return [];
        const row = metaRes.rows[0];
        return [{
            id: Number(row.id),
            nombre: row.nombre,
            unidad_medida: row.unidad_medida || (row.es_insumo ? 'Unidades' : 'Kilo'),
            cantidad: Number(cantidadBase),
            es_primario: true,
            es_insumo: Boolean(row.es_insumo),
            origen_mix_id: origenMixId
        }];
    }

    const recetaBaseKgRaw = parseFloat(compRes.rows[0]?.receta_base_kg);
    const sumaComposicionKg = compRes.rows.reduce((acc, r) => acc + (parseFloat(r.cantidad) || 0), 0);
    const baseKg = (Number.isFinite(recetaBaseKgRaw) && recetaBaseKgRaw > 0)
        ? recetaBaseKgRaw
        : (sumaComposicionKg > 0 ? sumaComposicionKg : 1);
    const factor = Number((Number(cantidadBase) / baseKg).toPrecision(10));

    let expandidos = [];
    for (const comp of compRes.rows) {
        const cantHijo = Number((parseFloat(comp.cantidad || 0) * factor).toPrecision(10));
        if (!(cantHijo > 0)) continue;
        const sub = await expandirIngredienteConDb(
            db,
            comp.ingrediente_id,
            cantHijo,
            nextProcesados,
            origenMixId || idNum
        );
        expandidos = expandidos.concat(sub);
    }
    return expandidos;
}

/**
 * Normaliza y valida la lista de ingredientes enviada desde el modal.
 */
async function normalizarIngredientesEntrada(db, ingredientesRaw) {
    if (!Array.isArray(ingredientesRaw) || ingredientesRaw.length === 0) {
        throw crearErrorHttp(400, 'INGREDIENTES_REQUERIDOS', 'Debe incluir al menos un ingrediente o insumo válido.');
    }

    const idsPre = [];
    const resueltos = [];
    for (const raw of ingredientesRaw) {
        const cantidad = parseFloat(raw?.cantidad);
        const nombreRaw = String(raw?.nombre_ingrediente || raw?.nombre || '').trim();
        const unidadRaw = String(raw?.unidad_medida || '').trim();

        if (!Number.isFinite(cantidad) || cantidad <= 0) {
            throw crearErrorHttp(400, 'CANTIDAD_INVALIDA', `Cantidad inválida para "${nombreRaw || 'ingrediente'}". Debe ser mayor a 0.`);
        }

        let ingId = Number(raw?.ingrediente_id);
        if (!Number.isInteger(ingId) || ingId <= 0) {
            if (!nombreRaw) {
                throw crearErrorHttp(400, 'INGREDIENTE_INVALIDO', 'Cada fila debe tener un ingrediente válido.');
            }
            const foundId = await buscarIngredientePorNombre(nombreRaw, db);
            if (!foundId) {
                throw crearErrorHttp(400, 'INGREDIENTE_NO_ENCONTRADO', `No se encontró el ingrediente "${nombreRaw}" en el padrón.`);
            }
            ingId = Number(foundId);
        }

        idsPre.push(ingId);
        resueltos.push({
            ingrediente_id: ingId,
            nombre_raw: nombreRaw,
            unidad_raw: unidadRaw,
            cantidad,
            fase_produccion: raw?.fase_produccion || null
        });
    }

    const metaRes = await db.query(
        `SELECT id, nombre, unidad_medida,
                COALESCE(stock_actual, 0)::numeric(14,4) AS stock_actual,
                COALESCE(es_insumo, false) AS es_insumo,
                COALESCE(costo_patron, 0)::numeric(14,2) AS costo_patron
         FROM public.ingredientes
         WHERE id = ANY($1::int[])`,
        [[...new Set(idsPre)]]
    );
    const metaById = new Map(metaRes.rows.map(r => [Number(r.id), r]));

    return resueltos.map(r => {
        const meta = metaById.get(r.ingrediente_id);
        if (!meta) {
            throw crearErrorHttp(400, 'INGREDIENTE_NO_ENCONTRADO', `El ingrediente #${r.ingrediente_id} no existe.`);
        }
        const esInsumo = Boolean(meta.es_insumo);
        const unidadFinal = esInsumo
            ? 'unidades'
            : (r.unidad_raw || meta.unidad_medida || 'Kilo');
        const cantidadFinal = esInsumo ? Number(Math.round(r.cantidad)) : Number(r.cantidad);
        if (!(cantidadFinal > 0)) {
            throw crearErrorHttp(400, 'CANTIDAD_INVALIDA', `La cantidad de "${meta.nombre}" debe ser mayor a 0.`);
        }
        return {
            ingrediente_id: r.ingrediente_id,
            nombre_ingrediente: meta.nombre,
            unidad_medida: unidadFinal,
            cantidad: cantidadFinal,
            es_insumo: esInsumo,
            costo_patron: Number(meta.costo_patron || 0),
            fase_produccion: r.fase_produccion
        };
    });
}

/**
 * Obtiene la lista efectiva (sin expandir) de ingredientes de un artículo dentro de un carro:
 * override puntual del carro si existe, o receta maestra en `receta_ingredientes`.
 */
async function obtenerIngredientesEfectivosArticulo(db, carroId, articuloNumero) {
    const skuKey = normSku(articuloNumero);
    const overridesMap = await obtenerOverridesCarroMap(db, carroId);
    if (overridesMap.has(skuKey)) {
        const ov = overridesMap.get(skuKey);
        return {
            fuente: 'SOLO_ESTE_CARRO',
            ingredientes: ov.ingredientes_json.map(it => ({
                ingrediente_id: Number(it.ingrediente_id),
                nombre_ingrediente: it.nombre_ingrediente || it.nombre || '',
                unidad_medida: it.unidad_medida || (it.es_insumo ? 'unidades' : 'Kilo'),
                cantidad: Number(it.cantidad || 0),
                es_insumo: Boolean(it.es_insumo)
            }))
        };
    }

    const recRes = await db.query(
        `SELECT ri.ingrediente_id,
                COALESCE(i.nombre, ri.nombre_ingrediente) AS nombre_ingrediente,
                COALESCE(ri.unidad_medida, i.unidad_medida, 'Kilo') AS unidad_medida,
                CAST(ri.cantidad AS DECIMAL(20,10)) AS cantidad,
                COALESCE(i.es_insumo, false) AS es_insumo,
                ri.fase_produccion
         FROM public.recetas r
         JOIN public.receta_ingredientes ri ON ri.receta_id = r.id
         LEFT JOIN public.ingredientes i ON i.id = ri.ingrediente_id
         WHERE UPPER(BTRIM(r.articulo_numero)) = $1
         ORDER BY ri.id ASC`,
        [skuKey]
    );
    return {
        fuente: 'RECETA_MAESTRA',
        ingredientes: recRes.rows.map(row => ({
            ingrediente_id: row.ingrediente_id ? Number(row.ingrediente_id) : null,
            nombre_ingrediente: row.nombre_ingrediente,
            unidad_medida: row.unidad_medida,
            cantidad: Number(row.cantidad || 0),
            es_insumo: Boolean(row.es_insumo),
            fase_produccion: row.fase_produccion || null
        }))
    };
}

/**
 * Calcula la demanda teórica consolidada de todo un carro interno aplicando overrides
 * persistidos y opcionalmente un `overrideTemporal = { articulo_numero, ingredientes }`.
 * Devuelve Map<ingrediente_id, { id, nombre, unidad_medida, cantidad, es_insumo }>.
 */
async function calcularDemandaTeoricaCarroInterno(db, carroId, { overrideTemporal } = {}) {
    const artRes = await db.query(
        `SELECT articulo_numero, cantidad
         FROM public.carros_articulos
         WHERE carro_id = $1
         ORDER BY id ASC`,
        [carroId]
    );

    const overridesMap = await obtenerOverridesCarroMap(db, carroId);
    const tempKey = overrideTemporal?.articulo_numero ? normSku(overrideTemporal.articulo_numero) : null;
    const todos = [];

    for (const art of artRes.rows) {
        const skuKey = normSku(art.articulo_numero);
        const cantArt = Number(art.cantidad || 0);
        if (!(cantArt > 0)) continue;

        let listaIngs = null;
        if (tempKey && skuKey === tempKey && Array.isArray(overrideTemporal.ingredientes)) {
            listaIngs = overrideTemporal.ingredientes;
        } else if (overridesMap.has(skuKey)) {
            listaIngs = overridesMap.get(skuKey).ingredientes_json;
        } else {
            const recRes = await db.query(
                `SELECT ri.ingrediente_id,
                        COALESCE(i.nombre, ri.nombre_ingrediente) AS nombre_ingrediente,
                        COALESCE(i.unidad_medida, ri.unidad_medida, 'Kilo') AS unidad_medida,
                        CAST(ri.cantidad AS DECIMAL(20,10)) AS cantidad,
                        COALESCE(i.es_insumo, false) AS es_insumo
                 FROM public.recetas r
                 JOIN public.receta_ingredientes ri ON ri.receta_id = r.id
                 LEFT JOIN public.ingredientes i ON i.id = ri.ingrediente_id
                 WHERE UPPER(BTRIM(r.articulo_numero)) = $1
                 ORDER BY ri.id ASC`,
                [skuKey]
            );
            listaIngs = recRes.rows;
        }

        for (const ing of listaIngs) {
            const ingId = ing.ingrediente_id ? Number(ing.ingrediente_id) : null;
            const cantUnit = Number(ing.cantidad || 0);
            if (!(cantUnit > 0)) continue;
            const cantidadTotal = Number((cantUnit * cantArt).toPrecision(10));

            if (ingId) {
                const exp = await expandirIngredienteConDb(db, ingId, cantidadTotal, new Set(), null);
                if (exp.length > 0) {
                    todos.push(...exp);
                } else {
                    todos.push({
                        id: ingId,
                        nombre: ing.nombre_ingrediente || ing.nombre || '',
                        unidad_medida: ing.unidad_medida || (ing.es_insumo ? 'Unidades' : 'Kilo'),
                        cantidad: cantidadTotal,
                        es_insumo: Boolean(ing.es_insumo)
                    });
                }
            }
        }
    }

    const consolidados = consolidarIngredientes(todos);
    const map = new Map();
    for (const item of consolidados) {
        if (!item.id) continue;
        map.set(Number(item.id), {
            id: Number(item.id),
            nombre: item.nombre,
            unidad_medida: item.unidad_medida,
            cantidad: round4(item.cantidad),
            es_insumo: Boolean(item.es_insumo)
        });
    }
    return map;
}

/**
 * Compara la nueva demanda consolidada contra los egresos vigentes
 * `'Preparación de carro #<id>'` en `public.ingredientes_movimientos`.
 */
async function calcularDeltasStockCarroPreparado(db, carroId, nuevaDemandaMap) {
    const movRes = await db.query(
        `SELECT im.id, im.ingrediente_id, im.kilos, im.stock_anterior, im.observaciones,
                i.nombre, i.unidad_medida,
                COALESCE(i.stock_actual, 0)::numeric(14,4) AS stock_actual,
                COALESCE(i.es_insumo, false) AS es_insumo
         FROM public.ingredientes_movimientos im
         JOIN public.ingredientes i ON i.id = im.ingrediente_id
         WHERE im.carro_id = $1
           AND im.tipo = 'egreso'
           AND im.observaciones LIKE 'Preparación de carro #%'
         ORDER BY im.id ASC`,
        [carroId]
    );

    const otrosMovRes = await db.query(
        `SELECT ingrediente_id,
                BOOL_OR(COALESCE(observaciones, '') ILIKE 'Salvavidas%') AS tiene_salvavidas,
                BOOL_OR(COALESCE(observaciones, '') ILIKE 'SUSTITUCIÓN:%') AS tiene_sustitucion,
                BOOL_OR(tipo = 'ingreso') AS tiene_ingreso_manual
         FROM public.ingredientes_movimientos
         WHERE carro_id = $1
         GROUP BY ingrediente_id`,
        [carroId]
    );
    const otrosByIngId = new Map(otrosMovRes.rows.map(r => [Number(r.ingrediente_id), r]));

    const actualPrepMap = new Map();
    for (const row of movRes.rows) {
        const ingId = Number(row.ingrediente_id);
        const absKilos = Math.abs(Number(row.kilos || 0));
        if (!actualPrepMap.has(ingId)) {
            actualPrepMap.set(ingId, {
                ingrediente_id: ingId,
                nombre: row.nombre,
                unidad_medida: row.unidad_medida,
                stock_actual: Number(row.stock_actual || 0),
                es_insumo: Boolean(row.es_insumo),
                fila_principal_id: Number(row.id),
                filas_duplicadas_ids: [],
                stock_anterior_original: row.stock_anterior !== null ? Number(row.stock_anterior) : null,
                descontado_actual: absKilos
            });
        } else {
            const cur = actualPrepMap.get(ingId);
            cur.filas_duplicadas_ids.push(Number(row.id));
            cur.descontado_actual = round4(cur.descontado_actual + absKilos);
        }
    }

    const todosIds = new Set([...actualPrepMap.keys(), ...nuevaDemandaMap.keys()]);
    const idsFaltanMeta = [...todosIds].filter(id => !actualPrepMap.has(id));
    const metaExtraMap = new Map();
    if (idsFaltanMeta.length > 0) {
        const mRes = await db.query(
            `SELECT id, nombre, unidad_medida,
                    COALESCE(stock_actual, 0)::numeric(14,4) AS stock_actual,
                    COALESCE(es_insumo, false) AS es_insumo
             FROM public.ingredientes
             WHERE id = ANY($1::int[])`,
            [idsFaltanMeta]
        );
        for (const r of mRes.rows) metaExtraMap.set(Number(r.id), r);
    }

    const deltas = [];
    const alertasStockNegativo = [];
    const advertenciasMovimientosPrevios = [];

    for (const ingId of todosIds) {
        const actual = actualPrepMap.get(ingId);
        const nuevo = nuevaDemandaMap.get(ingId);
        const meta = actual || metaExtraMap.get(ingId) || nuevo;

        const descontadoActual = round4(actual ? actual.descontado_actual : 0);
        const nuevoRequerido = round4(nuevo ? nuevo.cantidad : 0);
        const deltaConsumo = round4(nuevoRequerido - descontadoActual);

        if (Math.abs(deltaConsumo) <= 0.0001) continue;

        let accion;
        if (nuevoRequerido <= 0.0001 && descontadoActual > 0) {
            accion = 'ELIMINAR';
        } else if (nuevoRequerido > 0.0001 && descontadoActual > 0) {
            accion = 'ACTUALIZAR';
        } else {
            accion = 'INSERTAR';
        }

        const deltaStockSistema = round4(-deltaConsumo); // + devuelve stock, - descuenta más stock
        const stockActual = round4(meta?.stock_actual || 0);
        const stockProyectado = round4(stockActual + deltaStockSistema);

        const item = {
            ingrediente_id: ingId,
            nombre: meta?.nombre || `#${ingId}`,
            unidad_medida: meta?.unidad_medida || (meta?.es_insumo ? 'Unidades' : 'Kilo'),
            es_insumo: Boolean(meta?.es_insumo),
            accion,
            descontado_actual: descontadoActual,
            nuevo_requerido: nuevoRequerido,
            delta_consumo: deltaConsumo,
            delta_stock_sistema: deltaStockSistema,
            stock_actual: stockActual,
            stock_proyectado: stockProyectado,
            fila_principal_id: actual?.fila_principal_id || null,
            filas_duplicadas_ids: actual?.filas_duplicadas_ids || [],
            stock_anterior_original: actual?.stock_anterior_original ?? null
        };
        deltas.push(item);

        if (stockProyectado < -0.0001) {
            alertasStockNegativo.push({
                ingrediente_id: ingId,
                nombre: item.nombre,
                unidad_medida: item.unidad_medida,
                stock_actual: stockActual,
                stock_proyectado: stockProyectado,
                faltante: round4(Math.abs(stockProyectado))
            });
        }

        const otros = otrosByIngId.get(ingId);
        if (otros && (otros.tiene_salvavidas || otros.tiene_sustitucion || otros.tiene_ingreso_manual)) {
            const detalles = [];
            if (otros.tiene_salvavidas) detalles.push('Salvavidas');
            if (otros.tiene_sustitucion) detalles.push('Sustitución manual');
            if (otros.tiene_ingreso_manual) detalles.push('Ingreso manual');
            advertenciasMovimientosPrevios.push({
                ingrediente_id: ingId,
                nombre: item.nombre,
                tipos: detalles,
                mensaje: `"${item.nombre}" tiene ${detalles.join(' / ')} previo(s) en este carro (no serán alterados).`
            });
        }
    }

    // Ordenar: primero insumos/packaging, luego por nombre
    deltas.sort((a, b) => {
        if (a.es_insumo !== b.es_insumo) return a.es_insumo ? -1 : 1;
        return String(a.nombre || '').localeCompare(String(b.nombre || ''));
    });

    return {
        deltas,
        alertasStockNegativo,
        advertenciasMovimientosPrevios
    };
}

/**
 * Validaciones comunes compartidas por previsualización y aplicación.
 */
async function validarContextoAjusteCarro(db, carroIdRaw, payload = {}) {
    const carroId = parseInt(carroIdRaw, 10);
    const usuarioId = parseInt(payload.usuarioId, 10);
    const articuloInput = String(payload.articulo_numero || '').trim();
    const alcance = String(payload.alcance || '').trim().toUpperCase();

    if (!Number.isInteger(carroId) || carroId <= 0) {
        throw crearErrorHttp(400, 'CARRO_INVALIDO', 'ID de carro inválido.');
    }
    if (!Number.isInteger(usuarioId) || usuarioId <= 0) {
        throw crearErrorHttp(400, 'USUARIO_INVALIDO', 'ID de usuario inválido.');
    }
    if (!articuloInput) {
        throw crearErrorHttp(400, 'ARTICULO_REQUERIDO', 'Debe indicar el artículo del carro a ajustar.');
    }
    if (!ALCANCES_VALIDOS.has(alcance)) {
        throw crearErrorHttp(400, 'ALCANCE_INVALIDO', 'Alcance inválido. Debe ser "RECETA_MAESTRA" o "SOLO_ESTE_CARRO".');
    }

    const carroRes = await db.query(
        `SELECT cp.*, u.nombre_completo AS usuario_nombre
         FROM public.carros_produccion cp
         LEFT JOIN public.usuarios u ON u.id = cp.usuario_id
         WHERE cp.id = $1`,
        [carroId]
    );
    if (carroRes.rows.length === 0) {
        throw crearErrorHttp(404, 'CARRO_NO_ENCONTRADO', `Carro #${carroId} no encontrado.`);
    }
    const carro = carroRes.rows[0];
    if (Number(carro.usuario_id) !== usuarioId) {
        throw crearErrorHttp(403, 'CARRO_NO_PERTENECE_USUARIO', 'El carro no pertenece al usuario especificado.');
    }
    if ((carro.tipo_carro || 'interna') !== 'interna') {
        throw crearErrorHttp(409, 'SOLO_CARROS_INTERNOS', 'El ajuste en caliente está habilitado únicamente para carros de producción interna.');
    }
    if (carro.fecha_confirmacion) {
        throw crearErrorHttp(409, 'CARRO_CONFIRMADO', 'Este carro ya fue asentado y no admite ajustes retrospectivos de consumo. Usá "Guardado de ingredientes" para devoluciones o ajustes.');
    }

    const artCarroRes = await db.query(
        `SELECT articulo_numero, descripcion, cantidad
         FROM public.carros_articulos
         WHERE carro_id = $1 AND UPPER(BTRIM(articulo_numero)) = UPPER(BTRIM($2))
         LIMIT 1`,
        [carroId, articuloInput]
    );
    if (artCarroRes.rows.length === 0) {
        throw crearErrorHttp(404, 'ARTICULO_NO_EN_CARRO', `El artículo "${articuloInput}" no pertenece al carro #${carroId}.`);
    }
    const artCarro = artCarroRes.rows[0];
    const skuCanonico = artCarro.articulo_numero;
    const estadoCarro = carro.fecha_preparado ? 'preparado' : 'en_preparacion';

    const ingredientesNormalizados = await normalizarIngredientesEntrada(db, payload.ingredientes);
    const efectivoAntes = await obtenerIngredientesEfectivosArticulo(db, carroId, skuCanonico);

    // Protección de Mixes en caliente (`preparado`): no reformular ni reemplazar Mixes compuestos desde el carro
    if (estadoCarro === 'preparado') {
        const sumPorIng = (arr) => {
            const m = new Map();
            for (const it of arr) {
                const id = Number(it.ingrediente_id);
                if (!id) continue;
                m.set(id, round4((m.get(id) || 0) + Number(it.cantidad || 0)));
            }
            return m;
        };
        const antesMap = sumPorIng(efectivoAntes.ingredientes);
        const despuesMap = sumPorIng(ingredientesNormalizados);
        const allIds = new Set([...antesMap.keys(), ...despuesMap.keys()]);
        for (const ingId of allIds) {
            const diff = Math.abs((despuesMap.get(ingId) || 0) - (antesMap.get(ingId) || 0));
            if (diff > 0.0001) {
                if (await esIngredienteMix(db, ingId)) {
                    const nomIng = (ingredientesNormalizados.find(i => i.ingrediente_id === ingId) || efectivoAntes.ingredientes.find(i => i.ingrediente_id === ingId))?.nombre_ingrediente || `#${ingId}`;
                    throw crearErrorHttp(
                        409,
                        'MIX_NO_PERMITIDO_EN_CALIENTE',
                        `No se permite agregar, quitar o cambiar la cantidad del Mix compuesto "${nomIng}" en caliente sobre un carro ya preparado. Podés cambiar sus envases/insumos libremente o usar "Revertir a edición".`
                    );
                }
            }
        }
    }

    // Guardrail de coherencia física en RECETA_MAESTRA
    if (alcance === 'RECETA_MAESTRA') {
        const checkGuard = await validarGuardrailRecetaCoherencia(db, {
            articulo_numero: skuCanonico,
            ingredientes: ingredientesNormalizados,
            esProduccionExternaConArticuloPrincipal: false,
            esRecetaNueva: false,
            confirmar_formato_hibrido: payload.confirmar_formato_hibrido === true,
            forzar_descalce_kilos: payload.forzar_descalce_kilos === true,
            origen_bunker: payload.origen_bunker === true
        });
        if (!checkGuard.ok) {
            throw crearErrorHttp(checkGuard.status, checkGuard.body?.codigo || 'GUARDRAIL_RECETA', checkGuard.body?.error || 'Validación de receta rechazada.', { payload: checkGuard.body });
        }
    }

    return {
        carroId,
        usuarioId,
        carro,
        estadoCarro,
        artCarro,
        skuCanonico,
        alcance,
        motivo: payload.motivo ? String(payload.motivo).trim() : null,
        descripcion: payload.descripcion !== undefined ? String(payload.descripcion) : undefined,
        ingredientesNormalizados,
        efectivoAntes
    };
}

/**
 * Previsualización 100% solo lectura del ajuste antes de confirmar en caliente.
 */
async function previsualizarAjusteRecetaEnCarro(dbPool, carroIdRaw, payload = {}) {
    const db = dbPool || defaultPool;
    const ctx = await validarContextoAjusteCarro(db, carroIdRaw, payload);

    const nuevaDemandaMap = await calcularDemandaTeoricaCarroInterno(db, ctx.carroId, {
        overrideTemporal: {
            articulo_numero: ctx.skuCanonico,
            ingredientes: ctx.ingredientesNormalizados
        }
    });

    let deltasStock = [];
    let alertasStockNegativo = [];
    let advertencias = [];

    if (ctx.estadoCarro === 'preparado') {
        const deltaInfo = await calcularDeltasStockCarroPreparado(db, ctx.carroId, nuevaDemandaMap);
        deltasStock = deltaInfo.deltas;
        alertasStockNegativo = deltaInfo.alertasStockNegativo;
        advertencias.push(...deltaInfo.advertenciasMovimientosPrevios);

        const cambiaAlimento = deltasStock.some(d => !d.es_insumo);
        if (cambiaAlimento) {
            advertencias.push({
                tipo: 'CAMBIO_MATERIA_PRIMA',
                mensaje: 'Estás modificando materia prima alimenticia en un carro ya preparado. Verificá que las cantidades reflejen lo realmente pesado en la mesa.'
            });
        }
    } else {
        const demandaActualMap = await calcularDemandaTeoricaCarroInterno(db, ctx.carroId);
        const ids = new Set([...demandaActualMap.keys(), ...nuevaDemandaMap.keys()]);
        for (const id of ids) {
            const a = demandaActualMap.get(id);
            const n = nuevaDemandaMap.get(id);
            const reqAntes = round4(a ? a.cantidad : 0);
            const reqDespues = round4(n ? n.cantidad : 0);
            if (Math.abs(reqDespues - reqAntes) <= 0.0001) continue;
            deltasStock.push({
                ingrediente_id: id,
                nombre: (n || a).nombre,
                unidad_medida: (n || a).unidad_medida,
                es_insumo: Boolean((n || a).es_insumo),
                accion: reqDespues <= 0.0001 ? 'ELIMINAR' : (reqAntes <= 0.0001 ? 'INSERTAR' : 'ACTUALIZAR'),
                descontado_actual: reqAntes,
                nuevo_requerido: reqDespues,
                delta_consumo: round4(reqDespues - reqAntes),
                delta_stock_sistema: round4(reqAntes - reqDespues)
            });
        }
    }

    // Estimación de costo técnico solo lectura si es RECETA_MAESTRA
    let costoTecnicoPreview = null;
    if (ctx.alcance === 'RECETA_MAESTRA') {
        const baRes = await db.query(
            `SELECT costo_base FROM public.bunker_articulos WHERE UPPER(BTRIM(articulo_id)) = UPPER(BTRIM($1)) LIMIT 1`,
            [ctx.skuCanonico]
        );
        if (baRes.rows.length > 0) {
            const costoAnterior = round2(baRes.rows[0].costo_base || 0);
            const costoEstimado = round2(
                ctx.ingredientesNormalizados.reduce((sum, it) => sum + (Number(it.cantidad || 0) * Number(it.costo_patron || 0)), 0)
            );
            costoTecnicoPreview = {
                articulo_id: ctx.skuCanonico,
                costo_base_anterior: costoAnterior,
                costo_base_nuevo: costoEstimado,
                diff: round2(costoEstimado - costoAnterior),
                precios_comerciales_modificados: false
            };
        }

        // Avisar si existen otros carros internos preparados con el mismo artículo
        const otrosCarrosRes = await db.query(
            `SELECT DISTINCT cp.id
             FROM public.carros_produccion cp
             JOIN public.carros_articulos ca ON ca.carro_id = cp.id
             WHERE cp.id <> $1
               AND cp.tipo_carro = 'interna'
               AND cp.fecha_preparado IS NOT NULL
               AND cp.fecha_confirmacion IS NULL
               AND UPPER(BTRIM(ca.articulo_numero)) = UPPER(BTRIM($2))
             ORDER BY cp.id DESC`,
            [ctx.carroId, ctx.skuCanonico]
        );
        if (otrosCarrosRes.rows.length > 0) {
            const idsStr = otrosCarrosRes.rows.map(r => `#${r.id}`).join(', ');
            advertencias.push({
                tipo: 'OTROS_CARROS_PREPARADOS',
                mensaje: `Hay otro(s) carro(s) interno(s) preparado(s) con ${ctx.skuCanonico} (${idsStr}). No se modificarán automáticamente.`
            });
        }
    }

    return {
        ok: true,
        solo_lectura: true,
        carro_id: ctx.carroId,
        estado_carro: ctx.estadoCarro,
        articulo_numero: ctx.skuCanonico,
        articulo_descripcion: ctx.artCarro.descripcion,
        cantidad_articulo_en_carro: Number(ctx.artCarro.cantidad || 0),
        alcance: ctx.alcance,
        antes: ctx.efectivoAntes.ingredientes,
        despues: ctx.ingredientesNormalizados,
        deltas_stock: deltasStock,
        alertas_stock_negativo: alertasStockNegativo,
        advertencias,
        costo_tecnico_preview: costoTecnicoPreview,
        precios_comerciales_modificados: false
    };
}

/**
 * Aplicación transaccional atómica del ajuste de receta/insumo en carro interno.
 */
async function aplicarAjusteRecetaEnCarro(dbPool, carroIdRaw, payload = {}) {
    const pool = dbPool || defaultPool;
    await asegurarEsquemaAjustesEnCalienteCarros(pool);

    const client = await pool.connect();
    try {
        await client.query('BEGIN');

        const ctx = await validarContextoAjusteCarro(client, carroIdRaw, payload);
        const antesJson = ctx.efectivoAntes.ingredientes;
        let costoTecnico = {
            actualizado: false,
            precios_comerciales_modificados: false,
            articulo_principal: null,
            articulos_actualizados: [],
            puentes_actualizados: [],
            alertas_costo_cero: []
        };

        if (ctx.alcance === 'RECETA_MAESTRA') {
            const recRes = await client.query(
                `SELECT id, descripcion
                 FROM public.recetas
                 WHERE UPPER(BTRIM(articulo_numero)) = UPPER(BTRIM($1))
                 ORDER BY (articulo_numero = $1) DESC
                 LIMIT 1`,
                [ctx.skuCanonico]
            );

            let recetaId;
            const fasesPrevias = new Map();
            if (recRes.rows.length > 0) {
                recetaId = recRes.rows[0].id;
                const prevFasesRes = await client.query(
                    `SELECT ingrediente_id, fase_produccion
                     FROM public.receta_ingredientes
                     WHERE receta_id = $1 AND ingrediente_id IS NOT NULL AND fase_produccion IS NOT NULL`,
                    [recetaId]
                );
                for (const row of prevFasesRes.rows) {
                    fasesPrevias.set(Number(row.ingrediente_id), row.fase_produccion);
                }
                await client.query(`DELETE FROM public.receta_ingredientes WHERE receta_id = $1`, [recetaId]);
                if (ctx.descripcion !== undefined) {
                    await client.query(`UPDATE public.recetas SET descripcion = $1 WHERE id = $2`, [ctx.descripcion, recetaId]);
                }
            } else {
                const insRec = await client.query(
                    `INSERT INTO public.recetas (articulo_numero, descripcion, fecha_creacion, enlazado_externo)
                     VALUES ($1, $2, NOW(), false)
                     RETURNING id`,
                    [ctx.skuCanonico, ctx.descripcion || `Receta de ${ctx.skuCanonico}`]
                );
                recetaId = insRec.rows[0].id;
            }

            for (const ing of ctx.ingredientesNormalizados) {
                const faseFinal = ing.fase_produccion || fasesPrevias.get(Number(ing.ingrediente_id)) || null;
                if (faseFinal) {
                    await client.query(
                        `INSERT INTO public.receta_ingredientes (receta_id, ingrediente_id, nombre_ingrediente, unidad_medida, cantidad, fase_produccion)
                         VALUES ($1, $2, $3, $4, $5, $6)`,
                        [recetaId, ing.ingrediente_id, ing.nombre_ingrediente, ing.unidad_medida, ing.cantidad, faseFinal]
                    );
                } else {
                    await client.query(
                        `INSERT INTO public.receta_ingredientes (receta_id, ingrediente_id, nombre_ingrediente, unidad_medida, cantidad)
                         VALUES ($1, $2, $3, $4, $5)`,
                        [recetaId, ing.ingrediente_id, ing.nombre_ingrediente, ing.unidad_medida, ing.cantidad]
                    );
                }
            }

            // Al corregir la receta maestra, remover cualquier override puntual previo para este artículo en el carro
            await client.query(
                `DELETE FROM public.carros_articulos_receta_overrides
                 WHERE carro_id = $1 AND UPPER(BTRIM(articulo_numero)) = UPPER(BTRIM($2))`,
                [ctx.carroId, ctx.skuCanonico]
            );

            costoTecnico = await recalcularCostoTecnicoTrasReceta(client, ctx.skuCanonico);
        } else {
            // SOLO_ESTE_CARRO: override aislado sin tocar recetas ni costos
            const payloadOverride = ctx.ingredientesNormalizados.map(it => ({
                ingrediente_id: it.ingrediente_id,
                nombre_ingrediente: it.nombre_ingrediente,
                unidad_medida: it.unidad_medida,
                cantidad: it.cantidad,
                es_insumo: it.es_insumo
            }));
            await client.query(
                `INSERT INTO public.carros_articulos_receta_overrides
                    (carro_id, articulo_numero, ingredientes_json, motivo, usuario_id, creado_en, actualizado_en)
                 VALUES ($1, $2, $3::jsonb, $4, $5, NOW(), NOW())
                 ON CONFLICT (carro_id, articulo_numero)
                 DO UPDATE SET
                    ingredientes_json = EXCLUDED.ingredientes_json,
                    motivo = EXCLUDED.motivo,
                    usuario_id = EXCLUDED.usuario_id,
                    actualizado_en = NOW()`,
                [ctx.carroId, ctx.skuCanonico, JSON.stringify(payloadOverride), ctx.motivo, ctx.usuarioId]
            );
        }

        // Si el carro ya estaba preparado, reconciliar por delta exacto en ingredientes_movimientos
        let deltasAplicados = [];
        if (ctx.estadoCarro === 'preparado') {
            const nuevaDemandaMap = await calcularDemandaTeoricaCarroInterno(client, ctx.carroId);
            const deltaInfo = await calcularDeltasStockCarroPreparado(client, ctx.carroId, nuevaDemandaMap);

            for (const d of deltaInfo.deltas) {
                if (d.accion === 'ELIMINAR') {
                    const idsDel = [d.fila_principal_id, ...d.filas_duplicadas_ids].filter(Boolean);
                    if (idsDel.length > 0) {
                        await client.query(
                            `DELETE FROM public.ingredientes_movimientos WHERE id = ANY($1::int[])`,
                            [idsDel]
                        );
                    }
                } else if (d.accion === 'ACTUALIZAR') {
                    await client.query(
                        `UPDATE public.ingredientes_movimientos SET kilos = $1 WHERE id = $2`,
                        [-d.nuevo_requerido, d.fila_principal_id]
                    );
                    if (d.filas_duplicadas_ids.length > 0) {
                        await client.query(
                            `DELETE FROM public.ingredientes_movimientos WHERE id = ANY($1::int[])`,
                            [d.filas_duplicadas_ids]
                        );
                    }
                } else if (d.accion === 'INSERTAR') {
                    await client.query(
                        `INSERT INTO public.ingredientes_movimientos
                            (ingrediente_id, kilos, tipo, carro_id, observaciones, fecha, stock_anterior)
                         VALUES ($1, $2, 'egreso', $3, $4, NOW(), $5)`,
                        [d.ingrediente_id, -d.nuevo_requerido, ctx.carroId, `Preparación de carro #${ctx.carroId}`, d.stock_actual]
                    );
                }
            }

            if (deltaInfo.deltas.length > 0) {
                const idsAfectados = deltaInfo.deltas.map(d => d.ingrediente_id);
                const postRes = await client.query(
                    `SELECT id, COALESCE(stock_actual, 0)::numeric(14,4) AS stock_actual
                     FROM public.ingredientes
                     WHERE id = ANY($1::int[])`,
                    [idsAfectados]
                );
                const stockDespuesMap = new Map(postRes.rows.map(r => [Number(r.id), Number(r.stock_actual)]));
                deltasAplicados = deltaInfo.deltas.map(d => ({
                    ingrediente_id: d.ingrediente_id,
                    nombre: d.nombre,
                    unidad_medida: d.unidad_medida,
                    es_insumo: d.es_insumo,
                    accion: d.accion,
                    descontado_actual: d.descontado_actual,
                    nuevo_requerido: d.nuevo_requerido,
                    delta_consumo: d.delta_consumo,
                    delta_stock_sistema: d.delta_stock_sistema,
                    stock_antes: d.stock_actual,
                    stock_despues: round4(stockDespuesMap.get(d.ingrediente_id) ?? d.stock_proyectado)
                }));
            }
        }

        // Registrar auditoría inmutable append-only
        const logRes = await client.query(
            `INSERT INTO public.carros_cambios_consumo_log
                (carro_id, usuario_id, usuario_nombre, estado_carro, articulo_numero, alcance, motivo, antes_json, despues_json, deltas_stock_json, costo_tecnico_json)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9::jsonb, $10::jsonb, $11::jsonb)
             RETURNING id, creado_en`,
            [
                ctx.carroId,
                ctx.usuarioId,
                ctx.carro.usuario_nombre || null,
                ctx.estadoCarro,
                ctx.skuCanonico,
                ctx.alcance,
                ctx.motivo,
                JSON.stringify(antesJson),
                JSON.stringify(ctx.ingredientesNormalizados),
                JSON.stringify(deltasAplicados),
                JSON.stringify(costoTecnico)
            ]
        );

        await client.query('COMMIT');

        if (ctx.alcance === 'RECETA_MAESTRA') {
            sincronizarManifestIngredientesB2B().catch(() => {});
        }

        return {
            ok: true,
            log_id: Number(logRes.rows[0]?.id || 0),
            creado_en: logRes.rows[0]?.creado_en || null,
            carro_id: ctx.carroId,
            estado_carro: ctx.estadoCarro,
            articulo_numero: ctx.skuCanonico,
            alcance: ctx.alcance,
            motivo: ctx.motivo,
            deltas_stock: deltasAplicados,
            costo_tecnico: costoTecnico,
            precios_comerciales_modificados: false
        };
    } catch (err) {
        await client.query('ROLLBACK');
        throw err;
    } finally {
        client.release();
    }
}

/**
 * Devuelve overrides puntuales activos e historial auditado de ajustes para un carro.
 */
async function obtenerAjustesYOverridesCarro(dbPool, carroIdRaw) {
    const db = dbPool || defaultPool;
    const carroId = parseInt(carroIdRaw, 10);
    if (!Number.isInteger(carroId) || carroId <= 0) {
        throw crearErrorHttp(400, 'CARRO_INVALIDO', 'ID de carro inválido.');
    }

    const tieneOv = await tablaExiste(db, 'carros_articulos_receta_overrides');
    const tieneLog = await tablaExiste(db, 'carros_cambios_consumo_log');

    const [ovRes, logRes] = await Promise.all([
        tieneOv
            ? db.query(
                `SELECT id, carro_id, articulo_numero, ingredientes_json, motivo, usuario_id, creado_en, actualizado_en
                 FROM public.carros_articulos_receta_overrides
                 WHERE carro_id = $1
                 ORDER BY actualizado_en DESC`,
                [carroId]
            )
            : Promise.resolve({ rows: [] }),
        tieneLog
            ? db.query(
                `SELECT id, creado_en, carro_id, usuario_id, usuario_nombre, estado_carro,
                        articulo_numero, alcance, motivo, antes_json, despues_json,
                        deltas_stock_json, costo_tecnico_json
                 FROM public.carros_cambios_consumo_log
                 WHERE carro_id = $1
                 ORDER BY creado_en DESC, id DESC`,
                [carroId]
            )
            : Promise.resolve({ rows: [] })
    ]);

    return {
        ok: true,
        carro_id: carroId,
        overrides: ovRes.rows,
        historial: logRes.rows
    };
}

module.exports = {
    obtenerOverridesCarroMap,
    calcularDemandaTeoricaCarroInterno,
    calcularDeltasStockCarroPreparado,
    previsualizarAjusteRecetaEnCarro,
    aplicarAjusteRecetaEnCarro,
    obtenerAjustesYOverridesCarro
};
