/**
 * Clasificador Canónico de Líneas de Negocio LAMDA (LDN 1 a 8) — 100% Relacional
 * ---------------------------------------------------------------------------------
 * Fuente única de verdad compartida entre Producción (:3002), Logística/Búnker (:3005),
 * Radar de Costos y Pizarra de Simulación.
 *
 * PROHIBIDO el uso de heurísticas por prefijo o texto (startsWith('m'), includes('mix'),
 * includes('tostad'), etc.). Todo fraccionado con receta hereda LDN 3/4/5/6 únicamente
 * cuando existe vínculo estructural real con:
 *   - public.articulos_produccion_externa_relacion (LDN 4 Tostadero, 5 Barritas, 6 Granolas)
 *   - public.ingrediente_composicion / rol_ingrediente = 'PUENTE_ELABORADO' (LDN 3 Mixes o UP)
 * Si la receta consume únicamente MATERIA_PRIMA (+ insumos de empaque), es LDN 2.
 */
'use strict';

const METADATA_LDN = Object.freeze({
    1: {
        id: 1,
        codigo: 'LDN_1',
        tag: 'LDN 1',
        nombre: 'LDN 1: Bulto Cerrado (Directo)',
        color: '#334155',
        bgColor: '#f1f5f9',
        borderColor: '#cbd5e1'
    },
    2: {
        id: 2,
        codigo: 'LDN_2',
        tag: 'LDN 2',
        nombre: 'LDN 2: Fraccionado Mono-Ingrediente',
        color: '#15803d',
        bgColor: '#f0fdf4',
        borderColor: '#86efac'
    },
    3: {
        id: 3,
        codigo: 'LDN_3',
        tag: 'LDN 3',
        nombre: 'LDN 3: Mixes (Carro Granel)',
        color: '#5b21b6',
        bgColor: '#f5f3ff',
        borderColor: '#c4b5fd'
    },
    4: {
        id: 4,
        codigo: 'LDN_4',
        tag: 'LDN 4',
        nombre: 'LDN 4: UP Tostadero',
        color: '#92400e',
        bgColor: '#fffbeb',
        borderColor: '#fde68a'
    },
    5: {
        id: 5,
        codigo: 'LDN_5',
        tag: 'LDN 5',
        nombre: 'LDN 5: Barritas (Bi-fásica UP)',
        color: '#9f1239',
        bgColor: '#fff1f2',
        borderColor: '#fecdd3'
    },
    6: {
        id: 6,
        codigo: 'LDN_6',
        tag: 'LDN 6',
        nombre: 'LDN 6: Granolas (Doble Mezcla)',
        color: '#0369a1',
        bgColor: '#f0f9ff',
        borderColor: '#bae6fd'
    },
    8: {
        id: 8,
        codigo: 'LDN_8',
        tag: 'LDN 8',
        nombre: 'LDN 8: Combos y Packs Especiales',
        color: '#6d28d9',
        bgColor: '#f5f3ff',
        borderColor: '#c4b5fd'
    }
});

function normSku(sku) {
    return String(sku || '').trim().toUpperCase();
}

function parseProps(raw) {
    if (!raw) return {};
    if (typeof raw === 'object') return raw;
    try {
        return JSON.parse(raw) || {};
    } catch (_) {
        return {};
    }
}

/**
 * Construye los índices en RAM a partir de colecciones ya cargadas (0 queries SQL extra).
 */
function construirIndiceClasificacionLdn(datos = {}) {
    const artBySku = new Map();
    for (const a of (datos.articulos || [])) {
        const k = normSku(a.articulo_id || a.sku || a.articulo_numero);
        if (!k) continue;
        artBySku.set(k, {
            ...a,
            familia_id: a.familia_id !== null && a.familia_id !== undefined ? Number(a.familia_id) : null,
            es_pack: Boolean(a.es_pack),
            es_combo: Boolean(a.es_combo),
            pack_hijo_codigo: a.pack_hijo_codigo ? String(a.pack_hijo_codigo).trim() : null,
            propiedades_dinamicas: parseProps(a.propiedades_dinamicas)
        });
    }

    const riPorReceta = new Map();
    for (const ri of (datos.recetaIngredientes || [])) {
        const rid = Number(ri.receta_id);
        if (!rid) continue;
        if (!riPorReceta.has(rid)) riPorReceta.set(rid, []);
        riPorReceta.get(rid).push({
            ingrediente_id: Number(ri.ingrediente_id),
            cantidad: Number(ri.cantidad || 0)
        });
    }

    const recBySku = new Map();
    for (const r of (datos.recetas || [])) {
        const k = normSku(r.articulo_numero);
        if (!k) continue;
        const items = Array.isArray(r.items) ? r.items : (riPorReceta.get(Number(r.id)) || []);
        if (!recBySku.has(k) || items.length > 0) {
            recBySku.set(k, { ...r, id: Number(r.id), items });
        }
    }

    const ingById = new Map();
    const skusPorIng = new Map();
    const addIngSku = (ingIdNum, skuRaw) => {
        const skuK = normSku(skuRaw);
        if (!ingIdNum || !skuK) return;
        if (!skusPorIng.has(ingIdNum)) skusPorIng.set(ingIdNum, new Set());
        skusPorIng.get(ingIdNum).add(skuK);
    };

    for (const ing of (datos.ingredientes || [])) {
        const idNum = Number(ing.id);
        if (!idNum) continue;
        ingById.set(idNum, {
            id: idNum,
            rol_ingrediente: String(ing.rol_ingrediente || 'MATERIA_PRIMA').trim().toUpperCase(),
            es_insumo: Boolean(ing.es_insumo),
            articulo_vinculado_numero: ing.articulo_vinculado_numero || null
        });
        addIngSku(idNum, ing.articulo_vinculado_numero);
    }

    for (const iba of (datos.ingBunkerLinks || [])) {
        addIngSku(Number(iba.ingrediente_id), iba.bunker_articulo_id || iba.codigo || iba.articulo_id);
    }

    const mixIds = new Set();
    for (const cm of (datos.composicionMix || [])) {
        const mid = Number(cm.mix_id);
        if (mid) mixIds.add(mid);
    }

    const upByUpSku = new Map();
    const upByApSku = new Map();
    const upByPreSku = new Map();
    const upByIngId = new Map();
    for (const u of (datos.upRelaciones || [])) {
        const ln = Number(u.linea_negocio);
        const ldn = ln === 5 ? 5 : (ln === 6 ? 6 : 4);
        const info = { ...u, ldn };
        if (u.articulo_produccion_codigo) upByUpSku.set(normSku(u.articulo_produccion_codigo), info);
        if (u.articulo_kilo_codigo) upByApSku.set(normSku(u.articulo_kilo_codigo), info);
        if (u.articulo_premezcla_codigo) upByPreSku.set(normSku(u.articulo_premezcla_codigo), info);
        if (u.ingrediente_espejo_id) upByIngId.set(Number(u.ingrediente_espejo_id), info);
    }

    const comboSkus = new Set();
    for (const c of (datos.comboSkus || [])) {
        const k = typeof c === 'string' ? normSku(c) : normSku(c && (c.combo_articulo_id || c.articulo_id || c.sku));
        if (k) comboSkus.add(k);
    }

    return {
        artBySku,
        recBySku,
        ingById,
        skusPorIng,
        mixIds,
        upByUpSku,
        upByApSku,
        upByPreSku,
        upByIngId,
        comboSkus
    };
}

/**
 * Carga el índice canónico LDN desde PostgreSQL en un único Promise.all (< 10 ms).
 */
async function cargarIndiceClasificacionLdn(db) {
    const [
        artsRes,
        recRes,
        riRes,
        ingRes,
        icRes,
        upRes,
        ibaRes,
        comboRes
    ] = await Promise.all([
        db.query(`
            SELECT articulo_id, familia_id,
                   COALESCE(es_pack, false) AS es_pack,
                   pack_hijo_codigo,
                   COALESCE(es_combo, false) AS es_combo,
                   propiedades_dinamicas
            FROM public.bunker_articulos
        `),
        db.query(`
            SELECT DISTINCT ON (UPPER(BTRIM(articulo_numero)))
                   id, articulo_numero
            FROM public.recetas
            ORDER BY UPPER(BTRIM(articulo_numero)), fecha_creacion DESC NULLS LAST, id DESC
        `),
        db.query(`SELECT receta_id, ingrediente_id, cantidad FROM public.receta_ingredientes`),
        db.query(`
            SELECT id, COALESCE(rol_ingrediente, 'MATERIA_PRIMA') AS rol_ingrediente,
                   COALESCE(es_insumo, false) AS es_insumo,
                   articulo_vinculado_numero
            FROM public.ingredientes
        `),
        db.query(`SELECT mix_id, ingrediente_id FROM public.ingrediente_composicion`),
        db.query(`
            SELECT id, articulo_produccion_codigo, articulo_kilo_codigo,
                   articulo_premezcla_codigo, ingrediente_espejo_id, linea_negocio
            FROM public.articulos_produccion_externa_relacion
        `),
        db.query(`SELECT ingrediente_id, bunker_articulo_id FROM public.ingrediente_bunker_articulos`),
        db.query(`SELECT DISTINCT combo_articulo_id FROM public.bunker_combos_componentes`).catch(() => ({ rows: [] }))
    ]);

    return construirIndiceClasificacionLdn({
        articulos: artsRes.rows,
        recetas: recRes.rows,
        recetaIngredientes: riRes.rows,
        ingredientes: ingRes.rows,
        composicionMix: icRes.rows,
        upRelaciones: upRes.rows,
        ingBunkerLinks: ibaRes.rows,
        comboSkus: comboRes.rows
    });
}

function enriquecerResultado(ldnNum, tipoEstructura, motivo) {
    const meta = METADATA_LDN[ldnNum] || METADATA_LDN[1];
    return {
        ...meta,
        ldn: meta.id,
        tipo_estructura: tipoEstructura,
        es_comercial: tipoEstructura === 'COMERCIAL',
        motivo
    };
}

/**
 * Clasifica determinísticamente un SKU en LDN 1..8 siguiendo su linaje relacional real.
 */
function clasificarArticuloLdn(indice, skuRaw, visited = new Set()) {
    const k = normSku(skuRaw);
    if (!indice || !k || visited.has(k)) {
        return enriquecerResultado(1, 'COMERCIAL', 'fallback_ciclo');
    }
    visited.add(k);

    const art = indice.artBySku.get(k);
    if (!art) {
        return enriquecerResultado(1, 'COMERCIAL', 'sin_bunker');
    }

    // 1. LDN 8: Combos y Packs Especiales
    if (art.es_combo === true || indice.comboSkus.has(k) || Number(art.familia_id) === 47) {
        return enriquecerResultado(8, 'COMERCIAL', 'combo');
    }

    // 2. Vínculo directo en articulos_produccion_externa_relacion (LDN 4, 5, 6)
    const upDirecto = indice.upByUpSku.get(k);
    if (upDirecto) {
        return enriquecerResultado(upDirecto.ldn, 'WIP_UP', `up_prod_ldn${upDirecto.ldn}`);
    }
    const upAp = indice.upByApSku.get(k);
    if (upAp) {
        return enriquecerResultado(upAp.ldn, 'WIP_AP', `up_ap_ldn${upAp.ldn}`);
    }
    const upPre = indice.upByPreSku.get(k);
    if (upPre) {
        return enriquecerResultado(upPre.ldn, 'WIP_PREMEZCLA', `up_pre_ldn${upPre.ldn}`);
    }

    // 3. Linaje estructural por receta propia (public.recetas + public.receta_ingredientes)
    const rec = indice.recBySku.get(k);
    const props = art.propiedades_dinamicas || {};
    const esWipFlag = Number(art.familia_id) === 42 || Boolean(props.presentacion_variable_wip === true);

    if (rec && Array.isArray(rec.items) && rec.items.length > 0) {
        let maxLdnExterno = 0; // Precedencia: 6 > 5 > 4
        let tieneMixElaborado = false;

        for (const it of rec.items) {
            const ingId = Number(it.ingrediente_id);
            const ing = indice.ingById.get(ingId);
            if (!ing) continue;

            // Omitir insumos/envases de empaque en la detección de línea de producto
            if (ing.es_insumo === true || ing.rol_ingrediente === 'INSUMO_EMPAQUE' || ing.rol_ingrediente === 'INSUMO_PACKAGING') {
                continue;
            }

            // 3a. Ingrediente espejo de Unidad Productiva Externa (LDN 4/5/6)
            const upIng = indice.upByIngId.get(ingId);
            if (upIng) {
                if (upIng.ldn > maxLdnExterno) maxLdnExterno = upIng.ldn;
                continue;
            }

            // 3b. Ingrediente compuesto con fórmula propia (Mix elaborado en planta)
            if (indice.mixIds.has(ingId)) {
                tieneMixElaborado = true;
                continue;
            }

            // 3c. Ingrediente puente elaborado en planta o UP -> seguir linaje al carro vinculado
            if (ing.rol_ingrediente === 'PUENTE_ELABORADO') {
                const linkedSkus = Array.from(indice.skusPorIng.get(ingId) || []);
                let heredoLinea = false;
                for (const lSku of linkedSkus) {
                    if (lSku === k) continue;
                    const sub = clasificarArticuloLdn(indice, lSku, new Set(visited));
                    if (sub.ldn >= 4 && sub.ldn <= 6) {
                        if (sub.ldn > maxLdnExterno) maxLdnExterno = sub.ldn;
                        heredoLinea = true;
                    } else if (sub.ldn === 3) {
                        tieneMixElaborado = true;
                        heredoLinea = true;
                    }
                }
                if (!heredoLinea) {
                    tieneMixElaborado = true;
                }
            }
            // Si es MATERIA_PRIMA (como #92 Mix Semilla), no activa UP ni Mix -> permanece en LDN 2.
        }

        const tipoSalida = esWipFlag ? 'WIP_AP' : 'COMERCIAL';
        if (maxLdnExterno >= 4) {
            return enriquecerResultado(maxLdnExterno, tipoSalida, `receta_up_ldn${maxLdnExterno}`);
        }
        if (tieneMixElaborado) {
            return enriquecerResultado(3, tipoSalida, 'receta_mix_puente');
        }
        return enriquecerResultado(2, tipoSalida, 'receta_mp_pura');
    }

    // 4. Pack comercial: hereda la línea de su artículo hijo (mínimo LDN 2)
    if (art.pack_hijo_codigo) {
        const sub = clasificarArticuloLdn(indice, art.pack_hijo_codigo, new Set(visited));
        const ldnPack = sub.ldn >= 2 ? sub.ldn : 2;
        return enriquecerResultado(ldnPack, 'COMERCIAL', `pack_de_${normSku(art.pack_hijo_codigo)}_ldn${ldnPack}`);
    }

    // 5. Insumo / Envase puro (Familia 46)
    if (Number(art.familia_id) === 46) {
        return enriquecerResultado(1, 'INSUMO', 'familia_insumos');
    }

    // 6. Artículo puente WIP sin receta ni UP declarada
    if (esWipFlag) {
        return enriquecerResultado(4, 'WIP_AP', 'wip_sin_receta_ni_up');
    }

    // 7. Default: Bulto Cerrado Directo (sin receta)
    return enriquecerResultado(1, 'COMERCIAL', 'bulto_directo');
}

/**
 * Serializa el resultado canónico al formato esperado por el frontend de Búnker/Pizarra.
 */
function formatearLdnParaFrontend(res) {
    const r = res || enriquecerResultado(1, 'COMERCIAL', 'fallback');
    return {
        id: r.id,
        ldn: r.ldn,
        codigo: r.codigo,
        tag: r.tag,
        nombre: r.nombre,
        color: r.color,
        bgColor: r.bgColor,
        borderColor: r.borderColor,
        esComercial: Boolean(r.es_comercial),
        tipoEstructura: r.tipo_estructura,
        motivo: r.motivo
    };
}

module.exports = {
    METADATA_LDN,
    construirIndiceClasificacionLdn,
    cargarIndiceClasificacionLdn,
    clasificarArticuloLdn,
    formatearLdnParaFrontend
};
