'use strict';

const db = require('../config/database');
const reservasStockSqlHelper = require('../utils/reservasStockSqlHelper');

const EPSILON_KG = 0.001;
const MODOS_DISPONIBILIDAD_STOCK = ['AUTO', 'FORZAR_DISPONIBLE', 'FORZAR_CONSULTAR'];

function normalizarSkuKey(sku) {
    return String(sku || '').trim().toUpperCase();
}

function normalizarModoDisponibilidadStock(modo) {
    const val = String(modo || 'AUTO').trim().toUpperCase();
    return MODOS_DISPONIBILIDAD_STOCK.includes(val) ? val : 'AUTO';
}

function clampKg(val) {
    const num = Number(val);
    if (!Number.isFinite(num) || num < EPSILON_KG) return 0;
    return Number(num.toFixed(6));
}

function redondearKg(val) {
    const num = Number(val);
    if (!Number.isFinite(num) || num < EPSILON_KG) return 0;
    return Number(num.toFixed(3));
}

/**
 * Motor Determinista de Respaldo de Stock en 4 Capas para Tienda Nodos + Modo Híbrido (Etapa 11).
 *
 * Capas evaluadas (deduplicando siempre cada SKU por UPPER(BTRIM(sku))):
 *   - Capa 1 (SKU Propio): `stock_real_consolidado.stock_consolidado` neto de reservas activas (`reservasStockSqlHelper`).
 *   - Capa 2 (Ingrediente Origen): `ingredientes.stock_actual` (>= 0.001 kg) + bulto puente `ingredientes.articulo_vinculado_numero` neto.
 *   - Capa 3 (Hermanos Comerciales): otros SKUs terminados (`recetas` + `receta_ingredientes` con `es_insumo = false`, excluyendo combos) que comparten `ingrediente_id`.
 *   - Capa 4 (Composición del Mix - SOLO LDN 3): kg armables en lotes desde `ingrediente_composicion` (stock + bulto puente + hermanos de cada componente).
 *
 * Reglas por Flujo LAMDA (`nodos_articulos_catalogo.flujo_lamda`):
 *   - LDN 1 (o sin `ingrediente_origen_id`): únicamente Capa 1.
 *   - LDN 2: Capas 1 + 2 + 3.
 *   - LDN 3 (Mixes): Capas 1 + 2 + 3 + Capa 4.
 *   - LDN 4, 5, 6 (UPs Externas: Tostadero, Barritas, Granolas): Capas 1 + 2 + 3 (exclusivamente mercadería terminada retornado/hermanos; JAMÁS pre-mezclas MPB/MPGDSX7/MPGDFX6,9 ni Capa 4).
 *   - LDN 8 (`es_combo = true`): mínimo armable según `bunker_combos_componentes`.
 *
 * Jamás consulta `articulos.stock_ventas`.
 */
async function calcularMapaRespaldoStockCatalogoNodos(runner = null, { catalogoIds = null, excluirPedidoId = null } = {}) {
    const q = runner || db;

    const filtroIds = Array.isArray(catalogoIds) && catalogoIds.length > 0
        ? [...new Set(catalogoIds.map(n => Number(n)).filter(n => Number.isInteger(n) && n > 0))]
        : null;

    const paramsCat = [];
    const whereCat = filtroIds ? (paramsCat.push(filtroIds), 'WHERE nac.id = ANY($1::int[])') : '';

    const catRes = await q.query(
        `SELECT nac.id,
                nac.sku_nodo,
                nac.flujo_lamda,
                nac.ingrediente_origen_id,
                nac.kilos_unidad,
                COALESCE(nac.es_combo, ba.es_combo, false) AS es_combo,
                nac.activo,
                COALESCE(nac.disponibilidad_stock_modo, 'AUTO') AS disponibilidad_stock_modo,
                ba.kilos_unidad AS ba_kilos_unidad,
                src.kilos_unidad AS src_kilos_unidad
         FROM public.nodos_articulos_catalogo nac
         LEFT JOIN public.bunker_articulos ba
           ON UPPER(BTRIM(ba.articulo_id)) = UPPER(BTRIM(nac.sku_nodo))
         LEFT JOIN public.stock_real_consolidado src
           ON UPPER(BTRIM(src.articulo_numero)) = UPPER(BTRIM(nac.sku_nodo))
         ${whereCat}
         ORDER BY nac.id ASC`,
        paramsCat
    );

    const resultado = new Map();
    if (catRes.rows.length === 0) return resultado;

    const excluirNum = Number(excluirPedidoId);
    const excluirPedidoValido = Number.isInteger(excluirNum) && excluirNum > 0 ? excluirNum : null;

    // 1. Stock neto por SKU unificado (descontando reservas activas y excluyendo el pedido en edición si aplica)
    const mapaStockNeto = await reservasStockSqlHelper.obtenerMapaStockDisponibleNetoPorSku(
        q,
        null,
        { excluirPedidoNodoId: excluirPedidoValido }
    );

    // 2. Kilos por unidad y relación pack por SKU UPPER(BTRIM)
    const kilosMetaRes = await q.query(`
        SELECT UPPER(BTRIM(ba.articulo_id)) AS sku_key,
               COALESCE(ba.kilos_unidad, src.kilos_unidad, 0)::numeric AS kilos_unidad,
               COALESCE(ba.es_pack, false) AS es_pack,
               COALESCE(ba.pack_unidades, 1)::numeric AS pack_unidades,
               UPPER(BTRIM(ba.pack_hijo_codigo)) AS pack_hijo_key,
               COALESCE(ba.es_combo, false) AS es_combo
        FROM public.bunker_articulos ba
        LEFT JOIN public.stock_real_consolidado src
          ON UPPER(BTRIM(src.articulo_numero)) = UPPER(BTRIM(ba.articulo_id))
        UNION ALL
        SELECT UPPER(BTRIM(src2.articulo_numero)) AS sku_key,
               COALESCE(src2.kilos_unidad, 0)::numeric AS kilos_unidad,
               COALESCE(src2.es_pack, false) AS es_pack,
               COALESCE(src2.pack_unidades, 1)::numeric AS pack_unidades,
               UPPER(BTRIM(src2.pack_hijo_codigo)) AS pack_hijo_key,
               false AS es_combo
        FROM public.stock_real_consolidado src2
        WHERE NOT EXISTS (
            SELECT 1 FROM public.bunker_articulos ba2
            WHERE UPPER(BTRIM(ba2.articulo_id)) = UPPER(BTRIM(src2.articulo_numero))
        )
    `);

    const metaPorSku = new Map();
    for (const r of kilosMetaRes.rows) {
        const key = normalizarSkuKey(r.sku_key);
        if (!key) continue;
        const kg = Number(r.kilos_unidad || 0);
        if (!metaPorSku.has(key) || (metaPorSku.get(key).kilos_unidad <= 0 && kg > 0)) {
            metaPorSku.set(key, {
                kilos_unidad: kg > 0 ? kg : 0,
                es_pack: Boolean(r.es_pack),
                pack_unidades: Number(r.pack_unidades || 1),
                pack_hijo_key: normalizarSkuKey(r.pack_hijo_key),
                es_combo: Boolean(r.es_combo)
            });
        }
    }

    // 3. Ingredientes (stock_actual + articulo_vinculado_numero)
    const ingRes = await q.query(`
        SELECT id,
               nombre,
               COALESCE(stock_actual, 0)::numeric AS stock_actual,
               UPPER(BTRIM(articulo_vinculado_numero)) AS puente_key,
               COALESCE(es_insumo, false) AS es_insumo
        FROM public.ingredientes
    `);
    const ingredientesMap = new Map();
    for (const r of ingRes.rows) {
        ingredientesMap.set(Number(r.id), {
            id: Number(r.id),
            nombre: r.nombre || '',
            stock_actual: clampKg(r.stock_actual),
            puente_key: normalizarSkuKey(r.puente_key),
            es_insumo: Boolean(r.es_insumo)
        });
    }

    // 4. Recetas + Receta Ingredientes (hermanos no insumo, excluyendo combos)
    const recRes = await q.query(`
        SELECT UPPER(BTRIM(r.articulo_numero)) AS articulo_key,
               ri.ingrediente_id,
               COALESCE(ri.cantidad, 0)::numeric AS cantidad
        FROM public.recetas r
        JOIN public.receta_ingredientes ri ON ri.receta_id = r.id
        JOIN public.ingredientes i ON i.id = ri.ingrediente_id
        WHERE COALESCE(i.es_insumo, false) = false
    `);
    const hermanosPorIngId = new Map();
    const recetaPorSkuKey = new Map();
    for (const r of recRes.rows) {
        const skuKey = normalizarSkuKey(r.articulo_key);
        const ingId = Number(r.ingrediente_id);
        if (!skuKey || !Number.isInteger(ingId) || ingId <= 0) continue;

        const metaSku = metaPorSku.get(skuKey);
        if (!metaSku?.es_combo) {
            if (!hermanosPorIngId.has(ingId)) hermanosPorIngId.set(ingId, new Set());
            hermanosPorIngId.get(ingId).add(skuKey);
        }

        if (!recetaPorSkuKey.has(skuKey)) recetaPorSkuKey.set(skuKey, []);
        recetaPorSkuKey.get(skuKey).push({
            ingrediente_id: ingId,
            cantidad: Number(r.cantidad || 0)
        });
    }

    // 5. Composición de Mixes (ingrediente_composicion)
    const compRes = await q.query(`
        SELECT ic.mix_id, ic.ingrediente_id, COALESCE(ic.cantidad, 0)::numeric AS cantidad
        FROM public.ingrediente_composicion ic
        WHERE COALESCE(ic.cantidad, 0) > 0
        ORDER BY ic.mix_id, ic.ingrediente_id
    `);
    const composicionPorMixId = new Map();
    for (const r of compRes.rows) {
        const mixId = Number(r.mix_id);
        const compId = Number(r.ingrediente_id);
        const cant = Number(r.cantidad || 0);
        if (!Number.isInteger(mixId) || !Number.isInteger(compId) || cant <= 0) continue;
        if (!composicionPorMixId.has(mixId)) composicionPorMixId.set(mixId, []);
        composicionPorMixId.get(mixId).push({ ingrediente_id: compId, cantidad: cant });
    }

    // 6. Combos LDN 8 (bunker_combos_componentes) y mapa auxiliar de catálogo por SKU si viene parcial
    const combosCompRes = await q.query(`
        SELECT UPPER(BTRIM(combo_articulo_id)) AS combo_key,
               UPPER(BTRIM(componente_articulo_id)) AS componente_key,
               GREATEST(1, COALESCE(cantidad, 1))::numeric AS cantidad
        FROM public.bunker_combos_componentes
        ORDER BY combo_articulo_id, componente_articulo_id
    `);
    const combosComponentesMap = new Map();
    for (const r of combosCompRes.rows) {
        const ck = normalizarSkuKey(r.combo_key);
        const pk = normalizarSkuKey(r.componente_key);
        if (!ck || !pk) continue;
        if (!combosComponentesMap.has(ck)) combosComponentesMap.set(ck, []);
        combosComponentesMap.get(ck).push({
            componente_key: pk,
            cantidad: Number(r.cantidad || 1)
        });
    }

    // Asegurar disponibilidad de componentes si el filtro parcial incluyó un combo
    const todosCatSimpleRes = await q.query(`
        SELECT id, sku_nodo, flujo_lamda, ingrediente_origen_id, kilos_unidad,
               COALESCE(es_combo, false) AS es_combo,
               COALESCE(disponibilidad_stock_modo, 'AUTO') AS disponibilidad_stock_modo
        FROM public.nodos_articulos_catalogo
    `);

    function infoStockSku(skuKey) {
        const k = normalizarSkuKey(skuKey);
        if (!k) return null;
        return mapaStockNeto.get(k) || null;
    }

    function netoSkuUnits(skuKey) {
        const st = infoStockSku(skuKey);
        const disp = Number(st?.stock_disponible || 0);
        return Number.isFinite(disp) && disp > 0 ? disp : 0;
    }

    function netoPropioSkuUnits(skuKey) {
        const st = infoStockSku(skuKey);
        if (!st) return 0;
        const prop = st.stock_propio_disponible !== undefined ? Number(st.stock_propio_disponible) : Number(st.stock_disponible || 0);
        return Number.isFinite(prop) && prop > 0 ? prop : 0;
    }

    function kilosUnidadDeSku(skuKey, fallbackKg = 0) {
        const k = normalizarSkuKey(skuKey);
        const meta = metaPorSku.get(k);
        if (meta && meta.kilos_unidad > 0) return meta.kilos_unidad;
        return Number(fallbackKg) > 0 ? Number(fallbackKg) : 0;
    }

    /**
     * Agrega kg netos de un SKU únicamente una vez en `visitedSkus`, evitando doble conteo pack-hijo.
     */
    function consumirSkuKgSiNuevo(skuKey, visitedSkus, fallbackKg = 0) {
        const k = normalizarSkuKey(skuKey);
        if (!k || visitedSkus.has(k)) return 0;
        const meta = metaPorSku.get(k);
        // Si el hijo del pack ya fue contabilizado, no volver a contar las unidades virtuales derivadas del pack
        if (meta?.pack_hijo_key && visitedSkus.has(meta.pack_hijo_key)) {
            visitedSkus.add(k);
            return 0;
        }
        visitedSkus.add(k);
        if (meta?.pack_hijo_key) {
            visitedSkus.add(meta.pack_hijo_key);
        }
        const kgU = kilosUnidadDeSku(k, fallbackKg);
        if (kgU <= 0) return 0;
        const units = netoSkuUnits(k);
        return clampKg(units * kgU);
    }

    /**
     * Calcula respaldo kg para un ingrediente (stock_actual + puente + hermanos terminados),
     * deduplicando SKUs contra `visitedSkus`.
     */
    function calcularRespaldoIngredienteKg(ingId, visitedSkus, incluirHermanos = true) {
        const ing = ingredientesMap.get(Number(ingId));
        if (!ing) return { totalKg: 0, ingKg: 0, puenteKg: 0, hermanosKg: 0, hermanosSkus: [] };

        const ingKg = clampKg(ing.stock_actual);
        let puenteKg = 0;
        if (ing.puente_key) {
            puenteKg = consumirSkuKgSiNuevo(ing.puente_key, visitedSkus, 0);
        }

        let hermanosKg = 0;
        const hermanosSkus = [];
        if (incluirHermanos) {
            const setHerm = hermanosPorIngId.get(Number(ingId));
            if (setHerm && setHerm.size > 0) {
                for (const hSku of setHerm) {
                    const addKg = consumirSkuKgSiNuevo(hSku, visitedSkus, 0);
                    if (addKg > 0) {
                        hermanosKg += addKg;
                        hermanosSkus.push(`${hSku}:${redondearKg(addKg)}kg`);
                    }
                }
            }
        }
        return {
            totalKg: clampKg(ingKg + puenteKg + hermanosKg),
            ingKg: redondearKg(ingKg),
            puenteKg: redondearKg(puenteKg),
            hermanosKg: redondearKg(hermanosKg),
            hermanosSkus
        };
    }

    /**
     * Evalúa un artículo simple (no combo) según su Flujo LAMDA.
     */
    function evaluarItemSimple(row) {
        const skuKey = normalizarSkuKey(row.sku_nodo);
        const flujo = Number(row.flujo_lamda || 2);
        const ingId = row.ingrediente_origen_id ? Number(row.ingrediente_origen_id) : null;
        const kilosUnidad = Number(
            row.kilos_unidad || row.ba_kilos_unidad || row.src_kilos_unidad || kilosUnidadDeSku(skuKey, 1) || 1
        );
        const modo = normalizarModoDisponibilidadStock(row.disponibilidad_stock_modo);

        const stSku = infoStockSku(skuKey);
        const packOrigenCodigo = stSku?.origen_desarme_pack_codigo || null;
        const packOrigenUnidades = stSku?.origen_desarme_unidades ? Number(stSku.origen_desarme_unidades) : null;
        const packsOrigenDisp = Number(stSku?.packs_origen_disponibles || 0);

        const visitedSkus = new Set();
        const capa1TotalUnits = netoSkuUnits(skuKey);
        const capa1PropioUnits = netoPropioSkuUnits(skuKey);
        const capa1bPackUnits = packOrigenCodigo && packOrigenUnidades >= 2
            ? Math.max(0, capa1TotalUnits - capa1PropioUnits)
            : 0;
        const capa1Kg = clampKg(capa1PropioUnits * kilosUnidad);
        const capa1bKg = clampKg(capa1bPackUnits * kilosUnidad);

        visitedSkus.add(skuKey);
        if (metaPorSku.get(skuKey)?.pack_hijo_key) {
            visitedSkus.add(metaPorSku.get(skuKey).pack_hijo_key);
        }
        if (packOrigenCodigo) {
            visitedSkus.add(normalizarSkuKey(packOrigenCodigo));
        }

        let capa2IngKg = 0;
        let capa2PuenteKg = 0;
        let capa3HermanosKg = 0;
        let capa4MixKg = 0;
        let hermanosSkus = [];

        if (flujo !== 1 && ingId && ingredientesMap.has(ingId)) {
            // Capa 2 y Capa 3 permitidas para LDN 2, 3, 4, 5, 6 (sobre mercadería terminada/ingrediente origen del SKU)
            const rIng = calcularRespaldoIngredienteKg(ingId, visitedSkus, true);
            capa2IngKg = rIng.ingKg;
            capa2PuenteKg = rIng.puenteKg;
            capa3HermanosKg = rIng.hermanosKg;
            hermanosSkus = rIng.hermanosSkus;

            // Capa 4 (Composición del Mix): ÚNICAMENTE LDN 3
            if (flujo === 3) {
                const ing = ingredientesMap.get(ingId);
                let mixId = composicionPorMixId.has(ingId) ? ingId : null;
                if (!mixId && ing?.puente_key && recetaPorSkuKey.has(ing.puente_key)) {
                    for (const ri of recetaPorSkuKey.get(ing.puente_key)) {
                        if (composicionPorMixId.has(ri.ingrediente_id)) {
                            mixId = ri.ingrediente_id;
                            break;
                        }
                    }
                }
                if (mixId && composicionPorMixId.has(mixId)) {
                    const comps = composicionPorMixId.get(mixId);
                    const totalBatchKg = comps.reduce((acc, c) => acc + Number(c.cantidad || 0), 0);
                    if (totalBatchKg > 0 && comps.length > 0) {
                        let batchesArmables = Infinity;
                        for (const c of comps) {
                            const compVisited = new Set(visitedSkus);
                            const compInfo = calcularRespaldoIngredienteKg(c.ingrediente_id, compVisited, true);
                            const batchesComp = compInfo.totalKg / Number(c.cantidad || 1);
                            if (batchesComp < batchesArmables) {
                                batchesArmables = batchesComp;
                            }
                        }
                        if (Number.isFinite(batchesArmables) && batchesArmables > 0) {
                            capa4MixKg = clampKg(batchesArmables * totalBatchKg);
                        }
                    }
                }
            }
        }

        const respaldoKgTotal = clampKg(capa1Kg + capa1bKg + capa2IngKg + capa2PuenteKg + capa3HermanosKg + capa4MixKg);
        const unidadesDisponibles = flujo === 1
            ? Math.max(0, Math.floor(capa1TotalUnits + 1e-9))
            : (kilosUnidad > 0
                ? Math.max(0, Math.floor((respaldoKgTotal + 1e-9) / kilosUnidad))
                : Math.max(0, Math.floor(capa1TotalUnits)));
        const disponibleAuto = unidadesDisponibles >= 1;

        let motivo = '';
        if (disponibleAuto) {
            if (capa1PropioUnits >= 1 && capa1bPackUnits >= 1) {
                motivo = `Stock propio (${Math.floor(capa1PropioUnits)} u) + Pack cerrado [${packOrigenCodigo}] (+${Math.floor(capa1bPackUnits)} u)`;
            } else if (capa1bPackUnits >= 1) {
                motivo = `Respaldo pack cerrado [${packOrigenCodigo}] (${packsOrigenDisp} pack × ${packOrigenUnidades} u = ${Math.floor(capa1bPackUnits)} u)`;
            } else if (capa1PropioUnits >= 1 && capa1Kg >= kilosUnidad - 1e-9) {
                motivo = `Stock propio (${Math.floor(capa1PropioUnits)} u)`;
            } else if (capa2IngKg + capa2PuenteKg >= kilosUnidad - 1e-9) {
                motivo = 'Respaldo granel / bulto cerrado (Capa 2)';
            } else if (capa3HermanosKg >= kilosUnidad - 1e-9) {
                motivo = `Respaldo presentaciones hermanas (${hermanosSkus.slice(0, 2).join(', ')})`;
            } else if (capa4MixKg >= kilosUnidad - 1e-9) {
                motivo = 'Respaldo ingredientes para Mix (Capa 4)';
            } else {
                motivo = 'Respaldo combinado';
            }
        } else {
            if (packOrigenCodigo) {
                motivo = `Sin stock suelto ni packs cerrados [${packOrigenCodigo}]`;
            } else {
                motivo = flujo === 1
                    ? 'Sin stock propio disponible (LDN 1)'
                    : 'Sin respaldo disponible en depósito ni reservas libres';
            }
        }

        return aplicarModoHibrido({
            catalogo_id: Number(row.id),
            sku_nodo: row.sku_nodo,
            flujo_lamda: flujo,
            disponibilidad_stock_modo: modo,
            respaldo_kg: redondearKg(respaldoKgTotal),
            unidades_disponibles_auto: unidadesDisponibles,
            disponible_auto: disponibleAuto,
            motivo_respaldo: motivo,
            detalle_capas: {
                capa1_sku_kg: redondearKg(capa1Kg),
                capa1b_pack_kg: redondearKg(capa1bKg),
                capa1b_pack_unidades: Math.floor(capa1bPackUnits),
                origen_desarme_pack_codigo: packOrigenCodigo,
                origen_desarme_unidades: packOrigenUnidades,
                packs_origen_disponibles: packsOrigenDisp,
                capa2_ing_kg: capa2IngKg,
                capa2_puente_kg: capa2PuenteKg,
                capa3_hermanos_kg: capa3HermanosKg,
                capa4_mix_kg: redondearKg(capa4MixKg)
            }
        });
    }

    function aplicarModoHibrido(base) {
        const modo = base.disponibilidad_stock_modo;
        let requiereConsultar;
        let estadoDisponibilidad;
        let unidadesEfectivas;

        if (modo === 'FORZAR_DISPONIBLE') {
            requiereConsultar = false;
            estadoDisponibilidad = 'FORZADO_DISPONIBLE';
            unidadesEfectivas = Math.max(1, base.unidades_disponibles_auto);
        } else if (modo === 'FORZAR_CONSULTAR') {
            requiereConsultar = true;
            estadoDisponibilidad = 'FORZADO_CONSULTAR';
            unidadesEfectivas = 0;
        } else {
            requiereConsultar = !base.disponible_auto;
            estadoDisponibilidad = base.disponible_auto ? 'DISPONIBLE' : 'CONSULTAR';
            unidadesEfectivas = base.unidades_disponibles_auto;
        }

        return {
            catalogo_id: base.catalogo_id,
            sku_nodo: base.sku_nodo,
            flujo_lamda: base.flujo_lamda,
            disponibilidad_stock_modo: modo,
            respaldo_kg: base.respaldo_kg,
            unidades_disponibles: unidadesEfectivas,
            unidades_disponibles_auto: base.unidades_disponibles_auto,
            disponible_auto: base.disponible_auto,
            requiere_consultar: requiereConsultar,
            estado_disponibilidad: estadoDisponibilidad,
            motivo_respaldo: modo === 'FORZAR_CONSULTAR'
                ? 'Forzado manualmente a Consultar desde Pizarra'
                : (modo === 'FORZAR_DISPONIBLE' && !base.disponible_auto
                    ? 'Forzado manualmente a Disponible desde Pizarra'
                    : base.motivo_respaldo),
            detalle_capas: base.detalle_capas
        };
    }

    // Evaluar todos los artículos simples del catálogo para poder resolver LDN 8 combos con consistencia
    const simpleEvalBySku = new Map();
    for (const r of todosCatSimpleRes.rows) {
        if (!r.es_combo) {
            simpleEvalBySku.set(normalizarSkuKey(r.sku_nodo), evaluarItemSimple(r));
        }
    }

    for (const row of catRes.rows) {
        const skuKey = normalizarSkuKey(row.sku_nodo);
        if (!row.es_combo) {
            const evalObj = simpleEvalBySku.get(skuKey) || evaluarItemSimple(row);
            resultado.set(Number(row.id), evalObj);
            continue;
        }

        // Evaluación Combo LDN 8
        const modo = normalizarModoDisponibilidadStock(row.disponibilidad_stock_modo);
        const comps = combosComponentesMap.get(skuKey) || [];
        let unidadesArmables = comps.length > 0 ? Infinity : 0;
        let componenteBloqueado = false;
        let motivoCombo = comps.length === 0 ? 'Combo sin componentes definidos' : '';

        for (const c of comps) {
            const compEval = simpleEvalBySku.get(c.componente_key);
            if (compEval) {
                if (compEval.disponibilidad_stock_modo === 'FORZAR_CONSULTAR' || compEval.requiere_consultar) {
                    componenteBloqueado = true;
                    motivoCombo = `Componente ${c.componente_key} en Consultar`;
                }
                const armComp = Math.floor(Number(compEval.unidades_disponibles || 0) / Math.max(1, Number(c.cantidad || 1)));
                if (armComp < unidadesArmables) unidadesArmables = armComp;
            } else {
                const armComp = Math.floor(netoSkuUnits(c.componente_key) / Math.max(1, Number(c.cantidad || 1)));
                if (armComp < unidadesArmables) unidadesArmables = armComp;
            }
        }

        const unitsAuto = Number.isFinite(unidadesArmables) && unidadesArmables > 0 ? unidadesArmables : 0;
        const dispAuto = !componenteBloqueado && unitsAuto >= 1;
        if (!motivoCombo) {
            motivoCombo = dispAuto ? `Combo armable (${unitsAuto} u)` : 'Combo sin stock en componentes';
        }

        resultado.set(Number(row.id), aplicarModoHibrido({
            catalogo_id: Number(row.id),
            sku_nodo: row.sku_nodo,
            flujo_lamda: Number(row.flujo_lamda || 8),
            disponibilidad_stock_modo: modo,
            respaldo_kg: 0,
            unidades_disponibles_auto: unitsAuto,
            disponible_auto: dispAuto,
            motivo_respaldo: motivoCombo,
            detalle_capas: { combo_componentes: comps.length }
        }));
    }

    return resultado;
}

module.exports = {
    EPSILON_KG,
    MODOS_DISPONIBILIDAD_STOCK,
    normalizarModoDisponibilidadStock,
    calcularMapaRespaldoStockCatalogoNodos
};
