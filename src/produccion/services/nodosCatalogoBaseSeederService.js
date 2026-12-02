'use strict';

/**
 * ============================================================================
 * SEEDER CATÁLOGO BASE MAESTRO DE NODOS (NIVEL 1 LLAVE EN MANO + DRY-RUN NIVEL 2)
 * ============================================================================
 * Blindaje Regla N° 0 (Aislamiento estricto B2B):
 *   - Nivel 1 inserta ÚNICAMENTE en `public.nodos_articulos_catalogo`,
 *     `public.bunker_lista_articulos` (SOLO `Lista 8` / `canal_comercial = 'NODOS'`)
 *     y `public.nodos_ofertas_gestor` (con `ON CONFLICT DO NOTHING` preservando
 *     personalizaciones existentes).
 *   - JAMÁS modifica `public.bunker_articulos`, `public.recetas`,
 *     `public.receta_ingredientes` ni listas mayoristas B2B (`lista_id <> 8`).
 *   - Nivel 2 opera estrictamente en modo `--dry-run` (solo lectura, cero inserts).
 */

const db = require('../config/database');
const costosGrafoService = require('./costosGrafoService');
const nodosBarrialesService = require('./nodosBarrialesService');
const {
    round2,
    round4,
    normalizarAlicuotaFiscal,
    normalizarModalidadOperativaNodo,
    calcularEscaleraTiendaNodo,
    resolverTarifaActivaColaborador,
    resolverIncidenciasParametricasNodo,
    calcularCostoYPrecioCanonicoNodo
} = require('./nodosCostosCanonicoService');

const FAMILIAS_EXCLUIDAS_SQL = [0, 41, 42, 46, 47];
const FAMILIAS_GRAMAJE_CHICO_SET = new Set([1, 26, 44]); // Frutos Secos, Frutas Disecadas, Deshidratados

async function cargarContextoIncidenciasYTarifas(q) {
    const [reglasRes, cfgRes, tarifasRes, env181Res, envasesRes, metricasRes] = await Promise.all([
        q.query(`
            SELECT id, familia_bunker_id, COALESCE(es_mix_o_granola, false) AS es_mix_o_granola,
                   COALESCE(kilos_min, 0)::numeric(10,4) AS kilos_min,
                   COALESCE(kilos_max, 9999)::numeric(10,4) AS kilos_max,
                   COALESCE(merma_fraccionamiento_pct, 0.50)::numeric(6,2) AS merma_fraccionamiento_pct,
                   segundos_fraccionamiento_default::numeric(10,2) AS segundos_fraccionamiento_default,
                   COALESCE(margen_lamda_default_pct, 25.00)::numeric(6,2) AS margen_lamda_default_pct,
                   COALESCE(activo, true) AS activo
            FROM public.nodos_reglas_incidencias
            WHERE COALESCE(activo, true) = true
            ORDER BY familia_bunker_id NULLS LAST, es_mix_o_granola DESC, kilos_min ASC, id ASC
        `),
        q.query(`
            SELECT ncc.insumo_etiqueta_default_id,
                   COALESCE(ing.costo_patron, 20.00)::numeric(12,2) AS etiqueta_costo_patron
            FROM public.nodos_configuracion_canal ncc
            LEFT JOIN public.ingredientes ing ON ing.id = ncc.insumo_etiqueta_default_id
            WHERE ncc.id = 1
            LIMIT 1
        `),
        q.query(`
            SELECT id, usuario_id, COALESCE(valor_hora, 7000)::numeric(12,2) AS valor_hora,
                   COALESCE(activo, true) AS activo, fecha_desde
            FROM public.colaboradores_tarifas
            ORDER BY id ASC
        `),
        q.query(`SELECT COALESCE(costo_patron, 18.16)::numeric(12,2) AS costo FROM public.ingredientes WHERE id = 181 LIMIT 1`),
        q.query(`
            SELECT id, nombre, COALESCE(costo_patron, 0)::numeric(12,2) AS costo_patron,
                   capacidad_max_kg::numeric(10,4) AS capacidad_max_kg,
                   COALESCE(es_envase_fraccionamiento, false) AS es_envase_fraccionamiento
            FROM public.ingredientes
            WHERE COALESCE(es_insumo, false) = true
              AND COALESCE(activo, true) = true
            ORDER BY COALESCE(es_envase_fraccionamiento, false) DESC,
                     capacidad_max_kg ASC NULLS LAST, id ASC
        `),
        q.query(`
            SELECT UPPER(BTRIM(articulo_numero)) AS articulo_key,
                   ROUND(COALESCE(
                       SUM(minutos_unitarios_total * COALESCE(NULLIF(unidades_producidas, 0), 1))
                       / NULLIF(SUM(COALESCE(NULLIF(unidades_producidas, 0), 1)), 0),
                       AVG(minutos_unitarios_total)
                   )::numeric, 2) AS minutos_ponderados
            FROM public.produccion_metricas_articulos
            WHERE minutos_unitarios_total > 0
            GROUP BY UPPER(BTRIM(articulo_numero))
        `).catch(() => ({ rows: [] }))
    ]);

    const tarifaMetaById = new Map();
    const tarifaActivaPorUsuarioId = new Map();
    let tarifaDefaultId = null;
    for (const t of tarifasRes.rows) {
        const tid = Number(t.id);
        const uid = t.usuario_id ? Number(t.usuario_id) : null;
        const meta = {
            id: tid,
            usuario_id: uid,
            valor_hora: Number(t.valor_hora || 7000),
            activo: Boolean(t.activo),
            fecha_desde: t.fecha_desde || null
        };
        tarifaMetaById.set(tid, meta);
        if (meta.activo && uid) {
            const prev = tarifaActivaPorUsuarioId.get(uid);
            if (!prev || tid > prev.id) tarifaActivaPorUsuarioId.set(uid, meta);
        }
        if (meta.activo && (tarifaDefaultId === null || tid > tarifaDefaultId)) tarifaDefaultId = tid;
    }

    const metricasBySku = new Map();
    for (const m of metricasRes.rows) {
        metricasBySku.set(String(m.articulo_key || '').trim().toUpperCase(), Number(m.minutos_ponderados || 0));
    }

    return {
        reglasIncidencias: reglasRes.rows || [],
        insumoEtiquetaDefaultId: cfgRes.rows[0]?.insumo_etiqueta_default_id ? Number(cfgRes.rows[0].insumo_etiqueta_default_id) : null,
        costoEtiquetaUnit: Number(cfgRes.rows[0]?.etiqueta_costo_patron ?? 20),
        fuentesTarifas: { tarifaMetaById, tarifaActivaPorUsuarioId, tarifaDefaultId, tarifaDefaultHora: 7000 },
        costoFlowpack181: Number(env181Res.rows[0]?.costo || 18.16),
        envases: envasesRes.rows || [],
        metricasBySku
    };
}

function seleccionarEnvaseRecomendado(envasesList = [], kilosUnidad = 0.25) {
    const kg = Math.max(0.001, Number(kilosUnidad || 0.25));
    const fracc = envasesList.filter(e => e.es_envase_fraccionamiento && e.capacidad_max_kg !== null);
    const adecuados = fracc.filter(e => Number(e.capacidad_max_kg) >= kg)
        .sort((a, b) => Number(a.capacidad_max_kg) - Number(b.capacidad_max_kg) || a.id - b.id);
    if (adecuados[0]) return adecuados[0];
    if (fracc.length > 0) {
        return [...fracc].sort((a, b) => Number(b.capacidad_max_kg) - Number(a.capacidad_max_kg) || a.id - b.id)[0];
    }
    return envasesList[0] || null;
}

function construirPresentacionEtiqueta(kilosUnidad = 0.25) {
    const kg = Number(kilosUnidad || 0.25);
    if (kg < 1) {
        return `Bolsa ${Math.round(kg * 1000)}g`;
    }
    return `Bolsa ${Number(kg.toFixed(2))}kg`;
}

async function listarReglasIncidencias(runner = null) {
    const q = runner || db;
    await nodosBarrialesService.asegurarEsquemaNodosBarriales();

    const [reglasRes, etqRes] = await Promise.all([
        q.query(`
            SELECT nri.*,
                   bf.nombre AS familia_nombre
            FROM public.nodos_reglas_incidencias nri
            LEFT JOIN public.bunker_familias bf ON bf.id = nri.familia_bunker_id
            ORDER BY nri.familia_bunker_id NULLS LAST, nri.es_mix_o_granola DESC, nri.kilos_min ASC, nri.id ASC
        `),
        q.query(`
            SELECT ncc.insumo_etiqueta_default_id,
                   ing.nombre AS etiqueta_nombre,
                   COALESCE(ing.costo_patron, 20.00)::numeric(12,2) AS etiqueta_costo_patron
            FROM public.nodos_configuracion_canal ncc
            LEFT JOIN public.ingredientes ing ON ing.id = ncc.insumo_etiqueta_default_id
            WHERE ncc.id = 1
            LIMIT 1
        `)
    ]);

    return {
        ok: true,
        etiqueta_default: etqRes.rows[0] || null,
        reglas: reglasRes.rows || []
    };
}

async function guardarReglaIncidencia(runner = null, payload = {}) {
    await nodosBarrialesService.asegurarEsquemaNodosBarriales();
    const q = runner || db;

    const famId = (payload.familia_bunker_id !== undefined && payload.familia_bunker_id !== null && payload.familia_bunker_id !== '')
        ? Number(payload.familia_bunker_id)
        : null;
    const esMix = Boolean(payload.es_mix_o_granola);
    const kMin = Number(payload.kilos_min ?? 0);
    const kMax = Number(payload.kilos_max ?? 9999);
    const merma = Math.max(0, Math.min(50, round2(Number(payload.merma_fraccionamiento_pct ?? 0.5))));
    const segs = (payload.segundos_fraccionamiento_default !== undefined && payload.segundos_fraccionamiento_default !== null && payload.segundos_fraccionamiento_default !== '')
        ? round2(Number(payload.segundos_fraccionamiento_default))
        : null;
    const margenDef = Math.max(0, Math.min(300, round2(Number(payload.margen_lamda_default_pct ?? 25))));
    const activo = payload.activo !== undefined ? Boolean(payload.activo) : true;
    const notas = payload.notas !== undefined ? String(payload.notas || '').trim() || null : null;

    let savedRow;
    if (payload.id) {
        const upd = await q.query(
            `UPDATE public.nodos_reglas_incidencias
             SET familia_bunker_id = $1,
                 es_mix_o_granola = $2,
                 kilos_min = $3,
                 kilos_max = $4,
                 merma_fraccionamiento_pct = $5,
                 segundos_fraccionamiento_default = $6,
                 margen_lamda_default_pct = $7,
                 activo = $8,
                 notas = COALESCE($9, notas),
                 updated_at = NOW()
             WHERE id = $10
             RETURNING *`,
            [famId, esMix, kMin, kMax, merma, segs, margenDef, activo, notas, Number(payload.id)]
        );
        if (upd.rows.length === 0) {
            const err = new Error('Regla de incidencias no encontrada.');
            err.statusCode = 404;
            throw err;
        }
        savedRow = upd.rows[0];
    } else {
        const ins = await q.query(
            `INSERT INTO public.nodos_reglas_incidencias (
                familia_bunker_id, es_mix_o_granola, kilos_min, kilos_max,
                merma_fraccionamiento_pct, segundos_fraccionamiento_default,
                margen_lamda_default_pct, activo, notas, updated_at
             ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,NOW())
             ON CONFLICT ((COALESCE(familia_bunker_id, 0)), es_mix_o_granola, kilos_min, kilos_max)
             DO UPDATE SET
                merma_fraccionamiento_pct = EXCLUDED.merma_fraccionamiento_pct,
                segundos_fraccionamiento_default = EXCLUDED.segundos_fraccionamiento_default,
                margen_lamda_default_pct = EXCLUDED.margen_lamda_default_pct,
                activo = EXCLUDED.activo,
                notas = COALESCE(EXCLUDED.notas, public.nodos_reglas_incidencias.notas),
                updated_at = NOW()
             RETURNING *`,
            [famId, esMix, kMin, kMax, merma, segs, margenDef, activo, notas]
        );
        savedRow = ins.rows[0];
    }

    let cascadaRes = null;
    if (payload.recalcular !== false && !runner) {
        cascadaRes = await costosGrafoService.aplicarCascada(
            db,
            { tipo: 'REGLAS_INCIDENCIAS', familia_bunker_id: famId },
            {
                solo_canal_nodos: true,
                ninguna_lista_b2b: true,
                incluir_canal_nodos: true,
                omitir_b2b_sync: true,
                origen_cambio: 'REGLAS_INCIDENCIAS_NODOS',
                usuario: payload.usuario || 'ADMIN_NODOS'
            }
        );
    }

    return {
        ok: true,
        regla: savedRow,
        cascada_nodos: cascadaRes?.resumen || null
    };
}

async function obtenerCandidatosNivel1(runner = null) {
    const q = runner || db;
    await nodosBarrialesService.asegurarEsquemaNodosBarriales();

    const [
        ctx,
        ctxClasif,
        artRes,
        recRes,
        riRes,
        catExistRes,
        listasMayRes
    ] = await Promise.all([
        cargarContextoIncidenciasYTarifas(q),
        nodosBarrialesService.cargarContextoClasificacionIngredientes(q),
        q.query(`
            SELECT ba.articulo_id, ba.descripcion, ba.descripcion_generada,
                   ba.familia_id, bf.nombre AS familia_nombre,
                   COALESCE(ba.kilos_unidad, 0)::numeric(12,4) AS kilos_unidad,
                   COALESCE(ba.costo_base, 0)::numeric(14,2) AS costo_base,
                   COALESCE(ba.porcentaje_iva, 21)::numeric(6,2) AS porcentaje_iva,
                   COALESCE(ba.es_pack, false) AS es_pack,
                   COALESCE(ba.pack_unidades, 1) AS pack_unidades,
                   ba.propiedades_dinamicas
            FROM public.bunker_articulos ba
            LEFT JOIN public.bunker_familias bf ON bf.id = ba.familia_id
            WHERE COALESCE(ba.es_combo, false) = false
              AND COALESCE(ba.es_pack, false) = false
              AND COALESCE(ba.kilos_unidad, 0) > 0
              AND COALESCE(ba.kilos_unidad, 0) <= 1.05
              AND COALESCE(ba.familia_id, 0) <> ALL($1::int[])
              AND UPPER(ba.articulo_id) NOT LIKE 'NB-%'
            ORDER BY bf.nombre ASC NULLS LAST, COALESCE(ba.descripcion_generada, ba.articulo_id) ASC
        `, [FAMILIAS_EXCLUIDAS_SQL]),
        q.query(`
            SELECT DISTINCT ON (UPPER(BTRIM(articulo_numero)))
                   id, articulo_numero, articulo_sugerido_numero
            FROM public.recetas
            ORDER BY UPPER(BTRIM(articulo_numero)), fecha_creacion DESC NULLS LAST, id DESC
        `),
        q.query(`
            SELECT ri.receta_id, ri.ingrediente_id, COALESCE(ri.cantidad, 0)::numeric(14,4) AS cantidad,
                   ing.codigo AS ing_codigo, ing.nombre AS ing_nombre,
                   ing.articulo_vinculado_numero,
                   COALESCE(ing.rol_ingrediente, 'MATERIA_PRIMA') AS rol_ingrediente,
                   COALESCE(ing.es_insumo, false) AS es_insumo,
                   COALESCE(ing.es_envase_fraccionamiento, false) AS es_envase_fraccionamiento,
                   COALESCE(ing.costo_patron, 0)::numeric(14,2) AS costo_patron
            FROM public.receta_ingredientes ri
            JOIN public.ingredientes ing ON ing.id = ri.ingrediente_id
            ORDER BY ri.id ASC
        `),
        q.query(`SELECT id, UPPER(BTRIM(sku_nodo)) AS sku_key, activo FROM public.nodos_articulos_catalogo`),
        q.query(`
            SELECT UPPER(BTRIM(la.articulo_numero)) AS sku_key,
                   array_agg(la.lista_id ORDER BY la.lista_id ASC) AS lista_ids
            FROM public.bunker_lista_articulos la
            JOIN public.bunker_listas_precios lp ON lp.id = la.lista_id
            WHERE COALESCE(lp.canal_comercial, 'MAYORISTA') = 'MAYORISTA'
              AND la.disponible = true
            GROUP BY UPPER(BTRIM(la.articulo_numero))
        `)
    ]);

    const recetaBySku = new Map();
    for (const r of recRes.rows) {
        recetaBySku.set(String(r.articulo_numero || '').trim().toUpperCase(), r);
    }

    const itemsByRecetaId = new Map();
    for (const ri of riRes.rows) {
        const rid = Number(ri.receta_id);
        if (!itemsByRecetaId.has(rid)) itemsByRecetaId.set(rid, []);
        itemsByRecetaId.get(rid).push(ri);
    }

    const catBySku = new Map();
    for (const c of catExistRes.rows) {
        catBySku.set(c.sku_key, c);
    }

    const listasMayBySku = new Map();
    for (const l of listasMayRes.rows) {
        listasMayBySku.set(l.sku_key, (l.lista_ids || []).map(Number));
    }

    const tarifaActivaDefault = resolverTarifaActivaColaborador(ctx.fuentesTarifas, null, null);
    const candidatos = [];
    const omitidos = [];

    for (const ba of artRes.rows) {
        const sku = String(ba.articulo_id || '').trim();
        const skuKey = sku.toUpperCase();
        const yaExisteCat = catBySku.get(skuKey) || null;
        const kilosUnidad = Math.max(0.001, Number(ba.kilos_unidad || 1));
        const familiaId = ba.familia_id ? Number(ba.familia_id) : null;
        const familiaNombre = ba.familia_nombre || 'Frutos Secos';
        const propDin = (ba.propiedades_dinamicas && typeof ba.propiedades_dinamicas === 'object') ? ba.propiedades_dinamicas : {};
        const artPrincRaw = typeof propDin.articulo_principal === 'object'
            ? (propDin.articulo_principal?.valor || '')
            : (propDin.articulo_principal || '');
        const articuloPrincipalBunker = String(artPrincRaw || ba.descripcion || ba.descripcion_generada || sku).trim();
        const nomenclaturaBunker = String(ba.descripcion_generada || ba.descripcion || sku).trim();

        const rec = recetaBySku.get(skuKey) || null;
        const riItems = rec ? (itemsByRecetaId.get(Number(rec.id)) || []) : [];

        let modalidadOperativa = 'FRACCIONADO_PLANTA';
        let flujoLamda = 2;
        let origenTipo = 'INGREDIENTE';
        let ingredienteOrigenId = null;
        let costoInsumoKg = 0;
        let insumoEnvaseId = null;
        let cantidadEnvasesUnidad = 1;
        let costoEnvaseUnitario = 0;
        let costoEnvaseExtra = 0;

        if (!rec || riItems.length === 0) {
            // Artículo Flujo 1 sin receta -> Bulto/Envase de origen cerrado (ej: FGCX1K)
            const costoBa = Number(ba.costo_base || 0);
            if (costoBa <= 0) {
                omitidos.push({ sku, nombre: nomenclaturaBunker, motivo: 'SIN_RECETA_Y_COSTO_CERO' });
                continue;
            }
            modalidadOperativa = 'ENVASADO_ORIGEN';
            flujoLamda = 1;
            origenTipo = 'ARTICULO_BUNKER';
            costoInsumoKg = round2(costoBa / kilosUnidad);
            insumoEnvaseId = null;
            cantidadEnvasesUnidad = 0;
            costoEnvaseUnitario = 0;
        } else {
            let sumaAlimento = 0;
            let ingPrincipal = null;
            let envaseEncontrado = null;
            for (const ri of riItems) {
                const sub = Number(ri.cantidad || 0) * Number(ri.costo_patron || 0);
                if (ri.es_insumo) {
                    if (ri.es_envase_fraccionamiento || !envaseEncontrado) {
                        envaseEncontrado = ri;
                        cantidadEnvasesUnidad = Math.max(1, Number(ri.cantidad || 1));
                    }
                } else {
                    sumaAlimento += sub;
                    if (!ingPrincipal || Number(ri.cantidad || 0) > Number(ingPrincipal.cantidad || 0)) {
                        ingPrincipal = ri;
                    }
                }
            }

            ingredienteOrigenId = ingPrincipal ? Number(ingPrincipal.ingrediente_id) : null;
            if (sumaAlimento > 0) {
                costoInsumoKg = round2(sumaAlimento / kilosUnidad);
            } else if (Number(ba.costo_base || 0) > 0) {
                costoInsumoKg = round2(Number(ba.costo_base) / kilosUnidad);
            }

            if (costoInsumoKg <= 0) {
                omitidos.push({ sku, nombre: nomenclaturaBunker, motivo: 'COSTO_INSUMO_CERO' });
                continue;
            }

            if (envaseEncontrado) {
                insumoEnvaseId = Number(envaseEncontrado.ingrediente_id);
                costoEnvaseUnitario = Number(envaseEncontrado.costo_patron || 0);
            } else {
                const envRec = seleccionarEnvaseRecomendado(ctx.envases, kilosUnidad);
                if (envRec) {
                    insumoEnvaseId = Number(envRec.id);
                    cantidadEnvasesUnidad = 1;
                    costoEnvaseUnitario = Number(envRec.costo_patron || 0);
                }
            }

            if (ingPrincipal) {
                const ident = nodosBarrialesService.resolverIdentidadTecnicaIngrediente(
                    {
                        id: ingPrincipal.ingrediente_id,
                        codigo: ingPrincipal.ing_codigo,
                        nombre: ingPrincipal.ing_nombre,
                        articulo_vinculado_numero: ingPrincipal.articulo_vinculado_numero,
                        rol_ingrediente: ingPrincipal.rol_ingrediente
                    },
                    familiaNombre,
                    null,
                    ctxClasif.idsCompuestosSet,
                    ctxClasif.ctxRelaciones
                );
                flujoLamda = Number(ident?.flujo || 2);
                origenTipo = ident?.origen_tipo || 'INGREDIENTE';
            }

            const esBarritaPack6 = skuKey === 'BF6X50' || ingredienteOrigenId === 141;
            if (esBarritaPack6) {
                const cantFlowpacks = Math.max(1, Math.round(kilosUnidad / 0.05));
                costoEnvaseExtra = round2(cantFlowpacks * ctx.costoFlowpack181);
            }
        }

        const minMedidos = ctx.metricasBySku.get(skuKey);
        const segMedidos = minMedidos && minMedidos > 0 ? minMedidos * 60 : null;
        const incidencias = resolverIncidenciasParametricasNodo({
            modalidadOperativa,
            familiaBunkerId: familiaId,
            flujoLamda,
            esPackUnidades: false,
            kilosUnidad,
            segundosMedidosPlanta: segMedidos,
            reglasIncidencias: ctx.reglasIncidencias
        });

        const ivaPct = normalizarAlicuotaFiscal(ba.porcentaje_iva ?? 21, 21);
        const margenLamdaPct = incidencias.margen_lamda_sugerido_pct ?? 25;
        const calc = calcularCostoYPrecioCanonicoNodo({
            modalidad_operativa: incidencias.modalidad_operativa,
            costo_insumo_kg: costoInsumoKg,
            kilos_unidad: kilosUnidad,
            merma_fraccionamiento_pct: incidencias.merma_pct,
            costo_envase_unitario: incidencias.aplica_envase ? costoEnvaseUnitario : 0,
            cantidad_envases_unidad: incidencias.aplica_envase ? cantidadEnvasesUnidad : 0,
            costo_envase_extra: incidencias.aplica_envase ? costoEnvaseExtra : 0,
            costo_etiqueta_unitario: incidencias.aplica_etiqueta ? ctx.costoEtiquetaUnit : 0,
            cantidad_etiquetas_unidad: incidencias.aplica_etiqueta ? 1 : 0,
            segundos_fraccionamiento: incidencias.segundos_fraccionamiento,
            valor_hora_aplicado: tarifaActivaDefault.valor_hora,
            margen_lamda_pct: margenLamdaPct,
            iva_pct: ivaPct,
            iibb_pct: 4.00,
            margen_sugerido_gestor_pct: 28.00
        });

        const listasMay = listasMayBySku.get(skuKey) || [];
        candidatos.push({
            sku_nodo: sku,
            nombre_publico: nomenclaturaBunker,
            nomenclatura_bunker: nomenclaturaBunker,
            categoria_familiar: familiaNombre,
            familia_bunker_id: familiaId,
            familia_bunker_nombre: familiaNombre,
            articulo_principal_bunker: articuloPrincipalBunker,
            presentacion_etiqueta: construirPresentacionEtiqueta(kilosUnidad),
            flujo_lamda: flujoLamda,
            origen_tipo: origenTipo,
            ingrediente_origen_id: ingredienteOrigenId,
            articulo_bunker_origen_codigo: sku,
            kilos_unidad: kilosUnidad,
            insumo_envase_id: incidencias.aplica_envase ? insumoEnvaseId : null,
            cantidad_envases_unidad: incidencias.aplica_envase ? cantidadEnvasesUnidad : 0,
            tarifa_colaborador_id: tarifaActivaDefault.tarifa_colaborador_id,
            compartido_mayorista: listasMay.length > 0,
            listas_mayoristas_compartidas: listasMay,
            ya_en_catalogo: Boolean(yaExisteCat),
            catalogo_id_existente: yaExisteCat ? Number(yaExisteCat.id) : null,
            origen_segundos: incidencias.origen_segundos,
            calc
        });
    }

    return {
        candidatos,
        nuevos: candidatos.filter(c => !c.ya_en_catalogo),
        existentes: candidatos.filter(c => c.ya_en_catalogo),
        omitidos,
        tarifa_default: tarifaActivaDefault,
        etiqueta_costo_unit: ctx.costoEtiquetaUnit
    };
}

async function aplicarReglasEnCatalogoExistente(runner = null) {
    const target = runner || db;
    const res = await costosGrafoService.aplicarCascada(
        target,
        { tipo: 'FULL_GRAPH' },
        {
            solo_canal_nodos: true,
            ninguna_lista_b2b: true,
            incluir_canal_nodos: true,
            omitir_b2b_sync: true,
            origen_cambio: 'APLICAR_REGLAS_ETAPA6_NODOS',
            usuario: 'SEEDER_ETAPA6'
        }
    );
    return {
        ok: true,
        resumen: res.resumen || {}
    };
}

async function upsertLista8NodosExclusiva(client, lista8Id, item) {
    const calc = item.calc;
    const exRes = await client.query(
        `SELECT id
         FROM public.bunker_lista_articulos
         WHERE lista_id = $1
           AND UPPER(BTRIM(articulo_numero)) = UPPER(BTRIM($2))
         LIMIT 1`,
        [lista8Id, item.sku_nodo]
    );

    const minMo = round4(calc.segundos_fraccionamiento / 60);
    const moActiva = calc.costo_mano_obra_aplicado > 0;

    if (exRes.rows[0]) {
        await client.query(
            `UPDATE public.bunker_lista_articulos
             SET margen_ganancia = $1,
                 costo_base_sobrescrito = $2,
                 costo_tiempo = $3,
                 iva = $4,
                 precio_final = $5,
                 modo_calculo = 'AUTOMATIC',
                 disponible = true,
                 mano_obra_activa = $6,
                 minutos_mano_obra = $7,
                 tarifa_colaborador_id = COALESCE($8, tarifa_colaborador_id),
                 en_suspenso = false,
                 updated_at = NOW()
             WHERE id = $9
               AND lista_id = $10`,
            [
                calc.margen_lamda_pct,
                calc.costo_base_sobrescrito_lista8_kg,
                calc.costo_mano_obra_aplicado,
                calc.iva_pct,
                calc.precio_base_nodo_final,
                moActiva,
                minMo,
                item.tarifa_colaborador_id,
                exRes.rows[0].id,
                lista8Id
            ]
        );
        return 'updated';
    }

    await client.query(
        `INSERT INTO public.bunker_lista_articulos (
            lista_id, articulo_numero, margen_ganancia, costo_base_sobrescrito,
            costo_tiempo, iva, precio_final, modo_calculo, modo_iva,
            disponible, exencion_operativa, rendimiento_activo,
            mano_obra_activa, minutos_mano_obra, tarifa_colaborador_id, en_suspenso
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,'AUTOMATIC','COMPLETO',true,false,false,$8,$9,$10,false)`,
        [
            lista8Id,
            item.sku_nodo,
            calc.margen_lamda_pct,
            calc.costo_base_sobrescrito_lista8_kg,
            calc.costo_mano_obra_aplicado,
            calc.iva_pct,
            calc.precio_base_nodo_final,
            moActiva,
            minMo,
            item.tarifa_colaborador_id
        ]
    );
    return 'inserted';
}

async function sembrarCatalogoBaseNivel1(runner = null, { aplicarReglasExistentes = false, dryRun = false } = {}) {
    await nodosBarrialesService.asegurarEsquemaNodosBarriales();

    let reglasExistentesRes = null;
    if (aplicarReglasExistentes && !dryRun) {
        reglasExistentesRes = await aplicarReglasEnCatalogoExistente(runner);
    }

    const analisis = await obtenerCandidatosNivel1(runner);
    if (dryRun) {
        return {
            ok: true,
            dry_run: true,
            nivel: 1,
            candidatos_totales: analisis.candidatos.length,
            ya_existentes: analisis.existentes.length,
            a_insertar: analisis.nuevos.length,
            omitidos: analisis.omitidos,
            nuevos: analisis.nuevos.map(c => ({
                sku_nodo: c.sku_nodo,
                nombre_publico: c.nombre_publico,
                familia: c.familia_bunker_nombre,
                kilos_unidad: c.kilos_unidad,
                modalidad_operativa: c.calc.modalidad_operativa,
                merma_pct: c.calc.merma_fraccionamiento_pct,
                precio_base_nodo_final: c.calc.precio_base_nodo_final
            }))
        };
    }

    const isClient = runner && typeof runner.release === 'function';
    const ownClient = !isClient;
    const client = ownClient ? await db.connect() : runner;

    let insertadosCatalogo = 0;
    let lista8Insertados = 0;
    let lista8Actualizados = 0;

    try {
        if (ownClient) await client.query('BEGIN');

        const l8Res = await client.query(
            `SELECT id FROM public.bunker_listas_precios
             WHERE COALESCE(canal_comercial, 'MAYORISTA') = 'NODOS'
             ORDER BY id ASC LIMIT 1`
        );
        const lista8Id = l8Res.rows[0]?.id ? Number(l8Res.rows[0].id) : 8;

        for (const item of analisis.nuevos) {
            const c = item.calc;
            const ins = await client.query(
                `INSERT INTO public.nodos_articulos_catalogo (
                    sku_nodo, nombre_publico, categoria_familiar, presentacion_etiqueta,
                    flujo_lamda, origen_tipo, ingrediente_origen_id, articulo_bunker_origen_codigo,
                    kilos_unidad, insumo_envase_id, cantidad_envases_unidad, segundos_fraccionamiento,
                    tarifa_colaborador_id, valor_hora_aplicado, costo_insumo_kg,
                    costo_insumo_fraccion, costo_envase_aplicado, costo_mano_obra_aplicado,
                    margen_lamda_pct, iva_pct, iibb_pct, costo_puro_total,
                    precio_base_nodo_neto, precio_base_nodo_final,
                    margen_sugerido_gestor_pct, precio_sugerido_vecino, notas_tecnicas,
                    nomenclatura_bunker, familia_bunker_id, familia_bunker_nombre,
                    articulo_principal_bunker, compartido_mayorista, listas_mayoristas_compartidas,
                    modalidad_operativa, merma_fraccionamiento_pct, merma_personalizada,
                    costo_etiqueta_aplicado, segundos_personalizados,
                    activo, estado
                 ) VALUES (
                    $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29,$30,$31,$32,$33,$34,$35,false,$36,false,true,'APROBADO'
                 )
                 ON CONFLICT (sku_nodo) DO NOTHING
                 RETURNING id`,
                [
                    item.sku_nodo,
                    item.nombre_publico,
                    item.categoria_familiar,
                    item.presentacion_etiqueta,
                    item.flujo_lamda,
                    item.origen_tipo,
                    item.ingrediente_origen_id,
                    item.articulo_bunker_origen_codigo,
                    item.kilos_unidad,
                    item.insumo_envase_id,
                    item.cantidad_envases_unidad,
                    c.segundos_fraccionamiento,
                    item.tarifa_colaborador_id,
                    c.valor_hora_aplicado,
                    c.costo_insumo_kg,
                    c.costo_insumo_fraccion,
                    c.costo_envase_aplicado,
                    c.costo_mano_obra_aplicado,
                    c.margen_lamda_pct,
                    c.iva_pct,
                    4.00,
                    c.costo_puro_total,
                    c.precio_base_nodo_neto,
                    c.precio_base_nodo_final,
                    c.margen_sugerido_gestor_pct,
                    c.precio_sugerido_vecino,
                    `Sembrado Nivel 1 Catálogo Base (${c.modalidad_operativa})`,
                    item.nomenclatura_bunker,
                    item.familia_bunker_id,
                    item.familia_bunker_nombre,
                    item.articulo_principal_bunker,
                    item.compartido_mayorista,
                    JSON.stringify(item.listas_mayoristas_compartidas),
                    c.modalidad_operativa,
                    c.merma_fraccionamiento_pct,
                    c.costo_etiqueta_aplicado
                ]
            );
            if (ins.rows.length > 0) insertadosCatalogo++;

            const l8Op = await upsertLista8NodosExclusiva(client, lista8Id, item);
            if (l8Op === 'inserted') lista8Insertados++;
            else lista8Actualizados++;
        }

        if (ownClient) await client.query('COMMIT');
    } catch (err) {
        if (ownClient) {
            try { await client.query('ROLLBACK'); } catch (_) {}
        }
        throw err;
    } finally {
        if (ownClient) client.release();
    }

    return {
        ok: true,
        dry_run: false,
        nivel: 1,
        reglas_existentes: reglasExistentesRes?.resumen || null,
        candidatos_totales: analisis.candidatos.length,
        ya_existentes: analisis.existentes.length,
        insertados_catalogo: insertadosCatalogo,
        lista8_insertados: lista8Insertados,
        lista8_actualizados: lista8Actualizados,
        omitidos: analisis.omitidos
    };
}

async function sembrarCatalogoBaseEnNodo(runner = null, nodoIdOrSlug, { publicarPorDefecto = true, dryRun = false } = {}) {
    await nodosBarrialesService.asegurarEsquemaNodosBarriales();

    const isClient = runner && typeof runner.release === 'function';
    const ownClient = !isClient;
    const client = ownClient ? await db.connect() : runner;

    try {
        if (ownClient) await client.query('BEGIN');

        const rawKey = String(nodoIdOrSlug || '').trim();
        const isNumeric = /^\d+$/.test(rawKey);
        const nodoRes = await client.query(
            `SELECT id, slug, nombre_marca,
                    COALESCE(margen_gestor_default_pct, 28.00) AS margen_gestor_default_pct,
                    COALESCE(alicuota_iva_margen_pct, 21.00) AS alicuota_iva_margen_pct,
                    COALESCE(alicuota_iibb_margen_pct, 4.00) AS alicuota_iibb_margen_pct
             FROM public.nodos_maestro
             WHERE ($1::boolean AND id = $2::int)
                OR (NOT $1::boolean AND LOWER(BTRIM(slug)) = LOWER(BTRIM($3::text)))
             LIMIT 1`,
            [isNumeric, isNumeric ? Number(rawKey) : 0, rawKey]
        );

        if (nodoRes.rows.length === 0) {
            const err = new Error(`Nodo "${nodoIdOrSlug}" no encontrado.`);
            err.statusCode = 404;
            throw err;
        }
        const nodo = nodoRes.rows[0];

        const faltantesRes = await client.query(
            `SELECT nac.id AS articulo_catalogo_id, nac.sku_nodo, nac.nombre_publico,
                    nac.familia_bunker_nombre, nac.precio_base_nodo_final, nac.modalidad_operativa
             FROM public.nodos_articulos_catalogo nac
             WHERE COALESCE(nac.activo, true) = true
               AND COALESCE(nac.es_combo, false) = false
               AND COALESCE(nac.precio_base_nodo_final, 0) > 0
               AND NOT EXISTS (
                   SELECT 1 FROM public.nodos_ofertas_gestor nog
                   WHERE nog.nodo_id = $1 AND nog.articulo_catalogo_id = nac.id
               )
             ORDER BY nac.familia_bunker_nombre ASC NULLS LAST, nac.nombre_publico ASC`,
            [nodo.id]
        );

        if (dryRun) {
            if (ownClient) await client.query('ROLLBACK');
            return {
                ok: true,
                dry_run: true,
                nodo: { id: nodo.id, slug: nodo.slug, nombre_marca: nodo.nombre_marca },
                a_sembrar: faltantesRes.rows.length,
                publicado_tienda_default: Boolean(publicarPorDefecto),
                muestra: faltantesRes.rows.slice(0, 20)
            };
        }

        const margenDef = Number(nodo.margen_gestor_default_pct ?? 28);
        const ivaMargen = Number(nodo.alicuota_iva_margen_pct ?? 21);
        const iibbMargen = Number(nodo.alicuota_iibb_margen_pct ?? 4);

        let sembrados = 0;
        for (const cat of faltantesRes.rows) {
            const calc = calcularEscaleraTiendaNodo({
                costoBaseLamda: Number(cat.precio_base_nodo_final || 0),
                margenPct: margenDef,
                ivaPct: ivaMargen,
                iibbPct: iibbMargen
            });
            const ins = await client.query(
                `INSERT INTO public.nodos_ofertas_gestor (
                    nodo_id, articulo_catalogo_id,
                    precio_base_nodo_snapshot, margen_gestor_pct,
                    precio_venta_vecino, ganancia_unitaria_gestor,
                    habilitado_lamda, publicado_tienda, margen_personalizado
                 ) VALUES ($1,$2,$3,$4,$5,$6,true,$7,false)
                 ON CONFLICT (nodo_id, articulo_catalogo_id) DO NOTHING
                 RETURNING id`,
                [
                    nodo.id,
                    cat.articulo_catalogo_id,
                    Number(cat.precio_base_nodo_final || 0),
                    calc.margen_pct,
                    calc.precio_tienda,
                    calc.ganancia_neta_nodo,
                    Boolean(publicarPorDefecto)
                ]
            );
            if (ins.rows.length > 0) sembrados++;
        }

        const totalesRes = await client.query(
            `SELECT COUNT(*)::int AS total_ofertas,
                    COUNT(*) FILTER (WHERE publicado_tienda = true)::int AS publicadas,
                    COUNT(*) FILTER (WHERE publicado_tienda = false)::int AS apagadas,
                    COUNT(*) FILTER (WHERE margen_personalizado = true)::int AS margen_personalizado_count
             FROM public.nodos_ofertas_gestor
             WHERE nodo_id = $1`,
            [nodo.id]
        );

        if (ownClient) await client.query('COMMIT');
        return {
            ok: true,
            dry_run: false,
            nodo: { id: nodo.id, slug: nodo.slug, nombre_marca: nodo.nombre_marca },
            ofertas_nuevas_sembradas: sembrados,
            publicado_tienda_default: Boolean(publicarPorDefecto),
            resumen_nodo: totalesRes.rows[0] || {}
        };
    } catch (err) {
        if (ownClient) {
            try { await client.query('ROLLBACK'); } catch (_) {}
        }
        throw err;
    } finally {
        if (ownClient) client.release();
    }
}

async function previsualizarNivel2GranelesDryRun(runner = null) {
    const q = runner || db;
    await nodosBarrialesService.asegurarEsquemaNodosBarriales();

    const [ctx, ingGranelRes] = await Promise.all([
        cargarContextoIncidenciasYTarifas(q),
        q.query(`
            SELECT i.id, i.codigo, i.nombre, i.unidad_medida,
                   COALESCE(i.costo_patron, 0)::numeric(14,2) AS costo_patron,
                   i.articulo_vinculado_numero,
                   COALESCE(i.rol_ingrediente, 'MATERIA_PRIMA') AS rol_ingrediente
            FROM public.ingredientes i
            WHERE COALESCE(i.activo, true) = true
              AND COALESCE(i.es_insumo, false) = false
              AND COALESCE(i.habilitado_solicitud_nodos, true) = true
              AND COALESCE(i.costo_patron, 0) > 0
              AND NOT EXISTS (
                  SELECT 1 FROM public.nodos_articulos_catalogo nac
                  WHERE nac.ingrediente_origen_id = i.id
                    AND COALESCE(nac.activo, true) = true
                    AND COALESCE(nac.kilos_unidad, 0) <= 1.05
              )
              AND NOT EXISTS (
                  SELECT 1
                  FROM public.receta_ingredientes ri
                  JOIN public.recetas r ON r.id = ri.receta_id
                  JOIN public.bunker_articulos ba ON UPPER(ba.articulo_id) = UPPER(r.articulo_numero)
                  WHERE ri.ingrediente_id = i.id
                    AND COALESCE(ba.es_pack, false) = false
                    AND COALESCE(ba.es_combo, false) = false
                    AND COALESCE(ba.kilos_unidad, 0) > 0
                    AND COALESCE(ba.kilos_unidad, 0) <= 1.05
                    AND COALESCE(ba.familia_id, 0) <> ALL($1::int[])
                    AND UPPER(ba.articulo_id) NOT LIKE 'NB-%'
              )
            ORDER BY i.nombre ASC
        `, [FAMILIAS_EXCLUIDAS_SQL])
    ]);

    const ingIds = ingGranelRes.rows.map(r => Number(r.id));
    const taxMap = await nodosBarrialesService.resolverTaxonomiaOficialIngredienteBunker(q, ingIds);
    const tarifaDef = resolverTarifaActivaColaborador(ctx.fuentesTarifas, null, null);

    const porFamiliaMap = new Map();
    let totalPropuestasSkus = 0;
    let conFamiliaBunker = 0;
    let sinFamiliaBunker = 0;

    for (const ing of ingGranelRes.rows) {
        const tax = taxMap.get(Number(ing.id)) || null;
        const familiaId = tax?.familia_bunker_id ? Number(tax.familia_bunker_id) : null;
        const familiaNombre = tax?.familia_bunker_nombre || 'Sin Familia Búnker vinculada';
        const costoPatron = Number(ing.costo_patron || 0);

        if (familiaId) conFamiliaBunker++;
        else sinFamiliaBunker++;

        const esGramajeChico = (familiaId && FAMILIAS_GRAMAJE_CHICO_SET.has(familiaId)) || costoPatron >= 15000;
        const gramajes = esGramajeChico ? [0.25, 0.50] : [0.50, 1.00];

        const presentaciones = [];
        for (const kg of gramajes) {
            const envRec = seleccionarEnvaseRecomendado(ctx.envases, kg);
            const inc = resolverIncidenciasParametricasNodo({
                modalidadOperativa: 'FRACCIONADO_PLANTA',
                familiaBunkerId: familiaId,
                flujoLamda: 2,
                kilosUnidad: kg,
                reglasIncidencias: ctx.reglasIncidencias
            });
            const calc = calcularCostoYPrecioCanonicoNodo({
                modalidad_operativa: 'FRACCIONADO_PLANTA',
                costo_insumo_kg: costoPatron,
                kilos_unidad: kg,
                merma_fraccionamiento_pct: inc.merma_pct,
                costo_envase_unitario: envRec ? Number(envRec.costo_patron || 0) : 0,
                cantidad_envases_unidad: 1,
                costo_etiqueta_unitario: ctx.costoEtiquetaUnit,
                cantidad_etiquetas_unidad: 1,
                segundos_fraccionamiento: inc.segundos_fraccionamiento,
                valor_hora_aplicado: tarifaDef.valor_hora,
                margen_lamda_pct: inc.margen_lamda_sugerido_pct ?? 25,
                iva_pct: 21,
                iibb_pct: 4,
                margen_sugerido_gestor_pct: 28
            });
            presentaciones.push({
                gramaje_etiqueta: kg < 1 ? `${Math.round(kg * 1000)}g` : '1kg',
                kilos_unidad: kg,
                envase_nombre: envRec?.nombre || 'Envase estándar',
                merma_pct: calc.merma_fraccionamiento_pct,
                segundos: calc.segundos_fraccionamiento,
                precio_base_nodo_final: calc.precio_base_nodo_final,
                precio_sugerido_vecino: calc.precio_sugerido_vecino
            });
            totalPropuestasSkus++;
        }

        if (!porFamiliaMap.has(familiaNombre)) {
            porFamiliaMap.set(familiaNombre, {
                familia_bunker_id: familiaId,
                familia_nombre: familiaNombre,
                ingredientes: []
            });
        }
        porFamiliaMap.get(familiaNombre).ingredientes.push({
            ingrediente_id: Number(ing.id),
            codigo: ing.codigo || null,
            nombre: ing.nombre,
            costo_patron_kg: round2(costoPatron),
            articulo_vinculado_numero: ing.articulo_vinculado_numero || null,
            bunker_sku_hermano: tax?.bunker_sku_referencia || tax?.bunker_sku || null,
            presentaciones_propuestas: presentaciones
        });
    }

    const grupos = Array.from(porFamiliaMap.values())
        .sort((a, b) => {
            if (!a.familia_bunker_id && b.familia_bunker_id) return 1;
            if (a.familia_bunker_id && !b.familia_bunker_id) return -1;
            return a.familia_nombre.localeCompare(b.familia_nombre, 'es');
        });

    return {
        ok: true,
        dry_run: true,
        nivel: 2,
        total_ingredientes_granel: ingGranelRes.rows.length,
        con_familia_bunker: conFamiliaBunker,
        sin_familia_bunker: sinFamiliaBunker,
        total_presentaciones_propuestas: totalPropuestasSkus,
        grupos_por_familia: grupos
    };
}

async function sembrarNivel2Curado(runner = null, itemsCurados = [], { nodoSlug = 'paraiso', publicarPorDefecto = true, dryRun = false } = {}) {
    await nodosBarrialesService.asegurarEsquemaNodosBarriales();

    const lista = Array.isArray(itemsCurados) ? itemsCurados : [];
    if (lista.length === 0) {
        return { ok: true, dry_run: Boolean(dryRun), insertados: 0, omitidos_duplicado: [], items: [] };
    }

    const BunkerService = require('../../logistica/services/bunkerService');
    const isClient = runner && typeof runner.release === 'function';
    const ownClient = !isClient;
    const client = ownClient ? await db.connect() : runner;

    try {
        if (ownClient && !dryRun) await client.query('BEGIN');

        const ctx = await cargarContextoIncidenciasYTarifas(client);
        const tarifaDef = resolverTarifaActivaColaborador(ctx.fuentesTarifas, null, null);
        const l8Res = await client.query(
            `SELECT id FROM public.bunker_listas_precios
             WHERE COALESCE(canal_comercial, 'MAYORISTA') = 'NODOS'
             ORDER BY id ASC LIMIT 1`
        );
        const lista8Id = l8Res.rows[0]?.id ? Number(l8Res.rows[0].id) : 8;

        const propPlan = [];
        const omitidosDuplicado = [];
        const erroresValidacion = [];

        for (const entrada of lista) {
            const ingId = Number(entrada.ingrediente_id || 0);
            const gramajes = Array.isArray(entrada.gramajes) ? entrada.gramajes : [];
            if (!ingId || gramajes.length === 0) continue;

            const ingRes = await client.query(
                `SELECT id, codigo, nombre, unidad_medida, COALESCE(costo_patron, 0)::numeric(14,2) AS costo_patron,
                        articulo_vinculado_numero
                 FROM public.ingredientes
                 WHERE id = $1 LIMIT 1`,
                [ingId]
            );
            const ing = ingRes.rows[0] || null;
            if (!ing) {
                erroresValidacion.push({ ingrediente_id: ingId, error: 'INGREDIENTE_NO_EXISTE' });
                continue;
            }
            const costoKg = Number(ing.costo_patron || 0);
            if (costoKg <= 0) {
                erroresValidacion.push({ ingrediente_id: ingId, nombre: ing.nombre, error: 'COSTO_PATRON_NO_POSITIVO' });
                continue;
            }

            for (const kgRaw of gramajes) {
                const kg = Number(Number(kgRaw).toFixed(4));
                if (!(kg > 0)) continue;

                // Regla Higiene 1: Anti-duplicado por ingrediente + peso en nodos_articulos_catalogo
                const dupRes = await client.query(
                    `SELECT id, sku_nodo, nombre_publico, kilos_unidad
                     FROM public.nodos_articulos_catalogo
                     WHERE ingrediente_origen_id = $1
                       AND COALESCE(activo, true) = true
                       AND ABS(COALESCE(kilos_unidad, 0) - $2) < 0.005
                     LIMIT 1`,
                    [ingId, kg]
                );
                if (dupRes.rows[0]) {
                    omitidosDuplicado.push({
                        ingrediente_id: ingId,
                        ingrediente_nombre: ing.nombre,
                        kilos_unidad: kg,
                        sku_existente: dupRes.rows[0].sku_nodo,
                        nombre_existente: dupRes.rows[0].nombre_publico
                    });
                    continue;
                }

                // Regla Higiene 3: Construcción canónica Caso A con nomenclatura limpia sin siglas mayoristas
                const anatomia = await nodosBarrialesService.resolverAnatomiaNativaArticuloNodo(client, {
                    ingrediente_origen_id: ingId,
                    ing_origen_nombre: ing.nombre,
                    kilos_unidad: kg,
                    forzar_nueva_fraccion: true
                });
                if (!anatomia || !anatomia.tiene_hermano_bunker || !anatomia.familia_id || !anatomia.sku_nativo) {
                    erroresValidacion.push({ ingrediente_id: ingId, nombre: ing.nombre, kilos_unidad: kg, error: 'SIN_HERMANO_CANONICO' });
                    continue;
                }
                const sku = String(anatomia.sku_nativo).trim();
                if (/^(NB-|EMB-)/i.test(sku)) {
                    erroresValidacion.push({ ingrediente_id: ingId, nombre: ing.nombre, kilos_unidad: kg, sku, error: 'SKU_PREFIJO_PROHIBIDO' });
                    continue;
                }

                const hnoRes = await client.query(
                    `SELECT ba.porcentaje_iva, ba.articulo_id, r.articulo_sugerido_numero
                     FROM public.bunker_articulos ba
                     LEFT JOIN public.recetas r ON UPPER(BTRIM(r.articulo_numero)) = UPPER(BTRIM(ba.articulo_id))
                     WHERE UPPER(BTRIM(ba.articulo_id)) = UPPER(BTRIM($1))
                     LIMIT 1`,
                    [anatomia.hermano_referencia_sku]
                );
                const hnoInfo = hnoRes.rows[0] || {};
                const ivaPct = normalizarAlicuotaFiscal(hnoInfo.porcentaje_iva ?? 21, 21);
                const artSugeridoReceta = String(
                    ing.articulo_vinculado_numero
                    || hnoInfo.articulo_sugerido_numero
                    || anatomia.hermano_referencia_sku
                ).trim();

                // Normalizar ejes para display consumidor final (COMPLETO, sin prefijo "SEM ")
                const posicionesLimpias = {};
                for (const [kPos, pVal] of Object.entries(anatomia.posiciones || {})) {
                    if (!pVal || typeof pVal !== 'object') continue;
                    const cloned = { ...pVal, modo_display: 'COMPLETO' };
                    if (ingId === 34 && kPos === 'pos_5') {
                        cloned.silencioso = false;
                    }
                    posicionesLimpias[kPos] = cloned;
                }
                const propsLimpias = {
                    ...(anatomia.propiedades_estructurales || {}),
                    incluir_familia: false,
                    modo_display_familia: 'COMPLETO',
                    modo_display_principal: 'COMPLETO'
                };
                const nomenclaturaLimpia = nodosBarrialesService.ensamblarDescripcionOficialBunker({
                    ...propsLimpias,
                    posiciones: posicionesLimpias,
                    kilos_unidad: kg,
                    es_pack: false,
                    pack_unidades: 1
                }) || anatomia.nomenclatura_bunker;

                // Verificar colisión en bunker_articulos antes de escribir
                const colRes = await client.query(
                    `SELECT ba.articulo_id, ba.kilos_unidad, ba.descripcion_generada,
                            (
                                SELECT ri.ingrediente_id
                                FROM public.recetas r
                                JOIN public.receta_ingredientes ri ON ri.receta_id = r.id
                                JOIN public.ingredientes i ON i.id = ri.ingrediente_id
                                WHERE UPPER(BTRIM(r.articulo_numero)) = UPPER(BTRIM(ba.articulo_id))
                                  AND COALESCE(i.es_insumo, false) = false
                                ORDER BY ri.cantidad DESC LIMIT 1
                            ) AS ing_id_bunker
                     FROM public.bunker_articulos ba
                     WHERE UPPER(BTRIM(ba.articulo_id)) = UPPER(BTRIM($1))
                     LIMIT 1`,
                    [sku]
                );
                const colRow = colRes.rows[0] || null;
                let yaExisteExactoEnBunker = false;
                if (colRow) {
                    const mismoIng = Number(colRow.ing_id_bunker || 0) === ingId;
                    const mismoPeso = Math.abs(Number(colRow.kilos_unidad || 0) - kg) < 0.005;
                    if (!mismoIng || !mismoPeso) {
                        throw new Error(`Colisión SKU "${sku}" en bunker_articulos (existente: ing=${colRow.ing_id_bunker}, kg=${colRow.kilos_unidad}; nuevo: ing=${ingId}, kg=${kg}).`);
                    }
                    yaExisteExactoEnBunker = true;
                }

                const envRec = seleccionarEnvaseRecomendado(ctx.envases, kg);
                const incidencias = resolverIncidenciasParametricasNodo({
                    modalidadOperativa: 'FRACCIONADO_PLANTA',
                    familiaBunkerId: anatomia.familia_id,
                    flujoLamda: 2,
                    esPackUnidades: false,
                    kilosUnidad: kg,
                    reglasIncidencias: ctx.reglasIncidencias
                });

                const calc = calcularCostoYPrecioCanonicoNodo({
                    modalidad_operativa: 'FRACCIONADO_PLANTA',
                    costo_insumo_kg: costoKg,
                    kilos_unidad: kg,
                    merma_fraccionamiento_pct: incidencias.merma_pct,
                    costo_envase_unitario: envRec ? Number(envRec.costo_patron || 0) : 0,
                    cantidad_envases_unidad: envRec ? 1 : 0,
                    costo_etiqueta_unitario: ctx.costoEtiquetaUnit,
                    cantidad_etiquetas_unidad: 1,
                    segundos_fraccionamiento: incidencias.segundos_fraccionamiento,
                    valor_hora_aplicado: tarifaDef.valor_hora,
                    margen_lamda_pct: incidencias.margen_lamda_sugerido_pct ?? 25,
                    iva_pct: ivaPct,
                    iibb_pct: 4.00,
                    margen_sugerido_gestor_pct: 28.00
                });

                const entry = {
                    ingrediente_id: ingId,
                    ingrediente_nombre: ing.nombre,
                    sku_nodo: sku,
                    nombre_publico: nomenclaturaLimpia,
                    familia_bunker_id: Number(anatomia.familia_id),
                    familia_bunker_nombre: anatomia.familia_nombre,
                    rubro: anatomia.rubro || null,
                    sub_rubro: anatomia.sub_rubro || null,
                    articulo_principal: anatomia.articulo_principal,
                    hermano_sku: anatomia.hermano_referencia_sku,
                    articulo_sugerido_numero: artSugeridoReceta,
                    kilos_unidad: kg,
                    presentacion_etiqueta: construirPresentacionEtiqueta(kg),
                    envase_id: envRec ? Number(envRec.id) : null,
                    envase_nombre: envRec?.nombre || null,
                    tarifa_colaborador_id: tarifaDef.tarifa_colaborador_id,
                    ya_existe_en_bunker: yaExisteExactoEnBunker,
                    props_limpias: propsLimpias,
                    posiciones_limpias: posicionesLimpias,
                    calc
                };
                propPlan.push(entry);

                if (dryRun) continue;

                if (!yaExisteExactoEnBunker) {
                    const ingredientesReceta = [
                        {
                            ingrediente_id: ing.id,
                            nombre_ingrediente: ing.nombre,
                            unidad_medida: ing.unidad_medida || 'Kilo',
                            cantidad: kg,
                            fase_produccion: 'interna'
                        }
                    ];
                    if (envRec) {
                        ingredientesReceta.push({
                            ingrediente_id: Number(envRec.id),
                            nombre_ingrediente: envRec.nombre,
                            unidad_medida: 'Unidades',
                            cantidad: 1,
                            fase_produccion: 'interna'
                        });
                    }

                    await BunkerService.crearArticuloCanonico(client, {
                        articulo_id: sku,
                        codigo_barras: sku,
                        familia_id: entry.familia_bunker_id,
                        modo_creacion: 'CASO_A_HERMANO',
                        exigir_diccionario_estricto: false,
                        descripcion: entry.articulo_principal || entry.nombre_publico,
                        descripcion_generada: entry.nombre_publico,
                        kilos_unidad: kg,
                        costo_base: round2(calc.costo_insumo_fraccion + calc.costo_envase_aplicado),
                        porcentaje_iva: ivaPct,
                        rubro: entry.rubro,
                        sub_rubro: entry.sub_rubro,
                        es_pack: false,
                        pack_unidades: 1,
                        expresado_en_gramos: kg < 1,
                        propiedades_dinamicas: {
                            ...propsLimpias,
                            posiciones: posicionesLimpias,
                            canal_nodos_barriales: true,
                            sku_nodo: sku,
                            compartido_mayorista: false,
                            listas_mayoristas_compartidas: []
                        },
                        minutos_mano_obra: round4(calc.segundos_fraccionamiento / 60),
                        tarifa_colaborador_id: tarifaDef.tarifa_colaborador_id,
                        actualizar_si_existe: false,
                        receta: {
                            articulo_sugerido_numero: artSugeridoReceta,
                            reemplazar_ingredientes: true,
                            ingredientes: ingredientesReceta
                        }
                    });
                }

                await client.query(
                    `INSERT INTO public.nodos_articulos_catalogo (
                        sku_nodo, nombre_publico, categoria_familiar, presentacion_etiqueta,
                        flujo_lamda, origen_tipo, ingrediente_origen_id, articulo_bunker_origen_codigo,
                        kilos_unidad, insumo_envase_id, cantidad_envases_unidad, segundos_fraccionamiento,
                        tarifa_colaborador_id, valor_hora_aplicado, costo_insumo_kg,
                        costo_insumo_fraccion, costo_envase_aplicado, costo_mano_obra_aplicado,
                        margen_lamda_pct, iva_pct, iibb_pct, costo_puro_total,
                        precio_base_nodo_neto, precio_base_nodo_final,
                        margen_sugerido_gestor_pct, precio_sugerido_vecino, notas_tecnicas,
                        nomenclatura_bunker, familia_bunker_id, familia_bunker_nombre,
                        articulo_principal_bunker, compartido_mayorista, listas_mayoristas_compartidas,
                        modalidad_operativa, merma_fraccionamiento_pct, merma_personalizada,
                        costo_etiqueta_aplicado, segundos_personalizados,
                        activo, estado
                     ) VALUES (
                        $1,$2,$3,$4,2,'INGREDIENTE',$5,$1,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,4.00,$18,$19,$20,$21,$22,$23,$2,$24,$25,$26,false,'[]'::jsonb,'FRACCIONADO_PLANTA',$27,false,$28,false,true,'APROBADO'
                     )
                     ON CONFLICT (sku_nodo) DO NOTHING`,
                    [
                        sku,
                        entry.nombre_publico,
                        entry.familia_bunker_nombre,
                        entry.presentacion_etiqueta,
                        ingId,
                        kg,
                        entry.envase_id,
                        entry.envase_id ? 1 : 0,
                        calc.segundos_fraccionamiento,
                        entry.tarifa_colaborador_id,
                        calc.valor_hora_aplicado,
                        calc.costo_insumo_kg,
                        calc.costo_insumo_fraccion,
                        calc.costo_envase_aplicado,
                        calc.costo_mano_obra_aplicado,
                        calc.margen_lamda_pct,
                        calc.iva_pct,
                        calc.costo_puro_total,
                        calc.precio_base_nodo_neto,
                        calc.precio_base_nodo_final,
                        calc.margen_sugerido_gestor_pct,
                        calc.precio_sugerido_vecino,
                        `Sembrado Nivel 2 Curado Caso A (hermano: ${entry.hermano_sku})`,
                        entry.familia_bunker_id,
                        entry.familia_bunker_nombre,
                        entry.articulo_principal,
                        calc.merma_fraccionamiento_pct,
                        calc.costo_etiqueta_aplicado
                    ]
                );

                // Regla Higiene 2: EXCLUSIVAMENTE Lista 8 (canal_comercial = 'NODOS'), cero listas B2B
                await upsertLista8NodosExclusiva(client, lista8Id, entry);
            }
        }

        let resNodo = null;
        if (!dryRun && nodoSlug) {
            resNodo = await sembrarCatalogoBaseEnNodo(client, nodoSlug, {
                publicarPorDefecto,
                dryRun: false
            });
        }

        if (ownClient && !dryRun) await client.query('COMMIT');

        return {
            ok: true,
            dry_run: Boolean(dryRun),
            nivel: 2,
            curado: true,
            creados_catalogo: dryRun ? 0 : propPlan.length,
            a_crear: dryRun ? propPlan.length : 0,
            omitidos_duplicado: omitidosDuplicado,
            errores_validacion: erroresValidacion,
            sembrado_nodo: resNodo,
            items: propPlan.map(p => ({
                ingrediente_id: p.ingrediente_id,
                ingrediente_nombre: p.ingrediente_nombre,
                sku_nodo: p.sku_nodo,
                nombre_publico: p.nombre_publico,
                familia: p.familia_bunker_nombre,
                kilos_unidad: p.kilos_unidad,
                iva_pct: p.calc.iva_pct,
                merma_pct: p.calc.merma_fraccionamiento_pct,
                precio_base_nodo_final: p.calc.precio_base_nodo_final,
                precio_sugerido_vecino: p.calc.precio_sugerido_vecino,
                hermano_sku: p.hermano_sku,
                ya_existe_en_bunker: p.ya_existe_en_bunker
            }))
        };
    } catch (err) {
        if (ownClient && !dryRun) {
            try { await client.query('ROLLBACK'); } catch (_) {}
        }
        throw err;
    } finally {
        if (ownClient) client.release();
    }
}

module.exports = {
    listarReglasIncidencias,
    guardarReglaIncidencia,
    obtenerCandidatosNivel1,
    aplicarReglasEnCatalogoExistente,
    sembrarCatalogoBaseNivel1,
    sembrarCatalogoBaseEnNodo,
    previsualizarNivel2GranelesDryRun,
    sembrarNivel2Curado
};
