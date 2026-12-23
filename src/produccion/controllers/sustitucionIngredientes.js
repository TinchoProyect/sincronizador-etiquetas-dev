const crypto = require('crypto');
const pool = require('../config/database');
const { registrarMovimientoIngrediente } = require('./ingredientesMovimientos');
const { calcularDemandaTeoricaCarroInterno } = require('../services/carroAjusteRecetaService');

/**
 * Controlador para gestionar la absorción de remanentes y sustitución de ingredientes
 * en carros de producción interna (en_preparacion y preparado).
 */

const round4 = (n) => Number((Number(n || 0)).toFixed(4));
const EPSILON_STOCK = 0.005;
const EPSILON_NUM = 0.0001;

function crearErrorHttp(statusCode, code, message, extra = {}) {
    const err = new Error(message);
    err.statusCode = statusCode;
    err.code = code;
    Object.assign(err, extra);
    return err;
}

/**
 * Extrae código/letra y etiqueta legible de sector desde descripcion/nombre de `sectores_ingredientes`.
 * Soporta typos históricos como `Sectro "G"`.
 */
function extraerSectorInfo(descripcion, nombre) {
    const descLimpia = String(descripcion || '').replace(/["']/g, '').trim();
    const nomLimpio = String(nombre || '').replace(/["']/g, '').trim();
    const texto = descLimpia || nomLimpio;
    if (!texto) {
        return { codigo: null, etiqueta: 'Sin sector' };
    }

    let codigo = null;
    const matchSector = texto.match(/Sect(?:or|ro)\s+([A-Z0-9]{1,2})/i);
    if (matchSector) {
        codigo = matchSector[1].toUpperCase();
    } else if (texto.length > 0 && texto.length <= 2) {
        codigo = texto.toUpperCase();
    } else {
        const matchSuelta = texto.match(/(?:^|\s)([A-Z0-9]{1,2})(?:\s|$)/i);
        if (matchSuelta) {
            codigo = matchSuelta[1].toUpperCase();
        }
    }

    if (codigo) {
        if (nomLimpio && nomLimpio.toUpperCase() !== codigo) {
            return { codigo, etiqueta: `${codigo} - ${nomLimpio}` };
        }
        return { codigo, etiqueta: codigo };
    }

    return { codigo: null, etiqueta: nomLimpio || descLimpia || 'Sin sector' };
}

/**
 * Normaliza la unidad de medida para comparaciones robustas
 */
function normalizarUnidad(u) {
    const val = (u || '').toString().trim().toLowerCase();
    if (val === 'kg' || val === 'kilos' || val === 'kilo') return 'kilo';
    if (val === 'g' || val === 'gr' || val === 'gramo' || val === 'gramos') return 'gramos';
    if (val === 'u' || val === 'un' || val === 'unidad' || val === 'unidades') return 'unidad';
    return val;
}

async function tablaExiste(db, tableName) {
    const res = await db.query(`SELECT to_regclass($1) IS NOT NULL AS existe`, [`public.${tableName}`]);
    return Boolean(res.rows[0]?.existe);
}

function extraerDestinoIdDeObs(observaciones) {
    const m = String(observaciones || '').match(/\(ID:\s*(\d+)\)/i);
    return m ? parseInt(m[1], 10) : null;
}

function extraerSustUuidDeObs(observaciones) {
    const m = String(observaciones || '').match(/\[SUST-UUID:\s*([a-f0-9\-]+)\]/i);
    return m ? m[1] : null;
}

/**
 * Obtiene la lista de ingredientes alimenticios (no insumos, no mixes) con stock real disponible (>= 0.005)
 * enriquecida con datos de sector físico.
 */
async function obtenerIngredientesConStock(carroId, db = pool) {
    try {
        const query = `
            SELECT
                i.id,
                i.nombre,
                i.unidad_medida,
                COALESCE(i.stock_actual, 0)::numeric(14,4) AS stock_actual,
                COALESCE(i.es_insumo, false) AS es_insumo,
                i.sector_id,
                s.nombre AS sector_nombre,
                s.descripcion AS sector_descripcion
            FROM public.ingredientes i
            LEFT JOIN public.sectores_ingredientes s ON s.id = i.sector_id
            WHERE COALESCE(i.stock_actual, 0) >= $1
              AND COALESCE(i.es_insumo, false) = false
              AND NOT EXISTS (
                  SELECT 1 FROM public.ingrediente_composicion ic WHERE ic.mix_id = i.id
              )
            ORDER BY i.nombre ASC
        `;

        const result = await db.query(query, [EPSILON_STOCK]);
        const filas = result.rows.map((r) => {
            const sec = extraerSectorInfo(r.sector_descripcion, r.sector_nombre);
            return {
                id: Number(r.id),
                nombre: r.nombre,
                unidad_medida: r.unidad_medida,
                stock_actual: Number(r.stock_actual),
                es_insumo: false,
                sector_id: r.sector_id ? Number(r.sector_id) : null,
                sector_nombre: r.sector_nombre || null,
                sector_descripcion: r.sector_descripcion || null,
                sector_codigo: sec.codigo,
                sector_letra: sec.etiqueta
            };
        });

        console.log(`✅ Ingredientes alimenticios con stock obtenidos (carro #${carroId || '-'}): ${filas.length}`);
        return filas;
    } catch (error) {
        console.error('Error al obtener ingredientes con stock:', error);
        throw new Error('No se pudieron obtener los ingredientes con stock disponible');
    }
}

/**
 * Calcula el requerimiento total del ingrediente destino en el carro y cuánto ya fue sustituido.
 */
async function obtenerRequerimientoYCupoDestino(db, carroId, ingredienteDestinoId, estadoCarro) {
    const destId = Number(ingredienteDestinoId);
    let requerido = 0;

    if (estadoCarro === 'preparado' || estadoCarro === 'confirmado') {
        const reqRes = await db.query(
            `SELECT COALESCE(SUM(ABS(kilos)), 0)::numeric(14,4) AS req
             FROM public.ingredientes_movimientos
             WHERE carro_id = $1
               AND ingrediente_id = $2
               AND tipo = 'egreso'
               AND COALESCE(observaciones, '') LIKE 'Preparación de carro #%'`,
            [carroId, destId]
        );
        requerido = round4(reqRes.rows[0]?.req || 0);
    } else {
        const demandaMap = await calcularDemandaTeoricaCarroInterno(db, carroId);
        requerido = round4(demandaMap.get(destId)?.cantidad || 0);
    }

    const sustRes = await db.query(
        `SELECT COALESCE(SUM(kilos), 0)::numeric(14,4) AS sust
         FROM public.ingredientes_movimientos
         WHERE carro_id = $1
           AND ingrediente_id = $2
           AND tipo = 'ingreso'
           AND COALESCE(observaciones, '') LIKE 'SUSTITUCIÓN:%'`,
        [carroId, destId]
    );
    const yaSustituido = round4(sustRes.rows[0]?.sust || 0);
    const cupoRestante = Math.max(0, round4(requerido - yaSustituido));

    return {
        requerido,
        ya_sustituido: yaSustituido,
        cupo_restante: cupoRestante
    };
}

/**
 * Obtiene el resumen consolidado de sustituciones/remanentes activos de un carro,
 * incluyendo sector origen/destino y el neto exacto a pesar por cada ingrediente destino.
 */
async function obtenerResumenSustitucionesCarro(carroIdRaw, db = pool) {
    const carroId = parseInt(carroIdRaw, 10);
    if (!Number.isInteger(carroId) || carroId <= 0) {
        throw crearErrorHttp(400, 'CARRO_INVALIDO', 'ID de carro inválido.');
    }

    const carroRes = await db.query(
        `SELECT id, tipo_carro, fecha_preparado, fecha_confirmacion
         FROM public.carros_produccion
         WHERE id = $1`,
        [carroId]
    );
    if (carroRes.rows.length === 0) {
        throw crearErrorHttp(404, 'CARRO_NO_ENCONTRADO', `Carro #${carroId} no encontrado.`);
    }
    const carro = carroRes.rows[0];
    const tipoCarro = carro.tipo_carro || 'interna';
    const estadoCarro = carro.fecha_confirmacion
        ? 'confirmado'
        : (carro.fecha_preparado ? 'preparado' : 'en_preparacion');

    // Obtener sustituciones del carro desde los egresos marcados como SUSTITUCIÓN:%
    const sustRowsRes = await db.query(
        `SELECT
            im_e.id,
            im_e.fecha,
            ABS(im_e.kilos)::numeric(14,4) AS cantidad,
            im_e.observaciones,
            im_e.ingrediente_id AS origen_id,
            i_o.nombre AS origen_nombre,
            i_o.unidad_medida AS origen_unidad,
            COALESCE(i_o.stock_actual, 0)::numeric(14,4) AS origen_stock_actual,
            s_o.nombre AS origen_sector_nombre,
            s_o.descripcion AS origen_sector_descripcion,
            NULLIF((regexp_match(im_e.observaciones, '\\(ID:\\s*(\\d+)\\)'))[1], '')::integer AS destino_id,
            i_d.nombre AS destino_nombre,
            i_d.unidad_medida AS destino_unidad,
            s_d.nombre AS destino_sector_nombre,
            s_d.descripcion AS destino_sector_descripcion
         FROM public.ingredientes_movimientos im_e
         JOIN public.ingredientes i_o ON i_o.id = im_e.ingrediente_id
         LEFT JOIN public.sectores_ingredientes s_o ON s_o.id = i_o.sector_id
         LEFT JOIN public.ingredientes i_d
           ON i_d.id = NULLIF((regexp_match(im_e.observaciones, '\\(ID:\\s*(\\d+)\\)'))[1], '')::integer
         LEFT JOIN public.sectores_ingredientes s_d ON s_d.id = i_d.sector_id
         WHERE im_e.carro_id = $1
           AND im_e.tipo = 'egreso'
           AND COALESCE(im_e.observaciones, '') LIKE 'SUSTITUCIÓN:%'
         ORDER BY im_e.fecha ASC, im_e.id ASC`,
        [carroId]
    );

    const sustituciones = sustRowsRes.rows.map((r) => {
        const secO = extraerSectorInfo(r.origen_sector_descripcion, r.origen_sector_nombre);
        const secD = extraerSectorInfo(r.destino_sector_descripcion, r.destino_sector_nombre);
        const stockOrigen = Number(r.origen_stock_actual || 0);
        return {
            id: Number(r.id),
            fecha: r.fecha,
            cantidad: Number(r.cantidad || 0),
            sust_uuid: extraerSustUuidDeObs(r.observaciones),
            origen_id: Number(r.origen_id),
            origen_nombre: r.origen_nombre,
            origen_unidad: r.origen_unidad || 'Kilo',
            origen_stock_actual: stockOrigen,
            origen_barrio_a_cero: stockOrigen <= EPSILON_STOCK,
            origen_sector_codigo: secO.codigo,
            origen_sector_letra: secO.etiqueta,
            destino_id: r.destino_id ? Number(r.destino_id) : null,
            destino_nombre: r.destino_nombre || null,
            destino_unidad: r.destino_unidad || 'Kilo',
            destino_sector_codigo: secD.codigo,
            destino_sector_letra: secD.etiqueta,
            observaciones: r.observaciones || ''
        };
    });

    // Construir mapa de demanda requerida del carro (solo para carros internos)
    const demandaMap = new Map();
    if (tipoCarro === 'interna') {
        if (estadoCarro === 'preparado' || estadoCarro === 'confirmado') {
            const dRes = await db.query(
                `SELECT im.ingrediente_id, i.nombre, i.unidad_medida,
                        COALESCE(SUM(ABS(im.kilos)), 0)::numeric(14,4) AS cantidad
                 FROM public.ingredientes_movimientos im
                 JOIN public.ingredientes i ON i.id = im.ingrediente_id
                 WHERE im.carro_id = $1
                   AND im.tipo = 'egreso'
                   AND COALESCE(im.observaciones, '') LIKE 'Preparación de carro #%'
                 GROUP BY im.ingrediente_id, i.nombre, i.unidad_medida`,
                [carroId]
            );
            for (const row of dRes.rows) {
                demandaMap.set(Number(row.ingrediente_id), {
                    id: Number(row.ingrediente_id),
                    nombre: row.nombre,
                    unidad_medida: row.unidad_medida,
                    cantidad: round4(row.cantidad)
                });
            }
        } else {
            const liveMap = await calcularDemandaTeoricaCarroInterno(db, carroId);
            for (const [id, info] of liveMap.entries()) {
                demandaMap.set(Number(id), info);
            }
        }
    }

    const resumenPorDestino = {};
    // Inicializar con todos los ingredientes requeridos del carro (para que el modal conozca el cupo incluso sin sustituciones previas)
    for (const [destId, info] of demandaMap.entries()) {
        resumenPorDestino[destId] = {
            ingrediente_id: destId,
            nombre: info.nombre,
            unidad_medida: info.unidad_medida || 'Kilo',
            requerido: round4(info.cantidad),
            sustituido_total: 0,
            cupo_restante: round4(info.cantidad),
            neto_a_pesar: round4(info.cantidad),
            items: []
        };
    }

    for (const s of sustituciones) {
        if (!s.destino_id) continue;
        if (!resumenPorDestino[s.destino_id]) {
            resumenPorDestino[s.destino_id] = {
                ingrediente_id: s.destino_id,
                nombre: s.destino_nombre || `#${s.destino_id}`,
                unidad_medida: s.destino_unidad || 'Kilo',
                requerido: 0,
                sustituido_total: 0,
                cupo_restante: 0,
                neto_a_pesar: 0,
                items: []
            };
        }
        const entry = resumenPorDestino[s.destino_id];
        entry.sustituido_total = round4(entry.sustituido_total + s.cantidad);
        entry.cupo_restante = Math.max(0, round4(entry.requerido - entry.sustituido_total));
        entry.neto_a_pesar = Math.max(0, round4(entry.requerido - entry.sustituido_total));
        entry.items.push(s);
    }

    return {
        ok: true,
        carro_id: carroId,
        tipo_carro: tipoCarro,
        estado_carro: estadoCarro,
        sustituciones,
        resumen_por_destino: resumenPorDestino
    };
}

/**
 * Valida que la sustitución sea posible en base de datos (sin modificar registros).
 */
async function validarSustitucion(ingredienteOrigenId, ingredienteDestinoId, cantidad, db = pool) {
    const origenId = Number(ingredienteOrigenId);
    const destinoId = Number(ingredienteDestinoId);

    if (!Number.isInteger(origenId) || !Number.isInteger(destinoId) || origenId <= 0 || destinoId <= 0) {
        throw crearErrorHttp(400, 'INGREDIENTE_INVALIDO', 'IDs de ingrediente inválidos.');
    }
    if (origenId === destinoId) {
        throw crearErrorHttp(400, 'MISMO_INGREDIENTE', 'El ingrediente origen y destino no pueden ser el mismo.');
    }

    const query = `
        SELECT
            i.id,
            i.nombre,
            i.unidad_medida,
            COALESCE(i.stock_actual, 0)::numeric(14,4) AS stock_actual,
            COALESCE(i.es_insumo, false) AS es_insumo,
            s.nombre AS sector_nombre,
            s.descripcion AS sector_descripcion,
            EXISTS (SELECT 1 FROM public.ingrediente_composicion ic WHERE ic.mix_id = i.id) AS es_mix
        FROM public.ingredientes i
        LEFT JOIN public.sectores_ingredientes s ON s.id = i.sector_id
        WHERE i.id IN ($1, $2)
    `;

    const result = await db.query(query, [origenId, destinoId]);
    if (result.rows.length !== 2) {
        throw crearErrorHttp(404, 'INGREDIENTE_NO_ENCONTRADO', 'Uno o ambos ingredientes no existen.');
    }

    const ingredienteOrigen = result.rows.find(i => Number(i.id) === origenId);
    const ingredienteDestino = result.rows.find(i => Number(i.id) === destinoId);

    if (ingredienteOrigen.es_insumo || ingredienteDestino.es_insumo) {
        throw crearErrorHttp(400, 'SOLO_INGREDIENTES_ALIMENTICIOS', 'La sustitución de remanentes aplica únicamente a ingredientes alimenticios, no a insumos de empaque.');
    }

    if (ingredienteOrigen.es_mix) {
        throw crearErrorHttp(400, 'MIX_NO_PERMITIDO_COMO_ORIGEN', `No se puede usar el Mix compuesto "${ingredienteOrigen.nombre}" como ingrediente de sustitución.`);
    }

    if (normalizarUnidad(ingredienteOrigen.unidad_medida) !== normalizarUnidad(ingredienteDestino.unidad_medida)) {
        throw crearErrorHttp(
            400,
            'UNIDAD_INCOMPATIBLE',
            `Los ingredientes deben tener la misma unidad de medida. Origen: ${ingredienteOrigen.unidad_medida}, Destino: ${ingredienteDestino.unidad_medida}`
        );
    }

    const stockOrigen = round4(ingredienteOrigen.stock_actual || 0);
    const cantidadNumerica = round4(cantidad);

    if (!Number.isFinite(cantidadNumerica) || cantidadNumerica <= 0) {
        throw crearErrorHttp(400, 'CANTIDAD_INVALIDA', 'La cantidad debe ser mayor a 0.');
    }

    if (cantidadNumerica > stockOrigen + EPSILON_NUM) {
        throw crearErrorHttp(
            409,
            'STOCK_INSUFICIENTE',
            `Stock insuficiente en "${ingredienteOrigen.nombre}". Disponible: ${stockOrigen.toFixed(2)} ${ingredienteOrigen.unidad_medida}, solicitado: ${cantidadNumerica.toFixed(2)} ${ingredienteOrigen.unidad_medida}.`
        );
    }

    return {
        valido: true,
        ingredienteOrigen,
        ingredienteDestino,
        stockOrigen,
        stockDestino: round4(ingredienteDestino.stock_actual || 0),
        cantidadClamped: Math.min(cantidadNumerica, stockOrigen)
    };
}

/**
 * Registra de forma atómica una sustitución / absorción de remanente en un carro interno
 * (`en_preparacion` o `preparado`), topeada al requerimiento real del carro y con `[SUST-UUID]`.
 */
async function sustituirIngrediente(datos, dbPool = pool) {
    const poolRef = dbPool || pool;
    const client = await poolRef.connect();

    try {
        const ingredienteOrigenId = parseInt(datos?.ingredienteOrigenId, 10);
        const ingredienteDestinoId = parseInt(datos?.ingredienteDestinoId, 10);
        const carroId = parseInt(datos?.carroId, 10);
        const usuarioId = parseInt(datos?.usuarioId, 10);
        const cantidadRaw = parseFloat(String(datos?.cantidad ?? '').replace(',', '.'));
        const motivo = datos?.motivo ? String(datos.motivo).trim() : null;

        if (!Number.isInteger(ingredienteOrigenId) || !Number.isInteger(ingredienteDestinoId) || !Number.isInteger(carroId) || !Number.isInteger(usuarioId) || !Number.isFinite(cantidadRaw)) {
            throw crearErrorHttp(400, 'DATOS_INCOMPLETOS', 'Faltan datos obligatorios para la sustitución.');
        }

        await client.query('BEGIN');

        // 1. Validar carro, propiedad, tipo y estado
        const carroRes = await client.query(
            `SELECT cp.id, cp.usuario_id, cp.tipo_carro, cp.fecha_preparado, cp.fecha_confirmacion,
                    u.nombre_completo AS usuario_nombre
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
            throw crearErrorHttp(409, 'SOLO_CARROS_INTERNOS', 'La absorción de remanentes/sustitución solo está habilitada para carros de producción interna.');
        }
        if (carro.fecha_confirmacion) {
            throw crearErrorHttp(409, 'CARRO_CONFIRMADO', 'Este carro ya fue asentado y no admite sustituciones retrospectivas.');
        }

        const estadoCarro = carro.fecha_preparado ? 'preparado' : 'en_preparacion';

        // 2. Validar ingredientes, unidad y stock disponible
        const validacion = await validarSustitucion(ingredienteOrigenId, ingredienteDestinoId, cantidadRaw, client);
        const { ingredienteOrigen, ingredienteDestino, stockOrigen, stockDestino } = validacion;
        let cantidadAplicada = round4(validacion.cantidadClamped);

        // 3. Validar tope estricto contra el requerimiento real del carro
        const cupo = await obtenerRequerimientoYCupoDestino(client, carroId, ingredienteDestinoId, estadoCarro);
        if (cupo.requerido <= EPSILON_NUM) {
            throw crearErrorHttp(
                409,
                'INGREDIENTE_NO_REQUERIDO_EN_CARRO',
                `"${ingredienteDestino.nombre}" no tiene requerimiento pendiente en el carro #${carroId}.`
            );
        }
        if (cantidadAplicada > cupo.cupo_restante + EPSILON_NUM) {
            throw crearErrorHttp(
                409,
                'EXCEDE_REQUERIMIENTO_CARRO',
                `La cantidad (${cantidadAplicada.toFixed(2)} ${ingredienteOrigen.unidad_medida}) supera el cupo restante de "${ingredienteDestino.nombre}" en este carro (${cupo.cupo_restante.toFixed(2)} de ${cupo.requerido.toFixed(2)} ${ingredienteDestino.unidad_medida}).`
            );
        }
        if (cantidadAplicada > cupo.cupo_restante) {
            cantidadAplicada = cupo.cupo_restante;
        }
        if (cantidadAplicada <= 0) {
            throw crearErrorHttp(400, 'CANTIDAD_INVALIDA', 'La cantidad efectiva a sustituir debe ser mayor a 0.');
        }

        // 4. Registrar el par de movimientos atómicos identificados por UUID
        const sustUuid = crypto.randomUUID();
        const obsEgreso = `SUSTITUCIÓN: Asignación manual para cubrir "${ingredienteDestino.nombre}" (ID: ${ingredienteDestinoId}) [SUST-UUID: ${sustUuid}]`;
        const obsIngreso = `SUSTITUCIÓN: Asignación manual desde "${ingredienteOrigen.nombre}" (ID: ${ingredienteOrigenId}) [SUST-UUID: ${sustUuid}]`;

        const resultadoEgreso = await registrarMovimientoIngrediente({
            ingrediente_id: ingredienteOrigenId,
            kilos: -cantidadAplicada,
            tipo: 'egreso',
            carro_id: carroId,
            observaciones: obsEgreso,
            stock_anterior: stockOrigen
        }, client);

        const resultadoIngreso = await registrarMovimientoIngrediente({
            ingrediente_id: ingredienteDestinoId,
            kilos: cantidadAplicada,
            tipo: 'ingreso',
            carro_id: carroId,
            observaciones: obsIngreso,
            stock_anterior: stockDestino
        }, client);

        // 5. Leer stocks post-trigger
        const postRes = await client.query(
            `SELECT id, COALESCE(stock_actual, 0)::numeric(14,4) AS stock_actual
             FROM public.ingredientes
             WHERE id = ANY($1::int[])`,
            [[ingredienteOrigenId, ingredienteDestinoId]]
        );
        const stockPostMap = new Map(postRes.rows.map(r => [Number(r.id), Number(r.stock_actual)]));
        const origenStockDespues = round4(stockPostMap.get(ingredienteOrigenId) ?? (stockOrigen - cantidadAplicada));
        const destinoStockDespues = round4(stockPostMap.get(ingredienteDestinoId) ?? (stockDestino + cantidadAplicada));

        // 6. Auditoría inmutable append-only si la tabla existe
        if (await tablaExiste(client, 'carros_cambios_consumo_log')) {
            const antesJson = [
                { ingrediente_id: ingredienteOrigenId, nombre: ingredienteOrigen.nombre, stock_antes: stockOrigen },
                { ingrediente_id: ingredienteDestinoId, nombre: ingredienteDestino.nombre, stock_antes: stockDestino, requerido_carro: cupo.requerido, ya_sustituido: cupo.ya_sustituido }
            ];
            const despuesJson = [
                { ingrediente_id: ingredienteOrigenId, nombre: ingredienteOrigen.nombre, stock_despues: origenStockDespues, barrio_a_cero: origenStockDespues <= EPSILON_STOCK },
                { ingrediente_id: ingredienteDestinoId, nombre: ingredienteDestino.nombre, stock_despues: destinoStockDespues, neto_a_pesar: Math.max(0, round4(cupo.requerido - (cupo.ya_sustituido + cantidadAplicada))) }
            ];
            const deltasJson = [
                { ingrediente_id: ingredienteOrigenId, nombre: ingredienteOrigen.nombre, unidad_medida: ingredienteOrigen.unidad_medida, delta_stock_sistema: round4(-cantidadAplicada), stock_antes: stockOrigen, stock_despues: origenStockDespues },
                { ingrediente_id: ingredienteDestinoId, nombre: ingredienteDestino.nombre, unidad_medida: ingredienteDestino.unidad_medida, delta_stock_sistema: round4(cantidadAplicada), stock_antes: stockDestino, stock_despues: destinoStockDespues }
            ];
            await client.query(
                `INSERT INTO public.carros_cambios_consumo_log
                    (carro_id, usuario_id, usuario_nombre, estado_carro, articulo_numero, alcance, motivo, antes_json, despues_json, deltas_stock_json, costo_tecnico_json)
                 VALUES ($1, $2, $3, $4, 'CARRO_INGREDIENTE', 'SUSTITUCION_REMANENTE', $5, $6::jsonb, $7::jsonb, $8::jsonb, $9::jsonb)`,
                [
                    carroId,
                    usuarioId,
                    carro.usuario_nombre || null,
                    estadoCarro,
                    motivo || `Sustitución ${ingredienteOrigen.nombre} -> ${ingredienteDestino.nombre}`,
                    JSON.stringify(antesJson),
                    JSON.stringify(despuesJson),
                    JSON.stringify(deltasJson),
                    JSON.stringify({ sust_uuid: sustUuid, barrio_a_cero: origenStockDespues <= EPSILON_STOCK })
                ]
            );
        }

        await client.query('COMMIT');

        const secO = extraerSectorInfo(ingredienteOrigen.sector_descripcion, ingredienteOrigen.sector_nombre);
        const secD = extraerSectorInfo(ingredienteDestino.sector_descripcion, ingredienteDestino.sector_nombre);
        const nuevoSustituido = round4(cupo.ya_sustituido + cantidadAplicada);
        const netoAPesar = Math.max(0, round4(cupo.requerido - nuevoSustituido));

        return {
            success: true,
            mensaje: `Se asignaron ${cantidadAplicada.toFixed(2)} ${ingredienteOrigen.unidad_medida} de "${ingredienteOrigen.nombre}" para cubrir "${ingredienteDestino.nombre}"` +
                (origenStockDespues <= EPSILON_STOCK ? ' (saldo de origen en 0).' : '.'),
            estado_carro: estadoCarro,
            sust_uuid: sustUuid,
            cantidad: cantidadAplicada,
            movimientos: {
                egreso: resultadoEgreso.id,
                ingreso: resultadoIngreso.id
            },
            origen: {
                id: ingredienteOrigenId,
                nombre: ingredienteOrigen.nombre,
                unidad_medida: ingredienteOrigen.unidad_medida,
                sector_letra: secO.etiqueta,
                stock_antes: stockOrigen,
                stock_despues: origenStockDespues,
                barrio_a_cero: origenStockDespues <= EPSILON_STOCK
            },
            destino: {
                id: ingredienteDestinoId,
                nombre: ingredienteDestino.nombre,
                unidad_medida: ingredienteDestino.unidad_medida,
                sector_letra: secD.etiqueta,
                requerido: cupo.requerido,
                sustituido_total: nuevoSustituido,
                cupo_restante: netoAPesar,
                neto_a_pesar: netoAPesar,
                stock_antes: stockDestino,
                stock_despues: destinoStockDespues
            }
        };
    } catch (error) {
        await client.query('ROLLBACK');
        console.error('❌ ERROR EN SUSTITUCIÓN - TRANSACCIÓN REVERTIDA:', error.message);
        throw error;
    } finally {
        client.release();
    }
}

/**
 * Elimina de forma determinista el par egreso/ingreso de una sustitución de ingredientes
 * (por `[SUST-UUID]`, con fallback compatible para registros históricos sin UUID).
 */
async function eliminarSustitucion(movimientoIdRaw, carroIdRaw, usuarioIdRaw = null, dbPool = pool) {
    const movimientoId = parseInt(movimientoIdRaw, 10);
    const carroId = parseInt(carroIdRaw, 10);
    const usuarioId = usuarioIdRaw !== null && usuarioIdRaw !== undefined && usuarioIdRaw !== ''
        ? parseInt(usuarioIdRaw, 10)
        : null;

    if (!Number.isInteger(movimientoId) || movimientoId <= 0 || !Number.isInteger(carroId) || carroId <= 0) {
        throw crearErrorHttp(400, 'DATOS_INVALIDOS', 'IDs de movimiento o carro inválidos.');
    }

    const poolRef = dbPool || pool;
    const client = await poolRef.connect();
    try {
        await client.query('BEGIN');

        const carroRes = await client.query(
            `SELECT cp.id, cp.usuario_id, cp.tipo_carro, cp.fecha_preparado, cp.fecha_confirmacion,
                    u.nombre_completo AS usuario_nombre
             FROM public.carros_produccion cp
             LEFT JOIN public.usuarios u ON u.id = cp.usuario_id
             WHERE cp.id = $1`,
            [carroId]
        );
        if (carroRes.rows.length === 0) {
            throw crearErrorHttp(404, 'CARRO_NO_ENCONTRADO', `Carro #${carroId} no encontrado.`);
        }
        const carro = carroRes.rows[0];
        if (usuarioId && Number(carro.usuario_id) !== usuarioId) {
            throw crearErrorHttp(403, 'CARRO_NO_PERTENECE_USUARIO', 'El carro no pertenece al usuario especificado.');
        }
        if ((carro.tipo_carro || 'interna') !== 'interna') {
            throw crearErrorHttp(409, 'SOLO_CARROS_INTERNOS', 'Solo se pueden revertir sustituciones en carros de producción interna.');
        }
        if (carro.fecha_confirmacion) {
            throw crearErrorHttp(409, 'CARRO_CONFIRMADO', 'Este carro ya fue asentado y no permite eliminar sustituciones.');
        }

        const estadoCarro = carro.fecha_preparado ? 'preparado' : 'en_preparacion';

        const egresoRes = await client.query(
            `SELECT im.id, im.ingrediente_id, im.kilos, im.observaciones, i.nombre AS origen_nombre, i.unidad_medida
             FROM public.ingredientes_movimientos im
             JOIN public.ingredientes i ON i.id = im.ingrediente_id
             WHERE im.id = $1
               AND im.carro_id = $2
               AND im.tipo = 'egreso'
               AND COALESCE(im.observaciones, '') LIKE 'SUSTITUCIÓN:%'`,
            [movimientoId, carroId]
        );
        if (egresoRes.rows.length === 0) {
            throw crearErrorHttp(404, 'SUSTITUCION_NO_ENCONTRADA', 'Movimiento de sustitución no encontrado.');
        }
        const egreso = egresoRes.rows[0];
        const cantidad = round4(Math.abs(Number(egreso.kilos || 0)));
        const sustUuid = extraerSustUuidDeObs(egreso.observaciones);
        const destinoId = extraerDestinoIdDeObs(egreso.observaciones);

        // Emparejar ingreso correspondiente: primero por UUID determinista, luego fallback legacy
        let ingreso = null;
        if (sustUuid) {
            const ingUuidRes = await client.query(
                `SELECT im.id, im.ingrediente_id, i.nombre AS destino_nombre
                 FROM public.ingredientes_movimientos im
                 JOIN public.ingredientes i ON i.id = im.ingrediente_id
                 WHERE im.carro_id = $1
                   AND im.tipo = 'ingreso'
                   AND im.observaciones LIKE $2
                 ORDER BY im.id ASC
                 LIMIT 1`,
                [carroId, `%[SUST-UUID: ${sustUuid}]%`]
            );
            ingreso = ingUuidRes.rows[0] || null;
        }

        if (!ingreso && destinoId) {
            const ingLegacyRes = await client.query(
                `SELECT im.id, im.ingrediente_id, i.nombre AS destino_nombre
                 FROM public.ingredientes_movimientos im
                 JOIN public.ingredientes i ON i.id = im.ingrediente_id
                 WHERE im.ingrediente_id = $1
                   AND im.carro_id = $2
                   AND im.tipo = 'ingreso'
                   AND ABS(im.kilos - $3) < 0.01
                   AND COALESCE(im.observaciones, '') LIKE '%SUSTITUCIÓN:%'
                   AND im.fecha >= (SELECT fecha FROM public.ingredientes_movimientos WHERE id = $4) - INTERVAL '1 minute'
                   AND im.fecha <= (SELECT fecha FROM public.ingredientes_movimientos WHERE id = $4) + INTERVAL '1 minute'
                 ORDER BY im.fecha ASC
                 LIMIT 1`,
                [destinoId, carroId, cantidad, movimientoId]
            );
            ingreso = ingLegacyRes.rows[0] || null;
        }

        if (!ingreso) {
            throw crearErrorHttp(404, 'PAR_INGRESO_NO_ENCONTRADO', 'No se encontró el movimiento de ingreso correspondiente a esta sustitución.');
        }

        // Eliminar ambos movimientos (el trigger nativo devuelve stock a origen y descuenta de destino)
        await client.query(`DELETE FROM public.ingredientes_movimientos WHERE id = $1`, [movimientoId]);
        await client.query(`DELETE FROM public.ingredientes_movimientos WHERE id = $1`, [ingreso.id]);

        if (await tablaExiste(client, 'carros_cambios_consumo_log')) {
            await client.query(
                `INSERT INTO public.carros_cambios_consumo_log
                    (carro_id, usuario_id, usuario_nombre, estado_carro, articulo_numero, alcance, motivo, antes_json, despues_json, deltas_stock_json, costo_tecnico_json)
                 VALUES ($1, $2, $3, $4, 'CARRO_INGREDIENTE', 'REVERSION_SUSTITUCION', $5, $6::jsonb, $7::jsonb, $8::jsonb, $9::jsonb)`,
                [
                    carroId,
                    usuarioId || carro.usuario_id,
                    carro.usuario_nombre || null,
                    estadoCarro,
                    `Reversión sustitución ${egreso.origen_nombre} -> ${ingreso.destino_nombre}`,
                    JSON.stringify([{ origen_id: egreso.ingrediente_id, origen_nombre: egreso.origen_nombre, destino_id: ingreso.ingrediente_id, destino_nombre: ingreso.destino_nombre, cantidad }]),
                    JSON.stringify([]),
                    JSON.stringify([
                        { ingrediente_id: egreso.ingrediente_id, nombre: egreso.origen_nombre, unidad_medida: egreso.unidad_medida, delta_stock_sistema: cantidad },
                        { ingrediente_id: ingreso.ingrediente_id, nombre: ingreso.destino_nombre, unidad_medida: egreso.unidad_medida, delta_stock_sistema: -cantidad }
                    ]),
                    JSON.stringify({ sust_uuid: sustUuid || null, egreso_eliminado: movimientoId, ingreso_eliminado: ingreso.id })
                ]
            );
        }

        await client.query('COMMIT');

        return {
            success: true,
            mensaje: 'Sustitución eliminada correctamente',
            movimientos_eliminados: {
                egreso: movimientoId,
                ingreso: ingreso.id
            }
        };
    } catch (error) {
        await client.query('ROLLBACK');
        console.error('❌ [SUSTITUCION] Error al eliminar sustitución:', error.message);
        throw error;
    } finally {
        client.release();
    }
}

module.exports = {
    extraerSectorInfo,
    obtenerIngredientesConStock,
    obtenerResumenSustitucionesCarro,
    obtenerRequerimientoYCupoDestino,
    sustituirIngrediente,
    eliminarSustitucion,
    validarSustitucion,
    normalizarUnidad
};
