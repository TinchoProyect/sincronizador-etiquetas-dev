'use strict';

/**
 * Motor Canónico de Estado Comercial LAMDA (Paquete 2 — "En Suspenso" / "Solicitar cotización")
 * -----------------------------------------------------------------------------------------------
 * Fuente única de verdad compartida entre :3000 (CRM Hub), :3002 (Producción/Pizarra/Radar/Nodos),
 * :3003 (Presupuestos), :3005 (Búnker/PDFs) y syncB2BPrecios.js.
 *
 * Principios estructurales:
 *  1. 100% catálogo general (cero IDs/SKUs hardcodeados).
 *  2. Cero falsos positivos por bunker_articulos.costo_base fósil en artículos con receta, pack, combo o UP:
 *     siempre resuelve el costo vivo desde el grafo de costos antes de evaluar pérdida neta.
 *  3. Respeta al centavo el régimen de IVA real (modo_iva: COMPLETO / MEDIO / SIN|EXENTO) y mano_obra_activa.
 *  4. Exención consciente anclada al costo vivo al momento de aprobarla, con tolerancia del +2%:
 *     si el costo sube > 2%, caduca automáticamente y re-evalúa suspensión.
 */

const round2 = (n) => {
    const val = Number(n) || 0;
    return Math.round((val + Math.sign(val) * 1e-11) * 100) / 100;
};

const normSku = (s) => String(s || '').trim().toUpperCase();

const COLUMNAS_ESTADO_SUSPENSO = [
    'en_suspenso',
    'motivo_suspenso',
    'suspenso_desde',
    'exencion_margen_activa',
    'exencion_margen_motivo',
    'exencion_margen_usuario',
    'exencion_margen_fecha',
    'exencion_margen_costo_base_ref'
];

const MOTIVOS_SUSPENSO = {
    PRECIO_CERO: 'PRECIO_CERO',
    MARGEN_CERO: 'MARGEN_CERO',
    PERDIDA_NETA: 'PERDIDA_NETA'
};

const ETIQUETAS_MOTIVO_SUSPENSO = {
    PRECIO_CERO: 'Precio $0,00 o inválido',
    MARGEN_CERO: 'Margen <= 0%',
    PERDIDA_NETA: 'Ganancia real <= $0 (venta a pérdida)'
};

function etiquetaMotivoSuspenso(motivo) {
    const key = String(motivo || '').trim().toUpperCase();
    return ETIQUETAS_MOTIVO_SUSPENSO[key] || 'Rentabilidad inválida / requiere revisión';
}

/**
 * Migración idempotente con fast-path 100% solo lectura para las columnas de Estado Comercial
 * sobre `public.bunker_lista_articulos`.
 */
async function asegurarEsquemaEstadoSuspenso(runner) {
    if (!runner || typeof runner.query !== 'function') {
        return { ok: false, fast_path: false, ddl_emitidos: 0, error: 'Runner DB inválido' };
    }

    const [colRes, idxRes] = await Promise.all([
        runner.query(
            `SELECT column_name
             FROM information_schema.columns
             WHERE table_schema = 'public'
               AND table_name = 'bunker_lista_articulos'
               AND column_name = ANY($1::text[])`,
            [COLUMNAS_ESTADO_SUSPENSO]
        ),
        runner.query(
            `SELECT 1
             FROM pg_indexes
             WHERE schemaname = 'public'
               AND tablename = 'bunker_lista_articulos'
               AND indexname = 'idx_bunker_lista_articulos_en_suspenso'
             LIMIT 1`
        )
    ]);

    if (colRes.rows.length === COLUMNAS_ESTADO_SUSPENSO.length && idxRes.rowCount > 0) {
        return { ok: true, fast_path: true, ddl_emitidos: 0 };
    }

    let ddlEmitidos = 0;
    if (colRes.rows.length < COLUMNAS_ESTADO_SUSPENSO.length) {
        await runner.query(`
            ALTER TABLE public.bunker_lista_articulos
              ADD COLUMN IF NOT EXISTS en_suspenso BOOLEAN NOT NULL DEFAULT false,
              ADD COLUMN IF NOT EXISTS motivo_suspenso VARCHAR(60) NULL,
              ADD COLUMN IF NOT EXISTS suspenso_desde TIMESTAMPTZ NULL,
              ADD COLUMN IF NOT EXISTS exencion_margen_activa BOOLEAN NOT NULL DEFAULT false,
              ADD COLUMN IF NOT EXISTS exencion_margen_motivo TEXT NULL,
              ADD COLUMN IF NOT EXISTS exencion_margen_usuario VARCHAR(120) NULL,
              ADD COLUMN IF NOT EXISTS exencion_margen_fecha TIMESTAMPTZ NULL,
              ADD COLUMN IF NOT EXISTS exencion_margen_costo_base_ref NUMERIC(14,2) NULL;
        `);
        ddlEmitidos += 1;
    }

    if (idxRes.rowCount === 0) {
        await runner.query(`
            CREATE INDEX IF NOT EXISTS idx_bunker_lista_articulos_en_suspenso
              ON public.bunker_lista_articulos (lista_id, articulo_numero)
              WHERE en_suspenso = true;
        `);
        ddlEmitidos += 1;
    }

    return { ok: true, fast_path: false, ddl_emitidos: ddlEmitidos };
}

/**
 * Calcula la alícuota efectiva de IVA de venta respetando modo_iva de la lista:
 * COMPLETO -> ivaLista (o porcentajeIvaArticulo)
 * MEDIO    -> (porcentajeIvaArticulo || ivaLista) / 2
 * SIN/EXENTO/NO -> 0
 */
function calcularIvaVentaEfectivo({ ivaLista = 21, modoIva = 'COMPLETO', porcentajeIvaArticulo = null } = {}) {
    const ivaArt = porcentajeIvaArticulo !== undefined && porcentajeIvaArticulo !== null
        ? Number(porcentajeIvaArticulo)
        : null;
    const ivaBase = Number(ivaLista ?? ivaArt ?? 21);
    const modo = String(modoIva || 'COMPLETO').trim().toUpperCase();
    if (modo === 'MEDIO') {
        return Math.max(0, ((ivaArt !== null && Number.isFinite(ivaArt) ? ivaArt : ivaBase) / 2));
    }
    if (['SIN', 'EXENTO', 'NO'].includes(modo)) {
        return 0;
    }
    return Math.max(0, Number.isFinite(ivaBase) ? ivaBase : 21);
}

/**
 * Resuelve el costo base por KG vivo para una fila de bunker_lista_articulos sin falsos positivos:
 * - Si es artículo derivado (receta, pack, combo o UP) y existe costo vivo del grafo, SIEMPRE prioriza el grafo vivo.
 * - Si es LDN 1 directo, respeta costo_base_sobrescrito de la lista salvo fila MANUAL desactualizada frente a bunker_articulos.
 */
function resolverCostoBaseKiloVivoParaFila({ art, la, costoGrafoUnrounded = null, esDerivado = false } = {}) {
    const kilos = Math.max(0.001, Number(art?.kilos_unidad || 1));
    const grafoNum = Number(costoGrafoUnrounded);

    if (esDerivado && Number.isFinite(grafoNum) && grafoNum > 0) {
        return grafoNum / kilos;
    }

    const sob = la?.costo_base_sobrescrito;
    const sobNum = (sob !== null && sob !== undefined && sob !== '') ? Number(sob) : NaN;
    const artBaseKg = Number(art?.costo_base || 0) / kilos;

    if (Number.isFinite(sobNum) && sobNum > 0) {
        const esManual = String(la?.modo_calculo || '').trim().toUpperCase() === 'MANUAL';
        if (esManual && artBaseKg > 0 && art?.updated_at && la?.updated_at) {
            const tsArt = new Date(art.updated_at).getTime();
            const tsLa = new Date(la.updated_at).getTime();
            if (Number.isFinite(tsArt) && Number.isFinite(tsLa) && tsArt > tsLa) {
                return artBaseKg;
            }
        }
        return sobNum;
    }

    return Number.isFinite(artBaseKg) ? artBaseKg : 0;
}

/**
 * Función pura y determinista que evalúa el estado comercial de una fila de lista de precios.
 */
function evaluarEstadoComercialFila({
    disponible = false,
    precioFinal = 0,
    margenGanancia = 0,
    cBaseKgVivo = 0,
    kilos = 1,
    insumosTotal = 0,
    costoTiempo = 0,
    manoObraActiva = true,
    ivaLista = 21,
    modoIva = 'COMPLETO',
    porcentajeIvaArticulo = 21,
    iibbPct = 4,
    pisoGananciaReal = 500,
    exencionActiva = false,
    exencionCostoRef = null
} = {}) {
    const k = Math.max(0.001, Number(kilos) || 1);
    const cKg = Math.max(0, Number(cBaseKgVivo) || 0);
    const ins = Math.max(0, Number(insumosTotal) || 0);
    const costoBultoVivo = round2((cKg * k) + ins);
    const cTiempo = manoObraActiva === false ? 0 : Math.max(0, Number(costoTiempo) || 0);
    const pFinal = Number(precioFinal || 0);
    const margen = Number(margenGanancia ?? 0);
    const ivaVentaPct = calcularIvaVentaEfectivo({ ivaLista, modoIva, porcentajeIvaArticulo });
    const ivaCompraPct = Math.max(0, Number(porcentajeIvaArticulo ?? 21));
    const ivaCoeff = 1 + (ivaVentaPct / 100);
    const precioSinIva = ivaCoeff > 0 ? (pFinal / ivaCoeff) : pFinal;
    const iibb = pFinal * (Math.max(0, Number(iibbPct ?? 4)) / 100);
    const gananciaNeta = precioSinIva - cTiempo - costoBultoVivo;
    const gananciaSinIibb = gananciaNeta - iibb;
    const ivaVenta = precioSinIva * (ivaVentaPct / 100);
    const ivaCompra = costoBultoVivo * (ivaCompraPct / 100);
    const diferenciaIvaARendir = Math.max(0, ivaVenta - ivaCompra);
    const gananciaReal = costoBultoVivo > 0 ? round2(gananciaSinIibb - diferenciaIvaARendir) : null;

    if (disponible !== true) {
        return {
            en_suspenso: false,
            motivo_suspenso: null,
            motivo_bruto: null,
            motivo_etiqueta: null,
            exencion_vigente: false,
            exencion_caducada: false,
            alerta_rentabilidad_baja: false,
            ganancia_real: gananciaReal,
            costo_bulto_vivo: costoBultoVivo,
            c_tiempo: round2(cTiempo),
            iva_venta_pct: round2(ivaVentaPct),
            diferencia_iva_a_rendir: round2(diferenciaIvaARendir)
        };
    }

    let motivoBruto = null;
    if (!Number.isFinite(pFinal) || pFinal <= 0) {
        motivoBruto = MOTIVOS_SUSPENSO.PRECIO_CERO;
    } else if (!Number.isFinite(margen) || margen <= 0) {
        motivoBruto = MOTIVOS_SUSPENSO.MARGEN_CERO;
    } else if (costoBultoVivo > 0 && gananciaReal !== null && gananciaReal <= 0) {
        motivoBruto = MOTIVOS_SUSPENSO.PERDIDA_NETA;
    }

    const tieneExencionFlag = exencionActiva === true;
    const refCosto = Number(exencionCostoRef || 0);
    const toleranciaTope = refCosto > 0 ? (refCosto * 1.02 + 1e-6) : 0;
    const costoSuperoTolerancia = costoBultoVivo > 0
        ? (refCosto <= 0 || costoBultoVivo > toleranciaTope)
        : false;

    let exencionVigente = false;
    let exencionCaducada = false;
    let enSuspenso = Boolean(motivoBruto);
    let motivoSuspenso = motivoBruto;

    if (tieneExencionFlag) {
        // PRECIO_CERO jamás puede recibir exención
        if (pFinal <= 0) {
            exencionVigente = false;
            exencionCaducada = true;
            enSuspenso = true;
            motivoSuspenso = MOTIVOS_SUSPENSO.PRECIO_CERO;
        } else if (!costoSuperoTolerancia) {
            exencionVigente = true;
            exencionCaducada = false;
            enSuspenso = false;
            motivoSuspenso = null;
        } else {
            exencionVigente = false;
            exencionCaducada = true;
            enSuspenso = Boolean(motivoBruto);
            motivoSuspenso = motivoBruto;
        }
    }

    const piso = Number.isFinite(Number(pisoGananciaReal)) && Number(pisoGananciaReal) >= 0
        ? Number(pisoGananciaReal)
        : 500;
    const alertaRentabilidadBaja = !enSuspenso
        && !exencionVigente
        && gananciaReal !== null
        && gananciaReal > 0
        && gananciaReal < piso;

    return {
        en_suspenso: enSuspenso,
        motivo_suspenso: motivoSuspenso,
        motivo_bruto: motivoBruto,
        motivo_etiqueta: motivoSuspenso ? etiquetaMotivoSuspenso(motivoSuspenso) : null,
        exencion_vigente: exencionVigente,
        exencion_caducada: exencionCaducada,
        alerta_rentabilidad_baja: alertaRentabilidadBaja,
        ganancia_real: gananciaReal,
        costo_bulto_vivo: costoBultoVivo,
        c_tiempo: round2(cTiempo),
        iva_venta_pct: round2(ivaVentaPct),
        diferencia_iva_a_rendir: round2(diferenciaIvaARendir)
    };
}

/**
 * Recalcula y (salvo soloSimular=true) persiste en `public.bunker_lista_articulos` los flags
 * `en_suspenso`, `motivo_suspenso`, `suspenso_desde` y caducidad automática de exenciones (> 2%).
 * Opera íntegramente sobre el runner pasado (pool o client transaccional).
 */
async function recalcularYPersistirSuspensoBunker(runner, opciones = {}) {
    if (!runner || typeof runner.query !== 'function') {
        throw new Error('Runner PostgreSQL requerido para recalcular Estado Comercial.');
    }
    const opts = (opciones && typeof opciones === 'object') ? opciones : {};
    const soloSimular = Boolean(opts.soloSimular);

    if (!soloSimular) {
        await asegurarEsquemaEstadoSuspenso(runner);
    }

    const costosGrafoService = require('../produccion/services/costosGrafoService');
    const grafo = opts.grafoVivoOverride || await costosGrafoService.calcularCostosVivosCatalogo(runner, opts.snapshotOverride || null);
    const { snapshot, artCost, artUnrounded, esDerivadoSet, resolverInsumosLista } = grafo;

    const skusFilter = Array.isArray(opts.skus) && opts.skus.length > 0
        ? new Set(opts.skus.map(normSku).filter(Boolean))
        : null;
    const listaIdsFilter = Array.isArray(opts.listaIds) && opts.listaIds.length > 0
        ? new Set(opts.listaIds.map(Number).filter(n => Number.isFinite(n) && n > 0))
        : null;
    const piso = Number.isFinite(Number(opts.pisoGananciaReal))
        ? Number(opts.pisoGananciaReal)
        : costosGrafoService.GANANCIA_REAL_MINIMA_DEFAULT;

    let evaluadas = 0;
    const updates = [];
    const filasEnSuspenso = [];
    const exencionesCaducadas = [];

    for (const [skuKey, laRows] of snapshot.listaArticulosBySku.entries()) {
        if (skusFilter && !skusFilter.has(skuKey)) continue;
        const art = snapshot.artBySku.get(skuKey);
        if (!art) continue;
        const esDerivado = esDerivadoSet.has(skuKey);
        const costoGrafoUnrounded = artUnrounded.get(skuKey) ?? artCost.get(skuKey) ?? null;

        for (const la of laRows) {
            if (listaIdsFilter && !listaIdsFilter.has(Number(la.lista_id))) continue;
            evaluadas += 1;

            const listaMeta = snapshot.listaById.get(Number(la.lista_id));
            const insTotal = resolverInsumosLista(snapshot, la, artCost);
            const cBaseKgVivo = resolverCostoBaseKiloVivoParaFila({
                art,
                la,
                costoGrafoUnrounded,
                esDerivado
            });

            const esCompraDirectaDormida = art.receta_dormida === true;
            const ev = evaluarEstadoComercialFila({
                disponible: la.disponible === true,
                precioFinal: la.precio_final,
                margenGanancia: la.margen_ganancia,
                cBaseKgVivo,
                kilos: art.kilos_unidad,
                insumosTotal: insTotal,
                costoTiempo: esCompraDirectaDormida ? 0 : la.costo_tiempo,
                manoObraActiva: esCompraDirectaDormida ? false : (la.mano_obra_activa !== false),
                ivaLista: la.iva,
                modoIva: la.modo_iva,
                porcentajeIvaArticulo: art.porcentaje_iva,
                iibbPct: 4,
                pisoGananciaReal: piso,
                exencionActiva: la.exencion_margen_activa === true,
                exencionCostoRef: la.exencion_margen_costo_base_ref
            });

            if (ev.en_suspenso) {
                filasEnSuspenso.push({
                    lista_articulo_id: Number(la.id),
                    lista_id: Number(la.lista_id),
                    lista_nombre: listaMeta?.nombre || `Lista ${la.lista_id}`,
                    canal_comercial: String(listaMeta?.canal_comercial || 'MAYORISTA').toUpperCase(),
                    articulo_numero: art.articulo_id,
                    descripcion_generada: art.descripcion_generada || art.descripcion || art.articulo_id,
                    precio_final: round2(la.precio_final),
                    margen_ganancia: round2(la.margen_ganancia),
                    costo_bulto_vivo: ev.costo_bulto_vivo,
                    c_tiempo: ev.c_tiempo,
                    iva_venta_pct: ev.iva_venta_pct,
                    ganancia_real: ev.ganancia_real,
                    motivo_suspenso: ev.motivo_suspenso,
                    motivo_etiqueta: ev.motivo_etiqueta,
                    exencion_caducada: ev.exencion_caducada
                });
            }

            if (ev.exencion_caducada) {
                exencionesCaducadas.push({
                    lista_articulo_id: Number(la.id),
                    lista_id: Number(la.lista_id),
                    articulo_numero: art.articulo_id,
                    costo_ref_anterior: Number(la.exencion_margen_costo_base_ref || 0),
                    costo_bulto_vivo: ev.costo_bulto_vivo
                });
            }

            const prevSusp = Boolean(la.en_suspenso);
            const prevMot = la.motivo_suspenso ? String(la.motivo_suspenso) : null;
            const prevExencion = Boolean(la.exencion_margen_activa);
            const nextExencion = ev.exencion_caducada ? false : prevExencion;

            if (
                prevSusp !== ev.en_suspenso
                || prevMot !== ev.motivo_suspenso
                || prevExencion !== nextExencion
            ) {
                let nextMotivoExencion = la.exencion_margen_motivo || null;
                if (ev.exencion_caducada && prevExencion) {
                    const marcaCad = `[Caducada automáticamente: costo bulto $${ev.costo_bulto_vivo.toFixed(2)} superó tolerancia +2% sobre ref $${Number(la.exencion_margen_costo_base_ref || 0).toFixed(2)}]`;
                    nextMotivoExencion = nextMotivoExencion ? `${nextMotivoExencion} ${marcaCad}` : marcaCad;
                }
                updates.push({
                    id: Number(la.id),
                    en_suspenso: ev.en_suspenso,
                    motivo_suspenso: ev.motivo_suspenso,
                    mantener_desde: ev.en_suspenso && prevSusp && la.suspenso_desde !== null && la.suspenso_desde !== undefined,
                    poner_desde_ahora: ev.en_suspenso && (!prevSusp || !la.suspenso_desde),
                    exencion_margen_activa: nextExencion,
                    exencion_margen_motivo: nextMotivoExencion
                });
            }
        }
    }

    if (!soloSimular && updates.length > 0) {
        const ids = updates.map(u => u.id);
        const suspFlags = updates.map(u => u.en_suspenso);
        const motivos = updates.map(u => u.motivo_suspenso);
        const accionDesde = updates.map(u => u.poner_desde_ahora ? 'NOW' : (u.mantener_desde ? 'KEEP' : 'CLEAR'));
        const exActivas = updates.map(u => u.exencion_margen_activa);
        const exMotivos = updates.map(u => u.exencion_margen_motivo);

        await runner.query(
            `UPDATE public.bunker_lista_articulos AS bla
             SET en_suspenso = u.en_suspenso,
                 motivo_suspenso = u.motivo_suspenso,
                 suspenso_desde = CASE
                     WHEN u.accion_desde = 'NOW' THEN NOW()
                     WHEN u.accion_desde = 'KEEP' THEN bla.suspenso_desde
                     ELSE NULL
                 END,
                 exencion_margen_activa = u.exencion_activa,
                 exencion_margen_motivo = u.exencion_motivo
             FROM unnest($1::int[], $2::boolean[], $3::text[], $4::text[], $5::boolean[], $6::text[])
                  AS u(id, en_suspenso, motivo_suspenso, accion_desde, exencion_activa, exencion_motivo)
             WHERE bla.id = u.id`,
            [ids, suspFlags, motivos, accionDesde, exActivas, exMotivos]
        );
    }

    return {
        ok: true,
        solo_simular: soloSimular,
        evaluadas,
        actualizadas: updates.length,
        en_suspenso_activas: filasEnSuspenso.length,
        exenciones_caducadas_count: exencionesCaducadas.length,
        exenciones_caducadas: exencionesCaducadas,
        filas_en_suspenso: filasEnSuspenso
    };
}

/**
 * Otorga o revoca una exención consciente de rentabilidad para una fila (lista_id, articulo_numero).
 * Al otorgar, ancla `exencion_margen_costo_base_ref` al costo vivo actual calculado desde el grafo.
 */
async function aplicarExencionMargenFila(runner, {
    listaId,
    articuloNumero,
    activa = true,
    motivo = '',
    usuario = 'OPERADOR'
} = {}) {
    if (!runner || typeof runner.query !== 'function') {
        throw new Error('Runner PostgreSQL requerido.');
    }
    const lid = Number(listaId);
    const sku = String(articuloNumero || '').trim();
    if (!Number.isFinite(lid) || lid <= 0 || !sku) {
        const err = new Error('listaId y articuloNumero válidos son requeridos.');
        err.statusCode = 400;
        throw err;
    }

    await asegurarEsquemaEstadoSuspenso(runner);

    const rowRes = await runner.query(
        `SELECT la.id, la.lista_id, la.articulo_numero, COALESCE(la.precio_final, 0) AS precio_final,
                la.costo_base_sobrescrito, la.modo_calculo, la.updated_at,
                ba.articulo_id, COALESCE(NULLIF(ba.kilos_unidad, 0), 1) AS kilos_unidad,
                COALESCE(ba.costo_base, 0) AS costo_base, ba.updated_at AS ba_updated_at
         FROM public.bunker_lista_articulos la
         JOIN public.bunker_articulos ba ON UPPER(BTRIM(ba.articulo_id)) = UPPER(BTRIM(la.articulo_numero))
         WHERE la.lista_id = $1
           AND UPPER(BTRIM(la.articulo_numero)) = UPPER(BTRIM($2))
         LIMIT 1`,
        [lid, sku]
    );
    if (rowRes.rows.length === 0) {
        const err = new Error(`No existe fila en lista ${lid} para el artículo "${sku}".`);
        err.statusCode = 404;
        throw err;
    }
    const row = rowRes.rows[0];
    const esActiva = activa === true || activa === 'true';

    if (esActiva) {
        const motivoClean = String(motivo || '').trim();
        if (motivoClean.length < 5) {
            const err = new Error('Ingresá un motivo claro (mínimo 5 caracteres) para confirmar la exención consciente.');
            err.statusCode = 400;
            throw err;
        }
        if (Number(row.precio_final || 0) <= 0) {
            const err = new Error('No se puede otorgar exención consciente a un artículo con precio $0,00.');
            err.statusCode = 400;
            throw err;
        }

        const costosGrafoService = require('../produccion/services/costosGrafoService');
        const grafo = await costosGrafoService.calcularCostosVivosCatalogo(runner);
        const skuKey = normSku(row.articulo_id);
        const artSnap = grafo.snapshot.artBySku.get(skuKey) || {
            kilos_unidad: Number(row.kilos_unidad || 1),
            costo_base: Number(row.costo_base || 0),
            updated_at: row.ba_updated_at
        };
        const laSnap = (grafo.snapshot.listaArticulosBySku.get(skuKey) || []).find(r => Number(r.lista_id) === lid) || row;
        const esDerivado = grafo.esDerivadoSet.has(skuKey);
        const costoGrafoUnrounded = grafo.artUnrounded.get(skuKey) ?? grafo.artCost.get(skuKey) ?? null;
        const cBaseKgVivo = resolverCostoBaseKiloVivoParaFila({
            art: artSnap,
            la: laSnap,
            costoGrafoUnrounded,
            esDerivado
        });
        const insTotal = grafo.resolverInsumosLista(grafo.snapshot, laSnap, grafo.artCost);
        const costoBultoVivoRef = round2((Math.max(0, cBaseKgVivo) * Math.max(0.001, artSnap.kilos_unidad)) + insTotal);

        await runner.query(
            `UPDATE public.bunker_lista_articulos
             SET exencion_margen_activa = true,
                 exencion_margen_motivo = $2,
                 exencion_margen_usuario = $3,
                 exencion_margen_fecha = NOW(),
                 exencion_margen_costo_base_ref = $4
             WHERE id = $1`,
            [row.id, motivoClean, String(usuario || 'OPERADOR').slice(0, 120), costoBultoVivoRef]
        );
    } else {
        await runner.query(
            `UPDATE public.bunker_lista_articulos
             SET exencion_margen_activa = false,
                 exencion_margen_motivo = CASE
                     WHEN COALESCE($2, '') <> '' THEN $2
                     ELSE exencion_margen_motivo
                 END
             WHERE id = $1`,
            [row.id, String(motivo || '').trim()]
        );
    }

    const recalc = await recalcularYPersistirSuspensoBunker(runner, {
        skus: [row.articulo_id],
        listaIds: [lid]
    });

    const finalRes = await runner.query(
        `SELECT id, lista_id, articulo_numero, disponible, precio_final, margen_ganancia,
                en_suspenso, motivo_suspenso, suspenso_desde,
                exencion_margen_activa, exencion_margen_motivo, exencion_margen_usuario,
                exencion_margen_fecha, exencion_margen_costo_base_ref
         FROM public.bunker_lista_articulos
         WHERE id = $1`,
        [row.id]
    );

    return {
        ok: true,
        fila: finalRes.rows[0],
        recalculo: recalc
    };
}

module.exports = {
    COLUMNAS_ESTADO_SUSPENSO,
    MOTIVOS_SUSPENSO,
    etiquetaMotivoSuspenso,
    asegurarEsquemaEstadoSuspenso,
    calcularIvaVentaEfectivo,
    resolverCostoBaseKiloVivoParaFila,
    evaluarEstadoComercialFila,
    recalcularYPersistirSuspensoBunker,
    aplicarExencionMargenFila
};
