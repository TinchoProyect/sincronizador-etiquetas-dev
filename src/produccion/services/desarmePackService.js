'use strict';

/**
 * Motor Atómico Compartido de Desarme Top-Down (`Pack cerrado en depósito -> Unidad suelta`).
 *
 * Reutiliza íntegramente `abrirCajaValidacion.js`, `recalcularStock.js`,
 * `public.stock_ventas_movimientos` (`apertura_caja_salida` / `apertura_caja_entrada`),
 * `public.bunker_lotes_destinos` (herencia/FIFO de lote) y `public.abrir_caja_aprendizaje`.
 *
 * Consumido por:
 *   1. `src/produccion/controllers/abrirCaja.js` (modal manual en /produccion)
 *   2. `src/produccion/services/nodosBarrialesService.js` (botón "Abrir pack ahora" en /deposito-nodos)
 *   3. `src/produccion/services/combosCompuestosService.js` (auto-desarme al despachar Canasto/Fulfillment)
 *   4. `src/facturacion/services/facturaService.js` (auto-desarme al facturar B2B — nunca en NC)
 *   5. `src/logistica/services/bunkerService.js` (validación y sincronización canónica al guardar artículo)
 */

const { validarCompatibilidadApertura } = require('../utils/abrirCajaValidacion');
const { recalcularStockConsolidado } = require('../utils/recalcularStock');
const { asegurarEsquemaDesarmePack } = require('../../shared/desarmePackSchemaHelper');

function normalizarSkuKey(sku) {
    return String(sku || '').trim().toUpperCase();
}

/**
 * Asegura la existencia de `public.abrir_caja_aprendizaje` (incluyendo `es_canonico`).
 * Se expone para ser reutilizada tanto desde Búnker como desde `abrirCaja.js`.
 */
async function ensureTablaAprendizajeBase(runner) {
    await runner.query(`
        CREATE TABLE IF NOT EXISTS public.abrir_caja_aprendizaje (
            codigo_caja VARCHAR(80) NOT NULL,
            codigo_unidad VARCHAR(80) NOT NULL,
            unidades_por_caja INTEGER NOT NULL DEFAULT 1,
            veces_usado INTEGER NOT NULL DEFAULT 1,
            ultimo_usuario_id INTEGER,
            ultima_apertura TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            es_canonico BOOLEAN NOT NULL DEFAULT false,
            CONSTRAINT abrir_caja_aprendizaje_pkey PRIMARY KEY (codigo_caja, codigo_unidad)
        )
    `);
    await runner.query(`
        ALTER TABLE public.abrir_caja_aprendizaje
            ADD COLUMN IF NOT EXISTS es_canonico BOOLEAN NOT NULL DEFAULT false
    `);
}

/**
 * Valida la configuración de vínculo Top-Down (`origen_desarme_pack_codigo` + `origen_desarme_unidades`)
 * antes de guardarla en `public.bunker_articulos`.
 */
async function validarVinculoDesarmePack(runner, {
    codigoUnidad,
    codigoPack,
    unidadesPorPack,
    kilosUnidadOverride = null,
    propsUnidadOverride = null,
    esComboUnidad = null,
    packHijoUnidad = null
} = {}) {
    await asegurarEsquemaDesarmePack(runner);

    const packClean = String(codigoPack || '').trim();
    const unidClean = String(codigoUnidad || '').trim();

    if (!packClean) {
        return { ok: true, limpiado: true, codigo_pack: null, unidades_por_pack: null };
    }

    const unitsNum = Number(unidadesPorPack);
    if (!Number.isInteger(unitsNum) || unitsNum < 2 || unitsNum > 1000) {
        return {
            ok: false,
            statusCode: 400,
            codigo: 'UNIDADES_PACK_INVALIDAS',
            mensaje: 'Las unidades por pack deben ser un número entero mayor o igual a 2.'
        };
    }

    if (unidClean && normalizarSkuKey(packClean) === normalizarSkuKey(unidClean)) {
        return {
            ok: false,
            statusCode: 400,
            codigo: 'MISMO_ARTICULO',
            mensaje: 'Un artículo no puede abastecerse desarmándose a sí mismo.'
        };
    }

    // 1. Verificar artículo destino (si ya existe en BD o vía flags enviados)
    let unidadRow = {
        articulo_id: unidClean || '__NUEVO__',
        kilos_unidad: kilosUnidadOverride !== null ? Number(kilosUnidadOverride) : 0,
        propiedades_dinamicas: propsUnidadOverride || null,
        es_combo: Boolean(esComboUnidad),
        pack_hijo_codigo: packHijoUnidad ? String(packHijoUnidad).trim() : null
    };

    if (unidClean && unidClean !== '__NUEVO__') {
        const uRes = await runner.query(
            `SELECT BTRIM(articulo_id) AS articulo_id, descripcion_generada, kilos_unidad, propiedades_dinamicas,
                    COALESCE(es_combo, false) AS es_combo,
                    NULLIF(BTRIM(COALESCE(pack_hijo_codigo, '')), '') AS pack_hijo_codigo
             FROM public.bunker_articulos
             WHERE UPPER(BTRIM(articulo_id)) = UPPER(BTRIM($1))
             LIMIT 1`,
            [unidClean]
        );
        if (uRes.rowCount > 0) {
            const dbU = uRes.rows[0];
            unidadRow = {
                articulo_id: dbU.articulo_id,
                kilos_unidad: (kilosUnidadOverride !== null && Number(kilosUnidadOverride) > 0)
                    ? Number(kilosUnidadOverride)
                    : Number(dbU.kilos_unidad || 0),
                propiedades_dinamicas: propsUnidadOverride || dbU.propiedades_dinamicas,
                es_combo: esComboUnidad !== null ? Boolean(esComboUnidad) : Boolean(dbU.es_combo),
                pack_hijo_codigo: packHijoUnidad !== null
                    ? (String(packHijoUnidad || '').trim() || null)
                    : dbU.pack_hijo_codigo
            };
        }

        // Prohibir profundidad > 1: si este artículo ya es pack origen de otros, no puede depender de otro pack
        const hijosRes = await runner.query(
            `SELECT articulo_id, descripcion_generada
             FROM public.bunker_articulos
             WHERE UPPER(BTRIM(origen_desarme_pack_codigo)) = UPPER(BTRIM($1))
               AND UPPER(BTRIM(articulo_id)) <> UPPER(BTRIM($1))
             LIMIT 3`,
            [unidClean]
        );
        if (hijosRes.rowCount > 0) {
            const lista = hijosRes.rows.map(r => `[${r.articulo_id}] ${r.descripcion_generada || ''}`.trim()).join(', ');
            return {
                ok: false,
                statusCode: 400,
                codigo: 'PROFUNDIDAD_DESARME_EXCEDIDA',
                mensaje: `No se permiten cadenas de desarme (profundidad máxima 1): [${unidClean}] ya es pack origen de ${lista}.`
            };
        }
    }

    if (unidadRow.es_combo) {
        return {
            ok: false,
            statusCode: 400,
            codigo: 'DESTINO_ES_COMBO',
            mensaje: 'Un Combo LDN 8 no puede configurarse para abastecerse por desarme de pack cerrado.'
        };
    }

    if (unidadRow.pack_hijo_codigo) {
        return {
            ok: false,
            statusCode: 400,
            codigo: 'DESTINO_ES_PACK_VIRTUAL',
            mensaje: `El artículo [${unidadRow.articulo_id}] es un Pack Virtual Bottom-Up (apunta a ${unidadRow.pack_hijo_codigo}). No se puede mezclar con desarme Top-Down.`
        };
    }

    // 2. Consultar pack origen
    const pRes = await runner.query(
        `SELECT BTRIM(ba.articulo_id) AS articulo_id,
                ba.descripcion,
                ba.descripcion_generada,
                COALESCE(ba.kilos_unidad, src.kilos_unidad, 0)::numeric AS kilos_unidad,
                COALESCE(ba.costo_base, 0)::numeric AS costo_base,
                COALESCE(ba.porcentaje_iva, 21)::numeric AS porcentaje_iva,
                COALESCE(ba.es_pack, false) AS es_pack,
                COALESCE(ba.pack_unidades, 1)::int AS pack_unidades,
                NULLIF(BTRIM(COALESCE(ba.pack_hijo_codigo, '')), '') AS pack_hijo_codigo,
                COALESCE(ba.es_combo, false) AS es_combo,
                NULLIF(BTRIM(COALESCE(ba.origen_desarme_pack_codigo, '')), '') AS origen_desarme_pack_codigo,
                ba.rubro,
                ba.sub_rubro,
                ba.alicuota_iva_compra_real,
                COALESCE(ba.compra_tiene_credito_fiscal, true) AS compra_tiene_credito_fiscal,
                COALESCE(ba.estado_fiscal_compra, 'SIN_VALIDAR') AS estado_fiscal_compra,
                COALESCE(ba.cobertura_fiscal_informal_activa, false) AS cobertura_fiscal_informal_activa,
                COALESCE(ba.cobertura_fiscal_informal_modo, 'PARIDAD_GANANCIA') AS cobertura_fiscal_informal_modo,
                ba.cobertura_fiscal_informal_pct,
                ba.propiedades_dinamicas,
                COALESCE(src.stock_consolidado, 0)::numeric AS stock_consolidado
         FROM public.bunker_articulos ba
         LEFT JOIN public.stock_real_consolidado src
           ON UPPER(BTRIM(src.articulo_numero)) = UPPER(BTRIM(ba.articulo_id))
         WHERE UPPER(BTRIM(ba.articulo_id)) = UPPER(BTRIM($1))
         LIMIT 1`,
        [packClean]
    );

    if (pRes.rowCount === 0) {
        return {
            ok: false,
            statusCode: 400,
            codigo: 'PACK_NO_ENCONTRADO',
            mensaje: `El pack origen "${packClean}" no existe en el catálogo Búnker.`
        };
    }

    const packRow = pRes.rows[0];
    if (packRow.es_combo) {
        return {
            ok: false,
            statusCode: 400,
            codigo: 'PACK_ES_COMBO',
            mensaje: `El artículo [${packRow.articulo_id}] es un Combo LDN 8 y no puede usarse como pack cerrado de desarme.`
        };
    }
    if (packRow.pack_hijo_codigo) {
        return {
            ok: false,
            statusCode: 400,
            codigo: 'PACK_ES_VIRTUAL',
            mensaje: `El artículo [${packRow.articulo_id}] es un Pack Virtual Bottom-Up (su stock deriva de ${packRow.pack_hijo_codigo}) y no puede ser origen de desarme Top-Down.`
        };
    }
    if (packRow.origen_desarme_pack_codigo) {
        return {
            ok: false,
            statusCode: 400,
            codigo: 'PROFUNDIDAD_DESARME_EXCEDIDA',
            mensaje: `No se permiten cadenas de desarme (profundidad máxima 1): [${packRow.articulo_id}] ya se abastece desde [${packRow.origen_desarme_pack_codigo}].`
        };
    }

    // 3. Coherencia Búnker y conservación de kilos (reutiliza abrirCajaValidacion)
    const validacion = validarCompatibilidadApertura(packRow, unidadRow, unitsNum);
    if (!validacion.ok) {
        return {
            ok: false,
            statusCode: 400,
            codigo: validacion.codigo,
            mensaje: validacion.mensaje,
            validacion
        };
    }

    const costoUnitarioSugerido = Number(packRow.costo_base || 0) > 0
        ? Number((Number(packRow.costo_base) / unitsNum).toFixed(2))
        : 0;

    return {
        ok: true,
        codigo: validacion.codigo,
        nivel: validacion.nivel,
        mensaje: validacion.mensaje,
        validacion,
        codigo_pack: packRow.articulo_id,
        unidades_por_pack: unitsNum,
        pack: {
            articulo_id: packRow.articulo_id,
            descripcion_generada: packRow.descripcion_generada || packRow.descripcion || packRow.articulo_id,
            kilos_unidad: Number(packRow.kilos_unidad || 0),
            costo_base: Number(packRow.costo_base || 0),
            porcentaje_iva: Number(packRow.porcentaje_iva || 21),
            pack_unidades: Number(packRow.pack_unidades || 1),
            stock_consolidado: Number(packRow.stock_consolidado || 0),
            rubro: packRow.rubro || null,
            sub_rubro: packRow.sub_rubro || null
        },
        costo_unitario_sugerido: costoUnitarioSugerido,
        fiscal_pack: {
            alicuota_iva_compra_real: packRow.alicuota_iva_compra_real,
            compra_tiene_credito_fiscal: Boolean(packRow.compra_tiene_credito_fiscal),
            estado_fiscal_compra: packRow.estado_fiscal_compra || 'SIN_VALIDAR',
            cobertura_fiscal_informal_activa: Boolean(packRow.cobertura_fiscal_informal_activa),
            cobertura_fiscal_informal_modo: packRow.cobertura_fiscal_informal_modo || 'PARIDAD_GANANCIA',
            cobertura_fiscal_informal_pct: packRow.cobertura_fiscal_informal_pct
        }
    };
}

/**
 * Sincroniza `public.abrir_caja_aprendizaje` con el vínculo canónico definido en Búnker.
 */
async function sincronizarAprendizajeCanonicoDesdeBunker(client, {
    codigoUnidad,
    codigoPack,
    unidadesPorPack
} = {}) {
    await ensureTablaAprendizajeBase(client);
    const unidClean = String(codigoUnidad || '').trim();
    const packClean = String(codigoPack || '').trim();
    const unitsNum = Number(unidadesPorPack);

    if (!unidClean) return;

    if (!packClean || !Number.isInteger(unitsNum) || unitsNum < 2) {
        await client.query(
            `UPDATE public.abrir_caja_aprendizaje
             SET es_canonico = false
             WHERE UPPER(BTRIM(codigo_unidad)) = UPPER(BTRIM($1))
               AND COALESCE(es_canonico, false) = true`,
            [unidClean]
        );
        return;
    }

    // Quitar es_canonico de vínculos previos que apuntaran a otra caja para esta unidad
    await client.query(
        `UPDATE public.abrir_caja_aprendizaje
         SET es_canonico = false
         WHERE UPPER(BTRIM(codigo_unidad)) = UPPER(BTRIM($1))
           AND UPPER(BTRIM(codigo_caja)) <> UPPER(BTRIM($2))
           AND COALESCE(es_canonico, false) = true`,
        [unidClean, packClean]
    );

    await client.query(
        `INSERT INTO public.abrir_caja_aprendizaje (
            codigo_caja, codigo_unidad, unidades_por_caja, veces_usado, es_canonico, ultima_apertura
         ) VALUES ($1, $2, $3, 1, true, NOW())
         ON CONFLICT (codigo_caja, codigo_unidad)
         DO UPDATE SET
            unidades_por_caja = EXCLUDED.unidades_por_caja,
            es_canonico = true,
            ultima_apertura = NOW()`,
        [packClean, unidClean, unitsNum]
    );
}

/**
 * Ejecuta la apertura atómica de 1..N cajas/packs cerrados en unidades sueltas
 * dentro de una transacción PostgreSQL abierta (`client`).
 */
async function ejecutarAperturaCajaTx(client, {
    codigoCaja,
    codigoUnidad,
    cantidadCajas = 1,
    unidadesPorCaja,
    cantidadUnidades = null,
    usuarioId = null,
    lote = null,
    kilosCaja = null,
    kilosUnidad = null,
    referenciaPedidoCodigo = null,
    observacionPrefijo = null,
    saltarAprendizaje = false
} = {}) {
    await ensureTablaAprendizajeBase(client);

    const cajaIn = String(codigoCaja || '').trim();
    const unidIn = String(codigoUnidad || '').trim();
    const cantCajas = Math.max(1, parseInt(cantidadCajas, 10) || 1);
    const unidPorCaja = parseInt(unidadesPorCaja, 10) > 0
        ? parseInt(unidadesPorCaja, 10)
        : (cantCajas === 1 ? (parseInt(cantidadUnidades, 10) || 0) : Math.floor((parseInt(cantidadUnidades, 10) || 0) / cantCajas));
    const totalUnidades = parseInt(cantidadUnidades, 10) > 0 && !unidadesPorCaja
        ? parseInt(cantidadUnidades, 10)
        : (cantCajas * unidPorCaja);

    if (!cajaIn || !unidIn || totalUnidades < 1 || unidPorCaja < 1) {
        const err = new Error('Faltan datos requeridos para abrir la caja (codigo_caja, codigo_unidad, unidades_por_caja).');
        err.statusCode = 400;
        err.code = 'DATOS_INCOMPLETOS';
        throw err;
    }

    if (normalizarSkuKey(cajaIn) === normalizarSkuKey(unidIn)) {
        const err = new Error('La caja de origen y la fracción destino no pueden ser el mismo artículo.');
        err.statusCode = 400;
        err.code = 'MISMO_ARTICULO';
        throw err;
    }

    // 1. Validar pertenencia a Búnker, coherencia y conservación de kilos
    const bunkerCheck = await client.query(
        `SELECT BTRIM(articulo_id) AS articulo_id, descripcion_generada, kilos_unidad, propiedades_dinamicas
         FROM public.bunker_articulos
         WHERE UPPER(BTRIM(articulo_id)) = ANY($1::text[])`,
        [[normalizarSkuKey(cajaIn), normalizarSkuKey(unidIn)]]
    );

    const mapaBunker = new Map();
    for (const r of bunkerCheck.rows) {
        mapaBunker.set(normalizarSkuKey(r.articulo_id), r);
    }

    const cajaBunkerRow = mapaBunker.get(normalizarSkuKey(cajaIn));
    const unidBunkerRow = mapaBunker.get(normalizarSkuKey(unidIn));

    if (!cajaBunkerRow) {
        const err = new Error(`La caja ${cajaIn} no pertenece al catálogo activo de Búnker.`);
        err.statusCode = 400;
        err.code = 'CAJA_NO_ENCONTRADA';
        throw err;
    }
    if (!unidBunkerRow) {
        const err = new Error(`El artículo destino ${unidIn} no pertenece al catálogo activo de Búnker.`);
        err.statusCode = 400;
        err.code = 'UNIDAD_NO_ENCONTRADA';
        throw err;
    }

    const cajaSkuExacto = cajaBunkerRow.articulo_id;
    const unidSkuExacto = unidBunkerRow.articulo_id;

    const kilosCajaValidar = parseFloat(cajaBunkerRow.kilos_unidad) > 0
        ? parseFloat(cajaBunkerRow.kilos_unidad)
        : (parseFloat(kilosCaja) || 0);
    const kilosUnidValidar = parseFloat(unidBunkerRow.kilos_unidad) > 0
        ? parseFloat(unidBunkerRow.kilos_unidad)
        : (parseFloat(kilosUnidad) || 0);

    const validacion = validarCompatibilidadApertura(
        {
            articulo_id: cajaSkuExacto,
            kilos_unidad: kilosCajaValidar,
            propiedades_dinamicas: cajaBunkerRow.propiedades_dinamicas
        },
        {
            articulo_id: unidSkuExacto,
            kilos_unidad: kilosUnidValidar,
            propiedades_dinamicas: unidBunkerRow.propiedades_dinamicas
        },
        unidPorCaja
    );

    if (!validacion.ok) {
        const err = new Error(validacion.mensaje);
        err.statusCode = 400;
        err.code = validacion.codigo;
        err.validacion = validacion;
        throw err;
    }

    // 2. Bloquear ambos SKUs en stock_real_consolidado en orden alfabético determinista (evita deadlocks)
    const keysOrdenadas = [normalizarSkuKey(cajaSkuExacto), normalizarSkuKey(unidSkuExacto)].sort();
    const lockRes = await client.query(
        `SELECT articulo_numero, descripcion, stock_consolidado
         FROM public.stock_real_consolidado
         WHERE UPPER(BTRIM(articulo_numero)) = ANY($1::text[])
         ORDER BY UPPER(BTRIM(articulo_numero)) ASC
         FOR UPDATE`,
        [keysOrdenadas]
    );
    const stockCajaRow = lockRes.rows.find(r => normalizarSkuKey(r.articulo_numero) === normalizarSkuKey(cajaSkuExacto));
    if (!stockCajaRow) {
        const err = new Error(`La caja ${cajaSkuExacto} no posee registro de stock consolidado`);
        err.statusCode = 400;
        err.code = 'STOCK_CAJA_NO_EXISTE';
        throw err;
    }

    const stockCaja = parseFloat(stockCajaRow.stock_consolidado) || 0;
    if (stockCaja < cantCajas) {
        const err = new Error(`Stock insuficiente de caja ${cajaSkuExacto}. Disponible: ${stockCaja.toFixed(2)}, solicitado abrir: ${cantCajas}`);
        err.statusCode = 400;
        err.code = 'STOCK_CAJA_INSUFICIENTE';
        throw err;
    }

    const kilosCajaFinal = parseFloat(kilosCaja) > 0
        ? parseFloat(kilosCaja)
        : (parseFloat(cajaBunkerRow.kilos_unidad) || 0);
    const kilosUnidadFinal = parseFloat(kilosUnidad) > 0
        ? parseFloat(kilosUnidad)
        : (parseFloat(unidBunkerRow.kilos_unidad) || 0);

    const prefijo = observacionPrefijo ? `${String(observacionPrefijo).trim()} ` : '';
    const loteClean = lote ? String(lote).trim() : null;
    const obsEntrada = `${prefijo}${cantCajas > 1
        ? `Apertura de ${cantCajas} cajas ${cajaSkuExacto} (${unidPorCaja} un/caja)${loteClean ? ' - Lote: ' + loteClean : ''}`
        : `Apertura de caja ${cajaSkuExacto}${loteClean ? ' - Lote: ' + loteClean : ''}`}`;
    const obsSalida = `${prefijo}${cantCajas > 1
        ? `Desempacadas ${cantCajas} cajas (${unidPorCaja} un/caja = ${totalUnidades} un.) de ${unidSkuExacto}${loteClean ? ' - Lote: ' + loteClean : ''}`
        : `Desempacada en ${totalUnidades} un. de ${unidSkuExacto}${loteClean ? ' - Lote: ' + loteClean : ''}`}`;

    const usuarioIdVal = usuarioId && Number.isInteger(Number(usuarioId)) && Number(usuarioId) > 0
        ? Number(usuarioId)
        : null;
    const refPedidoVal = referenciaPedidoCodigo ? String(referenciaPedidoCodigo).trim() : null;

    // 3. Registrar ENTRADA de unidades (tipo='apertura_caja_entrada', origen_ingreso=codigo_caja)
    const entradaResult = await client.query(
        `INSERT INTO public.stock_ventas_movimientos (
            articulo_numero, codigo_barras, kilos, cantidad, tipo, origen_ingreso,
            usuario_id, fecha, carro_id, observaciones, referencia_pedido_codigo
         ) VALUES ($1, NULL, $2, $3, 'apertura_caja_entrada', $4, $5, NOW(), NULL, $6, $7)
         RETURNING id`,
        [unidSkuExacto, kilosUnidadFinal, totalUnidades, cajaSkuExacto, usuarioIdVal, obsEntrada, refPedidoVal]
    );
    const movimientoEntradaId = entradaResult.rows[0].id;

    // 4. Registrar SALIDA de cajas padre (tipo='apertura_caja_salida', origen_ingreso=codigo_unidad)
    const salidaResult = await client.query(
        `INSERT INTO public.stock_ventas_movimientos (
            articulo_numero, codigo_barras, kilos, cantidad, tipo, origen_ingreso,
            usuario_id, fecha, carro_id, observaciones, referencia_pedido_codigo
         ) VALUES ($1, NULL, $2, $3, 'apertura_caja_salida', $4, $5, NOW(), NULL, $6, $7)
         RETURNING id`,
        [cajaSkuExacto, kilosCajaFinal, -cantCajas, unidSkuExacto, usuarioIdVal, obsSalida, refPedidoVal]
    );
    const movimientoSalidaId = salidaResult.rows[0].id;

    // 5. Descontar bunker_lotes_destinos de la caja padre (lote indicado primero, luego FIFO)
    let loteEfectivo = loteClean;
    try {
        await client.query('SAVEPOINT sp_lote_desarme');
        let cajasRestantesLote = cantCajas;

        if (loteClean && cajasRestantesLote > 0) {
            const lotesCoincidentes = await client.query(
                `SELECT d.id, v.lote_codigo_corto, (d.cantidad_asignada - COALESCE(d.cantidad_abierta, 0)) AS disponibles
                 FROM public.bunker_lotes_destinos d
                 JOIN public.bunker_lotes_vinculos v ON d.vinculo_id = v.id
                 WHERE (d.tipo_destino = 'ARTICULO_BUNKER' OR d.tipo_destino = 'BUNKER')
                   AND UPPER(BTRIM(d.destino_id)) = UPPER(BTRIM($1))
                   AND (
                       UPPER(BTRIM(COALESCE(v.lote_codigo_corto, ''))) = UPPER(BTRIM($2))
                       OR UPPER(BTRIM(COALESCE(v.lote_id_supabase, ''))) = UPPER(BTRIM($2))
                       OR UPPER(LEFT(BTRIM(COALESCE(v.lote_id_supabase, '')), 8)) = UPPER(BTRIM($2))
                   )
                   AND (d.cantidad_asignada - COALESCE(d.cantidad_abierta, 0)) > 0
                 ORDER BY v.fecha_vinculacion ASC
                 FOR UPDATE OF d`,
                [cajaSkuExacto, loteClean]
            );

            for (const row of lotesCoincidentes.rows) {
                if (cajasRestantesLote <= 0) break;
                const consumir = Math.min(cajasRestantesLote, parseFloat(row.disponibles) || 0);
                if (consumir > 0) {
                    await client.query(
                        `UPDATE public.bunker_lotes_destinos
                         SET cantidad_abierta = COALESCE(cantidad_abierta, 0) + $1
                         WHERE id = $2`,
                        [consumir, row.id]
                    );
                    cajasRestantesLote -= consumir;
                }
            }
        }

        if (cajasRestantesLote > 0) {
            const lotesFifo = await client.query(
                `SELECT d.id, v.lote_codigo_corto, (d.cantidad_asignada - COALESCE(d.cantidad_abierta, 0)) AS disponibles
                 FROM public.bunker_lotes_destinos d
                 JOIN public.bunker_lotes_vinculos v ON d.vinculo_id = v.id
                 WHERE (d.tipo_destino = 'ARTICULO_BUNKER' OR d.tipo_destino = 'BUNKER')
                   AND UPPER(BTRIM(d.destino_id)) = UPPER(BTRIM($1))
                   AND (d.cantidad_asignada - COALESCE(d.cantidad_abierta, 0)) > 0
                 ORDER BY v.fecha_vinculacion ASC
                 FOR UPDATE OF d`,
                [cajaSkuExacto]
            );

            for (const row of lotesFifo.rows) {
                if (cajasRestantesLote <= 0) break;
                const consumir = Math.min(cajasRestantesLote, parseFloat(row.disponibles) || 0);
                if (consumir > 0) {
                    await client.query(
                        `UPDATE public.bunker_lotes_destinos
                         SET cantidad_abierta = COALESCE(cantidad_abierta, 0) + $1
                         WHERE id = $2`,
                        [consumir, row.id]
                    );
                    if (!loteEfectivo && row.lote_codigo_corto) {
                        loteEfectivo = String(row.lote_codigo_corto).trim();
                    }
                    cajasRestantesLote -= consumir;
                }
            }
        }

        await client.query('RELEASE SAVEPOINT sp_lote_desarme');
    } catch (loteErr) {
        await client.query('ROLLBACK TO SAVEPOINT sp_lote_desarme').catch(() => {});
        console.warn('⚠️ [DESARME-PACK] Registro en bunker_lotes_destinos omitido:', loteErr.message);
    }

    // 6. Actualizar stock_real_consolidado (+totalUnidades en unidad, -cantCajas en caja)
    await client.query(
        `INSERT INTO public.stock_real_consolidado (
            articulo_numero, descripcion, stock_movimientos, stock_lomasoft, stock_ajustes,
            stock_consolidado, ultima_actualizacion
         ) VALUES ($1, $2, $3, 0, 0, $3, NOW())
         ON CONFLICT (articulo_numero)
         DO UPDATE SET
            stock_movimientos = COALESCE(public.stock_real_consolidado.stock_movimientos, 0) + $3,
            ultima_actualizacion = NOW()`,
        [unidSkuExacto, unidBunkerRow.descripcion_generada || unidSkuExacto, totalUnidades]
    );

    await client.query(
        `UPDATE public.stock_real_consolidado
         SET stock_movimientos = COALESCE(stock_movimientos, 0) - $2,
             ultima_actualizacion = NOW()
         WHERE BTRIM(articulo_numero) = BTRIM($1)`,
        [stockCajaRow.articulo_numero, cantCajas]
    );

    // 7. Recalcular stock_consolidado para ambos artículos
    await recalcularStockConsolidado(client, [unidSkuExacto, stockCajaRow.articulo_numero]);

    // 8. Persistir aprendizaje automático Caja -> Unidad (preservando es_canonico)
    if (!saltarAprendizaje && validacion.ok) {
        await client.query(
            `INSERT INTO public.abrir_caja_aprendizaje (
                codigo_caja, codigo_unidad, unidades_por_caja, veces_usado, ultimo_usuario_id, ultima_apertura
             ) VALUES ($1, $2, $3, $4, $5, NOW())
             ON CONFLICT (codigo_caja, codigo_unidad)
             DO UPDATE SET
                unidades_por_caja = EXCLUDED.unidades_por_caja,
                veces_usado = public.abrir_caja_aprendizaje.veces_usado + EXCLUDED.veces_usado,
                ultimo_usuario_id = COALESCE(EXCLUDED.ultimo_usuario_id, public.abrir_caja_aprendizaje.ultimo_usuario_id),
                es_canonico = public.abrir_caja_aprendizaje.es_canonico,
                ultima_apertura = NOW()`,
            [cajaSkuExacto, unidSkuExacto, unidPorCaja, cantCajas, usuarioIdVal]
        );
    }

    // 9. Leer stocks actualizados
    const nuevosStocksRes = await client.query(
        `SELECT BTRIM(articulo_numero) AS articulo_numero,
                ROUND(CAST(COALESCE(stock_consolidado, 0) AS NUMERIC), 2) AS stock_actual
         FROM public.stock_real_consolidado
         WHERE UPPER(BTRIM(articulo_numero)) = ANY($1::text[])`,
        [keysOrdenadas]
    );

    const mapaNuevosStocks = {};
    for (const r of nuevosStocksRes.rows) {
        mapaNuevosStocks[r.articulo_numero] = parseFloat(r.stock_actual);
    }

    return {
        entrada_id: movimientoEntradaId,
        salida_id: movimientoSalidaId,
        codigo_caja: cajaSkuExacto,
        codigo_unidad: unidSkuExacto,
        cantidad_cajas: cantCajas,
        unidades_por_caja: unidPorCaja,
        cantidad_unidades: totalUnidades,
        lote: loteEfectivo || null,
        stocks_actualizados: mapaNuevosStocks,
        validacion
    };
}

/**
 * Red de seguridad atómica al egresar:
 * Si `skuUnidad` tiene configurado `origen_desarme_pack_codigo` + `origen_desarme_unidades >= 2`
 * y su stock físico suelto actual es menor a `cantidadRequerida`, abre automáticamente los packs
 * mínimos necesarios (`MIN(stock_packs, CEIL(faltante / factor))`) dentro de la misma transacción.
 */
async function autoDesarmarPackSiFaltaStockTx(client, {
    skuUnidad,
    cantidadRequerida,
    referenciaPedidoCodigo = null,
    origenContexto = 'despacho',
    usuarioId = null
} = {}) {
    await asegurarEsquemaDesarmePack(client);

    const skuKey = normalizarSkuKey(skuUnidad);
    const cantReq = Number(cantidadRequerida || 0);
    if (!skuKey || cantReq <= 0) {
        return { desarmado: false, motivo: 'parametros_invalidos' };
    }

    const cfgRes = await client.query(
        `SELECT BTRIM(articulo_id) AS articulo_id,
                NULLIF(BTRIM(COALESCE(origen_desarme_pack_codigo, '')), '') AS pack_codigo,
                COALESCE(origen_desarme_unidades, 0)::int AS pack_unidades
         FROM public.bunker_articulos
         WHERE UPPER(BTRIM(articulo_id)) = $1
         LIMIT 1`,
        [skuKey]
    );
    if (cfgRes.rowCount === 0) {
        return { desarmado: false, motivo: 'sin_config_bunker' };
    }
    const cfg = cfgRes.rows[0];
    if (!cfg.pack_codigo || cfg.pack_unidades < 2) {
        return { desarmado: false, motivo: 'sin_origen_desarme' };
    }

    const packKey = normalizarSkuKey(cfg.pack_codigo);
    const keysOrdenadas = [skuKey, packKey].sort();
    const lockRes = await client.query(
        `SELECT articulo_numero, COALESCE(stock_consolidado, 0)::numeric AS stock_consolidado
         FROM public.stock_real_consolidado
         WHERE UPPER(BTRIM(articulo_numero)) = ANY($1::text[])
         ORDER BY UPPER(BTRIM(articulo_numero)) ASC
         FOR UPDATE`,
        [keysOrdenadas]
    );

    const rowU = lockRes.rows.find(r => normalizarSkuKey(r.articulo_numero) === skuKey);
    const rowP = lockRes.rows.find(r => normalizarSkuKey(r.articulo_numero) === packKey);

    const stockSuelto = Number(rowU?.stock_consolidado || 0);
    if (stockSuelto >= cantReq - 1e-6) {
        return {
            desarmado: false,
            motivo: 'stock_suelto_suficiente',
            stock_suelto: stockSuelto,
            codigo_unidad: cfg.articulo_id,
            codigo_caja: cfg.pack_codigo
        };
    }

    const faltante = cantReq - Math.max(0, stockSuelto);
    const stockPacks = Math.floor(Math.max(0, Number(rowP?.stock_consolidado || 0)));
    if (stockPacks <= 0) {
        return {
            desarmado: false,
            motivo: 'sin_packs_disponibles',
            stock_suelto: stockSuelto,
            stock_packs: 0,
            codigo_unidad: cfg.articulo_id,
            codigo_caja: cfg.pack_codigo
        };
    }

    const packsNecesarios = Math.min(stockPacks, Math.ceil((faltante - 1e-6) / cfg.pack_unidades));
    if (packsNecesarios <= 0) {
        return { desarmado: false, motivo: 'sin_packs_necesarios' };
    }

    const resApertura = await ejecutarAperturaCajaTx(client, {
        codigoCaja: cfg.pack_codigo,
        codigoUnidad: cfg.articulo_id,
        cantidadCajas: packsNecesarios,
        unidadesPorCaja: cfg.pack_unidades,
        usuarioId,
        referenciaPedidoCodigo,
        observacionPrefijo: `[AUTO-DESARME ${String(origenContexto || 'despacho').trim()}]`,
        saltarAprendizaje: true
    });

    return {
        desarmado: true,
        ...resApertura
    };
}

/**
 * Ejecuta el ARMADO inverso atómico de 1..N cajas cerradas a partir de unidades sueltas
 * (`N unidades sueltas -> +K cajas cerradas`) dentro de una transacción PostgreSQL abierta (`client`).
 * Además limpia quirúrgicamente `es_pack = true` accidental en la caja si apuntaba a la misma fracción.
 */
async function ejecutarArmadoCajaTx(client, {
    codigoCaja,
    codigoUnidad,
    cantidadCajas = 1,
    unidadesPorCaja,
    usuarioId = null,
    lote = null,
    kilosCaja = null,
    kilosUnidad = null,
    referenciaPedidoCodigo = null,
    observacionPrefijo = null,
    saltarAprendizaje = false,
    limpiarPackVirtualSiCoincide = true
} = {}) {
    await ensureTablaAprendizajeBase(client);

    const cajaIn = String(codigoCaja || '').trim();
    const unidIn = String(codigoUnidad || '').trim();
    const cantCajas = Math.max(1, parseInt(cantidadCajas, 10) || 1);
    const unidPorCaja = parseInt(unidadesPorCaja, 10) || 0;
    const totalUnidades = cantCajas * unidPorCaja;

    if (!cajaIn || !unidIn || totalUnidades < 1 || unidPorCaja < 1) {
        const err = new Error('Faltan datos requeridos para armar la caja (codigo_caja, codigo_unidad, unidades_por_caja).');
        err.statusCode = 400;
        err.code = 'DATOS_INCOMPLETOS';
        throw err;
    }

    if (normalizarSkuKey(cajaIn) === normalizarSkuKey(unidIn)) {
        const err = new Error('La caja destino y la fracción origen no pueden ser el mismo artículo.');
        err.statusCode = 400;
        err.code = 'MISMO_ARTICULO';
        throw err;
    }

    // 1. Validar pertenencia a Búnker y compatibilidad física (conservación exacta de kilos + atributos)
    const bunkerCheck = await client.query(
        `SELECT BTRIM(ba.articulo_id) AS articulo_id, ba.descripcion_generada, ba.codigo_barras,
                ba.kilos_unidad, ba.propiedades_dinamicas,
                COALESCE(ba.es_pack, false) AS ba_es_pack,
                NULLIF(BTRIM(COALESCE(ba.pack_hijo_codigo, '')), '') AS ba_pack_hijo_codigo,
                COALESCE(NULLIF(BTRIM(a.codigo_barras), ''), NULLIF(BTRIM(ba.codigo_barras), '')) AS effective_barcode
         FROM public.bunker_articulos ba
         LEFT JOIN public.articulos a ON UPPER(BTRIM(a.numero)) = UPPER(BTRIM(ba.articulo_id))
         WHERE UPPER(BTRIM(ba.articulo_id)) = ANY($1::text[])`,
        [[normalizarSkuKey(cajaIn), normalizarSkuKey(unidIn)]]
    );

    const mapaBunker = new Map();
    for (const r of bunkerCheck.rows) mapaBunker.set(normalizarSkuKey(r.articulo_id), r);

    const cajaBunkerRow = mapaBunker.get(normalizarSkuKey(cajaIn));
    const unidBunkerRow = mapaBunker.get(normalizarSkuKey(unidIn));

    if (!cajaBunkerRow) {
        const err = new Error(`La caja ${cajaIn} no pertenece al catálogo activo de Búnker.`);
        err.statusCode = 400;
        err.code = 'CAJA_NO_ENCONTRADA';
        throw err;
    }
    if (!unidBunkerRow) {
        const err = new Error(`La fracción ${unidIn} no pertenece al catálogo activo de Búnker.`);
        err.statusCode = 400;
        err.code = 'UNIDAD_NO_ENCONTRADA';
        throw err;
    }

    const cajaSkuExacto = cajaBunkerRow.articulo_id;
    const unidSkuExacto = unidBunkerRow.articulo_id;
    const unidBarcode = unidBunkerRow.effective_barcode || '';

    const kilosCajaValidar = parseFloat(cajaBunkerRow.kilos_unidad) > 0
        ? parseFloat(cajaBunkerRow.kilos_unidad)
        : (parseFloat(kilosCaja) || 0);
    const kilosUnidValidar = parseFloat(unidBunkerRow.kilos_unidad) > 0
        ? parseFloat(unidBunkerRow.kilos_unidad)
        : (parseFloat(kilosUnidad) || 0);

    const validacion = validarCompatibilidadApertura(
        { articulo_id: cajaSkuExacto, kilos_unidad: kilosCajaValidar, propiedades_dinamicas: cajaBunkerRow.propiedades_dinamicas },
        { articulo_id: unidSkuExacto, kilos_unidad: kilosUnidValidar, propiedades_dinamicas: unidBunkerRow.propiedades_dinamicas },
        unidPorCaja
    );
    if (!validacion.ok) {
        const err = new Error(validacion.mensaje);
        err.statusCode = 400;
        err.code = validacion.codigo;
        err.validacion = validacion;
        throw err;
    }

    // 2. Bloquear ambos SKUs en stock_real_consolidado en orden determinista
    const keysOrdenadas = [normalizarSkuKey(cajaSkuExacto), normalizarSkuKey(unidSkuExacto)].sort();
    const lockRes = await client.query(
        `SELECT articulo_numero, descripcion, stock_consolidado,
                COALESCE(es_pack, false) AS es_pack,
                NULLIF(BTRIM(COALESCE(pack_hijo_codigo, '')), '') AS pack_hijo_codigo
         FROM public.stock_real_consolidado
         WHERE UPPER(BTRIM(articulo_numero)) = ANY($1::text[])
         ORDER BY UPPER(BTRIM(articulo_numero)) ASC
         FOR UPDATE`,
        [keysOrdenadas]
    );
    const stockUnidRow = lockRes.rows.find(r => normalizarSkuKey(r.articulo_numero) === normalizarSkuKey(unidSkuExacto));
    const stockCajaRow = lockRes.rows.find(r => normalizarSkuKey(r.articulo_numero) === normalizarSkuKey(cajaSkuExacto));
    const stockUnid = parseFloat(stockUnidRow?.stock_consolidado || 0);

    if (stockUnid < totalUnidades - 1e-6) {
        const err = new Error(`Stock insuficiente de fracción ${unidSkuExacto}. Disponible: ${stockUnid.toFixed(2)}, necesario para armar ${cantCajas} caja(s): ${totalUnidades}.`);
        err.statusCode = 400;
        err.code = 'STOCK_UNIDAD_INSUFICIENTE';
        throw err;
    }

    // 3. Saneamiento quirúrgico de es_pack accidental si la caja apuntaba como pack virtual a esta misma fracción
    let packVirtualLimpiado = false;
    const hijoMatches = (val) => {
        if (!val) return false;
        const v = String(val).trim().toUpperCase();
        return v === normalizarSkuKey(unidSkuExacto) || (unidBarcode && v === unidBarcode.toUpperCase());
    };
    const srcEsPackAccidental = Boolean(stockCajaRow?.es_pack) && hijoMatches(stockCajaRow?.pack_hijo_codigo);
    const baEsPackAccidental = Boolean(cajaBunkerRow?.ba_es_pack) && hijoMatches(cajaBunkerRow?.ba_pack_hijo_codigo);
    if (limpiarPackVirtualSiCoincide && (srcEsPackAccidental || baEsPackAccidental)) {
        await client.query(
            `UPDATE public.stock_real_consolidado
             SET es_pack = FALSE,
                 pack_hijo_codigo = NULL,
                 ultima_actualizacion = NOW()
             WHERE UPPER(BTRIM(articulo_numero)) = UPPER(BTRIM($1))`,
            [cajaSkuExacto]
        );
        await client.query(
            `UPDATE public.bunker_articulos
             SET es_pack = FALSE,
                 pack_hijo_codigo = NULL,
                 pack_unidades = $2
             WHERE UPPER(BTRIM(articulo_id)) = UPPER(BTRIM($1))`,
            [cajaSkuExacto, unidPorCaja]
        );
        packVirtualLimpiado = true;
    }

    const kilosCajaFinal = parseFloat(kilosCaja) > 0 ? parseFloat(kilosCaja) : (parseFloat(cajaBunkerRow.kilos_unidad) || 0);
    const kilosUnidadFinal = parseFloat(kilosUnidad) > 0 ? parseFloat(kilosUnidad) : (parseFloat(unidBunkerRow.kilos_unidad) || 0);
    const prefijo = observacionPrefijo ? `${String(observacionPrefijo).trim()} ` : '';
    const loteClean = lote ? String(lote).trim() : null;
    const obsSalida = `${prefijo}Empacadas ${totalUnidades} un. en ${cantCajas} caja(s) ${cajaSkuExacto}${loteClean ? ' - Lote: ' + loteClean : ''}${packVirtualLimpiado ? ' [Pack virtual limpiado]' : ''}`;
    const obsEntrada = `${prefijo}Armado de ${cantCajas} caja(s) desde ${totalUnidades} un. de ${unidSkuExacto}${loteClean ? ' - Lote: ' + loteClean : ''}${packVirtualLimpiado ? ' [Pack virtual limpiado]' : ''}`;
    const usuarioIdVal = usuarioId && Number.isInteger(Number(usuarioId)) && Number(usuarioId) > 0 ? Number(usuarioId) : null;
    const refPedidoVal = referenciaPedidoCodigo ? String(referenciaPedidoCodigo).trim() : null;

    // 4. Registrar SALIDA de unidades sueltas y ENTRADA de cajas cerradas
    const salidaRes = await client.query(
        `INSERT INTO public.stock_ventas_movimientos (
            articulo_numero, codigo_barras, kilos, cantidad, tipo, origen_ingreso,
            usuario_id, fecha, carro_id, observaciones, referencia_pedido_codigo
         ) VALUES ($1, NULL, $2, $3, 'armado_caja_salida', $4, $5, NOW(), NULL, $6, $7)
         RETURNING id`,
        [unidSkuExacto, kilosUnidadFinal, -totalUnidades, cajaSkuExacto, usuarioIdVal, obsSalida, refPedidoVal]
    );
    const entradaRes = await client.query(
        `INSERT INTO public.stock_ventas_movimientos (
            articulo_numero, codigo_barras, kilos, cantidad, tipo, origen_ingreso,
            usuario_id, fecha, carro_id, observaciones, referencia_pedido_codigo
         ) VALUES ($1, NULL, $2, $3, 'armado_caja_entrada', $4, $5, NOW(), NULL, $6, $7)
         RETURNING id`,
        [cajaSkuExacto, kilosCajaFinal, cantCajas, unidSkuExacto, usuarioIdVal, obsEntrada, refPedidoVal]
    );

    // 5. Reintegrar cantidad_abierta en bunker_lotes_destinos si había cajas abiertas del mismo lote / padre
    try {
        await client.query('SAVEPOINT sp_lote_armado');
        let cajasRestantes = cantCajas;
        if (loteClean && cajasRestantes > 0) {
            const lMatch = await client.query(
                `SELECT d.id, COALESCE(d.cantidad_abierta, 0) AS abiertas
                 FROM public.bunker_lotes_destinos d
                 JOIN public.bunker_lotes_vinculos v ON d.vinculo_id = v.id
                 WHERE (d.tipo_destino = 'ARTICULO_BUNKER' OR d.tipo_destino = 'BUNKER')
                   AND UPPER(BTRIM(d.destino_id)) = UPPER(BTRIM($1))
                   AND COALESCE(d.cantidad_abierta, 0) > 0
                   AND (
                       UPPER(BTRIM(COALESCE(v.lote_codigo_corto, ''))) = UPPER(BTRIM($2))
                       OR UPPER(LEFT(BTRIM(COALESCE(v.lote_id_supabase, '')), 8)) = UPPER(BTRIM($2))
                   )
                 ORDER BY v.fecha_vinculacion DESC
                 FOR UPDATE OF d`,
                [cajaSkuExacto, loteClean]
            );
            for (const row of lMatch.rows) {
                if (cajasRestantes <= 0) break;
                const rest = Math.min(cajasRestantes, parseFloat(row.abiertas) || 0);
                if (rest > 0) {
                    await client.query(
                        `UPDATE public.bunker_lotes_destinos SET cantidad_abierta = GREATEST(0, COALESCE(cantidad_abierta, 0) - $1) WHERE id = $2`,
                        [rest, row.id]
                    );
                    cajasRestantes -= rest;
                }
            }
        }
        await client.query('RELEASE SAVEPOINT sp_lote_armado');
    } catch (lErr) {
        await client.query('ROLLBACK TO SAVEPOINT sp_lote_armado').catch(() => {});
        console.warn('⚠️ [ARMADO-CAJA] Ajuste de bunker_lotes_destinos omitido:', lErr.message);
    }

    // 6. Actualizar stock_real_consolidado (-totalUnidades en fracción, +cantCajas en caja)
    await client.query(
        `UPDATE public.stock_real_consolidado
         SET stock_movimientos = COALESCE(stock_movimientos, 0) - $2,
             ultima_actualizacion = NOW()
         WHERE UPPER(BTRIM(articulo_numero)) = UPPER(BTRIM($1))`,
        [unidSkuExacto, totalUnidades]
    );
    await client.query(
        `INSERT INTO public.stock_real_consolidado (
            articulo_numero, descripcion, stock_movimientos, stock_lomasoft, stock_ajustes,
            stock_consolidado, ultima_actualizacion
         ) VALUES ($1, $2, $3, 0, 0, $3, NOW())
         ON CONFLICT (articulo_numero)
         DO UPDATE SET
            stock_movimientos = COALESCE(public.stock_real_consolidado.stock_movimientos, 0) + $3,
            ultima_actualizacion = NOW()`,
        [cajaSkuExacto, cajaBunkerRow.descripcion_generada || cajaSkuExacto, cantCajas]
    );

    await recalcularStockConsolidado(client, [unidSkuExacto, cajaSkuExacto]);

    // 7. Compartir aprendizaje Caja <-> Fracción
    if (!saltarAprendizaje && validacion.ok) {
        await client.query(
            `INSERT INTO public.abrir_caja_aprendizaje (
                codigo_caja, codigo_unidad, unidades_por_caja, veces_usado, ultimo_usuario_id, ultima_apertura
             ) VALUES ($1, $2, $3, $4, $5, NOW())
             ON CONFLICT (codigo_caja, codigo_unidad)
             DO UPDATE SET
                unidades_por_caja = EXCLUDED.unidades_por_caja,
                veces_usado = public.abrir_caja_aprendizaje.veces_usado + EXCLUDED.veces_usado,
                ultimo_usuario_id = COALESCE(EXCLUDED.ultimo_usuario_id, public.abrir_caja_aprendizaje.ultimo_usuario_id),
                es_canonico = public.abrir_caja_aprendizaje.es_canonico,
                ultima_apertura = NOW()`,
            [cajaSkuExacto, unidSkuExacto, unidPorCaja, cantCajas, usuarioIdVal]
        );
    }

    const nuevosStocksRes = await client.query(
        `SELECT BTRIM(articulo_numero) AS articulo_numero,
                ROUND(CAST(COALESCE(stock_consolidado, 0) AS NUMERIC), 2) AS stock_actual
         FROM public.stock_real_consolidado
         WHERE UPPER(BTRIM(articulo_numero)) = ANY($1::text[])`,
        [keysOrdenadas]
    );
    const mapaNuevosStocks = {};
    for (const r of nuevosStocksRes.rows) mapaNuevosStocks[r.articulo_numero] = parseFloat(r.stock_actual);

    return {
        entrada_id: entradaRes.rows[0].id,
        salida_id: salidaRes.rows[0].id,
        codigo_caja: cajaSkuExacto,
        codigo_unidad: unidSkuExacto,
        cantidad_cajas: cantCajas,
        unidades_por_caja: unidPorCaja,
        cantidad_unidades: totalUnidades,
        lote: loteClean || null,
        pack_virtual_limpiado: packVirtualLimpiado,
        stocks_actualizados: mapaNuevosStocks,
        validacion
    };
}

/**
 * Quita quirúrgicamente una marca `es_pack = true` / `pack_hijo_codigo` accidental
 * sin mover `stock_movimientos` ni `stock_consolidado`.
 */
async function limpiarPackVirtualAccidentalTx(client, { codigoCaja } = {}) {
    const cajaClean = String(codigoCaja || '').trim();
    if (!cajaClean) {
        const err = new Error('Debe indicar codigo_caja.');
        err.statusCode = 400;
        throw err;
    }

    const srcRes = await client.query(
        `UPDATE public.stock_real_consolidado
         SET es_pack = FALSE,
             pack_hijo_codigo = NULL,
             ultima_actualizacion = NOW()
         WHERE UPPER(BTRIM(articulo_numero)) = UPPER(BTRIM($1))
         RETURNING articulo_numero, ROUND(CAST(COALESCE(stock_consolidado, 0) AS NUMERIC), 2) AS stock_actual`,
        [cajaClean]
    );

    const aprRes = await client.query(
        `SELECT unidades_por_caja FROM public.abrir_caja_aprendizaje
         WHERE UPPER(BTRIM(codigo_caja)) = UPPER(BTRIM($1))
         ORDER BY COALESCE(es_canonico, false) DESC, veces_usado DESC LIMIT 1`,
        [cajaClean]
    );
    const keepUnid = aprRes.rows[0]?.unidades_por_caja || null;

    await client.query(
        `UPDATE public.bunker_articulos
         SET es_pack = FALSE,
             pack_hijo_codigo = NULL,
             pack_unidades = COALESCE($2, pack_unidades)
         WHERE UPPER(BTRIM(articulo_id)) = UPPER(BTRIM($1))`,
        [cajaClean, keepUnid]
    );

    return {
        codigo_caja: srcRes.rows[0]?.articulo_numero || cajaClean,
        stock_actual: srcRes.rows[0] ? parseFloat(srcRes.rows[0].stock_actual) : null,
        pack_virtual_limpiado: true
    };
}

module.exports = {
    ensureTablaAprendizajeBase,
    validarVinculoDesarmePack,
    sincronizarAprendizajeCanonicoDesdeBunker,
    ejecutarAperturaCajaTx,
    ejecutarArmadoCajaTx,
    limpiarPackVirtualAccidentalTx,
    autoDesarmarPackSiFaltaStockTx
};
